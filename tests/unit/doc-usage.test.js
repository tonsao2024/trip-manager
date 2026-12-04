import { isDocUsed, filterDocsByUsage, docUsagePatch } from '../../src/js/utils/docUsage.js';
const assert = (ok, message) => { if (!ok) throw new Error(message); };
export function testDocumentUsageDefaultsAndHistory() {
  const docs = [{ id: 'legacy' }, { id: 'new', usageStatus: 'unused' }, { id: 'old', usageStatus: 'used', fileUrl: 'https://example.com/ticket' }];
  assert(!isDocUsed(docs[0]), 'legacy documents default to unused');
  assert(filterDocsByUsage(docs).map(d => d.id).join(',') === 'legacy,new', 'main list excludes used docs');
  assert(filterDocsByUsage(docs, 'used')[0] === docs[2], 'history retains original document and file');
  assert(docs.length === 3, 'filtering does not delete records');
}
export function testDocumentUsageCanBeRestoredWithoutLosingContents() {
  const original = { title: 'Ticket', ownerIds: ['u1', 'u2'], fileUrl: 'https://example.com/ticket' };
  const used = { ...original, ...docUsagePatch('used', 123, 'u1') };
  assert(isDocUsed(used) && used.usedAt === 123 && used.usedBy === 'u1', 'usage records actor and time');
  const restored = { ...used, ...docUsagePatch('unused', 456, 'u2') };
  assert(!isDocUsed(restored) && restored.usedAt === null && restored.usedBy === null, 'restoring clears used metadata');
  assert(restored.updatedAt === 456 && restored.updatedBy === 'u2', 'restore records latest updater');
  assert(restored.fileUrl === original.fileUrl && restored.ownerIds === original.ownerIds, 'changing status preserves files and owners');
}
