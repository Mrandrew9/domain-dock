import { DEFAULT_RULES, getCategory, sanitizeExclusions, sanitizeRules } from './lib/core.js';
import { reconcileWindow } from './lib/group-engine.js';
import { migrateTabId } from './lib/sleep.js';

const jobs = new Map();
const SESSION_PREFIX = 'managed-window-';
// Tabs the user took out of a group: { [tabId]: siteKey }. Session-scoped, like tab IDs.
const RELEASED_KEY = 'releasedTabs';
const LOCK = 'domain-dock-focus';

async function releasedTabs() {
  return (await chrome.storage.session.get(RELEASED_KEY))[RELEASED_KEY] || {};
}

// Tabs that left a group but whose release is not saved yet: { tabId: url }.
// Recorded synchronously when Chrome reports the change, so a grouping pass that
// starts before the save finishes cannot pull the tab straight back in.
const pendingReleases = new Map();

async function releasedTabsFor(rules) {
  const released = await releasedTabs();
  for (const [tabId, url] of pendingReleases) {
    const key = getCategory(url, rules)?.key;
    if (key) released[tabId] = key;
  }
  return released;
}

async function updateReleased(change) {
  await navigator.locks.request(LOCK, async () => {
    const current = await releasedTabs();
    change(current);
    await chrome.storage.session.set({ [RELEASED_KEY]: current });
  });
}

async function settings() {
  const state = await chrome.storage.local.get(['autoGroup', 'rules', 'excludedSites']);
  return {
    autoGroup: state.autoGroup !== false,
    rules: sanitizeRules(state.rules ?? DEFAULT_RULES),
    excluded: sanitizeExclusions(state.excludedSites),
  };
}

async function processWindow(windowId, { rules, excluded }) {
  if (!Number.isInteger(windowId) || windowId < 0) return { groupsCreated: 0, tabsAdded: 0 };
  const sessionKey = `${SESSION_PREFIX}${windowId}`;
  const { [sessionKey]: old = {} } = await chrome.storage.session.get(sessionKey);
  const outcome = await reconcileWindow(chrome, windowId, rules, old, await releasedTabsFor(rules), excluded);
  await chrome.storage.session.set({ [sessionKey]: outcome.managed });
  return outcome;
}

function enqueueWindow(windowId, config) {
  const prev = jobs.get(windowId) || Promise.resolve();
  const task = prev.catch(() => {}).then(() => navigator.locks.request(LOCK, () => processWindow(windowId, config)));
  jobs.set(windowId, task);
  task.finally(() => { if (jobs.get(windowId) === task) jobs.delete(windowId); }).catch(() => {});
  return task;
}

async function groupAll() {
  const config = await settings();
  const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
  let created = 0;
  let added = 0;
  for (const window of windows) {
    if (window.incognito) continue;
    const result = await enqueueWindow(window.id, config);
    created += result.groupsCreated;
    added += result.tabsAdded;
  }
  return { groupsCreated: created, tabsAdded: added };
}

function autoProcess(windowId) {
  settings().then((current) => {
    if (current.autoGroup) return enqueueWindow(windowId, current);
  }).catch((error) => console.warn('DomainDock grouping skipped:', error?.message || 'Unknown error'));
}

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.storage.local.set({ autoGroup: true, rules: DEFAULT_RULES, annotations: {} })
      .then(groupAll)
      .catch((error) => console.warn('DomainDock setup:', error?.message));
  }
});
chrome.runtime.onStartup.addListener(() => {
  settings().then((s) => { if (s.autoGroup) return groupAll(); }).catch(console.warn);
});
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (tab.incognito) return;
  if (change.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) {
    // The tab left a group (dragged out, ungrouped, or moved). Respect that choice.
    pendingReleases.set(tabId, tab.url);
    settings().then(({ rules }) => {
      const key = getCategory(tab.url, rules)?.key;
      if (key) return updateReleased((map) => { map[tabId] = key; });
    }).catch((error) => console.warn('DomainDock release tracking:', error?.message))
      .finally(() => { if (pendingReleases.get(tabId) === tab.url) pendingReleases.delete(tabId); });
  }
  if (change.url || change.status === 'complete') autoProcess(tab.windowId);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  pendingReleases.delete(tabId);
  updateReleased((map) => { delete map[tabId]; }).catch(() => {});
});
// Discarding a tab (DomainDock's Sleep, or Chrome's Memory Saver) gives it a new ID.
// Keep "removed from group" records and focus-session return positions attached to it.
chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => {
  if (pendingReleases.has(removedTabId)) {
    pendingReleases.set(addedTabId, pendingReleases.get(removedTabId));
    pendingReleases.delete(removedTabId);
  }
  navigator.locks.request(LOCK, async () => {
    const { focusSession } = await chrome.storage.session.get('focusSession');
    const next = migrateTabId({ released: await releasedTabs(), focusSession }, addedTabId, removedTabId);
    if (!next.changed) return;
    await chrome.storage.session.set({ [RELEASED_KEY]: next.released, ...(next.focusSession ? { focusSession: next.focusSession } : {}) });
  }).catch((error) => console.warn('DomainDock tab replacement:', error?.message));
});
chrome.tabs.onAttached.addListener((_id, data) => autoProcess(data.newWindowId));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.autoGroup?.newValue === true || changes.rules || changes.excludedSites) {
    settings().then((s) => { if (s.autoGroup) return groupAll(); }).catch(console.warn);
  }
});
chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (message?.type !== 'GROUP_NOW') return false;
  // An explicit "Group now" includes tabs the user previously took out of groups.
  chrome.storage.session.remove(RELEASED_KEY).then(groupAll).then((result) => reply({ ok: true, ...result }))
    .catch((error) => reply({ ok: false, error: error?.message || 'Unable to group tabs.' }));
  return true;
});
