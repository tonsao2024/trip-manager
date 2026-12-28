import { db } from '../firebase.js';
import { collection, getDocs, query, orderBy } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { fetchAllExpenses } from '../expenses/index.js';
import { listMembers } from '../members/index.js';
import { listPaidUnlocks, ensurePaidLocks } from './paidUnlocks.js';

export async function fetchSettlementData(tripId, { fresh = false, paidUnlocks: includePaidUnlocks = false } = {}) {
  if (!db) throw new Error('DB not ready');
  const [expenses, members, transfers] = await Promise.all([
    fetchAllExpenses(tripId, { fresh }), listMembers(tripId, { fresh }), listTransfers(tripId)
  ]);
  // Paid-lock bookkeeping (settlement page only — other callers such as the
  // dashboard must not pay for it): expenses settled before locks existed get
  // theirs backfilled from the transfers that name them, and the approval
  // slots ride along so the page can show lock/request state without a second
  // round trip. Both are best-effort — a failure must never hide the balances
  // (the client-side paid guard still applies, and the rules fail closed).
  let paidUnlocks = [];
  if (includePaidUnlocks) {
    try { paidUnlocks = await listPaidUnlocks(tripId); } catch (e) { console.warn('[Settlement] paid unlocks unavailable', e?.message); }
    await ensurePaidLocks(tripId, transfers).catch(() => {});
  }
  return { expenses: expenses.filter(e => e.status !== 'voided'), members, transfers, paidUnlocks };
}

export async function listTransfers(tripId) {
  if (!db) return [];
  try {
    const snap = await getDocs(query(collection(db, `trips/${tripId}/transfers`), orderBy('createdAt', 'desc')));
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (err) {
    console.warn('[Settlement] transfers unavailable', err?.message);
    throw err;
  }
}

export { recordTransfer, deleteTransfer, reviewTransfer } from './transfers.js';
export {
  fetchPaidUnlock, listPaidUnlocks, ensureExpensePaidLock, ensurePaidLocks,
  requestPaidUnlock, approvePaidUnlock, rejectPaidUnlock, revokePaidUnlock, consumePaidUnlock
} from './paidUnlocks.js';
