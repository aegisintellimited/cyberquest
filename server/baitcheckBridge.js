import crypto from 'node:crypto';
import express from 'express';
import { getDb, withTransaction } from './db.js';
import { getMissionPackage, listPublicMissions } from './missionEngine.js';
import { getAnnualLeaderboard } from './progression.js';
import {
  CHALLENGE_FREQUENCIES,
  buildScheduleSlots,
  getPeriodBounds,
  isValidFrequency,
  isValidTimeZone,
  normalizeFrequency,
  normalizeTimeZone,
  parseScheduleConfigJson,
  recalculateFutureAssignmentsForCampaign,
  sanitizeScheduleConfig,
} from './scheduler.js';
import { sha256Hex } from './totp.js';

const INVITATION_TTL_DAYS = 14;
const SIGNATURE_MAX_SKEW_MS = 5 * 60 * 1000;

export function signBaitCheckPayload(secret, rawBody) {
  const digest = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  return `sha256=${digest}`;
}

export function verifyBaitCheckSignature(secret, rawBody, signatureHeader) {
  if (!secret || !signatureHeader || !rawBody) return false;
  const expected = Buffer.from(signBaitCheckPayload(secret, rawBody), 'utf8');
  const provided = Buffer.from(String(signatureHeader).trim(), 'utf8');
  if (expected.length !== provided.length) return false;
  return crypto.timingSafeEqual(expected, provided);
}

function resolveCandidateSecrets(tenantSlug) {
  const secrets = [];
  const slugKey = String(tenantSlug || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_');
  const candidates = [
    slugKey ? process.env[`BAITCHECK_WEBHOOK_SECRET_${slugKey}`] : '',
    process.env.CYBERQUEST_INTERNAL_SECRET,
    process.env.BAITCHECK_WEBHOOK_SECRET,
  ];
  for (const val of candidates) {
    const trimmed = String(val || '').trim();
    if (trimmed && !secrets.includes(trimmed)) {
      secrets.push(trimmed);
    }
  }
  return secrets;
}

function resolvePrimarySecret(tenantSlug) {
  return resolveCandidateSecrets(tenantSlug)[0] || '';
}

function verifyRequestAuth(req, tenantSlug) {
  const secrets = resolveCandidateSecrets(tenantSlug);
  const sigHeader = req.headers['x-baitcheck-signature'];
  if (!secrets.length || !sigHeader) return false;

  const tsHeader = req.headers['x-baitcheck-timestamp'];
  if (req.method === 'GET' || req.method === 'DELETE') {
    if (!tsHeader) return false;
    const tsMs = Number(tsHeader) * 1000;
    if (!Number.isFinite(tsMs) || Math.abs(Date.now() - tsMs) > SIGNATURE_MAX_SKEW_MS) {
      return false;
    }
    const canonical = Buffer.from(`${req.method}:${req.path}:${tsHeader}`, 'utf8');
    return secrets.some((sec) => verifyBaitCheckSignature(sec, canonical, sigHeader));
  }

  const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}), 'utf8');
  return secrets.some((sec) => verifyBaitCheckSignature(sec, rawBody, sigHeader));
}

function normalizeSlug(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
}

function ensureOrganisation(db, tenantSlug, orgName = null) {
  const now = new Date().toISOString();
  const displayName = String(orgName || '').trim() || tenantSlug;
  const existing = db
    .prepare('SELECT * FROM organisations WHERE organisation_id = ?')
    .get(tenantSlug);
  if (!existing) {
    db.prepare(
      `INSERT INTO organisations (
         organisation_id, name, timezone, challenge_frequency, schedule_config_json,
         schedule_updated_at, created_at, updated_at
       ) VALUES (?, ?, 'Africa/Lagos', 'weekly', ?, ?, ?, ?)`
    ).run(
      tenantSlug,
      displayName,
      JSON.stringify(sanitizeScheduleConfig({})),
      now,
      now,
      now
    );
    return db.prepare('SELECT * FROM organisations WHERE organisation_id = ?').get(tenantSlug);
  }
  if (orgName && String(orgName).trim() && existing.name === tenantSlug && existing.name !== displayName) {
    db.prepare('UPDATE organisations SET name = ?, updated_at = ? WHERE organisation_id = ?').run(
      displayName,
      now,
      tenantSlug
    );
    return db.prepare('SELECT * FROM organisations WHERE organisation_id = ?').get(tenantSlug);
  }
  return existing;
}

function getPublicPlayerBaseUrl(req, explicitBaseUrl = null) {
  const provided = String(explicitBaseUrl || '').trim();
  if (provided && /^https?:\/\//i.test(provided)) {
    return provided.replace(/\/+$/, '');
  }
  const envDomain = String(process.env.BAITQUEST_DOMAIN || process.env.CYBERQUEST_PUBLIC_URL || '').trim();
  if (envDomain) {
    return envDomain.startsWith('http')
      ? envDomain.replace(/\/+$/, '')
      : `https://${envDomain.replace(/\/+$/, '')}`;
  }
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'play.baitcheck.io')
    .split(',')[0]
    .trim();
  return `https://${host}`;
}

function createAssignmentsForCampaignLaunch(tx, campaign, orgRow, nowDate) {
  const nowIso = nowDate.toISOString();
  const missions = tx
    .prepare('SELECT * FROM campaign_missions WHERE campaign_id = ? ORDER BY position ASC')
    .all(campaign.campaign_id);
  if (missions.length === 0) {
    throw Object.assign(new Error('Add at least one mission before launching a campaign.'), {
      statusCode: 400,
    });
  }

  let participants = tx
    .prepare(
      `SELECT p.participant_id, p.department, p.business_unit
       FROM campaign_participants cp
       JOIN participants p ON p.participant_id = cp.participant_id
       WHERE cp.campaign_id = ? AND cp.removed_at IS NULL AND p.status = 'active'`
    )
    .all(campaign.campaign_id);

  if (participants.length === 0) {
    const activeOrgParticipants = tx
      .prepare(
        "SELECT participant_id, department, business_unit FROM participants WHERE organisation_id = ? AND status = 'active'"
      )
      .all(campaign.organisation_id);
    const enrollStmt = tx.prepare(
      'INSERT OR IGNORE INTO campaign_participants (cp_id, campaign_id, participant_id, added_at) VALUES (?, ?, ?, ?)'
    );
    for (const p of activeOrgParticipants) {
      enrollStmt.run(`cp_${crypto.randomUUID()}`, campaign.campaign_id, p.participant_id, nowIso);
    }
    participants = activeOrgParticipants;
  }

  const freq = normalizeFrequency(campaign.challenge_frequency || orgRow?.challenge_frequency, 'weekly');
  const tz = normalizeTimeZone(campaign.timezone || orgRow?.timezone, 'UTC');

  const insertAssign = tx.prepare(
    `INSERT OR IGNORE INTO mission_assignments (
      assignment_id, campaign_id, participant_id, mission_id, mission_version, position,
      status, scheduled_release_at, released_at, due_at, period_key,
      participant_dept_snapshot, participant_bu_snapshot, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  for (const p of participants) {
    const slots = buildScheduleSlots({
      anchorDate: nowDate,
      frequency: freq,
      timeZone: tz,
      count: missions.length,
      startAtNextPeriod: false,
      usedPeriodKeys: new Set(),
    });
    for (let idx = 0; idx < missions.length; idx += 1) {
      const m = missions[idx];
      const slot = slots[idx];
      insertAssign.run(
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
  return { enrolledCount: participants.length, missionCount: missions.length };
}

export function createBaitCheckRouter() {
  const router = express.Router();

  // 1. Roster Sync (backward-compatible + org_name support)
  router.post('/roster', (req, res) => {
    const body = req.body || {};
    const tenantSlug = normalizeSlug(body.tenant_slug);
    if (!tenantSlug) {
      return res.status(400).json({ error: 'Missing tenant_slug' });
    }
    if (!verifyRequestAuth(req, tenantSlug)) {
      return res.status(401).json({ error: 'Invalid X-BaitCheck-Signature' });
    }

    const orgName = String(body.org_name || '').trim() || tenantSlug;
    const staffList = Array.isArray(body.staff) ? body.staff : [];
    const db = getDb();
    const now = new Date().toISOString();

    try {
      let upserted = 0;
      withTransaction((tx) => {
        ensureOrganisation(tx, tenantSlug, orgName);
        if (orgName && orgName !== tenantSlug) {
          tx.prepare('UPDATE organisations SET name = ?, updated_at = ? WHERE organisation_id = ?').run(
            orgName,
            now,
            tenantSlug
          );
        }

        const upsertStmt = tx.prepare(
          `INSERT INTO participants (
             participant_id, organisation_id, external_id, display_alias,
             department, status, email, full_name, created_at, updated_at
           )
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(organisation_id, external_id) DO UPDATE SET
             display_alias = excluded.display_alias,
             department = excluded.department,
             status = excluded.status,
             email = excluded.email,
             full_name = excluded.full_name,
             updated_at = excluded.updated_at`
        );

        for (const s of staffList) {
          const email = String(s?.email || '').trim().toLowerCase();
          if (!email) continue;
          const fullName = [s.first_name, s.last_name].filter(Boolean).join(' ').trim();
          const alias = fullName || s.username || email.split('@')[0];
          const dept = String(s.department || 'General').trim();
          const status = s.is_active === false ? 'inactive' : 'active';
          upsertStmt.run(
            `bc-${crypto.randomUUID()}`,
            tenantSlug,
            email,
            alias,
            dept,
            status,
            email,
            fullName || alias,
            now,
            now
          );
          upserted += 1;
        }
      });
      return res.json({ synced: true, tenant_slug: tenantSlug, org_name: orgName, upserted });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Roster sync failed' });
    }
  });

  // 2. Full Tenant Workspace State (strictly isolated to :slug)
  router.get('/tenants/:slug/state', (req, res) => {
    const tenantSlug = normalizeSlug(req.params.slug);
    if (!tenantSlug) return res.status(400).json({ error: 'Invalid tenant slug' });
    if (!verifyRequestAuth(req, tenantSlug)) {
      return res.status(401).json({ error: 'Invalid X-BaitCheck-Signature' });
    }

    const db = getDb();
    const orgNameHint = typeof req.query.org_name === 'string' ? req.query.org_name.trim() : null;
    const org = ensureOrganisation(db, tenantSlug, orgNameHint);
    const nowDate = new Date();
    const orgFreq = normalizeFrequency(org.challenge_frequency, 'weekly');
    const orgTz = normalizeTimeZone(org.timezone, 'Africa/Lagos');

    const participants = db
      .prepare(
        `SELECT p.participant_id, p.external_id, p.full_name, p.display_alias, p.email,
                p.department, p.status, p.created_at, p.updated_at,
                EXISTS(SELECT 1 FROM participant_identities pi WHERE pi.participant_id = p.participant_id) AS claimed,
                (SELECT COUNT(*) FROM attempts a WHERE a.participant_id = p.participant_id AND a.status = 'completed') AS completed_missions,
                (SELECT ROUND(AVG(a.normalized_score), 1) FROM attempts a WHERE a.participant_id = p.participant_id AND a.status = 'completed') AS avg_score,
                (SELECT i.expires_at FROM participant_invitations i
                 WHERE i.participant_id = p.participant_id AND i.consumed_at IS NULL AND i.revoked_at IS NULL
                 ORDER BY i.created_at DESC LIMIT 1) AS active_invite_expires_at
         FROM participants p
         WHERE p.organisation_id = ?
         ORDER BY p.full_name ASC, p.email ASC`
      )
      .all(tenantSlug)
      .map((p) => ({
        ...p,
        claimed: Boolean(p.claimed),
        completed_missions: Number(p.completed_missions || 0),
        avg_score: p.avg_score !== null && p.avg_score !== undefined ? Number(p.avg_score) : null,
      }));

    const campaigns = db
      .prepare(
        `SELECT c.*,
          (SELECT COUNT(*) FROM campaign_missions cm WHERE cm.campaign_id = c.campaign_id) AS mission_count,
          (SELECT COUNT(*) FROM campaign_participants cp WHERE cp.campaign_id = c.campaign_id AND cp.removed_at IS NULL) AS participant_count,
          (SELECT COUNT(*) FROM mission_assignments ma WHERE ma.campaign_id = c.campaign_id) AS assignment_count,
          (SELECT COUNT(*) FROM mission_assignments ma WHERE ma.campaign_id = c.campaign_id AND ma.status = 'completed') AS completed_assignments
         FROM campaigns c
         WHERE c.organisation_id = ?
         ORDER BY c.created_at DESC`
      )
      .all(tenantSlug)
      .map((c) => {
        const missionIds = db
          .prepare('SELECT mission_id FROM campaign_missions WHERE campaign_id = ? ORDER BY position ASC')
          .all(c.campaign_id)
          .map((r) => r.mission_id);
        return {
          ...c,
          schedule_config: parseScheduleConfigJson(c.schedule_config_json, c),
          mission_ids: missionIds,
        };
      });

    const attemptStats = db
      .prepare(
        `SELECT COUNT(*) AS completed_attempts,
                ROUND(AVG(a.normalized_score), 1) AS avg_score,
                SUM(CASE WHEN a.normalized_score >= 70 THEN 1 ELSE 0 END) AS passed
         FROM attempts a
         JOIN participants p ON p.participant_id = a.participant_id
         WHERE p.organisation_id = ? AND a.status = 'completed' AND COALESCE(a.mode, 'official') = 'official'`
      )
      .get(tenantSlug);

    const activeParticipants = participants.filter((p) => p.status === 'active').length;
    const claimedParticipants = participants.filter((p) => p.status === 'active' && p.claimed).length;
    const pendingInvites = participants.filter(
      (p) => p.status === 'active' && !p.claimed && p.active_invite_expires_at
    ).length;
    const totalAssignments = campaigns.reduce((sum, c) => sum + Number(c.assignment_count || 0), 0);
    const completedAssignments = campaigns.reduce((sum, c) => sum + Number(c.completed_assignments || 0), 0);
    const completedAttempts = Number(attemptStats?.completed_attempts || 0);
    const passed = Number(attemptStats?.passed || 0);

    return res.json({
      organisation: {
        ...org,
        schedule_config: parseScheduleConfigJson(org.schedule_config_json),
        current_period: getPeriodBounds(nowDate, orgFreq, orgTz),
      },
      summary: {
        active_participants: activeParticipants,
        claimed_participants: claimedParticipants,
        pending_invites: pendingInvites,
        total_campaigns: campaigns.filter((c) => c.status !== 'archived').length,
        active_campaigns: campaigns.filter((c) => c.status === 'active').length,
        total_assignments: totalAssignments,
        completed_assignments: completedAssignments,
        completion_rate_pct:
          totalAssignments > 0 ? Math.round((completedAssignments / totalAssignments) * 1000) / 10 : 0,
        completed_attempts: completedAttempts,
        avg_score: attemptStats?.avg_score !== null && attemptStats?.avg_score !== undefined
          ? Number(attemptStats.avg_score)
          : 0,
        pass_rate_pct:
          completedAttempts > 0 ? Math.round((passed / completedAttempts) * 1000) / 10 : 0,
      },
      participants,
      campaigns,
      missions: listPublicMissions(),
      leaderboard: getAnnualLeaderboard({ organisationId: tenantSlug }),
      frequencies: CHALLENGE_FREQUENCIES,
    });
  });

  // 3. Update Tenant Organisation Settings & Schedule
  router.patch('/tenants/:slug/settings', (req, res) => {
    const tenantSlug = normalizeSlug(req.params.slug);
    if (!tenantSlug) return res.status(400).json({ error: 'Invalid tenant slug' });
    if (!verifyRequestAuth(req, tenantSlug)) {
      return res.status(401).json({ error: 'Invalid X-BaitCheck-Signature' });
    }

    const db = getDb();
    const existing = ensureOrganisation(db, tenantSlug, req.body?.name);

    const name = req.body?.name !== undefined ? String(req.body.name).trim() || existing.name : existing.name;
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
        error: `Invalid challenge_frequency. Allowed: ${CHALLENGE_FREQUENCIES.join(', ')}.`,
      });
    }
    const challengeFrequency =
      req.body?.challenge_frequency !== undefined
        ? normalizeFrequency(req.body.challenge_frequency, 'weekly')
        : normalizeFrequency(existing.challenge_frequency, 'weekly');

    const scheduleConfigObj = sanitizeScheduleConfig({
      ...parseScheduleConfigJson(existing.schedule_config_json),
      ...(req.body?.schedule_config && typeof req.body.schedule_config === 'object'
        ? req.body.schedule_config
        : {}),
      ...(req.body?.release_weekday !== undefined ? { release_weekday: Number(req.body.release_weekday) } : {}),
      ...(req.body?.release_hour !== undefined ? { release_hour: Number(req.body.release_hour) } : {}),
      ...(req.body?.release_minute !== undefined ? { release_minute: Number(req.body.release_minute) } : {}),
    });
    const scheduleConfigJson = JSON.stringify(scheduleConfigObj);
    const applyToActive = Boolean(req.body?.apply_to_active_campaigns);
    const domainWhitelist =
      req.body?.domain_whitelist !== undefined
        ? String(req.body.domain_whitelist || '').trim() || null
        : existing.domain_whitelist;
    const complianceNotes =
      req.body?.compliance_notes !== undefined
        ? String(req.body.compliance_notes || '').trim() || null
        : existing.compliance_notes;

    const nowDate = new Date();
    const now = nowDate.toISOString();
    let rescheduledAssignments = 0;

    withTransaction((tx) => {
      tx.prepare(
        `UPDATE organisations
         SET name = ?, timezone = ?, domain_whitelist = ?, compliance_notes = ?,
             challenge_frequency = ?, schedule_config_json = ?, schedule_updated_at = ?, updated_at = ?
         WHERE organisation_id = ?`
      ).run(
        name,
        timezone,
        domainWhitelist,
        complianceNotes,
        challengeFrequency,
        scheduleConfigJson,
        now,
        now,
        tenantSlug
      );

      if (applyToActive) {
        const activeCampaigns = tx
          .prepare(
            "SELECT campaign_id FROM campaigns WHERE organisation_id = ? AND status IN ('draft', 'active', 'paused')"
          )
          .all(tenantSlug);
        for (const camp of activeCampaigns) {
          tx.prepare(
            `UPDATE campaigns
             SET challenge_frequency = ?, timezone = ?, schedule_config_json = ?,
                 release_weekday = ?, release_hour = ?, release_minute = ?, updated_at = ?
             WHERE campaign_id = ?`
          ).run(
            challengeFrequency,
            timezone,
            scheduleConfigJson,
            scheduleConfigObj.release_weekday,
            scheduleConfigObj.release_hour,
            scheduleConfigObj.release_minute,
            now,
            camp.campaign_id
          );
          rescheduledAssignments += recalculateFutureAssignmentsForCampaign(tx, camp.campaign_id, {
            frequency: challengeFrequency,
            timeZone: timezone,
            nowDate,
          });
        }
      }
    });

    const updatedOrg = db.prepare('SELECT * FROM organisations WHERE organisation_id = ?').get(tenantSlug);
    return res.json({
      organisation: {
        ...updatedOrg,
        schedule_config: parseScheduleConfigJson(updatedOrg.schedule_config_json),
        current_period: getPeriodBounds(nowDate, updatedOrg.challenge_frequency, updatedOrg.timezone),
      },
      rescheduled_future_assignments: rescheduledAssignments,
    });
  });

  // 4. Issue Fresh Single-Use Player Invite Links for Tenant Staff
  router.post('/tenants/:slug/invitations', (req, res) => {
    const tenantSlug = normalizeSlug(req.params.slug);
    if (!tenantSlug) return res.status(400).json({ error: 'Invalid tenant slug' });
    if (!verifyRequestAuth(req, tenantSlug)) {
      return res.status(401).json({ error: 'Invalid X-BaitCheck-Signature' });
    }

    const db = getDb();
    ensureOrganisation(db, tenantSlug);

    const requestedEmails = Array.isArray(req.body?.emails)
      ? [...new Set(req.body.emails.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean))]
      : [];
    const onlyUnclaimed = req.body?.only_unclaimed !== false;
    const baseUrl = getPublicPlayerBaseUrl(req, req.body?.public_base_url);

    let candidates = db
      .prepare(
        `SELECT p.participant_id, p.email, p.full_name, p.display_alias, p.department,
                EXISTS(SELECT 1 FROM participant_identities pi WHERE pi.participant_id = p.participant_id) AS claimed
         FROM participants p
         WHERE p.organisation_id = ? AND p.status = 'active'`
      )
      .all(tenantSlug);

    if (requestedEmails.length > 0) {
      const emailSet = new Set(requestedEmails);
      candidates = candidates.filter((p) => p.email && emailSet.has(p.email.toLowerCase()));
    } else if (onlyUnclaimed) {
      candidates = candidates.filter((p) => !p.claimed);
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + INVITATION_TTL_DAYS * 86400 * 1000).toISOString();
    const issued = [];

    withTransaction((tx) => {
      const revokeStmt = tx.prepare(
        'UPDATE participant_invitations SET revoked_at = ? WHERE participant_id = ? AND consumed_at IS NULL AND revoked_at IS NULL'
      );
      const insertStmt = tx.prepare(
        `INSERT INTO participant_invitations (
           invitation_id, participant_id, token_hash, email_hash, expires_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?)`
      );

      for (const p of candidates) {
        if (!p.email) continue;
        const rawToken = crypto.randomBytes(24).toString('base64url');
        const tokenHash = sha256Hex(rawToken);
        const emailHash = sha256Hex(p.email.trim().toLowerCase());
        const invitationId = `inv_${crypto.randomUUID()}`;

        revokeStmt.run(nowIso, p.participant_id);
        insertStmt.run(invitationId, p.participant_id, tokenHash, emailHash, expiresAt, nowIso);
        issued.push({
          invitation_id: invitationId,
          participant_id: p.participant_id,
          email: p.email,
          full_name: p.full_name || p.display_alias || p.email.split('@')[0],
          department: p.department || 'General',
          invite_url: `${baseUrl}/player/?invite=${encodeURIComponent(rawToken)}`,
          expires_at: expiresAt,
        });
      }
    });

    return res.status(201).json({ invitations: issued, count: issued.length });
  });

  // 5. Create (and optionally immediately launch) a Tenant Campaign
  router.post('/tenants/:slug/campaigns', (req, res) => {
    const tenantSlug = normalizeSlug(req.params.slug);
    if (!tenantSlug) return res.status(400).json({ error: 'Invalid tenant slug' });
    if (!verifyRequestAuth(req, tenantSlug)) {
      return res.status(401).json({ error: 'Invalid X-BaitCheck-Signature' });
    }

    const db = getDb();
    const org = ensureOrganisation(db, tenantSlug, req.body?.org_name);

    const name = String(req.body?.name || '').trim();
    if (!name || name.length > 150) {
      return res.status(400).json({ error: 'Campaign name is required (max 150 characters).' });
    }

    const description = req.body?.description ? String(req.body.description).trim() : null;
    const timezone = String(req.body?.timezone || org.timezone || 'Africa/Lagos').trim();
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

    const orgSchedule = parseScheduleConfigJson(org.schedule_config_json);
    const scheduleConfigObj = sanitizeScheduleConfig({
      ...orgSchedule,
      ...(req.body?.schedule_config && typeof req.body.schedule_config === 'object'
        ? req.body.schedule_config
        : {}),
      ...(req.body?.release_weekday !== undefined ? { release_weekday: Number(req.body.release_weekday) } : {}),
      ...(req.body?.release_hour !== undefined ? { release_hour: Number(req.body.release_hour) } : {}),
      ...(req.body?.release_minute !== undefined ? { release_minute: Number(req.body.release_minute) } : {}),
    });

    const allCatalog = listPublicMissions();
    let missionIds;
    if (req.body?.mission_ids === 'all' || !Array.isArray(req.body?.mission_ids) || req.body.mission_ids.length === 0) {
      missionIds = allCatalog.map((m) => m.id);
    } else {
      missionIds = [...new Set(req.body.mission_ids.map(String))];
    }

    const departments = Array.isArray(req.body?.departments)
      ? req.body.departments.map((d) => String(d || '').trim().toLowerCase()).filter(Boolean)
      : [];
    const participantEmails = Array.isArray(req.body?.participant_emails)
      ? req.body.participant_emails.map((e) => String(e || '').trim().toLowerCase()).filter(Boolean)
      : [];
    const launchImmediately = req.body?.launch_immediately !== false;

    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const campaignId = `camp_${crypto.randomUUID()}`;

    try {
      let launchStats = { enrolledCount: 0, missionCount: missionIds.length };
      withTransaction((tx) => {
        tx.prepare(
          `INSERT INTO campaigns (
            campaign_id, organisation_id, name, description, status, timezone,
            challenge_frequency, schedule_config_json,
            release_weekday, release_hour, release_minute, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          campaignId,
          tenantSlug,
          name,
          description,
          timezone,
          rawFreq,
          JSON.stringify(scheduleConfigObj),
          scheduleConfigObj.release_weekday,
          scheduleConfigObj.release_hour,
          scheduleConfigObj.release_minute,
          nowIso,
          nowIso
        );

        let pos = 1;
        for (const mId of missionIds) {
          const pkg = getMissionPackage(String(mId));
          if (!pkg) {
            throw Object.assign(new Error(`Unknown mission_id '${mId}'`), { statusCode: 400 });
          }
          tx.prepare(
            `INSERT INTO campaign_missions (cm_id, campaign_id, mission_id, mission_version, position, added_at)
             VALUES (?, ?, ?, ?, ?, ?)`
          ).run(`cm_${crypto.randomUUID()}`, campaignId, pkg.id, pkg.version, pos, nowIso);
          pos += 1;
        }

        let targetParticipants = tx
          .prepare(
            "SELECT participant_id, email, department, business_unit FROM participants WHERE organisation_id = ? AND status = 'active'"
          )
          .all(tenantSlug);
        if (participantEmails.length > 0) {
          const emSet = new Set(participantEmails);
          targetParticipants = targetParticipants.filter((p) => p.email && emSet.has(p.email.toLowerCase()));
        } else if (departments.length > 0) {
          const deptSet = new Set(departments);
          targetParticipants = targetParticipants.filter(
            (p) => p.department && deptSet.has(p.department.toLowerCase())
          );
        }

        const addP = tx.prepare(
          `INSERT OR IGNORE INTO campaign_participants (cp_id, campaign_id, participant_id, added_at)
           VALUES (?, ?, ?, ?)`
        );
        for (const p of targetParticipants) {
          addP.run(`cp_${crypto.randomUUID()}`, campaignId, p.participant_id, nowIso);
        }
        launchStats.enrolledCount = targetParticipants.length;

        if (launchImmediately) {
          const campRow = tx.prepare('SELECT * FROM campaigns WHERE campaign_id = ?').get(campaignId);
          launchStats = createAssignmentsForCampaignLaunch(tx, campRow, org, nowDate);
          tx.prepare(
            'UPDATE campaigns SET status = ?, launched_at = ?, updated_at = ? WHERE campaign_id = ?'
          ).run('active', nowIso, nowIso, campaignId);
        }
      });

      const created = db.prepare('SELECT * FROM campaigns WHERE campaign_id = ?').get(campaignId);
      return res.status(201).json({
        campaign: created,
        enrolled_count: launchStats.enrolledCount,
        mission_count: launchStats.missionCount,
      });
    } catch (err) {
      return res.status(err.statusCode || 500).json({ error: err.message });
    }
  });

  // 6. Transition Tenant Campaign Status (launch/pause/resume/complete/archive)
  router.post('/tenants/:slug/campaigns/:campaignId/transition', (req, res) => {
    const tenantSlug = normalizeSlug(req.params.slug);
    if (!tenantSlug) return res.status(400).json({ error: 'Invalid tenant slug' });
    if (!verifyRequestAuth(req, tenantSlug)) {
      return res.status(401).json({ error: 'Invalid X-BaitCheck-Signature' });
    }

    let action = String(req.body?.action || '').toLowerCase();
    if (action === 'activate') action = 'launch';
    const allowedTransitions = {
      launch: { from: ['draft'], to: 'active', col: 'launched_at' },
      pause: { from: ['active'], to: 'paused', col: 'paused_at' },
      resume: { from: ['paused'], to: 'active', col: 'resumed_at' },
      complete: { from: ['active', 'paused'], to: 'completed', col: 'completed_at' },
      archive: { from: ['completed', 'draft'], to: 'archived', col: 'archived_at' },
    };
    const rule = allowedTransitions[action];
    if (!rule) return res.status(400).json({ error: 'Invalid transition action.' });

    try {
      const updated = withTransaction((tx) => {
        const campaign = tx
          .prepare('SELECT * FROM campaigns WHERE campaign_id = ? AND organisation_id = ?')
          .get(req.params.campaignId, tenantSlug);
        if (!campaign) throw Object.assign(new Error('Campaign not found.'), { statusCode: 404 });
        if (!rule.from.includes(campaign.status)) {
          throw Object.assign(
            new Error(`Cannot ${action} a campaign currently in '${campaign.status}' status.`),
            { statusCode: 409 }
          );
        }

        const nowDate = new Date();
        const nowIso = nowDate.toISOString();
        if (action === 'launch') {
          const org = ensureOrganisation(tx, tenantSlug);
          createAssignmentsForCampaignLaunch(tx, campaign, org, nowDate);
        }

        tx.prepare(
          `UPDATE campaigns SET status = ?, ${rule.col} = ?, updated_at = ? WHERE campaign_id = ?`
        ).run(rule.to, nowIso, nowIso, campaign.campaign_id);
        return tx.prepare('SELECT * FROM campaigns WHERE campaign_id = ?').get(campaign.campaign_id);
      });
      return res.json({ campaign: updated });
    } catch (err) {
      return res.status(err.statusCode || 500).json({ error: err.message });
    }
  });

  // 7. Update Tenant Campaign Schedule
  router.patch('/tenants/:slug/campaigns/:campaignId/schedule', (req, res) => {
    const tenantSlug = normalizeSlug(req.params.slug);
    if (!tenantSlug) return res.status(400).json({ error: 'Invalid tenant slug' });
    if (!verifyRequestAuth(req, tenantSlug)) {
      return res.status(401).json({ error: 'Invalid X-BaitCheck-Signature' });
    }

    const db = getDb();
    const campaign = db
      .prepare('SELECT * FROM campaigns WHERE campaign_id = ? AND organisation_id = ?')
      .get(req.params.campaignId, tenantSlug);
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
      req.body?.timezone !== undefined ? String(req.body.timezone).trim() : campaign.timezone || 'UTC';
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

    withTransaction((tx) => {
      tx.prepare(
        `UPDATE campaigns
         SET challenge_frequency = ?, timezone = ?, schedule_config_json = ?,
             release_weekday = ?, release_hour = ?, release_minute = ?, updated_at = ?
         WHERE campaign_id = ?`
      ).run(
        rawFreq,
        tz,
        JSON.stringify(nextConfig),
        nextConfig.release_weekday,
        nextConfig.release_hour,
        nextConfig.release_minute,
        nowIso,
        campaign.campaign_id
      );

      rescheduledAssignments = recalculateFutureAssignmentsForCampaign(tx, campaign.campaign_id, {
        frequency: rawFreq,
        timeZone: tz,
        nowDate,
      });
    });

    const updated = db.prepare('SELECT * FROM campaigns WHERE campaign_id = ?').get(campaign.campaign_id);
    return res.json({
      campaign: updated,
      current_period: getPeriodBounds(nowDate, rawFreq, tz),
      rescheduled_future_assignments: rescheduledAssignments,
    });
  });

  return router;
}

export async function emitBaitCheckMissionEvent({ participantId, attemptId, normalizedScore, progression }) {
  if (!participantId) return;
  const db = getDb();
  const participant = db
    .prepare('SELECT email, organisation_id FROM participants WHERE participant_id = ?')
    .get(participantId);
  if (!participant?.email || !participant?.organisation_id) return;

  const tenantSlug = String(participant.organisation_id).trim().toLowerCase();
  const secret = resolvePrimarySecret(tenantSlug);
  const baseUrl = (process.env.BAITCHECK_V2_URL || 'https://v2.baitcheck.io').replace(/\/+$/, '');
  if (!secret || !baseUrl) return;

  const xpDelta = Array.isArray(progression?.xp_awarded)
    ? progression.xp_awarded.reduce((sum, item) => sum + Number(item?.amount || item?.xp || 0), 0)
    : 0;

  const rawBody = JSON.stringify({
    email: participant.email,
    event_type: 'mission_completed',
    score: Number(normalizedScore || 0),
    xp_delta: xpDelta,
    attempt_id: attemptId,
  });
  const sig = signBaitCheckPayload(secret, Buffer.from(rawBody, 'utf8'));

  try {
    await fetch(`${baseUrl}/api/cyberquest/events/${encodeURIComponent(tenantSlug)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-BaitCheck-Signature': sig,
      },
      body: rawBody,
    });
  } catch {
    // Non-blocking: never disrupt player mission completion
  }
}
