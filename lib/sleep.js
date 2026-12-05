import { getCategory } from './core.js';

/*
 * Sleeping tabs: on-demand use of Chrome's own tab discarding.
 * A sleeping (discarded) tab stays in the tab strip and in its group, but its page is
 * unloaded from memory; Chrome reloads it when the tab is selected. Nothing is closed.
 */

/** Tabs that can be put to sleep: background web pages the user isn't using right now. */
export function isSleepable(tab) {
  return Boolean(tab)
    && !tab.active
    && !tab.pinned
    && !tab.audible
    && !tab.discarded
    && !tab.incognito
    && tab.autoDiscardable !== false
    && /^https?:\/\//i.test(String(tab.url || ''));
}

/** Sleepable tabs from a list, optionally only those in one DomainDock site/rule bucket. */
export function sleepCandidates(tabs, { categoryKey = null, rules } = {}) {
  return (Array.isArray(tabs) ? tabs : []).filter((tab) =>
    isSleepable(tab) && (!categoryKey || (getCategory(tab.url, rules)?.key || 'unclassified') === categoryKey));
}

/**
 * Re-read each tab and discard it only if it is still sleepable, because the user may
 * have switched to it, pinned it or started audio since the list was shown.
 */
export async function sleepTabs(api, tabIds) {
  let slept = 0;
  let skipped = 0;
  for (const id of tabIds) {
    const tab = await api.tabs.get(id).catch(() => null);
    if (!isSleepable(tab)) { skipped += 1; continue; }
    try {
      const result = await api.tabs.discard(id);
      if (result?.discarded) slept += 1; else skipped += 1;
    } catch {
      skipped += 1;
    }
  }
  return { slept, skipped };
}

export function sleepMessage({ slept, skipped }) {
  if (!slept) return 'No tabs were put to sleep. Active, pinned, audio-playing and already sleeping tabs are skipped.';
  const base = `Put ${slept} tab${slept === 1 ? '' : 's'} to sleep. They stay open and reload when you select them.`;
  return skipped ? `${base} ${skipped} changed and ${skipped === 1 ? 'was' : 'were'} skipped.` : base;
}

/**
 * Chrome gives a tab a new ID when it is discarded (by DomainDock or by Chrome's
 * Memory Saver) and reports it with tabs.onReplaced. Carry DomainDock's per-tab
 * session records over to the new ID so they keep working.
 */
export function migrateTabId({ released, focusSession }, addedTabId, removedTabId) {
  let changed = false;
  const nextReleased = { ...(released || {}) };
  if (Object.prototype.hasOwnProperty.call(nextReleased, removedTabId)) {
    nextReleased[addedTabId] = nextReleased[removedTabId];
    delete nextReleased[removedTabId];
    changed = true;
  }
  let nextSession = focusSession;
  if (focusSession?.originals?.some((o) => o.id === removedTabId)) {
    nextSession = { ...focusSession, originals: focusSession.originals.map((o) => (o.id === removedTabId ? { ...o, id: addedTabId } : o)) };
    changed = true;
  }
  return { released: nextReleased, focusSession: nextSession, changed };
}
