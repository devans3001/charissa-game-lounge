export type UserRole = 'ADMIN' | 'CASHIER' | 'DEVELOPER' | 'ACCOUNTANT';

export interface User {
  id: string;
  username: string;
  name: string;
  role: UserRole;
  isActive: boolean;
  phoneNumber?: string;
  mustChangePassword?: boolean;
  createdBy: string | null;
  createdAt: string;
  lastLoginAt?: string;
}

export type GameCategory = 'PS_GAME' | 'SNOOKER' | 'COIN_GAME' | 'BOARD_GAME';

export interface Game {
  id: string;
  name: string;
  category: GameCategory;
  description?: string;
  isActive: boolean;
  standardPriceKobo: number; // For PS_GAME and SNOOKER (e.g. 150000 = ₦1,500.00)
  coinsRequired: number;     // For COIN_GAME (e.g. 4)
  pricePerCoinKobo: number;  // For COIN_GAME (e.g. 50000 = ₦500.00)
  calculatedPriceKobo: number; // Effective price per play
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}

export type PaymentMethod = 'CASH' | 'POS' | 'BANK_TRANSFER';

export type TransactionStatus = 'COMPLETED' | 'VOIDED' | 'CORRECTED';

export interface TransactionItem {
  id: string;
  gameId: string;
  gameName: string;
  gameCategory: GameCategory;
  quantity: number;
  unitPriceKobo: number;
  totalAmountKobo: number;
  coinsRequiredSnapshot?: number;
  pricePerCoinKoboSnapshot?: number;
}

export interface Transaction {
  id: string;
  receiptNumber: string;
  customerName?: string;
  tabId?: string;
  tabNumber?: string;
  items?: TransactionItem[];
  gameId: string;
  gameName: string;
  gameCategory: GameCategory;
  quantity: number;
  coinsRequiredSnapshot?: number;
  pricePerCoinKoboSnapshot?: number;
  unitPriceKobo: number;
  totalAmountKobo: number;
  paymentMethod: PaymentMethod;
  paymentReference?: string;
  senderName?: string;
  cashierId: string;
  cashierName: string;
  status: TransactionStatus;
  timestamp: string;      // ISO
  businessDate: string;   // YYYY-MM-DD (Africa/Lagos)
  createdAt: string;
  voidReason?: string;
  voidedBy?: string;
  voidedByName?: string;
  voidedAt?: string;
  // COIN_GAME voids only: did the physical coins physically go back into the
  // cashier's drawer? true = returned to the float, false/undefined = already
  // dispensed or lost, so they stay deducted.
  coinsReturnedToDrawer?: boolean;
  correctionNote?: string;
  correctedBy?: string;
  correctedByName?: string;
  correctedAt?: string;
}

export type TabStatus = 'OPEN' | 'PAID' | 'CANCELLED';

export interface CustomerTabItem {
  id: string;
  gameId: string;
  gameName: string;
  gameCategory: GameCategory;
  quantity: number;
  unitPriceKobo: number;
  totalAmountKobo: number;
  coinsRequiredSnapshot?: number;
  pricePerCoinKoboSnapshot?: number;
  addedAt: string;
}

export interface CustomerTab {
  id: string;
  tabNumber: string; // e.g. "TAB-101"
  customerName: string;
  phoneNumber?: string;
  stationOrNote?: string; // e.g. "Station 3", "VIP Table"
  items: CustomerTabItem[];
  totalAmountKobo: number;
  status: TabStatus;
  cashierId: string;
  cashierName: string;
  createdAt: string;
  updatedAt: string;
  closedAt?: string;
  paymentMethod?: PaymentMethod;
  paymentReference?: string;
  senderName?: string;
  receiptNumber?: string;
  transactionId?: string;
}

export interface CorrectionRequest {
  id: string;
  transactionId: string;
  receiptNumber: string;
  gameName: string;
  amountKobo: number;
  paymentMethod: PaymentMethod;
  cashierId: string;
  cashierName: string;
  reason: string;
  requestedAction: 'VOID' | 'CHANGE_PAYMENT_METHOD';
  proposedPaymentMethod?: PaymentMethod;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  adminNotes?: string;
  reviewedBy?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  createdAt: string;
}

export type ReconciliationStatus = 'DRAFT' | 'BALANCED' | 'DISCREPANCY_FOUND' | 'REOPENED';

export interface DailyReconciliation {
  id: string;
  businessDate: string;
  recordedCashKobo: number;
  recordedPosKobo: number;
  recordedTransferKobo: number;
  recordedTotalKobo: number;
  transactionCount: number;
  
  actualCashKobo: number;
  actualPosKobo: number;
  actualTransferKobo: number;
  actualTotalKobo: number;
  
  diffCashKobo: number;
  diffPosKobo: number;
  diffTransferKobo: number;
  diffTotalKobo: number;
  
  posTerminalReference?: string;
  bankSettlementTotalKobo?: number;
  notes?: string;
  status: ReconciliationStatus;
  
  createdBy: string;
  createdByName: string;
  approvedBy?: string;
  approvedByName?: string;
  reopenedBy?: string;
  reopenedByName?: string;
  reopenReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLog {
  id: string;
  actorId: string;
  actorName: string;
  actorRole: UserRole | 'SYSTEM';
  action: string;
  entityType: 'TRANSACTION' | 'GAME' | 'USER' | 'RECONCILIATION' | 'CORRECTION_REQUEST' | 'COIN_ALLOCATION' | 'COIN_COMPENSATION' | 'BANK_ACCOUNT' | 'SYSTEM';
  entityId: string;
  previousValues?: Record<string, any>;
  newValues?: Record<string, any>;
  reason?: string;
  timestamp: string;
  businessDate: string;
  // Dev-only soft hide: archived logs are invisible to ADMIN/ACCOUNTANT,
  // visible only to DEVELOPER (who can unarchive).
  archived?: boolean;
  archivedAt?: string;
  archivedBy?: string;
  archivedByName?: string;
}

export interface CoinAllocation {
  id: string;
  cashierId: string;
  cashierName: string;
  allocatedBy: string;
  allocatedByName: string;
  initialCoins: number;
  notes?: string;
  businessDate: string;
  timestamp: string;
  status: 'ACTIVE' | 'CLOSED';
  // Populated when admin performs the end-of-shift physical coin count
  closedAt?: string;
  closedBy?: string;
  closedByName?: string;
  actualRemainingCoins?: number;
  discrepancyCoins?: number; // actual - expected (negative = shortage/theft/loss)
  closeNotes?: string;
}

export interface CoinCompensation {
  id: string;
  cashierId: string;
  cashierName: string;
  customerName: string;
  gameId?: string;
  gameName: string;
  coinsIssued: number;
  reason: string;
  notes?: string;
  businessDate: string;
  timestamp: string;
}

export interface CashierCoinBalance {
  cashierId: string;
  cashierName: string;
  businessDate: string;
  allocatedCoins: number;
  soldCoins: number;           // coins consumed by non-voided COIN_GAME sales
  voidedCoins: number;         // coins on VOIDED sales, split into returned (credited back) and lost (still deducted)
  voidedReturnedCoins: number; // voided sales where the coins went back into the drawer — NOT deducted
  voidedLostCoins: number;     // voided sales where the coins were dispensed/lost — still deducted
  compensatedCoins: number;    // replacement coins issued free (power outage etc.)
  expectedRemainingCoins: number; // allocated - sold - voidedLost - compensated
  actualRemainingCoins?: number;
  discrepancyCoins?: number;
  notes?: string;
}

export interface CoinDrawerOverride {
  coins: number;         // Overridden coin figure set by developer
  previousCoins: number; // Calculated coins remaining before override
  setAt: string;         // ISO timestamp anchor
  businessDate: string;  // Lagos YYYY-MM-DD
  setBy: string;
  setByName: string;
  reason?: string;
}

export type CoinMovementType =
  | 'ALLOCATION'
  | 'ALLOCATION_CLOSED'
  | 'SALE'
  | 'VOID_RETURNED'
  | 'VOID_LOST'
  | 'COMPENSATION'
  | 'OVERRIDE'
  | 'OVERRIDE_CLEARED';

export interface CoinMovement {
  id: string;
  type: CoinMovementType;
  timestamp: string;
  businessDate: string;
  coinsDelta: number;
  displayDelta: string;
  runningDrawerBalance: number;
  beforeBalance: number;
  afterBalance: number;
  title: string;
  details?: string;
  cashierId?: string;
  cashierName?: string;
  actorName?: string;
  amountKobo?: number;
  receiptNumber?: string;
  isAfterActiveAnchor: boolean;
}

export interface AppSettings {
  coinPriceKobo: number; // global price of ONE coin (e.g. 50000 = 500 Naira) — applies to ALL coin games
  coinDrawerOverride?: CoinDrawerOverride | null;
  updatedBy: string;
  updatedByName: string;
  updatedAt: string;
}

export interface BankAccount {
  id: string;
  slotNumber: 1 | 2 | 3;
  bankName: string;
  accountNumber: string;
  accountName: string;
  label?: string;
  isActive: boolean;
  updatedBy: string;
  updatedByName: string;
  updatedAt: string;
}

export interface DashboardStats {
  period: string;
  startDate: string;
  endDate: string;
  totalRevenueKobo: number;
  totalTransactions: number;
  cashSalesKobo: number;
  posSalesKobo: number;
  transferSalesKobo: number;
  categoryBreakdown: {
    category: GameCategory;
    revenueKobo: number;
    count: number;
  }[];
  gameBreakdown: {
    gameId: string;
    gameName: string;
    category: GameCategory;
    revenueKobo: number;
    count: number;
  }[];
  cashierBreakdown: {
    cashierId: string;
    cashierName: string;
    revenueKobo: number;
    count: number;
  }[];
  recentTransactions: Transaction[];
  coinStats?: {
    totalAllocated: number;
    totalSold: number;
    totalVoided: number;
    totalVoidedReturned: number; // voided coins credited back to the drawer
    totalVoidedLost: number;     // voided coins still deducted from the float
    totalCompensated: number;
    totalRemaining: number;
  };
  reconciliationStatus?: {
    date: string;
    status: ReconciliationStatus;
    diffTotalKobo: number;
  };
}

export interface MonthlySeriesPoint {
  month: number;
  monthKey: string;
  monthLabel: string;
  revenueKobo: number;
  transactionCount: number;
  playsCount: number;
  cashKobo: number;
  posKobo: number;
  transferKobo: number;
  psRevenueKobo: number;
  snookerRevenueKobo: number;
  coinRevenueKobo: number;
  boardRevenueKobo?: number;
  psPlays: number;
  snookerPlays: number;
  coinPlays: number;
  boardPlays?: number;
  voidedCount: number;
  voidedAmountKobo: number;
  prevMonthDeltaKobo: number | null;
  prevMonthDeltaPct: number | null;
}

export interface AnalyticsGameDetail {
  gameId: string;
  gameName: string;
  category: GameCategory;
  revenueKobo: number;
  playsCount: number;
  avgRevenuePerPlayKobo: number;
  sharePct: number;
  prevPeriodRevenueKobo: number;
  prevPeriodPlaysCount: number;
  revenueDiffKobo: number;
  revenueDiffPct: number | null;
}

export interface AnalyticsCategoryDetail {
  category: GameCategory;
  revenueKobo: number;
  playsCount: number;
  sharePct: number;
  prevPeriodRevenueKobo: number;
  diffKobo: number;
  diffPct: number | null;
}

export interface DailySeriesPoint {
  date: string;
  dayLabel: string;
  revenueKobo: number;
  transactionCount: number;
  playsCount: number;
}

export interface AllTimeCategorySummary {
  category: GameCategory;
  revenueKobo: number;
  playsCount: number;
  sharePct: number;
  avgRevenuePerPlayKobo: number;
}

export interface AllTimeAnalyticsSummary {
  firstSaleDate: string | null;
  lastSaleDate: string | null;
  totalRevenueKobo: number;
  totalTransactions: number;
  totalPlays: number;
  voidedCount: number;
  voidedAmountKobo: number;
  categories: AllTimeCategorySummary[];
}

export interface MonthlyAnalyticsData {
  selectedYear: number;
  selectedMonth: number | null;
  availableYears: number[];
  allTimeSummary: AllTimeAnalyticsSummary;
  monthlySeries: MonthlySeriesPoint[];
  bestMonth: MonthlySeriesPoint | null;
  worstActiveMonth: MonthlySeriesPoint | null;
  bestVsWorstGapKobo: number;
  selectedSummary: {
    label: string;
    previousLabel: string;
    totalRevenueKobo: number;
    totalTransactions: number;
    totalPlays: number;
    averageTicketKobo: number;
    voidedCount: number;
    voidedAmountKobo: number;
    previousPeriodRevenueKobo: number;
    revenueDiffKobo: number;
    revenueDiffPct: number | null;
    cashKobo: number;
    posKobo: number;
    transferKobo: number;
  };
  categoryDetails: AnalyticsCategoryDetail[];
  gameDetails: AnalyticsGameDetail[];
  dailyTrend: DailySeriesPoint[];
  insights: string[];
}

export interface AccountantLineEntry {
  lineId: string;
  transactionId: string;
  receiptNumber: string;
  businessDate: string;
  timestamp: string;
  createdAt: string;
  gameCategory: GameCategory;
  gameId: string;
  gameName: string;
  quantity: number;
  unitPriceKobo: number;
  lineAmountKobo: number;
  coinsCount: number;
  paymentMethod: PaymentMethod;
  paymentReference?: string;
  senderName?: string;
  customerName?: string;
  cashierId: string;
  cashierName: string;
  status: TransactionStatus;
  isMultiItemReceipt: boolean;
  itemIndex: number;
  itemTotalCount: number;
  receiptTotalKobo: number;
}

export interface AccountantDailyBreakdownRow {
  date: string;
  psRevenueKobo: number;
  psCount: number;
  psQty: number;
  snookerRevenueKobo: number;
  snookerCount: number;
  snookerQty: number;
  coinRevenueKobo: number;
  coinCount: number;
  coinQty: number;
  coinsSold: number;
  boardRevenueKobo?: number;
  boardCount?: number;
  boardQty?: number;
  cashKobo: number;
  posKobo: number;
  transferKobo: number;
  totalRevenueKobo: number;
  entryCount: number;
  receiptCount: number;
}

export interface AccountantCategoryTotals {
  revenueKobo: number;
  entryCount: number;
  quantityTotal: number;
  coinsTotal: number;
  cashKobo: number;
  posKobo: number;
  transferKobo: number;
}

export interface AccountantViewResponse {
  entries: AccountantLineEntry[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  pageTotalKobo: number;
  dailyBreakdown: AccountantDailyBreakdownRow[];
  cashiers: { id: string; name: string }[];
  summary: {
    totalRevenueKobo: number;
    entryCount: number;
    receiptCount: number;
    byCategory: Record<GameCategory, AccountantCategoryTotals>;
    byPaymentMethod: {
      CASH: number;
      POS: number;
      BANK_TRANSFER: number;
    };
  };
}



