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
