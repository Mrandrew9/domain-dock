// In-browser tests for sleeping tabs (Chrome tab discarding). Run with `npm run test:browser`.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { launchExtension, waitFor } from './harness.mjs';

let b;
before(async () => {
  b = await launchExtension();
  await waitFor(async () => (await b.storage('autoGroup')).autoGroup === true, 'install defaults');
});
after(async () => { await b?.close(); });

const byUrl = async (url) => (await b.tabs()).find((t) => t.url === url);
const isAsleep = async (url) => Boolean((await byUrl(url))?.discarded);

test('Sleep on a site unloads its tabs but keeps them open and in their group', async () => {
  for (const u of ['http://github.com/acme/api', 'http://github.com/acme/web', 'http://github.com/acme/docs']) await b.open(u);
  await waitFor(async () => (await b.tabs()).filter((t) => t.url.startsWith('http://github.com')).every((t) => t.groupId > -1), 'GitHub grouped');
  const groupBefore = (await byUrl('http://github.com/acme/api')).groupId;
  const popup = await b.open(b.ext('popup.html'));
  const sleepSite = popup.getByRole('button', { name: /^Put 3 Github tabs to sleep$/ });
  await sleepSite.click();
  const warning = popup.getByRole('dialog', { name: 'Put 3 background tabs to sleep?' });
  assert.match(await warning.innerText(), /Unsaved form entries and drafts may be lost/);
  assert.equal(await popup.getByRole('button', { name: 'Cancel' }).evaluate((el) => el === document.activeElement), true);
  await popup.keyboard.press('Enter');
  await warning.waitFor({ state: 'hidden' });
  assert.ok((await b.tabs()).filter((t) => t.url.startsWith('http://github.com')).every((t) => !t.discarded));
  await sleepSite.click();
  await warning.getByRole('button', { name: 'Put to sleep' }).click();
  await waitFor(async () => (await isAsleep('http://github.com/acme/api')) && (await isAsleep('http://github.com/acme/web')) && (await isAsleep('http://github.com/acme/docs')), 'GitHub tabs asleep');
  const github = (await b.tabs()).filter((t) => t.url.startsWith('http://github.com'));
  assert.equal(github.length, 3, 'nothing was closed');
  assert.ok(github.every((t) => t.groupId === groupBefore), 'tabs stay in their group');
  await waitFor(async () => (await popup.locator('#sleepingCount').innerText()) === '3', 'asleep count');
  assert.match(await popup.locator('#status').innerText(), /Put 3 tabs to sleep/);
  assert.equal(await popup.locator('.asleep-badge').count(), 3);
  await popup.close();
});

test('selecting a sleeping tab wakes it up', async () => {
  const docs = await byUrl('http://github.com/acme/docs');
  await b.sw((id) => chrome.tabs.update(id, { active: true }), docs.id);
  await waitFor(async () => !(await isAsleep('http://github.com/acme/docs')), 'tab reloaded');
});

test('Sleep tabs skips the active and pinned tabs', async () => {
  const news = await b.open('http://news.example.org/story');
  const newsTab = await byUrl('http://news.example.org/story');
  await b.sw((id) => chrome.tabs.update(id, { pinned: true }), newsTab.id);
  await b.open('http://shop.example.com/cart');
  const popup = await b.open(b.ext('popup.html'));
  await popup.click('#sleepTabs');
  await popup.keyboard.press('Escape');
  await popup.getByRole('dialog').waitFor({ state: 'hidden' });
  assert.equal(await isAsleep('http://shop.example.com/cart'), false);
  await popup.click('#sleepTabs');
  await popup.getByRole('button', { name: 'Put to sleep', exact: true }).click();
  await waitFor(async () => await isAsleep('http://shop.example.com/cart'), 'background tab asleep');
  assert.equal(await isAsleep('http://news.example.org/story'), false, 'pinned tab is never put to sleep');
  const active = (await b.tabs()).filter((t) => t.active && t.url.startsWith('http'));
  assert.ok(active.every((t) => !t.discarded), 'active tabs stay awake');
  assert.equal(await popup.locator('#sleepTabs').isDisabled(), true, 'nothing left to put to sleep');
  await popup.close();
  await news.close();
});

test('a tab removed from a group stays out even after it sleeps (new tab ID)', async () => {
  for (const u of ['http://forum.example.net/1', 'http://forum.example.net/2', 'http://forum.example.net/3']) await b.open(u);
  await waitFor(async () => (await byUrl('http://forum.example.net/3'))?.groupId > -1, 'forum grouped');
  const released = await byUrl('http://forum.example.net/3');
  await b.sw((id) => chrome.tabs.ungroup(id), released.id);
  await waitFor(async () => (await b.sw(() => chrome.storage.session.get('releasedTabs'))).releasedTabs?.[released.id], 'release recorded');
  const newId = await b.sw((id) => chrome.tabs.discard(id).then((t) => t.id), released.id);
  assert.notEqual(newId, released.id, 'Chrome gives a discarded tab a new ID');
  await waitFor(async () => (await b.sw(() => chrome.storage.session.get('releasedTabs'))).releasedTabs?.[newId] === 'site:example.net', 'record follows the new ID');
  const sibling = b.context.pages().find((p) => p.url() === 'http://forum.example.net/1');
  await sibling.reload();
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal((await byUrl('http://forum.example.net/3')).groupId, -1, 'not pulled back into the group');
});

test('no errors or warnings in the service worker console', () => {
  assert.deepEqual(b.errors, []);
});
