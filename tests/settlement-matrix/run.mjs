/**
 * Settlement item-payment test matrix.
 *
 * 26 families (16 positive, 10 negative) × 20 variants = 520 cases.
 * Every case runs 10 seeded rounds (5,000 rounds in total). A positive case must
 * be accepted and keep every invariant; a negative case must be rejected and leave
 * the ledger untouched. Writes docs/test-reports/settlement-item-matrix.md.
 *
 *   node tests/settlement-matrix/run.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  billEdges, settleEdges, settleByBill, calculateSettlement, planTransfer,
  pairBillItems, selectableBillItems, groupOpenDebtsByPayer
} from '../../src/js/utils/settlement.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ROUNDS = 10;
const VARIANTS = 20;

let assertions = 0;
function check(condition, message) {
  assertions++;
  if (!condition) throw new Error(message);
}

function makeRng(seed) {
  let state = seed >>> 0;
  return (max) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return max ? state % max : state;
  };
}
function hashSeed(...parts) {
  let h = 2166136261;
  for (const ch of parts.join('|')) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h;
}
function partition(total, count, rnd) {
  if (count <= 1) return [total];
  const cuts = Array.from({ length: count - 1 }, () => rnd(total + 1)).sort((a, b) => a - b);
  const points = [0, ...cuts, total];
  return points.slice(1).map((p, i) => p - points[i]);
}
const clone = (x) => JSON.parse(JSON.stringify(x));
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------- world generation ----------
function makeMembers(count) {
  return Array.from({ length: count }, (_, i) => ({ id: `m${i}`, displayName: `M${i}` }));
}

function makeExpense(rnd, id, members, opts = {}) {
  const ids = members.map(m => m.id);
  const total = 1 + rnd(opts.maxTotal || 200000);
  const payerCount = opts.single ? 1 : 1 + rnd(Math.min(3, ids.length));
  const payers = [...ids].sort(() => rnd(3) - 1).slice(0, payerCount);
  const partsCount = 2 + rnd(ids.length - 1);
  const participants = [...ids].sort(() => rnd(3) - 1).slice(0, partsCount);
  const paySplit = partition(total, payers.length, rnd);
  const shareSplit = partition(total, participants.length, rnd);
  const expense = {
    id,
    title: `bill ${id}`,
    date: `2026-01-${String(10 + (rnd(18))).padStart(2, '0')}`,
    netTotalMinor: total,
    currency: 'THB',
    payments: payers.map((memberId, i) => ({ memberId, amountMinor: paySplit[i] })),
    allocations: participants.map((memberId, i) => ({ memberId, amountMinor: shareSplit[i] }))
  };
  return expense;
}

/** Generic world with `bills` real bills. First bill always has a debtor→creditor pair. */
function makeWorld(rnd, { people = 3, bills = 4, single = false, maxTotal } = {}) {
  const members = makeMembers(people);
  const expenses = [];
  for (let i = 0; i < bills; i++) expenses.push(makeExpense(rnd, `e${i}`, members, { single, maxTotal }));
  return { members, expenses };
}

/** Two bills that point in opposite directions between A and B. */
function twoWayWorld(rnd, a, b) {
  const members = makeMembers(3);
  const [A, B] = ['m0', 'm1'];
  const expenses = [
    { id: 'w1', title: 'A pays, shared', date: '2026-01-11', netTotalMinor: a, currency: 'THB',
      payments: [{ memberId: A, amountMinor: a }],
      allocations: [{ memberId: A, amountMinor: a / 2 }, { memberId: B, amountMinor: a / 2 }] },
    { id: 'w2', title: 'B pays, shared', date: '2026-01-12', netTotalMinor: b, currency: 'THB',
      payments: [{ memberId: B, amountMinor: b }],
      allocations: [{ memberId: A, amountMinor: b / 2 }, { memberId: B, amountMinor: b / 2 }] }
  ];
  return { members, expenses, A, B, a, b };
}

function calc(world, transfers = [], opts = {}) {
  return calculateSettlement(world.expenses, world.members, transfers, opts);
}
function pairValue(transactions, x, y) {
  let v = 0;
  for (const t of transactions) {
    if (t.from === x && t.to === y) v += t.amountMinor;
    if (t.from === y && t.to === x) v -= t.amountMinor;
  }
  return v;
}
function openPairs(ledger) {
  const seen = new Map();
  for (const e of ledger) if (e.remainingMinor > 0) seen.set(`${e.from}|${e.to}`, [e.from, e.to]);
  return [...seen.values()];
}
function remainingMap(ledger) {
  return new Map(ledger.map(e => [`${e.expenseId}|${e.from}|${e.to}`, e.remainingMinor]));
}
function assertFlowMatchesBalances(res, label) {
  const flow = new Map(res.balances.map(r => [r.memberId, 0]));
  for (const t of res.transactions) {
    check(Number.isSafeInteger(t.amountMinor) && t.amountMinor > 0, `${label}: transaction amount positive integer`);
    check(t.from !== t.to, `${label}: no self transaction`);
    flow.set(t.from, flow.get(t.from) - t.amountMinor);
    flow.set(t.to, flow.get(t.to) + t.amountMinor);
  }
  for (const r of res.balances) check(flow.get(r.memberId) === r.net, `${label}: flow conserves ${r.memberId}`);
  check(res.balances.reduce((s, r) => s + r.net, 0) === 0, `${label}: balances sum to zero`);
}
function assertLedgerSound(res, label) {
  for (const e of res.ledger) {
    check(e.remainingMinor >= 0 && e.settledMinor >= 0, `${label}: non-negative ledger ${e.expenseId}`);
    check(e.remainingMinor + e.settledMinor === e.amountMinor, `${label}: ledger adds up ${e.expenseId}`);
    check(e.from !== e.to, `${label}: ledger no self edge`);
  }
}
function invariants(world, transfers, label) {
  const res = calc(world, transfers);
  assertFlowMatchesBalances(res, label);
  assertLedgerSound(res, label);
  return res;
}
/** Applies a planned payment the way recordTransfer stores it. */
function applyPlan(transfers, plan, fromId, toId) {
  transfers.push({
    id: `t${transfers.length}`, fromId, toId, amountMinor: plan.amountMinor,
    expenseIds: plan.expenseIds, expenseItems: plan.expenseItems
  });
}
/** Asserts that paying `plan` from x→y moved exactly that much, and nothing else. */
function assertPaymentEffect(before, after, plan, x, y, label) {
  check(pairValue(after.transactions, x, y) === pairValue(before.transactions, x, y) - plan.amountMinor,
    `${label}: pair ${x}->${y} reduced by exactly ${plan.amountMinor}`);
  const bNet = new Map(before.balances.map(r => [r.memberId, r.net]));
  for (const r of after.balances) {
    const delta = r.net - bNet.get(r.memberId);
    const expect = r.memberId === x ? plan.amountMinor : r.memberId === y ? -plan.amountMinor : 0;
    check(delta === expect, `${label}: ${r.memberId} balance moved by ${expect}`);
  }
  const rb = remainingMap(before.ledger);
  const ra = remainingMap(after.ledger);
  const picked = new Set(plan.expenseIds.map(id => `${id}|${x}|${y}`));
  for (const [key, value] of rb) {
    if (picked.has(key)) check(ra.get(key) === 0, `${label}: picked bill settled ${key}`);
    else check(ra.get(key) === value, `${label}: unpicked bill untouched ${key}`);
  }
}
function expectReject(fn, label) {
  let threw = false;
  try { fn(); } catch { threw = true; }
  check(threw, `${label}: expected rejection`);
}

// ---------- families ----------
// Each family: (rnd, variant) => runs assertions; throws on failure.
const FAMILIES = [
  { id: 'P01', polarity: '+', title: 'Pay every open bill of one pair at gross amounts', run(rnd, v) {
    const w = makeWorld(rnd, { people: 2 + (v % 4), bills: 2 + (v % 5) });
    const before = invariants(w, [], 'P01 before');
    const pairs = openPairs(before.ledger);
    check(pairs.length > 0, 'P01 a pair must be open');
    const [x, y] = pairs[rnd(pairs.length)];
    const ids = selectableBillItems(before.ledger, x, y).map(e => e.expenseId);
    const plan = planTransfer({ expenses: w.expenses, transfers: [], fromId: x, toId: y, amountMinor: ids.reduce((s, id) => s + before.ledger.find(e => e.expenseId === id && e.from === x && e.to === y).remainingMinor, 0), expenseIds: ids });
    const transfers = []; applyPlan(transfers, plan, x, y);
    const after = invariants(w, transfers, 'P01 after');
    assertPaymentEffect(before, after, plan, x, y, 'P01');
    check(selectableBillItems(after.ledger, x, y).length === 0, 'P01 no open bills left for the pair');
  } },
  { id: 'P02', polarity: '+', title: 'Pay a subset of one pair’s bills; the rest stay open', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3 + (v % 3), bills: 3 + (v % 5) });
    const before = invariants(w, [], 'P02 before');
    const pairs = openPairs(before.ledger);
    const [x, y] = pairs[rnd(pairs.length)];
    const open = selectableBillItems(before.ledger, x, y);
    const subset = open.filter(() => rnd(2) === 0);
    if (!subset.length) subset.push(open[0]);
    const amount = subset.reduce((s, e) => s + e.remainingMinor, 0);
    const plan = planTransfer({ expenses: w.expenses, fromId: x, toId: y, amountMinor: amount, expenseIds: subset.map(e => e.expenseId) });
    const transfers = []; applyPlan(transfers, plan, x, y);
    const after = invariants(w, transfers, 'P02 after');
    assertPaymentEffect(before, after, plan, x, y, 'P02');
    check(selectableBillItems(after.ledger, x, y).length === open.length - subset.length, 'P02 unpicked bills still open');
  } },
  { id: 'P03', polarity: '+', title: 'Gross payment does not offset the opposite bills', run(rnd, v) {
    const a = 2 * (2 + rnd(5000)) + v * 2; const b = 2 * (2 + rnd(5000)) + v * 4;
    const w = twoWayWorld(rnd, a, b);
    const before = invariants(w, [], 'P03 before');
    const plan = planTransfer({ expenses: w.expenses, fromId: w.B, toId: w.A, amountMinor: a / 2, expenseIds: ['w1'] });
    const transfers = []; applyPlan(transfers, plan, w.B, w.A);
    const after = invariants(w, transfers, 'P03 after');
    assertPaymentEffect(before, after, plan, w.B, w.A, 'P03');
    check(after.ledger.find(e => e.expenseId === 'w2').remainingMinor === b / 2, 'P03 reverse bill still fully open');
    check(pairValue(after.transactions, w.B, w.A) === -b / 2, 'P03 remaining is what A owes B');
  } },
  { id: 'P04', polarity: '+', title: 'Plain payment of exactly the netted amount clears the pair', run(rnd, v) {
    const b = 2 * (2 + rnd(5000)); const a = b + 2 * (1 + rnd(5000) + v);
    const w = twoWayWorld(rnd, a, b);
    const before = invariants(w, [], 'P04 before');
    const net = pairValue(before.transactions, w.B, w.A);
    check(net > 0, 'P04 precondition: B owes A');
    const plan = planTransfer({ expenses: w.expenses, transfers: [], fromId: w.B, toId: w.A, amountMinor: net });
    const transfers = []; applyPlan(transfers, plan, w.B, w.A);
    const after = invariants(w, transfers, 'P04 after');
    check(pairValue(after.transactions, w.B, w.A) === 0, 'P04 pair cleared');
    assertPaymentEffect(before, after, plan, w.B, w.A, 'P04');
  } },
  { id: 'P05', polarity: '+', title: 'After a plain netted payment the pair is sealed — no double recording', run(rnd, v) {
    // Regression for the 2 Jan 2027 owner report: recording the plain net and
    // THEN the same bill again stamped the bill paid and minted a phantom
    // reverse credit (“โอนให้ … ฿300”). The pair's approved payments may never
    // exceed its gross bills, so once the net is recorded nothing more fits.
    const b = 2 * (2 + rnd(5000)); const a = b + 2 * (1 + rnd(5000) + v);
    const w = twoWayWorld(rnd, a, b);
    const before = invariants(w, [], 'P05 before');
    const transfers = [];
    const net = pairValue(before.transactions, w.B, w.A);
    check(net > 0, 'P05 precondition: B owes A');
    applyPlan(transfers, planTransfer({ expenses: w.expenses, transfers, fromId: w.B, toId: w.A, amountMinor: net }), w.B, w.A);
    const mid = invariants(w, transfers, 'P05 mid');
    check(pairValue(mid.transactions, w.B, w.A) === 0, 'P05 netted to zero first');
    // The bill w1 (a/2) is still "open" in the ledger, but B already sent the
    // net that covers it — re-recording it must be rejected.
    expectReject(() => planTransfer({ expenses: w.expenses, transfers, fromId: w.B, toId: w.A, amountMinor: a / 2, expenseIds: ['w1'] }), 'P05 attributed re-record over the recorded total');
    // A plain extra amount is capped by the net (0) — also sealed.
    expectReject(() => planTransfer({ expenses: w.expenses, transfers, fromId: w.B, toId: w.A, amountMinor: 1 }), 'P05 plain extra over the netted balance');
    const after = invariants(w, transfers, 'P05 after');
    check(pairValue(after.transactions, w.B, w.A) === 0, 'P05 pair stays clear');
    check(after.transactions.length === 0, 'P05 no reverse debt minted');
    check(sameJson(after.ledger, mid.ledger), 'P05 ledger untouched by the rejected records');
  } },
  { id: 'P06', polarity: '+', title: 'Gross bill payment first, then a plain payment of the remainder', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 3 + (v % 4) });
    const before = invariants(w, [], 'P06 before');
    const pairs = openPairs(before.ledger);
    const [x, y] = pairs[rnd(pairs.length)];
    const open = selectableBillItems(before.ledger, x, y);
    const first = open[0];
    const transfers = [];
    const plan = planTransfer({ expenses: w.expenses, fromId: x, toId: y, amountMinor: first.remainingMinor, expenseIds: [first.expenseId] });
    applyPlan(transfers, plan, x, y);
    const mid = invariants(w, transfers, 'P06 mid');
    assertPaymentEffect(before, mid, plan, x, y, 'P06');
    const rest = pairValue(mid.transactions, x, y);
    if (rest > 0) {
      const plan2 = planTransfer({ expenses: w.expenses, transfers, fromId: x, toId: y, amountMinor: rest });
      applyPlan(transfers, plan2, x, y);
      const after = invariants(w, transfers, 'P06 after');
      check(pairValue(after.transactions, x, y) === 0, 'P06 remainder cleared');
    }
  } },
  { id: 'P07', polarity: '+', title: 'Deleting a recorded item payment restores the earlier state', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 3 + (v % 4) });
    const before = invariants(w, [], 'P07 before');
    const [x, y] = openPairs(before.ledger)[0];
    const open = selectableBillItems(before.ledger, x, y);
    const plan = planTransfer({ expenses: w.expenses, fromId: x, toId: y, amountMinor: open[0].remainingMinor, expenseIds: [open[0].expenseId] });
    const transfers = []; applyPlan(transfers, plan, x, y);
    invariants(w, transfers, 'P07 applied');
    const undone = invariants(w, [], 'P07 undone');
    check(sameJson(undone.transactions, before.transactions), 'P07 transactions restored');
    check(sameJson(undone.ledger, before.ledger), 'P07 ledger restored');
  } },
  { id: 'P08', polarity: '+', title: 'Voided bills never enter the ledger or the transfers', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 2 + (v % 4) });
    const base = invariants(w, [], 'P08 base');
    const voided = { ...makeExpense(rnd, 'void-x', w.members), status: 'voided' };
    const withVoid = { members: w.members, expenses: [...w.expenses, voided] };
    const res = invariants(withVoid, [], 'P08 with voided');
    check(!res.ledger.some(e => e.expenseId === 'void-x'), 'P08 voided not in ledger');
    check(sameJson(res.transactions, base.transactions), 'P08 voided does not change what is owed');
    expectReject(() => planTransfer({ expenses: withVoid.expenses, fromId: voided.allocations[0].memberId, toId: voided.payments[0].memberId, amountMinor: 1, expenseIds: ['void-x'] }), 'P08 voided id selectable');
  } },
  { id: 'P09', polarity: '+', title: 'Estimated bills are excluded until includeEstimated is on', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 2 + (v % 3) });
    const base = invariants(w, [], 'P09 base');
    const est = { ...makeExpense(rnd, 'est-x', w.members), isEstimated: true };
    const world = { members: w.members, expenses: [...w.expenses, est] };
    const res = invariants(world, [], 'P09 with estimate');
    check(sameJson(res.transactions, base.transactions), 'P09 estimate excluded by default');
    check(!res.ledger.some(e => e.expenseId === 'est-x'), 'P09 estimate not in ledger');
    const projected = calc(world, [], { includeEstimated: true });
    check(projected.ledger.some(e => e.expenseId === 'est-x'), 'P09 estimate present when projected');
  } },
  { id: 'P10', polarity: '+', title: 'Bills with no payer assigned stay out of everyone’s balance', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 2 + (v % 3) });
    const base = invariants(w, [], 'P10 base');
    const pending = { ...makeExpense(rnd, 'pend-x', w.members), payerPending: true };
    const res = invariants({ members: w.members, expenses: [...w.expenses, pending] }, [], 'P10 pending');
    check(sameJson(res.transactions, base.transactions), 'P10 pending excluded');
    check(!res.ledger.some(e => e.expenseId === 'pend-x'), 'P10 pending not in ledger');
  } },
  { id: 'P11', polarity: '+', title: 'Paying one pair does not change the other pairs’ open bills', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3 + (v % 3), bills: 4 + (v % 4) });
    const before = invariants(w, [], 'P11 before');
    const pairs = openPairs(before.ledger);
    const [x, y] = pairs[rnd(pairs.length)];
    const open = selectableBillItems(before.ledger, x, y);
    const plan = planTransfer({ expenses: w.expenses, fromId: x, toId: y, amountMinor: open.reduce((s, e) => s + e.remainingMinor, 0), expenseIds: open.map(e => e.expenseId) });
    const transfers = []; applyPlan(transfers, plan, x, y);
    const after = invariants(w, transfers, 'P11 after');
    const rb = remainingMap(before.ledger), ra = remainingMap(after.ledger);
    for (const [key, value] of rb) {
      const [, ef, et] = key.split('|');
      const sameDirPair = (ef === x && et === y);
      if (!sameDirPair) check(ra.get(key) === value, `P11 other pair untouched ${key}`);
    }
  } },
  { id: 'P12', polarity: '+', title: 'Bill edges conserve the money owed on multi-payer bills', run(rnd, v) {
    const w = makeWorld(rnd, { people: 2 + (v % 4), bills: 3 + (v % 4) });
    const edges = billEdges(w.expenses, { includeEstimated: true });
    const total = edges.reduce((s, e) => s + e.amountMinor, 0);
    let expected = 0;
    for (const exp of w.expenses) {
      const net = new Map();
      for (const p of exp.payments) net.set(p.memberId, (net.get(p.memberId) || 0) + p.amountMinor);
      for (const a of exp.allocations) net.set(a.memberId, (net.get(a.memberId) || 0) - a.amountMinor);
      for (const n of net.values()) if (n < 0) expected += -n;
    }
    check(total === expected, `P12 edges total ${total} equals owed ${expected}`);
    for (const e of edges) check(e.amountMinor > 0, 'P12 positive edges');
  } },
  { id: 'P13', polarity: '+', title: 'Repeated bill ids in a selection count once', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 3 + (v % 3) });
    const before = invariants(w, [], 'P13 before');
    const [x, y] = openPairs(before.ledger)[0];
    const open = selectableBillItems(before.ledger, x, y);
    const ids = open.map(e => e.expenseId);
    const plan = planTransfer({ expenses: w.expenses, fromId: x, toId: y, amountMinor: open.reduce((s, e) => s + e.remainingMinor, 0), expenseIds: [...ids, ...ids] });
    check(plan.expenseIds.length === ids.length, 'P13 unique ids');
    check(plan.amountMinor === open.reduce((s, e) => s + e.remainingMinor, 0), 'P13 amount counted once');
  } },
  { id: 'P14', polarity: '+', title: 'Paying every bill item-by-item clears all balances', run(rnd, v) {
    const w = makeWorld(rnd, { people: 2 + (v % 4), bills: 2 + (v % 6) });
    const transfers = [];
    for (let guard = 0; guard < 200; guard++) {
      const res = calc(w, transfers);
      const pairs = openPairs(res.ledger);
      if (!pairs.length) break;
      const [x, y] = pairs[0];
      const open = selectableBillItems(res.ledger, x, y);
      const plan = planTransfer({ expenses: w.expenses, transfers, fromId: x, toId: y, amountMinor: open.reduce((s, e) => s + e.remainingMinor, 0), expenseIds: open.map(e => e.expenseId) });
      applyPlan(transfers, plan, x, y);
    }
    const end = invariants(w, transfers, 'P14 end');
    check(end.transactions.length === 0, 'P14 nothing left to pay');
    check(end.balances.every(r => r.net === 0), 'P14 all balances zero');
  } },
  { id: 'P15', polarity: '+', title: 'Netted payments, one per transaction, clear everything', run(rnd, v) {
    const w = makeWorld(rnd, { people: 2 + (v % 5), bills: 2 + (v % 6), maxTotal: 1000 + v * 37 });
    const transfers = [];
    const start = calc(w, transfers);
    for (const t of start.transactions) {
      const plan = planTransfer({ expenses: w.expenses, transfers, fromId: t.from, toId: t.to, amountMinor: t.amountMinor });
      applyPlan(transfers, plan, t.from, t.to);
    }
    const end = invariants(w, transfers, 'P15 end');
    check(end.transactions.length === 0, 'P15 nothing left');
  } },

  { id: 'P16', polarity: '+', title: 'Every open bill is listed under its payer, even when the pair nets to zero', run(rnd, v) {
    let w;
    if (v % 2 === 0) {
      // Zero net: each person fronted a bill the other shares equally.
      const a = 2 * (2 + rnd(5000)) + v;
      w = twoWayWorld(rnd, a, a);
    } else {
      w = makeWorld(rnd, { people: 2 + (v % 4), bills: 3 + (v % 5) });
    }
    const transfers = [];
    const start = invariants(w, transfers, 'P16 start');
    if (rnd(2) && openPairs(start.ledger).length) {
      const [x, y] = openPairs(start.ledger)[0];
      const open = selectableBillItems(start.ledger, x, y);
      const part = open.slice(0, 1);
      applyPlan(transfers, planTransfer({ expenses: w.expenses, fromId: x, toId: y, amountMinor: part[0].remainingMinor, expenseIds: [part[0].expenseId] }), x, y);
    }
    const res = invariants(w, transfers, 'P16 after');
    const groups = groupOpenDebtsByPayer(res.ledger, res.transactions);
    for (const e of res.ledger.filter(e => e.remainingMinor > 0)) {
      const row = groups.find(g => g.from === e.from)?.recipients.find(r => r.to === e.to);
      check(row, 'P16 open bill ' + e.expenseId + ' has a listed row');
    }
    for (const g of groups) {
      for (const r of g.recipients) {
        const gross = res.ledger.filter(e => e.from === g.from && e.to === r.to && e.remainingMinor > 0).reduce((s, e) => s + e.remainingMinor, 0);
        check(r.grossMinor === gross, 'P16 gross matches open bills');
        check(r.netMinor === Math.max(0, pairValue(res.transactions, g.from, r.to)), 'P16 net matches transactions (0 when the pair flips)');
        check(r.grossMinor > 0 || r.netMinor > 0 || r.paidMinor > 0, 'P16 no empty rows');
        const paid = res.ledger.filter(e => e.from === g.from && e.to === r.to).reduce((x, e) => x + e.settledMinor, 0);
        check(r.paidMinor === paid, 'P16 paid total matches settled bills');
      }
      check(g.totalMinor === res.transactions.filter(t => t.from === g.from).reduce((s, t) => s + t.amountMinor, 0), 'P16 payer total');
    }
    check(groups.reduce((s, g) => s + g.totalMinor, 0) === res.transactions.reduce((s, t) => s + t.amountMinor, 0), 'P16 totals add up');
    if (v % 2 === 0 && !transfers.length) {
      const b = groups.find(g => g.from === w.B);
      check(b && b.recipients.some(r => r.to === w.A && r.grossMinor > 0 && r.netMinor === 0), 'P16 zero-net pair still listed');
    }
  } },

  // ---------- negative families ----------
  { id: 'N01', polarity: '-', title: 'Selecting a bill that is owed in the opposite direction is rejected', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 3 + (v % 4) });
    const before = invariants(w, [], 'N01 before');
    const snapshot = clone(before.transactions);
    const e = before.ledger[rnd(before.ledger.length)];
    expectReject(() => planTransfer({ expenses: w.expenses, fromId: e.to, toId: e.from, amountMinor: e.remainingMinor, expenseIds: [e.expenseId] }), 'N01');
    check(sameJson(snapshot, calc(w, []).transactions), 'N01 state unchanged');
  } },
  { id: 'N02', polarity: '-', title: 'A bill that is already paid cannot be paid again', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 3 + (v % 4) });
    const before = invariants(w, [], 'N02 before');
    const [x, y] = openPairs(before.ledger)[0];
    const e = selectableBillItems(before.ledger, x, y)[0];
    const transfers = [];
    applyPlan(transfers, planTransfer({ expenses: w.expenses, fromId: x, toId: y, amountMinor: e.remainingMinor, expenseIds: [e.expenseId] }), x, y);
    const snapshot = clone(transfers);
    expectReject(() => planTransfer({ expenses: w.expenses, transfers, fromId: x, toId: y, amountMinor: e.remainingMinor, expenseIds: [e.expenseId] }), 'N02');
    check(sameJson(snapshot, transfers), 'N02 transfers unchanged');
  } },
  { id: 'N03', polarity: '-', title: 'Amount that differs from the selected bills is rejected', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 3 + (v % 4) });
    const before = invariants(w, [], 'N03 before');
    const [x, y] = openPairs(before.ledger)[0];
    const open = selectableBillItems(before.ledger, x, y);
    const total = open.reduce((s, e) => s + e.remainingMinor, 0);
    const delta = total > 1 && rnd(2) ? -1 : 1;
    expectReject(() => planTransfer({ expenses: w.expenses, fromId: x, toId: y, amountMinor: total + delta, expenseIds: open.map(e => e.expenseId) }), 'N03');
  } },
  { id: 'N04', polarity: '-', title: 'Unknown bill id is rejected', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 2 + (v % 4) });
    const before = invariants(w, [], 'N04 before');
    const [x, y] = openPairs(before.ledger)[0];
    expectReject(() => planTransfer({ expenses: w.expenses, fromId: x, toId: y, amountMinor: 100, expenseIds: [`ghost-${rnd(999999)}`] }), 'N04');
  } },
  { id: 'N05', polarity: '-', title: 'Paying yourself is rejected', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 2 + (v % 4) });
    const id = w.members[rnd(w.members.length)].id;
    expectReject(() => planTransfer({ expenses: w.expenses, fromId: id, toId: id, amountMinor: 100 }), 'N05 plain');
    expectReject(() => planTransfer({ expenses: w.expenses, fromId: id, toId: id, amountMinor: 100, expenseIds: ['e0'] }), 'N05 item');
  } },
  { id: 'N06', polarity: '-', title: 'Missing payer or receiver is rejected', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 2 + (v % 4) });
    const id = w.members[0].id;
    expectReject(() => planTransfer({ expenses: w.expenses, fromId: '', toId: id, amountMinor: 100 }), 'N06 from');
    expectReject(() => planTransfer({ expenses: w.expenses, fromId: id, toId: undefined, amountMinor: 100 }), 'N06 to');
    expectReject(() => planTransfer({ expenses: w.expenses, fromId: null, toId: id, amountMinor: 100, expenseIds: ['e0'] }), 'N06 item');
  } },
  { id: 'N07', polarity: '-', title: 'Zero, negative or fractional-zero amounts are rejected', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 2 + (v % 4) });
    const [x, y] = openPairs(calc(w).ledger)[0];
    for (const amount of [0, -1, -rnd(500) - 1, 0.4, Number.NaN]) {
      expectReject(() => planTransfer({ expenses: w.expenses, fromId: x, toId: y, amountMinor: amount }), `N07 amount ${amount}`);
    }
  } },
  { id: 'N08', polarity: '-', title: 'A plain payment above the netted balance is rejected', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 2 + (v % 4) });
    const res = calc(w);
    const [x, y] = openPairs(res.ledger)[0];
    const net = pairValue(res.transactions, x, y);
    const owed = net > 0 ? net : 0;
    expectReject(() => planTransfer({ expenses: w.expenses, fromId: x, toId: y, amountMinor: owed + 1 }), 'N08');
  } },
  { id: 'N09', polarity: '-', title: 'A voided bill cannot be selected for payment', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 2 + (v % 4) });
    const voided = { ...makeExpense(rnd, 'void-n', w.members), status: 'voided' };
    voided.payments = [{ memberId: 'm0', amountMinor: voided.netTotalMinor }];
    voided.allocations = [{ memberId: 'm1', amountMinor: voided.netTotalMinor }];
    const expenses = [...w.expenses, voided];
    const debtor = voided.allocations[0].memberId, creditor = voided.payments[0].memberId;
    check(debtor !== creditor, 'N09 distinct pair');
    expectReject(() => planTransfer({ expenses, fromId: debtor, toId: creditor, amountMinor: voided.allocations[0].amountMinor, expenseIds: ['void-n'] }), 'N09');
  } },
  { id: 'N10', polarity: '-', title: 'Estimated or unassigned bills cannot be selected for payment', run(rnd, v) {
    const w = makeWorld(rnd, { people: 3, bills: 2 + (v % 4) });
    const useEstimate = v % 2 === 0;
    const extra = useEstimate
      ? { ...makeExpense(rnd, 'est-n', w.members), isEstimated: true }
      : { ...makeExpense(rnd, 'pend-n', w.members), payerPending: true, payments: [] };
    if (useEstimate) { extra.payments = [{ memberId: 'm0', amountMinor: extra.netTotalMinor }]; extra.allocations = [{ memberId: 'm1', amountMinor: extra.netTotalMinor }]; }
    else { extra.allocations = [{ memberId: 'm1', amountMinor: extra.netTotalMinor }]; }
    const expenses = [...w.expenses, extra];
    const debtor = extra.allocations[0].memberId, creditor = 'm0';
    expectReject(() => planTransfer({ expenses, fromId: debtor, toId: creditor, amountMinor: extra.allocations[0].amountMinor, expenseIds: [extra.id] }), 'N10');
  } }
];

// ---------- runner ----------
function runCase(family, variant, index) {
  const failures = [];
  let roundsPassed = 0, skipped = 0;
  const startAssertions = assertions;
  for (let round = 0; round < ROUNDS; round++) {
    const rnd = makeRng(hashSeed(family.id, variant, round, index));
    try {
      // run() returns false when this round has no valid precondition (not counted as a pass).
      if (family.run(rnd, variant) === false) { skipped++; continue; }
      roundsPassed++;
    } catch (err) {
      failures.push(`round ${round}: ${err.message}`);
    }
  }
  return { roundsPassed, skipped, failures, assertions: assertions - startAssertions };
}

function main() {
  const rows = [];
  let index = 0;
  const started = Date.now();
  for (const family of FAMILIES) {
    for (let variant = 0; variant < VARIANTS; variant++) {
      index++;
      const id = `C${String(index).padStart(3, '0')}`;
      const result = runCase(family, variant, index);
      rows.push({ id, family: family.id, polarity: family.polarity, title: family.title, variant,
        rounds: ROUNDS, passed: result.roundsPassed, skipped: result.skipped, assertions: result.assertions,
        status: result.failures.length ? 'FAIL' : 'PASS', failure: result.failures[0] || '' });
    }
  }
  const elapsed = ((Date.now() - started) / 1000).toFixed(2);
  const positives = rows.filter(r => r.polarity === '+');
  const negatives = rows.filter(r => r.polarity === '-');
  const failing = rows.filter(r => r.status === 'FAIL');
  const roundTotal = rows.reduce((s, r) => s + r.rounds, 0);
  const roundsPassed = rows.reduce((s, r) => s + r.passed, 0);
  const skippedRounds = rows.reduce((s, r) => s + (r.skipped || 0), 0);
  const summary = {
    skippedRounds, cases: rows.length, positive: positives.length, negative: negatives.length,
    passedCases: rows.length - failing.length, failedCases: failing.length,
    roundsTotal: roundTotal, roundsPassed, assertions, elapsed
  };
  console.log(JSON.stringify(summary, null, 2));

  const lines = [];
  lines.push('# Settlement item-payment test report', '');
  lines.push('Generated by `node tests/settlement-matrix/run.mjs` (also `npm run test:settlement-matrix`).', '');
  lines.push('## Summary', '');
  lines.push('| Item | Value |', '|---|---|');
  lines.push(`| Test cases | ${summary.cases} (positive ${summary.positive}, negative ${summary.negative}) |`);
  lines.push(`| Rounds per case | ${ROUNDS} (total ${summary.roundsTotal} rounds) |`);
  lines.push(`| Rounds passed | ${summary.roundsPassed} / ${summary.roundsTotal} |`);
  lines.push(`| Rounds skipped (no valid precondition in that random world) | ${summary.skippedRounds} |`);
  lines.push(`| Cases passed | ${summary.passedCases} / ${summary.cases} |`);
  lines.push(`| Assertions evaluated | ${summary.assertions} |`);
  lines.push(`| Run time | ${summary.elapsed} s |`, '');
  lines.push('## Families', '', '| Family | Kind | Scenario | Cases |', '|---|---|---|---|');
  for (const f of FAMILIES) {
    lines.push(`| ${f.id} | ${f.polarity === '+' ? 'positive' : 'negative'} | ${f.title} | ${rows.filter(r => r.family === f.id).length} |`);
  }
  lines.push('', '## Per-case results', '', '| Case | Family | Kind | Variant | Rounds passed | Assertions | Result | Note |', '|---|---|---|---|---|---|---|---|');
  for (const r of rows) {
    const note = r.failure ? r.failure.replace(/\|/g, '/') : '';
    lines.push(`| ${r.id} | ${r.family} | ${r.polarity === '+' ? 'positive' : 'negative'} | ${r.variant + 1} | ${r.passed}/${r.rounds} | ${r.assertions} | ${r.status} | ${note} |`);
  }
  const outDir = path.join(ROOT, 'docs', 'test-reports');
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'settlement-item-matrix.md'), lines.join('\n') + '\n');
  if (failing.length) {
    console.error(`${failing.length} case(s) failed`);
    process.exitCode = 1;
  }
}

main();
