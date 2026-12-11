-- CyberQuest (BaitQuest) PostgreSQL 16 Initial Schema
-- Consolidates base runtime tables + SQLite migrations 001..020 with 100% column & constraint parity.

CREATE TABLE IF NOT EXISTS schema_migrations (
    version     INTEGER PRIMARY KEY,
    description TEXT NOT NULL,
    applied_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS organisations (
    organisation_id      TEXT PRIMARY KEY,
    name                 TEXT NOT NULL,
    timezone             TEXT NOT NULL DEFAULT 'UTC',
    domain_whitelist     TEXT,
    compliance_notes     TEXT,
    challenge_frequency  TEXT NOT NULL DEFAULT 'weekly'
        CHECK (challenge_frequency IN ('hourly', 'daily', 'weekly', 'monthly', 'quarterly', 'annually')),
    schedule_config_json TEXT,
    schedule_updated_at  TEXT,
    created_at           TEXT NOT NULL,
    updated_at           TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS package_snapshots (
    snapshot_id         TEXT PRIMARY KEY,
    mission_id          TEXT NOT NULL,
    mission_version     TEXT NOT NULL,
    content_hash        TEXT NOT NULL,
    mission_json        TEXT NOT NULL,
    server_json         TEXT NOT NULL,
    asset_manifest_json TEXT NOT NULL,
    created_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_snapshots_mission ON package_snapshots(mission_id, mission_version);

CREATE TABLE IF NOT EXISTS participants (
    participant_id  TEXT PRIMARY KEY,
    organisation_id TEXT NOT NULL REFERENCES organisations(organisation_id),
    external_id     TEXT NOT NULL,
    full_name       TEXT,
    display_alias   TEXT,
    email           TEXT,
    department      TEXT,
    business_unit   TEXT,
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'excluded')),
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    UNIQUE(organisation_id, external_id)
);
CREATE INDEX IF NOT EXISTS idx_participants_org ON participants(organisation_id);
CREATE INDEX IF NOT EXISTS idx_participants_org_status ON participants(organisation_id, status);

CREATE TABLE IF NOT EXISTS participant_identities (
    identity_id           TEXT PRIMARY KEY,
    participant_id        TEXT NOT NULL REFERENCES participants(participant_id),
    provider              TEXT NOT NULL,
    issuer                TEXT NOT NULL,
    subject               TEXT NOT NULL,
    email                 TEXT,
    created_at            TEXT NOT NULL,
    last_authenticated_at TEXT NOT NULL,
    UNIQUE(provider, issuer, subject)
);
CREATE INDEX IF NOT EXISTS idx_identities_participant ON participant_identities(participant_id);

CREATE TABLE IF NOT EXISTS participant_invitations (
    invitation_id  TEXT PRIMARY KEY,
    participant_id TEXT NOT NULL REFERENCES participants(participant_id),
    token_hash     TEXT NOT NULL UNIQUE,
    email_hash     TEXT,
    expires_at     TEXT NOT NULL,
    created_at     TEXT NOT NULL,
    consumed_at    TEXT,
    revoked_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_invitations_participant ON participant_invitations(participant_id);

CREATE TABLE IF NOT EXISTS participant_sessions (
    session_id     TEXT PRIMARY KEY,
    participant_id TEXT NOT NULL REFERENCES participants(participant_id),
    created_at     TEXT NOT NULL,
    expires_at     TEXT NOT NULL,
    last_seen_at   TEXT NOT NULL,
    revoked_at     TEXT,
    user_agent     TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_participant ON participant_sessions(participant_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON participant_sessions(expires_at);

CREATE TABLE IF NOT EXISTS oidc_transactions (
    transaction_id        TEXT PRIMARY KEY,
    state                 TEXT NOT NULL UNIQUE,
    nonce                 TEXT NOT NULL,
    invitation_token_hash TEXT NOT NULL,
    redirect_back         TEXT,
    created_at            TEXT NOT NULL,
    expires_at            TEXT NOT NULL,
    consumed_at           TEXT
);
CREATE INDEX IF NOT EXISTS idx_oidc_state ON oidc_transactions(state);
CREATE INDEX IF NOT EXISTS idx_oidc_expires ON oidc_transactions(expires_at);

CREATE TABLE IF NOT EXISTS campaigns (
    campaign_id          TEXT PRIMARY KEY,
    organisation_id      TEXT NOT NULL REFERENCES organisations(organisation_id),
    name                 TEXT NOT NULL,
    description          TEXT,
    internal_ref         TEXT,
    status               TEXT NOT NULL DEFAULT 'draft',
    timezone             TEXT NOT NULL DEFAULT 'UTC',
    challenge_frequency  TEXT NOT NULL DEFAULT 'weekly'
        CHECK (challenge_frequency IN ('hourly', 'daily', 'weekly', 'monthly', 'quarterly', 'annually')),
    schedule_config_json TEXT,
    release_weekday      INTEGER NOT NULL DEFAULT 3,
    release_hour         INTEGER NOT NULL DEFAULT 18,
    release_minute       INTEGER NOT NULL DEFAULT 0,
    start_date           TEXT,
    end_date             TEXT,
    launched_at          TEXT,
    paused_at            TEXT,
    resumed_at           TEXT,
    completed_at         TEXT,
    archived_at          TEXT,
    created_at           TEXT NOT NULL,
    updated_at           TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_campaigns_org ON campaigns(organisation_id);
CREATE INDEX IF NOT EXISTS idx_campaigns_status ON campaigns(status);

CREATE TABLE IF NOT EXISTS campaign_participants (
    cp_id          TEXT PRIMARY KEY,
    campaign_id    TEXT NOT NULL REFERENCES campaigns(campaign_id),
    participant_id TEXT NOT NULL REFERENCES participants(participant_id),
    added_at       TEXT NOT NULL,
    removed_at     TEXT,
    UNIQUE(campaign_id, participant_id)
);
CREATE INDEX IF NOT EXISTS idx_cp_campaign ON campaign_participants(campaign_id);
CREATE INDEX IF NOT EXISTS idx_cp_participant ON campaign_participants(participant_id);

CREATE TABLE IF NOT EXISTS campaign_missions (
    cm_id           TEXT PRIMARY KEY,
    campaign_id     TEXT NOT NULL REFERENCES campaigns(campaign_id),
    mission_id      TEXT NOT NULL,
    mission_version TEXT NOT NULL,
    position        INTEGER NOT NULL,
    added_at        TEXT NOT NULL,
    UNIQUE(campaign_id, position),
    UNIQUE(campaign_id, mission_id)
);
CREATE INDEX IF NOT EXISTS idx_cm_campaign ON campaign_missions(campaign_id);

CREATE TABLE IF NOT EXISTS attempts (
    attempt_id         TEXT PRIMARY KEY,
    mission_id         TEXT NOT NULL,
    mission_version    TEXT NOT NULL,
    snapshot_id        TEXT REFERENCES package_snapshots(snapshot_id),
    participant_id     TEXT REFERENCES participants(participant_id),
    mode               TEXT NOT NULL DEFAULT 'official' CHECK (mode IN ('official', 'practice')),
    campaign_id        TEXT REFERENCES campaigns(campaign_id),
    season_id          TEXT,
    status             TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'abandoned', 'expired')),
    current_scene_id   TEXT NOT NULL,
    raw_score          DOUBLE PRECISION NOT NULL DEFAULT 0,
    max_raw_score      DOUBLE PRECISION NOT NULL DEFAULT 100,
    normalized_score   DOUBLE PRECISION NOT NULL DEFAULT 0,
    time_limit_seconds INTEGER,
    expires_at         TEXT,
    timed_out          INTEGER NOT NULL DEFAULT 0,
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL,
    completed_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_attempts_mission ON attempts(mission_id);
CREATE INDEX IF NOT EXISTS idx_attempts_status ON attempts(status);
CREATE INDEX IF NOT EXISTS idx_attempts_participant ON attempts(participant_id);
CREATE INDEX IF NOT EXISTS idx_attempts_mode ON attempts(mode);
CREATE INDEX IF NOT EXISTS idx_attempts_campaign ON attempts(campaign_id);

CREATE TABLE IF NOT EXISTS submissions (
    submission_id  TEXT PRIMARY KEY,
    attempt_id     TEXT NOT NULL REFERENCES attempts(attempt_id) ON DELETE CASCADE,
    interaction_id TEXT NOT NULL,
    response_json  TEXT NOT NULL,
    score_awarded  DOUBLE PRECISION NOT NULL,
    max_points     DOUBLE PRECISION NOT NULL,
    outcome        TEXT NOT NULL,
    feedback       TEXT NOT NULL,
    submitted_at   TEXT NOT NULL,
    UNIQUE(attempt_id, interaction_id)
);
CREATE INDEX IF NOT EXISTS idx_submissions_attempt ON submissions(attempt_id);

CREATE TABLE IF NOT EXISTS idempotency_records (
    attempt_id      TEXT NOT NULL REFERENCES attempts(attempt_id) ON DELETE CASCADE,
    interaction_id  TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    payload_hash    TEXT NOT NULL,
    response_json   TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    PRIMARY KEY (attempt_id, interaction_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS mission_assignments (
    assignment_id             TEXT PRIMARY KEY,
    campaign_id               TEXT NOT NULL REFERENCES campaigns(campaign_id),
    participant_id            TEXT NOT NULL REFERENCES participants(participant_id),
    mission_id                TEXT NOT NULL,
    mission_version           TEXT NOT NULL,
    position                  INTEGER NOT NULL,
    status                    TEXT NOT NULL DEFAULT 'scheduled',
    scheduled_release_at      TEXT NOT NULL,
    released_at               TEXT,
    due_at                    TEXT,
    period_key                TEXT,
    attempt_id                TEXT REFERENCES attempts(attempt_id),
    completed_at              TEXT,
    participant_dept_snapshot TEXT,
    participant_bu_snapshot   TEXT,
    created_at                TEXT NOT NULL,
    updated_at                TEXT NOT NULL,
    UNIQUE(campaign_id, participant_id, mission_id)
);
CREATE INDEX IF NOT EXISTS idx_ma_campaign ON mission_assignments(campaign_id);
CREATE INDEX IF NOT EXISTS idx_ma_participant ON mission_assignments(participant_id);
CREATE INDEX IF NOT EXISTS idx_ma_release ON mission_assignments(scheduled_release_at);
CREATE INDEX IF NOT EXISTS idx_ma_status ON mission_assignments(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ma_campaign_participant_period
    ON mission_assignments(campaign_id, participant_id, period_key)
    WHERE period_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS audit_events (
    seq           BIGSERIAL NOT NULL,
    event_id      TEXT PRIMARY KEY,
    event_version INTEGER NOT NULL DEFAULT 1,
    occurred_at   TEXT NOT NULL,
    actor_type    TEXT NOT NULL,
    actor_id      TEXT NOT NULL,
    action        TEXT NOT NULL,
    target_type   TEXT NOT NULL DEFAULT '',
    target_id     TEXT NOT NULL DEFAULT '',
    outcome       TEXT NOT NULL DEFAULT 'success',
    metadata      TEXT NOT NULL DEFAULT '',
    request_id    TEXT NOT NULL DEFAULT '',
    prev_hash     TEXT NOT NULL DEFAULT '',
    event_hash    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_events_seq         ON audit_events(seq);
CREATE INDEX IF NOT EXISTS idx_audit_events_occurred_at ON audit_events(occurred_at);
CREATE INDEX IF NOT EXISTS idx_audit_events_actor       ON audit_events(actor_type, actor_id);
CREATE INDEX IF NOT EXISTS idx_audit_events_target      ON audit_events(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_audit_events_action      ON audit_events(action);

CREATE OR REPLACE FUNCTION audit_events_prevent_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'audit_events rows are immutable';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_events_no_update ON audit_events;
CREATE TRIGGER audit_events_no_update
    BEFORE UPDATE ON audit_events
    FOR EACH ROW EXECUTE FUNCTION audit_events_prevent_mutation();

DROP TRIGGER IF EXISTS audit_events_no_delete ON audit_events;
CREATE TRIGGER audit_events_no_delete
    BEFORE DELETE ON audit_events
    FOR EACH ROW EXECUTE FUNCTION audit_events_prevent_mutation();

CREATE TABLE IF NOT EXISTS retention_policies (
    policy_id            TEXT PRIMARY KEY,
    data_class           TEXT NOT NULL UNIQUE,
    retention_days       INTEGER,
    anonymise_not_delete INTEGER NOT NULL DEFAULT 0,
    policy_note          TEXT,
    created_at           TEXT NOT NULL,
    updated_at           TEXT NOT NULL
);

INSERT INTO retention_policies (policy_id, data_class, retention_days, anonymise_not_delete, policy_note, created_at, updated_at)
VALUES
    ('rp-sessions',    'participant_sessions', 90,   0,
     'Expired sessions purged after 90 days. Safe to reduce; do not set below session lifetime.',
     to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
     to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
    ('rp-oidc',        'oidc_transactions',    30,   0,
     'Consumed or expired OIDC transactions purged after 30 days.',
     to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
     to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
    ('rp-invitations', 'invitations',          365,  0,
     'Unused or expired invitations purged after 1 year. Adjust per institutional policy.',
     to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
     to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
    ('rp-attempts',    'attempts',             NULL, 0,
     'Retained indefinitely by default. Consult your institutional data-retention policy before setting a value.',
     to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
     to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
    ('rp-participants','participants',         NULL, 1,
     'Anonymised on explicit operator request; never auto-deleted. Profile PII replaced with stable hashed placeholders.',
     to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
     to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
ON CONFLICT (policy_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS admin_users (
    admin_id        TEXT PRIMARY KEY,
    email           TEXT NOT NULL,
    full_name       TEXT NOT NULL,
    password_hash   TEXT NOT NULL,
    role            TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('owner', 'admin')),
    status          TEXT NOT NULL DEFAULT 'pending_2fa' CHECK (status IN ('pending_2fa', 'active', 'disabled')),
    totp_secret_enc TEXT,
    totp_verified   INTEGER NOT NULL DEFAULT 0,
    totp_last_step  INTEGER,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL,
    last_login_at   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_users_email_lower ON admin_users (LOWER(email));
CREATE INDEX IF NOT EXISTS idx_admin_users_status ON admin_users(status);

CREATE TABLE IF NOT EXISTS admin_recovery_codes (
    code_id    TEXT PRIMARY KEY,
    admin_id   TEXT NOT NULL REFERENCES admin_users(admin_id) ON DELETE CASCADE,
    code_hash  TEXT NOT NULL,
    used_at    TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_recovery_admin ON admin_recovery_codes(admin_id);

CREATE TABLE IF NOT EXISTS admin_sessions (
    session_id   TEXT PRIMARY KEY,
    admin_id     TEXT NOT NULL REFERENCES admin_users(admin_id) ON DELETE CASCADE,
    token_hash   TEXT NOT NULL UNIQUE,
    mfa_verified INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL,
    expires_at   TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    revoked_at   TEXT,
    user_agent   TEXT
);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin ON admin_sessions(admin_id);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires ON admin_sessions(expires_at);

CREATE TABLE IF NOT EXISTS admin_invites (
    invite_id   TEXT PRIMARY KEY,
    email       TEXT NOT NULL,
    full_name   TEXT NOT NULL,
    role        TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('owner', 'admin')),
    token_hash  TEXT NOT NULL UNIQUE,
    invited_by  TEXT REFERENCES admin_users(admin_id),
    expires_at  TEXT NOT NULL,
    consumed_at TEXT,
    revoked_at  TEXT,
    created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_invites_email_lower ON admin_invites (LOWER(email));

CREATE TABLE IF NOT EXISTS seasons (
    season_id       TEXT PRIMARY KEY,
    organisation_id TEXT NOT NULL REFERENCES organisations(organisation_id),
    name            TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'completed', 'archived')),
    timezone        TEXT NOT NULL DEFAULT 'UTC',
    release_weekday INTEGER NOT NULL DEFAULT 3,
    release_hour    INTEGER NOT NULL DEFAULT 18,
    release_minute  INTEGER NOT NULL DEFAULT 0,
    started_at      TEXT NOT NULL,
    ended_at        TEXT,
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_seasons_org ON seasons(organisation_id);

CREATE TABLE IF NOT EXISTS season_allocations (
    allocation_id      TEXT PRIMARY KEY,
    season_id          TEXT NOT NULL REFERENCES seasons(season_id) ON DELETE CASCADE,
    week_number        INTEGER NOT NULL,
    mission_id         TEXT NOT NULL,
    mission_version    TEXT NOT NULL,
    scheduled_start_at TEXT NOT NULL,
    scheduled_end_at   TEXT NOT NULL,
    UNIQUE(season_id, week_number),
    UNIQUE(season_id, mission_id)
);

CREATE TABLE IF NOT EXISTS xp_ledger (
    entry_id       TEXT PRIMARY KEY,
    participant_id TEXT NOT NULL REFERENCES participants(participant_id) ON DELETE CASCADE,
    season_id      TEXT,
    event_key      TEXT NOT NULL UNIQUE,
    reason         TEXT NOT NULL,
    xp_delta       INTEGER NOT NULL,
    rule_version   TEXT NOT NULL DEFAULT '1.0',
    created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_xp_ledger_participant ON xp_ledger(participant_id);

CREATE TABLE IF NOT EXISTS player_badges (
    award_id       TEXT PRIMARY KEY,
    participant_id TEXT NOT NULL REFERENCES participants(participant_id) ON DELETE CASCADE,
    badge_id       TEXT NOT NULL,
    season_id      TEXT,
    award_key      TEXT NOT NULL UNIQUE,
    xp_awarded     INTEGER NOT NULL DEFAULT 0,
    awarded_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_player_badges_participant ON player_badges(participant_id);
