import { db, serverTimestamp } from '../firebase.js';
import { notifyExpenseCreated } from '../notifications/index.js';
import { cachedRead, cacheInvalidate, cacheForget } from '../utils/datacache.js';
import { invalidateExpensesCache } from '../expenses/index.js';
import { collection, doc, getDocs, getDoc, addDoc, updateDoc, deleteDoc, writeBatch, query, where, orderBy, limit, onSnapshot } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { recalculateSchedule, detectOverlaps, validateItineraryItem } from '../utils/scheduling.js';
import { dayjs } from '../utils/date.js';
import { toThbMinor, toMinor, getCurrencyDecimals, calculateNetTotal, resolveTripThbRate } from '../utils/currency.js';
import { splitEqual } from '../utils/split.js';
import { stayNights as computeStayNights } from '../utils/stays.js';
import { planPayerFields } from '../utils/payments.js';

/* ------------------------------------------------------------------ *
 * Estimate → expense bridging (item cost flows into the expense book)
 * ------------------------------------------------------------------ */

export const ESTIMATE_CATEGORY_IDS = ['stay', 'ticket', 'transport', 'food', 'activity', 'shopping', 'insurance', 'fee', 'general'];

function normalizeCoordString(value) {
  if (!value) return '';
  if (typeof value === 'object' && value.lat != null) return `${value.lat},${value.lng}`;
  return String(value).trim();
}

/** Find an expense that was auto-created from this itinerary item. */
export async function findLinkedExpense(tripId, itemId) {
  if (!db || !itemId) return null;
  try {
    const q = query(collection(db, `trips/${tripId}/expenses`), where('itineraryItemId', '==', itemId), limit(5));
    const snap = await getDocs(q);
    const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    return docs.find(e => e.source === 'itinerary-estimate') || docs[0] || null;
  } catch (e) {
    console.warn('[Itinerary] linked expense lookup failed', e?.message);
    return null;
  }
}

export function buildEstimateExpensePayload(item, { trip = null, payerId = null, members = [] } = {}) {
  const currency = item.estimateCurrency || trip?.baseCurrency || 'THB';
  const decimals = getCurrencyDecimals(currency);
  const amountMinor = item.estimateMinor != null && !item.estimateAmount
    ? Math.round(item.estimateMinor)
    : toMinor(item.estimateAmount || 0, decimals);
  const shareIds = (item.estimateShareWith && item.estimateShareWith.length)
    ? item.estimateShareWith
    : (members.length ? members.map(m => m.id) : []);
  // "ยังไม่ระบุเจ้าภาพ" — a planned estimate nobody has volunteered to front yet.
  // It stays OUT of balances/receipts until a real payer is assigned, instead of
  // silently pinning the bill on the admin or the first member.
  const pending = item.estimatePayerPending === true || item.estimatePayerId === '__pending';
  const finalPayer = pending ? null : (payerId || item.estimatePayerId || shareIds[0] || null);
  const targets = shareIds.length ? shareIds : (finalPayer ? [finalPayer] : []);
  const allocations = targets.length ? splitEqual(amountMinor, targets) : [];
  // Rate for the estimate's OWN currency (trip base rate, extra trip currency
  // rates, then known snapshots) — falls back to 1 only when nothing is known.
  const resolvedRate = resolveTripThbRate(trip, [], currency);
  const thbRate = resolvedRate > 0 ? resolvedRate : 1;
  const netTotalMinor = calculateNetTotal({ subtotalMinor: amountMinor });
  const stayNightsCount = computeStayNights(item);
  return {
    title: item.title || 'ประมาณการ',
    description: item.description || (item.address ? `ประมาณการจากแผน: ${item.address}` : 'ประมาณการจากแผนการเดินทาง'),
    date: item.date,
    category: item.estimateCategory || 'general',
    payerId: finalPayer,
    payerPending: !finalPayer,
    payments: finalPayer ? [{ memberId: finalPayer, amountMinor: netTotalMinor }] : [],
    allocations,
    subtotalMinor: netTotalMinor,
    discountMinor: 0,
    serviceMinor: 0,
    taxMinor: 0,
    cardFeeMinor: 0,
    cardFeePercent: 0,
    netTotalMinor,
    currency,
    exchangeRate: thbRate,
    baseCurrency: trip?.baseCurrency || 'THB',
    convertedMinor: toThbMinor(netTotalMinor, currency, thbRate),
    paymentMethod: 'cash',
    cardId: null,
    itineraryItemId: item.id || null,
    receiptUrl: '',
    status: 'active',
    isEstimated: true,
    estimatedMinor: netTotalMinor,
    actualMinor: 0,
    budgetCategory: item.estimateCategory || 'general',
    thbRate,
    thbMinor: toThbMinor(netTotalMinor, currency, thbRate),
    source: 'itinerary-estimate',
    notes: item.notes || '',
    stayCheckIn: item.stayCheckIn || '',
    stayCheckOut: item.stayCheckOut || '',
    stayNights: stayNightsCount
  };
}

/**
 * Fields the expense book owns that the plan knows nothing about. When the plan
 * rewrites its linked expense, these are copied over and the money is recomputed,
 * so “แก้ไขสถานที่” can never erase a discount, a VAT line, a second payer or a
 * receipt that was entered through the (shared) expense form.
 */
const EXPENSE_EXTRAS = [
  'discountMinor', 'serviceMinor', 'taxMinor', 'cardFeeMinor', 'cardFeePercent',
  'payments', 'splitMethod', 'splitIncludesVatSc', 'splitInputs',
  'paymentMethod', 'cardId', 'cardName',
  'receiptUrl', 'receiptImage', 'receiptStorage', 'notes'
];

/**
 * The plan card's payer fields, read from the expense that is actually saved:
 * every payer (v26), the first one as the single-payer field, and the pending flag.
 * Written back to the place after every sync, so the card never shows one payer
 * for a bill that several people fronted.
 */
function carryOverExpenseExtras(payload, existing = {}) {
  for (const key of EXPENSE_EXTRAS) {
    if (existing[key] !== undefined) payload[key] = existing[key];
  }
  // The plan's estimate is a single amount: it takes over the SUBTOTAL and the
  // extras stay, so the net total (and every share) still adds up.
  const net = calculateNetTotal({
    subtotalMinor: payload.subtotalMinor,
    discountMinor: payload.discountMinor,
    serviceMinor: payload.serviceMinor,
    taxMinor: payload.taxMinor,
    cardFeeMinor: payload.cardFeeMinor,
    cardFeePercent: payload.cardFeePercent
  });
  payload.netTotalMinor = net;
  const rate = Number(payload.thbRate) > 0 ? Number(payload.thbRate) : 1;
  payload.thbRate = rate;
  payload.thbMinor = toThbMinor(net, payload.currency, rate);
  payload.convertedMinor = payload.thbMinor;
  payload.estimatedMinor = net;

  // Shares: keep the split SHAPE that the expense book had (equal or a custom
  // one) whenever the same people are involved — only the amounts are re-fitted.
  const existingAlloc = Array.isArray(existing.allocations) ? existing.allocations : [];
  const nextIds = (payload.allocations || []).map(a => a.memberId);
  const samePeople = existingAlloc.length === nextIds.length
    && existingAlloc.every(a => nextIds.includes(a.memberId));
  payload.allocations = refitAmounts(samePeople ? existingAlloc : payload.allocations, net);
  if (!payload.allocations.length && nextIds.length) payload.allocations = splitEqual(net, nextIds);

  // Payers: likewise, several people can have fronted the bill — keep them all.
  if (Array.isArray(payload.payments) && payload.payments.length) {
    payload.payments = refitAmounts(payload.payments, net);
    payload.payerId = payload.payments[0].memberId;
  }
  return payload;
}

/** Re-fit a list of {memberId, amountMinor} to a new total, keeping proportions. */
function refitAmounts(list = [], totalMinor = 0) {
  const source = (list || []).filter(a => a && a.memberId);
  if (!source.length) return [];
  const oldTotal = source.reduce((n, a) => n + (Number(a.amountMinor) || 0), 0);
  if (!oldTotal || oldTotal === totalMinor) {
    return source.map((a, i) => ({ ...a, amountMinor: i === source.length - 1 ? totalMinor : Math.round((Number(a.amountMinor) || 0) * (totalMinor / (oldTotal || 1))) }));
  }
  let allocated = 0;
  return source.map((a, i, arr) => {
    const share = i === arr.length - 1
      ? Math.max(0, totalMinor - allocated)
      : Math.max(0, Math.round(((Number(a.amountMinor) || 0) * totalMinor) / oldTotal));
    allocated += share;
    return { ...a, amountMinor: share };
  });
}

/**
 * Create / update / remove the estimated expense linked to an itinerary item.
 * This is what makes itinerary costs show up automatically in the expense book.
 */
async function syncItineraryExpenseInner(tripId, item, options = {}) {
  if (!db) return null;
  // This writes into the expense book, so the cached expense list must go.
  invalidateExpensesCache(tripId);
  const { userId, trip = null, members = [], remove = false } = options;
  const existing = await findLinkedExpense(tripId, item.id);

  const hasEstimate = !remove && Number(item.estimateAmount) > 0;
  if (!hasEstimate) {
    // A booking paid for this place: that expense is real spending now. Keep it and only
    // detach it from the plan, because the booking still points at it.
    if (existing?.reservationId) {
      try { await updateDoc(doc(db, `trips/${tripId}/expenses`, existing.id), { itineraryItemId: null, source: null, updatedAt: serverTimestamp() }); }
      catch (e) { console.warn('[Itinerary] could not detach booking expense', e?.message); }
      return null;
    }
    if (existing) {
      try { await deleteDoc(doc(db, `trips/${tripId}/expenses`, existing.id)); }
      catch (e) {
        console.warn('[Itinerary] could not delete linked estimate, voiding instead', e?.message);
        try { await updateDoc(doc(db, `trips/${tripId}/expenses`, existing.id), { status: 'voided', updatedBy: userId, updatedAt: serverTimestamp() }); } catch {}
      }
    }
    return null;
  }

  const payload = buildEstimateExpensePayload({ ...item }, { trip, payerId: item.estimatePayerId, members });
  if (existing) {
    // The expense book may know MORE than the plan does: a discount, VAT/Service,
    // several payers, a card, a receipt, a hand-made split. Editing the place must
    // not silently wipe any of it — so those fields are carried over and the net
    // total is recomputed on top of the (possibly edited) subtotal.
    carryOverExpenseExtras(payload, existing);
    await updateDoc(doc(db, `trips/${tripId}/expenses`, existing.id), {
      ...payload,
      createdBy: existing.createdBy || userId,
      updatedBy: userId,
      updatedAt: serverTimestamp()
    });
    await writePlanPayers(tripId, item.id, payload);
    return existing.id;
  }
  const ref = await addDoc(collection(db, `trips/${tripId}/expenses`), {
    ...payload,
    createdBy: userId,
    updatedBy: userId,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  await writePlanPayers(tripId, item.id, payload);
  // 🔔 a place with an estimated cost creates a real (estimated) expense row —
  // the trip hears about it like any other expense.
  notifyExpenseCreated(tripId, {
    expense: { id: ref.id, ...payload, date: payload.date || item.date },
    author: { id: userId, name: '' }
  }).catch(() => {});
  return ref.id;
}

async function writePlanPayers(tripId, itemId, expense) {
  if (!itemId) return;
  try {
    await updateDoc(doc(db, `trips/${tripId}/itineraryItems`, itemId), planPayerFields(expense));
  } catch (e) { console.warn('[Itinerary] could not write payers back to the place', e?.message); }
}

/* ------------------------------------------------------------------ *
 * Realtime / fetch
 * ------------------------------------------------------------------ */

function mapDoc(d) {
  const data = d.data();
  return {
    id: d.id,
    ...data,
    startAt: data.startAt?.toDate?.() || data.startAt,
    endAt: data.endAt?.toDate?.() || data.endAt
  };
}

export function subscribeItinerary(tripId, day, callback) {
  if (!db) return () => {};
  let q = query(collection(db, `trips/${tripId}/itineraryItems`), orderBy('order', 'asc'));
  if (day) q = query(collection(db, `trips/${tripId}/itineraryItems`), where('date', '==', day), orderBy('order', 'asc'));
  return onSnapshot(q, snap => callback(snap.docs.map(mapDoc)), err => console.warn('subscribeItinerary error', err));
}

function invalidateItinerary(tripId) {
  cacheForget(`itin:${tripId}`);
}

async function loadItineraryUncached(tripId) {
  try {
    const q = query(collection(db, `trips/${tripId}/itineraryItems`), orderBy('order', 'asc'));
    const snap = await getDocs(q);
    return snap.docs.map(mapDoc);
  } catch (e) {
    if (e?.code === 'failed-precondition' || /index/i.test(e?.message || '')) {
      const snap = await getDocs(collection(db, `trips/${tripId}/itineraryItems`));
      return snap.docs.map(mapDoc).sort((a, b) => (a.order || 0) - (b.order || 0));
    }
    throw e;
  }
}

/**
 * Itinerary items of a trip (optionally one day). Cached per trip with
 * stale-while-revalidate so the itinerary menu opens without a round trip.
 */
export async function fetchItinerary(tripId, dateStr = null, { fresh = false } = {}) {
  if (!db) throw new Error('DB not ready');
  const key = `itin:${tripId}`;
  if (fresh) cacheForget(key);
  const items = await cachedRead(key, () => loadItineraryUncached(tripId), { maxAgeMs: 60 * 1000 });
  return dateStr ? items.filter(i => i.date === dateStr) : items;
}

export async function getItineraryItem(tripId, itemId) {
  const snap = await getDoc(doc(db, `trips/${tripId}/itineraryItems`, itemId));
  if (!snap.exists()) throw new Error('ไม่พบแผนนี้');
  return mapDoc(snap);
}

/* ------------------------------------------------------------------ *
 * Create / update / delete
 * ------------------------------------------------------------------ */

async function addItineraryItemInner(tripId, data, userId) {
  const validation = validateItineraryItem(data);
  if (!validation.valid) throw new Error(validation.errors.join(', '));
  const existing = await fetchItinerary(tripId, data.date);
  const maxOrder = existing.reduce((m, i) => Math.max(m, i.order || 0), -1);
  const duration = Number(data.durationMinutes) || 60;
  const payload = {
    title: data.title,
    description: data.description || '',
    date: data.date,
    startAt: data.startAt,
    durationMinutes: duration,
    endAt: dayjs(data.startAt).add(duration, 'minute').toDate(),
    order: maxOrder + 1,
    category: data.category || 'general',
    address: data.address || '',
    coordinates: normalizeCoordString(data.coordinates),
    googleMapsUrl: data.googleMapsUrl || '',
    imageUrl: data.imageUrl || '',
    imageUrls: data.imageUrls || [],
    notes: data.notes || '',
    status: data.status || 'planned',
    // Sub-groups (ทีม) that go to this place — “แต่ละสถานที่มีกลุ่มไหนไปบ้าง”.
    // Optional on every write, so older documents stay valid as an empty list.
    groupIds: (Array.isArray(data.groupIds) ? data.groupIds : []).filter(Boolean).map(String),
    expenseId: data.expenseId || null,
    estimateAmount: data.estimateAmount || 0,
    estimateCurrency: data.estimateCurrency || '',
    estimateCategory: data.estimateCategory || '',
    estimatePayerId: data.estimatePayerId || '',
    estimatePayerPending: data.estimatePayerPending === true,
    estimateShareWith: data.estimateShareWith || [],
    estimateAutoAdd: data.estimateAutoAdd !== false,
    stayCheckIn: data.stayCheckIn || '',
    stayCheckOut: data.stayCheckOut || '',
    createdBy: userId,
    updatedBy: userId,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    version: 1
  };
  const ref = await addDoc(collection(db, `trips/${tripId}/itineraryItems`), payload);
  return ref.id;
}

async function updateItineraryItemInner(tripId, itemId, updates, userId) {
  const ref = doc(db, `trips/${tripId}/itineraryItems`, itemId);
  let version = updates.version;
  if (version == null) {
    try { const snap = await getDoc(ref); version = snap.data()?.version || 0; } catch { version = 0; }
  }
  const clean = { ...updates };
  delete clean.id;
  delete clean.travelToNextMinutes; // Legacy data is retained but no longer edited or used.
  if (clean.groupIds != null) clean.groupIds = (Array.isArray(clean.groupIds) ? clean.groupIds : []).filter(Boolean).map(String);
  if (clean.coordinates != null) clean.coordinates = normalizeCoordString(clean.coordinates);
  if (clean.startAt && clean.durationMinutes != null) {
    clean.endAt = dayjs(clean.startAt).add(Number(clean.durationMinutes) || 0, 'minute').toDate();
  }
  await updateDoc(ref, {
    ...clean,
    updatedBy: userId,
    updatedAt: serverTimestamp(),
    version: Number(version || 0) + 1
  });
}

async function deleteItineraryItemInner(tripId, itemId) {
  const item = { id: itemId };
  try {
    const snap = await getDoc(doc(db, `trips/${tripId}/itineraryItems`, itemId));
    if (snap.exists()) Object.assign(item, snap.data());
  } catch {}
  await deleteDoc(doc(db, `trips/${tripId}/itineraryItems`, itemId));
  // A booking planned from this place must not keep pointing at a place that is gone.
  try {
    const linked = await getDocs(query(collection(db, `trips/${tripId}/reservations`), where('linkedItemId', '==', itemId)));
    await Promise.all(linked.docs.map(d => updateDoc(d.ref, { linkedItemId: null })));
  } catch (err) { console.warn('[Itinerary] booking unlink failed', err?.message); }
  // Remove the auto-created estimated expense as well
  try { await syncItineraryExpense(tripId, item, { remove: true }); } catch (e) { console.warn('linked estimate cleanup failed', e?.message); }
}

/** Save (create or update) + sync the linked estimated expense in one call. */
async function saveItineraryItemInner(tripId, data, userId, itemId = null, { trip = null, members = [] } = {}) {
  let id = itemId;
  if (itemId) {
    await updateItineraryItem(tripId, itemId, {
      ...data,
      estimateAmount: data.estimateAmount || 0,
      estimateCurrency: data.estimateCurrency || '',
      estimateCategory: data.estimateCategory || '',
      estimatePayerId: data.estimatePayerId || '',
      estimatePayerPending: data.estimatePayerPending === true,
      estimatePayerIds: (data.estimatePayerId && data.estimatePayerPending !== true) ? [data.estimatePayerId] : [],
      estimateShareWith: data.estimateShareWith || [],
      estimateAutoAdd: data.estimateAutoAdd !== false,
      stayCheckIn: data.stayCheckIn || '',
      stayCheckOut: data.stayCheckOut || ''
    }, userId);
  } else {
    id = await addItineraryItem(tripId, data, userId);
  }
  let expenseId = null;
  let syncError = null;
  try {
    expenseId = await syncItineraryExpense(tripId, { ...data, id }, { userId, trip, members, remove: data.estimateAutoAdd === false || !(Number(data.estimateAmount) > 0) });
    if (expenseId) {
      try { await updateDoc(doc(db, `trips/${tripId}/itineraryItems`, id), { expenseId, updatedAt: serverTimestamp() }); }
      catch (e) { throw new Error(`Could not link the estimate to the itinerary: ${e?.message || e}`); }
    }
  } catch (e) {
    syncError = e?.message || String(e);
    console.warn('[Itinerary] estimate sync failed', syncError);
  }
  return { id, expenseId, syncError };
}

async function batchUpdateScheduleInner(tripId, items, userId) {
  const batch = writeBatch(db);
  for (const item of items) {
    const ref = doc(db, `trips/${tripId}/itineraryItems`, item.id);
    batch.update(ref, {
      startAt: item.startAt,
      endAt: item.endAt,
      order: item.order,
      durationMinutes: item.durationMinutes,
      updatedBy: userId,
      updatedAt: serverTimestamp(),
      version: (item.version || 0) + 1
    });
  }
  await batch.commit();
}

/**
 * Re-chain the stops that follow an edited place, so a day never “jumps”:
 * the edited stop keeps the time the user typed, and every later stop starts
 * when the previous one ends. Visit order is untouched.
 */
async function rescheduleDayInner(tripId, dateStr, changedItemId, userId) {
  const items = await fetchItinerary(tripId, dateStr, { fresh: true });
  if (!items.length) return [];
  const ordered = [...items].sort((a, b) => (a.order || 0) - (b.order || 0));
  const anchorId = ordered.some(i => i.id === changedItemId) ? changedItemId : ordered[0].id;
  const recalculated = recalculateSchedule(ordered, anchorId, {});
  const before = new Map(ordered.map(i => [i.id, i]));
  const changed = recalculated.filter((it) => {
    const was = before.get(it.id);
    if (!was) return true;
    const at = (v) => (v ? new Date(v).getTime() : null);
    return at(was.startAt) !== at(it.startAt) || at(was.endAt) !== at(it.endAt);
  });
  if (changed.length) await batchUpdateScheduleInner(tripId, changed, userId);
  return recalculated;
}

async function reorderItineraryInner(tripId, dateStr, newOrderIds, userId) {
  const items = await fetchItinerary(tripId, dateStr);
  const map = new Map(items.map(i => [i.id, i]));
  const reordered = newOrderIds.map((id, idx) => ({ ...map.get(id), order: idx })).filter(i => i.id);
  const recalculated = recalculateSchedule(reordered, reordered[0]?.id, {});
  const overlaps = detectOverlaps(recalculated);
  await batchUpdateSchedule(tripId, recalculated, userId);
  return { items: recalculated, overlaps };
}

async function moveItemToDayInner(tripId, itemId, newDate, newOrder, userId) {
  await updateItineraryItem(tripId, itemId, { date: newDate, order: newOrder }, userId);
}

/** How many itinerary items already carry a cost estimate (dashboard stat). */
export function countEstimatedItems(items = []) {
  return items.filter(i => Number(i.estimateAmount) > 0).length;
}

/**
 * Bulk create itinerary items (Excel/CSV/JSON import).
 * Handles >450 rows by committing in batches.
 */
async function bulkCreateItineraryItemsInner(tripId, items, userId, { onProgress } = {}) {
  if (!items?.length) return { created: 0, expenseIds: [] };
  const { writeBatch } = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
  let batch = writeBatch(db);
  let n = 0;
  let created = 0;
  const createdItems = [];
  for (const it of items) {
    const ref = doc(collection(db, `trips/${tripId}/itineraryItems`));
    const duration = Number(it.durationMinutes) || 60;
    const { _row, travelToNextMinutes: _legacyTravel, ...rest } = it;
    batch.set(ref, {
      ...rest,
      durationMinutes: duration,
      endAt: dayjs(it.startAt).add(duration, 'minute').toDate(),
      order: n,
      status: it.status || 'planned',
      createdBy: userId,
      updatedBy: userId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      version: 1
    });
    createdItems.push({ ...it, id: ref.id });
    n++; created++;
    if (n % 400 === 0) { await batch.commit(); batch = writeBatch(db); }
    onProgress?.(created, items.length);
  }
  if (n % 400 !== 0) await batch.commit();
  return { created, items: createdItems };
}

/* ---------------------------------------------------------------- *
 * Public write API — every change drops the cached itinerary list.
 * ---------------------------------------------------------------- */

function withItineraryInvalidation(tripId, fn) {
  return Promise.resolve()
    .then(fn)
    .finally(() => { if (tripId) invalidateItinerary(tripId); });
}

export function addItineraryItem(tripId, data, userId) {
  return withItineraryInvalidation(tripId, () => addItineraryItemInner(tripId, data, userId));
}

export function updateItineraryItem(tripId, itemId, updates, userId) {
  return withItineraryInvalidation(tripId, () => updateItineraryItemInner(tripId, itemId, updates, userId));
}

export function deleteItineraryItem(tripId, itemId) {
  return withItineraryInvalidation(tripId, () => deleteItineraryItemInner(tripId, itemId));
}

export function saveItineraryItem(tripId, data, userId, itemId = null, options = {}) {
  return withItineraryInvalidation(tripId, () => saveItineraryItemInner(tripId, data, userId, itemId, options));
}

export function batchUpdateSchedule(tripId, items, userId) {
  return withItineraryInvalidation(tripId, () => batchUpdateScheduleInner(tripId, items, userId));
}

export function rescheduleDay(tripId, dateStr, changedItemId, userId) {
  return withItineraryInvalidation(tripId, () => rescheduleDayInner(tripId, dateStr, changedItemId, userId));
}

export function reorderItinerary(tripId, dateStr, newOrderIds, userId) {
  return withItineraryInvalidation(tripId, () => reorderItineraryInner(tripId, dateStr, newOrderIds, userId));
}

export function moveItemToDay(tripId, itemId, newDate, newOrder, userId) {
  return withItineraryInvalidation(tripId, () => moveItemToDayInner(tripId, itemId, newDate, newOrder, userId));
}

export function bulkCreateItineraryItems(tripId, items, userId, options = {}) {
  return withItineraryInvalidation(tripId, () => bulkCreateItineraryItemsInner(tripId, items, userId, options));
}

export function syncItineraryExpense(tripId, item, options = {}) {
  // Moving estimate money must refresh both caches.
  return withItineraryInvalidation(tripId, () => syncItineraryExpenseInner(tripId, item, options));
}
