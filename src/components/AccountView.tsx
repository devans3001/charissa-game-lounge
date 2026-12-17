import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, getStoredToken } from '../lib/api.ts';
import { queryKeys } from '../lib/queryClient.ts';
import { formatNaira, formatLagosDate, formatLagosDateTime, getTodayLagosString } from '../lib/utils.ts';
import {
  AccountantDailyBreakdownRow,
  AccountantLineEntry,
  GameCategory,
  Transaction,
} from '../types/index.ts';
import {
  BookOpen,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  Gamepad2,
  Coins,
  CircleDot,
  Dices,
  ListOrdered,
  CalendarDays,
  Printer,
  RotateCcw,
  Search,
  SlidersHorizontal,
  AlertTriangle,
  X,
} from 'lucide-react';
import { GameTableSkeleton, GameInlineLoader } from './game-ui/index.ts';

type PeriodPreset = 'today' | 'yesterday' | 'this_week' | 'this_month' | 'all' | 'custom';
type AccountSubTab = 'entries' | 'daily';

function shiftLagosDate(baseYmd: string, deltaDays: number): string {
  const [y, m, d] = baseYmd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(dt);
}

function getPresetBounds(preset: PeriodPreset): { startDate: string; endDate: string } {
  const today = getTodayLagosString();
  if (preset === 'today') return { startDate: today, endDate: today };
  if (preset === 'yesterday') {
    const y = shiftLagosDate(today, -1);
    return { startDate: y, endDate: y };
  }
  if (preset === 'this_week') {
    const [y, m, d] = today.split('-').map(Number);
    const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
    const daysSinceMonday = utcDay === 0 ? 6 : utcDay - 1;
    return { startDate: shiftLagosDate(today, -daysSinceMonday), endDate: today };
  }
  if (preset === 'this_month') {
    return { startDate: `${today.slice(0, 7)}-01`, endDate: today };
  }
  return { startDate: '', endDate: '' };
}

function formatDayLabel(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Lagos',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(dt);
}

function categoryLabel(cat: GameCategory): string {
  if (cat === 'PS_GAME') return 'PlayStation';
  if (cat === 'SNOOKER') return 'Snooker';
  if (cat === 'BOARD_GAME') return 'Board Games';
  return 'Coin Games';
}

function categoryTagClass(cat: GameCategory): string {
  if (cat === 'PS_GAME') return 'text-indigo-300 bg-indigo-500/10 border-indigo-500/30';
  if (cat === 'SNOOKER') return 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30';
  if (cat === 'BOARD_GAME') return 'text-purple-300 bg-purple-500/10 border-purple-500/30';
  return 'text-amber-300 bg-amber-500/10 border-amber-500/30';
}

function methodLabel(method: string): string {
  if (method === 'BANK_TRANSFER') return 'Transfer';
  return method;
}

export function AccountView() {
  const initialBounds = useMemo(() => getPresetBounds('today'), []);

  const [subTab, setSubTab] = useState<AccountSubTab>('entries');
  const [period, setPeriod] = useState<PeriodPreset>('today');
  const [startDate, setStartDate] = useState<string>(initialBounds.startDate);
  const [endDate, setEndDate] = useState<string>(initialBounds.endDate);

  const [category, setCategory] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<string>('');
  const [cashierId, setCashierId] = useState<string>('');
  const [status, setStatus] = useState<string>('ACTIVE_ONLY');
  const [search, setSearch] = useState<string>('');
  const [sort, setSort] = useState<string>('newest');
  const [daySort, setDaySort] = useState<'newest' | 'oldest'>('newest');
  const [page, setPage] = useState<number>(1);
  const [showMobileFilters, setShowMobileFilters] = useState<boolean>(false);

  const [exportError, setExportError] = useState<string | null>(null);
  const [inspectTxnId, setInspectTxnId] = useState<string | null>(null);

  const queryParams = {
    page,
    limit: 50,
    search,
    category,
    paymentMethod,
    cashierId,
    status,
    startDate,
    endDate,
    sort,
    daySort,
  };

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: queryKeys.accountantView(queryParams),
    queryFn: () => api.transactions.accountantView(queryParams),
    refetchInterval: 15_000,
  });

  const { data: inspectedTxnData, isLoading: inspectingReceipt } = useQuery({
    queryKey: ['accountant-inspect-txn', inspectTxnId],
    queryFn: () => api.transactions.get(inspectTxnId!),
    enabled: !!inspectTxnId,
  });

  const entries: AccountantLineEntry[] = data?.entries || [];
  const dailyBreakdown: AccountantDailyBreakdownRow[] = data?.dailyBreakdown || [];
  const cashiers = data?.cashiers || [];
  const summary = data?.summary;
  const total = data?.total || 0;
  const totalPages = data?.totalPages || 1;
  const pageTotalKobo = data?.pageTotalKobo || 0;

  const handleSelectPeriod = (next: PeriodPreset) => {
    setPeriod(next);
    if (next !== 'custom') {
      const bounds = getPresetBounds(next);
      setStartDate(bounds.startDate);
      setEndDate(bounds.endDate);
    }
    setPage(1);
  };

  const handleResetFilters = () => {
    const bounds = getPresetBounds('this_month');
    setPeriod('this_month');
    setStartDate(bounds.startDate);
    setEndDate(bounds.endDate);
    setCategory('');
    setPaymentMethod('');
    setCashierId('');
    setStatus('ACTIVE_ONLY');
    setSearch('');
    setSort('newest');
    setDaySort('newest');
    setPage(1);
  };

  const handleDrillDay = (dateYmd: string) => {
    setPeriod('custom');
    setStartDate(dateYmd);
    setEndDate(dateYmd);
    setSubTab('entries');
    setPage(1);
  };

  const handleExportCsv = () => {
    setExportError(null);
    const q = new URLSearchParams();
    if (startDate) q.append('startDate', startDate);
    if (endDate) q.append('endDate', endDate);
    if (category) q.append('category', category);
    if (paymentMethod) q.append('paymentMethod', paymentMethod);
    if (cashierId) q.append('cashierId', cashierId);
    if (status) q.append('status', status);
    if (search) q.append('search', search);
    if (sort) q.append('sort', sort);

    const token = getStoredToken();
    fetch(`/api/export/accountant-entries.csv?${q.toString()}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(res => {
        if (!res.ok) throw new Error(`Export failed (${res.status})`);
        return res.blob();
      })
      .then(blob => {
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `accountant_books_${startDate || 'all'}_to_${endDate || 'today'}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.URL.revokeObjectURL(url);
      })
      .catch(err => setExportError(err?.message || 'Failed to export CSV'));
  };

  const psCat = summary?.byCategory.PS_GAME;
  const snookerCat = summary?.byCategory.SNOOKER;
  const coinCat = summary?.byCategory.COIN_GAME;
  const boardCat = summary?.byCategory.BOARD_GAME;
  const includesVoided = status === 'ALL' || status === 'VOIDED';

  const inspectedTxn: Transaction | undefined = inspectedTxnData?.transaction;

  const activeFiltersCount = [
    category,
    paymentMethod,
    cashierId,
    status !== 'ACTIVE_ONLY' ? status : '',
    search,
  ].filter(Boolean).length;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 no-print">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
            <BookOpen className="w-6 h-6 text-emerald-400" />
            Account View (Single-Line Books)
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            Every multi-game receipt split into individual line items with exact daily category totals
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {isFetching && (
            <div className="px-2.5 py-1 bg-slate-900 border border-slate-800 rounded-lg text-emerald-300">
              <GameInlineLoader label="UPDATING BOOKS..." variant="pulse" />
            </div>
          )}

          <button
            type="button"
            onClick={handleExportCsv}
            className="px-3.5 py-2 rounded-xl bg-slate-900 border border-slate-800 hover:bg-slate-800 text-slate-200 text-xs font-semibold flex items-center gap-2 transition cursor-pointer min-h-[38px]"
          >
            <Download className="w-4 h-4 text-emerald-400" />
            <span>Export Single-Line CSV</span>
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="px-3.5 py-2 rounded-xl bg-slate-900 border border-slate-800 hover:bg-slate-800 text-slate-200 text-xs font-semibold flex items-center gap-2 transition cursor-pointer min-h-[38px]"
          >
            <Printer className="w-4 h-4" />
            <span className="hidden sm:inline">Print Books</span>
          </button>
        </div>
      </div>

      {exportError && (
        <div className="p-3.5 bg-rose-950/50 border border-rose-800/70 rounded-xl flex items-center gap-2.5 text-rose-200 text-xs no-print">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{exportError}</span>
        </div>
      )}

      {/* Period & Filters Panel */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4 no-print">
        {/* Period Quick Selectors */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'today', label: 'Today' },
                { id: 'yesterday', label: 'Yesterday' },
                { id: 'this_week', label: 'This Week' },
                { id: 'this_month', label: 'This Month' },
                { id: 'all', label: 'All Time' },
                { id: 'custom', label: 'Custom Range' },
              ] as { id: PeriodPreset; label: string }[]
            ).map(p => (
              <button
                key={p.id}
                type="button"
                onClick={() => handleSelectPeriod(p.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer min-h-[34px] border ${
                  period === p.id
                    ? 'bg-emerald-600 text-white border-emerald-500'
                    : 'bg-slate-950 text-slate-300 border-slate-800 hover:border-slate-700 hover:text-white'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Mobile-safe From / To date inputs */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 w-full lg:w-auto">
            <label className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs min-w-0">
              <Calendar className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span className="text-slate-500 shrink-0">From</span>
              <input
                type="date"
                value={startDate}
                onChange={e => {
                  setPeriod('custom');
                  setStartDate(e.target.value);
                  setPage(1);
                }}
                className="bg-transparent text-slate-200 font-mono outline-none w-full min-w-0"
              />
            </label>
            <label className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-1.5 text-xs min-w-0">
              <Calendar className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              <span className="text-slate-500 shrink-0">To</span>
              <input
                type="date"
                value={endDate}
                onChange={e => {
                  setPeriod('custom');
                  setEndDate(e.target.value);
                  setPage(1);
                }}
                className="bg-transparent text-slate-200 font-mono outline-none w-full min-w-0"
              />
            </label>
          </div>
        </div>

        {/* Search + Filter toggle on mobile */}
        <form
          onSubmit={e => {
            e.preventDefault();
            setPage(1);
            refetch();
          }}
          className="flex flex-col sm:flex-row gap-2.5"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={search}
              onChange={e => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search receipt #, game name, customer, sender, slip ref, cashier..."
              className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-4 py-2 text-xs text-white placeholder-slate-500 focus:border-emerald-500 outline-none min-h-[40px]"
            />
          </div>

          <button
            type="button"
            onClick={() => setShowMobileFilters(!showMobileFilters)}
            className={`sm:hidden px-3.5 py-2 rounded-xl border text-xs font-semibold flex items-center justify-center gap-1.5 min-h-[40px] ${
              activeFiltersCount > 0
                ? 'bg-emerald-600/20 border-emerald-500 text-emerald-300'
                : 'bg-slate-950 border-slate-800 text-slate-300'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Filters {activeFiltersCount > 0 ? `(${activeFiltersCount})` : ''}</span>
          </button>
        </form>

        {/* Secondary Dropdowns */}
        <div
          className={`${
            showMobileFilters ? 'grid' : 'hidden sm:grid'
          } grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 pt-2 border-t border-slate-800/80 text-xs`}
        >
          <select
            value={category}
            onChange={e => {
              setCategory(e.target.value);
              setPage(1);
            }}
            className="w-full min-w-0 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-slate-200 outline-none min-h-[38px]"
          >
            <option value="">All Categories</option>
            <option value="PS_GAME">PlayStation Only</option>
            <option value="SNOOKER">Snooker Only</option>
            <option value="COIN_GAME">Coin Games Only</option>
            <option value="BOARD_GAME">Board Games Only</option>
          </select>

          <select
            value={paymentMethod}
            onChange={e => {
              setPaymentMethod(e.target.value);
              setPage(1);
            }}
            className="w-full min-w-0 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-slate-200 outline-none min-h-[38px]"
          >
            <option value="">All Methods</option>
            <option value="CASH">Cash</option>
            <option value="POS">POS / Card</option>
            <option value="BANK_TRANSFER">Bank Transfer</option>
          </select>

          <select
            value={cashierId}
            onChange={e => {
              setCashierId(e.target.value);
              setPage(1);
            }}
            className="w-full min-w-0 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-slate-200 outline-none min-h-[38px]"
          >
            <option value="">All Cashiers</option>
            {cashiers.map(c => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <select
            value={status}
            onChange={e => {
              setStatus(e.target.value);
              setPage(1);
            }}
            className="w-full min-w-0 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-slate-200 outline-none min-h-[38px]"
          >
            <option value="ACTIVE_ONLY">Active Books (Excl. Voided)</option>
            <option value="COMPLETED">Completed Only</option>
            <option value="CORRECTED">Corrected Only</option>
            <option value="VOIDED">Voided Only</option>
            <option value="ALL">All Statuses (Incl. Voided)</option>
          </select>

          <div className="flex items-center gap-2">
            <select
              value={sort}
              onChange={e => {
                setSort(e.target.value);
                setPage(1);
              }}
              className="w-full min-w-0 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-slate-200 outline-none min-h-[38px]"
            >
              <option value="newest">Newest First</option>
              <option value="oldest">Oldest First</option>
              <option value="amount_desc">Highest Amount</option>
              <option value="amount_asc">Lowest Amount</option>
            </select>
            <button
              type="button"
              onClick={handleResetFilters}
              title="Reset filters to this month"
              className="px-2.5 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-400 hover:text-white hover:border-slate-700 min-h-[38px] shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {includesVoided && (
        <div className="p-3 bg-amber-950/40 border border-amber-800/60 rounded-xl flex items-center gap-2.5 text-amber-200 text-xs">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
          <span>
            Showing <span className="font-semibold">{status === 'VOIDED' ? 'voided entries only' : 'all statuses including voided entries'}</span>. Switch status back to <span className="font-semibold">Active Books (Excl. Voided)</span> for net collected totals.
          </span>
        </div>
      )}

      {/* Category & Period Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            <span>Total Books</span>
            <span className="font-mono text-slate-500">
              {startDate && endDate
                ? startDate === endDate
                  ? startDate
                  : `${startDate} -> ${endDate}`
                : 'All Dates'}
            </span>
          </div>
          <div className="text-2xl font-bold font-mono tabular-nums text-white">
            {formatNaira(summary?.totalRevenueKobo || 0)}
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums pt-1 border-t border-slate-800/80">
            <span>{summary?.entryCount || 0} single lines</span>
            <span>{summary?.receiptCount || 0} receipts</span>
          </div>
          <div className="grid grid-cols-3 gap-1 text-[10px] font-mono tabular-nums text-slate-400">
            <div className="truncate">C: {formatNaira(summary?.byPaymentMethod.CASH || 0)}</div>
            <div className="truncate">P: {formatNaira(summary?.byPaymentMethod.POS || 0)}</div>
            <div className="truncate text-right">T: {formatNaira(summary?.byPaymentMethod.BANK_TRANSFER || 0)}</div>
          </div>
        </div>

        {(
          [
            {
              cat: 'PS_GAME' as GameCategory,
              title: 'PlayStation',
              stats: psCat,
              icon: Gamepad2,
              accent: 'text-indigo-400',
              activeBorder: 'border-indigo-500/60 bg-indigo-950/20',
            },
            {
              cat: 'SNOOKER' as GameCategory,
              title: 'Snooker',
              stats: snookerCat,
              icon: CircleDot,
              accent: 'text-emerald-400',
              activeBorder: 'border-emerald-500/60 bg-emerald-950/20',
            },
            {
              cat: 'COIN_GAME' as GameCategory,
              title: 'Coin Games',
              stats: coinCat,
              icon: Coins,
              accent: 'text-amber-400',
              activeBorder: 'border-amber-500/60 bg-amber-950/20',
            },
            {
              cat: 'BOARD_GAME' as GameCategory,
              title: 'Board Games',
              stats: boardCat,
              icon: Dices,
              accent: 'text-purple-400',
              activeBorder: 'border-purple-500/60 bg-purple-950/20',
            },
          ]
        ).map(card => {
          const Icon = card.icon;
          const isSelected = category === card.cat;
          const sharePct =
            summary && summary.totalRevenueKobo > 0 && card.stats
              ? ((card.stats.revenueKobo / summary.totalRevenueKobo) * 100).toFixed(1)
              : '0.0';

          return (
            <button
              key={card.cat}
              type="button"
              onClick={() => {
                setCategory(isSelected ? '' : card.cat);
                setPage(1);
              }}
              className={`text-left rounded-2xl p-4 space-y-2 border transition cursor-pointer ${
                isSelected ? card.activeBorder : 'bg-slate-900 border-slate-800 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <span className="flex items-center gap-1.5">
                  <Icon className={`w-3.5 h-3.5 ${card.accent}`} />
                  {card.title}
                </span>
                <span className="font-mono tabular-nums text-slate-500">{sharePct}%</span>
              </div>
              <div className="text-2xl font-bold font-mono tabular-nums text-white">
                {formatNaira(card.stats?.revenueKobo || 0)}
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-400 font-mono tabular-nums pt-1 border-t border-slate-800/80">
                <span>{card.stats?.entryCount || 0} lines · {card.stats?.quantityTotal || 0} qty</span>
                {card.cat === 'COIN_GAME' ? (
                  <span className="text-amber-300">{card.stats?.coinsTotal || 0} coins</span>
                ) : (
                  <span className="text-slate-500">{isSelected ? 'Click to clear' : 'Click to isolate'}</span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* Sub-Tabs: Single-Line Entries vs Daily Breakdown */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 no-print">
        <div className="inline-flex bg-slate-900 border border-slate-800 rounded-xl p-1 w-fit">
          <button
            type="button"
            onClick={() => setSubTab('entries')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 transition cursor-pointer ${
              subTab === 'entries'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <ListOrdered className="w-4 h-4" />
            <span>Single-Line Entries</span>
            <span className="font-mono tabular-nums text-[11px] opacity-80">({total})</span>
          </button>
          <button
            type="button"
            onClick={() => setSubTab('daily')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 transition cursor-pointer ${
              subTab === 'daily'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            <CalendarDays className="w-4 h-4" />
            <span>Daily Breakdown</span>
            <span className="font-mono tabular-nums text-[11px] opacity-80">({dailyBreakdown.length}d)</span>
          </button>
        </div>

        {subTab === 'daily' && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-400">Day order:</span>
            <select
              value={daySort}
              onChange={e => setDaySort(e.target.value as 'newest' | 'oldest')}
              className="bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-1.5 text-slate-200 outline-none text-xs"
            >
              <option value="newest">Newest Day First</option>
              <option value="oldest">Oldest Day First</option>
            </select>
          </div>
        )}
      </div>

      {/* Main Content */}
      {isLoading ? (
        <GameTableSkeleton rows={8} />
      ) : subTab === 'entries' ? (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          {entries.length === 0 ? (
            <div className="p-10 text-center text-slate-400 text-sm">
              No single-line entries match the current filters.
            </div>
          ) : (
            <>
              {/* Mobile Card View */}
              <div className="md:hidden divide-y divide-slate-800/80">
                {entries.map(entry => (
                  <div key={entry.lineId} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold text-white text-sm">{entry.gameName}</div>
                        <div className="flex items-center gap-2 mt-1 text-[11px] font-mono text-slate-400">
                          <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${categoryTagClass(entry.gameCategory)}`}>
                            {categoryLabel(entry.gameCategory)}
                          </span>
                          <span>{entry.receiptNumber}</span>
                          {entry.isMultiItemReceipt && (
                            <span className="text-slate-500">
                              Line {entry.itemIndex}/{entry.itemTotalCount}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-mono tabular-nums font-bold text-emerald-400 text-sm">
                          {formatNaira(entry.lineAmountKobo)}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-slate-500">
                          {entry.quantity} x {formatNaira(entry.unitPriceKobo)}
                          {entry.coinsCount > 0 ? ` · ${entry.coinsCount}c` : ''}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1">
                      <span className="font-mono">
                        {formatLagosDate(entry.businessDate)} · {methodLabel(entry.paymentMethod)} · {entry.cashierName}
                      </span>
                      <button
                        type="button"
                        onClick={() => setInspectTxnId(entry.transactionId)}
                        className="text-indigo-400 hover:text-indigo-300 font-semibold flex items-center gap-1"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Receipt
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Dense Ledger Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-950/60 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      <th className="py-3 px-4">Date & Time</th>
                      <th className="py-3 px-3">Receipt</th>
                      <th className="py-3 px-3">Category</th>
                      <th className="py-3 px-3">Game / Item</th>
                      <th className="py-3 px-3 text-right">Qty</th>
                      <th className="py-3 px-3 text-right">Unit Price</th>
                      <th className="py-3 px-3 text-right">Line Amount</th>
                      <th className="py-3 px-3">Method</th>
                      <th className="py-3 px-3">Cashier</th>
                      <th className="py-3 px-4 text-right">Receipt</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {entries.map(entry => (
                      <tr key={entry.lineId} className="hover:bg-slate-800/30 transition">
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-300 whitespace-nowrap">
                          <div>{entry.businessDate}</div>
                          <div className="text-[10px] text-slate-500">
                            {new Intl.DateTimeFormat('en-GB', {
                              timeZone: 'Africa/Lagos',
                              hour: '2-digit',
                              minute: '2-digit',
                              hour12: true,
                            }).format(new Date(entry.timestamp))}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap">
                          <div className="text-slate-200">{entry.receiptNumber}</div>
                          {entry.isMultiItemReceipt && (
                            <div className="text-[10px] text-slate-500">
                              Split {entry.itemIndex}/{entry.itemTotalCount} (Rcpt {formatNaira(entry.receiptTotalKobo)})
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${categoryTagClass(entry.gameCategory)}`}>
                            {categoryLabel(entry.gameCategory)}
                          </span>
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-white">{entry.gameName}</div>
                          {(entry.senderName || entry.customerName || entry.paymentReference) && (
                            <div className="text-[10px] text-slate-500 truncate max-w-[220px]">
                              {entry.senderName || entry.customerName}
                              {entry.paymentReference ? ` · Ref: ${entry.paymentReference}` : ''}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                          {entry.quantity}
                          {entry.coinsCount > 0 && (
                            <div className="text-[10px] text-amber-400">{entry.coinsCount} coins</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                          {formatNaira(entry.unitPriceKobo)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-white whitespace-nowrap">
                          {formatNaira(entry.lineAmountKobo)}
                          {entry.status === 'VOIDED' && (
                            <div className="text-[10px] font-normal text-rose-400">VOIDED</div>
                          )}
                          {entry.status === 'CORRECTED' && (
                            <div className="text-[10px] font-normal text-amber-400">CORRECTED</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-slate-300 whitespace-nowrap">
                          {methodLabel(entry.paymentMethod)}
                        </td>
                        <td className="py-2.5 px-3 text-slate-300 whitespace-nowrap">
                          {entry.cashierName}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setInspectTxnId(entry.transactionId)}
                            title="Inspect full receipt"
                            className="p-1.5 rounded-lg bg-slate-950 border border-slate-800 text-slate-400 hover:text-indigo-400 hover:border-indigo-700/60 transition cursor-pointer"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-slate-700 bg-slate-950/80 font-mono tabular-nums text-xs">
                      <td colSpan={6} className="py-3 px-4 text-slate-400 font-semibold">
                        Page Subtotal ({entries.length} single lines on this page)
                      </td>
                      <td className="py-3 px-3 text-right font-bold text-emerald-400">
                        {formatNaira(pageTotalKobo)}
                      </td>
                      <td colSpan={3} className="py-3 px-4 text-right text-slate-400">
                        Filtered Period Total: <span className="text-white font-bold">{formatNaira(summary?.totalRevenueKobo || 0)}</span>
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              {/* Pagination */}
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-4 py-3 border-t border-slate-800 bg-slate-950/40 text-xs no-print">
                <div className="text-slate-400 font-mono tabular-nums">
                  Page {page} of {totalPages} · {total} single-line {total === 1 ? 'entry' : 'entries'}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 disabled:opacity-40 hover:bg-slate-800 flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    Prev
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                    className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 disabled:opacity-40 hover:bg-slate-800 flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
                  >
                    Next
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      ) : (
        /* Daily Breakdown Tab */
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          {dailyBreakdown.length === 0 ? (
            <div className="p-10 text-center text-slate-400 text-sm">
              No daily records match the selected period and filters.
            </div>
          ) : (
            <>
              {/* Mobile Daily Cards */}
              <div className="md:hidden divide-y divide-slate-800/80">
                {dailyBreakdown.map(day => (
                  <div key={day.date} className="p-4 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="font-semibold text-white text-sm">{formatDayLabel(day.date)}</div>
                        <div className="text-[11px] font-mono text-slate-500">
                          {day.entryCount} lines · {day.receiptCount} receipts
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="font-mono tabular-nums font-bold text-emerald-400 text-base">
                          {formatNaira(day.totalRevenueKobo)}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDrillDay(day.date)}
                          className="text-[11px] font-semibold text-indigo-400 hover:text-indigo-300"
                        >
                          View Singles -&gt;
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-800/80 text-[11px] font-mono tabular-nums">
                      <div>
                        <div className="text-slate-500">PlayStation</div>
                        <div className="text-indigo-300 font-semibold">{formatNaira(day.psRevenueKobo)}</div>
                      </div>
                      <div>
                        <div className="text-slate-500">Snooker</div>
                        <div className="text-emerald-300 font-semibold">{formatNaira(day.snookerRevenueKobo)}</div>
                      </div>
                      <div>
                        <div className="text-slate-500">Coins ({day.coinsSold}c)</div>
                        <div className="text-amber-300 font-semibold">{formatNaira(day.coinRevenueKobo)}</div>
                      </div>
                      <div>
                        <div className="text-slate-500">Board Games</div>
                        <div className="text-purple-300 font-semibold">{formatNaira(day.boardRevenueKobo || 0)}</div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop Daily Matrix Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-950/60 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      <th className="py-3 px-4">Business Date</th>
                      <th className="py-3 px-3 text-right">PlayStation</th>
                      <th className="py-3 px-3 text-right">Snooker</th>
                      <th className="py-3 px-3 text-right">Coin Games</th>
                      <th className="py-3 px-3 text-right">Board Games</th>
                      <th className="py-3 px-3 text-right">Coins</th>
                      <th className="py-3 px-3 text-right">Cash</th>
                      <th className="py-3 px-3 text-right">POS</th>
                      <th className="py-3 px-3 text-right">Transfer</th>
                      <th className="py-3 px-3 text-right">Lines / Rcpts</th>
                      <th className="py-3 px-4 text-right">Daily Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {dailyBreakdown.map(day => (
                      <tr
                        key={day.date}
                        onClick={() => handleDrillDay(day.date)}
                        title="Click to open this day's single-line entries"
                        className="hover:bg-slate-800/40 transition cursor-pointer"
                      >
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="font-semibold text-white">{formatDayLabel(day.date)}</div>
                          <div className="text-[10px] font-mono text-slate-500">{day.date}</div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-indigo-300 whitespace-nowrap">
                          <div>{formatNaira(day.psRevenueKobo)}</div>
                          <div className="text-[10px] text-slate-500">{day.psCount} lines</div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-emerald-300 whitespace-nowrap">
                          <div>{formatNaira(day.snookerRevenueKobo)}</div>
                          <div className="text-[10px] text-slate-500">{day.snookerCount} lines</div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-amber-300 whitespace-nowrap">
                          <div>{formatNaira(day.coinRevenueKobo)}</div>
                          <div className="text-[10px] text-slate-500">{day.coinCount} lines</div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-purple-300 whitespace-nowrap">
                          <div>{formatNaira(day.boardRevenueKobo || 0)}</div>
                          <div className="text-[10px] text-slate-500">{day.boardCount || 0} lines</div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                          {day.coinsSold}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                          {formatNaira(day.cashKobo)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                          {formatNaira(day.posKobo)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                          {formatNaira(day.transferKobo)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-400 whitespace-nowrap">
                          {day.entryCount} / {day.receiptCount}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-white whitespace-nowrap">
                          {formatNaira(day.totalRevenueKobo)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-slate-700 bg-slate-950/80 font-mono tabular-nums text-xs font-bold">
                      <td className="py-3 px-4 text-slate-300">
                        Period Total ({dailyBreakdown.length} {dailyBreakdown.length === 1 ? 'day' : 'days'})
                      </td>
                      <td className="py-3 px-3 text-right text-indigo-300">
                        {formatNaira(psCat?.revenueKobo || 0)}
                      </td>
                      <td className="py-3 px-3 text-right text-emerald-300">
                        {formatNaira(snookerCat?.revenueKobo || 0)}
                      </td>
                      <td className="py-3 px-3 text-right text-amber-300">
                        {formatNaira(coinCat?.revenueKobo || 0)}
                      </td>
                      <td className="py-3 px-3 text-right text-purple-300">
                        {formatNaira(boardCat?.revenueKobo || 0)}
                      </td>
                      <td className="py-3 px-3 text-right text-slate-200">
                        {coinCat?.coinsTotal || 0}
                      </td>
                      <td className="py-3 px-3 text-right text-slate-300">
                        {formatNaira(summary?.byPaymentMethod.CASH || 0)}
                      </td>
                      <td className="py-3 px-3 text-right text-slate-300">
                        {formatNaira(summary?.byPaymentMethod.POS || 0)}
                      </td>
                      <td className="py-3 px-3 text-right text-slate-300">
                        {formatNaira(summary?.byPaymentMethod.BANK_TRANSFER || 0)}
                      </td>
                      <td className="py-3 px-3 text-right text-slate-300">
                        {summary?.entryCount || 0} / {summary?.receiptCount || 0}
                      </td>
                      <td className="py-3 px-4 text-right text-emerald-400">
                        {formatNaira(summary?.totalRevenueKobo || 0)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* Original Receipt Inspection Modal */}
      {inspectTxnId && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 no-print">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-lg w-full p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white">Full Receipt Reference</h3>
                <p className="text-xs text-slate-400 font-mono">
                  {inspectedTxn?.receiptNumber || 'Loading receipt...'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectTxnId(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {inspectingReceipt || !inspectedTxn ? (
              <div className="py-8 flex justify-center">
                <GameInlineLoader label="LOADING RECEIPT..." variant="pulse" />
              </div>
            ) : (
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-2 bg-slate-950 border border-slate-800 rounded-xl p-3 font-mono">
                  <div>
                    <div className="text-slate-500">Business Date</div>
                    <div className="text-white">{inspectedTxn.businessDate}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Recorded Time</div>
                    <div className="text-white">{formatLagosDateTime(inspectedTxn.timestamp)}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Cashier</div>
                    <div className="text-white">{inspectedTxn.cashierName}</div>
                  </div>
                  <div>
                    <div className="text-slate-500">Payment</div>
                    <div className="text-white">
                      {methodLabel(inspectedTxn.paymentMethod)}
                      {inspectedTxn.paymentReference ? ` (${inspectedTxn.paymentReference})` : ''}
                    </div>
                  </div>
                  {inspectedTxn.customerName && (
                    <div className="col-span-2">
                      <div className="text-slate-500">Customer / Sender</div>
                      <div className="text-white">
                        {inspectedTxn.customerName}
                        {inspectedTxn.senderName && inspectedTxn.senderName !== inspectedTxn.customerName
                          ? ` · Sender: ${inspectedTxn.senderName}`
                          : ''}
                      </div>
                    </div>
                  )}
                </div>

                <div className="border border-slate-800 rounded-xl overflow-hidden">
                  <div className="bg-slate-950 px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Receipt Line Items
                  </div>
                  <div className="divide-y divide-slate-800/80">
                    {(Array.isArray(inspectedTxn.items) && inspectedTxn.items.length > 0
                      ? inspectedTxn.items
                      : [
                          {
                            id: 'single',
                            gameId: inspectedTxn.gameId,
                            gameName: inspectedTxn.gameName,
                            gameCategory: inspectedTxn.gameCategory,
                            quantity: inspectedTxn.quantity,
                            unitPriceKobo: inspectedTxn.unitPriceKobo,
                            totalAmountKobo: inspectedTxn.totalAmountKobo,
                          },
                        ]
                    ).map((it, i) => (
                      <div key={it.id || i} className="px-3 py-2.5 flex items-center justify-between gap-2">
                        <div>
                          <div className="font-medium text-white">{it.gameName}</div>
                          <div className="text-[11px] text-slate-400 font-mono">
                            {categoryLabel(it.gameCategory)} · {it.quantity} x {formatNaira(it.unitPriceKobo)}
                          </div>
                        </div>
                        <div className="font-mono tabular-nums font-bold text-white">
                          {formatNaira(it.totalAmountKobo)}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="bg-slate-950 px-3 py-2.5 border-t border-slate-800 flex items-center justify-between font-mono tabular-nums">
                    <span className="text-slate-400 font-semibold">Combined Receipt Total</span>
                    <span className="text-emerald-400 font-bold text-sm">
                      {formatNaira(inspectedTxn.totalAmountKobo)}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
