'use strict';

// Deletes stored items that a source's terms say must not be kept without a refresh.
// An item counts as refreshed when a scan saw it again (last_seen). Run this at least once a day.
// marginDays makes deletion happen a little before the provider's limit.
async function enforceRetention({ store, sources, tenantId, brandId, now = Date.now, marginDays = 1 }) {
  const deleted = {};
  for (const src of sources.list) {
    const days = src.terms.retentionDays;
    if (!days) continue;
    const keepDays = Math.max(days - marginDays, 1);
    const cutoff = new Date(now() - keepDays * 86400000).toISOString();
    deleted[src.id] = await store.deleteItemsNotSeenSince(tenantId, brandId, src.id, cutoff);
  }
  return deleted;
}

module.exports = { enforceRetention };
