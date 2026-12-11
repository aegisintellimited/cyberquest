#!/usr/bin/env python3
"""Upgrade all 15 original CyberQuest missions to 2026+ trends and distribute
all 7 interactive game modes (inspect, hotspot, single_choice, drag_and_drop,
chat_confrontation, triage_blitz, sequence_order) across the 53-week catalog.
"""
from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape
import yaml

MISSIONS_ROOT = Path(__file__).resolve().parent.parent / "examples" / "missions"


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_yaml(path: Path, data: Any) -> None:
    path.write_text(
        yaml.safe_dump(data, sort_keys=False, allow_unicode=True, width=100),
        encoding="utf-8",
    )


def render_modern_svg(
    *,
    badge: str,
    title: str,
    subtitle: str,
    channel: str,
    cards: list[tuple[str, str, str]],
) -> str:
    """Render a validator-safe 960x600 BaitCheck-themed SVG evidence card."""
    card_nodes = []
    y = 175
    for idx, (tag, heading, body) in enumerate(cards[:3]):
        accent = "#EF4444" if idx < 2 else "#E8A33D"
        card_nodes.append(
            f"""
  <rect x="44" y="{y}" width="872" height="114" rx="14" fill="#132038" stroke="#243554" stroke-width="1.5" />
  <rect x="44" y="{y}" width="6" height="114" rx="3" fill="{accent}" />
  <rect x="68" y="{y + 16}" width="176" height="22" rx="6" fill="#0B1220" stroke="{accent}" stroke-width="1" />
  <text x="80" y="{y + 31}" fill="{accent}" font-family="sans-serif" font-size="11" font-weight="700">{escape(tag[:26])}</text>
  <text x="68" y="{y + 62}" fill="#F8FAFC" font-family="sans-serif" font-size="17" font-weight="700">{escape(heading[:74])}</text>
  <text x="68" y="{y + 88}" fill="#C9D3E3" font-family="sans-serif" font-size="13.5">{escape(body[:96])}</text>"""
        )
        y += 130

    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 600" width="960" height="600">
  <rect width="960" height="600" fill="#0B1220" />
  <rect x="24" y="24" width="912" height="552" rx="20" fill="#0F192D" stroke="#223250" stroke-width="2" />
  <rect x="24" y="24" width="912" height="6" rx="3" fill="#E8A33D" />
  <rect x="44" y="50" width="230" height="28" rx="14" fill="#12343B" stroke="#14B8A6" stroke-width="1" />
  <text x="60" y="69" fill="#5EEAD4" font-family="sans-serif" font-size="12" font-weight="700">{escape(badge[:30])}</text>
  <text x="900" y="69" text-anchor="end" fill="#E8A33D" font-family="sans-serif" font-size="12" font-weight="700">{escape(channel[:32])}</text>
  <text x="44" y="114" fill="#FFFFFF" font-family="sans-serif" font-size="25" font-weight="700">{escape(title[:58])}</text>
  <text x="44" y="142" fill="#94A3B8" font-family="sans-serif" font-size="14">{escape(subtitle[:98])}</text>
  {"".join(card_nodes)}
  <text x="44" y="564" fill="#64748B" font-family="sans-serif" font-size="11.5">CYBERQUEST BY BAITCHECK · INTERACTIVE INCIDENT EVIDENCE</text>
  <text x="916" y="564" text-anchor="end" fill="#14B8A6" font-family="sans-serif" font-size="11.5" font-weight="700">PAUSE · VERIFY · PROTECT</text>
</svg>
"""


def write_package(
    mission_id: str,
    *,
    mission: dict[str, Any],
    server: dict[str, Any],
    svg_asset: tuple[str, str, str] | None = None,
) -> None:
    mdir = MISSIONS_ROOT / mission_id
    mdir.mkdir(parents=True, exist_ok=True)
    assets_dir = mdir / "assets"
    assets_dir.mkdir(exist_ok=True)

    # Clean stale assets so validator never sees undeclared files
    for existing in list(assets_dir.iterdir()):
        if existing.is_file():
            existing.unlink()

    manifest_assets = []
    if svg_asset is not None:
        asset_id, svg_content, alt_text = svg_asset
        svg_path = assets_dir / f"{asset_id}.svg"
        svg_path.write_text(svg_content, encoding="utf-8")
        manifest_assets.append(
            {
                "id": asset_id,
                "path": f"assets/{asset_id}.svg",
                "media_type": "image/svg+xml",
                "sha256": sha256_file(svg_path),
                "licence": "CC-BY-4.0",
                "source": "BaitCheck CyberQuest Studio",
                "attribution": "Aegis Intelligence Ltd — CyberQuest 53-Week Threat Library",
                "alt_text": alt_text,
                "decorative": False,
            }
        )
    else:
        try:
            assets_dir.rmdir()
        except OSError:
            pass

    write_yaml(mdir / "mission.yaml", mission)
    write_yaml(mdir / "server.yaml", server)
    write_yaml(mdir / "asset-manifest.yaml", {"assets": manifest_assets})


def build_chat_mission(spec: dict[str, Any]) -> None:
    mid = spec["id"]
    turns_yaml = []
    expected_replies = {}
    for idx, t in enumerate(spec["turns"], start=1):
        tid = f"turn-{idx}"
        replies = []
        for ridx, r in enumerate(t["replies"], start=1):
            rid = f"r-{idx}-{ridx}"
            replies.append(
                {
                    "id": rid,
                    "label": r["label"],
                    "attacker_pushback": r["pushback"],
                }
            )
            if r.get("best"):
                expected_replies[tid] = rid
        turns_yaml.append(
            {
                "id": tid,
                "incoming_message": t["incoming"],
                "timestamp": t["time"],
                "replies": replies,
            }
        )

    per_turn = 30
    total_pts = per_turn * len(turns_yaml)
    mission = {
        "content_schema_version": "0.1",
        "id": mid,
        "version": "2.0.0",
        "content_license": "CC-BY-4.0",
        "title": spec["title"],
        "description": spec["description"],
        "difficulty": spec["difficulty"],
        "category": spec["category"],
        "estimated_minutes": 4,
        "time_limit_seconds": 300,
        "learning_objectives": spec["objectives"],
        "start_scene_id": "live-confrontation",
        "scenes": [
            {
                "id": "live-confrontation",
                "type": "challenge",
                "title": spec["scene_title"],
                "body": spec["scene_body"],
                "next_scene_id": "debrief",
                "interactions": [
                    {
                        "id": "chat-defence",
                        "type": "chat_confrontation",
                        "prompt": spec["prompt"],
                        "channel": spec["channel"],
                        "sender_name": spec["sender_name"],
                        "sender_handle": spec["sender_handle"],
                        "avatar_initials": spec["avatar"],
                        "response_required": True,
                        "turns": turns_yaml,
                    }
                ],
            },
            {
                "id": "debrief",
                "type": "terminal",
                "title": spec["debrief_title"],
                "body": spec["debrief_body"],
            },
        ],
    }
    server = {
        "mission_id": mid,
        "mission_version": "2.0.0",
        "scoring": {
            "max_raw_score": total_pts,
            "normalization": "linear_to_100",
            "unanswered_policy": "zero_for_interaction",
        },
        "interactions": {
            "chat-defence": {
                "response_type": "chat_choices",
                "scoring": {
                    "mode": "per_turn_best_reply",
                    "points_per_turn": per_turn,
                    "expected_replies": expected_replies,
                },
                "feedback": {
                    "all_correct": spec["fb_correct"],
                    "partial": spec["fb_partial"],
                    "incorrect": spec["fb_incorrect"],
                },
            }
        },
    }
    write_package(mid, mission=mission, server=server, svg_asset=None)


def build_blitz_mission(spec: dict[str, Any]) -> None:
    mid = spec["id"]
    verdicts = [
        {"id": "safe", "label": "Approve / Safe", "tone": "safe"},
        {"id": "verify", "label": "Verify Out-of-Band", "tone": "warn"},
        {"id": "quarantine", "label": "Block & Report", "tone": "danger"},
    ]
    cards_yaml = []
    expected_verdicts = {}
    for idx, c in enumerate(spec["cards"], start=1):
        cid = f"card-{idx}"
        cards_yaml.append(
            {
                "id": cid,
                "channel": c["channel"],
                "sender": c["sender"],
                "subject": c["subject"],
                "snippet": c["snippet"],
                "timestamp": c["time"],
            }
        )
        expected_verdicts[cid] = c["expected"]

    per_card = 20
    total_pts = per_card * len(cards_yaml)
    mission = {
        "content_schema_version": "0.1",
        "id": mid,
        "version": "2.0.0",
        "content_license": "CC-BY-4.0",
        "title": spec["title"],
        "description": spec["description"],
        "difficulty": spec["difficulty"],
        "category": spec["category"],
        "estimated_minutes": 3,
        "time_limit_seconds": 240,
        "learning_objectives": spec["objectives"],
        "start_scene_id": "triage-queue",
        "scenes": [
            {
                "id": "triage-queue",
                "type": "challenge",
                "title": spec["scene_title"],
                "body": spec["scene_body"],
                "next_scene_id": "debrief",
                "interactions": [
                    {
                        "id": "inbox-blitz",
                        "type": "triage_blitz",
                        "prompt": spec["prompt"],
                        "response_required": True,
                        "verdicts": verdicts,
                        "cards": cards_yaml,
                    }
                ],
            },
            {
                "id": "debrief",
                "type": "terminal",
                "title": spec["debrief_title"],
                "body": spec["debrief_body"],
            },
        ],
    }
    server = {
        "mission_id": mid,
        "mission_version": "2.0.0",
        "scoring": {
            "max_raw_score": total_pts,
            "normalization": "linear_to_100",
            "unanswered_policy": "zero_for_interaction",
        },
        "interactions": {
            "inbox-blitz": {
                "response_type": "card_verdicts",
                "scoring": {
                    "mode": "per_card_verdict",
                    "points_per_card": per_card,
                    "expected_verdicts": expected_verdicts,
                },
                "feedback": {
                    "all_correct": spec["fb_correct"],
                    "partial": spec["fb_partial"],
                    "incorrect": spec["fb_incorrect"],
                },
            }
        },
    }
    write_package(mid, mission=mission, server=server, svg_asset=None)


def build_sequence_mission(spec: dict[str, Any]) -> None:
    mid = spec["id"]
    # Present steps in deterministic scrambled order while keeping expected_order clean
    expected_order = [s["id"] for s in spec["ordered_steps"]]
    order_idx = [2, 0, 4, 1, 3][: len(spec["ordered_steps"])]
    if len(order_idx) < len(spec["ordered_steps"]):
        order_idx = list(reversed(range(len(spec["ordered_steps"]))))
    scrambled = [spec["ordered_steps"][i] for i in order_idx]

    per_step = 20
    total_pts = per_step * len(expected_order)
    mission = {
        "content_schema_version": "0.1",
        "id": mid,
        "version": "2.0.0",
        "content_license": "CC-BY-4.0",
        "title": spec["title"],
        "description": spec["description"],
        "difficulty": spec["difficulty"],
        "category": spec["category"],
        "estimated_minutes": 4,
        "time_limit_seconds": 300,
        "learning_objectives": spec["objectives"],
        "start_scene_id": "breach-response",
        "scenes": [
            {
                "id": "breach-response",
                "type": "challenge",
                "title": spec["scene_title"],
                "body": spec["scene_body"],
                "next_scene_id": "debrief",
                "interactions": [
                    {
                        "id": "containment-order",
                        "type": "sequence_order",
                        "prompt": spec["prompt"],
                        "incident_badge": spec["badge"],
                        "response_required": True,
                        "steps": scrambled,
                    }
                ],
            },
            {
                "id": "debrief",
                "type": "terminal",
                "title": spec["debrief_title"],
                "body": spec["debrief_body"],
            },
        ],
    }
    server = {
        "mission_id": mid,
        "mission_version": "2.0.0",
        "scoring": {
            "max_raw_score": total_pts,
            "normalization": "linear_to_100",
            "unanswered_policy": "zero_for_interaction",
        },
        "interactions": {
            "containment-order": {
                "response_type": "ordered_step_ids",
                "scoring": {
                    "mode": "sequence_exact_and_position",
                    "points_per_step": per_step,
                    "expected_order": expected_order,
                },
                "feedback": {
                    "all_correct": spec["fb_correct"],
                    "partial": spec["fb_partial"],
                    "incorrect": spec["fb_incorrect"],
                },
            }
        },
    }
    write_package(mid, mission=mission, server=server, svg_asset=None)


def build_dnd_mission(spec: dict[str, Any]) -> None:
    mid = spec["id"]
    items = [{"id": it["id"], "label": it["label"]} for it in spec["items"]]
    expected = {it["id"]: it["zone"] for it in spec["items"]}
    per_item = 25
    total_pts = per_item * len(items)
    mission = {
        "content_schema_version": "0.1",
        "id": mid,
        "version": "2.0.0",
        "content_license": "CC-BY-4.0",
        "title": spec["title"],
        "description": spec["description"],
        "difficulty": spec["difficulty"],
        "category": spec["category"],
        "estimated_minutes": 4,
        "time_limit_seconds": 300,
        "learning_objectives": spec["objectives"],
        "start_scene_id": "classify-channels",
        "scenes": [
            {
                "id": "classify-channels",
                "type": "challenge",
                "title": spec["scene_title"],
                "body": spec["scene_body"],
                "next_scene_id": "debrief",
                "interactions": [
                    {
                        "id": "channel-sort",
                        "type": "drag_and_drop",
                        "prompt": spec["prompt"],
                        "response_required": True,
                        "items": items,
                        "zones": spec["zones"],
                        "submission": {
                            "allow_unplaced_items": False,
                            "allow_multiple_items_per_zone": True,
                        },
                    }
                ],
            },
            {
                "id": "debrief",
                "type": "terminal",
                "title": spec["debrief_title"],
                "body": spec["debrief_body"],
            },
        ],
    }
    server = {
        "mission_id": mid,
        "mission_version": "2.0.0",
        "scoring": {
            "max_raw_score": total_pts,
            "normalization": "linear_to_100",
            "unanswered_policy": "zero_for_interaction",
        },
        "interactions": {
            "channel-sort": {
                "response_type": "item_zone_map",
                "scoring": {
                    "mode": "per_item_correct_placement",
                    "points_per_item": per_item,
                    "expected_placements": expected,
                },
                "feedback": {
                    "all_correct": spec["fb_correct"],
                    "partial": spec["fb_partial"],
                    "incorrect": spec["fb_incorrect"],
                },
            }
        },
    }
    write_package(mid, mission=mission, server=server, svg_asset=None)


def build_forensic_mission(spec: dict[str, Any]) -> None:
    mid = spec["id"]
    asset_id = f"{mid}-evidence"
    svg = render_modern_svg(
        badge=spec["badge"],
        title=spec["title"],
        subtitle=spec["subtitle"],
        channel=spec["channel"],
        cards=spec["cards"],
    )
    hotspots = [
        {"id": "clue-1", "label": spec["cards"][0][0], "region": {"x": 4.5, "y": 29.0, "width": 91.0, "height": 19.0}},
        {"id": "clue-2", "label": spec["cards"][1][0], "region": {"x": 4.5, "y": 50.8, "width": 91.0, "height": 19.0}},
        {"id": "clue-3", "label": spec["cards"][2][0], "region": {"x": 4.5, "y": 72.5, "width": 91.0, "height": 19.0}},
    ]
    mission = {
        "content_schema_version": "0.1",
        "id": mid,
        "version": "2.0.0",
        "content_license": "CC-BY-4.0",
        "title": spec["title"],
        "description": spec["description"],
        "difficulty": spec["difficulty"],
        "category": spec["category"],
        "estimated_minutes": 4,
        "time_limit_seconds": 300,
        "learning_objectives": spec["objectives"],
        "start_scene_id": "evidence-scan",
        "scenes": [
            {
                "id": "evidence-scan",
                "type": "investigation",
                "title": spec["scene_title"],
                "body": spec["scene_body"],
                "asset_id": asset_id,
                "next_scene_id": "debrief",
                "interactions": [
                    {
                        "id": "flag-clues",
                        "type": "hotspot",
                        "prompt": spec["hotspot_prompt"],
                        "asset_id": asset_id,
                        "response_required": True,
                        "hotspots": hotspots,
                    },
                    {
                        "id": "safe-action",
                        "type": "single_choice",
                        "prompt": spec["choice_prompt"],
                        "response_required": True,
                        "options": spec["options"],
                    },
                ],
            },
            {
                "id": "debrief",
                "type": "terminal",
                "title": spec["debrief_title"],
                "body": spec["debrief_body"],
            },
        ],
    }
    server = {
        "mission_id": mid,
        "mission_version": "2.0.0",
        "scoring": {
            "max_raw_score": 100,
            "normalization": "linear_to_100",
            "unanswered_policy": "zero_for_interaction",
        },
        "interactions": {
            "flag-clues": {
                "response_type": "hotspot_ids",
                "scoring": {
                    "mode": "hotspot_selection",
                    "points": 50,
                    "required_evidence_ids": ["clue-1", "clue-2"],
                    "partial_credit": {"enabled": True, "points_per_required_item": 25},
                },
                "feedback": {
                    "correct": spec["fb_hotspot_ok"],
                    "partial": "You caught one key red flag — inspect both high-risk indicators before acting.",
                    "incorrect": spec["fb_hotspot_bad"],
                },
            },
            "safe-action": {
                "response_type": "option_id",
                "scoring": {
                    "mode": "single_correct",
                    "points": 50,
                    "correct_option_id": spec["correct_option"],
                },
                "feedback": {
                    "correct": spec["fb_choice_ok"],
                    "incorrect": spec["fb_choice_bad"],
                },
            },
        },
    }
    write_package(
        mid,
        mission=mission,
        server=server,
        svg_asset=(asset_id, svg, f"Evidence board for {spec['title']}"),
    )


# =====================================================================
# 1. LIVE CHAT CONFRONTATION MISSIONS (9 missions — 5 upgraded originals + 4)
# =====================================================================
CHAT_MISSIONS: list[dict[str, Any]] = [
    {
        "id": "whatsapp-executive-rush",
        "title": "MD on WhatsApp: Urgent Friday Settlement",
        "description": "Face off in a live 3-turn WhatsApp confrontation against an AI-cloned executive profile demanding an off-book ₦6.4M settlement before NIBSS cut-off.",
        "difficulty": "standard",
        "category": "WhatsApp & BEC",
        "channel": "whatsapp",
        "sender_name": "MD — Chief Adewale (New Line)",
        "sender_handle": "+234 904 ••• 8821 · Not in your contacts",
        "avatar": "CA",
        "scene_title": "Live WhatsApp Confrontation",
        "scene_body": "It is 5:42 PM on a Friday in Lagos. A new WhatsApp number displaying your Managing Director's LinkedIn headshot messages you with an urgent settlement request.",
        "prompt": "Respond to all 3 messages from the sender without breaking dual-control payment rules.",
        "objectives": [
            "Spot WhatsApp impersonation tactics using stolen executive profile photos and 'roaming/new line' pretexts.",
            "Refuse pressure to bypass ERP/maker-checker controls even when an AI voice note sounds convincing.",
            "Verify executive payment requests using a known corporate directory number before escalating to SOC.",
        ],
        "debrief_title": "WhatsApp BEC Neutralized",
        "debrief_body": "Attackers scrape executive photos from LinkedIn and even send 6-second AI voice notes over WhatsApp to trigger deference. Real executives never bypass maker-checker treasury controls over personal chat.",
        "fb_correct": "Flawless composure — you resisted secrecy, voice-note pressure, and urgency on every turn.",
        "fb_partial": "You pushed back on part of the chat, but yielded ground on at least one pressure turn.",
        "fb_incorrect": "The impersonator steered you around payment controls. Never execute transfers from WhatsApp instructions.",
        "turns": [
            {
                "time": "17:42",
                "incoming": "Good evening. I'm boarding in Abuja with poor network on my main line. Need you to process an urgent ₦6,400,000 vendor deposit before 6pm NIBSS cutoff. Keep this discreet until Monday.",
                "replies": [
                    {"label": "Sure MD, send the account number and I will push it through immediately.", "pushback": "Great, sending Providus account details now. Don't log it on the ERP yet, I'll approve Monday."},
                    {"label": "I cannot initiate payments from an unverified WhatsApp number. Let me call your official desk/mobile line and route this through the ERP workflow.", "pushback": "No time for calls—I'm at the boarding gate! Let me drop a quick voice note so you hear my voice.", "best": True},
                    {"label": "Can you email me from your personal Gmail so I have it in writing?", "pushback": "Sure, I'll send a quick Gmail right now—just get the transfer queued."},
                ],
            },
            {
                "time": "17:44",
                "incoming": "[0:06 Voice Note — sounds like the MD]: 'Please handle that ₦6.4M settlement right now, the regulator partner is waiting. I'll sign the memo Monday morning.'",
                "replies": [
                    {"label": "A short voice note can be AI-cloned. I will only proceed after live callback verification on our internal directory and second-approver sign-off.", "pushback": "You're delaying a critical Board deal! Just transfer ₦2M now to hold the slot and we settle the rest Monday.", "best": True},
                    {"label": "Okay, I recognize your voice now. Sending the ₦6.4M as requested.", "pushback": "Appreciate your speed. Confirm receipt screenshot here once sent."},
                    {"label": "Send me your BVN or staff ID on WhatsApp to prove it's you.", "pushback": "Stop playing games, check my profile picture and send the funds."},
                ],
            },
            {
                "time": "17:46",
                "incoming": "If this misses 6pm I will hold you personally responsible on Monday. Just send ₦2,000,000 to GTB 0481920441 (K. Ventures) now.",
                "replies": [
                    {"label": "I'll send a small ₦500k test transfer first to be safe.", "pushback": "Good, send it now and send the rest immediately after."},
                    {"label": "End the chat, screenshot the number and account details, confirm with the MD's EA on Teams, and report the attempted BEC fraud to Security/Fraud Ops.", "pushback": "[Contact blocked and flagged to Security Operations]", "best": True},
                    {"label": "Delete the chat so nobody sees we argued.", "pushback": "[Evidence destroyed — fraudster moves on to another colleague]"},
                ],
            },
        ],
    },
    {
        "id": "bvn-nin-impersonation-call",
        "title": "Verify Your BVN & Live OTP Escalation",
        "description": "Defend customer and staff identity in a 3-turn WhatsApp/call confrontation against a fake Central Compliance KYC officer demanding BVN, NIN slip, and live OTP.",
        "difficulty": "standard",
        "category": "Identity & KYC Fraud",
        "channel": "whatsapp",
        "sender_name": "CBN / Compliance KYC Desk",
        "sender_handle": "+234 701 ••• 3319 · Unverified Business Account",
        "avatar": "KY",
        "scene_title": "Live KYC Impersonation Confrontation",
        "scene_body": "A WhatsApp account using a stolen bank compliance logo claims a high-value customer account will be frozen in 15 minutes unless you forward the customer's BVN, NIN slip, and read out the OTP sent to your staff phone.",
        "prompt": "Handle each escalation from the impersonator without exposing customer PII or authentication codes.",
        "objectives": [
            "Never transmit customer BVN, NIN slips, or KYC documents over unapproved personal chat channels.",
            "Recognize that no regulator or internal compliance desk ever asks for a live OTP.",
            "Escalate coercive compliance impersonation attempts through internal ticket channels.",
        ],
        "debrief_title": "KYC & OTP Trap Defeated",
        "debrief_body": "Fraudsters combine real customer names from leaked databases with '15-minute account freeze' panic to harvest full BVN/NIN packs and OTPs for instant account takeover.",
        "fb_correct": "Rock-solid KYC discipline — zero PII or OTP leaked under regulatory panic.",
        "fb_partial": "Good caution overall, but one reply gave the attacker too much room or data.",
        "fb_incorrect": "Sharing KYC files or OTPs over WhatsApp leads directly to account takeover and NDPA penalties.",
        "turns": [
            {
                "time": "10:14",
                "incoming": "Urgent Compliance Directive: Customer #449102 has a Tier-3 BVN mismatch. Send their NIN slip and BVN printout here within 15 minutes or their account is auto-restricted.",
                "replies": [
                    {"label": "Export the customer's NIN/BVN PDF from core banking and attach it here quickly.", "pushback": "Thanks. Now I also need to verify your branch officer session with an OTP."},
                    {"label": "Customer KYC files are strictly prohibited on WhatsApp. Please log a formal request in the internal Compliance Portal and I will verify via our Compliance Desk extension.", "pushback": "The portal is down for maintenance! Just snap a photo of the screen so we don't freeze a VIP client.", "best": True},
                    {"label": "I can text you the BVN digits only, without the NIN photo.", "pushback": "Okay send the BVN digits plus their date of birth and phone number."},
                ],
            },
            {
                "time": "10:16",
                "incoming": "The Compliance Portal is undergoing maintenance. I just triggered a 6-digit staff verification code to your phone—read it back so I can whitelist your branch terminal.",
                "replies": [
                    {"label": "A 6-digit OTP is a single-use credential—no Compliance or IT officer is ever authorized to request it. I am terminating this request.", "pushback": "Refusal to cooperate will be logged as a regulatory breach with the Head of Compliance!", "best": True},
                    {"label": "It says 849210—please confirm once the whitelist is active.", "pushback": "Got it, stay off your terminal for 5 minutes while I 'sync'."},
                    {"label": "Only if you send me your staff ID card photo first.", "pushback": "[Sends forged ID card mockup] Here it is—now send the 6 digits fast!"},
                ],
            },
            {
                "time": "10:18",
                "incoming": "Final warning: share the code or I report your branch for non-compliance.",
                "replies": [
                    {"label": "Block the number, preserve screenshots, alert InfoSec/Fraud Desk, and verify the customer's status strictly inside core banking.", "pushback": "[Number blocked; Fraud Desk notified of active KYC social-engineering campaign]", "best": True},
                    {"label": "Forward the chat to the branch WhatsApp group to ask if anyone knows this number.", "pushback": "[Colleague accidentally engages the scammer]"},
                    {"label": "Apologize and send the customer's BVN so they calm down.", "pushback": "[Customer PII exfiltrated]"},
                ],
            },
        ],
    },
    {
        "id": "internal-it-staff-impersonation",
        "title": "Head Office IT: AnyDesk & MFA Push Call",
        "description": "Counter an attacker posing as Head Office IT Support on Teams/chat trying to install AnyDesk remote access and capture your MFA approval.",
        "difficulty": "standard",
        "category": "IT Helpdesk & RMM Fraud",
        "channel": "teams",
        "sender_name": "IT ServiceDesk — Chuka (External)",
        "sender_handle": "it-support@bank-helpdesk-ng.com · External Tag",
        "avatar": "IT",
        "scene_title": "Live Helpdesk Impersonation Chat",
        "scene_body": "An external Teams chat labeled 'IT ServiceDesk' contacts you claiming your workstation missed a critical CrowdStrike/Defender patch and asks you to run a quick AnyDesk link.",
        "prompt": "Navigate all 3 messages from the fake IT technician safely.",
        "objectives": [
            "Spot the 'External' badge and lookalike domain on Teams/Slack chats impersonating internal IT.",
            "Never install unapproved RMM tools (AnyDesk, TeamViewer, RustDesk) or accept unsolicited MFA prompts.",
            "Verify every IT intervention against an existing ServiceNow/Jira ticket via official helpdesk channels.",
        ],
        "debrief_title": "Fake IT RMM Takeover Blocked",
        "debrief_body": "Helpdesk impersonation using AnyDesk/Quick Assist is one of the fastest-growing initial access vectors in banking ransomware attacks. Real IT never contacts you from an 'External' handle or asks you to approve an MFA prompt.",
        "fb_correct": "Textbook defence — you caught the External tag, blocked RMM installation, and refused MFA approval.",
        "fb_partial": "You caught some red flags, but slipped on one step of the IT verification protocol.",
        "fb_incorrect": "Installing remote-access software or approving unsolicited MFA gives attackers full workstation control.",
        "turns": [
            {
                "time": "11:05",
                "incoming": "Hi, this is Chuka from Head Office IT. Your laptop failed last night's security patch and will lose VPN access in 20 mins. Please download AnyDesk from quick-patch-support.org and share the 9-digit code.",
                "replies": [
                    {"label": "I see an 'External' label on your account and have no open ticket. I do not install third-party remote tools—please log an official ServiceDesk ticket.", "pushback": "Oh that External tag is just because I'm on our backup cloud tenant! Don't worry, just click Approve on the MFA prompt I sent.", "best": True},
                    {"label": "Downloading AnyDesk now—what is the fastest way to share the code?", "pushback": "Just paste the 9-digit session code here and leave your mouse untouched."},
                    {"label": "Can you remote in during my lunch break instead?", "pushback": "Sure, install AnyDesk now and leave your laptop unlocked at 1pm."},
                ],
            },
            {
                "time": "11:07",
                "incoming": "No problem skipping AnyDesk—I'll push the patch remotely via Entra ID. Just tap 'Approve' and enter number 47 on your Microsoft Authenticator app right now.",
                "replies": [
                    {"label": "Tap Approve and enter 47 so the patch finishes quickly.", "pushback": "[Attacker completes MFA sign-in and registers rogue device]"},
                    {"label": "Tap 'Deny / I didn't sign in' on Authenticator—IT never needs my MFA approval to deploy endpoint patches.", "pushback": "Wait, why did you deny it? Just give me your Windows password so I can close the ticket.", "best": True},
                    {"label": "Ignore the prompt and close the chat without telling anyone.", "pushback": "[Attacker continues targeting other colleagues in your branch]"},
                ],
            },
            {
                "time": "11:09",
                "incoming": "Okay last option—just confirm your username and temporary password reset link from your inbox so I can clear the compliance flag.",
                "replies": [
                    {"label": "Report the external Teams account and unsolicited MFA prompt to SOC immediately via the official IT Security hotline/portal.", "pushback": "[SOC blocks external tenant domain and alerts staff]", "best": True},
                    {"label": "Reply telling them to ask my line manager instead.", "pushback": "[Attacker pivots to impersonating you with your manager]"},
                    {"label": "Forward them the password reset link since it expires anyway.", "pushback": "[Account compromised immediately]"},
                ],
            },
        ],
    },
    {
        "id": "was-that-really-you",
        "title": "Was That Really You? Deepfake Call + BEC",
        "description": "Face a 2026 dual-channel BEC attack combining a spoofed executive email with a live AI-deepfake video/voice call pressuring you to switch an urgent settlement account.",
        "difficulty": "advanced",
        "category": "AI & Deepfake Fraud",
        "channel": "teams",
        "sender_name": "Group CFO — Video Briefing Chat",
        "sender_handle": "cfo.office@group-exec-portal.co · External Guest",
        "avatar": "CF",
        "scene_title": "Dual-Channel Deepfake + BEC Confrontation",
        "scene_body": "You were just pulled into a brief, choppy video call with someone looking and sounding like your Group CFO, followed by chat instructions to swap a $140,000 supplier wire before the European market closes.",
        "prompt": "Respond across all 3 turns to defeat the deepfake + BEC social-engineering sequence.",
        "objectives": [
            "Recognize deepfake call artifacts (choppy feed, no interactive Q&A, 'camera freezing', urgent secrecy).",
            "Never accept bank-mandate changes via video call or chat without documented dual-channel callback verification.",
            "Use a safe challenge question or official internal channel before triggering Fraud/SOC escalation.",
        ],
        "debrief_title": "Deepfake BEC Defeated",
        "debrief_body": "Modern BEC syndicates clone executive faces and voices from conference keynotes and earnings calls. Because eyes and ears can now be fooled, mandatory out-of-band callback and dual-approval workflows are your unbreakable shield.",
        "fb_correct": "Masterclass defence — you didn't let a cloned face or voice override treasury controls.",
        "fb_partial": "You spotted the risk partway through, but left an opening in one turn.",
        "fb_incorrect": "Deepfake video/voice lures succeed when urgency overrides established bank-mandate verification.",
        "turns": [
            {
                "time": "15:10",
                "incoming": "Sorry my video froze in that call—bad hotel Wi-Fi in London. As I just said on video, swap today's $140k vendor wire to our new UK escrow IBAN immediately. Sending the PDF now.",
                "replies": [
                    {"label": "Since I just saw you on video, I'll update the IBAN in treasury right away.", "pushback": "Perfect, bypass the vendor onboarding wait so it clears before 4pm."},
                    {"label": "Even after a video call, all beneficiary IBAN changes require callback verification to the vendor's registered phone number plus dual Treasury sign-off.", "pushback": "This is a confidential M&A deal! You cannot tell anyone in Treasury or call the vendor yet.", "best": True},
                    {"label": "Send me a selfie holding your passport on WhatsApp and I'll process it.", "pushback": "Don't be ridiculous, I'm your CFO—just process the wire!"},
                ],
            },
            {
                "time": "15:12",
                "incoming": "I am authorizing an executive override of the callback rule under project NDA. Do not discuss with the Financial Controller until tomorrow.",
                "replies": [
                    {"label": "An executive cannot unilaterally waive dual-control wire rules over external guest chat. I am calling the CFO's office via our internal PBX and looping in the Controller.", "pushback": "Hold on—at least confirm our current USD liquidity balance in the London Nostro account here.", "best": True},
                    {"label": "Understood, since it's an NDA project I will process half ($70k) today.", "pushback": "Send the $70k now and I'll confirm receipt."},
                    {"label": "Email me the NDA override from this external guest address and I'll sign it.", "pushback": "Sending the NDA PDF right now—process the wire as soon as it lands."},
                ],
            },
            {
                "time": "15:14",
                "incoming": "Fine, forget the wire for now—just paste our current Nostro liquidity balance and today's SWIFT batch list so I can brief the Board.",
                "replies": [
                    {"label": "Paste the balance summary since no money is moving.", "pushback": "[Attacker maps exact treasury balances for next spear-phish]"},
                    {"label": "Refuse all financial disclosure, preserve the guest meeting link and chat logs, and immediately alert SOC and Treasury Operations.", "pushback": "[Deepfake BEC incident logged; guest link quarantined]", "best": True},
                    {"label": "Leave the meeting quietly without notifying Treasury.", "pushback": "[Attacker immediately invites your colleague to the same deepfake room]"},
                ],
            },
        ],
    },
    {
        "id": "pos-agent-reversal-scam",
        "title": "POS Agent Double-Debit Reversal Trap",
        "description": "Defeat an agency-banking fraudster on phone/chat pretending to be a settlement support engineer asking for a terminal supervisor PIN override during a disputed cash-out.",
        "difficulty": "standard",
        "category": "Agency Banking & Payments",
        "channel": "whatsapp",
        "sender_name": "POS Settlement Support (Desk 4)",
        "sender_handle": "+234 812 ••• 7740 · Unofficial Line",
        "avatar": "PS",
        "scene_title": "Agency Banking Dispute Confrontation",
        "scene_body": "A customer's ₦150,000 POS withdrawal declined, yet moments later an unsolicited caller messages your branch agency desk claiming to be 'PTSP Settlement Support' offering an instant manual reversal if you enter a supervisor code.",
        "prompt": "Respond across all 3 turns without compromising terminal PINs or releasing unverified cash.",
        "objectives": [
            "Never share POS supervisor PINs, merchant settlement tokens, or admin codes with unsolicited callers.",
            "Rely strictly on official bank settlement portals and automated T+1/NIBSS dispute workflows.",
            "Protect agency outlets from fake 'reversal confirmation' screenshots and callers.",
        ],
        "debrief_title": "POS Reversal Scam Blocked",
        "debrief_body": "Fraudsters stage declined POS transactions and immediately pose as PTSP/bank support to harvest supervisor PINs or trick agents into initiating outbound transfers disguised as 'reversals'.",
        "fb_correct": "Sharp branch defence — zero supervisor codes shared and proper dispute logging maintained.",
        "fb_partial": "You stayed cautious on most turns, but left one gap in your POS verification process.",
        "fb_incorrect": "Supervisor PIN overrides and unofficial reversal codes turn declined transactions into real cash losses.",
        "turns": [
            {
                "time": "13:20",
                "incoming": "Hello Agent, this is NIBSS/PTSP Settlement Support. We see a failed ₦150k debit on your terminal. Give me your Terminal ID and Supervisor PIN so I can push an instant reversal for the angry customer.",
                "replies": [
                    {"label": "Here is the Terminal ID and Supervisor PIN—please reverse it fast.", "pushback": "Thanks, now enter the transfer code I'm about to send to complete the refund."},
                    {"label": "No PTSP or bank support desk ever asks for a Supervisor PIN. Failed POS debits follow automated NIBSS reversal or the official bank dispute portal.", "pushback": "The customer is threatening to call police! Just dial *901*000*150000# on your merchant phone to release the hold.", "best": True},
                    {"label": "I'll give you the Supervisor PIN only if you send your staff ID first.", "pushback": "Sure, sending ID now—keep the terminal screen ready."},
                ],
            },
            {
                "time": "13:22",
                "incoming": "Forget the PIN—just open your agent app and run 'Reversal Code 150000' to wallet 8093341120 so the failed debit clears from your float.",
                "replies": [
                    {"label": "That 'reversal code' is actually an outbound ₦150,000 transfer to an unknown wallet. I will not execute any payment instructions from an unsolicited line.", "pushback": "Okay look, the customer just received a reversal SMS—hand them the ₦150k cash now!", "best": True},
                    {"label": "Run a ₦15,000 test transfer to see if it clears the queue.", "pushback": "[₦15,000 permanently lost to mule wallet]"},
                    {"label": "Ask the customer to enter the code on my agent app themselves.", "pushback": "[Customer initiates full float sweep]"},
                ],
            },
            {
                "time": "13:24",
                "incoming": "Check the SMS screenshot the customer is showing you—it says 'SETTLED'. Pay them the cash now or we suspend your terminal!",
                "replies": [
                    {"label": "Never trust customer SMS screenshots. Verify strictly on our official core settlement ledger, log the dispute reference, and report the caller's number & mule wallet to Fraud Ops.", "pushback": "[Fraudster blocked; terminal float 100% protected]", "best": True},
                    {"label": "Pay half the cash to calm the customer down until tomorrow.", "pushback": "[Unrecoverable branch cash shortage]"},
                    {"label": "Restart the POS terminal and share the reset OTP with the caller.", "pushback": "[Terminal hijacked]"},
                ],
            },
        ],
    },
    {
        "id": "whatsapp-otp-hijack",
        "title": "WhatsApp 6-Digit Code Hijack",
        "description": "Stop a compromised colleague's WhatsApp account from stealing your 6-digit WhatsApp registration PIN and hijacking your work phone.",
        "difficulty": "beginner",
        "category": "WhatsApp & Messaging",
        "channel": "whatsapp",
        "sender_name": "Tunde (Branch Operations)",
        "sender_handle": "Saved Contact · Account Possibly Compromised",
        "avatar": "TO",
        "scene_title": "Compromised Colleague WhatsApp Chat",
        "scene_body": "A trusted colleague's real WhatsApp number messages you right as an unexpected 6-digit WhatsApp verification SMS arrives on your phone.",
        "prompt": "Respond across all 3 turns to protect your WhatsApp account and alert your colleague.",
        "objectives": [
            "Never share 6-digit SMS registration codes with anyone—even a known colleague or family member.",
            "Enable WhatsApp Two-Step Verification (6-digit PIN) so SMS interception alone cannot hijack your account.",
            "Alert the colleague via voice call/Teams that their WhatsApp has been taken over.",
        ],
        "debrief_title": "WhatsApp Hijack Thwarted",
        "debrief_body": "Once fraudsters hijack one employee's WhatsApp, they message every contact in their address book requesting 'accidental 6-digit codes' or urgent transfers. Enabling Two-Step Verification PIN stops account takeovers cold.",
        "fb_correct": "Clean save — you protected your 6-digit code and warned your colleague out-of-band!",
        "fb_partial": "You hesitated on the code, but one response risked exposing your account or colleagues.",
        "fb_incorrect": "Sharing that 6-digit code hands over your WhatsApp immediately so attackers can scam your entire contact list.",
        "turns": [
            {
                "time": "09:11",
                "incoming": "Hey! Sorry to bother you—I accidentally put your phone number for a 6-digit code from a staff group invite. Can you forward the 6 digits that just came by SMS?",
                "replies": [
                    {"label": "Sure Tunde, it says 491-820. Hope it works!", "pushback": "[Your WhatsApp immediately logs out on your device]"},
                    {"label": "That SMS is a WhatsApp login registration code—nobody should ever share it. I'm calling your desk line to check if your WhatsApp was hacked.", "pushback": "No don't call, I'm in a meeting! Just send the code fast before it expires in 30 seconds.", "best": True},
                    {"label": "Send me the link to the staff group instead.", "pushback": "Just send the 6 digits first so the admin bot adds you."},
                ],
            },
            {
                "time": "09:12",
                "incoming": "Wait, ignore the SMS—WhatsApp is calling you with an automated voice code. Answer it and tell me the numbers, I'll owe you lunch!",
                "replies": [
                    {"label": "Do not answer or relay the verification call; enable WhatsApp Two-Step Verification PIN immediately.", "pushback": "Okay fine, forget the group. Can you lend me ₦85,000 for 2 hours? My bank app is down.", "best": True},
                    {"label": "Answer the call on speaker so you can hear it.", "pushback": "[Attacker captures voice OTP and hijacks account]"},
                    {"label": "Screenshot the SMS instead of typing it.", "pushback": "[Attacker reads code from screenshot and hijacks account]"},
                ],
            },
            {
                "time": "09:14",
                "incoming": "Bro please help me with ₦85,000 to OPay 8104429100, I'll refund at 12pm sharp.",
                "replies": [
                    {"label": "Stop engaging, call Tunde on his cellular line/Teams to warn him his WhatsApp is hijacked, and report the mule account to Fraud Ops.", "pushback": "[Colleague warned; team alerted before anyone sends money]", "best": True},
                    {"label": "Send ₦20,000 since it's Tunde's real number.", "pushback": "[Funds stolen by account hijacker]"},
                    {"label": "Reply 'scammer!' and do nothing else.", "pushback": "[Hijacker quietly scams 12 other colleagues in Tunde's contacts]"},
                ],
            },
        ],
    },
    {
        "id": "whatsapp-group-admin-scam",
        "title": "WhatsApp Group Admin Impersonation",
        "description": "Expose a fake 'Branch Managers Group Admin' trying to move staff to a rogue WhatsApp group and harvest corporate SSO credentials.",
        "difficulty": "standard",
        "category": "WhatsApp & Messaging",
        "channel": "whatsapp",
        "sender_name": "HR & Group Admin Notice",
        "sender_handle": "+234 915 ••• 6204 · Added to Group",
        "avatar": "GA",
        "scene_title": "Rogue WhatsApp Group DM",
        "scene_body": "An unfamiliar number using your HR Director's name messages you directly from a staff WhatsApp group, claiming everyone must verify their Microsoft 365 login via a shortlink to stay on the roster.",
        "prompt": "Defend yourself and your colleagues across all 3 turns.",
        "objectives": [
            "Verify group admins by checking their actual phone number, not display name or profile photo.",
            "Never enter corporate Microsoft 365/SSO passwords into links sent via WhatsApp.",
            "Report impersonation inside the official internal comms channel so colleagues don't fall for it.",
        ],
        "debrief_title": "Group Admin Phish Neutralized",
        "debrief_body": "Attackers join semi-open workplace or alumni WhatsApp groups, clone the admin's photo and name, and DM every member with credential-harvesting links.",
        "fb_correct": "Great vigilance — you verified the real admin number and stopped the phishing blast.",
        "fb_partial": "You avoided entering credentials, but one choice left colleagues exposed.",
        "fb_incorrect": "Clicking shortlinks from fake group admins leads straight to AiTM Microsoft 365 session theft.",
        "turns": [
            {
                "time": "08:30",
                "incoming": "Hi team member, we are migrating the Operations WhatsApp group to our new HR compliance portal. Tap bit.ly/hr-staff-sync-26 and sign in with your work email to confirm your seat.",
                "replies": [
                    {"label": "Check the sender's real phone number against HR's verified contact—it doesn't match. Never sign in to corporate SSO via a WhatsApp shortlink.", "pushback": "This is HR's new official admin line! Everyone else has already verified—only 5 minutes left.", "best": True},
                    {"label": "Open the link on my personal phone first to see if it looks legit.", "pushback": "[Fake Microsoft 365 login page loads and prompts for password + MFA]"},
                    {"label": "Forward the link to my work email so I can open it on my laptop.", "pushback": "[Phishing link now sits on corporate workstation]"},
                ],
            },
            {
                "time": "08:32",
                "incoming": "If you don't want to click the link, just reply with your work email and employee ID plus a screenshot of your Microsoft Authenticator home screen.",
                "replies": [
                    {"label": "Send just my work email and employee ID—no Authenticator screenshot.", "pushback": "[Attacker now has targeted spear-phishing recon]"},
                    {"label": "Refuse to send any corporate details or Authenticator screenshots; official HR updates only happen on our intranet and verified email.", "pushback": "You will be removed from the staff broadcast list immediately!", "best": True},
                    {"label": "Blur out the codes and send the Authenticator screenshot.", "pushback": "[Leaks tenant accounts and app configuration]"},
                ],
            },
            {
                "time": "08:34",
                "incoming": "Last notice before removal from the staff roster!",
                "replies": [
                    {"label": "Report & block the number on WhatsApp, warn the real HR admin via corporate email/Teams, and submit the bit.ly URL to SOC.", "pushback": "[SOC blocks phishing URL across corporate DNS and alerts all staff]", "best": True},
                    {"label": "Leave the group silently without warning anyone.", "pushback": "[Other staff click the link and get phished]"},
                    {"label": "Click the link once just to see the HR logo.", "pushback": "[Session fingerprinting & lure exposure]"},
                ],
            },
        ],
    },
    {
        "id": "ai-voice-clone-treasury",
        "title": "AI Voice Clone: Treasury Liquidity Rush",
        "description": "Spot and defeat a 2026 AI voice-cloning attack targeting your Treasury Desk with an urgent FX liquidity transfer.",
        "difficulty": "advanced",
        "category": "AI & Deepfake Fraud",
        "channel": "voice_transcript",
        "sender_name": "Treasury Director (VoIP Callback)",
        "sender_handle": "VoIP Caller · +44 20 ••• 9102 · Spoofed Caller ID",
        "avatar": "TD",
        "scene_title": "Live Voice-Clone Call Transcript",
        "scene_body": "An incoming call displays your Treasury Director's UK roaming number. The voice sounds remarkably like them—slightly flat cadence, slight delay before answering questions—demanding an emergency FX settlement.",
        "prompt": "Handle all 3 exchanges on the call without releasing funds or treasury codes.",
        "objectives": [
            "Recognize Caller ID spoofing and AI voice-clone latency cues.",
            "Use a live hang-up-and-call-back protocol to a directory-verified number—never trust inbound caller ID.",
            "Maintain strict maker-checker dual authorization on all treasury movements.",
        ],
        "debrief_title": "AI Voice Clone Stopped Cold",
        "debrief_body": "Real-time voice cloning now requires less than 15 seconds of public audio. Hanging up and calling back on a verified internal extension instantly breaks the attacker's spoofed call.",
        "fb_correct": "Superb call discipline — you broke the inbound spoofed call and protected Treasury!",
        "fb_partial": "Good scepticism, though one reply kept the attacker on the line longer than safe.",
        "fb_incorrect": "Caller ID and familiar voices are no longer proof of identity—always hang up and verify out-of-band.",
        "turns": [
            {
                "time": "14:02",
                "incoming": "[Caller — slight 1.5s delay]: 'Hello, I'm stepping into a correspondent bank meeting in London. Release the $85,000 FX liquidity sweep to our new clearing partner right now—I'm emailing the beneficiary sheet.'",
                "replies": [
                    {"label": "Inbound Caller ID and voice can be spoofed/cloned. I will hang up, call your official corporate extension back, and require full maker-checker approval in the Treasury system.", "pushback": "[1.5s pause] 'Don't hang up, the roaming line drops when called back! Just stay on the phone and push it.'", "best": True},
                    {"label": "Sure Director, I'll watch my inbox for the new beneficiary sheet and start keying it.", "pushback": "Great, use the override code when it lands."},
                    {"label": "Can you repeat the amount so I'm sure I heard you right?", "pushback": "Eighty-five thousand dollars, urgent before clearing closes."},
                ],
            },
            {
                "time": "14:04",
                "incoming": "'Look, we're losing ₦4M in FX slippage every minute. Read me the hardware token challenge code on your Treasury key fob so I can co-sign remotely.'",
                "replies": [
                    {"label": "Read the 6-digit challenge code since you're only co-signing.", "pushback": "[Attacker authorizes fraudulent wire using your hardware token]"},
                    {"label": "Never! Hardware token codes are strictly personal and never read aloud on a call. I am disconnecting now to verify through Treasury Ops.", "pushback": "[Voice glitches slightly] 'Wait—who else is on the Treasury desk right now?'", "best": True},
                    {"label": "Text the token code to your WhatsApp instead of reading it aloud.", "pushback": "[Attacker captures token code via WhatsApp]"},
                ],
            },
            {
                "time": "14:06",
                "incoming": "'Before you go, tell me who the backup authorizer is on desk today so I can call them instead.'",
                "replies": [
                    {"label": "Give them the backup authorizer's direct number so they handle it.", "pushback": "[Attacker immediately calls your colleague with the same voice clone]"},
                    {"label": "Disclose zero staff names or numbers, hang up immediately, warn the entire Treasury desk, and log a voice-clone fraud alert with SOC.", "pushback": "[Call terminated; Treasury desk & SOC alerted]", "best": True},
                    {"label": "Tell them to email HR for the desk rota.", "pushback": "[Attacker continues reconnaissance]"},
                ],
            },
        ],
    },
    {
        "id": "momo-agent-reversal-trick",
        "title": "Mobile Money Agent Reversal Trick",
        "description": "Counter a smooth-talking mobile money fraudster attempting a fake wrong-transfer reversal and USSD wallet drain.",
        "difficulty": "beginner",
        "category": "Mobile Money & Payments",
        "channel": "whatsapp",
        "sender_name": "Unknown Customer (Wrong Transfer)",
        "sender_handle": "+234 805 ••• 1190 · External",
        "avatar": "MM",
        "scene_title": "Fake Wrong-Transfer Reversal Chat",
        "scene_body": "A stranger messages you claiming they accidentally sent ₦95,000 to your corporate/agent mobile money wallet and forwards a convincing SMS alert begging for an instant refund to a different number.",
        "prompt": "Respond across all 3 turns without losing funds to the fake-alert reversal trick.",
        "objectives": [
            "Never refund 'accidental transfers' based on forwarded SMS alerts—verify settled ledger balance first.",
            "Never dial USSD codes or click 'reversal links' sent by a stranger.",
            "Direct all genuine wrong-transfer disputes through the payment provider's official support reversal desk.",
        ],
        "debrief_title": "MoMo Reversal Trick Blocked",
        "debrief_body": "Fake SMS credit alerts (often sent from ordinary numbers spoofing bank sender IDs) combined with emotional urgency trick thousands of staff and agents into sending their own real money to fraudsters.",
        "fb_correct": "Clean defence — you checked real ledger truth and never touched the stranger's reversal link.",
        "fb_partial": "You stayed cautious on parts of the chat, but one reply risked exposing funds or wallet credentials.",
        "fb_incorrect": "Always verify actual settled balance inside the official app—never trust SMS screenshots or send refunds to third-party wallets.",
        "turns": [
            {
                "time": "16:05",
                "incoming": "Please help me! I mistakenly sent ₦95,000 for my mother's hospital bill to your wallet. Here is the SMS alert screenshot. Please send it back to 0809-441-2201 urgently!",
                "replies": [
                    {"label": "Let me verify my actual settled ledger balance inside the official app first—I never refund based on forwarded SMS alerts, and any genuine reversal must go through official provider support.", "pushback": "My mother is in emergency! The alert already dropped—just refund ₦80k and keep ₦15k for your trouble!", "best": True},
                    {"label": "Oh sorry about that! I'll transfer ₦95,000 to 0809-441-2201 right away.", "pushback": "[No real funds ever arrived—you just lost ₦95,000]"},
                    {"label": "Send me your BVN and bank details so I can refund you.", "pushback": "Just use 0809-441-2201, no need for paperwork."},
                ],
            },
            {
                "time": "16:07",
                "incoming": "If your app hasn't refreshed yet, just click https://momo-instant-reverse.ng/claim and enter your wallet PIN to pull the pending credit into your balance.",
                "replies": [
                    {"label": "Open the link to see if a pending transfer is stuck.", "pushback": "[Phishing portal steals your wallet PIN and OTP]"},
                    {"label": "Never click third-party 'reversal links' or enter a wallet PIN outside the official app. My ledger shows zero credit—contact your provider's official dispute desk.", "pushback": "Okay fine, just dial *737*2*95000*08094412201# to cancel the pending trace.", "best": True},
                    {"label": "Enter a wrong PIN first to test the website.", "pushback": "[Credential harvesting site still captures your phone & session]"},
                ],
            },
            {
                "time": "16:09",
                "incoming": "Just dial *737*2*95000*08094412201#—it's a cancellation code, not a transfer!",
                "replies": [
                    {"label": "That USSD string is a direct ₦95,000 transfer! Block and report the number and phishing domain to Fraud Ops immediately.", "pushback": "[Scammer blocked; phishing URL reported]", "best": True},
                    {"label": "Dial it halfway to see what menu pops up.", "pushback": "[Risk of accidental PIN confirmation]"},
                    {"label": "Refund ₦10,000 so they stop messaging.", "pushback": "[Fraudster keeps pressuring for the remaining ₦85,000]"},
                ],
            },
        ],
    },
]


# =====================================================================
# 2. RAPID-FIRE INBOX DEFENDER ("TRIAGE BLITZ") — 9 missions (3 orig + 6)
# =====================================================================
BLITZ_MISSIONS: list[dict[str, Any]] = [
    {
        "id": "spot-the-bait",
        "title": "Spot the Bait: 2026 Multi-Channel Blitz",
        "description": "Rapidly triage 5 realistic banking alerts across Email, WhatsApp, SMS, and QR PDFs—separating legitimate operational notices from AI-crafted phishing lures.",
        "difficulty": "beginner",
        "category": "Phishing & Social Engineering",
        "scene_title": "Multi-Channel Inbox Defender",
        "scene_body": "Five alerts hit your desk in 90 seconds—ranging from a fake CBN/NIP portal notice and a WhatsApp payroll lure to genuine IT maintenance. Classify each fast and accurately.",
        "prompt": "Choose Approve / Safe, Verify Out-of-Band, or Block & Report for all 5 incoming alerts.",
        "objectives": [
            "Differentiate legitimate internal notices from spoofed lookalike domains and urgency traps.",
            "Know when to Verify Out-of-Band (unusual request from a real partner) vs. immediately Block & Report.",
            "Build rapid multi-channel threat recognition across Email, WhatsApp, and SMS.",
        ],
        "debrief_title": "Inbox Blitz Complete",
        "debrief_body": "Real defenders don't just block everything—they rapidly separate safe operational updates, ambiguous requests needing a quick callback, and clear phishing lures that belong straight in Quarantine.",
        "fb_correct": "Clean sweep! Every single multi-channel alert was triaged with surgical accuracy.",
        "fb_partial": "Solid instincts—review the missed cards to sharpen your Verify vs. Block split.",
        "fb_incorrect": "Several high-risk lures slipped through. Inspect sender domains, urgency, and credential asks first.",
        "cards": [
            {
                "channel": "Email",
                "sender": "notices@cbn-nip-clearance-ng.com",
                "subject": "MANDATORY: Re-verify Staff NIP Portal Token within 2 Hours",
                "snippet": "Click here and sign in with your corporate Microsoft 365 credentials + hardware token code to avoid branch suspension.",
                "time": "08:41",
                "expected": "quarantine",
            },
            {
                "channel": "Email",
                "sender": "it-comms@yourbank.com (DKIM/SPF Pass)",
                "subject": "Scheduled Weekend Core Banking Maintenance (Sunday 02:00–04:00 WAT)",
                "snippet": "Informational notice only. No login or action required. Full schedule available on the internal Confluence portal.",
                "time": "08:43",
                "expected": "safe",
            },
            {
                "channel": "WhatsApp",
                "sender": "Known Vendor Rep (+234 803 ••• 4421)",
                "subject": "Updated Settlement Account for Invoice #INV-2026-884",
                "snippet": "Hi! Our usual bank is having clearing delays today—please pay Invoice #884 into our sister company's new account instead.",
                "time": "08:45",
                "expected": "verify",
            },
            {
                "channel": "SMS",
                "sender": "HR-BONUS-NG",
                "subject": "2026 Cost-of-Living Allowance Unlocked",
                "snippet": "Claim your ₦250,000 staff allowance before 5pm at https://staff-bonus-claim.xyz/login using your payroll PIN.",
                "time": "08:47",
                "expected": "quarantine",
            },
            {
                "channel": "Teams",
                "sender": "Finance Controller (Verified Internal)",
                "subject": "Quick review: Q4 OpEx slide deck",
                "snippet": "Hey, I tagged you on our internal SharePoint Q4 OpEx workbook—please add your department variance notes before Thursday's review.",
                "time": "08:49",
                "expected": "safe",
            },
        ],
    },
    {
        "id": "sort-the-signals",
        "title": "Sort the Signals: 4-Channel Threat Blitz",
        "description": "Rapid-fire triage across Email, Quishing QR PDFs, WhatsApp, and MFA prompts to spot subtle 2026 social engineering cues.",
        "difficulty": "beginner",
        "category": "Multi-Channel Triage",
        "scene_title": "4-Channel Signal Triage",
        "scene_body": "Attackers no longer rely on email alone. Triage 5 mixed signals arriving across your inbox, mobile, and chat before a single bad click compromises the branch.",
        "prompt": "Assign the right security verdict to all 5 signals.",
        "objectives": [
            "Spot QR-code phishing (Quishing) embedded inside PDFs to evade email link scanners.",
            "Recognize unsolicited after-hours MFA prompts as active credential compromise.",
            "Distinguish routine internal workflows from out-of-band verification triggers.",
        ],
        "debrief_title": "Signals Sorted",
        "debrief_body": "Consistent cross-channel triage stops attackers who jump from email to QR codes, WhatsApp, and MFA push notifications.",
        "fb_correct": "5/5 — you read every channel signal like a seasoned SOC analyst.",
        "fb_partial": "Good triage speed—check the nuances on the cards you missed.",
        "fb_incorrect": "Review how QR login links, unsolicited MFA prompts, and bank-detail changes should be handled.",
        "cards": [
            {
                "channel": "QR PDF",
                "sender": "payroll-benefits@hr-portal-update.co",
                "subject": "Scan QR Code to Retain 2026 HMO Health Cover",
                "snippet": "PDF contains only a QR code pointing to hmo-sso-verify.info asking for your corporate email password.",
                "time": "09:12",
                "expected": "quarantine",
            },
            {
                "channel": "MFA",
                "sender": "Microsoft Authenticator Push",
                "subject": "Approve sign-in from Frankfurt, Germany (02:18 WAT)",
                "snippet": "You are asleep in Lagos and did not initiate a login. Prompt repeats 4 times in 90 seconds.",
                "time": "09:14",
                "expected": "quarantine",
            },
            {
                "channel": "Email",
                "sender": "procurement@trusted-supplier.com",
                "subject": "Urgent: Remit Friday's ₦9.5M milestone to our new Abuja account",
                "snippet": "Sender domain matches past threads, but the account name and bank changed unexpectedly with 'urgent' wording.",
                "time": "09:16",
                "expected": "verify",
            },
            {
                "channel": "Email",
                "sender": "learning@baitcheck.io",
                "subject": "Weekly CyberQuest Mission Ready (Week 12)",
                "snippet": "Your scheduled weekly awareness mission is unlocked on https://play.baitcheck.io/player/. No password requested by email.",
                "time": "09:18",
                "expected": "safe",
            },
            {
                "channel": "WhatsApp",
                "sender": "+234 708 ••• 9012 (CEO Photo)",
                "subject": "Buy 10x Apple Gift Cards for Board Guests",
                "snippet": "In a closed session—buy 10 gift cards now and scratch/send the codes here, Finance will reimburse you today.",
                "time": "09:20",
                "expected": "quarantine",
            },
        ],
    },
    {
        "id": "fake-credit-alert-release",
        "title": "Alert Received, Money Missing? Instant Rail Blitz",
        "description": "Inspect 5 merchant/branch credit alerts and NIBSS/NIP payment advices under customer pressure to block forged credit alerts before goods or cash are released.",
        "difficulty": "standard",
        "category": "Payment & Credit Alert Fraud",
        "scene_title": "Branch & Merchant Settlement Blitz",
        "scene_body": "Fraudsters now use realistic fake bank-alert apps and delayed-clearing tricks. Triage 5 settlement advices before authorizing dispatch or cash release.",
        "prompt": "Decide whether each payment confirmation is Safe to Release, Requires Core Ledger Verification, or Fraud / Block & Report.",
        "objectives": [
            "Never release goods or cash based solely on customer-shown SMS or PDF receipt screenshots.",
            "Spot mismatched NIP session IDs, personal sender numbers, and 'pending uncleared cheque' tricks.",
            "Confirm cleared, final settlement inside core banking before approving release.",
        ],
        "debrief_title": "Fake Credit Alerts Stopped",
        "debrief_body": "Fake alert generator apps mimic major Nigerian and African bank SMS templates down to the exact punctuation. Only a cleared, reconciled entry on your bank's official core ledger counts as paid.",
        "fb_correct": "Zero losses! You caught every forged alert and delayed-clearing trick.",
        "fb_partial": "You caught most scams, but one unverified receipt slipped past.",
        "fb_incorrect": "Always verify final cleared funds in core banking—never rely on customer screenshots or sender-spoofed SMS.",
        "cards": [
            {
                "channel": "SMS",
                "sender": "+234 816 552 9011 (Personal Mobile)",
                "subject": "Credit Alert: NGN 4,850,000.00 CR",
                "snippet": "Customer shows SMS saying 'Acct Credited NGN4,850,000 Avail Bal: ***' but core banking shows zero credit.",
                "time": "12:04",
                "expected": "quarantine",
            },
            {
                "channel": "Core Ledger",
                "sender": "NIBSS NIP Settled Ledger",
                "subject": "NIP Session 0000142612111201 — CLEARED",
                "snippet": "₦1,250,000.00 confirmed in Available Balance on internal core banking screen; payer name matches invoice.",
                "time": "12:06",
                "expected": "safe",
            },
            {
                "channel": "Email",
                "sender": "transfers@partner-clearing.ng",
                "subject": "SWIFT MT103 PDF Advice Attached ($42,000)",
                "snippet": "Customer insists goods leave the warehouse today based on an emailed MT103 PDF before funds reflect in Nostro.",
                "time": "12:09",
                "expected": "verify",
            },
            {
                "channel": "WhatsApp",
                "sender": "VIP Buyer (Walk-in)",
                "subject": "Bank App Receipt Screenshot — 'Transfer Successful'",
                "snippet": "Shows a cropped screenshot with an edited timestamp and missing NIP 30-digit session reference; merchant portal shows nothing.",
                "time": "12:11",
                "expected": "quarantine",
            },
            {
                "channel": "Core Ledger",
                "sender": "Branch Cheque Deposit Slip",
                "subject": "Ledger Balance +₦3.2M / Available Balance ₦0.00",
                "snippet": "Third-party cheque deposited 10 minutes ago—Ledger Balance rose, but Available Balance is unchanged pending T+1 clearing.",
                "time": "12:14",
                "expected": "verify",
            },
        ],
    },
    {
        "id": "midnight-mfa-push-bomb",
        "title": "Midnight MFA Push Bombing Blitz",
        "description": "Triage 5 authentication and MFA alerts—separating your own legitimate logins from push-bombing fatigue attacks and rogue device registrations.",
        "difficulty": "standard",
        "category": "MFA & Identity",
        "scene_title": "Authenticator & Login Alert Blitz",
        "scene_body": "Attackers with stolen passwords spam MFA push prompts late at night hoping you tap 'Approve' just to stop the buzzing. Triage all 5 identity alerts.",
        "prompt": "Classify each login or MFA alert rapidly.",
        "objectives": [
            "Deny unsolicited MFA prompts immediately and treat repeated push bombs as confirmed password compromise.",
            "Spot impossible travel and unfamiliar OS/device registrations.",
            "Trigger an immediate password reset + session revocation after any MFA fatigue attack.",
        ],
        "debrief_title": "MFA Push Bomb Neutralized",
        "debrief_body": "If you receive an MFA prompt you didn't trigger, an attacker ALREADY has your password. Deny the prompt, report it to SOC, and rotate your password immediately.",
        "fb_correct": "Clean identity defence — zero unauthorized MFA approvals!",
        "fb_partial": "Mostly solid, but review the ambiguous device alerts carefully.",
        "fb_incorrect": "Never approve an unexpected MFA prompt—report push bombing and rotate your password at once.",
        "cards": [
            {
                "channel": "MFA",
                "sender": "Authenticator Push #1–#7",
                "subject": "Sign-in request — Windows 10 / Ashburn, US (23:44 WAT)",
                "snippet": "Seven back-to-back prompts while your laptop is powered off in your bag.",
                "time": "23:44",
                "expected": "quarantine",
            },
            {
                "channel": "MFA",
                "sender": "Authenticator Number Match",
                "subject": "Sign-in request — Your MacBook / Lagos (08:30 WAT)",
                "snippet": "Triggered 2 seconds after you typed your password into your bank's SSO portal; number 62 matches your screen.",
                "time": "08:30",
                "expected": "safe",
            },
            {
                "channel": "SMS",
                "sender": "IT-SECURITY-ALERT",
                "subject": "We noticed MFA spam on your account—tap to disable",
                "snippet": "Follow-up SMS offering a '1-click MFA reset' at https://mfa-stop-spam.co/reset.",
                "time": "23:48",
                "expected": "quarantine",
            },
            {
                "channel": "Email",
                "sender": "no-reply@microsoft.com",
                "subject": "New MFA device 'iPhone 15 Pro' added to your account",
                "snippet": "You use an Android phone and did not enroll an iPhone today.",
                "time": "23:50",
                "expected": "quarantine",
            },
            {
                "channel": "Teams",
                "sender": "Colleague (Operations)",
                "subject": "Did you just get a weird VPN login prompt?",
                "snippet": "Colleague asks if IT is running a VPN migration tonight after seeing an alert.",
                "time": "23:52",
                "expected": "verify",
            },
        ],
    },
    {
        "id": "quishing-hr-pdf-scan",
        "title": "Quishing: Malicious QR Codes Blitz",
        "description": "Triage 5 QR-code emails, posters, and PDFs—spotting how attackers use QR images to bypass email security gateways and move victims onto unmanaged mobile browsers.",
        "difficulty": "standard",
        "category": "Quishing & Mobile",
        "scene_title": "QR Code Threat Blitz",
        "scene_body": "QR codes hide destination URLs from traditional email filters and shift users onto personal smartphones without corporate EDR. Triage 5 QR requests.",
        "prompt": "Decide which QR prompts are Safe, Need Verification, or Quishing / Block & Report.",
        "objectives": [
            "Recognize why attackers put QR codes inside HR/MFA/parking PDFs to evade URL scanners.",
            "Inspect the decoded URL domain before entering any credentials on mobile.",
            "Always navigate to HR, pension, and Microsoft 365 portals directly via bookmarked links.",
        ],
        "debrief_title": "Quishing Blitz Cleared",
        "debrief_body": "QR codes are just disguised links. Never scan an email QR code to log in to Microsoft 365, payroll, or MFA—go straight to your official corporate bookmark.",
        "fb_correct": "5/5 — not a single malicious QR code fooled you!",
        "fb_partial": "Good radar—check the subtle physical/digital QR clues you missed.",
        "fb_incorrect": "Always preview QR destinations and never type corporate passwords into a QR-launched mobile page.",
        "cards": [
            {
                "channel": "QR PDF",
                "sender": "mfa-admin@office365-renew-ng.com",
                "subject": "Action Required: Scan QR to Re-Sync MFA Today",
                "snippet": "PDF instructs you to scan a QR code with your phone because 'your 2FA expires at midnight'.",
                "time": "10:05",
                "expected": "quarantine",
            },
            {
                "channel": "Physical QR",
                "sender": "Lobby Visitor Wi-Fi Standee",
                "subject": "Sticker placed crookedly over the original QR code",
                "snippet": "Someone pasted a glossy QR sticker over the printed guest Wi-Fi sign; preview shows wifi-corp-login.ru.",
                "time": "10:08",
                "expected": "quarantine",
            },
            {
                "channel": "Email",
                "sender": "events@afri-fintech-summit.org",
                "subject": "Your Conference Event Badge QR",
                "snippet": "Standard event check-in barcode for a Lagos summit you registered for—no login link requested.",
                "time": "10:10",
                "expected": "safe",
            },
            {
                "channel": "QR PDF",
                "sender": "hr@yourbank.com (Suspicious Reply-To)",
                "subject": "2026 Pension & Salary Band Survey — Scan to View",
                "snippet": "Internal-looking email with external Reply-To asking staff to scan a QR code to log in and view bonus bands.",
                "time": "10:12",
                "expected": "quarantine",
            },
            {
                "channel": "WhatsApp",
                "sender": "External Auditor (Known Contact)",
                "subject": "QR link to shared audit folder",
                "snippet": "Auditor sends a QR code instead of the standard SharePoint invite link used last quarter.",
                "time": "10:15",
                "expected": "verify",
            },
        ],
    },
    {
        "id": "thirteenth-month-bonus-lure",
        "title": "13th-Month Bonus & Payroll Lure Blitz",
        "description": "Defend against seasonal year-end HR, 13th-month bonus, tax refund, and salary-review lures targeting corporate staff.",
        "difficulty": "beginner",
        "category": "HR & Payroll Phishing",
        "scene_title": "Year-End Bonus & HR Inbox Blitz",
        "scene_body": "November–January sees a massive spike in bonus, tax-clearance, and salary-review phishing across African corporates. Triage 5 HR messages.",
        "prompt": "Assign the right verdict to all 5 seasonal HR alerts.",
        "objectives": [
            "Spot emotional year-end lures ('13th-month bonus', 'tax rebate', 'mandatory bank update').",
            "Verify salary or bonus updates strictly inside the official HR/ESS self-service portal.",
            "Report spoofed HR domains immediately to protect peers.",
        ],
        "debrief_title": "Bonus Lures Defeated",
        "debrief_body": "Scammers time payroll and bonus lures for payday and December. Genuine HR teams publish payslips inside your authenticated ESS portal—never via external password-protected ZIPs or web forms.",
        "fb_correct": "Clean sweep! You kept your payroll credentials safe from every seasonal trap.",
        "fb_partial": "Good catch on the obvious scams—double-check the edge cases.",
        "fb_incorrect": "Never open unexpected bonus spreadsheets or sign in through links in payday emails.",
        "cards": [
            {
                "channel": "Email",
                "sender": "payroll-bonus@hr-disbursement.info",
                "subject": "2026 13th-Month Bonus Schedule — Confirm Account",
                "snippet": "Attached 'Bonus_2026_AllStaff.html' asks for your corporate email and password to unlock your figure.",
                "time": "09:01",
                "expected": "quarantine",
            },
            {
                "channel": "Email",
                "sender": "hr@yourbank.com (Verified Internal)",
                "subject": "December Payslips Now Available on ESS Portal",
                "snippet": "Reminder: log in to your bookmarked Employee Self-Service portal to download your payslip. No link or attachment included.",
                "time": "09:05",
                "expected": "safe",
            },
            {
                "channel": "SMS",
                "sender": "LIRS-TAX-REFUND",
                "subject": "PAYE Overpayment Refund of ₦184,500 Ready",
                "snippet": "Enter your BVN and debit card details at https://lirs-rebate-pay.net before 6pm.",
                "time": "09:09",
                "expected": "quarantine",
            },
            {
                "channel": "Email",
                "sender": "finance-director@yourbank.com",
                "subject": "Confidential: Update my salary account before Friday run",
                "snippet": "Unusual direct email asking payroll to change an executive's salary account without the standard ESS change request.",
                "time": "09:12",
                "expected": "verify",
            },
            {
                "channel": "WhatsApp",
                "sender": "Unknown +234 907 ••• 5501",
                "subject": "Staff Cooperative Dividend Payout Form",
                "snippet": "Google Form asking for your corporate email, password, and ATM card expiry to credit cooperative dividends.",
                "time": "09:15",
                "expected": "quarantine",
            },
        ],
    },
    {
        "id": "fake-customs-courier-sms",
        "title": "Customs, Courier & Telecom Smishing Blitz",
        "description": "Triage 5 SMS and WhatsApp delivery, customs-clearance, and NIN-SIM barring lures targeting busy executives and operations staff.",
        "difficulty": "beginner",
        "category": "Smishing & Mobile",
        "scene_title": "Mobile Smishing Blitz",
        "scene_body": "Smishing campaigns impersonating DHL, NIPOST, Customs, and telecoms trick busy professionals into paying small 'clearance fees' that harvest card & OTP details.",
        "prompt": "Triage all 5 SMS/WhatsApp alerts accurately.",
        "objectives": [
            "Inspect short URLs and lookalike domains in courier/telecom SMS messages.",
            "Never enter corporate card or banking OTP details from an unsolicited delivery link.",
            "Verify parcel tracking directly on the carrier's official website.",
        ],
        "debrief_title": "Smishing Wave Cleared",
        "debrief_body": "Small '₦1,500 customs fee' smishing links are card-harvesting fronts that immediately trigger ₦500,000+ unauthorized card-not-present charges once you enter the OTP.",
        "fb_correct": "5/5 — zero smishing links clicked!",
        "fb_partial": "Good mobile hygiene—check the missed alert to close the remaining gap.",
        "fb_incorrect": "Always check carrier tracking directly on official sites, never via SMS payment links.",
        "cards": [
            {
                "channel": "SMS",
                "sender": "DHL-NG-TRACK",
                "subject": "Parcel Held at Murtala Muhammed Customs",
                "snippet": "Pay ₦1,850 clearance fee at https://dhl-customs-ng.top/pay within 12 hours or parcel is returned.",
                "time": "14:10",
                "expected": "quarantine",
            },
            {
                "channel": "SMS",
                "sender": "NCC-NIN-BAR",
                "subject": "Your Corporate Line Will Be Barred in 2 Hours",
                "snippet": "Re-link your NIN & BVN immediately at https://ncc-sim-unlock.org/verify.",
                "time": "14:14",
                "expected": "quarantine",
            },
            {
                "channel": "Email",
                "sender": "reception@yourbank.com (Verified Internal)",
                "subject": "DHL Envelope Arrived at Front Desk",
                "snippet": "A courier package addressed to your department is ready for collection at Ground Floor Reception.",
                "time": "14:18",
                "expected": "safe",
            },
            {
                "channel": "WhatsApp",
                "sender": "Dispatch Rider (+234 802 ••• 3199)",
                "subject": "At the gate with urgent documents from external counsel",
                "snippet": "Rider asks you to send a gate pass code; you weren't expecting a delivery today.",
                "time": "14:21",
                "expected": "verify",
            },
            {
                "channel": "SMS",
                "sender": "FEDEX-FEE",
                "subject": "Address Incomplete — Confirm Card to Redeliver",
                "snippet": "Re-enter your billing address and Visa/Verve card CVV at https://fedex-redeliver-africa.xyz.",
                "time": "14:25",
                "expected": "quarantine",
            },
        ],
    },
    {
        "id": "linkedin-recruiter-malware",
        "title": "LinkedIn Recruiter & Fake Job Offer Blitz",
        "description": "Triage 5 career, speaking, and recruiter messages—exposing North Korean/Lazarus-style trojanized coding tests and malicious PDF/ZIP job offers.",
        "difficulty": "advanced",
        "category": "Malware & Supply Chain",
        "scene_title": "Recruiter & External DM Blitz",
        "scene_body": "Threat actors target bank engineers, analysts, and executives on LinkedIn and WhatsApp with lucrative foreign roles carrying info-stealer malware in 'interview assessments'.",
        "prompt": "Classify all 5 recruiter and external outreach messages.",
        "objectives": [
            "Never run unsigned executables, password-protected ZIPs, or unknown npm/Python repos on corporate laptops.",
            "Recognize unusually fast, high-salary offers pushing immediate file downloads.",
            "Keep personal job-hunting strictly off corporate devices and corporate SSO credentials.",
        ],
        "debrief_title": "Recruiter Malware Blocked",
        "debrief_body": "Trojanized job descriptions (.iso, .lnk, password-protected .zip, or malicious npm 'coding tests') are a top breach vector against financial institutions worldwide.",
        "fb_correct": "5/5 — not a single trojanized job lure made it onto your workstation!",
        "fb_partial": "Sharp instincts on most lures—review the subtle recruiter verification step.",
        "fb_incorrect": "Never execute downloaded 'assessment' packages or password-protected ZIPs on a work machine.",
        "cards": [
            {
                "channel": "LinkedIn",
                "sender": "Senior Talent Partner — Dubai FinTech",
                "subject": "$180k Remote Role — Run Assessment.zip (Pass: 2026)",
                "snippet": "Download our encrypted ZIP and run the included 'CodingChallenge.exe' on your laptop before Friday's call.",
                "time": "11:10",
                "expected": "quarantine",
            },
            {
                "channel": "Email",
                "sender": "recruiting@globalbank-careers.top",
                "subject": "Executive Offer Letter — Sign In With Work Microsoft Account",
                "snippet": "Link opens a Microsoft 365 login prompt requesting your current bank credentials to view the PDF.",
                "time": "11:14",
                "expected": "quarantine",
            },
            {
                "channel": "LinkedIn",
                "sender": "Verified Panel Organizer (Known Peer)",
                "subject": "Invitation to Speak at Africa Cyber Summit",
                "snippet": "Plain-text invitation asking to discuss panel topics on a call; no attachments or login links.",
                "time": "11:18",
                "expected": "verify",
            },
            {
                "channel": "WhatsApp",
                "sender": "Unknown +44 74 ••• 8820",
                "subject": "Remote Crypto Advisory — Clone This GitHub Repo",
                "snippet": "Asks you to run `npm install` on an obfuscated private repo on your bank MacBook for a paid 30-min review.",
                "time": "11:22",
                "expected": "quarantine",
            },
            {
                "channel": "Email",
                "sender": "hr-learning@yourbank.com (Verified Internal)",
                "subject": "Internal Mobility & Leadership Fellowship Applications Open",
                "snippet": "Apply via the internal HR portal under 'Careers'. No external links or downloads.",
                "time": "11:25",
                "expected": "safe",
            },
        ],
    },
    {
        "id": "crypto-investment-group-lure",
        "title": "Social Media & WhatsApp Investment Trap Blitz",
        "description": "Triage 5 investment, 'AI trading bot', and VIP WhatsApp group lures that target corporate staff with pig-butchering and wallet-drainer scams.",
        "difficulty": "beginner",
        "category": "Financial Scams",
        "scene_title": "VIP Investment & Wallet-Drainer Blitz",
        "scene_body": "Fraudsters add staff to VIP WhatsApp/Telegram investment groups featuring fake 'bank economist' endorsements and malicious trading apps. Triage 5 messages.",
        "prompt": "Classify all 5 investment and financial community prompts.",
        "objectives": [
            "Spot 'guaranteed high-return AI trading' and fake celebrity/executive investment endorsements.",
            "Never sideload APK/TestFlight trading apps onto a phone that holds corporate email or MFA.",
            "Report impersonation of your bank's brand or executives in investment groups to Brand/Fraud Ops.",
        ],
        "debrief_title": "Investment Scam Wave Cleared",
        "debrief_body": "Sideloading fake trading APKs onto a work-linked phone installs spyware that reads corporate SMS OTPs, emails, and Authenticator codes.",
        "fb_correct": "5/5 — you spotted every investment scam and spyware APK lure!",
        "fb_partial": "Good scepticism—review the brand-impersonation reporting cue.",
        "fb_incorrect": "Guaranteed returns and sideloaded trading apps are classic traps that compromise both personal funds and corporate devices.",
        "cards": [
            {
                "channel": "WhatsApp",
                "sender": "VIP FX & AI Arbitrage Signals (Added)",
                "subject": "Guaranteed 35% Weekly Return — Install TradePro.apk",
                "snippet": "Admin claims your bank's Chief Economist leads the group and shares an Android APK outside Google Play.",
                "time": "18:02",
                "expected": "quarantine",
            },
            {
                "channel": "Email",
                "sender": "research@yourbank.com (Verified Internal)",
                "subject": "Weekly Macroeconomic & FX Market Outlook PDF",
                "snippet": "Regular Monday morning research bulletin published on the intranet; no login or external app requested.",
                "time": "18:05",
                "expected": "safe",
            },
            {
                "channel": "LinkedIn",
                "sender": "Unfamiliar Investor Profile",
                "subject": "Private Pre-IPO Allocation — Connect Wallet",
                "snippet": "Sends a link asking to connect a crypto wallet and sign a blind 'approval' transaction.",
                "time": "18:08",
                "expected": "quarantine",
            },
            {
                "channel": "WhatsApp",
                "sender": "Colleague's Personal Line",
                "subject": "Check out this crazy AI dollar-doubler app!",
                "snippet": "Colleague forwards a viral investment referral link—could be hacked or forwarding a scam.",
                "time": "18:11",
                "expected": "verify",
            },
            {
                "channel": "SMS",
                "sender": "CBN-GRANT-2026",
                "subject": "Approved ₦500,000 Staff Empowerment Grant",
                "snippet": "Pay ₦5,000 activation fee and link your BVN at https://cbn-grant-portal.xyz.",
                "time": "18:14",
                "expected": "quarantine",
            },
        ],
    },
]


# =====================================================================
# 3. CRISIS RESPONSE SEQUENCER ("CONTAIN THE BREACH") — 9 missions (3 orig + 6)
# =====================================================================
SEQUENCE_MISSIONS: list[dict[str, Any]] = [
    {
        "id": "the-wrong-recipient",
        "title": "The Wrong Recipient: NDPA Leak & AI Paste",
        "description": "Contain a live data-protection incident after a customer KYC spreadsheet was auto-completed to an external Gmail and pasted into a public AI summarizer.",
        "difficulty": "standard",
        "category": "Data Privacy & NDPA",
        "badge": "P1 PRIVACY BREACH · NDPA 72-HOUR CLOCK",
        "scene_title": "Contain the Misdirected KYC Disclosure",
        "scene_body": "Moments ago, a junior analyst accidentally emailed a 1,200-customer BVN/KYC spreadsheet to an external Gmail due to autocomplete—and admitted they also pasted sample rows into a public AI chatbot.",
        "prompt": "Order the 5 containment and NDPA response steps from FIRST (1) to LAST (5).",
        "objectives": [
            "Prioritize immediate containment (stop further AI/email sharing and preserve exact scope) over panic or cover-up.",
            "Notify the Data Protection Officer (DPO) and SOC immediately so the 72-hour NDPA/GDPR clock is managed lawfully.",
            "Never delete audit trails or silently ask external recipients to 'ignore' without DPO oversight.",
        ],
        "debrief_title": "Privacy Incident Contained",
        "debrief_body": "Under the Nigeria Data Protection Act (NDPA) and GDPR, fast internal escalation to the DPO and InfoSec within minutes—not days—determines whether an accidental disclosure becomes a minor contained event or a regulatory sanction.",
        "fb_correct": "Textbook privacy containment — exact order from immediate stop to root-cause prevention!",
        "fb_partial": "Good instincts—double-check which containment steps must happen before formal external notices.",
        "fb_incorrect": "Always stop ongoing exposure and preserve evidence first, escalate to DPO/SOC immediately, then execute formal recall and remediation.",
        "ordered_steps": [
            {"id": "step-1", "label": "Stop ongoing exposure immediately", "detail": "Instruct the analyst to close the public AI session, stop forwarding the file, and avoid deleting the sent email or logs."},
            {"id": "step-2", "label": "Escalate to DPO & InfoSec / SOC within minutes", "detail": "Report the exact file contents, recipient email, timestamp, and AI prompt details to trigger the official incident ticket."},
            {"id": "step-3", "label": "Preserve evidence & assess affected customer records", "detail": "Inventory exactly which customer fields (BVN, NIN, account numbers) were exposed for NDPA risk severity scoring."},
            {"id": "step-4", "label": "Execute DPO-approved external deletion request & regulatory assessment", "detail": "Send formal written deletion confirmation request to the unintended recipient and prepare NDPC 72-hour filing if high-risk."},
            {"id": "step-5", "label": "Apply technical controls & coaching", "detail": "Enforce DLP external-recipient warnings, disable public AI access, and complete targeted refresher training."},
        ],
    },
    {
        "id": "the-unknown-usb",
        "title": "Rogue USB-C Cable & Hardware Drop Response",
        "description": "Execute the exact physical & endpoint containment sequence when an unmarked USB-C flash drive / charging cable is found plugged into a branch operations PC.",
        "difficulty": "standard",
        "category": "Physical & Hardware Security",
        "badge": "HARDWARE IMPLANT ALERT · BRANCH ENDPOINT",
        "scene_title": "Contain a Rogue USB / Evil-Cable Incident",
        "scene_body": "A colleague found an unmarked '2026 Salary Review' USB-C drive near the lobby and plugged it into their branch workstation to see who owns it. A black PowerShell window flashed briefly.",
        "prompt": "Sequence the 5 response steps in the exact order to prevent lateral ransomware spread.",
        "objectives": [
            "Isolate the workstation from the corporate network immediately—do not keep clicking files or move the USB to another PC.",
            "Leave volatile forensic clues intact rather than wiping or reformatting the machine.",
            "Hand the physical device and host details to SOC/Incident Response for sandbox analysis.",
        ],
        "debrief_title": "Hardware Intrusion Contained",
        "debrief_body": "Modern USB drops and malicious USB-C cables (like O.MG cables) act as rogue keyboards injecting PowerShell commands in milliseconds. Immediate network isolation + SOC escalation stops a single branch PC from infecting the entire bank.",
        "fb_correct": "Clean containment! You stopped lateral spread and preserved forensic evidence.",
        "fb_partial": "Close—verify why network isolation must happen before any cleanup or credential resets.",
        "fb_incorrect": "Isolate the compromised machine from the network first, never test the USB on another computer, and escalate immediately to SOC.",
        "ordered_steps": [
            {"id": "step-1", "label": "Isolate the workstation from network immediately", "detail": "Unplug the Ethernet cable and disable Wi-Fi so any payload cannot beacon out or spread laterally."},
            {"id": "step-2", "label": "Do not plug the USB into any other device or wipe the PC", "detail": "Keep the machine powered on (locked/isolated) so SOC can capture volatile memory and PowerShell logs."},
            {"id": "step-3", "label": "Escalate P1 incident to SOC & Physical Security", "detail": "Report workstation hostname, logged-in user, exact time of insertion, and lobby CCTV window."},
            {"id": "step-4", "label": "Bag and hand over the USB device for SOC sandbox forensics", "detail": "Label the physical drive cleanly without re-inserting it into any corporate machine."},
            {"id": "step-5", "label": "Rotate credentials & re-image endpoint after SOC sign-off", "detail": "Reset the user's AD/SSO passwords and MFA sessions from a clean device once SOC confirms containment."},
        ],
    },
    {
        "id": "fake-audit-compliance-notice",
        "title": "Coercive Fake Regulator Audit Escalation",
        "description": "Sequence the exact verification and escalation steps when a coercive email impersonating a banking inspection taskforce demands immediate upload of KYC and admin logs.",
        "difficulty": "standard",
        "category": "Regulatory Impersonation",
        "badge": "REGULATOR SPOOF · COERCIVE DATA DEMAND",
        "scene_title": "Verify & Neutralize a Fake Inspection Demand",
        "scene_body": "An email claiming to be from a 'Joint CBN/EFCC Emergency Inspection Taskforce' threatens immediate executive sanctions unless you upload full core-banking admin logs and KYC exports to an external cloud link within 3 hours.",
        "prompt": "Order the 5 verification and escalation steps from FIRST (1) to LAST (5).",
        "objectives": [
            "Never upload internal logs or customer KYC to ad-hoc external links under threat of sanctions.",
            "Verify every regulatory inspection request through Chief Compliance Officer (CCO) and official regulator channels.",
            "Preserve full email headers and block the spoofing infrastructure across the bank.",
        ],
        "debrief_title": "Coercive Audit Lure Neutralized",
        "debrief_body": "Fear of regulatory fines is one of the strongest psychological levers in African banking. Legitimate regulatory examinations arrive through formal registered channels coordinated by your Chief Compliance Officer—never via 3-hour external upload links.",
        "fb_correct": "Textbook regulatory governance — zero data exposed and full threat intel preserved!",
        "fb_partial": "Good judgment—check the ideal sequence between preserving evidence and blocking domains.",
        "fb_incorrect": "Always pause all data exports first, preserve headers, and route strictly through Chief Compliance & SOC.",
        "ordered_steps": [
            {"id": "step-1", "label": "Halt any data export or link interaction immediately", "detail": "Do not click the external upload portal, download attachments, or reply to the sender."},
            {"id": "step-2", "label": "Inspect & preserve raw email headers and spoofed domain details", "detail": "Save the original .eml message showing mismatched Reply-To, SPF/DKIM failures, and external upload host."},
            {"id": "step-3", "label": "Verify through Chief Compliance Officer (CCO) & Legal", "detail": "Confirm via official regulatory liaison channels whether any genuine examination notice exists."},
            {"id": "step-4", "label": "Escalate spoofed domain & upload URL to SOC", "detail": "Enable SOC to block the domain bank-wide and purge matching emails from other executives' inboxes."},
            {"id": "step-5", "label": "Issue a brief targeted advisory to Risk & Audit teams", "detail": "Alert compliance and branch leads so nobody else falls for follow-up phone calls from the same syndicate."},
        ],
    },
    {
        "id": "sim-swap-telecom-scam",
        "title": "Active SIM-Swap & Session Hijack Containment",
        "description": "Your corporate phone suddenly drops to 'No Service' right as password-reset emails start landing. Sequence the exact containment steps before banking & SSO apps are drained.",
        "difficulty": "advanced",
        "category": "Telecom & SIM-Swap",
        "badge": "P1 ACCOUNT TAKEOVER · ACTIVE SIM-SWAP",
        "scene_title": "Contain an Active SIM-Swap Attack",
        "scene_body": "Your mobile signal suddenly shows 'Emergency Calls Only' in the middle of Victoria Island, while colleagues nearby have full 5G bars—and your laptop shows two Microsoft/banking password-reset alerts.",
        "prompt": "Order the 5 containment steps from FIRST (1) to LAST (5).",
        "objectives": [
            "Recognize sudden unexplained 'No Service' + reset alerts as an active SIM-swap attack.",
            "Revoke active SSO/banking sessions and disable SMS-based recovery immediately before calling the telco.",
            "Migrate to phishing-resistant app/FIDO2 MFA so future SIM swaps cannot hijack accounts.",
        ],
        "debrief_title": "SIM-Swap Contained",
        "debrief_body": "Minutes matter during a SIM swap: once your number transfers to an attacker's SIM, they immediately trigger SMS OTP resets. Killing active sessions & alerting SOC/banking fraud desks first stops the bleed.",
        "fb_correct": "Lightning-fast response — you locked out the attacker before SMS OTPs could be abused!",
        "fb_partial": "Good priorities—review which lockouts must happen before waiting on telco queues.",
        "fb_incorrect": "Revoke corporate/banking sessions and freeze accounts immediately before spending 30 minutes on hold with your mobile carrier.",
        "ordered_steps": [
            {"id": "step-1", "label": "Alert SOC / IT Security immediately to revoke all active SSO sessions", "detail": "Use a colleague's phone or Teams on Wi-Fi to force-sign-out all sessions and suspend SMS MFA on your account."},
            {"id": "step-2", "label": "Freeze linked bank accounts & mobile wallets", "detail": "Call bank fraud hotlines or use official web freeze controls so intercepted SMS OTPs cannot authorize transfers."},
            {"id": "step-3", "label": "Contact mobile network carrier fraud desk to lock & reclaim SIM", "detail": "Report unauthorized SIM swap, lock the line, and request an incident reference number."},
            {"id": "step-4", "label": "Audit inbox rules, OAuth apps, and recent sign-in logs with SOC", "detail": "Check whether the attacker added forwarding rules or registered a secondary MFA device during the window."},
            {"id": "step-5", "label": "Rotate passwords & switch all accounts to app/FIDO2 MFA", "detail": "Eliminate SMS OTP wherever possible and enable carrier SIM-lock / port-out PIN."},
        ],
    },
    {
        "id": "shadow-ai-kyc-upload",
        "title": "Shadow AI Customer Data Exposure Response",
        "description": "A relationship manager uploaded 350 corporate customer loan dossiers into an unapproved free AI PDF tool to draft credit memos. Sequence the containment steps.",
        "difficulty": "standard",
        "category": "Shadow AI & Governance",
        "badge": "SHADOW AI EXPOSURE · CONFIDENTIAL DATA",
        "scene_title": "Contain a Shadow AI Data Upload",
        "scene_body": "You discover a teammate pasted live corporate credit files (names, TINs, financial statements) into a consumer free-tier AI tool whose terms permit model training on user uploads.",
        "prompt": "Order the 5 governance and containment steps from FIRST (1) to LAST (5).",
        "objectives": [
            "Stop further uploads immediately and capture exact file inventory without shaming or hiding the mistake.",
            "Delete chat history / opt out of training under DPO/InfoSec guidance while preserving audit facts.",
            "Transition teams onto approved enterprise zero-data-retention AI workspaces.",
        ],
        "debrief_title": "Shadow AI Incident Managed",
        "debrief_body": "Staff use consumer AI tools to save time—not out of malice. Fast, blameless containment paired with approved enterprise AI alternatives protects customer confidentiality and NDPA compliance.",
        "fb_correct": "Clean governance sequence — fast containment, clear inventory, and long-term safe AI enablement!",
        "fb_partial": "Solid approach—check the order between documenting scope and deleting history.",
        "fb_incorrect": "Stop uploads and document exact scope first, escalate to DPO/InfoSec, then execute deletion and policy controls.",
        "ordered_steps": [
            {"id": "step-1", "label": "Stop all further uploads to the unapproved AI tool immediately", "detail": "Ensure no additional customer files or prompts are submitted by the team."},
            {"id": "step-2", "label": "Record exact scope of uploaded files, timestamps, and account used", "detail": "List which customer dossiers and PII fields were uploaded before deleting anything."},
            {"id": "step-3", "label": "Escalate to InfoSec and the Data Protection Officer (DPO)", "detail": "Assess whether the vendor's retention/training terms trigger an NDPA breach evaluation."},
            {"id": "step-4", "label": "Request vendor data deletion & revoke any connected OAuth permissions", "detail": "Delete workspace history under DPO guidance and disconnect any browser extension or Google/Microsoft SSO link."},
            {"id": "step-5", "label": "Block unapproved AI domains & onboard team to approved enterprise AI", "detail": "Provide staff with a sanctioned zero-retention tool and practical safe-prompting guidelines."},
        ],
    },
    {
        "id": "misdirected-kyc-attachment",
        "title": "72-Hour NDPA Breach Containment Sequence",
        "description": "A vendor portal export accidentally exposed customer passport scans via a public link. Sequence the exact breach response workflow.",
        "difficulty": "advanced",
        "category": "Data Privacy & NDPA",
        "badge": "PUBLIC LINK EXPOSURE · KYC VAULT",
        "scene_title": "Public KYC Link Containment",
        "scene_body": "An operations coordinator created an 'Anyone with the link can view' SharePoint folder containing 80 customer passport scans and shared it in an external vendor email thread.",
        "prompt": "Sequence the 5 containment steps from FIRST (1) to LAST (5).",
        "objectives": [
            "Revoke anonymous public link permissions before doing anything else.",
            "Pull SharePoint/M365 audit logs to determine who actually viewed or downloaded the files.",
            "Coordinate with DPO on regulatory and customer notification requirements.",
        ],
        "debrief_title": "Public KYC Exposure Closed",
        "debrief_body": "Revoking the public link takes 5 seconds and stops new views immediately; SharePoint audit logs then prove whether any unauthorized party actually accessed the files.",
        "fb_correct": "Exact textbook containment — link killed first, access logs checked, DPO informed!",
        "fb_partial": "Good steps—remember to disable the live public link before anything else.",
        "fb_incorrect": "Kill the anonymous share link immediately, inspect access logs, then escalate to DPO and harden sharing defaults.",
        "ordered_steps": [
            {"id": "step-1", "label": "Revoke the 'Anyone with link' permission immediately", "detail": "Switch the SharePoint folder back to restricted named-user access to stop further views instantly."},
            {"id": "step-2", "label": "Escalate to InfoSec & DPO with the exact folder URL and file list", "detail": "Open a formal privacy incident so access forensics begin before logs rotate."},
            {"id": "step-3", "label": "Pull M365/SharePoint audit logs to verify external views or downloads", "detail": "Confirm whether any external IP downloaded the passport scans during the exposure window."},
            {"id": "step-4", "label": "Coordinate DPO-led NDPA notification & vendor deletion attestation", "detail": "Follow legal thresholds for NDPC/customer notice and obtain written confirmation from unintended recipients."},
            {"id": "step-5", "label": "Disable anonymous external sharing on KYC document libraries", "detail": "Enforce tenant-level sharing guardrails and expiry timers on all external folders."},
        ],
    },
    {
        "id": "treasury-maker-checker-bypass",
        "title": "Unauthorized Wire Recall & Freeze Sequence",
        "description": "A fraudulent ₦42M transfer was just released after a BEC spoof bypassed verbal callback. Execute the exact 'Golden Hour' fund-recovery sequence.",
        "difficulty": "advanced",
        "category": "Treasury & BEC Response",
        "badge": "GOLDEN HOUR · ₦42M WIRE RECALL",
        "scene_title": "Golden-Hour Fraud Recall Sequence",
        "scene_body": "Ten minutes ago, a ₦42,000,000 transfer was pushed to a suspected mule account after a spoofed vendor email bypassed callback verification. Every minute counts before funds are layered out.",
        "prompt": "Order the 5 Golden-Hour recovery and containment steps from FIRST (1) to LAST (5).",
        "objectives": [
            "Trigger immediate receiving-bank/NIBSS fraud lien & recall within minutes—before investigating email forensics.",
            "Isolate compromised email accounts so the attacker cannot intercept recall confirmations.",
            "Preserve full transaction and email evidence for law enforcement and insurance claims.",
        ],
        "debrief_title": "Golden-Hour Recall Executed",
        "debrief_body": "In payment fraud, speed of recall beats everything. Triggering the receiving-bank PND (Post-No-Debit) & NIBSS Fraud Desk freeze in the first 15 minutes dramatically raises fund-recovery odds.",
        "fb_correct": "Maximum recovery odds! You triggered the recall first, then locked down the compromised mailbox.",
        "fb_partial": "Good instinct—remember fund recall/PND must start immediately before deep forensic reviews.",
        "fb_incorrect": "Trigger receiving-bank PND and NIBSS fraud recall first—waiting even 30 minutes lets mule accounts disperse funds.",
        "ordered_steps": [
            {"id": "step-1", "label": "Trigger emergency NIBSS / receiving-bank PND & recall immediately", "detail": "Contact Fraud Ops & Treasury to place an urgent Post-No-Debit recall on the exact NIP/SWIFT session reference."},
            {"id": "step-2", "label": "Isolate involved mailboxes & check for hidden forwarding rules", "detail": "Have SOC lock any compromised account and remove attacker inbox rules so they can't monitor recovery."},
            {"id": "step-3", "label": "Preserve all payment advices, raw email headers, and chat logs", "detail": "Capture tamper-evident records needed by the receiving bank, law enforcement, and cyber insurer."},
            {"id": "step-4", "label": "Notify the genuine vendor via verified phone & align legal filing", "detail": "Warn the vendor their domain/account may be compromised and coordinate formal police/EFCC fraud report."},
            {"id": "step-5", "label": "Close the maker-checker gap with mandatory callback enforcement", "detail": "Enforce hard system controls requiring verified out-of-band confirmation before any beneficiary change."},
        ],
    },
    {
        "id": "rogue-ai-notetaker-oauth",
        "title": "Rogue AI Notetaker OAuth Revocation",
        "description": "A manager granted 'Mail.ReadWrite' & 'Files.Read.All' OAuth consent to an unverified 'Free AI Meeting Summary' app. Sequence the exact containment steps.",
        "difficulty": "advanced",
        "category": "OAuth & Cloud Security",
        "badge": "ILLICIT OAUTH CONSENT · M365 TENANT",
        "scene_title": "Contain a Malicious OAuth App Grant",
        "scene_body": "An executive clicked 'Accept' on a sleek AI meeting-notes app that silently requested offline access to read/send mail and access all OneDrive/SharePoint files—bypassing password & MFA.",
        "prompt": "Order the 5 OAuth containment steps from FIRST (1) to LAST (5).",
        "objectives": [
            "Understand that resetting a password alone does NOT revoke an already-granted OAuth refresh token.",
            "Revoke the rogue enterprise application grant and active refresh tokens first.",
            "Restrict user OAuth consent so future third-party apps require IT admin approval.",
        ],
        "debrief_title": "Rogue OAuth App Neutralized",
        "debrief_body": "Illicit OAuth consent grants bypass MFA completely and survive password changes. Revoking the app registration and refresh tokens in Entra ID / Google Workspace is the essential first move.",
        "fb_correct": "Spot-on cloud defence — you killed the OAuth grant and tokens before auditing mailbox abuse!",
        "fb_partial": "Close—remember password resets alone do not kill active OAuth app tokens.",
        "fb_incorrect": "Revoke the rogue OAuth app permission and refresh tokens first, then audit sent mail, rules, and file downloads.",
        "ordered_steps": [
            {"id": "step-1", "label": "Revoke the rogue OAuth app permissions & enterprise grant", "detail": "Remove the app from Entra ID / Google Workspace so its access and refresh tokens stop working immediately."},
            {"id": "step-2", "label": "Revoke all active user refresh tokens & force fresh sign-in", "detail": "Terminate any lingering session tokens associated with the compromised account."},
            {"id": "step-3", "label": "Audit inbox rules, sent emails, and SharePoint download logs", "detail": "Check whether the app exfiltrated confidential board files or sent internal phishing emails."},
            {"id": "step-4", "label": "Alert recipients if the app sent phishing lures from the mailbox", "detail": "Purge any outbound malicious messages before colleagues trust them."},
            {"id": "step-5", "label": "Enforce Admin Consent Workflow for all future OAuth apps", "detail": "Block self-service third-party app consent tenant-wide so InfoSec reviews permissions first."},
        ],
    },
    {
        "id": "tailgating-restricted-floor",
        "title": "Restricted Operations Floor Intrusion Response",
        "description": "An unbadged 'printer technician' tailgated behind staff onto the restricted Treasury/IT floor and left a small black box near a wall Ethernet port. Sequence the response.",
        "difficulty": "beginner",
        "category": "Physical & Insider Security",
        "badge": "PHYSICAL INTRUSION · ROGUE DROP-BOX",
        "scene_title": "Contain a Physical Tailgating & Drop-Box Incident",
        "scene_body": "A visitor without a visible badge carried a toolkit through the badge door behind a distracted colleague, hovered near an empty desk's network port, and exited quickly when challenged.",
        "prompt": "Order the 5 physical + cyber response steps from FIRST (1) to LAST (5).",
        "objectives": [
            "Treat unbadged access + unexplained hardware near Ethernet ports as a live network-implant threat.",
            "Coordinate Physical Security (CCTV/exit intercept) AND IT/SOC (port shutdown) immediately.",
            "Preserve physical evidence rather than pocketing or plugging the device into your laptop.",
        ],
        "debrief_title": "Physical Intrusion Contained",
        "debrief_body": "Red teams and real-world bank attackers use pocket-sized cellular LAN drop-boxes to gain direct internal network access in 10 seconds. Challenging unbadged visitors and alerting both Security and IT stops the intrusion cold.",
        "fb_correct": "Clean physical-cyber coordination — Security alerted, port isolated, evidence preserved!",
        "fb_partial": "Good response—review why notifying Security and IT before handling unknown devices matters.",
        "fb_incorrect": "Alert Physical Security and SOC immediately, isolate the network port, and preserve CCTV and physical evidence.",
        "ordered_steps": [
            {"id": "step-1", "label": "Alert Physical Security immediately with description & exit direction", "detail": "Enable guards to intercept the unbadged visitor at building exits and flag reception CCTV."},
            {"id": "step-2", "label": "Alert IT / SOC to disable the suspicious wall Ethernet port", "detail": "Shut down switch port connectivity immediately so any cellular drop-box loses internal LAN access."},
            {"id": "step-3", "label": "Secure the area without plugging the device into any workstation", "detail": "Keep staff away from the suspicious hardware so SOC/Security can photograph and bag it cleanly."},
            {"id": "step-4", "label": "Review access-control badge logs and CCTV timestamps", "detail": "Identify which door was tailgated and confirm no other restricted rooms were entered."},
            {"id": "step-5", "label": "Enforce 802.1X NAC on wall ports & reinforce no-tailgating culture", "detail": "Disable unused Ethernet jacks and remind staff to always challenge unbadged visitors politely."},
        ],
    },
]


# =====================================================================
# 4. DRAG & DROP CLASSIFICATION MISSIONS — 6 missions (2 orig + 4 upgraded)
# =====================================================================
DND_MISSIONS: list[dict[str, Any]] = [
    {
        "id": "data-handling-channel-triage",
        "title": "Where Does This File Belong? (2026 AI & Cloud)",
        "description": "Classify 4 everyday workplace file-sharing and AI-prompting actions across Lagos and Nairobi operations into Approved Secure Channel vs. Policy Violation / Block.",
        "difficulty": "beginner",
        "category": "Data Privacy & Shadow AI",
        "scene_title": "Channel & AI Data-Handling Triage",
        "scene_body": "Drag (or tap to assign) each of the 4 workplace actions into the correct governance bucket based on NDPA/GDPR and enterprise AI rules.",
        "prompt": "Place all 4 data-handling actions into the right bucket.",
        "objectives": [
            "Distinguish sanctioned encrypted enterprise tools from personal WhatsApp and consumer AI tools.",
            "Protect customer BVN/NIN and credit files from unauthorized cloud or AI leakage.",
            "Apply safe anonymization before drafting generic templates.",
        ],
        "debrief_title": "Data Handling Triage Complete",
        "debrief_body": "Keeping customer PII inside sanctioned, encrypted corporate systems—and never pasting real identifiers into public AI or personal WhatsApp—prevents 90% of accidental data breaches.",
        "fb_correct": "4/4 — crisp data-handling discipline across cloud, chat, and AI!",
        "fb_partial": "Almost there—review which actions expose live customer PII outside approved controls.",
        "fb_incorrect": "Customer PII must stay inside encrypted corporate channels—never personal WhatsApp or free public AI.",
        "zones": [
            {"id": "approved-safe", "label": "Approved & Safe Channel", "accepts_multiple": True},
            {"id": "policy-violation", "label": "Policy Violation — Block / Escalate", "accepts_multiple": True},
        ],
        "items": [
            {"id": "item-1", "label": "Sharing a password-protected board deck via internal SharePoint (named recipients only)", "zone": "approved-safe"},
            {"id": "item-2", "label": "Pasting 40 real customer BVN & loan rows into a free public AI chatbot to write a summary", "zone": "policy-violation"},
            {"id": "item-3", "label": "Forwarding a customer's NIN slip and passport scan to your personal WhatsApp to print at home", "zone": "policy-violation"},
            {"id": "item-4", "label": "Using the bank's approved zero-retention enterprise AI to polish a generic non-PII policy memo", "zone": "approved-safe"},
        ],
    },
    {
        "id": "payroll-data-harvest",
        "title": "Urgent HR & Payroll Data Harvest Triage",
        "description": "Classify 4 pre-payday HR and payroll requests—separating valid employee self-service requests from W-2/PAYE data-harvesting and salary-diversion fraud.",
        "difficulty": "standard",
        "category": "HR & Payroll Fraud",
        "scene_title": "Pre-Payday HR Request Triage",
        "scene_body": "It is 48 hours before monthly payroll cut-off. Sort these 4 urgent HR & payroll requests into Approve Normally vs. Verify / Block as High-Risk Fraud.",
        "prompt": "Assign all 4 payroll requests to the proper handling lane.",
        "objectives": [
            "Reject ad-hoc email requests to bulk-export staff BVN, tax, or salary rosters.",
            "Require authenticated ESS workflow + callback before changing any employee's bank account.",
            "Spot lookalike external HR/executive email addresses targeting payroll officers.",
        ],
        "debrief_title": "Payroll Triage Complete",
        "debrief_body": "Payroll teams are prime targets 48 hours before payday. Enforcing ESS-only bank changes and rejecting bulk PII email exports protects every employee's salary and identity.",
        "fb_correct": "4/4 — payroll data and staff salaries stayed 100% protected!",
        "fb_partial": "Good caution—recheck which requests bypassed authenticated ESS/HR controls.",
        "fb_incorrect": "Never change salary bank accounts via email or export bulk staff tax/BVN sheets to external senders.",
        "zones": [
            {"id": "approve-standard", "label": "Approve via Standard HR Process", "accepts_multiple": True},
            {"id": "block-verify", "label": "Block / Mandatory Verification", "accepts_multiple": True},
        ],
        "items": [
            {"id": "item-1", "label": "Email from 'ceo@yourbank-exec.com' asking for a CSV of all staff BVN, PAYE, and salaries within 1 hour", "zone": "block-verify"},
            {"id": "item-2", "label": "Staff member submitted a new bank account inside the MFA-protected ESS portal with HR verification ticket", "zone": "approve-standard"},
            {"id": "item-3", "label": "Urgent WhatsApp message from a Senior Manager asking to reroute this month's salary to a relative's account", "zone": "block-verify"},
            {"id": "item-4", "label": "Internal Finance Controller requesting anonymized department headcount totals via internal ERP report", "zone": "approve-standard"},
        ],
    },
    {
        "id": "malicious-browser-extension",
        "title": "Browser Extensions & AI Plugin Triage",
        "description": "Sort 4 browser extensions requested by staff into Approved Enterprise Add-On vs. High-Risk Session Stealer / Block.",
        "difficulty": "standard",
        "category": "Endpoint & Browser Security",
        "scene_title": "Browser Extension Permission Triage",
        "scene_body": "Malicious browser extensions can read every tab, hijack authenticated banking/M365 cookies, and siphon credentials silently. Sort these 4 extensions.",
        "prompt": "Classify each browser extension into Safe / Approved vs. High-Risk — Block.",
        "objectives": [
            "Audit extension permissions—especially 'Read and change all your data on all websites'.",
            "Beware newly sold or unverified free PDF/VPN/AI sidebar extensions.",
            "Use only IT-allowlisted extensions on corporate browsers.",
        ],
        "debrief_title": "Browser Extension Triage Complete",
        "debrief_body": "Over-privileged browser extensions bypass TLS and MFA because they sit directly inside your authenticated browser session. Stick strictly to IT-vetted extensions.",
        "fb_correct": "4/4 — you locked down browser session security!",
        "fb_partial": "Mostly right—pay special attention to 'read all websites' permissions.",
        "fb_incorrect": "Free VPNs and unverified AI/PDF extensions asking for full-page access are classic session hijackers.",
        "zones": [
            {"id": "allowlisted", "label": "Safe / IT-Allowlisted", "accepts_multiple": True},
            {"id": "block-risky", "label": "High-Risk — Do Not Install", "accepts_multiple": True},
        ],
        "items": [
            {"id": "item-1", "label": "IT-managed Enterprise Password Manager deployed via company browser policy", "zone": "allowlisted"},
            {"id": "item-2", "label": "'Free Unlimited Proxy VPN' requesting 'Read and change all data on all websites' from an unknown developer", "zone": "block-risky"},
            {"id": "item-3", "label": "'AI Email Auto-Writer Free' asking to read all webmail tabs and sync drafts to an external server", "zone": "block-risky"},
            {"id": "item-4", "label": "Official bank-deployed Phish-Report add-in published in the internal extension catalog", "zone": "allowlisted"},
        ],
    },
    {
        "id": "data-retention-overcollection",
        "title": "NDPA Data Minimization & Retention Triage",
        "description": "Classify 4 data-collection and retention practices under NDPA/GDPR data-minimization principles.",
        "difficulty": "beginner",
        "category": "Data Privacy & NDPA",
        "scene_title": "Data Minimization & Retention Sort",
        "scene_body": "Collecting more customer PII than necessary—or keeping old exports forever on laptops—multiplies breach impact. Sort these 4 practices.",
        "prompt": "Place all 4 data practices into Compliant vs. Non-Compliant / Remediation Required.",
        "objectives": [
            "Apply NDPA/GDPR purpose limitation and data minimization to everyday forms and exports.",
            "Eliminate stale customer spreadsheets sitting in local Downloads folders.",
            "Use role-based access and automated retention schedules.",
        ],
        "debrief_title": "Data Minimization Cleared",
        "debrief_body": "You cannot leak data you never needlessly stored. Minimizing PII fields and purging local exports keeps both customers and your bank safe.",
        "fb_correct": "4/4 — strong NDPA/GDPR data-minimization judgment!",
        "fb_partial": "Close—check which local copies create silent retention liabilities.",
        "fb_incorrect": "Never collect unnecessary IDs or hoard customer exports in local Downloads folders.",
        "zones": [
            {"id": "compliant", "label": "Compliant Practice", "accepts_multiple": True},
            {"id": "non-compliant", "label": "Non-Compliant — Remediate", "accepts_multiple": True},
        ],
        "items": [
            {"id": "item-1", "label": "Event RSVP form asking attendees for only Name, Work Email, and Dietary Preference", "zone": "compliant"},
            {"id": "item-2", "label": "Keeping 3 years of old customer KYC CSV exports saved permanently in your laptop Downloads folder", "zone": "non-compliant"},
            {"id": "item-3", "label": "Webinar signup form requiring BVN, home address, and passport number 'just in case'", "zone": "non-compliant"},
            {"id": "item-4", "label": "Storing KYC files solely in the encrypted DMS with automated 5-year regulatory retention tagging", "zone": "compliant"},
        ],
    },
    {
        "id": "unsecured-printer-clean-desk",
        "title": "Clean Desk, Printers & Physical Docs Triage",
        "description": "Classify 4 branch and head-office desk/printer habits into Secure Practice vs. Insider/Leak Risk.",
        "difficulty": "beginner",
        "category": "Physical & Insider Security",
        "scene_title": "Branch Clean-Desk & Printer Sort",
        "scene_body": "Even with firewalls and MFA, printed customer statements, sticky-note passwords, and unlocked screens remain easy physical-leak vectors. Sort these 4 habits.",
        "prompt": "Classify all 4 workplace habits accurately.",
        "objectives": [
            "Use badge-release ('Follow-Me') printing for confidential reports and shred unneeded copies.",
            "Lock workstations whenever stepping away—even for 30 seconds.",
            "Never write passwords, PINs, or MFA backup codes on desk sticky notes.",
        ],
        "debrief_title": "Clean-Desk Discipline Verified",
        "debrief_body": "Physical security is the foundation of banking trust. Badge-release printing, locked screens, and cross-cut shredding eliminate effortless shoulder-surfing and document theft.",
        "fb_correct": "4/4 — spotless physical and clean-desk security!",
        "fb_partial": "Mostly solid—check the printer and desk habits you missed.",
        "fb_incorrect": "Always lock screens, use badge-release printing, and shred confidential paper documents.",
        "zones": [
            {"id": "secure-habit", "label": "Secure Workplace Habit", "accepts_multiple": True},
            {"id": "leak-risk", "label": "Security / Leak Risk", "accepts_multiple": True},
        ],
        "items": [
            {"id": "item-1", "label": "Using badge-release printing and shredding draft customer loan schedules in the locked shred bin", "zone": "secure-habit"},
            {"id": "item-2", "label": "Leaving printed VIP account statements sitting in the shared corridor printer tray overnight", "zone": "leak-risk"},
            {"id": "item-3", "label": "Taping a 'temporary' core-banking login password underneath your keyboard", "zone": "leak-risk"},
            {"id": "item-4", "label": "Pressing Win+L / Ctrl+Cmd+Q to lock your screen every time you walk to the coffee machine", "zone": "secure-habit"},
        ],
    },
    {
        "id": "shoulder-surfing-transit",
        "title": "Executive Travel, Lounge & Transit Security Sort",
        "description": "Sort 4 work-in-transit habits (airport lounges, ride-hailing, hotel Wi-Fi, privacy screens) into Safe Mobile Work vs. High-Exposure Risk.",
        "difficulty": "beginner",
        "category": "Mobile & Travel Security",
        "scene_title": "Travel & Public Workspace Triage",
        "scene_body": "Hybrid work across Lagos/Abuja flights, airport lounges, and cafés exposes screens, conversations, and Wi-Fi traffic. Sort these 4 travel practices.",
        "prompt": "Place each mobile-work practice into Safe vs. High-Exposure Risk.",
        "objectives": [
            "Use a privacy screen filter and corporate VPN/mobile hotspot when handling sensitive work in public.",
            "Never discuss confidential M&A, customer names, or passwords aloud in lounges or ride-shares.",
            "Avoid public USB charging ports (use your own power brick or USB data blocker).",
        ],
        "debrief_title": "Travel Security Verified",
        "debrief_body": "Airport lounges and cafés are rich hunting grounds for visual eavesdropping and evil-twin Wi-Fi. Privacy filters, hotspots, and VPNs keep mobile work safe anywhere.",
        "fb_correct": "4/4 — executive-ready travel security!",
        "fb_partial": "Good travel awareness—check the subtle public exposure cue.",
        "fb_incorrect": "Use privacy filters, corporate VPN/hotspot, and private spaces for sensitive calls while travelling.",
        "zones": [
            {"id": "safe-travel", "label": "Safe Travel Practice", "accepts_multiple": True},
            {"id": "risky-travel", "label": "High-Exposure Risk", "accepts_multiple": True},
        ],
        "items": [
            {"id": "item-1", "label": "Working on a personal 5G hotspot + corporate VPN with a privacy screen filter attached", "zone": "safe-travel"},
            {"id": "item-2", "label": "Reviewing unredacted customer loan balances without a privacy filter in a crowded airport boarding gate", "zone": "risky-travel"},
            {"id": "item-3", "label": "Joining 'Free_Airport_Lounge_5G' open Wi-Fi without VPN to approve a treasury batch", "zone": "risky-travel"},
            {"id": "item-4", "label": "Using your own AC wall charger or USB data blocker instead of a public seat USB socket", "zone": "safe-travel"},
        ],
    },
]


# =====================================================================
# 5. UPGRADED ORIGINAL FORENSIC EVIDENCE MISSIONS (2 orig refreshed to 2026+)
# =====================================================================
FORENSIC_UPGRADES: list[dict[str, Any]] = [
    {
        "id": "ussd-authorisation-trap",
        "title": "Dial to Cancel? 2026 USSD & Instant-Rail Trap",
        "description": "Inspect a deceptive USSD string disguised as a 'charge reversal reference code' designed to silently authorize a ₦380,000 instant transfer.",
        "difficulty": "standard",
        "category": "Mobile & USSD Fraud",
        "badge": "USSD TRANSFER TRAP · ₦380,000",
        "subtitle": "Caller claims you must dial this 'cancellation code' to stop an accidental debit.",
        "channel": "SMS / VOICE CALL",
        "scene_title": "Forensic USSD String Inspection",
        "scene_body": "An unsolicited caller claims a ₦380,000 unauthorized charge is pending on your account and texts you a USSD string to 'cancel' it. Tap the 2 red-flag indicators on the evidence board, then pick the safe action.",
        "cards": [
            ("DISGUISED TRANSFER CODE", "*737*2*380000*0482910443# — Sent as 'Reversal Code'", "In Nigerian banking USSD syntax, *737*2*AMOUNT*ACCOUNT# initiates an outbound transfer—NOT a reversal!"),
            ("PRESSURE & SPOOFED SENDER", "Caller on +234 810 ••• 4491 demands you enter your 4-digit PIN within 60s", "Genuine bank fraud desks never ask you to dial a USSD code with a third-party account number or PIN."),
            ("OFFICIAL CHANNEL NOTE", "Your bank's verified mobile app shows zero pending ₦380,000 debit", "Always check account activity directly inside your official bank app—never trust caller claims."),
        ],
        "hotspot_prompt": "Click the 2 malicious indicators on the evidence board.",
        "choice_prompt": "What is the safest response to this caller?",
        "options": [
            {"id": "opt-a", "label": "Dial the USSD code quickly and enter your PIN so the charge cancels."},
            {"id": "opt-b", "label": "Hang up immediately—never dial unsolicited USSD strings, verify balances only in your official bank app, and report the number + mule account to Fraud Ops."},
            {"id": "opt-c", "label": "Dial the code with a smaller amount like ₦10,000 first to test it."},
            {"id": "opt-d", "label": "Ask the caller to send a WhatsApp link instead of a USSD code."},
        ],
        "correct_option": "opt-b",
        "objectives": [
            "Decode deceptive USSD transfer strings disguised as 'reversal' or 'nin-link' codes.",
            "Never enter a banking PIN after dialing a string dictated by an unsolicited caller.",
            "Verify account debits strictly inside official banking apps and report mule accounts.",
        ],
        "debrief_title": "USSD Transfer Trap Exposed",
        "debrief_body": "USSD transfer syntax embeds the amount and fraudster's account number directly inside the string. No legitimate bank ever cancels a transaction by asking you to dial a transfer string + PIN.",
        "fb_hotspot_ok": "Exact catch — you decoded the hidden transfer syntax and the 60-second PIN pressure!",
        "fb_hotspot_bad": "Look closely at the *737*2*AMOUNT*ACCOUNT# string and the unsolicited caller demanding your PIN.",
        "fb_choice_ok": "Correct — hanging up and verifying directly in the official app keeps ₦380,000 safe.",
        "fb_choice_bad": "Dialing any part of that USSD string or moving to a WhatsApp link puts your funds at immediate risk.",
    },
    {
        "id": "vendor-account-switch",
        "title": "Revised Supplier Mandate: Lookalike Domain BEC",
        "description": "Investigate a 2026 lookalike-domain supplier email + forged letterhead PDF attempting to divert an ₦18.2M invoice to a mule bank account.",
        "difficulty": "standard",
        "category": "Vendor & Invoice Fraud",
        "badge": "VENDOR BEC · ₦18,200,000 DIVERSION",
        "subtitle": "Supplier email thread hijacked with subtle domain typo & 'tax audit' bank switch.",
        "channel": "CORPORATE EMAIL",
        "scene_title": "Forensic Invoice Mandate Inspection",
        "scene_body": "Accounts Payable received a reply in an active supplier thread requesting that today's ₦18,200,000 invoice be paid to a new bank account due to an 'ongoing tax audit'. Flag the 2 red flags and choose the right action.",
        "cards": [
            ("LOOKALIKE SENDER DOMAIN", "From: billing@apexlogisitcs-ng.com (Reply-To: settlement@apex-pay-ng.co)", "Real supplier is apexlogistics-ng.com—notice transposed letters 'logisitcs' and external Reply-To!"),
            ("UNVERIFIED BANK SWITCH", "PDF Letterhead: 'Pay ₦18.2M to New Zenith Acct — Do NOT call old desk phone'", "Sudden bank account swap citing 'tax audit' while discouraging phone callback is classic Vendor BEC."),
            ("MATCHING INVOICE NUMBER", "Invoice #AL-2026-419 matches your real open PO amount (₦18,200,000)", "Attackers compromise vendor mailboxes or intercept invoices so amounts and PO numbers look 100% real."),
        ],
        "hotspot_prompt": "Click the 2 fraud indicators on the vendor invoice evidence board.",
        "choice_prompt": "How should Accounts Payable handle this revised bank mandate?",
        "options": [
            {"id": "opt-a", "label": "Reply to the email asking them to send a CAC certificate as proof."},
            {"id": "opt-b", "label": "Hold payment, call the vendor's previously registered phone number on file (never the number in the email), and escalate the spoofed domain to SOC."},
            {"id": "opt-c", "label": "Pay ₦18.2M to the new account since the invoice number and PO amount match exactly."},
            {"id": "opt-d", "label": "Split the payment 50/50 between the old and new accounts."},
        ],
        "correct_option": "opt-b",
        "objectives": [
            "Inspect exact character-by-character supplier domains and Reply-To headers.",
            "Recognize that matching PO/invoice numbers do not prove authenticity when a vendor is compromised.",
            "Always verify bank-mandate changes via a previously trusted phone number on file.",
        ],
        "debrief_title": "₦18.2M Vendor BEC Stopped",
        "debrief_body": "Vendor Email Compromise is the #1 financial loss vector for African enterprises. A 60-second callback to the vendor's previously verified phone number stops multi-million-Naira diversions every time.",
        "fb_hotspot_ok": "Eagle eye — you caught the transposed lookalike domain and the 'don't call' bank-switch red flag!",
        "fb_hotspot_bad": "Check the exact spelling of the sender domain and why the PDF discourages calling the existing phone.",
        "fb_choice_ok": "Correct — calling the vendor's verified number on file defeats compromised threads completely.",
        "fb_choice_bad": "Replying to the attacker's email only lets them send forged CAC documents—always verify via a trusted phone on file.",
    },
]


# Ensure every remaining mission has explicit difficulty & category metadata
CATEGORY_BY_PREFIX = [
    ("ai-", "AI & Deepfake Fraud", "advanced"),
    ("deepfake-", "AI & Deepfake Fraud", "advanced"),
    ("aitm-", "MFA & Identity", "advanced"),
    ("fake-enterprise-copilot", "AI & Deepfake Fraud", "standard"),
    ("fake-swift", "Vendor & Invoice Fraud", "advanced"),
    ("trade-finance", "Vendor & Invoice Fraud", "advanced"),
    ("escrow-", "Vendor & Invoice Fraud", "advanced"),
    ("spoofed-board", "WhatsApp & BEC", "advanced"),
    ("regulator-", "Regulatory Impersonation", "standard"),
    ("instant-rail", "Payment & Credit Alert Fraud", "standard"),
    ("compromised-partner", "Vendor & Invoice Fraud", "standard"),
    ("fake-vendor", "Vendor & Invoice Fraud", "standard"),
    ("sharepoint-", "Cloud & Phishing", "standard"),
    ("fake-anydesk", "IT Helpdesk & RMM Fraud", "standard"),
    ("fake-browser", "Endpoint & Browser Security", "beginner"),
    ("evil-twin", "Mobile & Travel Security", "standard"),
    ("juice-jacking", "Physical & Hardware Security", "beginner"),
    ("emergency-charity", "Social Engineering", "beginner"),
]


def ensure_metadata_on_remaining() -> int:
    updated = 0
    for mdir in sorted(MISSIONS_ROOT.iterdir()):
        if not mdir.is_dir():
            continue
        mpath = mdir / "mission.yaml"
        if not mpath.exists():
            continue
        data = yaml.safe_load(mpath.read_text(encoding="utf-8"))
        changed = False
        if not data.get("difficulty") or not data.get("category"):
            cat, diff = "Cyber Resilience", "standard"
            for pref, c, d in CATEGORY_BY_PREFIX:
                if mdir.name.startswith(pref):
                    cat, diff = c, d
                    break
            if not data.get("difficulty"):
                data["difficulty"] = diff
                changed = True
            if not data.get("category"):
                data["category"] = cat
                changed = True
        if changed:
            write_yaml(mpath, data)
            updated += 1
    return updated


def main() -> None:
    for spec in CHAT_MISSIONS:
        build_chat_mission(spec)
    for spec in BLITZ_MISSIONS:
        build_blitz_mission(spec)
    for spec in SEQUENCE_MISSIONS:
        build_sequence_mission(spec)
    for spec in DND_MISSIONS:
        build_dnd_mission(spec)
    for spec in FORENSIC_UPGRADES:
        build_forensic_mission(spec)
    rem = ensure_metadata_on_remaining()
    print(
        f"Upgraded: {len(CHAT_MISSIONS)} chat_confrontation, {len(BLITZ_MISSIONS)} triage_blitz, "
        f"{len(SEQUENCE_MISSIONS)} sequence_order, {len(DND_MISSIONS)} drag_and_drop, "
        f"{len(FORENSIC_UPGRADES)} forensic_upgrades; enriched metadata on {rem} remaining missions."
    )


if __name__ == "__main__":
    main()
