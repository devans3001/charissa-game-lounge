import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  BarChart3,
  TrendingUp,
  TrendingDown,
  Trophy,
  AlertTriangle,
  Gamepad2,
  Calendar,
  Search,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Layers,
  Lightbulb,
  CircleDollarSign,
  Minus,
} from 'lucide-react';
import { api } from '../lib/api.ts';
import { queryKeys } from '../lib/queryClient.ts';
import { formatNaira, formatLagosDate, getTodayLagosString } from '../lib/utils.ts';
import { GameCategory, MonthlySeriesPoint, AnalyticsGameDetail } from '../types/index.ts';
import { GameCardSkeleton, GameTableSkeleton, GameInlineLoader } from './game-ui/index.ts';

const FULL_MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function getCategoryLabel(cat: GameCategory): string {
  if (cat === 'PS_GAME') return 'PlayStation';
  if (cat === 'SNOOKER') return 'Snooker';
  if (cat === 'BOARD_GAME') return 'Board Games';
  return 'Coin Games';
}

function getCategoryDotClass(cat: GameCategory): string {
  if (cat === 'PS_GAME') return 'bg-indigo-400';
  if (cat === 'SNOOKER') return 'bg-emerald-400';
  if (cat === 'BOARD_GAME') return 'bg-purple-400';
  return 'bg-amber-400';
}

function formatCompactNaira(kobo: number): string {
  const naira = (kobo || 0) / 100;
  if (naira >= 1_000_000) return `₦${(naira / 1_000_000).toFixed(1)}M`;
  if (naira >= 1_000) return `₦${Math.round(naira / 1_000)}k`;
  return `₦${Math.round(naira)}`;
}

function renderDeltaText(diffKobo: number | null, diffPct: number | null) {
  if (diffKobo === null) {
    return <span className="text-slate-500 font-mono text-xs">— No prior baseline</span>;
  }
  if (diffKobo === 0) {
    return (
      <span className="inline-flex items-center gap-1 text-slate-400 font-mono text-xs tabular-nums">
        <Minus className="w-3.5 h-3.5" />
        ₦0.00 (0%)
      </span>
    );
  }
  const positive = diffKobo > 0;
  return (
    <span
      className={`inline-flex items-center gap-1 font-mono text-xs font-semibold tabular-nums ${
        positive ? 'text-emerald-400' : 'text-rose-400'
      }`}
    >
      {positive ? <TrendingUp className="w-3.5 h-3.5 shrink-0" /> : <TrendingDown className="w-3.5 h-3.5 shrink-0" />}
      {positive ? '+' : '-'}
      {formatNaira(Math.abs(diffKobo))}
      {diffPct !== null ? ` (${diffPct >= 0 ? '+' : ''}${diffPct}%)` : ''}
    </span>
  );
}

type SortField = 'revenue' | 'plays' | 'diff' | 'avg';

export function AnalyticsView() {
  const todayLagos = getTodayLagosString();
  const defaultYear = parseInt(todayLagos.slice(0, 4), 10) || new Date().getFullYear();
  const defaultMonth = parseInt(todayLagos.slice(5, 7), 10) || 1;

  const [selectedYear, setSelectedYear] = useState<number>(defaultYear);
  const [selectedMonth, setSelectedMonth] = useState<number | 'ALL'>(defaultMonth);
  const [chartMode, setChartMode] = useState<'total' | 'category'>('total');
  const [hoveredMonth, setHoveredMonth] = useState<number | null>(null);
  const [hoveredDay, setHoveredDay] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<GameCategory | 'ALL'>('ALL');
  const [sortBy, setSortBy] = useState<SortField>('revenue');

  const {
    data: analytics,
    isLoading,
    isFetching,
    error: queryError,
    refetch,
  } = useQuery({
    queryKey: queryKeys.monthlyAnalytics(selectedYear, selectedMonth),
    queryFn: async () => {
      const res = await api.dashboard.getMonthlyAnalytics({
        year: selectedYear,
        month: selectedMonth,
      });
      return res.analytics;
    },
  });

  const error = queryError ? (queryError as Error).message || 'Failed to load monthly analytics' : null;

  const yearOptions = useMemo(() => {
    const yrs = new Set<number>(analytics?.availableYears || []);
    for (let y = defaultYear; y >= defaultYear - 4; y--) yrs.add(y);
    yrs.add(selectedYear);
    return Array.from(yrs).sort((a, b) => b - a);
  }, [analytics?.availableYears, defaultYear, selectedYear]);

  const maxMonthlyRevenueKobo = useMemo(() => {
    if (!analytics?.monthlySeries.length) return 1;
    const maxVal = Math.max(...analytics.monthlySeries.map(m => m.revenueKobo));
    return maxVal > 0 ? maxVal : 1;
  }, [analytics]);

  const maxDailyRevenueKobo = useMemo(() => {
    if (!analytics?.dailyTrend.length) return 1;
    const maxVal = Math.max(...analytics.dailyTrend.map(d => d.revenueKobo));
    return maxVal > 0 ? maxVal : 1;
  }, [analytics]);

  const activeMonthInspect: MonthlySeriesPoint | null = useMemo(() => {
    if (!analytics) return null;
    const targetMonth =
      hoveredMonth ??
      (typeof selectedMonth === 'number'
        ? selectedMonth
        : analytics.bestMonth?.month ?? defaultMonth);
    return analytics.monthlySeries.find(m => m.month === targetMonth) || null;
  }, [analytics, hoveredMonth, selectedMonth, defaultMonth]);

  const filteredGames: AnalyticsGameDetail[] = useMemo(() => {
    if (!analytics) return [];
    const term = searchTerm.trim().toLowerCase();
    const list = analytics.gameDetails.filter(g => {
      if (categoryFilter !== 'ALL' && g.category !== categoryFilter) return false;
      if (term && !g.gameName.toLowerCase().includes(term)) return false;
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'plays') return b.playsCount - a.playsCount || b.revenueKobo - a.revenueKobo;
      if (sortBy === 'diff') return b.revenueDiffKobo - a.revenueDiffKobo;
      if (sortBy === 'avg') return b.avgRevenuePerPlayKobo - a.avgRevenuePerPlayKobo;
      return b.revenueKobo - a.revenueKobo || b.prevPeriodRevenueKobo - a.prevPeriodRevenueKobo;
    });
  }, [analytics, searchTerm, categoryFilter, sortBy]);

  const handleStepMonth = (dir: -1 | 1) => {
    if (selectedMonth === 'ALL') {
      setSelectedYear(y => y + dir);
      return;
    }
    const nextMonth = selectedMonth + dir;
    if (nextMonth < 1) {
      setSelectedYear(y => y - 1);
      setSelectedMonth(12);
    } else if (nextMonth > 12) {
      setSelectedYear(y => y + 1);
      setSelectedMonth(1);
    } else {
      setSelectedMonth(nextMonth);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Month/Year Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
            <BarChart3 className="w-5 h-5 text-indigo-400 shrink-0" />
            <span>Monthly & Game Performance Analytics</span>
          </h2>
          <p className="text-sm text-slate-400 mt-1">
            Compare revenue, game demand, and best vs lowest months across the year to guide pricing and promos.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto">
          <div className="flex items-center gap-1.5 bg-slate-900 border border-slate-800 rounded-xl p-1 flex-1 sm:flex-initial min-w-0">
            <button
              type="button"
              onClick={() => handleStepMonth(-1)}
              title="Previous period"
              className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer shrink-0"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <select
              aria-label="Select month"
              value={selectedMonth}
              onChange={e =>
                setSelectedMonth(e.target.value === 'ALL' ? 'ALL' : parseInt(e.target.value, 10))
              }
              className="bg-transparent text-xs font-semibold text-white px-2 py-1.5 focus:outline-none cursor-pointer min-w-0 flex-1 sm:flex-initial"
            >
              <option value="ALL" className="bg-slate-900 text-white">
                All Months (Full Year)
              </option>
              {FULL_MONTH_NAMES.map((name, idx) => (
                <option key={name} value={idx + 1} className="bg-slate-900 text-white">
                  {name}
                </option>
              ))}
            </select>

              <select
                aria-label="Select year"
                value={selectedYear}
                onChange={e => setSelectedYear(parseInt(e.target.value, 10))}
                className="bg-slate-950 border border-slate-800 rounded-lg text-xs font-mono font-semibold text-white px-2.5 py-1.5 focus:outline-none cursor-pointer shrink-0"
              >
                {yearOptions.map(yr => (
                  <option key={yr} value={yr} className="bg-slate-900 text-white">
                    {yr}
                  </option>
                ))}
              </select>

            <button
              type="button"
              onClick={() => handleStepMonth(1)}
              title="Next period"
              className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer shrink-0"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          {isFetching && !isLoading && <GameInlineLoader label="Updating..." />}
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-2xl bg-rose-950/30 border border-rose-800/50 text-rose-300 text-sm flex items-center justify-between gap-4">
          <span>{error}</span>
          <button
            type="button"
            onClick={() => refetch()}
            className="px-3 py-1.5 rounded-lg bg-rose-600/20 hover:bg-rose-600/30 text-xs font-semibold text-rose-200 cursor-pointer shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {isLoading || !analytics ? (
        <div className="space-y-6">
          <GameCardSkeleton count={4} />
          <GameTableSkeleton rows={6} />
        </div>
      ) : (
        <>
          {/* Overall Cumulative Revenue by Category (Since Onset / All-Time) */}
          {analytics.allTimeSummary && (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
              <div className="p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-800">
                <div>
                  <h3 className="text-base font-semibold text-white">
                    Overall Revenue by Category (Since Onset)
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
                    {analytics.allTimeSummary.firstSaleDate
                      ? `${formatLagosDate(analytics.allTimeSummary.firstSaleDate)} to ${formatLagosDate(analytics.allTimeSummary.lastSaleDate || analytics.allTimeSummary.firstSaleDate)} · ${analytics.allTimeSummary.totalTransactions.toLocaleString()} receipts · ${analytics.allTimeSummary.totalPlays.toLocaleString()} plays`
                      : 'No completed sales recorded from onset yet'}
                  </p>
                </div>
                <div className="sm:text-right">
                  <div className="text-[11px] font-medium text-slate-400">
                    All-Time Cumulative Sales
                  </div>
                  <div className="text-2xl font-bold text-emerald-400 font-mono tabular-nums">
                    {formatNaira(analytics.allTimeSummary.totalRevenueKobo)}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-800">
                {analytics.allTimeSummary.categories.map(cat => {
                  const barFill =
                    cat.category === 'PS_GAME'
                      ? 'bg-indigo-500'
                      : cat.category === 'SNOOKER'
                      ? 'bg-emerald-500'
                      : cat.category === 'BOARD_GAME'
                      ? 'bg-purple-500'
                      : 'bg-amber-500';
                  const hasRevenue = cat.revenueKobo > 0;
                  return (
                    <div key={cat.category} className="p-5 space-y-2.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="inline-flex items-center gap-2 font-semibold text-slate-200">
                          <span className={`w-2.5 h-2.5 rounded-full ${getCategoryDotClass(cat.category)}`} />
                          {getCategoryLabel(cat.category)}
                        </span>
                        <span className="font-mono text-slate-400 tabular-nums">
                          {cat.sharePct}% share
                        </span>
                      </div>

                      <div
                        className={`text-xl font-bold font-mono tabular-nums ${
                          hasRevenue ? 'text-white' : 'text-slate-500'
                        }`}
                      >
                        {formatNaira(cat.revenueKobo)}
                      </div>

                      <div className="w-full h-1.5 bg-slate-950 rounded-full overflow-hidden">
                        <div
                          style={{ width: `${hasRevenue ? Math.max(3, cat.sharePct) : 0}%` }}
                          className={`h-full rounded-full ${barFill}`}
                        />
                      </div>

                      <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                        {cat.playsCount > 0
                          ? `${cat.playsCount.toLocaleString()} plays · Avg ${formatNaira(cat.avgRevenuePerPlayKobo)}/play`
                          : 'No revenue recorded yet'}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 4-Card KPI Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            {/* KPI 1: Selected Period Revenue & Delta */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-400">
                <span>{analytics.selectedSummary.label}</span>
                <CircleDollarSign className="w-4 h-4 text-indigo-400 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-white font-mono tabular-nums tracking-tight">
                {formatNaira(analytics.selectedSummary.totalRevenueKobo)}
              </div>
              <div className="pt-1 border-t border-slate-800/80 flex flex-col gap-0.5">
                {renderDeltaText(
                  analytics.selectedSummary.revenueDiffKobo,
                  analytics.selectedSummary.revenueDiffPct
                )}
                <span className="text-[11px] text-slate-500">
                  vs {analytics.selectedSummary.previousLabel} (
                  {formatNaira(analytics.selectedSummary.previousPeriodRevenueKobo)})
                </span>
              </div>
            </div>

            {/* KPI 2: Best Month of the Year */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-400">
                <span>Best Month ({analytics.selectedYear})</span>
                <Trophy className="w-4 h-4 text-emerald-400 shrink-0" />
              </div>
              {analytics.bestMonth ? (
                <>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-2xl font-bold text-emerald-400 font-mono tabular-nums">
                      {formatNaira(analytics.bestMonth.revenueKobo)}
                    </span>
                  </div>
                  <div className="pt-1 border-t border-slate-800/80 text-xs text-slate-300 font-medium flex items-center justify-between">
                    <span>{FULL_MONTH_NAMES[analytics.bestMonth.month - 1]}</span>
                    <span className="font-mono text-slate-400 tabular-nums">
                      {analytics.bestMonth.playsCount} plays · {analytics.bestMonth.transactionCount} receipts
                    </span>
                  </div>
                </>
              ) : (
                <div className="text-sm text-slate-500 pt-2">No sales recorded in {analytics.selectedYear}</div>
              )}
            </div>

            {/* KPI 3: Lowest Active Month & Gap */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-400">
                <span>Lowest Active Month ({analytics.selectedYear})</span>
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              </div>
              {analytics.worstActiveMonth ? (
                <>
                  <div className="text-2xl font-bold text-amber-300 font-mono tabular-nums">
                    {formatNaira(analytics.worstActiveMonth.revenueKobo)}
                  </div>
                  <div className="pt-1 border-t border-slate-800/80 text-xs text-slate-400 flex flex-col gap-0.5">
                    <div className="flex items-center justify-between text-slate-300 font-medium">
                      <span>{FULL_MONTH_NAMES[analytics.worstActiveMonth.month - 1]}</span>
                      <span className="font-mono text-slate-400 tabular-nums">
                        {analytics.worstActiveMonth.playsCount} plays
                      </span>
                    </div>
                    {analytics.bestMonth &&
                      analytics.bestMonth.month !== analytics.worstActiveMonth.month && (
                        <span className="text-[11px] text-rose-400 font-mono tabular-nums">
                          {formatNaira(analytics.bestVsWorstGapKobo)} behind {FULL_MONTH_NAMES[analytics.bestMonth.month - 1]}
                        </span>
                      )}
                  </div>
                </>
              ) : (
                <div className="text-sm text-slate-500 pt-2">No active months yet</div>
              )}
            </div>

            {/* KPI 4: Game Volume & Average Ticket */}
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-medium text-slate-400">
                <span>Games Played & Avg Ticket</span>
                <Gamepad2 className="w-4 h-4 text-sky-400 shrink-0" />
              </div>
              <div className="text-2xl font-bold text-white font-mono tabular-nums">
                {analytics.selectedSummary.totalPlays.toLocaleString()} <span className="text-sm font-normal text-slate-400">plays</span>
              </div>
              <div className="pt-1 border-t border-slate-800/80 text-xs text-slate-400 flex items-center justify-between">
                <span>Avg / receipt:</span>
                <span className="font-mono text-slate-200 font-semibold tabular-nums">
                  {formatNaira(analytics.selectedSummary.averageTicketKobo)}
                </span>
              </div>
              {analytics.selectedSummary.voidedCount > 0 && (
                <div className="text-[11px] text-rose-400 font-mono tabular-nums">
                  {analytics.selectedSummary.voidedCount} voided ({formatNaira(analytics.selectedSummary.voidedAmountKobo)})
                </div>
              )}
            </div>
          </div>

          {/* 12-Month Comparison Chart */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-white">
                  {analytics.selectedYear} Monthly Revenue Comparison
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Click any month bar to inspect its games and daily breakdown. Peak month highlighted in emerald; lowest active month in amber.
                </p>
              </div>

              <div className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-xl p-1 self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => setChartMode('total')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    chartMode === 'total'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Total Revenue
                </button>
                <button
                  type="button"
                  onClick={() => setChartMode('category')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    chartMode === 'category'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  By Category
                </button>
              </div>
            </div>

            {/* Chart Legend */}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px] text-slate-400">
              {chartMode === 'total' ? (
                <>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" /> Best Month
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-amber-500" /> Lowest Active Month
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-indigo-500" /> Selected / Active Month
                  </span>
                </>
              ) : (
                <>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-indigo-500" /> PlayStation
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" /> Snooker
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-amber-500" /> Coin Games
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-purple-500" /> Board Games
                  </span>
                </>
              )}
            </div>

            {/* Responsive 12-Bar Chart */}
            <div className="relative pt-4">
              <div className="h-56 sm:h-64 flex items-end gap-1 sm:gap-2.5 border-b border-slate-800 pb-1 relative">
                {/* Horizontal gridlines */}
                <div className="absolute inset-0 pointer-events-none flex flex-col justify-between pb-1">
                  {[1, 0.75, 0.5, 0.25].map(fraction => (
                    <div key={fraction} className="w-full border-t border-slate-800/60 relative">
                      <span className="hidden sm:inline-block -top-2.5 left-0 absolute text-[10px] font-mono text-slate-500 bg-slate-900 pr-1.5">
                        {formatCompactNaira(Math.round(maxMonthlyRevenueKobo * fraction))}
                      </span>
                    </div>
                  ))}
                </div>

                {analytics.monthlySeries.map(m => {
                  const totalPct =
                    m.revenueKobo > 0
                      ? Math.max(4, Math.round((m.revenueKobo / maxMonthlyRevenueKobo) * 100))
                      : 0;
                  const isBest = analytics.bestMonth?.month === m.month && m.revenueKobo > 0;
                  const isWorst =
                    analytics.worstActiveMonth?.month === m.month &&
                    analytics.bestMonth?.month !== m.month &&
                    m.revenueKobo > 0;
                  const isSelected = selectedMonth === m.month;

                  let barColor = 'bg-indigo-500/80 hover:bg-indigo-400';
                  if (isBest) barColor = 'bg-emerald-500/90 hover:bg-emerald-400';
                  else if (isWorst) barColor = 'bg-amber-500/90 hover:bg-amber-400';

                  const psPct =
                    m.revenueKobo > 0 ? Math.round((m.psRevenueKobo / maxMonthlyRevenueKobo) * 100) : 0;
                  const snookerPct =
                    m.revenueKobo > 0 ? Math.round((m.snookerRevenueKobo / maxMonthlyRevenueKobo) * 100) : 0;
                  const coinPct =
                    m.revenueKobo > 0 ? Math.round((m.coinRevenueKobo / maxMonthlyRevenueKobo) * 100) : 0;
                  const boardRevenueKobo = m.boardRevenueKobo || 0;
                  const boardPct =
                    m.revenueKobo > 0 ? Math.round((boardRevenueKobo / maxMonthlyRevenueKobo) * 100) : 0;

                  return (
                    <button
                      key={m.monthKey}
                      type="button"
                      onMouseEnter={() => setHoveredMonth(m.month)}
                      onMouseLeave={() => setHoveredMonth(null)}
                      onClick={() => setSelectedMonth(m.month)}
                      aria-label={`${FULL_MONTH_NAMES[m.month - 1]}: ${formatNaira(m.revenueKobo)}`}
                      className={`group flex-1 h-full flex flex-col justify-end items-center relative z-10 cursor-pointer focus:outline-none rounded-t-lg transition ${
                        isSelected ? 'bg-slate-800/40 ring-1 ring-indigo-500/60' : ''
                      }`}
                    >
                      {/* Peak / Low mini marker above bar */}
                      <span className="text-[9px] font-mono font-bold mb-1 hidden sm:block">
                        {isBest ? (
                          <span className="text-emerald-400">BEST</span>
                        ) : isWorst ? (
                          <span className="text-amber-400">LOW</span>
                        ) : m.revenueKobo > 0 ? (
                          <span className="text-slate-500 opacity-0 group-hover:opacity-100 transition">
                            {formatCompactNaira(m.revenueKobo)}
                          </span>
                        ) : null}
                      </span>

                      {m.revenueKobo === 0 ? (
                        <div className="w-full max-w-[36px] h-[2px] bg-slate-800 rounded-full" />
                      ) : chartMode === 'total' ? (
                        <div
                          style={{ height: `${totalPct}%` }}
                          className={`w-full max-w-[36px] rounded-t-md transition-all duration-200 ${barColor}`}
                        />
                      ) : (
                        <div
                          style={{ height: `${totalPct}%` }}
                          className="w-full max-w-[36px] rounded-t-md overflow-hidden flex flex-col-reverse bg-slate-800"
                        >
                          {psPct > 0 && (
                            <div
                              style={{ height: `${(m.psRevenueKobo / m.revenueKobo) * 100}%` }}
                              className="w-full bg-indigo-500"
                            />
                          )}
                          {snookerPct > 0 && (
                            <div
                              style={{ height: `${(m.snookerRevenueKobo / m.revenueKobo) * 100}%` }}
                              className="w-full bg-emerald-500"
                            />
                          )}
                          {coinPct > 0 && (
                            <div
                              style={{ height: `${(m.coinRevenueKobo / m.revenueKobo) * 100}%` }}
                              className="w-full bg-amber-500"
                            />
                          )}
                          {boardPct > 0 && (
                            <div
                              style={{ height: `${(boardRevenueKobo / m.revenueKobo) * 100}%` }}
                              className="w-full bg-purple-500"
                            />
                          )}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>

              {/* X-Axis Labels */}
              <div className="grid grid-cols-12 gap-1 sm:gap-2.5 pt-2">
                {analytics.monthlySeries.map(m => {
                  const isSelected = selectedMonth === m.month;
                  return (
                    <button
                      key={m.monthKey}
                      type="button"
                      onClick={() => setSelectedMonth(m.month)}
                      className={`text-center text-[10px] sm:text-xs font-mono cursor-pointer py-0.5 rounded ${
                        isSelected
                          ? 'text-indigo-400 font-bold bg-indigo-500/10'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {m.monthLabel}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Active / Hovered Month Live Inspection Strip */}
            {activeMonthInspect && (
              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 sm:p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="text-sm font-bold text-white">
                    {FULL_MONTH_NAMES[activeMonthInspect.month - 1]} {analytics.selectedYear}
                  </span>
                  <span className="text-sm font-mono font-bold text-indigo-300 tabular-nums">
                    {formatNaira(activeMonthInspect.revenueKobo)}
                  </span>
                  <span className="text-xs text-slate-400 font-mono tabular-nums">
                    {activeMonthInspect.playsCount} plays · {activeMonthInspect.transactionCount} receipts
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                  <span className="text-slate-400">vs Previous Month:</span>
                  {renderDeltaText(
                    activeMonthInspect.prevMonthDeltaKobo,
                    activeMonthInspect.prevMonthDeltaPct
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Daily Trend (only when a specific month is selected) + Insights / Category Split */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Left 2 cols: Category Comparison + Daily Trend */}
            <div className="lg:col-span-2 space-y-6">
              {/* Category Breakdown with Previous Period Difference */}
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-semibold text-white flex items-center gap-2">
                    <Layers className="w-4 h-4 text-indigo-400" />
                    <span>Category Comparison ({analytics.selectedSummary.label})</span>
                  </h3>
                  <span className="text-xs text-slate-400">vs {analytics.selectedSummary.previousLabel}</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
                  {analytics.categoryDetails.map(cat => (
                    <div
                      key={cat.category}
                      className="bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-2.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-200">
                          <span className={`w-2.5 h-2.5 rounded-full ${getCategoryDotClass(cat.category)}`} />
                          {getCategoryLabel(cat.category)}
                        </span>
                        <span className="text-xs font-mono text-slate-400 tabular-nums">
                          {cat.sharePct}%
                        </span>
                      </div>
                      <div className="text-lg font-bold text-white font-mono tabular-nums">
                        {formatNaira(cat.revenueKobo)}
                      </div>
                      <div className="text-[11px] text-slate-400 font-mono tabular-nums">
                        {cat.playsCount.toLocaleString()} plays recorded
                      </div>
                      <div className="pt-2 border-t border-slate-800/80">
                        {renderDeltaText(cat.diffKobo, cat.diffPct)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Daily Revenue Trend when viewing a specific month */}
              {analytics.selectedMonth !== null && analytics.dailyTrend.length > 0 && (
                <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <h3 className="text-base font-semibold text-white flex items-center gap-2">
                      <Calendar className="w-4 h-4 text-emerald-400" />
                      <span>Daily Pace — {FULL_MONTH_NAMES[analytics.selectedMonth - 1]}</span>
                    </h3>
                    {hoveredDay ? (
                      (() => {
                        const found = analytics.dailyTrend.find(d => d.date === hoveredDay);
                        return found ? (
                          <span className="text-xs font-mono text-indigo-300 tabular-nums">
                            {found.date}: {formatNaira(found.revenueKobo)} ({found.playsCount} plays)
                          </span>
                        ) : null;
                      })()
                    ) : (
                      <span className="text-xs text-slate-400">Hover or tap any day bar to inspect</span>
                    )}
                  </div>

                  <div className="h-32 flex items-end gap-[3px] sm:gap-1 border-b border-slate-800 pb-1">
                    {analytics.dailyTrend.map(d => {
                      const pct =
                        d.revenueKobo > 0
                          ? Math.max(5, Math.round((d.revenueKobo / maxDailyRevenueKobo) * 100))
                          : 0;
                      const isPeak = d.revenueKobo > 0 && d.revenueKobo === maxDailyRevenueKobo;
                      return (
                        <button
                          key={d.date}
                          type="button"
                          onMouseEnter={() => setHoveredDay(d.date)}
                          onClick={() => setHoveredDay(d.date)}
                          title={`${d.date}: ${formatNaira(d.revenueKobo)} (${d.playsCount} plays)`}
                          className="flex-1 h-full flex flex-col justify-end items-center cursor-pointer focus:outline-none group"
                        >
                          {d.revenueKobo === 0 ? (
                            <div className="w-full h-[2px] bg-slate-800" />
                          ) : (
                            <div
                              style={{ height: `${pct}%` }}
                              className={`w-full rounded-t-sm transition ${
                                isPeak
                                  ? 'bg-emerald-500'
                                  : hoveredDay === d.date
                                  ? 'bg-indigo-400'
                                  : 'bg-indigo-500/75 group-hover:bg-indigo-400'
                              }`}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex justify-between text-[10px] font-mono text-slate-500">
                    <span>Day 1</span>
                    <span>Day {Math.ceil(analytics.dailyTrend.length / 2)}</span>
                    <span>Day {analytics.dailyTrend.length}</span>
                  </div>
                </div>
              )}
            </div>

            {/* Right 1 col: Management Insights & Payment Split */}
            <div className="space-y-6">
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4">
                <h3 className="text-base font-semibold text-white flex items-center gap-2">
                  <Lightbulb className="w-4 h-4 text-amber-400" />
                  <span>Performance Highlights</span>
                </h3>
                <ul className="space-y-3">
                  {analytics.insights.map((tip, idx) => (
                    <li
                      key={idx}
                      className="text-xs leading-relaxed text-slate-300 bg-slate-950 border border-slate-800/80 rounded-xl p-3"
                    >
                      {tip}
                    </li>
                  ))}
                </ul>

                <div className="pt-3 border-t border-slate-800 space-y-2">
                  <div className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                    Payment Mix ({analytics.selectedSummary.label})
                  </div>
                  <div className="space-y-1.5 text-xs font-mono tabular-nums">
                    <div className="flex justify-between text-slate-300">
                      <span>Cash</span>
                      <span>{formatNaira(analytics.selectedSummary.cashKobo)}</span>
                    </div>
                    <div className="flex justify-between text-slate-300">
                      <span>POS Terminal</span>
                      <span>{formatNaira(analytics.selectedSummary.posKobo)}</span>
                    </div>
                    <div className="flex justify-between text-slate-300">
                      <span>Bank Transfer</span>
                      <span>{formatNaira(analytics.selectedSummary.transferKobo)}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Month-by-Month Comparison Table */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="p-5 sm:p-6 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold text-white">
                  {analytics.selectedYear} Month-by-Month Ledger
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Side-by-side breakdown across all 12 months showing exact monthly change and category totals.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {analytics.bestMonth && analytics.worstActiveMonth && (
                  <div className="text-xs font-mono text-slate-300 tabular-nums">
                    Best vs Lowest gap:{' '}
                    <span className="text-amber-300 font-bold">
                      {formatNaira(analytics.bestVsWorstGapKobo)}
                    </span>
                  </div>
                )}

                <div className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1">
                  <Calendar className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span className="text-[11px] text-slate-400">Year:</span>
                  <select
                    aria-label="Ledger year"
                    value={selectedYear}
                    onChange={e => setSelectedYear(parseInt(e.target.value, 10))}
                    className="bg-transparent text-xs font-mono font-semibold text-white focus:outline-none cursor-pointer py-0.5"
                  >
                    {yearOptions.map(yr => (
                      <option key={yr} value={yr} className="bg-slate-900 text-white">
                        {yr}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* Desktop table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-950/70 text-slate-400 uppercase tracking-wider text-[11px]">
                  <tr>
                    <th className="py-3 px-4 font-semibold">Month</th>
                    <th className="py-3 px-4 font-semibold text-right">Total Revenue</th>
                    <th className="py-3 px-4 font-semibold text-right">vs Prev Month</th>
                    <th className="py-3 px-4 font-semibold text-right">Plays</th>
                    <th className="py-3 px-4 font-semibold text-right">PlayStation</th>
                    <th className="py-3 px-4 font-semibold text-right">Snooker</th>
                    <th className="py-3 px-4 font-semibold text-right">Coin Games</th>
                    <th className="py-3 px-4 font-semibold text-right">Board Games</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 font-mono tabular-nums">
                  {analytics.monthlySeries.map(m => {
                    const isBest = analytics.bestMonth?.month === m.month && m.revenueKobo > 0;
                    const isWorst =
                      analytics.worstActiveMonth?.month === m.month &&
                      analytics.bestMonth?.month !== m.month &&
                      m.revenueKobo > 0;
                    const isSelected = selectedMonth === m.month;

                    return (
                      <tr
                        key={m.monthKey}
                        onClick={() => setSelectedMonth(m.month)}
                        className={`cursor-pointer transition ${
                          isSelected ? 'bg-indigo-950/30' : 'hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="py-3 px-4 font-sans font-semibold text-slate-200 flex items-center gap-2">
                          <span>{FULL_MONTH_NAMES[m.month - 1]}</span>
                          {isBest && (
                            <span className="text-[10px] font-mono font-bold text-emerald-400">
                              · BEST
                            </span>
                          )}
                          {isWorst && (
                            <span className="text-[10px] font-mono font-bold text-amber-400">
                              · LOWEST
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-bold text-white">
                          {formatNaira(m.revenueKobo)}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {renderDeltaText(m.prevMonthDeltaKobo, m.prevMonthDeltaPct)}
                        </td>
                        <td className="py-3 px-4 text-right text-slate-300">
                          {m.playsCount.toLocaleString()}
                        </td>
                        <td className="py-3 px-4 text-right text-slate-400">
                          {formatNaira(m.psRevenueKobo)}
                        </td>
                        <td className="py-3 px-4 text-right text-slate-400">
                          {formatNaira(m.snookerRevenueKobo)}
                        </td>
                        <td className="py-3 px-4 text-right text-slate-400">
                          {formatNaira(m.coinRevenueKobo)}
                        </td>
                        <td className="py-3 px-4 text-right text-slate-400">
                          {formatNaira(m.boardRevenueKobo || 0)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile month cards */}
            <div className="md:hidden divide-y divide-slate-800">
              {analytics.monthlySeries.map(m => {
                const isBest = analytics.bestMonth?.month === m.month && m.revenueKobo > 0;
                const isWorst =
                  analytics.worstActiveMonth?.month === m.month &&
                  analytics.bestMonth?.month !== m.month &&
                  m.revenueKobo > 0;
                return (
                  <button
                    key={m.monthKey}
                    type="button"
                    onClick={() => setSelectedMonth(m.month)}
                    className={`w-full text-left p-4 space-y-1.5 transition ${
                      selectedMonth === m.month ? 'bg-indigo-950/30' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-semibold text-white">
                        {FULL_MONTH_NAMES[m.month - 1]}
                        {isBest && <span className="ml-2 text-[11px] font-mono text-emerald-400">BEST</span>}
                        {isWorst && <span className="ml-2 text-[11px] font-mono text-amber-400">LOWEST</span>}
                      </span>
                      <span className="text-sm font-mono font-bold text-white tabular-nums">
                        {formatNaira(m.revenueKobo)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-400 font-mono tabular-nums">
                        {m.playsCount} plays · {m.transactionCount} receipts
                      </span>
                      {renderDeltaText(m.prevMonthDeltaKobo, m.prevMonthDeltaPct)}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Detailed Games Breakdown */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            <div className="p-5 sm:p-6 border-b border-slate-800 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
              <div>
                <h3 className="text-base font-semibold text-white">
                  Detailed Game Breakdown — {analytics.selectedSummary.label}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Every game played in {analytics.selectedSummary.label} compared against {analytics.selectedSummary.previousLabel}.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2.5">
                <select
                  aria-label="Breakdown year"
                  value={selectedYear}
                  onChange={e => setSelectedYear(parseInt(e.target.value, 10))}
                  className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-mono font-semibold text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  {yearOptions.map(yr => (
                    <option key={yr} value={yr} className="bg-slate-900 text-white">
                      {yr}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Breakdown month"
                  value={selectedMonth}
                  onChange={e =>
                    setSelectedMonth(e.target.value === 'ALL' ? 'ALL' : parseInt(e.target.value, 10))
                  }
                  className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-semibold text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="ALL" className="bg-slate-900 text-white">
                    Full Year
                  </option>
                  {FULL_MONTH_NAMES.map((name, idx) => (
                    <option key={name} value={idx + 1} className="bg-slate-900 text-white">
                      {name}
                    </option>
                  ))}
                </select>

                <div className="relative flex-1 sm:w-52">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={e => setSearchTerm(e.target.value)}
                    placeholder="Filter game name..."
                    className="w-full pl-8 pr-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <select
                  aria-label="Filter by category"
                  value={categoryFilter}
                  onChange={e => setCategoryFilter(e.target.value as GameCategory | 'ALL')}
                  className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="ALL">All Categories</option>
                  <option value="PS_GAME">PlayStation</option>
                  <option value="SNOOKER">Snooker</option>
                  <option value="COIN_GAME">Coin Games</option>
                  <option value="BOARD_GAME">Board Games</option>
                </select>

                <button
                  type="button"
                  onClick={() =>
                    setSortBy(prev =>
                      prev === 'revenue'
                        ? 'plays'
                        : prev === 'plays'
                        ? 'diff'
                        : prev === 'diff'
                        ? 'avg'
                        : 'revenue'
                    )
                  }
                  className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-xs font-semibold text-slate-200 hover:border-slate-700 inline-flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                >
                  <ArrowUpDown className="w-3.5 h-3.5 text-indigo-400" />
                  <span>
                    Sort:{' '}
                    {sortBy === 'revenue'
                      ? 'Revenue'
                      : sortBy === 'plays'
                      ? 'Plays'
                      : sortBy === 'diff'
                      ? 'Growth'
                      : 'Avg/Play'}
                  </span>
                </button>
              </div>
            </div>

            {filteredGames.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-400">
                No game sales matched your current filter for {analytics.selectedSummary.label}.
              </div>
            ) : (
              <>
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-950/70 text-slate-400 uppercase tracking-wider text-[11px]">
                      <tr>
                        <th className="py-3 px-4 font-semibold">Game</th>
                        <th className="py-3 px-4 font-semibold">Category</th>
                        <th className="py-3 px-4 font-semibold text-right">Plays</th>
                        <th className="py-3 px-4 font-semibold text-right">Revenue</th>
                        <th className="py-3 px-4 font-semibold text-right">Share</th>
                        <th className="py-3 px-4 font-semibold text-right">Avg / Play</th>
                        <th className="py-3 px-4 font-semibold text-right">
                          vs {analytics.selectedSummary.previousLabel}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {filteredGames.map(game => (
                        <tr key={game.gameId} className="hover:bg-slate-800/40 transition">
                          <td className="py-3 px-4 font-semibold text-white">{game.gameName}</td>
                          <td className="py-3 px-4 text-slate-300">
                            <span className="inline-flex items-center gap-1.5">
                              <span className={`w-2 h-2 rounded-full ${getCategoryDotClass(game.category)}`} />
                              {getCategoryLabel(game.category)}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-200">
                            {game.playsCount.toLocaleString()}
                          </td>
                          <td className="py-3 px-4 text-right font-mono font-bold tabular-nums text-white">
                            {formatNaira(game.revenueKobo)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-400">
                            {game.sharePct}%
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300">
                            {formatNaira(game.avgRevenuePerPlayKobo)}
                          </td>
                          <td className="py-3 px-4 text-right">
                            {renderDeltaText(game.revenueDiffKobo, game.revenueDiffPct)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile cards */}
                <div className="md:hidden divide-y divide-slate-800">
                  {filteredGames.map(game => (
                    <div key={game.gameId} className="p-4 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold text-white">{game.gameName}</div>
                          <div className="text-xs text-slate-400 flex items-center gap-1.5 mt-0.5">
                            <span className={`w-2 h-2 rounded-full ${getCategoryDotClass(game.category)}`} />
                            {getCategoryLabel(game.category)} · {game.sharePct}% share
                          </div>
                        </div>
                        <div className="text-right font-mono tabular-nums">
                          <div className="text-sm font-bold text-white">{formatNaira(game.revenueKobo)}</div>
                          <div className="text-[11px] text-slate-400">{game.playsCount} plays</div>
                        </div>
                      </div>
                      <div className="flex items-center justify-between text-xs pt-1">
                        <span className="text-slate-500 font-mono tabular-nums">
                          Avg: {formatNaira(game.avgRevenuePerPlayKobo)}
                        </span>
                        {renderDeltaText(game.revenueDiffKobo, game.revenueDiffPct)}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
