import { expensePayments, validateExpensePayerState } from '../utils/payments.js';
import { db, serverTimestamp } from '../firebase.js';
import { collection, doc, getDocs, getDocsFromServer, getDoc, getDocFromServer, addDoc, updateDoc, deleteDoc, query, where, runTransaction } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { resolvePermissions, clearPermissionsCache } from '../utils/permissions.js';
import { expenseUnlockId } from '../utils/paidExpenseGuard.js';
import { fetchPaidUnlock, paidLockRef, paidUnlockRef } from '../settlement/paidUnlocks.js';
import { toThbMinor, calculateNetTotal, getCurrencyDecimals, toMinor } from '../utils/currency.js';
import { validateAllocations } from '../utils/split.js';
import { normalizeCategory } from '../utils/categories.js';
import { cachedRead, cacheInvalidate, cacheForget, cacheSet, persistSet } from '../utils/datacache.js';
import { notifyExpenseCreated } from '../notifications/index.js';

/** Every expense of the trip, cached per trip (stale-while-revalidate). */
async function loadAllExpensesUncached(tripId) {
  // Read the entire collection. A silent cap here also corrupts settlement totals.
  const snap = await getDocs(collection(db, `trips/${tripId}/expenses`));
  return snap.docs
    .map(d => ({ id: d.id, ...d.data() }))
    .filter(e => e.status !== 'voided')
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(a.id).localeCompare(String(b.id)));
}

/** Page through the full cached list using a numeric offset, including filters. */
export async function fetchExpenses(tripId, { filters = {}, pageSize = 20, lastDoc = null } = {}) {
  if (!db) throw new Error('DB not ready');
  const all = applyFilters(await fetchAllExpenses(tripId), filters);
  const offset = Number.isInteger(lastDoc) && lastDoc > 0 ? lastDoc : 0;
  const size = Math.max(1, Math.floor(Number(pageSize) || 20));
  return { items: all.slice(offset, offset + size), lastDoc: offset + size < all.length ? offset + size : null, fromCache: true };
}

function applyFilters(items, filters = {}) {
  let out = items;
  if (filters.category) out = out.filter(e => e.category === filters.category);
  if (filters.payerId) out = out.filter(e => expensePayments(e).some(p => p.memberId === filters.payerId));
  if (filters.currency) out = out.filter(e => e.currency === filters.currency);
  if (filters.kind === 'estimated') out = out.filter(e => e.isEstimated);
  if (filters.kind === 'actual') out = out.filter(e => !e.isEstimated);
  return out;
}

/** Every expense of the trip (used by exports / dashboard summaries). v22: 5 min cache for faster menus. */
export async function fetchAllExpenses(tripId, { max = null, fresh = false } = {}) {
  if (!db) throw new Error('DB not ready');
  const key = `exps:full:${tripId}`;
  let list;
  if (fresh) {
    // Do not join a stale in-flight cache refresh: another device may have
    // written since it started, and settlement must use the read begun now.
    cacheForget(key);
    list = await loadAllExpensesUncached(tripId);
    cacheSet(key, list);
    persistSet(key, list);
  } else {
    list = await cachedRead(key, () => loadAllExpensesUncached(tripId), { maxAgeMs: 5 * 60 * 1000 });
  }
  return max && list.length > max ? list.slice(0, max) : list;
}

export async function getExpense(tripId, expenseId) {
  const cached = await fetchAllExpenses(tripId).catch(() => null);
  const hit = cached?.find(e => e.id === expenseId);
  if (hit) return hit;
  const snap = await getDoc(doc(db, `trips/${tripId}/expenses`, expenseId));
  if (!snap.exists()) throw new Error('ไม่พบรายการค่าใช้จ่ายนี้');
  return { id: snap.id, ...snap.data() };
}

/** A bill share selected as paid is locked from silent edits/deletion. Always check the server. */
export async function isExpenseMarkedPaid(tripId, expenseId) {
  if (!db) throw new Error('DB not ready');
  const snap = await getDocsFromServer(collection(db, `trips/${tripId}/transfers`));
  return snap.docs.some(d => Array.isArray(d.data().expenseIds) && d.data().expenseIds.includes(expenseId));
}

/** The message every locked paid-expense mutation fails with. */
export function paidExpenseLockedMessage(action = 'edit') {
  const th = action === 'delete' ? 'ลบ' : 'แก้ไข';
  const en = action === 'delete' ? 'delete' : 'edit';
  return `รายการนี้บันทึกว่าจ่ายแล้วและถูกล็อค — ${th}ได้ต่อเมื่อผู้ดูแลทริปกดอนุมัติคำขอก่อนเท่านั้น / This item is marked paid and locked; a trip admin must approve the request before it can be ${en}ed`;
}

async function callerIsTripAdmin(tripId, userId) {
  if (!userId) return false;
  try {
    // Security decision: never trust the 60 s permission cache here.
    clearPermissionsCache(tripId);
    let trip = null;
    try {
      const snap = await getDocsFromServer(doc(db, `trips/${tripId}`)).catch(() => null);
      // getDocsFromServer on a doc path is not a thing — fall back to getDoc below.
      void snap;
    } catch { /* ignore */ }
    try {
      const { getDocFromServer } = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
      const snap = await getDocFromServer(doc(db, `trips/${tripId}`));
      if (snap.exists()) trip = snap.data();
    } catch { /* member-role resolution below still works without the trip doc */ }
    const perms = await resolvePermissions(tripId, trip, userId);
    return Boolean(perms?.isAdmin);
  } catch {
    return false;
  }
}

/**
 * A bill share recorded as paid is locked. The mutation is allowed only when:
 *   - the expense is not paid at all, or
 *   - `paidUnlockId` names an admin-approved unlock for exactly this
 *     expense + action, spent by its requester (or by a trip admin), or
 *   - the legacy admin override is set **and** the caller really is a trip
 *     admin on the server (the boolean alone is never trusted — the UI's
 *     admin flow now always supplies an unlock id, so this is a backstop).
 * Always checks the server. Returns { paid, isAdmin } for the caller.
 */
async function assertExpenseMutationAllowed(tripId, expenseId, { action = 'edit', userId = null, allowPaidOverride = false, paidUnlockId = null } = {}) {
  if (!expenseId) return { paid: false, isAdmin: false };
  const paid = await isExpenseMarkedPaid(tripId, expenseId);
  if (!paid) return { paid: false, isAdmin: false };
  if (paidUnlockId) {
    const unlock = await fetchPaidUnlock(tripId, paidUnlockId).catch(() => null);
    const validShape = unlock
      && unlock.status === 'approved'
      && unlock.kind === 'expense'
      && unlock.action === action
      && unlock.expenseId === expenseId
      && paidUnlockId === expenseUnlockId(expenseId, action);
    if (validShape && unlock.requestedBy === userId) return { paid: true, isAdmin: false };
    if (validShape && await callerIsTripAdmin(tripId, userId)) return { paid: true, isAdmin: true };
    throw new Error(paidExpenseLockedMessage(action));
  }
  if (allowPaidOverride && await callerIsTripAdmin(tripId, userId)) {
    return { paid: true, isAdmin: true };
  }
  throw new Error(paidExpenseLockedMessage(action));
}

function buildPayload(data) {
  const decimals = getCurrencyDecimals(data.currency || 'THB');
  const currency = data.currency || 'THB';
  const rate = Number(data.thbRate) > 0 ? Number(data.thbRate) : 1;
  return {
    title: data.title,
    description: data.description || '',
    date: data.date,
    category: normalizeCategory(data.category),
    payerId: data.payerPending ? '' : (data.payerId || ''),
    payments: data.payerPending ? [] : expensePayments(data),
    payerPending: Boolean(data.payerPending),
    splitMethod: data.splitMethod || 'unequal',
    splitIncludesVatSc: data.splitIncludesVatSc !== false,
    splitInputs: data.splitInputs || null,
    allocations: data.allocations,
    subtotalMinor: data.subtotalMinor,
    discountMinor: data.discountMinor || 0,
    serviceMinor: data.serviceMinor || 0,
    taxMinor: data.taxMinor || 0,
    cardFeeMinor: data.cardFeeMinor || 0,
    cardFeePercent: data.cardFeePercent || 0,
    netTotalMinor: data.netTotalMinor,
    currency,
    exchangeRate: rate,
    baseCurrency: data.baseCurrency || 'THB',
    convertedMinor: data.convertedMinor ?? data.netTotalMinor,
    paymentMethod: data.paymentMethod || 'cash',
    // Which card was used — the settlement groups spending per card.
    cardName: String(data.cardName || '').trim(),
    cardId: data.cardId || null,
    itineraryItemId: data.itineraryItemId || null,
    reservationId: data.reservationId || null,
    receiptUrl: data.receiptUrl || '',
    // Optional receipt photo (Storage URL or an inlined data-URL image).
    receiptImage: data.receiptImage || '',
    receiptStorage: data.receiptStorage || '',
    receiptNames: data.receiptNames || [],
    status: data.status || 'active',
    isEstimated: !!data.isEstimated,
    estimatedMinor: data.isEstimated ? (data.netTotalMinor || 0) : 0,
    actualMinor: data.isEstimated ? 0 : (data.netTotalMinor || 0),
    budgetCategory: data.budgetCategory || data.category || '',
    thbRate: rate,
    thbMinor: toThbMinor(data.netTotalMinor || 0, currency, rate),
    notes: data.notes || '',
    source: data.source || 'manual',
    createdByName: data.createdByName || '',
    updatedByName: data.updatedByName || '',
    _decimals: decimals,
    _currency: currency
  };
}

export async function addExpense(tripId, data, userId, by = null) {
  if (!db) throw new Error('DB not ready');
  if (!userId) throw new Error('User not authenticated');

  const net = data.netTotalMinor != null && data.netTotalMinor > 0
    ? data.netTotalMinor
    : calculateNetTotal({
      subtotalMinor: data.subtotalMinor,
      discountMinor: data.discountMinor || 0,
      serviceMinor: data.serviceMinor || 0,
      taxMinor: data.taxMinor || 0,
      cardFeeMinor: data.cardFeeMinor || 0,
      cardFeePercent: data.cardFeePercent || 0
    });
  if (!net) throw new Error('ยอดรวมต้องมากกว่า 0');
  const valid = validateAllocations(net, data.allocations);
  if (!valid.valid) throw new Error(valid.error);

  if (!validateExpensePayerState(net, expensePayments({ ...data, netTotalMinor: net }), data)) {
    throw new Error(data.payerPending && !data.isEstimated
      ? 'รายการที่ยังไม่ระบุเจ้าภาพต้องเป็นรายการประมาณการ'
      : 'ยอดผู้จ่ายรวมต้องเท่ากับยอดสุทธิ');
  }
  const payload = buildPayload({ ...data, netTotalMinor: net });
  delete payload._decimals; delete payload._currency;
  const authorName = by?.displayName || by?.email || '';
  const ref = await addDoc(collection(db, `trips/${tripId}/expenses`), {
    ...payload,
    createdBy: userId,
    updatedBy: userId,
    createdByName: authorName,
    updatedByName: authorName,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    version: 1
  });
  if (data.lineItems?.length) {
    for (const line of data.lineItems) {
      await addDoc(collection(db, `trips/${tripId}/expenses/${ref.id}/lineItems`), line);
    }
  }
  invalidateExpenses(tripId);
  // 🔔 “บันทึกค่าใช้จ่ายแล้ว” — tell the rest of the trip (in-app bell + Web Push).
  // Fire-and-forget: a notification problem must never fail the save.
  notifyExpenseCreated(tripId, {
    expense: { id: ref.id, ...payload, netTotalMinor: net },
    author: { id: userId, name: authorName }
  }).catch(() => {});
  return ref.id;
}

export async function updateExpense(tripId, expenseId, updates, userId, by = null, { allowPaidOverride = false, paidUnlockId = null } = {}) {
  const gate = await assertExpenseMutationAllowed(tripId, expenseId, { action: 'edit', userId, allowPaidOverride, paidUnlockId });
  const ref = doc(db, `trips/${tripId}/expenses`, expenseId);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error('ไม่พบรายการนี้');
  const existing = snap.data();
  const merged = { ...existing, ...updates };
  const decimals = getCurrencyDecimals(merged.currency || 'THB');
  merged.netTotalMinor = merged.netTotalMinor != null && updates.netTotalMinor != null
    ? merged.netTotalMinor
    : calculateNetTotal({
      subtotalMinor: merged.subtotalMinor || 0,
      discountMinor: merged.discountMinor || 0,
      serviceMinor: merged.serviceMinor || 0,
      taxMinor: merged.taxMinor || 0,
      cardFeeMinor: merged.cardFeeMinor || 0,
      cardFeePercent: merged.cardFeePercent || 0
    });
  if (merged.allocations) {
    const v = validateAllocations(merged.netTotalMinor, merged.allocations);
    if (!v.valid) throw new Error(v.error);
  }
  if (!validateExpensePayerState(merged.netTotalMinor, expensePayments(merged), merged)) {
    throw new Error(merged.payerPending && !merged.isEstimated
      ? 'รายการที่ยังไม่ระบุเจ้าภาพต้องเป็นรายการประมาณการ'
      : 'ยอดผู้จ่ายรวมต้องเท่ากับยอดสุทธิ');
  }
  const rate = Number(merged.thbRate) > 0 ? Number(merged.thbRate) : 1;
  const payload = {
    ...updates,
    payerPending: Boolean(merged.payerPending),
    ...(merged.payerPending ? { payerId: '', payments: [] } : {}),
    netTotalMinor: merged.netTotalMinor,
    category: normalizeCategory(merged.category),
    thbRate: rate,
    thbMinor: toThbMinor(merged.netTotalMinor, merged.currency || 'THB', rate),
    estimatedMinor: merged.isEstimated ? merged.netTotalMinor : 0,
    actualMinor: merged.isEstimated ? 0 : merged.netTotalMinor,
    updatedBy: userId,
    updatedByName: by?.displayName || by?.email || merged.updatedByName || '',
    updatedAt: serverTimestamp(),
    version: (merged.version || 0) + 1,
    _decimals: decimals
  };
  delete payload._decimals;
  await updateDoc(ref, payload);
  invalidateExpenses(tripId);
  return merged.netTotalMinor;
}

function invalidateExpenses(tripId) {
  cacheForget(`exps:full:${tripId}`);
}

/**
 * Drop the cached expense list for a trip. Used by the itinerary module too —
 * saving a place can create/update/remove its linked estimate expense.
 */
export function invalidateExpensesCache(tripId) {
  invalidateExpenses(tripId);
}

/** Soft delete — keeps history/audit intact (works with the current rules). */
/**
 * A deleted or voided expense no longer belongs to its booking or its plan place: both stop
 * pointing at it (best effort; the booking and the place themselves are not touched).
 */
async function releaseBookingLink(tripId, expenseId) {
  // Whatever points at this expense (a booking or a plan place) must stop pointing at it.
  // Matched by the other side's field, so a one-sided link is cleared too.
  try {
    const bookings = await getDocs(query(collection(db, `trips/${tripId}/reservations`), where('expenseId', '==', expenseId)));
    await Promise.all(bookings.docs.map(d => updateDoc(doc(db, `trips/${tripId}/reservations`, d.id), { expenseId: null })));
  } catch (err) { console.warn('[Expenses] booking unlink failed', err?.message); }
  try {
    const items = await getDocs(query(collection(db, `trips/${tripId}/itineraryItems`), where('expenseId', '==', expenseId)));
    await Promise.all(items.docs.map(d => updateDoc(doc(db, `trips/${tripId}/itineraryItems`, d.id), { expenseId: null })));
    if (items.docs.length) cacheInvalidate(`itin:${tripId}`);   // the itinerary is cached per trip
  } catch (err) { console.warn('[Expenses] plan unlink failed', err?.message); }
}

export async function voidExpense(tripId, expenseId, userId) {
  await releaseBookingLink(tripId, expenseId);
  await updateDoc(doc(db, `trips/${tripId}/expenses`, expenseId), {
    status: 'voided',
    voidedAt: serverTimestamp(),
    updatedBy: userId,
    updatedAt: serverTimestamp()
  });
  invalidateExpenses(tripId);
}

/**
 * Delete an expense. Tries a hard delete first; if the deployed rules still
 * forbid it, falls back to voiding so the UI always succeeds.
 * @returns {'deleted'|'voided'}
 */
export async function deleteExpense(tripId, expenseId, userId, { allowPaidOverride = false, paidUnlockId = null } = {}) {
  const gate = await assertExpenseMutationAllowed(tripId, expenseId, { action: 'delete', userId, allowPaidOverride, paidUnlockId });
  await releaseBookingLink(tripId, expenseId);
  const ref = doc(db, `trips/${tripId}/expenses`, expenseId);
  // Best-effort cleanup of line items
  try {
    const lines = await getDocs(collection(db, `trips/${tripId}/expenses/${expenseId}/lineItems`));
    for (const l of lines.docs) { try { await deleteDoc(l.ref); } catch {} }
  } catch {}
  if (gate.paid) {
    // Locked paid expense: the delete, the unlock consumption and the lock
    // removal commit together — or not at all. No void fallback (voiding
    // would just be another locked edit), and no delete without an approval.
    if (!paidUnlockId) throw new Error(paidExpenseLockedMessage('delete'));
    const unlockRef = paidUnlockRef(tripId, paidUnlockId);
    const lockRef = paidLockRef(tripId, expenseId);
    try {
      await runTransaction(db, async (tx) => {
        const [unlockSnap, expenseSnap] = await Promise.all([tx.get(unlockRef), tx.get(ref)]);
        const u = unlockSnap.exists() ? unlockSnap.data() : null;
        if (!u || u.status !== 'approved' || u.kind !== 'expense' || u.action !== 'delete' || u.expenseId !== expenseId) {
          throw new Error(paidExpenseLockedMessage('delete'));
        }
        if (!expenseSnap.exists()) throw new Error('ไม่พบรายการนี้');
        tx.delete(ref);
        tx.update(unlockRef, {
          status: 'consumed', consumedBy: userId || null,
          consumedAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
        tx.delete(lockRef);
      });
    } catch (err) {
      if (err?.code === 'permission-denied') throw new Error(paidExpenseLockedMessage('delete'));
      throw err;
    }
    invalidateExpenses(tripId);
    return 'deleted';
  }
  try {
    await deleteDoc(ref);
    invalidateExpenses(tripId);
    return 'deleted';
  } catch (e) {
    console.warn('[Expenses] hard delete blocked, voiding instead:', e?.code || e?.message);
    await voidExpense(tripId, expenseId, userId, { allowPaidOverride, paidUnlockId });
    return 'voided';
  }
}

/* ---------------- Backwards compatible helpers ---------------- */

export async function exportExpensesToJson(tripId) {
  const snap = await getDocs(collection(db, `trips/${tripId}/expenses`));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

export async function importExpensesFromJson(tripId, expenses, userId) {
  if (!Array.isArray(expenses)) throw new TypeError('expenses must be an array');
  if (expenses.length === 0) return 0;

  const { writeBatch } = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
  let batch = writeBatch(db);
  let writesInBatch = 0;
  let count = 0;
  for (const exp of expenses) {
    const { id, _row, ...data } = exp;
    const ref = doc(collection(db, `trips/${tripId}/expenses`));
    const net = data.netTotalMinor || calculateNetTotal({
      subtotalMinor: data.subtotalMinor || 0,
      discountMinor: data.discountMinor || 0,
      serviceMinor: data.serviceMinor || 0,
      taxMinor: data.taxMinor || 0
    });
    const rate = Number(data.thbRate) > 0 ? Number(data.thbRate) : 1;
    batch.set(ref, {
      ...data,
      category: normalizeCategory(data.category),
      netTotalMinor: net,
      thbRate: rate,
      thbMinor: toThbMinor(net, data.currency || 'THB', rate),
      status: data.status || 'active',
      isEstimated: !!data.isEstimated,
      createdBy: userId,
      updatedBy: userId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      version: 1,
      source: data.source || 'import'
    });
    count++;
    writesInBatch++;
    if (writesInBatch === 400) {
      await batch.commit();
      batch = writeBatch(db);
      writesInBatch = 0;
    }
  }
  if (writesInBatch > 0) await batch.commit();
  invalidateExpenses(tripId);
  return count;
}

export function sumExpenses(expenses = [], { estimatedOnly = null } = {}) {
  return expenses.reduce((sum, e) => {
    if (estimatedOnly === true && !e.isEstimated) return sum;
    if (estimatedOnly === false && e.isEstimated) return sum;
    return sum + (e.netTotalMinor || 0);
  }, 0);
}

export function amountToMinorFor(amount, currency = 'THB') {
  return toMinor(amount, getCurrencyDecimals(currency));
}

/** Bulk create expenses (Excel/CSV/JSON import). */
export async function bulkCreateExpenses(tripId, expenses, userId, { onProgress } = {}) {
  if (!expenses?.length) return 0;
  const { writeBatch } = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
  let batch = writeBatch(db);
  let n = 0;
  for (const exp of expenses) {
    const { _row, id, _decimals, _currency, ...data } = exp;
    const ref = doc(collection(db, `trips/${tripId}/expenses`));
    const net = data.netTotalMinor || calculateNetTotal({
      subtotalMinor: data.subtotalMinor || 0,
      discountMinor: data.discountMinor || 0,
      serviceMinor: data.serviceMinor || 0,
      taxMinor: data.taxMinor || 0
    });
    const rate = Number(data.thbRate) > 0 ? Number(data.thbRate) : 1;
    batch.set(ref, {
      ...data,
      category: normalizeCategory(data.category),
      netTotalMinor: net,
      thbRate: rate,
      thbMinor: toThbMinor(net, data.currency || 'THB', rate),
      status: 'active',
      isEstimated: !!data.isEstimated,
      createdBy: userId,
      updatedBy: userId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      version: 1,
      source: 'import'
    });
    n++;
    if (n % 400 === 0) { await batch.commit(); batch = writeBatch(db); }
    onProgress?.(n, expenses.length);
  }
  if (n % 400 !== 0) await batch.commit();
  invalidateExpenses(tripId);
  return n;
}
