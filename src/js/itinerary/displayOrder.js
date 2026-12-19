/** Read only cards, not the buttons inside them (which also carry data-id). */
export function reorderedCardIds(container) {
  return Array.from(container.children)
    .filter(node => node.matches('.itin-card') && !node.matches('.itin-card--stay-return, .itin-card--departure'))
    .map(node => node.dataset.id)
    .filter(Boolean);
}

/** Number map pins exactly like the cards, including unlocated/virtual cards. */
export function numberedMapItems(items = []) {
  const counts = new Map();
  return items.map(item => {
    const day = item.date || '';
    const number = (counts.get(day) || 0) + 1;
    counts.set(day, number);
    return { ...item, mapDisplayNumber: number };
  }).filter(item => item.coordinates && !item.virtualStay);
}
