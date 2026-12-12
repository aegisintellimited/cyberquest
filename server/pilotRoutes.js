import crypto from 'node:crypto';
import express from 'express';
import { createOnlineBackup, getDb, listBackups, withTransaction, wrapAsyncRouter } from './db.js';
import { listAuditEvents, recordAuditEvent, verifyAuditChain } from './audit.js';
import { requireAdminAuth } from './adminAuth.js';
import {
  getMissionPackage,
  listPublicMissions,
  reconcileExpiredAttemptsForParticipant,
} from './missionEngine.js';
import { getAnnualLeaderboard, getParticipantProgression } from './progression.js';
import {
  CHALLENGE_FREQUENCIES,
  FREQUENCY_META,
  buildScheduleSlots,
  getPeriodBounds,
  isValidFrequency,
  isValidTimeZone,
  normalizeFrequency,
  normalizeTimeZone,
  parseScheduleConfigJson,
  recalculateFutureAssignmentsForCampaign,
  reconcileDueAssignments,
  sanitizeScheduleConfig,
} from './scheduler.js';
import { sha256Hex } from './totp.js';

export const PLAYER_SESSION_COOKIE = 'bq_player_session';
const PLAYER_SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
const INVITATION_TTL_DAYS = 14;

function isHttpsRequest(req) {
  const rawProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return Boolean(req.secure || rawProto === 'https');
}

function getPlayerCookieOptions(req) {
  const isHttps = isHttpsRequest(req);
  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: 'lax',
    path: '/',
    maxAge: PLAYER_SESSION_TTL_MS,
  };
}

function getBaseUrl(req) {
  const explicitDomain = process.env.BAITQUEST_DOMAIN?.trim();
  if (explicitDomain) {
    const clean = explicitDomain.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(:\d+)?$/i.test(clean)) {
      return explicitDomain.startsWith('http')
        ? explicitDomain.replace(/\/+$/, '')
        : `https://${clean}`;
    }
  }

  const rawHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim();
  const isSafeHost = /^[a-z0-9][a-z0-9.-]*(:\d+)?$/i.test(rawHost);
  const isLoopback = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(rawHost);

  if (isSafeHost && !isLoopback) {
    const proto = isHttpsRequest(req) ? 'https' : 'http';
    return `${proto}://${rawHost}`;
  }

  const configured = process.env.APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  return `http://${isSafeHost ? rawHost : 'localhost:3000'}`;
}

/**
 * Formula-injection safe CSV cell serialization (RFC 4180).
 */
export function csvEscape(value) {
  let str = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function toCsv(headers, rows) {
  const lines = [headers.map(csvEscape).join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => csvEscape(row[h])).join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

/**
 * Simple RFC 4180 CSV parser returning array of objects keyed by normalized lowercase headers.
 */
export function parseCsvText(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  const clean = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    const next = clean[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell !== '')) rows.push(row);

  if (rows.length === 0) return { headers: [], records: [] };
  const headers = rows[0].map((h) => h.toLowerCase().replace(/\s+/g, '_'));
  const records = rows.slice(1).map((cols, idx) => {
    const obj = { _rowNumber: idx + 2 };
    headers.forEach((h, colIdx) => {
      obj[h] = cols[colIdx] ?? '';
    });
    return obj;
  });
  return { headers, records };
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeOptionalEmail(raw) {
  if (raw === undefined || raw === null) return { email: null, valid: true };
  const cleaned = String(raw).trim().toLowerCase();
  if (!cleaned) return { email: null, valid: true };
  if (cleaned.length > 254 || !EMAIL_REGEX.test(cleaned)) {
    return { email: null, valid: false };
  }
  return { email: cleaned, valid: true };
}

async function getParticipantResolvedEmail(db, participantId) {
  const row = await db
    .prepare(
      `SELECT COALESCE(
         NULLIF((
           SELECT pi.email
           FROM participant_identities pi
           WHERE pi.participant_id = p.participant_id
             AND pi.email IS NOT NULL
             AND pi.email != ''
           ORDER BY pi.last_authenticated_at DESC
           LIMIT 1
         ), ''),
         p.email
       ) AS email
       FROM participants p
       WHERE p.participant_id = ?`
    )
    .get(participantId);
  return row?.email || null;
}

export async function resolveParticipantFromRequest(req) {
  const db = getDb();
  let rawToken = null;
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    rawToken = authHeader.slice(7).trim();
  }
  if (!rawToken && req.cookies?.[PLAYER_SESSION_COOKIE]) {
    rawToken = req.cookies[PLAYER_SESSION_COOKIE];
  }
  if (!rawToken) return null;

  const sessionHash = sha256Hex(rawToken);
  const row = await db
    .prepare(
      `SELECT s.session_id, s.expires_at, s.revoked_at,
              p.participant_id, p.organisation_id, p.external_id, p.full_name,
              p.display_alias, p.department, p.business_unit, p.status,
              COALESCE(
                NULLIF((
                  SELECT pi.email
                  FROM participant_identities pi
                  WHERE pi.participant_id = p.participant_id
                    AND pi.email IS NOT NULL
                    AND pi.email != ''
                  ORDER BY pi.last_authenticated_at DESC
                  LIMIT 1
                ), ''),
                p.email
              ) AS email
       FROM participant_sessions s
       JOIN participants p ON p.participant_id = s.participant_id
       WHERE s.session_id = ?`
    )
    .get(sessionHash);

  if (!row || row.revoked_at) return null;
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;
  if (row.status !== 'active') return null;

  await db
    .prepare('UPDATE participant_sessions SET last_seen_at = ? WHERE session_id = ?')
    .run(new Date().toISOString(), row.session_id);

  return {
    sessionId: row.session_id,
    participant: {
      participant_id: row.participant_id,
      organisation_id: row.organisation_id,
      external_id: row.external_id,
      full_name: row.full_name,
      display_alias: row.display_alias,
      email: row.email || null,
      department: row.department,
      business_unit: row.business_unit,
      status: row.status,
    },
  };
}

async function issueParticipantSession(db, participantId, req) {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const sessionHash = sha256Hex(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + PLAYER_SESSION_TTL_MS).toISOString();

  await db
    .prepare(
      `INSERT INTO participant_sessions (
        session_id, participant_id, created_at, expires_at, last_seen_at, user_agent
      ) VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      sessionHash,
      participantId,
      now.toISOString(),
      expiresAt,
      now.toISOString(),
      String(req.headers['user-agent'] || '').slice(0, 255)
    );

  return { rawToken, expiresAt };
}

async function getDefaultOrganisation(db) {
  return (await db.prepare('SELECT * FROM organisations ORDER BY created_at ASC LIMIT 1').get()) || null;
}

export function createOperatorRouter() {
  const router = wrapAsyncRouter(express.Router());
  router.use(requireAdminAuth);

  // --- Dashboard Overview ---
  router.get('/overview', async (req, res) => {
    const db = getDb();
    const org = await getDefaultOrganisation(db);
    const participants = await db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN status = 'inactive' THEN 1 ELSE 0 END) AS inactive,
          SUM(CASE WHEN status = 'excluded' THEN 1 ELSE 0 END) AS excluded
         FROM participants`
      )
      .get();

    const campaigns = await db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) AS draft,
          SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed
         FROM campaigns`
      )
      .get();

    const attempts = await db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
          AVG(CASE WHEN status = 'completed' THEN normalized_score END) AS avg_score
         FROM attempts
         WHERE mode = 'official'`
      )
      .get();

    const missions = listPublicMissions();
    const activeAdminsRow = await db
      .prepare("SELECT COUNT(*) AS c FROM admin_users WHERE status = 'active' AND totp_verified = 1")
      .get();
    const activeAdmins = Number(activeAdminsRow?.c || 0);

    const totalOfficial = Number(attempts?.total || 0);
    const completedOfficial = Number(attempts?.completed || 0);
    const completionRate =
      totalOfficial > 0 ? Math.round((completedOfficial / totalOfficial) * 1000) / 10 : 0;

    res.json({
      organisation: org,
      kpis: {
        active_participants: Number(participants?.active || 0),
        total_participants: Number(participants?.total || 0),
        active_campaigns: Number(campaigns?.active || 0),
        total_campaigns: Number(campaigns?.total || 0),
        completion_rate: completionRate,
        avg_score:
          attempts?.avg_score !== null && attempts?.avg_score !== undefined
            ? Math.round(Number(attempts.avg_score) * 10) / 10
            : null,
        missions_available: missions.length,
        active_admins: activeAdmins,
      },
      checklist: {
        organisation_configured: Boolean(org),
        participants_enrolled: Number(participants?.active || 0) > 0,
        campaign_launched: Number(campaigns?.active || 0) + Number(campaigns?.completed || 0) > 0,
        backup_verified: listBackups().length > 0,
      },
    });
  });

  // --- Organisation Profile & Challenge Frequency Schedule ---
  router.get('/organisation', async (req, res) => {
    const db = getDb();
    const org = await getDefaultOrganisation(db);
    if (!org) return res.json({ organisation: null });
    const freq = normalizeFrequency(org.challenge_frequency, 'weekly');
    const tz = normalizeTimeZone(org.timezone, 'UTC');
    res.json({
      organisation: {
        ...org,
        challenge_frequency: freq,
        schedule_config: parseScheduleConfigJson(org.schedule_config_json),
        current_period: getPeriodBounds(new Date(), freq, tz),
      },
      supported_frequencies: CHALLENGE_FREQUENCIES.map((id) => FREQUENCY_META[id]),
    });
  });

  router.post('/organisation', async (req, res) => {
    const name = String(req.body?.name || '').trim();
    const rawTimezone = String(req.body?.timezone || 'UTC').trim() || 'UTC';
    if (!isValidTimeZone(rawTimezone)) {
      return res.status(400).json({ error: `Invalid IANA timezone '${rawTimezone}'.` });
    }
    const timezone = rawTimezone;
    const rawFreq = req.body?.challenge_frequency;
    if (rawFreq !== undefined && !isValidFrequency(String(rawFreq).trim().toLowerCase())) {
      return res.status(400).json({
        error: `Invalid challenge_frequency. Allowed values: ${CHALLENGE_FREQUENCIES.join(', ')}.`,
      });
    }
    const challengeFrequency = rawFreq !== undefined ? normalizeFrequency(rawFreq, 'weekly') : null;
    const scheduleConfig =
      req.body?.schedule_config !== undefined
        ? JSON.stringify(sanitizeScheduleConfig(req.body.schedule_config))
        : null;
    const applyToActive = Boolean(req.body?.apply_to_active_campaigns);
    const domainWhitelist = req.body?.domain_whitelist ? String(req.body.domain_whitelist).trim() : null;
    const complianceNotes = req.body?.compliance_notes ? String(req.body.compliance_notes).trim() : null;

    if (!name || name.length > 150) {
      return res.status(400).json({ error: 'Organisation name is required (max 150 characters).' });
    }

    const db = getDb();
    const existing = await getDefaultOrganisation(db);
    const nowDate = new Date();
    const now = nowDate.toISOString();

    if (existing) {
      const nextFreq = challengeFrequency || normalizeFrequency(existing.challenge_frequency, 'weekly');
      const nextConfigJson = scheduleConfig ?? existing.schedule_config_json ?? JSON.stringify(sanitizeScheduleConfig({}));
      const freqChanged =
        nextFreq !== normalizeFrequency(existing.challenge_frequency, 'weekly') || timezone !== existing.timezone;

      let rescheduledAssignments = 0;
      await withTransaction(async (tx) => {
        await tx
          .prepare(
            `UPDATE organisations
             SET name = ?, timezone = ?, domain_whitelist = ?, compliance_notes = ?,
                 challenge_frequency = ?, schedule_config_json = ?,
                 schedule_updated_at = CASE WHEN ? = 1 THEN ? ELSE schedule_updated_at END,
                 updated_at = ?
             WHERE organisation_id = ?`
          )
          .run(
            name,
            timezone,
            domainWhitelist,
            complianceNotes,
            nextFreq,
            nextConfigJson,
            freqChanged ? 1 : 0,
            now,
            now,
            existing.organisation_id
          );

        if (applyToActive) {
          const activeCampaigns = await tx
            .prepare("SELECT campaign_id FROM campaigns WHERE organisation_id = ? AND status IN ('draft', 'active', 'paused')")
            .all(existing.organisation_id);
          for (const camp of activeCampaigns) {
            await tx
              .prepare(
                'UPDATE campaigns SET challenge_frequency = ?, timezone = ?, schedule_config_json = ?, updated_at = ? WHERE campaign_id = ?'
              )
              .run(nextFreq, timezone, nextConfigJson, now, camp.campaign_id);
            rescheduledAssignments += await recalculateFutureAssignmentsForCampaign(tx, camp.campaign_id, {
              frequency: nextFreq,
              timeZone: timezone,
              nowDate,
            });
          }
        }

        await recordAuditEvent({
          db: tx,
          actorType: 'admin',
          actorId: req.adminAuth.admin.admin_id,
          action: freqChanged ? 'organisation.schedule_updated' : 'organisation.updated',
          targetType: 'organisation',
          targetId: existing.organisation_id,
          metadata: {
            name,
            timezone,
            challenge_frequency: nextFreq,
            apply_to_active_campaigns: applyToActive,
            rescheduled_future_assignments: rescheduledAssignments,
          },
        });
      });

      const updatedOrg = await db
        .prepare('SELECT * FROM organisations WHERE organisation_id = ?')
        .get(existing.organisation_id);
      return res.json({
        organisation: {
          ...updatedOrg,
          schedule_config: parseScheduleConfigJson(updatedOrg.schedule_config_json),
          current_period: getPeriodBounds(nowDate, updatedOrg.challenge_frequency, updatedOrg.timezone),
        },
        rescheduled_future_assignments: rescheduledAssignments,
      });
    }

    const orgId = `org_${crypto.randomUUID()}`;
    const initFreq = challengeFrequency || 'weekly';
    const initConfigJson = scheduleConfig || JSON.stringify(sanitizeScheduleConfig({}));
    await db
      .prepare(
        `INSERT INTO organisations (
          organisation_id, name, timezone, domain_whitelist, compliance_notes,
          challenge_frequency, schedule_config_json, schedule_updated_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        orgId,
        name,
        timezone,
        domainWhitelist,
        complianceNotes,
        initFreq,
        initConfigJson,
        now,
        now,
        now
      );

    await recordAuditEvent({
      db,
      actorType: 'admin',
      actorId: req.adminAuth.admin.admin_id,
      action: 'organisation.created',
      targetType: 'organisation',
      targetId: orgId,
      metadata: { name, timezone, challenge_frequency: initFreq },
    });

    const createdOrg = await db.prepare('SELECT * FROM organisations WHERE organisation_id = ?').get(orgId);
    return res.status(201).json({
      organisation: {
        ...createdOrg,
        schedule_config: parseScheduleConfigJson(createdOrg.schedule_config_json),
        current_period: getPeriodBounds(nowDate, createdOrg.challenge_frequency, createdOrg.timezone),
      },
    });
  });

  router.patch('/organisation', async (req, res) => {
    const db = getDb();
    const existing = await getDefaultOrganisation(db);
    if (!existing) {
      return res.status(404).json({ error: 'Organisation not configured yet.' });
    }
    const name = req.body?.name !== undefined ? String(req.body.name).trim() : existing.name;
    const timezone =
      req.body?.timezone !== undefined ? String(req.body.timezone).trim() || 'UTC' : existing.timezone;
    if (!isValidTimeZone(timezone)) {
      return res.status(400).json({ error: `Invalid IANA timezone '${timezone}'.` });
    }
    if (
      req.body?.challenge_frequency !== undefined &&
      !isValidFrequency(String(req.body.challenge_frequency).trim().toLowerCase())
    ) {
      return res.status(400).json({
        error: `Invalid challenge_frequency. Allowed values: ${CHALLENGE_FREQUENCIES.join(', ')}.`,
      });
    }
    const challengeFrequency =
      req.body?.challenge_frequency !== undefined
        ? normalizeFrequency(req.body.challenge_frequency, 'weekly')
        : normalizeFrequency(existing.challenge_frequency, 'weekly');
    const scheduleConfigJson =
      req.body?.schedule_config !== undefined
        ? JSON.stringify(sanitizeScheduleConfig(req.body.schedule_config))
        : existing.schedule_config_json || JSON.stringify(sanitizeScheduleConfig({}));
    const applyToActive = Boolean(req.body?.apply_to_active_campaigns);
    const domainWhitelist =
      req.body?.domain_whitelist !== undefined
        ? String(req.body.domain_whitelist || '').trim() || null
        : existing.domain_whitelist;
    const complianceNotes =
      req.body?.compliance_notes !== undefined
        ? String(req.body.compliance_notes || '').trim() || null
        : existing.compliance_notes;

    if (!name) return res.status(400).json({ error: 'Organisation name cannot be empty.' });
    const nowDate = new Date();
    const now = nowDate.toISOString();
    let rescheduledAssignments = 0;

    await withTransaction(async (tx) => {
      await tx
        .prepare(
          `UPDATE organisations
           SET name = ?, timezone = ?, domain_whitelist = ?, compliance_notes = ?,
               challenge_frequency = ?, schedule_config_json = ?, schedule_updated_at = ?, updated_at = ?
           WHERE organisation_id = ?`
        )
        .run(
          name,
          timezone,
          domainWhitelist,
          complianceNotes,
          challengeFrequency,
          scheduleConfigJson,
          now,
          now,
          existing.organisation_id
        );

      if (applyToActive) {
        const activeCampaigns = await tx
          .prepare("SELECT campaign_id FROM campaigns WHERE organisation_id = ? AND status IN ('draft', 'active', 'paused')")
          .all(existing.organisation_id);
        for (const camp of activeCampaigns) {
          await tx
            .prepare(
              'UPDATE campaigns SET challenge_frequency = ?, timezone = ?, schedule_config_json = ?, updated_at = ? WHERE campaign_id = ?'
            )
            .run(challengeFrequency, timezone, scheduleConfigJson, now, camp.campaign_id);
          rescheduledAssignments += await recalculateFutureAssignmentsForCampaign(tx, camp.campaign_id, {
            frequency: challengeFrequency,
            timeZone: timezone,
            nowDate,
          });
        }
      }

      await recordAuditEvent({
        db: tx,
        actorType: 'admin',
        actorId: req.adminAuth.admin.admin_id,
        action: 'organisation.updated',
        targetType: 'organisation',
        targetId: existing.organisation_id,
        metadata: {
          name,
          timezone,
          challenge_frequency: challengeFrequency,
          rescheduled_future_assignments: rescheduledAssignments,
        },
      });
    });

    const updatedOrg = await db
      .prepare('SELECT * FROM organisations WHERE organisation_id = ?')
      .get(existing.organisation_id);
    return res.json({
      organisation: {
        ...updatedOrg,
        schedule_config: parseScheduleConfigJson(updatedOrg.schedule_config_json),
        current_period: getPeriodBounds(nowDate, updatedOrg.challenge_frequency, updatedOrg.timezone),
      },
      rescheduled_future_assignments: rescheduledAssignments,
    });
  });

  // --- Dedicated Organisation Challenge Schedule Configuration Endpoint ---
  router.get('/schedule-config', async (_req, res) => {
    const db = getDb();
    const org = await getDefaultOrganisation(db);
    if (!org) {
      return res.json({
        configured: false,
        challenge_frequency: 'weekly',
        timezone: 'UTC',
        schedule_config: sanitizeScheduleConfig({}),
        current_period: getPeriodBounds(new Date(), 'weekly', 'UTC'),
        supported_frequencies: CHALLENGE_FREQUENCIES.map((id) => FREQUENCY_META[id]),
      });
    }
    const freq = normalizeFrequency(org.challenge_frequency, 'weekly');
    const tz = normalizeTimeZone(org.timezone, 'UTC');
    return res.json({
      configured: true,
      organisation_id: org.organisation_id,
      challenge_frequency: freq,
      timezone: tz,
      schedule_config: parseScheduleConfigJson(org.schedule_config_json),
      schedule_updated_at: org.schedule_updated_at || org.updated_at,
      current_period: getPeriodBounds(new Date(), freq, tz),
      supported_frequencies: CHALLENGE_FREQUENCIES.map((id) => FREQUENCY_META[id]),
    });
  });

  router.patch('/schedule-config', async (req, res) => {
    const db = getDb();
    const org = await getDefaultOrganisation(db);
    if (!org) {
      return res.status(404).json({ error: 'Configure the organisation profile before setting schedule frequency.' });
    }

    const rawFreq = String(req.body?.challenge_frequency || '').trim().toLowerCase();
    if (!isValidFrequency(rawFreq)) {
      return res.status(400).json({
        error: `Invalid challenge_frequency '${rawFreq}'. Allowed: ${CHALLENGE_FREQUENCIES.join(', ')}.`,
      });
    }

    const tz = req.body?.timezone !== undefined ? String(req.body.timezone).trim() : org.timezone || 'UTC';
    if (!isValidTimeZone(tz)) {
      return res.status(400).json({ error: `Invalid IANA timezone '${tz}'.` });
    }

    const configObj = sanitizeScheduleConfig({
      ...parseScheduleConfigJson(org.schedule_config_json),
      ...(req.body?.schedule_config && typeof req.body.schedule_config === 'object' ? req.body.schedule_config : {}),
    });
    const configJson = JSON.stringify(configObj);
    const applyToActive = req.body?.apply_to_active_campaigns !== false;
    const nowDate = new Date();
    const nowIso = nowDate.toISOString();

    let rescheduledAssignments = 0;
    let updatedCampaigns = 0;

    await withTransaction(async (tx) => {
      await tx
        .prepare(
          `UPDATE organisations
           SET challenge_frequency = ?, timezone = ?, schedule_config_json = ?,
               schedule_updated_at = ?, updated_at = ?
           WHERE organisation_id = ?`
        )
        .run(rawFreq, tz, configJson, nowIso, nowIso, org.organisation_id);

      if (applyToActive) {
        const camps = await tx
          .prepare("SELECT campaign_id FROM campaigns WHERE organisation_id = ? AND status IN ('draft', 'active', 'paused')")
          .all(org.organisation_id);
        for (const camp of camps) {
          await tx
            .prepare(
              'UPDATE campaigns SET challenge_frequency = ?, timezone = ?, schedule_config_json = ?, updated_at = ? WHERE campaign_id = ?'
            )
            .run(rawFreq, tz, configJson, nowIso, camp.campaign_id);
          updatedCampaigns += 1;
          rescheduledAssignments += await recalculateFutureAssignmentsForCampaign(tx, camp.campaign_id, {
            frequency: rawFreq,
            timeZone: tz,
            nowDate,
          });
        }
      }

      await recordAuditEvent({
        db: tx,
        actorType: 'admin',
        actorId: req.adminAuth.admin.admin_id,
        action: 'schedule.frequency_updated',
        targetType: 'organisation',
        targetId: org.organisation_id,
        metadata: {
          previous_frequency: org.challenge_frequency || 'weekly',
          challenge_frequency: rawFreq,
          timezone: tz,
          apply_to_active_campaigns: applyToActive,
          updated_campaigns: updatedCampaigns,
          rescheduled_future_assignments: rescheduledAssignments,
        },
      });
    });

    return res.json({
      ok: true,
      challenge_frequency: rawFreq,
      timezone: tz,
      schedule_config: configObj,
      current_period: getPeriodBounds(nowDate, rawFreq, tz),
      updated_campaigns: updatedCampaigns,
      rescheduled_future_assignments: rescheduledAssignments,
    });
  });

  // --- Participants Roster ---
  router.get('/participants', async (req, res) => {
    const db = getDb();
    const clauses = [];
    const params = [];

    if (req.query.status && ['active', 'inactive', 'excluded'].includes(String(req.query.status))) {
      clauses.push('p.status = ?');
      params.push(String(req.query.status));
    }
    if (req.query.department) {
      clauses.push('p.department = ?');
      params.push(String(req.query.department));
    }
    if (req.query.business_unit) {
      clauses.push('p.business_unit = ?');
      params.push(String(req.query.business_unit));
    }
    if (req.query.q) {
      const like = `%${String(req.query.q).trim()}%`;
      clauses.push(
        `(p.external_id ILIKE ? OR p.full_name ILIKE ? OR p.display_alias ILIKE ? OR p.department ILIKE ? OR p.email ILIKE ? OR EXISTS (SELECT 1 FROM participant_identities pi WHERE pi.participant_id = p.participant_id AND pi.email ILIKE ?))`
      );
      params.push(like, like, like, like, like, like);
    }

    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(200, Number(req.query.limit) || 50));
    const offset = Math.max(0, Number(req.query.offset) || 0);

    const rawItems = await db
      .prepare(
        `SELECT p.*,
          COALESCE(
            NULLIF((SELECT pi.email FROM participant_identities pi WHERE pi.participant_id = p.participant_id AND pi.email IS NOT NULL AND pi.email != '' ORDER BY pi.last_authenticated_at DESC LIMIT 1), ''),
            p.email
          ) AS resolved_email,
          (SELECT COUNT(*) FROM participant_identities pi WHERE pi.participant_id = p.participant_id) AS identity_count,
          (SELECT COUNT(*) FROM participant_identities pi WHERE pi.participant_id = p.participant_id AND pi.provider = 'google') AS google_identity_count,
          (SELECT COUNT(*) FROM participant_invitations inv WHERE inv.participant_id = p.participant_id AND inv.consumed_at IS NULL AND inv.revoked_at IS NULL AND inv.expires_at > ?) AS active_invite_count,
          (SELECT COUNT(*) FROM participant_invitations inv WHERE inv.participant_id = p.participant_id) AS total_invite_count,
          (SELECT COUNT(*) FROM attempts a WHERE a.participant_id = p.participant_id AND a.mode = 'official' AND a.status = 'completed') AS completed_missions
         FROM participants p
         ${where}
         ORDER BY p.created_at DESC
         LIMIT ? OFFSET ?`
      )
      .all(new Date().toISOString(), ...params, limit, offset);

    const items = rawItems.map(({ resolved_email, ...r }) => ({
      ...r,
      email: resolved_email || null,
      claimed: Number(r.identity_count || 0) > 0,
      google_linked: Number(r.google_identity_count || 0) > 0,
      active_invite_count: Number(r.active_invite_count || 0),
      total_invite_count: Number(r.total_invite_count || 0),
      completed_missions: Number(r.completed_missions || 0),
    }));

    const totalRow = await db.prepare(`SELECT COUNT(*) AS c FROM participants p ${where}`).get(...params);
    const total = Number(totalRow?.c || 0);

    const deptRows = await db
      .prepare("SELECT DISTINCT department FROM participants WHERE department IS NOT NULL AND department != '' ORDER BY department")
      .all();
    const departments = deptRows.map((r) => r.department);

    const buRows = await db
      .prepare("SELECT DISTINCT business_unit FROM participants WHERE business_unit IS NOT NULL AND business_unit != '' ORDER BY business_unit")
      .all();
    const businessUnits = buRows.map((r) => r.business_unit);

    res.json({ participants: items, total, limit, offset, departments, business_units: businessUnits });
  });

  router.post('/participants', async (req, res) => {
    const db = getDb();
    const org = await getDefaultOrganisation(db);
    if (!org) {
      return res.status(400).json({ error: 'Configure the organisation profile before adding participants.' });
    }

    const externalId = String(req.body?.external_id || '').trim();
    const fullName = String(req.body?.full_name || '').trim() || null;
    const displayAlias = String(req.body?.display_alias || '').trim() || null;
    const emailParsed = normalizeOptionalEmail(req.body?.email);
    const department = String(req.body?.department || '').trim() || null;
    const businessUnit = String(req.body?.business_unit || '').trim() || null;
    const status = ['active', 'inactive', 'excluded'].includes(req.body?.status)
      ? req.body.status
      : 'active';

    if (!externalId || externalId.length > 100) {
      return res.status(400).json({ error: 'external_id is required (max 100 chars).' });
    }
    if (!emailParsed.valid) {
      return res.status(400).json({ error: 'Please provide a valid email address.' });
    }

    const now = new Date().toISOString();
    const participantId = `part_${crypto.randomUUID()}`;

    try {
      await db
        .prepare(
          `INSERT INTO participants (
            participant_id, organisation_id, external_id, full_name, display_alias,
            email, department, business_unit, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          participantId,
          org.organisation_id,
          externalId,
          fullName,
          displayAlias,
          emailParsed.email,
          department,
          businessUnit,
          status,
          now,
          now
        );

      await recordAuditEvent({
        db,
        actorType: 'admin',
        actorId: req.adminAuth.admin.admin_id,
        action: 'participant.created',
        targetType: 'participant',
        targetId: participantId,
        metadata: { external_id: externalId, department },
      });

      const created = await db
        .prepare('SELECT * FROM participants WHERE participant_id = ?')
        .get(participantId);
      return res.status(201).json({
        participant: {
          ...created,
          email: await getParticipantResolvedEmail(db, participantId),
        },
      });
    } catch (err) {
      if (err?.code === '23505' || /UNIQUE constraint failed|duplicate key value/i.test(String(err?.message || ''))) {
        return res.status(409).json({ error: `Participant with external_id '${externalId}' already exists.` });
      }
      return res.status(500).json({ error: err.message });
    }
  });

  router.patch('/participants/:participantId', async (req, res) => {
    const db = getDb();
    const existing = await db
      .prepare('SELECT * FROM participants WHERE participant_id = ?')
      .get(req.params.participantId);
    if (!existing) return res.status(404).json({ error: 'Participant not found.' });

    const existingEmail = await getParticipantResolvedEmail(db, existing.participant_id);
    if (req.body?.email !== undefined) {
      const requestedEmail = String(req.body.email ?? '').trim().toLowerCase();
      if (requestedEmail !== String(existingEmail || '').trim().toLowerCase()) {
        return res.status(400).json({ error: 'Participant email address cannot be changed.' });
      }
    }

    const externalId =
      req.body?.external_id !== undefined
        ? String(req.body.external_id || '').trim()
        : existing.external_id;
    if (!externalId || externalId.length > 100) {
      return res.status(400).json({ error: 'Employee number (external_id) is required (max 100 chars).' });
    }
    if (externalId !== existing.external_id) {
      const conflict = await db
        .prepare(
          'SELECT participant_id FROM participants WHERE organisation_id = ? AND external_id = ? AND participant_id != ?'
        )
        .get(existing.organisation_id, externalId, existing.participant_id);
      if (conflict) {
        return res.status(409).json({ error: `Employee number '${externalId}' already exists.` });
      }
    }

    const fullName =
      req.body?.full_name !== undefined ? String(req.body.full_name || '').trim() || null : existing.full_name;
    const displayAlias =
      req.body?.display_alias !== undefined
        ? String(req.body.display_alias || '').trim() || null
        : existing.display_alias;
    if (fullName && fullName.length > 150) {
      return res.status(400).json({ error: 'Full name must be 150 characters or fewer.' });
    }
    if (displayAlias && displayAlias.length > 100) {
      return res.status(400).json({ error: 'Username must be 100 characters or fewer.' });
    }

    const department =
      req.body?.department !== undefined
        ? String(req.body.department || '').trim() || null
        : existing.department;
    const businessUnit =
      req.body?.business_unit !== undefined
        ? String(req.body.business_unit || '').trim() || null
        : existing.business_unit;
    const status = req.body?.status !== undefined ? String(req.body.status) : existing.status;

    if (!['active', 'inactive', 'excluded'].includes(status)) {
      return res.status(400).json({ error: "Status must be 'active', 'inactive', or 'excluded'." });
    }

    const now = new Date().toISOString();
    await withTransaction(async (tx) => {
      await tx
        .prepare(
          `UPDATE participants
           SET external_id = ?, full_name = ?, display_alias = ?, department = ?, business_unit = ?, status = ?, updated_at = ?
           WHERE participant_id = ?`
        )
        .run(
          externalId,
          fullName,
          displayAlias,
          department,
          businessUnit,
          status,
          now,
          existing.participant_id
        );

      // Immediately revoke active sessions & pending invitations if participant is deactivated or excluded
      let revokedInvites = 0;
      if (status !== 'active') {
        await tx
          .prepare('UPDATE participant_sessions SET revoked_at = ? WHERE participant_id = ? AND revoked_at IS NULL')
          .run(now, existing.participant_id);
        const invRes = await tx
          .prepare(
            'UPDATE participant_invitations SET revoked_at = ? WHERE participant_id = ? AND consumed_at IS NULL AND revoked_at IS NULL'
          )
          .run(now, existing.participant_id);
        revokedInvites = Number(invRes.changes || 0);
      }

      const auditAction =
        status !== existing.status
          ? status === 'active'
            ? 'participant.reactivated'
            : status === 'excluded'
            ? 'participant.excluded'
            : 'participant.deactivated'
          : 'participant.updated';

      await recordAuditEvent({
        db: tx,
        actorType: 'admin',
        actorId: req.adminAuth.admin.admin_id,
        action: auditAction,
        targetType: 'participant',
        targetId: existing.participant_id,
        metadata: {
          previous_external_id: existing.external_id,
          external_id: externalId,
          display_alias: displayAlias,
          previous_status: existing.status,
          status,
          department,
          revoked_invitations: revokedInvites,
        },
      });
    });

    const updated = await db
      .prepare('SELECT * FROM participants WHERE participant_id = ?')
      .get(existing.participant_id);
    return res.json({
      participant: {
        ...updated,
        email: await getParticipantResolvedEmail(db, existing.participant_id),
      },
    });
  });

  router.delete('/participants/:participantId', async (req, res) => {
    const participantId = String(req.params.participantId || '').trim();
    if (!participantId) {
      return res.status(400).json({ error: 'Participant ID is required.' });
    }

    try {
      const deleted = await withTransaction(async (tx) => {
        const existing = await tx
          .prepare('SELECT * FROM participants WHERE participant_id = ?')
          .get(participantId);
        if (!existing) {
          throw Object.assign(new Error('Participant not found.'), { statusCode: 404 });
        }

        // Delete referencing child records in strict FK-safe order
        await tx.prepare('DELETE FROM participant_sessions WHERE participant_id = ?').run(participantId);
        await tx.prepare('DELETE FROM participant_invitations WHERE participant_id = ?').run(participantId);
        await tx.prepare('DELETE FROM participant_identities WHERE participant_id = ?').run(participantId);
        await tx.prepare('DELETE FROM mission_assignments WHERE participant_id = ?').run(participantId);
        await tx
          .prepare(
            'UPDATE mission_assignments SET attempt_id = NULL WHERE attempt_id IN (SELECT attempt_id FROM attempts WHERE participant_id = ?)'
          )
          .run(participantId);
        await tx.prepare('DELETE FROM campaign_participants WHERE participant_id = ?').run(participantId);
        await tx.prepare('DELETE FROM xp_ledger WHERE participant_id = ?').run(participantId);
        await tx.prepare('DELETE FROM player_badges WHERE participant_id = ?').run(participantId);
        // submissions & idempotency_records cascade automatically from attempts(attempt_id)
        await tx.prepare('DELETE FROM attempts WHERE participant_id = ?').run(participantId);
        await tx.prepare('DELETE FROM participants WHERE participant_id = ?').run(participantId);

        await recordAuditEvent({
          db: tx,
          actorType: 'admin',
          actorId: req.adminAuth.admin.admin_id,
          action: 'participant.deleted',
          targetType: 'participant',
          targetId: existing.participant_id,
          metadata: {
            external_id: existing.external_id,
            full_name: existing.full_name,
            display_alias: existing.display_alias,
            department: existing.department,
            previous_status: existing.status,
          },
        });

        return existing;
      });

      return res.json({
        ok: true,
        deleted_participant_id: deleted.participant_id,
        external_id: deleted.external_id,
      });
    } catch (err) {
      return res.status(err.statusCode || 500).json({ error: err.message || 'Could not delete participant.' });
    }
  });

  // --- CSV Template & Transactional Import ---
  router.get('/participants/csv-template', (_req, res) => {
    const csv = toCsv(
      ['external_id', 'full_name', 'display_alias', 'email', 'department', 'business_unit', 'status'],
      [
        {
          external_id: 'EMP-1001',
          full_name: 'Ada Lovelace',
          display_alias: 'Ada',
          email: 'ada@company.com',
          department: 'Engineering',
          business_unit: 'Core Banking',
          status: 'active',
        },
      ]
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="baitquest-participants-template.csv"');
    res.send(csv);
  });

  router.post('/participants/import-csv', async (req, res) => {
    const csvText = typeof req.body?.csv === 'string' ? req.body.csv : '';
    const mode = req.body?.mode === 'strict' ? 'strict' : 'skip_existing';
    if (!csvText.trim()) {
      return res.status(400).json({ error: 'CSV content is required.' });
    }

    const db = getDb();
    const org = await getDefaultOrganisation(db);
    if (!org) {
      return res.status(400).json({ error: 'Configure the organisation profile before importing.' });
    }

    const { headers, records } = parseCsvText(csvText);
    if (!headers.includes('external_id')) {
      return res.status(400).json({
        error: "CSV must include an 'external_id' header column.",
        errors: [{ row: 1, error: "Missing required column 'external_id'" }],
      });
    }

    const errors = [];
    const seenInFile = new Set();
    const validRows = [];

    for (const rec of records) {
      const extId = String(rec.external_id || '').trim();
      if (!extId) {
        errors.push({ row: rec._rowNumber, error: 'Missing external_id' });
        continue;
      }
      if (seenInFile.has(extId)) {
        errors.push({ row: rec._rowNumber, external_id: extId, error: 'Duplicate external_id in CSV file' });
        continue;
      }
      seenInFile.add(extId);

      const status = rec.status ? String(rec.status).toLowerCase() : 'active';
      if (!['active', 'inactive', 'excluded'].includes(status)) {
        errors.push({ row: rec._rowNumber, external_id: extId, error: `Invalid status '${rec.status}'` });
        continue;
      }

      const emailParsed = normalizeOptionalEmail(rec.email);
      if (!emailParsed.valid) {
        errors.push({ row: rec._rowNumber, external_id: extId, error: `Invalid email '${rec.email}'` });
        continue;
      }

      validRows.push({
        row: rec._rowNumber,
        external_id: extId,
        full_name: rec.full_name || null,
        display_alias: rec.display_alias || null,
        email: emailParsed.email,
        department: rec.department || null,
        business_unit: rec.business_unit || null,
        status,
      });
    }

    if (errors.length > 0) {
      return res.status(400).json({
        error: 'CSV validation failed. No rows were imported.',
        created: 0,
        skipped: 0,
        errors,
      });
    }

    try {
      const summary = await withTransaction(async (tx) => {
        const existingRows = await tx
          .prepare('SELECT external_id FROM participants WHERE organisation_id = ?')
          .all(org.organisation_id);
        const existingSet = new Set(existingRows.map((r) => r.external_id));

        const dbConflicts = [];
        for (const row of validRows) {
          if (existingSet.has(row.external_id) && mode === 'strict') {
            dbConflicts.push({
              row: row.row,
              external_id: row.external_id,
              error: 'external_id already exists in roster',
            });
          }
        }
        if (dbConflicts.length > 0) {
          throw Object.assign(new Error('Duplicate external_id records detected.'), {
            statusCode: 409,
            errors: dbConflicts,
          });
        }

        const now = new Date().toISOString();
        const insertStmt = tx.prepare(
          `INSERT INTO participants (
            participant_id, organisation_id, external_id, full_name, display_alias,
            email, department, business_unit, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );

        let created = 0;
        let skipped = 0;
        for (const row of validRows) {
          if (existingSet.has(row.external_id)) {
            skipped += 1;
            continue;
          }
          await insertStmt.run(
            `part_${crypto.randomUUID()}`,
            org.organisation_id,
            row.external_id,
            row.full_name,
            row.display_alias,
            row.email,
            row.department,
            row.business_unit,
            row.status,
            now,
            now
          );
          created += 1;
        }

        await recordAuditEvent({
          db: tx,
          actorType: 'admin',
          actorId: req.adminAuth.admin.admin_id,
          action: 'participants.csv_imported',
          targetType: 'organisation',
          targetId: org.organisation_id,
          metadata: { mode, created, skipped, total_rows: validRows.length },
        });

        return { created, skipped, total_rows: validRows.length };
      });

      return res.status(201).json({ ...summary, errors: [] });
    } catch (err) {
      return res.status(err.statusCode || 500).json({
        error: err.message,
        created: 0,
        skipped: 0,
        errors: err.errors || [],
      });
    }
  });

  // --- Participant Invitations ---
  router.post('/participants/:participantId/invitations', async (req, res) => {
    const db = getDb();
    const participant = await db
      .prepare('SELECT * FROM participants WHERE participant_id = ?')
      .get(req.params.participantId);
    if (!participant) return res.status(404).json({ error: 'Participant not found.' });
    if (participant.status !== 'active') {
      return res.status(400).json({ error: 'Only active participants can be invited.' });
    }

    const email = req.body?.email ? String(req.body.email).trim().toLowerCase() : null;
    const ttlDays = Math.max(1, Math.min(90, Number(req.body?.expires_in_days) || INVITATION_TTL_DAYS));
    const rawToken = crypto.randomBytes(24).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const emailHash = email ? sha256Hex(email) : null;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000).toISOString();
    const invitationId = `inv_${crypto.randomUUID()}`;

    const inviteMeta = await withTransaction(async (tx) => {
      if (email && !participant.email) {
        await tx
          .prepare('UPDATE participants SET email = ?, updated_at = ? WHERE participant_id = ?')
          .run(email, now.toISOString(), participant.participant_id);
      }

      // Revoke any prior unconsumed invitations for this participant on reissue
      const revoked = await tx
        .prepare(
          'UPDATE participant_invitations SET revoked_at = ? WHERE participant_id = ? AND consumed_at IS NULL AND revoked_at IS NULL'
        )
        .run(now.toISOString(), participant.participant_id);

      const priorRow = await tx
        .prepare('SELECT COUNT(*) AS c FROM participant_invitations WHERE participant_id = ?')
        .get(participant.participant_id);
      const priorTotal = Number(priorRow?.c || 0);

      await tx
        .prepare(
          `INSERT INTO participant_invitations (
            invitation_id, participant_id, token_hash, email_hash, expires_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(invitationId, participant.participant_id, tokenHash, emailHash, expiresAt, now.toISOString());

      await recordAuditEvent({
        db: tx,
        actorType: 'admin',
        actorId: req.adminAuth.admin.admin_id,
        action: priorTotal > 0 ? 'invitation.regenerated' : 'invitation.created',
        targetType: 'participant',
        targetId: participant.participant_id,
        metadata: {
          invitation_id: invitationId,
          email_bound: Boolean(emailHash),
          revoked_previous: Number(revoked.changes || 0),
        },
      });

      return {
        regenerated: priorTotal > 0,
        revoked_previous: Number(revoked.changes || 0),
      };
    });

    const inviteUrl = `${getBaseUrl(req)}/player/?invite=${encodeURIComponent(rawToken)}`;
    return res.status(201).json({
      invitation_id: invitationId,
      participant_id: participant.participant_id,
      external_id: participant.external_id,
      expires_at: expiresAt,
      invite_token: rawToken,
      invite_url: inviteUrl,
      regenerated: inviteMeta.regenerated,
      revoked_previous: inviteMeta.revoked_previous,
    });
  });

  router.get('/invitations', async (req, res) => {
    const db = getDb();
    const rows = await db
      .prepare(
        `SELECT i.invitation_id, i.participant_id, i.expires_at, i.created_at, i.consumed_at, i.revoked_at,
                (i.email_hash IS NOT NULL) AS email_bound,
                p.external_id, p.full_name, p.display_alias, p.department
         FROM participant_invitations i
         JOIN participants p ON p.participant_id = i.participant_id
         ORDER BY i.created_at DESC
         LIMIT 200`
      )
      .all();
    res.json({ invitations: rows });
  });

  router.delete('/invitations/:invitationId', async (req, res) => {
    const db = getDb();
    const now = new Date().toISOString();
    const r = await db
      .prepare(
        'UPDATE participant_invitations SET revoked_at = ? WHERE invitation_id = ? AND consumed_at IS NULL AND revoked_at IS NULL'
      )
      .run(now, req.params.invitationId);
    if (r.changes === 0) return res.status(404).json({ error: 'Active invitation not found.' });

    await recordAuditEvent({
      db,
      actorType: 'admin',
      actorId: req.adminAuth.admin.admin_id,
      action: 'invitation.revoked',
      targetType: 'participant_invitation',
      targetId: req.params.invitationId,
    });
    res.json({ ok: true });
  });

  // --- Operator Mission Catalog (All 53 Missions for Admins) ---
  router.get('/missions', (_req, res) => {
    res.json({ missions: listPublicMissions() });
  });

  // --- Campaigns & Mission Assignment ---
  router.get('/campaigns', async (req, res) => {
    const db = getDb();
    const rawCampaigns = await db
      .prepare(
        `SELECT c.*,
          (SELECT COUNT(*) FROM campaign_missions cm WHERE cm.campaign_id = c.campaign_id) AS mission_count,
          (SELECT COUNT(*) FROM campaign_participants cp WHERE cp.campaign_id = c.campaign_id AND cp.removed_at IS NULL) AS participant_count,
          (SELECT COUNT(*) FROM mission_assignments ma WHERE ma.campaign_id = c.campaign_id) AS assignment_count,
          (SELECT COUNT(*) FROM mission_assignments ma WHERE ma.campaign_id = c.campaign_id AND ma.status = 'completed') AS completed_assignments
         FROM campaigns c
         ORDER BY c.created_at DESC`
      )
      .all();
    const campaigns = rawCampaigns.map((c) => ({
      ...c,
      mission_count: Number(c.mission_count || 0),
      participant_count: Number(c.participant_count || 0),
      assignment_count: Number(c.assignment_count || 0),
      completed_assignments: Number(c.completed_assignments || 0),
    }));
    res.json({ campaigns });
  });

  router.post('/campaigns', async (req, res) => {
    const db = getDb();
    const org = await getDefaultOrganisation(db);
    if (!org) {
      return res.status(400).json({ error: 'Configure the organisation profile before creating a campaign.' });
    }

    const name = String(req.body?.name || '').trim();
    if (!name || name.length > 150) {
      return res.status(400).json({ error: 'Campaign name is required (max 150 characters).' });
    }

    const description = req.body?.description ? String(req.body.description).trim() : null;
    const timezone = String(req.body?.timezone || org.timezone || 'UTC').trim();
    if (!isValidTimeZone(timezone)) {
      return res.status(400).json({ error: `Invalid IANA timezone '${timezone}'.` });
    }
    const rawFreq =
      req.body?.challenge_frequency !== undefined
        ? String(req.body.challenge_frequency).trim().toLowerCase()
        : normalizeFrequency(org.challenge_frequency, 'weekly');
    if (!isValidFrequency(rawFreq)) {
      return res.status(400).json({
        error: `Invalid challenge_frequency '${rawFreq}'. Allowed: ${CHALLENGE_FREQUENCIES.join(', ')}.`,
      });
    }
    const releaseWeekday = Number.isInteger(req.body?.release_weekday) ? req.body.release_weekday : 3;
    const releaseHour = Number.isInteger(req.body?.release_hour) ? req.body.release_hour : 9;
    const releaseMinute = Number.isInteger(req.body?.release_minute) ? req.body.release_minute : 0;
    const scheduleConfigJson = JSON.stringify(
      sanitizeScheduleConfig({
        release_weekday: releaseWeekday,
        release_hour: releaseHour,
        release_minute: releaseMinute,
        ...(req.body?.schedule_config && typeof req.body.schedule_config === 'object'
          ? req.body.schedule_config
          : {}),
      })
    );
    const startDate = req.body?.start_date ? String(req.body.start_date) : null;
    const endDate = req.body?.end_date ? String(req.body.end_date) : null;
    const missionIds = Array.isArray(req.body?.mission_ids) ? req.body.mission_ids : [];
    const participantIds = Array.isArray(req.body?.participant_ids) ? req.body.participant_ids : null;

    const now = new Date().toISOString();
    const campaignId = `camp_${crypto.randomUUID()}`;

    try {
      await withTransaction(async (tx) => {
        await tx
          .prepare(
            `INSERT INTO campaigns (
              campaign_id, organisation_id, name, description, status, timezone,
              challenge_frequency, schedule_config_json,
              release_weekday, release_hour, release_minute, start_date, end_date,
              created_at, updated_at
            ) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            campaignId,
            org.organisation_id,
            name,
            description,
            timezone,
            rawFreq,
            scheduleConfigJson,
            releaseWeekday,
            releaseHour,
            releaseMinute,
            startDate,
            endDate,
            now,
            now
          );

        let pos = 1;
        for (const mId of missionIds) {
          const pkg = getMissionPackage(String(mId));
          if (!pkg) {
            throw Object.assign(new Error(`Unknown mission_id '${mId}'`), { statusCode: 400 });
          }
          await tx
            .prepare(
              `INSERT INTO campaign_missions (cm_id, campaign_id, mission_id, mission_version, position, added_at)
               VALUES (?, ?, ?, ?, ?, ?)`
            )
            .run(`cm_${crypto.randomUUID()}`, campaignId, pkg.id, pkg.version, pos, now);
          pos += 1;
        }

        // If participant_ids omitted or 'all', optionally leave empty or enroll provided list
        if (Array.isArray(participantIds)) {
          const addP = tx.prepare(
            `INSERT INTO campaign_participants (cp_id, campaign_id, participant_id, added_at)
             VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`
          );
          for (const pid of participantIds) {
            await addP.run(`cp_${crypto.randomUUID()}`, campaignId, String(pid), now);
          }
        }

        await recordAuditEvent({
          db: tx,
          actorType: 'admin',
          actorId: req.adminAuth.admin.admin_id,
          action: 'campaign.created',
          targetType: 'campaign',
          targetId: campaignId,
          metadata: { name, mission_count: missionIds.length, challenge_frequency: rawFreq, timezone },
        });
      });

      const created = await db.prepare('SELECT * FROM campaigns WHERE campaign_id = ?').get(campaignId);
      return res.status(201).json({ campaign: created });
    } catch (err) {
      return res.status(err.statusCode || 500).json({ error: err.message });
    }
  });

  // --- Update Campaign Challenge Frequency & Timezone (Preserves Progress) ---
  router.patch('/campaigns/:campaignId/schedule', async (req, res) => {
    const db = getDb();
    const campaign = await db
      .prepare('SELECT * FROM campaigns WHERE campaign_id = ?')
      .get(req.params.campaignId);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
    if (campaign.status === 'archived') {
      return res.status(409).json({ error: 'Archived campaigns cannot be rescheduled.' });
    }

    const rawFreq =
      req.body?.challenge_frequency !== undefined
        ? String(req.body.challenge_frequency).trim().toLowerCase()
        : normalizeFrequency(campaign.challenge_frequency, 'weekly');
    if (!isValidFrequency(rawFreq)) {
      return res.status(400).json({
        error: `Invalid challenge_frequency '${rawFreq}'. Allowed: ${CHALLENGE_FREQUENCIES.join(', ')}.`,
      });
    }

    const tz =
      req.body?.timezone !== undefined
        ? String(req.body.timezone).trim()
        : campaign.timezone || 'UTC';
    if (!isValidTimeZone(tz)) {
      return res.status(400).json({ error: `Invalid IANA timezone '${tz}'.` });
    }

    const nextConfig = sanitizeScheduleConfig({
      ...parseScheduleConfigJson(campaign.schedule_config_json, campaign),
      ...(req.body?.schedule_config && typeof req.body.schedule_config === 'object'
        ? req.body.schedule_config
        : {}),
      ...(req.body?.release_weekday !== undefined ? { release_weekday: Number(req.body.release_weekday) } : {}),
      ...(req.body?.release_hour !== undefined ? { release_hour: Number(req.body.release_hour) } : {}),
      ...(req.body?.release_minute !== undefined ? { release_minute: Number(req.body.release_minute) } : {}),
    });

    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    let rescheduledAssignments = 0;

    await withTransaction(async (tx) => {
      await tx
        .prepare(
          `UPDATE campaigns
           SET challenge_frequency = ?, timezone = ?, schedule_config_json = ?,
               release_weekday = ?, release_hour = ?, release_minute = ?, updated_at = ?
           WHERE campaign_id = ?`
        )
        .run(
          rawFreq,
          tz,
          JSON.stringify(nextConfig),
          nextConfig.release_weekday,
          nextConfig.release_hour,
          nextConfig.release_minute,
          nowIso,
          campaign.campaign_id
        );

      rescheduledAssignments = await recalculateFutureAssignmentsForCampaign(tx, campaign.campaign_id, {
        frequency: rawFreq,
        timeZone: tz,
        nowDate,
      });

      await recordAuditEvent({
        db: tx,
        actorType: 'admin',
        actorId: req.adminAuth.admin.admin_id,
        action: 'campaign.schedule_updated',
        targetType: 'campaign',
        targetId: campaign.campaign_id,
        metadata: {
          previous_frequency: campaign.challenge_frequency || 'weekly',
          challenge_frequency: rawFreq,
          timezone: tz,
          rescheduled_future_assignments: rescheduledAssignments,
        },
      });
    });

    const updated = await db
      .prepare('SELECT * FROM campaigns WHERE campaign_id = ?')
      .get(campaign.campaign_id);
    return res.json({
      campaign: updated,
      current_period: getPeriodBounds(nowDate, rawFreq, tz),
      rescheduled_future_assignments: rescheduledAssignments,
    });
  });

  router.get('/campaigns/:campaignId', async (req, res) => {
    const db = getDb();
    const campaign = await db
      .prepare('SELECT * FROM campaigns WHERE campaign_id = ?')
      .get(req.params.campaignId);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });

    const missions = await db
      .prepare('SELECT * FROM campaign_missions WHERE campaign_id = ? ORDER BY position ASC')
      .all(campaign.campaign_id);
    const participants = await db
      .prepare(
        `SELECT cp.cp_id, cp.added_at, p.participant_id, p.external_id, p.full_name,
                p.display_alias, p.department, p.business_unit, p.status
         FROM campaign_participants cp
         JOIN participants p ON p.participant_id = cp.participant_id
         WHERE cp.campaign_id = ? AND cp.removed_at IS NULL
         ORDER BY p.external_id ASC`
      )
      .all(campaign.campaign_id);

    res.json({ campaign, missions, participants });
  });

  router.put('/campaigns/:campaignId/missions', async (req, res) => {
    const db = getDb();
    const campaign = await db
      .prepare('SELECT * FROM campaigns WHERE campaign_id = ?')
      .get(req.params.campaignId);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });
    if (campaign.status !== 'draft') {
      return res.status(409).json({ error: 'Missions can only be modified while campaign is in draft.' });
    }

    const missionIds = Array.isArray(req.body?.mission_ids) ? req.body.mission_ids : [];
    const now = new Date().toISOString();
    try {
      await withTransaction(async (tx) => {
        await tx.prepare('DELETE FROM campaign_missions WHERE campaign_id = ?').run(campaign.campaign_id);
        let pos = 1;
        for (const mId of missionIds) {
          const pkg = getMissionPackage(String(mId));
          if (!pkg) throw Object.assign(new Error(`Unknown mission '${mId}'`), { statusCode: 400 });
          await tx
            .prepare(
              `INSERT INTO campaign_missions (cm_id, campaign_id, mission_id, mission_version, position, added_at)
               VALUES (?, ?, ?, ?, ?, ?)`
            )
            .run(`cm_${crypto.randomUUID()}`, campaign.campaign_id, pkg.id, pkg.version, pos, now);
          pos += 1;
        }
      });
      res.json({ ok: true, count: missionIds.length });
    } catch (err) {
      res.status(err.statusCode || 500).json({ error: err.message });
    }
  });

  router.put('/campaigns/:campaignId/participants', async (req, res) => {
    const db = getDb();
    const campaign = await db
      .prepare('SELECT * FROM campaigns WHERE campaign_id = ?')
      .get(req.params.campaignId);
    if (!campaign) return res.status(404).json({ error: 'Campaign not found.' });

    const participantIds = Array.isArray(req.body?.participant_ids)
      ? [...new Set(req.body.participant_ids.map(String))]
      : [];
    const enrollAllActive = Boolean(req.body?.enroll_all_active);
    const replaceExisting = req.body?.replace !== false;
    const nowDate = new Date();
    const now = nowDate.toISOString();

    await withTransaction(async (tx) => {
      const targetParticipants = enrollAllActive
        ? await tx
            .prepare(
              "SELECT participant_id, department, business_unit FROM participants WHERE organisation_id = ? AND status = 'active'"
            )
            .all(campaign.organisation_id)
        : participantIds.length > 0
        ? await tx
            .prepare(
              `SELECT participant_id, department, business_unit
               FROM participants
               WHERE organisation_id = ? AND participant_id IN (${participantIds.map(() => '?').join(',')}) AND status = 'active'`
            )
            .all(campaign.organisation_id, ...participantIds)
        : [];

      const targetIds = new Set(targetParticipants.map((p) => p.participant_id));

      // Re-enroll previously removed participants or insert new ones
      for (const p of targetParticipants) {
        const existingRow = await tx
          .prepare(
            'SELECT cp_id, removed_at FROM campaign_participants WHERE campaign_id = ? AND participant_id = ?'
          )
          .get(campaign.campaign_id, p.participant_id);
        if (existingRow) {
          if (existingRow.removed_at) {
            await tx
              .prepare('UPDATE campaign_participants SET removed_at = NULL, added_at = ? WHERE cp_id = ?')
              .run(now, existingRow.cp_id);
          }
        } else {
          await tx
            .prepare(
              'INSERT INTO campaign_participants (cp_id, campaign_id, participant_id, added_at) VALUES (?, ?, ?, ?)'
            )
            .run(`cp_${crypto.randomUUID()}`, campaign.campaign_id, p.participant_id, now);
        }
      }

      // Soft-remove deselected participants when replacing the roster
      if (replaceExisting) {
        const currentRows = await tx
          .prepare(
            'SELECT cp_id, participant_id FROM campaign_participants WHERE campaign_id = ? AND removed_at IS NULL'
          )
          .all(campaign.campaign_id);
        for (const row of currentRows) {
          if (!targetIds.has(row.participant_id)) {
            await tx
              .prepare('UPDATE campaign_participants SET removed_at = ? WHERE cp_id = ?')
              .run(now, row.cp_id);
          }
        }
      }

      // If campaign is already active, immediately create timezone-aware mission assignments for newly enrolled participants
      if (campaign.status === 'active' && targetParticipants.length > 0) {
        const missions = await tx
          .prepare('SELECT * FROM campaign_missions WHERE campaign_id = ? ORDER BY position ASC')
          .all(campaign.campaign_id);
        const orgRow = await getDefaultOrganisation(tx);
        const freq = normalizeFrequency(campaign.challenge_frequency || orgRow?.challenge_frequency, 'weekly');
        const tz = normalizeTimeZone(campaign.timezone || orgRow?.timezone, 'UTC');
        const insertAssign = tx.prepare(
          `INSERT INTO mission_assignments (
            assignment_id, campaign_id, participant_id, mission_id, mission_version, position,
            status, scheduled_release_at, released_at, due_at, period_key,
            participant_dept_snapshot, participant_bu_snapshot, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT DO NOTHING`
        );
        for (const p of targetParticipants) {
          const existingAssignments = await tx
            .prepare(
              'SELECT mission_id, period_key FROM mission_assignments WHERE campaign_id = ? AND participant_id = ?'
            )
            .all(campaign.campaign_id, p.participant_id);
          const existingMissionIds = new Set(existingAssignments.map((r) => r.mission_id));
          const usedPeriodKeys = new Set(
            existingAssignments.map((r) => r.period_key).filter(Boolean)
          );
          const missingMissions = missions.filter((m) => !existingMissionIds.has(m.mission_id));
          if (missingMissions.length === 0) continue;

          const currentPeriod = getPeriodBounds(nowDate, freq, tz);
          const slots = buildScheduleSlots({
            anchorDate: nowDate,
            frequency: freq,
            timeZone: tz,
            count: missingMissions.length,
            startAtNextPeriod: usedPeriodKeys.has(currentPeriod.period_key),
            usedPeriodKeys,
          });

          for (let idx = 0; idx < missingMissions.length; idx += 1) {
            const m = missingMissions[idx];
            const slot = slots[idx];
            await insertAssign.run(
              `asgn_${crypto.randomUUID()}`,
              campaign.campaign_id,
              p.participant_id,
              m.mission_id,
              m.mission_version,
              m.position,
              slot.is_immediate ? 'released' : 'scheduled',
              slot.scheduled_release_at,
              slot.is_immediate ? now : null,
              slot.due_at,
              slot.period_key,
              p.department || null,
              p.business_unit || null,
              now,
              now
            );
          }
        }
      }

      await recordAuditEvent({
        db: tx,
        actorType: 'admin',
        actorId: req.adminAuth.admin.admin_id,
        action: 'campaign.participants_updated',
        targetType: 'campaign',
        targetId: campaign.campaign_id,
        metadata: { enrolled_count: targetParticipants.length, enroll_all_active: enrollAllActive },
      });
    });

    const countRow = await db
      .prepare('SELECT COUNT(*) AS c FROM campaign_participants WHERE campaign_id = ? AND removed_at IS NULL')
      .get(campaign.campaign_id);
    const count = Number(countRow?.c || 0);
    res.json({ ok: true, enrolled_count: count });
  });

  router.post('/campaigns/:campaignId/transition', async (req, res) => {
    const action = String(req.body?.action || '').toLowerCase();
    const allowedTransitions = {
      launch: { from: ['draft'], to: 'active', col: 'launched_at' },
      pause: { from: ['active'], to: 'paused', col: 'paused_at' },
      resume: { from: ['paused'], to: 'active', col: 'resumed_at' },
      complete: { from: ['active', 'paused'], to: 'completed', col: 'completed_at' },
      archive: { from: ['completed', 'draft'], to: 'archived', col: 'archived_at' },
    };

    const rule = allowedTransitions[action];
    if (!rule) {
      return res.status(400).json({ error: 'Invalid transition action.' });
    }

    try {
      const updated = await withTransaction(async (tx) => {
        const campaign = await tx
          .prepare('SELECT * FROM campaigns WHERE campaign_id = ?')
          .get(req.params.campaignId);
        if (!campaign) throw Object.assign(new Error('Campaign not found.'), { statusCode: 404 });
        if (!rule.from.includes(campaign.status)) {
          throw Object.assign(
            new Error(`Cannot ${action} a campaign currently in '${campaign.status}' status.`),
            { statusCode: 409 }
          );
        }

        const now = new Date();
        const nowIso = now.toISOString();

        if (action === 'launch') {
          const missions = await tx
            .prepare('SELECT * FROM campaign_missions WHERE campaign_id = ? ORDER BY position ASC')
            .all(campaign.campaign_id);
          if (missions.length === 0) {
            throw Object.assign(new Error('Add at least one mission before launching a campaign.'), {
              statusCode: 400,
            });
          }

          let participants = await tx
            .prepare(
              `SELECT p.participant_id, p.department, p.business_unit
               FROM campaign_participants cp
               JOIN participants p ON p.participant_id = cp.participant_id
               WHERE cp.campaign_id = ? AND cp.removed_at IS NULL AND p.status = 'active'`
            )
            .all(campaign.campaign_id);

          // Auto-enroll all active org participants if none were explicitly selected yet
          if (participants.length === 0) {
            const activeOrgParticipants = await tx
              .prepare(
                "SELECT participant_id, department, business_unit FROM participants WHERE organisation_id = ? AND status = 'active'"
              )
              .all(campaign.organisation_id);
            const enrollStmt = tx.prepare(
              'INSERT INTO campaign_participants (cp_id, campaign_id, participant_id, added_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING'
            );
            for (const p of activeOrgParticipants) {
              await enrollStmt.run(`cp_${crypto.randomUUID()}`, campaign.campaign_id, p.participant_id, nowIso);
            }
            participants = activeOrgParticipants;
          }

          const orgRow = await getDefaultOrganisation(tx);
          const freq = normalizeFrequency(campaign.challenge_frequency || orgRow?.challenge_frequency, 'weekly');
          const tz = normalizeTimeZone(campaign.timezone || orgRow?.timezone, 'UTC');

          const insertAssign = tx.prepare(
            `INSERT INTO mission_assignments (
              assignment_id, campaign_id, participant_id, mission_id, mission_version, position,
              status, scheduled_release_at, released_at, due_at, period_key,
              participant_dept_snapshot, participant_bu_snapshot, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT DO NOTHING`
          );

          for (const p of participants) {
            const slots = buildScheduleSlots({
              anchorDate: now,
              frequency: freq,
              timeZone: tz,
              count: missions.length,
              startAtNextPeriod: false,
              usedPeriodKeys: new Set(),
            });

            for (let idx = 0; idx < missions.length; idx += 1) {
              const m = missions[idx];
              const slot = slots[idx];

              await insertAssign.run(
                `asgn_${crypto.randomUUID()}`,
                campaign.campaign_id,
                p.participant_id,
                m.mission_id,
                m.mission_version,
                m.position,
                slot.is_immediate ? 'released' : 'scheduled',
                slot.scheduled_release_at,
                slot.is_immediate ? nowIso : null,
                slot.due_at,
                slot.period_key,
                p.department || null,
                p.business_unit || null,
                nowIso,
                nowIso
              );
            }
          }
        }

        await tx
          .prepare(`UPDATE campaigns SET status = ?, ${rule.col} = ?, updated_at = ? WHERE campaign_id = ?`)
          .run(rule.to, nowIso, nowIso, campaign.campaign_id);

        await recordAuditEvent({
          db: tx,
          actorType: 'admin',
          actorId: req.adminAuth.admin.admin_id,
          action: `campaign.${action}`,
          targetType: 'campaign',
          targetId: campaign.campaign_id,
          metadata: { from: campaign.status, to: rule.to },
        });

        return tx.prepare('SELECT * FROM campaigns WHERE campaign_id = ?').get(campaign.campaign_id);
      });

      return res.json({ campaign: updated });
    } catch (err) {
      return res.status(err.statusCode || 500).json({ error: err.message });
    }
  });

  // --- Campaign Analytics & Reconciled CSV Export ---
  async function computeCampaignAnalytics(db, campaignId) {
    const campaign = await db.prepare('SELECT * FROM campaigns WHERE campaign_id = ?').get(campaignId);
    if (!campaign) return null;

    const assignments = await db
      .prepare(
        `SELECT ma.*, p.external_id, p.full_name, p.display_alias,
                a.status AS attempt_status, a.normalized_score, a.raw_score, a.completed_at AS attempt_completed_at,
                (SELECT COUNT(*) FROM submissions s WHERE s.attempt_id = a.attempt_id) AS submission_count
         FROM mission_assignments ma
         JOIN participants p ON p.participant_id = ma.participant_id
         LEFT JOIN attempts a ON a.attempt_id = ma.attempt_id
         WHERE ma.campaign_id = ?`
      )
      .all(campaignId);

    const totalAssignments = assignments.length;
    const participated = assignments.filter((r) => Number(r.submission_count || 0) > 0).length;
    const completedRows = assignments.filter((r) => r.attempt_status === 'completed');
    const completed = completedRows.length;
    const avgScore =
      completed > 0
        ? Math.round(
            (completedRows.reduce((acc, r) => acc + Number(r.normalized_score || 0), 0) / completed) *
              10
          ) / 10
        : null;

    // Departmental breakdown using immutable snapshots
    const deptMap = new Map();
    for (const r of assignments) {
      const dept = r.participant_dept_snapshot || 'Unassigned';
      if (!deptMap.has(dept)) {
        deptMap.set(dept, { department: dept, assigned: 0, participated: 0, completed: 0, scoreSum: 0 });
      }
      const d = deptMap.get(dept);
      d.assigned += 1;
      if (Number(r.submission_count || 0) > 0) d.participated += 1;
      if (r.attempt_status === 'completed') {
        d.completed += 1;
        d.scoreSum += Number(r.normalized_score || 0);
      }
    }

    const departments = Array.from(deptMap.values()).map((d) => ({
      department: d.department,
      assigned: d.assigned,
      participated: d.participated,
      completed: d.completed,
      completion_rate: d.assigned > 0 ? Math.round((d.completed / d.assigned) * 1000) / 10 : 0,
      avg_score: d.completed > 0 ? Math.round((d.scoreSum / d.completed) * 10) / 10 : null,
    }));

    // Mission-level insights
    const missionMap = new Map();
    for (const r of assignments) {
      if (!missionMap.has(r.mission_id)) {
        missionMap.set(r.mission_id, {
          mission_id: r.mission_id,
          mission_version: r.mission_version,
          assigned: 0,
          participated: 0,
          completed: 0,
          scoreSum: 0,
        });
      }
      const m = missionMap.get(r.mission_id);
      m.assigned += 1;
      if (Number(r.submission_count || 0) > 0) m.participated += 1;
      if (r.attempt_status === 'completed') {
        m.completed += 1;
        m.scoreSum += Number(r.normalized_score || 0);
      }
    }

    const missions = Array.from(missionMap.values()).map((m) => ({
      mission_id: m.mission_id,
      mission_version: m.mission_version,
      assigned: m.assigned,
      participated: m.participated,
      completed: m.completed,
      completion_rate: m.assigned > 0 ? Math.round((m.completed / m.assigned) * 1000) / 10 : 0,
      avg_score: m.completed > 0 ? Math.round((m.scoreSum / m.completed) * 10) / 10 : null,
    }));

    return {
      campaign,
      executive_summary: {
        total_assignments: totalAssignments,
        participated,
        completed,
        participation_rate:
          totalAssignments > 0 ? Math.round((participated / totalAssignments) * 1000) / 10 : 0,
        completion_rate:
          totalAssignments > 0 ? Math.round((completed / totalAssignments) * 1000) / 10 : 0,
        avg_score: avgScore,
      },
      departments,
      missions,
      rows: assignments,
    };
  }

  router.get('/campaigns/:campaignId/analytics', async (req, res) => {
    const db = getDb();
    const report = await computeCampaignAnalytics(db, req.params.campaignId);
    if (!report) return res.status(404).json({ error: 'Campaign not found.' });
    res.json({
      campaign: report.campaign,
      executive_summary: report.executive_summary,
      departments: report.departments,
      missions: report.missions,
    });
  });

  router.get('/campaigns/:campaignId/export.csv', async (req, res) => {
    const db = getDb();
    const report = await computeCampaignAnalytics(db, req.params.campaignId);
    if (!report) return res.status(404).json({ error: 'Campaign not found.' });

    await recordAuditEvent({
      db,
      actorType: 'admin',
      actorId: req.adminAuth.admin.admin_id,
      action: 'analytics.exported_csv',
      targetType: 'campaign',
      targetId: req.params.campaignId,
      metadata: { row_count: report.rows.length },
    });

    const csv = toCsv(
      [
        'external_id',
        'department',
        'business_unit',
        'mission_id',
        'mission_version',
        'assignment_status',
        'attempt_status',
        'normalized_score',
        'completed_at',
      ],
      report.rows.map((r) => ({
        external_id: r.external_id,
        department: r.participant_dept_snapshot || '',
        business_unit: r.participant_bu_snapshot || '',
        mission_id: r.mission_id,
        mission_version: r.mission_version,
        assignment_status: r.status,
        attempt_status: r.attempt_status || 'not_started',
        normalized_score: r.attempt_status === 'completed' ? r.normalized_score : '',
        completed_at: r.attempt_completed_at || '',
      }))
    );

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="campaign-${req.params.campaignId}-report.csv"`
    );
    res.send(csv);
  });

  // --- Audit Log & Integrity Check ---
  router.get('/audit-events', async (req, res) => {
    const data = await listAuditEvents({
      limit: Number(req.query.limit) || 100,
      offset: Number(req.query.offset) || 0,
      action: req.query.action ? String(req.query.action) : null,
      actorId: req.query.actor_id ? String(req.query.actor_id) : null,
    });
    res.json(data);
  });

  router.get('/audit-events/verify', async (_req, res) => {
    res.json(await verifyAuditChain());
  });

  // --- Retention Policies ---
  router.get('/retention-policies', async (_req, res) => {
    const db = getDb();
    const policies = await db.prepare('SELECT * FROM retention_policies ORDER BY data_class ASC').all();
    res.json({ policies });
  });

  router.patch('/retention-policies/:policyId', async (req, res) => {
    const db = getDb();
    const existing = await db
      .prepare('SELECT * FROM retention_policies WHERE policy_id = ?')
      .get(req.params.policyId);
    if (!existing) return res.status(404).json({ error: 'Retention policy not found.' });

    const retentionDays =
      req.body?.retention_days === null || req.body?.retention_days === ''
        ? null
        : Number(req.body?.retention_days);
    if (retentionDays !== null && (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650)) {
      return res.status(400).json({ error: 'retention_days must be an integer between 1 and 3650, or null.' });
    }
    const policyNote =
      req.body?.policy_note !== undefined ? String(req.body.policy_note || '') : existing.policy_note;
    const now = new Date().toISOString();

    await db
      .prepare('UPDATE retention_policies SET retention_days = ?, policy_note = ?, updated_at = ? WHERE policy_id = ?')
      .run(retentionDays, policyNote, now, existing.policy_id);

    await recordAuditEvent({
      db,
      actorType: 'admin',
      actorId: req.adminAuth.admin.admin_id,
      action: 'retention_policy.updated',
      targetType: 'retention_policy',
      targetId: existing.policy_id,
      metadata: { data_class: existing.data_class, retention_days: retentionDays },
    });

    res.json({
      policy: await db.prepare('SELECT * FROM retention_policies WHERE policy_id = ?').get(existing.policy_id),
    });
  });

  // --- Online PostgreSQL Backups ---
  router.get('/backups', (_req, res) => {
    res.json({ backups: listBackups() });
  });

  router.post('/backups', async (req, res) => {
    try {
      const label = req.body?.label ? String(req.body.label) : 'admin';
      const backup = await createOnlineBackup(label);
      await recordAuditEvent({
        actorType: 'admin',
        actorId: req.adminAuth.admin.admin_id,
        action: 'backup.created',
        targetType: 'database',
        targetId: backup.filename,
        metadata: { size_bytes: backup.size_bytes },
      });
      res.status(201).json({ backup });
    } catch (err) {
      res.status(500).json({ error: err.message || 'Backup failed.' });
    }
  });

  // --- Google OIDC Configuration Status (for Admin Settings) ---
  router.get('/oidc-config', (req, res) => {
    const clientId = process.env.BAITQUEST_OIDC_GOOGLE_CLIENT_ID?.trim() || '';
    const hasSecret = Boolean(process.env.BAITQUEST_OIDC_GOOGLE_CLIENT_SECRET?.trim());
    const explicitRedirect = process.env.BAITQUEST_OIDC_GOOGLE_REDIRECT_URI?.trim() || '';
    const detectedCallback = `${getBaseUrl(req)}/api/player/oidc/google/callback`;

    res.json({
      google_oidc_configured: Boolean(clientId && hasSecret),
      has_client_id: Boolean(clientId),
      has_client_secret: hasSecret,
      configured_redirect_uri: explicitRedirect || null,
      active_callback_uri: explicitRedirect || detectedCallback,
      session_secret_configured: Boolean(process.env.BAITQUEST_SESSION_SECRET?.trim()),
    });
  });

  function round1(n) {
    return Math.round(Number(n || 0) * 10) / 10;
  }

  function percentile(sortedAsc, p) {
    if (!sortedAsc.length) return 0;
    const idx = (sortedAsc.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return round1(sortedAsc[lo]);
    return round1(sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (idx - lo));
  }

  function isoWeekKey(isoString) {
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return null;
    const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    const dayNum = utc.getUTCDay() || 7;
    utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((utc - yearStart) / 86400000 + 1) / 7);
    return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  }

  async function buildEcosystemBenchmarks(db) {
    const catalog = listPublicMissions();
    const missionMap = new Map(catalog.map((m) => [m.id, m]));

    const [
      orgsActiveRow,
      totalOrgsRow,
      activeParticipantsRow,
      claimedParticipantsRow,
      totalCampaignsRow,
      totalAssignmentsRow,
      completedAssignmentsRow,
      completedAttempts,
      orgAssignRows,
    ] = await Promise.all([
      db
        .prepare("SELECT COUNT(DISTINCT organisation_id) AS c FROM participants WHERE status = 'active'")
        .get(),
      db.prepare('SELECT COUNT(*) AS c FROM organisations').get(),
      db.prepare("SELECT COUNT(*) AS c FROM participants WHERE status = 'active'").get(),
      db
        .prepare(
          `SELECT COUNT(DISTINCT p.participant_id) AS c
           FROM participants p
           JOIN participant_identities pi ON pi.participant_id = p.participant_id
           WHERE p.status = 'active'`
        )
        .get(),
      db.prepare("SELECT COUNT(*) AS c FROM campaigns WHERE status != 'archived'").get(),
      db.prepare('SELECT COUNT(*) AS c FROM mission_assignments').get(),
      db.prepare("SELECT COUNT(*) AS c FROM mission_assignments WHERE status = 'completed'").get(),
      db
        .prepare(
          `SELECT a.mission_id, a.normalized_score, a.created_at, a.completed_at,
                  p.organisation_id, p.department
           FROM attempts a
           LEFT JOIN participants p ON p.participant_id = a.participant_id
           WHERE a.status = 'completed' AND COALESCE(a.mode, 'official') = 'official'`
        )
        .all(),
      db
        .prepare(
          `SELECT c.organisation_id,
                  COUNT(*) AS total_a,
                  SUM(CASE WHEN ma.status = 'completed' THEN 1 ELSE 0 END) AS done_a
           FROM mission_assignments ma
           JOIN campaigns c ON c.campaign_id = ma.campaign_id
           GROUP BY c.organisation_id`
        )
        .all(),
    ]);

    const orgsActive = Number(orgsActiveRow?.c || 0);
    const totalOrgs = Number(totalOrgsRow?.c || 0);
    const activeParticipants = Number(activeParticipantsRow?.c || 0);
    const claimedParticipants = Number(claimedParticipantsRow?.c || 0);
    const totalCampaigns = Number(totalCampaignsRow?.c || 0);
    const totalAssignments = Number(totalAssignmentsRow?.c || 0);
    const completedAssignments = Number(completedAssignmentsRow?.c || 0);

    if (orgsActive < 5 || activeParticipants < 15) {
      return {
        k_anonymity_met: false,
        min_orgs: 5,
        min_participants: 15,
        summary: {
          orgs_active: orgsActive,
          total_orgs: totalOrgs,
          active_participants: activeParticipants,
          claimed_participants: claimedParticipants,
          total_campaigns: totalCampaigns,
          total_assignments: totalAssignments,
          completed_assignments: completedAssignments,
        },
        message: 'Ecosystem benchmarks require at least 5 active organisations and 15 active participants to preserve anonymity.',
      };
    }

    const scores = completedAttempts
      .map((a) => Number(a.normalized_score || 0))
      .sort((x, y) => x - y);
    const totalCompleted = scores.length;
    const avgScore =
      totalCompleted > 0
        ? round1(scores.reduce((acc, v) => acc + v, 0) / totalCompleted)
        : 0;
    const passCount = scores.filter((s) => s >= 70).length;
    const passRatePct = totalCompleted > 0 ? round1((passCount / totalCompleted) * 100) : 0;

    let durSum = 0;
    let durCount = 0;
    for (const a of completedAttempts) {
      if (a.created_at && a.completed_at) {
        const secs = (new Date(a.completed_at).getTime() - new Date(a.created_at).getTime()) / 1000;
        if (Number.isFinite(secs) && secs >= 1 && secs <= 3600) {
          durSum += secs;
          durCount += 1;
        }
      }
    }

    const bandsDef = [
      { key: 'critical', label: 'Needs Urgent Coaching (<50%)', min: 0, max: 49.999 },
      { key: 'developing', label: 'Developing (50–69%)', min: 50, max: 69.999 },
      { key: 'proficient', label: 'Proficient (70–84%)', min: 70, max: 84.999 },
      { key: 'resilient', label: 'Resilient (85–100%)', min: 85, max: 100.001 },
    ];
    const scoreBands = bandsDef.map((b) => {
      const count = scores.filter((s) => s >= b.min && s <= b.max).length;
      return {
        key: b.key,
        label: b.label,
        count,
        pct: totalCompleted > 0 ? round1((count / totalCompleted) * 100) : 0,
      };
    });

    // Strictly anonymized per-org rollups (never exposing organisation_id or name)
    const orgScoresMap = new Map();
    for (const a of completedAttempts) {
      if (!a.organisation_id) continue;
      if (!orgScoresMap.has(a.organisation_id)) {
        orgScoresMap.set(a.organisation_id, { sum: 0, count: 0 });
      }
      const entry = orgScoresMap.get(a.organisation_id);
      entry.sum += Number(a.normalized_score || 0);
      entry.count += 1;
    }
    const orgAvgScores = [...orgScoresMap.values()]
      .map((v) => v.sum / v.count)
      .sort((x, y) => x - y);

    const orgCompletionRates = orgAssignRows
      .filter((r) => Number(r.total_a || 0) > 0)
      .map((r) => (Number(r.done_a || 0) / Number(r.total_a)) * 100)
      .sort((x, y) => x - y);

    const MIN_K_ORGS = 3;
    const kMet = orgAvgScores.length >= MIN_K_ORGS;
    const organisationQuartiles = {
      k_anonymity_met: kMet,
      min_orgs_required: MIN_K_ORGS,
      organisations_measured: orgAvgScores.length,
      top_quartile_avg_score: kMet ? percentile(orgAvgScores, 0.75) : null,
      median_org_avg_score: kMet ? percentile(orgAvgScores, 0.5) : null,
      bottom_quartile_avg_score: kMet ? percentile(orgAvgScores, 0.25) : null,
      median_org_completion_rate_pct:
        orgCompletionRates.length >= MIN_K_ORGS ? percentile(orgCompletionRates, 0.5) : null,
    };

    // Mission-level anonymized benchmarks
    const byMission = new Map();
    for (const a of completedAttempts) {
      if (!byMission.has(a.mission_id)) {
        byMission.set(a.mission_id, { sum: 0, count: 0, pass: 0 });
      }
      const m = byMission.get(a.mission_id);
      const sc = Number(a.normalized_score || 0);
      m.sum += sc;
      m.count += 1;
      if (sc >= 70) m.pass += 1;
    }
    const missionBenchmarks = [...byMission.entries()]
      .map(([missionId, stats]) => {
        const meta = missionMap.get(missionId);
        return {
          mission_id: missionId,
          title: meta?.title || missionId,
          difficulty: meta?.difficulty || 'standard',
          attempts: stats.count,
          avg_score: round1(stats.sum / stats.count),
          pass_rate_pct: round1((stats.pass / stats.count) * 100),
        };
      })
      .sort((a, b) => a.avg_score - b.avg_score || b.attempts - a.attempts);

    const hardestMissions = missionBenchmarks.slice(0, 8);
    const strongestMissions = [...missionBenchmarks]
      .sort((a, b) => b.avg_score - a.avg_score || b.attempts - a.attempts)
      .slice(0, 8);

    // Cross-org department benchmarks (only shown when >= 2 orgs AND >= 5 attempts for privacy)
    const byDept = new Map();
    for (const a of completedAttempts) {
      const dept = String(a.department || '').trim();
      if (!dept) continue;
      const key = dept.toLowerCase();
      if (!byDept.has(key)) {
        byDept.set(key, { label: dept, orgs: new Set(), sum: 0, count: 0, pass: 0 });
      }
      const d = byDept.get(key);
      if (a.organisation_id) d.orgs.add(a.organisation_id);
      const sc = Number(a.normalized_score || 0);
      d.sum += sc;
      d.count += 1;
      if (sc >= 70) d.pass += 1;
    }
    const departmentBenchmarks = [...byDept.values()]
      .filter((d) => d.orgs.size >= 2 && d.count >= 5)
      .map((d) => ({
        department: d.label,
        attempts: d.count,
        avg_score: round1(d.sum / d.count),
        pass_rate_pct: round1((d.pass / d.count) * 100),
      }))
      .sort((a, b) => a.avg_score - b.avg_score);

    // Weekly trend (last 12 ISO weeks)
    const byWeek = new Map();
    for (const a of completedAttempts) {
      const wk = isoWeekKey(a.completed_at || a.created_at);
      if (!wk) continue;
      if (!byWeek.has(wk)) byWeek.set(wk, { sum: 0, count: 0, pass: 0 });
      const w = byWeek.get(wk);
      const sc = Number(a.normalized_score || 0);
      w.sum += sc;
      w.count += 1;
      if (sc >= 70) w.pass += 1;
    }
    const weeklyTrends = [...byWeek.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-12)
      .map(([week, stats]) => ({
        week,
        attempts: stats.count,
        avg_score: round1(stats.sum / stats.count),
        pass_rate_pct: round1((stats.pass / stats.count) * 100),
      }));

    return {
      generated_at: new Date().toISOString(),
      privacy_notice:
        'Strictly anonymized cross-organisation ecosystem metrics. Contains zero PII, zero participant emails, and zero organisation names or identifiers. Organisation quartile bands require at least 3 participating organisations (k-anonymity).',
      summary: {
        organisations_total: totalOrgs,
        organisations_participating: orgsActive,
        organisations_with_completions: orgAvgScores.length,
        active_participants: activeParticipants,
        claimed_participants: claimedParticipants,
        claim_rate_pct:
          activeParticipants > 0 ? round1((claimedParticipants / activeParticipants) * 100) : 0,
        total_campaigns: totalCampaigns,
        catalog_missions_count: catalog.length,
        total_assignments: totalAssignments,
        completed_assignments: completedAssignments,
        completion_rate_pct:
          totalAssignments > 0 ? round1((completedAssignments / totalAssignments) * 100) : 0,
        completed_attempts: totalCompleted,
        average_score: avgScore,
        median_score: percentile(scores, 0.5),
        p25_score: percentile(scores, 0.25),
        p75_score: percentile(scores, 0.75),
        p90_score: percentile(scores, 0.9),
        pass_rate_pct: passRatePct,
        avg_duration_seconds: durCount > 0 ? Math.round(durSum / durCount) : 0,
      },
      score_bands: scoreBands,
      organisation_quartiles: organisationQuartiles,
      hardest_missions: hardestMissions,
      strongest_missions: strongestMissions,
      mission_benchmarks: missionBenchmarks,
      department_benchmarks: departmentBenchmarks,
      weekly_trends: weeklyTrends,
    };
  }

  // Strictly anonymized cross-organisation ecosystem benchmarks (Platform Admin only)
  router.get('/ecosystem-benchmarks', async (_req, res) => {
    const db = getDb();
    res.json(await buildEcosystemBenchmarks(db));
  });

  router.get('/ecosystem-benchmarks/export.csv', async (_req, res) => {
    const db = getDb();
    const report = await buildEcosystemBenchmarks(db);
    const rows = [
      {
        section: 'SUMMARY',
        item: 'Participating Organisations',
        attempts: report.summary.organisations_participating,
        avg_score: report.summary.average_score,
        pass_rate_pct: report.summary.pass_rate_pct,
        notes: `Total learners: ${report.summary.active_participants}; Completion rate: ${report.summary.completion_rate_pct}%`,
      },
      {
        section: 'SUMMARY',
        item: 'Score Percentiles (p25 / median / p75 / p90)',
        attempts: report.summary.completed_attempts,
        avg_score: report.summary.median_score,
        pass_rate_pct: report.summary.pass_rate_pct,
        notes: `p25=${report.summary.p25_score}, p50=${report.summary.median_score}, p75=${report.summary.p75_score}, p90=${report.summary.p90_score}`,
      },
      ...report.mission_benchmarks.map((m) => ({
        section: 'MISSION',
        item: `${m.title} (${m.mission_id})`,
        attempts: m.attempts,
        avg_score: m.avg_score,
        pass_rate_pct: m.pass_rate_pct,
        notes: `Difficulty: ${m.difficulty}`,
      })),
      ...report.weekly_trends.map((w) => ({
        section: 'WEEKLY_TREND',
        item: w.week,
        attempts: w.attempts,
        avg_score: w.avg_score,
        pass_rate_pct: w.pass_rate_pct,
        notes: 'ISO week rollup',
      })),
    ];
    const csv = toCsv(['section', 'item', 'attempts', 'avg_score', 'pass_rate_pct', 'notes'], rows);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="cyberquest-ecosystem-benchmarks-${new Date().toISOString().slice(0, 10)}.csv"`
    );
    res.send(csv);
  });

  return router;
}

const GOOGLE_OIDC_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_OIDC_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_OIDC_TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo';
const OIDC_STATE_COOKIE = 'bq_oidc_state_nonce';
const OIDC_TX_TTL_MS = 10 * 60 * 1000;

function getGoogleOidcRedirectUri(req) {
  const configured = process.env.BAITQUEST_OIDC_GOOGLE_REDIRECT_URI?.trim();
  if (configured) return configured;
  return `${getBaseUrl(req)}/api/player/oidc/google/callback`;
}

function renderOidcResultPage({ success, error = null }) {
  const safeError = error ? String(error).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c])) : '';
  const target = success ? '/player/' : `/player/?auth_error=${encodeURIComponent(error || 'Sign-in failed')}`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>CyberQuest Sign-In</title>
  <meta http-equiv="refresh" content="1;url=${target}" />
</head>
<body style="font-family:'DM Sans',system-ui,sans-serif;background:#0B1220;color:#F8FAFC;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:1.5rem">
  <div style="max-width:420px;background:#111C30;border:1px solid #24324B;border-top:4px solid #E8A33D;border-radius:14px;padding:1.75rem;text-align:center">
    <h1 style="font-size:1.15rem;margin:0 0 0.5rem">${success ? 'Signed in to CyberQuest' : 'Sign-in could not be completed'}</h1>
    <p style="color:#C9D3E3;font-size:0.9rem;margin:0 0 1rem">${success ? 'Redirecting you to your missions…' : safeError}</p>
    <a href="${target}" style="color:#14B8A6;font-size:0.9rem;font-weight:600">Continue to CyberQuest</a>
  </div>
</body>
</html>`;
}

export function createPlayerRouter() {
  const router = wrapAsyncRouter(express.Router());

  async function prepareGoogleOidcStart(req, res, inviteTokenRaw) {
    const clientId = process.env.BAITQUEST_OIDC_GOOGLE_CLIENT_ID?.trim();
    const clientSecret = process.env.BAITQUEST_OIDC_GOOGLE_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      throw Object.assign(new Error('Google Sign-In is not configured on this server yet.'), {
        statusCode: 503,
      });
    }

    const inviteToken = inviteTokenRaw ? String(inviteTokenRaw).trim() : '';
    const db = getDb();
    let invitationTokenHash = 'SIGNIN';

    if (inviteToken) {
      const tokenHash = sha256Hex(inviteToken);
      const inv = await db
        .prepare(
          `SELECT i.invitation_id, i.expires_at, i.consumed_at, i.revoked_at, p.status AS participant_status
           FROM participant_invitations i
           JOIN participants p ON p.participant_id = i.participant_id
           WHERE i.token_hash = ?`
        )
        .get(tokenHash);
      if (
        !inv ||
        inv.consumed_at ||
        inv.revoked_at ||
        inv.participant_status !== 'active' ||
        new Date(inv.expires_at).getTime() <= Date.now()
      ) {
        throw Object.assign(new Error('Invitation link is invalid or has expired.'), {
          statusCode: 400,
        });
      }
      invitationTokenHash = tokenHash;
    }

    const state = crypto.randomBytes(24).toString('base64url');
    const nonce = crypto.randomBytes(24).toString('base64url');
    const browserNonce = crypto.randomBytes(24).toString('base64url');
    const now = new Date();
    const expiresAt = new Date(now.getTime() + OIDC_TX_TTL_MS).toISOString();
    const txId = `oidc_${crypto.randomUUID()}`;

    // Store browser-bound hash in redirect_back field to bind CSRF state to this browser
    await db
      .prepare(
        `INSERT INTO oidc_transactions (
          transaction_id, state, nonce, invitation_token_hash, redirect_back, created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(txId, state, nonce, invitationTokenHash, sha256Hex(browserNonce), now.toISOString(), expiresAt);

    const isHttps = isHttpsRequest(req);
    res.cookie(OIDC_STATE_COOKIE, browserNonce, {
      httpOnly: true,
      secure: isHttps,
      sameSite: 'lax',
      path: '/',
      maxAge: OIDC_TX_TTL_MS,
    });

    const redirectUri = getGoogleOidcRedirectUri(req);
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      nonce,
      prompt: 'select_account',
    });

    return {
      authorizeUrl: `${GOOGLE_OIDC_AUTHORIZE_URL}?${params.toString()}`,
      redirectUri,
    };
  }

  function redirectOidcError(res, message) {
    const safeMsg = String(message || 'Sign-in could not be completed.').slice(0, 240);
    return res.redirect(302, `/player/?auth_error=${encodeURIComponent(safeMsg)}`);
  }

  // First-party top-level GET redirect start (ensures browser sets SameSite=Lax cookie reliably)
  router.get('/oidc/google/start', async (req, res) => {
    try {
      const inviteToken = typeof req.query.invite_token === 'string' ? req.query.invite_token : '';
      const { authorizeUrl } = await prepareGoogleOidcStart(req, res, inviteToken);
      return res.redirect(302, authorizeUrl);
    } catch (err) {
      return redirectOidcError(res, err.message);
    }
  });

  // Start Google OIDC flow via JSON API (for programmatic callers)
  router.post('/oidc/google/start', async (req, res) => {
    try {
      const inviteToken = req.body?.invite_token ? String(req.body.invite_token) : '';
      const { authorizeUrl, redirectUri } = await prepareGoogleOidcStart(req, res, inviteToken);
      return res.json({
        url: authorizeUrl,
        auth_url: authorizeUrl,
        redirect_uri: redirectUri,
      });
    } catch (err) {
      return res.status(err.statusCode || 500).json({ error: err.message });
    }
  });

  // Google OIDC Callback
  router.get('/oidc/google/callback', async (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const oauthErr = typeof req.query.error === 'string' ? req.query.error : '';
    const browserNonce = req.cookies?.[OIDC_STATE_COOKIE] || '';

    const isHttps = isHttpsRequest(req);
    res.clearCookie(OIDC_STATE_COOKIE, {
      httpOnly: true,
      secure: isHttps,
      sameSite: 'lax',
      path: '/',
    });

    if (oauthErr) {
      return redirectOidcError(res, `Google sign-in cancelled (${oauthErr}).`);
    }
    if (!code || !state) {
      return redirectOidcError(res, 'Missing OAuth code or state.');
    }

    const clientId = process.env.BAITQUEST_OIDC_GOOGLE_CLIENT_ID?.trim();
    const clientSecret = process.env.BAITQUEST_OIDC_GOOGLE_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      return redirectOidcError(res, 'Google OIDC is not configured on this server.');
    }

    const db = getDb();
    const txRow = await db.prepare('SELECT * FROM oidc_transactions WHERE state = ?').get(state);
    if (
      !txRow ||
      txRow.consumed_at ||
      new Date(txRow.expires_at).getTime() <= Date.now() ||
      !browserNonce ||
      txRow.redirect_back !== sha256Hex(browserNonce)
    ) {
      console.warn('[OIDC callback validation failed]', {
        hasTx: Boolean(txRow),
        consumed: Boolean(txRow?.consumed_at),
        expired: txRow ? new Date(txRow.expires_at).getTime() <= Date.now() : false,
        hasBrowserNonce: Boolean(browserNonce),
        nonceMatches: Boolean(txRow && browserNonce && txRow.redirect_back === sha256Hex(browserNonce)),
      });
      return redirectOidcError(res, 'Sign-in session expired or invalid. Please try again.');
    }

    // Consume transaction immediately to prevent replay
    const consumeTx = await db
      .prepare('UPDATE oidc_transactions SET consumed_at = ? WHERE transaction_id = ? AND consumed_at IS NULL')
      .run(new Date().toISOString(), txRow.transaction_id);
    if (consumeTx.changes === 0) {
      return redirectOidcError(res, 'Sign-in transaction already used. Please try again.');
    }

    try {
      const tokenResp = await fetch(GOOGLE_OIDC_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: getGoogleOidcRedirectUri(req),
        }),
      });
      const tokenJson = await tokenResp.json().catch(() => ({}));
      if (!tokenResp.ok || !tokenJson.id_token) {
        return redirectOidcError(res, 'Could not exchange Google authorization code.');
      }

      // Validate ID token signature, audience, issuer, expiry, nonce, and verified_email
      const infoResp = await fetch(
        `${GOOGLE_OIDC_TOKENINFO_URL}?id_token=${encodeURIComponent(tokenJson.id_token)}`
      );
      const claims = await infoResp.json().catch(() => ({}));
      const validIssuer = claims.iss === 'https://accounts.google.com' || claims.iss === 'accounts.google.com';
      const emailVerified = claims.email_verified === true || claims.email_verified === 'true';
      const expOk = Number(claims.exp || 0) * 1000 > Date.now();

      if (!infoResp.ok || !validIssuer || claims.aud !== clientId || !expOk || claims.nonce !== txRow.nonce || !claims.sub || !emailVerified || !claims.email) {
        return redirectOidcError(res, 'Google identity verification failed.');
      }

      const verifiedSub = String(claims.sub);
      const verifiedEmail = String(claims.email).trim().toLowerCase();
      const canonicalIssuer = 'https://accounts.google.com';

      const session = await withTransaction(async (tx) => {
        const now = new Date().toISOString();

        const claimInvitationRow = async (inv) => {
          if (
            !inv ||
            inv.consumed_at ||
            inv.revoked_at ||
            inv.participant_status !== 'active' ||
            new Date(inv.expires_at).getTime() <= Date.now()
          ) {
            throw Object.assign(new Error('Invitation is no longer valid.'), { statusCode: 400 });
          }

          // Enforce email binding if present
          if (inv.email_hash && sha256Hex(verifiedEmail) !== inv.email_hash) {
            await recordAuditEvent({
              db: tx,
              actorType: 'anonymous',
              actorId: 'oidc_claim',
              action: 'invitation.claim_failed',
              targetType: 'participant_invitation',
              targetId: inv.invitation_id,
              outcome: 'failure',
              metadata: { reason: 'oidc_email_mismatch' },
            });
            throw Object.assign(
              new Error('Your Google account email does not match the intended invitation recipient.'),
              { statusCode: 403 }
            );
          }

          // Enforce optional org domain whitelist
          if (inv.domain_whitelist && String(inv.domain_whitelist).trim()) {
            const allowedDomains = String(inv.domain_whitelist)
              .split(',')
              .map((d) => d.trim().toLowerCase())
              .filter(Boolean);
            const emailDomain = verifiedEmail.split('@')[1] || '';
            if (allowedDomains.length > 0 && !allowedDomains.includes(emailDomain)) {
              throw Object.assign(
                new Error('Your email domain is not permitted by this organisation.'),
                { statusCode: 403 }
              );
            }
          }

          // Prevent hijacking an existing identity link
          const existingSub = await tx
            .prepare('SELECT participant_id FROM participant_identities WHERE provider = ? AND issuer = ? AND subject = ?')
            .get('google', canonicalIssuer, verifiedSub);
          if (existingSub && existingSub.participant_id !== inv.participant_id) {
            throw Object.assign(
              new Error('This Google account is already linked to another participant record.'),
              { statusCode: 409 }
            );
          }

          const consumeInv = await tx
            .prepare('UPDATE participant_invitations SET consumed_at = ? WHERE invitation_id = ? AND consumed_at IS NULL')
            .run(now, inv.invitation_id);
          if (consumeInv.changes === 0) {
            throw Object.assign(new Error('Invitation was already claimed.'), { statusCode: 409 });
          }

          if (!existingSub) {
            await tx
              .prepare(
                `INSERT INTO participant_identities (
                  identity_id, participant_id, provider, issuer, subject, email, created_at, last_authenticated_at
                ) VALUES (?, ?, 'google', ?, ?, ?, ?, ?)`
              )
              .run(`id_${crypto.randomUUID()}`, inv.participant_id, canonicalIssuer, verifiedSub, verifiedEmail, now, now);
          } else {
            await tx
              .prepare(
                `UPDATE participant_identities
                 SET last_authenticated_at = ?, email = ?
                 WHERE participant_id = ? AND provider = 'google' AND issuer = ? AND subject = ?`
              )
              .run(now, verifiedEmail, inv.participant_id, canonicalIssuer, verifiedSub);
          }

          await tx
            .prepare("UPDATE participants SET email = COALESCE(NULLIF(email, ''), ?), updated_at = ? WHERE participant_id = ?")
            .run(verifiedEmail, now, inv.participant_id);

          await recordAuditEvent({
            db: tx,
            actorType: 'participant',
            actorId: inv.participant_id,
            action: 'invitation.claimed',
            targetType: 'participant_invitation',
            targetId: inv.invitation_id,
            metadata: { provider: 'google' },
          });

          return issueParticipantSession(tx, inv.participant_id, req);
        };

        if (txRow.invitation_token_hash === 'SIGNIN') {
          // 1. Returning sign-in: match existing provider + issuer + subject
          const identity = await tx
            .prepare(
              `SELECT pi.identity_id, pi.participant_id, p.status AS participant_status
               FROM participant_identities pi
               JOIN participants p ON p.participant_id = pi.participant_id
               WHERE pi.provider = 'google' AND pi.issuer = ? AND pi.subject = ?`
            )
            .get(canonicalIssuer, verifiedSub);

          if (identity) {
            if (identity.participant_status !== 'active') {
              throw Object.assign(
                new Error('Your participant account is currently inactive. Contact your administrator.'),
                { statusCode: 403 }
              );
            }

            await tx
              .prepare('UPDATE participant_identities SET last_authenticated_at = ?, email = ? WHERE identity_id = ?')
              .run(now, verifiedEmail, identity.identity_id);

            await tx
              .prepare("UPDATE participants SET email = COALESCE(NULLIF(email, ''), ?), updated_at = ? WHERE participant_id = ?")
              .run(verifiedEmail, now, identity.participant_id);

            await recordAuditEvent({
              db: tx,
              actorType: 'participant',
              actorId: identity.participant_id,
              action: 'participant.oidc_login',
              targetType: 'participant',
              targetId: identity.participant_id,
              metadata: { provider: 'google' },
            });

            return issueParticipantSession(tx, identity.participant_id, req);
          }

          // 2. Fallback: if an admin already issued an active email-bound invite for this verified Google email, claim it automatically
          const pendingEmailInvite = await tx
            .prepare(
              `SELECT i.*, p.status AS participant_status, p.organisation_id, o.domain_whitelist
               FROM participant_invitations i
               JOIN participants p ON p.participant_id = i.participant_id
               JOIN organisations o ON o.organisation_id = p.organisation_id
               WHERE i.email_hash = ? AND i.consumed_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > ?
               ORDER BY i.created_at DESC LIMIT 1`
            )
            .get(sha256Hex(verifiedEmail), now);

          if (pendingEmailInvite) {
            return claimInvitationRow(pendingEmailInvite);
          }

          throw Object.assign(
            new Error(
              'No active CyberQuest account is linked to this Google email yet. Open an invitation link from your administrator first.'
            ),
            { statusCode: 403 }
          );
        }

        // Explicit invitation claim via verified Google OIDC
        const inv = await tx
          .prepare(
            `SELECT i.*, p.status AS participant_status, p.organisation_id, o.domain_whitelist
             FROM participant_invitations i
             JOIN participants p ON p.participant_id = i.participant_id
             JOIN organisations o ON o.organisation_id = p.organisation_id
             WHERE i.token_hash = ?`
          )
          .get(txRow.invitation_token_hash);

        return claimInvitationRow(inv);
      });

      res.cookie(PLAYER_SESSION_COOKIE, session.rawToken, getPlayerCookieOptions(req));
      return res.redirect(302, '/player/');
    } catch (err) {
      return redirectOidcError(res, err.message);
    }
  });

  // Preview a participant invitation link
  router.get('/invitations/preview', async (req, res) => {
    const token = String(req.query?.token || '');
    if (!token) return res.status(400).json({ error: 'Invitation token required.' });
    const db = getDb();
    const inv = await db
      .prepare(
        `SELECT i.invitation_id, i.expires_at, i.consumed_at, i.revoked_at,
                (i.email_hash IS NOT NULL) AS email_required,
                p.display_alias, p.department, p.status AS participant_status,
                o.name AS organisation_name
         FROM participant_invitations i
         JOIN participants p ON p.participant_id = i.participant_id
         JOIN organisations o ON o.organisation_id = p.organisation_id
         WHERE i.token_hash = ?`
      )
      .get(sha256Hex(token));

    if (
      !inv ||
      inv.consumed_at ||
      inv.revoked_at ||
      inv.participant_status !== 'active' ||
      new Date(inv.expires_at).getTime() <= Date.now()
    ) {
      return res.status(404).json({ error: 'Invitation link is invalid or has expired.' });
    }

    const googleOidcConfigured = Boolean(
      process.env.BAITQUEST_OIDC_GOOGLE_CLIENT_ID?.trim() &&
        process.env.BAITQUEST_OIDC_GOOGLE_CLIENT_SECRET?.trim()
    );

    return res.json({
      valid: true,
      organisation_name: inv.organisation_name,
      display_alias: inv.display_alias,
      department: inv.department,
      email_required: Boolean(inv.email_required),
      google_oidc_enabled: googleOidcConfigured,
      expires_at: inv.expires_at,
    });
  });

  // Claim a participant invitation (single-use atomic consumption)
  router.post('/invitations/claim', async (req, res) => {
    const token = String(req.body?.invite_token || '');
    const email = req.body?.email ? String(req.body.email).trim().toLowerCase() : null;
    if (!token) return res.status(400).json({ error: 'Invitation token required.' });

    try {
      const result = await withTransaction(async (tx) => {
        const inv = await tx
          .prepare(
            `SELECT i.*, p.status AS participant_status, p.organisation_id, p.external_id, p.full_name, p.display_alias, p.department
             FROM participant_invitations i
             JOIN participants p ON p.participant_id = i.participant_id
             WHERE i.token_hash = ?`
          )
          .get(sha256Hex(token));

        if (
          !inv ||
          inv.consumed_at ||
          inv.revoked_at ||
          inv.participant_status !== 'active' ||
          new Date(inv.expires_at).getTime() <= Date.now()
        ) {
          throw Object.assign(new Error('Invitation is invalid, expired, or already claimed.'), {
            statusCode: 400,
          });
        }

        if (inv.email_hash) {
          if (!email || sha256Hex(email) !== inv.email_hash) {
            throw Object.assign(
              new Error('This invitation is bound to a different email address.'),
              { statusCode: 403, claimAudit: { id: inv.invitation_id, reason: 'email_mismatch' } }
            );
          }
        }

        if (inv.domain_whitelist && String(inv.domain_whitelist).trim() && email) {
          const allowedDomains = String(inv.domain_whitelist)
            .split(',')
            .map((d) => d.trim().toLowerCase())
            .filter(Boolean);
          const emailDomain = email.split('@')[1] || '';
          if (allowedDomains.length > 0 && !allowedDomains.includes(emailDomain)) {
            throw Object.assign(
              new Error('Your email domain is not permitted by this organisation.'),
              { statusCode: 403, claimAudit: { id: inv.invitation_id, reason: 'domain_not_allowed' } }
            );
          }
        }

        const now = new Date().toISOString();
        const consume = await tx
          .prepare(
            'UPDATE participant_invitations SET consumed_at = ? WHERE invitation_id = ? AND consumed_at IS NULL'
          )
          .run(now, inv.invitation_id);
        if (consume.changes === 0) {
          throw Object.assign(new Error('Invitation has already been claimed.'), { statusCode: 409 });
        }

        // Record provider-neutral identity binding
        await tx
          .prepare(
            `INSERT INTO participant_identities (
              identity_id, participant_id, provider, issuer, subject, email, created_at, last_authenticated_at
            ) VALUES (?, ?, 'local_invite', 'baitquest', ?, ?, ?, ?)
            ON CONFLICT DO NOTHING`
          )
          .run(
            `id_${crypto.randomUUID()}`,
            inv.participant_id,
            `invite:${inv.invitation_id}`,
            email,
            now,
            now
          );

        if (email) {
          await tx
            .prepare("UPDATE participants SET email = COALESCE(NULLIF(email, ''), ?), updated_at = ? WHERE participant_id = ?")
            .run(email, now, inv.participant_id);
        }

        const resolvedEmail = (await getParticipantResolvedEmail(tx, inv.participant_id)) || email || null;

        const session = await issueParticipantSession(tx, inv.participant_id, req);

        await recordAuditEvent({
          db: tx,
          actorType: 'participant',
          actorId: inv.participant_id,
          action: 'invitation.claimed',
          targetType: 'participant_invitation',
          targetId: inv.invitation_id,
          metadata: { provider: 'local_invite' },
        });

        return {
          participant: {
            participant_id: inv.participant_id,
            organisation_id: inv.organisation_id,
            external_id: inv.external_id,
            full_name: inv.full_name,
            display_alias: inv.display_alias,
            email: resolvedEmail,
            department: inv.department,
          },
          session,
        };
      });

      res.cookie(PLAYER_SESSION_COOKIE, result.session.rawToken, getPlayerCookieOptions(req));
      return res.json({
        authenticated: true,
        participant: result.participant,
        token: result.session.rawToken,
      });
    } catch (err) {
      if (err?.claimAudit) {
        await recordAuditEvent({
          db: getDb(),
          actorType: 'anonymous',
          actorId: 'invitation_claim',
          action: 'invitation.claim_failed',
          targetType: 'participant_invitation',
          targetId: err.claimAudit.id,
          outcome: 'failure',
          metadata: { reason: err.claimAudit.reason },
        }).catch(() => {});
      }
      return res.status(err.statusCode || 500).json({ error: err.message });
    }
  });

  // Update authenticated player's own profile (username/display_alias, employee number/external_id, full_name; email is strictly read-only)
  router.patch('/profile', async (req, res) => {
    const resolved = await resolveParticipantFromRequest(req);
    if (!resolved?.participant) {
      return res.status(401).json({ error: 'Authentication required to edit your profile.' });
    }

    const db = getDb();
    const p = resolved.participant;
    const currentEmail = String(p.email || '').trim().toLowerCase();

    if (req.body?.email !== undefined && req.body.email !== null) {
      const requestedEmail = String(req.body.email).trim().toLowerCase();
      if (requestedEmail !== currentEmail) {
        return res.status(400).json({ error: 'Email address cannot be changed.' });
      }
    }

    const nextDisplayAlias =
      req.body?.display_alias !== undefined
        ? String(req.body.display_alias || '').trim()
        : p.display_alias || '';
    if (!nextDisplayAlias || nextDisplayAlias.length > 100) {
      return res.status(400).json({ error: 'Username is required (max 100 characters).' });
    }

    const nextExternalId =
      req.body?.external_id !== undefined
        ? String(req.body.external_id || '').trim()
        : p.external_id;
    if (!nextExternalId || nextExternalId.length > 100) {
      return res.status(400).json({ error: 'Employee number is required (max 100 characters).' });
    }

    const nextFullName =
      req.body?.full_name !== undefined
        ? String(req.body.full_name || '').trim() || null
        : p.full_name;
    if (nextFullName && nextFullName.length > 150) {
      return res.status(400).json({ error: 'Full name must be 150 characters or fewer.' });
    }

    if (nextExternalId !== p.external_id) {
      const conflict = await db
        .prepare(
          'SELECT participant_id FROM participants WHERE organisation_id = ? AND external_id = ? AND participant_id != ?'
        )
        .get(p.organisation_id, nextExternalId, p.participant_id);
      if (conflict) {
        return res.status(409).json({
          error: `Employee number '${nextExternalId}' is already assigned to another profile.`,
        });
      }
    }

    const now = new Date().toISOString();
    await withTransaction(async (tx) => {
      await tx
        .prepare(
          `UPDATE participants
           SET display_alias = ?, external_id = ?, full_name = ?, updated_at = ?
           WHERE participant_id = ?`
        )
        .run(nextDisplayAlias, nextExternalId, nextFullName, now, p.participant_id);

      await recordAuditEvent({
        db: tx,
        actorType: 'participant',
        actorId: p.participant_id,
        action: 'participant.profile_updated',
        targetType: 'participant',
        targetId: p.participant_id,
        metadata: {
          previous_display_alias: p.display_alias,
          display_alias: nextDisplayAlias,
          previous_external_id: p.external_id,
          external_id: nextExternalId,
          full_name: nextFullName,
        },
      });
    });

    const updated = await db
      .prepare(
        'SELECT participant_id, organisation_id, external_id, full_name, display_alias, department, business_unit, status FROM participants WHERE participant_id = ?'
      )
      .get(p.participant_id);

    return res.json({
      participant: {
        ...updated,
        email: await getParticipantResolvedEmail(db, p.participant_id),
      },
    });
  });

  // Current player dashboard state (works both authenticated and in open preview mode)
  router.get('/me', async (req, res) => {
    const db = getDb();
    const resolved = await resolveParticipantFromRequest(req);
    const org = resolved?.participant?.organisation_id
      ? (await db
          .prepare('SELECT * FROM organisations WHERE organisation_id = ?')
          .get(resolved.participant.organisation_id)) || (await getDefaultOrganisation(db))
      : await getDefaultOrganisation(db);
    const googleOidcConfigured = Boolean(
      process.env.BAITQUEST_OIDC_GOOGLE_CLIENT_ID?.trim() &&
        process.env.BAITQUEST_OIDC_GOOGLE_CLIENT_SECRET?.trim()
    );

    await reconcileDueAssignments(db);
    const orgFreq = normalizeFrequency(org?.challenge_frequency, 'weekly');
    const orgTz = normalizeTimeZone(org?.timezone, 'UTC');
    const currentPeriod = getPeriodBounds(new Date(), orgFreq, orgTz);

    if (!resolved) {
      return res.json({
        authenticated: false,
        google_oidc_enabled: googleOidcConfigured,
        organisation: org
          ? { name: org.name, timezone: orgTz, challenge_frequency: orgFreq }
          : null,
        schedule_summary: {
          frequency: orgFreq,
          timezone: orgTz,
          current_period_key: currentPeriod.period_key,
          next_available_at: currentPeriod.next_available_at,
        },
        participant: null,
        progression: null,
        attempts: [],
        assignments: [],
      });
    }

    const p = resolved.participant;
    await reconcileExpiredAttemptsForParticipant(db, p.participant_id);
    const progression = await getParticipantProgression(p.participant_id);
    const rawAttempts = await db
      .prepare(
        `SELECT attempt_id, mission_id, mission_version, mode, status,
                raw_score, max_raw_score, normalized_score,
                time_limit_seconds, expires_at, timed_out, created_at, completed_at
         FROM attempts
         WHERE participant_id = ?
         ORDER BY created_at DESC`
      )
      .all(p.participant_id);
    const attempts = rawAttempts.map((a) => ({
      ...a,
      timed_out: Boolean(a.timed_out),
    }));

    const assignments = await db
      .prepare(
        `SELECT ma.assignment_id, ma.campaign_id, ma.mission_id, ma.mission_version,
                ma.position, ma.status, ma.scheduled_release_at, ma.released_at, ma.due_at,
                ma.period_key, ma.attempt_id, ma.completed_at,
                c.name AS campaign_name, c.challenge_frequency, c.timezone AS campaign_timezone
         FROM mission_assignments ma
         JOIN campaigns c ON c.campaign_id = ma.campaign_id
         LEFT JOIN campaign_participants cp
           ON cp.campaign_id = ma.campaign_id AND cp.participant_id = ma.participant_id
         WHERE ma.participant_id = ?
           AND c.status IN ('active', 'completed')
           AND (cp.cp_id IS NULL OR cp.removed_at IS NULL)
         ORDER BY ma.scheduled_release_at ASC, ma.position ASC`
      )
      .all(p.participant_id);

    const upcoming = assignments.find((a) => a.status === 'scheduled' && a.scheduled_release_at);

    return res.json({
      authenticated: true,
      google_oidc_enabled: googleOidcConfigured,
      organisation: org
        ? { name: org.name, timezone: orgTz, challenge_frequency: orgFreq }
        : null,
      schedule_summary: {
        frequency: upcoming?.challenge_frequency || assignments[0]?.challenge_frequency || orgFreq,
        timezone: upcoming?.campaign_timezone || assignments[0]?.campaign_timezone || orgTz,
        current_period_key: currentPeriod.period_key,
        next_available_at: upcoming?.scheduled_release_at || currentPeriod.next_available_at,
      },
      participant: p,
      progression,
      attempts,
      assignments,
    });
  });

  // Learning-first annual leaderboard (strictly isolated to the authenticated player's organisation)
  router.get('/leaderboard', async (req, res) => {
    const resolved = await resolveParticipantFromRequest(req);
    const orgId = resolved?.participant?.organisation_id || null;
    const leaderboard = orgId ? await getAnnualLeaderboard({ organisationId: orgId }) : [];
    res.json({
      ranking_rules: [
        'Participation count (official weekly missions with >= 1 answer)',
        'Completion count (official missions finished)',
        'Average score across completed official attempts (0–100)',
      ],
      current_participant_id: resolved?.participant?.participant_id || null,
      entries: leaderboard,
    });
  });

  router.post('/logout', async (req, res) => {
    const resolved = await resolveParticipantFromRequest(req);
    if (resolved?.sessionId) {
      const db = getDb();
      await db
        .prepare('UPDATE participant_sessions SET revoked_at = ? WHERE session_id = ?')
        .run(new Date().toISOString(), resolved.sessionId);
    }
    res.clearCookie(PLAYER_SESSION_COOKIE, getPlayerCookieOptions(req));
    res.json({ ok: true });
  });

  return router;
}

