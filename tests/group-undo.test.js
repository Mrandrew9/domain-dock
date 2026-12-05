import test from 'node:test';
import assert from 'node:assert/strict';
import { captureLayout, restoreLayout } from '../lib/group-undo.js';

function fixture() {
  let tabs = [
    {id:1,index:0,windowId:10,groupId:-1,pinned:false,url:'https://example.com'},
    {id:2,index:1,windowId:10,groupId:7,pinned:false},
    {id:3,index:2,windowId:10,groupId:7,pinned:false},
    {id:4,index:3,windowId:10,groupId:-1,pinned:false},
  ];
  let groups = [{id:7,windowId:10,title:'Mine',color:'blue',collapsed:true}];
  const api = {
    windows:{getAll:async()=>[{id:10},{id:20,incognito:true}]},
    tabs:{
      query:async({windowId})=>tabs.filter(t=>t.windowId===windowId).map(t=>({...t})),
      ungroup:async(ids)=>{tabs.forEach(t=>{if(ids.includes(t.id))t.groupId=-1;}); groups=groups.filter(g=>tabs.some(t=>t.groupId===g.id));},
      move:async(id,{index})=>{const i=tabs.findIndex(t=>t.id===id); const [t]=tabs.splice(i,1);tabs.splice(index,0,t);tabs.forEach((t,i)=>t.index=i);},
      group:async({tabIds})=>{const id=100+groups.length;groups.push({id,windowId:10});tabs.forEach(t=>{if(tabIds.includes(t.id))t.groupId=id;});return id;},
    },
    tabGroups:{query:async()=>groups.map(g=>({...g})),update:async(id,props)=>Object.assign(groups.find(g=>g.id===id),props)},
  };
  return {api,tabs,group:()=>{tabs[0].groupId=8;tabs[3].groupId=8;groups.push({id:8,windowId:10,title:'Auto',color:'red',collapsed:false});tabs.splice(1,0,tabs.pop());tabs.forEach((t,i)=>t.index=i);}};
}
async function snapshot(f) {const before=await captureLayout(f.api);f.group();return {before,after:await captureLayout(f.api),currentIds:f.tabs.map(t=>t.id)};}

test('captures only normal windows and layout metadata, restores order and group settings',async()=>{
 const f=fixture(), s=await snapshot(f);
 assert.equal(s.before.length,1); assert.equal(JSON.stringify(s).includes('https:'),false);
 const r=await restoreLayout(f.api,s);
 assert.equal(r.restored,4);assert.deepEqual(f.tabs.map(t=>t.id),[1,2,3,4]);
 const groups=await f.api.tabGroups.query({});assert.deepEqual(groups.map(({title,color,collapsed})=>({title,color,collapsed})),[{title:'Mine',color:'blue',collapsed:true}]);
 assert.deepEqual(r.released,[1,4]);
});
test('closed tabs are skipped and new tabs remain open',async()=>{
 const f=fixture(),s=await snapshot(f);f.tabs.splice(f.tabs.findIndex(t=>t.id===4),1);s.currentIds=[1,2,3,5];
 f.tabs.push({id:5,windowId:10,index:3,groupId:-1,pinned:false});
 const r=await restoreLayout(f.api,s);assert.equal(r.skipped,1);assert.equal(r.restored,3);assert.ok(f.tabs.some(t=>t.id===5));
});
test('manual regrouping or tab reordering prevents overwriting a changed window',async()=>{
 const f=fixture(),s=await snapshot(f);f.tabs[0].groupId=99;
 const r=await restoreLayout(f.api,s);assert.equal(r.restored,0);assert.equal(r.skipped,4);assert.equal(f.tabs[0].groupId,99);
});
test('tabs moved to another window are left there',async()=>{
 const f=fixture(),s=await snapshot(f);f.tabs[0].windowId=11;
 const r=await restoreLayout(f.api,s);assert.equal(r.restored,0);assert.equal(f.tabs[0].windowId,11);
});
