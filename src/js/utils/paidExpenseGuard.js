// Shared copy and state helpers for extra-protected edits to bill shares already
// attributed to a recorded payment. Keep UI confirmation separate from the
// Firestore-backed guard in expenses/index.js.
//
// Paid-record lock + admin approval (เคลียร์บิล):
//   Marking a bill share as paid writes a lock for that expense
//   (`paidLocks/{expenseId}`, see settlement/transfers.js). From then on the
//   expense can only be edited/deleted — and a recorded transfer can only be
//   undone — under an *approved unlock*: one deterministic request document
//   (`paidUnlocks/{unlockId}`) that a member asked for and a trip admin
//   approved. The id is derived from the target + action so there is exactly
//   one slot per (target, action) and the Firestore rules can check it with a
//   single document read. Lifecycle: pending → approved/rejected → consumed
//   (after use) or revoked (admin closes an unused approval); a finished slot
//   (rejected/consumed/revoked) may be requested again.
export function paidMutationCopy(action, lang = 'th') {
  const isDelete = action === 'delete';
  const isUndo = action === 'undo';
  const actionTh = isDelete ? 'ลบ' : isUndo ? 'ยกเลิกสถานะจ่ายแล้ว' : 'แก้ไข';
  const actionEn = isDelete ? 'delete' : isUndo ? 'undo the paid status' : 'edit';
  const th = lang === 'th';
  return {
    firstTitle: th ? 'รายการนี้บันทึกว่าจ่ายแล้ว' : 'This expense is marked paid',
    firstMessage: th
      ? `รายการนี้ถูกใช้เป็นประวัติการชำระแล้ว การ${actionTh}อาจทำให้ยอดหนี้และหลักฐานตรวจสอบเปลี่ยนไป ต้องการดำเนินการต่อหรือไม่?`
      : `This item is part of the payment history. Trying to ${actionEn} it may change balances and audit history. Continue?`,
    firstConfirm: th ? 'ตรวจสอบคำเตือนต่อ' : 'Review warning',
    finalTitle: th
      ? `คำเตือนร้ายแรง: ยืนยัน${actionTh}รายการที่จ่ายแล้ว`
      : `Severe warning: ${actionEn} a paid expense`,
    finalMessage: th
      ? 'การดำเนินการนี้กระทบประวัติการชำระและอาจทำให้ยอดเคลียร์เปลี่ยน กรุณาตรวจสอบกับผู้เกี่ยวข้องก่อน ยืนยันเฉพาะเมื่อแน่ใจ'
      : 'This can alter payment history and settlement balances. Verify with everyone involved before proceeding.',
    finalDetail: th
      ? 'ยืนยันครั้งสุดท้าย — ระบบจะอนุญาตให้เปลี่ยนแปลงรายการที่ปั๊ม “จ่ายแล้ว”'
      : 'Final confirmation — this will allow a change to an item stamped “Paid”.',
    finalConfirm: th
      ? (isDelete ? 'ยืนยันลบรายการนี้' : isUndo ? 'ยืนยันยกเลิกสถานะจ่ายแล้ว' : 'ยืนยันแก้ไขรายการนี้')
      : (isDelete ? 'Delete this item' : isUndo ? 'Undo paid status' : 'Edit this item')
  };
}

export const PAID_UNLOCK_STATUSES = ['pending', 'approved', 'rejected', 'consumed', 'revoked'];
export const PAID_UNLOCK_STATUSES_OPEN = ['pending', 'approved'];
export const EXPENSE_PAID_ACTIONS = ['edit', 'delete'];

/** Deterministic unlock id for one expense + action (`expense__{id}__edit`). */
export function expenseUnlockId(expenseId, action) {
  return `expense__${expenseId}__${action}`;
}

/** Deterministic unlock id for undoing one recorded transfer. */
export function transferUnlockId(transferId) {
  return `transfer__${transferId}__undo`;
}

/** The unlock id for a request descriptor ({kind, action, expenseId, transferId}). */
export function paidUnlockIdFor({ kind, action, expenseId, transferId } = {}) {
  if (kind === 'transfer') return transferUnlockId(transferId);
  return expenseUnlockId(expenseId, action);
}

/**
 * May `uid` spend this unlock right now? Only an *approved* unlock counts, and
 * only for the member who asked for it — a trip admin may spend anyone's
 * approval (they are the ones who granted it). Pure: the caller supplies the
 * admin answer it resolved from the member document.
 */
export function canUsePaidUnlock(unlock, { uid = null, isAdmin = false } = {}) {
  if (!unlock || unlock.status !== 'approved') return false;
  return Boolean(isAdmin) || Boolean(uid && unlock.requestedBy === uid);
}

/** True while a request is still actionable (waiting for admin, or approved-unused). */
export function isOpenPaidUnlock(unlock) {
  return Boolean(unlock && PAID_UNLOCK_STATUSES_OPEN.includes(unlock.status));
}

export function paidUnlockStatusLabel(status, lang = 'th') {
  const th = lang === 'th';
  const labels = {
    pending: th ? 'รอแอดมินอนุมัติ' : 'Waiting for admin approval',
    approved: th ? 'อนุมัติแล้ว' : 'Approved',
    rejected: th ? 'แอดมินปฏิเสธคำขอ' : 'Request declined',
    consumed: th ? 'ใช้สิทธิ์แล้ว' : 'Used',
    revoked: th ? 'ปิดสิทธิ์โดยแอดมิน' : 'Closed by admin'
  };
  return labels[status] || status || '';
}

export function paidActionLabel(action, lang = 'th') {
  const th = lang === 'th';
  if (action === 'delete') return th ? 'ลบรายการ' : 'Delete item';
  if (action === 'undo') return th ? 'ย้อนรายการจ่ายแล้ว' : 'Undo paid record';
  return th ? 'แก้ไขรายการ' : 'Edit item';
}

/**
 * Copy for the approval workflow around a paid (locked) item: the locked
 * notice, the request prompt, the waiting state and the approved state.
 * `paidMutationCopy` above stays the severe-confirmation copy for the admin
 * self-approval path.
 */
export function paidUnlockCopy(action, lang = 'th') {
  const th = lang === 'th';
  const actionTh = action === 'delete' ? 'ลบ' : action === 'undo' ? 'ย้อนรายการจ่ายแล้ว' : 'แก้ไข';
  const actionEn = action === 'delete' ? 'delete' : action === 'undo' ? 'undo the paid record' : 'edit';
  return {
    lockedTitle: th ? 'รายการนี้จ่ายแล้วและถูกล็อค' : 'This item is paid and locked',
    lockedMessage: th
      ? `รายการนี้บันทึกว่าจ่ายแล้ว ระบบล็อคการ${actionTh}เพื่อความปลอดภัยของธุรกรรม ต้องให้ผู้ดูแลทริปอนุมัติก่อนเท่านั้น`
      : `This item is recorded as paid and locked. A trip admin must approve before it can be ${actionEn === 'edit' ? 'edited' : actionEn === 'undo' ? 'undone' : 'deleted'}.`,
    requestTitle: th ? `ขออนุมัติ${actionTh}รายการที่จ่ายแล้ว` : `Request approval to ${actionEn} a paid item`,
    requestLabel: th ? 'เหตุผล (ไม่บังคับ — แอดมินจะเห็นข้อความนี้)' : 'Reason (optional — the admin will see this)',
    requestPlaceholder: th ? 'เช่น บันทึกยอดผิด ต้องย้อนเพื่อแก้…' : 'e.g. recorded the wrong amount, needs undoing…',
    requestConfirm: th ? 'ส่งคำขออนุมัติ' : 'Send request',
    requestSent: th ? 'ส่งคำขอแล้ว — รอผู้ดูแลทริปอนุมัติ' : 'Request sent — waiting for a trip admin to approve',
    pendingTitle: th ? 'รอแอดมินอนุมัติอยู่' : 'Waiting for admin approval',
    pendingMessage: th
      ? 'คำขอนี้ถูกส่งให้ผู้ดูแลทริปแล้ว รายการจะยังแก้ไข/ลบ/ย้อนไม่ได้จนกว่าแอดมินจะกดอนุมัติ'
      : 'This request is already with the trip admin. The item stays locked until the admin approves it.',
    approvedTitle: th ? 'แอดมินอนุมัติแล้ว' : 'Approved by the admin',
    approvedMessage: th
      ? `ผู้ดูแลทริปอนุมัติให้${actionTh}รายการที่จ่ายแล้วรายการนี้แล้ว ดำเนินการต่อได้เลย (สิทธิ์นี้ใช้ได้ครั้งเดียวและจะถูกปิดหลังใช้)`
      : `A trip admin approved this ${actionEn === 'edit' ? 'edit' : actionEn}. You can proceed now (single use; it closes after use).`,
    approvedConfirm: th ? 'ดำเนินการต่อ' : 'Continue',
    gotIt: th ? 'รับทราบ' : 'Got it',
    approveTitle: th ? 'อนุมัติคำขอนี้?' : 'Approve this request?',
    approveMessage: th
      ? 'อนุมัติแล้ว ผู้ขอจะสามารถดำเนินการกับรายการที่จ่ายแล้วรายการนี้ได้ทันที (ใช้สิทธิ์ได้ครั้งเดียว)'
      : 'Once approved, the requester can act on this paid item right away (single use).',
    approveConfirm: th ? 'อนุมัติ' : 'Approve',
    rejectTitle: th ? 'ปฏิเสธคำขอนี้?' : 'Decline this request?',
    rejectMessage: th
      ? 'รายการจะยังถูกล็อคต่อไป และผู้ขอสามารถส่งคำขอใหม่ได้ภายหลัง'
      : 'The item stays locked; the requester may ask again later.',
    rejectConfirm: th ? 'ปฏิเสธคำขอ' : 'Decline request',
    revokeTitle: th ? 'ปิดสิทธิ์ที่อนุมัติไว้?' : 'Close this approval?',
    revokeMessage: th
      ? 'สิทธิ์ที่อนุมัติไว้แต่ยังไม่ได้ใช้จะถูกปิดทันที ผู้ขอจะต้องส่งคำขอใหม่หากยังต้องการดำเนินการ'
      : 'The unused approval closes immediately. The requester will need a new approval to proceed.',
    revokeConfirm: th ? 'ปิดสิทธิ์' : 'Close approval'
  };
}
