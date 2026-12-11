import React, { useEffect, useState } from 'react';
import {
  BarChart3,
  Download,
  FileJson,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';
import { apiDownloadFile, apiRequest } from '../api';

interface ScoreBand {
  key: string;
  label: string;
  count: number;
  pct: number;
}

interface MissionBenchmark {
  mission_id: string;
  title: string;
  difficulty: string;
  attempts: number;
  avg_score: number;
  pass_rate_pct: number;
}

interface DeptBenchmark {
  department: string;
  attempts: number;
  avg_score: number;
  pass_rate_pct: number;
}

interface WeeklyTrend {
  week: string;
  attempts: number;
  avg_score: number;
  pass_rate_pct: number;
}

interface EcosystemBenchmarks {
  generated_at: string;
  privacy_notice: string;
  summary: {
    organisations_total: number;
    organisations_participating: number;
    organisations_with_completions: number;
    active_participants: number;
    claimed_participants: number;
    claim_rate_pct: number;
    total_campaigns: number;
    catalog_missions_count: number;
    total_assignments: number;
    completed_assignments: number;
    completion_rate_pct: number;
    completed_attempts: number;
    average_score: number;
    median_score: number;
    p25_score: number;
    p75_score: number;
    p90_score: number;
    pass_rate_pct: number;
    avg_duration_seconds: number;
  };
  score_bands: ScoreBand[];
  organisation_quartiles: {
    k_anonymity_met: boolean;
    min_orgs_required: number;
    organisations_measured: number;
    top_quartile_avg_score: number | null;
    median_org_avg_score: number | null;
    bottom_quartile_avg_score: number | null;
    median_org_completion_rate_pct: number | null;
  };
  hardest_missions: MissionBenchmark[];
  strongest_missions: MissionBenchmark[];
  mission_benchmarks: MissionBenchmark[];
  department_benchmarks: DeptBenchmark[];
  weekly_trends: WeeklyTrend[];
}

const BAND_COLORS: Record<string, string> = {
  critical: 'bg-red-500',
  developing: 'bg-amber-500',
  proficient: 'bg-teal-600',
  resilient: 'bg-emerald-600',
};

export const BenchmarksView: React.FC = () => {
  const [data, setData] = useState<EcosystemBenchmarks | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  async function loadBenchmarks() {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<EcosystemBenchmarks>('/api/operator/ecosystem-benchmarks');
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load ecosystem benchmarks.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadBenchmarks();
  }, []);

  async function handleExportCsv() {
    setExporting(true);
    try {
      const dateStr = new Date().toISOString().slice(0, 10);
      await apiDownloadFile(
        '/api/operator/ecosystem-benchmarks/export.csv',
        `cyberquest-ecosystem-benchmarks-${dateStr}.csv`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV export failed.');
    } finally {
      setExporting(false);
    }
  }

  function handleExportJson() {
    if (!data) return;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cyberquest-ecosystem-benchmarks-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  if (loading) {
    return (
      <div className="py-16 text-center text-sm text-slate-500 dark:text-slate-400">
        Computing anonymized ecosystem benchmarks…
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 p-5 text-sm text-red-700 dark:text-red-300 flex items-center justify-between gap-4">
        <span>{error || 'Unable to load ecosystem benchmarks.'}</span>
        <button
          type="button"
          onClick={loadBenchmarks}
          className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-red-300 dark:border-red-800 text-xs font-medium"
        >
          Retry
        </button>
      </div>
    );
  }

  const s = data.summary;
  const q = data.organisation_quartiles;

  return (
    <div className="space-y-6">
      {/* Header & Privacy Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-[#0E6B73] dark:text-[#14B8A6]" />
            Anonymized Ecosystem Benchmarks
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Cross-organisation cybersecurity readiness figures safe for ecosystem &amp; industry reports.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadBenchmarks}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <FileJson className="w-3.5 h-3.5" />
            Export JSON
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0E6B73] hover:bg-[#08484E] text-white text-xs font-semibold transition-colors disabled:opacity-60"
          >
            <Download className="w-3.5 h-3.5" />
            {exporting ? 'Exporting…' : 'Export CSV Report'}
          </button>
        </div>
      </div>

      <div className="rounded-xl border border-teal-200 dark:border-teal-900/60 bg-teal-50/70 dark:bg-teal-950/30 px-4 py-3 flex items-start gap-3 text-xs text-teal-900 dark:text-teal-200">
        <Lock className="w-4 h-4 shrink-0 mt-0.5 text-[#0E6B73] dark:text-[#14B8A6]" />
        <div>
          <span className="font-semibold">Privacy-Preserving Telemetry: </span>
          {data.privacy_notice}
        </div>
      </div>

      {/* Top KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Organisations / Learners
          </div>
          <div className="mt-1 text-2xl font-bold text-slate-900 dark:text-slate-100">
            {s.organisations_participating} <span className="text-sm font-normal text-slate-500">orgs</span>
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {s.active_participants.toLocaleString()} active learners ({s.claim_rate_pct}% claimed)
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Ecosystem Avg Score
          </div>
          <div className="mt-1 text-2xl font-bold text-[#0E6B73] dark:text-[#14B8A6]">
            {s.average_score}%
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Median {s.median_score}% · P90 {s.p90_score}% ({s.completed_attempts} attempts)
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Pass Rate (&ge;70%)
          </div>
          <div className="mt-1 text-2xl font-bold text-emerald-700 dark:text-emerald-400">
            {s.pass_rate_pct}%
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Avg completion time {s.avg_duration_seconds ? `${Math.round(s.avg_duration_seconds / 60 * 10) / 10} min` : '—'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Assignment Completion
          </div>
          <div className="mt-1 text-2xl font-bold text-slate-900 dark:text-slate-100">
            {s.completion_rate_pct}%
          </div>
          <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {s.completed_assignments.toLocaleString()} / {s.total_assignments.toLocaleString()} · {s.catalog_missions_count} missions live
          </div>
        </div>
      </div>

      {/* Score Bands + Organisation Quartiles */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Score Distribution Across Ecosystem
          </h2>
          <div className="space-y-3">
            {data.score_bands.map((b) => (
              <div key={b.key} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-700 dark:text-slate-300 font-medium">{b.label}</span>
                  <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                    {b.pct}% ({b.count})
                  </span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${BAND_COLORS[b.key] || 'bg-teal-600'}`}
                    style={{ width: `${Math.min(100, b.pct)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Anonymized Organisation Quartiles (k-Anonymity &ge; {q.min_orgs_required} Orgs)
          </h2>
          {q.k_anonymity_met ? (
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-3">
                <div className="text-[11px] uppercase tracking-wide text-slate-500">Top Quartile Org Avg</div>
                <div className="text-xl font-bold text-emerald-700 dark:text-emerald-400 mt-1">
                  {q.top_quartile_avg_score}%
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-3">
                <div className="text-[11px] uppercase tracking-wide text-slate-500">Median Org Avg</div>
                <div className="text-xl font-bold text-[#0E6B73] dark:text-[#14B8A6] mt-1">
                  {q.median_org_avg_score}%
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-3">
                <div className="text-[11px] uppercase tracking-wide text-slate-500">Bottom Quartile Org Avg</div>
                <div className="text-xl font-bold text-amber-600 dark:text-amber-400 mt-1">
                  {q.bottom_quartile_avg_score}%
                </div>
              </div>
              <div className="rounded-lg bg-slate-50 dark:bg-slate-800/60 p-3">
                <div className="text-[11px] uppercase tracking-wide text-slate-500">Median Org Completion</div>
                <div className="text-xl font-bold text-slate-900 dark:text-slate-100 mt-1">
                  {q.median_org_completion_rate_pct !== null ? `${q.median_org_completion_rate_pct}%` : '—'}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-slate-300 dark:border-slate-700 p-4 text-xs text-slate-500 dark:text-slate-400">
              Currently <strong>{q.organisations_measured}</strong> organisation(s) have completed mission attempts.
              Quartile benchmarks automatically unlock once at least <strong>{q.min_orgs_required}</strong>{' '}
              organisations have completed attempts, ensuring no single organisation can be inferred.
            </div>
          )}
        </div>
      </div>

      {/* Hardest vs Strongest Missions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-red-600 dark:text-red-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Highest-Risk Threat Areas (Lowest Avg Score)
            </h2>
          </div>
          {data.hardest_missions.length === 0 ? (
            <p className="text-xs text-slate-500">No completed mission attempts yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {data.hardest_missions.map((m) => (
                <div key={m.mission_id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 dark:text-slate-100 truncate">{m.title}</div>
                    <div className="text-[11px] text-slate-500">{m.attempts} attempts · {m.difficulty}</div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <div className="font-bold text-red-600 dark:text-red-400">{m.avg_score}%</div>
                    <div className="text-[11px] text-slate-500">{m.pass_rate_pct}% pass</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Strongest Defences (Highest Avg Score)
            </h2>
          </div>
          {data.strongest_missions.length === 0 ? (
            <p className="text-xs text-slate-500">No completed mission attempts yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {data.strongest_missions.map((m) => (
                <div key={m.mission_id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-medium text-slate-900 dark:text-slate-100 truncate">{m.title}</div>
                    <div className="text-[11px] text-slate-500">{m.attempts} attempts · {m.difficulty}</div>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <div className="font-bold text-emerald-700 dark:text-emerald-400">{m.avg_score}%</div>
                    <div className="text-[11px] text-slate-500">{m.pass_rate_pct}% pass</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Weekly Ecosystem Trend & Cross-Org Department Rollup */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-[#0E6B73] dark:text-[#14B8A6]" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Weekly Ecosystem Trend (Last 12 ISO Weeks)
            </h2>
          </div>
          {data.weekly_trends.length === 0 ? (
            <p className="text-xs text-slate-500">Weekly trend bars will populate once staff complete missions.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-2 font-medium">Week</th>
                    <th className="py-2 font-medium text-right">Attempts</th>
                    <th className="py-2 font-medium text-right">Avg Score</th>
                    <th className="py-2 font-medium text-right">Pass Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.weekly_trends.map((w) => (
                    <tr key={w.week}>
                      <td className="py-2 font-mono text-slate-700 dark:text-slate-300">{w.week}</td>
                      <td className="py-2 text-right tabular-nums">{w.attempts}</td>
                      <td className="py-2 text-right font-semibold tabular-nums">{w.avg_score}%</td>
                      <td className="py-2 text-right tabular-nums text-emerald-700 dark:text-emerald-400">
                        {w.pass_rate_pct}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Cross-Organisation Functional Benchmarks
          </h2>
          {data.department_benchmarks.length === 0 ? (
            <p className="text-xs text-slate-500">
              Department benchmarks appear automatically once at least 2 organisations share a department name with 5+ completed attempts (privacy threshold).
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <th className="py-2 font-medium">Function / Department</th>
                    <th className="py-2 font-medium text-right">Attempts</th>
                    <th className="py-2 font-medium text-right">Avg Score</th>
                    <th className="py-2 font-medium text-right">Pass Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {data.department_benchmarks.map((d) => (
                    <tr key={d.department}>
                      <td className="py-2 font-medium text-slate-800 dark:text-slate-200">{d.department}</td>
                      <td className="py-2 text-right tabular-nums">{d.attempts}</td>
                      <td className="py-2 text-right font-semibold tabular-nums">{d.avg_score}%</td>
                      <td className="py-2 text-right tabular-nums">{d.pass_rate_pct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
