// Activity log — "ใครแก้ไขล่าสุด" for expenses (and anything else that changes).
//
// Every write appends one entry to `trips/{tripId}/activity` with who did it and
// what changed. The same "who" is stamped on the document itself
// (updatedByName / updatedAt) so lists can show the last editor without a second
// read. If the write is refused (rules not published) the entry is kept on the
// device, so the history is never silently lost.
import { db, serverTimestamp } from '../firebase.js';
import { collection, addDoc, getDocs, getDoc, deleteDoc, doc, query, orderBy, limit } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

const LOCAL_KEY = (tripId) => `fuji_activity:${tripId}`;
const MAX_LOCAL = 150;

function readLocal(tripId) {
  try {
    const raw = localStorage.getItem(LOCAL_KEY(tripId));
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

function writeLocal(tripId, list) {
  try { localStorage.setItem(LOCAL_KEY(tripId), JSON.stringify(list.slice(-MAX_LOCAL))); } catch { /* ignore */ }
}

/** Human-readable Thai/English descriptions for each action. */
export const ACTIVITY_TYPES = {
  'expense.create': { th: 'เพิ่มค่าใช้จ่าย', en: 'added an expense', icon: 'plus-circle' },
  'expense.update': { th: 'แก้ไขค่าใช้จ่าย', en: 'edited an expense', icon: 'pencil' },
  'expense.delete': { th: 'ลบค่าใช้จ่าย', en: 'deleted an expense', icon: 'trash-2' },
  'comment.create': { th: 'แสดงความเห็น', en: 'commented', icon: 'message-square' },
  'comment.delete': { th: 'ลบความเห็น', en: 'deleted a comment', icon: 'message-square-x' },
  'category.create': { th: 'เพิ่มกลุ่มค่าใช้จ่าย', en: 'added an expense group', icon: 'layout-grid' },
  'category.update': { th: 'แก้ไขกลุ่มค่าใช้จ่าย', en: 'edited an expense group', icon: 'layout-grid' },
  'category.delete': { th: 'ลบกลุ่มค่าใช้จ่าย', en: 'deleted an expense group', icon: 'layout-grid' },
  'paidUnlock.request': { th: 'ขออนุมัติแก้ไขรายการที่จ่ายแล้ว', en: 'requested approval to change a paid item', icon: 'lock' },
  'paidUnlock.approve': { th: 'อนุมัติการแก้ไขรายการที่จ่ายแล้ว', en: 'approved a change to a paid item', icon: 'shield-check' },
  'paidUnlock.reject': { th: 'ปฏิเสธคำขอแก้ไขรายการที่จ่ายแล้ว', en: 'declined a paid-item change request', icon: 'shield-x' },
  'paidUnlock.consume': { th: 'ใช้สิทธิ์อนุมัติรายการที่จ่ายแล้ว', en: 'used an approval on a paid item', icon: 'lock-open' },
  'paidUnlock.revoke': { th: 'ปิดสิทธิ์อนุมัติรายการที่จ่ายแล้ว', en: 'closed an unused paid-item approval', icon: 'lock' },
  'settlement.undo': { th: 'ยกเลิกการบันทึกจ่ายแล้ว', en: 'undid a recorded paid transfer', icon: 'undo-2' },
  'transfer.pending': { th: 'บันทึกรายการโอน รอแอดมินตรวจสอบ', en: 'recorded a transfer awaiting admin review', icon: 'hourglass' },
  'transfer.approve': { th: 'อนุมัติรายการโอน', en: 'approved a transfer', icon: 'shield-check' },
  'transfer.reject': { th: 'ปฏิเสธรายการโอน', en: 'declined a transfer', icon: 'shield-x' },
  'transfer.cancel': { th: 'ยกเลิกคำขอโอนที่รอตรวจสอบ', en: 'cancelled a pending transfer request', icon: 'x' }
};

export function activityLabel(type, lang = 'th') {
  const def = ACTIVITY_TYPES[type];
  if (!def) return type;
  return lang === 'th' ? def.th : def.en;
}

export function activityIcon(type) {
  return ACTIVITY_TYPES[type]?.icon || 'history';
}

/**
 * Append one entry to the trip's activity log.
 * @param {string} tripId
 * @param {{type:string, targetId?:string, title?:string, detail?:string,
 *          user?:{uid?:string, displayName?:string, email?:string, photoURL?:string}}} entry
 * @returns {Promise<{synced:boolean}>}
 */
export async function logActivity(tripId, entry = {}) {
  const user = entry.user || {};
  const payload = {
    type: entry.type || 'unknown',
    targetId: entry.targetId || '',
    title: entry.title || '',
    detail: entry.detail || '',
    uid: user.uid || '',
    name: user.displayName || user.email || 'ไม่ทราบชื่อ',
    photoURL: user.photoURL || ''
  };
  try {
    if (!db) throw new Error('DB not ready');
    await addDoc(collection(db, `trips/${tripId}/activity`), { ...payload, at: serverTimestamp() });
    return { synced: true };
  } catch (e) {
    console.warn('logActivity failed (keeping it on this device)', e?.code || e?.message);
    const list = readLocal(tripId);
    list.push({ id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, ...payload, pending: true, at: { seconds: Math.floor(Date.now() / 1000) } });
    writeLocal(tripId, list);
    return { synced: false };
  }
}

/**
 * The trip's history, newest first (remote entries + device-only ones merged).
 */
export async function listActivity(tripId, { limitCount = 80 } = {}) {
  let remote = [];
  try {
    if (!db) throw new Error('DB not ready');
    const snap = await getDocs(query(collection(db, `trips/${tripId}/activity`), orderBy('at', 'desc'), limit(limitCount)));
    remote = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (e) {
    // Missing index / no permission → fall back to the device copy
    console.warn('listActivity failed (using the device copy)', e?.code || e?.message);
  }
  const local = readLocal(tripId);
  return [...remote, ...local.filter(l => !remote.some(r => r.id === l.id))]
    .sort((a, b) => (b.at?.seconds || 0) - (a.at?.seconds || 0))
    .slice(0, limitCount);
}

/** Log + stamp in one call: keeps the "who edited last" fields consistent. */
export async function recordAction(tripId, { type, targetId, title, detail, user }) {
  const [log] = await Promise.all([
    logActivity(tripId, { type, targetId, title, detail, user })
  ]);
  return { ...log, by: user?.displayName || user?.email || '', uid: user?.uid || '' };
}

/**
 * Delete one or more activity entries (admin only).
 * Remote entries are removed from Firestore; local-only ones are pruned
 * from the device cache.
 * @param {string} tripId
 * @param {string[]} entryIds  IDs to delete
 * @returns {Promise<{deleted:number}>}
 */
export async function deleteActivityEntries(tripId, entryIds = []) {
  if (!entryIds.length) return { deleted: 0 };
  let deleted = 0;
  const localIds = entryIds.filter(id => String(id).startsWith('local-'));
  const remoteIds = entryIds.filter(id => !String(id).startsWith('local-'));

  // Remote deletions (requires trip admin role per firestore.rules).
  for (const id of remoteIds) {
    try {
      if (!db) throw new Error('DB not ready');
      await deleteDoc(doc(db, `trips/${tripId}/activity`, id));
      deleted++;
    } catch (e) {
      console.warn('deleteActivityEntries: remote delete failed', id, e?.code || e?.message);
    }
  }

  // Local-only entries are pruned from the device cache.
  if (localIds.length) {
    const list = readLocal(tripId).filter(l => !localIds.includes(l.id));
    writeLocal(tripId, list);
    deleted += localIds.length;
  }
  return { deleted };
}

/** "สมชาย • 2 ชม. ที่แล้ว" for the last-editor line on a card. */
export function lastEditorText(doc, lang = 'th') {
  const name = doc?.updatedByName || doc?.createdByName || '';
  const stamp = doc?.updatedAt?.seconds || doc?.createdAt?.seconds;
  if (!name && !stamp) return '';
  const when = stamp ? new Date(stamp * 1000).toLocaleString(lang === 'th' ? 'th-TH' : 'en-GB', {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
  }) : '';
  const label = doc?.updatedAt ? (lang === 'th' ? 'แก้ไขล่าสุด' : 'last edited') : (lang === 'th' ? 'สร้างโดย' : 'created by');
  return `${label} ${name || '—'}${when ? ` • ${when}` : ''}`;
}
