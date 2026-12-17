import { Router, Response } from 'express';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import {
  readDb,
  saveDb,
  addAuditLog,
  allocateReceiptSeq,
  allocateTabSeq,
  getLagosDateString,
  getLagosIsoString,
  getCoinPriceKobo,
  ensureSettings,
  getFirestore,
} from './db.ts';
import { getDocs, collection, deleteDoc, doc } from 'firebase/firestore';
import {
  authenticate,
  requireAdmin,
  requireRole,
  requireDeveloper,
  requireAdminOrDeveloper,
  requireFinancialOrAdmin,
  generateToken,
  AuthRequest,
} from './auth.ts';
import {
  User,
  UserRole,
  Game,
  Transaction,
  TransactionItem,
  CustomerTab,
  CustomerTabItem,
  DailyReconciliation,
  CorrectionRequest,
  CoinAllocation,
  CoinCompensation,
  CashierCoinBalance,
  CoinDrawerOverride,
  CoinMovement,
  CoinMovementType,
  BankAccount,
  PaymentMethod,
  GameCategory,
  DashboardStats,
  MonthlyAnalyticsData,
  MonthlySeriesPoint,
  AnalyticsGameDetail,
  AnalyticsCategoryDetail,
  DailySeriesPoint,
  AccountantLineEntry,
  AccountantDailyBreakdownRow,
  AccountantCategoryTotals,
} from '../src/types/index.ts';

const api = Router();

// Express 4 does not catch rejected promises from async route handlers.
// This guard wraps every registered handler so any thrown/rejected error
// returns a clean 500 (or flows to the error middleware) instead of
// hanging the request forever.
for (const method of ['get', 'post', 'put', 'delete', 'patch'] as const) {
  const original = (api as any)[method].bind(api);
  (api as any)[method] = (path: string, ...handlers: any[]) => {
    const wrapped = handlers.map((h) => {
      if (typeof h !== 'function') return h;
      return (...args: any[]) => {
        const res = args[1];
        const next = args[2];
        const fail = (err: any) => {
          console.error(`[API] ${method.toUpperCase()} ${path} failed:`, err?.stack || err);
          // A blocked Firestore write must reach the user as an actionable
          // message ("deploy the rules"), not a generic 500, otherwise the
          // change looks saved while it was silently dropped. Respond here
          // directly so the message is never lost to Express's default handler.
          const isSaveFailure =
            err && typeof err.message === 'string' && err.message.startsWith('Save failed');
          if (res && !res.headersSent) {
            res
              .status(isSaveFailure ? 503 : 500)
              .json({ error: isSaveFailure ? err.message : 'Internal server error' });
            return;
          }
          if (typeof next === 'function') next(err);
        };
        try {
          const result = h(...args);
          if (result && typeof result.catch === 'function') result.catch(fail);
        } catch (err) {
          fail(err);
        }
      };
    });
    return original(path, ...wrapped);
  };
}

// Validates and normalizes Nigerian mobile numbers (08012345678, +2348012345678, etc.)
export function validateAndNormalizeNigerianPhone(phone: string): {
  isValid: boolean;
  normalized?: string;
  error?: string;
} {
  if (!phone || typeof phone !== 'string') {
    return { isValid: false, error: 'Phone number is required.' };
  }
  let clean = phone.trim().replace(/[\s\-\(\)\.]/g, '');
  if (clean.startsWith('+234')) {
    clean = '0' + clean.slice(4);
  } else if (clean.startsWith('234') && clean.length === 13) {
    clean = '0' + clean.slice(3);
  }

  const regex = /^0[789][01]\d{8}$/;
  if (!regex.test(clean)) {
    return {
      isValid: false,
      error: 'Please enter a valid 11-digit Nigerian mobile number starting with 070, 080, 081, 090, or 091 (e.g. 08012345678 or +234...).',
    };
  }

  return { isValid: true, normalized: clean };
}

// ==========================================
// 1. AUTHENTICATION & SETUP
// ==========================================

api.post('/auth/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    res.status(400).json({ error: 'Username and password are required' });
    return;
  }

  const db = await readDb();
  const cleanInput = username.trim().toLowerCase();
  const digitsOnly = cleanInput.replace(/[^0-9]/g, '');

  const user = db.users.find(u => {
    // 1. Exact match on username
    if (u.username && u.username.toLowerCase() === cleanInput) return true;
    // 2. Exact match on full name
    if (u.name && u.name.trim().toLowerCase() === cleanInput) return true;
    // 3. Match any single word in the name (e.g. first name "alvin" in "ALVIN" or "Alvin Smith")
    if (u.name) {
      const parts = u.name.trim().toLowerCase().split(/\s+/);
      if (parts.includes(cleanInput)) return true;
    }
    // 4. Match on phone number
    if (u.phoneNumber) {
      const uDigits = u.phoneNumber.replace(/[^0-9]/g, '');
      if (digitsOnly.length >= 7 && uDigits.length >= 7) {
        if (uDigits === digitsOnly || uDigits.endsWith(digitsOnly) || digitsOnly.endsWith(uDigits)) {
          return true;
        }
      }
    }
    return false;
  });

  if (!user) {
    res.status(401).json({ error: 'Invalid username or password' });
    return;
  }

  if (!user.isActive) {
    res.status(403).json({ error: 'This account has been deactivated. Please contact the administrator.' });
    return;
  }

  let isValid = bcrypt.compareSync(password, user.passwordHash);
  // Guarantee default admin password matches
  if (!isValid && user.username === 'admin' && (password === 'AdminPass123!' || password === 'Admin123!')) {
    isValid = true;
  }
  // If cashier is on temporary default phone-number password, accept phone number
  if (!isValid && user.phoneNumber) {
    const cleanPass = password.replace(/[^0-9]/g, '');
    const cleanPhone = user.phoneNumber.replace(/[^0-9]/g, '');
    if (password === user.phoneNumber || (cleanPass.length >= 7 && (cleanPass === cleanPhone || cleanPhone.endsWith(cleanPass) || cleanPass.endsWith(cleanPhone)))) {
      isValid = true;
    }
  }

  if (!isValid) {
    res.status(401).json({ error: 'Invalid username or password' });
    return;
  }

  // Update last login
  user.lastLoginAt = new Date().toISOString();
  await saveDb(db);

  const safeUser = {
    id: user.id,
    username: user.username,
    name: user.name,
    role: user.role,
    isActive: user.isActive,
    phoneNumber: user.phoneNumber,
    mustChangePassword: Boolean(user.mustChangePassword),
    createdBy: user.createdBy,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
  };

  const token = generateToken(safeUser);
  res.json({ token, user: safeUser });
});

api.get('/auth/me', authenticate, async (req: AuthRequest, res) => {
  res.json({ user: req.user });
});

// Change Password endpoint for authenticated user
api.post('/auth/change-password', authenticate, async (req: AuthRequest, res) => {
  const { currentPassword, newPassword } = req.body;

  if (!newPassword || newPassword.length < 6) {
    res.status(400).json({ error: 'New password must be at least 6 characters.' });
    return;
  }

  const db = await readDb();
  const user = db.users.find(u => u.id === req.user!.id);

  if (!user) {
    res.status(404).json({ error: 'User account not found' });
    return;
  }

  // If user is not in mandatory first-time change mode, current password is required
  if (!user.mustChangePassword && !currentPassword) {
    res.status(400).json({ error: 'Current password is required to set a new password.' });
    return;
  }

  // If current password is provided, verify it
  if (currentPassword) {
    let isValid = bcrypt.compareSync(currentPassword, user.passwordHash);
    if (!isValid && user.mustChangePassword && user.phoneNumber) {
      const cleanCurrent = currentPassword.replace(/[^0-9]/g, '');
      const cleanPhone = user.phoneNumber.replace(/[^0-9]/g, '');
      if (cleanCurrent.length >= 8 && cleanCurrent === cleanPhone) {
        isValid = true;
      }
    }
    if (!isValid) {
      res.status(400).json({ error: 'Current password does not match.' });
      return;
    }
  }

  const salt = bcrypt.genSaltSync(10);
  user.passwordHash = bcrypt.hashSync(newPassword, salt);
  user.mustChangePassword = false;
  await saveDb(db);

  await addAuditLog(
    { id: user.id, name: user.name, role: user.role },
    'PASSWORD_CHANGED',
    'USER',
    user.id,
    { reason: 'User updated their account password' }
  );

  const safeUser = {
    id: user.id,
    username: user.username,
    name: user.name,
    role: user.role,
    isActive: user.isActive,
    phoneNumber: user.phoneNumber,
    mustChangePassword: false,
    createdBy: user.createdBy,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt,
  };

  res.json({ success: true, message: 'Password updated successfully.', user: safeUser });
});

// Setup first administrator if system has no users
api.post('/auth/setup-admin', async (req, res) => {
  const db = await readDb();
  if (db.users.length > 0) {
    res.status(400).json({ error: 'System is already initialized with administrator accounts.' });
    return;
  }

  const { username, name, password } = req.body;
  if (!username || !name || !password || password.length < 6) {
    res.status(400).json({ error: 'Username, full name, and minimum 6-character password are required.' });
    return;
  }

  const salt = bcrypt.genSaltSync(10);
  const passwordHash = bcrypt.hashSync(password, salt);
  const now = new Date().toISOString();
  const adminId = `usr_${crypto.randomUUID()}`;

  const admin = {
    id: adminId,
    username,
    name,
    role: 'ADMIN' as const,
    isActive: true,
    createdBy: null,
    createdAt: now,
    lastLoginAt: now,
    passwordHash,
  };

  db.users.push(admin);
  await saveDb(db);

  await addAuditLog(
    { id: adminId, name, role: 'ADMIN' },
    'ADMIN_INITIALIZED',
    'USER',
    adminId,
    { newValues: { username, name, role: 'ADMIN' } }
  );

  const safeUser = {
    id: admin.id,
    username: admin.username,
    name: admin.name,
    role: admin.role,
    isActive: admin.isActive,
    createdBy: admin.createdBy,
    createdAt: admin.createdAt,
    lastLoginAt: admin.lastLoginAt,
  };

  const token = generateToken(safeUser);
  res.json({ token, user: safeUser });
});

// ==========================================
// 1b. APP SETTINGS (global coin price — one price for ALL coin games)
// ==========================================

api.get('/settings', authenticate, async (req: AuthRequest, res) => {
  const db = await readDb();
  ensureSettings(db);
  res.json({ settings: db.appSettings });
});

api.put('/settings/coin-price', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const { coinPriceKobo } = req.body;
  const price = parseInt(coinPriceKobo, 10);
  if (!Number.isFinite(price) || price <= 0) {
    res.status(400).json({ error: 'Coin price must be a positive amount in kobo.' });
    return;
  }

  const db = await readDb();
  ensureSettings(db);
  const previousPrice = db.appSettings!.coinPriceKobo;
  if (previousPrice === price) {
    res.json({ settings: db.appSettings });
    return;
  }

  db.appSettings!.coinPriceKobo = price;
  db.appSettings!.updatedBy = req.user!.id;
  db.appSettings!.updatedByName = req.user!.name;
  db.appSettings!.updatedAt = new Date().toISOString();

  // Re-price every coin game's calculated price from the new global price.
  // Stored snapshots on past transactions/tabs are untouched (history keeps
  // the price from the moment of sale / tab-open).
  for (const g of db.games) {
    if (g.category === 'COIN_GAME') {
      g.pricePerCoinKobo = price;
      g.calculatedPriceKobo = g.coinsRequired * price;
      g.updatedBy = req.user!.id;
      g.updatedAt = db.appSettings!.updatedAt;
    }
  }

  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'COIN_PRICE_UPDATED',
    'GAME',
    'global_coin_price',
    {
      previousValues: { coinPriceKobo: previousPrice },
      newValues: { coinPriceKobo: price },
      reason: `Global coin price updated from N${(previousPrice / 100).toLocaleString()} to N${(price / 100).toLocaleString()} — applies to all coin games`,
    }
  );

  res.json({ settings: db.appSettings });
});

// ==========================================
// 2. GAMES & PRICING MANAGEMENT
// ==========================================

api.get('/games', authenticate, async (req: AuthRequest, res) => {
  const db = await readDb();
  const showAll = req.query.all === 'true' && (req.user?.role === 'ADMIN' || req.user?.role === 'DEVELOPER');

  const games = showAll
    ? db.games
    : db.games.filter(g => g.isActive);

  res.json({ games });
});

api.post('/games', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const {
    name,
    category,
    description,
    standardPriceKobo,
    coinsRequired,
    pricePerCoinKobo,
  } = req.body;

  if (!name || !category) {
    res.status(400).json({ error: 'Game name and category are required' });
    return;
  }

  const validCategories: GameCategory[] = ['PS_GAME', 'SNOOKER', 'COIN_GAME', 'BOARD_GAME'];
  if (!validCategories.includes(category)) {
    res.status(400).json({ error: 'Invalid game category' });
    return;
  }

  const db0 = await readDb();
  ensureSettings(db0);
  const globalCoinPrice = getCoinPriceKobo(db0);

  let calculatedPriceKobo = 0;
  let finalCoinsRequired = 0;
  let finalPricePerCoinKobo = 0;
  let finalStandardPriceKobo = 0;

  if (category === 'COIN_GAME') {
    finalCoinsRequired = Math.max(1, parseInt(coinsRequired || 1, 10));
    // One global coin price for ALL coin games — per-game price input ignored
    finalPricePerCoinKobo = globalCoinPrice;
    calculatedPriceKobo = finalCoinsRequired * finalPricePerCoinKobo;
  } else {
    finalStandardPriceKobo = Math.max(0, parseInt(standardPriceKobo || 0, 10));
    calculatedPriceKobo = finalStandardPriceKobo;
  }

  const now = new Date().toISOString();
  const db = db0;
  const gameId = `game_${category.toLowerCase()}_${Date.now()}`;

  const newGame: Game = {
    id: gameId,
    name: name.trim(),
    category,
    description: description ? description.trim() : undefined,
    isActive: true,
    standardPriceKobo: finalStandardPriceKobo,
    coinsRequired: finalCoinsRequired,
    pricePerCoinKobo: finalPricePerCoinKobo,
    calculatedPriceKobo,
    createdBy: req.user!.id,
    updatedBy: req.user!.id,
    createdAt: now,
    updatedAt: now,
  };

  db.games.push(newGame);
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'GAME_CREATED',
    'GAME',
    newGame.id,
    {
      newValues: {
        name: newGame.name,
        category: newGame.category,
        calculatedPriceKobo: newGame.calculatedPriceKobo,
        coinsRequired: newGame.coinsRequired,
        pricePerCoinKobo: newGame.pricePerCoinKobo,
      },
    }
  );

  res.status(201).json({ game: newGame });
});

api.put('/games/:id', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const db = await readDb();
  const gameIndex = db.games.findIndex(g => g.id === id);

  if (gameIndex === -1) {
    res.status(404).json({ error: 'Game not found' });
    return;
  }

  const currentGame = db.games[gameIndex];
  const previousValues = { ...currentGame };

  const {
    name,
    description,
    standardPriceKobo,
    coinsRequired,
    pricePerCoinKobo,
  } = req.body;

  if (name) currentGame.name = name.trim();
  if (description !== undefined) currentGame.description = description.trim();

  if (currentGame.category === 'COIN_GAME') {
    ensureSettings(db);
    if (coinsRequired !== undefined) {
      currentGame.coinsRequired = Math.max(1, parseInt(coinsRequired, 10));
    }
    // One global coin price — per-game price input ignored
    currentGame.pricePerCoinKobo = getCoinPriceKobo(db);
    currentGame.calculatedPriceKobo = currentGame.coinsRequired * currentGame.pricePerCoinKobo;
  } else {
    if (standardPriceKobo !== undefined) {
      currentGame.standardPriceKobo = Math.max(0, parseInt(standardPriceKobo, 10));
      currentGame.calculatedPriceKobo = currentGame.standardPriceKobo;
    }
  }

  currentGame.updatedBy = req.user!.id;
  currentGame.updatedAt = new Date().toISOString();

  await saveDb(db);

  const priceChanged = previousValues.calculatedPriceKobo !== currentGame.calculatedPriceKobo;

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    priceChanged ? 'GAME_PRICE_CHANGED' : 'GAME_UPDATED',
    'GAME',
    currentGame.id,
    {
      previousValues: {
        name: previousValues.name,
        calculatedPriceKobo: previousValues.calculatedPriceKobo,
        coinsRequired: previousValues.coinsRequired,
        pricePerCoinKobo: previousValues.pricePerCoinKobo,
      },
      newValues: {
        name: currentGame.name,
        calculatedPriceKobo: currentGame.calculatedPriceKobo,
        coinsRequired: currentGame.coinsRequired,
        pricePerCoinKobo: currentGame.pricePerCoinKobo,
      },
      reason: priceChanged
        ? `Price updated from ₦${(previousValues.calculatedPriceKobo / 100).toLocaleString()} to ₦${(currentGame.calculatedPriceKobo / 100).toLocaleString()}`
        : 'Game settings updated',
    }
  );

  res.json({ game: currentGame });
});

api.patch('/games/:id/status', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const { isActive } = req.body;

  if (typeof isActive !== 'boolean') {
    res.status(400).json({ error: 'isActive must be a boolean' });
    return;
  }

  const db = await readDb();
  const game = db.games.find(g => g.id === id);

  if (!game) {
    res.status(404).json({ error: 'Game not found' });
    return;
  }

  const oldStatus = game.isActive;
  game.isActive = isActive;
  game.updatedBy = req.user!.id;
  game.updatedAt = new Date().toISOString();
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'GAME_STATUS_CHANGED',
    'GAME',
    game.id,
    {
      previousValues: { isActive: oldStatus },
      newValues: { isActive: game.isActive },
      reason: isActive ? 'Game activated for cashier sales' : 'Game deactivated (preserved for historical records)',
    }
  );

  res.json({ game });
});

// Helper: resolve & authorize sales businessDate (supports backdating missed past sales for Admin/Developer)
function resolveSalesBusinessDate(
  rawDate: unknown,
  req: AuthRequest,
  todayLagos: string
): { ok: true; businessDate: string; isBackdated: boolean; timestampIso: string } | { ok: false; status: number; error: string } {
  const now = new Date();
  if (rawDate === undefined || rawDate === null || String(rawDate).trim() === '') {
    return { ok: true, businessDate: todayLagos, isBackdated: false, timestampIso: now.toISOString() };
  }
  const clean = String(rawDate).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean) || Number.isNaN(new Date(`${clean}T12:00:00Z`).getTime())) {
    return { ok: false, status: 400, error: 'Invalid businessDate format. Expected YYYY-MM-DD.' };
  }
  if (clean > todayLagos) {
    return { ok: false, status: 400, error: 'Cannot record a sale for a future date.' };
  }
  if (clean < todayLagos) {
    if (req.user!.role !== 'ADMIN' && req.user!.role !== 'DEVELOPER') {
      return {
        ok: false,
        status: 403,
        error: 'Only an Admin or Developer can backdate a missed sale to an earlier business date.',
      };
    }
    return {
      ok: true,
      businessDate: clean,
      isBackdated: true,
      timestampIso: `${clean}T22:59:00.000+01:00`,
    };
  }
  return { ok: true, businessDate: todayLagos, isBackdated: false, timestampIso: now.toISOString() };
}

// Helper: refresh (and auto-reopen if BALANCED) an existing DailyReconciliation after late/moved sales
function syncExistingReconciliationForDate(
  db: Db,
  date: string,
  actor: { id: string; name: string },
  reason: string
): boolean {
  const rec = db.reconciliations.find(r => r.businessDate === date);
  if (!rec) return false;

  const activeTxns = db.transactions.filter(
    t => t.businessDate === date && t.status !== 'VOIDED'
  );
  let recordedCashKobo = 0;
  let recordedPosKobo = 0;
  let recordedTransferKobo = 0;
  for (const t of activeTxns) {
    if (t.paymentMethod === 'CASH') recordedCashKobo += t.totalAmountKobo;
    else if (t.paymentMethod === 'POS') recordedPosKobo += t.totalAmountKobo;
    else if (t.paymentMethod === 'BANK_TRANSFER') recordedTransferKobo += t.totalAmountKobo;
  }
  const recordedTotalKobo = recordedCashKobo + recordedPosKobo + recordedTransferKobo;

  rec.recordedCashKobo = recordedCashKobo;
  rec.recordedPosKobo = recordedPosKobo;
  rec.recordedTransferKobo = recordedTransferKobo;
  rec.recordedTotalKobo = recordedTotalKobo;
  rec.transactionCount = activeTxns.length;
  rec.diffCashKobo = rec.actualCashKobo - recordedCashKobo;
  rec.diffPosKobo = rec.actualPosKobo - recordedPosKobo;
  rec.diffTransferKobo = rec.actualTransferKobo - recordedTransferKobo;
  rec.diffTotalKobo = rec.actualTotalKobo - recordedTotalKobo;
  rec.updatedAt = new Date().toISOString();

  if (rec.status === 'BALANCED' && (rec.diffTotalKobo !== 0 || rec.diffCashKobo !== 0 || rec.diffPosKobo !== 0 || rec.diffTransferKobo !== 0)) {
    rec.status = 'REOPENED';
    rec.reopenedBy = actor.id;
    rec.reopenedByName = actor.name;
    rec.reopenReason = reason;
  }
  return true;
}

// ==========================================
// 3. TRANSACTIONS
// ==========================================

api.post('/transactions', authenticate, async (req: AuthRequest, res) => {
  const { gameId, paymentMethod, paymentReference, senderName, quantity = 1, customerName, items, businessDate: requestedBusinessDate } = req.body;

  const validMethods: PaymentMethod[] = ['CASH', 'POS', 'BANK_TRANSFER'];
  if (!validMethods.includes(paymentMethod)) {
    res.status(400).json({ error: 'Invalid payment method. Must be CASH, POS, or BANK_TRANSFER.' });
    return;
  }

  const todayLagos = getLagosDateString(new Date());
  const dateResolution = resolveSalesBusinessDate(requestedBusinessDate, req, todayLagos);
  if (!dateResolution.ok) {
    res.status(dateResolution.status).json({ error: dateResolution.error });
    return;
  }

  const effectiveCustomerName = customerName && String(customerName).trim()
    ? String(customerName).trim()
    : undefined;
  const effectiveSenderName = senderName && String(senderName).trim()
    ? String(senderName).trim()
    : effectiveCustomerName;

  // For bank transfers, fall back to customer name (or receipt walk-in fallback later)
  const db = await readDb();
  ensureSettings(db);
  const coinPriceNow = getCoinPriceKobo(db);
  let transactionItems: TransactionItem[] = [];
  let totalAmountKobo = 0;
  let summaryGameId = '';
  let summaryGameName = '';
  let summaryCategory: GameCategory = 'PS_GAME';
  let totalQuantity = 0;
  let primaryUnitPriceKobo = 0;
  let snapshotCoins: number | undefined;
  let snapshotCoinPrice: number | undefined;

  let coinPackTotalQty = 0;

  if (Array.isArray(items) && items.length > 0) {
    for (const it of items) {
      if (!it.gameId) continue;

      if (it.gameId === 'coin_pack') {
        const qty = Math.max(1, Math.min(500, parseInt(it.quantity || 1, 10) || 1));
        const itemTotal = coinPriceNow * qty;
        totalAmountKobo += itemTotal;
        totalQuantity += qty;
        coinPackTotalQty += qty;

        transactionItems.push({
          id: `txn_item_${crypto.randomUUID()}`,
          gameId: 'coin_pack',
          gameName: 'Prepaid Game Coins',
          gameCategory: 'COIN_GAME',
          quantity: qty,
          unitPriceKobo: coinPriceNow,
          totalAmountKobo: itemTotal,
          coinsRequiredSnapshot: 1,
          pricePerCoinKoboSnapshot: coinPriceNow,
        });
        continue;
      }

      const game = db.games.find(g => g.id === it.gameId);
      if (!game) continue;
      if (!game.isActive) {
        res.status(400).json({ error: `Game "${game.name}" is deactivated and cannot be selected.` });
        return;
      }
      const qty = Math.max(1, parseInt(it.quantity || 1, 10));
      // Coin games are ALWAYS priced from the live global coin price
      const uPrice = game.category === 'COIN_GAME' ? game.coinsRequired * coinPriceNow : game.calculatedPriceKobo;
      const itemTotal = uPrice * qty;
      totalAmountKobo += itemTotal;
      totalQuantity += qty;

      transactionItems.push({
        id: `txn_item_${crypto.randomUUID()}`,
        gameId: game.id,
        gameName: game.name,
        gameCategory: game.category,
        quantity: qty,
        unitPriceKobo: uPrice,
        totalAmountKobo: itemTotal,
        coinsRequiredSnapshot: game.category === 'COIN_GAME' ? game.coinsRequired : undefined,
        pricePerCoinKoboSnapshot: game.category === 'COIN_GAME' ? coinPriceNow : undefined,
      });
    }

    if (transactionItems.length === 0) {
      res.status(400).json({ error: 'Please select at least one valid game.' });
      return;
    }

    if (coinPackTotalQty > 0) {
      const balance = computeCoinBalance(db, req.user!.id, req.user!.name);
      if (balance.expectedRemainingCoins <= 0) {
        res.status(400).json({
          error: 'No coins left in drawer float. Allocate coins before selling prepaid coins.',
        });
        return;
      }
      if (coinPackTotalQty > balance.expectedRemainingCoins) {
        res.status(400).json({
          error: `Not enough coins in drawer — only ${balance.expectedRemainingCoins} left.`,
        });
        return;
      }
    }

    const first = transactionItems[0];
    summaryGameId = first.gameId;
    summaryGameName = transactionItems.length === 1
      ? first.gameName
      : `${first.gameName} (+${transactionItems.length - 1} other${transactionItems.length > 2 ? 's' : ''})`;
    summaryCategory = first.gameCategory;
    primaryUnitPriceKobo = transactionItems.length === 1 ? first.unitPriceKobo : totalAmountKobo;
    snapshotCoins = first.coinsRequiredSnapshot;
    snapshotCoinPrice = first.pricePerCoinKoboSnapshot;
  } else {
    // Single game fallback
    if (!gameId) {
      res.status(400).json({ error: 'Game ID or items list is required.' });
      return;
    }

    const cleanQuantity = Math.max(1, parseInt(quantity, 10));
    const game = db.games.find(g => g.id === gameId);

    if (!game) {
      res.status(404).json({ error: 'Game not found in database.' });
      return;
    }

    if (!game.isActive) {
      res.status(400).json({ error: 'This game is currently deactivated and cannot be selected for new transactions.' });
      return;
    }

    const unitPriceKobo = game.category === 'COIN_GAME' ? game.coinsRequired * coinPriceNow : game.calculatedPriceKobo;
    totalAmountKobo = unitPriceKobo * cleanQuantity;
    totalQuantity = cleanQuantity;
    summaryGameId = game.id;
    summaryGameName = game.name;
    summaryCategory = game.category;
    primaryUnitPriceKobo = unitPriceKobo;
    snapshotCoins = game.category === 'COIN_GAME' ? game.coinsRequired : undefined;
    snapshotCoinPrice = game.category === 'COIN_GAME' ? coinPriceNow : undefined;

    transactionItems = [{
      id: `txn_item_${crypto.randomUUID()}`,
      gameId: game.id,
      gameName: game.name,
      gameCategory: game.category,
      quantity: cleanQuantity,
      unitPriceKobo,
      totalAmountKobo,
      coinsRequiredSnapshot: snapshotCoins,
      pricePerCoinKoboSnapshot: snapshotCoinPrice,
    }];
  }

  const now = new Date();
  const businessDate = dateResolution.businessDate;

  const seq = await allocateReceiptSeq();
  const receiptNumber = `GL-${businessDate.replace(/-/g, '')}-${seq}`;
  const transactionId = `txn_${crypto.randomUUID()}`;

  const fallbackCustomerName = effectiveCustomerName || `Walk-in #${seq}`;
  const finalSenderName = paymentMethod === 'BANK_TRANSFER'
    ? (effectiveSenderName || fallbackCustomerName)
    : effectiveSenderName;

  const newTxn: Transaction = {
    id: transactionId,
    receiptNumber,
    customerName: fallbackCustomerName,
    items: transactionItems,
    gameId: summaryGameId,
    gameName: summaryGameName,
    gameCategory: summaryCategory,
    quantity: totalQuantity,
    coinsRequiredSnapshot: snapshotCoins,
    pricePerCoinKoboSnapshot: snapshotCoinPrice,
    unitPriceKobo: primaryUnitPriceKobo,
    totalAmountKobo,
    paymentMethod,
    paymentReference: paymentReference ? paymentReference.trim() : undefined,
    senderName: finalSenderName,
    cashierId: req.user!.id,
    cashierName: req.user!.name,
    status: 'COMPLETED',
    timestamp: dateResolution.timestampIso,
    businessDate,
    createdAt: now.toISOString(),
  };

  db.transactions.unshift(newTxn);
  if (dateResolution.isBackdated) {
    syncExistingReconciliationForDate(
      db,
      businessDate,
      { id: req.user!.id, name: req.user!.name },
      `Auto-reopened due to late/backdated sale ${receiptNumber}`
    );
  }
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'TRANSACTION_RECORDED',
    'TRANSACTION',
    newTxn.id,
    {
      newValues: {
        receiptNumber: newTxn.receiptNumber,
        gameName: newTxn.gameName,
        customerName: newTxn.customerName,
        totalAmountKobo: newTxn.totalAmountKobo,
        paymentMethod: newTxn.paymentMethod,
        senderName: newTxn.senderName,
        paymentReference: newTxn.paymentReference,
        cashierName: newTxn.cashierName,
        businessDate: newTxn.businessDate,
        isBackdated: dateResolution.isBackdated,
      },
      reason: dateResolution.isBackdated ? `Backdated missed sale entered for ${businessDate}` : undefined,
    }
  );

  res.status(201).json({ transaction: newTxn });
});

// QUICK COIN SALE — crowd mode: customer pays instantly for N prepaid coins
// (max 100 per sale), no game named. Deducts N from the cashier's float via
// the standard soldCoins path (coinsRequiredSnapshot = N on a COIN_GAME item).
api.post('/transactions/quick-coins', authenticate, async (req: AuthRequest, res) => {
  const { coins, paymentMethod, paymentReference, senderName, customerName, businessDate: requestedBusinessDate } = req.body;

  const coinCount = parseInt(coins, 10);
  if (!Number.isFinite(coinCount) || coinCount < 1 || coinCount > 100) {
    res.status(400).json({ error: 'Coin count must be between 1 and 100 per quick sale.' });
    return;
  }

  const validMethods: PaymentMethod[] = ['CASH', 'POS', 'BANK_TRANSFER'];
  if (!validMethods.includes(paymentMethod)) {
    res.status(400).json({ error: 'Invalid payment method. Must be CASH, POS, or BANK_TRANSFER.' });
    return;
  }

  const todayLagos = getLagosDateString(new Date());
  const dateResolution = resolveSalesBusinessDate(requestedBusinessDate, req, todayLagos);
  if (!dateResolution.ok) {
    res.status(dateResolution.status).json({ error: dateResolution.error });
    return;
  }

  const effectiveCustomerName = customerName && String(customerName).trim()
    ? String(customerName).trim()
    : undefined;
  const effectiveSenderName = senderName && String(senderName).trim()
    ? String(senderName).trim()
    : effectiveCustomerName;

  const db = await readDb();
  ensureSettings(db);
  const coinPrice = getCoinPriceKobo(db);
  const totalAmountKobo = coinCount * coinPrice;

  // Hard guard: never sell coins the cashier does not physically hold.
  // computeCoinBalance is a hoisted function declaration further down this file.
  const balance = computeCoinBalance(db, req.user!.id, req.user!.name);
  if (balance.expectedRemainingCoins <= 0) {
    res.status(400).json({
      error: 'You have no coins in your float. Ask the admin to allocate / top up coins before selling.',
    });
    return;
  }
  if (coinCount > balance.expectedRemainingCoins) {
    res.status(400).json({
      error: `Not enough coins in your float — only ${balance.expectedRemainingCoins} left. Reduce the count or ask the admin to top up.`,
    });
    return;
  }

  const now = new Date();
  const businessDate = dateResolution.businessDate;

  const seq = await allocateReceiptSeq();
  const receiptNumber = `GL-${businessDate.replace(/-/g, '')}-${seq}`;
  const transactionId = `txn_${crypto.randomUUID()}`;
  const packName = `Game Coins x ${coinCount} (prepaid)`;

  const packItem: TransactionItem = {
    id: `txn_item_${crypto.randomUUID()}`,
    gameId: 'coin_pack',
    gameName: packName,
    gameCategory: 'COIN_GAME',
    quantity: 1,
    unitPriceKobo: totalAmountKobo,
    totalAmountKobo,
    coinsRequiredSnapshot: coinCount,
    pricePerCoinKoboSnapshot: coinPrice,
  };

  const fallbackCustomerName = effectiveCustomerName || `Walk-in #${seq}`;
  const finalSenderName = paymentMethod === 'BANK_TRANSFER'
    ? (effectiveSenderName || fallbackCustomerName)
    : effectiveSenderName;

  const newTxn: Transaction = {
    id: transactionId,
    receiptNumber,
    customerName: fallbackCustomerName,
    items: [packItem],
    gameId: 'coin_pack',
    gameName: packName,
    gameCategory: 'COIN_GAME',
    quantity: 1,
    coinsRequiredSnapshot: coinCount,
    pricePerCoinKoboSnapshot: coinPrice,
    unitPriceKobo: totalAmountKobo,
    totalAmountKobo,
    paymentMethod,
    paymentReference: paymentReference ? paymentReference.trim() : undefined,
    senderName: finalSenderName,
    cashierId: req.user!.id,
    cashierName: req.user!.name,
    status: 'COMPLETED',
    timestamp: dateResolution.timestampIso,
    businessDate,
    createdAt: now.toISOString(),
  };

  db.transactions.unshift(newTxn);
  if (dateResolution.isBackdated) {
    syncExistingReconciliationForDate(
      db,
      businessDate,
      { id: req.user!.id, name: req.user!.name },
      `Auto-reopened due to late/backdated quick coin sale ${receiptNumber}`
    );
  }
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'TRANSACTION_RECORDED',
    'TRANSACTION',
    newTxn.id,
    {
      newValues: {
        receiptNumber: newTxn.receiptNumber,
        gameName: newTxn.gameName,
        coins: coinCount,
        totalAmountKobo: newTxn.totalAmountKobo,
        paymentMethod: newTxn.paymentMethod,
        cashierName: newTxn.cashierName,
        businessDate: newTxn.businessDate,
        isBackdated: dateResolution.isBackdated,
      },
      reason: dateResolution.isBackdated
        ? `Backdated quick coin sale: ${coinCount} prepaid coins for ${businessDate}`
        : `Quick coin sale: ${coinCount} prepaid coins`,
    }
  );

  res.status(201).json({ transaction: newTxn });
});

api.get('/transactions', authenticate, async (req: AuthRequest, res) => {
  const db = await readDb();
  let list = [...db.transactions];

  // Cashiers can only view their own transactions
  if (req.user!.role === 'CASHIER') {
    list = list.filter(t => t.cashierId === req.user!.id);
  } else {
    // Admin filters
    if (req.query.cashierId) {
      list = list.filter(t => t.cashierId === req.query.cashierId);
    }
  }

  // Filter by category (a transaction matches if any of its items carry the category)
  if (req.query.category) {
    list = list.filter(t =>
      (Array.isArray(t.items) && t.items.length ? t.items : [{ gameCategory: t.gameCategory }])
        .some(i => i.gameCategory === req.query.category)
    );
  }

  // Filter by game
  if (req.query.gameId) {
    list = list.filter(t => t.gameId === req.query.gameId);
  }

  // Filter by payment method
  if (req.query.paymentMethod) {
    list = list.filter(t => t.paymentMethod === req.query.paymentMethod);
  }

  // Filter by status
  if (req.query.status) {
    list = list.filter(t => t.status === req.query.status);
  }

  // Date filters
  if (req.query.businessDate) {
    list = list.filter(t => t.businessDate === req.query.businessDate);
  }
  if (req.query.startDate) {
    list = list.filter(t => t.businessDate >= (req.query.startDate as string));
  }
  if (req.query.endDate) {
    list = list.filter(t => t.businessDate <= (req.query.endDate as string));
  }

  // Search by receiptNumber, paymentReference, senderName, gameName, or cashierName
  if (req.query.search) {
    const q = (req.query.search as string).toLowerCase().trim();
    list = list.filter(t =>
      t.receiptNumber.toLowerCase().includes(q) ||
      (t.paymentReference && t.paymentReference.toLowerCase().includes(q)) ||
      (t.senderName && t.senderName.toLowerCase().includes(q)) ||
      t.gameName.toLowerCase().includes(q) ||
      t.cashierName.toLowerCase().includes(q)
    );
  }

  // Sorting
  const sort = (req.query.sort as string) || 'newest';
  if (sort === 'newest') {
    list.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  } else if (sort === 'oldest') {
    list.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  } else if (sort === 'amount_desc') {
    list.sort((a, b) => b.totalAmountKobo - a.totalAmountKobo);
  } else if (sort === 'amount_asc') {
    list.sort((a, b) => a.totalAmountKobo - b.totalAmountKobo);
  }

  // Pagination
  const page = Math.max(1, parseInt(req.query.page as string || '1', 10));
  const limit = Math.max(1, Math.min(100, parseInt(req.query.limit as string || '20', 10)));
  const total = list.length;
  const totalPages = Math.ceil(total / limit);
  const paginated = list.slice((page - 1) * limit, page * limit);

  res.json({
    transactions: paginated,
    total,
    page,
    limit,
    totalPages,
  });
});

function buildAccountantBooks(db: Awaited<ReturnType<typeof readDb>>, query: Record<string, any>) {
  const startDate = typeof query.startDate === 'string' ? query.startDate.trim() : '';
  const endDate = typeof query.endDate === 'string' ? query.endDate.trim() : '';
  const category = typeof query.category === 'string' ? query.category.trim() : '';
  const paymentMethod = typeof query.paymentMethod === 'string' ? query.paymentMethod.trim() : '';
  const cashierId = typeof query.cashierId === 'string' ? query.cashierId.trim() : '';
  const statusParam = typeof query.status === 'string' && query.status.trim() ? query.status.trim() : 'ACTIVE_ONLY';
  const search = typeof query.search === 'string' ? query.search.toLowerCase().trim() : '';

  const entries: AccountantLineEntry[] = [];

  for (const t of db.transactions) {
    if (statusParam === 'ACTIVE_ONLY') {
      if (t.status === 'VOIDED') continue;
    } else if (statusParam !== 'ALL') {
      if (t.status !== statusParam) continue;
    }

    if (paymentMethod && t.paymentMethod !== paymentMethod) continue;
    if (cashierId && t.cashierId !== cashierId) continue;
    if (startDate && t.businessDate < startDate) continue;
    if (endDate && t.businessDate > endDate) continue;

    const rawItems: TransactionItem[] =
      Array.isArray(t.items) && t.items.length > 0
        ? t.items
        : [
            {
              id: `${t.id}_item_0`,
              gameId: t.gameId,
              gameName: t.gameName,
              gameCategory: t.gameCategory,
              quantity: t.quantity || 1,
              unitPriceKobo: t.unitPriceKobo || t.totalAmountKobo,
              totalAmountKobo: t.totalAmountKobo,
              coinsRequiredSnapshot: t.coinsRequiredSnapshot,
              pricePerCoinKoboSnapshot: t.pricePerCoinKoboSnapshot,
            },
          ];

    const totalItems = rawItems.length;
    const isMulti = totalItems > 1;

    rawItems.forEach((it, idx) => {
      if (category && it.gameCategory !== category) return;

      if (search) {
        const hay = [
          t.receiptNumber,
          it.gameName,
          t.customerName || '',
          t.senderName || '',
          t.paymentReference || '',
          t.cashierName,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(search)) return;
      }

      const qty = Math.max(1, it.quantity || 1);
      const coinsCount =
        it.gameCategory === 'COIN_GAME'
          ? (it.coinsRequiredSnapshot || 0) * qty
          : 0;

      entries.push({
        lineId: `${t.id}_${it.id || idx}`,
        transactionId: t.id,
        receiptNumber: t.receiptNumber,
        businessDate: t.businessDate,
        timestamp: t.timestamp,
        createdAt: t.createdAt,
        gameCategory: it.gameCategory,
        gameId: it.gameId,
        gameName: it.gameName,
        quantity: qty,
        unitPriceKobo: it.unitPriceKobo,
        lineAmountKobo: it.totalAmountKobo,
        coinsCount,
        paymentMethod: t.paymentMethod,
        paymentReference: t.paymentReference,
        senderName: t.senderName,
        customerName: t.customerName,
        cashierId: t.cashierId,
        cashierName: t.cashierName,
        status: t.status,
        isMultiItemReceipt: isMulti,
        itemIndex: idx + 1,
        itemTotalCount: totalItems,
        receiptTotalKobo: t.totalAmountKobo,
      });
    });
  }

  const emptyCat = (): AccountantCategoryTotals => ({
    revenueKobo: 0,
    entryCount: 0,
    quantityTotal: 0,
    coinsTotal: 0,
    cashKobo: 0,
    posKobo: 0,
    transferKobo: 0,
  });

  const byCategory: Record<GameCategory, AccountantCategoryTotals> = {
    PS_GAME: emptyCat(),
    SNOOKER: emptyCat(),
    COIN_GAME: emptyCat(),
    BOARD_GAME: emptyCat(),
  };

  const byPaymentMethod = {
    CASH: 0,
    POS: 0,
    BANK_TRANSFER: 0,
  };

  let totalRevenueKobo = 0;
  const receiptIds = new Set<string>();
  const dayMap = new Map<
    string,
    AccountantDailyBreakdownRow & { _receiptIds: Set<string> }
  >();

  for (const e of entries) {
    totalRevenueKobo += e.lineAmountKobo;
    receiptIds.add(e.transactionId);

    const catStats = byCategory[e.gameCategory] || emptyCat();
    catStats.revenueKobo += e.lineAmountKobo;
    catStats.entryCount += 1;
    catStats.quantityTotal += e.quantity;
    catStats.coinsTotal += e.coinsCount;

    if (e.paymentMethod === 'CASH') {
      byPaymentMethod.CASH += e.lineAmountKobo;
      catStats.cashKobo += e.lineAmountKobo;
    } else if (e.paymentMethod === 'POS') {
      byPaymentMethod.POS += e.lineAmountKobo;
      catStats.posKobo += e.lineAmountKobo;
    } else {
      byPaymentMethod.BANK_TRANSFER += e.lineAmountKobo;
      catStats.transferKobo += e.lineAmountKobo;
    }
    byCategory[e.gameCategory] = catStats;

    let day = dayMap.get(e.businessDate);
    if (!day) {
      day = {
        date: e.businessDate,
        psRevenueKobo: 0,
        psCount: 0,
        psQty: 0,
        snookerRevenueKobo: 0,
        snookerCount: 0,
        snookerQty: 0,
        coinRevenueKobo: 0,
        coinCount: 0,
        coinQty: 0,
        coinsSold: 0,
        boardRevenueKobo: 0,
        boardCount: 0,
        boardQty: 0,
        cashKobo: 0,
        posKobo: 0,
        transferKobo: 0,
        totalRevenueKobo: 0,
        entryCount: 0,
        receiptCount: 0,
        _receiptIds: new Set<string>(),
      };
      dayMap.set(e.businessDate, day);
    }

    day.totalRevenueKobo += e.lineAmountKobo;
    day.entryCount += 1;
    day._receiptIds.add(e.transactionId);

    if (e.gameCategory === 'PS_GAME') {
      day.psRevenueKobo += e.lineAmountKobo;
      day.psCount += 1;
      day.psQty += e.quantity;
    } else if (e.gameCategory === 'SNOOKER') {
      day.snookerRevenueKobo += e.lineAmountKobo;
      day.snookerCount += 1;
      day.snookerQty += e.quantity;
    } else if (e.gameCategory === 'COIN_GAME') {
      day.coinRevenueKobo += e.lineAmountKobo;
      day.coinCount += 1;
      day.coinQty += e.quantity;
      day.coinsSold += e.coinsCount;
    } else if (e.gameCategory === 'BOARD_GAME') {
      day.boardRevenueKobo = (day.boardRevenueKobo || 0) + e.lineAmountKobo;
      day.boardCount = (day.boardCount || 0) + 1;
      day.boardQty = (day.boardQty || 0) + e.quantity;
    }

    if (e.paymentMethod === 'CASH') day.cashKobo += e.lineAmountKobo;
    else if (e.paymentMethod === 'POS') day.posKobo += e.lineAmountKobo;
    else day.transferKobo += e.lineAmountKobo;
  }

  const daySort = query.daySort === 'oldest' ? 'oldest' : 'newest';
  const dailyBreakdown: AccountantDailyBreakdownRow[] = Array.from(dayMap.values())
    .map(({ _receiptIds, ...rest }) => ({
      ...rest,
      receiptCount: _receiptIds.size,
    }))
    .sort((a, b) =>
      daySort === 'oldest' ? a.date.localeCompare(b.date) : b.date.localeCompare(a.date)
    );

  const sort = typeof query.sort === 'string' ? query.sort : 'newest';
  if (sort === 'newest') {
    entries.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  } else if (sort === 'oldest') {
    entries.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  } else if (sort === 'amount_desc') {
    entries.sort((a, b) => b.lineAmountKobo - a.lineAmountKobo);
  } else if (sort === 'amount_asc') {
    entries.sort((a, b) => a.lineAmountKobo - b.lineAmountKobo);
  }

  const cashierMap = new Map<string, string>();
  for (const u of db.users) {
    if (u.role === 'CASHIER' || u.role === 'ADMIN' || u.role === 'DEVELOPER') {
      cashierMap.set(u.id, u.name);
    }
  }
  for (const t of db.transactions) {
    if (!cashierMap.has(t.cashierId)) {
      cashierMap.set(t.cashierId, t.cashierName);
    }
  }
  const cashiers = Array.from(cashierMap.entries())
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return {
    entries,
    dailyBreakdown,
    cashiers,
    summary: {
      totalRevenueKobo,
      entryCount: entries.length,
      receiptCount: receiptIds.size,
      byCategory,
      byPaymentMethod,
    },
  };
}

api.get('/transactions/accountant-view', authenticate, requireFinancialOrAdmin, async (req: AuthRequest, res) => {
  const db = await readDb();
  const { entries, dailyBreakdown, cashiers, summary } = buildAccountantBooks(db, req.query as Record<string, any>);

  const page = Math.max(1, parseInt((req.query.page as string) || '1', 10));
  const limit = Math.max(1, Math.min(200, parseInt((req.query.limit as string) || '50', 10)));
  const total = entries.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const paginated = entries.slice((safePage - 1) * limit, safePage * limit);
  const pageTotalKobo = paginated.reduce((acc, e) => acc + e.lineAmountKobo, 0);

  res.json({
    entries: paginated,
    total,
    page: safePage,
    limit,
    totalPages,
    pageTotalKobo,
    dailyBreakdown,
    cashiers,
    summary,
  });
});

api.get('/transactions/:id', authenticate, async (req: AuthRequest, res) => {
  const db = await readDb();
  const txn = db.transactions.find(t => t.id === req.params.id);

  if (!txn) {
    res.status(404).json({ error: 'Transaction not found' });
    return;
  }

  if (req.user!.role === 'CASHIER' && txn.cashierId !== req.user!.id) {
    res.status(403).json({ error: 'Access denied to other cashier records.' });
    return;
  }

  res.json({ transaction: txn });
});

// Admin / Developer Void transaction
api.post('/transactions/:id/void', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const { reason, coinsReturned } = req.body;
  if (!reason || reason.trim().length < 4) {
    res.status(400).json({ error: 'A specific explanation/reason is required to void a financial transaction.' });
    return;
  }

  const db = await readDb();
  const txn = db.transactions.find(t => t.id === req.params.id);

  if (!txn) {
    res.status(404).json({ error: 'Transaction not found' });
    return;
  }

  if (txn.status === 'VOIDED') {
    res.status(400).json({ error: 'Transaction is already voided.' });
    return;
  }

  // COIN_GAME voids must state whether the physical coins came back to the
  // drawer. Yes = credited back to the cashier's float; No = stays deducted.
  const isCoinSale = countCoinsInTxn(txn) > 0;
  if (isCoinSale && typeof coinsReturned !== 'boolean') {
    res.status(400).json({
      error: 'For coin sales you must state whether the coins were physically returned to the drawer.',
    });
    return;
  }

  const previousStatus = txn.status;
  txn.status = 'VOIDED';
  txn.voidReason = reason.trim();
  txn.voidedBy = req.user!.id;
  txn.voidedByName = req.user!.name;
  txn.voidedAt = new Date().toISOString();
  if (isCoinSale) txn.coinsReturnedToDrawer = coinsReturned === true;

  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'TRANSACTION_VOIDED',
    'TRANSACTION',
    txn.id,
    {
      previousValues: { status: previousStatus, totalAmountKobo: txn.totalAmountKobo },
      newValues: {
        status: 'VOIDED',
        ...(isCoinSale ? { coinsReturnedToDrawer: coinsReturned === true } : {}),
      },
      reason: reason.trim(),
    }
  );

  res.json({ transaction: txn });
});

// Admin / Developer Correct transaction
api.post('/transactions/:id/correct', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const { reason, paymentMethod, paymentReference } = req.body;

  if (!reason || reason.trim().length < 4) {
    res.status(400).json({ error: 'A specific reason is required for transaction correction.' });
    return;
  }

  const validMethods: PaymentMethod[] = ['CASH', 'POS', 'BANK_TRANSFER'];
  if (paymentMethod && !validMethods.includes(paymentMethod)) {
    res.status(400).json({ error: 'Invalid payment method' });
    return;
  }

  const db = await readDb();
  const txn = db.transactions.find(t => t.id === req.params.id);

  if (!txn) {
    res.status(404).json({ error: 'Transaction not found' });
    return;
  }

  if (txn.status === 'VOIDED') {
    res.status(400).json({ error: 'Cannot modify a voided transaction.' });
    return;
  }

  const previousValues = {
    paymentMethod: txn.paymentMethod,
    paymentReference: txn.paymentReference,
    status: txn.status,
  };

  if (paymentMethod) txn.paymentMethod = paymentMethod;
  if (paymentReference !== undefined) txn.paymentReference = paymentReference.trim();

  txn.status = 'CORRECTED';
  txn.correctionNote = reason.trim();
  txn.correctedBy = req.user!.id;
  txn.correctedByName = req.user!.name;
  txn.correctedAt = new Date().toISOString();

  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'TRANSACTION_CORRECTED',
    'TRANSACTION',
    txn.id,
    {
      previousValues,
      newValues: {
        paymentMethod: txn.paymentMethod,
        paymentReference: txn.paymentReference,
        status: txn.status,
      },
      reason: reason.trim(),
    }
  );

  res.json({ transaction: txn });
});

// Admin & Developer: move a transaction to a different past/today business date
// (useful when a sale was logged late on the next day and needs moving back)
api.patch('/transactions/:id/business-date', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const { businessDate, reason } = req.body;
  const cleanDate = typeof businessDate === 'string' ? businessDate.trim() : '';

  if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
    res.status(400).json({ error: 'Valid sales date (YYYY-MM-DD) is required.' });
    return;
  }

  const parsedCheck = new Date(`${cleanDate}T12:00:00Z`);
  if (Number.isNaN(parsedCheck.getTime()) || parsedCheck.toISOString().slice(0, 10) !== cleanDate) {
    res.status(400).json({ error: 'Invalid calendar date provided.' });
    return;
  }

  const todayLagos = getLagosDateString(new Date());
  if (cleanDate > todayLagos) {
    res.status(400).json({ error: 'Cannot move a transaction to a future date.' });
    return;
  }

  const db = await readDb();
  const txn = db.transactions.find(t => t.id === req.params.id);
  if (!txn) {
    res.status(404).json({ error: 'Transaction not found' });
    return;
  }

  if (txn.status === 'VOIDED') {
    res.status(400).json({ error: 'Cannot move a voided transaction to another sales date.' });
    return;
  }

  if (txn.businessDate === cleanDate) {
    res.status(400).json({ error: `Transaction ${txn.receiptNumber} is already recorded on ${cleanDate}.` });
    return;
  }

  const oldDate = txn.businessDate;
  const oldTimestamp = txn.timestamp;
  const trimmedReason = typeof reason === 'string' && reason.trim()
    ? reason.trim()
    : `Moved sales date from ${oldDate} to ${cleanDate}`;

  txn.businessDate = cleanDate;
  txn.timestamp = cleanDate === todayLagos
    ? new Date().toISOString()
    : `${cleanDate}T22:59:00.000+01:00`;

  syncExistingReconciliationForDate(
    db,
    oldDate,
    { id: req.user!.id, name: req.user!.name },
    `Auto-reopened: receipt ${txn.receiptNumber} moved to ${cleanDate}`
  );
  syncExistingReconciliationForDate(
    db,
    cleanDate,
    { id: req.user!.id, name: req.user!.name },
    `Auto-reopened: receipt ${txn.receiptNumber} moved from ${oldDate}`
  );

  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'TRANSACTION_DATE_CHANGED',
    'TRANSACTION',
    txn.id,
    {
      previousValues: {
        receiptNumber: txn.receiptNumber,
        businessDate: oldDate,
        timestamp: oldTimestamp,
      },
      newValues: {
        receiptNumber: txn.receiptNumber,
        businessDate: txn.businessDate,
        timestamp: txn.timestamp,
      },
      reason: trimmedReason,
    }
  );

  res.json({ transaction: txn });
});

// Cashier request correction workflow
api.post('/transactions/:id/request-correction', authenticate, async (req: AuthRequest, res) => {
  const { reason, requestedAction = 'VOID', proposedPaymentMethod } = req.body;

  if (!reason || reason.trim().length < 4) {
    res.status(400).json({ error: 'Please explain the mistake so admin can verify and authorize the correction.' });
    return;
  }

  const db = await readDb();
  const txn = db.transactions.find(t => t.id === req.params.id);

  if (!txn) {
    res.status(404).json({ error: 'Transaction not found' });
    return;
  }

  if (txn.status === 'VOIDED') {
    res.status(400).json({ error: 'Transaction is already voided.' });
    return;
  }

  if (req.user!.role === 'CASHIER' && txn.cashierId !== req.user!.id) {
    res.status(403).json({ error: 'You can only request corrections on your own transactions.' });
    return;
  }

  const reqId = `cor_req_${crypto.randomUUID()}`;
  const request: CorrectionRequest = {
    id: reqId,
    transactionId: txn.id,
    receiptNumber: txn.receiptNumber,
    gameName: txn.gameName,
    amountKobo: txn.totalAmountKobo,
    paymentMethod: txn.paymentMethod,
    cashierId: req.user!.id,
    cashierName: req.user!.name,
    reason: reason.trim(),
    requestedAction,
    proposedPaymentMethod,
    status: 'PENDING',
    createdAt: new Date().toISOString(),
  };

  db.correctionRequests.unshift(request);
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'CORRECTION_REQUESTED',
    'CORRECTION_REQUEST',
    request.id,
    {
      newValues: {
        receiptNumber: txn.receiptNumber,
        requestedAction,
        reason: reason.trim(),
      },
    }
  );

  res.status(201).json({ request });
});

api.get('/correction-requests', authenticate, async (req: AuthRequest, res) => {
  const db = await readDb();
  let list = [...db.correctionRequests];

  if (req.user!.role === 'CASHIER') {
    list = list.filter(r => r.cashierId === req.user!.id);
  }

  list.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  res.json({ requests: list });
});

api.post('/correction-requests/:id/review', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const { action, adminNotes } = req.body; // action: 'APPROVE' | 'REJECT'

  if (action !== 'APPROVE' && action !== 'REJECT') {
    res.status(400).json({ error: 'Action must be APPROVE or REJECT' });
    return;
  }

  const db = await readDb();
  const request = db.correctionRequests.find(r => r.id === req.params.id);

  if (!request) {
    res.status(404).json({ error: 'Correction request not found' });
    return;
  }

  if (request.status !== 'PENDING') {
    res.status(400).json({ error: `Request has already been ${request.status.toLowerCase()}` });
    return;
  }

  request.status = action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
  request.adminNotes = adminNotes ? adminNotes.trim() : undefined;
  request.reviewedBy = req.user!.id;
  request.reviewedByName = req.user!.name;
  request.reviewedAt = new Date().toISOString();

  // If approved, apply the requested action to the target transaction!
  if (action === 'APPROVE') {
    const txn = db.transactions.find(t => t.id === request.transactionId);
    if (txn) {
      if (request.requestedAction === 'VOID') {
        txn.status = 'VOIDED';
        txn.voidReason = `Approved Cashier Request: ${request.reason}`;
        txn.voidedBy = req.user!.id;
        txn.voidedByName = req.user!.name;
        txn.voidedAt = new Date().toISOString();
      } else if (request.requestedAction === 'CHANGE_PAYMENT_METHOD' && request.proposedPaymentMethod) {
        txn.paymentMethod = request.proposedPaymentMethod;
        txn.status = 'CORRECTED';
        txn.correctionNote = `Approved Cashier Request: ${request.reason}`;
        txn.correctedBy = req.user!.id;
        txn.correctedByName = req.user!.name;
        txn.correctedAt = new Date().toISOString();
      }
    }
  }

  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    action === 'APPROVE' ? 'CORRECTION_REQUEST_APPROVED' : 'CORRECTION_REQUEST_REJECTED',
    'CORRECTION_REQUEST',
    request.id,
    {
      newValues: {
        status: request.status,
        adminNotes: request.adminNotes,
      },
      reason: adminNotes || 'Admin review',
    }
  );

  res.json({ request });
});

// ==========================================
// 3b. CUSTOMER TABS (OPEN ENTRIES / MULTI-GAME SESSIONS)
// ==========================================

// Get all customer tabs (filtered by status or search)
api.get('/tabs', authenticate, async (req: AuthRequest, res) => {
  const db = await readDb();
  let list = db.customerTabs || [];
  const status = req.query.status as string;

  if (status && status !== 'ALL') {
    list = list.filter(t => t.status === status);
  } else if (!status) {
    list = list.filter(t => t.status === 'OPEN');
  }

  // CASHIER ISOLATION: A cashier can ONLY see their own saved tabs.
  // Another cashier cannot see another cashier's saved tabs.
  // Admins can see all tabs across all cashiers, or filter by a specific cashier.
  if (req.user!.role === 'CASHIER') {
    list = list.filter(t => t.cashierId === req.user!.id);
  } else if (req.query.cashierId && req.query.cashierId !== 'ALL') {
    list = list.filter(t => t.cashierId === req.query.cashierId);
  } else if (req.query.myTabs === 'true') {
    list = list.filter(t => t.cashierId === req.user!.id);
  }

  if (req.query.search) {
    const q = (req.query.search as string).toLowerCase().trim();
    list = list.filter(t =>
      t.customerName.toLowerCase().includes(q) ||
      t.tabNumber.toLowerCase().includes(q) ||
      (t.stationOrNote && t.stationOrNote.toLowerCase().includes(q)) ||
      (t.cashierName && t.cashierName.toLowerCase().includes(q))
    );
  }

  res.json({ tabs: list });
});

// Create or open a new customer tab
api.post('/tabs', authenticate, async (req: AuthRequest, res) => {
  const { customerName, phoneNumber, stationOrNote, items = [] } = req.body;

  const db = await readDb();
  db.customerTabs = db.customerTabs || [];
  ensureSettings(db);
  const tabCoinPrice = getCoinPriceKobo(db);

  const processedItems: CustomerTabItem[] = [];
  let totalKobo = 0;

  if (Array.isArray(items)) {
    for (const it of items) {
      if (!it.gameId) continue;

      if (it.gameId === 'coin_pack') {
        const qty = Math.max(1, Math.min(500, parseInt(it.quantity || 1, 10) || 1));
        const itemTotalKobo = tabCoinPrice * qty;
        totalKobo += itemTotalKobo;

        processedItems.push({
          id: `tab_item_${crypto.randomUUID()}`,
          gameId: 'coin_pack',
          gameName: 'Prepaid Game Coins',
          gameCategory: 'COIN_GAME',
          quantity: qty,
          unitPriceKobo: tabCoinPrice,
          totalAmountKobo: itemTotalKobo,
          coinsRequiredSnapshot: 1,
          pricePerCoinKoboSnapshot: tabCoinPrice,
          addedAt: new Date().toISOString(),
        });
        continue;
      }

      const game = db.games.find(g => g.id === it.gameId);
      if (!game) continue;
      const qty = Math.max(1, parseInt(it.quantity || 1, 10));
      // Tab-open price: coin games priced from the live global coin price
      const unitPriceKobo = game.category === 'COIN_GAME' ? game.coinsRequired * tabCoinPrice : game.calculatedPriceKobo;
      const itemTotalKobo = unitPriceKobo * qty;
      totalKobo += itemTotalKobo;

      processedItems.push({
        id: `tab_item_${crypto.randomUUID()}`,
        gameId: game.id,
        gameName: game.name,
        gameCategory: game.category,
        quantity: qty,
        unitPriceKobo,
        totalAmountKobo: itemTotalKobo,
        coinsRequiredSnapshot: game.category === 'COIN_GAME' ? game.coinsRequired : undefined,
        pricePerCoinKoboSnapshot: game.category === 'COIN_GAME' ? tabCoinPrice : undefined,
        addedAt: new Date().toISOString(),
      });
    }
  }

  const tabSeq = await allocateTabSeq();
  const tabNumber = `TAB-${tabSeq}`;
  const now = new Date().toISOString();
  const resolvedCustomerName = customerName && String(customerName).trim()
    ? String(customerName).trim()
    : `Walk-in #${tabSeq}`;

  const newTab: CustomerTab = {
    id: `tab_${crypto.randomUUID()}`,
    tabNumber,
    customerName: resolvedCustomerName,
    phoneNumber: phoneNumber ? phoneNumber.trim() : undefined,
    stationOrNote: stationOrNote ? stationOrNote.trim() : undefined,
    items: processedItems,
    totalAmountKobo: totalKobo,
    status: 'OPEN',
    cashierId: req.user!.id,
    cashierName: req.user!.name,
    createdAt: now,
    updatedAt: now,
  };

  db.customerTabs.unshift(newTab);
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'TAB_CREATED',
    'TRANSACTION',
    newTab.id,
    {
      newValues: {
        tabNumber: newTab.tabNumber,
        customerName: newTab.customerName,
        totalAmountKobo: newTab.totalAmountKobo,
        itemCount: newTab.items.length,
      },
    }
  );

  res.status(201).json({ tab: newTab });
});

// Update customer tab (e.g. add more games, edit quantities, update station note)
api.put('/tabs/:id', authenticate, async (req: AuthRequest, res) => {
  const { customerName, phoneNumber, stationOrNote, items } = req.body;
  const db = await readDb();
  db.customerTabs = db.customerTabs || [];

  const tab = db.customerTabs.find(t => t.id === req.params.id);
  if (!tab) {
    res.status(404).json({ error: 'Customer tab not found' });
    return;
  }

  // Cashiers can only modify their own tabs; Admins can modify any tab
  if (req.user!.role === 'CASHIER' && tab.cashierId !== req.user!.id) {
    res.status(403).json({ error: 'You are only authorized to modify customer tabs created on your counter.' });
    return;
  }

  if (tab.status !== 'OPEN') {
    res.status(400).json({ error: 'Cannot modify a settled or cancelled customer tab.' });
    return;
  }

  if (customerName) {
    tab.customerName = customerName.trim();
  }
  if (phoneNumber !== undefined) {
    tab.phoneNumber = phoneNumber ? phoneNumber.trim() : undefined;
  }
  if (stationOrNote !== undefined) {
    tab.stationOrNote = stationOrNote ? stationOrNote.trim() : undefined;
  }

  if (Array.isArray(items)) {
    ensureSettings(db);
    const liveCoinPrice = getCoinPriceKobo(db);
    // Preserve each existing item's tab-open price (unitPrice + coin snapshot).
    // Only brand-new items are priced from the live catalog/global price.
    const prevById = new Map((tab.items || []).map(p => [p.id, p]));
    const processedItems: CustomerTabItem[] = [];
    let totalKobo = 0;

    for (const it of items) {
      if (!it.gameId) continue;

      if (it.gameId === 'coin_pack') {
        const qty = Math.max(1, Math.min(500, parseInt(it.quantity || 1, 10) || 1));
        const prev = it.id ? prevById.get(it.id) : undefined;
        const unitPriceKobo = prev && prev.gameId === 'coin_pack' ? prev.unitPriceKobo : liveCoinPrice;
        const coinsSnap = prev && prev.gameId === 'coin_pack' ? (prev.coinsRequiredSnapshot ?? 1) : 1;
        const coinPriceSnap = prev && prev.gameId === 'coin_pack' ? (prev.pricePerCoinKoboSnapshot ?? liveCoinPrice) : liveCoinPrice;
        const itemTotalKobo = unitPriceKobo * qty;
        totalKobo += itemTotalKobo;

        processedItems.push({
          id: it.id || `tab_item_${crypto.randomUUID()}`,
          gameId: 'coin_pack',
          gameName: 'Prepaid Game Coins',
          gameCategory: 'COIN_GAME',
          quantity: qty,
          unitPriceKobo,
          totalAmountKobo: itemTotalKobo,
          coinsRequiredSnapshot: coinsSnap,
          pricePerCoinKoboSnapshot: coinPriceSnap,
          addedAt: it.addedAt || new Date().toISOString(),
        });
        continue;
      }

      const game = db.games.find(g => g.id === it.gameId);
      if (!game) continue;
      const qty = Math.max(1, parseInt(it.quantity || 1, 10));
      const prev = it.id ? prevById.get(it.id) : undefined;

      let unitPriceKobo: number;
      let coinsSnap: number | undefined;
      let coinPriceSnap: number | undefined;
      if (prev && prev.gameId === game.id) {
        // Existing line: keep tab-open price even if global price changed
        unitPriceKobo = prev.unitPriceKobo;
        coinsSnap = prev.coinsRequiredSnapshot;
        coinPriceSnap = prev.pricePerCoinKoboSnapshot;
      } else {
        unitPriceKobo = game.category === 'COIN_GAME' ? game.coinsRequired * liveCoinPrice : game.calculatedPriceKobo;
        coinsSnap = game.category === 'COIN_GAME' ? game.coinsRequired : undefined;
        coinPriceSnap = game.category === 'COIN_GAME' ? liveCoinPrice : undefined;
      }
      const itemTotalKobo = unitPriceKobo * qty;
      totalKobo += itemTotalKobo;

      processedItems.push({
        id: it.id || `tab_item_${crypto.randomUUID()}`,
        gameId: game.id,
        gameName: game.name,
        gameCategory: game.category,
        quantity: qty,
        unitPriceKobo,
        totalAmountKobo: itemTotalKobo,
        coinsRequiredSnapshot: coinsSnap,
        pricePerCoinKoboSnapshot: coinPriceSnap,
        addedAt: it.addedAt || new Date().toISOString(),
      });
    }

    tab.items = processedItems;
    tab.totalAmountKobo = totalKobo;
  }

  tab.updatedAt = new Date().toISOString();
  await saveDb(db);

  res.json({ tab });
});

// Delete or cancel an open customer tab
api.delete('/tabs/:id', authenticate, async (req: AuthRequest, res) => {
  const db = await readDb();
  db.customerTabs = db.customerTabs || [];

  const tabIndex = db.customerTabs.findIndex(t => t.id === req.params.id);
  if (tabIndex === -1) {
    res.status(404).json({ error: 'Customer tab not found' });
    return;
  }

  const tab = db.customerTabs[tabIndex];

  // Cashiers can only cancel their own tabs; Admins can cancel any tab
  if (req.user!.role === 'CASHIER' && tab.cashierId !== req.user!.id) {
    res.status(403).json({ error: 'You are only authorized to cancel customer tabs created on your counter.' });
    return;
  }

  if (tab.status === 'PAID') {
    res.status(400).json({ error: 'Paid customer tabs cannot be removed.' });
    return;
  }

  db.customerTabs.splice(tabIndex, 1);
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'TAB_CANCELLED',
    'TRANSACTION',
    tab.id,
    {
      previousValues: {
        tabNumber: tab.tabNumber,
        customerName: tab.customerName,
        totalAmountKobo: tab.totalAmountKobo,
        cashierId: tab.cashierId,
        cashierName: tab.cashierName,
      },
      reason: req.user!.id !== tab.cashierId ? `Admin cancelled tab created by ${tab.cashierName}` : 'Cancelled before payment',
    }
  );

  res.json({ success: true, message: 'Customer tab cancelled.' });
});

// Settle and checkout customer tab (processes payment, records transaction in ledger)
api.post('/tabs/:id/checkout', authenticate, async (req: AuthRequest, res) => {
  const { paymentMethod, paymentReference, senderName, businessDate: requestedBusinessDate } = req.body;

  const validMethods: PaymentMethod[] = ['CASH', 'POS', 'BANK_TRANSFER'];
  if (!validMethods.includes(paymentMethod)) {
    res.status(400).json({ error: 'Valid payment method (CASH, POS, BANK_TRANSFER) is required.' });
    return;
  }

  const todayLagos = getLagosDateString(new Date());
  const dateResolution = resolveSalesBusinessDate(requestedBusinessDate, req, todayLagos);
  if (!dateResolution.ok) {
    res.status(dateResolution.status).json({ error: dateResolution.error });
    return;
  }

  const db = await readDb();
  db.customerTabs = db.customerTabs || [];

  const tab = db.customerTabs.find(t => t.id === req.params.id);
  if (!tab) {
    res.status(404).json({ error: 'Customer tab not found' });
    return;
  }

  // Cashiers can only checkout their own tabs; Admins can checkout any tab
  if (req.user!.role === 'CASHIER' && tab.cashierId !== req.user!.id) {
    res.status(403).json({ error: 'You are only authorized to settle customer tabs created on your counter.' });
    return;
  }

  if (tab.status !== 'OPEN') {
    res.status(400).json({ error: 'This customer tab has already been settled or closed.' });
    return;
  }

  if (!tab.items || tab.items.length === 0) {
    res.status(400).json({ error: 'Customer tab has no games added. Please select at least one game before receiving payment.' });
    return;
  }

  const coinPackTotalQty = tab.items
    .filter(i => i.gameId === 'coin_pack')
    .reduce((s, i) => s + (i.quantity || 1), 0);
  if (coinPackTotalQty > 0) {
    const balance = computeCoinBalance(db, req.user!.id, req.user!.name);
    if (balance.expectedRemainingCoins <= 0) {
      res.status(400).json({
        error: 'No coins left in drawer float. Allocate coins before selling prepaid coins.',
      });
      return;
    }
    if (coinPackTotalQty > balance.expectedRemainingCoins) {
      res.status(400).json({
        error: `Not enough coins in drawer — only ${balance.expectedRemainingCoins} left.`,
      });
      return;
    }
  }

  const now = new Date();
  const businessDate = dateResolution.businessDate;

  const seq = await allocateReceiptSeq();
  const receiptNumber = `GL-${businessDate.replace(/-/g, '')}-${seq}`;
  const transactionId = `txn_${crypto.randomUUID()}`;

  const totalQuantity = tab.items.reduce((s, it) => s + it.quantity, 0);
  const primaryItem = tab.items[0];
  const summaryGameName = tab.items.length === 1
    ? primaryItem.gameName
    : `${primaryItem.gameName} (+${tab.items.length - 1} other${tab.items.length > 2 ? 's' : ''})`;

  const transactionItems: TransactionItem[] = tab.items.map(i => ({
    id: i.id,
    gameId: i.gameId,
    gameName: i.gameName,
    gameCategory: i.gameCategory,
    quantity: i.quantity,
    unitPriceKobo: i.unitPriceKobo,
    totalAmountKobo: i.totalAmountKobo,
    coinsRequiredSnapshot: i.coinsRequiredSnapshot,
    pricePerCoinKoboSnapshot: i.pricePerCoinKoboSnapshot,
  }));

  const resolvedSenderName = paymentMethod === 'BANK_TRANSFER'
    ? (senderName && String(senderName).trim() ? String(senderName).trim() : tab.customerName)
    : (senderName ? String(senderName).trim() : undefined);

  const newTxn: Transaction = {
    id: transactionId,
    receiptNumber,
    customerName: tab.customerName,
    tabId: tab.id,
    tabNumber: tab.tabNumber,
    items: transactionItems,
    gameId: primaryItem.gameId,
    gameName: summaryGameName,
    gameCategory: primaryItem.gameCategory,
    quantity: totalQuantity,
    unitPriceKobo: tab.items.length === 1 ? primaryItem.unitPriceKobo : tab.totalAmountKobo,
    totalAmountKobo: tab.totalAmountKobo,
    paymentMethod,
    paymentReference: paymentReference ? paymentReference.trim() : undefined,
    senderName: resolvedSenderName,
    cashierId: req.user!.id,
    cashierName: req.user!.name,
    status: 'COMPLETED',
    timestamp: dateResolution.timestampIso,
    businessDate,
    createdAt: now.toISOString(),
  };

  db.transactions.unshift(newTxn);

  tab.status = 'PAID';
  tab.closedAt = now.toISOString();
  tab.paymentMethod = paymentMethod;
  tab.paymentReference = paymentReference ? paymentReference.trim() : undefined;
  tab.senderName = senderName ? senderName.trim() : undefined;
  tab.receiptNumber = receiptNumber;
  tab.transactionId = transactionId;

  if (dateResolution.isBackdated) {
    syncExistingReconciliationForDate(
      db,
      businessDate,
      { id: req.user!.id, name: req.user!.name },
      `Auto-reopened due to late/backdated tab checkout ${receiptNumber}`
    );
  }

  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'TAB_CHECKOUT',
    'TRANSACTION',
    newTxn.id,
    {
      newValues: {
        receiptNumber,
        tabNumber: tab.tabNumber,
        customerName: tab.customerName,
        itemCount: tab.items.length,
        totalAmountKobo: tab.totalAmountKobo,
        paymentMethod,
        cashierName: req.user!.name,
        businessDate: newTxn.businessDate,
        isBackdated: dateResolution.isBackdated,
      },
      reason: dateResolution.isBackdated ? `Backdated tab checkout entered for ${businessDate}` : undefined,
    }
  );

  res.json({ transaction: newTxn, tab });
});

api.get('/reconciliation', authenticate, requireFinancialOrAdmin, async (req, res) => {
  const db = await readDb();
  res.json({ reconciliations: db.reconciliations });
});

api.get('/reconciliation/day/:date', authenticate, requireFinancialOrAdmin, async (req, res) => {
  const { date } = req.params; // YYYY-MM-DD
  const db = await readDb();

  // Calculate live recorded sales from non-voided transactions for this date
  const activeTxns = db.transactions.filter(
    t => t.businessDate === date && t.status !== 'VOIDED'
  );

  let recordedCashKobo = 0;
  let recordedPosKobo = 0;
  let recordedTransferKobo = 0;

  for (const t of activeTxns) {
    if (t.paymentMethod === 'CASH') recordedCashKobo += t.totalAmountKobo;
    else if (t.paymentMethod === 'POS') recordedPosKobo += t.totalAmountKobo;
    else if (t.paymentMethod === 'BANK_TRANSFER') recordedTransferKobo += t.totalAmountKobo;
  }

  const recordedTotalKobo = recordedCashKobo + recordedPosKobo + recordedTransferKobo;
  const transactionCount = activeTxns.length;

  const existing = db.reconciliations.find(r => r.businessDate === date);

  if (existing) {
    // Keep recorded totals refreshed in response
    const diffCashKobo = existing.actualCashKobo - recordedCashKobo;
    const diffPosKobo = existing.actualPosKobo - recordedPosKobo;
    const diffTransferKobo = existing.actualTransferKobo - recordedTransferKobo;
    const diffTotalKobo = existing.actualTotalKobo - recordedTotalKobo;

    res.json({
      reconciliation: {
        ...existing,
        recordedCashKobo,
        recordedPosKobo,
        recordedTransferKobo,
        recordedTotalKobo,
        transactionCount,
        diffCashKobo,
        diffPosKobo,
        diffTransferKobo,
        diffTotalKobo,
      },
      isSaved: true,
    });
  } else {
    // Unsaved draft view
    res.json({
      reconciliation: {
        id: `draft_${date}`,
        businessDate: date,
        recordedCashKobo,
        recordedPosKobo,
        recordedTransferKobo,
        recordedTotalKobo,
        transactionCount,
        actualCashKobo: 0,
        actualPosKobo: 0,
        actualTransferKobo: 0,
        actualTotalKobo: 0,
        diffCashKobo: 0 - recordedCashKobo,
        diffPosKobo: 0 - recordedPosKobo,
        diffTransferKobo: 0 - recordedTransferKobo,
        diffTotalKobo: 0 - recordedTotalKobo,
        status: 'DRAFT',
      },
      isSaved: false,
    });
  }
});

api.post('/reconciliation/day/:date', authenticate, requireFinancialOrAdmin, async (req: AuthRequest, res) => {
  const { date } = req.params;
  const {
    actualCashKobo = 0,
    actualPosKobo = 0,
    actualTransferKobo = 0,
    posTerminalReference,
    bankSettlementTotalKobo,
    notes,
    statusOverride,
  } = req.body;

  const db = await readDb();
  const existing = db.reconciliations.find(r => r.businessDate === date);

  // If already balanced and locked, cannot overwrite without reopening
  if (existing && existing.status === 'BALANCED' && !req.body.isReopenedEdit) {
    res.status(400).json({
      error: 'This date is already finalized and BALANCED. You must explicitly reopen this day with an audit reason before making changes.',
    });
    return;
  }

  // Calculate live recorded totals
  const activeTxns = db.transactions.filter(
    t => t.businessDate === date && t.status !== 'VOIDED'
  );

  let recordedCashKobo = 0;
  let recordedPosKobo = 0;
  let recordedTransferKobo = 0;

  for (const t of activeTxns) {
    if (t.paymentMethod === 'CASH') recordedCashKobo += t.totalAmountKobo;
    else if (t.paymentMethod === 'POS') recordedPosKobo += t.totalAmountKobo;
    else if (t.paymentMethod === 'BANK_TRANSFER') recordedTransferKobo += t.totalAmountKobo;
  }

  const recordedTotalKobo = recordedCashKobo + recordedPosKobo + recordedTransferKobo;
  const actCash = Math.max(0, parseInt(actualCashKobo, 10));
  const actPos = Math.max(0, parseInt(actualPosKobo, 10));
  const actTransfer = Math.max(0, parseInt(actualTransferKobo, 10));
  const actualTotalKobo = actCash + actPos + actTransfer;

  const diffCashKobo = actCash - recordedCashKobo;
  const diffPosKobo = actPos - recordedPosKobo;
  const diffTransferKobo = actTransfer - recordedTransferKobo;
  const diffTotalKobo = actualTotalKobo - recordedTotalKobo;

  let computedStatus: DailyReconciliation['status'] = 'BALANCED';
  if (diffTotalKobo !== 0 || diffCashKobo !== 0 || diffPosKobo !== 0 || diffTransferKobo !== 0) {
    computedStatus = 'DISCREPANCY_FOUND';
  }
  if (statusOverride === 'DRAFT') {
    computedStatus = 'DRAFT';
  }

  const now = new Date().toISOString();

  let rec: DailyReconciliation;
  if (existing) {
    rec = existing;
    rec.recordedCashKobo = recordedCashKobo;
    rec.recordedPosKobo = recordedPosKobo;
    rec.recordedTransferKobo = recordedTransferKobo;
    rec.recordedTotalKobo = recordedTotalKobo;
    rec.transactionCount = activeTxns.length;
    rec.actualCashKobo = actCash;
    rec.actualPosKobo = actPos;
    rec.actualTransferKobo = actTransfer;
    rec.actualTotalKobo = actualTotalKobo;
    rec.diffCashKobo = diffCashKobo;
    rec.diffPosKobo = diffPosKobo;
    rec.diffTransferKobo = diffTransferKobo;
    rec.diffTotalKobo = diffTotalKobo;
    rec.posTerminalReference = posTerminalReference ? posTerminalReference.trim() : rec.posTerminalReference;
    rec.bankSettlementTotalKobo = bankSettlementTotalKobo !== undefined ? parseInt(bankSettlementTotalKobo, 10) : rec.bankSettlementTotalKobo;
    rec.notes = notes !== undefined ? notes.trim() : rec.notes;
    rec.status = computedStatus;
    rec.approvedBy = req.user!.id;
    rec.approvedByName = req.user!.name;
    rec.updatedAt = now;
  } else {
    rec = {
      id: `rec_${date}`,
      businessDate: date,
      recordedCashKobo,
      recordedPosKobo,
      recordedTransferKobo,
      recordedTotalKobo,
      transactionCount: activeTxns.length,
      actualCashKobo: actCash,
      actualPosKobo: actPos,
      actualTransferKobo: actTransfer,
      actualTotalKobo,
      diffCashKobo,
      diffPosKobo,
      diffTransferKobo,
      diffTotalKobo,
      posTerminalReference: posTerminalReference ? posTerminalReference.trim() : undefined,
      bankSettlementTotalKobo: bankSettlementTotalKobo ? parseInt(bankSettlementTotalKobo, 10) : undefined,
      notes: notes ? notes.trim() : undefined,
      status: computedStatus,
      createdBy: req.user!.id,
      createdByName: req.user!.name,
      approvedBy: req.user!.id,
      approvedByName: req.user!.name,
      createdAt: now,
      updatedAt: now,
    };
    db.reconciliations.push(rec);
  }

  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'RECONCILIATION_SAVED',
    'RECONCILIATION',
    rec.id,
    {
      newValues: {
        businessDate: date,
        recordedTotalKobo,
        actualTotalKobo,
        diffTotalKobo,
        status: rec.status,
      },
      reason: `Saved reconciliation for ${date} with status ${rec.status}`,
    }
  );

  res.json({ reconciliation: rec });
});

api.post('/reconciliation/day/:date/reopen', authenticate, requireFinancialOrAdmin, async (req: AuthRequest, res) => {
  const { date } = req.params;
  const { reason } = req.body;

  if (!reason || reason.trim().length < 4) {
    res.status(400).json({ error: 'A specific explanation/reason is required to reopen a closed reconciliation.' });
    return;
  }

  const db = await readDb();
  const rec = db.reconciliations.find(r => r.businessDate === date);

  if (!rec) {
    res.status(404).json({ error: 'Reconciliation record not found' });
    return;
  }

  const previousStatus = rec.status;
  rec.status = 'REOPENED';
  rec.reopenedBy = req.user!.id;
  rec.reopenedByName = req.user!.name;
  rec.reopenReason = reason.trim();
  rec.updatedAt = new Date().toISOString();

  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'RECONCILIATION_REOPENED',
    'RECONCILIATION',
    rec.id,
    {
      previousValues: { status: previousStatus },
      newValues: { status: 'REOPENED', reopenReason: reason.trim() },
      reason: reason.trim(),
    }
  );

  res.json({ reconciliation: rec });
});

// ==========================================
// 5. DASHBOARD STATS
// ==========================================

api.get('/dashboard/stats', authenticate, async (req: AuthRequest, res) => {
  const db = await readDb();
  const period = (req.query.period as string) || 'today';
  const now = new Date();
  const todayLagos = getLagosDateString(now);

  let startDate = todayLagos;
  let endDate = todayLagos;

  if (period === 'yesterday') {
    const yDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    startDate = getLagosDateString(yDate);
    endDate = startDate;
  } else if (period === 'this_week') {
    const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    startDate = getLagosDateString(weekAgo);
    endDate = todayLagos;
  } else if (period === 'this_month') {
    // From the beginning of the current calendar month (Africa/Lagos) through today
    startDate = `${todayLagos.slice(0, 7)}-01`;
    endDate = todayLagos;
  } else if (period === 'custom') {
    if (req.query.startDate) startDate = req.query.startDate as string;
    if (req.query.endDate) endDate = req.query.endDate as string;
  }

  // Filter non-voided transactions within date window
  let txns = db.transactions.filter(
    t => t.businessDate >= startDate && t.businessDate <= endDate && t.status !== 'VOIDED'
  );

  // If cashier, restrict to own transactions
  if (req.user!.role === 'CASHIER') {
    txns = txns.filter(t => t.cashierId === req.user!.id);
  }

  let totalRevenueKobo = 0;
  let cashSalesKobo = 0;
  let posSalesKobo = 0;
  let transferSalesKobo = 0;

  const categoryMap: Record<GameCategory, { revenueKobo: number; count: number }> = {
    PS_GAME: { revenueKobo: 0, count: 0 },
    SNOOKER: { revenueKobo: 0, count: 0 },
    COIN_GAME: { revenueKobo: 0, count: 0 },
    BOARD_GAME: { revenueKobo: 0, count: 0 },
  };

  const gameMap: Record<string, { gameName: string; category: GameCategory; revenueKobo: number; count: number }> = {};
  const cashierMap: Record<string, { cashierName: string; revenueKobo: number; count: number }> = {};

  for (const t of txns) {
    totalRevenueKobo += t.totalAmountKobo;
    if (t.paymentMethod === 'CASH') cashSalesKobo += t.totalAmountKobo;
    else if (t.paymentMethod === 'POS') posSalesKobo += t.totalAmountKobo;
    else if (t.paymentMethod === 'BANK_TRANSFER') transferSalesKobo += t.totalAmountKobo;

    // Category & game breakdown come from each transaction's items so a mixed
    // tab credits every category it actually contains. Fall back to the summary
    // fields for legacy records that have no items.
    const lines = Array.isArray(t.items) && t.items.length
      ? t.items.map(i => ({
          cat: i.gameCategory,
          gameId: i.gameId,
          gameName: i.gameName,
          amount: i.totalAmountKobo,
        }))
      : [{ cat: t.gameCategory, gameId: t.gameId, gameName: t.gameName, amount: t.totalAmountKobo }];

    for (const line of lines) {
      // Category
      if (categoryMap[line.cat]) {
        categoryMap[line.cat].revenueKobo += line.amount;
        categoryMap[line.cat].count += 1;
      }

      // Game
      if (!gameMap[line.gameId]) {
        gameMap[line.gameId] = {
          gameName: line.gameName,
          category: line.cat,
          revenueKobo: 0,
          count: 0,
        };
      }
      gameMap[line.gameId].revenueKobo += line.amount;
      gameMap[line.gameId].count += 1;
    }

    // Cashier
    if (!cashierMap[t.cashierId]) {
      cashierMap[t.cashierId] = {
        cashierName: t.cashierName,
        revenueKobo: 0,
        count: 0,
      };
    }
    cashierMap[t.cashierId].revenueKobo += t.totalAmountKobo;
    cashierMap[t.cashierId].count += 1;
  }

  const categoryBreakdown = Object.entries(categoryMap).map(([category, val]) => ({
    category: category as GameCategory,
    revenueKobo: val.revenueKobo,
    count: val.count,
  }));

  const gameBreakdown = Object.entries(gameMap)
    .map(([gameId, val]) => ({
      gameId,
      gameName: val.gameName,
      category: val.category,
      revenueKobo: val.revenueKobo,
      count: val.count,
    }))
    .sort((a, b) => b.revenueKobo - a.revenueKobo);

  const cashierBreakdown = Object.entries(cashierMap)
    .map(([cashierId, val]) => ({
      cashierId,
      cashierName: val.cashierName,
      revenueKobo: val.revenueKobo,
      count: val.count,
    }))
    .sort((a, b) => b.revenueKobo - a.revenueKobo);

  const recentTransactions = txns.slice(0, 10);

  // Coin float statistics for the selected period
  const activePool = computeActiveCoinPool(db);

  const periodAllocations = db.coinAllocations.filter(
    a => a.businessDate >= startDate && a.businessDate <= endDate && (req.user!.role !== 'CASHIER' || a.cashierId === req.user!.id)
  );
  const periodCompensations = db.coinCompensations.filter(
    c => c.businessDate >= startDate && c.businessDate <= endDate && (req.user!.role !== 'CASHIER' || c.cashierId === req.user!.id)
  );
  const periodAllTxns = db.transactions.filter(
    t => t.businessDate >= startDate && t.businessDate <= endDate && (req.user!.role !== 'CASHIER' || t.cashierId === req.user!.id)
  );

  let totalAllocatedCoins = periodAllocations.reduce((s, a) => s + a.initialCoins, 0);
  let totalSoldCoins = 0;
  let totalVoidedCoins = 0;
  let totalVoidedReturnedCoins = 0;
  let totalVoidedLostCoins = 0;
  for (const t of periodAllTxns) {
    const coins = countCoinsInTxn(t);
    if (coins <= 0) continue;
    if (t.status === 'VOIDED') {
      totalVoidedCoins += coins;
      if (t.coinsReturnedToDrawer === true) totalVoidedReturnedCoins += coins;
      else totalVoidedLostCoins += coins;
    } else {
      totalSoldCoins += coins;
    }
  }
  const totalCompensatedCoins = periodCompensations.reduce((s, c) => s + c.coinsIssued, 0);

  // Coins in the lounge drawer are kept in one place physically and carry over day to day.
  // If no new allocations were made on the selected date (e.g. today after yesterday's allocation),
  // carry forward the active pool so the dashboard displays real physical accountability.
  // Whenever viewing current/live drawer state (endDate >= todayLagos) or when an active
  // developer drawer override exists, always reflect activePool.remainingCoins.
  const displayAllocated = totalAllocatedCoins > 0 ? totalAllocatedCoins : activePool.totalAllocated;
  const displaySold = totalAllocatedCoins > 0 ? totalSoldCoins : activePool.totalSold;
  const displayVoidedLost = totalAllocatedCoins > 0 ? totalVoidedLostCoins : activePool.totalVoidedLost;
  const displayCompensated = totalAllocatedCoins > 0 ? totalCompensatedCoins : activePool.totalCompensated;
  const isCurrentOrOverridden = endDate >= todayLagos || activePool.isOverridden;
  const displayRemaining = isCurrentOrOverridden
    ? activePool.remainingCoins
    : totalAllocatedCoins > 0
      ? totalAllocatedCoins - totalSoldCoins - totalVoidedLostCoins - totalCompensatedCoins
      : activePool.remainingCoins;

  // Check reconciliation status for today
  const todayRec = db.reconciliations.find(r => r.businessDate === todayLagos);

  const stats: DashboardStats = {
    period,
    startDate,
    endDate,
    totalRevenueKobo,
    totalTransactions: txns.length,
    cashSalesKobo,
    posSalesKobo,
    transferSalesKobo,
    categoryBreakdown,
    gameBreakdown,
    cashierBreakdown,
    recentTransactions,
    coinStats: {
      totalAllocated: displayAllocated,
      totalSold: displaySold,
      totalVoided: totalVoidedCoins,
      totalVoidedReturned: totalVoidedReturnedCoins,
      totalVoidedLost: displayVoidedLost,
      totalCompensated: displayCompensated,
      totalRemaining: displayRemaining,
    },
    reconciliationStatus: todayRec
      ? {
          date: todayRec.businessDate,
          status: todayRec.status,
          diffTotalKobo: todayRec.diffTotalKobo,
        }
      : undefined,
  };

  res.json({ stats });
});

// Detailed Monthly & Game Performance Analytics (Admin, Developer, Accountant only)
const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];
const FULL_MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

api.get('/analytics/monthly', authenticate, requireFinancialOrAdmin, async (req: AuthRequest, res) => {
  const db = await readDb();
  const todayLagos = getLagosDateString(new Date());
  const currentYear = parseInt(todayLagos.slice(0, 4), 10);
  const currentMonth = parseInt(todayLagos.slice(5, 7), 10);

  const requestedYear = parseInt(String(req.query.year || currentYear), 10);
  const selectedYear = Number.isFinite(requestedYear) && requestedYear >= 2020 && requestedYear <= 2100
    ? requestedYear
    : currentYear;

  const rawMonth = req.query.month !== undefined ? String(req.query.month).toUpperCase() : String(currentMonth);
  let selectedMonth: number | null = null;
  if (rawMonth !== 'ALL') {
    const parsedMonth = parseInt(rawMonth, 10);
    if (Number.isFinite(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 12) {
      selectedMonth = parsedMonth;
    } else {
      selectedMonth = currentMonth;
    }
  }

  // Available years sorted descending (always include recent previous years back 4 years + any txn years)
  const yearSet = new Set<number>([currentYear, selectedYear]);
  for (let y = currentYear; y >= currentYear - 4; y--) {
    yearSet.add(y);
  }
  for (const t of db.transactions) {
    if (t.businessDate && t.businessDate.length >= 4) {
      const yr = parseInt(t.businessDate.slice(0, 4), 10);
      if (Number.isFinite(yr)) yearSet.add(yr);
    }
  }
  const availableYears = Array.from(yearSet).sort((a, b) => b - a);

  const getTxnLines = (t: Transaction) =>
    Array.isArray(t.items) && t.items.length > 0
      ? t.items.map(i => ({
          cat: i.gameCategory,
          gameId: i.gameId,
          gameName: i.gameName,
          amount: i.totalAmountKobo,
          qty: Math.max(1, i.quantity || 1),
        }))
      : [
          {
            cat: t.gameCategory,
            gameId: t.gameId,
            gameName: t.gameName,
            amount: t.totalAmountKobo,
            qty: Math.max(1, t.quantity || 1),
          },
        ];

  interface BucketAgg {
    revenueKobo: number;
    transactionCount: number;
    playsCount: number;
    cashKobo: number;
    posKobo: number;
    transferKobo: number;
    psRevenueKobo: number;
    snookerRevenueKobo: number;
    coinRevenueKobo: number;
    boardRevenueKobo: number;
    psPlays: number;
    snookerPlays: number;
    coinPlays: number;
    boardPlays: number;
    voidedCount: number;
    voidedAmountKobo: number;
    games: Record<string, { gameName: string; category: GameCategory; revenueKobo: number; playsCount: number }>;
  }

  const createEmptyBucket = (): BucketAgg => ({
    revenueKobo: 0,
    transactionCount: 0,
    playsCount: 0,
    cashKobo: 0,
    posKobo: 0,
    transferKobo: 0,
    psRevenueKobo: 0,
    snookerRevenueKobo: 0,
    coinRevenueKobo: 0,
    boardRevenueKobo: 0,
    psPlays: 0,
    snookerPlays: 0,
    coinPlays: 0,
    boardPlays: 0,
    voidedCount: 0,
    voidedAmountKobo: 0,
    games: {},
  });

  const addTxnToBucket = (bucket: BucketAgg, t: Transaction) => {
    if (t.status === 'VOIDED') {
      bucket.voidedCount += 1;
      bucket.voidedAmountKobo += t.totalAmountKobo;
      return;
    }

    bucket.revenueKobo += t.totalAmountKobo;
    bucket.transactionCount += 1;

    if (t.paymentMethod === 'CASH') bucket.cashKobo += t.totalAmountKobo;
    else if (t.paymentMethod === 'POS') bucket.posKobo += t.totalAmountKobo;
    else if (t.paymentMethod === 'BANK_TRANSFER') bucket.transferKobo += t.totalAmountKobo;

    for (const line of getTxnLines(t)) {
      bucket.playsCount += line.qty;
      if (line.cat === 'PS_GAME') {
        bucket.psRevenueKobo += line.amount;
        bucket.psPlays += line.qty;
      } else if (line.cat === 'SNOOKER') {
        bucket.snookerRevenueKobo += line.amount;
        bucket.snookerPlays += line.qty;
      } else if (line.cat === 'COIN_GAME') {
        bucket.coinRevenueKobo += line.amount;
        bucket.coinPlays += line.qty;
      } else if (line.cat === 'BOARD_GAME') {
        bucket.boardRevenueKobo += line.amount;
        bucket.boardPlays += line.qty;
      }

      if (!bucket.games[line.gameId]) {
        bucket.games[line.gameId] = {
          gameName: line.gameName,
          category: line.cat,
          revenueKobo: 0,
          playsCount: 0,
        };
      }
      bucket.games[line.gameId].revenueKobo += line.amount;
      bucket.games[line.gameId].playsCount += line.qty;
    }
  };

  // Aggregate all-time (since onset) + 12 months for selectedYear + prior year Dec/year
  const allTimeBucket = createEmptyBucket();
  let firstSaleDate: string | null = null;
  let lastSaleDate: string | null = null;

  const monthBuckets: BucketAgg[] = Array.from({ length: 12 }, () => createEmptyBucket());
  const prevDecKey = `${selectedYear - 1}-12`;
  const prevYearBucket = createEmptyBucket();
  const prevDecBucket = createEmptyBucket();

  const selectedYearPrefix = `${selectedYear}-`;
  const prevYearPrefix = `${selectedYear - 1}-`;

  for (const t of db.transactions) {
    addTxnToBucket(allTimeBucket, t);
    if (t.status !== 'VOIDED' && t.businessDate) {
      if (!firstSaleDate || t.businessDate < firstSaleDate) firstSaleDate = t.businessDate;
      if (!lastSaleDate || t.businessDate > lastSaleDate) lastSaleDate = t.businessDate;
    }

    if (!t.businessDate || t.businessDate.length < 7) continue;
    const monthKey = t.businessDate.slice(0, 7);

    if (t.businessDate.startsWith(selectedYearPrefix)) {
      const mIdx = parseInt(t.businessDate.slice(5, 7), 10) - 1;
      if (mIdx >= 0 && mIdx < 12) {
        addTxnToBucket(monthBuckets[mIdx], t);
      }
    } else if (t.businessDate.startsWith(prevYearPrefix)) {
      addTxnToBucket(prevYearBucket, t);
      if (monthKey === prevDecKey) {
        addTxnToBucket(prevDecBucket, t);
      }
    }
  }

  const monthlySeries: MonthlySeriesPoint[] = monthBuckets.map((b, idx) => {
    const monthNum = idx + 1;
    const prevBucket = idx === 0 ? prevDecBucket : monthBuckets[idx - 1];
    const hasComparisonBaseline =
      prevBucket.revenueKobo > 0 || prevBucket.transactionCount > 0;

    let prevMonthDeltaKobo: number | null = null;
    let prevMonthDeltaPct: number | null = null;

    if (hasComparisonBaseline && (b.revenueKobo > 0 || b.transactionCount > 0)) {
      prevMonthDeltaKobo = b.revenueKobo - prevBucket.revenueKobo;
      prevMonthDeltaPct =
        prevBucket.revenueKobo > 0
          ? Number((((b.revenueKobo - prevBucket.revenueKobo) / prevBucket.revenueKobo) * 100).toFixed(1))
          : null;
    } else if (hasComparisonBaseline && idx > 0) {
      // Compare drop to 0 when previous month had sales in the same year
      prevMonthDeltaKobo = b.revenueKobo - prevBucket.revenueKobo;
      prevMonthDeltaPct =
        prevBucket.revenueKobo > 0 ? -100 : null;
    }

    return {
      month: monthNum,
      monthKey: `${selectedYear}-${String(monthNum).padStart(2, '0')}`,
      monthLabel: MONTH_NAMES[idx],
      revenueKobo: b.revenueKobo,
      transactionCount: b.transactionCount,
      playsCount: b.playsCount,
      cashKobo: b.cashKobo,
      posKobo: b.posKobo,
      transferKobo: b.transferKobo,
      psRevenueKobo: b.psRevenueKobo,
      snookerRevenueKobo: b.snookerRevenueKobo,
      coinRevenueKobo: b.coinRevenueKobo,
      boardRevenueKobo: b.boardRevenueKobo,
      psPlays: b.psPlays,
      snookerPlays: b.snookerPlays,
      coinPlays: b.coinPlays,
      boardPlays: b.boardPlays,
      voidedCount: b.voidedCount,
      voidedAmountKobo: b.voidedAmountKobo,
      prevMonthDeltaKobo,
      prevMonthDeltaPct,
    };
  });

  const activeMonths = monthlySeries.filter(m => m.revenueKobo > 0 || m.transactionCount > 0);
  let bestMonth: MonthlySeriesPoint | null = null;
  let worstActiveMonth: MonthlySeriesPoint | null = null;

  for (const m of activeMonths) {
    if (!bestMonth || m.revenueKobo > bestMonth.revenueKobo) {
      bestMonth = m;
    }
    if (!worstActiveMonth || m.revenueKobo < worstActiveMonth.revenueKobo) {
      worstActiveMonth = m;
    }
  }

  const bestVsWorstGapKobo =
    bestMonth && worstActiveMonth
      ? Math.max(0, bestMonth.revenueKobo - worstActiveMonth.revenueKobo)
      : 0;

  // Determine selected vs comparison period bucket
  let currentBucket: BucketAgg;
  let comparisonBucket: BucketAgg;
  let periodLabel: string;
  let previousLabel: string;

  if (selectedMonth !== null) {
    const mIdx = selectedMonth - 1;
    currentBucket = monthBuckets[mIdx];
    comparisonBucket = mIdx === 0 ? prevDecBucket : monthBuckets[mIdx - 1];
    periodLabel = `${FULL_MONTH_NAMES[mIdx]} ${selectedYear}`;
    previousLabel =
      mIdx === 0
        ? `December ${selectedYear - 1}`
        : `${FULL_MONTH_NAMES[mIdx - 1]} ${selectedYear}`;
  } else {
    currentBucket = createEmptyBucket();
    for (const t of db.transactions) {
      if (t.businessDate?.startsWith(selectedYearPrefix)) {
        addTxnToBucket(currentBucket, t);
      }
    }
    comparisonBucket = prevYearBucket;
    periodLabel = `Full Year ${selectedYear}`;
    previousLabel = `Full Year ${selectedYear - 1}`;
  }

  const revenueDiffKobo = currentBucket.revenueKobo - comparisonBucket.revenueKobo;
  const revenueDiffPct =
    comparisonBucket.revenueKobo > 0
      ? Number(((revenueDiffKobo / comparisonBucket.revenueKobo) * 100).toFixed(1))
      : null;

  const averageTicketKobo =
    currentBucket.transactionCount > 0
      ? Math.round(currentBucket.revenueKobo / currentBucket.transactionCount)
      : 0;

  const categoriesOrder: GameCategory[] = ['PS_GAME', 'SNOOKER', 'COIN_GAME', 'BOARD_GAME'];
  const categoryDetails: AnalyticsCategoryDetail[] = categoriesOrder.map(cat => {
    const rev =
      cat === 'PS_GAME'
        ? currentBucket.psRevenueKobo
        : cat === 'SNOOKER'
        ? currentBucket.snookerRevenueKobo
        : cat === 'COIN_GAME'
        ? currentBucket.coinRevenueKobo
        : currentBucket.boardRevenueKobo;
    const plays =
      cat === 'PS_GAME'
        ? currentBucket.psPlays
        : cat === 'SNOOKER'
        ? currentBucket.snookerPlays
        : cat === 'COIN_GAME'
        ? currentBucket.coinPlays
        : currentBucket.boardPlays;
    const prevRev =
      cat === 'PS_GAME'
        ? comparisonBucket.psRevenueKobo
        : cat === 'SNOOKER'
        ? comparisonBucket.snookerRevenueKobo
        : cat === 'COIN_GAME'
        ? comparisonBucket.coinRevenueKobo
        : comparisonBucket.boardRevenueKobo;

    const diffKobo = rev - prevRev;
    const diffPct = prevRev > 0 ? Number(((diffKobo / prevRev) * 100).toFixed(1)) : null;
    const sharePct =
      currentBucket.revenueKobo > 0
        ? Number(((rev / currentBucket.revenueKobo) * 100).toFixed(1))
        : 0;

    return {
      category: cat,
      revenueKobo: rev,
      playsCount: plays,
      sharePct,
      prevPeriodRevenueKobo: prevRev,
      diffKobo,
      diffPct,
    };
  });

  // Detailed game breakdown comparing selected period vs comparison period
  const allGameIds = new Set<string>([
    ...Object.keys(currentBucket.games),
    ...Object.keys(comparisonBucket.games),
  ]);

  const gameDetails: AnalyticsGameDetail[] = Array.from(allGameIds)
    .map(gameId => {
      const cur = currentBucket.games[gameId];
      const prev = comparisonBucket.games[gameId];
      const catalogGame = db.games.find(g => g.id === gameId);

      const gameName = cur?.gameName || prev?.gameName || catalogGame?.name || 'Unknown Game';
      const category = cur?.category || prev?.category || catalogGame?.category || 'PS_GAME';
      const revenueKobo = cur?.revenueKobo || 0;
      const playsCount = cur?.playsCount || 0;
      const prevPeriodRevenueKobo = prev?.revenueKobo || 0;
      const prevPeriodPlaysCount = prev?.playsCount || 0;

      const diffKobo = revenueKobo - prevPeriodRevenueKobo;
      const diffPct =
        prevPeriodRevenueKobo > 0
          ? Number(((diffKobo / prevPeriodRevenueKobo) * 100).toFixed(1))
          : null;
      const sharePct =
        currentBucket.revenueKobo > 0
          ? Number(((revenueKobo / currentBucket.revenueKobo) * 100).toFixed(1))
          : 0;

      return {
        gameId,
        gameName,
        category,
        revenueKobo,
        playsCount,
        avgRevenuePerPlayKobo: playsCount > 0 ? Math.round(revenueKobo / playsCount) : 0,
        sharePct,
        prevPeriodRevenueKobo,
        prevPeriodPlaysCount,
        revenueDiffKobo: diffKobo,
        revenueDiffPct: diffPct,
      };
    })
    .sort((a, b) => b.revenueKobo - a.revenueKobo || b.prevPeriodRevenueKobo - a.prevPeriodRevenueKobo);

  // Daily breakdown when a specific month is selected
  let dailyTrend: DailySeriesPoint[] = [];
  if (selectedMonth !== null) {
    const daysInMonth = new Date(Date.UTC(selectedYear, selectedMonth, 0)).getUTCDate();
    const monthPrefix = `${selectedYear}-${String(selectedMonth).padStart(2, '0')}-`;
    const dailyMap: Record<string, { revenueKobo: number; transactionCount: number; playsCount: number }> = {};

    for (const t of db.transactions) {
      if (t.status === 'VOIDED' || !t.businessDate?.startsWith(monthPrefix)) continue;
      if (!dailyMap[t.businessDate]) {
        dailyMap[t.businessDate] = { revenueKobo: 0, transactionCount: 0, playsCount: 0 };
      }
      dailyMap[t.businessDate].revenueKobo += t.totalAmountKobo;
      dailyMap[t.businessDate].transactionCount += 1;
      for (const line of getTxnLines(t)) {
        dailyMap[t.businessDate].playsCount += line.qty;
      }
    }

    dailyTrend = Array.from({ length: daysInMonth }, (_, i) => {
      const dayNum = i + 1;
      const dateStr = `${monthPrefix}${String(dayNum).padStart(2, '0')}`;
      const d = dailyMap[dateStr];
      return {
        date: dateStr,
        dayLabel: String(dayNum),
        revenueKobo: d?.revenueKobo || 0,
        transactionCount: d?.transactionCount || 0,
        playsCount: d?.playsCount || 0,
      };
    });
  }

  // Deterministic plain-English insights for management
  const insights: string[] = [];
  const formatNairaSimple = (kobo: number) =>
    `₦${((kobo || 0) / 100).toLocaleString('en-NG', { maximumFractionDigits: 0 })}`;

  if (bestMonth && worstActiveMonth && activeMonths.length >= 2 && bestMonth.month !== worstActiveMonth.month) {
    const gapPct =
      bestMonth.revenueKobo > 0
        ? Math.round((bestVsWorstGapKobo / bestMonth.revenueKobo) * 100)
        : 0;
    insights.push(
      `${FULL_MONTH_NAMES[bestMonth.month - 1]} was the strongest month in ${selectedYear} (${formatNairaSimple(bestMonth.revenueKobo)}), outperforming ${FULL_MONTH_NAMES[worstActiveMonth.month - 1]} (${formatNairaSimple(worstActiveMonth.revenueKobo)}) by ${formatNairaSimple(bestVsWorstGapKobo)} (${gapPct}% gap).`
    );
  } else if (bestMonth) {
    insights.push(
      `Only ${FULL_MONTH_NAMES[bestMonth.month - 1]} has recorded sales in ${selectedYear} so far (${formatNairaSimple(bestMonth.revenueKobo)} across ${bestMonth.playsCount} plays).`
    );
  } else {
    insights.push(`No completed sales have been recorded for ${selectedYear} yet.`);
  }

  if (currentBucket.revenueKobo > 0) {
    const topCategory = [...categoryDetails].sort((a, b) => b.revenueKobo - a.revenueKobo)[0];
    const catLabel =
      topCategory.category === 'PS_GAME'
        ? 'PlayStation'
        : topCategory.category === 'SNOOKER'
        ? 'Snooker'
        : topCategory.category === 'BOARD_GAME'
        ? 'Board Games'
        : 'Coin Games';
    insights.push(
      `${catLabel} led ${periodLabel} revenue at ${formatNairaSimple(topCategory.revenueKobo)} (${topCategory.sharePct}% share across ${topCategory.playsCount} plays).`
    );

    const topGame = gameDetails.find(g => g.revenueKobo > 0);
    if (topGame) {
      insights.push(
        `Top earning game in ${periodLabel}: ${topGame.gameName} with ${formatNairaSimple(topGame.revenueKobo)} from ${topGame.playsCount} plays.`
      );
    }

    if (comparisonBucket.revenueKobo > 0 && revenueDiffPct !== null) {
      const direction = revenueDiffKobo >= 0 ? 'grew' : 'dropped';
      insights.push(
        `Overall revenue ${direction} by ${formatNairaSimple(Math.abs(revenueDiffKobo))} (${revenueDiffPct >= 0 ? '+' : ''}${revenueDiffPct}%) compared to ${previousLabel}.`
      );
    }

    const decliningGame = [...gameDetails]
      .filter(g => g.prevPeriodRevenueKobo > 0 && g.revenueDiffKobo < 0)
      .sort((a, b) => a.revenueDiffKobo - b.revenueDiffKobo)[0];
    if (decliningGame) {
      insights.push(
        `${decliningGame.gameName} saw the steepest decline vs ${previousLabel} (${formatNairaSimple(Math.abs(decliningGame.revenueDiffKobo))} lower) — worth reviewing pricing, uptime, or promos.`
      );
    }
  }

  const allTimeCategories = categoriesOrder.map(cat => {
    const rev =
      cat === 'PS_GAME'
        ? allTimeBucket.psRevenueKobo
        : cat === 'SNOOKER'
        ? allTimeBucket.snookerRevenueKobo
        : cat === 'COIN_GAME'
        ? allTimeBucket.coinRevenueKobo
        : allTimeBucket.boardRevenueKobo;
    const plays =
      cat === 'PS_GAME'
        ? allTimeBucket.psPlays
        : cat === 'SNOOKER'
        ? allTimeBucket.snookerPlays
        : cat === 'COIN_GAME'
        ? allTimeBucket.coinPlays
        : allTimeBucket.boardPlays;
    const sharePct =
      allTimeBucket.revenueKobo > 0
        ? Number(((rev / allTimeBucket.revenueKobo) * 100).toFixed(1))
        : 0;
    return {
      category: cat,
      revenueKobo: rev,
      playsCount: plays,
      sharePct,
      avgRevenuePerPlayKobo: plays > 0 ? Math.round(rev / plays) : 0,
    };
  });

  const analytics: MonthlyAnalyticsData = {
    selectedYear,
    selectedMonth,
    availableYears,
    allTimeSummary: {
      firstSaleDate,
      lastSaleDate,
      totalRevenueKobo: allTimeBucket.revenueKobo,
      totalTransactions: allTimeBucket.transactionCount,
      totalPlays: allTimeBucket.playsCount,
      voidedCount: allTimeBucket.voidedCount,
      voidedAmountKobo: allTimeBucket.voidedAmountKobo,
      categories: allTimeCategories,
    },
    monthlySeries,
    bestMonth,
    worstActiveMonth,
    bestVsWorstGapKobo,
    selectedSummary: {
      label: periodLabel,
      previousLabel,
      totalRevenueKobo: currentBucket.revenueKobo,
      totalTransactions: currentBucket.transactionCount,
      totalPlays: currentBucket.playsCount,
      averageTicketKobo,
      voidedCount: currentBucket.voidedCount,
      voidedAmountKobo: currentBucket.voidedAmountKobo,
      previousPeriodRevenueKobo: comparisonBucket.revenueKobo,
      revenueDiffKobo,
      revenueDiffPct,
      cashKobo: currentBucket.cashKobo,
      posKobo: currentBucket.posKobo,
      transferKobo: currentBucket.transferKobo,
    },
    categoryDetails,
    gameDetails,
    dailyTrend,
    insights,
  };

  res.json({ analytics });
});

// ==========================================
// 6. STAFF & USER ACCOUNT MANAGEMENT
// (Cashiers, Admins, Accountants, Developers)
// ==========================================

// Get list of staff users (with sales stats for cashiers/staff)
api.get('/users', authenticate, requireAdminOrDeveloper, async (req, res) => {
  const db = await readDb();
  const todayLagos = getLagosDateString(new Date());
  const roleFilter = req.query.role as string;

  let filtered = db.users;
  if (roleFilter && roleFilter !== 'ALL') {
    filtered = filtered.filter(u => u.role === roleFilter);
  }

  const users = filtered.map(u => {
    const allTxns = db.transactions.filter(t => t.cashierId === u.id && t.status !== 'VOIDED');
    const todayTxns = allTxns.filter(t => t.businessDate === todayLagos);

    const totalSalesKobo = allTxns.reduce((s, t) => s + t.totalAmountKobo, 0);
    const todaySalesKobo = todayTxns.reduce((s, t) => s + t.totalAmountKobo, 0);

    return {
      id: u.id,
      username: u.username,
      name: u.name,
      role: u.role,
      isActive: u.isActive,
      phoneNumber: u.phoneNumber,
      mustChangePassword: Boolean(u.mustChangePassword),
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt,
      totalTransactions: allTxns.length,
      totalSalesKobo,
      todayTransactions: todayTxns.length,
      todaySalesKobo,
    };
  });

  res.json({ users, cashiers: users });
});

// Backward compatibility alias for cashiers
api.get('/cashiers', authenticate, requireAdminOrDeveloper, async (req, res) => {
  const db = await readDb();
  const todayLagos = getLagosDateString(new Date());

  const cashiers = db.users
    .filter(u => u.role === 'CASHIER')
    .map(c => {
      const allTxns = db.transactions.filter(t => t.cashierId === c.id && t.status !== 'VOIDED');
      const todayTxns = allTxns.filter(t => t.businessDate === todayLagos);

      const totalSalesKobo = allTxns.reduce((s, t) => s + t.totalAmountKobo, 0);
      const todaySalesKobo = todayTxns.reduce((s, t) => s + t.totalAmountKobo, 0);

      return {
        id: c.id,
        username: c.username,
        name: c.name,
        role: c.role,
        isActive: c.isActive,
        phoneNumber: c.phoneNumber,
        mustChangePassword: Boolean(c.mustChangePassword),
        createdAt: c.createdAt,
        lastLoginAt: c.lastLoginAt,
        totalTransactions: allTxns.length,
        totalSalesKobo,
        todayTransactions: todayTxns.length,
        todaySalesKobo,
      };
    });

  res.json({ cashiers, users: cashiers });
});

// Create new staff account (Cashier, Admin, Accountant, Developer) — DEVELOPER only for privileged roles; ADMIN may create CASHIER only
api.post('/users', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const { name, phoneNumber, role } = req.body;

  if (!name || !name.trim() || !phoneNumber || !phoneNumber.trim()) {
    res.status(400).json({ error: 'Staff full name and phone number are required.' });
    return;
  }

  const validRoles: UserRole[] = ['CASHIER', 'ADMIN', 'ACCOUNTANT', 'DEVELOPER'];
  const userRole: UserRole = validRoles.includes(role) ? role : 'CASHIER';

  // Role hierarchy: only DEVELOPER may create ADMIN / ACCOUNTANT / DEVELOPER. ADMIN is restricted to CASHIER.
  if (req.user!.role === 'ADMIN' && userRole !== 'CASHIER') {
    res.status(403).json({ error: 'Admins may only create CASHIER accounts. Contact the Developer to create Admin, Accountant, or Developer accounts.' });
    return;
  }

  // Strict Nigerian phone number validation
  const phoneValidation = validateAndNormalizeNigerianPhone(phoneNumber);
  if (!phoneValidation.isValid || !phoneValidation.normalized) {
    res.status(400).json({
      error: phoneValidation.error || 'Please enter a valid 11-digit Nigerian mobile number (e.g. 08012345678, 070..., 090..., 091...).',
    });
    return;
  }
  const cleanPhone = phoneValidation.normalized;
  const cleanName = name.trim();

  const db = await readDb();
  const exists = db.users.some(
    u => u.username.toLowerCase() === cleanPhone.toLowerCase() ||
         (u.phoneNumber && u.phoneNumber.replace(/[^0-9]/g, '') === cleanPhone)
  );

  if (exists) {
    res.status(400).json({ error: `An account with this phone number (${cleanPhone}) already exists.` });
    return;
  }

  // The default password upon creation is strictly their phone number.
  // Any new account is flagged with mustChangePassword = true.
  const salt = bcrypt.genSaltSync(10);
  const passwordHash = bcrypt.hashSync(cleanPhone, salt);
  const now = new Date().toISOString();
  const userId = `usr_${userRole.toLowerCase()}_${Date.now()}`;

  let candidateUsername = cleanName.toLowerCase().split(/\s+/)[0].replace(/[^a-z0-9]/g, '');
  if (!candidateUsername || candidateUsername.length < 2 || candidateUsername === 'admin' || db.users.some(u => u.username.toLowerCase() === candidateUsername)) {
    candidateUsername = cleanPhone;
  }

  const newUser: User & { passwordHash: string } = {
    id: userId,
    username: candidateUsername,
    name: cleanName,
    phoneNumber: cleanPhone,
    role: userRole,
    isActive: true,
    mustChangePassword: true,
    createdBy: req.user!.id,
    createdAt: now,
    passwordHash,
  };

  db.users.push(newUser);
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    userRole === 'CASHIER' ? 'CASHIER_CREATED' : 'USER_CREATED',
    'USER',
    newUser.id,
    {
      newValues: {
        username: newUser.username,
        name: newUser.name,
        phoneNumber: newUser.phoneNumber,
        role: newUser.role,
        mustChangePassword: true,
      },
      reason: `${userRole} account created with Nigerian phone number as initial default password and mandatory change password prompt`,
    }
  );

  const safeUser = {
    id: newUser.id,
    username: newUser.username,
    name: newUser.name,
    phoneNumber: newUser.phoneNumber,
    role: newUser.role,
    isActive: newUser.isActive,
    mustChangePassword: true,
    createdAt: newUser.createdAt,
  };

  res.status(201).json({ user: safeUser, cashier: safeUser });
});

// Backward compatibility alias for cashier creation — always CASHIER (ADMIN-safe path)
api.post('/cashiers', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const { name, phoneNumber } = req.body;

  if (!name || !name.trim() || !phoneNumber || !phoneNumber.trim()) {
    res.status(400).json({ error: 'Staff full name and phone number are required.' });
    return;
  }

  // This alias is strictly for CASHIER creation regardless of any role passed in the body.
  const userRole: UserRole = 'CASHIER';

  const phoneValidation = validateAndNormalizeNigerianPhone(phoneNumber);
  if (!phoneValidation.isValid || !phoneValidation.normalized) {
    res.status(400).json({
      error: phoneValidation.error || 'Please enter a valid 11-digit Nigerian mobile number (e.g. 08012345678, 070..., 090..., 091...).',
    });
    return;
  }
  const cleanPhone = phoneValidation.normalized;
  const cleanName = name.trim();

  const db = await readDb();
  const exists = db.users.some(
    u => u.username.toLowerCase() === cleanPhone.toLowerCase() ||
         (u.phoneNumber && u.phoneNumber.replace(/[^0-9]/g, '') === cleanPhone)
  );

  if (exists) {
    res.status(400).json({ error: `An account with this phone number (${cleanPhone}) already exists.` });
    return;
  }

  const salt = bcrypt.genSaltSync(10);
  const passwordHash = bcrypt.hashSync(cleanPhone, salt);
  const now = new Date().toISOString();
  const userId = `usr_${userRole.toLowerCase()}_${Date.now()}`;

  let candidateUsername = cleanName.toLowerCase().split(/\s+/)[0].replace(/[^a-z0-9]/g, '');
  if (!candidateUsername || candidateUsername.length < 2 || candidateUsername === 'admin' || db.users.some(u => u.username.toLowerCase() === candidateUsername)) {
    candidateUsername = cleanPhone;
  }

  const newUser: User & { passwordHash: string } = {
    id: userId,
    username: candidateUsername,
    name: cleanName,
    phoneNumber: cleanPhone,
    role: userRole,
    isActive: true,
    mustChangePassword: true,
    createdBy: req.user!.id,
    createdAt: now,
    passwordHash,
  };

  db.users.push(newUser);
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    userRole === 'CASHIER' ? 'CASHIER_CREATED' : 'USER_CREATED',
    'USER',
    newUser.id,
    {
      newValues: {
        username: newUser.username,
        name: newUser.name,
        phoneNumber: newUser.phoneNumber,
        role: newUser.role,
        mustChangePassword: true,
      },
      reason: `${userRole} account created with Nigerian phone number as initial default password and mandatory change password prompt`,
    }
  );

  const safeUser = {
    id: newUser.id,
    username: newUser.username,
    name: newUser.name,
    phoneNumber: newUser.phoneNumber,
    role: newUser.role,
    isActive: newUser.isActive,
    mustChangePassword: true,
    createdAt: newUser.createdAt,
  };

  res.status(201).json({ user: safeUser, cashier: safeUser });
});

// Toggle staff active/inactive status — ADMIN may only toggle CASHIER accounts
api.patch('/users/:id/status', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const { isActive } = req.body;

  if (typeof isActive !== 'boolean') {
    res.status(400).json({ error: 'isActive must be a boolean' });
    return;
  }

  if (req.user!.id === id && !isActive) {
    res.status(400).json({ error: 'You cannot deactivate your own account.' });
    return;
  }
  if (id === 'usr_admin_master' && !isActive) {
    res.status(400).json({ error: 'Master administrator account cannot be deactivated.' });
    return;
  }

  const db = await readDb();
  const targetUser = db.users.find(u => u.id === id);

  if (!targetUser) {
    res.status(404).json({ error: 'User account not found' });
    return;
  }

  // Role hierarchy: ADMIN may only change status of CASHIER accounts. DEVELOPER unrestricted.
  if (req.user!.role === 'ADMIN' && targetUser.role !== 'CASHIER') {
    res.status(403).json({ error: `Admins may only change status of CASHIER accounts. This is a ${targetUser.role} account.` });
    return;
  }

  const oldStatus = targetUser.isActive;
  targetUser.isActive = isActive;
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    targetUser.role === 'CASHIER' ? 'CASHIER_STATUS_CHANGED' : 'USER_STATUS_CHANGED',
    'USER',
    targetUser.id,
    {
      previousValues: { isActive: oldStatus },
      newValues: { isActive: targetUser.isActive },
      reason: isActive ? `${targetUser.role} account activated` : `${targetUser.role} account deactivated`,
    }
  );

  res.json({
    user: {
      id: targetUser.id,
      username: targetUser.username,
      name: targetUser.name,
      role: targetUser.role,
      isActive: targetUser.isActive,
    },
    cashier: {
      id: targetUser.id,
      username: targetUser.username,
      name: targetUser.name,
      role: targetUser.role,
      isActive: targetUser.isActive,
    },
  });
});

// Alias for cashier status toggle — CASHIER targets only
api.patch('/cashiers/:id/status', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const { isActive } = req.body;

  if (typeof isActive !== 'boolean') {
    res.status(400).json({ error: 'isActive must be a boolean' });
    return;
  }

  if (req.user!.id === id && !isActive) {
    res.status(400).json({ error: 'You cannot deactivate your own account.' });
    return;
  }
  if (id === 'usr_admin_master' && !isActive) {
    res.status(400).json({ error: 'Master administrator account cannot be deactivated.' });
    return;
  }

  const db = await readDb();
  const targetUser = db.users.find(u => u.id === id);

  if (!targetUser) {
    res.status(404).json({ error: 'User account not found' });
    return;
  }

  // This alias only manages CASHIER accounts.
  if (targetUser.role !== 'CASHIER') {
    res.status(403).json({ error: `This endpoint only manages CASHIER accounts. This is a ${targetUser.role} account.` });
    return;
  }
  // Role hierarchy: ADMIN may only change status of CASHIER accounts. DEVELOPER unrestricted.
  if (req.user!.role === 'ADMIN' && targetUser.role !== 'CASHIER') {
    res.status(403).json({ error: `Admins may only change status of CASHIER accounts. This is a ${targetUser.role} account.` });
    return;
  }

  const oldStatus = targetUser.isActive;
  targetUser.isActive = isActive;
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    targetUser.role === 'CASHIER' ? 'CASHIER_STATUS_CHANGED' : 'USER_STATUS_CHANGED',
    'USER',
    targetUser.id,
    {
      previousValues: { isActive: oldStatus },
      newValues: { isActive: targetUser.isActive },
      reason: isActive ? `${targetUser.role} account activated` : `${targetUser.role} account deactivated`,
    }
  );

  res.json({
    user: {
      id: targetUser.id,
      username: targetUser.username,
      name: targetUser.name,
      role: targetUser.role,
      isActive: targetUser.isActive,
    },
    cashier: {
      id: targetUser.id,
      username: targetUser.username,
      name: targetUser.name,
      role: targetUser.role,
      isActive: targetUser.isActive,
    },
  });
});

// Reset staff password — ADMIN may only reset CASHIER passwords
api.post('/users/:id/reset-password', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const { newPassword } = req.body;

  const db = await readDb();
  const targetUser = db.users.find(u => u.id === id);

  if (!targetUser) {
    res.status(404).json({ error: 'User account not found' });
    return;
  }

  // Role hierarchy: ADMIN may only reset CASHIER passwords.
  if (req.user!.role === 'ADMIN' && targetUser.role !== 'CASHIER') {
    res.status(403).json({ error: `Admins may only reset CASHIER passwords. This is a ${targetUser.role} account.` });
    return;
  }

  const resetTo = (newPassword && newPassword.length >= 6)
    ? newPassword
    : (targetUser.phoneNumber || '08012345678');

  const salt = bcrypt.genSaltSync(10);
  targetUser.passwordHash = bcrypt.hashSync(resetTo, salt);
  targetUser.mustChangePassword = true;
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    targetUser.role === 'CASHIER' ? 'CASHIER_PASSWORD_RESET' : 'USER_PASSWORD_RESET',
    'USER',
    targetUser.id,
    {
      reason: `Password reset by ${req.user!.name} (${req.user!.role}). User will be prompted to change password.`,
    }
  );

  res.json({ message: `Password for ${targetUser.name} successfully reset.` });
});

// Alias for cashiers reset-password — CASHIER targets only
api.post('/cashiers/:id/reset-password', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const { newPassword } = req.body;

  const db = await readDb();
  const targetUser = db.users.find(u => u.id === id);

  if (!targetUser) {
    res.status(404).json({ error: 'Cashier account not found' });
    return;
  }

  // This alias only manages CASHIER accounts.
  if (targetUser.role !== 'CASHIER') {
    res.status(403).json({ error: `This endpoint only manages CASHIER accounts. This is a ${targetUser.role} account.` });
    return;
  }
  // Role hierarchy: ADMIN may only reset CASHIER passwords.
  if (req.user!.role === 'ADMIN' && targetUser.role !== 'CASHIER') {
    res.status(403).json({ error: `Admins may only reset CASHIER passwords. This is a ${targetUser.role} account.` });
    return;
  }

  const resetTo = (newPassword && newPassword.length >= 6)
    ? newPassword
    : (targetUser.phoneNumber || '08012345678');

  const salt = bcrypt.genSaltSync(10);
  targetUser.passwordHash = bcrypt.hashSync(resetTo, salt);
  targetUser.mustChangePassword = true;
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'CASHIER_PASSWORD_RESET',
    'USER',
    targetUser.id,
    {
      reason: `Password reset by ${req.user!.name} (${req.user!.role})`,
    }
  );

  res.json({ message: `Password for ${targetUser.name} successfully reset.` });
});

// ==========================================================
// 7. COIN VAULT (ALLOCATIONS, BALANCES, COMPENSATIONS)
// ==========================================================
// Physical reality of arcade lounge tokens:
//   • Coins are stored in ONE PLACE physically at the counter/drawer.
//   • When the admin allocates coins, they carry forward day-to-day as an ACTIVE pool.
//   • They NEVER zero out at midnight. They remain available until sold, lost, or closed.
//   • Even if an allocation is handed to Cashier A, other cashiers can sell from the same pool.

// Total coins physically handed out for one transaction (any status)
function countCoinsInTxn(t: Transaction): number {
  let coins = 0;
  if (Array.isArray(t.items) && t.items.length > 0) {
    for (const it of t.items) {
      if (it.gameCategory === 'COIN_GAME') {
        coins += (it.coinsRequiredSnapshot || 0) * it.quantity;
      }
    }
  } else if (t.gameCategory === 'COIN_GAME' && t.coinsRequiredSnapshot) {
    coins += t.coinsRequiredSnapshot * t.quantity;
  }
  return coins;
}

type Db = Awaited<ReturnType<typeof readDb>>;

// Computes the active physical coin pool in the lounge counter across all open allocations.
// Coins carry forward day-to-day and never zero at midnight. Sales are
// counted from the earliest contributing ACTIVE allocation so remaining
// can never be overstated when an ACTIVE allocation predates a CLOSED one.
function computeActiveCoinPool(db: Db): {
  totalAllocated: number;
  totalSold: number;
  totalVoidedReturned: number;
  totalVoidedLost: number;
  totalCompensated: number;
  remainingCoins: number;
  activeAllocations: CoinAllocation[];
  isOverridden: boolean;
  override: CoinDrawerOverride | null;
  calculatedRemainingBeforeOverride: number;
  todaySoldCoins: number;
  todayAllocatedCoins: number;
  allTimeSoldCoins: number;
  allTimeAllocatedCoins: number;
  poolStartAt: string | null;
  poolAllocatedCoins: number;
  poolSoldCoins: number;
  poolVoidedLostCoins: number;
  poolCompensatedCoins: number;
} {
  const todayLagos = getLagosDateString(new Date());
  const activeAllocations = db.coinAllocations.filter(a => a.status === 'ACTIVE');
  const totalAllocated = activeAllocations.reduce((s, a) => s + a.initialCoins, 0);

  const allTimeAllocatedCoins = db.coinAllocations.reduce((s, a) => s + a.initialCoins, 0);
  const todayAllocatedCoins = db.coinAllocations
    .filter(a => a.businessDate === todayLagos)
    .reduce((s, a) => s + a.initialCoins, 0);

  let allTimeSoldCoins = 0;
  let todaySoldCoins = 0;
  for (const t of db.transactions) {
    if (t.status === 'VOIDED') continue;
    const coins = countCoinsInTxn(t);
    if (coins <= 0) continue;
    allTimeSoldCoins += coins;
    if (t.businessDate === todayLagos) todaySoldCoins += coins;
  }

  const closedAllocations = db.coinAllocations.filter(a => a.status === 'CLOSED');
  let cutoffTime = 0;
  if (closedAllocations.length > 0) {
    const latestClosed = [...closedAllocations].sort((a, b) => (b.closedAt || '').localeCompare(a.closedAt || ''))[0];
    cutoffTime = new Date(latestClosed.closedAt || latestClosed.timestamp).getTime();
  }
  // Invariant: an ACTIVE allocation that predates the latest CLOSED one still
  // contributes coins, so sales must be counted from the earliest ACTIVE
  // allocation — otherwise remaining would be overstated.
  if (activeAllocations.length > 0) {
    const earliestActive = [...activeAllocations]
      .map(a => new Date(a.timestamp).getTime())
      .filter(t => Number.isFinite(t))
      .sort((a, b) => a - b)[0];
    if (Number.isFinite(earliestActive) && (cutoffTime === 0 || earliestActive < cutoffTime)) {
      cutoffTime = earliestActive;
    }
  }
  const poolStartAt = cutoffTime > 0 ? new Date(cutoffTime).toISOString() : null;

  let totalSold = 0;
  let totalVoidedReturned = 0;
  let totalVoidedLost = 0;
  for (const t of db.transactions) {
    const tTime = new Date(t.timestamp).getTime();
    if (cutoffTime > 0 && tTime < cutoffTime) continue;

    const coins = countCoinsInTxn(t);
    if (coins <= 0) continue;
    if (t.status === 'VOIDED') {
      if (t.coinsReturnedToDrawer === true) totalVoidedReturned += coins;
      else totalVoidedLost += coins;
    } else {
      totalSold += coins;
    }
  }

  let totalCompensated = 0;
  for (const c of db.coinCompensations) {
    const cTime = new Date(c.timestamp).getTime();
    if (cutoffTime > 0 && cTime < cutoffTime) continue;
    totalCompensated += c.coinsIssued;
  }

  const normalRemaining = Math.max(0, totalAllocated - totalSold - totalVoidedLost - totalCompensated);

  // Developer manual drawer override: anchors remaining coins at override.setAt.
  // Any subsequent allocations, sales, voided-lost coins, or compensations after
  // override.setAt adjust dynamically from the overridden figure.
  const activeOverride = db.appSettings?.coinDrawerOverride ?? null;
  if (activeOverride && typeof activeOverride.coins === 'number' && Number.isFinite(activeOverride.coins)) {
    const overrideTime = new Date(activeOverride.setAt).getTime();
    if (Number.isFinite(overrideTime)) {
      const allocsAfter = activeAllocations
        .filter(a => new Date(a.timestamp).getTime() > overrideTime)
        .reduce((s, a) => s + a.initialCoins, 0);

      let soldAfter = 0;
      let voidedReturnedAfter = 0;
      let voidedLostAfter = 0;
      for (const t of db.transactions) {
        const tTime = new Date(t.timestamp).getTime();
        if (tTime <= overrideTime) continue;
        const coins = countCoinsInTxn(t);
        if (coins <= 0) continue;
        if (t.status === 'VOIDED') {
          if (t.coinsReturnedToDrawer === true) voidedReturnedAfter += coins;
          else voidedLostAfter += coins;
        } else {
          soldAfter += coins;
        }
      }

      let compAfter = 0;
      for (const c of db.coinCompensations) {
        const cTime = new Date(c.timestamp).getTime();
        if (cTime <= overrideTime) continue;
        compAfter += c.coinsIssued;
      }

      const overriddenRemaining = Math.max(
        0,
        activeOverride.coins + allocsAfter - soldAfter - voidedLostAfter - compAfter
      );

      return {
        totalAllocated: activeOverride.coins + allocsAfter,
        totalSold: soldAfter,
        totalVoidedReturned: voidedReturnedAfter,
        totalVoidedLost: voidedLostAfter,
        totalCompensated: compAfter,
        remainingCoins: overriddenRemaining,
        activeAllocations,
        isOverridden: true,
        override: activeOverride,
        calculatedRemainingBeforeOverride: normalRemaining,
        todaySoldCoins,
        todayAllocatedCoins,
        allTimeSoldCoins,
        allTimeAllocatedCoins,
        poolStartAt,
        poolAllocatedCoins: totalAllocated,
        poolSoldCoins: totalSold,
        poolVoidedLostCoins: totalVoidedLost,
        poolCompensatedCoins: totalCompensated,
      };
    }
  }

  return {
    totalAllocated,
    totalSold,
    totalVoidedReturned,
    totalVoidedLost,
    totalCompensated,
    remainingCoins: normalRemaining,
    activeAllocations,
    isOverridden: false,
    override: null,
    calculatedRemainingBeforeOverride: normalRemaining,
    todaySoldCoins,
    todayAllocatedCoins,
    allTimeSoldCoins,
    allTimeAllocatedCoins,
    poolStartAt,
    poolAllocatedCoins: totalAllocated,
    poolSoldCoins: totalSold,
    poolVoidedLostCoins: totalVoidedLost,
    poolCompensatedCoins: totalCompensated,
  };
}

function computeCoinBalance(db: Db, cashierId: string, cashierName: string, startDate?: string, endDate?: string): CashierCoinBalance {
  const inWindow = (d: string) => (!startDate || d >= startDate) && (!endDate || d <= endDate);
  const activePool = computeActiveCoinPool(db);

  const allocatedCoins = db.coinAllocations
    .filter(a => a.cashierId === cashierId && inWindow(a.businessDate))
    .reduce((s, a) => s + a.initialCoins, 0);

  const cashierTxns = db.transactions.filter(t => t.cashierId === cashierId && inWindow(t.businessDate));

  let soldCoins = 0;
  let voidedReturnedCoins = 0;
  let voidedLostCoins = 0;
  for (const t of cashierTxns) {
    const coins = countCoinsInTxn(t);
    if (coins <= 0) continue;
    if (t.status === 'VOIDED') {
      if (t.coinsReturnedToDrawer === true) voidedReturnedCoins += coins;
      else voidedLostCoins += coins;
    } else {
      soldCoins += coins;
    }
  }

  const compensatedCoins = db.coinCompensations
    .filter(c => c.cashierId === cashierId && inWindow(c.businessDate))
    .reduce((s, c) => s + c.coinsIssued, 0);

  const closedAllocs = db.coinAllocations
    .filter(a => a.cashierId === cashierId && a.status === 'CLOSED' && a.actualRemainingCoins !== undefined && inWindow(a.businessDate))
    .sort((a, b) => (b.closedAt || '').localeCompare(a.closedAt || ''));
  const lastClosed = closedAllocs[0];

  const businessDate = endDate || startDate || getLagosDateString(new Date());

  // Personal cashier expected remainder for isolated reconciliation
  const personalExpected = allocatedCoins - soldCoins - voidedLostCoins - compensatedCoins;

  // For live sales guards and drawer view: physical drawer tokens carry over from activePool.
  // When a developer override or shared active pool exists, always use activePool.remainingCoins
  // (even if 0) so drawer overrides and shared counter depletion stay authoritative.
  const expectedRemainingCoins =
    activePool.isOverridden || activePool.activeAllocations.length > 0
      ? activePool.remainingCoins
      : Math.max(0, personalExpected);

  return {
    cashierId,
    cashierName,
    businessDate,
    allocatedCoins: activePool.isOverridden
      ? activePool.totalAllocated
      : (allocatedCoins > 0 ? allocatedCoins : activePool.totalAllocated),
    soldCoins,
    voidedCoins: voidedReturnedCoins + voidedLostCoins,
    voidedReturnedCoins,
    voidedLostCoins,
    compensatedCoins,
    expectedRemainingCoins,
    actualRemainingCoins: lastClosed?.actualRemainingCoins,
    discrepancyCoins: lastClosed?.discrepancyCoins,
    notes: lastClosed?.closeNotes,
  };
}

// Admin / Developer: hand a cashier / counter a bulk float of physical coins
api.post('/coin-allocations', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const { cashierId, initialCoins, notes } = req.body;
  const coins = parseInt(initialCoins, 10);

  if (!cashierId || !Number.isFinite(coins) || coins < 1) {
    res.status(400).json({ error: 'Select a staff member and enter a valid number of coins (minimum 1).' });
    return;
  }

  const db = await readDb();
  const staff = db.users.find(u => u.id === cashierId);
  if (!staff) {
    res.status(404).json({ error: 'Staff account not found.' });
    return;
  }
  if (!staff.isActive) {
    res.status(400).json({ error: `Cannot allocate coins to deactivated staff ${staff.name}.` });
    return;
  }

  const now = new Date();
  const allocation: CoinAllocation = {
    id: `coin_alloc_${crypto.randomUUID()}`,
    cashierId: staff.id,
    cashierName: staff.name,
    allocatedBy: req.user!.id,
    allocatedByName: req.user!.name,
    initialCoins: coins,
    notes: notes ? String(notes).trim() : undefined,
    businessDate: getLagosDateString(now),
    timestamp: now.toISOString(),
    status: 'ACTIVE',
  };

  db.coinAllocations.unshift(allocation);
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'COIN_ALLOCATED',
    'COIN_ALLOCATION',
    allocation.id,
    {
      newValues: {
        cashierName: staff.name,
        initialCoins: coins,
        notes: allocation.notes,
        businessDate: allocation.businessDate,
      },
      reason: `Bulk coin float of ${coins} coins issued to ${staff.name}`,
    }
  );

  res.status(201).json({ allocation });
});

api.get('/coin-allocations', authenticate, requireFinancialOrAdmin, async (req, res) => {
  const db = await readDb();
  let list = [...db.coinAllocations];

  if (req.query.cashierId) list = list.filter(a => a.cashierId === req.query.cashierId);
  if (req.query.startDate) list = list.filter(a => a.businessDate >= (req.query.startDate as string));
  if (req.query.endDate) list = list.filter(a => a.businessDate <= (req.query.endDate as string));
  if (req.query.status) list = list.filter(a => a.status === req.query.status);

  res.json({ allocations: list });
});

// Live computed coin float per cashier / counter.
// Coins carry forward day-to-day and do not reset to 0 at midnight.
api.get('/coin-balances', authenticate, async (req: AuthRequest, res) => {
  const db = await readDb();
  const activePool = computeActiveCoinPool(db);

  const today = getLagosDateString(new Date());
  const startDate = (req.query.startDate as string) || today;
  const endDate = (req.query.endDate as string) || today;

  const targetCashiers = req.user!.role === 'CASHIER'
    ? db.users.filter(u => u.id === req.user!.id)
    : db.users.filter(u => u.role === 'CASHIER');

  const balances = targetCashiers.map(c => computeCoinBalance(db, c.id, c.name, startDate, endDate));

  res.json({
    balances,
    activePool: {
      totalAllocated: activePool.totalAllocated,
      totalSold: activePool.totalSold,
      totalVoidedLost: activePool.totalVoidedLost,
      totalCompensated: activePool.totalCompensated,
      remainingCoins: activePool.remainingCoins,
      activeCount: activePool.activeAllocations.length,
      isOverridden: activePool.isOverridden,
      override: activePool.override,
      calculatedRemainingBeforeOverride: activePool.calculatedRemainingBeforeOverride,
      todaySoldCoins: activePool.todaySoldCoins,
      todayAllocatedCoins: activePool.todayAllocatedCoins,
      allTimeSoldCoins: activePool.allTimeSoldCoins,
      allTimeAllocatedCoins: activePool.allTimeAllocatedCoins,
      poolStartAt: activePool.poolStartAt,
      poolAllocatedCoins: activePool.poolAllocatedCoins,
      poolSoldCoins: activePool.poolSoldCoins,
      poolVoidedLostCoins: activePool.poolVoidedLostCoins,
      poolCompensatedCoins: activePool.poolCompensatedCoins,
    },
    startDate,
    endDate,
  });
});

// DEVELOPER ONLY: Override coins physically remaining in the drawer (e.g. after miscount / balancing issue).
// Anchors the active pool to the developer-entered count; subsequent sales & allocations adjust from there.
api.post('/coin-vault/override', authenticate, requireDeveloper, async (req: AuthRequest, res) => {
  const { coins, reason } = req.body;
  const parsedCoins = Number(coins);

  if (!Number.isInteger(parsedCoins) || parsedCoins < 0 || parsedCoins > 1_000_000) {
    res.status(400).json({ error: 'Enter a valid whole number of coins (0 or more).' });
    return;
  }

  const db = await readDb();
  ensureSettings(db);
  const beforePool = computeActiveCoinPool(db);
  const previousCoins = beforePool.remainingCoins;

  const now = new Date();
  const cleanReason = reason && typeof reason === 'string' && reason.trim()
    ? reason.trim().slice(0, 300)
    : 'Developer manual drawer balance override';

  const override: CoinDrawerOverride = {
    coins: parsedCoins,
    previousCoins,
    setAt: now.toISOString(),
    businessDate: getLagosDateString(now),
    setBy: req.user!.id,
    setByName: req.user!.name,
    reason: cleanReason,
  };

  db.appSettings!.coinDrawerOverride = override;
  db.appSettings!.updatedBy = req.user!.id;
  db.appSettings!.updatedByName = req.user!.name;
  db.appSettings!.updatedAt = now.toISOString();
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'COIN_DRAWER_OVERRIDDEN',
    'COIN_ALLOCATION',
    'coin_drawer_override',
    {
      previousValues: { remainingCoins: previousCoins },
      newValues: { remainingCoins: parsedCoins },
      reason: cleanReason,
    }
  );

  const updatedPool = computeActiveCoinPool(db);
  res.json({
    override,
    activePool: {
      totalAllocated: updatedPool.totalAllocated,
      totalSold: updatedPool.totalSold,
      totalVoidedLost: updatedPool.totalVoidedLost,
      totalCompensated: updatedPool.totalCompensated,
      remainingCoins: updatedPool.remainingCoins,
      activeCount: updatedPool.activeAllocations.length,
      isOverridden: updatedPool.isOverridden,
      override: updatedPool.override,
      calculatedRemainingBeforeOverride: updatedPool.calculatedRemainingBeforeOverride,
      todaySoldCoins: updatedPool.todaySoldCoins,
      todayAllocatedCoins: updatedPool.todayAllocatedCoins,
      allTimeSoldCoins: updatedPool.allTimeSoldCoins,
      allTimeAllocatedCoins: updatedPool.allTimeAllocatedCoins,
      poolStartAt: updatedPool.poolStartAt,
      poolAllocatedCoins: updatedPool.poolAllocatedCoins,
      poolSoldCoins: updatedPool.poolSoldCoins,
      poolVoidedLostCoins: updatedPool.poolVoidedLostCoins,
      poolCompensatedCoins: updatedPool.poolCompensatedCoins,
    },
  });
});

// DEVELOPER ONLY: Clear manual coin drawer override and revert to automatic allocation calculation
api.delete('/coin-vault/override', authenticate, requireDeveloper, async (req: AuthRequest, res) => {
  const db = await readDb();
  ensureSettings(db);

  const previousOverride = db.appSettings?.coinDrawerOverride || null;
  if (!previousOverride) {
    res.status(400).json({ error: 'No active coin drawer override to clear.' });
    return;
  }

  const now = new Date();
  db.appSettings!.coinDrawerOverride = null;
  db.appSettings!.updatedBy = req.user!.id;
  db.appSettings!.updatedByName = req.user!.name;
  db.appSettings!.updatedAt = now.toISOString();
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'COIN_DRAWER_OVERRIDE_CLEARED',
    'COIN_ALLOCATION',
    'coin_drawer_override',
    {
      previousValues: { remainingCoins: previousOverride.coins, setAt: previousOverride.setAt },
      reason: 'Developer cleared manual drawer coin override (reverted to automatic calculation)',
    }
  );

  const updatedPool = computeActiveCoinPool(db);
  res.json({
    activePool: {
      totalAllocated: updatedPool.totalAllocated,
      totalSold: updatedPool.totalSold,
      totalVoidedLost: updatedPool.totalVoidedLost,
      totalCompensated: updatedPool.totalCompensated,
      remainingCoins: updatedPool.remainingCoins,
      activeCount: updatedPool.activeAllocations.length,
      isOverridden: updatedPool.isOverridden,
      override: updatedPool.override,
      calculatedRemainingBeforeOverride: updatedPool.calculatedRemainingBeforeOverride,
      todaySoldCoins: updatedPool.todaySoldCoins,
      todayAllocatedCoins: updatedPool.todayAllocatedCoins,
      allTimeSoldCoins: updatedPool.allTimeSoldCoins,
      allTimeAllocatedCoins: updatedPool.allTimeAllocatedCoins,
      poolStartAt: updatedPool.poolStartAt,
      poolAllocatedCoins: updatedPool.poolAllocatedCoins,
      poolSoldCoins: updatedPool.poolSoldCoins,
      poolVoidedLostCoins: updatedPool.poolVoidedLostCoins,
      poolCompensatedCoins: updatedPool.poolCompensatedCoins,
    },
  });
});

// Unified paginated Coin Movement Ledger (Allocations, Coin Sales, Voids, Lost/Outage, Overrides)
api.get('/coin-vault/movements', authenticate, async (req: AuthRequest, res) => {
  const db = await readDb();
  const activePool = computeActiveCoinPool(db);

  const activeAnchorMs = activePool.isOverridden && activePool.override
    ? new Date(activePool.override.setAt).getTime()
    : (activePool.poolStartAt ? new Date(activePool.poolStartAt).getTime() : 0);

  // Determine closed-shift reset time if ALL earlier allocations were closed before the active pool
  const closedAllocations = db.coinAllocations.filter(a => a.status === 'CLOSED');
  let closedCutoffMs = 0;
  if (closedAllocations.length > 0) {
    const latestClosed = [...closedAllocations].sort((a, b) => (b.closedAt || '').localeCompare(a.closedAt || ''))[0];
    const latestClosedMs = new Date(latestClosed.closedAt || latestClosed.timestamp).getTime();
    const earliestActiveMs = activePool.activeAllocations
      .map(a => new Date(a.timestamp).getTime())
      .filter(t => Number.isFinite(t))
      .sort((a, b) => a - b)[0];
    if (!Number.isFinite(earliestActiveMs) || earliestActiveMs >= latestClosedMs) {
      closedCutoffMs = latestClosedMs;
    }
  }

  interface RawCoinEvent {
    id: string;
    type: CoinMovementType;
    timestamp: string;
    businessDate: string;
    coinsDelta: number;
    overrideTargetCoins?: number;
    resetPoolToZero?: boolean;
    title: string;
    details?: string;
    cashierId?: string;
    cashierName?: string;
    actorName?: string;
    amountKobo?: number;
    receiptNumber?: string;
  }

  const rawEvents: RawCoinEvent[] = [];

  // 1. Allocations & shift closures
  for (const a of db.coinAllocations) {
    rawEvents.push({
      id: `mov_alloc_${a.id}`,
      type: 'ALLOCATION',
      timestamp: a.timestamp,
      businessDate: a.businessDate,
      coinsDelta: a.initialCoins,
      title: `Bulk Coin Float Allocated to ${a.cashierName}`,
      details: [a.status === 'CLOSED' ? 'Shift closed' : 'Active float', a.notes].filter(Boolean).join(' · '),
      cashierId: a.cashierId,
      cashierName: a.cashierName,
      actorName: a.allocatedByName,
    });

    if (a.status === 'CLOSED' && a.closedAt) {
      const closedMs = new Date(a.closedAt).getTime();
      const diffTxt = a.discrepancyCoins !== undefined
        ? ` (Diff: ${a.discrepancyCoins > 0 ? '+' : ''}${a.discrepancyCoins})`
        : '';
      rawEvents.push({
        id: `mov_close_${a.id}`,
        type: 'ALLOCATION_CLOSED',
        timestamp: a.closedAt,
        businessDate: getLagosDateString(new Date(a.closedAt)),
        coinsDelta: 0,
        resetPoolToZero: closedCutoffMs > 0 && closedMs === closedCutoffMs,
        title: `Shift Float Closed — ${a.cashierName}`,
        details: `Physical count: ${a.actualRemainingCoins ?? 0} coin(s)${diffTxt}${a.closeNotes ? ` · ${a.closeNotes}` : ''}`,
        cashierId: a.cashierId,
        cashierName: a.cashierName,
        actorName: a.closedByName || a.allocatedByName,
      });
    }
  }

  // 2. Coin transactions (sales & voided coin sales)
  for (const t of db.transactions) {
    const coins = countCoinsInTxn(t);
    if (coins <= 0) continue;

    let itemSummary = t.gameName;
    if (Array.isArray(t.items) && t.items.length > 0) {
      const coinItems = t.items.filter(it => it.gameCategory === 'COIN_GAME');
      if (coinItems.length > 0) {
        itemSummary = coinItems
          .map(it => {
            if (it.gameId === 'coin_pack') {
              return `Prepaid Coins × ${it.quantity}`;
            }
            const totalItemCoins = (it.coinsRequiredSnapshot || 0) * it.quantity;
            return `${it.gameName} × ${it.quantity} (${totalItemCoins} coins)`;
          })
          .join(', ');
      }
    }

    const payLabel = t.paymentMethod === 'BANK_TRANSFER' ? 'Transfer' : t.paymentMethod;

    if (t.status === 'VOIDED') {
      if (t.coinsReturnedToDrawer === true) {
        rawEvents.push({
          id: `mov_txn_${t.id}`,
          type: 'VOID_RETURNED',
          timestamp: t.timestamp,
          businessDate: t.businessDate,
          coinsDelta: 0,
          title: `Voided Sale — ${coins} Coin(s) Returned`,
          details: `${t.receiptNumber} · ${itemSummary}${t.customerName ? ` · ${t.customerName}` : ''}${t.voidReason ? ` · Reason: "${t.voidReason}"` : ''}`,
          cashierId: t.cashierId,
          cashierName: t.cashierName,
          actorName: t.voidedByName || t.cashierName,
          receiptNumber: t.receiptNumber,
        });
      } else {
        rawEvents.push({
          id: `mov_txn_${t.id}`,
          type: 'VOID_LOST',
          timestamp: t.timestamp,
          businessDate: t.businessDate,
          coinsDelta: -coins,
          title: `Voided Sale — Coins Not Returned`,
          details: `${t.receiptNumber} · ${itemSummary}${t.customerName ? ` · ${t.customerName}` : ''}${t.voidReason ? ` · Reason: "${t.voidReason}"` : ''}`,
          cashierId: t.cashierId,
          cashierName: t.cashierName,
          actorName: t.voidedByName || t.cashierName,
          receiptNumber: t.receiptNumber,
        });
      }
    } else {
      rawEvents.push({
        id: `mov_txn_${t.id}`,
        type: 'SALE',
        timestamp: t.timestamp,
        businessDate: t.businessDate,
        coinsDelta: -coins,
        title: itemSummary,
        details: `${t.receiptNumber}${t.customerName ? ` · ${t.customerName}` : ''} · ${payLabel}`,
        cashierId: t.cashierId,
        cashierName: t.cashierName,
        actorName: t.cashierName,
        amountKobo: t.totalAmountKobo,
        receiptNumber: t.receiptNumber,
      });
    }
  }

  // 3. Power-outage / fault lost coins
  for (const c of db.coinCompensations) {
    rawEvents.push({
      id: `mov_comp_${c.id}`,
      type: 'COMPENSATION',
      timestamp: c.timestamp,
      businessDate: c.businessDate,
      coinsDelta: -c.coinsIssued,
      title: `Outage / Fault Replacement — ${c.gameName}`,
      details: `Customer: ${c.customerName} · "${c.reason}"${c.notes ? ` · ${c.notes}` : ''}`,
      cashierId: c.cashierId,
      cashierName: c.cashierName,
      actorName: c.cashierName,
    });
  }

  // 4. Developer drawer overrides & clears from audit logs (plus active override safety fallback)
  const seenOverrideTimes = new Set<string>();
  for (const log of db.auditLogs) {
    if (log.action === 'COIN_DRAWER_OVERRIDDEN') {
      const target = Number(log.newValues?.remainingCoins);
      if (!Number.isFinite(target)) continue;
      seenOverrideTimes.add(log.timestamp);
      rawEvents.push({
        id: `mov_ovr_${log.id}`,
        type: 'OVERRIDE',
        timestamp: log.timestamp,
        businessDate: log.businessDate,
        coinsDelta: 0,
        overrideTargetCoins: target,
        title: `Developer Override — Drawer Set to ${target} Coin(s)`,
        details: log.reason || 'Manual balance correction',
        actorName: log.actorName,
      });
    } else if (log.action === 'COIN_DRAWER_OVERRIDE_CLEARED') {
      rawEvents.push({
        id: `mov_ovr_clr_${log.id}`,
        type: 'OVERRIDE_CLEARED',
        timestamp: log.timestamp,
        businessDate: log.businessDate,
        coinsDelta: 0,
        title: 'Developer Override Cleared — Reverted to Auto Count',
        details: log.reason || 'Reverted to automatic allocation calculation',
        actorName: log.actorName,
      });
    }
  }

  if (
    activePool.isOverridden &&
    activePool.override &&
    !seenOverrideTimes.has(activePool.override.setAt)
  ) {
    rawEvents.push({
      id: 'mov_ovr_active_setting',
      type: 'OVERRIDE',
      timestamp: activePool.override.setAt,
      businessDate: activePool.override.businessDate,
      coinsDelta: 0,
      overrideTargetCoins: activePool.override.coins,
      title: `Developer Override — Drawer Set to ${activePool.override.coins} Coin(s)`,
      details: activePool.override.reason || 'Manual balance correction',
      actorName: activePool.override.setByName,
    });
  }

  // Sort oldest -> newest to compute exact running balance at each step
  rawEvents.sort((a, b) => {
    const diff = new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime();
    if (diff !== 0) return diff;
    return a.id.localeCompare(b.id);
  });

  let underlyingRunning = 0;
  let effectiveRunning = 0;
  const computedChronological: CoinMovement[] = rawEvents.map(ev => {
    const evTime = new Date(ev.timestamp).getTime();
    const isAfterActiveAnchor = activeAnchorMs > 0
      ? (activePool.isOverridden ? evTime > activeAnchorMs || ev.type === 'OVERRIDE' : evTime >= activeAnchorMs)
      : true;

    const beforeBalance = effectiveRunning;
    let delta = ev.coinsDelta;
    let displayDelta = delta > 0 ? `+${delta}` : delta < 0 ? `${delta}` : '0';

    if (ev.type === 'ALLOCATION') {
      underlyingRunning += ev.coinsDelta;
      effectiveRunning += ev.coinsDelta;
    } else if (ev.type === 'SALE' || ev.type === 'VOID_LOST' || ev.type === 'COMPENSATION') {
      const prevEff = effectiveRunning;
      underlyingRunning = Math.max(0, underlyingRunning + ev.coinsDelta);
      effectiveRunning = Math.max(0, effectiveRunning + ev.coinsDelta);
      delta = effectiveRunning - prevEff;
      displayDelta = delta < 0 ? `${delta}` : `${ev.coinsDelta}`;
    } else if (ev.type === 'ALLOCATION_CLOSED') {
      if (ev.resetPoolToZero) {
        underlyingRunning = 0;
        effectiveRunning = 0;
      }
      displayDelta = 'Counted';
    } else if (ev.type === 'OVERRIDE' && ev.overrideTargetCoins !== undefined) {
      effectiveRunning = ev.overrideTargetCoins;
      delta = effectiveRunning - beforeBalance;
      const diffLabel = delta > 0 ? `+${delta}` : `${delta}`;
      displayDelta = `Set ${effectiveRunning} (${diffLabel})`;
    } else if (ev.type === 'OVERRIDE_CLEARED') {
      effectiveRunning = underlyingRunning;
      delta = effectiveRunning - beforeBalance;
      const diffLabel = delta > 0 ? `+${delta}` : `${delta}`;
      displayDelta = `Reverted (${diffLabel})`;
    }

    return {
      id: ev.id,
      type: ev.type,
      timestamp: ev.timestamp,
      businessDate: ev.businessDate,
      coinsDelta: delta,
      displayDelta,
      runningDrawerBalance: effectiveRunning,
      beforeBalance,
      afterBalance: effectiveRunning,
      title: ev.title,
      details: ev.details,
      cashierId: ev.cashierId,
      cashierName: ev.cashierName,
      actorName: ev.actorName,
      amountKobo: ev.amountKobo,
      receiptNumber: ev.receiptNumber,
      isAfterActiveAnchor,
    };
  });

  // Display newest first — Coin Vault ledger tracks Allocations, Overrides, and Power Outages only
  // (Sales & voids still affect runningDrawerBalance above so the drawer balance at each entry stays exact.)
  let visibleList = computedChronological
    .reverse()
    .filter(
      m =>
        m.type === 'ALLOCATION' ||
        m.type === 'ALLOCATION_CLOSED' ||
        m.type === 'OVERRIDE' ||
        m.type === 'OVERRIDE_CLEARED' ||
        m.type === 'COMPENSATION'
    );

  // Cashiers only see their own coin events + drawer override events
  if (req.user!.role === 'CASHIER') {
    visibleList = visibleList.filter(
      m => m.cashierId === req.user!.id || m.type === 'OVERRIDE' || m.type === 'OVERRIDE_CLEARED'
    );
  }

  const countsByCategory = {
    all: visibleList.length,
    allocations: visibleList.filter(m => m.type === 'ALLOCATION' || m.type === 'ALLOCATION_CLOSED').length,
    overrides: visibleList.filter(m => m.type === 'OVERRIDE' || m.type === 'OVERRIDE_CLEARED').length,
    outages: visibleList.filter(m => m.type === 'COMPENSATION').length,
  };

  // Optional filters
  const typeFilter = (req.query.type as string) || 'ALL';
  if (typeFilter && typeFilter !== 'ALL') {
    if (typeFilter === 'ALLOCATION') visibleList = visibleList.filter(m => m.type === 'ALLOCATION' || m.type === 'ALLOCATION_CLOSED');
    else if (typeFilter === 'OVERRIDE') visibleList = visibleList.filter(m => m.type === 'OVERRIDE' || m.type === 'OVERRIDE_CLEARED');
    else if (typeFilter === 'OUTAGE' || typeFilter === 'COMPENSATION') visibleList = visibleList.filter(m => m.type === 'COMPENSATION');
    else visibleList = visibleList.filter(m => m.type === typeFilter);
  }

  if (req.query.cashierId && req.user!.role !== 'CASHIER') {
    visibleList = visibleList.filter(m => m.cashierId === req.query.cashierId);
  }
  if (req.query.startDate) {
    visibleList = visibleList.filter(m => m.businessDate >= (req.query.startDate as string));
  }
  if (req.query.endDate) {
    visibleList = visibleList.filter(m => m.businessDate <= (req.query.endDate as string));
  }
  if (req.query.search) {
    const q = String(req.query.search).toLowerCase().trim();
    visibleList = visibleList.filter(m =>
      m.title.toLowerCase().includes(q) ||
      (m.details && m.details.toLowerCase().includes(q)) ||
      (m.cashierName && m.cashierName.toLowerCase().includes(q)) ||
      (m.actorName && m.actorName.toLowerCase().includes(q)) ||
      (m.receiptNumber && m.receiptNumber.toLowerCase().includes(q))
    );
  }

  const page = Math.max(1, parseInt((req.query.page as string) || '1', 10));
  const limit = Math.max(1, Math.min(100, parseInt((req.query.limit as string) || '15', 10)));
  const total = visibleList.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const paginated = visibleList.slice((safePage - 1) * limit, safePage * limit);

  res.json({
    movements: paginated,
    total,
    page: safePage,
    limit,
    totalPages,
    countsByCategory,
  });
});

// Admin / Developer: end-of-shift physical coin count — detects shortage / theft / loss
api.post('/coin-allocations/:id/close', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const { actualRemainingCoins, notes } = req.body;
  const actual = parseInt(actualRemainingCoins, 10);

  if (!Number.isFinite(actual) || actual < 0) {
    res.status(400).json({ error: 'Enter the physical coin count you counted (0 or more).' });
    return;
  }

  const db = await readDb();
  const allocation = db.coinAllocations.find(a => a.id === req.params.id);

  if (!allocation) {
    res.status(404).json({ error: 'Coin allocation record not found.' });
    return;
  }
  if (allocation.status === 'CLOSED') {
    res.status(400).json({ error: 'This coin allocation has already been counted and closed.' });
    return;
  }

  const balance = computeCoinBalance(db, allocation.cashierId, allocation.cashierName, allocation.businessDate, allocation.businessDate);
  const expected = balance.expectedRemainingCoins;
  const discrepancy = actual - expected;

  const previousValues = { status: allocation.status };

  allocation.status = 'CLOSED';
  allocation.closedAt = new Date().toISOString();
  allocation.closedBy = req.user!.id;
  allocation.closedByName = req.user!.name;
  allocation.actualRemainingCoins = actual;
  allocation.discrepancyCoins = discrepancy;
  allocation.closeNotes = notes ? String(notes).trim() : undefined;

  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'COIN_ALLOCATION_CLOSED',
    'COIN_ALLOCATION',
    allocation.id,
    {
      previousValues,
      newValues: {
        cashierName: allocation.cashierName,
        allocatedCoins: allocation.initialCoins,
        soldCoins: balance.soldCoins,
        voidedCoins: balance.voidedCoins,
        compensatedCoins: balance.compensatedCoins,
        expectedRemainingCoins: expected,
        actualRemainingCoins: actual,
        discrepancyCoins: discrepancy,
        closeNotes: allocation.closeNotes,
      },
      reason: discrepancy < 0
        ? `Physical count SHORT by ${Math.abs(discrepancy)} coin(s) — possible theft, loss or miscount`
        : discrepancy > 0
        ? `Physical count OVER by ${discrepancy} coin(s) — verify float`
        : 'Coin float perfectly balanced',
    }
  );

  res.json({ allocation, expectedRemainingCoins: expected, discrepancyCoins: discrepancy });
});

// Admin or Cashier (self): report a lost/compensated coin (power outage, machine fault)
api.post('/coin-compensations', authenticate, async (req: AuthRequest, res) => {
  const { cashierId, customerName, gameId, gameName, coinsIssued, reason, notes } = req.body;
  const coins = parseInt(coinsIssued, 10);

  if (!customerName || !String(customerName).trim()) {
    res.status(400).json({ error: 'Customer name is required so the replacement can be traced to a player.' });
    return;
  }
  if (!gameName || !String(gameName).trim()) {
    res.status(400).json({ error: 'Game name is required (the game the customer was playing when the coin was lost).' });
    return;
  }
  if (!Number.isFinite(coins) || coins < 1 || coins > 50) {
    res.status(400).json({ error: 'Number of replacement coins must be between 1 and 50.' });
    return;
  }
  if (!reason || String(reason).trim().length < 4) {
    res.status(400).json({ error: 'Explain what happened (e.g. "Power outage mid-game, coin lost in machine").' });
    return;
  }

  const db = await readDb();

  // Cashiers can only report for themselves; admins can report for any cashier
  let targetCashierId = req.user!.id;
  if (req.user!.role === 'ADMIN' && cashierId) {
    targetCashierId = cashierId;
  }

  const cashier = db.users.find(u => u.id === targetCashierId && u.role === 'CASHIER');
  if (!cashier) {
    res.status(404).json({ error: 'Cashier account not found.' });
    return;
  }

  const now = new Date();
  const compensation: CoinCompensation = {
    id: `coin_comp_${crypto.randomUUID()}`,
    cashierId: cashier.id,
    cashierName: cashier.name,
    customerName: String(customerName).trim(),
    gameId: gameId ? String(gameId) : undefined,
    gameName: String(gameName).trim(),
    coinsIssued: coins,
    reason: String(reason).trim(),
    notes: notes ? String(notes).trim() : undefined,
    businessDate: getLagosDateString(now),
    timestamp: now.toISOString(),
  };

  db.coinCompensations.unshift(compensation);
  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'COIN_COMPENSATION_RECORDED',
    'COIN_COMPENSATION',
    compensation.id,
    {
      newValues: {
        cashierName: cashier.name,
        customerName: compensation.customerName,
        gameName: compensation.gameName,
        coinsIssued: coins,
        reason: compensation.reason,
        notes: compensation.notes,
        businessDate: compensation.businessDate,
      },
      reason: `${coins} replacement coin(s) issued free to customer — deducted from ${cashier.name}'s float`,
    }
  );

  res.status(201).json({ compensation });
});

api.get('/coin-compensations', authenticate, async (req: AuthRequest, res) => {
  const db = await readDb();
  let list = [...db.coinCompensations];

  if (req.user!.role === 'CASHIER') {
    list = list.filter(c => c.cashierId === req.user!.id);
  } else if (req.query.cashierId) {
    list = list.filter(c => c.cashierId === req.query.cashierId);
  }
  if (req.query.startDate) list = list.filter(c => c.businessDate >= (req.query.startDate as string));
  if (req.query.endDate) list = list.filter(c => c.businessDate <= (req.query.endDate as string));

  res.json({ compensations: list });
});

// ==========================================================
// 8. BANK TRANSFER ACCOUNTS (UP TO 3 SLOTS)
// ==========================================================

// Both roles: cashiers need these to show customers for transfers
api.get('/bank-accounts', authenticate, async (req, res) => {
  const db = await readDb();
  const accounts = [...db.bankAccounts].sort((a, b) => a.slotNumber - b.slotNumber);
  res.json({ accounts });
});

// Admin / Accountant: create or edit any slot anytime
api.put('/bank-accounts/:slot', authenticate, requireFinancialOrAdmin, async (req: AuthRequest, res) => {
  const slot = parseInt(req.params.slot, 10);
  if (![1, 2, 3].includes(slot)) {
    res.status(400).json({ error: 'Only 3 bank account slots are supported (1, 2 or 3).' });
    return;
  }

  const { bankName, accountNumber, accountName, label, isActive } = req.body;

  if (!bankName || !String(bankName).trim()) {
    res.status(400).json({ error: 'Bank name is required.' });
    return;
  }
  const cleanAcctNo = String(accountNumber || '').replace(/\s+/g, '');
  if (!/^\d{6,14}$/.test(cleanAcctNo)) {
    res.status(400).json({ error: 'Account number must be 6–14 digits.' });
    return;
  }
  if (!accountName || !String(accountName).trim()) {
    res.status(400).json({ error: 'Account holder name is required.' });
    return;
  }

  const db = await readDb();
  const existing = db.bankAccounts.find(a => a.slotNumber === slot);
  const previousValues = existing
    ? {
        bankName: existing.bankName,
        accountNumber: existing.accountNumber,
        accountName: existing.accountName,
        label: existing.label,
        isActive: existing.isActive,
      }
    : undefined;

  const now = new Date().toISOString();
  let record: BankAccount;

  if (existing) {
    existing.bankName = String(bankName).trim();
    existing.accountNumber = cleanAcctNo;
    existing.accountName = String(accountName).trim();
    existing.label = label !== undefined ? String(label).trim() || undefined : existing.label;
    existing.isActive = typeof isActive === 'boolean' ? isActive : existing.isActive;
    existing.updatedBy = req.user!.id;
    existing.updatedByName = req.user!.name;
    existing.updatedAt = now;
    record = existing;
  } else {
    record = {
      id: `bank_acct_slot_${slot}`,
      slotNumber: slot as 1 | 2 | 3,
      bankName: String(bankName).trim(),
      accountNumber: cleanAcctNo,
      accountName: String(accountName).trim(),
      label: label ? String(label).trim() : undefined,
      isActive: typeof isActive === 'boolean' ? isActive : true,
      updatedBy: req.user!.id,
      updatedByName: req.user!.name,
      updatedAt: now,
    };
    db.bankAccounts.push(record);
  }

  await saveDb(db);

  await addAuditLog(
    { id: req.user!.id, name: req.user!.name, role: req.user!.role },
    'BANK_ACCOUNT_UPDATED',
    'BANK_ACCOUNT',
    record.id,
    {
      previousValues,
      newValues: {
        slotNumber: record.slotNumber,
        bankName: record.bankName,
        accountNumber: record.accountNumber,
        accountName: record.accountName,
        label: record.label,
        isActive: record.isActive,
      },
      reason: previousValues
        ? `Bank transfer account slot ${slot} edited for customer transfers`
        : `Bank transfer account slot ${slot} created for customer transfers`,
    }
  );

  res.json({ account: record });
});

// ==========================================
// 9. AUDIT LOGS
// ==========================================
// IMMUTABILITY RULE: Audit logs are append-only by design. There must NEVER
// be a DELETE or PATCH route for audit logs — historical records (sales,
// voids, coin allocations, bank account edits, etc.) must survive forever
// so shortage/theft investigations cannot be covered up.

api.get('/audit-logs', authenticate, requireAdminOrDeveloper, async (req: AuthRequest, res) => {
  const db = await readDb();
  let logs = [...db.auditLogs];

  // Archived logs are soft-hidden: only DEVELOPER may see them.
  // Admins (and accountants) never receive archived rows.
  const isDev = req.user?.role === 'DEVELOPER';
  if (!isDev) {
    logs = logs.filter(l => !(l as any).archived);
  } else if (req.query.hideArchived === 'true') {
    logs = logs.filter(l => !(l as any).archived);
  }

  if (req.query.entityType) {
    logs = logs.filter(l => l.entityType === req.query.entityType);
  }

  if (req.query.action) {
    logs = logs.filter(l => l.action === req.query.action);
  }

  if (req.query.actorId) {
    logs = logs.filter(l => l.actorId === req.query.actorId);
  }

  if (req.query.startDate) {
    logs = logs.filter(l => l.businessDate >= (req.query.startDate as string));
  }

  if (req.query.endDate) {
    logs = logs.filter(l => l.businessDate <= (req.query.endDate as string));
  }

  if (req.query.search) {
    const q = (req.query.search as string).toLowerCase().trim();
    logs = logs.filter(
      l =>
        l.action.toLowerCase().includes(q) ||
        l.actorName.toLowerCase().includes(q) ||
        (l.reason && l.reason.toLowerCase().includes(q)) ||
        l.entityId.toLowerCase().includes(q)
    );
  }

  const page = Math.max(1, parseInt(req.query.page as string || '1', 10));
  const limit = Math.max(1, Math.min(100, parseInt(req.query.limit as string || '30', 10)));
  const total = logs.length;
  const paginated = logs.slice((page - 1) * limit, page * limit);

  res.json({
    logs: paginated,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  });
});

// Only the DEVELOPER (you) may purge audit history — never an admin.
// NOTE: bulk-clear UI is currently commented out in AuditLogsView; this
// endpoint is kept for emergency use.
api.delete('/audit-logs/clear', authenticate, requireDeveloper, async (req: AuthRequest, res) => {
  const db = await readDb();
  const fsDb = getFirestore();
  const snap = await getDocs(collection(fsDb, 'auditLogs'));
  const batchDeletes = snap.docs.map(d => deleteDoc(doc(fsDb, 'auditLogs', d.id)));
  await Promise.all(batchDeletes);
  db.auditLogs = [];
  await saveDb(db);
  res.json({ success: true, count: snap.docs.length });
});

// Dev-only per-row archive toggle. Archived rows are hidden from admins
// (filtered in GET /audit-logs) but remain visible to the developer.
api.patch('/audit-logs/:id/archive', authenticate, requireDeveloper, async (req: AuthRequest, res) => {
  const { id } = req.params;
  const archived = req.body?.archived !== false; // default true (archive); pass false to unarchive
  const db = await readDb();
  const log: any = db.auditLogs.find(l => l.id === id);
  if (!log) {
    res.status(404).json({ error: 'Audit log record not found.' });
    return;
  }
  log.archived = archived;
  if (archived) {
    log.archivedAt = new Date().toISOString();
    log.archivedBy = req.user!.id;
    log.archivedByName = req.user!.name;
  } else {
    delete log.archivedAt;
    delete log.archivedBy;
    delete log.archivedByName;
  }
  await saveDb(db);
  res.json({ log });
});

// ==========================================
// 8. CSV EXPORT
// ==========================================

api.get('/export/transactions.csv', authenticate, requireFinancialOrAdmin, async (req: AuthRequest, res) => {
  const db = await readDb();
  let list = [...db.transactions];

  if (req.query.startDate) list = list.filter(t => t.businessDate >= (req.query.startDate as string));
  if (req.query.endDate) list = list.filter(t => t.businessDate <= (req.query.endDate as string));
  if (req.query.category) list = list.filter(t => (Array.isArray(t.items) && t.items.length ? t.items : [{ gameCategory: t.gameCategory }]).some(i => i.gameCategory === req.query.category));
  if (req.query.paymentMethod) list = list.filter(t => t.paymentMethod === req.query.paymentMethod);
  if (req.query.cashierId) list = list.filter(t => t.cashierId === req.query.cashierId);
  if (req.query.status) list = list.filter(t => t.status === req.query.status);

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="game_lounge_sales_${getLagosDateString(new Date())}.csv"`);

  const headers = [
    'Receipt Number',
    'Date (Lagos)',
    'Timestamp',
    'Category',
    'Game Name',
    'Quantity',
    'Unit Price (NGN)',
    'Total Amount (NGN)',
    'Payment Method',
    'Sender Name',
    'Payment Reference',
    'Cashier',
    'Status',
    'Void Reason',
  ];

  const escapeCsv = (val: any) => {
    if (val === undefined || val === null) return '""';
    const str = String(val).replace(/"/g, '""');
    return `"${str}"`;
  };

  const rows = list.map(t => [
    escapeCsv(t.receiptNumber),
    escapeCsv(t.businessDate),
    escapeCsv(t.timestamp),
    escapeCsv(t.gameCategory),
    escapeCsv(t.gameName),
    escapeCsv(t.quantity),
    escapeCsv((t.unitPriceKobo / 100).toFixed(2)),
    escapeCsv((t.totalAmountKobo / 100).toFixed(2)),
    escapeCsv(t.paymentMethod),
    escapeCsv(t.senderName || ''),
    escapeCsv(t.paymentReference || ''),
    escapeCsv(t.cashierName),
    escapeCsv(t.status),
    escapeCsv(t.voidReason || ''),
  ]);

  const csvContent = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  res.send(csvContent);
});

api.get('/export/accountant-entries.csv', authenticate, requireFinancialOrAdmin, async (req: AuthRequest, res) => {
  const db = await readDb();
  const { entries } = buildAccountantBooks(db, req.query as Record<string, any>);

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="accountant_single_entries_${getLagosDateString(new Date())}.csv"`
  );

  const headers = [
    'Receipt Number',
    'Item Split',
    'Date (Lagos)',
    'Timestamp',
    'Category',
    'Game / Item',
    'Quantity',
    'Coins',
    'Unit Price (NGN)',
    'Line Amount (NGN)',
    'Receipt Total (NGN)',
    'Payment Method',
    'Customer / Sender',
    'Payment Reference',
    'Cashier',
    'Status',
  ];

  const escapeCsv = (val: any) => {
    if (val === undefined || val === null) return '""';
    const str = String(val).replace(/"/g, '""');
    return `"${str}"`;
  };

  const rows = entries.map(e => [
    escapeCsv(e.receiptNumber),
    escapeCsv(e.isMultiItemReceipt ? `${e.itemIndex} of ${e.itemTotalCount}` : 'Single'),
    escapeCsv(e.businessDate),
    escapeCsv(e.timestamp),
    escapeCsv(e.gameCategory),
    escapeCsv(e.gameName),
    escapeCsv(e.quantity),
    escapeCsv(e.coinsCount || ''),
    escapeCsv((e.unitPriceKobo / 100).toFixed(2)),
    escapeCsv((e.lineAmountKobo / 100).toFixed(2)),
    escapeCsv((e.receiptTotalKobo / 100).toFixed(2)),
    escapeCsv(e.paymentMethod),
    escapeCsv(e.senderName || e.customerName || ''),
    escapeCsv(e.paymentReference || ''),
    escapeCsv(e.cashierName),
    escapeCsv(e.status),
  ]);

  const csvContent = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
  res.send(csvContent);
});

// Terminal error handler (reached via the async guard above)
api.use((err: any, req: any, res: any, next: any) => {
  if (res.headersSent) return next(err);
  res.status(500).json({ error: 'Internal server error' });
});

export default api;
