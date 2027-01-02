import { billEdges, settleEdges, settleByBill, calculateSettlement, planTransfer, pairBillItems } from '../../src/js/utils/settlement.js';

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label}: expected ${b}, got ${a}`);
}

// A pays 300 for a bill shared by A and B (B owes A 150); B pays 100 for a bill shared by A and B (A owes B 50).
const members = [{ id: 'A' }, { id: 'B' }];
const expenses = [
  { id: 'x1', title: 'hotel', date: '2026-01-10', netTotalMinor: 300, payments: [{ memberId: 'A', amountMinor: 300 }],
    allocations: [{ memberId: 'A', amountMinor: 150 }, { memberId: 'B', amountMinor: 150 }] },
  { id: 'x2', title: 'taxi', date: '2026-01-11', netTotalMinor: 100, payments: [{ memberId: 'B', amountMinor: 100 }],
    allocations: [{ memberId: 'A', amountMinor: 50 }, { memberId: 'B', amountMinor: 50 }] }
];

export function testBillEdgesAreNotNettedAcrossBills() {
  const edges = billEdges(expenses).map(e => [e.expenseId, e.from, e.to, e.amountMinor]);
  eq(edges, [['x1', 'B', 'A', 150], ['x2', 'A', 'B', 50]], 'bill edges');
}

export function testNettedTotalStillOffsetsBothDirections() {
  eq(settleByBill(expenses).map(t => [t.from, t.to, t.amountMinor]), [['B', 'A', 100]], 'offset');
}

export function testPayingOneBillSettlesOnlyThatBillGross() {
  const plan = planTransfer({ expenses, transfers: [], fromId: 'B', toId: 'A', amountMinor: 150, expenseIds: ['x1'] });
  const transfers = [{ id: 't1', fromId: 'B', toId: 'A', amountMinor: 150, expenseIds: plan.expenseIds, expenseItems: plan.expenseItems }];
  const res = calculateSettlement(expenses, members, transfers);
  // Gross payment: B's 150 is settled; A's 50 owed to B stays open and flips the direction.
  eq(res.transactions.map(t => [t.from, t.to, t.amountMinor]), [['A', 'B', 50]], 'after gross payment');
  eq(res.ledger.find(e => e.expenseId === 'x2').remainingMinor, 50, 'x2 still open');
}

export function testPlainPaymentAboveNetIsRejected() {
  let threw = false;
  try { planTransfer({ expenses, transfers: [], fromId: 'B', toId: 'A', amountMinor: 101 }); } catch { threw = true; }
  if (!threw) throw new Error('expected rejection above the netted balance');
}

export function testItemPaymentCannotBeRecordedTwice() {
  const transfers = [{ id: 't1', fromId: 'B', toId: 'A', amountMinor: 150, expenseIds: ['x1'], expenseItems: [{ expenseId: 'x1', amountMinor: 150 }] }];
  let threw = false;
  try { planTransfer({ expenses, transfers, fromId: 'B', toId: 'A', amountMinor: 150, expenseIds: ['x1'] }); } catch { threw = true; }
  if (!threw) throw new Error('expected rejection of an already-paid bill');
}

// 2 Jan 2027 owner report: a plain “จ่ายแล้ว” (net) followed by an attributed
// payment for the same bill recorded the same money twice — the bill stamped
// paid AND a phantom credit flipped the pair, showing “โอนให้ …” backwards.
// The recorded total per pair is now capped at the pair's gross bills.
export function testPlainThenAttributedSameMoneyIsRejected() {
  // x1: B owes A 150. Plain 150 nets the pair; x1 is still "open" in the ledger.
  const plain = [{ id: 't1', fromId: 'B', toId: 'A', amountMinor: 150, expenseIds: [], expenseItems: [] }];
  let threw = false;
  try { planTransfer({ expenses, transfers: plain, fromId: 'B', toId: 'A', amountMinor: 150, expenseIds: ['x1'] }); } catch { threw = true; }
  if (!threw) throw new Error('expected rejection of the bill after the plain net covered it');
  // Even one minor unit more than what is already recorded is rejected.
  let threw2 = false;
  try { planTransfer({ expenses, transfers: plain, fromId: 'B', toId: 'A', amountMinor: 1 }); } catch { threw2 = true; }
  if (!threw2) throw new Error('expected rejection of a plain extra after the net');
}

export function testRecordedPaymentsNeverExceedPairGross() {
  // Two bills B→A (150 + 150 … here x1=150 plus a second bill) allow recording
  // up to the exact gross total, but not one minor unit beyond.
  const twoBills = [
    ...expenses,
    { id: 'x3', title: 'extra', date: '2026-01-12', netTotalMinor: 150, payments: [{ memberId: 'A', amountMinor: 150 }],
      allocations: [{ memberId: 'A', amountMinor: 75 }, { memberId: 'B', amountMinor: 75 }] }
  ];
  const first = planTransfer({ expenses: twoBills, transfers: [], fromId: 'B', toId: 'A', amountMinor: 150, expenseIds: ['x1'] });
  const transfers = [{ id: 't1', fromId: 'B', toId: 'A', amountMinor: first.amountMinor, expenseIds: first.expenseIds, expenseItems: first.expenseItems }];
  // Gross B→A = 150 + 75 = 225; a second attributed record of exactly the rest is allowed.
  const second = planTransfer({ expenses: twoBills, transfers, fromId: 'B', toId: 'A', amountMinor: 75, expenseIds: ['x3'] });
  eq(second.amountMinor, 75, 'second attributed record up to gross');
  let threw = false;
  try { planTransfer({ expenses: twoBills, transfers: [...transfers, { id: 't2', fromId: 'B', toId: 'A', amountMinor: 75, expenseIds: ['x3'], expenseItems: second.expenseItems }], fromId: 'B', toId: 'A', amountMinor: 1 }); } catch { threw = true; }
  if (!threw) throw new Error('expected rejection above the pair gross total');
  // Pending payments do not count toward the ceiling (the admin may decline them).
  const pending = [...transfers, { id: 't3', fromId: 'B', toId: 'A', amountMinor: 75, expenseIds: ['x3'], expenseItems: second.expenseItems, approvalStatus: 'pending' }];
  const third = planTransfer({ expenses: twoBills, transfers: pending, fromId: 'B', toId: 'A', amountMinor: 75, expenseIds: ['x3'] });
  eq(third.amountMinor, 75, 'pending records leave the ceiling open');
}

export function testPairItemsShowBothDirectionsWithState() {
  const transfers = [{ id: 't1', fromId: 'B', toId: 'A', amountMinor: 150, expenseIds: ['x1'], expenseItems: [{ expenseId: 'x1', amountMinor: 150 }] }];
  const { ledger } = calculateSettlement(expenses, members, transfers);
  const rows = pairBillItems(ledger, 'A', 'B').map(e => [e.expenseId, e.from, e.remainingMinor > 0]);
  eq(rows.sort(), [['x1', 'B', false], ['x2', 'A', true]], 'pair items');
}

export function testSettleEdgesKeepsUnmatchedRemainderAsAdjustment() {
  const edges = billEdges(expenses);
  const out = settleEdges(edges, [{ id: 't9', fromId: 'B', toId: 'A', amountMinor: 200, expenseIds: ['x1'], expenseItems: [{ expenseId: 'x1', amountMinor: 150 }] }]);
  eq(out.adjustments, [{ from: 'B', to: 'A', amountMinor: 50 }], 'remainder netted');
}

import { groupOpenDebtsByPayer } from '../../src/js/utils/settlement.js';

export function testZeroNetPairStillListsItsOpenBills() {
  // A pays 300 for A,B,C (B owes A 100); B pays 300 for A,B,C (A owes B 100): B→A nets to zero.
  const ex = [
    { id: 'b1', netTotalMinor: 300, payments: [{ memberId: 'A', amountMinor: 300 }], allocations: [{ memberId: 'A', amountMinor: 100 }, { memberId: 'B', amountMinor: 100 }, { memberId: 'C', amountMinor: 100 }] },
    { id: 'b2', netTotalMinor: 300, payments: [{ memberId: 'B', amountMinor: 300 }], allocations: [{ memberId: 'A', amountMinor: 100 }, { memberId: 'B', amountMinor: 100 }, { memberId: 'C', amountMinor: 100 }] }
  ];
  const res = calculateSettlement(ex, [{ id: 'A' }, { id: 'B' }, { id: 'C' }], []);
  const groups = groupOpenDebtsByPayer(res.ledger, res.transactions);
  const b = groups.find(g => g.from === 'B');
  if (!b) throw new Error('B must be listed as a payer with open bills');
  eq(b.recipients.map(r => [r.to, r.grossMinor, r.netMinor]), [['A', 100, 0]], 'B to A');
  eq(b.totalMinor, 0, 'B net total');
}

export function testFullyPaidPairStaysListedWithPaidAmount() {
  const ex = [{ id: 'p1', netTotalMinor: 200, payments: [{ memberId: 'A', amountMinor: 200 }], allocations: [{ memberId: 'A', amountMinor: 100 }, { memberId: 'B', amountMinor: 100 }] }];
  const transfers = [{ id: 'tp', fromId: 'B', toId: 'A', amountMinor: 100, expenseIds: ['p1'], expenseItems: [{ expenseId: 'p1', amountMinor: 100 }] }];
  const res = calculateSettlement(ex, [{ id: 'A' }, { id: 'B' }], transfers);
  const groups = groupOpenDebtsByPayer(res.ledger, res.transactions);
  const b = groups.find(g => g.from === 'B');
  if (!b) throw new Error('paid payer must stay listed');
  eq(b.recipients.map(r => [r.to, r.grossMinor, r.netMinor, r.paidMinor]), [['A', 0, 0, 100]], 'paid recipient');
}
