const policy = require('../electron/engine/github-hot-policy');
const key = item => JSON.stringify([item.id,item.description]);
const valid = text => typeof text === 'string' && text.length <= 600 &&
  /[一-龥]{2}/.test(text) && !/https?:|[<>\r\n]|待翻译|未补齐/.test(text);

async function prepareIntros(feed, items, translate, priorities={}, state={}) {
  const cache = new Map();
  const history = (feed?.editions || []).flatMap(policy.editionItems);
  for (const item of history) {
    if (!cache.has(key(item)) && valid(item.introZh)) cache.set(key(item), item.introZh);
  }
  // Keep successful translations of new candidates between collection and publication.
  const saved = state.intros || {};
  for (const item of items) {
    const entry = saved[item.id];
    if (!cache.has(key(item)) && entry?.description === item.description && valid(entry.text)) cache.set(key(item),entry.text);
  }
  const missing = new Map();
  for (const item of [...items,...history]) {
    if (!item.publication || item.previousGuide || cache.has(key(item)) || !item.description.trim()) continue;
    missing.set(key(item), item);
  }
  if (translate && missing.size) {
    const rank = item => priorities[item.id] ?? Number.MAX_SAFE_INTEGER;
    const batch = [...missing.values()].sort((a,b)=>rank(a)-rank(b)).slice(0,20);
    try {
      const result = await translate(batch.map(({id,description},index)=>({index,id,description})));
      for (const item of batch) {
        const text = result.get(batch.indexOf(item));
        if (valid(text)) cache.set(key(item), text);
      }
    } catch { console.warn('Short introduction translation unavailable. Retaining source text.'); }
  }
  state.intros = Object.fromEntries(items.filter(item=>cache.has(key(item)))
    .map(item=>[item.id,{description:item.description,text:cache.get(key(item))}]));
  for (const item of [...items,...history]) {
    if (item.publication && cache.has(key(item))) item.introZh = cache.get(key(item));
  }
}
module.exports = { prepareIntros };
