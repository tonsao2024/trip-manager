# Trip Manager by TonSkywalker — trip planner & group expense manager

Modern, production-ready trip planner with group expense splitting, smart scheduling, and settlement — built for GitHub Pages + Firebase.

> **ล็อครายการที่จ่ายแล้ว + แอดมินอนุมัติก่อนแก้/ลบ/ย้อน (หน้าเคลียร์บิล):** เมื่อกด “จ่ายแล้ว”
> รายการค่าใช้จ่ายที่ชำระจะถูกล็อคทันที (`paidLocks/{expenseId}` เขียนในทรานแซคชันเดียวกับการบันทึกโอน)
> — แก้ไข ลบ หรือย้อนรายการโอนไม่ได้จนกว่าผู้ดูแลทริปจะกดอนุมัติคำขอ (`paidUnlocks/...__edit|__delete|__undo`,
> สมาชิกใช้สิทธิ์ได้เฉพาะของตัวเองและครั้งเดียว, แอดมินอนุมัติได้ที่แผงบนหน้าเคลียร์บิล/หน้าค่าใช้จ่าย
> และทำเองได้หลังยืนยัน 2 ชั้นพร้อมบันทึกหลักฐาน). กฎ Firestore บังคับทั้ง gate ฝั่ง `expenses` และ
> `transfers` (ไม่ใช่แค่ UI), รายการที่จ่ายก่อนฟีเจอร์นี้จะถูก backfill ล็อคจาก transfer ที่มีอยู่.
> **ต้อง deploy กฎใหม่:** `firebase deploy --only firestore:rules` — รายละเอียด: [docs/PERMISSIONS.md](docs/PERMISSIONS.md) § 9.
>
> **แก้สมาชิกไม่เห็นทริป (memberUids drift):** แอดมินเห็นสมาชิกครบในหน้าสมาชิก แต่สมาชิกเข้าสู่ระบบแล้ว
> ไม่เห็นทริป — เพราะรายการทริปค้นจาก `trips.memberUids` ส่วนหน้าสมาชิกอ่านเอกสาร `members/{uid}` ซึ่งเพี้ยนจากกันได้.
> ตอนนี้รายการทริปค้นจากเอกสารสมาชิกโดยตรงด้วย, ซ่อม `memberUids` อัตโนมัติทั้งฝั่งสมาชิกและเมื่อแอดมินเปิดหน้าสมาชิก,
> และทริปที่ทำสำเนาได้ `memberUids` ครบแล้ว. **ต้อง deploy กฎ+ดัชนีก่อนจึงจะมีผล:**
> `firebase deploy --only firestore:rules,firestore:indexes` — รายละเอียด: [docs/MEMBER-TRIP-VISIBILITY.md](docs/MEMBER-TRIP-VISIBILITY.md).
>
> **กวาดสถานะสมาชิกค้าง (19 Nov 2026):** แอดมินเห็นว่ามีสมาชิกแล้ว แต่สมาชิกไม่เห็นทริป / บางคนค้าง “รออนุมัติ” /
> แอดมินไม่เห็นคำขอ — เกิดจาก `memberUids` เพี้ยน, เอกสารสมาชิกที่ติด `status: 'pending'`, และคำขอเข้าร่วมที่เขียน
> **2 ที่** (คิวในทริป + mirror ส่วนตัวใน `users/{uid}`) โดยฝั่งใดฝั่งหนึ่งเขียนไม่สำเร็จ. ตอนนี้หน้า **สมาชิก** มีปุ่ม
> **“กวาดสถานะค้าง”** (อ่านข้อมูลจากเซิร์ฟเวอร์ใหม่ เติม uid, เปลี่ยน pending→active, ปิดคำขอของคนที่เป็นสมาชิกแล้ว)
> และหน้า **ทริปของฉัน** มีปุ่ม **“ซิงก์คำขอค้าง”** (ส่งคำขอที่ค้างอยู่แค่ใน mirror กลับเข้าคิวแอดมิน + เคลียร์ badge เก่า).
> แอดมินแตะ mirror ของคนอื่นไม่ได้ตามกฎความเป็นส่วนตัว จึงต้องมีปุ่มฝั่งสมาชิกด้วย — รายละเอียด/ลำดับ deploy:
> [docs/MEMBERSHIP-REPAIR-2026-11-19.md](docs/MEMBERSHIP-REPAIR-2026-11-19.md).
>
> **อนุมัติแล้วแต่สมาชิกยังไม่เห็นทริป (19 Nov 2026, รอบ 2):** อาการ “ใส่รหัสเชิญ → แอดมินอนุมัติแล้ว →
> หน้าทริปของสมาชิกยังขึ้น *ตรวจสอบทริปที่เคยเข้าร่วมไม่ครบ*” มีสองชั้นซ้อนกัน: (1) `approveJoinRequest` เดิม
> อ่านทริปด้วย `getDoc()` ที่อาจเป็นแคช แล้ว **ข้ามการเขียน `memberUids`** เมื่อเห็นว่า uid “อยู่ในลิสต์แล้ว”
> (2) ถ้า `memberUids` ขาดพร้อมกับที่ยังไม่ deploy collection-group index การค้นทั้ง 3 ทางเดิมจะว่างพร้อมกัน.
> ตอนนี้การอนุมัติ **เขียน `memberUids` เสมอ** (`arrayUnion`, อ่านทริปจากเซิร์ฟเวอร์, ตรวจซ้ำหลัง commit),
> รายการทริปมี **แหล่งที่ 4** คือทริปที่บัญชีนั้นเคย “ขอเข้าร่วม” (mirror ส่วนตัว + รายการบนเครื่อง) ซึ่งอ่านทริป
> เป็นรายใบได้แม้ index ยังไม่มา, และหน้า ทริปของฉัน แสดงสาเหตุที่แท้จริงพร้อมปุ่ม **“ตรวจสิทธิ์อีกครั้ง”**
> แทนข้อความเดิม. **รอบนี้ไม่ต้อง deploy กฎใหม่** (ใช้ `isTripMember` + `memberMayRestoreOwnListing` เดิม) —
> deploy เฉพาะไฟล์เว็บ; ถ้าอยากให้การค้นหาครบทุกทางให้ `firebase deploy --only firestore:indexes` ด้วย.
> รายละเอียด: [docs/MEMBER-TRIP-VISIBILITY.md](docs/MEMBER-TRIP-VISIBILITY.md) หัวข้อ “รอบ 2”.
>
> **ตัดสิทธิ์เข้าถึงจริง (19 Nov 2026, รอบ 3):** ตรวจทั้งเส้นทางแล้วพบว่าการ “ระงับการใช้งาน” และ
> “ลบสมาชิก” **ไม่ได้ตัดสิทธิ์จริงเสมอ**: dropdown สถานะเขียน `disabled` แต่กฎอ่าน `inactive`
> (บัญชีที่ถูกระงับจึงยังเข้าทริปได้) และการลบสมาชิกเคยล้าง `memberUids` เฉพาะเมื่อ “แคชเห็นว่า uid อยู่”
> (ถ้าแคชเพี้ยน uid จะค้าง → `isTripMember` ยังเปิดให้อ่านทริป). ตอนนี้ทั้งระงับ/เปิดใช้งาน/ลบ เขียน
> เอกสารสมาชิก **และ** `memberUids` ใน writeBatch เดียว (อ่านสถานะจริงจากเซิร์ฟเวอร์), เก็บสถานะมาตรฐาน
> `inactive`, และ `isInactiveMember()` ถือทั้ง `inactive`/`disabled` เป็นถูกตัดสิทธิ์. หน้าสมาชิกให้เฉพาะ
> **ผู้ดูแลทริป** เปลี่ยนสถานะ. ต้อง deploy กฎชุดใหม่ (`firebase deploy --only firestore:rules`) เพื่อให้
> เอกสารเก่าที่ค้าง `disabled` ถูกตัดสิทธิ์ด้วย — รายละเอียด: [docs/PERMISSIONS.md](docs/PERMISSIONS.md) § 6.1.
>
> **ตรวจทั้งระบบ + เทสจริง (19 Nov 2026, รอบ 4):** รันชุดทดสอบทุกชุดที่ environment นี้รันได้ —
> unit 272, membership/indexes 26, deploy guard 6, Cloud Functions 3, push sender 12, E2E jsdom
> **941 ข้อ ใน 85 section** (เดิมรันได้แค่ 324 เพราะ smoke ตายที่ PNG ข้อแรก) = **ผ่าน 1,260 ข้อ ตก 0**.
> เพิ่ม section **v37** ยืนยัน “ระงับ → ตัดสิทธิ์ → เปิดคืน → ได้สิทธิ์คืน” ผ่าน UI จริง และแก้ข้อความสถานะ
> ที่กำกวม “ปิดใช้งาน” → **“ระงับการใช้งาน”**. ชุดที่ sandbox นี้รันไม่ได้ (Firestore Rules 14 เคส,
> puppeteer 9 ชุด) พร้อมคำสั่งรันบนเครื่องคุณอยู่ใน **[docs/TEST-REPORT.md](docs/TEST-REPORT.md)**
> (รายการเช็กทั้งหมด 941 ข้อ: [docs/test-cases-smoke.txt](docs/test-cases-smoke.txt)).
>
> **สมาชิกที่เคยเข้าทริปได้ กลับมองไม่เห็นหลังอัปเดตกฎ (20 Nov 2026, รอบ 5):** มีสองสาเหตุซ้อนกัน —
> (ก) กฎ `list` ของ `trips` เดิมเรียก `exists()+get()` บน `members/{uid}` **ต่อทริปที่คืนมา** และ Firestore
> จำกัด document access รวม **10 ครั้งต่อ query** → สมาชิกที่อยู่หลายทริปโดน `permission-denied` ทั้งหน้า
> (เจ้าของทริปไม่โดนเพราะเข้าเงื่อนไข `createdBy` ก่อน) ตอนนี้กฎ `list` ตัดสินจากเอกสารทริปเท่านั้น
> (**0 document access**) ส่วน `get`/subcollection ยังเข้มด้วย `isTripMember()` เหมือนเดิม และไคลเอนต์
> กลับมาแบ่งหน้า 30 ทริปได้ตามปกติ; (ข) ฟอร์มรุ่นเก่าเขียน `status: 'disabled'` ที่กฎเดิมไม่รู้จัก —
> พอ deploy กฎใหม่ที่รู้จักค่านี้ สมาชิกที่ยังติดค่าเก่าจึงถูกตัดสิทธิ์ทันทีทั้งที่ไม่มีใครแตะการตั้งค่า
> ตอนนี้หน้าสมาชิกขึ้นแผง **“สมาชิก N คนถูกระงับการเข้าถึงด้วยสถานะแบบเก่า (disabled)”** พร้อมปุ่ม
> **“เปิดใช้งานทั้งหมด”** และแถวขึ้นว่า “ระงับการใช้งาน (สถานะเก่า)”. **ต้อง deploy ทั้ง 2 อย่าง:**
> `firebase deploy --only firestore:rules` + ไฟล์เว็บ (Pages) — รายละเอียด: [docs/PERMISSIONS.md](docs/PERMISSIONS.md) § 6.2
> (มีเทสกันกลับมา `node --test tests/rules-lint.test.mjs` และเคส “member with many trips” ใน `tests/rules/firestore.test.js`).
>
> **Firebase deployment:** Spark supports the current Google sign-in, Firestore joins, and the static site;
> legacy username/PIN account flows, member-email lookup, and the invite fallback use secure Cloud Functions
> and require Blaze. On Spark, use Google sign-in + invite code + admin approval; do not expose PIN or
> directory records to the browser. See [Deploy Guide](docs/DEPLOY.md) for the feature matrix and rollout.
> Firestore rules/indexes deploy separately from GitHub Pages. The in-app bell and delayed Push sender
> continue to use Firestore + **FCM/GitHub Actions**, not Cloud Functions — see
> [ตั้งค่า Push](docs/PUSH-ACTIONS.md). Push is best-effort (normally twice a day).

> **v48 — 2 Dec 2026, แผนที่หนี้: เส้นพัดออกจากตัวคน ไม่ซ้อนกัน + ทุกเส้นมีเลขกำกับ + ชี้ที่เส้นแล้วเส้นสว่าง.**
> ตามคำขอของเจ้าของโปรเจกต์: *“แผนที่หนี้ ยังพบว่า เมื่อมีธุรกรรมมากขึ้น และมีผู้จ่ายเงินมากขึ้นหรือรับเงินมากขึ้น
> ทำให้เส้นแสดงผลงงทับกัน และบางเส้นตัวเลขไม่แสดง”*. สาเหตุใน v47: ทุกเส้นออกจาก avatar ชี้ตรงไปศูนย์กลางอีกฝ่าย
> (คนอีกฟากวงจึงอยู่ใน “มุมเดียวกัน” และเส้นวิ่งซ้อนเป็นปึก หัวลูกศรกองจุดเดียว), เส้นทุกเส้นโค้งเข้าศูนย์กลางค่าคงที่
> + เรียงคนรอบวงด้วย barycentre รอบเดียว (จุดไขว้มาก), และเมื่อ plate กับจุดเลขหาที่ไม่ได้ placement เป็น `none`
> → **เส้นนั้นไม่มีเลข**. ตอนนี้ (`src/js/utils/debtMap.js`): **(1)** `debtMapEdgeGeometry()` — ทุกยอดโอนเป็น cubic Bézier
> ที่ออก/เข้า avatar ตาม **มุมของพัด** ของตัวคนนั้น: มุมของเส้นทุกเส้นที่เกี่ยวกับ avatar เดียวกันถูกถ่างห่าง ≥ 24°
> (มือถือ 20°) ด้วย isotonic regression บนวงกลม (`debtMapSpreadAngles`) และไม่มีเส้นถูกดันออกจากทิศธรรมชาติเกิน 28°
> (`reach`, กัน S-curve เวลา 1 เส้นห่าง ๆ ลากพัดทั้งพัด) แต่ละเส้นโค้งเข้าหาศูนย์กลาง `bend` 16° — ด้านที่ไม่มีชื่อ;
> **(2)** `debtMapOrderNodes()` — barycentre sweep จาก 3 จุดตั้งต้น (ลำดับเดิม + BFS/DFS ของกราฟโอน) เก็บอันดับที่
> จุดไขว้น้อยสุด ไม่มีทางแย่กว่าเดิม (chain 10 คนแบบพับ 8 จุดไขว้ → 0); **(3)** `layoutDebtMapAmounts()` ไม่คืน `none`
> อีก: ไม่มีจุดว่างก็ยังวางจุดเลข **บนเส้นตัวเอง** ตรงที่ทับน้อยสุด (ชื่อคน > plate > จุดอื่น) — ทุกเส้นมีเลขเสมอ
> (10 คน 45 ยอด: 41 plate + 4 จุดเลข, ก่อนแก้หลายเส้นหาย); **(4)** `bindDebtMap()` — ทุกเส้นมี stroke โปร่งใสกว้าง 16px
> (`.debt-map-edge-hit`) ชี้/แตะถูกง่าย, ชี้ที่เส้นหรือป้ายยอดแล้วเส้นนั้นสว่าง ที่เหลือจาง **และแถวในรายการติดสี**
> (`.debt-tx-row.is-focus`), แตะ = ปักหมุด; กติกา hover เปลี่ยนเป็น `path:not(.debt-map-edge-hit)` ไม่ให้ stroke
> โปร่งใสหดตอน hover. ผลจากการเรนเดอร์จริง (8 คน 27 ยอด / 10 คน 45 ยอด / 12 คน hub 31 ยอด / มือถือ 6 คน 15 ยอด):
> หัวลูกศรกระจายรอบ avatar แทนกองจุดเดียว, จุดไขว้ลดลง, เส้นไร้เลข 0. ตรวจ: **296 unit tests**
> (เพิ่ม `testDebtMapSpreadAngles…`, `testDebtMapArcsFanOut…`, `testDebtMapOrderingMinimisesCrossings`,
> `testDebtMapHelpersAcceptCubicArcs`, `testDebtMapFanOutIsWiredIntoTheApp`; แก้ `testCrowdedDebtMapFallsBackToNumbers`),
> `npm run test:smoke` 991 เช็ก (เพิ่ม 6 เช็ก “debt map: …” สำหรับ cubic / พัด / hit stroke / เลขครบ / ไฮไลต์จากเส้น;
> 23 ข้อ PNG เป็นข้อจำกัด jsdom เดิม). Cache-buster: `?v=48` ทุกไฟล์ + `&debt-fan=1` (`components.css`,
> `dimension.css`, `app.js`). ภาพก่อน/หลัง: `docs/preview/before/v47-debt-map-dense.png` →
> `docs/preview/after/v48-debt-map-dense.png` (+ `-very-dense.png`) · อ่านเหตุผล/พารามิเตอร์ทั้งหมดที่
> [`docs/DEBTMAP-FANOUT-2026-12-02.md`](docs/DEBTMAP-FANOUT-2026-12-02.md).
>
> **v47 — 20 Nov 2026, เอกสารสำคัญมี “เจ้าของเอกสาร” กรองได้ + แก้ไฮไลต์กลุ่มย่อยที่เลือกแล้วไม่ติดสี.**
> ตามคำขอของเจ้าของโปรเจกต์ 2 ข้อ.
> **(1) เอกสารสำคัญ (`#/trip/:id/documents`)** — ตอนเพิ่ม/แก้เอกสารมีช่องเจ้าของให้เลือก *สมาชิกในทริป* ได้หลายคน
> (ไทล์รูป+ชื่อ แตะเลือก/ยกเลิก, `.tile-selected` + `aria-pressed`) พร้อมปุ่มลัด **“ของฉัน”** (ตั้งเป็นเจ้าของคนที่กำลังเพิ่ม)
> **“ทุกคนในทริป”** (เอกสารใช้ร่วมกัน) และ **“ไม่ระบุเจ้าของ”**; ใต้ไทล์สรุปว่า “ใช้ร่วมกัน N คน” หรือ “เจ้าของ: …”.
> เก็บเป็น `ownerIds: ['u1','u2']` (หนึ่งคน = ส่วนตัว, หลายคน = ใช้ร่วมกัน, ว่าง = ยังไม่ระบุ) และมิเรอร์ `ownerId`
> ไว้ให้โค้ดรุ่นเก่าอ่าน — ดู [docs/DATABASE.md](docs/DATABASE.md). หน้ารายการมี **แถวชิปกรองเจ้าของ** (`#doc-owner-filters`)
> ที่ทุกชิปมี **ภาพโปรไฟล์ + ชื่อ + จำนวนเอกสาร** (ทุกคน / ของฉัน / รายคน / ไม่ระบุเจ้าของ) การ์ดเอกสารแสดงเจ้าของ
> เป็นพิลรูป+ชื่อ (สูงสุด 3 + `+N`) และป้าย “ใช้ร่วมกัน N คน” จึงแยกพาสปอร์ตของแต่ละคนออกจากกันได้แม้เป็นเอกสารชนิดเดียวกัน.
> **(2) bug กลุ่มย่อยในทริป** — *“เลือกสมาชิกแล้วระบบไม่ไฮไลต์สีให้”*: `flat.css` เขียนสถานะเลือกเป็น `.tile-selected`
> (specificity 0,1,0) แต่มี `.tile:hover` (0,2,0) อยู่ด้วย สีที่เลือกจึงถูกทับจนดูเหมือนไม่ได้เลือก.
> ตอนนี้เป็น `.tile.tile-selected` (0,2,0, มาทีหลัง) + `.tile.tile-selected:hover` — พื้น tint `--primary`, เส้นขอบ
> `--primary-strong`, วงใน และ **เครื่องหมายถูก ✓** มุมขวาบน (ไม่พึ่งสีอย่างเดียว) ใช้ร่วมกันทั้งไทล์สมาชิก, เจ้าของเอกสาร
> และผู้จ่ายค่าใช้จ่าย (`.tile-pending` ยังเป็นเส้นประ). ตรวจ: **284 unit tests** (`doc-owners`, `tile-selection`),
> `npm run test:smoke` (เพิ่มชุด “documents: owner — filter + picker”), และ `npm run test:browser:tile-selection`
> (วัดสีที่วาดจริงใน Chromium — ต้องมี libnss3 จึงรันได้บนเครื่องทั่วไป ไม่ใช่ sandbox นี้).
> Cache-buster: `?v=47` ทุกไฟล์ + `&doc-owner=1&tile-select=1` (`flat.css`).
>
> **v46 — 18 Nov 2026, หน้าค่าใช้จ่ายจัดใหม่ทั้งหน้า (มือถือ + ไอแพด) และแผนที่หนี้ซูมได้จากในหน้าเลย.**
> ตามคำขอของเจ้าของโปรเจกต์: *“หน้าค่าใช้จ่ายมันไม่สวยและไม่เป็นระเบียบ”* และ *“แผนที่หนี้ อยากกดย่อ/ขยาย/พอดีจอได้จากหน้าแผนที่เลย ไม่ต้องเด้งไปหน้าขยาย”*.
> **(1) หน้าค่าใช้จ่าย** — ทุกข้อมูลเดิมอยู่ครบ (ยอดจริง/ยอดประมาณ/จำนวน/เฉลี่ย/กลุ่ม/ตัวกรอง/การชำระ/บัตร/ใบเสร็จ/คอมเมนต์/ผู้แก้ไขล่าสุด/ปุ่มแก้-ลบ)
> แต่จัดลำดับใหม่เป็น *กระดูกสันหลังเดียว* ที่ทุกโซนเริ่มจากขอบซ้ายเดียวกันทั้งมือถือและไอแพด:
> **ยอดรวมทั้งทริป** เป็นพระเอก (`#exp-sum-total` + แคปชัน `#exp-sum-scope` ที่บอกว่า “ทุกรายการในทริป” หรือ “ตามตัวกรอง: …”)
> ข้าง ๆ เป็น **เฉลี่ย/กลุ่ม** (`#exp-sum-avg`, `#exp-sum-avg-sub`) → **3 การ์ดข้อเท็จจริง** จ่ายจริง / ประมาณการ / จำนวนรายการ
> (`.exp-summary-facts` — เคยเป็น 5 การ์ดในแถวเดียวจนตัวเลขถูกบีบ ~10px บนมือถือ และยอดคู่สกุลเงินขาดกลางตัวเลข) →
> แถบเฉลี่ยรายกลุ่ม (`#exp-group-avg`) พร้อมหมายเหตุ (`#exp-group-note`) → **ตัวกรอง 4 แถวที่จัดแนวเดียวกัน**
> (สถานะ → กลุ่มค่าใช้จ่าย → วิธีจ่าย/บัตร → เครื่องมือมุมมอง) โดยบนมือถือแถววิธีจ่าย/บัตร และเครื่องมือ
> พับอยู่ใต้ปุ่ม **“ตัวเลือกเพิ่มเติม”** ปุ่มเดียว (`#expense-more-filters[aria-expanded]` + `.expense-filter-bar.is-open`,
> ดีไซน์แบบ progressive disclosure) เปิดแล้วคอนโทรลเดิมทั้งหมดยังอยู่ (`#method-filters`, `#card-filters`,
> `#exp-density-btn`, `#activity-btn`, `#manage-cats-btn`) → **การ์ดรายจ่ายแบบ 3 โซนตายตัว**
> (`icon · ชื่อ+ป้ายสถานะ · ยอดเงิน` / แถวข้อเท็จจริง `กลุ่ม · วันที่ · คนจ่าย · จำนวนคน · วิธีจ่าย · บัตร` /
> รายละเอียด+ใบเสร็จ+คอมเมนต์+ผู้แก้ล่าสุด) ปุ่มแก้/ลบอยู่ขอบขวาล่างของทุกใบเท่ากัน — ก่อนหน้านี้ทุกอย่าง
> อยู่ใน flex เดียวที่ wrap เอง ยอดเงินจึงกระโดดไปใต้ชื่อบ้าง ขวาบ้าง ตามความยาวชื่อ. แถวลิสต์มีแคปชัน
> “ยอดรวม (ตามตัวกรองนี้) · จำนวนรายการ · จำนวนวัน” (`#expense-list-caption`) แทนการ์ดสรุปซ้ำใบที่สอง
> และแถบเฉลี่ยรายวันย้ายลงเป็นฟุตเตอร์ของแต่ละวัน (`.expense-day-foot`). กติกาความซื่อสัตย์ของตัวเลข:
> ยอดพระเอก/เฉลี่ย **เปลี่ยนตามตัวกรองและบอกว่ากรองอะไรอยู่** ส่วน “จ่ายจริง/ประมาณการ” **หมายถึงทั้งทริปเสมอ**
> และจะขึ้นป้าย `ทั้งทริป · จ่ายจริง` ทันทีที่กรอง (ห้ามให้ยอดที่กรองแล้วดูเหมือนยอดทั้งทริป).
> **(2) แผนที่หนี้** — ไม่มีป๊อปอัปเต็มจอแล้ว: แผนที่คือ SVG ตัวเดียวใน viewport ที่เลื่อน/ลากได้บนการ์ดเอง
> (`bindDebtMapZoom()` ใน `src/js/app.js`) พร้อมแถบเครื่องมือ **− / ระดับ / + / พอดีจอ** (`.debt-map-zoombar`,
> `[data-debt-zoom]`), **ค่าเริ่มต้น = พอดีจอทุกอุปกรณ์** (ปุ่มพอดีจอกดค้าง `aria-pressed="true"`), ซูมด้วย
> บีบนิ้ว / Ctrl+ล้อ / ปุ่ม +/-/0, ย่อ-ขยายแล้วจุดที่มองอยู่ไม่กระโดด, หมุนจอ/เปลี่ยนขนาดหน้าต่างแล้วยังพอดีจอ
> ถ้ายังไม่ได้ซูมเอง, ขนาดปุ่ม ≥40px (44px บนมือถือ). ปุ่ม “ขยายดูเต็มจอ” (`#debt-map-expand`) และ modal
> `debt-zoom-*` ถูกถอดออกทั้งชุด; **PNG ยังออกได้** (`#export-debt-map-png`) และ export/print ได้ภาพเต็มแผนเสมอ
> ไม่ว่าจะซูมค้างไว้แค่ไหน. CSS: กติกาใหม่ทั้งหมดอยู่ใน `flat.css` § v46 (โซนสรุป/ตัวกรอง/การ์ด/วัน/กลุ่ม)
> และ `dimension.css` (viewport + zoombar) — และ **ลบกติกาเก่าที่ทับกัน** ออกจาก `material.css` / `refresh.css` /
> `dimension.css` (เช่น `min-width: 540px` ของ `.debt-map-svg` ที่บังคับให้มือถือต้องสโครล, `.expense-day-head`
> แบบ grid ที่ตัดชื่อวันด้วย ellipsis, `.expenses-compact` ที่อ้าง `.meta-line` ซึ่งไม่มีแล้ว). ตรวจ:
> **266 unit tests**, `npm run test:smoke` (เพิ่ม/แก้เช็ก “debt map: zoom on the card + fit เป็นค่าเริ่มต้น”,
> “paging: running total นับทุกรายการ”, “the full-screen step is gone”; เหลือเฉพาะข้อ PNG ที่ jsdom
> rasterize ไม่ได้ซึ่งเป็นของเดิมและล้มเหมือนกันบน base commit). Cache-buster: `?v=46` ทุกไฟล์ +
> `&expense-v46=1` (`flat.css`, `material.css`, `app.js`), `&debt-zoom=1` (`dimension.css`, `refresh.css`, `app.js`).
> อ่านโค้ด/เหตุผลการออกแบบทั้งหมดได้ที่ [`docs/EXPENSES-DEBTMAP-2026-11-18.md`](docs/EXPENSES-DEBTMAP-2026-11-18.md).
>
> **v45 — 18 Nov 2026, แผนที่หนี้เห็นครบในจอเดียว (คอม) + เลือกครอปภาพปกเองได้.** ตามคำขอของเจ้าของโปรเจกต์ 2 ข้อ.
> **(1) “แผนที่หนี้ ตอนนี้มันกว้างใหญ่เกินไป ต้องสโครลหลายรอบ กว่าจะเห็นครบ (ดูในคอม)”** — แผนที่เคยวาดบนชีต
> ที่โตตามจำนวนคน/ยอดโอน (8 คน 16 ยอด = 1323×1544 แนวตั้ง) จนสูงกว่าจอ ต้องเลื่อนหลายรอบ. ตอนนี้ชีตถูก
> *จำกัด* ให้เป็นแนวนอนเสมอ (`debtMapCanvas()` ใน `src/js/utils/debtMap.js`: กว้าง ≤1200px, อัตราส่วน ≥1.3,
> โตทีละ 12% แล้วหยุดที่เพดาน) และกรอบ `.debt-map-frame` ย่อชีตให้พอดีการ์ดด้วย `aspect-ratio` + โทเคน
> `--debt-map-fit-height` (ไม่ใช่ตัวเลขตายตัว) — **ทั้งแผนเห็นใน glance เดียว** บนเดสก์ท็อป (2/2→12/26 คน
> วัดแล้ว: ชีต 780–1200px, aspect 1.77→1.32, วาดจริง ≤1149×648 ในการ์ด 1208px, ยอดเงินซ้อน 0). ยอดที่ยัด
> ไม่ลงบนชีตย่อจะไปโผล่ในรายการพร้อมข้อความ “ดูเลข N ในรายการ” (ไม่ย้ายไปเกาะเส้นคนอื่น). ปุ่ม
> **“ขยายดูเต็มจอ”** (`#debt-map-expand`) เปิดแผนเดิมบน *ชีตกว้าง* ที่วาดทุกยอดเต็ม ๆ มี zoom/pan + ออก PNG
> (hover แถวในรายการแล้วเส้นของมันสว่าง — `.debt-map-edge[data-step]` / `.is-focus` / `.is-dimmed`). มือถือ
> ยังได้ชีตขนาดจริงในกรอบที่เลื่อนแนวนอนได้เหมือนเดิม.
> **(2) “ภาพหน้าปก ให้สามารถเลือกคริปภาพที่ดึงมาแสดงได้ด้วยสิ ตอนนี้ระบบครอปให้อัตโนมัติอาจจะได้ไม่ถูกใจ”** —
> ครอปไม่ใช่พิกเซลที่ฝังลงรูป แต่เป็น *ค่าที่เก็บไว้* `trip.coverPosition = {x, y, zoom}` (zoom 1–3) ที่
> **ทุกกรอบภาพปกอ่านค่าเดียวกัน** — แบนเนอร์แดชบอร์ด, การ์ดทริป, ภาพย่อในชีตทริป, พรีวิวในฟอร์ม, พรีวิวใน
> ตั้งค่า (`coverCropStyle()` / `coverCropAxes()` / `dragCoverPosition()` ใน `src/js/utils/coverPosition.js`).
> ตัวควบคุม **“เลือกครอปภาพปก”** อยู่ *บนภาพปก* (`#dash-cover-crop`) + ในเมนู ⋯ (`#dash-position-cover`) +
> ในตั้งค่าทริป (`#s-cover-crop`); เปิดเป็นกล่อง `.cover-crop-modal` ให้ **ลากรูป** (pointer capture), **ซูม**
> (สไลเดอร์ + ล้อเมาส์), สลับดู 3 กรอบจริง, พรีเซ็ต บน/กลาง/ล่าง/ซ้าย/ขวา, “คืนค่าอัตโนมัติ”, แกนที่ไม่มี
> overflow จะซ่อนสไลเดอร์ (`.cover-position-control.is-off`) ไม่ใช่โชว์สไลเดอร์ตาย. บันทึกครั้งเดียวอัปเดต
> ทุกกรอบสด ๆ (`applyCoverCropToDom`) และสมาชิกคนอื่นเห็นทันทีผ่าน live sync.
> **ต้อง deploy Firestore rules ใหม่:** `managerMayUpdateCoverPosition` รับ `zoom` (1–3) เพิ่มจาก `x`/`y`
> (`firestore.rules` — `keys().hasOnly(['x','y','zoom'])`). ถ้า rules บนเซิร์ฟเวอร์ยังเป็นเวอร์ชันเก่า (x/y อย่างเดียว)
> กล่องครอปจะ *ถอยไปบันทึกเฉพาะ x/y* อัตโนมัติพร้อม toast แจ้ง — ไม่พัง. ตรวจ: **266 unit tests**, smoke
> เพิ่มเซกชัน “cover crop” + “debt map v45 fit/expand” (ผ่าน; เหลือเฉพาะข้อ PNG ที่ jsdom rasterize ไม่ได้ซึ่ง
> เป็นของเดิม). Cache-buster: `&debt-fit=1&cover-crop=1` บน `refresh.css` / `dimension.css` / `app.js`.
>
> **v41 — 17 Nov 2026, หน้าตาใหม่ทั้งระบบแบบ Google Material (Google Maps / Google Travel).** ตามคำขอของเจ้าของ
> โปรเจกต์: ให้ทั้งเว็บดูเหมือนผลิตภัณฑ์ของ Google และใช้ฟอนต์ Google Sans. **สี:** Google blue `#1a73e8`
> เป็นสีเน้นเดียวบนพื้น Google grey `#f8f9fa` / การ์ดขาว, ตัวอักษร `#202124` / `#5f6368`, เส้นบาง `#dadce0`,
> เขียว `#188038` / แดง `#c5221f` เฉพาะเงิน (ทุกคู่ผ่าน AA — ดูตารางใน `docs/GOOGLE-MATERIAL-2026-11-17.md`).
> **ผิว:** การ์ดขาวมุม 12px เงา Material 1dp (`--elev-1`) ยกขึ้น 2dp ตอน hover, แถบนำทางเป็นแท็บกลม
> (desktop = พิลน้ำเงินทึบ, มือถือ = พิลพื้น tint), ชิปตัวกรองแบบ Google (พิล, active = tint 10% + ขอบน้ำเงิน),
> ช่องกรอกแบบ outlined 4px, ปุ่มรอง outlined ตัวอักษรน้ำเงิน, ปุ่มหลักเป็นพิล, snackbar ดำแบบ Material.
> **ฟอนต์:** Google Sans (self-host 12 ไฟล์ใน `src/fonts/` + `src/css/fonts.css`, subset ไทย/ละติน/ละติน-ext,
> OFL — `docs/licenses/OFL-GoogleSans.txt`) และ Google Sans Code สำหรับตัวเลขในใบเสร็จ (ไม่มี subset ไทย
> จึงใช้เฉพาะอักษรละติน/ตัวเลข). **ไฟล์:** ชั้นสกินใหม่อยู่ท้าย `src/css/flat.css` (§ v41 — Google Skin) +
> `src/css/material.css` (เฉพาะรายละเอียดที่ flat.css ไม่ได้ดูแล: โลโก้/อวตาร์, การ์ดแดชบอร์ด, โดเมน).
> **แลกกับ v35:** “ไม่มีเงา / พื้นผิวเดียว / หนึ่งสีเน้นแบบเรียบ” ถูกผ่อนเป็น “เงา Material 1–2dp / การ์ดขาว /
> หนึ่งสีเน้น + tint” ตามที่ Google ต้องการ — เหตุผลและขอบเขตอยู่ใน `docs/GOOGLE-MATERIAL-2026-11-17.md`.
> โทเคน `--primary`/`--on-primary` ยังเป็นคู่ที่พลิกตามโหมด จึงไม่มีปัญหา “ขาวบนน้ำเงินอ่อน” ในโหมดมืด.
> **รอบ 2 (คำขอ: “ผ่อนปรนทุกข้อที่ผ่านมา”):** ผ่อนกฎ v35 ที่เหลือให้หน้าตาเหมือน Google ขึ้น —
> **แถบฟ้า 320px** ใต้หัวเว็บ (เฉดเดียว 6–9%, ตัวอักษรบนแถบ 14.03:1), **หัวเว็บลอย** ด้วย `--elev-1`
> ไม่มีเส้นคั่น, **ไทล์ไอคอน 40px** กลับมา (พื้น tint 12% ของสี Google + ไอคอนสีเข้ม, วัดคู่สี
> 5.54–8.86:1 ทั้งสองโหมด), KPI มีแถบ tint 7% ตามตัวเลข, หัวการ์ดแดชบอร์ดมีไทล์สี 9 ใบ,
> ปุ่ม/ชิปเป็นพิลทั้งหมด + `.btn-tonal`. ยังคง: ไม่มี glow/blur/rainbow, เขียว-แดงเฉพาะเงิน,
> ตัวอักษร ≥12px, ระยะบรรทัดไทย ≥1.4, เป้ากด 44px, easing เดียว. ตรวจ: 235 unit tests,
> smoke test ผ่าน (แก้ 5 ข้อที่ปัก hex ของ v35 ให้ตรง v41).
>
> **v41 · รอบ 3 — 17 Nov 2026, ใบเสร็จรายคน + แผนที่หนี้ ออกแบบใหม่ทั้งหมด.** **(1) ใบเสร็จรายคน:**
> ยอดสุทธิเคยเป็น hero เล็กมุมขวาแล้วตามด้วยบล็อกยาว ๆ ตอนนี้เป็นการ์ดคำตอบ 4 ใบที่แยกสีชัด —
> **ต้องรับ** (เขียว), **ต้องจ่าย** (แดง), **สุทธิ** (ฟ้า/เขียว/แดง ขึ้นก่อนบนมือถือ), และ
> **โอนให้ใคร** (ปุ่มรายชื่อ `โอนให้ … −฿` / `รับจาก … +฿` ที่กดดูค่าใช้จ่ายของคนนั้นได้).
> วัดคอนทราสต์บนพื้น tint จริง 6.34 / 5.55 / 4.68 (ผ่าน AA), แถบสีซ้าย 4px ช่วยตอนพิมพ์/PNG,
> หัวการ์ดแสดงบาทถ้วนถ้าเป็นจำนวนเต็ม, โหมด **กระทัดรัด** พับเฉพาะรายการย่อย — การ์ดคำตอบทั้ง 4
> ยังอยู่ครบ (และ `export-flat` ประกาศสีให้ตรงกับ tint ใหม่). **(2) แผนที่หนี้:** ยอดเงินเคยทับกัน
> หรือถูกผลักไปที่อื่นจนไม่รู้ว่าเป็นของใคร ตอนนี้ทุกยอดเป็น pill มีเลขกำกับ walk อยู่บนเส้นของ
> *ตัวเอง* เท่านั้น (`placeDebtMapPill`), กันโหนด/กัน pill อื่น 5px, และถ้าพื้นที่ภาพไม่พอจริง ๆ
> ยอดนั้นจะไปอยู่ในรายการด้านบนพร้อมข้อความ “ดูเลข N ในรายการ” (ไม่มีทางที่ยอดจะไปเกาะเส้นคนอื่น)
> — เลขบนเส้นตรงกับเลขในรายการ, ชื่อผู้โอน/ผู้รับกดได้, มีปุ่ม “จ่ายแล้ว” ต่อแถว. ตรวจ: 238 unit tests,
> smoke ผ่าน (เพิ่มข้อตรวจสำหรับการ์ดคำตอบ/Pill/โหมดกระทัดรัด). รายละเอียด: `docs/GOOGLE-MATERIAL-2026-11-17.md` §3.6.
>
> **v40 — 17 Nov 2026, แผนการเดินทาง: เวลาต่อเนื่อง + เมนู “เพิ่มเติม” กดได้จริง.** Five fixes.
> **(1) เวลาไม่ต่อเนื่อง:** saving a place used to update only that card, so the rest of the day kept
> stale times (a 07:00 start followed by 10:00). Every day is now one chain — `start(next) = end(prev)
> + travel` — and saving a stop re-chains the following stops while **keeping the visit order**
> (`src/js/itinerary/scheduleRepair.js`, unit-tested). **(2) เวลาตีความผิดโซน:** the place form read
> the typed clock in the device's timezone, so “07:00” typed in Bangkok became 09:00 in Tokyo. The form
> now reads and writes in the trip's timezone, and hotel “ออกจากที่พัก” cards default to **07:00**
> (were 08:00) in the trip's zone. **(3) ทริปญี่ปุ่น 15–22 ม.ค. 2026:** `migrateJan.js` was rewritten as
> an idempotent repair (itinerary toolbar → “จัดเวลา”, also Settings → Advanced → “จัดเวลาให้ต่อเนื่อง”): flights pinned at **15 Jan
> 20:50–22:40 BKK→SGN** and **16 Jan 00:25–07:45 SGN→Tokyo**, every day starts at 07:00, and the
> **22 Jan 21:00** check-in at The OneFive Tokyo Kameido is pinned; flights carry `startTz`/`endTz` so
> each end prints in its own zone. **(4) เมนูโดนกรอบบัง:** flat.css (loaded last) re-declared
> `.card { overflow: hidden }`, which clipped the itinerary card's 3-dot menu and blocked its items.
> `.itin-card.card { overflow: visible }` restores the menu at every breakpoint.
> **(5) เติมระยะเวลาให้แผนใช้งานได้จริง:** the repair also fills the two fields that already exist —
> `durationMinutes` (visit length: category default, 90 min sightseeing/activity, 60 food/shopping/general,
> 30 check-in) and `travelToNextMinutes` (distance-based: walk ≤1.2 km, city transport ≤5 km, longer rides
> beyond; 10 min when a stop has no pin) — **only where the field is empty**; anything typed by the owner is
> kept. The day is then chained with those values, so every stop has a real start, an end and a leg to the next.
>
> **v39 — 16 Nov 2026, แดชบอร์ด: จัดวางให้แน่นและสมดุล (dashboard balance pass).** Three complaints,
> three fixes, no new card and no new colour. **(1) ปกไม่สมดุล:** the trip cover was a full-width 16:5
> banner stacked above the title — on a phone it took a whole screen before the first card and pushed
> the trip name below the picture. The header is now one row: cover tile · name + meta · the one primary
> action (a 76px square thumbnail on a phone, a 168px 16:9 tile from tablet up). **(2) พื้นที่ว่างเสียเปล่า:**
> the board was a two-column grid, which gives every card in a row the height of the tallest one — a
> one-row “การจองที่กำลังจะขึ้น” next to a long list left a 300px hole, and the holes stacked down the page.
> Cards are now measured and packed into the two columns by their real height (`src/js/dashboard/pack.js`,
> unit-tested; the CSS is a 4px-row grid that accepts those positions), each run of half cards is split
> where the two columns end closest to level, and a full-width card still starts its own band. On the
> sample trip the board went from 2,358px to 2,308px on a laptop **with no hole under any card** (the
> one-row booking card used to leave ~200px of air under it). Arrange mode drops back to a plain flow so dragging behaves
> exactly as before, and every card re-packs itself when it grows (ResizeObserver + fonts). **(3) หน้าจอ
> มือถือเสียพื้นที่:** the KPI strip stacked (first tile full width, two below = 365px); it is now ONE row
> of three smaller tiles (154px), with the figure sized by `clamp()` so ฿286,320 never wraps. Verified: 219
> unit tests (8 new for the packer), the jsdom smoke test, the mobile sweep at five iPhone sizes, the
> desktop check at 1024/1280/1440 and the design check in light + dark. Screenshots:
> `docs/preview/after/v39-dashboard-*.png`.
>
> **v35 — 8 Nov 2026, “calm pass” ตามแนวทาง [unslop](https://github.com/heydamir/unslop).** A design pass
> that takes the generic “AI template” signs out of the interface without touching the information
> architecture, the data or the features. Full audit, decisions and before/after redlines:
> [UNSLOP-AUDIT-2026-11-08](docs/UNSLOP-AUDIT-2026-11-08.md). **Direction:** precise about money · warm · calm —
> a Japanese rail ticket and a paper receipt under a morning Fuji sky. **Colour:** brand blue is the single accent;
> neutral surfaces (#fafafa / #fff), three text roles, hairline borders; green and red only for money; no hue
> gradients, glows or tinted cards (dashboard rows, settlement tiles, receipt notes and the PNG export included).
> **Type:** one family — IBM Plex Sans Thai (+ Plex Mono for receipt figures), weights 400/500/600, 12px minimum,
> tabular numbers, no tracked uppercase; summaries show whole baht (฿13,680), detail rows keep satang.
> **Copy:** no “!”, no emoji in the UI, Buddhist-era dates everywhere (`thaiDate` / `thaiDateRange` in
> `src/js/utils/date.js`), readable labels instead of raw keys (B10), the app is called “Trip Manager” everywhere.
> **Removed:** the mascot “น้องฟูจิ” and the mood faces (`mascot.js`, `moodface.js`), the count-up animations,
> the shine sweeps and the reveal-on-scroll; one 300 ms entrance at most, one easing curve. **Dashboard:** a plain
> page head with one primary action and a “⋯” menu, stat cards (label · figure · one change line), a static
> countdown card with a quiet Fuji line, list rows on hairlines; the old “กระเป๋าของฉัน” card is folded into
> “ยอดของฉัน” and the team board became its own card. **Moments:** the settlement receipt reads like paper (dashed
> rules, mono figures) and a member who owes nothing gets a “เคลียร์แล้ว” hanko stamp. **Also:** desktop nav is
> words only with “เพิ่มเติม ▾” at the end, toolbars group exports into one menu, the FAB is phone-only, labels
> lost their decorative icons, the “เพิ่มเติม” and สมาชิก pages became grouped lists, the signed-out screen hides
> everything that needs an account, and a duplicate `#s-cover-url` field in Settings is gone. Verified: 184 unit
> tests (the 3 mascot tests went with the mascot), the jsdom smoke test (814 checks; only assertions that encoded
> the old visuals were updated) and the headless mobile + desktop layout checks.
> **Round 2 (same version):** the legacy layers were cleaned at the source — 849 declarations that could
> never win the cascade and 115 rules for classes the app no longer renders were deleted from
> `components.css` (3,852 → 3,128 lines) and `refresh.css` (1,177 → 930 lines), verified as a no-op by
> comparing every element's computed style on 16 screens + 12 menu/sheet states at 1440 and 390 px in light
> and dark mode; every margin/padding/gap (CSS, inline styles, Tailwind half steps) now sits on the 4px
> grid; “ธุรกรรมที่ต้องทำ” is a single hairline list with a secondary “จ่ายแล้ว” button; and the map layer
> toggles use the neutral `.chip-active` look instead of solid blue.
> **Round 3 (same version):** Settings → การแสดงผล shows each theme as a flat swatch of its real colours
> (no gradient art), a check only on the theme in use, neutral selected states for the style, light/dark and
> default-map options, no icons in the section labels, and the sunset theme is just “ซันเซ็ต”; every screen
> keeps ONE solid blue button (other add/empty-state/“plan” buttons became secondary, toggles such as แผนที่ /
> ดูทั้งหมด / มุมมองกะทัดรัด / จัดลำดับ show “on” with `.is-active`, and on a phone the FAB is the primary while
> the same action in the page header steps down); no rendered text is heavier than 600 (including `<b>` /
> `<strong>` and SVG labels); and no UI text is under 12 px — phone KPI figures are 16 px with “≈ ¥” on its own
> line, and below 1024 px the debt map is drawn in screen pixels so names, roles and amounts stay legible.
> **Round 4 (same version):** the last tinted surfaces are gone — toasts, notifications, idea groups, the
> expense form and confirm dialogs use plain line icons (no coloured icon tiles); notices, status badges,
> non-money chips (distance to plan, prices, categories, weather), calendar trip days, selected tiles and the
> per-person verdict cards are neutral, so green/red appear only on money and red otherwise only on errors and
> the new quiet destructive button (`.btn-danger-quiet`, used by every delete / log-out button); category colour
> survives as a small dot because it matches the map pins; decorative sparkle / trophy / wand / eye icons were
> removed; the import page no longer shows two blue buttons. It also fixes the explore header (its label,
> tagline and city chips were white on white), the calendar day list's time column (now the trip's time zone),
> and link-styled buttons that turned blue in dark mode.
> **Round 5 (same version):** contrast and consistency pass. Text on a filled primary (buttons, FAB, badge,
> avatars) picks its ink per mode, so dark mode no longer puts white on the light blue (3.05:1) and avatar
> initials are dark on their pastel hues; the light tertiary grey is #6b6b6b; the receipt and itinerary
> sheets keep light ink on their white paper in dark mode. Every date is Thai พ.ศ. (calendar heading, empty
> states, bookings, activity log, idea compare, build stamp “build 8 พ.ย. 2569”); the dashboard shows exact
> satang; admin terms read Thai first (“รหัสทริป (Trip ID)”, “คีย์เว็บพุช (VAPID)”). All motion uses the one
> `--ease` curve. On phones/touch, small buttons are ≥36 px, chips ≥32 px and other tappable controls ≥32 px.
> Form labels are linked to their fields, icon-only buttons get names (`src/js/utils/a11y.js`), and the
> place cards in Explore keep their three actions on one row at 390 px. The new
> `npm run test:browser:design` renders 43 screens × 1440/390 px × light/dark with IBM Plex and fails on
> contrast, Mono 600, clipped Thai lines, CE years, English-only copy, targets <24 px or unnamed controls.
>
> **v34 — 4 Nov 2026, ออกแบบใหม่ทั้งระบบเป็น Flat design + ตรวจปุ่ม/เมนูทุกหน้า.** A ground-up repaint into
> a flat design language plus a full button-and-menu audit. **Look:** every gradient, glow, glass blur and
> card shadow is gone — surfaces are one solid colour separated by a 1px outline, the radius scale shrank from
> 18–44px to 6–20px, and only things that truly float (sheet, dialog, toast, dropdown, FAB) keep a shadow.
> All of it lives in ONE new sheet, `src/css/flat.css`; the legacy `--gradient-*` names now resolve to solid
> fills so hundreds of inline styles flattened without a template rewrite. **Navigation:** a new
> “เมนูทั้งหมด” menu in the header finally exposes เตรียมตัว / การจอง / ปฏิทิน / ชวนไปที่นี่ / นำเข้า‑ส่งออก /
> ตั้งค่า on desktop (they had no entry there at all), the phone “เพิ่มเติม” page now lists every screen in three
> groups, nine sub-pages gained an in-page “ย้อนกลับ”, the bottom bar became a flat edge-to-edge dock, and the
> FAB is an extended, labelled action (“เพิ่มสถานที่ / เพิ่มค่าใช้จ่าย / เพิ่มเอกสาร”) instead of a bare “+”.
> **Buttons:** one primary action per screen (the itinerary map button is now an `aria-pressed` toggle), solid
> 44px controls, one focus ring, flat status badges. **Easy to customise:** Settings → การแสดงผล → “สไตล์หน้าจอ”
> changes corner radius (คม/นุ่มนวล/กลม), density (กะทัดรัด/มาตรฐาน/โปร่ง) and shadows (แบนสนิท/เงานุ่ม) live,
> remembered per device in `localStorage.fuji_ui_style` and applied before first paint — `src/js/utils/uiStyle.js`
> + `flat.css` §11, three steps to add a new preset. Verified: 186 unit tests (7 new for the style knobs), the
> jsdom smoke test, the headless mobile layout sweep at five iPhone sizes and the desktop check at 1024/1280/1440.
> Full audit, per-screen table and the remaining recommendations: [UX-FLAT-REDESIGN](docs/UX-FLAT-REDESIGN.md).
>
> **v33 — 3 Nov 2026, เร็วขึ้นจริง: ตัด runtime compiler + ไอคอนทั้งชุด ออกจากหน้าแรก.** Performance pass that
> removes work from first paint instead of decorating the loader. The Tailwind **Play CDN** (a runtime JIT
> compiler downloaded on every cold load) is replaced by a committed, minified `src/css/tailwind.css` (~18 kB),
> and the **full Lucide** icon bundle (~550 kB) by a committed subset of the 291 icons the app actually uses
> (~114 kB) — both built by `tools/build-assets.mjs` and shipped as static files (Pages has no build step).
> Five heavy, rarely-first-seen modules now load **on demand** instead of in the initial bundle: the Excel
> exporter, the destination/explore library, the system-diagnostics panel, the booking-import parser and the
> ICS calendar writer. The router now awaits page handlers with a stale-navigation guard (fast tab-switching
> can no longer let an old page overwrite a new one) and precompiles its route patterns; the Refresh button
> disables itself and only reports success after the real re-read finishes. The animated background blobs are
> now static (no infinite GPU animation; blur disabled on phones), every `<img>` decodes async, and the web-font
> stylesheet loads non-blocking. Two wasted-work fixes round it out: the desktop/bottom navigation no longer
> rebuilds its markup and re-renders its icons on every in-trip tap (it just moves the active highlight), and the
> read cache gained an invalidation epoch so a read that was in flight before a save can no longer re-cache its
> stale result and hide the change you just made. Verified: 179 unit tests (7 new cover the cache race), the full
> jsdom smoke test (which clicks through the lazy diagnostics/ICS/explore/booking-import paths and asserts the nav
> highlight follows the route without rebuilding), and headless-Chromium layout checks at desktop 1024/1280/1440
> and iPhone SE 375px — all green. Dev dependencies are now pinned in a root `package.json`.
>
> **v32 — 14 Oct 2026, การแจ้งเตือนต้องไม่มีวันเงียบ + จัดการครึ่งที่ Pages ไม่เคย deploy.** The 🔔 no longer
> fails into `console.warn`: every denied read/write is turned into a named layer (Firestore rules /
> auth / Cloud Functions / VAPID / network) with the exact command that fixes it — a toast, a banner
> in the bell sheet (“วิธีแก้” + “ลองใหม่”), a warning dot on the bell and two new rows in
> Settings → ตรวจสอบระบบ (a write→read→delete probe). At that release, `.github/workflows/deploy-firebase.yml`
> published `firestore.rules`, indexes and the notification trigger on pushes to `main`. **Current
> deployment differs:** the workflow is Spark-safe and publishes only rules/indexes; secure member
> callables are deployed separately on Blaze. See the current [`docs/DEPLOY.md`](docs/DEPLOY.md).

> **v31 — 14 Oct 2026, แถบบนมือถือกลมกลืนและกะทัดรัด.** The mobile header now absorbs the iPhone safe area into its theme-matched surface, and the browser/status-bar color follows that surface instead of showing a separate bright brand strip. The toolbar row is 56px, its trip subtitle stays available in a compact style, and the content starts closer to the header; the two-row desktop navigation is unchanged.

> **v30 — 13 Oct 2026, การแจ้งเตือน 🔔 + Web Push + ตรวจสิทธิ์ผู้ใช้.** Two owner requests.
> **(1) การแจ้งเตือน:** every trip now has a **🔔 bell in the top bar** with an unread badge, a
> notification sheet (grouped วันนี้/เมื่อวาน/ก่อนหน้านี้ + type filters + “อ่านทั้งหมด”) and
> **Web Push** through FCM — the daily expense summary (สรุปค่าใช้จ่ายรายวัน, one document per trip
> per trip-local day, written by the first device that opens the app after the summary hour and by
> the hourly `dailyExpenseSummary` function when nobody does) and a ping **when somebody records an
> expense** (who, how much, tap to open that bill). Notifications live in
> `trips/{tripId}/notifications` (`type, date, title, body, amountMinor, currency, link, recipients,
> readBy, createdBy`) and are pushed by `pushTripNotification` to the recipients' devices
> (`users/{uid}/pushTokens|pushPrefs`, owner-only). Settings → **การแจ้งเตือน** holds the switches
> (ต่ออุปกรณ์, synced to the server), the Web-Push toggle, the trip-wide summary hour and a test
> ping. The site owner configures the public VAPID key through the GitHub Actions secret
> `FCM_VAPID_KEY` (injected into the deployment artifact by the Pages workflow, which requires
> Settings → Pages → Source = **GitHub Actions**); users never paste it into the page. Without
> a VAPID key/permission/functions everything degrades to the in-app
> bell — nothing breaks. `firebase-messaging-sw.js` (root) draws the background messages and routes
> the click; `manifest.webmanifest` exists for iOS (iOS 16.4+ needs “เพิ่มไปที่หน้าจอโฮม”).
> **(2) สิทธิ์ผู้ใช้:** the audit found that the “แก้ไขแผนการเดินทาง / แก้ไขค่าใช้จ่าย / viewer”
> switches were **UI-only** — the published rules let any member write the plan, the money, the
> documents, the groups, even the invite code. v30 rewrites `firestore.rules` so the member
> document's `permissions{}` map is enforced (`canEditItinerary`, `canEditExpense`,
> `canManageMembers` co-admins), `viewer` is read-only everywhere, a member may edit **only their own
> profile** (role/permissions/status frozen — no self-escalation), rotating the invite code /
> changing `memberUids`/`createdBy` is trip-admin-only, `users/{uid}/push*` is owner-only and
> notifications can only have the caller's own key added to `readBy`. Missing switches keep working
> (old member docs are not locked out). The design is documented in
> [`docs/PERMISSIONS.md`](docs/PERMISSIONS.md), the UI hides what the rules deny (`.ro-chip`
> “ดูอย่างเดียว”), and the whole thing is covered by the new `tests/unit/notifications.test.js` + `tests/unit/permissions.test.js` +
> a 65-check smoke block (bell → expense ping → filters → mark read → daily summary → settings →
> push enable/disable → member/viewer gates). Tests: unit 167 pass, smoke ✅.

> **v29 — 11 Oct 2026, เมนูบนเห็นครบ + การ์ดนับถอยหลังเต็มใบ + สีเส้นตามผู้รับ.** Three owner
> requests from the desktop screenshot review. **(1) การ์ดนับถอยหลัง:** the runner scene used to stay
> 190px tall inside a card the dashboard grid stretches to the tallest neighbour (the weather card),
> leaving a dead band under the progress bar — the scene now fills the whole card body
> (`flex: 1` on `#countdown-scene`, sky decor moved to % tops so clouds/sun spread over a taller sky).
> **(2) แผนที่หนี้:** every transfer line (arrow head + amount tag + row accent) now uses the
> RECEIVER's node colour instead of a per-transfer hue, so “who gets the money” reads at a glance;
> the legend says so (`สีเส้น = สีของผู้รับเงินรายการนั้น`). **(3) แถบเมนูด้านบน:** the menu owns its own
> row inside the sticky header on desktop (brand row 56px + menu row 44px, `--header-h: 101px` at
> ≥768px) so all eight menus are visible at once — full labels from 1280px, short labels on compact
> laptops (768–1279px), never icon-only, never overlapping, no hidden horizontal scroll; the sync pill
> + world clock moved to the right end of that menu row (shown from 1024px). Verified by the new dev
> tool `tests/browser/desktop-check.mjs` (1024/1280/1440: 8 chips, no overlap, no scroll, scene fills
> the card, every edge stroke === receiver fill) and the phone sweep still passes. Tests: unit 152 pass,
> smoke gains a v29 block (menu row + 8 labelled chips, countdown fill, receiver-coloured lines).

> **v28 — 11 Oct 2026, เคลียร์บิลใหม่ + แถบบน + ภาพใหญ่.** Seven owner requests landed.
> **(1) ใบเสร็จปัดการ์ดถูกนำออกจากระบบ:** the swipe-card receipt deck on the clear-bill page is gone
> (chip, code, `utils/deck.js` and its tests) — **ใบเสร็จรายคน** is the long list now, and every receipt
> still opens full detail from the person sheet. **(2) แผนที่หนี้ = แผนที่เดียว:** one map with a node per
> person and a curved line per transfer; nodes are barycentre-ordered, each line has its own curvature
> and the amount labels are staggered + haloed, so money lines never stack into an unreadable blur
> (the old map drew one receiver-centred wheel per receiver). **(3) Footer** shrank (smaller mark, type
> 8.5–11.5px, tighter padding). **(4) แถบบน:** the desktop menu (ทริปทั้งหมด / แดชบอร์ด / แผนการเดินทาง / …)
> moved INTO the top bar (icon-only chips on narrow desktops) so every page regains the nav row's space,
> and the twin BKK/TYO clocks became one compact chip with a city picker (14 cities + the trip timezone,
> remembered per device in `fuji_clock_city`). **(5) ชื่อสถานที่บนแผนที่:** a labels toggle prints place
> names beside every pin on the itinerary + ideas maps (`fuji_map_labels`, also in Settings → แผนที่เริ่มต้น).
> **(6) แผนการเดินทาง:** tapping a place photo opens a large viewer (← / → flip). **(7) ไอเดีย:** the photo
> popup is now a wide lightbox (up to 1080px) that fully contains the image — no more tiny desktop popup
> with the frame clipping the picture. Tests: unit 148 pass (deck suite deleted), smoke has a v28 block
> (deck gone, single debt map, footer sizes, header nav + clock picker, label toggle, photo viewers).

> **v27 — 9 Oct 2026, คืนเงินตามบิล.** The transfer list (`utils/settlement.js` → `settleByBill`) now settles each
> bill inside itself: the people who shared a bill pay back the people who fronted it, then debts are netted per
> pair. Before, all balances were netted together and the largest creditor (usually the admin) received everything,
> so a non-admin payer was never repaid directly. Balances per person are unchanged. Covered by
> `tests/unit/settle-by-bill.test.js` (including a 60-round property check that transfers match each balance).
>
> **v26 — 9 Oct 2026, เคลียร์บิลเมื่อคนจ่ายหลายคน.** Non-admin payers now count everywhere they should.
> **Excel import** (`utils/excel.js` → `parsePayerCell`): every name in the payer cell is kept. A payer with no
> amount takes the remainder (blank payers share what is left equally), and a cell with names only splits the bill
> equally. Before, only the first name survived, so the other payers were dropped and the first one (often the
> admin) paid the whole bill. **Form defaults** (`findMemberForAccount` in `utils/payments.js`): the signed-in
> member is found by `id`, `uid` or `authUid`, not `id` alone. **Settlement page:** the **สรุปการโอน** chips list
> who each person pays and who repays them (`netChipLinesHtml`), with a note that a payer is repaid when the debtor
> transfers and taps “จ่ายแล้ว”. **Debt map:** the payer rows under each receiver open the payer; they used to open
> the receiver. **ภาพรวมทั้งทริป** is still a collapsible `<details>` (`#settle-overview`).
> **Blank payer (Excel):** an estimate with no payer is saved as “ยังไม่ระบุผู้จ่าย” (`payerPending`, no payments, outside
> balances). Actual spending with a blank payer, or a payer name that matches no member, is reported as a row error
> instead of defaulting to the admin or the first member. Plan items imported without a payer are pending too.
> **Plan card:** the place stores every payer of its linked cost (`estimatePayerIds`, written back after each expense
> save or plan sync, `planPayerFields` in `utils/payments.js`), and the card shows “N คนจ่าย” with the names on hover.
> Tests: unit `testExcelPayerCellKeepsEveryPayer`, `testExcelBlankPayerIsNotAssigned`, `testFindMemberForAccountMatchesAllIds`,
> `testPlanPayerFieldsKeepEveryPayer`; smoke checks for the chip lines, the note, the debt-map payer rows and the plan card.
>
> **v25 — 9 Oct 2026, คนจ่ายหลายคน จ่ายแล้ว แผนที่ขยาย และการเชื่อมข้อมูล.** A bill with several payers
> (“คนจ่ายก่อน”) works like unequal split: typing the first payer's amount fills the rest, and each payer
> keeps **their own payment method and card** (`payments[].paymentMethod` / `cardName`; older expenses inherit
> the bill's). Settlement receipts and transfer sources list every payer with their amount, the bill total and
> a link. **เคลียร์บิล → จ่ายแล้ว:** a transfer is recorded in `trips/{id}/transfers` (written once, undo only)
> and the remaining suggestions are computed after it, on the settlement page and the dashboard. **Deploy the
> updated `firestore.rules`** for that collection. **Booking:** a cost change updates the linked plan estimate
> and the expense created from the booking (scaled across shares and payments); “เพิ่มเป็นค่าใช้จ่าย” links the
> booking and the expense both ways (`reservationId` / `expenseId`). **Maps:** “ขยายแผนที่” shows the itinerary
> or ideas map full screen and refits the pins. The dashboard cards are chosen per trip (`dashboardHidden`;
> registry `src/js/dashboard/widgets.js`). The ideas board groups by category with category pin colors and a
> compact toggle. The countdown frame is balanced. **Booking and plan share one expense:** a booking planned from a place adopts that place's estimate expense (`expenseId` on both sides), so there is one record and no second expense, and a cost change flows to the plan estimate and to that expense. Deleting or voiding an expense clears the expense link on its booking and its place. Deleting a place clears the booking's plan link (`linkedItemId`); if a booking paid for that place, its expense stays in Expenses as the booking's cost instead of being deleted with the estimate. Deleting a booking keeps its expense and removes the booking link. **Audit fixes:** dashboard member popups open again (click and keyboard); place ids no longer show as “อื่นๆ”; the server settlement skips pending-payer estimates; the settlement page no longer writes an unread snapshot; receipts net follows recorded transfers; the recent-expense row on a 402 px phone keeps its title (the amount column takes at most 46% of the row). **Rules:** `transfers` create requires a positive integer `amountMinor` and `fromId` ≠ `toId`; members can read and delete; nobody updates. **Removed:** the unused `recalculateSettlement` callable (`functions/src/index.js`). **Deploy:** publish `firestore.rules`, deploy the functions, then delete the old callable with `firebase functions:delete recalculateSettlement --region asia-southeast1`; the deployed copy stays until that runs. **Checked in phone-size browser runs (393 px):** transfer record and undo; booking planned and re-priced; plan place deleted; expense deleted; booking deleted; a two-payer expense saved with cash and card and read back. **Not yet covered:** Excel keeps one payment method per bill (the first payer's); team cards, live Leaflet pins (the CDN is blocked in this sandbox), receipt PNG/PDF export, and desktop or dark-mode passes of the dashboard and ideas board were not browser-checked.
>
> **v24 — 7 Oct 2026, จอมือถือแสดงผลครบทุกช่อง.** Owner screenshots showed the **add-place
> sheet cut off at the right edge** on an iPhone (the native time control is ~207 px wide and can
> never fit a half-width column) and **KPI amounts breaking mid-number** (“฿167,7 / 23.09”). On
> phones ≤640 px the `#itinerary-form` grids now stack to full-width rows, the duration/travel
> number inputs keep `min-width: 56px` (they had collapsed to ~10 px circles), and a new
> `formatCurrencyHtml()` wraps the decimals in a hide-able `.money-dec` span so every KPI amount
> stays on **one unbroken line** on a phone (desktop is unchanged). The expenses header toolbar
> (`.exp-top-actions`) wraps instead of scrolling so “+ เพิ่มค่าใช้จ่าย” is never half-cut, and the
> app no longer depends on Tailwind's preflight for `box-sizing: border-box`. `mobile-check`
> gained an `add-place` route that fails when any sheet field is cut by the sheet edge or too
> narrow to tap, plus a KPI detector that fails on a wrapped **or ellipsised** amount — all five
> device sizes pass. Screenshots: [`docs/preview/`](docs/preview/index.html).
>
> **v23 — 7 Oct 2026, มุมมองกระทัดรัดในแผนการเดินทาง.** The plan toolbar now has a
> **มุมมองกระทัดรัด / Compact view** toggle next to “ดูทั้งหมด” (remembered per device in
> `localStorage`). Compact keeps only what you need to move through the day — ลำดับ, ช่วงเวลา,
> ชื่อสถานที่, หมวด (icon), สถานะ, ประมาณการ/ค่าใช้จ่าย, ปุ่มนำทาง — and folds the photo, the
> address, the duration line, team chips, check-in/out, the expense-link button, the “ดูเพิ่มเติม”
> toggle and the travel legs (a real “ไม่พอเวลา” warning still shows). The photo thumbnail becomes a
> small **⋯** action so แก้ไข / สถานะ / ลบ stay reachable, and the category/navigation labels
> collapse to icons. One place card goes from **283 px to 131 px** on an iPhone 16 Pro (≈2.2× more
> places per screen); the navigate link moved into the meta row on the card so compact stays one
> line. `mobile-check` measures the denser card and that everything else really folded, on every
> device size. Screenshots: [`docs/preview/`](docs/preview/index.html).
>
> **v22 — 7 Oct 2026, three reported fixes.** **(1) แผนการเดินทาง on a phone:** every place
> card (and the day bar, the sticky notes and the map) was sized to its *max-content* width, so on
> an iPhone 16 Pro the plan grew to ~811 px on a 402 px screen — the page could be dragged
> sideways and the right half of every row was off-screen (“แสดงไม่สมบูรณ์เลยอ่านไม่ได้”). The
> ≤1023 px itinerary layout is a flex column that inherited the grid's `align-items: start`; it now
> stretches (`items stretch` + `width:100% / min-width:0` on every child), so the plan fits the
> screen exactly. **(2) ค่าใช้จ่าย:** tapping a row or its pencil opens the expense form in a
> **popup over the list** instead of jumping to the editor page (`#/trip/:id/expenses/add?id=…` is
> still there — “เปิดหน้าเต็ม” links to it); saving or deleting refreshes the list, the day groups
> and the KPIs in place. **(3) เพิ่มค่าใช้จ่าย:** the **save bar floats** — the form's action row is
> sticky, parked above the bottom navigation on phones (and at the sheet's edge inside the popup),
> with `scroll-padding-bottom` so a focused field is never hidden behind it. The corner “+” FAB
> hides on the editor page (it sat on top of the bar). `tests/browser/mobile-check.mjs` now checks
> iPhone 16 Pro / iPhone 16 too and **fails on any element that sticks out of the screen**.
> Screenshots: [`docs/preview/`](docs/preview/index.html).

> **7 Oct 2026 — mobile plan rework.** Phones no longer open the plan page mid-scroll (the day-chip strip
> never scrolls the page anymore), and the single-column layout puts the **map above sticky notes and the
> day plan**. Plan cards are **compact on phones** — the place title gets the available width, status stays
> in a small top-right tag, and extra details sit behind a compact **“ดูเพิ่มเติม”** button; desktop still
> shows everything. Sticky notes start folded on small screens, and status pills no longer wrap mid-word.

> **v19 “Vivid & Clear” — updated 6 Oct 2026.** Five planner requests landed: **drag-to-reorder only in edit
> mode**, a **ทีม (team) panel on the dashboard** with cost-per-person + team total, the expenses KPI reading
> **เฉลี่ยต่อกลุ่ม → ต่อคน** with the **5 summary cards in one row at every width**, and four plan-page changes —
> “รายละเอียดสถานที่” removed, **per-place team picker**, **one category for the whole app**, and a linked
> expense that opens the **same form as ค่าใช้จ่าย** in an in-page sheet. Status colours are fully saturated and
> the canvas is brand-tinted.
> The v18 work (rename, colour themes back, swipeable receipts, Mt-Fuji buddy, travel legs, footer) and the
> v17 work (guides, month **calendar**, **share/invite**, **booking import**, **offline strip**) all stay.
> Live: <https://tonsao2024.github.io/trip-manager/> •
> screenshots: [`docs/preview/`](docs/preview/index.html).
> The app shows the same build date (from `src/js/utils/buildInfo.js`) on the sign-in screen, the More
> page and Settings → About.

**Stack:** HTML5, CSS3, ES Modules, Tailwind CDN, Firebase (Auth, Firestore, Storage, Functions), Leaflet, Chart.js, Day.js, html2canvas+jsPDF (lazy), SheetJS (lazy), Lucide Icons.

**PWA-less, but push-capable (v30):** `manifest.webmanifest` + one service worker
(`firebase-messaging-sw.js`, FCM background messages) exist **only** for Web Push — there is still no
offline cache/app-shell; Firestore offline persistence remains the resilience layer.

---

## Architecture Summary

- **Frontend:** Static SPA with hash routing (`#/login`, `#/trips`, `#/trip/:id/dashboard` etc). No build step required; deploy `index.html` + `src/` directly to GitHub Pages.
- **Backend:** Firebase Auth (Google sign-in in the visible UI; Email/Password APIs remain available to deployments that expose them), Firestore (trip data guarded by Rules), Storage (receipts/avatars), and selected Cloud Functions for legacy member-PIN compatibility, guarded profile lookup, diagnostics, scheduling, and notifications.
- **Security:** Rules enforce trip isolation and role/permission checks. PIN and username indexes are server-only; email-profile lookup is manager-scoped; invite codes return minimal previews, not trip documents. Legacy profile PIN/step-up fields are migrated into private records before the new Rules are published. Since v30 the member document's `permissions{}` map is enforced by the Rules too — see [`docs/PERMISSIONS.md`](docs/PERMISSIONS.md).
- **Notifications:** `trips/{tripId}/notifications` (bell + Web Push feed) with per-account `readBy`; FCM tokens in `users/{uid}/pushTokens`; `firebase-messaging-sw.js` + `manifest.webmanifest` for Web Push only.
- **Design:** Modern minimal + soft depth, bento-grid dashboard, CSS variables for light/dark, Fuji gradient accent, Inter + Noto Sans Thai, transform/opacity animations only.

## Database Schema

```
users/{uid} { role: super_admin|member, displayName, email, photoURL, createdAt, updatedAt }
userSecrets/{uid} { legacy PIN credential and step-up metadata } // server-only; migrated from user profile

publicProfiles/{uid} { uid, displayName, email, photoURL, updatedAt } // owner get only; email search uses a callable

memberSecrets/{tripId}_{memberId} { tripId, memberId, username, pinHash, pinAlgo, updatedAt } // server-only
publicMemberLogins/{username} { tripId, memberId, disabled, updatedAt } // server-only index
loginAccounts/{normalizedUsername} { legacy bcrypt credential fields } // server-only compatibility
publicTripInvites/{code} { tripId, name, startDate, endDate } // authenticated get, never list

trips/{tripId} { name, description, country, city, startDate, endDate, timezone, baseCurrency, coverImage, status, memberUids[], createdAt, updatedBy, themeColor? (legacy — the brand colour is fixed now) }

trips/{tripId}/members/{memberId} { uid, displayName, username, role, color, avatar, status, loginReady, permissions: { canEditItinerary, canEditExpense, canManageMembers }, order }

trips/{tripId}/itineraryItems/{itemId} { title, description, date (YYYY-MM-DD), startAt (Timestamp), endAt, durationMinutes, travelToNextMinutes, order, category, address, coordinates (lat,lng), googleMapsUrl, imageUrl, notes, status, expenseId, createdBy, updatedBy, version }

trips/{tripId}/expenses/{expenseId} { title, description, date, category, payerId, allocations: [{memberId, amountMinor}], subtotalMinor, discountMinor, serviceMinor, taxMinor, cardFeeMinor, cardFeePercent, netTotalMinor, currency, exchangeRate, baseCurrency, convertedMinor, paymentMethod, cardId, itineraryItemId, receiptUrl, status: active|voided, createdBy, updatedBy }

trips/{tripId}/expenses/{expenseId}/lineItems/{lineItemId} { name, quantity, unitPriceMinor, memberIds, splitMethod }

trips/{tripId}/settlements/{settlementId} { balances, transactions: [{from,to,amountMinor}], status, createdBy, createdAt }

trips/{tripId}/categories/{categoryId} { name, icon, color, order, active }

trips/{tripId}/cards/{cardId} { nickname, bank, holder, last4, color, currency, fee, active }

trips/{tripId}/exchangeRates/{rateId} { from, to, rate, updatedAt, updatedBy }

trips/{tripId}/settings/{settingId} { key, value }

trips/{tripId}/activityLogs/{logId} { action, target, by, before, after, timestamp }

trips/{tripId}/imports/{importId} { filename, rows, errors, status, createdBy }

trips/{tripId}/checklists/{listId} { title, kind: packing|todo, icon, color, order, items: [{ id, text, done, assignee, doneBy, doneAt }], createdBy, updatedBy }
trips/{tripId}/ideas/{ideaId} { title, description, address, coordinates, imageUrl, link, status: idea|planned|in_plan|dropped, votes: { memberId: true }, estimatedCostMinor, currency, createdBy, createdAt }
trips/{tripId}/reservations/{reservationId} { type: flight|train|bus|hotel|restaurant|car|activity|other, title, provider, confirmation, date, startTime, endTime, checkIn, checkOut, address, coordinates, seat, costMinor, currency, notes, url, createdBy, createdAt }
```

Money stored as minor units (satang/cent) to avoid float errors.

## Firestore Indexes

See `firestore.indexes.json` — composite for itinerary by date+order, expenses by status+date, etc.

## Security Rules

- `firestore.rules`: Auth required, trip membership check via `memberUids` array + subcollection, role escalation prevented, version increment required for itinerary, amount validation, no PIN hash readable.
- `storage.rules`: Auth required, trip member check via Firestore, size limits (2-5MB), content-type checks.

## Cloud Functions for member security

The browser no longer reads or writes PIN hashes or username-index documents. Callable Functions
support the legacy username/PIN account flows, email-profile search, and the invite lookup fallback;
the visible sign-in screen is currently Google-only. Deploy the required callables on **Blaze** and
migrate old profile fields before publishing the stricter Rules; see [`docs/DEPLOY.md`](docs/DEPLOY.md).

- `loginWithUsernamePin`: rate-limited PIN verification and Firebase custom-token sign-in. It accepts
  the historical PBKDF2-SHA256 member-secret format and older bcrypt account records; new PINs use
  server-side bcrypt.
- `setMemberPin`, `clearMemberPin`, `publishMemberLoginLookup`: manager-authorized writes to private
  credential/index collections.
- `findMemberProfileByEmail`: trip-scoped manager check, exact email lookup, and allowlisted profile
  response (the client cannot list `publicProfiles`).
- `lookupTripByInviteCode`: returns only the minimal name/date preview for an enabled invite; never a
  full trip document.
- `verifySensitiveActionPin` and `healthCheck`: step-up verification and system diagnostics.

The Functions source also contains older callables and notification/scheduled triggers. The deploy
guide lists the current client callables explicitly; deploy other exports only when their triggers and
billing impact are intended. No PIN hash is returned to the client.

## Membership options by Firebase plan

**Spark:** the visible sign-in screen uses Google; signed-in users can submit a six-character invite
code and a trip admin approves the request. The code's minimal `publicTripInvites/{code}` preview
must exist; run the one-time backfill for existing trips. Spark cannot run the legacy username/PIN
callable paths, add-by-email lookup, or the missing-preview server fallback.

**Blaze:** deploy the secure callables to support the legacy username/PIN account APIs, add-by-email
profile search, and server repair of a missing invite preview. Cloud Functions may incur charges.

For either plan, enable the Auth provider(s) actually used by the site, authorize the site domain, and
publish `firestore.rules` plus `firestore.indexes.json`. Do not restore client access to
`memberSecrets`, `userSecrets`, `publicMemberLogins`, or `loginAccounts` as a workaround.

### Troubleshooting

**`Missing or insufficient permissions` on invite/join:** publish the current `firestore.rules` and
indexes, confirm the signed-in user is submitting their own join request, and check that the invite
preview exists. Existing trips need the Admin SDK backfill described in `docs/DEPLOY.md`.

**`functions/internal`, `functions/not-found`, or a callable error:** on Blaze, confirm the named
callable is deployed in `asia-southeast1`, the client Firebase project matches the deployed project,
and the latest Rules are published. Inspect the function logs for the server-side error. Do not apply
broad Cloud Run IAM changes without confirming the callable's intended invoker policy.

**“Unable to process request due to missing initial state” on Google sign-in:** the link was opened
in a chat app's in-app browser (Messenger, LINE, Instagram, Facebook, TikTok) or in a browser that
blocks/partitions storage, so Firebase's redirect sign-in lost its `sessionStorage` state — and Google
does not allow OAuth inside embedded webviews at all. The login screen now detects this and offers
“Open in Chrome” / the ⋯ → *Open in Safari* steps instead of starting a flow that cannot finish
(`src/js/utils/browserEnv.js`). Serving the app from Firebase Hosting (`<projectId>.web.app`) makes
`/__/auth/handler` same-site and keeps the flow reliable everywhere; see `docs/DEPLOY.md`.

## Folder Structure

```
/
├── index.html (SPA entry, GitHub Pages ready)
├── login.html (redirect)
├── firebase.json
├── firestore.rules
├── firestore.indexes.json
├── storage.rules
├── src/
│   ├── css/tokens.css, components.css, animations.css
│   ├── js/
│   │   ├── app.js (router + views)
│   │   ├── firebase.js (init, config placeholder)
│   │   ├── firebase.config.template.js
│   │   ├── router.js
│   │   ├── auth/
│   │   ├── trips/
│   │   ├── itinerary/
│   │   ├── expenses/
│   │   ├── settlement/
│   │   ├── maps/
│   │   ├── exports/
│   │   ├── imports/
│   │   ├── components/toast.js, fuji.js, modal.js
│   │   └── utils/date.js, currency.js, split.js, settlement.js, scheduling.js, sanitize.js, helpers.js
│   └── assets/illustrations/fuji.svg
├── functions/src/index.js
├── public/templates/itinerary_template.csv
└── tests/unit/, tests/rules/
```

## Setup Firebase

1. Create project at https://console.firebase.google.com
2. Enable:
   - Auth: Google (the current visible sign-in); enable Email/Password only if your deployment exposes that provider
   - Firestore: Start in production mode, deploy `firestore.rules` + `firestore.indexes.json`
   - Optional: Blaze + Cloud Functions for username/PIN, add-by-email lookup, and invite fallback (see [`docs/DEPLOY.md`](docs/DEPLOY.md)); Functions are not part of the Spark-only setup
   - For Push: configure the [Actions sender](docs/PUSH-ACTIONS.md)
3. Get Web config: Project Settings > Your apps > Web > Config
4. For local dev: create `src/js/firebase.local.js` or set `localStorage.setItem('fuji_firebase_config', JSON.stringify(config))` then reload
5. For GitHub Pages: same localStorage method OR edit `src/js/firebase.js` placeholder and commit (not recommended for public repo, use localStorage)

## Deploy GitHub Pages

- Push this repo to GitHub, then **Settings → Pages → Build and deployment → Source: GitHub Actions**
  (⚠️ *not* “Deploy from a branch”: a branch deploy is built by Jekyll and never picks up the
  `FCM_VAPID_KEY` injection, so the live site keeps saying “Web Push ยังไม่พร้อม”).
- Add the Actions secret `FCM_VAPID_KEY` (Firebase Console → Project settings → Cloud Messaging →
  Web Push certificates → *Key pair*) and configure the
  [Actions sender](docs/PUSH-ACTIONS.md). It sends the queue normally twice a day (not instantly).
- Push to `main` → the `Deploy GitHub Pages` workflow injects the key, deploys, and verifies the key
  is really on the live site. No build step needed. `index.html` is the entry.
- First load will show the config screen if no Firebase config — paste JSON and reload.
- Troubleshooting: `docs/PUSH-ACTIONS.md` → *Troubleshooting* (and the workflow fails with the
  setting to change when Pages is still serving a branch).

## Deploy (Spark + free Push)

```bash
firebase deploy --project trip-manager-93b22 --only firestore:rules,firestore:indexes
cd tools/push-actions
npm ci
npm test
```

This is the Spark rules/index deployment only; it does not deploy Functions. On Blaze, follow
[`docs/DEPLOY.md`](docs/DEPLOY.md) for the selected member-security callables and invite backfill.
Set the dedicated Actions secret and enable the sender workflow — see [PUSH-ACTIONS.md](docs/PUSH-ACTIONS.md).
The website is deployed separately through GitHub Pages.

## Emulator Guide

```bash
npx firebase-tools@13 emulators:exec \
  --project demo-trip-manager-rules --only firestore "npm run test:rules"
```

The Rules tests require Java and the Firestore emulator. Other validation commands include `npm test`,
`npm run test:smoke`, `npm --prefix functions test`, and `npm --prefix functions run lint` (see
[`docs/DEPLOY.md`](docs/DEPLOY.md)).

## Admin Setup

1. Create the first super admin manually:
   - Sign in on the current site with the Google account that should administer the project
   - In Firestore, update that account's `users/{uid}` doc to `role: 'super_admin'` (keep its existing profile fields)
2. Create trips and approve join requests. For username/PIN or add-by-email, first deploy the
   required Blaze callables from [`docs/DEPLOY.md`](docs/DEPLOY.md).
3. Members can join with Google sign-in + invite code; legacy username/PIN sign-in requires the callable APIs and is not shown on the current sign-in screen.

## Security Checklist

- [ ] PINs are submitted only to callable Functions; no PIN/hash is logged or returned
- [ ] Firestore Rules deny browser access to `loginAccounts`, `memberSecrets`, `userSecrets`, and `publicMemberLogins`
- [ ] Legacy profile PIN/step-up fields are migrated before publishing the stricter Rules
- [ ] Storage rules check trip membership
- [ ] Functions use bcrypt for new PINs, rate-limit verification, and do not log secrets
- [ ] `serverTimestamp()` for critical times
- [ ] Allocation sum validation both client+server
- [ ] Audit logs for sensitive actions
- [x] Web Push only: `firebase-messaging-sw.js` + `manifest.webmanifest` (no app-shell/offline cache)
- [x] Notifications: member read/create, `readBy` self-only, delete = trip admin; push tokens owner-only
- [ ] Money stored as minor units

## Acceptance Checklist

- Google account login with persistence; legacy member-PIN verification is callable-backed and never stores a raw PIN
- Multi-trip isolation via tripId; trips can be **edited (dates/details) and deleted** by admins
- Every record is editable + deletable: itinerary places, expenses, members, documents, trips
- Itinerary add/edit form with coordinates, photo, notes and an optional **estimated cost**
  (amount, currency, category, who paid, who shares) that is **auto-aggregated into the expense book**
- Place photos render as a **fixed 16:9 rounded thumbnail on the right** of each itinerary card
- Map never re-inits a live container (`LoadedMap` WeakMap registry) — adding coordinates keeps the map alive
- **Animated countdown**: a runner sprints towards Mt. Fuji, getting closer (and faster) as the start date nears
- Single-page **dashboard**: hero, countdown scene, 4 KPI tiles, today/up-next, spend by category
  (every category in the system, even ones with no spending yet), estimate-vs-actual, member paid/share board, recent expenses
- Smart scheduling recalc, overlap warning, drag-drop reorder in edit mode
- Timezone correct BKK/TYO/Trip
- Map with numbered day-coloured markers + polyline, CARTO→OSM→Esri tile fallback, dark mode tile;
  **tapping an itinerary card always pans the map to that place's pin** (CARTO raster key embedded → no watermark)
- **Multi-currency trips**: Settings → "สกุลเงินที่ใช้ในทริป" adds each extra currency the trip spends in
  with its own rate to THB; totals, budgets, estimates and expense forms pick the rate up automatically
- Expense from itinerary, service/card fee, net preview
- Split equal/unequal/percent/shares/itemized, sum matches, remainder distributed
- Settlement minimal transactions, copy LINE, export PNG/PDF
- **Excel import/export for itinerary + expenses (templates, bilingual headers) — trip admins only**
- Import template CSV/XLSX/JSON with validation
- Dark/Light/Auto mode persisted; **colour themes** (v18) — `src/js/utils/themes.js` holds 13 presets
  (`sky` is the “Sky light” default: sky blue `#1f6bfb` → amber `#ffb02e`), each of which can be overridden by
  the per-user custom colours + vividness slider. Everything else in the app reads the active theme through
  `src/js/utils/brand.js` (`brandPalette()`, `memberColorAt()`, `dayHues()`, `confettiColors()`), so the map
  pins, avatars, charts and exports follow the palette. Saved under `fuji_color_theme`.
  `#64a1da`, amber `#f0ae52`, sage mist `#abc1bf`, steel `#639cb5`, slate ink `#374656` on airy
  `#f5f8fc` surfaces (v17 repaint; the v16 blue/yellow “True tone” values are gone). The old ชุดสี
  picker (12 themes + gradients, per-trip colours) no longer exists, so every screen shares one look
- Security rules block cross-trip access
- **สิทธิ์ตามที่ออกแบบไว้ถูกบังคับจริง (v30):** `viewer` อ่านอย่างเดียว, สวิตช์ แก้ไขแผน/ค่าใช้จ่าย และ
  “จัดการสมาชิก” ถูกบังคับที่ Firestore Rules ไม่ใช่แค่ซ่อนปุ่ม — ดู [`docs/PERMISSIONS.md`](docs/PERMISSIONS.md)
- Manifest + service worker exist for **Web Push only** (no offline app shell)
- **Prep checklists** (packing + to-do, ready-made templates, per-item assignee, shared progress)
- **Ideas board** — anyone suggests a place, everyone votes, winners are added to the day plan in one tap
- **Booking tracker** — flights / hotels / trains / restaurants / cars with confirmation codes, seats,
  cost, “next booking” countdown, copy-code button and `.ics` export
- **Weather at a glance** — Open-Meteo forecast chips on the dashboard and on each itinerary day header
  (best-effort: hidden when the trip is out of the forecast window or the network is offline). Japan trip
  destinations can also show the official 気象庁 7-day card on the Weather page, with Visual Crossing as the
  silent fallback when Open-Meteo fails
- **Route optimiser** — “จัดลำดับเส้นทาง” reorders a day's places (nearest-neighbour, timed stops keep
  their slot), previews *before → after km* and saves real distance
- **Calendar export** — itinerary, bookings or the whole trip as an RFC-5545 `.ics` file
- GitHub Pages deployable
- Animated, mobile-first UI: bottom nav, FAB, scroll reveal, confetti, count-up KPIs
- **One login screen only** (v9): Google sign-in or email/password — the old username + PIN screen is gone.
  A legacy `fuji_member_session` may restore cached, read-only device state; it is not Firebase authentication.
- The visible Google sign-in + invite-code join flow works on Spark; legacy username/PIN account APIs and add-by-email lookup require Blaze callables
- Trip admins can approve join requests and rotate invite codes; email-profile search is available when its callable is deployed
- If the Firestore rules are not published yet, the app explains it step by step (copy-rules button,
  console deep link, ready-made message for the admin) instead of a raw `Missing or insufficient permissions`
- Settings > **ตรวจสอบระบบ** runs 9 probes and prints exactly which deploy step is missing
- **Every expense amount shows its baht value** (v9): a `≈ ฿…` line next to the trip-currency figure on
  the dashboard KPIs, category breakdown, member board, estimate-vs-actual, recent expenses and every
  expense card / summary strip (hidden for THB trips, or when no exchange rate is set)
- **Editable expense groups** (v9): add / rename (TH+EN) / re-icon / re-colour / delete the trip's own
  groups in `trips/{tripId}/categories`; they flow into the expense form, filters, itinerary estimates
  and dashboard stats. Built-in groups can be edited but never deleted
- **Clear-bill receipts** (v9): per person รับ / หัก / คงเหลือ with a cash-vs-card breakdown, an
  overview table, and PNG export per person **and** for the whole table
- **Reliable PNG/PDF export** (v9): the receipt is captured in a flat monochrome palette
  (`.export-flat`) with a canvas colour resolver, so `color-mix()` can never break the capture again

### v5 fixes (historical; member authentication has since changed)

- **Historical PIN implementation — superseded:** PINs were once hashed in the browser and written to
  `publicMemberLogins/{username}` for a device-local session. The current code instead keeps PIN and
  lookup records server-only; username/PIN now requires the Blaze callables described above and in
  `docs/DEPLOY.md`.
- **PNG/PDF export**: `src/js/utils/colors.js` rewrites `color-mix()`/`oklch()` into `rgb()/rgba()`
  around the html2canvas capture (`sanitizeColorsForExport`) and restores the DOM afterwards —
  fixes *“Attempting to parse an unsupported color function 'color'”*.
- **No dashboard icon flicker**: the live clock ticks every 30 s and only updates text nodes
  (`[data-live-label]`); the clock icon is static and the Lucide observer only reacts to icons that
  are actually added.
- **Animated page scenes** (`src/js/components/scenes.js`): every menu (itinerary, expenses,
  settlement, members, documents, import, settings, trips, map) gets a light CSS illustration in the
  same spirit as the Fuji countdown.
- **Map layers**: street / satellite (Esri World Imagery + place labels) / terrain, remembered in
  `fuji_map_layer`; every place has a Google Maps button and inline “open in maps” link
  (`maps/dir/?api=1&destination=lat,lng` for navigation).
- **Post-it notes on the itinerary**: `src/js/notes/index.js` + `trips/{tripId}/notes` — 6 paper
  colours, pin, edit/delete, stored in Firestore.
- **Mobile sub-menus**: `.btn-row` becomes a 2-column grid and chip rows wrap on ≤640 px screens, so
  nothing scrolls off-screen.

### v9 changes

- **One login screen**: the username + PIN card and its Members-page fields were removed; sign-in is
  Google or email/password only, followed by the invite code + admin approval flow.
- **Always show THB**: `toThbMinor()` / `formatThbLabel()` / `effectiveThbRate()` in
  `src/js/utils/currency.js` power a `≈ ฿…` line (`.thb-equiv`) everywhere an amount is shown —
  dashboard KPIs (`#kpi-total-thb`, `#kpi-balance-thb`), category totals, member board,
  estimate-vs-actual, averages, recent expenses, the expenses summary strip and every expense card.
  Blank on THB trips, hidden when the trip has no rate (rate ≤ 0).
- **User-editable expense groups** (`src/js/categories/index.js`): stored in
  `trips/{tripId}/categories/{id}` = `{th,en,icon,color,custom:true,order,…}`; the registry in
  `src/js/utils/categories.js` merges them with the built-ins for the expense form, expense filters,
  itinerary estimate select, dashboard stats and Settings, and `normalizeCategory()` resolves them by
  id, Thai or English label so imports keep working. Built-in groups can be edited but not deleted.
- **Settlement detail** (`buildSettlementStatements()` in `src/js/utils/settlement.js`): one receipt per
  member with รับ (paid, split by cash / card / transfer), หัก (their share, with who paid) and คงเหลือ,
  estimated rows badged, plus an overview table and PNG export per person and for the overview.
- **PNG export fix**: `makeCanvasColorResolver()` / `rewriteColorFunctions()` in
  `src/js/utils/colors.js` + `.export-flat` (monochrome receipt palette) — exports no longer fail with
  *“เบราว์เซอร์ยังไม่รองรับเฉดสีบางแบบ”*.
- Tests: `tests/unit/thb.test.js`, `tests/unit/categories.test.js`, `tests/unit/statement.test.js`
  (now 13 + 1 skipped) and three new smoke blocks (THB everywhere, group CRUD, receipts + exports).

### v16 changes — “one app for the whole trip”

The reference product for this round was [Wanderlog](https://wanderlog.com/) (it could not be fetched
from the build sandbox, so the comparison uses its publicly known feature set). Ground already covered
here: collaborative itinerary, day planner with reordering, place photos + map, expense splitting,
document storage, Excel import/export. What was still missing became this release:

| Wanderlog capability | What was added here |
| --- | --- |
| Packing / to-do checklists | `/trip/:id/prep` — `trips/{id}/checklists`, 6 ready-made templates (packing tropical/cold/city/camp, before-you-go, documents, safety), per-item assignee, live progress ring |
| “Places to visit” ideas + voting | `/trip/:id/ideas` — `trips/{id}/ideas`, votes, statuses, trending sort, budget estimate, **“add to plan”** sheet that writes a real itinerary item |
| Reservation / booking tracking | `/trip/:id/bookings` — `trips/{id}/reservations`, 7 booking types, confirmation code + copy button, seat, cost, check-in/out, “next booking” countdown, warnings for missing details |
| Calendar export | `.ics` (RFC 5545, with folding + escaping) for the itinerary, the bookings or everything, on the Export page and on the bookings page |
| Weather while planning | Open-Meteo forecast chips (3 h cache, never throws) on the dashboard and per itinerary day; official 気象庁 7-day card on the Weather page for Japanese destinations; Visual Crossing silent fallback |
| Route optimisation | Nearest-neighbour day reordering with a before/after km preview and a Google Maps deep link; timed stops never move |
| Trip-tools home widgets | Dashboard `#dash-tools`: prep progress, weather strip, next bookings, top-voted ideas |

Design-system notes:

- **Colour themes removed** (v16 decision, reversed again in v18). `--primary-raw #1d4ed8`, `--grad-2 #3b82f6`, `--brand-yellow-raw #ffc81e`,
  `--brand-ink-raw #17203a`; every shade is derived with `color-mix()` so light **and** dark mode stay
  readable from one palette. `data-color` and `fuji_color_theme` are actively cleared on boot, and the
  Appearance sheet now only offers Light / Dark / Auto (`.mode-option`).
- Yellow is an **accent duo** partner: it never carries white body text (`--on-accent #2b2100`), and
  readable yellow-family text uses `--brand-yellow-ink`.
- Legacy colour debt was re-mapped as well: member colour defaults, the category colour picker, day
  hues, map fallbacks, confetti and the image-cropper guides all use the brand family now.
- Firestore rules for the three new collections follow the existing model: every member can read and
  create/update; only an admin (or the author) can delete.

### v19 changes — the five planner requests + “Vivid & Clear”

ของที่เจ้าของแจ้งมา 5 ข้อ (ครบทุกข้อ):

1. **ลากสลับตำแหน่งได้เฉพาะโหมดแก้ไข** — the plan only creates drag handles while edit mode is on and destroys
   every instance on repaint / route change (`destroySortables()` inside `loadItems()`), so a read-only plan can
   never be reordered. In “ดูทั้งหมด” every day is its own drag list (`data-day-group` + `reorderItinerary(tripId, day, …)`),
   so a drag can no longer move a place to another date.
2. **แดชบอร์ดมีส่วนของทีม** — a new `#team-board` card shows each sub-group's **ค่าใช้จ่ายต่อคน** and **รวมทีม**,
   the ▲/▼ delta against the trip average, and how many plan places that team goes to.
3. **ค่าใช้จ่าย: “เฉลี่ยต่อกลุ่ม → แต่ละกลุ่มเฉลี่ยต่อคน”** — the KPI tile headlines the **per-group** average with the
   per-person figure underneath, and `#exp-group-avg` prints one card per team (own total, own per-person number,
   how many places it visits) plus “ทั้งทริป” as the comparison base. **การ์ดสรุป 5 ใบอยู่ในแถวเดียวทุกขนาดจอ**
   (`.kpi-strip` is a 5-column grid with a compact mobile block — it never wraps to a second row).
4. **หน้าแผนการเดินทาง**:
   - **“รายละเอียดสถานที่” ถูกถอดออก** — the map-popup / card-menu Web+Wikipedia look-up is gone from the UI
     (`src/js/utils/placeDetails.js` stays on disk, dormant, for anyone who wants it back behind an option).
   - **เลือกกลุ่ม/ทีมที่ไปในแต่ละสถานที่** — the place form has a team picker (`#it-group-tiles`, “ทุกทีม” = the
     default for a place nobody has classified yet), the plan cards show the chips, and the dashboard /
     expenses analysis counts the places per team (`placesForGroup()` in `src/js/utils/groups.js`, unit-tested).
   - **หมวดหมู่ระบุที่เดียว** — the second “expense group” picker + its lock button are gone: one category in the
     place form drives both the place and the expense group it bills into (`#it-category-group` shows the derived
     group live).
   - **ค่าใช้จ่ายที่ผูกอยู่แก้ในเมนูเดียวกัน** — the plan card's “แก้ไข/ผูกค่าใช้จ่าย” opens an in-page bottom sheet
     that renders the **same expense form the ค่าใช้จ่าย page uses** (same four sections, same split/payer/receipt
     widgets), writes to the same expense document, and syncs the place's estimate + `expenseId` back
     (`syncPlanEstimateFromExpense()`); the linked expense can still be opened as a full page from the sheet.
     Editing an amount no longer collides with a stale hand-made split: a prefilled split is re-fitted
     proportionally until the user touches a row.
5. **ดึงทีมไปวิเคราะห์ต่อ** — the per-place team pick feeds the team board (places per team) and the per-group
   average strip; the per-group *money* stays allocation-based (every baht counted exactly once, straight from the
   expense `allocations`).

Palette (v18 “Bright”, pushed to fully saturated status colours):

- `src/css/tokens.css`: success `#00a86b`, warning `#ef7d00`, danger `#ef2b3d`, info `#0d8ce0`, a brand-tinted
  canvas `#eaf2ff` so white cards separate, and deeper ink (`--text #182437`, `--text-strong #0b1626`);
  `src/css/refresh.css` makes selected chips/tabs and status badges saturated instead of tinted.

Fixes found while shipping the above:

- **หน้าค่าใช้จ่ายอ่าน “ทีม” ผิดตำแหน่ง** — the `Promise.all` feeding `renderExpenses()` listed expenses before
  groups while the destructuring read position 4 as “groups”, so the per-team strip received expense documents
  (8 empty cards) and the KPI never saw a team. The order now matches the destructuring.
- **ลบทริปไม่ลบทีม** — `TRIP_SUBCOLLECTIONS` (`src/js/trips/index.js`) was missing `memberGroups`, leaving orphan
  team documents behind after a trip delete.
- **แก้ยอดค่าใช้จ่ายที่ผูกกับแผนแล้วบันทึกไม่ได้** (“ยอดแบ่งไม่ตรง”) — a prefilled split that is really equal is
  now recognised as an equal split, and until the user types, the entered shares are re-fitted proportionally when
  the total changes.

### v18 changes — renamed app, themes back, swipeable receipts

Naming / shell:

- **“Fuji Planner” → “Trip Manager by TonSkywalker”** (`src/js/utils/buildInfo.js` is the single source:
  `APP_NAME`, `APP_AUTHOR`, `APP_NAME_BY`, `APP_TITLE`). The header wordmark keeps `by TonSkywalker` small,
  the sign-in page, ICS calendar name, PNG receipt footer, diagnostics report and `<title>` all use it, and the
  browser tab gets a themed icon: `public/favicon.svg` (+ generated `favicon-32/192/512.png`,
  `apple-touch-icon.png`, `tools/make-favicon.mjs` regenerates them without ImageMagick).
- **Always-visible footer** (`#app-footer` in `index.html`): version, last-updated date, the live palette name
  and the copyright line. `paintAppFooter()` fills it from `buildInfo.js` after boot, on language change and on
  every palette change — so the numbers can never drift from the code.
- Menu tidied: the desktop nav, the mobile “เพิ่มเติม” page and the itinerary header no longer offer
  ชวนไปที่นี่ / การจอง / เตรียมตัว / ปฏิทินทริป (the pages and routes still exist and are reachable from
  where they are used). **Settings is reachable in exactly one way: tapping the profile avatar.**

Colour themes (the v17 “no themes” decision is reversed — the muted single palette read as dull):

- `src/js/utils/themes.js` — 13 presets (Sky light, LINE, Facebook, Instagram, WhatsApp, Kakao, Zapier orange,
  sakura, matcha, ocean, sunset, lavender, mono) + a `custom` theme with its own primary/accent/ink colours and a
  **vividness slider**; stored per device under `fuji_color_theme`. Themes emit **raw hex values**
  (`--primary-raw`, `--grad-1/2`, `--brand-*-raw`, `--page-bg`) instead of driving `color-mix()` percentages from
  custom properties, because Safari does not invalidate those declarations.
- The picker lives in Settings → Appearance (swatch grid + preview + reset) and in the avatar sheet; the map
  tiles, day hues, member avatars, category swatches and confetti all follow it via `src/js/utils/brand.js`.

เคลียร์บิล:

- **Per-person receipts are a Tinder-style deck** now: one card per person (headline balance, THB equivalent,
  who paid what, top items, flag count). Drag or use ← → to switch people, **tap a card for that person’s full
  receipt** in a sheet, and the person strip above the deck jumps straight to anybody. The long list is still one
  tap away (“แบบรายการยาว”), printing/export still render every receipt (`ensureExportTarget()` covers big groups).
  The pure deck maths is in `src/js/utils/deck.js` and unit-tested.

Itinerary:

- Tapping a place card always moves the map to that pin (and dims the others); a place **without** coordinates
  now frames that day instead of doing nothing (`focusItineraryItem()` + `setItemFocus()` in `src/js/maps/index.js`).
- **Travel legs** between consecutive places show the drive from the previous item’s `travelToNextMinutes`,
  the haversine distance, the expected arrival and a warning when the next start time does not fit.
- **One merged category list** for place categories and expense groups (`categoryChoices()` in
  `src/js/utils/categories.js`): picking a place category decides which expense group its estimate bills into.
  (v19 removed the second picker + lock button completely — one category, one place.)
- Optional **“รายละเอียดสถานที่เพิ่มเติม”** on cards, in the item menu and inside map popups: key-less
  OpenStreetMap (Overpass) + Wikipedia REST lookup (`src/js/utils/placeDetails.js`) for opening hours, phone,
  website, address, a short blurb and the maps links. Cached per session, 6.5 s timeout, silently skipped offline.
  — **removed from the UI in v19** (the module stays on disk, dormant).

Dashboard + misc:

- An animated **Mt-Fuji buddy** (`src/js/components/mascot.js`) lives next to the countdown: fluffy, blinking,
  bobbing, with six moods read from the trip (over budget → worried, unsettled bills → wallet-watch, trip about
  to start → cheering, late night → sleepy) and a wiggle + encouragement when tapped.
  — **removed in v35** (calm pass): the countdown card is static and the mood faces are gone too.
- ค่าใช้จ่าย: the flat “เรียงรายการ” list now also shows the trip total, like the “แยกตามวัน” view does.
- **ไอเดียสถานที่ saving was denied by the rules** (“Missing or insufficient permissions”): `ideas`,
  `checklists` and `reservations` no longer require `isTripMember()` for writes (same contract as
  notes/documents/cards, delete stays author-or-admin), `createdBy` is always resolved from the live auth session,
  and a denied write opens the rules-help sheet instead of a bare toast.

### v17 changes — “Sky light” repaint + the last Wanderlog gaps

Design system (mobile **and** desktop share it):

- **No colour themes at all** (reversed in v18 — see above). `src/css/tokens.css` was the single palette: sky blue `#2f6fe4` →
  `#64a1da`, amber `#f0ae52`, sage mist `#abc1bf`, steel `#639cb5`, slate ink `#374656` on airy
  `#f5f8fc` surfaces; dark mode is ink `#0d0f14`. `initTheme()` keeps clearing `data-color` and
  `fuji_color_theme`, and the Appearance sheet only offers Light / Dark / Auto.
- **`src/css/refresh.css`** — a new layer loaded after `components.css` that restyles the shell
  (header, nav, FAB, cards, sheets, toasts) and defines the new page components.
- **`src/js/utils/brand.js`** is the only place brand colour exists in JS; every module imports from it
  (member colours, category swatches, day hues, confetti, canvas/export fallbacks).
- `docs/preview/index.html` is the public before/after page with v17 screenshots.

Feature parity with the Wanderlog list (2026 review):

| Wanderlog capability | v17 implementation |
| --- | --- |
| Inspiration guides you can add from in one tap | `#/trip/:id/explore` — `utils/explore.js` ships a curated library (13 cities / 81 places) with category filters, free-text search, “near your plan” recommendations and one-tap **add to plan / save as idea** |
| Month calendar of the whole trip | `#/trip/:id/calendar` — `utils/calendarView.js` builds a 6×7 grid, highlights trip days + today, shows per-day pills, day detail, print/PDF (`?print=1`) and “add a stop on this day” |
| Invite & share | `openShareSheet()` — invite link + readable code (`ABC-123`), LINE/WhatsApp/Telegram, copy trip summary, copy day-by-day plan, native share, print |
| Import reservations from e-mail | `openBookingImport()` on the Bookings page — `utils/bookingImport.js` parses Thai/English confirmations (dates incl. Buddhist years, times, flight numbers, PNR, airports, price) and shows a confidence score before saving a real reservation |
| Offline access | `#offline-strip-wrap` strip with online/offline + Firestore-cache state and a retry button (Firestore persistence stays on) |
| Unlimited attachments | documents + receipt uploads already existed |

Housekeeping:

- Desktop nav now carries 13 entries (adds **ชวนไปที่นี่** and **ปฏิทิน**); the Settings “About” card
  shows the version, palette and **last-updated date**.
- Tests: `tests/node-runner.mjs` runs **118 checks** (including unassigned-estimate payer validation) and
  `tests/smoke/run.mjs` exercises the live UI flows, including dashboard layout sync, default basemaps,
  compact expenses, payer-TBD estimates, and the existing guide/calendar/share/import features.

## Tests

```
# Pure logic suites (no browser, no network):
npm test                            # same as node tests/node-runner.mjs
npm --prefix functions test         # PBKDF2/bcrypt member-PIN verification

# Firestore Rules (real emulator; requires Java + Firebase CLI):
npx firebase-tools@13 emulators:exec --project demo-trip-manager-rules --only firestore "npm run test:rules"

# Covers settlement, split, currency, THB, groups, statements, countdown,
                                    # scheduling, Excel, colors, invite codes, diagnostics,
                                    # + v16: prep checklists, ideas, reservations, weather, route, .ics
                                    # + v17: explore guides, booking import, calendar grid, share, build info
                                    # (tests/cdn-loader.mjs maps the CDN dayjs/xlsx imports to node_modules)

# Browser suites:
open tests/runner.html              # same suites + scheduling (needs CDN access)

# Full app smoke test: real DOM (jsdom), stubbed Firebase, every route + CRUD flow
npm install --no-save jsdom dayjs xlsx
node tests/smoke/run.mjs

# Real Chromium checks (PNG export + phone layout)
npm install --no-save puppeteer-core @sparticuz/chromium tailwindcss@3 html2canvas jspdf dayjs
node tests/browser/export-check.mjs     # export pipeline renders the real PNGs
node tests/browser/mobile-check.mjs     # iPhone 16 Pro Max / 16 Pro / 16 / 14 Pro Max / SE + desktop
MOBILE_MODE=dark node tests/browser/mobile-check.mjs   # same screens in dark mode (own screenshot folder)
```

The Chromium runs need the browser's shared libraries; when `@sparticuz/chromium` is used on a
minimal image, unpack `node_modules/@sparticuz/chromium/bin/al2023.tar.br` and export
`LD_LIBRARY_PATH=/tmp/al2023/lib` (the script passes the same path to the browser process).

`tests/browser/mobile-check.mjs` renders every route (and a few overlays) at phone sizes and
fails when a screen is wider than the phone — on mobile that makes the browser zoom the whole
page out, which is what "หน้าจอแสดงผลไม่สมบูรณ์" looks like — **when any element sticks out of the
viewport** (the “ตกขอบด้านขวา” report), when a toolbar grows into several rows, or when a long
name/email spills out of its card. It also walks the expense form top → middle → bottom to prove
the sticky save bar stays on screen (page **and** popup). Screenshots land in
`tests/browser/out/mobile/` so the result can be eyeballed.

`tools/preview/ux-shots.mjs` regenerates the pictures used by `docs/preview/index.html`
(v22 before/after + the v23 comfortable-vs-compact pair). It renders the real app at iPhone 16 Pro
size; the “before” shot is the same page with the phone-layout fix disabled through injected CSS:
`node tools/preview/ux-shots.mjs`.

`tests/smoke/` copies `src/js` into `tests/smoke/.build/` and rewrites only the CDN import
specifiers (Firebase → in-memory stub, dayjs/xlsx → npm packages, Leaflet/Sortable → stubs),
so the real application code runs end-to-end: dashboard, countdown, map refresh, estimate →
expense sync, member/document/expense CRUD, Excel round-trip, permissions, trip deletion and the
v16 blocks (prep checklists, ideas + add-to-plan, bookings + `.ics`, shared dashboard ordering, and
route optimisation writing a new order through `reorderItinerary`), plus estimate payer-pending and
compact-expenses flows.

## Performance

- Lazy load Leaflet, html2canvas, jsPDF, SheetJS via dynamic import
- Image compression client-side before upload
- Pagination for expenses
- Unsubscribe listeners on route change
- Debounce search, throttle map

## Seed Data

See `public/templates/` and create sample trip via UI or use Firestore import.

## License

MIT
