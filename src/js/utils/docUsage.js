/** Legacy documents remain available until explicitly marked used. */
export const isDocUsed = (doc = {}) => doc.usageStatus === 'used';

export function filterDocsByUsage(docs = [], status = 'unused') {
  return docs.filter(doc => isDocUsed(doc) === (status === 'used'));
}

/** Usage is shared across the trip, just like the document itself. */
export function docUsagePatch(status, timestamp, uid) {
  const used = status === 'used';
  return {
    usageStatus: used ? 'used' : 'unused',
    usedAt: used ? timestamp : null,
    usedBy: used ? uid : null,
    updatedAt: timestamp,
    updatedBy: uid
  };
}
