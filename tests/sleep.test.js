import test from 'node:test';
import assert from 'node:assert/strict';
import { isSleepable, migrateTabId, sleepCandidates, sleepMessage, sleepTabs } from '../lib/sleep.js';

const tab = (id, extra = {}) => ({ id, url: `https://github.com/${id}`, active: false, pinned: false, audible: false, discarded: false, incognito: false, autoDiscardable: true, ...extra });

test('only background web pages can be put to sleep', () => {
  assert.equal(isSleepable(tab(1)), true);
  for (const extra of [{ active: true }, { pinned: true }, { audible: true }, { discarded: true }, { incognito: true }, { autoDiscardable: false }, { url: 'chrome://settings' }, { url: 'chrome-extension://abc/popup.html' }]) {
    assert.equal(isSleepable(tab(1, extra)), false, JSON.stringify(extra));
  }
  assert.equal(isSleepable(null), false);
});

test('candidates can be limited to one site bucket', () => {
  const tabs = [tab(1), tab(2, { url: 'https://example.com/a' }), tab(3, { active: true })];
  assert.deepEqual(sleepCandidates(tabs).map((t) => t.id), [1, 2]);
  assert.deepEqual(sleepCandidates(tabs, { categoryKey: 'site:github.com', rules: [] }).map((t) => t.id), [1]);
  assert.deepEqual(sleepCandidates(null), []);
});

test('each tab is re-checked just before it is discarded', async () => {
  const live = { 1: tab(1), 2: tab(2, { active: true }), 4: tab(4) };
  const discarded = [];
  const api = { tabs: {
    async get(id) { if (!live[id]) throw new Error('No tab'); return live[id]; },
    async discard(id) { if (id === 4) throw new Error('Cannot discard'); discarded.push(id); return { ...live[id], discarded: true }; },
  } };
  // Tab 2 became active and tab 3 closed after the list was shown; tab 4 refuses.
  assert.deepEqual(await sleepTabs(api, [1, 2, 3, 4]), { slept: 1, skipped: 3 });
  assert.deepEqual(discarded, [1]);
});

test('messages say what happened', () => {
  assert.match(sleepMessage({ slept: 3, skipped: 0 }), /^Put 3 tabs to sleep\. They stay open/);
  assert.match(sleepMessage({ slept: 1, skipped: 1 }), /Put 1 tab to sleep.*1 changed and was skipped/);
  assert.match(sleepMessage({ slept: 0, skipped: 2 }), /^No tabs were put to sleep/);
});

test('migrateTabId moves records to the new tab ID and reports changes', () => {
  const state = { released: { 7: 'site:x.com', 8: 'site:y.com' }, focusSession: { originals: [{ id: 7, index: 0 }, { id: 9, index: 1 }] } };
  const next = migrateTabId(state, 70, 7);
  assert.equal(next.changed, true);
  assert.deepEqual(next.released, { 8: 'site:y.com', 70: 'site:x.com' });
  assert.deepEqual(next.focusSession.originals.map((o) => o.id), [70, 9]);
  assert.deepEqual(state.released, { 7: 'site:x.com', 8: 'site:y.com' }, 'input is not mutated');
  assert.equal(migrateTabId(state, 100, 50).changed, false);
  assert.equal(migrateTabId({}, 1, 2).changed, false);
});
