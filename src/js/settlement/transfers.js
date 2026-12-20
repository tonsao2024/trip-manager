// “จ่ายแล้ว” transfer records. Kept apart from the settlement page's data loading
// so trips/index.js can delete guarded records without an import cycle through
// members → trips.
import { db, serverTimestamp } from '../firebase.js';
import { collection, doc, getDocFromServer, getDocsFromServer, runTransaction } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { expensesInThb } from '../utils/currency.js';
import { settleByBill, transactionSources } from '../utils/settlement.js';

// A versioned guard serializes payment and undo operations. The balance is read
// from the server after the guard; a changed guard aborts instead of retrying a
// calculation based on an old snapshot. Transactions require connectivity.
export async function recordTransfer(tripId, { fromId, toId, amountMinor, expenseIds = [], date = '', note = '' }, userId = null) {
  const amount = Math.round(Number(amountMinor));
  if (!fromId || !toId || fromId === toId) throw new Error('Choose two different people');
  if (!Number.isSafeInteger(amount) || !(amount > 0)) throw new Error('Amount must be more than zero');
  const guard = doc(db, `trips/${tripId}/settlements/_transferGuard`);
  const ref = doc(collection(db, `trips/${tripId}/transfers`));
  const before = await getDocFromServer(guard);
  const version = before.exists() ? before.data().version : 0;
  if (!Number.isSafeInteger(version) || version < 0) throw new Error('Invalid settlement version');
  let tripSnap, expenseSnap, transferSnap;
  try {
    [tripSnap, expenseSnap, transferSnap] = await Promise.all([
      getDocFromServer(doc(db, `trips/${tripId}`)),
      getDocsFromServer(collection(db, `trips/${tripId}/expenses`)),
      getDocsFromServer(collection(db, `trips/${tripId}/transfers`))
    ]);
  } catch (err) {
    // Offline, or the deployed rules do not allow server-only reads: refuse the
    // payment instead of checking it against the local cache.
    if (err?.code === 'unavailable' || /offline|network/i.test(err?.message || '')) {
      throw new Error('ต้องเชื่อมต่ออินเทอร์เน็ตเพื่อบันทึกการโอน / Stay online to record a transfer');
    }
    if (err?.code === 'permission-denied') {
      throw new Error('ยังไม่ได้ deploy Firestore Rules ใหม่ (v36) จึงบันทึกการโอนไม่ได้ — เปิด “ตรวจสอบระบบ” เพื่อดูวิธีแก้ / The v36 Firestore rules are not deployed yet, so transfers cannot be recorded');
    }
    throw err;
  }
  if (!tripSnap.exists()) throw new Error('Trip not found');
  const expenses = expenseSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(e => e.status !== 'voided');
  const transfers = transferSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  const normalizedExpenses = expensesInThb(expenses, tripSnap.data());
  const remaining = settleByBill(normalizedExpenses, transfers)
    .find(t => t.from === fromId && t.to === toId)?.amountMinor || 0;
  if (amount > remaining) throw new Error('ยอดค้างเปลี่ยนแล้ว กรุณาคำนวณใหม่ / Balance changed; please recalculate');
  const selectedIds = [...new Set((Array.isArray(expenseIds) ? expenseIds : []).filter(id => typeof id === 'string' && id))];
  let expenseItems = [];
  if (selectedIds.length) {
    const alreadyAttributed = new Set(transfers.filter(t => t.fromId === fromId && t.toId === toId).flatMap(t => t.expenseIds || []));
    const sourceRows = transactionSources({ from: fromId, to: toId, amountMinor: remaining }, normalizedExpenses);
    const sourceById = new Map(sourceRows.map(row => [row.expenseId, row]));
    if (selectedIds.some(id => alreadyAttributed.has(id) || !sourceById.has(id))) {
      throw new Error('รายการบิลที่เลือกไม่พร้อมใช้งานแล้ว กรุณาคำนวณใหม่ / A selected bill is no longer available; please recalculate');
    }
    const selectedTotal = selectedIds.reduce((sum, id) => sum + (Number(sourceById.get(id)?.amountMinor) || 0), 0);
    if (selectedTotal !== amount) throw new Error('ยอดไม่ตรงกับบิลที่เลือก / Amount must match the selected bill shares');
    expenseItems = selectedIds.map(id => ({
      expenseId: id,
      title: String(sourceById.get(id)?.title || '').slice(0, 180),
      amountMinor: Math.round(Number(sourceById.get(id)?.amountMinor) || 0)
    }));
  }
  await runTransaction(db, async tx => {
    const current = await tx.get(guard);
    if ((current.exists() ? current.data().version : 0) !== version)
      throw new Error('มีการเปลี่ยนแปลงการโอน กรุณาคำนวณใหม่ / Transfers changed; please recalculate');
    tx.set(ref, { fromId, toId, amountMinor: amount, currency: 'THB', date: String(date || '').slice(0, 10),
      note: String(note || '').trim().slice(0, 120), expenseIds: selectedIds, expenseItems,
      createdBy: userId || null, createdAt: serverTimestamp() });
    tx.set(guard, { version: version + 1, transferId: ref.id, operation: 'create' });
  });
  return ref.id;
}

export async function deleteTransfer(tripId, transferId) {
  const guard = doc(db, `trips/${tripId}/settlements/_transferGuard`);
  const ref = doc(db, `trips/${tripId}/transfers/${transferId}`);
  await runTransaction(db, async tx => {
    const [current, transfer] = await Promise.all([tx.get(guard), tx.get(ref)]);
    if (!transfer.exists()) throw new Error('Transfer already removed');
    const version = current.exists() ? current.data().version : 0;
    if (!Number.isSafeInteger(version) || version < 0) throw new Error('Invalid settlement version');
    tx.delete(ref);
    tx.set(guard, { version: version + 1, transferId, operation: 'delete' });
  });
}
