CREATE UNIQUE INDEX IF NOT EXISTS idx_attempts_official_unique
    ON attempts (participant_id, mission_id)
    WHERE mode = 'official' AND participant_id IS NOT NULL;
