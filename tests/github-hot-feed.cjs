const assert=require('node:assert/strict'),fs=require('node:fs'),policy=require('../electron/engine/github-hot-policy'),{parseTrending,metricFor,normalize}=require('../scripts/github-hot-collect.cjs');const feed=policy.validateFeed(JSON.parse(fs.readFileSync('catalog/github-hot.json')));assert(feed.editions[0].items.every(x=>x.stars>50000));assert(feed.editions.every(e=>e.boards.stars.length<=500&&e.boards.weekly.length<=500));for(const stars of [50000,49999]){const f=structuredClone(feed);f.editions[0].items[0].stars=stars;assert.throws(()=>policy.validateFeed(f));}const at='2026-10-16T01:17:00Z',html='<article class="Box-row"><h2><a href="/fixture/project">project</a></h2>200,000 stars 123 stars this week</article>';assert.equal(parseTrending(html,at)[0].delta,123);assert.equal(metricFor({id:'fixture/project',stars:200000},[],at,[]),null);console.log('GitHub hot feed: strict threshold, counts, weekly provenance and baseline passed');

const item=structuredClone(feed.editions[0].items[0]);const fixture=structuredClone(feed);fixture.maxItems=500;fixture.editions=[structuredClone(feed.editions[0])];delete fixture.editions[0].highStars;fixture.editions[0].items=Array.from({length:501},(_,i)=>require('./helpers/github-hot-fixture.cjs').complete({...item,id:'fixture/project-'+i,fullName:'fixture/project-'+i,url:'https://github.com/fixture/project-'+i,stars:200000-i}));fixture.editions[0].candidateCount=501;fixture.editions[0].boards={stars:policy.boardRows(fixture.editions[0].items),weekly:[]};assert.equal(fixture.editions[0].boards.stars.length,500);policy.validateFeed(fixture);fixture.editions[0].boards.stars.push({id:'fixture/project-500',rank:501,streak:1,change:null});assert.throws(()=>policy.validateFeed(fixture),/500/);const legacy=structuredClone(fixture);legacy.maxItems=100;legacy.editions[0].items=legacy.editions[0].items.slice(0,100);legacy.editions[0].boards.stars=legacy.editions[0].boards.stars.slice(0,100);policy.validateFeed(legacy);console.log('500-item cap and legacy 100-item compatibility passed');

const oldThreshold=structuredClone(feed);oldThreshold.thresholdExclusive=100000;oldThreshold.editions=[structuredClone(feed.editions.at(-1))];oldThreshold.editions[0].items[0].stars=75000;assert.throws(()=>policy.validateFeed(oldThreshold),/100000/);const relaxed=structuredClone(feed);relaxed.editions=[structuredClone(feed.editions[0])];delete relaxed.editions[0].highStars;relaxed.editions[0].items=[{...item,stars:75000}];relaxed.editions[0].candidateCount=1;relaxed.editions[0].boards={stars:policy.boardRows(relaxed.editions[0].items),weekly:[]};policy.validateFeed(relaxed);console.log("Strict 50k policy and historical 100k threshold passed");

// Specific guidance and faithful fallback for newly discovered projects.
const {enrich,types}=require('../electron/engine/github-hot-guides'),profiles=require('../catalog/github-hot-profiles.json');
const {isReady,isUnfinished}=require('../electron/engine/github-hot-admission');
assert(feed.editions[0].items.every(r=>isUnfinished(r)?!r.guide&&r.summary.includes('未补齐'):isReady(r)&&r.guide&&r.summary&&(!profiles[r.id]||(r.guide.curated&&r.guide.example&&types[profiles[r.id].kind]))));
const fresh=normalize({full_name:'fixture/new-library',stargazers_count:60000,description:'A library for processing vector drawings',topics:[]},{},null,at);assert.equal(fresh.summary,'A library for processing vector drawings');assert.equal(fresh.guide.curated,false);policy.validateRepo(fresh);
for(const guide of [{...fresh.guide,steps:'bad'},{...fresh.guide,example:'x'.repeat(601)}])assert.throws(()=>policy.validateRepo({...fresh,guide}));
console.log('Project-specific guides, source fallback and guide validation passed');

for(const cap of [100,300]){const old=structuredClone(fixture);old.maxItems=cap;old.editions[0].items=old.editions[0].items.slice(0,cap);old.editions[0].boards.stars=old.editions[0].boards.stars.slice(0,cap);policy.validateFeed(old);old.editions[0].items.push({...item,id:'fixture/overflow',fullName:'fixture/overflow',url:'https://github.com/fixture/overflow',stars:50001});old.editions[0].boards.stars.push({id:'fixture/overflow',rank:cap+1,streak:1,change:null});assert.throws(()=>policy.validateFeed(old),new RegExp(String(cap)));}console.log('Declared 100/300 legacy caps remain strict');

const current=feed.editions[0],tier=current.highStars?.lowerTier;
if (tier) {
 const rows=policy.starRows(current),byId=new Map(policy.editionItems(current).map(item=>[item.id,item]));
 assert.equal(policy.starThreshold(current),30000);
 assert(rows.length<=1000&&rows.every(row=>byId.get(row.id).stars>30000));
 assert(current.boards.weekly.every(row=>byId.get(row.id).stars>50000));
 if (tier.items.length) {
  const exact=structuredClone(feed);
  exact.editions[0].highStars.lowerTier.items.at(-1).stars=30000;
  assert.throws(()=>policy.validateFeed(exact),/严格超过 30000/);
 }
 console.log('High-star expansion has a strict 30k threshold and preserves the weekly 50k threshold.');
}