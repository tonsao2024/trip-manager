import {
  paidMutationCopy, paidUnlockCopy, expenseUnlockId, transferUnlockId, paidUnlockIdFor,
  canUsePaidUnlock, isOpenPaidUnlock, paidUnlockStatusLabel, paidActionLabel
} from '../../src/js/utils/paidExpenseGuard.js';

export function testPaidExpenseChangesHaveSevereFinalConfirmationCopy() {
  const edit = paidMutationCopy('edit', 'th');
  if (!edit.firstTitle.includes('จ่ายแล้ว') || !edit.finalTitle.includes('คำเตือนร้ายแรง') || !edit.finalConfirm.includes('แก้ไข')) {
    throw new Error('paid expense edits require a clearly severe final confirmation');
  }
  const remove = paidMutationCopy('delete', 'th');
  if (!remove.finalTitle.includes('ลบ') || !remove.finalConfirm.includes('ลบ')) {
    throw new Error('paid expense deletion copy must name deletion explicitly');
  }
  const undo = paidMutationCopy('undo', 'en');
  if (!undo.finalTitle.includes('undo') || !undo.finalConfirm.includes('Undo')) {
    throw new Error('undoing a paid item must be explicit in English');
  }
}

export function testPaidUnlockIdsAreDeterministicPerTargetAndAction() {
  // The rules look the slot up by this exact id — it must never vary.
  if (expenseUnlockId('e1', 'edit') !== 'expense__e1__edit') throw new Error('expense edit unlock id');
  if (expenseUnlockId('e1', 'delete') !== 'expense__e1__delete') throw new Error('expense delete unlock id');
  if (transferUnlockId('t9') !== 'transfer__t9__undo') throw new Error('transfer undo unlock id');
  if (paidUnlockIdFor({ kind: 'expense', action: 'edit', expenseId: 'x' }) !== expenseUnlockId('x', 'edit')) {
    throw new Error('paidUnlockIdFor expense');
  }
  if (paidUnlockIdFor({ kind: 'transfer', action: 'undo', transferId: 'y' }) !== transferUnlockId('y')) {
    throw new Error('paidUnlockIdFor transfer');
  }
  // edit and delete are separate approvals — approving one must not unlock the other.
  if (expenseUnlockId('e1', 'edit') === expenseUnlockId('e1', 'delete')) {
    throw new Error('edit/delete unlock slots must differ');
  }
}

export function testOnlyApprovedUnlockCanBeSpentByItsRequesterOrAdmin() {
  const approved = { status: 'approved', requestedBy: 'u1' };
  if (!canUsePaidUnlock(approved, { uid: 'u1' })) throw new Error('requester may spend own approval');
  if (canUsePaidUnlock(approved, { uid: 'u2' })) throw new Error('another member may not spend the approval');
  if (!canUsePaidUnlock(approved, { uid: 'u2', isAdmin: true })) throw new Error('admin may spend any approval');
  if (!canUsePaidUnlock(approved, { uid: null, isAdmin: true })) throw new Error('admin without uid in hand still counts via isAdmin');
  for (const status of ['pending', 'rejected', 'consumed', 'revoked', undefined]) {
    if (canUsePaidUnlock({ status, requestedBy: 'u1' }, { uid: 'u1', isAdmin: true })) {
      throw new Error(`status ${status} must not be spendable`);
    }
  }
  if (canUsePaidUnlock(null, { uid: 'u1' })) throw new Error('missing unlock is not spendable');
  if (canUsePaidUnlock(approved, {})) throw new Error('anonymous may not spend');
}

export function testOpenUnlockStatuses() {
  if (!isOpenPaidUnlock({ status: 'pending' })) throw new Error('pending is open');
  if (!isOpenPaidUnlock({ status: 'approved' })) throw new Error('approved is open');
  for (const status of ['rejected', 'consumed', 'revoked']) {
    if (isOpenPaidUnlock({ status })) throw new Error(`${status} is closed`);
  }
  if (isOpenPaidUnlock(null)) throw new Error('null is not open');
}

export function testPaidUnlockCopyExplainsTheApprovalFlow() {
  for (const action of ['edit', 'delete', 'undo']) {
    const th = paidUnlockCopy(action, 'th');
    if (!th.lockedTitle.includes('ล็อค')) throw new Error(`${action}: locked copy must say locked`);
    if (!th.requestConfirm.includes('อนุมัติ')) throw new Error(`${action}: request copy must name approval`);
    if (!th.pendingTitle.includes('รอ')) throw new Error(`${action}: pending copy`);
    if (!th.approvedTitle.includes('อนุมัติ')) throw new Error(`${action}: approved copy`);
    if (!th.approveConfirm.includes('อนุมัติ')) throw new Error(`${action}: approve confirm`);
    const en = paidUnlockCopy(action, 'en');
    if (!en.lockedTitle.toLowerCase().includes('locked')) throw new Error(`${action}: EN locked copy`);
    if (!en.requestTitle.toLowerCase().includes('approval')) throw new Error(`${action}: EN request copy`);
  }
  if (!paidUnlockStatusLabel('pending', 'th').includes('รอ')) throw new Error('pending label th');
  if (!paidUnlockStatusLabel('approved', 'en').toLowerCase().includes('approved')) throw new Error('approved label en');
  if (paidActionLabel('edit', 'th') === paidActionLabel('delete', 'th')) throw new Error('action labels differ');
  if (paidActionLabel('undo', 'th') === paidActionLabel('edit', 'th')) throw new Error('undo label differs from edit');
}
