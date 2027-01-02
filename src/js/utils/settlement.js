import { expensePayments, paymentMethodOf } from './payments.js';
/**
 * Settlement algorithm - minimize transactions
 * Net balance = Paid - Owed
 */

/**
 * Net balance = what the member actually paid − what they actually consumed.
 * Actual money only (a bill still marked ประมาณการ has moved no money and is
 * excluded) — pass { includeEstimated: true } to project the planned ledger.
 */
export function calculateNetBalances(expenses, members, { includeEstimated = false } = {}) {
  // expenses: [{ payerId, allocations: [{ memberId, amountMinor }] }]
  const balances = new Map();
  for (const m of members) balances.set(m.id, 0);

  for (const exp of expenses) {
    if (exp.status === 'voided') continue;
    // No host yet ("ยังไม่ระบุเจ้าภาพ") — nobody paid, so it cannot be part of
    // any balance until a payer is assigned.
    if (exp.payerPending) continue;
    if (!includeEstimated && exp.isEstimated) continue;
    for (const payment of expensePayments(exp)) {
      const payer = payment.memberId;
      balances.set(payer, (balances.get(payer) || 0) + payment.amountMinor);
    }

    for (const alloc of exp.allocations || []) {
      if (!balances.has(alloc.memberId)) balances.set(alloc.memberId, 0);
      balances.set(alloc.memberId, balances.get(alloc.memberId) - alloc.amountMinor);
    }
  }
  return Array.from(balances.entries()).map(([memberId, net]) => ({ memberId, net }));
}

export function minimizeTransactions(balances, toleranceMinor = 1) {
  // balances: [{ memberId, net }] positive = should receive, negative = should pay
  const creditors = balances.filter(b => b.net > toleranceMinor).map(b => ({ ...b })).sort((a,b) => b.net - a.net);
  const debtors = balances.filter(b => b.net < -toleranceMinor).map(b => ({ ...b, net: -b.net })).sort((a,b) => b.net - a.net);

  const transactions = [];
  let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const debtor = debtors[i];
    const creditor = creditors[j];
    const amount = Math.min(debtor.net, creditor.net);
    if (amount > toleranceMinor) {
      transactions.push({
        from: debtor.memberId,
        to: creditor.memberId,
        amountMinor: amount
      });
    }
    debtor.net -= amount;
    creditor.net -= amount;
    if (debtor.net <= toleranceMinor) i++;
    if (creditor.net <= toleranceMinor) j++;
  }
  return transactions;
}

/**
 * Money already sent between members (“จ่ายแล้ว”). A transfer from a debtor to a
 * creditor moves both nets toward zero, so the transactions that are still
 * suggested come from what is genuinely left to pay.
 * @param {{memberId:string, net:number}[]} balances
 * @param {{fromId:string, toId:string, amountMinor:number}[]} transfers
 */
export function applyTransfers(balances, transfers = []) {
  const net = new Map(balances.map(b => [b.memberId, b.net]));
  for (const t of transfers || []) {
    const amount = Math.round(Number(t?.amountMinor) || 0);
    if (!(amount > 0) || !t.fromId || !t.toId || t.fromId === t.toId) continue;
    net.set(t.fromId, (net.get(t.fromId) || 0) + amount);
    net.set(t.toId, (net.get(t.toId) || 0) - amount);
  }
  return Array.from(net.entries()).map(([memberId, n]) => ({ memberId, net: n }));
}

/**
 * Bill-level debts: for every bill, the people who shared it pay back the people
 * who fronted it. Returns one edge per (bill, debtor, creditor) — the atomic unit
 * the settlement page can show, tick and mark paid. Nothing is netted across bills
 * here; that happens in `settleByBill` after recorded payments are applied.
 *
 * @returns {Array<{expenseId:string,title:string,date:string,from:string,to:string,amountMinor:number,estimated:boolean,currency:string|null}>}
 */
export function billEdges(expenses, { includeEstimated = false, toleranceMinor = 0 } = {}) {
  const edges = [];
  const byAmount = (a, b) => b.n - a.n || String(a.id).localeCompare(String(b.id));
  (expenses || []).forEach((exp, index) => {
    if (!exp || exp.status === 'voided' || exp.payerPending) return;
    if (!includeEstimated && exp.isEstimated) return;
    const expenseId = String(exp.id ?? `#${index}`);
    const net = new Map();
    for (const p of expensePayments(exp)) net.set(p.memberId, (net.get(p.memberId) || 0) + (Number(p.amountMinor) || 0));
    for (const a of exp.allocations || []) net.set(a.memberId, (net.get(a.memberId) || 0) - (Number(a.amountMinor) || 0));
    const creditors = [...net].filter(([, n]) => n > 0).map(([id, n]) => ({ id, n })).sort(byAmount);
    const debtors = [...net].filter(([, n]) => n < 0).map(([id, n]) => ({ id, n: -n })).sort(byAmount);
    let i = 0, j = 0;
    while (i < debtors.length && j < creditors.length) {
      const amount = Math.min(debtors[i].n, creditors[j].n);
      if (amount > 0) {
        edges.push({
          expenseId, title: exp.title || '', date: exp.date || '',
          from: debtors[i].id, to: creditors[j].id, amountMinor: amount,
          estimated: Boolean(exp.isEstimated), currency: exp.currency || null
        });
      }
      debtors[i].n -= amount;
      creditors[j].n -= amount;
      if (debtors[i].n <= toleranceMinor) i++;
      if (creditors[j].n <= toleranceMinor) j++;
    }
  });
  return edges;
}

/**
 * Applies recorded transfers to bill-level debts.
 *
 * - A transfer that names bills (`expenseIds` + `expenseItems`) settles exactly those
 *   bill debts from debtor to creditor, without netting against anything else. Any
 *   part of the transfer that does not match a bill (rounding, a bill that has since
 *   been voided) is kept as a netted adjustment, so money is never lost.
 * - A transfer with no bills is a plain netted payment (the older "จ่ายแล้ว" record).
 *
 * @returns {{edges: Array, adjustments: Array<{from:string,to:string,amountMinor:number}>}}
 *   `edges` carries remainingMinor, settledMinor and transferIds for the UI.
 */
export function settleEdges(edges = [], transfers = []) {
  const state = new Map();
  for (const e of edges || []) {
    const key = `${e.expenseId}\u0001${e.from}\u0001${e.to}`;
    if (!state.has(key)) state.set(key, { ...e, amountMinor: 0, remainingMinor: 0, settledMinor: 0, transferIds: [] });
    const row = state.get(key);
    row.amountMinor += Number(e.amountMinor) || 0;
    row.remainingMinor += Number(e.amountMinor) || 0;
  }
  const adjustments = [];
  for (const t of transfers || []) {
    const amount = Math.round(Number(t?.amountMinor) || 0);
    if (!(amount > 0) || !t.fromId || !t.toId || t.fromId === t.toId) continue;
    let budget = amount;
    const ids = [...new Set((Array.isArray(t.expenseIds) ? t.expenseIds : []).filter(id => typeof id === 'string' && id))];
    if (ids.length) {
      const itemAmount = new Map((Array.isArray(t.expenseItems) ? t.expenseItems : [])
        .map(item => [String(item?.expenseId || ''), Math.round(Number(item?.amountMinor) || 0)]));
      for (const id of ids) {
        const row = state.get(`${id}\u0001${t.fromId}\u0001${t.toId}`);
        if (!row || row.remainingMinor <= 0 || budget <= 0) continue;
        const wanted = itemAmount.has(id) ? itemAmount.get(id) : row.remainingMinor;
        const take = Math.max(0, Math.min(row.remainingMinor, wanted, budget));
        if (take <= 0) continue;
        row.remainingMinor -= take;
        row.settledMinor += take;
        budget -= take;
        if (!row.transferIds.includes(t.id)) row.transferIds.push(t.id);
      }
    }
    if (budget > 0) adjustments.push({ from: t.fromId, to: t.toId, amountMinor: budget });
  }
  return { edges: [...state.values()], adjustments };
}

/**
 * Who pays whom, bill by bill ("คืนตามบิล").
 *
 * Each bill is settled inside itself first (`billEdges`), recorded payments are then
 * applied (`settleEdges`), and what remains is netted pair by pair (A owes B and B
 * owes A becomes one transfer). Every member's net equals the sum of their pairs,
 * so this agrees with `balances`.
 *
 * Actual money only by default — pass { includeEstimated: true } to also settle
 * the planned (estimated) bills.
 */
export function settleByBill(expenses, transfers = [], toleranceMinor = 0, { includeEstimated = false } = {}) {
  // owed.get(from).get(to) = amount `from` still owes `to`; negative means the reverse.
  const owed = new Map();
  const addOwed = (from, to, amount) => {
    if (!owed.has(from)) owed.set(from, new Map());
    const row = owed.get(from);
    row.set(to, (row.get(to) || 0) + amount);
  };
  const owedOf = (from, to) => owed.get(from)?.get(to) || 0;

  const { edges, adjustments } = settleEdges(billEdges(expenses, { includeEstimated, toleranceMinor }), transfers);
  for (const e of edges) if (e.remainingMinor > 0) addOwed(e.from, e.to, e.remainingMinor);
  for (const a of adjustments) addOwed(a.from, a.to, -a.amountMinor);

  // Net each unordered pair once, then emit a single transfer in the direction still owed.
  const pairs = new Set();
  const transactions = [];
  for (const [from, row] of owed) {
    for (const to of row.keys()) {
      const [lo, hi] = from < to ? [from, to] : [to, from];
      const pairKey = JSON.stringify([lo, hi]);
      if (pairs.has(pairKey)) continue;
      pairs.add(pairKey);
      const net = owedOf(lo, hi) - owedOf(hi, lo);
      if (net > toleranceMinor) transactions.push({ from: lo, to: hi, amountMinor: net });
      else if (net < -toleranceMinor) transactions.push({ from: hi, to: lo, amountMinor: -net });
    }
  }
  return transactions.sort((x, y) => y.amountMinor - x.amountMinor
    || String(x.from).localeCompare(String(y.from)) || String(x.to).localeCompare(String(y.to)));
}

/**
 * Every bill debt between two members, in both directions, with its settlement
 * state. `from` → `to` edges are what `from` owes `to`; the reverse edges are what
 * `to` owes `from`. The UI uses this for the item list behind a netted transfer.
 */
export function pairBillItems(ledger = [], a, b) {
  return ledger
    .filter(e => (e.from === a && e.to === b) || (e.from === b && e.to === a))
    .map(e => ({ ...e, outstanding: e.remainingMinor > 0 }))
    .sort((x, y) => String(y.date).localeCompare(String(x.date)) || String(x.expenseId).localeCompare(String(y.expenseId)));
}

/** Bills `from` still owes `to` individually — the only rows that can be ticked and paid. */
export function selectableBillItems(ledger = [], from, to) {
  return ledger.filter(e => e.from === from && e.to === to && e.remainingMinor > 0);
}

/**
 * Payment-approval state of a recorded transfer (settlement-page security):
 * a non-admin member's payment only becomes "paid" once a trip admin approves
 * it, so until then it must be invisible to every balance.
 *   'pending'   recorded, waiting for an admin review
 *   'rejected'  declined by an admin — kept for audit, never counted
 *   'approved'  counts in full. Documents written before the field existed
 *               are legacy records and count as approved.
 */
export function transferApprovalOf(t) {
  const s = t?.approvalStatus;
  return s === 'pending' || s === 'rejected' ? s : 'approved';
}

/** The transfers that actually move money — the only ones settlement math may see. */
export function effectiveTransfers(transfers = []) {
  return (transfers || []).filter(t => transferApprovalOf(t) === 'approved');
}

/** Recorded payments still waiting for a trip admin's approval. */
export function pendingTransfersOf(transfers = []) {
  return (transfers || []).filter(t => transferApprovalOf(t) === 'pending');
}

/**
 * Pending minor per directed bill edge, keyed JSON [expenseId, fromId, toId] —
 * what the settlement list needs to paint those bill rows orange
 * ("รอแอดมินตรวจสอบ") while the payment they belong to is unapproved.
 */
export function pendingBillMinorByExpense(transfers = []) {
  const out = new Map();
  for (const t of pendingTransfersOf(transfers)) {
    for (const item of Array.isArray(t.expenseItems) ? t.expenseItems : []) {
      const amount = Math.round(Number(item?.amountMinor) || 0);
      const expenseId = String(item?.expenseId || '');
      if (!expenseId || !(amount > 0)) continue;
      const key = JSON.stringify([expenseId, t.fromId, t.toId]);
      out.set(key, (out.get(key) || 0) + amount);
    }
  }
  return out;
}

/** All pending minor (bill-attributed + plain) per directed pair, keyed JSON [fromId, toId]. */
export function pendingMinorByPair(transfers = []) {
  const out = new Map();
  for (const t of pendingTransfersOf(transfers)) {
    const amount = Math.round(Number(t.amountMinor) || 0);
    if (!(amount > 0) || !t.fromId || !t.toId) continue;
    const key = JSON.stringify([t.fromId, t.toId]);
    out.set(key, (out.get(key) || 0) + amount);
  }
  return out;
}

/** Plain (unattributed) pending payments per directed pair, keyed JSON [fromId, toId]. */
export function pendingPlainMinorByPair(transfers = []) {
  const out = new Map();
  for (const t of pendingTransfersOf(transfers)) {
    if (Array.isArray(t.expenseIds) && t.expenseIds.length) continue;
    const amount = Math.round(Number(t.amountMinor) || 0);
    if (!(amount > 0) || !t.fromId || !t.toId) continue;
    const key = JSON.stringify([t.fromId, t.toId]);
    out.set(key, (out.get(key) || 0) + amount);
  }
  return out;
}

export function calculateSettlement(expenses, members, transfers = [], { includeEstimated = false } = {}) {
  // Unapproved (pending admin review) and rejected payments never move a balance.
  const effective = effectiveTransfers(transfers);
  const balances = applyTransfers(calculateNetBalances(expenses, members, { includeEstimated }), effective);
  const transactions = settleByBill(expenses, effective, 0, { includeEstimated });
  const ledger = settleEdges(billEdges(expenses, { includeEstimated }), effective).edges;
  return { balances, transactions, ledger };
}

/**
 * Group outstanding transfers by the member who must pay. Recipients stay nested
 * beneath that payer so a multi-recipient payer appears only once in the UI.
 */
export function groupTransfersByPayer(transactions = []) {
  const payers = new Map();
  for (const tx of transactions || []) {
    if (!tx?.from || !tx?.to || tx.from === tx.to) continue;
    const amountMinor = Math.round(Number(tx.amountMinor) || 0);
    if (amountMinor <= 0) continue;

    if (!payers.has(tx.from)) {
      payers.set(tx.from, { from: tx.from, totalMinor: 0, recipients: new Map() });
    }
    const payer = payers.get(tx.from);
    payer.totalMinor += amountMinor;
    if (!payer.recipients.has(tx.to)) {
      payer.recipients.set(tx.to, { to: tx.to, amountMinor: 0, transactions: [] });
    }
    const recipient = payer.recipients.get(tx.to);
    recipient.amountMinor += amountMinor;
    recipient.transactions.push(tx);
  }

  return [...payers.values()]
    .map(payer => ({
      from: payer.from,
      totalMinor: payer.totalMinor,
      recipients: [...payer.recipients.values()]
        .map(recipient => ({
          ...recipient,
          transactions: recipient.transactions.slice().sort((a, b) => b.amountMinor - a.amountMinor)
        }))
        .sort((a, b) => b.amountMinor - a.amountMinor || String(a.to).localeCompare(String(b.to)))
    }))
    .sort((a, b) => b.totalMinor - a.totalMinor || String(a.from).localeCompare(String(b.from)));
}


/**
 * Per-member statement for the "เคลียร์บิล" page — the receipt view:
 * what each person paid (and how: cash / card / transfer), what they owe,
 * the per-item deductions, and the final balance.
 *
 * @param {Array} expenses  [{ id, title, date, payerId|paidBy, netTotalMinor, currency,
 *                             paymentMethod, isEstimated, status, allocations:[{memberId, amountMinor}] }]
 * @param {Array} members   [{ id, displayName }]
 * @param {{includeEstimated?:boolean}} [options] estimated rows are included by
 *   default so the receipts agree with the transfer list (pass false for an
 *   "actual money only" receipt).
 * @returns {Array<{memberId, displayName, paidMinor, paidByMethod, owedMinor, netMinor, settledMinor,
 *   estimatedPaidMinor, estimatedOwedMinor, items, transactions}>}
 * `settledMinor` is always a number (0 without recorded transfers): positive = the
 * member recorded money they sent, negative = recorded money they received. So the
 * receipt can print `รับ − หัก + โอน = คงเหลือ` and the line always adds up.
 * `estimatedPaidMinor` / `estimatedOwedMinor` are the estimated (not yet real) parts
 * of those totals, computed with the same `includeEstimated` door, so the UI can
 * split actual vs estimated without a second pass.
 */
export function buildSettlementStatements(expenses, members, { includeEstimated = false, transfers = [] } = {}) {
  const rows = new Map();
  const ensure = (memberId) => {
    const id = memberId || 'unknown';
    if (!rows.has(id)) {
      const member = members.find(m => m.id === id);
      rows.set(id, {
        memberId: id,
        displayName: member?.displayName || member?.email || id,
        color: member?.color || null,
        photoURL: member?.photoURL || null,
        paidMinor: 0,
        paidByMethod: { cash: 0, card: 0, transfer: 0, other: 0 },
        owedMinor: 0,
        paidCount: 0,
        shareCount: 0,
        settledMinor: 0,
        items: []
      });
    }
    return rows.get(id);
  };

  for (const m of members) ensure(m.id);

  for (const exp of expenses || []) {
    if (exp.status === 'voided') continue;
    if (exp.payerPending) continue;   // no host yet → not part of any receipt
    if (!includeEstimated && exp.isEstimated) continue;
    const total = Number(exp.netTotalMinor) || 0;
    const payerId = exp.payerId || exp.paidBy;
    const method = ['cash', 'card', 'transfer'].includes(exp.paymentMethod) ? exp.paymentMethod : 'other';
    // Every payer with the amount they put in: a receipt must show the whole bill,
    // not just the viewer's own part of it.
    const payments = expensePayments(exp);
    const payers = payments.map(p => ({ memberId: p.memberId, amountMinor: p.amountMinor }));

    for (const payment of payments) {
      const paidMinor = payment.amountMinor;
      const payerRow = ensure(payment.memberId);
      payerRow.paidMinor += paidMinor;
      const pay = paymentMethodOf(exp, payment);
      const payMethod = ['cash', 'card', 'transfer'].includes(pay.method) ? pay.method : 'other';
      payerRow.paidByMethod[payMethod] += paidMinor;
      payerRow.paidCount += 1;
      payerRow.items.push({
        expenseId: exp.id,
        title: exp.title || '',
        date: exp.date || '',
        role: 'paid',
        method: payMethod,
        cardName: pay.cardName,
        hasReceipt: Boolean(exp.receiptImage || exp.receiptUrl),
        estimated: Boolean(exp.isEstimated),
        amountMinor: paidMinor,
        totalMinor: total,
        payers,
        payerCount: payers.length,
        currency: exp.currency || null
      });
    }

    for (const alloc of exp.allocations || []) {
      const share = Number(alloc.amountMinor) || 0;
      if (share === 0) continue;
      const row = ensure(alloc.memberId);
      row.owedMinor += share;
      row.shareCount += 1;
      if (payments.length > 1 || alloc.memberId !== payerId || share !== total) {
        row.items.push({
          expenseId: exp.id,
          title: exp.title || '',
          date: exp.date || '',
          role: 'share',
          paidBy: payerId,
          payerIds: payers.map(p => p.memberId),
          payers,
          payerCount: payers.length,
          totalMinor: total,
          method,
          cardName: exp.cardName || '',
          hasReceipt: Boolean(exp.receiptImage || exp.receiptUrl),
          estimated: Boolean(exp.isEstimated),
          amountMinor: share,
          currency: exp.currency || null
        });
      }
    }
  }

  // Money already sent (จ่ายแล้ว): the sender's balance moves toward zero, the receiver's moves back toward zero.
  // Payments still awaiting an admin's approval (or rejected) are not sent yet.
  for (const t of effectiveTransfers(transfers)) {
    const amount = Math.round(Number(t?.amountMinor) || 0);
    if (!(amount > 0) || t.fromId === t.toId) continue;
    if (rows.has(t.fromId)) rows.get(t.fromId).settledMinor = (rows.get(t.fromId).settledMinor || 0) + amount;
    if (rows.has(t.toId)) rows.get(t.toId).settledMinor = (rows.get(t.toId).settledMinor || 0) - amount;
  }
  const statements = [...rows.values()].map(row => {
    row.items.sort((a, b) => String(a.date).localeCompare(String(b.date)) || a.role.localeCompare(b.role));
    row.netMinor = row.paidMinor - row.owedMinor + row.settledMinor;
    row.estimatedPaidMinor = row.items.filter(i => i.role === 'paid' && i.estimated).reduce((n, i) => n + i.amountMinor, 0);
    row.estimatedOwedMinor = row.items.filter(i => i.role === 'share' && i.estimated).reduce((n, i) => n + i.amountMinor, 0);
    return row;
  });
  return statements.sort((a, b) => b.paidMinor - a.paidMinor || String(a.displayName).localeCompare(String(b.displayName)));
}

/**
 * Spending per credit card — "ค่าใช้จ่ายเกิดขึ้นในบัตรไหนบ้าง".
 *
 * @param {Array} expenses
 * @param {Object} membersMap  id → member (for the card holder name)
 * @returns {Array<{card:string, totalMinor:number, count:number, holders:string[], currency:string|null,
 *   estimatedMinor:number, items:Array<{expenseId:string,title:string,date:string,amountMinor:number,
 *   category:string,payerId:string,payerNames:string[],estimated:boolean}>}>}
 *   `items` powers the “but what did I actually buy with this card?” popup on the
 *   credit-card summary: one row per bill charged to that card (a bill split
 *   between two payers on the same card stays one row, amounts added up).
 */
export function cardSummary(expenses = [], membersMap = {}) {
  const rows = new Map();
  for (const e of expenses) {
    if (!e || (e.status || 'active') === 'voided') continue;
    // Each payer's own card counts — a bill can be split across two cards.
    const byCard = new Map();
    for (const p of expensePayments(e)) {
      const pay = paymentMethodOf(e, p);
      if (pay.method !== 'card' || !pay.cardName) continue;
      if (!byCard.has(pay.cardName)) byCard.set(pay.cardName, { amountMinor: 0, holders: [], items: new Map() });
      const bucket = byCard.get(pay.cardName);
      const amountMinor = Number(p.amountMinor) || 0;
      bucket.amountMinor += amountMinor;
      const holder = membersMap[p.memberId]?.displayName;
      if (holder && !bucket.holders.includes(holder)) bucket.holders.push(holder);
      // One bill = one line on the card, even when two payers split it on the same card.
      const itemKey = e.id || `${e.date || ''}|${e.title || ''}`;
      const item = bucket.items.get(itemKey) || {
        expenseId: e.id || '',
        title: e.title || '',
        date: e.date || '',
        amountMinor: 0,
        category: e.category || 'general',
        payerId: p.memberId || '',
        payerNames: [],
        estimated: Boolean(e.isEstimated)
      };
      item.amountMinor += amountMinor;
      if (holder && !item.payerNames.includes(holder)) item.payerNames.push(holder);
      bucket.items.set(itemKey, item);
    }
    for (const [key, bucket] of byCard) {
      if (!rows.has(key)) rows.set(key, { card: key, totalMinor: 0, count: 0, holders: [], currency: e.currency || null, estimatedMinor: 0, items: [] });
      const row = rows.get(key);
      row.totalMinor += bucket.amountMinor;
      row.count += 1;
      if (e.isEstimated) row.estimatedMinor += bucket.amountMinor;
      row.items.push(...bucket.items.values());
      for (const h of bucket.holders) if (!row.holders.includes(h)) row.holders.push(h);
      if (!row.currency && e.currency) row.currency = e.currency;
    }
  }
  for (const row of rows.values()) {
    // Newest first, then by amount — the same order the expense list uses.
    row.items.sort((a, b) => String(b.date).localeCompare(String(a.date)) || b.amountMinor - a.amountMinor);
  }
  return [...rows.values()].sort((a, b) => b.totalMinor - a.totalMinor);
}

/** How the creditor paid for a bill (falls back to the bill's own method). */
function sourceMethod(e, tx) {
  const payments = expensePayments(e);
  const payer = payments.find(p => p.memberId === tx?.to) || payments[0];
  return payer ? paymentMethodOf(e, payer).method : (e.paymentMethod || 'cash');
}

/** Which expenses a settlement transaction settles (debtor's share of each). */
export function transactionBreakdown(statement) {
  if (!statement) return [];
  return (statement.items || []).filter(i => i.role === 'share');
}

/**
 * Estimates that nobody has hosted yet ("ยังไม่ระบุเจ้าภาพ"). They are excluded
 * from balances/receipts until a payer is assigned, but must stay visible so the
 * group can decide who fronts the money.
 */
export function pendingPayerExpenses(expenses = []) {
  return (expenses || []).filter(e => e && e.payerPending && (e.status || 'active') !== 'voided');
}

/**
 * "จ่ายคืนจากค่าอะไร" — the expense shares that make up one transfer.
 *
 * Lists the expenses the creditor paid for, restricted to the debtor's share, so
 * a receipt can explain where the amount comes from (transfers are netted, so the
 * list is an explanation, not a strict sum).
 *
 * @param {{from:string,to:string,amountMinor:number}} tx
 * @param {Array} expenses
 * @returns {Array<{expenseId:string,title:string,date:string,amountMinor:number,totalMinor:number,payers:Array<{memberId:string,amountMinor:number}>,currency:string|null,method:string}>}
 */
export function transactionSources(tx, expenses = [], { includeEstimated = false } = {}) {
  if (!tx) return [];
  const rows = [];
  for (const e of expenses) {
    if (!e || (e.status || 'active') === 'voided') continue;
    if (e.payerPending) continue;
    if (!includeEstimated && e.isEstimated) continue;
    if (!expensePayments(e).some(p => p.memberId === tx.to && p.amountMinor > 0)) continue;
    const share = (e.allocations || []).find(a => a.memberId === tx.from);
    if (!share) continue;
    rows.push({
      expenseId: e.id,
      title: e.title || '',
      date: e.date || '',
      amountMinor: share.amountMinor || 0,
      totalMinor: Number(e.netTotalMinor) || 0,
      // All payers and what each one put in — a shared bill names everyone who paid.
      payers: expensePayments(e).map(p => ({ memberId: p.memberId, amountMinor: p.amountMinor })),
      currency: e.originalExpense?.currency || e.currency || null,
      method: sourceMethod(e, tx),
      estimated: Boolean(e.isEstimated)
    });
  }
  return rows.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
}

/** Recorded payments (approved only) from→to, minor units. */
export function recordedPairMinor(transfers = [], fromId = '', toId = '') {
  return effectiveTransfers(transfers)
    .filter(t => t.fromId === fromId && t.toId === toId)
    .reduce((sum, t) => sum + (Math.round(Number(t.amountMinor)) || 0), 0);
}

/**
 * The money already recorded from→to may never exceed the total gross bills
 * from→to. Without this ceiling a plain “จ่ายแล้ว” followed by an attributed
 * payment for the same bill recorded the same money twice — the bill stamped
 * paid AND a phantom credit flipped the pair, showing “โอนให้ …” in the
 * reverse direction (owner report, 2 Jan 2027). Enforced by planTransfer on
 * every new record and by reviewTransfer when a pending record is approved.
 */
export function assertRecordedWithinPairGross(expenses = [], transfers = [], fromId = '', toId = '', extraAmountMinor = 0) {
  const gross = billEdges(expenses)
    .filter(e => e.from === fromId && e.to === toId)
    .reduce((sum, e) => sum + (Math.round(Number(e.amountMinor)) || 0), 0);
  const recorded = recordedPairMinor(transfers, fromId, toId) + (Math.round(Number(extraAmountMinor)) || 0);
  if (recorded > gross) {
    throw new Error('ยอดรวมที่บันทึกจ่ายระหว่างสองคนนี้ครอบคลุมบิลครบแล้ว — ตรวจรายการ “จ่ายแล้ว” ว่ามีการบันทึกซ้ำ แล้วลองใหม่ / The payments already recorded for this pair cover their bills — check the paid list for duplicates and retry');
  }
}

/**
 * Validates a payment before it is recorded and works out exactly what it settles.
 *
 * - No `expenseIds`: a plain payment of the netted amount. It may not exceed what the
 *   pair still owes after offsetting.
 * - With `expenseIds`: pays the chosen bill debts from `fromId` to `toId` at their
 *   gross amounts. The amount must equal their sum; no offsetting is applied.
 *
 * Throws an Error (with a bilingual message) when the payment is not allowed.
 * Pure: it never writes anything, so the UI and the tests share the same rules.
 */
export function planTransfer({ expenses = [], transfers = [], fromId, toId, amountMinor, expenseIds = [] } = {}) {
  if (!fromId || !toId || fromId === toId) throw new Error('Choose two different people');
  const amount = Math.round(Number(amountMinor));
  if (!Number.isSafeInteger(amount) || !(amount > 0)) throw new Error('Amount must be more than zero');
  const selectedIds = [...new Set((Array.isArray(expenseIds) ? expenseIds : []).filter(id => typeof id === 'string' && id))];

  // Planning sees approved payments only: a bill covered by a still-pending
  // payment is still open (the admin may decline it), and a pending plain
  // payment does not shrink what may still be recorded.
  const effective = effectiveTransfers(transfers);
  assertRecordedWithinPairGross(expenses, effective, fromId, toId, amount);
  if (!selectedIds.length) {
    const remaining = settleByBill(expenses, effective).find(t => t.from === fromId && t.to === toId)?.amountMinor || 0;
    if (amount > remaining) throw new Error('ยอดค้างเปลี่ยนแล้ว กรุณาคำนวณใหม่ / Balance changed; please recalculate');
    return { amountMinor: amount, expenseIds: [], expenseItems: [], remainingMinor: remaining };
  }

  const open = new Map(settleEdges(billEdges(expenses), effective).edges
    .filter(e => e.from === fromId && e.to === toId && e.remainingMinor > 0)
    .map(e => [e.expenseId, e]));
  if (selectedIds.some(id => !open.has(id))) {
    throw new Error('รายการบิลที่เลือกไม่พร้อมใช้งานแล้ว กรุณาคำนวณใหม่ / A selected bill is no longer available; please recalculate');
  }
  const selectedTotal = selectedIds.reduce((sum, id) => sum + open.get(id).remainingMinor, 0);
  if (selectedTotal !== amount) throw new Error('ยอดไม่ตรงกับบิลที่เลือก / Amount must match the selected bill shares');
  const expenseItems = selectedIds.map(id => ({
    expenseId: id,
    title: String(open.get(id).title || '').slice(0, 180),
    amountMinor: open.get(id).remainingMinor
  }));
  return { amountMinor: amount, expenseIds: selectedIds, expenseItems, remainingMinor: selectedTotal };
}

/**
 * Payer → recipient rows for the settlement list, built from the open bill ledger
 * rather than from netted transactions only.
 *
 * A pair whose debts offset to zero (or flip direction) has no netted transaction,
 * but the bills behind it are still unpaid and must stay reachable so the person
 * who owes can tick them. Each recipient row therefore carries both:
 *   - `grossMinor`: the open bills the payer still owes this recipient (before offset)
 *   - `netMinor`:   what remains after offset (0 when the pair nets to zero or the
 *                   other way round)
 * and the mirror image in the opposite direction, so a row can never claim
 * "paid in full" while the other person still owes this payer:
 *   - `reverseGrossMinor`: open bills the recipient still owes the payer
 *   - `reversePaidMinor`:  bills the recipient already paid the payer
 *   - `reverseNetMinor`:   the netted transaction in the recipient → payer direction
 *   - `signedNetMinor`:    `netMinor - reverseNetMinor` (negative when the pair
 *                          flipped: the recipient is the one who must pay)
 * `totalMinor` is the payer's netted total, which equals the sum of their transactions.
 *
 * @param {Array} ledger        from settleEdges / calculateSettlement(...).ledger
 * @param {Array} transactions  from settleByBill / calculateSettlement(...).transactions
 * @returns {Array<{from:string,totalMinor:number,recipients:Array<{to:string,grossMinor:number,netMinor:number,paidMinor:number,reverseGrossMinor:number,reversePaidMinor:number,reverseNetMinor:number,signedNetMinor:number,items:Array}>}>}
 */
export function groupOpenDebtsByPayer(ledger = [], transactions = []) {
  // Keyed by JSON pair, never by joining ids with a separator: member ids are
  // opaque strings and must survive any characters they happen to contain.
  const pairKey = (from, to) => JSON.stringify([from, to]);
  const netOf = new Map();
  for (const t of transactions || []) {
    const amount = Math.round(Number(t?.amountMinor) || 0);
    if (!t?.from || !t?.to || t.from === t.to || amount <= 0) continue;
    const key = pairKey(t.from, t.to);
    const entry = netOf.get(key) || { from: t.from, to: t.to, amountMinor: 0 };
    entry.amountMinor += amount;
    netOf.set(key, entry);
  }
  const netBetween = (from, to) => (netOf.get(pairKey(from, to))?.amountMinor || 0) - (netOf.get(pairKey(to, from))?.amountMinor || 0);

  // Open/paid totals per directed pair, used for grossMinor and its mirror image.
  const pairTotals = new Map();
  const addPairTotal = (from, to, openMinor, paidMinor) => {
    const key = pairKey(from, to);
    const entry = pairTotals.get(key) || { grossMinor: 0, paidMinor: 0 };
    entry.grossMinor += openMinor;
    entry.paidMinor += paidMinor;
    pairTotals.set(key, entry);
  };
  const payers = new Map();
  const ensurePayer = (from) => {
    if (!payers.has(from)) payers.set(from, { from, totalMinor: 0, recipients: new Map() });
    return payers.get(from);
  };
  const ensureRecipient = (from, to) => {
    const payer = ensurePayer(from);
    if (!payer.recipients.has(to)) payer.recipients.set(to, { to, grossMinor: 0, netMinor: 0, paidMinor: 0, items: [] });
    return payer.recipients.get(to);
  };

  // Open bills count toward gross; paid bills stay listed (paidMinor) so the list keeps the full picture.
  for (const e of ledger || []) {
    if (!e?.from || !e?.to || e.from === e.to) continue;
    const open = e.remainingMinor > 0;
    const paid = (Number(e.settledMinor) || 0) > 0;
    if (!open && !paid) continue;
    const row = ensureRecipient(e.from, e.to);
    if (open) row.grossMinor += e.remainingMinor;
    if (paid) row.paidMinor += e.settledMinor;
    row.items.push(e);
    addPairTotal(e.from, e.to, open ? e.remainingMinor : 0, paid ? (Number(e.settledMinor) || 0) : 0);
  }
  for (const { from, to } of netOf.values()) {
    const net = netBetween(from, to);
    if (net > 0) ensureRecipient(from, to).netMinor = net;
  }
  // Every netted transaction must have a row, even when no open bill backs it (legacy records).
  for (const { from, to } of netOf.values()) {
    ensureRecipient(from, to);
  }

  return [...payers.values()].map(payer => {
    const recipients = [...payer.recipients.values()]
      .map(r => {
        const reverse = pairTotals.get(pairKey(r.to, payer.from)) || { grossMinor: 0, paidMinor: 0 };
        const reverseNetMinor = Math.max(0, netBetween(r.to, payer.from));
        return {
          ...r,
          reverseGrossMinor: reverse.grossMinor,
          reversePaidMinor: reverse.paidMinor,
          reverseNetMinor,
          signedNetMinor: r.netMinor - reverseNetMinor,
          items: r.items.slice().sort((a, b) => b.remainingMinor - a.remainingMinor)
        };
      })
      .sort((a, b) => b.netMinor - a.netMinor || b.grossMinor - a.grossMinor || String(a.to).localeCompare(String(b.to)));
    return {
      from: payer.from,
      totalMinor: recipients.reduce((s, r) => s + r.netMinor, 0),
      recipients
    };
  }).sort((a, b) => b.totalMinor - a.totalMinor || b.recipients.reduce((s, r) => s + r.grossMinor, 0) - a.recipients.reduce((s, r) => s + r.grossMinor, 0) || String(a.from).localeCompare(String(b.from)));
}

/**
 * Which headline a payer→recipient row shows, decided by the SIGNED pair
 * position (`signedNetMinor`) — never by one direction alone:
 *
 *   'net'        signed > 0 — the payer still sends `netMinor` (in the total)
 *   'reverse'    signed < 0 while this direction still has gross-open bills —
 *                the pair flipped (e.g. a plain overpayment): the recipient
 *                must send money back, shown as a positive figure; labelling
 *                that "net 0" would hide real money.
 *   'allPaid'    this direction's bills are all settled and something was
 *                paid (gross 0, paid > 0) — stamped even when the pair flipped
 *                (signed < 0 from reverse bills or an overpayment), because
 *                the stamp describes THIS row's bills; the UI adds a sub-line
 *                with the amount the other side must send back so no money
 *                is hidden. Also reached at signed 0 when only the reverse
 *                direction ever had bills and those are settled.
 *   'nettedPaid' signed 0, gross bills open, nothing open the other way — the
 *                gross total can only cancel through recorded plain transfers,
 *                i.e. the pair was already paid as a netted amount. The bills
 *                stay tickable for an explicit gross settlement, but the row
 *                must not claim they are simply still owed (and absent from
 *                the total without explanation).
 *   'zero'       signed 0 with open bills in both directions (true offset)
 */
export function recipientHeadlineKind(r = {}) {
  const netMinor = Math.round(Number(r.netMinor) || 0);
  const reverseNetMinor = Math.round(Number(r.reverseNetMinor) || 0);
  const signedNetMinor = r.signedNetMinor != null
    ? Math.round(Number(r.signedNetMinor) || 0)
    : netMinor - reverseNetMinor;
  if (signedNetMinor > 0) return 'net';
  const grossMinor = Number(r.grossMinor) || 0;
  const reverseGrossMinor = Number(r.reverseGrossMinor) || 0;
  // This direction fully paid → stamp, even if the pair flipped overall.
  if (grossMinor <= 0 && (Number(r.paidMinor) || 0) > 0) return 'allPaid';
  if (signedNetMinor < 0) return 'reverse';
  if (grossMinor <= 0 && reverseGrossMinor <= 0
    && (Number(r.reversePaidMinor) || 0) > 0) {
    return 'allPaid';
  }
  if (grossMinor > 0 && reverseGrossMinor <= 0) return 'nettedPaid';
  return 'zero';
}

/** Gross-open bill total inside one payer group (what can still be picked & paid). */
export function openGrossMinorOfGroup(group) {
  return (group?.recipients || []).reduce((s, r) => s + (Number(r.grossMinor) || 0), 0);
}
