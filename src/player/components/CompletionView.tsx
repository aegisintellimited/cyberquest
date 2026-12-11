import React, { useEffect } from 'react';
import { Award, CheckCircle2, RotateCcw, Trophy, ArrowLeft, Clock, Sparkles } from 'lucide-react';
import { playVictory } from '../sfx';
import type { AttemptDetail, BadgeUnlock, XpAward } from '../types';

interface CompletionViewProps {
  attempt: AttemptDetail;
  earnedXp: XpAward[];
  unlockedBadges: BadgeUnlock[];
  authenticated: boolean;
  onReturnMissions: () => void;
  onViewLeaderboard: () => void;
  onReplayPractice: (missionId: string) => void;
}

function getRankBadge(scorePct: number) {
  if (scorePct >= 95) {
    return {
      grade: 'S',
      title: 'Elite Sentinel',
      ring: '#E8A33D',
      pill: 'bg-[#E8A33D]/20 text-[#E8A33D] border-[#E8A33D]/50',
    };
  }
  if (scorePct >= 85) {
    return {
      grade: 'A',
      title: 'Sharp Defender',
      ring: '#14B8A6',
      pill: 'bg-teal-500/20 text-[#5EEAD4] border-teal-400/50',
    };
  }
  if (scorePct >= 70) {
    return {
      grade: 'B',
      title: 'Mission Passed',
      ring: '#38BDF8',
      pill: 'bg-sky-500/20 text-sky-300 border-sky-400/50',
    };
  }
  return {
    grade: 'C',
    title: 'Keep Training',
    ring: '#F59E0B',
    pill: 'bg-amber-500/20 text-amber-300 border-amber-400/50',
  };
}

export function CompletionView({
  attempt,
  earnedXp,
  unlockedBadges,
  authenticated,
  onReturnMissions,
  onViewLeaderboard,
  onReplayPractice,
}: CompletionViewProps) {
  const terminalScene = (attempt.mission.scenes || []).find((s) => s.type === 'terminal');
  const totalXpGained = earnedXp.reduce((sum, x) => sum + x.xp_delta, 0);
  const scorePct = Math.round(attempt.normalized_score);
  const timedOut = Boolean(attempt.timed_out);
  const rank = getRankBadge(scorePct);

  useEffect(() => {
    if (scorePct >= 70) {
      playVictory();
    }
  }, [scorePct]);

  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (Math.min(100, Math.max(0, scorePct)) / 100) * circumference;

  const scoreVerdict = timedOut
    ? 'Automatically graded when the mission timer reached 00:00'
    : scorePct >= 95
    ? 'Flawless security instincts — Rank S achieved!'
    : scorePct >= 85
    ? 'Strong threat radar — Rank A!'
    : scorePct >= 70
    ? 'Mission passed — review the takeaways below to sharpen further'
    : 'Good learning run — replay in Practice to earn Rank S';

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      {/* Dark-Navy Rank & Radial Gauge Hero */}
      <div className="rounded-2xl bg-gradient-to-br from-[#0B1220] via-[#111D33] to-[#0D2E35] text-white border border-[#223554] border-t-4 border-t-[#E8A33D] p-7 sm:p-8 space-y-6 shadow-md">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-6">
          <div className="space-y-2.5 max-w-lg">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${rank.pill}`}>
                <Sparkles className="w-3.5 h-3.5" />
                Rank {rank.grade} · {rank.title}
              </span>
              <span className="text-xs font-semibold text-slate-300">
                {attempt.mode === 'practice' ? 'Practice Run' : 'Official Mission'}
              </span>
            </div>

            <h1 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
              {timedOut ? 'Time Expired — Auto-Graded' : terminalScene?.title || 'Mission Complete'}
            </h1>
            <p className="text-sm text-slate-300 leading-relaxed">
              {timedOut
                ? `The mission countdown for "${attempt.mission.title}" reached 00:00 before all tasks were submitted.`
                : terminalScene?.body ||
                  `You completed "${attempt.mission.title}". Review your key takeaways below.`}
            </p>
            <p className="text-xs font-medium text-[#5EEAD4]">{scoreVerdict}</p>
          </div>

          {/* Animated Circular Score Gauge */}
          <div className="shrink-0 flex flex-col items-center">
            <div className="relative w-28 h-28 flex items-center justify-center">
              <svg className="w-28 h-28 -rotate-90" viewBox="0 0 100 100">
                <circle
                  cx="50"
                  cy="50"
                  r={radius}
                  fill="none"
                  stroke="rgba(255,255,255,0.12)"
                  strokeWidth="8"
                />
                <circle
                  cx="50"
                  cy="50"
                  r={radius}
                  fill="none"
                  stroke={rank.ring}
                  strokeWidth="8"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={dashOffset}
                  className="transition-all duration-700"
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-3xl font-extrabold font-mono leading-none text-white">
                  {rank.grade}
                </span>
                <span className="text-xs font-mono font-semibold text-slate-300 mt-1 tabular-nums">
                  {scorePct}%
                </span>
              </div>
            </div>
            <span className="text-[11px] font-mono text-slate-400 mt-1 tabular-nums">
              {Math.round(attempt.raw_score)} / {attempt.max_raw_score} pts
            </span>
          </div>
        </div>

        {/* XP & Badges Strip */}
        {(totalXpGained > 0 || unlockedBadges.length > 0) && (
          <div className="rounded-xl bg-white/10 border border-white/15 p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-2 text-sm font-bold text-[#E8A33D]">
                <Award className="w-4 h-4 shrink-0" />
                <span>Season Rewards Earned</span>
              </div>
              {totalXpGained > 0 && (
                <span className="px-2.5 py-0.5 rounded-full bg-[#E8A33D] text-[#0B1220] font-mono font-bold text-xs tabular-nums">
                  +{totalXpGained} XP
                </span>
              )}
            </div>

            {earnedXp.length > 0 && (
              <ul className="space-y-1 text-xs text-slate-200">
                {earnedXp.map((x) => (
                  <li key={x.event_key} className="flex items-center justify-between gap-3">
                    <span>{x.reason}</span>
                    <span className="font-mono font-semibold text-[#5EEAD4] tabular-nums">+{x.xp_delta} XP</span>
                  </li>
                ))}
              </ul>
            )}

            {unlockedBadges.length > 0 && (
              <div className="pt-2 border-t border-white/10 flex flex-wrap gap-2">
                {unlockedBadges.map((b) => (
                  <span
                    key={b.badge_id}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-500/20 text-emerald-200 border border-emerald-400/30"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {b.name}
                    {b.xp_awarded > 0 ? ` (+${b.xp_awarded} XP)` : ''}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Main Debrief Body Card */}
      <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-6 sm:p-8 space-y-6">
        {timedOut && (
          <div className="rounded-xl border border-amber-200 dark:border-amber-800/80 bg-amber-50 dark:bg-amber-950/30 p-4 flex items-start gap-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed">
            <Clock className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Your official grade is recorded. Use <strong className="font-semibold">Replay in Practice</strong> below to walk through all decisions without affecting official stats.
            </span>
          </div>
        )}

        {attempt.mission.learning_objectives && attempt.mission.learning_objectives.length > 0 && (
          <div className="space-y-3">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Key Defender Takeaways
            </h2>
            <ul className="space-y-2">
              {attempt.mission.learning_objectives.map((obj, idx) => (
                <li
                  key={idx}
                  className="flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-300"
                >
                  <CheckCircle2 className="w-4 h-4 bq-accent-text shrink-0 mt-0.5" />
                  <span>{obj}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {Object.keys(attempt.submissions).length > 0 && (
          <div className="space-y-3 pt-4 border-t border-slate-100 dark:border-slate-800">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Decision Breakdown
            </h2>
            <div className="space-y-2.5">
              {Object.values(attempt.submissions).map((sub) => (
                <div
                  key={sub.interaction_id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-1"
                >
                  <div className="flex items-center justify-between gap-3">
                    <span
                      className={`text-xs font-bold uppercase tracking-wide ${
                        sub.outcome === 'correct'
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : sub.outcome === 'partial'
                          ? 'text-amber-700 dark:text-amber-400'
                          : 'text-rose-700 dark:text-rose-400'
                      }`}
                    >
                      {sub.outcome === 'correct'
                        ? 'Direct Hit'
                        : sub.outcome === 'partial'
                        ? 'Partial Credit'
                        : 'Needs Review'}
                    </span>
                    <span className="text-xs font-mono font-semibold text-slate-500 tabular-nums">
                      {sub.score_awarded} / {sub.max_points} pts
                    </span>
                  </div>
                  <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                    {sub.feedback}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={onReturnMissions}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold bq-btn-primary cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Mission Control</span>
          </button>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => onReplayPractice(attempt.mission_id)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Replay in Practice</span>
            </button>
            {authenticated && (
              <button
                type="button"
                onClick={onViewLeaderboard}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                <Trophy className="w-4 h-4 text-[#E8A33D]" />
                <span>Team Leaderboard</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
