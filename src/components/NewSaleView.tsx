import React, { useState, useEffect, useRef } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { toast } from 'react-toastify';
import { Game, PaymentMethod, Transaction, GameCategory, CustomerTab, CashierCoinBalance } from '../types/index.ts';
import { api } from '../lib/api.ts';
import { queryClient, queryKeys } from '../lib/queryClient.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { formatNaira, formatLagosDateTime, formatLagosDate, getTodayLagosString } from '../lib/utils.ts';
import {
  Gamepad2,
  Coins,
  CircleDot,
  CreditCard,
  Banknote,
  SendHorizontal,
  CheckCircle2,
  Printer,
  RotateCcw,
  Plus,
  Minus,
  Trash2,
  Receipt,
  X,
  AlertCircle,
  BookmarkCheck,
  Users,
  Search,
  Clock,
  ChevronRight,
  Sparkles,
  ArrowRight,
  Layers,
  Save,
  HelpCircle,
  Landmark,
  Copy,
  ShoppingCart,
  Calendar,
  Dices
} from 'lucide-react';
import { GameCatalogSkeleton, GameDataLoadingOverlay, GameInlineLoader } from './game-ui/index.ts';

interface CartItem {
  id: string; // unique item draft id
  gameId: string;
  gameName: string;
  gameCategory: GameCategory;
  quantity: number;
  unitPriceKobo: number;
  totalAmountKobo: number;
  coinsRequiredSnapshot?: number;
  pricePerCoinKoboSnapshot?: number;
}

interface NewSaleViewProps {
  onTransactionCreated?: (txn: Transaction) => void;
}

export function NewSaleView({ onTransactionCreated }: NewSaleViewProps) {
  const { user } = useAuth();
  const [selectedTabId, setSelectedTabId] = useState<string | null>(null); // null = new draft tab

  // Current tab / customer form state
  const [customerName, setCustomerName] = useState<string>('');
  const [stationOrNote, setStationOrNote] = useState<string>('');
  const [phoneNumber, setPhoneNumber] = useState<string>('');
  const [cartItems, setCartItems] = useState<CartItem[]>([]);

  // Catalog filtering
  const [catalogCategory, setCatalogCategory] = useState<GameCategory | 'ALL'>('ALL');
  const [catalogSearch, setCatalogSearch] = useState<string>('');

  // Payment checkout state
  const [isCheckingOut, setIsCheckingOut] = useState<boolean>(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('CASH');
  const [paymentReference, setPaymentReference] = useState<string>('');
  const [senderName, setSenderName] = useState<string>('');
  const [amountTendered, setAmountTendered] = useState<string>('');

  // Quick coin sale (crowd mode): prepaid coins with no game named
  const [showQuickCoins, setShowQuickCoins] = useState(false);
  const [quickCoinCount, setQuickCoinCount] = useState('');
  const [quickCustomerName, setQuickCustomerName] = useState('');
  const [quickSalePending, setQuickSalePending] = useState(false);
  // Quick coin sale has its OWN payment capture so it never mixes with the cart checkout
  const [quickPaymentMethod, setQuickPaymentMethod] = useState<PaymentMethod>('CASH');
  const [quickPaymentReference, setQuickPaymentReference] = useState('');
  const [quickSenderName, setQuickSenderName] = useState('');
  const [inlineQuickCoinInput, setInlineQuickCoinInput] = useState('');

  // Loading & Feedback
  const [savingTab, setSavingTab] = useState(false);
  const [submittingPayment, setSubmittingPayment] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successToast, setSuccessToast] = useState<string | null>(null);
  const [completedTxn, setCompletedTxn] = useState<Transaction | null>(null);

  // Tabs search modal / drawer for managing 20+ tabs
  const [showAllTabsModal, setShowAllTabsModal] = useState<boolean>(false);
  const [tabFilterSearch, setTabFilterSearch] = useState<string>('');

  // In-app confirmation for cancelling a saved tab (replaces window.confirm)
  const [confirmDeleteTab, setConfirmDeleteTab] = useState<boolean>(false);

  // Mobile POS view tab: 'CATALOG' vs 'CART' (Customer details & checkout)
  const [mobilePosTab, setMobilePosTab] = useState<'CATALOG' | 'CART'>('CATALOG');

  // Missed / late sales date override (Admin & Developer only — cashiers always log today)
  const canBackdateSales = user?.role === 'ADMIN' || user?.role === 'DEVELOPER';
  const todayLagos = getTodayLagosString();
  const yesterdayLagos = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() - 86400000));
  const [salesBusinessDate, setSalesBusinessDate] = useState<string>(todayLagos);
  const isBackdatedMode = canBackdateSales && salesBusinessDate < todayLagos;

  // ---- Live data via TanStack Query (polling + refetch-on-window-focus) ----
  const gamesQuery = useQuery({
    queryKey: queryKeys.games(false),
    queryFn: () => api.games.list(false),
    refetchInterval: 30_000,
  });
  const games = gamesQuery.data?.games || [];
  const loadingGames = gamesQuery.isLoading;

  const tabsQuery = useQuery({
    queryKey: queryKeys.customerTabs(),
    queryFn: async () => (await api.tabs.list({ status: 'OPEN' })).tabs,
    refetchInterval: 10_000,
  });
  const activeTabs = tabsQuery.data || [];
  const loadingTabs = tabsQuery.isLoading;

  const shiftQuery = useQuery({
    queryKey: queryKeys.shiftStats(),
    queryFn: async () => (await api.dashboard.getStats({ period: 'today' })).stats,
    refetchInterval: 12_000,
  });
  const shiftCount = shiftQuery.data?.totalTransactions ?? 0;
  const shiftTotalKobo = shiftQuery.data?.totalRevenueKobo ?? 0;

  const bankAccountsQuery = useQuery({
    queryKey: queryKeys.bankAccounts(),
    queryFn: () => api.bankAccounts.list(),
    // Treat a missing isActive field as visible (half-written docs must
    // never hide configured accounts from the cashier's checkout screen)
    select: res => res.accounts.filter(a => a.isActive !== false),
    refetchInterval: 30_000,
  });
  const bankAccounts = bankAccountsQuery.data || [];

  useEffect(() => {
    const err = gamesQuery.error || tabsQuery.error || shiftQuery.error;
    if (err) setError('Failed to load sales data: ' + (err as any).message);
  }, [gamesQuery.error, tabsQuery.error, shiftQuery.error]);

  const handleCopyAccountNumber = (acctNo: string) => {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(acctNo).then(() => {
        showToast(`Account number ${acctNo} copied — show it to the customer.`);
      }).catch(() => {
        showToast(`Account number: ${acctNo}`);
      });
    } else {
      showToast(`Account number: ${acctNo}`);
    }
  };

  // Coin float balance per cashier (allocated vs sold/voided/compensated)
  const coinBalanceQuery = useQuery({
    queryKey: queryKeys.coinBalances(),
    queryFn: () => api.coins.balances(),
    refetchInterval: 10_000,
  });
  const allCoinBalances = coinBalanceQuery.data?.balances || [];
  // Cashiers only ever get their own balance back; admins get every cashier
  const cashierCoinBalance =
    allCoinBalances.find((b: CashierCoinBalance) => b.cashierId === user?.id) ?? null;
  // Coins physically left in the shared drawer float right now (drives guards + low-stock alert)
  const coinsRemaining =
    cashierCoinBalance?.expectedRemainingCoins ??
    coinBalanceQuery.data?.activePool?.remainingCoins ??
    0;
  // Admin view: the lowest float across every cashier — the one that needs a top-up first
  const lowestCashierFloat =
    allCoinBalances.length > 0
      ? allCoinBalances.reduce((min, b) => (b.expectedRemainingCoins < min.expectedRemainingCoins ? b : min))
      : null;
  const lowCoinCount = coinsRemaining > 0 ? coinsRemaining : (lowestCashierFloat?.expectedRemainingCoins ?? 0);

  // Show low-coin stock notification once per load for 10 seconds with animated Toastify progress bar
  const lowCoinToastFiredRef = useRef(false);
  useEffect(() => {
    if (lowCoinToastFiredRef.current || !coinBalanceQuery.isSuccess) return;
    const isLow =
      coinsRemaining > 0
        ? coinsRemaining < 50
        : allCoinBalances.some(b => b.expectedRemainingCoins < 50) || coinsRemaining <= 0;

    lowCoinToastFiredRef.current = true;
    if (!isLow) return;

    if (coinsRemaining <= 0) {
      const msg =
        lowestCashierFloat && lowestCashierFloat.expectedRemainingCoins <= 0
          ? 'Out of coins — coin sales are blocked until the admin allocates more coins.'
          : `Low coin stock: ${lowestCashierFloat?.cashierName ?? 'Drawer'} has only ${lowCoinCount} coins left.`;
      toast.error(msg, {
        toastId: 'low-coin-stock-alert',
        autoClose: 10000,
        hideProgressBar: false,
        closeOnClick: true,
        pauseOnHover: true,
      });
    } else {
      toast.warn(
        `Low coin stock: ${coinsRemaining} coin${coinsRemaining === 1 ? '' : 's'} left in your float. Ask admin to top up.`,
        {
          toastId: 'low-coin-stock-alert',
          autoClose: 10000,
          hideProgressBar: false,
          closeOnClick: true,
          pauseOnHover: true,
        }
      );
    }
  }, [coinBalanceQuery.isSuccess, coinsRemaining, allCoinBalances, lowestCashierFloat, lowCoinCount]);

  // Global coin price (so the quick coin modal can show a live total)
  const settingsQuery = useQuery({
    queryKey: queryKeys.settings(),
    queryFn: () => api.settings.get(),
    refetchInterval: 30_000,
  });
  const coinPriceKobo = settingsQuery.data?.settings.coinPriceKobo ?? 0;

  const showToast = (msg: string) => {
    setSuccessToast(msg);
    setTimeout(() => {
      setSuccessToast(null);
    }, 4500);
  };

  // Auto-generate a clean walk-in customer identifier when cashier leaves name blank
  const generateWalkInName = () => {
    const code = Math.floor(1000 + Math.random() * 9000);
    return `Walk-in #${code}`;
  };

  // Grand Total of current customer cart
  const cartGrandTotalKobo = cartItems.reduce((sum, item) => sum + item.totalAmountKobo, 0);
  const totalPlaysCount = cartItems.reduce((sum, item) => sum + item.quantity, 0);
  const coinPackInCart = cartItems
    .filter(item => item.gameId === 'coin_pack')
    .reduce((sum, item) => sum + item.quantity, 0);
  const remainingCoinsForTab = Math.max(0, coinsRemaining - coinPackInCart);

  // Add prepaid coins directly to the current customer's tab/bill
  const handleAddQuickCoinsToCart = (coinCount: number) => {
    setError(null);
    if (!Number.isFinite(coinCount) || coinCount < 1 || coinCount > 100) {
      setError('Prepaid coin count must be a whole number between 1 and 100.');
      return;
    }
    if (coinsRemaining <= 0) {
      setError('You have no coins in your float. Ask the admin to allocate / top up coins before adding coins.');
      return;
    }
    if (coinPackInCart + coinCount > coinsRemaining) {
      setError(
        `Not enough coins in drawer — ${coinsRemaining} available${coinPackInCart > 0 ? ` (${coinPackInCart} already in this tab)` : ''}.`
      );
      return;
    }

    setCartItems(prev => {
      const existingIndex = prev.findIndex(item => item.gameId === 'coin_pack');
      if (existingIndex >= 0) {
        const updated = [...prev];
        const item = updated[existingIndex];
        const newQty = item.quantity + coinCount;
        updated[existingIndex] = {
          ...item,
          quantity: newQty,
          unitPriceKobo: coinPriceKobo,
          totalAmountKobo: coinPriceKobo * newQty,
          coinsRequiredSnapshot: 1,
          pricePerCoinKoboSnapshot: coinPriceKobo,
        };
        return updated;
      }

      const newItem: CartItem = {
        id: `draft_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        gameId: 'coin_pack',
        gameName: 'Prepaid Game Coins',
        gameCategory: 'COIN_GAME',
        quantity: coinCount,
        unitPriceKobo: coinPriceKobo,
        totalAmountKobo: coinPriceKobo * coinCount,
        coinsRequiredSnapshot: 1,
        pricePerCoinKoboSnapshot: coinPriceKobo,
      };
      return [...prev, newItem];
    });

    showToast(
      `Added ${coinCount} prepaid coin${coinCount === 1 ? '' : 's'} (${formatNaira(coinCount * coinPriceKobo)}) to current tab.`
    );
  };

  // Add a game to current customer cart
  const handleAddGameToCart = (game: Game) => {
    setError(null);
    setCartItems(prev => {
      const existingIndex = prev.findIndex(item => item.gameId === game.id);
      if (existingIndex >= 0) {
        // Increment quantity
        const updated = [...prev];
        const item = updated[existingIndex];
        const newQty = item.quantity + 1;
        updated[existingIndex] = {
          ...item,
          quantity: newQty,
          totalAmountKobo: item.unitPriceKobo * newQty,
        };
        return updated;
      } else {
        // Add new item
        const newItem: CartItem = {
          id: `draft_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          gameId: game.id,
          gameName: game.name,
          gameCategory: game.category,
          quantity: 1,
          unitPriceKobo: game.calculatedPriceKobo,
          totalAmountKobo: game.calculatedPriceKobo,
          coinsRequiredSnapshot: game.category === 'COIN_GAME' ? game.coinsRequired : undefined,
          pricePerCoinKoboSnapshot: game.category === 'COIN_GAME' ? game.pricePerCoinKobo : undefined,
        };
        return [...prev, newItem];
      }
    });
  };

  // Update item quantity
  const handleUpdateQuantity = (itemId: string, delta: number) => {
    const targetItem = cartItems.find(it => it.id === itemId);
    if (targetItem && targetItem.gameId === 'coin_pack' && delta > 0 && coinPackInCart + delta > coinsRemaining) {
      setError(`Only ${coinsRemaining} coin(s) available in drawer.`);
      return;
    }
    setError(null);
    setCartItems(prev => {
      return prev
        .map(item => {
          if (item.id === itemId) {
            const newQty = item.quantity + delta;
            if (newQty <= 0) return null;
            return {
              ...item,
              quantity: newQty,
              totalAmountKobo: item.unitPriceKobo * newQty,
            };
          }
          return item;
        })
        .filter(Boolean) as CartItem[];
    });
  };

  // Remove item completely
  const handleRemoveItem = (itemId: string) => {
    setCartItems(prev => prev.filter(item => item.id !== itemId));
  };

  // Switch to an existing saved customer tab
  const handleSelectTab = (tab: CustomerTab) => {
    setError(null);
    setSelectedTabId(tab.id);
    setCustomerName(tab.customerName);
    setStationOrNote(tab.stationOrNote || '');
    setPhoneNumber(tab.phoneNumber || '');
    setCartItems(
      tab.items.map(it => ({
        id: it.id,
        gameId: it.gameId,
        gameName: it.gameName,
        gameCategory: it.gameCategory,
        quantity: it.quantity,
        unitPriceKobo: it.unitPriceKobo,
        totalAmountKobo: it.totalAmountKobo,
        coinsRequiredSnapshot: it.coinsRequiredSnapshot,
        pricePerCoinKoboSnapshot: it.pricePerCoinKoboSnapshot,
      }))
    );
    setIsCheckingOut(false);
    setShowAllTabsModal(false);
    setMobilePosTab('CART');
  };

  // Start a fresh new customer tab / entry
  const handleStartNewTab = () => {
    setSelectedTabId(null);
    setCustomerName('');
    setStationOrNote('');
    setPhoneNumber('');
    setCartItems([]);
    setIsCheckingOut(false);
    setError(null);
    setMobilePosTab('CATALOG');
  };

  // Save / Update tab (keep entry open without paying yet)
  const saveTabMutation = useMutation({
    mutationFn: (vars: { tabId: string | null; payload: any }) =>
      vars.tabId ? api.tabs.update(vars.tabId, vars.payload) : api.tabs.create(vars.payload),
    onSuccess: (res, vars) => {
      queryClient.invalidateQueries({ queryKey: ['customerTabs'] });
      showToast(
        vars.tabId
          ? `Saved updates to Tab #${res.tab.tabNumber} for ${res.tab.customerName} (${formatNaira(res.tab.totalAmountKobo)}). Switched to new customer.`
          : `Saved Tab #${res.tab.tabNumber} for ${res.tab.customerName} (${formatNaira(res.tab.totalAmountKobo)}). Switched to new customer.`
      );
      handleStartNewTab();
    },
    onError: (err: any) => setError(err.message || 'Failed to save customer tab'),
  });

  const handleSaveTab = async () => {
    if (cartItems.length === 0) {
      setError('Please add at least one game to the customer\'s tab before saving.');
      return;
    }

    const effectiveCustomerName = customerName.trim() || generateWalkInName();

    setError(null);
    setSavingTab(true);

    try {
      await saveTabMutation.mutateAsync({
        tabId: selectedTabId,
        payload: {
          customerName: effectiveCustomerName,
          stationOrNote: stationOrNote.trim() || undefined,
          phoneNumber: phoneNumber.trim() || undefined,
          items: cartItems.map(it => ({
            ...(selectedTabId ? { id: it.id } : {}),
            gameId: it.gameId,
            quantity: it.quantity,
          })),
        },
      });
    } catch {
      // surfaced through onError
    } finally {
      setSavingTab(false);
    }
  };

  // Cancel / Delete open tab — confirmed through the in-app modal
  const deleteTabMutation = useMutation({
    mutationFn: (tabId: string) => api.tabs.delete(tabId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['customerTabs'] }),
    onError: (err: any) => setError(err.message || 'Failed to delete customer tab'),
  });

  const handleDeleteTab = async () => {
    setConfirmDeleteTab(false);
    if (!selectedTabId) {
      handleStartNewTab();
      return;
    }

    try {
      await deleteTabMutation.mutateAsync(selectedTabId);
      showToast(`Tab for "${customerName}" was cancelled.`);
      handleStartNewTab();
    } catch {
      // surfaced through onError
    }
  };

  // Quick prepaid coin sale (crowd mode) — no game named, instant cash/card after
  const openQuickCoinsModal = (presetCount?: number) => {
    setError(null);
    const activeName = customerName.trim();
    setQuickCustomerName(activeName);
    if (quickPaymentMethod === 'BANK_TRANSFER' && !quickSenderName.trim() && activeName) {
      setQuickSenderName(activeName);
    }
    if (presetCount && presetCount > 0) {
      setQuickCoinCount(String(presetCount));
    }
    setShowQuickCoins(true);
  };

  const resetQuickCoins = () => {
    setShowQuickCoins(false);
    setQuickCoinCount('');
    setQuickCustomerName('');
    setQuickPaymentReference('');
    setQuickSenderName('');
    setQuickSalePending(false);
    setError(null);
  };

  const quickCoinMutation = useMutation({
    mutationFn: (vars: {
      coins: number;
      paymentMethod: PaymentMethod;
      paymentReference?: string;
      senderName?: string;
      customerName?: string;
      businessDate?: string;
    }) => api.transactions.quickCoins(vars),
    onSuccess: (res, vars) => {
      // Refresh everything the sale touched — float, ledger, dashboard, shift strip
      queryClient.invalidateQueries({ queryKey: ['coinBalances'] });
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['reconciliation'] });
      queryClient.invalidateQueries({ queryKey: ['shiftStats'] });
      setSuccessToast(
        `Sold ${vars.coins} prepaid coins for ${formatNaira(res.transaction.totalAmountKobo)}${
          vars.businessDate ? ` (logged for ${vars.businessDate})` : ''
        }.`
      );
      resetQuickCoins();
    },
    onError: (err: any) => {
      setError(err.message || 'Quick coin sale failed');
      setQuickSalePending(false);
    },
  });

  // Quick prepaid coin sale (crowd mode) — no game named, payment captured inside the modal
  const handleQuickCoinSale = async () => {
    const count = parseInt(quickCoinCount, 10);
    if (!Number.isFinite(count) || count < 1 || count > 100) {
      setError('Coin count must be a whole number between 1 and 100.');
      return;
    }

    // Hard guard: never sell coins the cashier does not physically hold
    if (coinsRemaining <= 0) {
      setError('You have no coins in your float. Ask the admin to allocate / top up coins before selling.');
      return;
    }
    if (count > coinsRemaining) {
      setError(`Not enough coins in your float — only ${coinsRemaining} left. Reduce the count or ask the admin to top up.`);
      return;
    }

    const effectiveCustomer = quickCustomerName.trim() || customerName.trim() || generateWalkInName();
    const effectiveSender =
      quickPaymentMethod === 'BANK_TRANSFER'
        ? (quickSenderName.trim() || effectiveCustomer)
        : undefined;

    setQuickSalePending(true);
    setError(null);

    try {
      await quickCoinMutation.mutateAsync({
        coins: count,
        paymentMethod: quickPaymentMethod,
        paymentReference: quickPaymentReference.trim() || undefined,
        customerName: effectiveCustomer,
        senderName: effectiveSender,
        businessDate: isBackdatedMode ? salesBusinessDate : undefined,
      });
    } catch {
      // surfaced through onError
    }
  };

  // Checkout and settle payment
  const checkoutMutation = useMutation({
    mutationFn: async (vars: {
      tabId: string | null;
      customerName?: string;
      stationOrNote?: string;
      phoneNumber?: string;
      items: { id?: string; gameId: string; quantity: number }[];
      paymentMethod: PaymentMethod;
      paymentReference?: string;
      senderName?: string;
      businessDate?: string;
    }): Promise<Transaction> => {
      if (vars.tabId) {
        // First ensure tab is saved with latest cart items
        await api.tabs.update(vars.tabId, {
          customerName: vars.customerName || 'Guest Customer',
          stationOrNote: vars.stationOrNote,
          phoneNumber: vars.phoneNumber,
          items: vars.items,
        });

        // Checkout tab
        const res = await api.tabs.checkout(vars.tabId, {
          paymentMethod: vars.paymentMethod,
          paymentReference: vars.paymentReference,
          senderName: vars.senderName,
          businessDate: vars.businessDate,
        });
        return res.transaction;
      }

      // Direct multi-item checkout without saving open tab first
      const res = await api.transactions.create({
        customerName: vars.customerName,
        items: vars.items.map(({ id: _id, ...rest }) => rest),
        paymentMethod: vars.paymentMethod,
        paymentReference: vars.paymentReference,
        senderName: vars.senderName,
        businessDate: vars.businessDate,
      });
      return res.transaction;
    },
    onSuccess: txn => {
      // Refresh tabs, ledger, dashboard, shift strip, coin float and reconciliation
      queryClient.invalidateQueries({ queryKey: ['customerTabs'] });
      queryClient.invalidateQueries({ queryKey: ['transactions'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['shiftStats'] });
      queryClient.invalidateQueries({ queryKey: ['coinBalances'] });
      queryClient.invalidateQueries({ queryKey: ['reconciliation'] });

      setCompletedTxn(txn);
      if (onTransactionCreated) {
        onTransactionCreated(txn);
      }
    },
    onError: (err: any) => setError(err.message || 'Payment processing failed'),
  });

  const handleConfirmCheckout = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (cartItems.length === 0) {
      setError('Please add at least one game to this customer\'s bill before checking out.');
      return;
    }

    const effectiveCustomerName = customerName.trim() || generateWalkInName();
    if (!customerName.trim()) {
      setCustomerName(effectiveCustomerName);
    }

    const effectiveSenderName =
      paymentMethod === 'BANK_TRANSFER'
        ? (senderName.trim() || effectiveCustomerName)
        : undefined;

    setSubmittingPayment(true);
    try {
      await checkoutMutation.mutateAsync({
        tabId: selectedTabId,
        customerName: effectiveCustomerName,
        stationOrNote: stationOrNote.trim() || undefined,
        phoneNumber: phoneNumber.trim() || undefined,
        items: cartItems.map(it => ({
          id: it.id,
          gameId: it.gameId,
          quantity: it.quantity,
        })),
        paymentMethod,
        paymentReference: paymentReference.trim() || undefined,
        senderName: effectiveSenderName,
        businessDate: isBackdatedMode ? salesBusinessDate : undefined,
      });
    } catch {
      // surfaced through onError
    } finally {
      setSubmittingPayment(false);
    }
  };

  const resetFormForNextCustomer = () => {
    setCompletedTxn(null);
    setIsCheckingOut(false);
    setPaymentReference('');
    setSenderName('');
    setAmountTendered('');
    handleStartNewTab();
  };

  const handlePrintReceipt = () => {
    window.print();
  };

  // Filtered games in catalog
  const filteredGames = games.filter(g => {
    if (catalogCategory !== 'ALL' && g.category !== catalogCategory) return false;
    if (catalogSearch.trim()) {
      const q = catalogSearch.toLowerCase().trim();
      return (
        g.name.toLowerCase().includes(q) ||
        (g.description && g.description.toLowerCase().includes(q))
      );
    }
    return true;
  });

  // Live total for the quick coin sale modal
  const quickTotalKobo = (parseInt(quickCoinCount, 10) || 0) * coinPriceKobo;

  // Calculate change for cash payment
  const numericTendered = parseFloat(amountTendered) || 0;
  const tenderedKobo = Math.round(numericTendered * 100);
  const changeKobo = Math.max(0, tenderedKobo - cartGrandTotalKobo);

  // Total unpaid volume across all active customer tabs
  const totalOpenTabsKobo = activeTabs.reduce((s, t) => s + t.totalAmountKobo, 0);

  const selectedCurrentTab = activeTabs.find(t => t.id === selectedTabId);

  return (
    <div className="max-w-6xl mx-auto space-y-6">
      {/* Toast Notification */}
      {successToast && (
        <div className="fixed top-20 right-6 z-50 bg-emerald-600 text-white px-5 py-3 rounded-xl shadow-2xl shadow-emerald-950/60 flex items-center gap-3 border border-emerald-400/40 animate-in fade-in slide-in-from-top-4">
          <BookmarkCheck className="w-5 h-5 shrink-0" />
          <span className="text-sm font-medium">{successToast}</span>
        </div>
      )}

      {/* Cashier Shift Status Banner */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 flex items-center justify-center font-semibold text-sm">
            {user?.name.charAt(0)}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-semibold text-white text-sm">{user?.name}</span>
              <span className="text-[11px] text-slate-400 font-mono">({user?.role})</span>
            </div>
            <p className="text-xs text-slate-400">Cashier Terminal Active · Multi-Customer Session Hub</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 sm:gap-6">
          {canBackdateSales && (
            <div className="flex flex-wrap items-center gap-2 bg-slate-950 border border-slate-800 rounded-xl px-3 py-2">
              <Calendar className={`w-4 h-4 shrink-0 ${isBackdatedMode ? 'text-amber-400' : 'text-indigo-400'}`} />
              <div className="flex flex-col">
                <span className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  Sales Date
                </span>
                <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                  <input
                    type="date"
                    aria-label="Sales Business Date"
                    max={todayLagos}
                    value={salesBusinessDate}
                    onChange={e => {
                      if (e.target.value && e.target.value <= todayLagos) {
                        setSalesBusinessDate(e.target.value);
                      }
                    }}
                    className={`min-w-0 bg-slate-900 border rounded-lg px-2 py-1 text-xs font-mono outline-none ${
                      isBackdatedMode
                        ? 'border-amber-500/60 text-amber-300'
                        : 'border-slate-800 text-slate-200'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setSalesBusinessDate(todayLagos)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                      salesBusinessDate === todayLagos
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    onClick={() => setSalesBusinessDate(yesterdayLagos)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                      salesBusinessDate === yesterdayLagos
                        ? 'bg-amber-600 text-white'
                        : 'bg-slate-900 border border-slate-800 text-slate-400 hover:text-white'
                    }`}
                  >
                    Yesterday
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="flex items-center gap-6">
            <div>
              <span className="text-[11px] uppercase tracking-wider text-slate-400 block">Today's Settled Sales</span>
              <span className="text-lg font-bold text-white font-mono tabular-nums">{shiftCount} sales</span>
            </div>
            <div className="h-8 w-px bg-slate-800" />
            <div>
              <span className="text-[11px] uppercase tracking-wider text-slate-400 block">Total Shift Collected</span>
              <span className="text-lg font-bold text-emerald-400 font-mono tabular-nums">{formatNaira(shiftTotalKobo)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Missed / Backdated Sales Active Notice */}
      {isBackdatedMode && (
        <div className="bg-amber-950/40 border border-amber-500/40 rounded-2xl p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Calendar className="w-5 h-5 text-amber-400 shrink-0" />
            <div className="text-xs">
              <p className="font-bold text-amber-200">
                Missed Sales Mode Active — Recording for {formatLagosDate(`${salesBusinessDate}T12:00:00Z`)} ({salesBusinessDate})
              </p>
              <p className="text-amber-300/80 mt-0.5">
                Any payments or quick coin sales completed now will post to {salesBusinessDate} without affecting today&apos;s dashboard or reconciliation.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSalesBusinessDate(todayLagos)}
            className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-xs font-semibold transition cursor-pointer shrink-0"
          >
            Switch Back to Today
          </button>
        </div>
      )}

      {/* Low coin stock alert now shows once per load for 10s via React-Toastify */}

      {/* =========================================================================
          ACTIVE CUSTOMER TABS STRIP (Open Entries / Up to 20+ Customers at Once)
         ========================================================================= */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-600/20 text-indigo-400 flex items-center justify-center">
              <Users className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-white">
                  {user?.role === 'ADMIN' ? 'All Active Customer Tabs' : 'My Active Customer Tabs'}
                </h2>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold font-mono bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                  {activeTabs.length} active {activeTabs.length === 1 ? 'customer' : 'customers'}
                </span>
                {user?.role !== 'ADMIN' && (
                  <span className="text-[10px] text-slate-400 font-medium hidden sm:inline">
                    (Your counter only)
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400">
                {user?.role === 'ADMIN'
                  ? 'Active player sessions across all cashier counters · Select any tab to checkout or manage'
                  : 'Your active customer sessions · Select games, save tab, and collect payment when they exit'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {activeTabs.length > 0 && (
              <button
                type="button"
                onClick={() => setShowAllTabsModal(true)}
                className="px-3 py-1.5 rounded-lg border border-slate-700 bg-slate-800 text-xs font-medium text-slate-200 hover:bg-slate-700 hover:text-white transition cursor-pointer flex items-center gap-1.5"
              >
                <Search className="w-3.5 h-3.5" />
                View & Search All ({activeTabs.length})
              </button>
            )}

            <button
              type="button"
              onClick={handleStartNewTab}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                selectedTabId === null
                  ? 'bg-indigo-600 text-white shadow-sm ring-2 ring-indigo-400/50'
                  : 'bg-indigo-600/20 text-indigo-300 border border-indigo-500/30 hover:bg-indigo-600 hover:text-white'
              }`}
            >
              <Plus className="w-4 h-4" />
              New Customer Tab
            </button>
          </div>
        </div>

        {/* Scrollable Customer Tabs Strip */}
        {activeTabs.length === 0 ? (
          <div className="p-4 rounded-xl bg-slate-950/60 border border-slate-800/80 text-center">
            <p className="text-xs text-slate-400">
              No open customer tabs currently active. Create an entry below, select games, and click <strong className="text-indigo-300">"Save Tab (Keep Open)"</strong> to track any customer until they pay.
            </p>
          </div>
        ) : (
          <div className="flex items-center gap-2.5 overflow-x-auto pb-1 pt-1 no-scrollbar">
            {/* "New Draft Tab" Chip */}
            <button
              type="button"
              onClick={handleStartNewTab}
              className={`shrink-0 px-3 py-2 rounded-xl text-left border transition cursor-pointer flex items-center gap-2.5 ${
                selectedTabId === null
                  ? 'bg-indigo-600/25 border-indigo-500 text-white shadow-sm'
                  : 'bg-slate-950 border-slate-800 text-slate-400 hover:border-slate-700 hover:text-slate-200'
              }`}
            >
              <div className={`w-2.5 h-2.5 rounded-full ${selectedTabId === null ? 'bg-indigo-400 animate-pulse' : 'bg-slate-600'}`} />
              <div>
                <div className="text-xs font-semibold whitespace-nowrap">
                  {selectedTabId === null ? (customerName.trim() || 'New Customer Entry') : '+ New Customer Tab'}
                </div>
                <div className="text-[10px] text-slate-400 font-mono">
                  {selectedTabId === null ? `${cartItems.length} games · ${formatNaira(cartGrandTotalKobo)}` : 'Draft sale'}
                </div>
              </div>
            </button>

            {/* Existing Open Customer Tabs Chips */}
            {activeTabs.map(tab => {
              const isSelected = selectedTabId === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleSelectTab(tab)}
                  className={`shrink-0 px-3.5 py-2 rounded-xl text-left border transition cursor-pointer flex items-center gap-2.5 ${
                    isSelected
                      ? 'bg-emerald-600/20 border-emerald-500 text-white shadow-md shadow-emerald-950/40 ring-1 ring-emerald-500/50'
                      : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700 hover:bg-slate-900'
                  }`}
                >
                  <div className="w-2.5 h-2.5 rounded-full bg-emerald-400 shrink-0" />
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-bold text-white whitespace-nowrap">
                        {tab.customerName}
                      </span>
                      {tab.stationOrNote && (
                        <span className="text-[10px] text-slate-400 font-mono">
                          ({tab.stationOrNote})
                        </span>
                      )}
                      {user?.role === 'ADMIN' && (
                        <span className="text-[9px] text-indigo-300 font-semibold px-1.5 py-0.5 bg-indigo-500/20 border border-indigo-500/30 rounded whitespace-nowrap">
                          👤 {tab.cashierName}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono flex items-center gap-1.5 mt-0.5">
                      <span className="text-slate-400">{tab.items.length} {tab.items.length === 1 ? 'game' : 'games'}</span>
                      <span className="text-slate-600">·</span>
                      <span className="font-semibold text-emerald-400">{formatNaira(tab.totalAmountKobo)}</span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {error && (
        <div className="p-4 bg-red-950/60 border border-red-800 rounded-xl flex items-center gap-3 text-red-200 text-sm">
          <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* =========================================================================
          MAIN POS WORKSPACE: RESPONSIVE 2-COLUMN LAYOUT
          Mobile: Fast toggle between Catalog & Customer Bill
          Desktop: Side-by-side simultaneous POS counter
         ========================================================================= */}

      {/* Mobile Mode Switcher (Visible on < lg) */}
      <div className="lg:hidden flex items-center bg-slate-900 border border-slate-800 rounded-2xl p-1 gap-1">
        <button
          type="button"
          onClick={() => setMobilePosTab('CATALOG')}
          className={`flex-1 py-2.5 px-3 rounded-xl text-xs font-bold transition flex items-center justify-center gap-2 min-h-[44px] cursor-pointer ${
            mobilePosTab === 'CATALOG'
              ? 'bg-indigo-600 text-white shadow-md shadow-indigo-950'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <Gamepad2 className="w-4 h-4" />
          <span>Game Catalog ({games.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setMobilePosTab('CART')}
          className={`flex-1 py-2.5 px-3 rounded-xl text-xs font-bold transition flex items-center justify-center gap-2 min-h-[44px] cursor-pointer ${
            mobilePosTab === 'CART'
              ? 'bg-indigo-600 text-white shadow-md shadow-indigo-950'
              : 'text-slate-400 hover:text-white'
          }`}
        >
          <ShoppingCart className="w-4 h-4" />
          <span>Bill ({cartItems.length})</span>
          {cartItems.length > 0 && (
            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-emerald-500/20 text-emerald-300 font-bold">
              {formatNaira(cartGrandTotalKobo)}
            </span>
          )}
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* LEFT COLUMN: Customer & Cart / Checkout (5 cols on lg) */}
        <div className={`lg:col-span-5 space-y-6 ${mobilePosTab === 'CART' ? 'block' : 'hidden lg:block'}`}>
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 space-y-6 shadow-xl">
            {/* Customer Information Header */}
            <div>
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2">
                  <div className="w-6 h-6 rounded-md bg-indigo-500/20 text-indigo-400 flex items-center justify-center text-xs font-bold">
                    1
                  </div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                    Customer Information
                  </h3>
                </div>

                {selectedCurrentTab ? (
                  <span className="px-2 py-0.5 rounded text-[11px] font-mono font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                    Tab #{selectedCurrentTab.tabNumber}
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-slate-800 text-slate-400">
                    Draft Entry
                  </span>
                )}
              </div>

              <div className="space-y-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-300 uppercase tracking-wider mb-1">
                    Customer Name or Identifier <span className="text-slate-500 font-normal normal-case">(Optional — auto-generated if blank)</span>
                  </label>
                  <input
                    type="text"
                    value={customerName}
                    onChange={e => setCustomerName(e.target.value)}
                    placeholder="e.g. Chinedu, Alvin (or leave blank to auto-generate)"
                    className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder-slate-500 focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 outline-none"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 uppercase tracking-wider mb-1">
                      Station / Table Note
                    </label>
                    <input
                      type="text"
                      value={stationOrNote}
                      onChange={e => setStationOrNote(e.target.value)}
                      placeholder="e.g. TV 3, Table 2"
                      className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 outline-none"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 uppercase tracking-wider mb-1">
                      Phone Number (Optional)
                    </label>
                    <input
                      type="text"
                      value={phoneNumber}
                      onChange={e => setPhoneNumber(e.target.value)}
                      placeholder="e.g. 08050870100"
                      className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-slate-100 placeholder-slate-500 focus:border-indigo-500 outline-none"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Selected Games for this Customer (Multi-Game Cart) */}
            <div>
              <div className="flex items-center justify-between mb-3 border-t border-slate-800 pt-4">
                <div className="flex items-center gap-2">
                  <div className="w-6 h-6 rounded-md bg-indigo-500/20 text-indigo-400 flex items-center justify-center text-xs font-bold">
                    2
                  </div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                    Selected Games ({cartItems.length})
                  </h3>
                </div>
                {cartItems.length > 0 && (
                  <span className="text-xs text-slate-400 font-mono">
                    {totalPlaysCount} total plays
                  </span>
                )}
              </div>

              {cartItems.length === 0 ? (
                <div className="p-6 rounded-xl border border-dashed border-slate-800 bg-slate-950/50 text-center space-y-2">
                  <Gamepad2 className="w-8 h-8 text-slate-600 mx-auto" />
                  <p className="text-xs font-semibold text-slate-300">No games added to customer tab yet</p>
                  <p className="text-[11px] text-slate-500">
                    Click any PlayStation game, Snooker table, Coin arcade, or Board game from the catalog on the right to add to this customer's bill.
                  </p>
                </div>
              ) : (
                <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
                  {cartItems.map(item => (
                    <div
                      key={item.id}
                      className="p-3 rounded-xl bg-slate-950 border border-slate-800 flex items-center justify-between gap-3 group hover:border-slate-700 transition"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-white truncate">{item.gameName}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded font-mono bg-slate-800 text-slate-400">
                            {item.gameCategory === 'PS_GAME'
                              ? 'PS'
                              : item.gameCategory === 'SNOOKER'
                              ? 'Snooker'
                              : item.gameCategory === 'BOARD_GAME'
                              ? 'Board'
                              : 'Arcade'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                          {formatNaira(item.unitPriceKobo)} each
                          {item.coinsRequiredSnapshot && ` · ${item.coinsRequiredSnapshot * item.quantity} coins`}
                        </div>
                      </div>

                      {/* Quantity Stepper & Price */}
                      <div className="flex items-center gap-3 shrink-0">
                        <div className="flex items-center rounded-lg bg-slate-900 border border-slate-800 p-0.5">
                          <button
                            type="button"
                            onClick={() => handleUpdateQuantity(item.id, -1)}
                            className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded transition cursor-pointer"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span className="px-2 text-xs font-mono font-bold text-white">
                            {item.quantity}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleUpdateQuantity(item.id, 1)}
                            className="p-1 text-slate-400 hover:text-white hover:bg-slate-800 rounded transition cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <div className="text-right min-w-[70px]">
                          <span className="text-xs font-bold font-mono text-emerald-400 block">
                            {formatNaira(item.totalAmountKobo)}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleRemoveItem(item.id)}
                          className="text-slate-500 hover:text-red-400 p-1 rounded transition cursor-pointer"
                          title="Remove item"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Bill Summary & Main Action Bar */}
            <div className="border-t border-slate-800 pt-4 space-y-4">
              <div className="flex items-baseline justify-between">
                <div>
                  <span className="text-xs uppercase tracking-wider text-slate-400 block">Total Due</span>
                  <span className="text-xs text-slate-500">
                    {cartItems.length} {cartItems.length === 1 ? 'game type' : 'game types'} · {totalPlaysCount} plays
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-2xl font-extrabold text-emerald-400 font-mono">
                    {formatNaira(cartGrandTotalKobo)}
                  </span>
                </div>
              </div>

              {/* Action Buttons: Save Tab (Open) vs Settle Payment */}
              {!isCheckingOut ? (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    {/* Action 1: Save Tab (Hold open without paying) */}
                    <button
                      type="button"
                      onClick={handleSaveTab}
                      disabled={savingTab || cartItems.length === 0}
                      className="py-3 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 active:bg-slate-850 text-slate-100 font-semibold text-xs flex items-center justify-center gap-2 border border-slate-700 transition disabled:opacity-40 cursor-pointer shadow-sm"
                    >
                      {savingTab ? (
                        <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      ) : (
                        <>
                          <Save className="w-4 h-4 text-indigo-400" />
                          {selectedTabId ? 'Save & Keep Open' : 'Save Tab (Hold Open)'}
                        </>
                      )}
                    </button>

                    {/* Action 3: Quick prepaid coin sale (crowd mode) */}
                    <button
                      type="button"
                      onClick={() => openQuickCoinsModal()}
                      className="py-3 px-3 rounded-xl bg-amber-600/20 hover:bg-amber-600/30 active:bg-amber-600/40 text-amber-300 font-semibold text-xs flex items-center justify-center gap-2 border border-amber-500/30 transition cursor-pointer shadow-sm"
                    >
                      <Coins className="w-4 h-4" />
                      Quick Coin Sale
                    </button>

                    {/* Action 2: Proceed to Checkout / Payment */}
                    <button
                      type="button"
                      onClick={() => {
                        if (cartItems.length === 0) {
                          setError('Please add games to the customer\'s bill before receiving payment.');
                          return;
                        }
                        const resolvedName = customerName.trim() || generateWalkInName();
                        if (!customerName.trim()) {
                          setCustomerName(resolvedName);
                        }
                        if (paymentMethod === 'BANK_TRANSFER' && !senderName.trim()) {
                          setSenderName(resolvedName);
                        }
                        setError(null);
                        setIsCheckingOut(true);
                      }}
                      disabled={cartItems.length === 0}
                      className="py-3 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 active:bg-indigo-700 text-white font-semibold text-xs flex items-center justify-center gap-2 transition disabled:opacity-40 cursor-pointer shadow-lg shadow-indigo-600/30"
                    >
                      <Receipt className="w-4 h-4" />
                      Receive Payment
                    </button>
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1">
                    <span className="flex items-center gap-1">
                      <HelpCircle className="w-3.5 h-3.5 text-slate-500" />
                      Click "Save Tab" to hold for later payment
                    </span>
                    {selectedTabId && (
                      <button
                        type="button"
                        onClick={handleDeleteTab}
                        className="text-red-400 hover:underline cursor-pointer"
                      >
                        Cancel / Discard Tab
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                /* Checkout Payment Mode */
                <form onSubmit={handleConfirmCheckout} className="space-y-4 bg-slate-950/80 border border-indigo-500/30 rounded-xl p-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="text-xs font-bold uppercase tracking-wider text-white flex items-center gap-1.5">
                        <Receipt className="w-4 h-4 text-indigo-400" />
                        Receive Payment for {customerName}
                      </span>
                      {isBackdatedMode && (
                        <span className="text-[11px] text-amber-300 font-mono block mt-0.5">
                          Posting to sales date: {salesBusinessDate}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsCheckingOut(false)}
                      className="text-xs text-slate-400 hover:text-white cursor-pointer"
                    >
                      Back
                    </button>
                  </div>

                  {/* Payment Method Selector */}
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => setPaymentMethod('CASH')}
                      className={`p-2.5 rounded-xl border text-center transition cursor-pointer ${
                        paymentMethod === 'CASH'
                          ? 'bg-emerald-600/20 border-emerald-500 text-white font-bold'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Banknote className="w-4 h-4 mx-auto mb-1 text-emerald-400" />
                      <span className="text-xs">Cash</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setPaymentMethod('POS')}
                      className={`p-2.5 rounded-xl border text-center transition cursor-pointer ${
                        paymentMethod === 'POS'
                          ? 'bg-indigo-600/20 border-indigo-500 text-white font-bold'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <CreditCard className="w-4 h-4 mx-auto mb-1 text-indigo-400" />
                      <span className="text-xs">POS / Card</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setPaymentMethod('BANK_TRANSFER');
                        const resolvedName = customerName.trim() || generateWalkInName();
                        if (!customerName.trim()) setCustomerName(resolvedName);
                        if (!senderName.trim()) setSenderName(resolvedName);
                      }}
                      className={`p-2.5 rounded-xl border text-center transition cursor-pointer ${
                        paymentMethod === 'BANK_TRANSFER'
                          ? 'bg-violet-600/20 border-violet-500 text-white font-bold'
                          : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <SendHorizontal className="w-4 h-4 mx-auto mb-1 text-violet-400" />
                      <span className="text-xs">Transfer</span>
                    </button>
                  </div>

                  {/* Bank Transfer specific requirements */}
                  {paymentMethod === 'BANK_TRANSFER' && (
                    <div className="space-y-2.5 p-3 rounded-lg bg-violet-950/30 border border-violet-800/50">
                      <div>
                        <label className="block text-[11px] font-semibold text-violet-200 mb-1">
                          Sender Full Name <span className="text-violet-300/70 font-normal">(Defaults to customer name if unchanged)</span>
                        </label>
                        <input
                          type="text"
                          value={senderName}
                          onChange={e => setSenderName(e.target.value)}
                          placeholder={customerName.trim() || 'e.g. John Kelechi Okafor'}
                          className="w-full rounded-lg border border-violet-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-violet-400 outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                          Transfer Ref / Session ID (Optional)
                        </label>
                        <input
                          type="text"
                          value={paymentReference}
                          onChange={e => setPaymentReference(e.target.value)}
                          placeholder="e.g. GTBank / 09283719"
                          className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-violet-400 outline-none"
                        />
                      </div>

                      {/* Bank accounts to show the customer */}
                      {bankAccounts.length > 0 && (
                        <div className="pt-2 border-t border-violet-800/40">
                          <div className="flex items-center gap-1.5 mb-2">
                            <Landmark className="w-3.5 h-3.5 text-violet-300" />
                            <span className="text-[10px] font-bold uppercase tracking-wider text-violet-200">
                              Show the customer these accounts
                            </span>
                          </div>
                          <div className="space-y-2">
                            {bankAccounts.map(acc => (
                              <div
                                key={acc.id}
                                className="flex items-center justify-between gap-2 bg-slate-950 border border-violet-900/50 rounded-lg px-3 py-2"
                              >
                                <div className="min-w-0">
                                  <div className="text-xs font-semibold text-white truncate">
                                    {acc.bankName}
                                    {acc.label && <span className="text-[10px] text-violet-300 ml-1.5">({acc.label})</span>}
                                  </div>
                                  <div className="text-[11px] text-slate-400 font-mono truncate">
                                    {acc.accountNumber} · {acc.accountName}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => handleCopyAccountNumber(acc.accountNumber)}
                                  className="shrink-0 p-1.5 rounded-lg bg-violet-600/20 hover:bg-violet-600/40 text-violet-200 transition cursor-pointer"
                                  title="Copy account number"
                                >
                                  <Copy className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      {bankAccounts.length === 0 && (
                        <div className="pt-2 border-t border-violet-800/40 text-[11px] text-violet-300/70">
                          No bank accounts configured yet — ask the admin to add them under "Transfer Accounts".
                        </div>
                      )}
                    </div>
                  )}

                  {/* POS Specific reference */}
                  {paymentMethod === 'POS' && (
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                        POS Slip RRN / Auth Code (Recommended)
                      </label>
                      <input
                        type="text"
                        value={paymentReference}
                        onChange={e => setPaymentReference(e.target.value)}
                        placeholder="e.g. POS-SLIP-9923 or 008129"
                        className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-indigo-400 outline-none"
                      />
                    </div>
                  )}

                  {/* Cash Change Calculator */}
                  {paymentMethod === 'CASH' && (
                    <div className="grid grid-cols-2 gap-2 p-2.5 rounded-lg bg-slate-900 border border-slate-800">
                      <div>
                        <label className="block text-[10px] font-semibold uppercase text-slate-400 mb-0.5">
                          Cash Tendered (₦)
                        </label>
                        <input
                          type="number"
                          value={amountTendered}
                          onChange={e => setAmountTendered(e.target.value)}
                          placeholder={String(cartGrandTotalKobo / 100)}
                          className="w-full rounded bg-slate-950 border border-slate-800 px-2 py-1 text-xs text-white font-mono outline-none"
                        />
                      </div>
                      <div className="text-right">
                        <span className="block text-[10px] font-semibold uppercase text-slate-400 mb-0.5">
                          Change Due
                        </span>
                        <span className="text-sm font-bold font-mono text-emerald-400">
                          {formatNaira(changeKobo)}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Settle Submit Button */}
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setIsCheckingOut(false)}
                      className="px-3 py-2.5 rounded-xl border border-slate-800 text-slate-400 hover:text-white text-xs font-semibold cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={submittingPayment}
                      className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/30 transition cursor-pointer"
                    >
                      {submittingPayment ? (
                        <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      ) : (
                        <>
                          <CheckCircle2 className="w-4 h-4" />
                          Confirm & Collect {formatNaira(cartGrandTotalKobo)}
                        </>
                      )}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>

        {/* =========================================================================
            QUICK COIN SALE PANEL (crowd mode — prepaid coins, no game named)
           ========================================================================= */}
        {showQuickCoins && (
          <div
            onClick={resetQuickCoins}
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
          >
            <div
              onClick={e => e.stopPropagation()}
              className="bg-slate-900 border border-amber-500/30 rounded-2xl max-w-md w-full p-6 shadow-2xl relative text-slate-100 space-y-4 max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between pb-3 border-b border-slate-800">
                <div>
                  <div className="flex items-center gap-2">
                    <Coins className="w-5 h-5 text-amber-400" />
                    <h3 className="font-bold text-white text-base">Quick Coin Sale</h3>
                    <span className="text-[11px] font-mono text-amber-300">· Standalone Sale</span>
                  </div>
                  {isBackdatedMode && (
                    <span className="text-[11px] text-amber-300 font-mono block mt-0.5">
                      Posting to sales date: {salesBusinessDate}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={resetQuickCoins}
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Coin float remaining */}
              <div
                className={`p-3 rounded-xl border flex items-center justify-between gap-3 ${
                  coinsRemaining <= 0
                    ? 'bg-red-950/40 border-red-800/60'
                    : coinsRemaining < 50
                      ? 'bg-amber-950/30 border-amber-700/50'
                      : 'bg-slate-950 border-slate-800'
                }`}
              >
                <div>
                  <span className="block text-[11px] uppercase tracking-wider text-slate-400">
                    Coins in your float
                  </span>
                  <span
                    className={`text-lg font-bold font-mono ${
                      coinsRemaining <= 0 ? 'text-red-400' : coinsRemaining < 50 ? 'text-amber-400' : 'text-white'
                    }`}
                  >
                    {coinsRemaining} coins
                  </span>
                </div>
                {coinsRemaining < 50 && (
                  <span className="text-[11px] text-amber-300 font-semibold text-right">
                    Low stock — ask admin
                    <br />
                    to top up coins
                  </span>
                )}
              </div>

              {/* Quick preset amounts */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Coin count <span className="text-red-400">*</span>
                </label>
                <div className="grid grid-cols-5 gap-2 mb-2">
                  {[5, 10, 20, 50, 100].map(n => (
                    <button
                      key={n}
                      type="button"
                      disabled={quickSalePending}
                      onClick={() => setQuickCoinCount(String(n))}
                      className={`py-2.5 rounded-xl border text-sm font-bold transition cursor-pointer disabled:opacity-40 ${
                        quickCoinCount === String(n)
                          ? 'bg-amber-600/25 border-amber-500 text-amber-200 ring-1 ring-amber-500/50'
                          : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-amber-600/60 hover:text-amber-300'
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={quickCoinCount}
                  onChange={e => setQuickCoinCount(e.target.value)}
                  placeholder="Or type a custom amount (1–100)"
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-amber-500 focus:ring-1 focus:ring-amber-500 outline-none"
                />
              </div>

              {/* Payment method */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1.5">
                  Payment method <span className="text-red-400">*</span>
                </label>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setQuickPaymentMethod('CASH')}
                    className={`p-2.5 rounded-xl border text-center transition cursor-pointer ${
                      quickPaymentMethod === 'CASH'
                        ? 'bg-emerald-600/20 border-emerald-500 text-white font-bold'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Banknote className="w-4 h-4 mx-auto mb-1 text-emerald-400" />
                    <span className="text-xs">Cash</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setQuickPaymentMethod('POS')}
                    className={`p-2.5 rounded-xl border text-center transition cursor-pointer ${
                      quickPaymentMethod === 'POS'
                        ? 'bg-indigo-600/20 border-indigo-500 text-white font-bold'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <CreditCard className="w-4 h-4 mx-auto mb-1 text-indigo-400" />
                    <span className="text-xs">POS / Card</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQuickPaymentMethod('BANK_TRANSFER');
                      const resolvedName = quickCustomerName.trim() || customerName.trim() || generateWalkInName();
                      if (!quickCustomerName.trim()) setQuickCustomerName(resolvedName);
                      if (!quickSenderName.trim()) setQuickSenderName(resolvedName);
                    }}
                    className={`p-2.5 rounded-xl border text-center transition cursor-pointer ${
                      quickPaymentMethod === 'BANK_TRANSFER'
                        ? 'bg-violet-600/20 border-violet-500 text-white font-bold'
                        : 'bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <SendHorizontal className="w-4 h-4 mx-auto mb-1 text-violet-400" />
                    <span className="text-xs">Transfer</span>
                  </button>
                </div>
              </div>

              {/* Optional Customer Name (reused for transfer if left blank) */}
              <div>
                <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                  Customer Name <span className="text-slate-500 font-normal">(Optional — auto-generated if blank)</span>
                </label>
                <input
                  type="text"
                  value={quickCustomerName}
                  onChange={e => setQuickCustomerName(e.target.value)}
                  placeholder="e.g. Tunde (or leave blank to auto-generate)"
                  className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-amber-500 outline-none"
                />
              </div>

              {/* POS reference */}
              {quickPaymentMethod === 'POS' && (
                <div>
                  <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                    POS Slip RRN / Auth Code (Recommended)
                  </label>
                  <input
                    type="text"
                    value={quickPaymentReference}
                    onChange={e => setQuickPaymentReference(e.target.value)}
                    placeholder="e.g. POS-SLIP-9923 or 008129"
                    className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-indigo-400 outline-none"
                  />
                </div>
              )}

              {/* Bank transfer requirements */}
              {quickPaymentMethod === 'BANK_TRANSFER' && (
                <div className="space-y-2.5 p-3 rounded-lg bg-violet-950/30 border border-violet-800/50">
                  <div>
                    <label className="block text-[11px] font-semibold text-violet-200 mb-1">
                      Sender Full Name <span className="text-violet-300/70 font-normal">(Uses customer name if left blank)</span>
                    </label>
                    <input
                      type="text"
                      value={quickSenderName}
                      onChange={e => setQuickSenderName(e.target.value)}
                      placeholder={quickCustomerName.trim() || customerName.trim() || 'Auto-filled from customer name'}
                      className="w-full rounded-lg border border-violet-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-violet-400 outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-300 mb-1">
                      Transfer Ref / Session ID (Optional)
                    </label>
                    <input
                      type="text"
                      value={quickPaymentReference}
                      onChange={e => setQuickPaymentReference(e.target.value)}
                      placeholder="e.g. GTBank / 09283719"
                      className="w-full rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:border-violet-400 outline-none"
                    />
                  </div>

                  {bankAccounts.length > 0 && (
                    <div className="pt-2 border-t border-violet-800/40">
                      <div className="flex items-center gap-1.5 mb-2">
                        <Landmark className="w-3.5 h-3.5 text-violet-300" />
                        <span className="text-[10px] font-bold uppercase tracking-wider text-violet-200">
                          Show the customer these accounts
                        </span>
                      </div>
                      <div className="space-y-2">
                        {bankAccounts.map(acc => (
                          <div
                            key={acc.id}
                            className="flex items-center justify-between gap-2 bg-slate-950 border border-violet-900/50 rounded-lg px-3 py-2"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-white truncate">
                                {acc.bankName}
                                {acc.label && <span className="text-[10px] text-violet-300 ml-1.5">({acc.label})</span>}
                              </div>
                              <div className="text-[11px] text-slate-400 font-mono truncate">
                                {acc.accountNumber} · {acc.accountName}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleCopyAccountNumber(acc.accountNumber)}
                              className="shrink-0 p-1.5 rounded-lg bg-violet-600/20 hover:bg-violet-600/40 text-violet-200 transition cursor-pointer"
                              title="Copy account number"
                            >
                              <Copy className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {bankAccounts.length === 0 && (
                    <div className="pt-2 border-t border-violet-800/40 text-[11px] text-violet-300/70">
                      No bank accounts configured yet — ask the admin to add them under "Transfer Accounts".
                    </div>
                  )}
                </div>
              )}

              {error && (
                <div className="p-3 rounded-xl bg-red-950/40 border border-red-800/50 text-red-200 text-xs">
                  {error}
                </div>
              )}

              {/* Live total + submit */}
              <div className="flex items-center justify-between pt-1">
                <span className="text-xs text-slate-400">
                  Total due
                  <span className="block text-lg font-bold text-amber-400 font-mono">
                    {formatNaira(quickTotalKobo)}
                  </span>
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={resetQuickCoins}
                    className="px-4 py-2.5 rounded-xl border border-slate-800 text-slate-400 hover:text-white text-sm font-semibold transition cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleQuickCoinSale}
                    disabled={
                      quickSalePending ||
                      !quickCoinCount.trim() ||
                      coinsRemaining <= 0 ||
                      (parseInt(quickCoinCount, 10) || 0) > coinsRemaining
                    }
                    className="py-2.5 px-4 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white font-bold text-sm flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    {quickSalePending ? (
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    ) : (
                      <>
                        <Coins className="w-4 h-4" />
                        Sell {quickCoinCount.trim() || '?'} Coins
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* RIGHT COLUMN: Games Selection Catalog (7 cols on lg) */}
        <div className={`lg:col-span-7 space-y-4 ${mobilePosTab === 'CATALOG' ? 'block' : 'hidden lg:block'}`}>
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 sm:p-6 space-y-4 shadow-xl">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Gamepad2 className="w-4 h-4 text-indigo-400" />
                  Select Games to Add
                </h3>
                <p className="text-xs text-slate-400">
                  Click any game to add it to the active customer's bill
                </p>
              </div>

              {/* Search Bar */}
              <div className="relative min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-2.5" />
                <input
                  type="text"
                  value={catalogSearch}
                  onChange={e => setCatalogSearch(e.target.value)}
                  placeholder="Search games..."
                  className="w-full rounded-xl border border-slate-800 bg-slate-950 pl-8 pr-3 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:border-indigo-500 outline-none"
                />
              </div>
            </div>

            {/* Category Filter Pills */}
            <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
              <button
                type="button"
                onClick={() => setCatalogCategory('ALL')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                  catalogCategory === 'ALL'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-950 border border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                All Games ({games.length})
              </button>

              <button
                type="button"
                onClick={() => setCatalogCategory('PS_GAME')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition cursor-pointer flex items-center gap-1.5 ${
                  catalogCategory === 'PS_GAME'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-950 border border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <Gamepad2 className="w-3.5 h-3.5 text-indigo-400" />
                PlayStation ({games.filter(g => g.category === 'PS_GAME').length})
              </button>

              <button
                type="button"
                onClick={() => setCatalogCategory('SNOOKER')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition cursor-pointer flex items-center gap-1.5 ${
                  catalogCategory === 'SNOOKER'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-950 border border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <CircleDot className="w-3.5 h-3.5 text-emerald-400" />
                Snooker Table ({games.filter(g => g.category === 'SNOOKER').length})
              </button>

              <button
                type="button"
                onClick={() => setCatalogCategory('COIN_GAME')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition cursor-pointer flex items-center gap-1.5 ${
                  catalogCategory === 'COIN_GAME'
                    ? 'bg-amber-600 text-white'
                    : 'bg-slate-950 border border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <Coins className="w-3.5 h-3.5 text-amber-400" />
                Coin Arcade ({games.filter(g => g.category === 'COIN_GAME').length})
              </button>

              <button
                type="button"
                onClick={() => setCatalogCategory('BOARD_GAME')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition cursor-pointer flex items-center gap-1.5 ${
                  catalogCategory === 'BOARD_GAME'
                    ? 'bg-purple-600 text-white'
                    : 'bg-slate-950 border border-slate-800 text-slate-400 hover:text-white'
                }`}
              >
                <Dices className="w-3.5 h-3.5 text-purple-400" />
                Board Games ({games.filter(g => g.category === 'BOARD_GAME').length})
              </button>
            </div>

            {/* Quick Coin Options — shown directly under Coin Arcade tab (adds to active customer tab) */}
            {catalogCategory === 'COIN_GAME' && (
              <div className="p-4 rounded-xl bg-amber-950/20 border border-amber-500/30 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="p-1.5 rounded-lg bg-amber-500/20 text-amber-400">
                      <Coins className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-white flex items-center gap-1.5">
                        Quick Coin Options
                        <span className="text-[11px] font-mono text-amber-300 font-semibold">
                          · Add to Current Tab
                        </span>
                      </h4>
                      <p className="text-[11px] text-slate-400">
                        {formatNaira(coinPriceKobo)} per coin ·{' '}
                        <span className={remainingCoinsForTab <= 0 ? 'text-rose-400 font-semibold' : 'text-amber-300 font-semibold'}>
                          {remainingCoinsForTab} left available
                          {coinPackInCart > 0 ? ` (${coinPackInCart} in tab)` : ''}
                        </span>
                      </p>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-3 sm:grid-cols-7 gap-2">
                  {[1, 2, 5, 10, 20, 50, 100].map(preset => {
                    const outOfStock = coinsRemaining <= 0 || preset > remainingCoinsForTab;
                    return (
                      <button
                        key={preset}
                        type="button"
                        disabled={outOfStock}
                        onClick={() => handleAddQuickCoinsToCart(preset)}
                        className="p-2.5 rounded-xl bg-slate-950 border border-amber-500/30 hover:border-amber-400 hover:bg-amber-950/40 disabled:opacity-40 disabled:cursor-not-allowed transition text-center cursor-pointer group"
                      >
                        <span className="block text-sm font-extrabold text-amber-300 group-hover:text-amber-200 font-mono tabular-nums">
                          {preset} {preset === 1 ? 'Coin' : 'Coins'}
                        </span>
                        <span className="block text-[10px] font-mono tabular-nums text-emerald-400 font-semibold mt-0.5">
                          {formatNaira(preset * coinPriceKobo)}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="1"
                    max="100"
                    value={inlineQuickCoinInput}
                    onChange={e => setInlineQuickCoinInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        const val = parseInt(inlineQuickCoinInput, 10);
                        if (val > 0) {
                          handleAddQuickCoinsToCart(val);
                          setInlineQuickCoinInput('');
                        }
                      }
                    }}
                    placeholder="Custom coin count (1–100) to add to tab"
                    className="flex-1 min-w-0 rounded-xl border border-slate-800 bg-slate-950 px-3 py-2 text-xs text-white placeholder-slate-500 focus:border-amber-500 outline-none"
                  />
                  <button
                    type="button"
                    disabled={
                      !inlineQuickCoinInput.trim() ||
                      coinsRemaining <= 0 ||
                      (parseInt(inlineQuickCoinInput, 10) || 0) < 1 ||
                      (parseInt(inlineQuickCoinInput, 10) || 0) > Math.min(100, remainingCoinsForTab)
                    }
                    onClick={() => {
                      const val = parseInt(inlineQuickCoinInput, 10);
                      if (val > 0) {
                        handleAddQuickCoinsToCart(val);
                        setInlineQuickCoinInput('');
                      }
                    }}
                    className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1.5 transition cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add to Tab
                  </button>
                </div>
              </div>
            )}

            {/* Catalog Grid */}
            {loadingGames ? (
              <GameCatalogSkeleton count={6} />
            ) : filteredGames.length === 0 ? (
              <div className="p-12 text-center text-slate-500 text-xs">
                No games match your search.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[580px] overflow-y-auto pr-1">
                {filteredGames.map(game => {
                  const alreadyInCart = cartItems.find(it => it.gameId === game.id);
                  const isPs = game.category === 'PS_GAME';
                  const isSnooker = game.category === 'SNOOKER';
                  const isBoard = game.category === 'BOARD_GAME';

                  return (
                    <div
                      key={game.id}
                      onClick={() => handleAddGameToCart(game)}
                      className={`p-3.5 rounded-xl border text-left transition cursor-pointer relative group flex flex-col justify-between ${
                        alreadyInCart
                          ? 'bg-indigo-950/30 border-indigo-500/60 shadow-sm'
                          : 'bg-slate-950 border-slate-800/90 hover:border-slate-700 hover:bg-slate-900/60'
                      }`}
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <div
                              className={`p-1.5 rounded-lg ${
                                isPs
                                  ? 'bg-indigo-600/20 text-indigo-400'
                                  : isSnooker
                                  ? 'bg-emerald-600/20 text-emerald-400'
                                  : isBoard
                                  ? 'bg-purple-600/20 text-purple-400'
                                  : 'bg-amber-600/20 text-amber-400'
                              }`}
                            >
                              {isPs ? (
                                <Gamepad2 className="w-4 h-4" />
                              ) : isSnooker ? (
                                <CircleDot className="w-4 h-4" />
                              ) : isBoard ? (
                                <Dices className="w-4 h-4" />
                              ) : (
                                <Coins className="w-4 h-4" />
                              )}
                            </div>
                            <span className="font-bold text-white text-xs leading-snug">
                              {game.name}
                            </span>
                          </div>

                          {alreadyInCart && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold font-mono bg-indigo-500/20 text-indigo-300 border border-indigo-500/40">
                              {alreadyInCart.quantity} added
                            </span>
                          )}
                        </div>

                        {game.description && (
                          <p className="text-[11px] text-slate-400 line-clamp-1 mt-1.5 pl-0.5">
                            {game.description}
                          </p>
                        )}
                      </div>

                      <div className="mt-3 pt-2.5 border-t border-slate-800/60 flex items-center justify-between">
                        <div>
                          <span className="text-[10px] uppercase tracking-wider text-slate-500 block">
                            {game.category === 'COIN_GAME'
                              ? `${game.coinsRequired} Coins required`
                              : game.category === 'BOARD_GAME'
                              ? 'Board Game'
                              : 'Standard Rate'}
                          </span>
                          <span className="font-bold font-mono text-emerald-400 text-sm">
                            {game.category === 'BOARD_GAME' && game.calculatedPriceKobo === 0
                              ? '₦0.00 (Free)'
                              : formatNaira(game.calculatedPriceKobo)}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            handleAddGameToCart(game);
                          }}
                          className="px-2.5 py-1 rounded-lg bg-indigo-600/20 hover:bg-indigo-600 text-indigo-300 hover:text-white text-xs font-semibold transition cursor-pointer flex items-center gap-1"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          Add
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Mobile Floating Cart Summary Button when browsing catalog */}
      {mobilePosTab === 'CATALOG' && cartItems.length > 0 && (
        <div className="lg:hidden fixed bottom-16 left-3 right-3 z-30 animate-in fade-in slide-in-from-bottom-2 no-print">
          <button
            type="button"
            onClick={() => setMobilePosTab('CART')}
            className="w-full py-3 px-4 rounded-2xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs flex items-center justify-between shadow-2xl shadow-indigo-950 border border-indigo-400/40 min-h-[48px] cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <ShoppingCart className="w-4 h-4" />
              <span>{cartItems.length} {cartItems.length === 1 ? 'game' : 'games'} in bill</span>
              <span className="text-indigo-200">·</span>
              <span className="font-mono text-emerald-300 text-sm">{formatNaira(cartGrandTotalKobo)}</span>
            </div>
            <div className="flex items-center gap-1 font-semibold text-white">
              <span>Review Bill & Pay</span>
              <ArrowRight className="w-4 h-4" />
            </div>
          </button>
        </div>
      )}

      {/* =========================================================================
          CONFIRM DISCARD TAB MODAL (replaces the old window.confirm)
         ========================================================================= */}
      {confirmDeleteTab && (
        <div
          onClick={() => setConfirmDeleteTab(false)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={e => e.stopPropagation()}
            className="bg-slate-900 border border-rose-800/60 rounded-2xl max-w-sm w-full p-6 shadow-2xl text-slate-100 space-y-4"
          >
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-400 flex items-center justify-center shrink-0">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-white text-base">Discard this tab?</h3>
                <p className="text-xs text-slate-400">This cannot be undone.</p>
              </div>
            </div>

            <p className="text-xs text-slate-300">
              You are about to cancel and remove the saved tab for{' '}
              <span className="font-semibold text-white">{customerName || 'this customer'}</span>. No payment was
              recorded and the entry will be gone from your active tabs.
            </p>

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmDeleteTab(false)}
                className="flex-1 py-2.5 rounded-xl border border-slate-800 text-slate-300 hover:text-white text-sm font-semibold transition cursor-pointer"
              >
                Keep Tab
              </button>
              <button
                type="button"
                onClick={handleDeleteTab}
                className="flex-1 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-sm transition cursor-pointer"
              >
                Discard Tab
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          ALL TABS MANAGEMENT MODAL / DRAWER (Easily manage 20+ active customers)
         ========================================================================= */}
      {showAllTabsModal && (
        <div onClick={() => setShowAllTabsModal(false)} className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div onClick={e => e.stopPropagation()} className="bg-slate-900 border border-slate-800 rounded-2xl max-w-2xl w-full p-6 shadow-2xl relative text-slate-100 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-800">
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-indigo-400" />
                <h3 className="font-bold text-white text-base">All Active Customer Tabs ({activeTabs.length})</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowAllTabsModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Search Bar */}
            <div className="relative">
              <Search className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
              <input
                type="text"
                value={tabFilterSearch}
                onChange={e => setTabFilterSearch(e.target.value)}
                placeholder="Search customers by name, tab number, or station..."
                className="w-full rounded-xl border border-slate-800 bg-slate-950 pl-9 pr-4 py-2.5 text-xs text-white placeholder-slate-500 focus:border-indigo-500 outline-none"
              />
            </div>

            {/* List of tabs */}
            <div className="max-h-[380px] overflow-y-auto space-y-2 pr-1">
              {activeTabs
                .filter(t => {
                  if (!tabFilterSearch.trim()) return true;
                  const q = tabFilterSearch.toLowerCase();
                  return (
                    t.customerName.toLowerCase().includes(q) ||
                    t.tabNumber.toLowerCase().includes(q) ||
                    (t.stationOrNote && t.stationOrNote.toLowerCase().includes(q))
                  );
                })
                .map(tab => (
                  <div
                    key={tab.id}
                    onClick={() => handleSelectTab(tab)}
                    className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 hover:border-indigo-500/70 hover:bg-slate-900 transition cursor-pointer flex items-center justify-between gap-3 group"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-white text-sm">{tab.customerName}</span>
                        <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-400">
                          {tab.tabNumber}
                        </span>
                        {tab.stationOrNote && (
                          <span className="text-xs text-indigo-400 font-medium">
                            · {tab.stationOrNote}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-400 mt-1 flex items-center gap-2">
                        <span>{tab.items.length} {tab.items.length === 1 ? 'game' : 'games'}</span>
                        <span>·</span>
                        <span className="text-[11px] text-slate-500">
                          Opened: {formatLagosDateTime(tab.createdAt)}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      <span className="text-base font-extrabold font-mono text-emerald-400">
                        {formatNaira(tab.totalAmountKobo)}
                      </span>
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          handleSelectTab(tab);
                        }}
                        className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold flex items-center gap-1 transition"
                      >
                        Open Bill
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
            </div>

            <div className="pt-3 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
              <span>Total unpaid on open tabs: <strong className="text-emerald-400 font-mono">{formatNaira(totalOpenTabsKobo)}</strong></span>
              <button
                type="button"
                onClick={() => {
                  setShowAllTabsModal(false);
                  handleStartNewTab();
                }}
                className="text-indigo-400 hover:text-indigo-300 font-semibold"
              >
                + Open New Tab
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          CONFIRMATION & PRINTABLE RECEIPT MODAL
         ========================================================================= */}
      {completedTxn && (
        <div onClick={() => setCompletedTxn(null)} className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div onClick={e => e.stopPropagation()} className="bg-slate-900 border border-slate-800 rounded-2xl max-w-md w-full p-6 shadow-2xl relative text-slate-100">
            <button
              type="button"
              onClick={resetFormForNextCustomer}
              className="absolute top-4 right-4 text-slate-400 hover:text-white"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="text-center mb-5">
              <div className="w-12 h-12 bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 rounded-full flex items-center justify-center mx-auto mb-3">
                <CheckCircle2 className="w-7 h-7" />
              </div>
              <h3 className="text-lg font-bold text-white">Payment Recorded Successfully</h3>
              <p className="text-xs text-slate-400 mt-1">Transaction logged into lounge financial ledger</p>
            </div>

            {/* Thermal / Standard Receipt Card */}
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-4 font-mono text-xs space-y-3 print-card">
              <div className="text-center border-b border-slate-800 pb-2">
                <div className="font-bold text-sm text-white">CHARISSA GAME LOUNGE</div>
                <div className="text-[11px] text-slate-400">Official Customer Sales Slip</div>
              </div>

              <div className="flex justify-between">
                <span className="text-slate-400">Receipt No:</span>
                <span className="font-bold text-white">{completedTxn.receiptNumber}</span>
              </div>

              {completedTxn.customerName && (
                <div className="flex justify-between">
                  <span className="text-slate-400">Customer:</span>
                  <span className="font-bold text-white">{completedTxn.customerName}</span>
                </div>
              )}

              <div className="flex justify-between">
                <span className="text-slate-400">Date/Time (Lagos):</span>
                <span>{formatLagosDateTime(completedTxn.timestamp)}</span>
              </div>

              {/* Itemized Games List */}
              <div className="border-t border-b border-slate-800 py-2 space-y-1.5">
                <div className="text-[10px] uppercase font-bold text-slate-400">Games Played Breakdown:</div>
                {completedTxn.items && completedTxn.items.length > 0 ? (
                  completedTxn.items.map((it, idx) => (
                    <div key={idx} className="flex justify-between items-center text-[11px]">
                      <div>
                        <span className="text-white font-semibold">{it.gameName}</span>
                        <span className="text-slate-500 ml-1">x{it.quantity}</span>
                      </div>
                      <span className="text-slate-200">{formatNaira(it.totalAmountKobo)}</span>
                    </div>
                  ))
                ) : (
                  <div className="flex justify-between items-center text-[11px]">
                    <span className="text-white font-semibold">{completedTxn.gameName}</span>
                    <span className="text-slate-200">{formatNaira(completedTxn.totalAmountKobo)}</span>
                  </div>
                )}
              </div>

              <div className="flex justify-between">
                <span className="text-slate-400">Payment Method:</span>
                <span className="font-semibold text-indigo-300">{completedTxn.paymentMethod}</span>
              </div>

              {completedTxn.senderName && (
                <div className="flex justify-between text-violet-300">
                  <span className="text-slate-400 font-normal">Transfer Sender:</span>
                  <span className="font-semibold">{completedTxn.senderName}</span>
                </div>
              )}

              {completedTxn.paymentReference && (
                <div className="flex justify-between">
                  <span className="text-slate-400">Slip Ref / RRN:</span>
                  <span className="text-slate-200">{completedTxn.paymentReference}</span>
                </div>
              )}

              <div className="flex justify-between">
                <span className="text-slate-400">Cashier:</span>
                <span>{completedTxn.cashierName}</span>
              </div>

              <div className="border-t border-slate-800 pt-2 flex justify-between items-baseline text-sm">
                <span className="font-bold text-slate-300">Total Paid:</span>
                <span className="font-extrabold text-emerald-400 text-base">
                  {formatNaira(completedTxn.totalAmountKobo)}
                </span>
              </div>
            </div>

            <div className="mt-6 flex items-center gap-3 no-print">
              <button
                type="button"
                onClick={handlePrintReceipt}
                className="flex-1 py-2.5 px-4 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100 font-semibold text-sm flex items-center justify-center gap-2 transition cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                Print Receipt
              </button>

              <button
                type="button"
                onClick={resetFormForNextCustomer}
                className="flex-1 py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-sm flex items-center justify-center gap-2 transition cursor-pointer shadow-lg shadow-indigo-600/30"
              >
                <RotateCcw className="w-4 h-4" />
                Next Customer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Game-like HUD async operation overlays */}
      {submittingPayment && (
        <GameDataLoadingOverlay
          label="PROCESSING GAME LOUNGE SALE..."
          sublabel="Generating official receipt, auditing float tokens, and committing to ledger..."
        />
      )}
      {savingTab && (
        <GameDataLoadingOverlay
          label="SAVING CUSTOMER TAB..."
          sublabel="Locking player station and updating open tab registers..."
        />
      )}
      {quickSalePending && (
        <GameDataLoadingOverlay
          label="DISPENSING QUICK COINS..."
          sublabel="Deducting vault float tokens and printing receipt..."
        />
      )}
    </div>
  );
}
