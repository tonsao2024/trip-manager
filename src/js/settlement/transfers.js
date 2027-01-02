// “จ่ายแล้ว” transfer records. Kept apart from the settlement page's data loading
// so trips/index.js can delete guarded records without an import cycle through
// members → trips.
import { db, serverTimestamp } from '../firebase.js';
import { collection, doc, getDocFromServer, getDocsFromServer, runTransaction } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { expensesInThb } from '../utils/currency.js';
import { assertRecordedWithinPairGross, planTransfer, transferApprovalOf } from '../utils/settlement.js?v=6';
import { transferUnlockId } from '../utils/paidExpenseGuard.js';
import { resolvePermissions, clearPermissionsCache } from '../utils/permissions.js';
import { paidLockRef, paidUnlockRef, forgetPaidUnlockCaches } from './paidUnlocks.js';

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
  // Settlement-page security: only a trip admin's payment takes effect at
  // once. A member's payment is recorded as `pending` — orange
  // "รอแอดมินตรวจสอบ" on its bills, invisible to every balance — and joins
  // the balances (locking its bills) only when an admin approves it via
  // reviewTransfer below. firestore.rules enforce the same split.
  clearPermissionsCache(tripId);
  const perms = await resolvePermissions(tripId, tripSnap.data(), userId).catch(() => null);
  const approvalStatus = perms?.isAdmin ? 'approved' : 'pending';
  const expenses = expenseSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(e => e.status !== 'voided');
  const transfers = transferSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  const normalizedExpenses = expensesInThb(expenses, tripSnap.data());
  // Same rules as the pure planner (utils/settlement.js): attributed bills settle gross;
  // a plain payment cannot exceed the netted balance.
  const plan = planTransfer({ expenses: normalizedExpenses, transfers, fromId, toId, amountMinor: amount, expenseIds });
  const selectedIds = plan.expenseIds;
  const expenseItems = plan.expenseItems;
  try {
    await runTransaction(db, async tx => {
      const current = await tx.get(guard);
      if ((current.exists() ? current.data().version : 0) !== version)
        throw new Error('มีการเปลี่ยนแปลงการโอน กรุณาคำนวณใหม่ / Transfers changed; please recalculate');
      tx.set(ref, { fromId, toId, amountMinor: amount, currency: 'THB', date: String(date || '').slice(0, 10),
        note: String(note || '').trim().slice(0, 120), expenseIds: selectedIds, expenseItems,
        // An admin's own payment is already reviewed by definition.
        approvalStatus,
        reviewedBy: approvalStatus === 'approved' ? (userId || null) : null,
        reviewedAt: approvalStatus === 'approved' ? serverTimestamp() : null,
        createdBy: userId || null, createdAt: serverTimestamp() });
      tx.set(guard, { version: version + 1, transferId: ref.id, operation: 'create' });
      // Lock every bill this payment settles, in the same atomic write: from
      // now on the expense may only change under an admin-approved unlock
      // (paidLocks/{expenseId} + paidUnlocks — see settlement/paidUnlocks.js).
      // A pending payment locks nothing yet — its bills lock when an admin
      // approves it (reviewTransfer writes the same locks then).
      if (approvalStatus === 'approved') {
        for (const expenseId of selectedIds) {
          tx.set(paidLockRef(tripId, expenseId), {
            expenseId, transferId: ref.id, lockedBy: userId || null, lockedAt: serverTimestamp()
          }, { merge: true });
        }
      }
    });
  } catch (err) {
    if (err?.code === 'permission-denied') {
      throw new Error('ยังไม่ได้ deploy Firestore Rules ใหม่ (paid locks / การอนุมัติการโอน) จึงบันทึกการโอนไม่ได้ — deploy ด้วย: firebase deploy --only firestore:rules หรือรีเฟรชหน้าเพื่อใช้เวอร์ชันล่าสุด / Deploy the new Firestore rules (paid locks / transfer approval) before recording transfers, or refresh for the latest version');
    }
    throw err;
  }
  forgetPaidUnlockCaches(tripId);
  return ref.id;
}

/**
 * Undo a recorded paid transfer. A paid record is locked: the undo only runs
 * when the deterministic admin-approved unlock for this transfer exists
 * (`paidUnlocks/transfer__{id}__undo`, status `approved`) — see
 * settlement/paidUnlocks.js. The unlock is consumed in the same transaction,
 * and an expense lock is dropped only when no surviving transfer still names
 * that expense. `isAdmin` lets a trip admin spend another member's approval
 * (the rules enforce the same binding server-side).
 */
export async function deleteTransfer(tripId, transferId, { userId = null, isAdmin = false } = {}) {
  const guard = doc(db, `trips/${tripId}/settlements/_transferGuard`);
  const ref = doc(db, `trips/${tripId}/transfers/${transferId}`);
  const unlockRef = paidUnlockRef(tripId, transferUnlockId(transferId));
  // A pending (or rejected) record never took effect, so removing it needs no
  // unlock slot and releases no locks: its recorder may cancel it while it
  // awaits review, and a trip admin may remove it either way. The rules
  // enforce the same paths; an approved record still goes through the
  // admin-approved undo unlock below.
  let existing = null;
  try {
    const snap = await getDocFromServer(ref);
    if (snap.exists()) existing = snap.data();
  } catch { /* fall through to the approved path, which re-reads in its transaction */ }
  if (existing && transferApprovalOf(existing) !== 'approved') {
    const approval = transferApprovalOf(existing);
    const mayRemove = isAdmin || (approval === 'pending' && !!userId && existing.createdBy === userId);
    if (!mayRemove) {
      throw new Error('ยกเลิกได้เฉพาะผู้บันทึก (ขณะรอแอดมินตรวจสอบ) หรือแอดมินเท่านั้น / Only the recorder (while awaiting review) or a trip admin can remove this record');
    }
    const before = await getDocFromServer(guard);
    const version = before.exists() ? before.data().version : 0;
    if (!Number.isSafeInteger(version) || version < 0) throw new Error('Invalid settlement version');
    try {
      await runTransaction(db, async tx => {
        const [current, transfer] = await Promise.all([tx.get(guard), tx.get(ref)]);
        if (!transfer.exists()) throw new Error('Transfer already removed');
        if ((current.exists() ? current.data().version : 0) !== version)
          throw new Error('มีการเปลี่ยนแปลงการโอน กรุณาคำนวณใหม่ / Transfers changed; please recalculate');
        tx.delete(ref);
        tx.set(guard, { version: version + 1, transferId, operation: 'delete' });
      });
    } catch (err) {
      if (err?.code === 'permission-denied') {
        throw new Error('ยังไม่ได้ deploy Firestore Rules ใหม่สำหรับการอนุมัติการโอน หรือไม่มีสิทธิ์ยกเลิกรายการนี้ / Deploy the new transfer-approval rules, or you may not remove this record');
      }
      throw err;
    }
    forgetPaidUnlockCaches(tripId);
    return;
  }
  // Which expenses stay locked by *other* transfers after this undo? Read from
  // the server before the transaction (the guard version check inside still
  // serializes writers); when the read is unavailable we keep every lock.
  let stillNamed = null;
  try {
    const snap = await getDocsFromServer(collection(db, `trips/${tripId}/transfers`));
    stillNamed = new Set();
    for (const d of snap.docs) {
      if (d.id === transferId) continue;
      // A pending/rejected record never locked anything — it must not keep
      // another transfer's undo from releasing the bills it locked.
      if (transferApprovalOf(d.data()) !== 'approved') continue;
      for (const id of Array.isArray(d.data().expenseIds) ? d.data().expenseIds : []) stillNamed.add(id);
    }
  } catch { /* locks are kept; the next lock backfill reconciles them */ }
  const lockedMessage = 'รายการนี้จ่ายแล้วและถูกล็อค — ยกเลิกได้ต่อเมื่อแอดมินกดอนุมัติคำขอก่อนเท่านั้น / This paid record is locked until a trip admin approves the undo request';
  try {
    await runTransaction(db, async tx => {
      const [current, transfer, unlock] = await Promise.all([tx.get(guard), tx.get(ref), tx.get(unlockRef)]);
      if (!transfer.exists()) throw new Error('Transfer already removed');
      const u = unlock.exists() ? unlock.data() : null;
      if (!u || u.status !== 'approved' || u.kind !== 'transfer' || u.transferId !== transferId) {
        throw new Error(lockedMessage);
      }
      if (userId && !isAdmin && u.requestedBy !== userId) throw new Error(lockedMessage);
      const version = current.exists() ? current.data().version : 0;
      if (!Number.isSafeInteger(version) || version < 0) throw new Error('Invalid settlement version');
      tx.delete(ref);
      tx.set(guard, { version: version + 1, transferId, operation: 'delete' });
      tx.update(unlockRef, {
        status: 'consumed', consumedBy: userId || u.requestedBy || null,
        consumedAt: serverTimestamp(), updatedAt: serverTimestamp()
      });
      if (stillNamed) {
        for (const expenseId of Array.isArray(transfer.data().expenseIds) ? transfer.data().expenseIds : []) {
          if (!stillNamed.has(expenseId)) tx.delete(paidLockRef(tripId, expenseId));
        }
      }
    });
  } catch (err) {
    if (err?.code === 'permission-denied' && !/ล็อค|locked/i.test(err?.message || '')) {
      throw new Error(`${lockedMessage} (ต้อง deploy Firestore Rules ใหม่ paid locks / deploy the new paid-lock rules)`);
    }
    throw err;
  }
  forgetPaidUnlockCaches(tripId);
}

/**
 * A trip admin reviews a member's pending payment ("รอแอดมินตรวจสอบ").
 * Approving makes it count — and locks the bills it names, in the same
 * transaction, exactly as an admin-recorded payment does. Declining keeps
 * the document as `rejected` for audit; it never counts anywhere. Only the
 * pending → approved/rejected flip is writable (the rules enforce the admin
 * + guarded-write + unchanged-fields shape), so a reviewed record can never
 * change amount, parties or bills after the fact.
 */
export async function reviewTransfer(tripId, transferId, { approved = false, userId = null } = {}) {
  const guard = doc(db, `trips/${tripId}/settlements/_transferGuard`);
  const ref = doc(db, `trips/${tripId}/transfers/${transferId}`);
  const before = await getDocFromServer(guard);
  const version = before.exists() ? before.data().version : 0;
  if (!Number.isSafeInteger(version) || version < 0) throw new Error('Invalid settlement version');
  // Approving turns the pending record into real money, so it must pass the
  // same ceiling as planTransfer: the pair's approved payments may never
  // exceed its gross bills. Two members can record overlapping pending
  // payments while neither is approved yet — the duplicate is rejected here,
  // at the moment it would become real (the admin declines it instead).
  if (approved) {
    const pendingSnap = await getDocFromServer(ref);
    if (pendingSnap.exists() && transferApprovalOf(pendingSnap.data()) === 'pending') {
      const pending = pendingSnap.data();
      try {
        const [tripSnap, expenseSnap, transferSnap] = await Promise.all([
          getDocFromServer(doc(db, `trips/${tripId}`)),
          getDocsFromServer(collection(db, `trips/${tripId}/expenses`)),
          getDocsFromServer(collection(db, `trips/${tripId}/transfers`))
        ]);
        if (tripSnap.exists()) {
          const expenses = expenseSnap.docs.map(d => ({ id: d.id, ...d.data() })).filter(e => e.status !== 'voided');
          const transfers = transferSnap.docs.map(d => ({ id: d.id, ...d.data() }));
          assertRecordedWithinPairGross(
            expensesInThb(expenses, tripSnap.data()),
            transfers,
            pending.fromId, pending.toId,
            Math.round(Number(pending.amountMinor)) || 0
          );
        }
      } catch (err) {
        if (err?.code === 'unavailable' || /offline|network/i.test(err?.message || '')) {
          throw new Error('ต้องเชื่อมต่ออินเทอร์เน็ตเพื่ออนุมัติการโอน / Stay online to review a transfer');
        }
        throw err;
      }
    }
  }
  try {
    await runTransaction(db, async tx => {
      const [current, transfer] = await Promise.all([tx.get(guard), tx.get(ref)]);
      if (!transfer.exists()) throw new Error('Transfer not found');
      if (transferApprovalOf(transfer.data()) !== 'pending')
        throw new Error('รายการนี้ถูกตรวจสอบแล้ว / This transfer has already been reviewed');
      if ((current.exists() ? current.data().version : 0) !== version)
        throw new Error('มีการเปลี่ยนแปลงการโอน กรุณาคำนวณใหม่ / Transfers changed; please recalculate');
      tx.update(ref, {
        approvalStatus: approved ? 'approved' : 'rejected',
        reviewedBy: userId || null,
        reviewedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      tx.set(guard, { version: version + 1, transferId, operation: 'review' });
      if (approved) {
        // The moment the payment becomes real, its bills lock — atomically.
        for (const expenseId of Array.isArray(transfer.data().expenseIds) ? transfer.data().expenseIds : []) {
          tx.set(paidLockRef(tripId, expenseId), {
            expenseId, transferId, lockedBy: userId || null, lockedAt: serverTimestamp()
          }, { merge: true });
        }
      }
    });
  } catch (err) {
    if (err?.code === 'permission-denied') {
      // Two very different causes, same Firestore error: the published rules
      // are older than this code (a `review` guard write / the paid locks it
      // creates must be allowed), or this account is not a trip admin as
      // Firestore sees it (`trips.createdBy` or `members/{uid}.role`), even
      // though the app offered the buttons.
      throw new Error('อนุมัติไม่สำเร็จ — Firestore ปฏิเสธการบันทึก (permission-denied) · สาเหตุที่เป็นไปได้: (1) กฎที่เผยแพร่ยังไม่อนุญาตการอนุมัติโอน (ต้อง deploy firestore.rules ล่าสุด — guard operation `review` + paidLocks) หรือ (2) บัญชีนี้ไม่ใช่ผู้ดูแลทริปในฐานข้อมูล (trips.createdBy หรือ members/{uid}.role ต้องเป็น trip_admin) / Firestore denied the approval: deploy the latest firestore.rules (the guard accepts `review` + its paid locks), or this account is not a trip admin in the data');
    }
    throw err;
  }
  forgetPaidUnlockCaches(tripId);
}
