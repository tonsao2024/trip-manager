# สิทธิ์ผู้ใช้ — Permissions audit (v30, 13 Oct 2026)

How a **normal user (member)** differs from an **admin (trip admin / super admin)**, what the
UI hides, and — since v30 — what **Firestore Rules actually enforce**. This document is the
answer to the owner's question *“ตรวจสอบสิทธิ์ User แต่ละคนว่ามีการออกแบบเรื่องสิทธิต่างจากแอดมินอย่างไร”*
and the reference for `firestore.rules` (the rules point here for the known risks).

Scope of the audit: `firestore.rules`, `src/js/utils/permissions.js`, `src/js/members/*`,
the UI gate sites in `src/js/app.js`, and the Cloud Functions in `functions/src/index.js`.

---

## 1) Roles

| Role | Where it comes from | ไทย |
| --- | --- | --- |
| `super_admin` | `users/{uid}.role == 'super_admin'` (initial grant in Firebase Console; only an existing super admin may change it) | ผู้ดูแลระบบสูงสุด |
| `trip_admin` | `trips/{tripId}.createdBy == uid` **or** an active `members/{uid}.role == 'trip_admin'` record | ผู้ดูแลทริป (เจ้าของทริป หรือถูกตั้งเป็นแอดมิน) |
| `member` | everything else (default) | สมาชิกทั่วไป |
| `viewer` | `members/{uid}.role == 'viewer'` | ผู้ชม — อ่านอย่างเดียวทุกที่ |

The client resolves one shape for the whole UI (`src/js/utils/permissions.js`):

```js
{ uid, role, isSuperAdmin, isTripAdmin, isAdmin, permissions, member,
  canEditItinerary, canEditExpense, canManageMembers, isViewer, readOnly, can('…') }
```

`isAdmin` is `role === 'trip_admin' || 'super_admin'`; `viewer` is never an admin.
`resolvePermissions()` caches for 60 s per `trip:uid`; the header refresh button clears the cache.

## 2) The three switches (v30)

A member document carries a `permissions` map, edited in **สมาชิก → แก้ไขสมาชิก**
(`src/js/app.js`, member form → `#m-perm-itinerary`, `#m-perm-expense`, `#m-perm-members`):

| Switch | ไทย (บนฟอร์ม) | Opens |
| --- | --- | --- |
| `canEditItinerary` | แก้ไขแผนการเดินทาง | days, `itineraryItems`, sticky `notes` |
| `canEditExpense` | แก้ไขค่าใช้จ่าย | `expenses` (+ `lineItems`), `settlements` (+ `payments`), `categories`, `cards`, `exchangeRates`, `transfers` (รายการที่จ่ายแล้วดู §9) |
| `canManageMembers` | จัดการสมาชิก | member list, join requests, member PINs, and shared dashboard order/visibility |

Defaults written by `buildMemberDoc()`: `canEditItinerary: true`, `canEditExpense: true`,
`canManageMembers: false` (admins are always `true`).

**Backward compatibility (important):** a member document written *before* v30 has no
`permissions` map. A missing itinerary or expense switch still allows the corresponding edits. An explicit
`false` — or the `viewer` role — blocks the write. For non-admins, `canManageMembers`
must be explicitly `true`.

## 3) Admin vs member vs viewer — the matrix

| Area | trip admin | member (default) | member with the switch off | viewer |
| --- | --- | --- | --- | --- |
| Trip details, dates, budget, currency, status, cover (`trips/{id}`) | ✅ | ❌ | ❌ | ❌ |
| Shared dashboard layout (`dashboardLayout`, `dashboardHidden`) | ✅ | ✅ only if `canManageMembers` | ❌ if `canManageMembers = false` | read only |
| Default map layer (`defaultMapLayer`) | ✅ | ✅ if `canEditItinerary` | ❌ if `canEditItinerary = false` | ❌ |
| Trip payment cards (`cards`) | ✅ | ✅ if `canEditExpense` | ❌ if `canEditExpense = false` | ❌ |
| Invite code / open-closed invites | ✅ rotate & close | ❌ (v30 fix — was open to every member before) | ❌ | ❌ |
| Settings (`settings/*`), Excel import/export (`imports/*`) | ✅ | ❌ (read only) | ❌ | ❌ |
| Members: add / approve / edit roles & switches | ✅ | ❌ (may edit **own profile only**, never `role` / `permissions` / `status`) | ❌ | ❌ |
| Members: with `canManageMembers` (co-admin) | ✅ | ✅ people only — add/remove ordinary members or viewers, edit profiles, approve join requests; membership-list changes are paired with member-document writes. Cannot create/promote a trip admin, grant `canManageMembers`, change role/permissions/status, or edit another admin's doc | ✅ people only | ❌ |
| Itinerary, days, sticky notes | ✅ | ✅ | ❌ if `canEditItinerary = false` | ❌ |
| Expenses, groups, cards, FX rates, transfers, settlement | ✅ | ✅ | ❌ if `canEditExpense = false` | ❌ |
| Documents, checklists, ideas, teams, reservations, comments | ✅ | ✅ | ✅ (content, not money/plan switches) | ❌ |
| Activity log (read/append) | ✅ | ✅ | ✅ | read only |
| Activity log (edit/delete), notification delete | ✅ | ❌ | ❌ | ❌ |
| Delete the trip | ✅ | ❌ (creator only) | ❌ | ❌ |
| Join requests: approve/reject | ✅ | ❌ | ❌ | ❌ |
| Notifications (bell): read | ✅ | ✅ | ✅ | ✅ |
| Notifications: create (expense ping, daily summary) | ✅ | ✅ — `createdBy` must be the caller | ✅ | ✅ (rule allows; the UI will not offer it) |
| Notifications: mark read | ✅ | ✅ — own `readBy` key only | ✅ | ✅ |
| Web Push tokens/prefs (`users/{uid}/push*`) | own account only | own account only | own account only | own account only |

Legend: ✅ allowed, ❌ blocked (UI **and** rules), ⚠️ allowed with field-level restrictions.

## 4) What v30 changed in `firestore.rules`

Before v30 the published rules let **every member** write `itineraryItems`, `expenses`
(+`lineItems`), `days`, `notes`, `documents`, `categories`, `cards` and `exchangeRates`
— the “แก้ไขแผนการเดินทาง / แก้ไขค่าใช้จ่าย / viewer” switches existed in the UI only, and
`hasPermission()` had been written but was never used. Anyone in the trip could also rotate
`inviteCode`, and a member could rewrite `permissions` on their own member document.

| # | Finding (pre-v30 design) | v30 |
| --- | --- | --- |
| 1 | `viewer` could edit everything like a member | reader everywhere (`canWriteContent` false) |
| 2 | “แก้ไขค่าใช้จ่าย” = UI only | `expenses/lineItems/settlements/payments/categories/cards/exchangeRates/transfers` → `canEditExpense(tripId)` |
| 3 | “แก้ไขแผนการเดินทาง” = UI only | `days/itineraryItems/notes` → `canEditItinerary(tripId)` |
| 4 | any member could rotate the invite code / re-open invites | trip-admin only |
| 5 | any member could change `memberUids` / `createdBy` | `createdBy` remains frozen; only trip admins or member managers can change `memberUids`, and co-admin changes are limited to that field and paired with membership operations |
| 6 | a member could grant themselves `permissions` / a new `role` | self-update is **profile-only**; role/permissions/status frozen |
| 7 | `canManageMembers` didn't exist (all-or-nothing admin) | co-admins can manage ordinary members/viewers; they cannot create/promote admins, grant `canManageMembers`, change role/permissions/status, or touch an admin doc (`sameRoleAndPermissions()` + `protectsAdminDoc()`) |
| 8 | no trip-level notification feed existed | `trips/{id}/notifications` — member read/create, update only the caller's own `readBy` key, delete trip admin |
| 9 | no Web-Push device registry existed | `users/{uid}/pushTokens|pushPrefs` — owner only; the Cloud Function reads them with the Admin SDK |

## 5) The notification rules (v30)

* **Read:** any trip member (`isTripMember`).
* **Create:** any member, but `createdBy == request.auth.uid`, `type`/`title` are strings,
  `title ≤ 200` and `body ≤ 600` chars. This is what lets “บันทึกค่าใช้จ่าย” notify everybody.
* **Update:** only `readBy`, and only the caller's own key may be added/removed/changed:
  `affectedKeys().hasOnly(['readBy'])` + `addedKeys()/removedKeys()/changedKeys().hasOnly([uid])`.
  Nobody can mark somebody else's item read, and nobody can rewrite a message after the fact.
* **Delete:** trip admin. The hourly `dailyExpenseSummary` function prunes everything older than
  the newest 120 items (daily summaries are kept forever).
* **Push counters** (`pushSent`, `pushCount`, `pushSentAt`) are written by the Admin SDK only —
  the update rule above makes that explicit.

## 6) Current privacy boundaries / remaining exposure

The old v30 notes below describe the rules as they stood at that release. The current rules and
callables apply these tighter boundaries:

1. **`publicProfiles/{uid}`** — owner `get` only; client `list` is denied. Exact email search goes
   through `findMemberProfileByEmail`, which requires the caller to manage the specified trip and
   returns only `id`, display name, email, and photo URL.
2. **`publicMemberLogins/{username}`, `loginAccounts/{username}`, `memberSecrets/{tripId}_{memberId}`,
   and `userSecrets/{uid}`** — all client reads/writes are denied. Legacy PIN/step-up fields are
   migrated out of readable user/member profile docs before the new Rules are published. Callable
   Functions retain existing PBKDF2-SHA256 secrets (100,000 iterations, 16-byte salt) and bcrypt
   compatibility; PIN hashes never appear in callable responses.
3. **`publicTripInvites/{code}`** — authenticated users may `get` a known, enabled code, but may not
   list the collection or list trips by invite code. Only trip member managers maintain previews;
   Rules require the preview to match the trip's current code, name, and dates. The minimal preview
   contains only `tripId`, name, and start/end dates; the full trip is readable only after membership.
4. **Inactive/removed members** — a member document with `status: 'inactive'` no longer grants trip reads, even if a stale `memberUids` entry exists. Trip-list queries also check the member status; client deactivation/deletion updates the member record and trip UID list atomically.
5. **Shared trip fields** — non-admin writes to the trip document are limited to dashboard layout/visibility
   for delegated member managers, the default map layer when `canEditItinerary` is on, and payment cards
   when `canEditExpense` is on. All trip members read the same saved dashboard. Trip details, budgets,
   currency, status, cover, and invite settings are admin-only; `createdBy` is immutable through client
   writes. Delegated managers change `memberUids` through member operations.
6. **Notification spam** — any member can create feed items (with their own uid on them). Size
   caps + hourly pruning + admin delete keep it bounded; the author is visible to everybody.
7. **Client clock** — the daily summary decides “today” from the trip timezone on the client and
   on the server (`dailyExpenseSummary`); the document id `daily-YYYY-MM-DD` makes the write
   idempotent even when several devices race.

The callable-backed PIN, email-search, and legacy invite fallback features require Cloud Functions
on Blaze; Spark can continue with the visible Google sign-in and Firestore join-request flow. See
`docs/DEPLOY.md` before changing the deployed client or rules.

## 6.1) Revoking access — ระงับ / ลบสมาชิก (19 Nov 2026)

การ “ตัดสิทธิ์เข้าถึงทริป” ของบัญชีหนึ่งต้องเขียน **สองที่พร้อมกัน** เสมอ เพราะกฎอ่านทั้งคู่:

| การกระทำ | ต้องเขียนอะไร | กฎที่บังคับ |
| --- | --- | --- |
| อนุมัติ (`approveJoinRequest`) | `members/{uid}` + `memberUids: arrayUnion(uid)` | `memberMayRestoreOwnListing` / `managerOnlyChangesMemberUids` |
| **ระงับการใช้งาน** (`updateMember` → status) | `members/{uid}.status = 'inactive'` **+** `memberUids: arrayRemove(uid)` | `revokedMemberStatus()` + `tripNoLongerListsMember()` |
| เปิดใช้งานอีกครั้ง | `status = 'active'` **+** `memberUids: arrayUnion(uid)` | เหมือนด้านบน (ย้อนทาง) |
| ลบสมาชิก (`deleteMember`) | `delete members/{uid}` **+** `memberUids: arrayRemove(uid)` | `tripNoLongerListsMember()` |

สิ่งที่แก้ในรอบนี้ (ทั้งคู่เคยทำให้สิทธิ์ไม่ถูกตัดจริง):

1. **`status: 'disabled'` ไม่เคยตัดสิทธิ์** — กฎเดิมเช็ค `!= 'inactive'` เท่านั้น แต่ dropdown สถานะเขียน
   `'disabled'` → บัญชีที่ถูก “ระงับ” ยังอ่าน/เขียนทริปได้ครบ. ตอนนี้
   - ไคลเอนต์แปลงเป็นค่ามาตรฐาน `inactive` (`normalizeStatus()` ใน `src/js/members/index.js`)
   - `isInactiveMember()` (ทั้ง `utils/memberUids.js`, รายการซ่อม, และป้ายสถานะในหน้าสมาชิก) ถือทั้ง
     `inactive` และ `disabled` เป็น “ถูกตัดสิทธิ์”
   - `firestore.rules` เพิ่ม `revokedMemberStatus(data)` ถือทั้งสองค่า → เอกสารเก่าที่ค้าง `disabled`
     ถูกตัดสิทธิ์ทันทีเมื่อ deploy กฎชุดนี้
2. **การระงับ/เปิดใช้งานไม่แตะ `memberUids`** — เดิมเขียนแค่เอกสารสมาชิก (และโดนกฎปฏิเสธเพราะ
   `tripNoLongerListsMember`) ตอนนี้เขียนเป็น **writeBatch เดียว** (อ่านสถานะจริงจากเซิร์ฟเวอร์ก่อนตัดสิน)
3. **การลบสมาชิกอาจไม่ล้าง `memberUids`** — เดิมล้างเฉพาะเมื่อ “แคชเห็นว่า uid ยังอยู่ในลิสต์”
   ถ้าแคชเพี้ยน รายการ `memberUids` จะค้างอยู่ → `isTripMember` ยังเปิดให้คนที่ถูกลบอ่านทริปได้
   ตอนนี้ `arrayRemove` ถูกเขียนทุกครั้ง (idempotent)
4. หน้าสมาชิก: dropdown สถานะแก้ได้เฉพาะ **ผู้ดูแลทริป** (ตรงกับกฎ `sameRoleAndPermissions()` ที่
   co-admin เปลี่ยน status ของคนอื่นไม่ได้) และบอกชัดว่า “ระงับ = ตัดสิทธิ์เข้าถึงทริปทันที”

> **ต้อง deploy กฎชุดใหม่ถ้าต้องการให้ข้อ 1 ครอบเอกสารเก่าที่เป็น `disabled`:**
> `firebase deploy --only firestore:rules` — การซ่อมฝั่งไคลเอนต์ (ข้อ 2–4) ทำงานได้กับกฎที่ deploy อยู่แล้ว

### ตรวจว่าเข้าถึงถูกตัดจริง

1. แอดมิน → สมาชิก → แก้ไข → สถานะ = ระงับการใช้งาน → บันทึก
2. ใน Firestore: `members/{uid}.status` ต้องเป็น `inactive` และ uid ต้องหายจาก `trips/{id}.memberUids`
3. บัญชีนั้นรีเฟรชเว็บ → ต้องไม่เห็นทริป (และ `getDoc(trips/{id})` ต้อง `permission-denied`)
4. เปิดใช้งานอีกครั้ง → uid กลับเข้าลิสต์ และทริปกลับมาแสดง

## 6.2) กฎ `list` ของ `trips` อ่านเอกสารอื่นไม่ได้ (20 Nov 2026)

อาการที่ผู้ใช้รายงาน: “สมาชิกเป็นสมาชิกทริปอยู่แล้ว แต่พออัปเดตโค้ด + deploy กฎใหม่ สมาชิกกลับมองไม่เห็นทริป”
มีสองสาเหตุที่เกิดพร้อมกันได้ และแก้ทั้งคู่แล้ว:

### ก) กฎ `list` เดิมอ่านเอกสาร `members/{uid}` ต่อทริปหนึ่งครั้ง

Firestore ตอบ query ด้วยการประเมินกฎ **ต่อเอกสารที่คืนมา** และจำกัด `get()/exists()/getAfter()`
รวมกันที่ **10 ครั้งต่อ query** (เอกสารทางการ: *“10 for single-document requests and query requests …
exceeding either limit results in a permission denied error”*) เกินเมื่อไหร่ **query ทั้งก้อนถูกปฏิเสธ**
ไม่ใช่แค่เอกสารนั้น — สมาชิกที่อยู่ 5 ทริปขึ้นไปจึงเห็นลิสต์ว่างเปล่า ขณะที่เจ้าของทริป (ที่เข้าเงื่อนไข
`createdBy` ก่อนจึงไม่ต้องอ่านเอกสาร) ยังเห็นครบ. ไคลเอนต์เคยเลี่ยงด้วยการแบ่งหน้าแค่ 8 ทริป
(`PAGE = 8`) ซึ่งชนเพดานพอดี — ทริปที่ 9 ทำให้พังทั้งหน้า

ตอนนี้ `allow list` ของ `/trips/{tripId}` ตัดสินจาก **เอกสารทริปเท่านั้น** (`createdBy` / `memberUids`)
= 0 document access call, และ `isSuperAdmin()` ถูกวางไว้ท้ายสุดเพื่อให้สมาชิกทั่วไปไม่ต้องจ่าย 2 call
ส่วนการอ่านที่เหลือยังเข้มเหมือนเดิม: `allow get` และทุก subcollection ใช้ `isTripMember()`
ที่อ่าน `members/{uid}` ใหม่และปฏิเสธสถานะที่ถูกระงับ

| การอ่าน | ตัดสินจาก | document access |
| --- | --- | --- |
| `list` (รายการทริป) | `createdBy` / `memberUids` บนเอกสารทริป | **0** |
| `get` (เปิดทริป) | `isTripMember()` → `members/{uid}` | 2–4 (เพดาน 10) |
| subcollection (ค่าใช้จ่าย/แผน/ฯลฯ) | `isTripMember()` | 2–4 ต่อ query (แคช) |

ผลข้างเคียงที่ยอมรับ: ถ้า `memberUids` ค้าง (การลบ/ระงับที่เขียนไม่สำเร็จ) บัญชีนั้นอาจ **เห็นการ์ดทริป**
ในลิสต์ แต่เปิดทริปไม่ได้ (get ถูกปฏิเสธ) — ปุ่ม “กวาดสถานะค้าง” และ `reconcileTripMemberUids()`
จะล้างรายการที่ค้างให้เอง

> เทสที่กันไม่ให้กลับมา: `node --test tests/rules-lint.test.mjs` (รันได้ทุกที่ ไม่ต้องมี emulator)
> และ `tests/rules/firestore.test.js` เคส “a member with many trips list all of them”

### ข) สถานะ `disabled` แบบเก่าถูกบังคับใช้ครั้งแรกตอน deploy กฎ

ฟอร์มรุ่นเก่าเขียน `status: 'disabled'` ขณะที่กฎเดิมรู้จักแค่ `inactive` → การ “ระงับ” ไม่เคยได้ผล.
พอกฎใหม่ (`revokedMemberStatus()`) ถูก deploy ค่านั้น **ได้ผลทันที** — สมาชิกที่ยังติดค่าเก่าอยู่จึง
เข้าทริปไม่ได้ในวันนั้นโดยที่แอดมินไม่ได้แตะอะไร. ตอนนี้:

- หน้าสมาชิกแสดงแผง **“สมาชิก N คนถูกระงับการเข้าถึงด้วยสถานะแบบเก่า (disabled)”**
  พร้อมชื่อ และปุ่ม **“เปิดใช้งานทั้งหมด”** (`reactivateLegacyRevoked()` เขียนเอกสารสมาชิก + `memberUids`
  เป็น batch เดียวต่อคน)
- แถวในรายชื่อขึ้นว่า **“ระงับการใช้งาน (สถานะเก่า)”** ไม่ปนกับสถานะที่แอดมินตั้งเอง (`inactive`)
- ฝั่งสมาชิก ข้อความแจ้งเตือนเพิ่มบรรทัด “ถ้าแอดมินระงับการใช้งานบัญชีนี้ไว้ … ขอให้แอดมินเปิดใช้งานที่หน้า สมาชิก”

## 7) How to verify

```bash
npm test
npm run test:smoke
node --test tests/rules-lint.test.mjs   # the rules budgets, no emulator needed
npm --prefix functions test       # PBKDF2/bcrypt PIN verification

# Real Firestore Rules (requires Java + Firebase CLI)
npx firebase-tools@13 emulators:exec --project demo-trip-manager-rules --only firestore "npm run test:rules"
```

The emulator suite exercises private member/user credential paths, legacy profile-field read denial,
trip isolation, enabled invite previews, profile privacy, self-role protection, and join-request permissions.

## 8) Deploy

Deployment is plan-dependent and must follow the rollout in [`docs/DEPLOY.md`](DEPLOY.md):

- Run the Admin SDK legacy PIN-field migration before publishing Rules, then publish `firestore.rules`
  and `firestore.indexes.json`; static Hosting/Pages is separate.
- Blaze: deploy the selected member-security callables and run the invite-preview backfill.
- Ask users to refresh after the new client/rules are live; old clients that directly handled PINs are
  intentionally incompatible with the server-only credential rules.

The in-app notification feed and GitHub Actions Web Push path do not require Cloud Functions.


## 9) ล็อครายการที่จ่ายแล้ว + แอดมินอนุมัติก่อนแก้/ลบ/ย้อน (เคลียร์บิล)

เพื่อความปลอดภัยของธุรกรรม: เมื่อกด **“จ่ายแล้ว”** ในหน้าเคลียร์บิลแล้ว รายการค่าใช้จ่ายที่การโอนนั้นชำระ
จะ **ถูกล็อคทันที** — แก้ไข ลบ (รวม void) หรือย้อนรายการโอน (undo) ไม่ได้อีก จนกว่าจะมี
**ผู้ดูแลทริป (trip admin / super admin) กดอนุมัติ** คำขอให้ดำเนินการกับรายการนั้นก่อน
ใช้กับ**ทุกรายการค่าใช้จ่าย**ที่ถูกบันทึกว่าจ่ายแล้ว (transfer ที่ระบุ `expenseIds`) และกับการย้อน
**ทุก**รายการโอนที่บันทึกว่าจ่ายแล้ว (รวมยอดสุทธิแบบไม่มีบิลกำกับ)

### 9.1 ข้อมูลที่เก็บ

| เอกสาร | เขียนเมื่อ | เนื้อหา |
| --- | --- | --- |
| `trips/{id}/paidLocks/{expenseId}` | ในทรานแซคชันเดียวกับที่บันทึก transfer (`recordTransfer`) หรือตอนแอดมินอนุมัติ transfer ที่รอตรวจ (`reviewTransfer`, ดู §9.7) | `{ expenseId, transferId, lockedBy, lockedAt }` — มีเอกสารนี้ = รายการถูกล็อค |
| `trips/{id}/paidUnlocks/{unlockId}` | สมาชิกส่งคำขอ / แอดมินตัดสิน | ช่องคำขอ 1 ช่องต่อ (เป้าหมาย + การกระทำ): `expense__{expenseId}__edit`, `expense__{expenseId}__delete`, `transfer__{transferId}__undo` พร้อม `kind/action/title/amountMinor/reason/requestedBy/status/approvedBy/decidedBy/consumedBy` และเวลา |

สถานะของช่องคำขอ: `pending → approved/rejected → consumed` (ใช้สิทธิ์แล้ว) หรือ
`approved → revoked` (แอดมินปิดสิทธิ์ที่ยังไม่ใช้) · ช่องที่ปิดแล้ว (rejected/consumed/revoked)
ส่งคำขอใหม่ได้ — ช่องที่ยัง pending/approved ส่งซ้ำไม่ได้ (กันคำขอซ้ำและกันใช้สิทธิ์ของคนอื่น)

### 9.2 ใครทำอะไรได้

| การกระทำ | สมาชิกทั่วไป (`canEditExpense`) | ผู้ดูแลทริป |
| --- | --- | --- |
| แก้ไข/ลบรายการที่จ่ายแล้ว | ทำตรง ๆ ไม่ได้ → ถูกเชิญให้**ส่งคำขออนุมัติ** (ใส่เหตุผลได้) | กดดำเนินการ → ยืนยัน 2 ชั้น → ระบบบันทึกคำขอ+อนุมัติของแอดมินเอง (self-approval) แล้วทำต่อ |
| ย้อนรายการโอนที่จ่ายแล้ว | เหมือนกัน (ปุ่มกลายเป็นรูปกุญแจ/“ขอยกเลิก — ต้องแอดมินอนุมัติ”) | เหมือนกัน (อนุมัติเองหลังยืนยัน 2 ชั้น) |
| อนุมัติ/ปฏิเสธคำขอ | ❌ (รวม co-admin `canManageMembers` — ดู `canApprovePaidUnlocks` ใน `utils/capabilities.js`) | ✅ ที่แผง **“คำขออนุมัติรายการที่จ่ายแล้ว”** บนหน้าเคลียร์บิลและหน้าค่าใช้จ่าย |
| ใช้สิทธิ์ที่อนุมัติแล้ว | ✅ เฉพาะเจ้าของคำขอ และครั้งเดียว (ใช้จบแล้วช่องปิดเป็น `consumed` รายการกลับถูกล็อค) | ✅ ใช้ของใครก็ได้ (แอดมินเป็นผู้ให้สิทธิ์) + ปิดสิทธิ์ที่ยังไม่ใช้ได้ (revoke) |

จุดตัดสินใน UI: `confirmPaidExpenseMutation` / `confirmPaidTransferUndo` (`src/js/app.js`) →
`memberPaidUnlockGate` (สมาชิก) / `recordAdminPaidApproval` (แอดมิน) — โมดูลข้อมูลคือ
`src/js/settlement/paidUnlocks.js`, ตัวตรวจฝั่งค่าใช้จ่ายคือ `assertExpenseMutationAllowed`
ใน `src/js/expenses/index.js` (อ่านสถานะจากเซิร์ฟเวอร์เสมอ และไม่เชื่อ flag `allowPaidOverride`
อย่างเดียว — legacy override ต้องเป็น trip admin จริงที่ตรวจจากเอกสารสมาชิก/ทริป)

### 9.3 กฎ Firestore บังคับจริง (ไม่ใช่แค่ UI)

- `expenses/{id}`: `update`/`delete` ต้องผ่าน `expensePaidGate(tripId, expenseId, action)` —
  ไม่มี `paidLocks/{id}` = ผ่านเลย; มีล็อค = ต้องมี `paidUnlocks/expense__{id}__{action}` สถานะ
  `approved` และ (`requestedBy == uid` หรือเป็น trip admin) · `lineItems` ใช้ gate แบบ `delete`
  (เขียนตอนสร้างรายการ/ลบตอนลบรายการ)
- `transfers/{id}`: `delete` (รายการที่อนุมัติแล้ว) ต้อง `guardedTransfer('delete') && transferPaidGate(...)` เหมือนกัน · เอกสารที่ยัง `pending` ลบได้เฉพาะผู้บันทึกเองหรือ trip admin และเอกสาร `rejected` ลบได้เฉพาะ trip admin (ทั้งคู่ผ่าน guarded write เท่านั้น) · `update` ครั้งเดียวที่อนุญาตได้คือแอดมินตัดสินรายการ `pending` → `approved`/`rejected` ผ่าน guarded write สถานะ `review` แตะได้เฉพาะ `approvalStatus/reviewedBy/reviewedAt/updatedAt` (ดู §9.7)
- `paidLocks`: สร้างได้เฉพาะพร้อม transfer ที่ระบุ expense นั้นใน write เดียวกัน (ตรวจผ่าน
  `_transferGuard` + transfer ใน after-state) หรือ backfill จาก transfer ที่มีอยู่แล้ว ·
  ลบได้เฉพาะตอน undo transfer, ลบ expense ที่อนุมัติแล้ว, หรือลบทริปทั้งใบ
- `paidUnlocks`: สร้างได้เฉพาะ `pending` โดยเจ้าของคำขอ (`requestedBy == uid`, ชื่อเอกสารต้องตรง
  กับ `kind/action/expenseId|transferId`, เป้าหมายต้องถูกล็อค/มีอยู่จริง) · ตัดสินได้เฉพาะ admin
  (เปลี่ยนเฉพาะช่องตัดสินใจ) · consume ได้เฉพาะเจ้าของคำขอหรือ admin หลัง `approved` ·
  ลบเอกสารได้เฉพาะตอนลบทริป (admin)

### 9.4 รายการเก่าก่อนมีล็อค (backfill)

ค่าใช้จ่ายที่จ่ายไปก่อนฟีเจอร์นี้ไม่มีเอกสารล็อค: ฝั่ง UI จึงยังตรวจจาก `transfers` โดยตรง
(`isExpenseMarkedPaid`) และคำขอแรกของรายการนั้นจะสร้างล็อคให้ก่อน (`ensureExpensePaidLock`) ·
นอกจากนี้ `fetchSettlementData(..., { paidUnlocks: true })` (หน้าเคลียร์บิล) เรียก
`ensurePaidLocks` เพื่อเติมล็อคจาก transfer ที่มีอยู่ให้ครบ — เป็น best-effort:
สมาชิกที่ไม่มีสิทธิ์แก้ค่าใช้จ่ายเขียนไม่ได้ (แค่เตือนในคอนโซล) แต่ฝั่งกฎจะเริ่มบังคับรายการนั้น
ทันทีที่ล็อคถูกสร้าง

### 9.5 ลบทริป, การแจ้งเตือน และบันทึกกิจกรรม

- ลบทริป: การลบ transfer แต่ละรายการต้องผ่าน unlock เช่นกัน — `deleteTrip` ทำ self-approval
  แบบเงียบให้ (ผู้ลบทริปเป็น admin อยู่แล้ว) และล้าง `paidLocks`/`paidUnlocks` ใน batch เดียวกับ
  การลบเอกสารทริป (กฎ cascade `!existsAfter(trip)`)
- ส่งคำขอ → แจ้งเตือนทุกคนในทริป (`notifyPaidUnlockRequested`, ลิงก์ไปหน้าเคลียร์บิล) ·
  แอดมินตัดสิน → แจ้งเจ้าของคำขอ (`notifyPaidUnlockDecided`)
- ทุกขั้นบันทึกใน activity log: `paidUnlock.request / approve / reject / consume / revoke`,
  `settlement.undo`

### 9.6 ข้อจำกัดที่ยอมรับ

- การอนุมัติแก้ไข (edit) ปิดสิทธิ์เมื่อ **จบโฟลว์การแก้ในหน้าจอนั้น** (รวมอัปโหลดรูปใบเสร็จ) ไม่ใช่ต่อ write
  เดียว — ระหว่างนั้นเจ้าของคำขอแก้รายการนั้นได้หลายครั้งตามโฟลว์ แต่ข้ามเป้าหมาย/การกระทำไม่ได้
  (กฎผูกช่องกับ `expenseId + action + requestedBy`) และแอดมินปิดสิทธิ์ล่วงหน้าได้ตลอด (revoke)
- ค่าใช้จ่ายยังไม่จ่าย (ไม่อยู่ใน transfer) ไม่ถูกล็อค แม้จะมี transfer ยอดสุทธิ (ไม่มี `expenseIds`)
  อยู่ — การแก้รายการเหล่านั้นเปลี่ยนยอดสุทธิหลังหักกลบได้เหมือนเดิม (ขอบเขตเดิมของระบบ)
- รายการ `paidLocks` ของ expense ที่ถูกจ่ายโดย transfer หลายใบ (หลายคู่ผู้จ่าย) จะถูกล็อคไว้จน
  transfer ทุกใบที่ระบุ expense นั้นถูกยกเลิก

### 9.7 การชำระของสมาชิกต้องรอแอดมินอนุมัติก่อนมีผล (transfer approval)

ยกระดับความปลอดภัยอีกระดับ: การกด **“จ่ายแล้ว”** โดย**ผู้ดูแลทริป**มีผลทันทีเหมือนเดิม แต่ถ้า**สมาชิกทั่วไป**
เป็นผู้กด ระบบจะบันทึก transfer เป็น `approvalStatus: 'pending'` เท่านั้น — **ยังไม่นับเป็นจ่ายแล้วในยอดคงค้างใด ๆ**
(ตัดออกจาก `calculateSettlement` / `buildSettlementStatements` / `planTransfer` ผ่าน
`effectiveTransfers()` ใน `utils/settlement.js`) และ**ยังไม่สร้างล็อค**ให้บิลที่เกี่ยวข้อง
หน้าเคลียร์บิลจึงขึ้นสถานะสีส้ม **“รอแอดมินตรวจสอบ”** ให้ทุกรายการค่าใช้จ่ายที่การชำระนั้นครอบคลุม
(บิลที่ระบุใน `expenseItems` หรือทุกบิลเปิดของคู่ผู้จ่ายในกรณีจ่ายยอดสุทธิ) พร้อมส่วน “รอแอดมินตรวจสอบ” ท้ายหน้า
ให้แอดมินกด**อนุมัติ/ปฏิเสธ** และผู้บันทึกกด**ยกเลิกคำขอ**ได้

- **อนุมัติ** (`reviewTransfer`): รายการมีผลในยอดคงค้างทันที และล็อคบิลที่ระบุในทรานแซคชันเดียวกัน
  (`approvalStatus: 'approved'` + `paidLocks` ให้ทุก `expenseId`) — จากนี้ไป §9 เดิมบังคับเต็มรูปแบบ
- **ปฏิเสธ**: เอกสารคงไว้เป็น `approvalStatus: 'rejected'` เพื่อตรวจสอบย้อนหลัง ไม่ถูกนับที่ใดเลย
- **ยกเลิกคำขอ**: ผู้บันทึกเอง (ขณะยัง `pending`) หรือแอดมินลบเอกสารได้โดยไม่ต้องใช้ช่องอนุมัติปลดล็อค
  (เพราะรายการยังไม่เคยมีผลและไม่มีล็อคให้ปล่อย)
- รายการเก่าก่อนมีฟิลด์นี้ (ไม่มี `approvalStatus`) อ่านเป็น `approved` ทั้งหมด — ไม่กระทบยอดเดิม

ฝั่งกฎ (`transfers/{id}`): `create` ต้องมี `approvalStatus == (isTripAdmin ? 'approved' : 'pending')`
ผ่าน guarded write เท่านั้น — สมาชิกปลอมสถานะอนุมัติเองไม่ได้ · `update` อนุญาตเฉพาะ trip admin
พลิก `pending → approved/rejected` ผ่าน guarded write (`operation: 'review'`) แตะได้เฉพาะ
`approvalStatus/reviewedBy/reviewedAt/updatedAt` จำนวนเงิน/คู่โอน/บิลแก้ทีหลังไม่ได้ ·
แจ้งเตือน: ส่งคำขอ → `notifyTransferPending` (ทุกคนยกเว้นผู้บันทึก) · ตัดสิน → `notifyTransferReviewed`
(ผู้บันทึก) · activity: `transfer.pending / approve / reject / cancel`

> **`_transferGuard` ต้องรับ `operation: 'review'` ด้วย** — รายการที่อนุญาตคือ
> `['create', 'delete', 'review']` และเฉพาะ `review` ที่ต้องเป็น trip admin
> (`request.resource.data.operation != 'review' || isTripAdmin(tripId)`) ถ้าใบอนุญาตนี้หายไป
> การอนุมัติทั้งทรานแซคชันจะถูกปฏิเสธ (permission-denied) แม้ผู้กดจะเป็นแอดมินจริง
> ฝั่ง `paidLocks` ก็ต้องรับเส้นทาง `review` เช่นกัน (`guardReviewsNamingTransfer()`) เพราะ
> การอนุมัติเขียนล็อคของบิลในทรานแซคชันเดียวกัน — และล็อคจะเขียนได้เฉพาะเมื่อ transfer
> ที่ระบุบิลนั้นเป็น `approved` แล้ว (pending/rejected ล็อคไม่ได้)

> **ต้อง deploy กฎชุดใหม่ก่อน/พร้อมไฟล์เว็บ:** `firebase deploy --only firestore:rules`
> ถ้า rules บนเซิร์ฟเวอร์ยังเป็นชุดเก่า การบันทึกการโอนใหม่จะ fail-closed พร้อมข้อความบอกให้ deploy
> กฎ (กันธุรกรรมที่แก้ภายหลังไม่ได้อยู่นอกระบบล็อค) — ดู `docs/DEPLOY.md`.
> ตรวจ regression: `npm test` (paid-unlock guard + capabilities), `node --test tests/rules-lint.test.mjs`,
> และชุด emulator `npm run test:rules` (เคส “locks paid expenses behind admin-approved unlocks”).
