// Integration tests against the smoke Firestore stub (not a security-rules emulator).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { outDir } from './smoke/build.mjs';

const dom = new JSDOM('', { url: 'https://example.test/' });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.localStorage = dom.window.localStorage;
globalThis.CustomEvent = dom.window.CustomEvent;

const fsdb = await import('./smoke/stubs/firebase-firestore.mjs');
const authStub = await import('./smoke/stubs/firebase-auth.mjs');
const trips = await import(pathToFileURL(path.join(outDir, 'trips/index.js')).href);
const joins = await import(pathToFileURL(path.join(outDir, 'members/join.js')).href);
const members = await import(pathToFileURL(path.join(outDir, 'members/index.js')).href);
const access = await import(pathToFileURL(path.join(outDir, 'members/access.js')).href);
const repair = await import(pathToFileURL(path.join(outDir, 'members/repair.js')).href);

async function waitFor(predicate, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for background repair');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

beforeEach(() => {
  fsdb.__reset();
  authStub.__emitAuth(null);
  localStorage.clear();
  trips.clearTripsCache();
  members.invalidateMembers('t');
});

test('a Google/email member can be removed without the PIN callable or changes to expenses', async () => {
  fsdb.__seed('trips/t', { createdBy: 'admin', memberUids: ['admin'] });
  await joins.addMemberFromProfile('t', { uid: 'account-uid', email: 'member@example.test' });
  assert.equal(fsdb.__dump('trips/t/members/account-uid').loginReady, true);
  fsdb.__seed('trips/t/expenses/bill', { payerId: 'account-uid', amountMinor: 12000 });
  const bill = fsdb.__dump('trips/t/expenses/bill');
  const previousCommits = fsdb.__batchStats().commits.length;

  await members.deleteMember('t', 'account-uid');

  assert.equal(fsdb.__dump('trips/t/members/account-uid'), undefined);
  assert.deepEqual(fsdb.__dump('trips/t').memberUids, ['admin']);
  assert.deepEqual(fsdb.__batchStats().commits.slice(previousCommits), [2]);
  assert.deepEqual(fsdb.__dump('trips/t/expenses/bill'), bill);
});

test('removing a linked member clears every access uid, even if the member list is stale', async () => {
  fsdb.__seed('trips/t', { createdBy: 'admin', memberUids: ['admin', 'local-id', 'old-uid', 'account-uid'] });
  fsdb.__seed('trips/t/members/local-id', { authType: 'local', uid: 'local-id', loginReady: false });
  await members.listMembers('t');
  fsdb.__seed('trips/t/members/local-id', { authType: 'local', uid: 'old-uid', authUid: 'account-uid' });

  await members.deleteMember('t', 'local-id');

  assert.equal(fsdb.__dump('trips/t/members/local-id'), undefined);
  assert.deepEqual(fsdb.__dump('trips/t').memberUids, ['admin']);
});

test('a PIN or legacy login is not removed if server credential cleanup fails', async () => {
  const memberUids = ['admin', 'pin-member', 'legacy-member'];
  fsdb.__seed('trips/t', { createdBy: 'admin', memberUids });
  fsdb.__seed('trips/t/members/pin-member', { authType: 'pin', loginReady: true });
  fsdb.__seed('trips/t/members/legacy-member', { username: 'legacy-name' });

  for (const memberId of ['pin-member', 'legacy-member']) {
    await assert.rejects(members.deleteMember('t', memberId), (err) =>
      err.code === 'member-pin-cleanup-failed' && err.cause?.code === 'functions/internal');
    assert.ok(fsdb.__dump(`trips/t/members/${memberId}`));
  }
  assert.deepEqual(fsdb.__dump('trips/t').memberUids, memberUids);
  assert.deepEqual(fsdb.__batchStats().commits, []);
});

test('reconnect restores only the approved account listing and preserves the member settings', async () => {
  const trip = { createdBy: 'admin', memberUids: ['admin', 'other'] };
  const member = { uid: 'account', authType: 'account', status: 'active', role: 'member', permissions: {
    canEditItinerary: true, canEditExpense: false, canManageMembers: true
  } };
  fsdb.__seed('trips/t', trip);
  fsdb.__seed('trips/t/members/account', member);
  const before = await access.inspectMemberAccess('t', 'account');
  assert.equal(before.state, 'unlisted');
  assert.equal(before.permissions.canEditItinerary, true);
  assert.equal(before.permissions.canEditExpense, false);
  assert.equal(before.permissions.canManageMembers, true);
  assert.equal(await access.reconnectMemberAccess('t', 'account'), 'restored');
  assert.equal(await access.reconnectMemberAccess('t', 'account'), 'linked');
  assert.equal((await access.inspectMemberAccess('t', 'account')).state, 'linked');
  assert.deepEqual(fsdb.__dump('trips/t').memberUids, ['admin', 'other', 'account']);
  assert.deepEqual(fsdb.__dump('trips/t/members/account'), member);
});

test('reconnect does not restore disabled, deleted, local or mismatched memberships', async () => {
  fsdb.__seed('trips/t', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed('trips/t/members/closed', { uid: 'closed', authType: 'account', status: 'disabled' });
  fsdb.__seed('trips/t/members/local', { uid: 'local', authType: 'local' });
  fsdb.__seed('trips/t/members/alias', { uid: 'alias', authUid: 'other', role: 'viewer' });
  assert.equal(await access.reconnectMemberAccess('t', 'closed'), 'closed');
  assert.equal(await access.reconnectMemberAccess('t', 'deleted'), 'missing');
  assert.equal(await access.reconnectMemberAccess('t', 'local'), 'not-account');
  assert.equal(await access.reconnectMemberAccess('t', 'alias'), 'mismatch');
  await trips.reconcileTripMemberUids('t', [{ id: 'closed', uid: 'closed', status: 'disabled' }]);
  assert.deepEqual(fsdb.__dump('trips/t').memberUids, ['admin']);
});

test('the member-side test uses the current Auth account and reports denied reads separately', async () => {
  fsdb.__seed('trips/t', { createdBy: 'admin', memberUids: ['admin', 'viewer'] });
  fsdb.__seed('trips/t/members/viewer', { uid: 'viewer', role: 'viewer', permissions: { canEditExpense: true } });
  await assert.rejects(access.testMyMemberAccess('t'), /Sign in required/);
  authStub.__emitAuth({ uid: 'viewer' });
  fsdb.__deny('trips/t/joinRequests');
  const actual = await access.testMyMemberAccess('t');
  assert.deepEqual([actual.trip, actual.itinerary, actual.expenses, actual.requests], ['ok', 'ok', 'ok', 'denied']);
  assert.equal(actual.listed, true);
  assert.equal(actual.permissions.canEditExpense, false);
  assert.equal(actual.permissions.canEditItinerary, false);
  assert.equal(actual.permissions.canManageMembers, false);
  assert.deepEqual(fsdb.__dump('trips/t').memberUids, ['admin', 'viewer']);
});

test('admin repair re-reads the trip and member, even when the displayed list is stale', async () => {
  fsdb.__seed('trips/t', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed('trips/t/members/current', { uid: 'current', status: 'active' });
  fsdb.__seed('trips/t/members/disabled', { uid: 'disabled', status: 'inactive' });
  // The caller's stale list claims these members are active. One was deleted,
  // one was disabled, and the trip argument falsely claims current is listed.
  const stale = ['current', 'disabled', 'deleted'].map(id => ({ id, uid: id, status: 'active' }));
  const repaired = await trips.reconcileTripMemberUids('t', stale, ['admin', 'current']);
  assert.deepEqual(repaired, ['current']);
  assert.deepEqual(fsdb.__dump('trips/t').memberUids, ['admin', 'current']);
});

test('member discovery finds an existing active member and skips inactive members', async () => {
  fsdb.__seed('trips/active', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed('trips/active/members/member', { uid: 'member', status: 'active' });
  fsdb.__seed('trips/inactive', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed('trips/inactive/members/member', { uid: 'member', status: 'inactive' });
  const found = await trips.listTrips('member');
  assert.deepEqual(found.map(t => t.id), ['active']);
  await waitFor(() => fsdb.__dump('trips/active').memberUids.includes('member'));
  assert.ok(!fsdb.__dump('trips/inactive').memberUids.includes('member'));
});

test('a slow best-effort membership repair does not block the trip list', async () => {
  const tripId = 'background-repair';
  fsdb.__seed(`trips/${tripId}`, { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed(`trips/${tripId}/members/member`, { uid: 'member', status: 'active' });
  fsdb.__setWriteLatency(200);

  const startedAt = Date.now();
  let found, elapsedMs;
  try {
    found = await trips.listTrips('member', false, { fresh: true });
    elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs < 150, `the trip list should return before the 200 ms repair write (took ${elapsedMs} ms)`);
    assert.ok(found.some(trip => trip.id === tripId));
    await waitFor(() => fsdb.__dump(`trips/${tripId}`).memberUids.includes('member'));
  } finally {
    fsdb.__setWriteLatency(0);
  }
});

test('cold trip-list sources overlap instead of serializing Firestore round trips', async () => {
  const tripId = 'cold-list-performance';
  const uid = 'cold-list-member';
  fsdb.__seed(`trips/${tripId}`, { name: 'Trip', createdBy: uid, memberUids: [uid] });
  fsdb.__seed(`trips/${tripId}/members/${uid}`, { uid, status: 'active' });
  fsdb.__setReadLatency(50);
  fsdb.__resetReadStats();

  const startedAt = Date.now();
  let found, elapsedMs, reads;
  try {
    found = await trips.listTrips(uid, false, { fresh: true });
    elapsedMs = Date.now() - startedAt;
    reads = fsdb.__readStats();
  } finally {
    fsdb.__setReadLatency(0);
  }
  assert.deepEqual(found.map(t => t.id), [tripId]);
  assert.equal(reads.total, 5, 'the two trip queries, two member discovery queries, and join mirror each read once');
  assert.ok(reads.maxConcurrent >= 5, `all independent lookups should overlap (observed ${reads.maxConcurrent})`);
  assert.ok(elapsedMs < 200, `five 50 ms simulated reads should finish within four serial round trips (took ${elapsedMs} ms)`);
});

test('a failed discovery is not silently presented as an empty membership', async () => {
  fsdb.__deny('members');
  await assert.rejects(trips.listTrips('member'), { code: 'trip-list-incomplete' });
});

test('a partial list remains visible, is flagged, and is not cached as complete', async () => {
  fsdb.__seed('trips/own', { createdBy: 'member', memberUids: ['member'] });
  fsdb.__deny('members');
  const found = await trips.listTrips('member');
  assert.deepEqual(found.map(t => t.id), ['own']);
  assert.equal(found.incomplete, true);
  assert.equal(localStorage.getItem('fuji_trips_cache'), null);
});

test('a failed uid query does not prevent finding a linked account via authUid', async () => {
  fsdb.__seed('trips/linked', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed('trips/linked/members/local', { uid: 'local', authUid: 'member', status: 'active' });
  fsdb.__denyQueryField('members', 'uid');
  const found = await trips.listTrips('member');
  assert.deepEqual(found.map(t => t.id), ['linked']);
  assert.equal(found.incomplete, true);
});

test('a failed membership query is not masked by a successful empty creator query', async () => {
  fsdb.__denyQueryField('trips', 'memberUids');
  fsdb.__deny('members');
  await assert.rejects(trips.listTrips('member'), { code: 'trip-list-incomplete' });
});

/* ------------------------------------------------------------------ *
 * One-tap repair: member-side mirror sync + admin-side status sweep.
 * ------------------------------------------------------------------ */

test('member sync republishes a mirror-only pending request into the admin queue', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed('users/g1/joinRequests/t1', {
    uid: 'g1', tripId: 't1', displayName: 'น้องใหม่', email: 'g1@example.com', status: 'pending'
  });
  const report = await joins.syncMyJoinRequests('g1');
  assert.deepEqual(report.created, ['t1']);
  assert.equal(fsdb.__dump('trips/t1/joinRequests/g1')?.status, 'pending', 'admin can now see the request');
  assert.equal(fsdb.__dump('trips/t1/joinRequests/g1')?.repairedFromMirror, true, 'the repair is traceable');
  assert.ok(fsdb.__dump('users/g1/joinRequests/t1'), 'the member keeps the pending badge');
});

test('member sync preserves an approved lookup pointer without re-creating a request', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin', 'g1'] });
  fsdb.__seed('users/g1/joinRequests/t1', { uid: 'g1', tripId: 't1', status: 'pending' });
  const report = await joins.syncMyJoinRequests('g1');
  assert.equal(report.statuses.get('t1'), 'approved');
  assert.equal(fsdb.__dump('users/g1/joinRequests/t1').status, 'approved', 'no more “รออนุมัติ” badge');
  assert.equal(fsdb.__dump('trips/t1/joinRequests/g1'), undefined, 'no ghost request in the admin queue');
});

test('member sync records approval and rejection without assuming the trip is readable', async () => {
  fsdb.__seed('trips/t1/joinRequests/g1', { uid: 'g1', status: 'approved' });
  fsdb.__seed('trips/t2/joinRequests/g1', { uid: 'g1', status: 'rejected' });
  fsdb.__seed('users/g1/joinRequests/t1', { uid: 'g1', tripId: 't1', status: 'pending' });
  fsdb.__seed('users/g1/joinRequests/t2', { uid: 'g1', tripId: 't2', status: 'pending' });
  const report = await joins.syncMyJoinRequests('g1');
  assert.deepEqual(report.updated, ['t1', 't2']);
  assert.equal(report.statuses.get('t1'), 'approved');
  assert.equal(await joins.getJoinedTrip('t1', 'g1'), null);
  assert.equal(fsdb.__dump('users/g1/joinRequests/t2')?.status, 'rejected');
});

test('a denied trip-side read is reported, never guessed at or silently discarded', async () => {
  fsdb.__seed('users/g1/joinRequests/t1', { uid: 'g1', tripId: 't1', status: 'pending' });
  fsdb.__deny('trips/t1/joinRequests');
  const report = await joins.syncMyJoinRequests('g1');
  assert.equal(report.created.length, 0, 'no blind write');
  assert.equal(report.denied.length, 1);
  assert.equal(report.statuses.get('t1'), 'unverified');
  assert.equal(fsdb.__dump('trips/t1/joinRequests/g1'), undefined);
  assert.ok(fsdb.__dump('users/g1/joinRequests/t1'), 'the member’s request is kept');
});

test('approval addresses the actual requester and keeps the decision readable even if the private mirror is unwritable by admins', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed('trips/t1/joinRequests/g1', { uid: 'stale-payload-uid', status: 'pending' });
  fsdb.__seed('users/g1/joinRequests/t1', { status: 'pending' });
  fsdb.__deny('users/g1/joinRequests');
  await joins.approveJoinRequest('t1', (await joins.listJoinRequests('t1'))[0]);
  assert.equal(fsdb.__dump('trips/t1/members/g1').uid, 'g1');
  assert.equal(fsdb.__dump('trips/t1/members/stale-payload-uid'), undefined);
  assert.deepEqual(fsdb.__dump('trips/t1').memberUids, ['admin', 'g1']);
  assert.equal(fsdb.__dump('trips/t1/joinRequests/g1').status, 'approved');
  fsdb.__allowAll();
  await assert.rejects(joins.cancelJoinRequest('t1', 'g1'), /อนุมัติแล้ว/);
  await assert.rejects(joins.rejectJoinRequest('t1', { id: 'g1' }), /กรุณารีเฟรชคำขอ/);
  assert.equal((await joins.syncMyJoinRequests('g1')).statuses.get('t1'), 'approved');
});

test('a stale approve action does not grant access after the request was removed', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin'] });
  await assert.rejects(joins.approveJoinRequest('t1', { id: 'g1' }), /กรุณารีเฟรชคำขอ/);
  assert.equal(fsdb.__dump('trips/t1/members/g1'), undefined);
  assert.deepEqual(fsdb.__dump('trips/t1').memberUids, ['admin']);
});

test('a legacy approved trip opens via its request pointer when both list lookups fail', async () => {
  fsdb.__seed('users/g1/joinRequests/t1', { uid: 'g1', tripId: 't1', status: 'pending' });
  fsdb.__seed('users/g1/joinRequests/other', { uid: 'g1', status: 'pending' });
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed('trips/t1/members/g1', { uid: 'g1', role: 'member', status: 'active' });
  fsdb.__seed('trips/other', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__denyQueryField('trips', 'memberUids');
  fsdb.__deny('members');
  for (let i = 0; i < 2; i++) {
    const found = await trips.listTrips('g1', false, { fresh: true });
    assert.deepEqual(found.map(trip => trip.id), ['t1']);
    assert.equal(found.incomplete, true);
    await joins.syncMyJoinRequests('g1');
  }
  assert.equal(fsdb.__dump('trips/t1/joinRequests/g1'), undefined, 'no new request for an approved member');
  assert.equal(fsdb.__dump('users/g1/joinRequests/t1').status, 'approved');
});

test('admin sweep fixes pending members, drifted uids and stale requests together', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin', 'inactive'] });
  fsdb.__seed('trips/t1/members/g1', { uid: 'g1', displayName: 'น้องใหม่', role: 'member', status: 'pending' });
  fsdb.__seed('trips/t1/members/inactive', { uid: 'inactive', role: 'member', status: 'inactive' });
  fsdb.__seed('trips/t1/joinRequests/g1', { uid: 'g1', status: 'pending' });
  fsdb.__seed('trips/t1/joinRequests/new', { uid: 'new', status: 'waiting_review' });
  const report = await repair.repairTripMembership('t1');
  assert.deepEqual(report.added, ['g1'], 'the member can list the trip again');
  assert.deepEqual(report.pruned, ['inactive'], 'inactive uid removed');
  assert.deepEqual(report.activated, ['g1'], 'pending member status normalised');
  assert.deepEqual(report.resolvedRequests, ['g1'], 'already-a-member request tombstoned');
  assert.deepEqual(report.normalizedRequests, ['new'], 'unknown status becomes actionable');
  const listed = fsdb.__dump('trips/t1').memberUids;
  assert.ok(listed.includes('g1') && !listed.includes('inactive'), 'memberUids matches the member documents');
  assert.equal(fsdb.__dump('trips/t1/members/g1').status, 'active');
  assert.equal(fsdb.__dump('trips/t1/joinRequests/g1').status, 'approved');
  assert.equal(fsdb.__dump('trips/t1/joinRequests/new').status, 'pending');
});

test('admin sweep is idempotent — a second pass changes nothing', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin', 'g1', 'legacy'] });
  fsdb.__seed('trips/t1/members/g1', { uid: 'g1', role: 'member', status: 'active' });
  fsdb.__seed('trips/t1/joinRequests/g1', { uid: 'g1', status: 'approved' });
  fsdb.__seed('trips/t1/joinRequests/new', { uid: 'new', status: 'pending' });
  const report = await repair.repairTripMembership('t1');
  assert.deepEqual(report.added, []);
  assert.deepEqual(report.pruned, [], 'an unmatched legacy uid is left alone');
  assert.deepEqual(report.activated, []);
  assert.deepEqual(report.resolvedRequests, []);
  assert.deepEqual(report.normalizedRequests, []);
});

test('an unreadable request queue does not block the membership half of the sweep', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed('trips/t1/members/g1', { uid: 'g1', role: 'member', status: 'pending' });
  fsdb.__deny('trips/t1/joinRequests');
  const report = await repair.repairTripMembership('t1');
  assert.equal(report.requestsUnavailable, true);
  assert.deepEqual(report.added, ['g1']);
  assert.deepEqual(report.activated, ['g1']);
  assert.equal(report.warnings.some(w => w.step === 'joinRequests'), true, 'the UI gets a clear warning');
});

/* ------------------------------------------------------------------ *
 * A newly approved member must get in even when the listing drifted and the
 * collection-group index is not deployed yet (the reported incident).
 * ------------------------------------------------------------------ */

test('approval always lands the uid in memberUids — never skipped because a cached trip looked right', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed('trips/t1/members/g1', { uid: 'g1', role: 'member', status: 'active' });
  fsdb.__seed('trips/t1/joinRequests/g1', { uid: 'g1', displayName: 'น้องใหม่', status: 'pending' });
  // The device's cache claims g1 is already listed; the server copy does not.
  // Deciding from that snapshot is how an approval created the member document
  // but left the trip listing empty (admin sees them, they see no trip).
  fsdb.__staleGet('trips/t1', { createdBy: 'admin', memberUids: ['admin', 'g1'] });
  const result = await joins.approveJoinRequest('t1', { uid: 'g1', displayName: 'น้องใหม่' });
  assert.equal(result.listed, true, 'the approval reports the listing as verified');
  assert.deepEqual(fsdb.__dump('trips/t1').memberUids, ['admin', 'g1'], 'server array repaired');
  assert.deepEqual(fsdb.__dump('trips/t1/members/g1').status, 'active');
});

test('granting membership twice does not duplicate the memberUids entry', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin', 'g1'] });
  fsdb.__seed('trips/t1/joinRequests/g1', { uid: 'g1', status: 'pending' });
  await joins.approveJoinRequest('t1', { uid: 'g1' });
  await joins.addMemberFromProfile('t1', { uid: 'g1' });
  assert.deepEqual(fsdb.__dump('trips/t1').memberUids, ['admin', 'g1']);
});

test('an approved member gets in through their join mirror when the list query and discovery both fail', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed('trips/t1/members/g1', { uid: 'g1', status: 'active' });
  fsdb.__seed('users/g1/joinRequests/t1', { uid: 'g1', tripId: 't1', status: 'approved' });
  // Exactly the production combination: the memberUids entry is missing (so the
  // indexed query finds nothing) and the collection-group index is not deployed
  // (so member-document discovery fails too).
  fsdb.__denyQueryField('trips', 'memberUids');
  fsdb.__deny('members');
  const found = await trips.listTrips('g1');
  assert.deepEqual(found.map(t => t.id), ['t1'], 'the trip named by the member’s own request is readable by id');
  assert.ok(fsdb.__dump('trips/t1').memberUids.includes('g1'), 'the listing is repaired on the way');
  assert.equal(found.incomplete, true, 'the page can still say it was a partial check');
});

test('a trip remembered on the device is re-checked even after the mirror is gone', async () => {
  fsdb.__seed('trips/t9', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed('trips/t9/members/g9', { uid: 'g9', status: 'active' });
  joins.rememberJoinTarget('g9', 't9');
  fsdb.__denyQueryField('trips', 'memberUids');
  fsdb.__deny('members');
  const found = await trips.listTrips('g9');
  assert.deepEqual(found.map(t => t.id), ['t9']);
  assert.ok(fsdb.__dump('trips/t9').memberUids.includes('g9'));
});

test('a request the admin has not approved yet stays pending — no trip and no scary error', async () => {
  fsdb.__seed('trips/t2', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed('users/g2/joinRequests/t2', { uid: 'g2', tripId: 't2', status: 'pending' });
  // Not a member: the rules keep the trip document closed.
  fsdb.__deny('trips/t2');
  const found = await trips.listTrips('g2');
  assert.deepEqual(found, [], 'no trip invented for a pending request');
});

test('a failed lookup reports which source failed instead of one generic sentence', async () => {
  fsdb.__denyQueryField('trips', 'memberUids');
  fsdb.__deny('members');
  const error = await trips.listTrips('member').then(() => null, e => e);
  assert.equal(error.code, 'trip-list-incomplete');
  assert.ok(Array.isArray(error.details) && error.details.length >= 2, 'per-source details for the notice');
  assert.ok(error.details.some(d => d.code === 'failed-precondition'), 'the missing index is named');
  assert.ok(error.details.some(d => d.source === 'trips.memberUids'), 'the denied trips query is named');
  assert.ok(error.details.some(d => /members discovery/.test(String(d.source || ''))), 'the denied member discovery is named');
  assert.equal(error.requiresDeploy, true, 'the UI knows to point at rules/indexes');
});

/* ------------------------------------------------------------------ *
 * Revoking access: a removed member must never keep a way in.
 * ------------------------------------------------------------------ */

test('deleting a member always drops the uid from the trip listing (no lingering access)', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin', 'g1'] });
  fsdb.__seed('trips/t1/members/g1', { uid: 'g1', role: 'member', status: 'active' });
  // A cached copy that already “looks clean” must not stop the removal: the
  // legacy `memberUids` branch of isTripMember still grants access, so an entry
  // left behind keeps a deleted person inside the trip.
  fsdb.__staleGet('trips/t1', { createdBy: 'admin', memberUids: ['admin'] });
  await members.deleteMember('t1', 'g1');
  assert.equal(fsdb.__dump('trips/t1/members/g1'), undefined, 'member document removed');
  assert.deepEqual(fsdb.__dump('trips/t1').memberUids, ['admin'], 'server array no longer lists them');
});

test('deleting a member whose uid was never listed still succeeds', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed('trips/t1/members/g2', { uid: 'g2', role: 'member', status: 'active' });
  await members.deleteMember('t1', 'g2');
  assert.equal(fsdb.__dump('trips/t1/members/g2'), undefined);
  assert.deepEqual(fsdb.__dump('trips/t1').memberUids, ['admin']);
});

test('suspending a member revokes access in one write (member document + trip listing)', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin', 'g1'] });
  fsdb.__seed('trips/t1/members/g1', { uid: 'g1', displayName: 'น้องใหม่', role: 'member', status: 'active' });
  // The status select used to send 'disabled', which the rules never revoked —
  // and it never touched memberUids, so the account kept reading the trip.
  await members.updateMember('t1', 'g1', { displayName: 'น้องใหม่', status: 'disabled' });
  assert.equal(fsdb.__dump('trips/t1/members/g1').status, 'inactive', 'stored as the canonical revoked status');
  assert.deepEqual(fsdb.__dump('trips/t1').memberUids, ['admin'], 'the uid leaves the trip listing');
});

test('re-activating a member puts the listing back', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin'] });
  fsdb.__seed('trips/t1/members/g1', { uid: 'g1', displayName: 'น้องใหม่', role: 'member', status: 'inactive' });
  await members.updateMember('t1', 'g1', { displayName: 'น้องใหม่', status: 'active' });
  assert.equal(fsdb.__dump('trips/t1/members/g1').status, 'active');
  assert.ok(fsdb.__dump('trips/t1').memberUids.includes('g1'), 'the member can list the trip again');
});

test('a legacy `disabled` member is reported and can be re-activated in one call', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin', 'g1'] });
  fsdb.__seed('trips/t1/members/g1', { uid: 'g1', displayName: 'รุ่นเก่า', role: 'member', status: 'disabled' });
  fsdb.__seed('trips/t1/members/g2', { uid: 'g2', displayName: 'ปกติ', role: 'member', status: 'active' });
  const legacy = [fsdb.__dump('trips/t1/members/g1'), fsdb.__dump('trips/t1/members/g2')]
    .map((m, i) => ({ ...m, id: i ? 'g2' : 'g1' }));
  const done = await members.reactivateLegacyRevoked('t1', legacy);
  assert.deepEqual(done, ['g1'], 'only the legacy-revoked member is touched');
  assert.equal(fsdb.__dump('trips/t1/members/g1').status, 'active', 'the document is active again');
  assert.ok(fsdb.__dump('trips/t1').memberUids.includes('g1'), 'and the trip still lists the account');
});

test('re-activating legacy members is idempotent and never touches active ones', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin', 'g1'] });
  fsdb.__seed('trips/t1/members/g1', { uid: 'g1', role: 'member', status: 'inactive' });
  const done = await members.reactivateLegacyRevoked('t1', [{ ...fsdb.__dump('trips/t1/members/g1'), id: 'g1' }]);
  assert.deepEqual(done, [], 'an `inactive` member is a deliberate suspension — the panel leaves it alone');
  assert.equal(fsdb.__dump('trips/t1/members/g1').status, 'inactive');
  assert.deepEqual(fsdb.__dump('trips/t1').memberUids, ['admin', 'g1']);
});

test('editing a member without touching the status keeps the listing untouched', async () => {
  fsdb.__seed('trips/t1', { createdBy: 'admin', memberUids: ['admin', 'g1'] });
  fsdb.__seed('trips/t1/members/g1', { uid: 'g1', displayName: 'เก่า', role: 'member', status: 'active' });
  await members.updateMember('t1', 'g1', { displayName: 'ใหม่', status: 'active' });
  assert.equal(fsdb.__dump('trips/t1/members/g1').displayName, 'ใหม่');
  assert.deepEqual(fsdb.__dump('trips/t1').memberUids, ['admin', 'g1']);
});
