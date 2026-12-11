import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowDown,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Info,
  ZoomIn,
  ZoomOut,
  Eye,
  EyeOff,
  GripVertical,
  FileWarning,
  Check,
  Volume2,
  VolumeX,
  MessageSquareWarning,
  Zap,
  ShieldAlert,
  ShieldCheck,
  PhoneCall,
  Sparkles,
  ListOrdered,
} from 'lucide-react';
import { playerRequest, PlayerApiError } from '../api';
import {
  isSfxMuted,
  setSfxMuted,
  playClick,
  playCorrect,
  playPartial,
  playWrong,
} from '../sfx';
import type {
  AttemptDetail,
  BadgeUnlock,
  MissionInteraction,
  MissionScene,
  SubmissionRecord,
  SubmitResponseResult,
  XpAward,
} from '../types';

interface GameplayViewProps {
  initialAttempt: AttemptDetail;
  onExit: () => void;
  onComplete: (
    completedAttempt: AttemptDetail,
    earnedXp: XpAward[],
    unlockedBadges: BadgeUnlock[]
  ) => void;
}

function computeDeadlineMs(att: AttemptDetail): number | null {
  if (!att.expires_at) return null;
  const expMs = new Date(att.expires_at).getTime();
  if (Number.isNaN(expMs)) return null;
  const srvMs = att.server_now ? new Date(att.server_now).getTime() : Date.now();
  const baseSrvMs = Number.isNaN(srvMs) ? Date.now() : srvMs;
  return Date.now() + (expMs - baseSrvMs);
}

function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function GameplayView({ initialAttempt, onExit, onComplete }: GameplayViewProps) {
  const [attempt, setAttempt] = useState<AttemptDetail>(initialAttempt);
  const [viewingSceneId, setViewingSceneId] = useState<string>(initialAttempt.current_scene_id);
  const [zoomed, setZoomed] = useState(false);
  const [showGuides, setShowGuides] = useState(true);
  const [assetFailed, setAssetFailed] = useState(false);
  const [hoveredHotspot, setHoveredHotspot] = useState<string | null>(null);
  const [muted, setMuted] = useState<boolean>(() => isSfxMuted());
  const [floatPop, setFloatPop] = useState<{ text: string; tone: 'good' | 'warn' | 'bad' } | null>(null);

  // Per-interaction draft answers
  const [selectedHotspots, setSelectedHotspots] = useState<Record<string, string[]>>({});
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>({});
  const [dndMaps, setDndMaps] = useState<Record<string, Record<string, string>>>({});
  const [draggingItem, setDraggingItem] = useState<{ interactionId: string; itemId: string } | null>(
    null
  );
  const [dragOverZone, setDragOverZone] = useState<string | null>(null);

  // New Game Mode draft states
  const [chatChoices, setChatChoices] = useState<Record<string, Record<string, string>>>({});
  const [blitzVerdicts, setBlitzVerdicts] = useState<Record<string, Record<string, string>>>({});
  const [blitzIndex, setBlitzIndex] = useState<Record<string, number>>({});
  const [seqOrders, setSeqOrders] = useState<Record<string, string[]>>({});
  const [draggingStep, setDraggingStep] = useState<{ interactionId: string; stepId: string } | null>(null);

  // Submission status & accumulated progression rewards
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [earnedXp, setEarnedXp] = useState<XpAward[]>([]);
  const [unlockedBadges, setUnlockedBadges] = useState<BadgeUnlock[]>([]);

  // Countdown timer & automatic grading state
  const [deadlineMs, setDeadlineMs] = useState<number | null>(() => computeDeadlineMs(initialAttempt));
  const [remainingSeconds, setRemainingSeconds] = useState<number | null>(() => {
    const dl = computeDeadlineMs(initialAttempt);
    return dl === null ? null : Math.max(0, Math.ceil((dl - Date.now()) / 1000));
  });
  const [autoGrading, setAutoGrading] = useState(false);
  const expiryTriggeredRef = useRef(false);
  const earnedXpRef = useRef<XpAward[]>([]);
  const unlockedBadgesRef = useRef<BadgeUnlock[]>([]);
  earnedXpRef.current = earnedXp;
  unlockedBadgesRef.current = unlockedBadges;

  const playableScenes = useMemo(
    () => (attempt.mission.scenes || []).filter((s) => s.type !== 'terminal'),
    [attempt.mission.scenes]
  );

  const activeScene: MissionScene = useMemo(() => {
    const found = (attempt.mission.scenes || []).find((s) => s.id === viewingSceneId);
    if (found && found.type !== 'terminal') return found;
    return playableScenes[0] || attempt.mission.scenes[0];
  }, [attempt.mission.scenes, playableScenes, viewingSceneId]);

  const currentStageIndex = Math.max(
    0,
    playableScenes.findIndex((s) => s.id === activeScene?.id)
  );

  const interactions = activeScene?.interactions || [];

  // Initialize sequence orders for sequence_order interactions
  useEffect(() => {
    for (const inter of interactions) {
      if (inter.type === 'sequence_order' && Array.isArray(inter.steps) && inter.steps.length > 0) {
        setSeqOrders((prev) => {
          if (prev[inter.id]?.length) return prev;
          return { ...prev, [inter.id]: inter.steps!.map((s) => s.id) };
        });
      }
    }
  }, [interactions]);

  const inspectInteraction = useMemo(
    () => interactions.find((i) => i.type === 'inspect' || i.type === 'hotspot') || null,
    [interactions]
  );

  const activeAssetId =
    activeScene?.asset_id || interactions.find((i) => i.asset_id)?.asset_id || null;

  const assetUrl = activeAssetId
    ? `/api/missions/${encodeURIComponent(attempt.mission_id)}/assets/${encodeURIComponent(
        activeAssetId
      )}?attempt_id=${encodeURIComponent(attempt.attempt_id)}`
    : null;

  const isSplitLayout = Boolean(assetUrl && !assetFailed);

  const allSceneInteractionsSubmitted =
    interactions.length > 0 &&
    interactions.every((inter) => Boolean(attempt.submissions[inter.id]));

  const submittedCount = interactions.filter((inter) => Boolean(attempt.submissions[inter.id])).length;
  const progressPct =
    interactions.length > 0 ? Math.round((submittedCount / interactions.length) * 100) : 0;

  const mergeProgressionAndComplete = useCallback(
    (
      finalAttempt: AttemptDetail,
      extraXp: XpAward[] = [],
      extraBadges: BadgeUnlock[] = []
    ) => {
      const seenXp = new Set(earnedXpRef.current.map((x) => x.event_key));
      const mergedXp = [
        ...earnedXpRef.current,
        ...extraXp.filter((x) => !seenXp.has(x.event_key)),
      ];
      const seenBadges = new Set(unlockedBadgesRef.current.map((b) => b.badge_id));
      const mergedBadges = [
        ...unlockedBadgesRef.current,
        ...extraBadges.filter((b) => !seenBadges.has(b.badge_id)),
      ];
      onComplete(finalAttempt, mergedXp, mergedBadges);
    },
    [onComplete]
  );

  useEffect(() => {
    if (initialAttempt.status === 'completed') {
      mergeProgressionAndComplete(initialAttempt);
    }
  }, [initialAttempt, mergeProgressionAndComplete]);

  useEffect(() => {
    if (attempt.status !== 'active' || deadlineMs === null) return;
    let cancelled = false;

    const triggerAutoGrade = async () => {
      if (expiryTriggeredRef.current) return;
      expiryTriggeredRef.current = true;
      setAutoGrading(true);
      setSubmitError(null);
      try {
        const res = await playerRequest<{
          attempt: AttemptDetail;
          progression?: { xp_awarded?: XpAward[]; badges_unlocked?: BadgeUnlock[] };
        }>(`/api/attempts/${encodeURIComponent(attempt.attempt_id)}/expire`, {
          method: 'POST',
        });
        if (!cancelled && res?.attempt) {
          mergeProgressionAndComplete(
            res.attempt,
            res.progression?.xp_awarded || [],
            res.progression?.badges_unlocked || []
          );
          return;
        }
      } catch {
        try {
          const latest = await playerRequest<AttemptDetail>(
            `/api/attempts/${encodeURIComponent(attempt.attempt_id)}`
          );
          if (!cancelled) {
            if (latest.status === 'completed') {
              mergeProgressionAndComplete(latest);
              return;
            }
            const nextDl = computeDeadlineMs(latest);
            if (nextDl && nextDl > Date.now()) {
              expiryTriggeredRef.current = false;
              setDeadlineMs(nextDl);
              setRemainingSeconds(Math.max(1, Math.ceil((nextDl - Date.now()) / 1000)));
              setAutoGrading(false);
              return;
            }
          }
        } catch {
          // ignore
        }
        if (!cancelled) {
          setAutoGrading(false);
          setSubmitError('Mission time expired. Refresh or return to Missions to see your final grade.');
        }
      }
    };

    const tick = () => {
      const secs = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
      setRemainingSeconds(secs);
      if (secs <= 0 && !expiryTriggeredRef.current) {
        triggerAutoGrade();
      }
    };

    tick();
    const id = window.setInterval(tick, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [attempt.attempt_id, attempt.status, deadlineMs, mergeProgressionAndComplete]);

  const timerExpiredOrLocked = autoGrading || (remainingSeconds !== null && remainingSeconds <= 0);

  function showFloatFeedback(text: string, tone: 'good' | 'warn' | 'bad') {
    setFloatPop({ text, tone });
    window.setTimeout(() => setFloatPop(null), 2400);
  }

  function handleToggleMute() {
    const next = !muted;
    setMuted(next);
    setSfxMuted(next);
    if (!next) playClick();
  }

  function toggleHotspot(interactionId: string, spotId: string) {
    if (attempt.submissions[interactionId] || timerExpiredOrLocked) return;
    playClick();
    setSelectedHotspots((prev) => {
      const current = prev[interactionId] || [];
      const exists = current.includes(spotId);
      return {
        ...prev,
        [interactionId]: exists ? current.filter((x) => x !== spotId) : [...current, spotId],
      };
    });
  }

  function assignDndItem(interactionId: string, itemId: string, zoneId: string) {
    if (attempt.submissions[interactionId] || timerExpiredOrLocked) return;
    playClick();
    setDndMaps((prev) => ({
      ...prev,
      [interactionId]: {
        ...(prev[interactionId] || {}),
        [itemId]: zoneId,
      },
    }));
  }

  function chooseChatReply(interactionId: string, turnId: string, replyId: string) {
    if (attempt.submissions[interactionId] || timerExpiredOrLocked) return;
    playClick();
    setChatChoices((prev) => ({
      ...prev,
      [interactionId]: {
        ...(prev[interactionId] || {}),
        [turnId]: replyId,
      },
    }));
  }

  function chooseBlitzVerdict(interactionId: string, cardId: string, verdictId: string, totalCards: number) {
    if (attempt.submissions[interactionId] || timerExpiredOrLocked) return;
    playClick();
    setBlitzVerdicts((prev) => ({
      ...prev,
      [interactionId]: {
        ...(prev[interactionId] || {}),
        [cardId]: verdictId,
      },
    }));
    setBlitzIndex((prev) => {
      const cur = prev[interactionId] ?? 0;
      return { ...prev, [interactionId]: Math.min(totalCards - 1, cur + 1) };
    });
  }

  function moveSequenceStep(interactionId: string, fromIdx: number, toIdx: number) {
    if (attempt.submissions[interactionId] || timerExpiredOrLocked) return;
    playClick();
    setSeqOrders((prev) => {
      const list = [...(prev[interactionId] || [])];
      if (fromIdx < 0 || toIdx < 0 || fromIdx >= list.length || toIdx >= list.length) return prev;
      const [moved] = list.splice(fromIdx, 1);
      list.splice(toIdx, 0, moved);
      return { ...prev, [interactionId]: list };
    });
  }

  async function handleSubmitInteraction(interaction: MissionInteraction) {
    if (timerExpiredOrLocked) return;
    setSubmitError(null);

    let responsePayload: Record<string, unknown> = {};
    if (interaction.type === 'inspect' || interaction.type === 'hotspot') {
      const ids = selectedHotspots[interaction.id] || [];
      if (ids.length === 0) {
        setSubmitError('Select at least one indicator on the evidence or checklist before confirming.');
        return;
      }
      responsePayload =
        interaction.type === 'hotspot' ? { hotspot_ids: ids } : { evidence_ids: ids };
    } else if (interaction.type === 'single_choice') {
      const chosen = selectedOptions[interaction.id];
      if (!chosen) {
        setSubmitError('Choose an option before submitting your decision.');
        return;
      }
      responsePayload = { option_id: chosen };
    } else if (interaction.type === 'drag_and_drop') {
      const map = dndMaps[interaction.id] || {};
      const items = interaction.items || [];
      if (Object.keys(map).length < items.length) {
        setSubmitError('Classify every item into a category before submitting.');
        return;
      }
      responsePayload = { item_zone_map: map };
    } else if (interaction.type === 'chat_confrontation') {
      const turns = interaction.turns || [];
      const map = chatChoices[interaction.id] || {};
      if (Object.keys(map).length < turns.length) {
        setSubmitError('Respond to all messages in the conversation before submitting.');
        return;
      }
      responsePayload = { turn_choices: map };
    } else if (interaction.type === 'triage_blitz') {
      const cards = interaction.cards || [];
      const map = blitzVerdicts[interaction.id] || {};
      if (Object.keys(map).length < cards.length) {
        setSubmitError(`Triage all ${cards.length} alerts before submitting your blitz.`);
        return;
      }
      responsePayload = { verdicts: map };
    } else if (interaction.type === 'sequence_order') {
      const ordered = seqOrders[interaction.id] || (interaction.steps || []).map((s) => s.id);
      responsePayload = { ordered_step_ids: ordered };
    }

    setSubmittingId(interaction.id);
    const idempotencyKey = `sub-${attempt.attempt_id}-${interaction.id}`;

    try {
      const result = await playerRequest<SubmitResponseResult>(
        `/api/attempts/${encodeURIComponent(attempt.attempt_id)}/interactions/${encodeURIComponent(
          interaction.id
        )}/responses`,
        {
          method: 'POST',
          headers: { 'Idempotency-Key': idempotencyKey },
          body: {
            response: responsePayload,
            idempotency_key: idempotencyKey,
          },
        }
      );

      if (result.auto_graded_on_timeout && result.attempt) {
        mergeProgressionAndComplete(
          result.attempt,
          result.progression?.xp_awarded || [],
          result.progression?.badges_unlocked || []
        );
        return;
      }

      if (result.outcome === 'correct') {
        playCorrect();
        showFloatFeedback(`+${result.score_awarded} pts · Direct Hit!`, 'good');
      } else if (result.outcome === 'partial') {
        playPartial();
        showFloatFeedback(`+${result.score_awarded} pts · Partial Credit`, 'warn');
      } else {
        playWrong();
        showFloatFeedback('0 pts · Review Debrief', 'bad');
      }

      if (result.progression?.xp_awarded?.length) {
        setEarnedXp((prev) => {
          const seen = new Set(prev.map((x) => x.event_key));
          return [...prev, ...result.progression.xp_awarded.filter((x) => !seen.has(x.event_key))];
        });
      }
      if (result.progression?.badges_unlocked?.length) {
        setUnlockedBadges((prev) => {
          const seen = new Set(prev.map((b) => b.badge_id));
          return [
            ...prev,
            ...result.progression.badges_unlocked.filter((b) => !seen.has(b.badge_id)),
          ];
        });
      }

      const submissionRecord: SubmissionRecord = {
        interaction_id: interaction.id,
        response: responsePayload,
        score_awarded: result.score_awarded,
        max_points: result.max_points,
        outcome: result.outcome,
        feedback: result.feedback,
        submitted_at: new Date().toISOString(),
      };

      setAttempt((prev) => ({
        ...prev,
        raw_score: result.raw_score,
        normalized_score: result.normalized_score,
        status: result.status,
        current_scene_id: result.current_scene_id,
        completed_at: result.mission_completed ? new Date().toISOString() : prev.completed_at,
        submissions: {
          ...prev.submissions,
          [interaction.id]: submissionRecord,
        },
      }));
    } catch (err) {
      if (err instanceof PlayerApiError && err.status === 409) {
        try {
          const latest = await playerRequest<AttemptDetail>(
            `/api/attempts/${encodeURIComponent(attempt.attempt_id)}`
          );
          if (latest.status === 'completed') {
            mergeProgressionAndComplete(latest);
            return;
          }
        } catch {
          // ignore
        }
      }
      setSubmitError(err instanceof Error ? err.message : 'Could not submit response.');
    } finally {
      setSubmittingId(null);
    }
  }

  function handleAdvance() {
    playClick();
    if (attempt.status === 'completed') {
      onComplete(attempt, earnedXp, unlockedBadges);
      return;
    }
    const nextScene = (attempt.mission.scenes || []).find((s) => s.id === attempt.current_scene_id);
    if (nextScene && nextScene.type !== 'terminal') {
      setAssetFailed(false);
      setViewingSceneId(nextScene.id);
    } else {
      onComplete(attempt, earnedXp, unlockedBadges);
    }
  }

  function renderFeedback(sub: SubmissionRecord) {
    const isCorrect = sub.outcome === 'correct';
    const isPartial = sub.outcome === 'partial';
    const boxStyle = isCorrect
      ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-900 dark:text-emerald-200'
      : isPartial
      ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
      : 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-800 text-rose-900 dark:text-rose-200';
    const label = isCorrect ? 'Direct Hit — Correct' : isPartial ? 'Partially Correct' : 'Needs Review';
    const Icon = isCorrect ? CheckCircle2 : isPartial ? Info : AlertTriangle;

    return (
      <div className={`rounded-xl border p-4 space-y-1.5 ${boxStyle}`}>
        <div className="flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold">
            <Icon className="w-4 h-4 shrink-0" />
            {label}
          </span>
          <span className="text-xs font-mono font-semibold tabular-nums">
            +{sub.score_awarded} / {sub.max_points} pts
          </span>
        </div>
        <p className="text-sm leading-relaxed opacity-95">{sub.feedback}</p>
      </div>
    );
  }

  const inspectSubmitted = inspectInteraction
    ? Boolean(attempt.submissions[inspectInteraction.id])
    : false;
  const activeInspectSelection = inspectInteraction
    ? inspectSubmitted
      ? ((attempt.submissions[inspectInteraction.id].response?.hotspot_ids as string[]) ||
          (attempt.submissions[inspectInteraction.id].response?.evidence_ids as string[]) ||
          [])
      : selectedHotspots[inspectInteraction.id] || []
    : [];

  return (
    <div className="space-y-6">
      {/* Executive Dark-Navy Game HUD */}
      <div className="relative rounded-2xl bg-[#0B1220] text-white border border-[#223250] overflow-hidden shadow-md">
        <div className="h-1 w-full bg-slate-800">
          <div
            className="h-full bg-gradient-to-r from-[#14B8A6] to-[#E8A33D] transition-all duration-500"
            style={{ width: `${Math.max(12, progressPct)}%` }}
          />
        </div>

        <div className="px-5 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <button
              type="button"
              onClick={onExit}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white/10 hover:bg-white/15 text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Missions</span>
            </button>

            <div className="min-w-0">
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[#5EEAD4]">
                <span>{attempt.mode === 'practice' ? 'Practice Run' : 'Official Mission'}</span>
                <span className="text-slate-500">·</span>
                <span className="text-slate-300 tabular-nums">
                  Stage {currentStageIndex + 1}/{Math.max(1, playableScenes.length)}
                </span>
              </div>
              <h1 className="text-base sm:text-lg font-bold text-white truncate">
                {attempt.mission.title}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-4 sm:gap-5 shrink-0">
            {floatPop && (
              <span
                className={`hidden sm:inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold animate-bounce ${
                  floatPop.tone === 'good'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/40'
                    : floatPop.tone === 'warn'
                    ? 'bg-amber-500/20 text-amber-200 border border-amber-400/40'
                    : 'bg-rose-500/20 text-rose-200 border border-rose-400/40'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                {floatPop.text}
              </span>
            )}

            <button
              type="button"
              onClick={handleToggleMute}
              title={muted ? 'Unmute game sound effects' : 'Mute game sound effects'}
              className="p-2 rounded-lg bg-white/5 hover:bg-white/15 text-slate-300 transition-colors cursor-pointer"
            >
              {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4 text-[#14B8A6]" />}
            </button>

            {remainingSeconds !== null && (
              <div className="text-right pr-4 border-r border-slate-700/80">
                <div
                  className={`inline-flex items-center justify-end gap-1 text-[10px] uppercase tracking-wider font-semibold ${
                    autoGrading || remainingSeconds <= 30
                      ? 'text-rose-400 animate-pulse'
                      : remainingSeconds <= 60
                      ? 'text-[#E8A33D]'
                      : 'text-slate-400'
                  }`}
                >
                  <Clock className="w-3 h-3 shrink-0" />
                  <span>{autoGrading ? 'Grading' : 'Timer'}</span>
                </div>
                <div
                  aria-live="polite"
                  className={`text-lg font-bold font-mono tabular-nums ${
                    autoGrading || remainingSeconds <= 30
                      ? 'text-rose-400'
                      : remainingSeconds <= 60
                      ? 'text-[#E8A33D]'
                      : 'text-white'
                  }`}
                >
                  {formatCountdown(remainingSeconds)}
                </div>
              </div>
            )}

            <div className="text-right">
              <div className="text-[10px] uppercase tracking-wider font-semibold text-slate-400">
                Score
              </div>
              <div className="text-lg font-bold font-mono tabular-nums text-[#E8A33D]">
                {Math.round(attempt.normalized_score)}%
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Playfield: Split-Pane for Evidence Desk, or Centered Full-Stage for Interactive Game Modes */}
      <div className={isSplitLayout ? 'grid grid-cols-1 lg:grid-cols-12 gap-6 items-start' : 'max-w-4xl mx-auto space-y-5'}>
        {isSplitLayout && (
          <section className="lg:col-span-7 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Forensic Evidence Desk
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {inspectInteraction && !inspectSubmitted
                    ? 'Tap red-flag zones directly on the artifact or select them in the checklist.'
                    : 'Inspect the scenario artifact carefully before deciding.'}
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {inspectInteraction && (
                  <button
                    type="button"
                    onClick={() => setShowGuides((v) => !v)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {showGuides ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                    <span>{showGuides ? 'Guides on' : 'Guides off'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setZoomed((z) => !z)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {zoomed ? <ZoomOut className="w-3.5 h-3.5" /> : <ZoomIn className="w-3.5 h-3.5" />}
                  <span>{zoomed ? 'Fit' : 'Zoom'}</span>
                </button>
              </div>
            </div>

            <div className="p-5 sm:p-6 bg-slate-100/70 dark:bg-slate-950/70 overflow-auto">
              {assetUrl && !assetFailed ? (
                <div
                  className={`relative mx-auto transition-transform duration-200 origin-top-left ${
                    zoomed ? 'w-[125%]' : 'w-full'
                  }`}
                >
                  <img
                    src={assetUrl}
                    alt={`Scenario evidence for ${activeScene.title}`}
                    referrerPolicy="no-referrer"
                    onError={() => setAssetFailed(true)}
                    className="w-full h-auto block rounded-xl border border-slate-200 dark:border-slate-800 bg-white shadow-xs select-none"
                  />

                  {inspectInteraction &&
                    (inspectInteraction.hotspots || []).map((spot, idx) => {
                      if (!spot.region) return null;
                      const isSelected = activeInspectSelection.includes(spot.id);
                      const isHovered = hoveredHotspot === spot.id;
                      const visible = showGuides || isSelected || isHovered;

                      return (
                        <button
                          key={spot.id}
                          type="button"
                          disabled={inspectSubmitted || timerExpiredOrLocked}
                          aria-pressed={isSelected}
                          aria-label={spot.label}
                          title={spot.label}
                          onMouseEnter={() => setHoveredHotspot(spot.id)}
                          onMouseLeave={() => setHoveredHotspot(null)}
                          onClick={() => toggleHotspot(inspectInteraction.id, spot.id)}
                          style={{
                            left: `${spot.region.x}%`,
                            top: `${spot.region.y}%`,
                            width: `${spot.region.width}%`,
                            height: `${spot.region.height}%`,
                          }}
                          className={`absolute rounded-lg transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                            isSelected
                              ? 'border-2 border-emerald-500 bg-emerald-500/20 shadow-sm'
                              : isHovered
                              ? 'border-2 border-teal-400 bg-teal-400/15'
                              : visible
                              ? 'border-2 border-dashed border-amber-400/70 bg-amber-400/5 hover:bg-amber-400/15'
                              : 'border border-transparent bg-transparent'
                          } ${inspectSubmitted ? 'cursor-default' : ''}`}
                        >
                          <span
                            className={`absolute -top-2.5 -left-2.5 w-6 h-6 rounded-full text-[11px] font-mono font-bold flex items-center justify-center shadow-xs transition-opacity ${
                              isSelected
                                ? 'bg-emerald-600 text-white opacity-100'
                                : visible
                                ? 'bg-[#0B1220] text-[#E8A33D] border border-[#E8A33D]/60 opacity-95'
                                : 'opacity-0'
                            }`}
                          >
                            {isSelected ? <Check className="w-3.5 h-3.5" /> : idx + 1}
                          </span>
                        </button>
                      );
                    })}
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-10 text-center space-y-2">
                  <FileWarning className="w-7 h-7 text-slate-400 mx-auto" />
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                    {activeScene?.title}
                  </p>
                </div>
              )}
            </div>
          </section>
        )}

        {/* INTERACTIVE DECISION DECK */}
        <section className={isSplitLayout ? 'lg:col-span-5 space-y-5' : 'space-y-5'}>
          {/* Scene Briefing */}
          <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider bq-accent-text">
              {activeScene?.type || 'Mission'} Briefing
            </p>
            <h2 className="text-xl font-bold text-slate-900 dark:text-slate-50">
              {activeScene?.title}
            </h2>
            {activeScene?.body && (
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {activeScene.body}
              </p>
            )}
          </div>

          {submitError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-900 text-sm text-rose-700 dark:text-rose-300"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{submitError}</span>
            </div>
          )}

          {interactions.map((inter, index) => {
            const submitted = attempt.submissions[inter.id];
            const isBusy = submittingId === inter.id;

            return (
              <div
                key={inter.id}
                className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 sm:p-6 space-y-4"
              >
                <div className="space-y-1">
                  <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    Task {index + 1} of {interactions.length}
                  </p>
                  <h3 className="text-base font-bold text-slate-900 dark:text-slate-50">
                    {inter.prompt}
                  </h3>
                </div>

                {/* MODE 1 & 2: INSPECT / HOTSPOT */}
                {(inter.type === 'inspect' || inter.type === 'hotspot') && (
                  <div className="space-y-3">
                    <div className="space-y-2">
                      {(inter.hotspots || []).map((spot, spotIdx) => {
                        const checked = submitted
                          ? ((submitted.response?.hotspot_ids as string[]) ||
                              (submitted.response?.evidence_ids as string[]) ||
                              []
                            ).includes(spot.id)
                          : (selectedHotspots[inter.id] || []).includes(spot.id);
                        const hovered = hoveredHotspot === spot.id;

                        return (
                          <button
                            key={spot.id}
                            type="button"
                            disabled={Boolean(submitted) || timerExpiredOrLocked}
                            onMouseEnter={() => setHoveredHotspot(spot.id)}
                            onMouseLeave={() => setHoveredHotspot(null)}
                            onClick={() => toggleHotspot(inter.id, spot.id)}
                            className={`w-full text-left px-4 py-3 rounded-xl border text-sm transition-colors flex items-center gap-3 cursor-pointer disabled:cursor-default ${
                              checked
                                ? 'bq-accent-surface font-semibold'
                                : hovered
                                ? 'border-teal-400 bg-teal-50/60 dark:bg-teal-950/30 text-slate-900 dark:text-slate-100'
                                : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                            }`}
                          >
                            <span
                              className={`w-6 h-6 rounded-full text-xs font-mono font-bold flex items-center justify-center shrink-0 ${
                                checked
                                  ? 'bq-accent-bg text-white'
                                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                              }`}
                            >
                              {checked ? <Check className="w-3.5 h-3.5" /> : spotIdx + 1}
                            </span>
                            <span className="leading-snug">{spot.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    {!submitted && (
                      <button
                        type="button"
                        disabled={isBusy || timerExpiredOrLocked}
                        onClick={() => handleSubmitInteraction(inter)}
                        className="w-full py-2.5 px-4 rounded-xl text-sm font-semibold bq-btn-primary disabled:opacity-50 cursor-pointer"
                      >
                        {autoGrading ? 'Grading…' : isBusy ? 'Checking findings…' : 'Confirm Findings'}
                      </button>
                    )}
                  </div>
                )}

                {/* MODE 3: SINGLE CHOICE */}
                {inter.type === 'single_choice' && (
                  <div className="space-y-3">
                    <div className="space-y-2" role="radiogroup" aria-label={inter.prompt}>
                      {(inter.options || []).map((opt) => {
                        const chosen = submitted
                          ? submitted.response?.option_id === opt.id
                          : selectedOptions[inter.id] === opt.id;

                        return (
                          <button
                            key={opt.id}
                            type="button"
                            role="radio"
                            aria-checked={chosen}
                            disabled={Boolean(submitted) || timerExpiredOrLocked}
                            onClick={() => {
                              playClick();
                              setSelectedOptions((prev) => ({ ...prev, [inter.id]: opt.id }));
                            }}
                            className={`w-full text-left px-4 py-3.5 rounded-xl border text-sm transition-colors flex items-start gap-3 cursor-pointer disabled:cursor-default ${
                              chosen
                                ? 'bq-accent-surface font-semibold'
                                : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                            }`}
                          >
                            <span
                              className={`mt-0.5 w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 ${
                                chosen ? 'border-current' : 'border-slate-300 dark:border-slate-600'
                              }`}
                            >
                              {chosen && <span className="w-2 h-2 rounded-full bg-current" />}
                            </span>
                            <span className="leading-snug">{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    {!submitted && (
                      <button
                        type="button"
                        disabled={isBusy || timerExpiredOrLocked}
                        onClick={() => handleSubmitInteraction(inter)}
                        className="w-full py-2.5 px-4 rounded-xl text-sm font-semibold bq-btn-primary disabled:opacity-50 cursor-pointer"
                      >
                        {autoGrading ? 'Grading…' : isBusy ? 'Evaluating…' : 'Submit Decision'}
                      </button>
                    )}
                  </div>
                )}

                {/* MODE 4: DRAG AND DROP */}
                {inter.type === 'drag_and_drop' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {(inter.zones || []).map((zone) => {
                        const map = submitted
                          ? ((submitted.response?.item_zone_map as Record<string, string>) || {})
                          : dndMaps[inter.id] || {};
                        const placedItems = (inter.items || []).filter(
                          (item) => map[item.id] === zone.id
                        );
                        const isOver = dragOverZone === `${inter.id}:${zone.id}`;

                        return (
                          <div
                            key={zone.id}
                            onDragOver={(e) => {
                              if (submitted) return;
                              e.preventDefault();
                              setDragOverZone(`${inter.id}:${zone.id}`);
                            }}
                            onDragLeave={() => setDragOverZone(null)}
                            onDrop={(e) => {
                              e.preventDefault();
                              setDragOverZone(null);
                              if (!submitted && draggingItem && draggingItem.interactionId === inter.id) {
                                assignDndItem(inter.id, draggingItem.itemId, zone.id);
                                setDraggingItem(null);
                              }
                            }}
                            className={`rounded-xl border-2 border-dashed p-3.5 min-h-[108px] space-y-2 transition-colors ${
                              isOver
                                ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-950/30'
                                : 'border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-950/40'
                            }`}
                          >
                            <div className="text-xs font-bold text-slate-700 dark:text-slate-300">
                              {zone.label}
                            </div>
                            {placedItems.length === 0 ? (
                              <p className="text-xs text-slate-400">Drop items here or tap a lane below</p>
                            ) : (
                              <div className="space-y-1.5">
                                {placedItems.map((it) => (
                                  <div
                                    key={it.id}
                                    className="text-xs p-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200"
                                  >
                                    {it.label}
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    <div className="space-y-2.5">
                      {(inter.items || []).map((item) => {
                        const map = submitted
                          ? ((submitted.response?.item_zone_map as Record<string, string>) || {})
                          : dndMaps[inter.id] || {};
                        const currentZone = map[item.id];

                        return (
                          <div
                            key={item.id}
                            draggable={!submitted}
                            onDragStart={() =>
                              setDraggingItem({ interactionId: inter.id, itemId: item.id })
                            }
                            onDragEnd={() => {
                              setDraggingItem(null);
                              setDragOverZone(null);
                            }}
                            className={`rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/40 dark:bg-slate-950/40 p-3.5 space-y-2.5 ${
                              !submitted ? 'cursor-grab active:cursor-grabbing' : ''
                            }`}
                          >
                            <div className="flex items-start gap-2">
                              {!submitted && (
                                <GripVertical className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                              )}
                              <p className="text-sm text-slate-800 dark:text-slate-100 leading-snug">
                                {item.label}
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 pl-6">
                              {(inter.zones || []).map((z) => {
                                const active = currentZone === z.id;
                                return (
                                  <button
                                    key={z.id}
                                    type="button"
                                    disabled={Boolean(submitted) || timerExpiredOrLocked}
                                    onClick={() => assignDndItem(inter.id, item.id, z.id)}
                                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-default ${
                                      active
                                        ? 'bq-accent-surface'
                                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                                    }`}
                                  >
                                    {z.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {!submitted && (
                      <button
                        type="button"
                        disabled={isBusy || timerExpiredOrLocked}
                        onClick={() => handleSubmitInteraction(inter)}
                        className="w-full py-2.5 px-4 rounded-xl text-sm font-semibold bq-btn-primary disabled:opacity-50 cursor-pointer"
                      >
                        {autoGrading ? 'Grading…' : isBusy ? 'Checking…' : 'Submit Classifications'}
                      </button>
                    )}
                  </div>
                )}

                {/* MODE 5: LIVE CHAT / WHATSAPP / TEAMS CONFRONTATION */}
                {inter.type === 'chat_confrontation' && (() => {
                  const turns = inter.turns || [];
                  const chosenMap = submitted
                    ? ((submitted.response?.turn_choices as Record<string, string>) || {})
                    : chatChoices[inter.id] || {};
                  const isVoice = inter.channel === 'voice_transcript';
                  const isTeams = inter.channel === 'teams';
                  const headerBg = isTeams
                    ? 'bg-[#2B2D6E]'
                    : isVoice
                    ? 'bg-[#0B1220]'
                    : 'bg-[#075E54]';
                  const answeredCount = turns.filter((t) => Boolean(chosenMap[t.id])).length;

                  return (
                    <div className="space-y-4">
                      <div className="rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 shadow-sm">
                        {/* Simulated Messaging App Header */}
                        <div className={`${headerBg} text-white px-4 py-3 flex items-center justify-between gap-3`}>
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-10 h-10 rounded-full bg-white/15 border border-white/25 flex items-center justify-center text-sm font-bold shrink-0">
                              {isVoice ? <PhoneCall className="w-4 h-4 text-[#E8A33D]" /> : (inter.avatar_initials || 'EX')}
                            </div>
                            <div className="min-w-0">
                              <div className="text-sm font-bold truncate">
                                {inter.sender_name || 'External Contact'}
                              </div>
                              <div className="text-[11px] text-white/80 truncate">
                                {inter.sender_handle || 'Unverified external sender'}
                              </div>
                            </div>
                          </div>
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wide bg-amber-400/20 text-amber-200 border border-amber-300/40 shrink-0">
                            <MessageSquareWarning className="w-3 h-3" />
                            {isVoice ? 'Live Call' : isTeams ? 'External Chat' : 'WhatsApp'}
                          </span>
                        </div>

                        {/* Chat Thread */}
                        <div className="p-4 sm:p-5 bg-slate-100/80 dark:bg-slate-950/70 space-y-5">
                          {turns.map((turn, tIdx) => {
                            const prevAnswered = tIdx === 0 || Boolean(chosenMap[turns[tIdx - 1].id]);
                            if (!prevAnswered && !submitted) return null;
                            const chosenReplyId = chosenMap[turn.id];
                            const chosenReply = (turn.replies || []).find((r) => r.id === chosenReplyId);

                            return (
                              <div key={turn.id} className="space-y-3">
                                {/* Incoming Attacker Bubble */}
                                <div className="flex justify-start">
                                  <div className="max-w-[88%] rounded-2xl rounded-tl-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-4 py-3 shadow-xs">
                                    <div className="flex items-center justify-between gap-3 mb-1">
                                      <span className="text-[11px] font-bold text-[#0E6B73] dark:text-[#14B8A6]">
                                        {inter.sender_name || 'Sender'}
                                      </span>
                                      {turn.timestamp && (
                                        <span className="text-[10px] font-mono text-slate-400">
                                          {turn.timestamp}
                                        </span>
                                      )}
                                    </div>
                                    <p className="text-sm text-slate-800 dark:text-slate-100 leading-relaxed">
                                      {turn.incoming_message}
                                    </p>
                                  </div>
                                </div>

                                {/* Reply Choices OR Chosen Outgoing Bubble */}
                                {!submitted && (
                                  <div className="pl-4 sm:pl-10 space-y-2">
                                    <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                                      Choose your reply (Turn {tIdx + 1} of {turns.length}):
                                    </div>
                                    {(turn.replies || []).map((rep) => {
                                      const isPicked = chosenReplyId === rep.id;
                                      return (
                                        <button
                                          key={rep.id}
                                          type="button"
                                          disabled={timerExpiredOrLocked}
                                          onClick={() => chooseChatReply(inter.id, turn.id, rep.id)}
                                          className={`w-full text-left px-3.5 py-2.5 rounded-xl border text-xs sm:text-sm transition-all cursor-pointer ${
                                            isPicked
                                              ? 'bg-[#0E6B73] text-white border-[#0E6B73] font-medium shadow-xs'
                                              : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-[#14B8A6]'
                                          }`}
                                        >
                                          {rep.label}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}

                                {submitted && chosenReply && (
                                  <div className="flex justify-end">
                                    <div className="max-w-[85%] rounded-2xl rounded-tr-sm bg-[#0E6B73] text-white px-4 py-2.5 text-sm">
                                      {chosenReply.label}
                                    </div>
                                  </div>
                                )}

                                {/* Real-time Attacker Reaction Bubble */}
                                {chosenReply?.attacker_pushback && (
                                  <div className="flex justify-start">
                                    <div className="max-w-[85%] rounded-2xl rounded-tl-sm bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 px-3.5 py-2 text-xs text-amber-950 dark:text-amber-200 italic">
                                      {chosenReply.attacker_pushback}
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {!submitted && (
                        <button
                          type="button"
                          disabled={isBusy || timerExpiredOrLocked || answeredCount < turns.length}
                          onClick={() => handleSubmitInteraction(inter)}
                          className="w-full py-3 px-4 rounded-xl text-sm font-semibold bq-btn-primary disabled:opacity-50 cursor-pointer"
                        >
                          {autoGrading
                            ? 'Grading…'
                            : isBusy
                            ? 'Evaluating conversation…'
                            : answeredCount < turns.length
                            ? `Respond to all ${turns.length} turns (${answeredCount}/${turns.length})`
                            : 'Complete & Score Confrontation'}
                        </button>
                      )}
                    </div>
                  );
                })()}

                {/* MODE 6: RAPID-FIRE INBOX DEFENDER ("TRIAGE BLITZ") */}
                {inter.type === 'triage_blitz' && (() => {
                  const cards = inter.cards || [];
                  const verdicts = inter.verdicts || [];
                  const chosenMap = submitted
                    ? ((submitted.response?.verdicts as Record<string, string>) || {})
                    : blitzVerdicts[inter.id] || {};
                  const activeIdx = Math.min(cards.length - 1, blitzIndex[inter.id] ?? 0);
                  const activeCard = cards[activeIdx];
                  const triagedCount = cards.filter((c) => Boolean(chosenMap[c.id])).length;

                  const toneBtn = (tone?: string, active?: boolean) => {
                    if (tone === 'safe') {
                      return active
                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                        : 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-950/60';
                    }
                    if (tone === 'warn') {
                      return active
                        ? 'bg-amber-600 text-white border-amber-600 shadow-sm'
                        : 'border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-950/60';
                    }
                    return active
                      ? 'bg-rose-600 text-white border-rose-600 shadow-sm'
                      : 'border-rose-200 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-950/60';
                  };

                  return (
                    <div className="space-y-4">
                      {/* Quick Progress Pill Strip */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#0E6B73] dark:text-[#14B8A6]">
                          <Zap className="w-4 h-4 text-[#E8A33D]" />
                          <span>
                            Blitz Progress: {triagedCount} / {cards.length} triaged
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {cards.map((c, idx) => {
                            const hasVal = Boolean(chosenMap[c.id]);
                            const isCurrent = idx === activeIdx;
                            return (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() => setBlitzIndex((prev) => ({ ...prev, [inter.id]: idx }))}
                                className={`w-7 h-7 rounded-lg text-xs font-mono font-bold transition-all cursor-pointer ${
                                  isCurrent
                                    ? 'bg-[#0B1220] text-[#E8A33D] ring-2 ring-[#E8A33D]'
                                    : hasVal
                                    ? 'bg-teal-100 dark:bg-teal-900/50 text-teal-800 dark:text-teal-200'
                                    : 'bg-slate-100 dark:bg-slate-800 text-slate-500'
                                }`}
                              >
                                {idx + 1}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Focused Active Alert Card */}
                      {activeCard && (
                        <div className="rounded-2xl border-2 border-slate-200 dark:border-slate-700 bg-gradient-to-b from-slate-50 to-white dark:from-slate-900 dark:to-slate-950 p-5 space-y-4 shadow-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center px-2.5 py-1 rounded-full text-[11px] font-bold uppercase tracking-wide bg-[#0B1220] text-[#5EEAD4]">
                              {activeCard.channel}
                            </span>
                            <span className="text-xs font-mono text-slate-500">
                              Alert {activeIdx + 1} of {cards.length}
                              {activeCard.timestamp ? ` · ${activeCard.timestamp}` : ''}
                            </span>
                          </div>

                          <div className="space-y-1.5">
                            <div className="text-xs text-slate-500 dark:text-slate-400">
                              From:{' '}
                              <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                                {activeCard.sender}
                              </span>
                            </div>
                            <h4 className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-50">
                              {activeCard.subject}
                            </h4>
                            <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed bg-white dark:bg-slate-900/80 border border-slate-200/80 dark:border-slate-800 rounded-xl p-3.5">
                              {activeCard.snippet}
                            </p>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1">
                            {verdicts.map((v) => {
                              const picked = chosenMap[activeCard.id] === v.id;
                              return (
                                <button
                                  key={v.id}
                                  type="button"
                                  disabled={Boolean(submitted) || timerExpiredOrLocked}
                                  onClick={() =>
                                    chooseBlitzVerdict(inter.id, activeCard.id, v.id, cards.length)
                                  }
                                  className={`px-3.5 py-3 rounded-xl border text-xs sm:text-sm font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-default ${toneBtn(
                                    v.tone,
                                    picked
                                  )}`}
                                >
                                  {v.tone === 'safe' ? (
                                    <ShieldCheck className="w-4 h-4 shrink-0" />
                                  ) : v.tone === 'danger' ? (
                                    <ShieldAlert className="w-4 h-4 shrink-0" />
                                  ) : (
                                    <AlertTriangle className="w-4 h-4 shrink-0" />
                                  )}
                                  <span>{v.label}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {/* Compact Summary of All 5 Cards */}
                      <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
                        {cards.map((c, idx) => {
                          const vObj = verdicts.find((v) => v.id === chosenMap[c.id]);
                          return (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => setBlitzIndex((prev) => ({ ...prev, [inter.id]: idx }))}
                              className={`text-left p-2 rounded-xl border text-[11px] transition-colors cursor-pointer ${
                                idx === activeIdx
                                  ? 'border-[#0E6B73] bg-teal-50/50 dark:bg-teal-950/30'
                                  : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                              }`}
                            >
                              <div className="font-bold text-slate-700 dark:text-slate-200 truncate">
                                #{idx + 1} {c.channel}
                              </div>
                              <div className="text-slate-500 truncate mt-0.5">
                                {vObj ? vObj.label : 'Pending…'}
                              </div>
                            </button>
                          );
                        })}
                      </div>

                      {!submitted && (
                        <button
                          type="button"
                          disabled={isBusy || timerExpiredOrLocked || triagedCount < cards.length}
                          onClick={() => handleSubmitInteraction(inter)}
                          className="w-full py-3 px-4 rounded-xl text-sm font-semibold bq-btn-primary disabled:opacity-50 cursor-pointer"
                        >
                          {autoGrading
                            ? 'Grading…'
                            : isBusy
                            ? 'Scoring blitz…'
                            : triagedCount < cards.length
                            ? `Triage all ${cards.length} alerts (${triagedCount}/${cards.length})`
                            : 'Submit All Blitz Verdicts'}
                        </button>
                      )}
                    </div>
                  );
                })()}

                {/* MODE 7: CRISIS RESPONSE SEQUENCER ("CONTAIN THE BREACH") */}
                {inter.type === 'sequence_order' && (() => {
                  const stepsById = new Map((inter.steps || []).map((s) => [s.id, s]));
                  const currentOrder = submitted
                    ? ((submitted.response?.ordered_step_ids as string[]) || [])
                    : seqOrders[inter.id] || (inter.steps || []).map((s) => s.id);

                  return (
                    <div className="space-y-4">
                      {inter.incident_badge && (
                        <div className="rounded-xl bg-rose-950/90 text-rose-100 border border-rose-700/60 px-4 py-2.5 flex items-center gap-2.5 text-xs font-bold tracking-wide">
                          <ListOrdered className="w-4 h-4 text-[#E8A33D] shrink-0" />
                          <span>{inter.incident_badge}</span>
                        </div>
                      )}

                      <div className="space-y-2.5">
                        {currentOrder.map((stepId, idx) => {
                          const step = stepsById.get(stepId);
                          if (!step) return null;
                          return (
                            <div
                              key={step.id}
                              draggable={!submitted}
                              onDragStart={() => setDraggingStep({ interactionId: inter.id, stepId: step.id })}
                              onDragOver={(e) => {
                                if (!submitted) e.preventDefault();
                              }}
                              onDrop={(e) => {
                                e.preventDefault();
                                if (!submitted && draggingStep && draggingStep.interactionId === inter.id) {
                                  const fromIdx = currentOrder.indexOf(draggingStep.stepId);
                                  if (fromIdx !== -1 && fromIdx !== idx) {
                                    moveSequenceStep(inter.id, fromIdx, idx);
                                  }
                                  setDraggingStep(null);
                                }
                              }}
                              className={`rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/50 p-3.5 flex items-start gap-3 transition-colors ${
                                !submitted ? 'cursor-grab active:cursor-grabbing hover:border-[#14B8A6]' : ''
                              }`}
                            >
                              <div className="flex items-center gap-2 shrink-0">
                                {!submitted && <GripVertical className="w-4 h-4 text-slate-400" />}
                                <span className="w-7 h-7 rounded-lg bg-[#0B1220] text-[#E8A33D] font-mono text-xs font-bold flex items-center justify-center">
                                  {idx + 1}
                                </span>
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="text-sm font-bold text-slate-900 dark:text-slate-100">
                                  {step.label}
                                </div>
                                {step.detail && (
                                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 leading-relaxed">
                                    {step.detail}
                                  </p>
                                )}
                              </div>
                              {!submitted && (
                                <div className="flex flex-col gap-1 shrink-0">
                                  <button
                                    type="button"
                                    aria-label="Move step up"
                                    disabled={idx === 0 || timerExpiredOrLocked}
                                    onClick={() => moveSequenceStep(inter.id, idx, idx - 1)}
                                    className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                                  >
                                    <ArrowUp className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label="Move step down"
                                    disabled={idx === currentOrder.length - 1 || timerExpiredOrLocked}
                                    onClick={() => moveSequenceStep(inter.id, idx, idx + 1)}
                                    className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                                  >
                                    <ArrowDown className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {!submitted && (
                        <button
                          type="button"
                          disabled={isBusy || timerExpiredOrLocked}
                          onClick={() => handleSubmitInteraction(inter)}
                          className="w-full py-3 px-4 rounded-xl text-sm font-semibold bq-btn-primary disabled:opacity-50 cursor-pointer"
                        >
                          {autoGrading ? 'Grading…' : isBusy ? 'Evaluating containment…' : 'Execute Containment Sequence'}
                        </button>
                      )}
                    </div>
                  );
                })()}

                {submitted && renderFeedback(submitted)}
              </div>
            );
          })}

          {allSceneInteractionsSubmitted && (
            <div className="rounded-2xl bg-[#0B1220] text-white border border-[#223250] p-5 flex items-center justify-between gap-4">
              <div className="text-sm text-slate-200">
                {attempt.status === 'completed'
                  ? 'Mission complete — open your rank & debrief.'
                  : 'Stage cleared. Continue to the next stage.'}
              </div>
              <button
                type="button"
                onClick={handleAdvance}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold bg-[#E8A33D] hover:bg-[#d8942f] text-[#0B1220] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>{attempt.status === 'completed' ? 'View Rank & Debrief' : 'Continue'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
