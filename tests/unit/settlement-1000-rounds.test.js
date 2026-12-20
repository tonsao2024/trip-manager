import { applyTransfers, calculateNetBalances, calculateSettlement, settleByBill, transactionSources } from '../../src/js/utils/settlement.js';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function makeRng(seed) {
  let state = seed >>> 0;
  return (max) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return max ? state % max : state;
  };
}

function randomPartition(total, count, rnd) {
  const cuts = Array.from({ length: count - 1 }, () => rnd(total + 1)).sort((a, b) => a - b);
  const points = [0, ...cuts, total];
  return points.slice(1).map((point, i) => point - points[i]);
}

function assertFlowMatchesBalances(result, label) {
  const flow = new Map(result.balances.map(row => [row.memberId, 0]));
  for (const tx of result.transactions) {
    assert(Number.isSafeInteger(tx.amountMinor) && tx.amountMinor > 0, `${label}: positive integer transfer`);
    assert(tx.from !== tx.to, `${label}: no self-transfer`);
    flow.set(tx.from, (flow.get(tx.from) || 0) - tx.amountMinor);
    flow.set(tx.to, (flow.get(tx.to) || 0) + tx.amountMinor);
  }
  for (const row of result.balances) {
    assert(flow.get(row.memberId) === row.net, `${label}: transfers conserve ${row.memberId}'s balance`);
  }
  assert(result.balances.reduce((sum, row) => sum + row.net, 0) === 0, `${label}: member balances sum to zero`);
}

/**
 * Deterministic stress/property test: every round covers active multi-payer bills,
 * estimates, voided and payer-pending rows, recorded transfers, and a selected bill
 * share that should clear exactly the corresponding debtor/creditor obligation.
 */
export function testSettlementInvariantsAcross1000Rounds() {
  const rnd = makeRng(0x5eedc0de);
  for (let round = 0; round < 1000; round++) {
    const peopleCount = 2 + rnd(7);
    const people = Array.from({ length: peopleCount }, (_, i) => ({ id: `r${round}-m${i}` }));
    const peopleIds = people.map(person => person.id);
    const expenses = [];
    const count = 1 + rnd(8);

    for (let index = 0; index < count; index++) {
      const total = 1 + rnd(100000);
      const payers = peopleIds.filter(() => rnd(4) === 0);
      if (!payers.length) payers.push(peopleIds[rnd(peopleCount)]);
      const paymentsSplit = randomPartition(total, payers.length, rnd);
      const allocationsSplit = randomPartition(total, peopleCount, rnd);
      expenses.push({
        id: `r${round}-e${index}`,
        title: `expense ${index}`,
        netTotalMinor: total,
        payments: payers.map((memberId, i) => ({ memberId, amountMinor: paymentsSplit[i] })),
        allocations: peopleIds.map((memberId, i) => ({ memberId, amountMinor: allocationsSplit[i] })),
        ...(index % 11 === 0 ? { status: 'voided' } : {}),
        ...(index % 7 === 0 ? { isEstimated: true } : {}),
        ...(index % 13 === 0 ? { payerPending: true, payments: [] } : {})
      });
    }

    // Include a legacy single-payer row in every second case, plus an explicit
    // unhosted estimate in every fourth case. These exercise backward-compatible
    // payer fields and rows that must stay out of actual balances.
    if (round % 2 === 0) {
      const split = randomPartition(5000 + rnd(10000), peopleCount, rnd);
      expenses.push({ id: `r${round}-legacy`, payerId: peopleIds[0], netTotalMinor: split.reduce((a, b) => a + b, 0),
        allocations: peopleIds.map((memberId, i) => ({ memberId, amountMinor: split[i] })) });
    }
    if (round % 4 === 0) {
      expenses.push({ id: `r${round}-pending`, payerPending: true, isEstimated: true, payments: [], netTotalMinor: 9000,
        allocations: peopleIds.map((memberId, i) => ({ memberId, amountMinor: i === 0 ? 9000 : 0 })) });
    }

    const transferCount = rnd(6);
    const transfers = [];
    for (let i = 0; i < transferCount; i++) {
      const fromIndex = rnd(peopleCount);
      let toIndex = rnd(peopleCount - 1);
      if (toIndex >= fromIndex) toIndex++;
      transfers.push({ fromId: peopleIds[fromIndex], toId: peopleIds[toIndex], amountMinor: 1 + rnd(50000) });
    }

    const actualBalances = applyTransfers(calculateNetBalances(expenses, people), transfers);
    const actual = calculateSettlement(expenses, people, transfers);
    assertFlowMatchesBalances(actual, `round ${round} actual`);
    for (const balance of actualBalances) {
      assert(actual.balances.find(row => row.memberId === balance.memberId)?.net === balance.net,
        `round ${round}: aggregate balances agree with pair settlement`);
    }

    const projected = calculateSettlement(expenses, people, transfers, { includeEstimated: true });
    assertFlowMatchesBalances(projected, `round ${round} projected`);

    // Recording every remaining transfer must fully clear the same ledger.
    const fullyRecorded = [
      ...transfers,
      ...actual.transactions.map(tx => ({ fromId: tx.from, toId: tx.to, amountMinor: tx.amountMinor }))
    ];
    assert(settleByBill(expenses, fullyRecorded).length === 0, `round ${round}: recording remaining transfers clears all pairs`);

    // Separate selected-bill case: selecting this member's exact share must save
    // the share amount, preserve the receipt source, and remove this pair's debt.
    const billTotal = 1 + rnd(50000);
    const shares = randomPartition(billTotal, peopleCount, rnd);
    const selectedExpense = {
      id: `r${round}-selected`, title: 'selected bill', netTotalMinor: billTotal,
      payments: [{ memberId: peopleIds[0], amountMinor: billTotal }],
      allocations: peopleIds.map((memberId, i) => ({ memberId, amountMinor: shares[i] }))
    };
    const selectedAmount = shares[1];
    if (selectedAmount > 0) {
      const source = transactionSources({ from: peopleIds[1], to: peopleIds[0] }, [selectedExpense]);
      assert(source.length === 1 && source[0].expenseId === selectedExpense.id && source[0].amountMinor === selectedAmount,
        `round ${round}: selected bill source amount matches the member's share`);
      const paid = calculateSettlement([selectedExpense], people, [
        { fromId: peopleIds[1], toId: peopleIds[0], amountMinor: selectedAmount, expenseIds: [selectedExpense.id] }
      ]);
      assert(!paid.transactions.some(tx => tx.from === peopleIds[1] && tx.to === peopleIds[0]),
        `round ${round}: selected paid share is no longer outstanding`);
    }
  }
}
