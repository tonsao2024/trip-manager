# Settlement reverse-debt headline fix — 2026-12-26

Report for the two screenshots from the “Lost in Japan 2027” trip:

1. Under **Ekkapob**, the Rossukon row said “จ่ายแล้วทั้งหมด” (all paid) while its
   own item list showed *GALA Yuzawa Mountain field Lift Ticket* **+฿781.05 ค้างจ่าย**.
2. Under **Thinida**, the Rossukon row said “จ่ายแล้วทั้งหมด” while its item list
   showed *ค่าธรรมเนียมใบขับขี่สากล1* **+฿115.00 ค้างจ่าย**.

## Verdict: the money math was right, the row headline was wrong

Reconstructing both pairs from the visible amounts (satang-exact) shows every
netted number on the screenshots is correct:

| Pair | Direction A → B (gross open / paid) | Direction B → A (gross open / paid) | Netted transaction |
|---|---|---|---|
| Ekkapob ↔ Rossukon | Ek→Ros ฿450.00 **paid** (เสื้อลองจอน) | Ros→Ek ฿781.05 open (GALA) | **Ros→Ek ฿781.05** |
| Thinida ↔ Rossukon | Thi→Ros ฿600.00 **paid** (เสื้อลองจอน) | Ros→Thi ฿115.00 open (ใบขับขี่) | **Ros→Thi ฿115.00** |
| Ekkapob ↔ Ton | Ek→Ton ฿5,418.88 open | Ton→Ek ฿781.05 open | Ek→Ton ฿4,637.83 ✓ |
| Ekkapob ↔ Nuttaphol | Ek→Nut ฿1,159.30 open | — | Ek→Nut ฿1,159.30 ✓ |
| Ekkapob ↔ Thinida | Ek→Thi ฿115.00 open | — | Ek→Thi ฿115.00 ✓ |
| Thinida ↔ Nuttaphol | Thi→Nut ฿4,095.29 open | Nut→Thi ฿115.00 open | Thi→Nut ฿3,980.29 ✓ |
| Thinida ↔ Ton | Thi→Ton ฿2,482.88 open | Ton→Thi ฿115.00 open | Thi→Ton ฿2,367.88 ✓ |

Group totals also add up: Ekkapob 4,637.83 + 1,159.30 + 115.00 + 0 = **฿5,912.13**;
Thinida 3,980.29 + 2,367.88 + 0 = **฿6,348.17**. Rossukon's own payer group for
these two pairs totals **฿896.05** (781.05 + 115.00), payable from her group.

## Root cause

`groupOpenDebtsByPayer` rows only carried the payer→recipient direction
(`grossMinor`, `netMinor`, `paidMinor`). The UI therefore decided
“จ่ายแล้วทั้งหมด” from `paidMinor > 0 && grossMinor <= 0` — true for Ek→Ros
(450 paid, nothing open) — without ever looking at the still-open reverse bill
(Ros→Ek 781.05) listed right underneath it.

## Fix

- `src/js/utils/settlement.js` — every recipient row now also carries the mirror
  amounts: `reverseGrossMinor` (open bills the recipient still owes the payer),
  `reversePaidMinor`, `reverseNetMinor` (the netted reverse transaction) and
  `signedNetMinor` (`netMinor − reverseNetMinor`). Pair keys are JSON now, so
  member ids containing separators can no longer corrupt grouping.
- `src/js/app.js` — the “จ่ายแล้วทั้งหมด” stamp is only shown when nothing is
  open in **either** direction. When the pair flipped (this payer's bills are
  settled, the recipient still owes this payer), the row now shows the reverse
  amount negatively — e.g. **−฿781.05** under Ekkapob/Rossukon and **−฿115.00**
  under Thinida/Rossukon — plus the line
  “สวนทาง: Rossukon ต้องจ่ายให้ Ekkapob ฿781.05”. The reverse bills remain
  payable (tickable) from Rossukon's own payer group, as before; group totals
  (`รวมที่ต้องโอน`) are unchanged because they are netted payer→recipient sums.
- `src/css/refresh.css` — `.tx-reverse-amount` style for the negative amount.

## Tests

New suite `tests/unit/settlement-reverse-debts.test.js` (13 tests):

- Both screenshots reproduced satang-exact (Ek/Ros 450.00 paid + GALA 781.05;
  Thi/Ros 600.00 paid + licence 115.00) and combined for all five members —
  transactions, group totals (5,912.13 / 6,348.17 / 896.05) and per-row
  gross/paid/net/reverse fields all verified, balances sum to zero and equal
  each member's transaction flow.
- Edge cases: both directions fully paid (stamp stays correct), zero-net equal
  open bills, net-positive with reverse already offset, plain (non-item)
  transfer, partly-paid item, legacy transactions with no bills, member ids
  containing `|` separators, voided/estimated/payer-pending bills excluded
  from reverse totals, self/empty edges ignored.
- Property sweep: 300 seeded random worlds with random valid item/plain
  payments; after every step, ledger ↔ transactions ↔ grouped rows agree in
  both directions for every member, and no row can show “all paid” while a
  reverse debt is open.

Results:

| Suite | Result |
|---|---|
| `npm test` (unit) | **327 passed, 0 failed** (13 new) |
| `npm run test:settlement-matrix` | **520/520 cases, 5,200 rounds, 228,081 assertions passed** |
| `npm run test:smoke` | 1 pre-existing failure (`#tr-select-bills` payment-sheet check) — verified identical on the base commit before this change; unrelated to this fix |

## Addendum (same day, after the live screenshot)

Live verification showed the fix working, but the owner asked for the summary
row to stay in the same direction as the other amounts: the flipped pair's
reverse amount is now shown as a **positive** figure (e.g. ฿115.00 under
Thinida/Rossukon, ฿781.05 under Ekkapob/Rossukon — money the group head
receives from the recipient), and the “สวนทาง: … ต้องจ่ายให้ …” explainer line
was removed as confusing. The “จ่ายแล้วทั้งหมด” stamp logic is unchanged:
it still only appears when nothing is open in either direction. Group totals
(`รวมที่ต้องโอน`) are still the netted payer→recipient sums, so a reverse
amount shown on a row is not added into that group's total — it is collected
in the recipient's own payer group. `app.js`/`refresh.css` URLs were
re-busted (`settle-reverse=2`) so browsers pick up this display change.
