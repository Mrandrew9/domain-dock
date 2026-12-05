import test from 'node:test';
import assert from 'node:assert/strict';
import { launchExtension, waitFor } from './harness.mjs';

test('Group now can be undone from a reopened popup without regrouping on reload', async () => {
 const b = await launchExtension();
 try {
  await waitFor(async()=> (await b.storage('autoGroup')).autoGroup === true,'installed');
  await b.sw(()=>chrome.storage.local.set({autoGroup:false}));
  await b.open('http://undo.example.org/one');
  await b.open('http://other.test/gap');
  await b.open('http://undo.example.org/two');
  const popup=await b.open(b.ext('popup.html'));
  const before=(await b.tabs()).map(t=>({id:t.id,groupId:t.groupId}));
  await popup.click('#groupNow');
  await waitFor(async()=> (await b.tab('http://undo.example.org/one')).groupId !== -1,'grouped');
  await popup.reload();
  await waitFor(()=>popup.locator('#undoGrouping').isVisible(),'restore available');
  await popup.click('#undoGrouping');
  await waitFor(async()=>/Restored/.test(await popup.locator('#status').innerText()),'restored');
  assert.deepEqual((await b.tabs()).map(t=>({id:t.id,groupId:t.groupId})),before);
  await b.sw(()=>chrome.storage.local.set({autoGroup:true}));
  await b.context.pages().find(p=>p.url()==='http://undo.example.org/one').reload();
  await new Promise(r=>setTimeout(r,800));
  assert.equal((await b.tab('http://undo.example.org/one')).groupId,-1);
  assert.deepEqual(b.errors,[]);
 } finally {await b.close();}
});
