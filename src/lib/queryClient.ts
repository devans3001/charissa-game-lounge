import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5000, // 5 seconds
      gcTime: 1000 * 60 * 15, // 15 minutes cache
      refetchOnWindowFocus: true, // Refetch when tab is refocused
      refetchOnReconnect: true,
      retry: 1,
    },
    mutations: {
      retry: 0,
    },
  },
});

export const queryKeys = {
  dashboard: (period: string, startDate?: string, endDate?: string) =>
    ['dashboard', { period, startDate, endDate }] as const,
  monthlyAnalytics: (year: number, month: number | 'ALL') =>
    ['monthlyAnalytics', { year, month }] as const,
  transactions: (params: Record<string, any>) =>
    ['transactions', params] as const,
  accountantView: (params: Record<string, any>) =>
    ['accountantView', params] as const,
  games: (all?: boolean) => ['games', { all: !!all }] as const,
  settings: () => ['settings'] as const,
  shiftStats: () => ['shiftStats'] as const,
  coinPrice: () => ['coinPrice'] as const,
  cashierCoinBalance: (cashierId?: string) =>
    ['cashierCoinBalance', cashierId || 'self'] as const,
  coinBalances: () => ['coinBalances'] as const,
  coinAllocations: () => ['coinAllocations'] as const,
  coinCompensations: () => ['coinCompensations'] as const,
  coinMovements: (params: Record<string, any>) => ['coinMovements', params] as const,
  cashiers: () => ['cashiers'] as const,
  users: (role?: string) => ['users', { role: role || 'all' }] as const,
  reconciliation: (date: string) => ['reconciliation', date] as const,
  correctionRequests: () => ['correctionRequests'] as const,
  auditLogs: (params: Record<string, any>) => ['auditLogs', params] as const,
  bankAccounts: () => ['bankAccounts'] as const,
  customerTabs: (params?: { status?: string; cashierId?: string }) => ['customerTabs', params || {}] as const,
};
