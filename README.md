# CyberQuest by BaitCheck

**Play Smart. Stay Secure.**

CyberQuest is an interactive, multi-tenant cybersecurity, privacy (NDPA/GDPR), and fraud-awareness game platform tightly integrated with **BaitCheck v2** (`v2.baitcheck.io`). It delivers **53 short weekly interactive missions** across **7 server-authoritative game modes** tailored to African and global modern financial-services and enterprise threats.

## What Is Implemented

- **53-Week Verified Mission Catalogue (`examples/missions/`, `VALID=53 FAILED=0`):** Covers all 53 ISO weeks of the year — all 15 original scenarios refreshed for 2026+ threats plus 38 new scenarios spanning WhatsApp fraud, AI voice/video deepfakes, Shadow AI, BEC, MFA push bombing, Quishing, instant-rail/POS/MoMo reversal scams, SIM-swap containment, rogue OAuth apps, NDPA/GDPR data protection, physical drop-boxes, and supply-chain attacks.
- **7 Server-Authoritative Game Modes:**
  1. **Live Chat Confrontation (`chat_confrontation`, 9 missions):** 3-turn simulated WhatsApp, Microsoft Teams, or live voice-clone call with real-time attacker pushback bubbles.
  2. **Rapid-Fire Inbox Defender (`triage_blitz`, 9 missions):** Arcade-style 5-alert deck across Email, WhatsApp, SMS, MFA, QR PDFs, and LinkedIn (**Approve / Safe**, **Verify Out-of-Band**, **Block & Report**).
  3. **Crisis Response Sequencer (`sequence_order`, 9 missions):** 5-step breach containment ordering (SIM-swap, NDPA 72-hour leak, Golden-Hour wire recall, rogue OAuth revocation, hardware drop).
  4. **Signal Sort (`drag_and_drop`, 6 missions):** Drag-or-tap classification into governance lanes.
  5. **Forensic Evidence Hunt (`hotspot` / `inspect` + `single_choice`, 20 missions):** Interactive visual evidence inspection paired with tactical response selection.
- **Gamified Campaign-Scoped Player Portal (`/player/`):** Employees authenticate via Google OIDC or single-use private invitation links, see only their organisation's assigned campaigns, enjoy a dark-navy **"Next Mission Ready" Hero Spotlight**, **Defender Rank & Season Journey HUD**, 53-week **Search / Status / Game-Mode filters**, live **Game HUD** with mutable Web Audio SFX, **Rank `S / A / B / C`** radial SVG score debrief, private bank-only leaderboard (unauthenticated requests return `[]`), and Practice Mode replays.
- **Native Multi-Tenant BaitCheck v2 Integration (`/api/integrations/baitcheck/*`):** Authenticated via a single shared HMAC secret (`CYBERQUEST_INTERNAL_SECRET`), allowing each tenant admin to manage their organisation's entire CyberQuest programme natively inside `v2.baitcheck.io/cyberquest` (roster sync, branded invite emails, 53-week/12-week/custom campaign launcher, cadence/timezone scheduling, private leaderboard, and automatic EWMA risk-credit webhooks on ≥70% completions).
- **Platform Admin Console (`/admin/`) & Anonymized Ecosystem Benchmarks:** Mandatory TOTP 2FA operator console retaining all Overview, People, Campaigns, and Settings workflows plus a new **Ecosystem Benchmarks** tab (`GET /api/operator/ecosystem-benchmarks` & `/export.csv`) providing strictly zero-PII, k-anonymized cross-organisation aggregates (≥3 orgs for org quartiles; ≥2 orgs & ≥5 attempts for functional rollups) for ecosystem threat reports.
- **Configurable Challenge Frequency:** Six calendar-aligned cadences (`hourly`, `daily`, `weekly`, `monthly`, `quarterly`, `annually`) with IANA timezone support and full progress preservation on schedule changes. See [docs/challenge-frequency.md](docs/challenge-frequency.md).
- **Server-Authoritative Mission Package Contract (v0.1):** Strict separation of player-facing `mission.yaml` from server-only `server.yaml` scoring and answers (`FORBIDDEN_PLAYER_KEYS` enforced by both runtime and validator), with dynamic discovery and immutable `package_snapshots` versioning.

## Mission Authoring & Validation Workflow

Each mission package under `examples/missions/<mission-id>/` follows Contract v0.1:

```text
mission-name/
├── mission.yaml          # Player-facing mission content (no scores, answers, or feedback)
├── server.yaml           # Server-authoritative answers, scoring, and feedback
├── asset-manifest.yaml   # Declared assets with SHA-256 checksums & provenance
├── assets/               # Sanitized local vector/image assets (optional for chat/blitz/sequence/sort)
└── README.md             # Scenario overview & notes
```

### Validating All 53 Missions

```bash
python3 -m venv /tmp/cq-val-venv
/tmp/cq-val-venv/bin/pip install -r tools/mission-validator/requirements.txt
for d in examples/missions/*/; do
  /tmp/cq-val-venv/bin/python tools/mission-validator/validate_mission.py "$d"
done
```

## Technology & Deployment

- **Runtime:** Node.js 22 + Express + native async PostgreSQL 16 (`pg.Pool`)
- **Frontends:** React + TypeScript + Vite + Tailwind CSS v4 (`/player/` and `/admin/`)
- **Database Migrations:** Idempotent PostgreSQL 16 schema migrations under `runtime/migrations-pg/` (advisory-locked on startup; append-only `PL/pgSQL` triggers on `audit_events`)
- **Required Env Vars (`docker-compose.yml`):** `DATABASE_URL` (e.g. `postgresql://baitcheck_owner:<pw>@melbicom-postgres-1:5432/cyberquest`), `BAITQUEST_SESSION_SECRET`, `CYBERQUEST_INTERNAL_SECRET`, `BAITCHECK_WEBHOOK_SECRET`, `BAITCHECK_V2_URL=https://v2.baitcheck.io`
- **Deployment Target:** Docker Compose behind Caddy at `https://play.baitcheck.io/`, sharing the private `melbicom_default` PostgreSQL network with BaitCheck v2
- **Encrypted DR Backups:** Automatically dumped, `age`-encrypted (`cyberquest-pg-*.dump.age`), and replicated hourly to Hetzner + Backblaze B2 alongside BaitCheck v2 via `baitcheck-v2/infra/dr/backup.sh`

**Data preservation:** Never drop the `cyberquest` database or run `docker compose down -v` on the PostgreSQL host during routine updates.

## Licence & Contributing

Licensed under the [Apache License 2.0](LICENSE). Mission content carries package-level `CC-BY-4.0` declarations. See [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), and [SECURITY.md](SECURITY.md).
