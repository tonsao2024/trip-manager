// Shared copy and state helpers for extra-protected edits to bill shares already
// attributed to a recorded payment. Keep UI confirmation separate from the
// Firestore-backed guard in expenses/index.js.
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
