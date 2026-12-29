const assert=require('node:assert/strict');
const {prepareIntros}=require('../scripts/github-hot-intros.cjs');
const {prepare,newState}=require('../scripts/github-hot-guide-queue.cjs');
(async()=>{
 const x={id:'sample/example',description:'An audio editor',publication:{status:'pending'}};
 const old={editions:[{items:[{...x,introZh:'音频编辑器'}]}]};
 const y={...x,description:'A video editor'};
 await prepareIntros(old,[x,y],async rows=>{assert.equal(rows.length,1);return new Map([[0,'视频编辑器']]);});
 assert.equal(x.introZh,'音频编辑器');assert.equal(y.introZh,'视频编辑器');assert.equal(y.publication.status,'pending');
 const state={...newState(),paused:true};
 await prepare({items:[x],targets:[x.id],state,now:new Date().toISOString()});
 assert.deepEqual(state.pending,{});
 delete state.paused;
 await prepare({items:[x],targets:[x.id],state,now:new Date().toISOString()});
 assert.ok(state.pending[x.id]);
 console.log('Intro reuse, change, pause and resume passed');
})();

(async()=>{
 const {guidePriorities}=require('../scripts/github-hot-collect.cjs');
 const weekly=Array.from({length:500},(_,i)=>({id:'sample/project-'+(i+1),rank:i+1}));
 const previous={boards:{weekly,stars:[{id:'sample/old',change:1}]}};
 const selected=[{id:'sample/old'},{id:'sample/new'},...weekly.slice().reverse()];
 const items=selected.map(({id})=>({id,stars:80000,description:'Audio editor '+id,readmeExcerpt:'Sample audio editing documentation. '.repeat(5),publication:{status:'pending'}}));
 const priorities=guidePriorities(items,new Map(),previous,false);
 const state=newState();
 const batches=[];
 for(let i=0;i<26;i++){
   await prepareIntros(null,items,async rows=>{
     batches.push(...rows.map(r=>r.id));
     return new Map(rows.map(r=>[r.index,'音频编辑工具']));
   },priorities,state);
 }
 assert.deepEqual(batches,[...weekly.map(x=>x.id),'sample/new','sample/old']);
 const calls=[];
 state.pending[weekly[0].id]={attempts:7};
 await prepare({items,targets:items.map(x=>x.id),state,priorities,now:new Date().toISOString(),maxPerRun:6,
   complete:async item=>{calls.push(item.id);throw Error('guide-validation-failed');}});
 assert.deepEqual(calls,weekly.slice(0,6).map(x=>x.id));
 console.log('Weekly ranks 1-500, new, existing across 26 intro batches and first 6 guide attempts passed');
})();
