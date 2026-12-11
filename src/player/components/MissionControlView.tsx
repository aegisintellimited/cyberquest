import React, { useMemo, useState } from 'react';
import {
  Play,
  RotateCcw,
  CheckCircle2,
  ArrowRight,
  Clock,
  Lock,
  CalendarClock,
  ShieldAlert,
  Award,
  Trophy,
  Sun,
  Moon,
  Flame,
  Search,
  MessageSquareWarning,
  Zap,
  ListOrdered,
  Layers,
  Crosshair,
  Sparkles,
} from 'lucide-react';
import type {
  PlayerMeResponse,
  PublicMission,
  PresentationMode,
  LeaderboardEntry,
} from '../types';

interface MissionControlViewProps {
  me: PlayerMeResponse | null;
  missions: PublicMission[];
  leaderboardRank: LeaderboardEntry | null;
  presentation: PresentationMode;
  onChangePresentation: (mode: PresentationMode) => void;
  dark: boolean;
  onToggleDark: () => void;
  startingMissionId: string | null;
  onStartMission: (missionId: string, mode: 'official' | 'practice', campaignId?: string | null) => void;
  onOpenSignIn: () => void;
  onNavigateTab: (tab: 'progress' | 'leaderboard' | 'practice') => void;
}

const FREQUENCY_LABELS: Record<string, string> = {
  hourly: 'Hourly (1 per hour)',
  daily: 'Daily (1 per day)',
  weekly: 'Weekly (53-week annual track)',
  monthly: 'Monthly (1 per month)',
  quarterly: 'Quarterly (1 per quarter)',
  annually: 'Annually (1 per year)',
};

const MODE_META: Record<
  string,
  { label: string; short: string; badgeClass: string; icon: React.ComponentType<{ className?: string }> }
> = {
  chat_confrontation: {
    label: 'Live Chat',
    short: 'Live Chat',
    badgeClass: 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
    icon: MessageSquareWarning,
  },
  triage_blitz: {
    label: 'Inbox Blitz',
    short: 'Inbox Blitz',
    badgeClass: 'bg-amber-50 text-amber-900 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
    icon: Zap,
  },
  sequence_order: {
    label: 'Breach Sequencer',
    short: 'Sequencer',
    badgeClass: 'bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
    icon: ListOrdered,
  },
  drag_and_drop: {
    label: 'Signal Sort',
    short: 'Signal Sort',
    badgeClass: 'bg-sky-50 text-sky-800 border-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-800',
    icon: Layers,
  },
  hotspot: {
    label: 'Forensic Hunt',
    short: 'Forensic',
    badgeClass: 'bg-teal-50 text-teal-800 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800',
    icon: Crosshair,
  },
  inspect: {
    label: 'Forensic Hunt',
    short: 'Forensic',
    badgeClass: 'bg-teal-50 text-teal-800 border-teal-200 dark:bg-teal-950/50 dark:text-teal-300 dark:border-teal-800',
    icon: Crosshair,
  },
};

function getModeMeta(mode?: string) {
  return MODE_META[mode || 'hotspot'] || MODE_META.hotspot;
}

function formatDateInZone(iso: string | null, timeZone?: string, withTime = false) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: timeZone || undefined,
      month: 'short',
      day: 'numeric',
      ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
    }).format(d);
  } catch {
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
}

function isFutureScheduled(asgn?: { status?: string; scheduled_release_at?: string | null }) {
  if (!asgn || asgn.status !== 'scheduled' || !asgn.scheduled_release_at) return false;
  const ts = new Date(asgn.scheduled_release_at).getTime();
  return !Number.isNaN(ts) && ts > Date.now();
}

export function MissionControlView({
  me,
  missions,
  leaderboardRank,
  presentation,
  onChangePresentation,
  dark,
  onToggleDark,
  startingMissionId,
  onStartMission,
  onOpenSignIn,
  onNavigateTab,
}: MissionControlViewProps) {
  const [statusFilter, setStatusFilter] = useState<'all' | 'ready' | 'completed' | 'upcoming'>('all');
  const [modeFilter, setModeFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const authenticated = Boolean(me?.authenticated && me.participant);
  const participant = me?.participant;
  const progression = me?.progression;
  const attempts = me?.attempts || [];
  const assignments = me?.assignments || [];

  const officialByMission = useMemo(() => {
    const map = new Map<
      string,
      { status: string; normalized_score: number; attempt_id: string; timed_out?: boolean }
    >();
    for (const att of attempts) {
      if (att.mode === 'official' && !map.has(att.mission_id)) {
        map.set(att.mission_id, att);
      }
    }
    return map;
  }, [attempts]);

  const officialCompletedCount = Array.from(officialByMission.values()).filter(
    (a) => a.status === 'completed'
  ).length;
  const passStreakCount = Array.from(officialByMission.values()).filter(
    (a) => a.status === 'completed' && Number(a.normalized_score || 0) >= 70
  ).length;
  const badgesUnlockedCount = progression
    ? progression.badges.filter((b) => b.unlocked).length
    : 0;
  const totalBadges = progression ? progression.badges.length : 7;

  const activeAssignments = assignments.filter((a) => a.status !== 'completed');
  const readyAssignment =
    activeAssignments.find((a) => !isFutureScheduled(a)) || activeAssignments[0] || null;
  const heroMission = readyAssignment
    ? missions.find((m) => m.id === readyAssignment.mission_id) || null
    : missions.find((m) => officialByMission.get(m.id)?.status !== 'completed') || missions[0] || null;

  const greetingName =
    participant?.display_alias || participant?.full_name || participant?.external_id || null;

  const presentationHeadline =
    presentation === 'corporate'
      ? 'Security Awareness Briefings'
      : presentation === 'friendly'
      ? 'Everyday Security Scenarios'
      : 'Mission Control';

  const presentationSubtitle =
    presentation === 'corporate'
      ? 'Complete assigned interactive scenarios across all 53 weeks to build verified threat-detection readiness.'
      : presentation === 'friendly'
      ? 'Practice spotting WhatsApp scams, AI deepfakes, and inbox traps in short 3–4 minute exercises.'
      : 'Step into live chats, blitz incoming threats, and contain breaches to level up your security instincts.';

  const seasonPct = missions.length > 0 ? Math.round((officialCompletedCount / missions.length) * 100) : 0;

  const filteredMissions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return missions.filter((m) => {
      const official = officialByMission.get(m.id);
      const matching = assignments.filter((a) => a.mission_id === m.id);
      const lockedFuture = matching.length > 0 && matching.every((a) => isFutureScheduled(a));
      const isCompleted = official?.status === 'completed';

      if (statusFilter === 'completed' && !isCompleted) return false;
      if (statusFilter === 'upcoming' && !lockedFuture) return false;
      if (statusFilter === 'ready' && (isCompleted || lockedFuture)) return false;

      if (modeFilter !== 'all') {
        const pm = m.primary_mode || 'hotspot';
        if (modeFilter === 'forensic') {
          if (pm !== 'hotspot' && pm !== 'inspect' && pm !== 'single_choice') return false;
        } else if (pm !== modeFilter) {
          return false;
        }
      }

      if (q) {
        return (
          (m.title || '').toLowerCase().includes(q) ||
          (m.description || '').toLowerCase().includes(q) ||
          (m.category || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [missions, officialByMission, assignments, statusFilter, modeFilter, searchQuery]);

  return (
    <div className="space-y-8">
      {/* Header + Presentation Controls */}
      <section className="flex flex-col lg:flex-row lg:items-end justify-between gap-5 pb-6 border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-2xl space-y-2">
          <p className="text-xs font-semibold uppercase tracking-wider bq-accent-text">
            {me?.organisation?.name || 'CyberQuest by BaitCheck'}
            {greetingName ? ` · Welcome back, ${greetingName}` : ' · 53-Week Interactive Cyber Training'}
          </p>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-slate-50 [text-wrap:balance]">
            {presentationHeadline}
          </h1>
          <p className="text-sm sm:text-base text-slate-600 dark:text-slate-400 leading-relaxed">
            {presentationSubtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div
            className="inline-flex items-center p-1 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
            role="group"
            aria-label="Presentation style"
          >
            {(
              [
                ['game', 'Game'],
                ['friendly', 'Friendly'],
                ['corporate', 'Corporate'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => onChangePresentation(key)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  presentation === key
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onToggleDark}
            aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {dark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{dark ? 'Light' : 'Dark'}</span>
          </button>
        </div>
      </section>

      {/* Signed-Out Sign-In Callout OR Gamified Player HUD */}
      {!authenticated ? (
        <section className="rounded-2xl bg-[#0B1220] text-white border border-[#223250] border-t-4 border-t-[#E8A33D] p-8 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#5EEAD4]">
              <Sparkles className="w-3.5 h-3.5 text-[#E8A33D]" />
              53-Week Cyber Readiness Season
            </div>
            <h2 className="text-xl font-bold text-white">
              Sign in to unlock your assigned CyberQuest missions
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed">
              Use your work Google account or the private invite link from your organisation to access your weekly live chats, inbox blitzes, and breach containment missions.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenSignIn}
            className="px-6 py-3 rounded-xl text-sm font-bold bg-[#E8A33D] hover:bg-[#d8942f] text-[#0B1220] whitespace-nowrap shrink-0 cursor-pointer inline-flex items-center gap-2"
          >
            <span>Sign in to Play</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </section>
      ) : (
        <>
          {/* HERO: "Next Up" Spotlight Mission Card */}
          {heroMission && (() => {
            const official = officialByMission.get(heroMission.id);
            const lockedFuture = readyAssignment ? isFutureScheduled(readyAssignment) : false;
            const tz = readyAssignment?.campaign_timezone || me?.organisation?.timezone;
            const unlockLabel = lockedFuture
              ? formatDateInZone(readyAssignment?.scheduled_release_at || null, tz, true)
              : null;
            const dueLabel =
              readyAssignment?.due_at && !lockedFuture
                ? formatDateInZone(readyAssignment.due_at, tz, false)
                : null;
            const modeMeta = getModeMeta(heroMission.primary_mode);
            const ModeIcon = modeMeta.icon;
            const isStarting = startingMissionId === heroMission.id;
            const isCompleted = official?.status === 'completed';

            return (
              <section className="rounded-2xl bg-gradient-to-br from-[#0B1220] via-[#111D33] to-[#0D2E35] text-white border border-[#223554] border-t-4 border-t-[#E8A33D] p-6 sm:p-7 shadow-md">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                  <div className="space-y-3 max-w-2xl">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-bold bg-[#E8A33D]/20 text-[#E8A33D] border border-[#E8A33D]/40">
                        <Sparkles className="w-3.5 h-3.5" />
                        {isCompleted ? 'Season Highlight' : lockedFuture ? 'Next Scheduled Drop' : 'Next Mission Ready'}
                      </span>
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-semibold bg-white/10 text-[#5EEAD4]">
                        <ModeIcon className="w-3.5 h-3.5" />
                        {modeMeta.label}
                      </span>
                      {heroMission.category && (
                        <span className="px-2.5 py-1 rounded-full bg-white/10 text-slate-200 font-medium">
                          {heroMission.category}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 text-slate-300 font-mono">
                        <Clock className="w-3.5 h-3.5" />
                        {heroMission.estimated_minutes} min
                      </span>
                      {dueLabel && <span className="text-amber-200 font-medium">· Due {dueLabel}</span>}
                    </div>

                    <h2 className="text-2xl sm:text-3xl font-bold text-white tracking-tight">
                      {heroMission.title}
                    </h2>
                    <p className="text-sm text-slate-300 leading-relaxed">
                      {heroMission.description}
                    </p>
                  </div>

                  <div className="flex flex-col sm:flex-row lg:flex-col items-stretch sm:items-center lg:items-end gap-3 shrink-0">
                    {!lockedFuture && !isCompleted && (
                      <div className="text-xs font-mono font-bold text-[#5EEAD4] sm:text-right">
                        +50–100 Season XP · Official Rank
                      </div>
                    )}
                    {lockedFuture ? (
                      <button
                        type="button"
                        disabled
                        className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl text-sm font-bold bg-white/10 text-slate-300 cursor-not-allowed"
                      >
                        <Lock className="w-4 h-4" />
                        <span>Unlocks {unlockLabel || 'Next Period'}</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={isStarting}
                        onClick={() =>
                          onStartMission(
                            heroMission.id,
                            isCompleted ? 'practice' : 'official',
                            readyAssignment?.campaign_id || null
                          )
                        }
                        className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl text-sm font-bold bg-[#E8A33D] hover:bg-[#d8942f] text-[#0B1220] shadow-sm transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {isCompleted ? <RotateCcw className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                        <span>
                          {isStarting
                            ? 'Launching…'
                            : isCompleted
                            ? 'Replay in Practice'
                            : official?.status === 'active'
                            ? 'Resume Mission'
                            : 'Launch Mission'}
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              </section>
            );
          })()}

          {/* Gamified 4-Column Player Stats Strip */}
          <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <button
              type="button"
              onClick={() => onNavigateTab('progress')}
              className="text-left rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 hover:border-[#14B8A6] transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
                <span>Defender Rank</span>
                <span className="font-mono font-bold text-[#0E6B73] dark:text-[#14B8A6]">
                  Lv {progression?.level.level || 1}
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline justify-between gap-2">
                <span className="text-xl font-bold text-slate-900 dark:text-slate-50 truncate">
                  {progression?.level.name || 'Rookie'}
                </span>
                <span className="text-xs font-mono font-bold text-[#E8A33D] tabular-nums">
                  {progression?.level.total_xp || 0} XP
                </span>
              </div>
              <div className="mt-3 h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#0E6B73] to-[#14B8A6] transition-all duration-300"
                  style={{ width: `${progression?.level.progress_pct || 0}%` }}
                />
              </div>
              <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {progression?.level.nextXp
                  ? `${progression.level.xp_to_next} XP to next level`
                  : 'Max level reached'}
              </p>
            </button>

            <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
                <span>Season Journey</span>
                <Flame className="w-4 h-4 text-[#E8A33D]" />
              </div>
              <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {officialCompletedCount}{' '}
                <span className="text-sm font-normal text-slate-400">/ {missions.length}</span>
              </div>
              <div className="mt-3 h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#E8A33D] transition-all duration-300"
                  style={{ width: `${seasonPct}%` }}
                />
              </div>
              <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                {passStreakCount} passed (&ge;70%) · {seasonPct}% complete
              </p>
            </div>

            <button
              type="button"
              onClick={() => onNavigateTab('progress')}
              className="text-left rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 hover:border-[#14B8A6] transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
                <span>Trophy Shelf</span>
                <Award className="w-4 h-4 text-[#14B8A6]" />
              </div>
              <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {badgesUnlockedCount}{' '}
                <span className="text-sm font-normal text-slate-400">/ {totalBadges}</span>
              </div>
              <p className="mt-3 text-[11px] text-slate-500 dark:text-slate-400">
                Badges &amp; milestone XP bonuses
              </p>
            </button>

            <button
              type="button"
              onClick={() => onNavigateTab('leaderboard')}
              className="text-left rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 hover:border-[#14B8A6] transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between text-xs font-medium text-slate-500 dark:text-slate-400">
                <span>Bank Standing</span>
                <Trophy className="w-4 h-4 text-[#E8A33D]" />
              </div>
              <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-slate-900 dark:text-slate-50">
                {leaderboardRank ? `#${leaderboardRank.rank}` : '—'}
              </div>
              <p className="mt-3 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                {leaderboardRank?.avg_score !== null && leaderboardRank?.avg_score !== undefined
                  ? `Avg ${leaderboardRank.avg_score}% · Team Leaderboard`
                  : 'Complete a mission to rank'}
              </p>
            </button>
          </section>

          {/* Filterable 53-Week Season Track */}
          <section className="space-y-4">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
              <div>
                <h2 className="text-xl font-bold text-slate-900 dark:text-slate-50">
                  Your Campaign Mission Track
                </h2>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  {missions.length > 0
                    ? `${filteredMissions.length} of ${missions.length} assigned missions shown.`
                    : 'Missions from active organisation campaigns appear here.'}
                </p>
              </div>
              {me?.schedule_summary && (
                <div className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                  <CalendarClock className="w-4 h-4 text-[#14B8A6] shrink-0" />
                  <span>
                    <strong className="font-semibold text-slate-900 dark:text-slate-200">
                      {FREQUENCY_LABELS[me.schedule_summary.frequency] || me.schedule_summary.frequency}
                    </strong>{' '}
                    ({me.schedule_summary.timezone})
                  </span>
                </div>
              )}
            </div>

            {/* Clean Search + Status + Game-Mode Filter Toolbar */}
            {missions.length > 0 && (
              <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="relative flex-1 max-w-sm">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search missions or threat topics…"
                    className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-[#14B8A6]"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      ['all', 'All'],
                      ['ready', 'Ready'],
                      ['completed', 'Completed'],
                      ['upcoming', 'Upcoming'],
                    ] as const
                  ).map(([val, lbl]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setStatusFilter(val)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        statusFilter === val
                          ? 'bg-[#0B1220] text-white dark:bg-[#14B8A6] dark:text-[#0B1220]'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}

                  <select
                    aria-label="Filter by game mode"
                    value={modeFilter}
                    onChange={(e) => setModeFilter(e.target.value)}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200"
                  >
                    <option value="all">All Game Modes</option>
                    <option value="chat_confrontation">Live Chat Confrontation</option>
                    <option value="triage_blitz">Rapid-Fire Inbox Blitz</option>
                    <option value="sequence_order">Breach Sequencer</option>
                    <option value="drag_and_drop">Signal Sort</option>
                    <option value="forensic">Forensic Evidence Hunt</option>
                  </select>
                </div>
              </div>
            )}

            {missions.length === 0 ? (
              <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-10 text-center space-y-2">
                <ShieldAlert className="w-6 h-6 text-slate-400 mx-auto" />
                <p className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                  No campaign missions assigned yet
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
                  Once your administrator launches a CyberQuest campaign from BaitCheck, your weekly missions will appear here automatically.
                </p>
              </div>
            ) : filteredMissions.length === 0 ? (
              <div className="rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-8 text-center text-sm text-slate-500">
                No missions match the current filter.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredMissions.map((mission) => {
                  const official = officialByMission.get(mission.id);
                  const matchingAssignments = assignments.filter((a) => a.mission_id === mission.id);
                  const linkedAssignment =
                    matchingAssignments.find((a) => !isFutureScheduled(a)) || matchingAssignments[0];
                  const lockedFuture =
                    matchingAssignments.length > 0 &&
                    matchingAssignments.every((a) => isFutureScheduled(a));
                  const tz = linkedAssignment?.campaign_timezone || me?.organisation?.timezone;
                  const unlockLabel = lockedFuture
                    ? formatDateInZone(linkedAssignment?.scheduled_release_at || null, tz, true)
                    : null;
                  const isCompleted = official?.status === 'completed';
                  const isActive = official?.status === 'active';
                  const isStarting = startingMissionId === mission.id;
                  const modeMeta = getModeMeta(mission.primary_mode);
                  const ModeIcon = modeMeta.icon;

                  return (
                    <article
                      key={mission.id}
                      className={`rounded-2xl bg-white dark:bg-slate-900 border p-5 flex flex-col justify-between gap-4 transition-all ${
                        lockedFuture
                          ? 'border-slate-200/70 dark:border-slate-800/70 opacity-80'
                          : 'border-slate-200 dark:border-slate-800 hover:border-[#14B8A6]/70 hover:shadow-xs'
                      }`}
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold border ${modeMeta.badgeClass}`}
                            >
                              <ModeIcon className="w-3 h-3" />
                              {modeMeta.short}
                            </span>
                            {mission.category && (
                              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                                {mission.category}
                              </span>
                            )}
                            {mission.difficulty && (
                              <span className="text-[10px] uppercase tracking-wider font-semibold px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                {mission.difficulty}
                              </span>
                            )}
                          </div>

                          {isCompleted && (
                            <span className="inline-flex items-center gap-1 font-bold text-xs text-emerald-700 dark:text-emerald-400 font-mono tabular-nums">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {Math.round(official.normalized_score)}%
                            </span>
                          )}
                          {isActive && (
                            <span className="text-xs font-bold text-amber-600 dark:text-amber-400">
                              In progress
                            </span>
                          )}
                          {!isCompleted && !isActive && lockedFuture && (
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-500">
                              <Lock className="w-3 h-3" />
                              Scheduled
                            </span>
                          )}
                        </div>

                        <h3 className="text-base font-bold text-slate-900 dark:text-slate-50 leading-snug">
                          {mission.title}
                        </h3>

                        <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 leading-relaxed line-clamp-2">
                          {mission.description}
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
                        <span className="text-xs text-slate-500 dark:text-slate-400 inline-flex items-center gap-1.5 tabular-nums">
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                          {lockedFuture
                            ? `Unlocks ${unlockLabel || 'next period'}`
                            : `${mission.estimated_minutes} min · ${isCompleted ? 'Completed' : '+50 XP'}`}
                        </span>

                        {isCompleted ? (
                          <button
                            type="button"
                            disabled={isStarting}
                            onClick={() =>
                              onStartMission(
                                mission.id,
                                'practice',
                                linkedAssignment?.campaign_id || null
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>{isStarting ? 'Loading…' : 'Practice'}</span>
                          </button>
                        ) : lockedFuture ? (
                          <button
                            type="button"
                            disabled
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-400 bg-slate-50 dark:bg-slate-800/60 cursor-not-allowed"
                          >
                            <Lock className="w-3.5 h-3.5" />
                            <span>Locked</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={isStarting}
                            onClick={() =>
                              onStartMission(
                                mission.id,
                                'official',
                                linkedAssignment?.campaign_id || null
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-bold bq-btn-primary disabled:opacity-50 cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5" />
                            <span>
                              {isStarting ? 'Loading…' : isActive ? 'Resume' : 'Play'}
                            </span>
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
