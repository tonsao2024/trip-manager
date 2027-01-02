// Paid-record locks + admin-approved unlocks (เคลียร์บิล security).
//
//   trips/{tripId}/paidLocks/{expenseId}    written by recordTransfer (and
//                                           backfilled for legacy transfers)
//                                           the moment a bill share is paid.
//   trips/{tripId}/paidUnlocks/{unlockId}   one deterministic approval slot
//                                           per (target, action) — see
//                                           utils/paidExpenseGuard.js.
//
// A member who wants to edit/delete a locked expense, or undo a recorded
// transfer, files a `pending` request here. Only a trip admin may approve or
// reject it; the approved slot is then spent by the mutation itself
// (deleteTransfer / deleteExpense consume it in the same transaction, while
// multi-write expense edits consume it explicitly once the flow finishes).
// firestore.rules mirror every transition — see docs/PERMISSIONS.md.
import { db, serverTimestamp } from '../firebase.js';
import { collection, doc, getDocFromServer, getDocsFromServer, setDoc, updateDoc } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { expenseUnlockId, transferUnlockId } from '../utils/paidExpenseGuard.js';
import { cachedRead, cacheForget } from '../utils/datacache.js';
import { transferApprovalOf } from '../utils/settlement.js?v=6';

// The unlock/lock lists are panel data (the rules + server-side guards are the
// enforcement), so a short cache keeps menu switches cheap — the same trade
// fetchAllExpenses makes. Every mutation below forgets the key, and the
// approval gate itself always reads the single slot from the server.
const UNLOCKS_CACHE_MS = 30000;
const unlocksCacheKey = (tripId) => `pu-unlocks:${tripId}`;
const locksCacheKey = (tripId) => `pu-locks:${tripId}`;
export function forgetPaidUnlockCaches(tripId) {
  cacheForget(unlocksCacheKey(tripId));
  cacheForget(locksCacheKey(tripId));
}

const unlocksCol = (tripId) => collection(db, `trips/${tripId}/paidUnlocks`);
const locksCol = (tripId) => collection(db, `trips/${tripId}/paidLocks`);
export const paidUnlockRef = (tripId, unlockId) => doc(db, `trips/${tripId}/paidUnlocks/${unlockId}`);
export const paidLockRef = (tripId, expenseId) => doc(db, `trips/${tripId}/paidLocks/${expenseId}`);

/** Old deployed rules have no `paidUnlocks`/`paidLocks` match yet — say so plainly. */
function deployHint(err) {
  if (err?.code === 'permission-denied') {
    return new Error('ยังไม่ได้ deploy Firestore Rules ใหม่ (paid locks) จึงใช้คำขออนุมัติไม่ได้ — deploy ด้วย: firebase deploy --only firestore:rules / Deploy the new Firestore rules (paid locks) first');
  }
  return err;
}

export async function fetchPaidUnlock(tripId, unlockId) {
  if (!db || !unlockId) return null;
  const snap = await getDocFromServer(paidUnlockRef(tripId, unlockId));
  return snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

/** Every unlock slot of the trip (the settlement/expenses panels filter client-side). */
export async function listPaidUnlocks(tripId) {
  if (!db) return [];
  return cachedRead(unlocksCacheKey(tripId), async () => {
    const snap = await getDocsFromServer(unlocksCol(tripId));
    return snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => paidUnlockMillis(b.updatedAt) - paidUnlockMillis(a.updatedAt));
  }, { maxAgeMs: UNLOCKS_CACHE_MS, background: false });
}

function paidUnlockMillis(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts.seconds === 'number') return ts.seconds * 1000;
  return 0;
}

/**
 * Make sure the lock document exists for one expense (legacy paid expenses
 * predate locks). The lock names a transfer that lists the expense, which is
 * what the rules check. Returns true when a lock exists afterwards.
 */
export async function ensureExpensePaidLock(tripId, expenseId, userId = null) {
  if (!db || !expenseId) return false;
  const ref = paidLockRef(tripId, expenseId);
  const existing = await getDocFromServer(ref).catch(() => null);
  if (existing?.exists()) return true;
  const transfersSnap = await getDocsFromServer(collection(db, `trips/${tripId}/transfers`));
  // Only an approved payment may lock its bills — a `pending` one (member
  // payment awaiting review) locks them when an admin approves it, and the
  // rules refuse a lock that names it.
  const naming = transfersSnap.docs.find(d => transferApprovalOf(d.data()) === 'approved'
    && Array.isArray(d.data().expenseIds) && d.data().expenseIds.includes(expenseId));
  if (!naming) return false;
  try {
    await setDoc(ref, { expenseId, transferId: naming.id, lockedBy: userId || 'backfill', lockedAt: serverTimestamp() });
    return true;
  } catch (e) {
    console.warn('[PaidUnlocks] lock backfill failed', e?.code || e?.message);
    return false;
  }
}

/**
 * Backfill locks for every expense named by any transfer (idempotent; only
 * missing locks are written). Called when the settlement book is loaded so
 * expenses paid before locks existed become locked too. Best-effort: a member
 * without expense rights simply cannot write the locks.
 */
export async function ensurePaidLocks(tripId, transfers = [], userId = null) {
  if (!db) return 0;
  const namingTransfer = new Map();
  for (const t of transfers || []) {
    // Only an approved payment locks its bills — a pending one locks them on
    // approval (reviewTransfer), a rejected one never.
    if (transferApprovalOf(t) !== 'approved') continue;
    for (const id of Array.isArray(t?.expenseIds) ? t.expenseIds : []) {
      if (id && !namingTransfer.has(id)) namingTransfer.set(id, t.id);
    }
  }
  if (!namingTransfer.size) return 0;
  let existing = new Set();
  try {
    existing = new Set(await cachedRead(locksCacheKey(tripId), async () => {
      const snap = await getDocsFromServer(locksCol(tripId));
      return snap.docs.map(d => d.id);
    }, { maxAgeMs: UNLOCKS_CACHE_MS, background: false }));
  } catch (e) {
    console.warn('[PaidUnlocks] lock list failed', e?.code || e?.message);
    return 0;
  }
  const missing = [...namingTransfer.keys()].filter(id => !existing.has(id));
  await Promise.all(missing.map(async (expenseId) => {
    try {
      await setDoc(paidLockRef(tripId, expenseId), {
        expenseId, transferId: namingTransfer.get(expenseId), lockedBy: userId || 'backfill', lockedAt: serverTimestamp()
      });
    } catch (e) {
      console.warn('[PaidUnlocks] lock backfill failed', expenseId, e?.code || e?.message);
    }
  }));
  if (missing.length) cacheForget(locksCacheKey(tripId));
  return missing.length;
}

/**
 * File (or re-file) an unlock request. The slot id is deterministic, so a
 * second request for the same target+action replaces a finished slot
 * (rejected/consumed/revoked) and is refused by the rules while one is still
 * pending/approved — the UI checks the current status first.
 */
export async function requestPaidUnlock(tripId, {
  kind, action, expenseId = null, transferId = null, title = '', amountMinor = 0, currency = null,
  reason = '', requestedBy, requestedByName = ''
} = {}) {
  if (!db) throw new Error('DB not ready');
  if (!requestedBy) throw new Error('User not authenticated');
  const unlockId = kind === 'transfer' ? transferUnlockId(transferId) : expenseUnlockId(expenseId, action);
  if (kind === 'expense') {
    // The rules only accept a request for a locked expense; create the lock
    // first when this is a legacy paid expense that predates locks.
    await ensureExpensePaidLock(tripId, expenseId, requestedBy).catch(() => {});
  }
  const data = {
    unlockId, kind, action,
    expenseId: expenseId || null, transferId: transferId || null,
    title: String(title || '').slice(0, 180),
    amountMinor: Math.max(0, Math.round(Number(amountMinor) || 0)),
    currency: currency || null,
    reason: String(reason || '').trim().slice(0, 500),
    status: 'pending',
    requestedBy, requestedByName: String(requestedByName || '').slice(0, 120),
    approvedBy: null, approvedByName: '', approvedAt: null,
    decidedBy: null, decidedByName: '', decidedAt: null,
    consumedBy: null, consumedAt: null,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  };
  try {
    await setDoc(paidUnlockRef(tripId, unlockId), data);
  } catch (e) {
    throw deployHint(e);
  }
  cacheForget(unlocksCacheKey(tripId));
  return unlockId;
}

/** Trip-admin decision: approve a pending request (single-use unlock). */
export async function approvePaidUnlock(tripId, unlockId, { uid, name = '' } = {}) {
  if (!uid) throw new Error('User not authenticated');
  const current = await fetchPaidUnlock(tripId, unlockId);
  if (!current || current.status !== 'pending') throw new Error('คำขอนี้ไม่รอการอนุมัติแล้ว / This request is no longer pending');
  try {
    await updateDoc(paidUnlockRef(tripId, unlockId), {
      status: 'approved',
      approvedBy: uid, approvedByName: String(name || '').slice(0, 120), approvedAt: serverTimestamp(),
      decidedBy: uid, decidedByName: String(name || '').slice(0, 120), decidedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  } catch (e) { throw deployHint(e); }
  cacheForget(unlocksCacheKey(tripId));
}

/** Trip-admin decision: reject a pending request (the item stays locked). */
export async function rejectPaidUnlock(tripId, unlockId, { uid, name = '' } = {}) {
  if (!uid) throw new Error('User not authenticated');
  const current = await fetchPaidUnlock(tripId, unlockId);
  if (!current || current.status !== 'pending') throw new Error('คำขอนี้ไม่รอการอนุมัติแล้ว / This request is no longer pending');
  try {
    await updateDoc(paidUnlockRef(tripId, unlockId), {
      status: 'rejected',
      decidedBy: uid, decidedByName: String(name || '').slice(0, 120), decidedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  } catch (e) { throw deployHint(e); }
  cacheForget(unlocksCacheKey(tripId));
}

/** Trip-admin: close an approved-but-unused unlock. */
export async function revokePaidUnlock(tripId, unlockId) {
  try {
    await updateDoc(paidUnlockRef(tripId, unlockId), { status: 'revoked', updatedAt: serverTimestamp() });
  } catch (e) { throw deployHint(e); }
  cacheForget(unlocksCacheKey(tripId));
}

/**
 * Spend an approved unlock after an expense edit flow (which may write the
 * expense more than once — payload, then receipt photo). Single-write flows
 * (transfer undo, expense delete) consume inside their own transaction
 * instead. Consumption is bookkeeping: the rules gate each write on the
 * approval being `approved`, and only the requester or a trip admin may
 * close the slot.
 */
export async function consumePaidUnlock(tripId, unlockId, userId = null) {
  if (!db || !unlockId) return;
  try {
    await updateDoc(paidUnlockRef(tripId, unlockId), {
      status: 'consumed',
      consumedBy: userId || null, consumedAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
  } catch (e) { throw deployHint(e); }
  cacheForget(unlocksCacheKey(tripId));
}
