import React, { useState, useEffect } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { CoinAllocation, CoinCompensation, CoinMovement, User, Game } from '../types/index.ts';
import { api } from '../lib/api.ts';
import { queryClient, queryKeys } from '../lib/queryClient.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { formatLagosDateTime, formatLagosDate, formatNaira } from '../lib/utils.ts';
import {
  Coins,
  PackagePlus,
  Scale,
  Zap,
  AlertTriangle,
  CheckCircle2,
  X,
  History,
  SlidersHorizontal,
  RotateCcw,
  Search,
  ChevronLeft,
  ChevronRight,
  ArrowDownLeft,
  ArrowUpRight,
  FileText
} from 'lucide-react';
import { GameCardSkeleton, GameTableSkeleton, GameDataLoadingOverlay, GameInlineLoader } from './game-ui/index.ts';

function getTodayLagos(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function CoinVaultView() {
  const { user } = useAuth();
  const isDeveloper = user?.role === 'DEVELOPER';
  const isAdmin = user?.role === 'ADMIN' || isDeveloper;
  const isAccountant = user?.role === 'ACCOUNTANT';
  const canViewFullVault = isAdmin || isAccountant;

  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Ledger tabs & pagination state
  const [activeVaultTab, setActiveVaultTab] = useState<'MOVEMENTS' | 'ALLOCATIONS' | 'COMPENSATIONS'>('MOVEMENTS');
  const [movPage, setMovPage] = useState(1);
  const [movLimit, setMovLimit] = useState(15);
  const [movType, setMovType] = useState<'ALL' | 'SALE' | 'ALLOCATION' | 'OVERRIDE' | 'LOST_VOID'>('ALL');
  const [movSearch, setMovSearch] = useState('');
  const [movStartDate, setMovStartDate] = useState('');
  const [movEndDate, setMovEndDate] = useState('');

  const [allocPage, setAllocPage] = useState(1);
  const [compPage, setCompPage] = useState(1);
  const historyPageSize = 15;

  // Allocate modal state
  const [showAllocateModal, setShowAllocateModal] = useState(false);
  const [allocCashierId, setAllocCashierId] = useState('');
  const [allocCoins, setAllocCoins] = useState('');
  const [allocNotes, setAllocNotes] = useState('');
  const [submittingAllocate, setSubmittingAllocate] = useState(false);

  // Close/count modal state
  const [closeTarget, setCloseTarget] = useState<CoinAllocation | null>(null);
  const [closeActualCount, setCloseActualCount] = useState('');
  const [closeNotes, setCloseNotes] = useState('');
  const [submittingClose, setSubmittingClose] = useState(false);

  // Lost-coin (power outage / machine fault) form state
  const [showCompModal, setShowCompModal] = useState(false);
  const [compCustomerName, setCompCustomerName] = useState('');
  const [compGameId, setCompGameId] = useState('');
  const [compGameName, setCompGameName] = useState('');
  const [compCoins, setCompCoins] = useState('1');
  const [compReason, setCompReason] = useState('');
  const [compNotes, setCompNotes] = useState('');
  const [submittingComp, setSubmittingComp] = useState(false);

  // Developer-only drawer coin override modal state
  const [showOverrideModal, setShowOverrideModal] = useState(false);
  const [overrideCoinsInput, setOverrideCoinsInput] = useState('');
  const [overrideReasonInput, setOverrideReasonInput] = useState('');
  const [submittingOverride, setSubmittingOverride] = useState(false);

  const {data: balancesQueryData, error: balancesQueryError, isLoading: balancesQueryIsLoading} = useQuery({
    queryKey: queryKeys.coinBalances(),
    queryFn: async () => (await api.coins.balances({})),
    refetchInterval: 12_000,
  });
  const movementsQuery = useQuery({
    queryKey: queryKeys.coinMovements({
      page: movPage,
      limit: movLimit,
      type: movType,
      search: movSearch,
      startDate: movStartDate,
      endDate: movEndDate,
    }),
    queryFn: () =>
      api.coins.movements({
        page: movPage,
        limit: movLimit,
        type: movType,
        search: movSearch.trim() || undefined,
        startDate: movStartDate || undefined,
        endDate: movEndDate || undefined,
      }),
    refetchInterval: 12_000,
  });
  const compQuery = useQuery({
    queryKey: queryKeys.coinCompensations(),
    queryFn: async () => (await api.coins.compensations.list({})).compensations,
    refetchInterval: 30_000,
  });
  const gamesQuery = useQuery({
    queryKey: queryKeys.games(false),
    queryFn: () => api.games.list(),
    select: res => (res.games || []).filter(g => g.category === 'COIN_GAME' && g.isActive),
  });
  const allocQuery = useQuery({
    queryKey: queryKeys.coinAllocations(),
    queryFn: async () => (await api.coins.allocations.list({})).allocations,
    enabled: canViewFullVault,
    refetchInterval: 12_000,
  });
  const cashiersQuery = useQuery({
    queryKey: queryKeys.cashiers(),
    queryFn: async () => ((await api.cashiers.list()).cashiers as unknown as User[]).filter(c => c.isActive),
    enabled: isAdmin,
    refetchInterval: 30_000,
  });


  const balances = balancesQueryData?.balances ?? [];
  const activePool = balancesQueryData?.activePool ?? null;
  const compensations = compQuery.data || [];
  const coinGames: Game[] = gamesQuery.data || [];
  const allocations: CoinAllocation[] = allocQuery.data || [];
  const cashiers = cashiersQuery.data || [];

  const movements = movementsQuery.data?.movements || [];
  const movementsTotal = movementsQuery.data?.total ?? 0;
  const movementsTotalPages = movementsQuery.data?.totalPages ?? 1;
  const movementsCounts = movementsQuery.data?.countsByCategory ?? {
    all: 0,
    sales: 0,
    allocations: 0,
    overrides: 0,
    lostVoid: 0,
  };

  // Allocation History: newest first by timestamp, each row shows its own
  // qty allocated + the running total qty after that allocation.
  const allocationHistory = React.useMemo(() => {
    const chronological = [...allocations].sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
    );
    let running = 0;
    const withTotals = chronological.map(a => {
      running += a.initialCoins || 0;
      return { ...a, runningTotalCoins: running };
    });
    return withTotals.reverse(); // newest first for display
  }, [allocations]);

  const allocTotalPages = Math.max(1, Math.ceil(allocationHistory.length / historyPageSize));
  const pagedAllocations = allocationHistory.slice(
    (allocPage - 1) * historyPageSize,
    allocPage * historyPageSize
  );

  const compTotalPages = Math.max(1, Math.ceil(compensations.length / historyPageSize));
  const pagedCompensations = compensations.slice(
    (compPage - 1) * historyPageSize,
    compPage * historyPageSize
  );
  const loading =
    balancesQueryIsLoading ||
    compQuery.isLoading ||
    gamesQuery.isLoading ||
    (canViewFullVault && allocQuery.isLoading) ||
    (isAdmin && cashiersQuery.isLoading);

  useEffect(() => {
    const err =
      balancesQueryError || compQuery.error || gamesQuery.error || allocQuery.error || cashiersQuery.error || movementsQuery.error;
    if (err) setError((err as any).message || 'Failed to load coin vault data');
  }, [balancesQueryError, compQuery.error, gamesQuery.error, allocQuery.error, cashiersQuery.error, movementsQuery.error]);

  // When a coin game is picked from the dropdown, prefill its standard coin count
  const handleCompGameSelect = (gameId: string) => {
    setCompGameId(gameId);
    const g = coinGames.find(x => x.id === gameId);
    setCompGameName(g ? g.name : '');
    if (g && g.coinsRequired > 0) setCompCoins(String(g.coinsRequired));
  };

  const openCompModal = () => {
    setCompCustomerName('');
    setCompGameId('');
    setCompGameName('');
    setCompCoins('1');
    setCompReason('');
    setCompNotes('');
    setShowCompModal(true);
  };

  const showToast = (msg: string) => {
    setSuccessMessage(msg);
    setTimeout(() => setSuccessMessage(null), 5000);
  };

  const allocateMutation = useMutation({
    mutationFn: (vars: { cashierId: string; initialCoins: number; notes?: string }) =>
      api.coins.allocations.create(vars),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['coinBalances'] });
      queryClient.invalidateQueries({ queryKey: ['coinAllocations'] });
      queryClient.invalidateQueries({ queryKey: ['coinMovements'] });
    },
    onError: (err: any) => setError(err.message || 'Failed to allocate coins'),
  });

  const handleAllocate = async (e: React.FormEvent) => {
    e.preventDefault();
    const coins = parseInt(allocCoins, 10);
    if (!allocCashierId || !Number.isFinite(coins) || coins < 1) {
      setError('Select a cashier and enter a valid number of coins.');
      return;
    }
    try {
      setSubmittingAllocate(true);
      setError(null);
      const res = await allocateMutation.mutateAsync({
        cashierId: allocCashierId,
        initialCoins: coins,
        notes: allocNotes.trim() || undefined,
      });
      showToast(`${coins} coins allocated to ${res.allocation.cashierName}.`);
      setShowAllocateModal(false);
      setAllocCashierId('');
      setAllocCoins('');
      setAllocNotes('');
    } catch {
      // surfaced through onError
    } finally {
      setSubmittingAllocate(false);
    }
  };

  const closeAllocationMutation = useMutation({
    mutationFn: (vars: { allocationId: string; actualRemainingCoins: number; notes?: string }) =>
      api.coins.allocations.close(vars.allocationId, {
        actualRemainingCoins: vars.actualRemainingCoins,
        notes: vars.notes,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['coinBalances'] });
      queryClient.invalidateQueries({ queryKey: ['coinAllocations'] });
      queryClient.invalidateQueries({ queryKey: ['coinMovements'] });
      queryClient.invalidateQueries({ queryKey: ['reconciliation'] });
    },
    onError: (err: any) => setError(err.message || 'Failed to close allocation'),
  });

  const handleCloseAllocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!closeTarget) return;
    const actual = parseInt(closeActualCount, 10);
    if (!Number.isFinite(actual) || actual < 0) {
      setError('Enter the physical coin count (0 or more).');
      return;
    }
    try {
      setSubmittingClose(true);
      setError(null);
      const res = await closeAllocationMutation.mutateAsync({
        allocationId: closeTarget.id,
        actualRemainingCoins: actual,
        notes: closeNotes.trim() || undefined,
      });
      const disc = res.discrepancyCoins;
      showToast(
        disc === 0
          ? `Coin float for ${closeTarget.cashierName} is perfectly balanced (${actual} counted).`
          : disc < 0
          ? `SHORTAGE: ${Math.abs(disc)} coin(s) missing for ${closeTarget.cashierName}. Recorded in audit trail.`
          : `OVERAGE: ${disc} extra coin(s) for ${closeTarget.cashierName}. Recorded in audit trail.`
      );
      setCloseTarget(null);
      setCloseActualCount('');
      setCloseNotes('');
    } catch {
      // surfaced through onError
    } finally {
      setSubmittingClose(false);
    }
  };

  const compensationMutation = useMutation({
    mutationFn: (vars: {
      customerName: string;
      gameId: string;
      gameName: string;
      coinsIssued: number;
      reason: string;
      notes?: string;
    }) => api.coins.compensations.create(vars),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['coinBalances'] });
      queryClient.invalidateQueries({ queryKey: ['coinCompensations'] });
      queryClient.invalidateQueries({ queryKey: ['coinMovements'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (err: any) => setError(err.message || 'Failed to record lost coins'),
  });

  const handleCompensation = async (e: React.FormEvent) => {
    e.preventDefault();
    const coins = parseInt(compCoins, 10);
    if (!compCustomerName.trim() || !compGameId || !Number.isFinite(coins) || coins < 1 || !compReason.trim()) {
      setError('Fill in customer name, game, number of coins and what happened.');
      return;
    }
    try {
      setSubmittingComp(true);
      setError(null);
      await compensationMutation.mutateAsync({
        customerName: compCustomerName.trim(),
        gameId: compGameId,
        gameName: compGameName.trim(),
        coinsIssued: coins,
        reason: compReason.trim(),
        notes: compNotes.trim() || undefined,
      });
      showToast(`${coins} lost coin(s) recorded for ${compCustomerName.trim()}. Deducted from the float.`);
      setShowCompModal(false);
      setCompCustomerName('');
      setCompGameId('');
      setCompGameName('');
      setCompCoins('1');
      setCompReason('');
      setCompNotes('');
    } catch {
      // surfaced through onError
    } finally {
      setSubmittingComp(false);
    }
  };

  const overrideMutation = useMutation({
    mutationFn: (vars: { coins: number; reason?: string }) => api.coins.overrideRemaining(vars),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['coinBalances'] });
      queryClient.invalidateQueries({ queryKey: ['coinAllocations'] });
      queryClient.invalidateQueries({ queryKey: ['coinMovements'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (err: any) => setError(err.message || 'Failed to override drawer coins'),
  });

  const clearOverrideMutation = useMutation({
    mutationFn: () => api.coins.clearOverride(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['coinBalances'] });
      queryClient.invalidateQueries({ queryKey: ['coinAllocations'] });
      queryClient.invalidateQueries({ queryKey: ['coinMovements'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['settings'] });
    },
    onError: (err: any) => setError(err.message || 'Failed to clear coin override'),
  });

  const openOverrideModal = () => {
    setOverrideCoinsInput(activePool ? String(activePool.remainingCoins) : '0');
    setOverrideReasonInput('');
    setError(null);
    setShowOverrideModal(true);
  };

  const handleOverrideSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseInt(overrideCoinsInput, 10);
    if (!Number.isInteger(parsed) || parsed < 0 || String(parsed) !== overrideCoinsInput.trim()) {
      setError('Enter a valid whole number of coins (0 or more).');
      return;
    }
    try {
      setSubmittingOverride(true);
      setError(null);
      await overrideMutation.mutateAsync({
        coins: parsed,
        reason: overrideReasonInput.trim() || undefined,
      });
      showToast(`Drawer coins overridden to ${parsed} coin(s). All cashiers & balances updated.`);
      setShowOverrideModal(false);
      setOverrideCoinsInput('');
      setOverrideReasonInput('');
    } catch {
      // surfaced through onError
    } finally {
      setSubmittingOverride(false);
    }
  };

  const handleClearOverride = async () => {
    try {
      setSubmittingOverride(true);
      setError(null);
      const res = await clearOverrideMutation.mutateAsync();
      showToast(`Manual override cleared. Drawer reverted to calculated count (${res.activePool.remainingCoins} coins).`);
    } catch {
      // surfaced through onError
    } finally {
      setSubmittingOverride(false);
    }
  };

  const todayStr = getTodayLagos();
  const openAllocationsToday = allocations.filter(a => a.status === 'ACTIVE' && a.businessDate === todayStr);

  return (
    <div className="space-y-6">
      {/* HEADER */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
            <Coins className="w-6 h-6 text-amber-400" />
            {isAdmin ? 'Coin Vault & Float Accountability' : 'My Coin Float'}
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {isAdmin
              ? 'Bulk coin allocations to cashiers · sales deductions · power-loss compensation · shortage/theft detection'
              : 'Your allocated coin float for this shift · report lost coins from power outages or machine faults'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isDeveloper && (
            <button
              type="button"
              onClick={openOverrideModal}
              className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-white rounded-xl text-xs font-semibold flex items-center gap-2 transition cursor-pointer shadow-sm shadow-indigo-600/30"
              title="Developer Only: Manually override remaining coins in the physical drawer"
            >
              <SlidersHorizontal className="w-4 h-4" />
              Override Drawer Coins
            </button>
          )}
          {isAdmin && (
            <button
              type="button"
              onClick={() => setShowAllocateModal(true)}
              className="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-xl text-xs font-semibold flex items-center gap-2 transition cursor-pointer shadow-sm shadow-amber-600/30"
            >
              <PackagePlus className="w-4 h-4" />
              Allocate Coins
            </button>
          )}
          <button
            type="button"
            onClick={openCompModal}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold flex items-center gap-2 transition cursor-pointer"
          >
            <Zap className="w-4 h-4 text-amber-400" />
            Report Lost Coins (Power Outage)
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-red-950/60 border border-red-800 rounded-xl flex items-center gap-3 text-red-200 text-sm">
          <AlertTriangle className="w-5 h-5 text-red-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {successMessage && (
        <div className="p-4 bg-emerald-950/60 border border-emerald-800 rounded-xl flex items-center gap-3 text-emerald-200 text-sm">
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          <span>{successMessage}</span>
        </div>
      )}

      {/* SHARED PHYSICAL COIN POOL — Crystal-clear balance math & sold/override transparency */}
      {!loading && activePool && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-5">
          {/* Top row: Pool status + Remaining Drawer Balance + Dev Override controls */}
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <Coins className="w-4 h-4 text-amber-400 shrink-0" />
                <h3 className="text-sm font-bold text-white">
                  Physical Coin Drawer Balance
                </h3>
                <span className="text-xs text-slate-400">
                  · {activePool.isOverridden ? 'Anchored by Developer Override' : `${activePool.activeCount} active allocation(s)`}
                </span>
              </div>

              {activePool.isOverridden && activePool.override ? (
                <div className="text-xs text-slate-300 space-y-1">
                  <p>
                    Override anchored drawer to{' '}
                    <strong className="font-mono text-indigo-300">{activePool.override.coins} coins</strong>
                    {' '}(was <span className="font-mono text-slate-400">{activePool.override.previousCoins}</span>, adjusted{' '}
                    <span className="font-mono text-amber-300">
                      {activePool.override.coins - activePool.override.previousCoins >= 0 ? '+' : ''}
                      {activePool.override.coins - activePool.override.previousCoins}
                    </span>
                    ) on <span className="font-mono text-slate-200">{formatLagosDateTime(activePool.override.setAt)}</span> by{' '}
                    <strong className="text-white">{activePool.override.setByName}</strong>.
                  </p>
                  {activePool.override.reason && (
                    <p className="text-[11px] text-slate-400">
                      Note: &ldquo;{activePool.override.reason}&rdquo; · Without override, automatic pool count would be{' '}
                      <span className="font-mono text-slate-300">{activePool.calculatedRemainingBeforeOverride ?? 0} coins</span>.
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-xs text-slate-400">
                  {activePool.poolStartAt
                    ? `Active pool running continuously since ${formatLagosDateTime(activePool.poolStartAt)} · Never resets at midnight.`
                    : 'No active coin allocations yet · Allocate coins to begin tracking.'}
                </p>
              )}
            </div>

            <div className="flex items-center gap-3 self-start lg:self-auto shrink-0">
              <div className="bg-slate-950 border border-slate-800 rounded-xl px-5 py-2.5 text-center">
                <span className="text-[11px] text-slate-400 block">Remaining in Drawer Now</span>
                <span className={`text-3xl font-bold font-mono tabular-nums ${activePool.remainingCoins <= 0 ? 'text-rose-400' : 'text-amber-300'}`}>
                  {activePool.remainingCoins}
                </span>
              </div>
              {isDeveloper && (
                <div className="flex flex-col gap-1.5">
                  <button
                    type="button"
                    onClick={openOverrideModal}
                    className="px-3 py-1.5 bg-indigo-600/20 hover:bg-indigo-600/30 border border-indigo-500/40 text-indigo-200 rounded-lg text-[11px] font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 text-indigo-400" />
                    Edit Count
                  </button>
                  {activePool.isOverridden && (
                    <button
                      type="button"
                      disabled={submittingOverride}
                      onClick={handleClearOverride}
                      title={`Revert to automatic calculation (${activePool.calculatedRemainingBeforeOverride ?? 0} coins)`}
                      className="px-3 py-1.5 bg-slate-950 hover:bg-slate-800 border border-slate-700 text-slate-300 rounded-lg text-[11px] font-semibold flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
                    >
                      <RotateCcw className="w-3 h-3 text-slate-400" />
                      Revert ({activePool.calculatedRemainingBeforeOverride ?? 0})
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Step-by-step Drawer Math (shows EXACTLY how Remaining Now is calculated) */}
          <div className="border-t border-slate-800 pt-4">
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <span className="text-xs font-semibold text-slate-300">
                {activePool.isOverridden && activePool.override
                  ? `How Drawer Balance is Calculated (Since Override on ${formatLagosDateTime(activePool.override.setAt)})`
                  : activePool.poolStartAt
                  ? `How Drawer Balance is Calculated (Active Pool Since ${formatLagosDateTime(activePool.poolStartAt)})`
                  : 'How Drawer Balance is Calculated'}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
              {activePool.isOverridden && activePool.override ? (
                <>
                  <div className="bg-slate-950 border border-slate-800/80 rounded-xl px-3.5 py-2.5">
                    <span className="text-[11px] text-slate-400 block">Override Start</span>
                    <span className="text-base font-bold font-mono tabular-nums text-indigo-300">
                      {activePool.override.coins}
                    </span>
                  </div>
                  <div className="bg-slate-950 border border-slate-800/80 rounded-xl px-3.5 py-2.5">
                    <span className="text-[11px] text-slate-400 block">+ New Allocations</span>
                    <span className="text-base font-bold font-mono tabular-nums text-slate-200">
                      +{Math.max(0, activePool.totalAllocated - activePool.override.coins)}
                    </span>
                  </div>
                </>
              ) : (
                <div className="bg-slate-950 border border-slate-800/80 rounded-xl px-3.5 py-2.5 col-span-2 sm:col-span-2">
                  <span className="text-[11px] text-slate-400 block">+ Allocated to Pool</span>
                  <span className="text-base font-bold font-mono tabular-nums text-slate-200">
                    +{activePool.totalAllocated}
                  </span>
                </div>
              )}

              <div className="bg-slate-950 border border-slate-800/80 rounded-xl px-3.5 py-2.5">
                <span className="text-[11px] text-slate-400 block">
                  {activePool.isOverridden ? '− Sold (After Override)' : '− Sold (In Pool)'}
                </span>
                <span className="text-base font-bold font-mono tabular-nums text-emerald-400">
                  −{activePool.totalSold}
                </span>
              </div>

              <div className="bg-slate-950 border border-slate-800/80 rounded-xl px-3.5 py-2.5">
                <span className="text-[11px] text-slate-400 block">− Void / Outage Lost</span>
                <span className="text-base font-bold font-mono tabular-nums text-amber-400">
                  −{activePool.totalVoidedLost + activePool.totalCompensated}
                </span>
                {(activePool.totalVoidedLost > 0 || activePool.totalCompensated > 0) && (
                  <span className="text-[10px] text-slate-500 font-mono block">
                    {activePool.totalVoidedLost} void · {activePool.totalCompensated} outage
                  </span>
                )}
              </div>

              <div className="bg-slate-950 border border-amber-500/30 rounded-xl px-3.5 py-2.5">
                <span className="text-[11px] text-amber-300/80 block">= Remaining Now</span>
                <span className="text-base font-bold font-mono tabular-nums text-amber-300">
                  {activePool.remainingCoins}
                </span>
              </div>
            </div>
          </div>

          {/* 3-Period Coin Sales Clarity Bar: Today vs Active Window vs All-Time */}
          <div className="border-t border-slate-800 pt-4 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
              <div>
                <span className="text-[11px] text-slate-400 block">Sold Today</span>
                <span className="text-[11px] text-slate-500">
                  +{activePool.todayAllocatedCoins ?? 0} allocated today
                </span>
              </div>
              <span className="text-lg font-bold font-mono tabular-nums text-white">
                {activePool.todaySoldCoins ?? 0} coins
              </span>
            </div>

            <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
              <div>
                <span className="text-[11px] text-slate-400 block">
                  {activePool.isOverridden ? 'Sold in Open Pool (Before + After)' : 'Sold Since Pool Start'}
                </span>
                <span className="text-[11px] text-slate-500">
                  {activePool.poolStartAt
                    ? `Since ${formatLagosDate(activePool.poolStartAt)}`
                    : 'Current open cycle'}
                </span>
              </div>
              <span className="text-lg font-bold font-mono tabular-nums text-emerald-400">
                {activePool.poolSoldCoins ?? activePool.totalSold} coins
              </span>
            </div>

            <div className="bg-slate-950/70 border border-slate-800/80 rounded-xl px-4 py-3 flex items-center justify-between gap-2">
              <div>
                <span className="text-[11px] text-slate-400 block">All-Time Total Sold</span>
                <span className="text-[11px] text-slate-500">
                  {activePool.allTimeAllocatedCoins ?? 0} coins ever allocated
                </span>
              </div>
              <span className="text-lg font-bold font-mono tabular-nums text-indigo-300">
                {activePool.allTimeSoldCoins ?? 0} coins
              </span>
            </div>
          </div>

          {activePool.remainingCoins === 0 && activePool.activeCount === 0 && !activePool.isOverridden && isAdmin && (
            <button
              type="button"
              onClick={() => setShowAllocateModal(true)}
              className="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-xl text-xs font-semibold flex items-center gap-2 transition cursor-pointer"
            >
              <PackagePlus className="w-4 h-4" />
              No active float — allocate coins now
            </button>
          )}
        </div>
      )}

      {loading ? (
        <div className="space-y-6">
          <GameCardSkeleton count={3} columns="grid-cols-1 md:grid-cols-2 lg:grid-cols-3" />
          <GameTableSkeleton
            rows={5}
            cols={5}
            title="AUDITING PHYSICAL COIN VAULT FLOAT"
            subtitle="Syncing token hoppers, allocations, sales deductions, and lost token logs..."
          />
        </div>
      ) : (
        <>
          {/* BALANCE CARDS */}
          {balances.length === 0 ? (
            <div className="p-10 bg-slate-900 border border-slate-800 rounded-2xl text-center text-slate-400 text-sm">
              <Coins className="w-8 h-8 mx-auto mb-3 text-slate-600" />
              {isAdmin
                ? 'No cashier accounts yet. Create a cashier first, then allocate coins to them.'
                : 'No coin float has been allocated to you today. Ask the admin to allocate coins.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {balances.map(b => {
                const isShort = b.expectedRemainingCoins < 0;
                const hasDiscrepancy = b.discrepancyCoins !== undefined && b.discrepancyCoins !== 0;
                const activeAlloc = openAllocationsToday.find(a => a.cashierId === b.cashierId);
                return (
                  <div
                    key={b.cashierId}
                    className={`p-5 rounded-2xl border flex flex-col justify-between ${
                      isShort
                        ? 'bg-red-950/30 border-red-800/70'
                        : hasDiscrepancy
                        ? 'bg-amber-950/20 border-amber-800/60'
                        : 'bg-slate-900 border-slate-800'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between mb-3">
                        <div className="flex items-center gap-2.5">
                          <div className="w-9 h-9 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center font-bold text-sm">
                            {b.cashierName.charAt(0)}
                          </div>
                          <div>
                            <h3 className="font-bold text-white text-sm">{b.cashierName}</h3>
                            <span className="text-[10px] text-slate-500 font-mono">{b.businessDate}</span>
                          </div>
                        </div>
                        {isShort && (
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-red-500/15 text-red-400 border border-red-500/30 flex items-center gap-1">
                            <AlertTriangle className="w-3 h-3" /> Short
                          </span>
                        )}
                      </div>

                      {/* Big expected remaining */}
                      <div className="bg-slate-950 border border-slate-800/80 rounded-xl p-3.5 mb-3 text-center">
                        <span className="text-[10px] uppercase tracking-wider text-slate-400 block mb-0.5">
                          Expected Coins in Drawer
                        </span>
                        <span className={`text-3xl font-bold font-mono ${isShort ? 'text-red-400' : 'text-amber-300'}`}>
                          {b.expectedRemainingCoins}
                        </span>
                      </div>

                      {/* Breakdown */}
                      <div className="space-y-1.5 text-xs">
                        <div className="flex justify-between">
                          <span className="text-slate-400">Given</span>
                          <span className="font-mono text-slate-200">{b.allocatedCoins}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-400">Sold (coin games)</span>
                          <span className="font-mono text-emerald-400">−{b.soldCoins}</span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-400">Lost in voided sales</span>
                          <span className="font-mono text-orange-400">−{b.voidedLostCoins ?? 0}</span>
                        </div>
                        {(b.voidedReturnedCoins ?? 0) > 0 && (
                          <div className="flex justify-between">
                            <span className="text-slate-400">Returned via void</span>
                            <span className="font-mono text-emerald-400">+{b.voidedReturnedCoins}</span>
                          </div>
                        )}
                        <div className="flex justify-between">
                          <span className="text-slate-400">Lost coins</span>
                          <span className="font-mono text-amber-400">−{b.compensatedCoins}</span>
                        </div>

                        {b.actualRemainingCoins !== undefined && (
                          <>
                            <div className="border-t border-slate-800 pt-1.5 mt-1.5 flex justify-between">
                              <span className="text-slate-300 font-semibold">Physically counted</span>
                              <span className="font-mono text-white font-bold">{b.actualRemainingCoins}</span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-slate-300 font-semibold">Discrepancy</span>
                              <span
                                className={`font-mono font-bold ${
                                  (b.discrepancyCoins || 0) < 0 ? 'text-red-400' : (b.discrepancyCoins || 0) > 0 ? 'text-amber-400' : 'text-emerald-400'
                                }`}
                              >
                                {(b.discrepancyCoins || 0) > 0 ? '+' : ''}
                                {b.discrepancyCoins} coin(s)
                              </span>
                            </div>
                          </>
                        )}
                      </div>
                    </div>

                    {isAdmin && activeAlloc && (
                      <button
                        type="button"
                        onClick={() => { setCloseTarget(activeAlloc); setCloseActualCount(''); setCloseNotes(''); }}
                        className="mt-4 w-full py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition cursor-pointer"
                      >
                        <Scale className="w-3.5 h-3.5 text-indigo-400" />
                        Close Shift & Count Physical Coins
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* =====================================================================
              REWORKED COIN VAULT LEDGER: UNIFIED MOVEMENTS + ALLOCATIONS + LOST COINS
              With search, type filters, date range, and full pagination
             ===================================================================== */}
          <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
            {/* Section Header + Tabs */}
            <div className="p-4 sm:p-5 border-b border-slate-800 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <History className="w-4 h-4 text-amber-400" />
                  Coin Vault Ledger &amp; History
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Step-by-step record of every coin allocated, sold, lost, voided, or overridden — with exact running drawer balance.
                </p>
              </div>

              <div className="flex items-center gap-1 p-1 bg-slate-950 border border-slate-800 rounded-xl self-start lg:self-auto overflow-x-auto max-w-full">
                <button
                  type="button"
                  onClick={() => setActiveVaultTab('MOVEMENTS')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition whitespace-nowrap shrink-0 cursor-pointer ${
                    activeVaultTab === 'MOVEMENTS'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  All Movements ({movementsCounts.all})
                </button>
                {canViewFullVault && (
                  <button
                    type="button"
                    onClick={() => setActiveVaultTab('ALLOCATIONS')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition whitespace-nowrap shrink-0 cursor-pointer ${
                      activeVaultTab === 'ALLOCATIONS'
                        ? 'bg-amber-600 text-white'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Allocations ({allocationHistory.length})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setActiveVaultTab('COMPENSATIONS')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition whitespace-nowrap shrink-0 cursor-pointer ${
                    activeVaultTab === 'COMPENSATIONS'
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Outage / Lost ({compensations.length})
                </button>
              </div>
            </div>

            {/* TAB 1: UNIFIED COIN MOVEMENT LEDGER */}
            {activeVaultTab === 'MOVEMENTS' && (
              <div>
                {/* Filters Bar */}
                <div className="p-4 border-b border-slate-800/80 bg-slate-950/40 space-y-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(
                      [
                        { key: 'ALL', label: `All (${movementsCounts.all})` },
                        { key: 'SALE', label: `Sales (${movementsCounts.sales})` },
                        { key: 'ALLOCATION', label: `Allocations (${movementsCounts.allocations})` },
                        { key: 'OVERRIDE', label: `Overrides (${movementsCounts.overrides})` },
                        { key: 'LOST_VOID', label: `Lost & Voided (${movementsCounts.lostVoid})` },
                      ] as const
                    ).map(tab => (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => {
                          setMovType(tab.key);
                          setMovPage(1);
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer whitespace-nowrap ${
                          movType === tab.key
                            ? 'bg-slate-800 text-white border border-slate-700'
                            : 'text-slate-400 hover:text-white border border-transparent'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                    <div className="relative lg:col-span-2">
                      <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={movSearch}
                        onChange={e => {
                          setMovSearch(e.target.value);
                          setMovPage(1);
                        }}
                        placeholder="Search receipt, game, customer, cashier, or note..."
                        className="w-full min-w-0 bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:border-indigo-500 outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2 min-w-0">
                      <input
                        type="date"
                        aria-label="From Date"
                        value={movStartDate}
                        onChange={e => {
                          setMovStartDate(e.target.value);
                          setMovPage(1);
                        }}
                        className="w-full min-w-0 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-xs text-slate-300 font-mono outline-none"
                      />
                      <input
                        type="date"
                        aria-label="To Date"
                        value={movEndDate}
                        onChange={e => {
                          setMovEndDate(e.target.value);
                          setMovPage(1);
                        }}
                        className="w-full min-w-0 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-xs text-slate-300 font-mono outline-none"
                      />
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <select
                        aria-label="Rows per page"
                        value={movLimit}
                        onChange={e => {
                          setMovLimit(Number(e.target.value));
                          setMovPage(1);
                        }}
                        className="w-full min-w-0 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-2 text-xs text-slate-300 outline-none"
                      >
                        <option value={15}>15 rows / page</option>
                        <option value={25}>25 rows / page</option>
                        <option value={50}>50 rows / page</option>
                      </select>
                      {(movType !== 'ALL' || movSearch || movStartDate || movEndDate) && (
                        <button
                          type="button"
                          onClick={() => {
                            setMovType('ALL');
                            setMovSearch('');
                            setMovStartDate('');
                            setMovEndDate('');
                            setMovPage(1);
                          }}
                          className="px-3 py-2 rounded-xl border border-slate-800 text-xs text-indigo-400 hover:text-indigo-300 font-semibold whitespace-nowrap cursor-pointer"
                        >
                          Reset
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {movementsQuery.isLoading ? (
                  <div className="p-4">
                    <GameTableSkeleton
                      rows={6}
                      cols={5}
                      title="LOADING COIN MOVEMENT LEDGER"
                      subtitle="Tracing allocations, sales, overrides, and drawer running balances..."
                    />
                  </div>
                ) : movements.length === 0 ? (
                  <div className="py-12 px-4 text-center text-slate-400 text-xs space-y-2">
                    <FileText className="w-8 h-8 text-slate-600 mx-auto" />
                    <p className="font-semibold text-slate-300">No coin movements found matching your filters</p>
                    <p>Try clearing filters or allocating coins to get started.</p>
                  </div>
                ) : (
                  <>
                    {/* Mobile Cards View */}
                    <div className="md:hidden divide-y divide-slate-800/80 p-3 space-y-2.5">
                      {movements.map((m: CoinMovement) => {
                        const typeLabel =
                          m.type === 'ALLOCATION'
                            ? 'Allocation'
                            : m.type === 'ALLOCATION_CLOSED'
                            ? 'Shift Closed'
                            : m.type === 'SALE'
                            ? 'Coin Sale'
                            : m.type === 'OVERRIDE'
                            ? 'Dev Override'
                            : m.type === 'OVERRIDE_CLEARED'
                            ? 'Override Cleared'
                            : m.type === 'COMPENSATION'
                            ? 'Outage / Lost'
                            : m.type === 'VOID_RETURNED'
                            ? 'Void (Returned)'
                            : 'Void (Lost)';

                        const typeColor =
                          m.type === 'ALLOCATION'
                            ? 'text-emerald-400'
                            : m.type === 'SALE'
                            ? 'text-sky-400'
                            : m.type === 'OVERRIDE' || m.type === 'OVERRIDE_CLEARED'
                            ? 'text-indigo-300'
                            : m.type === 'VOID_RETURNED' || m.type === 'ALLOCATION_CLOSED'
                            ? 'text-slate-400'
                            : 'text-amber-400';

                        const deltaColor =
                          m.type === 'OVERRIDE' || m.type === 'OVERRIDE_CLEARED'
                            ? 'text-indigo-300'
                            : m.coinsDelta > 0
                            ? 'text-emerald-400'
                            : m.coinsDelta < 0
                            ? 'text-rose-400'
                            : 'text-slate-400';

                        return (
                          <div key={m.id} className="bg-slate-950 border border-slate-800/90 rounded-xl p-3.5 space-y-2 text-xs">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 text-[11px] font-semibold">
                                  <span className={typeColor}>{typeLabel}</span>
                                  <span className="text-slate-600">·</span>
                                  <span className="text-slate-400 font-mono">{formatLagosDateTime(m.timestamp)}</span>
                                </div>
                                <p className="font-semibold text-white mt-0.5 leading-snug">{m.title}</p>
                              </div>
                              <div className="text-right shrink-0">
                                <span className={`font-mono tabular-nums font-bold text-sm block ${deltaColor}`}>
                                  {m.displayDelta}
                                </span>
                                <span className="text-[11px] font-mono tabular-nums text-slate-400 block">
                                  Bal: {m.runningDrawerBalance}
                                </span>
                              </div>
                            </div>
                            {m.details && (
                              <p className="text-[11px] text-slate-400">{m.details}</p>
                            )}
                            <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1.5 border-t border-slate-800/60">
                              <span>
                                {m.cashierName ? `Staff: ${m.cashierName}` : m.actorName ? `By: ${m.actorName}` : 'Drawer'}
                                {m.actorName && m.cashierName && m.actorName !== m.cashierName ? ` · By ${m.actorName}` : ''}
                              </span>
                              {m.amountKobo !== undefined && (
                                <span className="font-mono tabular-nums text-emerald-400 font-semibold">
                                  {formatNaira(m.amountKobo)}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Desktop Table View */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-left text-xs min-w-[780px]">
                        <thead>
                          <tr className="bg-slate-950/70 border-b border-slate-800 text-slate-400">
                            <th className="py-3 px-4 font-semibold whitespace-nowrap">Date &amp; Time</th>
                            <th className="py-3 px-4 font-semibold whitespace-nowrap">Movement Type</th>
                            <th className="py-3 px-4 font-semibold">Entry Details</th>
                            <th className="py-3 px-4 font-semibold whitespace-nowrap">Staff / Actor</th>
                            <th className="py-3 px-4 font-semibold text-right whitespace-nowrap">Coin Change</th>
                            <th className="py-3 px-4 font-semibold text-right whitespace-nowrap">Drawer After</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {movements.map((m: CoinMovement) => {
                            const typeLabel =
                              m.type === 'ALLOCATION'
                                ? 'Allocation'
                                : m.type === 'ALLOCATION_CLOSED'
                                ? 'Shift Closed'
                                : m.type === 'SALE'
                                ? 'Coin Sale'
                                : m.type === 'OVERRIDE'
                                ? 'Dev Override'
                                : m.type === 'OVERRIDE_CLEARED'
                                ? 'Override Cleared'
                                : m.type === 'COMPENSATION'
                                ? 'Outage / Lost'
                                : m.type === 'VOID_RETURNED'
                                ? 'Void (Returned)'
                                : 'Void (Lost)';

                            const typeColor =
                              m.type === 'ALLOCATION'
                                ? 'text-emerald-400'
                                : m.type === 'SALE'
                                ? 'text-sky-400'
                                : m.type === 'OVERRIDE' || m.type === 'OVERRIDE_CLEARED'
                                ? 'text-indigo-300'
                                : m.type === 'VOID_RETURNED' || m.type === 'ALLOCATION_CLOSED'
                                ? 'text-slate-400'
                                : 'text-amber-400';

                            const deltaColor =
                              m.type === 'OVERRIDE' || m.type === 'OVERRIDE_CLEARED'
                                ? 'text-indigo-300'
                                : m.coinsDelta > 0
                                ? 'text-emerald-400'
                                : m.coinsDelta < 0
                                ? 'text-rose-400'
                                : 'text-slate-400';

                            return (
                              <tr key={m.id} className="hover:bg-slate-800/35 transition">
                                <td className="py-2.5 px-4 text-slate-300 font-mono tabular-nums whitespace-nowrap">
                                  <div>{formatLagosDateTime(m.timestamp)}</div>
                                  {m.businessDate !== m.timestamp.slice(0, 10) && (
                                    <div className="text-[10px] text-amber-300">
                                      Sales Date: {m.businessDate}
                                    </div>
                                  )}
                                </td>
                                <td className={`py-2.5 px-4 font-semibold whitespace-nowrap ${typeColor}`}>
                                  <span className="inline-flex items-center gap-1.5">
                                    {m.type === 'ALLOCATION' && <ArrowDownLeft className="w-3.5 h-3.5" />}
                                    {m.type === 'SALE' && <ArrowUpRight className="w-3.5 h-3.5" />}
                                    {(m.type === 'OVERRIDE' || m.type === 'OVERRIDE_CLEARED') && <SlidersHorizontal className="w-3.5 h-3.5" />}
                                    {(m.type === 'COMPENSATION' || m.type === 'VOID_LOST') && <Zap className="w-3.5 h-3.5" />}
                                    {typeLabel}
                                  </span>
                                </td>
                                <td className="py-2.5 px-4 max-w-[360px]">
                                  <div className="font-medium text-white truncate" title={m.title}>
                                    {m.title}
                                  </div>
                                  {(m.details || m.amountKobo !== undefined) && (
                                    <div className="text-[11px] text-slate-400 truncate" title={m.details}>
                                      {m.details}
                                      {m.amountKobo !== undefined && (
                                        <span className="text-emerald-400 font-mono tabular-nums font-semibold">
                                          {m.details ? ' · ' : ''}{formatNaira(m.amountKobo)}
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </td>
                                <td className="py-2.5 px-4 text-slate-300 whitespace-nowrap">
                                  <div>{m.cashierName || m.actorName || 'System'}</div>
                                  {m.actorName && m.cashierName && m.actorName !== m.cashierName && (
                                    <div className="text-[10px] text-slate-500">By: {m.actorName}</div>
                                  )}
                                </td>
                                <td className={`py-2.5 px-4 text-right font-mono tabular-nums font-bold whitespace-nowrap ${deltaColor}`}>
                                  {m.displayDelta}
                                </td>
                                <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                                  {m.type === 'OVERRIDE' || m.type === 'OVERRIDE_CLEARED' ? (
                                    <span className="text-indigo-300 font-bold">
                                      {m.beforeBalance} → {m.runningDrawerBalance}
                                    </span>
                                  ) : (
                                    <span className="text-amber-300 font-semibold">
                                      {m.runningDrawerBalance}
                                    </span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Pagination Bar */}
                    <div className="p-3.5 sm:p-4 bg-slate-950/70 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-slate-400">
                      <div>
                        Showing{' '}
                        <strong className="text-white font-mono tabular-nums">
                          {(movPage - 1) * movLimit + 1}–{Math.min(movPage * movLimit, movementsTotal)}
                        </strong>{' '}
                        of <strong className="text-white font-mono tabular-nums">{movementsTotal}</strong> movement{movementsTotal === 1 ? '' : 's'}
                      </div>
                      <div className="flex items-center gap-2 self-end sm:self-auto">
                        <button
                          type="button"
                          disabled={movPage <= 1}
                          onClick={() => setMovPage(p => Math.max(1, p - 1))}
                          className="px-3 py-1.5 rounded-lg border border-slate-800 hover:bg-slate-800 disabled:opacity-40 transition flex items-center gap-1 min-h-[36px] cursor-pointer"
                        >
                          <ChevronLeft className="w-4 h-4" />
                          <span>Prev</span>
                        </button>
                        <span className="font-mono tabular-nums px-2 text-white font-semibold">
                          {movPage} / {movementsTotalPages}
                        </span>
                        <button
                          type="button"
                          disabled={movPage >= movementsTotalPages}
                          onClick={() => setMovPage(p => Math.min(movementsTotalPages, p + 1))}
                          className="px-3 py-1.5 rounded-lg border border-slate-800 hover:bg-slate-800 disabled:opacity-40 transition flex items-center gap-1 min-h-[36px] cursor-pointer"
                        >
                          <span>Next</span>
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* TAB 2: ALLOCATION HISTORY (Paginated) */}
            {activeVaultTab === 'ALLOCATIONS' && canViewFullVault && (
              <div>
                {allocationHistory.length === 0 ? (
                  <div className="py-12 px-4 text-center text-slate-400 text-xs space-y-2">
                    <PackagePlus className="w-8 h-8 text-slate-600 mx-auto" />
                    <p className="font-semibold text-slate-300">No bulk coin allocations recorded yet</p>
                  </div>
                ) : (
                  <>
                    {/* Mobile Cards View */}
                    <div className="sm:hidden p-3 space-y-2.5">
                      {pagedAllocations.map(a => (
                        <div key={a.id} className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-2 text-xs">
                          <div className="flex items-start justify-between">
                            <div>
                              <span className="font-bold text-white block">{a.cashierName}</span>
                              <span className="text-[11px] text-slate-400 font-mono">{formatLagosDateTime(a.timestamp)}</span>
                            </div>
                            <div className="text-right">
                              <span className="font-mono tabular-nums text-amber-300 font-bold text-sm block">
                                +{a.initialCoins} coins
                              </span>
                              <span className="text-[11px] text-slate-400 font-mono tabular-nums block">
                                Cumulative: {(a as any).runningTotalCoins}
                              </span>
                            </div>
                          </div>
                          <div className="flex items-center justify-between text-[11px] pt-1.5 border-t border-slate-800/60 text-slate-400">
                            <span>By: {a.allocatedByName} · {a.status}</span>
                            {a.actualRemainingCoins !== undefined && (
                              <span className={`font-mono tabular-nums font-semibold ${
                                (a.discrepancyCoins || 0) < 0 ? 'text-rose-400' : (a.discrepancyCoins || 0) > 0 ? 'text-amber-400' : 'text-emerald-400'
                              }`}>
                                Counted: {a.actualRemainingCoins} ({(a.discrepancyCoins || 0) > 0 ? '+' : ''}{a.discrepancyCoins})
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Desktop Table View */}
                    <div className="hidden sm:block overflow-x-auto">
                      <table className="w-full text-left text-xs min-w-[680px]">
                        <thead>
                          <tr className="bg-slate-950/70 border-b border-slate-800 text-slate-400">
                            <th className="py-3 px-4 font-semibold">Date &amp; Time (Lagos)</th>
                            <th className="py-3 px-4 font-semibold">Cashier</th>
                            <th className="py-3 px-4 font-semibold text-right">Qty Allocated</th>
                            <th className="py-3 px-4 font-semibold text-right">Cumulative Allocated</th>
                            <th className="py-3 px-4 font-semibold">Allocated By</th>
                            <th className="py-3 px-4 font-semibold">Notes</th>
                            <th className="py-3 px-4 font-semibold">Status</th>
                            <th className="py-3 px-4 font-semibold text-right">Counted / Diff</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {pagedAllocations.map(a => (
                            <tr key={a.id} className="hover:bg-slate-800/35">
                              <td className="py-2.5 px-4 text-slate-300 font-mono tabular-nums whitespace-nowrap">{formatLagosDateTime(a.timestamp)}</td>
                              <td className="py-2.5 px-4 text-white font-semibold whitespace-nowrap">{a.cashierName}</td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums text-amber-300 font-bold whitespace-nowrap">+{a.initialCoins}</td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-200 font-semibold whitespace-nowrap">{(a as any).runningTotalCoins}</td>
                              <td className="py-2.5 px-4 text-slate-400 whitespace-nowrap">{a.allocatedByName}</td>
                              <td className="py-2.5 px-4 text-slate-400 max-w-[200px] truncate" title={a.notes || ''}>{a.notes || '—'}</td>
                              <td className="py-2.5 px-4 font-semibold whitespace-nowrap">
                                <span className={a.status === 'ACTIVE' ? 'text-emerald-400' : 'text-slate-400'}>
                                  {a.status === 'ACTIVE' ? 'Active' : 'Closed'}
                                </span>
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                                {a.actualRemainingCoins !== undefined ? (
                                  <span className={(a.discrepancyCoins || 0) < 0 ? 'text-rose-400 font-bold' : (a.discrepancyCoins || 0) > 0 ? 'text-amber-400' : 'text-emerald-400'}>
                                    {a.actualRemainingCoins} / {(a.discrepancyCoins || 0) > 0 ? '+' : ''}{a.discrepancyCoins}
                                  </span>
                                ) : (
                                  <span className="text-slate-600">—</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Pagination Bar */}
                    <div className="p-3.5 sm:p-4 bg-slate-950/70 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-slate-400">
                      <div>
                        Showing{' '}
                        <strong className="text-white font-mono tabular-nums">
                          {(allocPage - 1) * historyPageSize + 1}–{Math.min(allocPage * historyPageSize, allocationHistory.length)}
                        </strong>{' '}
                        of <strong className="text-white font-mono tabular-nums">{allocationHistory.length}</strong> allocation{allocationHistory.length === 1 ? '' : 's'}
                      </div>
                      <div className="flex items-center gap-2 self-end sm:self-auto">
                        <button
                          type="button"
                          disabled={allocPage <= 1}
                          onClick={() => setAllocPage(p => Math.max(1, p - 1))}
                          className="px-3 py-1.5 rounded-lg border border-slate-800 hover:bg-slate-800 disabled:opacity-40 transition flex items-center gap-1 min-h-[36px] cursor-pointer"
                        >
                          <ChevronLeft className="w-4 h-4" />
                          <span>Prev</span>
                        </button>
                        <span className="font-mono tabular-nums px-2 text-white font-semibold">
                          {allocPage} / {allocTotalPages}
                        </span>
                        <button
                          type="button"
                          disabled={allocPage >= allocTotalPages}
                          onClick={() => setAllocPage(p => Math.min(allocTotalPages, p + 1))}
                          className="px-3 py-1.5 rounded-lg border border-slate-800 hover:bg-slate-800 disabled:opacity-40 transition flex items-center gap-1 min-h-[36px] cursor-pointer"
                        >
                          <span>Next</span>
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* TAB 3: POWER-OUTAGE / LOST COINS LOG (Paginated) */}
            {activeVaultTab === 'COMPENSATIONS' && (
              <div>
                {compensations.length === 0 ? (
                  <div className="py-12 px-4 text-center text-slate-400 text-xs space-y-2">
                    <Zap className="w-8 h-8 text-slate-600 mx-auto" />
                    <p className="font-semibold text-slate-300">No lost or outage coin incidents reported</p>
                  </div>
                ) : (
                  <>
                    {/* Mobile Cards View */}
                    <div className="sm:hidden p-3 space-y-2.5">
                      {pagedCompensations.map(c => (
                        <div key={c.id} className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-2 text-xs">
                          <div className="flex items-start justify-between">
                            <div>
                              <span className="font-bold text-white block">{c.customerName}</span>
                              <span className="text-[11px] text-slate-300">{c.gameName}</span>
                            </div>
                            <span className="font-mono tabular-nums text-amber-300 font-bold text-sm">
                              −{c.coinsIssued} coins
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-300 bg-slate-900 p-2 rounded-lg font-sans">
                            &ldquo;{c.reason}&rdquo;
                          </div>
                          <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono pt-1 border-t border-slate-800/60">
                            <span>Cashier: {c.cashierName}</span>
                            <span>{formatLagosDateTime(c.timestamp)}</span>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Desktop Table View */}
                    <div className="hidden sm:block overflow-x-auto">
                      <table className="w-full text-left text-xs min-w-[600px]">
                        <thead>
                          <tr className="bg-slate-950/70 border-b border-slate-800 text-slate-400">
                            <th className="py-3 px-4 font-semibold whitespace-nowrap">When</th>
                            <th className="py-3 px-4 font-semibold">Cashier</th>
                            <th className="py-3 px-4 font-semibold">Customer</th>
                            <th className="py-3 px-4 font-semibold">Game</th>
                            <th className="py-3 px-4 font-semibold text-right">Coins Deducted</th>
                            <th className="py-3 px-4 font-semibold">Reason</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {pagedCompensations.map(c => (
                            <tr key={c.id} className="hover:bg-slate-800/35">
                              <td className="py-2.5 px-4 text-slate-400 font-mono tabular-nums whitespace-nowrap">{formatLagosDateTime(c.timestamp)}</td>
                              <td className="py-2.5 px-4 text-white font-semibold whitespace-nowrap">{c.cashierName}</td>
                              <td className="py-2.5 px-4 text-slate-200">{c.customerName}</td>
                              <td className="py-2.5 px-4 text-slate-300">{c.gameName}</td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums text-amber-300 font-bold">−{c.coinsIssued}</td>
                              <td className="py-2.5 px-4 text-slate-400 max-w-[280px] truncate" title={c.reason}>{c.reason}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    {/* Pagination Bar */}
                    <div className="p-3.5 sm:p-4 bg-slate-950/70 border-t border-slate-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-slate-400">
                      <div>
                        Showing{' '}
                        <strong className="text-white font-mono tabular-nums">
                          {(compPage - 1) * historyPageSize + 1}–{Math.min(compPage * historyPageSize, compensations.length)}
                        </strong>{' '}
                        of <strong className="text-white font-mono tabular-nums">{compensations.length}</strong> record{compensations.length === 1 ? '' : 's'}
                      </div>
                      <div className="flex items-center gap-2 self-end sm:self-auto">
                        <button
                          type="button"
                          disabled={compPage <= 1}
                          onClick={() => setCompPage(p => Math.max(1, p - 1))}
                          className="px-3 py-1.5 rounded-lg border border-slate-800 hover:bg-slate-800 disabled:opacity-40 transition flex items-center gap-1 min-h-[36px] cursor-pointer"
                        >
                          <ChevronLeft className="w-4 h-4" />
                          <span>Prev</span>
                        </button>
                        <span className="font-mono tabular-nums px-2 text-white font-semibold">
                          {compPage} / {compTotalPages}
                        </span>
                        <button
                          type="button"
                          disabled={compPage >= compTotalPages}
                          onClick={() => setCompPage(p => Math.min(compTotalPages, p + 1))}
                          className="px-3 py-1.5 rounded-lg border border-slate-800 hover:bg-slate-800 disabled:opacity-40 transition flex items-center gap-1 min-h-[36px] cursor-pointer"
                        >
                          <span>Next</span>
                          <ChevronRight className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {/* ============ ALLOCATE MODAL (ADMIN) ============ */}
      {showAllocateModal && (
        <div onClick={() => setShowAllocateModal(false)} className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div onClick={e => e.stopPropagation()} className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 text-slate-100 shadow-2xl relative">
            <button type="button" onClick={() => setShowAllocateModal(false)} className="absolute top-4 right-4 text-slate-400 hover:text-white">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-base font-bold text-white mb-1 flex items-center gap-2">
              <PackagePlus className="w-5 h-5 text-amber-400" />
              Allocate Bulk Coins to Cashier
            </h3>
            <p className="text-xs text-slate-400 mb-4">
              Hand physical coins to a cashier. Every coin-game sale they record deducts from this float automatically.
            </p>
            <form onSubmit={handleAllocate} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Cashier *</label>
                <select
                  required
                  value={allocCashierId}
                  onChange={e => setAllocCashierId(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-white focus:border-amber-500 outline-none"
                >
                  <option value="">— Select cashier —</option>
                  {cashiers.map(c => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Number of Coins *</label>
                <input
                  type="number"
                  required
                  min={1}
                  value={allocCoins}
                  onChange={e => setAllocCoins(e.target.value)}
                  placeholder="e.g. 200"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-white font-mono focus:border-amber-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Notes (optional)</label>
                <input
                  type="text"
                  value={allocNotes}
                  onChange={e => setAllocNotes(e.target.value)}
                  placeholder="e.g. Morning shift float"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-white focus:border-amber-500 outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={submittingAllocate}
                className="w-full py-2.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition cursor-pointer"
              >
                {submittingAllocate ? 'Allocating...' : 'Confirm Allocation'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ============ CLOSE & COUNT MODAL (ADMIN) ============ */}
      {closeTarget && (
        <div onClick={() => setCloseTarget(null)} className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div onClick={e => e.stopPropagation()} className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 text-slate-100 shadow-2xl relative">
            <button type="button" onClick={() => setCloseTarget(null)} className="absolute top-4 right-4 text-slate-400 hover:text-white">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-base font-bold text-white mb-1 flex items-center gap-2">
              <Scale className="w-5 h-5 text-indigo-400" />
              Physical Coin Count — {closeTarget.cashierName}
            </h3>
            <p className="text-xs text-slate-400 mb-4">
              Count the coins actually remaining in the drawer. Any shortage is flagged as possible theft, loss or miscount and permanently recorded in the audit trail.
            </p>
            <form onSubmit={handleCloseAllocation} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Coins Physically Counted *</label>
                <input
                  type="number"
                  required
                  min={0}
                  value={closeActualCount}
                  onChange={e => setCloseActualCount(e.target.value)}
                  placeholder="e.g. 187"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-sm text-white font-mono focus:border-indigo-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Notes (optional)</label>
                <input
                  type="text"
                  value={closeNotes}
                  onChange={e => setCloseNotes(e.target.value)}
                  placeholder="e.g. End of night shift"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-white focus:border-indigo-500 outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={submittingClose}
                className="w-full py-2.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition cursor-pointer"
              >
                {submittingClose ? 'Recording...' : 'Confirm Count & Close Float'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ============ LOST-COIN MODAL (POWER OUTAGE / MACHINE FAULT) ============ */}
      {showCompModal && (
        <div onClick={() => setShowCompModal(false)} className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div onClick={e => e.stopPropagation()} className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 text-slate-100 shadow-2xl relative">
            <button type="button" onClick={() => setShowCompModal(false)} className="absolute top-4 right-4 text-slate-400 hover:text-white">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-base font-bold text-white mb-1 flex items-center gap-2">
              <Zap className="w-5 h-5 text-amber-400" />
              Report Lost Coins
            </h3>
            <p className="text-xs text-slate-400 mb-4">
              Use this when power goes out mid-game (or a machine fault swallows the coin). The lost coins you re-issue to the customer are deducted from the float so the books balance.
            </p>
            <form onSubmit={handleCompensation} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Customer Name *</label>
                <input
                  type="text"
                  required
                  value={compCustomerName}
                  onChange={e => setCompCustomerName(e.target.value)}
                  placeholder="e.g. Emeka Okonkwo"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-white focus:border-amber-500 outline-none"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Game *</label>
                  <select
                    required
                    value={compGameId}
                    onChange={e => handleCompGameSelect(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-white focus:border-amber-500 outline-none"
                  >
                    <option value="">-- Select coin game --</option>
                    {coinGames.map(g => (
                      <option key={g.id} value={g.id}>{g.name} ({g.coinsRequired} coins)</option>
                    ))}
                  </select>
                  {coinGames.length === 0 && (
                    <p className="text-[11px] text-rose-400 mt-1">No active coin games found. Ask an admin to add one in Games &amp; Pricing.</p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Lost Coins *</label>
                  <input
                    type="number"
                    required
                    min={1}
                    max={50}
                    value={compCoins}
                    onChange={e => setCompCoins(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-white font-mono focus:border-amber-500 outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">What Happened? *</label>
                <input
                  type="text"
                  required
                  value={compReason}
                  onChange={e => setCompReason(e.target.value)}
                  placeholder='e.g. "Power outage mid-game, coin lost in machine"'
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-white focus:border-amber-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Extra Notes (optional)</label>
                <input
                  type="text"
                  value={compNotes}
                  onChange={e => setCompNotes(e.target.value)}
                  placeholder="e.g. Lights came back after 20 mins, customer replayed"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-white focus:border-amber-500 outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={submittingComp}
                className="w-full py-2.5 bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition cursor-pointer"
              >
                {submittingComp ? 'Recording...' : 'Record Lost Coins & Deduct from Float'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ============ DEVELOPER COIN DRAWER OVERRIDE MODAL ============ */}
      {isDeveloper && showOverrideModal && (
        <div onClick={() => setShowOverrideModal(false)} className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div onClick={e => e.stopPropagation()} className="bg-slate-900 border border-indigo-500/40 rounded-2xl max-w-md w-full p-6 text-slate-100 shadow-2xl relative">
            <button type="button" onClick={() => setShowOverrideModal(false)} className="absolute top-4 right-4 text-slate-400 hover:text-white">
              <X className="w-5 h-5" />
            </button>
            <h3 className="text-base font-bold text-white mb-1 flex items-center gap-2">
              <SlidersHorizontal className="w-5 h-5 text-indigo-400" />
              Override Coins Left in Drawer
            </h3>
            <p className="text-xs text-slate-400 mb-4">
              Developer-only balance correction. Enter the exact physical coin count currently in the drawer to override the system total. All new sales & allocations after this point will deduct/add from this figure.
            </p>
            <div className="mb-4 p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between text-xs">
              <span className="text-slate-400">Current Drawer Total:</span>
              <span className="font-mono font-bold text-amber-300 text-sm">
                {activePool?.remainingCoins ?? 0} coins
              </span>
            </div>
            <form onSubmit={handleOverrideSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Actual Coins Left in Drawer *
                </label>
                <input
                  type="number"
                  required
                  min={0}
                  step={1}
                  value={overrideCoinsInput}
                  onChange={e => setOverrideCoinsInput(e.target.value)}
                  placeholder="e.g. 120"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-sm text-white font-mono focus:border-indigo-500 outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Reason / Balancing Note (optional)
                </label>
                <input
                  type="text"
                  value={overrideReasonInput}
                  onChange={e => setOverrideReasonInput(e.target.value)}
                  placeholder="e.g. Physical recount after cashier miscount"
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-xs text-white focus:border-indigo-500 outline-none"
                />
              </div>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowOverrideModal(false)}
                  className="flex-1 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl text-xs font-semibold transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingOverride}
                  className="flex-1 py-2.5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-xl text-xs font-bold transition cursor-pointer"
                >
                  {submittingOverride ? 'Applying...' : 'Apply Coin Override'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Game-like HUD async operation overlays */}
      {submittingAllocate && (
        <GameDataLoadingOverlay
          label="DISPENSING FLOAT COINS TO CASHIER..."
          sublabel="Incrementing cashier drawer balance and logging manager allocation..."
        />
      )}
      {submittingClose && (
        <GameDataLoadingOverlay
          label="AUDITING SHIFT COIN RECONCILIATION..."
          sublabel="Calculating physical vs expected coin variance and locking float..."
        />
      )}
      {submittingComp && (
        <GameDataLoadingOverlay
          label="RECORDING LOST COIN INCIDENT..."
          sublabel="Auditing machine outage coin replacement and updating drawer balance..."
        />
      )}
      {submittingOverride && (
        <GameDataLoadingOverlay
          label="OVERRIDING COIN DRAWER BALANCE..."
          sublabel="Anchoring physical coin pool and logging developer adjustment to audit trail..."
        />
      )}
    </div>
  );
}
