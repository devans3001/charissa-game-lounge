import React, { useState, useEffect, useMemo } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { CorrectionRequest } from '../types/index.ts';
import { api } from '../lib/api.ts';
import { queryClient, queryKeys } from '../lib/queryClient.ts';
import { formatNaira, formatLagosDateTime } from '../lib/utils.ts';
import { useAuth } from '../context/AuthContext.tsx';
import {
  FileQuestion,
  CheckCircle2,
  XCircle,
  AlertCircle,
  Clock,
  Search,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  X,
} from 'lucide-react';
import { GameTableSkeleton, GameDataLoadingOverlay, GameInlineLoader } from './game-ui/index.ts';

type StatusFilter = 'ALL' | 'PENDING' | 'APPROVED' | 'REJECTED';
type ActionFilter = 'ALL' | 'VOID' | 'CHANGE_PAYMENT_METHOD';

export function CorrectionRequestsView() {
  const { user } = useAuth();
  const isManager = user?.role === 'ADMIN' || user?.role === 'DEVELOPER';
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Table filtering & pagination state
  const [search, setSearch] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [actionFilter, setActionFilter] = useState<ActionFilter>('ALL');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(15);

  // Review modal
  const [reviewingReq, setReviewingReq] = useState<CorrectionRequest | null>(null);
  const [adminNotes, setAdminNotes] = useState<string>('');

  const {
    data,
    isLoading: loading,
    isFetching,
    error: queryError,
  } = useQuery({
    queryKey: queryKeys.correctionRequests(),
    queryFn: async () => await api.correctionRequests.list(),
    refetchInterval: 12_000,
  });

  const requests = useMemo(() => {
    const raw = data?.requests ?? [];
    return [...raw].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }, [data]);

  useEffect(() => {
    if (queryError) {
      setError((queryError as any).message || 'Failed to load correction requests');
    }
  }, [queryError]);

  const counts = useMemo(() => {
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    for (const r of requests) {
      if (r.status === 'PENDING') pending++;
      else if (r.status === 'APPROVED') approved++;
      else if (r.status === 'REJECTED') rejected++;
    }
    return { total: requests.length, pending, approved, rejected };
  }, [requests]);

  const filteredRequests = useMemo(() => {
    const q = search.trim().toLowerCase();
    return requests.filter(r => {
      if (statusFilter !== 'ALL' && r.status !== statusFilter) return false;
      if (actionFilter !== 'ALL' && r.requestedAction !== actionFilter) return false;
      if (q) {
        const hay = [
          r.receiptNumber,
          r.gameName,
          r.cashierName,
          r.reason,
          r.adminNotes || '',
          r.reviewedByName || '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [requests, search, statusFilter, actionFilter]);

  const totalFiltered = filteredRequests.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
  const safePage = Math.min(page, totalPages);

  useEffect(() => {
    if (page > totalPages) {
      setPage(totalPages);
    }
  }, [page, totalPages]);

  const paginatedRequests = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredRequests.slice(start, start + pageSize);
  }, [filteredRequests, safePage, pageSize]);

  const pageNumbers = useMemo(() => {
    const pages: (number | 'ellipsis')[] = [];
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) pages.push(i);
      return pages;
    }
    pages.push(1);
    if (safePage > 3) pages.push('ellipsis');
    const start = Math.max(2, safePage - 1);
    const end = Math.min(totalPages - 1, safePage + 1);
    for (let i = start; i <= end; i++) pages.push(i);
    if (safePage < totalPages - 2) pages.push('ellipsis');
    pages.push(totalPages);
    return pages;
  }, [safePage, totalPages]);

  const reviewMutation = useMutation({
    mutationFn: (vars: { id: string; action: 'APPROVE' | 'REJECT'; notes: string }) =>
      api.correctionRequests.review(vars.id, vars.action, vars.notes),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['correctionRequests'] });
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['accountantView'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['reconciliation'] });
      queryClient.invalidateQueries({ queryKey: ['coinBalances'] });
    },
    onError: (err: any) => setError(err.message || 'Failed to review request'),
  });
  const submitting = reviewMutation.isPending;

  const handleReview = async (action: 'APPROVE' | 'REJECT') => {
    if (!reviewingReq) return;

    setError(null);
    try {
      await reviewMutation.mutateAsync({
        id: reviewingReq.id,
        action,
        notes: adminNotes.trim(),
      });
      setSuccessMessage(
        `Correction request for ${reviewingReq.receiptNumber} was ${action === 'APPROVE' ? 'APPROVED' : 'REJECTED'}.`
      );
      setReviewingReq(null);
      setAdminNotes('');
    } catch {
      // surfaced through onError
    }
  };

  const resetFilters = () => {
    setSearch('');
    setStatusFilter('ALL');
    setActionFilter('ALL');
    setPage(1);
  };

  const hasActiveFilters = search.trim() !== '' || statusFilter !== 'ALL' || actionFilter !== 'ALL';

  const statusBadgeClass = (status: CorrectionRequest['status']) => {
    if (status === 'PENDING') return 'bg-amber-500/10 text-amber-300 border-amber-500/30';
    if (status === 'APPROVED') return 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30';
    return 'bg-rose-500/10 text-rose-300 border-rose-500/30';
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
            <FileQuestion className="w-6 h-6 text-amber-400" />
            Correction & Void Requests
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {isManager
              ? 'Review mistakes flagged by cashiers or staff for authorization'
              : 'Track review status of mistakes you flagged for manager approval'}
          </p>
        </div>

        {isFetching && !loading && (
          <div className="px-2.5 py-1 bg-slate-900 border border-slate-800 rounded-lg text-amber-300 w-fit">
            <GameInlineLoader label="SYNCING TICKETS..." variant="pulse" />
          </div>
        )}
      </div>

      {error && (
        <div className="p-4 bg-red-950/60 border border-red-800 rounded-xl flex items-center gap-3 text-red-200 text-sm">
          <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {successMessage && (
        <div className="p-4 bg-emerald-950/60 border border-emerald-800 rounded-xl flex items-center gap-3 text-emerald-200 text-sm">
          <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
          <span>{successMessage}</span>
        </div>
      )}

      {/* Clickable Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {(
          [
            { key: 'ALL' as StatusFilter, label: 'All Tickets', count: counts.total, color: 'text-white', icon: FileQuestion, iconClass: 'text-slate-400' },
            { key: 'PENDING' as StatusFilter, label: 'Pending Review', count: counts.pending, color: 'text-amber-300', icon: Clock, iconClass: 'text-amber-400' },
            { key: 'APPROVED' as StatusFilter, label: 'Approved', count: counts.approved, color: 'text-emerald-300', icon: CheckCircle2, iconClass: 'text-emerald-400' },
            { key: 'REJECTED' as StatusFilter, label: 'Rejected', count: counts.rejected, color: 'text-rose-300', icon: XCircle, iconClass: 'text-rose-400' },
          ]
        ).map(item => {
          const Icon = item.icon;
          const active = statusFilter === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                setStatusFilter(item.key);
                setPage(1);
              }}
              className={`text-left p-4 rounded-2xl border transition cursor-pointer ${
                active
                  ? 'bg-slate-800/80 border-indigo-500/60'
                  : 'bg-slate-900 border-slate-800 hover:border-slate-700'
              }`}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                <span>{item.label}</span>
                <Icon className={`w-4 h-4 ${item.iconClass}`} />
              </div>
              <div className={`text-2xl font-bold font-mono tabular-nums mt-1 ${item.color}`}>
                {item.count}
              </div>
            </button>
          );
        })}
      </div>

      {/* Filter Toolbar */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={search}
            onChange={e => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search receipt #, game, cashier, reason, or reviewer..."
            className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-10 pr-4 py-2 text-xs text-white placeholder-slate-500 focus:border-indigo-500 outline-none min-h-[38px]"
          />
        </div>

        <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 text-xs">
          <select
            aria-label="Filter by status"
            value={statusFilter}
            onChange={e => {
              setStatusFilter(e.target.value as StatusFilter);
              setPage(1);
            }}
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-200 outline-none min-h-[38px]"
          >
            <option value="ALL">All Statuses</option>
            <option value="PENDING">Pending Only</option>
            <option value="APPROVED">Approved Only</option>
            <option value="REJECTED">Rejected Only</option>
          </select>

          <select
            aria-label="Filter by action"
            value={actionFilter}
            onChange={e => {
              setActionFilter(e.target.value as ActionFilter);
              setPage(1);
            }}
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-200 outline-none min-h-[38px]"
          >
            <option value="ALL">All Actions</option>
            <option value="VOID">Void Sale</option>
            <option value="CHANGE_PAYMENT_METHOD">Change Payment Method</option>
          </select>

          <select
            aria-label="Rows per page"
            value={pageSize}
            onChange={e => {
              setPageSize(parseInt(e.target.value, 10));
              setPage(1);
            }}
            className="bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-slate-200 font-mono outline-none min-h-[38px]"
          >
            <option value={10}>10 / page</option>
            <option value={15}>15 / page</option>
            <option value={25}>25 / page</option>
            <option value={50}>50 / page</option>
          </select>

          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              title="Reset filters"
              className="px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-slate-300 hover:text-white hover:border-slate-700 flex items-center justify-center gap-1.5 min-h-[38px] cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset</span>
            </button>
          )}
        </div>
      </div>

      {/* Paginated Requests Table */}
      {loading && requests.length === 0 ? (
        <GameTableSkeleton
          rows={6}
          cols={6}
          title="STREAMING CASHIER FIX TICKETS"
          subtitle="Polling pending void and payment method dispute submissions..."
        />
      ) : (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
          {paginatedRequests.length === 0 ? (
            <div className="p-12 text-center text-slate-400 text-xs">
              {hasActiveFilters
                ? 'No correction requests match your current search or filters.'
                : 'No correction requests found.'}
            </div>
          ) : (
            <>
              {/* Desktop Paginated Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 bg-slate-950/60 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      <th className="py-3 px-4">Date & Receipt</th>
                      <th className="py-3 px-3">Game & Amount</th>
                      <th className="py-3 px-3">Requested Action</th>
                      <th className="py-3 px-3">Flagged Reason & Notes</th>
                      <th className="py-3 px-3">Submitted By</th>
                      <th className="py-3 px-3">Status</th>
                      <th className="py-3 px-4 text-right">Resolution</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {paginatedRequests.map(req => (
                      <tr key={req.id} className="hover:bg-slate-800/30 transition align-top">
                        <td className="py-3 px-4 whitespace-nowrap font-mono tabular-nums">
                          <div className="font-bold text-white">{req.receiptNumber}</div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {formatLagosDateTime(req.createdAt)}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="font-medium text-slate-200 max-w-[200px] truncate" title={req.gameName}>
                            {req.gameName}
                          </div>
                          <div className="font-mono tabular-nums font-semibold text-emerald-400 mt-0.5">
                            {formatNaira(req.amountKobo)}{' '}
                            <span className="text-[10px] text-slate-500 font-normal">
                              ({req.paymentMethod === 'BANK_TRANSFER' ? 'Transfer' : req.paymentMethod})
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className="font-semibold text-slate-200">
                            {req.requestedAction === 'VOID'
                              ? 'Void Transaction'
                              : `Change -> ${req.proposedPaymentMethod === 'BANK_TRANSFER' ? 'Transfer' : req.proposedPaymentMethod}`}
                          </span>
                        </td>
                        <td className="py-3 px-3 min-w-[220px] max-w-[340px]">
                          <div className="text-slate-200 leading-relaxed">"{req.reason}"</div>
                          {req.adminNotes && (
                            <div className="text-[11px] text-indigo-300 mt-1">
                              Review note: "{req.adminNotes}"
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap text-slate-300">
                          {req.cashierName}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span
                            className={`text-[10px] font-mono font-semibold uppercase px-2 py-0.5 rounded border inline-block ${statusBadgeClass(
                              req.status
                            )}`}
                          >
                            {req.status}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          {isManager && req.status === 'PENDING' ? (
                            <button
                              type="button"
                              onClick={() => {
                                setReviewingReq(req);
                                setAdminNotes('');
                              }}
                              className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-semibold transition cursor-pointer"
                            >
                              Review
                            </button>
                          ) : req.reviewedByName ? (
                            <div className="text-[11px] text-slate-400">
                              <div>{req.reviewedByName}</div>
                              {req.reviewedAt && (
                                <div className="text-[10px] font-mono text-slate-500">
                                  {formatLagosDateTime(req.reviewedAt)}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-600 font-mono">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Mobile Paginated Rows */}
              <div className="md:hidden divide-y divide-slate-800/80">
                {paginatedRequests.map(req => (
                  <div key={req.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-mono font-bold text-white text-sm">{req.receiptNumber}</div>
                        <div className="text-xs text-slate-400 mt-0.5">
                          {req.gameName} ·{' '}
                          <span className="font-mono text-emerald-400 font-semibold">
                            {formatNaira(req.amountKobo)}
                          </span>
                        </div>
                      </div>
                      <span
                        className={`text-[10px] font-mono font-semibold uppercase px-2 py-0.5 rounded border shrink-0 ${statusBadgeClass(
                          req.status
                        )}`}
                      >
                        {req.status}
                      </span>
                    </div>

                    <div className="text-xs text-slate-300">
                      <span className="text-slate-500">Action: </span>
                      <span className="font-semibold text-white">
                        {req.requestedAction === 'VOID'
                          ? 'Void Transaction'
                          : `Change Payment -> ${req.proposedPaymentMethod}`}
                      </span>
                    </div>

                    <div className="text-xs text-slate-300">
                      <span className="text-slate-500">Reason: </span>
                      <span>"{req.reason}"</span>
                    </div>

                    {req.adminNotes && (
                      <div className="text-xs text-indigo-300">
                        Review: "{req.adminNotes}" ({req.reviewedByName})
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2 pt-1 text-[11px] font-mono text-slate-400">
                      <span>
                        {req.cashierName} · {formatLagosDateTime(req.createdAt)}
                      </span>
                      {isManager && req.status === 'PENDING' && (
                        <button
                          type="button"
                          onClick={() => {
                            setReviewingReq(req);
                            setAdminNotes('');
                          }}
                          className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-xs font-sans font-semibold cursor-pointer"
                        >
                          Review
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {/* Pagination Footer */}
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-4 py-3 border-t border-slate-800 bg-slate-950/40 text-xs">
                <div className="text-slate-400 font-mono tabular-nums">
                  Showing {(safePage - 1) * pageSize + 1}–
                  {Math.min(safePage * pageSize, totalFiltered)} of {totalFiltered}{' '}
                  {totalFiltered === 1 ? 'request' : 'requests'}
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 disabled:opacity-40 hover:bg-slate-800 flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
                  >
                    <ChevronLeft className="w-4 h-4" />
                    Prev
                  </button>

                  {pageNumbers.map((item, idx) =>
                    item === 'ellipsis' ? (
                      <span key={`e_${idx}`} className="px-1.5 text-slate-500 font-mono">
                        ...
                      </span>
                    ) : (
                      <button
                        key={item}
                        type="button"
                        onClick={() => setPage(item)}
                        className={`min-w-[32px] px-2 py-1.5 rounded-lg font-mono text-xs border transition cursor-pointer ${
                          safePage === item
                            ? 'bg-indigo-600 text-white border-indigo-500 font-bold'
                            : 'bg-slate-900 text-slate-300 border-slate-800 hover:bg-slate-800'
                        }`}
                      >
                        {item}
                      </button>
                    )
                  )}

                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 disabled:opacity-40 hover:bg-slate-800 flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
                  >
                    Next
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Review Modal */}
      {reviewingReq && (
        <div
          onClick={() => setReviewingReq(null)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={e => e.stopPropagation()}
            className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 text-slate-100 shadow-2xl relative"
          >
            <button
              type="button"
              onClick={() => setReviewingReq(null)}
              className="absolute top-4 right-4 text-slate-400 hover:text-white cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>

            <h3 className="text-base font-bold text-white mb-1">Review Correction Request</h3>
            <p className="text-xs text-slate-400 font-mono mb-4">{reviewingReq.receiptNumber}</p>

            <div className="p-3 bg-slate-950 border border-slate-800 rounded-xl space-y-2 text-xs mb-4">
              <div>
                <span className="text-slate-400">Game / Amount: </span>
                <span className="font-semibold text-white">
                  {reviewingReq.gameName} ({formatNaira(reviewingReq.amountKobo)})
                </span>
              </div>
              <div>
                <span className="text-slate-400">Submitted by: </span>
                <span className="text-white">{reviewingReq.cashierName}</span>
              </div>
              <div>
                <span className="text-slate-400">Requested: </span>
                <span className="text-indigo-400 font-semibold">{reviewingReq.requestedAction}</span>
              </div>
              <div>
                <span className="text-slate-400">Reason: </span>
                <span className="text-slate-200">"{reviewingReq.reason}"</span>
              </div>
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">
                  Review Notes (Optional)
                </label>
                <textarea
                  rows={2}
                  value={adminNotes}
                  onChange={e => setAdminNotes(e.target.value)}
                  placeholder="e.g. Verified POS terminal slip; card payment confirmed."
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs text-white placeholder-slate-500 focus:border-indigo-500 outline-none"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => handleReview('REJECT')}
                  className="px-4 py-2 rounded-xl bg-rose-600/20 border border-rose-600/40 hover:bg-rose-600/30 text-rose-300 text-xs font-semibold transition cursor-pointer"
                >
                  Reject Request
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => handleReview('APPROVE')}
                  className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition cursor-pointer shadow-lg shadow-emerald-600/25"
                >
                  Approve & Apply
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Game-like HUD async operation overlays */}
      {submitting && (
        <GameDataLoadingOverlay
          label="COMMITTING AUDIT RESOLUTION..."
          sublabel="Applying transaction adjustment and signing manager approval..."
        />
      )}
    </div>
  );
}
