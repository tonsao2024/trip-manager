import { paidMutationCopy } from '../../src/js/utils/paidExpenseGuard.js';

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
