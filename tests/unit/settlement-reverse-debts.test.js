import fs from 'node:fs';
import path from 'node:path';
import {
  calculateSettlement, groupOpenDebtsByPayer, planTransfer, buildSettlementStatements,
  recipientHeadlineKind, openGrossMinorOfGroup,
  transferApprovalOf, effectiveTransfers, pendingTransfersOf,
  pendingBillMinorByExpense, pendingPlainMinorByPair, pendingMinorByPair
} from '../../src/js/utils/settlement.js';

// Regression suite for the screenshots reported on 2026-12-26:
// Ekkapob's list showed Rossukon as "จ่ายแล้วทั้งหมด" (all paid) while her GALA
// bill (+฿781.05, she still owes Ekkapob) was still open, and the same happened
// under Thinida with ฿115.00. The netted amounts were correct; the row headline
// only looked at one direction. These tests pin the reverse-direction fields
// (reverseGrossMinor / reversePaidMinor / reverseNetMinor / signedNetMinor) and
// the invariant that an all-paid stamp can never hide an open reverse debt —
// for every member, in every direction.

function assert(cond, msg) { if (!cond) throw new Error(msg); }
function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label}: expected ${b}, got ${a}`);
}

// Two-person bill: `payer` fronts 2×share, split equally → edge other→payer `share`.
const bill = (id, title, payer, other, share, extra = {}) => ({
  id, title, date: '2026-10-06', netTotalMinor: share * 2,
  payments: [{ memberId: payer, amountMinor: share * 2 }],
  allocations: [{ memberId: payer, amountMinor: share }, { memberId: other, amountMinor: share }],
  ...extra
});
const itemTransfer = (id, from, to, amountMinor, expenseId) => ({
  id, fromId: from, toId: to, amountMinor, expenseIds: [expenseId],
  expenseItems: [{ expenseId, amountMinor }]
});
const membersOf = (...ids) => ids.map(id => ({ id, displayName: id }));
const rowOf = (groups, from, to) => groups.find(g => g.from === from)?.recipients.find(r => r.to === to);
const txnOf = (txns, from, to) => txns.find(t => t.from === from && t.to === to)?.amountMinor || 0;

// Mirrors the headline precedence in app.js `remainingTransactionsHtml`
// (reverse amounts are shown as positive summary figures, like every other
// amount in the column — never negative, and with no reverse explainer line).
function headlineKind(r) {
  if (r.netMinor > 0) return 'amount';
  // This direction's bills all settled + something paid → stamp, even when
  // the pair flipped (reverse debt stays in the row's reverse fields).
  if (r.grossMinor <= 0 && r.paidMinor > 0) return 'paid-all';
  if (r.grossMinor <= 0 && r.reverseNetMinor > 0) return 'reverse-amount';
  if (r.paidMinor > 0 && r.grossMinor <= 0 && r.reverseGrossMinor <= 0) return 'paid-all';
  return 'net0';
}

/** Ledger ↔ transactions ↔ groups must agree for every member and every pair. */
function assertSettlementInvariants({ balances, transactions, ledger }, groups, label) {
  eq(balances.reduce((s, b) => s + b.net, 0), 0, `${label}: balances sum to zero`);
  for (const b of balances) {
    const inflow = transactions.filter(t => t.to === b.memberId).reduce((s, t) => s + t.amountMinor, 0);
    const outflow = transactions.filter(t => t.from === b.memberId).reduce((s, t) => s + t.amountMinor, 0);
    eq(inflow - outflow, b.net, `${label}: ${b.memberId} balance equals its transactions`);
  }
  const openSum = (from, to) => ledger.filter(e => e.from === from && e.to === to && e.remainingMinor > 0).reduce((s, e) => s + e.remainingMinor, 0);
  const paidSum = (from, to) => ledger.filter(e => e.from === from && e.to === to).reduce((s, e) => s + (e.settledMinor || 0), 0);
  for (const g of groups) {
    eq(g.totalMinor, transactions.filter(t => t.from === g.from).reduce((s, t) => s + t.amountMinor, 0),
      `${label}: ${g.from} total equals its outgoing transactions`);
    for (const r of g.recipients) {
      const at = `${label}: ${g.from}→${r.to}`;
      eq(r.grossMinor, openSum(g.from, r.to), `${at} gross`);
      eq(r.reverseGrossMinor, openSum(r.to, g.from), `${at} reverse gross`);
      eq(r.paidMinor, paidSum(g.from, r.to), `${at} paid`);
      eq(r.reversePaidMinor, paidSum(r.to, g.from), `${at} reverse paid`);
      eq(r.netMinor, Math.max(0, txnOf(transactions, g.from, r.to) - txnOf(transactions, r.to, g.from)), `${at} net`);
      eq(r.reverseNetMinor, Math.max(0, txnOf(transactions, r.to, g.from) - txnOf(transactions, g.from, r.to)), `${at} reverse net`);
      eq(r.signedNetMinor, r.netMinor - r.reverseNetMinor, `${at} signed net`);
      if (headlineKind(r) === 'paid-all') {
        assert(r.grossMinor <= 0 && (r.paidMinor > 0 || r.reversePaidMinor > 0),
          `${at}: "all paid" stamped without this direction being settled (gross=${r.grossMinor}, paid=${r.paidMinor}, reversePaid=${r.reversePaidMinor})`);
      }
    }
  }
  // Every open bill must be listed under its payer so it stays payable.
  for (const e of ledger.filter(x => x.remainingMinor > 0)) {
    assert(rowOf(groups, e.from, e.to), `${label}: open bill ${e.expenseId} (${e.from}→${e.to}) has no payer row`);
  }
}

export function testScreenshot1EkkapobRossukonGalaReverseDebtIsShown() {
  const members = membersOf('ek', 'ros');
  const expenses = [
    bill('thermal', 'เสื้อลองจอน จากเกาหลี', 'ros', 'ek', 45000),              // ek→ros 450.00
    bill('gala', 'GALA Yuzawa Mountain field Lift Ticket', 'ek', 'ros', 78105) // ros→ek 781.05
  ];
  const transfers = [itemTransfer('t1', 'ek', 'ros', 45000, 'thermal')];
  const res = calculateSettlement(expenses, members, transfers);
  eq(res.transactions.map(t => [t.from, t.to, t.amountMinor]), [['ros', 'ek', 78105]], 'ros→ek GALA transaction survives');
  const groups = groupOpenDebtsByPayer(res.ledger, res.transactions);
  const ekRos = rowOf(groups, 'ek', 'ros');
  eq([ekRos.grossMinor, ekRos.netMinor, ekRos.paidMinor, ekRos.reverseGrossMinor, ekRos.reversePaidMinor, ekRos.reverseNetMinor, ekRos.signedNetMinor],
    [0, 0, 45000, 78105, 0, 78105, -78105], 'ek→ros row carries the reverse GALA debt');
  eq(headlineKind(ekRos), 'paid-all', 'ek→ros stamps all-paid (its own bills are paid); the ฿781.05 reverse debt stays in the row fields');
  const rosEk = rowOf(groups, 'ros', 'ek');
  eq([rosEk.netMinor, rosEk.grossMinor, rosEk.reverseGrossMinor, rosEk.reversePaidMinor, rosEk.signedNetMinor],
    [78105, 78105, 0, 45000, 78105], 'ros→ek row');
  assertSettlementInvariants(res, groups, 'screenshot1');
}

export function testScreenshot2ThinidaRossukonLicenceReverseDebtIsShown() {
  const members = membersOf('thi', 'ros');
  const expenses = [
    bill('thermal-thi', 'เสื้อลองจอน จากเกาหลี', 'ros', 'thi', 60000),        // thi→ros 600.00
    bill('licence', 'ค่าธรรมเนียมใบขับขี่สากล1', 'thi', 'ros', 11500)          // ros→thi 115.00
  ];
  const transfers = [itemTransfer('t1', 'thi', 'ros', 60000, 'thermal-thi')];
  const res = calculateSettlement(expenses, members, transfers);
  eq(res.transactions.map(t => [t.from, t.to, t.amountMinor]), [['ros', 'thi', 11500]], 'ros→thi transaction');
  const groups = groupOpenDebtsByPayer(res.ledger, res.transactions);
  const thiRos = rowOf(groups, 'thi', 'ros');
  eq([thiRos.grossMinor, thiRos.netMinor, thiRos.paidMinor, thiRos.reverseGrossMinor, thiRos.reverseNetMinor, thiRos.signedNetMinor],
    [0, 0, 60000, 11500, 11500, -11500], 'thi→ros row carries the reverse licence debt');
  eq(headlineKind(thiRos), 'paid-all', 'thi→ros stamps all-paid (its own bills are paid); the ฿115.00 reverse debt stays in the row fields');
  assertSettlementInvariants(res, groups, 'screenshot2');
}

export function testBothScreenshotsCombinedEveryMemberReconciles() {
  const members = membersOf('ek', 'ton', 'nut', 'thi', 'ros');
  const expenses = [
    bill('s1-ton-gross', 'Ton bill', 'ton', 'ek', 541888),       // ek→ton 5418.88
    bill('s1-ton-gala', 'GALA share', 'ek', 'ton', 78105),        // ton→ek 781.05
    bill('s1-nut', 'Nut bill', 'nut', 'ek', 115930),              // ek→nut 1159.30
    bill('s1-thi', 'Thi bill', 'thi', 'ek', 11500),               // ek→thi 115.00
    bill('ros-thermal-ek', 'เสื้อลองจอน จากเกาหลี', 'ros', 'ek', 45000), // ek→ros 450 PAID
    bill('ros-gala', 'GALA Yuzawa Mountain field Lift Ticket', 'ek', 'ros', 78105), // ros→ek OPEN
    bill('s2-nut-gross', 'Nut bill (Thi)', 'nut', 'thi', 409529), // thi→nut 4095.29
    bill('s2-nut-rev', 'Nut share', 'thi', 'nut', 11500),         // nut→thi 115.00
    bill('s2-ton-gross', 'Ton bill (Thi)', 'ton', 'thi', 248288), // thi→ton 2482.88
    bill('s2-ton-rev', 'Ton share', 'thi', 'ton', 11500),         // ton→thi 115.00
    bill('ros-thermal-thi', 'เสื้อลองจอน จากเกาหลี', 'ros', 'thi', 60000), // thi→ros 600 PAID
    bill('ros-licence', 'ค่าธรรมเนียมใบขับขี่สากล1', 'thi', 'ros', 11500)  // ros→thi OPEN
  ];
  const transfers = [
    itemTransfer('t-ek-ros', 'ek', 'ros', 45000, 'ros-thermal-ek'),
    itemTransfer('t-thi-ros', 'thi', 'ros', 60000, 'ros-thermal-thi')
  ];
  const res = calculateSettlement(expenses, members, transfers);
  // Exact headline numbers from both screenshots (satang).
  eq(res.transactions.map(t => [t.from, t.to, t.amountMinor]).sort(),
    [['ek', 'nut', 115930], ['ek', 'thi', 11500], ['ek', 'ton', 463783], ['ros', 'ek', 78105],
     ['ros', 'thi', 11500], ['thi', 'nut', 398029], ['thi', 'ton', 236788]].sort(), 'netted transactions');
  const groups = groupOpenDebtsByPayer(res.ledger, res.transactions);
  eq(groups.find(g => g.from === 'ek').totalMinor, 591213, 'Ekkapob total to send ฿5,912.13');
  eq(groups.find(g => g.from === 'thi').totalMinor, 634817, 'Thinida total to send ฿6,348.17');
  eq(groups.find(g => g.from === 'ros').totalMinor, 89605, 'Rossukon total to send 781.05+115.00');
  eq([rowOf(groups, 'ek', 'ton').grossMinor, rowOf(groups, 'ek', 'ton').reverseGrossMinor], [541888, 78105], 'ek→ton gross/reverse');
  eq(headlineKind(rowOf(groups, 'ek', 'ros')), 'paid-all', 'ek→ros stamps all-paid (its own bills are paid)');
  eq(headlineKind(rowOf(groups, 'thi', 'ros')), 'paid-all', 'thi→ros stamps all-paid (its own bills are paid)');
  const paidAllRows = groups.flatMap(g => g.recipients.filter(r => headlineKind(r) === 'paid-all'));
  eq(paidAllRows.length, 2, 'only the two rows whose own bills are fully paid stamp all-paid');
  assertSettlementInvariants(res, groups, 'combined');
}

export function testFullyPaidBothDirectionsStillShowsPaidAll() {
  const members = membersOf('A', 'B');
  const expenses = [
    bill('b1', 'B fronts', 'B', 'A', 10000), // A→B 100.00
    bill('b2', 'A fronts', 'A', 'B', 4000)   // B→A 40.00
  ];
  const transfers = [itemTransfer('t1', 'A', 'B', 10000, 'b1'), itemTransfer('t2', 'B', 'A', 4000, 'b2')];
  const res = calculateSettlement(expenses, members, transfers);
  eq(res.transactions, [], 'nothing left to net');
  const groups = groupOpenDebtsByPayer(res.ledger, res.transactions);
  for (const [from, to, paid, revPaid] of [['A', 'B', 10000, 4000], ['B', 'A', 4000, 10000]]) {
    const r = rowOf(groups, from, to);
    eq([r.grossMinor, r.netMinor, r.paidMinor, r.reverseGrossMinor, r.reversePaidMinor, r.reverseNetMinor],
      [0, 0, paid, 0, revPaid, 0], `${from}→${to} fully paid both ways`);
    eq(headlineKind(r), 'paid-all', `${from}→${to} may show the paid-all stamp`);
  }
  assertSettlementInvariants(res, groups, 'fully-paid');
}

export function testZeroNetEqualOpenBillsKeepBothDirectionsVisible() {
  const members = membersOf('A', 'B');
  const expenses = [
    bill('b1', 'B fronts', 'B', 'A', 10000), // A→B 100 open
    bill('b2', 'A fronts', 'A', 'B', 10000)  // B→A 100 open
  ];
  const res = calculateSettlement(expenses, members, []);
  eq(res.transactions, [], 'pair nets to zero');
  const groups = groupOpenDebtsByPayer(res.ledger, res.transactions);
  for (const [from, to] of [['A', 'B'], ['B', 'A']]) {
    const r = rowOf(groups, from, to);
    eq([r.grossMinor, r.netMinor, r.reverseGrossMinor, r.reverseNetMinor, r.signedNetMinor],
      [10000, 0, 10000, 0, 0], `${from}→${to} zero-net`);
    eq(headlineKind(r), 'net0', `${from}→${to} headline`);
  }
  assertSettlementInvariants(res, groups, 'zero-net');
}

export function testNetPositivePairReverseIsAlreadyOffsetInNet() {
  const members = membersOf('ek', 'ton');
  const expenses = [
    bill('big', 'Ton fronts', 'ton', 'ek', 541888), // ek→ton 5418.88 gross
    bill('gala', 'Ek fronts gala', 'ek', 'ton', 78105) // ton→ek 781.05 gross
  ];
  const res = calculateSettlement(expenses, members, []);
  eq(res.transactions.map(t => [t.from, t.to, t.amountMinor]), [['ek', 'ton', 463783]], 'netted 4637.83');
  const groups = groupOpenDebtsByPayer(res.ledger, res.transactions);
  const ekTon = rowOf(groups, 'ek', 'ton');
  eq([ekTon.netMinor, ekTon.grossMinor, ekTon.reverseGrossMinor, ekTon.reverseNetMinor, ekTon.signedNetMinor],
    [463783, 541888, 78105, 0, 463783], 'ek→ton: reverse gross is shown, reverse net is already offset');
  eq(headlineKind(ekTon), 'amount', 'ek→ton headline stays the net amount');
  assertSettlementInvariants(res, groups, 'net-positive');
}

export function testPlainTransferDoesNotFakePaidAll() {
  const members = membersOf('ek', 'ros');
  const expenses = [
    bill('thermal', 'thermal', 'ros', 'ek', 45000),
    bill('gala', 'gala', 'ek', 'ros', 78105)
  ];
  // A plain (non-item) payment: the ledger bill stays gross-open, the money
  // nets as an adjustment — the row must not claim the bill itself was paid.
  const transfers = [{ id: 't1', fromId: 'ek', toId: 'ros', amountMinor: 45000 }];
  const res = calculateSettlement(expenses, members, transfers);
  eq(res.transactions.map(t => [t.from, t.to, t.amountMinor]), [['ros', 'ek', 78105]], 'reverse net survives plain payment');
  const groups = groupOpenDebtsByPayer(res.ledger, res.transactions);
  const r = rowOf(groups, 'ek', 'ros');
  eq([r.grossMinor, r.paidMinor, r.netMinor, r.reverseGrossMinor, r.reverseNetMinor], [45000, 0, 0, 78105, 78105], 'plain-transfer row');
  eq(headlineKind(r), 'net0', 'gross bills remain open in this direction');
  assertSettlementInvariants(res, groups, 'plain-transfer');
}

export function testPartlyPaidItemKeepsGrossReverseAndNetSeparate() {
  const members = membersOf('ek', 'ros');
  const expenses = [
    bill('thermal', 'thermal', 'ros', 'ek', 45000),
    bill('gala', 'gala', 'ek', 'ros', 78105)
  ];
  const transfers = [itemTransfer('t1', 'ek', 'ros', 10000, 'thermal')]; // only 100.00 of the 450 bill
  const res = calculateSettlement(expenses, members, transfers);
  eq(res.transactions.map(t => [t.from, t.to, t.amountMinor]), [['ros', 'ek', 43105]], '781.05 − 350.00 still open = 431.05');
  const groups = groupOpenDebtsByPayer(res.ledger, res.transactions);
  const r = rowOf(groups, 'ek', 'ros');
  eq([r.grossMinor, r.paidMinor, r.netMinor, r.reverseGrossMinor, r.reverseNetMinor, r.signedNetMinor],
    [35000, 10000, 0, 78105, 43105, -43105], 'partly-paid row');
  assertSettlementInvariants(res, groups, 'partly-paid');
}

export function testLegacyTransactionsWithoutBillsGroupBothDirections() {
  const groups = groupOpenDebtsByPayer([], [
    { from: 'A', to: 'B', amountMinor: 5000 },
    { from: 'B', to: 'A', amountMinor: 2000 },
    { from: 'A', to: 'B', amountMinor: 1000 }
  ]);
  const ab = rowOf(groups, 'A', 'B');
  eq([ab.netMinor, ab.grossMinor, ab.reverseNetMinor, ab.signedNetMinor], [4000, 0, 0, 4000], 'A→B legacy net 6000−2000');
  const ba = rowOf(groups, 'B', 'A');
  eq([ba.netMinor, ba.grossMinor, ba.reverseNetMinor, ba.signedNetMinor], [0, 0, 4000, -4000], 'B→A flipped legacy');
  eq(headlineKind(ba), 'reverse-amount', 'B→A with no bills and no gross still shows the reverse amount');
}

export function testMemberIdsContainingSeparatorsSurviveGrouping() {
  const members = membersOf('a|1', 'b|2');
  const expenses = [
    bill('x1', 'a fronts', 'a|1', 'b|2', 10000), // b|2→a|1 100
    bill('x2', 'b fronts', 'b|2', 'a|1', 3000)   // a|1→b|2 30
  ];
  const res = calculateSettlement(expenses, members, []);
  eq(res.transactions.map(t => [t.from, t.to, t.amountMinor]), [['b|2', 'a|1', 7000]], 'transaction ids intact');
  const groups = groupOpenDebtsByPayer(res.ledger, res.transactions);
  const r = rowOf(groups, 'a|1', 'b|2');
  assert(r, 'row for a|1→b|2 must exist with intact ids');
  eq([r.grossMinor, r.netMinor, r.reverseGrossMinor, r.reverseNetMinor], [3000, 0, 10000, 7000], 'separator-id row fields');
  assertSettlementInvariants(res, groups, 'separator-ids');
}

export function testVoidedEstimatedAndPendingBillsStayOutOfReverseTotals() {
  const members = membersOf('ek', 'ros');
  const expenses = [
    bill('thermal', 'thermal', 'ros', 'ek', 45000),
    bill('gala', 'gala', 'ek', 'ros', 78105),
    bill('voided', 'voided', 'ek', 'ros', 99999, { status: 'voided' }),
    bill('estimated', 'estimated', 'ros', 'ek', 77700, { isEstimated: true }),
    { id: 'pending', title: 'pending', netTotalMinor: 55500, payerPending: true, payments: [],
      allocations: [{ memberId: 'ek', amountMinor: 55500 }] }
  ];
  const transfers = [itemTransfer('t1', 'ek', 'ros', 45000, 'thermal')];
  const res = calculateSettlement(expenses, members, transfers);
  eq(res.transactions.map(t => [t.from, t.to, t.amountMinor]), [['ros', 'ek', 78105]], 'excluded bills change nothing');
  const groups = groupOpenDebtsByPayer(res.ledger, res.transactions);
  eq(rowOf(groups, 'ek', 'ros').reverseGrossMinor, 78105, 'reverse gross excludes voided/estimated/pending');
  assertSettlementInvariants(res, groups, 'excluded-bills');
}

export function testSelfEdgesAndEmptyInputsAreIgnored() {
  eq(groupOpenDebtsByPayer(), [], 'empty input');
  eq(groupOpenDebtsByPayer([], []), [], 'no bills, no transactions');
  const groups = groupOpenDebtsByPayer(
    [{ expenseId: 's', from: 'A', to: 'A', amountMinor: 100, remainingMinor: 100, settledMinor: 0 },
     { expenseId: 's2', from: '', to: 'B', amountMinor: 5, remainingMinor: 5, settledMinor: 0 }],
    [{ from: 'A', to: 'A', amountMinor: 10 }, { from: 'A', to: '', amountMinor: 10 }]
  );
  eq(groups, [], 'self / missing-member edges dropped');
}

export function testRandomWorldsKeepEveryDirectionConsistent() {
  // Property sweep: random multi-payer worlds + random valid payments (item
  // payments at gross, plain payments at the netted amount). After every step,
  // each member's balance must equal their transactions, and every recipient
  // row's gross/paid/net and their reverse mirrors must match the ledger.
  let seed = 20261226;
  const rnd = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const people = ['P1', 'P2', 'P3', 'P4'];
  const members = membersOf(...people);
  const equalShares = (ids, total) => ids.map((memberId, i) => ({
    memberId, amountMinor: Math.floor(total / ids.length) + (i < total % ids.length ? 1 : 0)
  }));
  for (let round = 0; round < 300; round++) {
    const expenses = [];
    const count = 1 + rnd(6);
    for (let e = 0; e < count; e++) {
      const total = 100 + rnd(20000);
      const payers = people.filter(() => rnd(3) === 0);
      if (!payers.length) payers.push(people[rnd(people.length)]);
      const payments = [];
      let left = total;
      payers.forEach((memberId, i) => {
        const amount = i === payers.length - 1 ? left : Math.floor(left * rnd(100) / 100);
        left -= amount;
        payments.push({ memberId, amountMinor: amount });
      });
      expenses.push({
        id: `e${round}-${e}`, title: 'x', date: '2026-10-06', netTotalMinor: total,
        payments, allocations: equalShares(people, total)
      });
    }
    const transfers = [];
    let state = calculateSettlement(expenses, members, transfers);
    const steps = rnd(4);
    for (let s = 0; s < steps; s++) {
      const open = state.ledger.filter(x => x.remainingMinor > 0);
      if (!open.length) break;
      const edge = open[rnd(open.length)];
      try {
        const plan = rnd(2)
          ? planTransfer({ expenses, transfers, fromId: edge.from, toId: edge.to, amountMinor: edge.remainingMinor, expenseIds: [edge.expenseId] })
          : planTransfer({ expenses, transfers, fromId: edge.from, toId: edge.to, amountMinor: Math.min(edge.remainingMinor, 1 + rnd(edge.remainingMinor)) });
        transfers.push({ id: `tr${round}-${s}`, fromId: edge.from, toId: edge.to, amountMinor: plan.amountMinor, expenseIds: plan.expenseIds, expenseItems: plan.expenseItems });
      } catch { /* plain amount above the pair net: skip this step */ }
      state = calculateSettlement(expenses, members, transfers);
      assertSettlementInvariants(state, groupOpenDebtsByPayer(state.ledger, state.transactions), `round ${round} step ${s}`);
    }
    assertSettlementInvariants(state, groupOpenDebtsByPayer(state.ledger, state.transactions), `round ${round} final`);
  }
}


export function testChangedSettlementAssetsStayCacheBusted() {
  // PR #96 changed app.js / utils/settlement.js / refresh.css but shipped them
  // under unchanged URLs, and the Pages deploy for that merge then failed — so
  // phones kept running the cached pre-fix modules and the all-paid stamp
  // stayed. Guard the bust params so the fix actually reaches browsers:
  // app.js is busted via its <script> query, settlement.js via its import
  // query (both importers must agree on the same version), refresh.css via
  // its <link> query.
  const root = path.resolve(import.meta.dirname, '../..');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const busts = [...html.matchAll(/settle-reverse=(\w+)/g)].map(m => m[1]);
  assert(html.includes('app.js?v=') && busts.length >= 2, 'index.html must bust app.js for the reverse-debt fix');
  assert(html.includes('refresh.css?v='), 'index.html must bust refresh.css for the reverse amount style');
  assert(busts.every(v => v === busts[0]), `app.js and refresh.css settle-reverse busts must match (got ${busts.join(',')})`);
  const app = fs.readFileSync(path.join(root, 'src/js/app.js'), 'utf8');
  const transfers = fs.readFileSync(path.join(root, 'src/js/settlement/transfers.js'), 'utf8');
  const ver = (src) => (src.match(/utils\/settlement\.js\?v=([\w-]+)/) || [])[1];
  assert(ver(app), 'app.js must import utils/settlement.js with a ?v= cache buster');
  eq(ver(transfers), ver(app), 'transfers.js must use the same settlement.js cache buster (one module instance)');
}


// Regression suite for the 2026-12-28 screenshots: (1) Anuwat's row for
// Thanutchaya showed "สุทธิ 0" + an open ฿115.00 bill that was not in the group
// total — the pair had already been paid as a plain netted transfer, so the
// total was right but the label hid it. (2) Fully-settled groups still showed
// "ยังมีบิลค้างให้เลือกจ่าย" under their names. The headline decision now lives in
// recipientHeadlineKind (utils) and follows the signed pair position; totals
// and transactions are unchanged in every scenario below.
export function testHeadlineKindUsesSignedPositionForPlainPaidFlipAndOffset() {
  const members = membersOf('anu', 'than');
  const plain = (id, from, to, amountMinor) => ({ id, fromId: from, toId: to, amountMinor, expenseIds: [], expenseItems: [] });
  const row = (expenses, transfers, from, to) => {
    const { ledger, transactions } = calculateSettlement(expenses, members, transfers);
    return rowOf(groupOpenDebtsByPayer(ledger, transactions), from, to);
  };
  const billA = bill('lic-a', 'fee', 'than', 'anu', 11500);   // anu owes than 11500
  const billB = bill('lic-b', 'fee2', 'anu', 'than', 11500);  // than owes anu 11500

  // Already paid as a plain netted transfer: nettedPaid (not owed, not in total).
  let r = row([billA], [plain('t1', 'anu', 'than', 11500)], 'anu', 'than');
  eq(r.grossMinor, 11500, 'plain-paid gross still open at bill level');
  eq(r.netMinor, 0, 'plain-paid net is zero');
  eq(recipientHeadlineKind(r), 'nettedPaid', 'plain-paid row kind');

  // True offset: open bills in both directions cancel.
  r = row([billA, billB], [], 'anu', 'than');
  eq(r.reverseGrossMinor, 11500, 'offset reverse gross');
  eq(recipientHeadlineKind(r), 'zero', 'offset row kind');

  // Plain overpayment flips the pair while the gross bill is still open:
  // signed position is negative — never label it net zero.
  r = row([billA], [plain('t1', 'anu', 'than', 23000)], 'anu', 'than');
  eq(r.signedNetMinor, -11500, 'flipped signed net');
  eq(recipientHeadlineKind(r), 'reverse', 'flipped-with-gross-open row kind');

  // Settled bill-by-bill: all paid.
  r = row([billA], [itemTransfer('t1', 'anu', 'than', 11500, 'lic-a')], 'anu', 'than');
  eq(recipientHeadlineKind(r), 'allPaid', 'item-paid row kind');

  // Untouched open bill: plain net amount.
  r = row([billA], [], 'anu', 'than');
  eq(recipientHeadlineKind(r), 'net', 'open bill row kind');
}

export function testGroupOpenGrossDrivesTheNetsToZeroNote() {
  const members = membersOf('anu', 'than');
  const groupOf = (expenses, transfers, from) => {
    const { ledger, transactions } = calculateSettlement(expenses, members, transfers);
    return groupOpenDebtsByPayer(ledger, transactions).find(g => g.from === from);
  };
  const billA = bill('lic-a', 'fee', 'than', 'anu', 11500);
  const billB = bill('lic-b', 'fee2', 'anu', 'than', 11500);

  // Screenshot 2 shape: every bill settled → no open gross → no
  // "ยังมีบิลค้างให้เลือกจ่าย" note under the payer name.
  const paidGroup = groupOf([billA], [itemTransfer('t1', 'anu', 'than', 11500, 'lic-a')], 'anu');
  eq(openGrossMinorOfGroup(paidGroup), 0, 'settled group has no open gross');

  // Offset pair: gross bills remain pickable, so the note is correct there.
  const offsetGroup = groupOf([billA, billB], [], 'anu');
  eq(openGrossMinorOfGroup(offsetGroup), 11500, 'offset group gross-open total');

  eq(openGrossMinorOfGroup(null), 0, 'null group is safe');
  eq(openGrossMinorOfGroup({}), 0, 'empty group is safe');
  eq(recipientHeadlineKind(), 'zero', 'missing row falls back to zero kind');
  eq(recipientHeadlineKind({ netMinor: 500, signedNetMinor: 500 }), 'net', 'signed-only row');
}


// Payment-approval gate (settlement-page security): a non-admin member's
// recorded payment stays `pending` — invisible to every balance — until a
// trip admin approves it. Legacy records without the field count as approved.
export function testTransferApprovalDefaultsAndFiltering() {
  eq(transferApprovalOf(null), 'approved', 'missing transfer is legacy-approved');
  eq(transferApprovalOf({}), 'approved', 'legacy doc without the field is approved');
  eq(transferApprovalOf({ approvalStatus: 'pending' }), 'pending', 'pending passthrough');
  eq(transferApprovalOf({ approvalStatus: 'rejected' }), 'rejected', 'rejected passthrough');
  eq(transferApprovalOf({ approvalStatus: 'weird' }), 'approved', 'unexpected value falls back to approved');
  const list = [
    { id: 'a' },
    { id: 'b', approvalStatus: 'approved' },
    { id: 'c', approvalStatus: 'pending' },
    { id: 'd', approvalStatus: 'rejected' }
  ];
  eq(effectiveTransfers(list).map(t => t.id).join(','), 'a,b', 'effective keeps approved + legacy only');
  eq(pendingTransfersOf(list).map(t => t.id).join(','), 'c', 'pending list');
  eq(effectiveTransfers(null).length, 0, 'null transfers safe');
  eq(pendingBillMinorByExpense(null).size, 0, 'null pending map safe');
}

export function testPendingPaymentsDoNotMoveBalances() {
  const members = membersOf('anu', 'than');
  const billA = bill('lic-a', 'fee', 'than', 'anu', 11500);   // anu owes than 11500
  const pendingPlain = { id: 'tp', fromId: 'anu', toId: 'than', amountMinor: 11500, approvalStatus: 'pending', expenseIds: [], expenseItems: [] };
  const pendingItem = { id: 'ti', fromId: 'anu', toId: 'than', amountMinor: 11500, approvalStatus: 'pending', expenseIds: ['lic-a'], expenseItems: [{ expenseId: 'lic-a', amountMinor: 11500 }] };
  const approvedPlain = { id: 'ta', fromId: 'anu', toId: 'than', amountMinor: 11500, expenseIds: [], expenseItems: [] };
  const rejectedPlain = { ...pendingPlain, id: 'tr', approvalStatus: 'rejected' };

  // Plain pending: the debt is still suggested in full — not paid yet.
  let out = calculateSettlement([billA], members, [pendingPlain]);
  eq(out.transactions.length, 1, 'pending plain still owes');
  eq(out.transactions[0].amountMinor, 11500, 'pending plain owes the full amount');
  // The same record as legacy-approved settles it.
  out = calculateSettlement([billA], members, [approvedPlain]);
  eq(out.transactions.length, 0, 'approved (legacy) settles the pair');
  // Item-attributed pending: bill still gross-open, nothing settled.
  out = calculateSettlement([billA], members, [pendingItem]);
  const groups = groupOpenDebtsByPayer(out.ledger, out.transactions);
  eq(rowOf(groups, 'anu', 'than').grossMinor, 11500, 'pending-attributed bill still gross-open');
  eq(rowOf(groups, 'anu', 'than').paidMinor, 0, 'pending attribution is not paidMinor');
  // Rejected behaves exactly like nothing was recorded.
  out = calculateSettlement([billA], members, [rejectedPlain]);
  eq(out.transactions[0]?.amountMinor, 11500, 'rejected ignored like pending');

  // Receipts: settledMinor ignores pending, counts approved.
  const stPending = buildSettlementStatements([billA], members, { transfers: [pendingPlain] });
  eq(stPending.find(r => r.memberId === 'anu').settledMinor, 0, 'statement settledMinor excludes pending');
  const stApproved = buildSettlementStatements([billA], members, { transfers: [approvedPlain] });
  eq(stApproved.find(r => r.memberId === 'anu').settledMinor, 11500, 'statement settledMinor includes approved');

  // Planning ignores pending: the full remainder is still plannable while a
  // payment awaits review, and its bill stays selectable.
  const plan = planTransfer({ expenses: [billA], transfers: [pendingPlain], fromId: 'anu', toId: 'than', amountMinor: 11500, expenseIds: [] });
  eq(plan.remainingMinor, 11500, 'plan ignores pending plain payment');
  const plan2 = planTransfer({ expenses: [billA], transfers: [pendingItem], fromId: 'anu', toId: 'than', amountMinor: 11500, expenseIds: ['lic-a'] });
  eq(plan2.expenseItems[0].amountMinor, 11500, 'plan ignores pending attribution');

  // The maps behind the orange "รอแอดมินตรวจสอบ" bill rows.
  const byBill = pendingBillMinorByExpense([pendingItem, pendingPlain]);
  eq(byBill.get(JSON.stringify(['lic-a', 'anu', 'than'])), 11500, 'pending bill map hit');
  eq(byBill.get(JSON.stringify(['lic-a', 'than', 'anu'])), undefined, 'pending bill map is directional');
  eq(pendingPlainMinorByPair([pendingItem, pendingPlain]).get(JSON.stringify(['anu', 'than'])), 11500, 'plain pair map');
  eq(pendingMinorByPair([pendingItem, pendingPlain]).get(JSON.stringify(['anu', 'than'])), 23000, 'pair total sums both kinds');
  eq(pendingMinorByPair([approvedPlain]).size, 0, 'approved excluded from pending maps');
}


// 2026-12-28 screenshot: Nattaya's bill to Rossukon shows จ่ายแล้ว but her row
// carried no จ่ายแล้วทั้งหมด stamp (it showed the ฿300.00 reverse amount as
// the headline) while other fully-paid rows stamped. The stamp describes THIS
// direction's bills: all paid here → stamp, even when the pair flipped; the
// amount owed back rides on the row's reverse fields (UI sub-line) and the
// opposite group, so no money is hidden.
export function testFullyPaidDirectionStampsAllPaidEvenWhenPairFlipped() {
  const members = membersOf('nat', 'ros');
  const billFwd = bill('shirt', 'เสื้อลองจอน จากเกาหลี', 'ros', 'nat', 30000); // nat→ros 300
  const billRev = bill('rev', 'reverse bill', 'nat', 'ros', 30000);          // ros→nat 300
  const item300 = itemTransfer('t1', 'nat', 'ros', 30000, 'shirt');
  const plain300 = { id: 't2', fromId: 'nat', toId: 'ros', amountMinor: 30000, expenseIds: [], expenseItems: [] };
  const row = (expenses, transfers) => {
    const { ledger, transactions } = calculateSettlement(expenses, members, transfers);
    return rowOf(groupOpenDebtsByPayer(ledger, transactions), 'nat', 'ros');
  };

  // Double-recorded pair (item + plain for the same bill): flipped, but
  // nat's own bills are all paid.
  let r = row([billFwd], [item300, plain300]);
  eq([r.grossMinor, r.paidMinor, r.reverseNetMinor, r.signedNetMinor], [0, 30000, 30000, -30000], 'double-recorded fields');
  eq(recipientHeadlineKind(r), 'allPaid', 'double-recorded pair still stamps');

  // Reverse bill still open the other way: same stamp, reverse fields intact.
  r = row([billFwd, billRev], [item300]);
  eq([r.grossMinor, r.paidMinor, r.reverseGrossMinor, r.reverseNetMinor], [0, 30000, 30000, 30000], 'reverse-open fields');
  eq(recipientHeadlineKind(r), 'allPaid', 'reverse-open pair still stamps this direction');

  // Partly paid this direction: no stamp — the flipped amount headlines.
  r = row([billFwd, billRev], [itemTransfer('t0', 'nat', 'ros', 10000, 'shirt')]);
  eq([r.grossMinor, r.paidMinor, r.reverseNetMinor, r.signedNetMinor], [20000, 10000, 10000, -10000], 'partly-paid flipped fields');
  eq(recipientHeadlineKind(r), 'reverse', 'partly paid + flipped shows reverse amount, no stamp');
}
