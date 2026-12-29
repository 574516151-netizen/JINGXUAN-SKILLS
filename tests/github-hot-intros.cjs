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
})()
