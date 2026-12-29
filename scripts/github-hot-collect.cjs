const fs=require('node:fs/promises'),path=require('node:path'),https=require('node:https');
const policy=require('../electron/engine/github-hot-policy');
const {enrich}=require('../electron/engine/github-hot-guides');
const {prepare:prepareGuides,newState,cached:cachedGuide,CONTENT}=require('./github-hot-guide-queue.cjs'),{createCompleter}=require('./github-hot-guide-ai.cjs'),{assertPublished,isReady,pendingItem,isUnfinished,reviewedGuides}=require('../electron/engine/github-hot-admission');
const {summarize}=require('../electron/engine/github-hot-status');
const DAY=86400000;
function request(url,{token='',accept='application/vnd.github+json',maxBytes=4*1024*1024,redirects=3}={}){
  const u=new URL(url);if(u.protocol!=='https:'||!['github.com','api.github.com','raw.githubusercontent.com'].includes(u.hostname)||u.username||u.password)throw Error('不支持的数据源地址');
  return new Promise((resolve,reject)=>{const headers={'User-Agent':'Cockpit-GitHub-Hot','Accept':accept};if(token&&u.hostname==='api.github.com')headers.Authorization='Bearer '+token;
    const req=https.get(u,{headers,timeout:20000},res=>{
      if(res.statusCode>=300&&res.statusCode<400&&res.headers.location){res.resume();if(!redirects)return reject(Error('重定向过多'));return request(new URL(res.headers.location,u).href,{token,accept,maxBytes,redirects:redirects-1}).then(resolve,reject);}
      if(res.statusCode!==200){res.resume();return reject(Error('GitHub 接口 HTTP '+res.statusCode));}
      const chunks=[];let size=0;res.on('data',x=>{size+=x.length;if(size>maxBytes){req.destroy(Error('数据超出大小限制'));return;}chunks.push(x);});res.on('error',reject);res.on('end',()=>resolve(Buffer.concat(chunks)));
    });req.on('error',reject);req.on('timeout',()=>req.destroy(Error('GitHub 请求超时')));
  });
}
const decode=s=>s.replace(/&#x([a-f0-9]+);|&#(\d+);|&(amp|quot|lt|gt|apos);/gi,(_m,hex,num,named)=>hex||num?String.fromCodePoint(parseInt(hex||num,hex?16:10)):({amp:'&',quot:'"',lt:'<',gt:'>',apos:"'"}[named.toLowerCase()]));
function parseTrending(html,now){
  const articles=html.match(/<article\b[^>]*class="[^"]*Box-row[^"]*"[\s\S]*?<\/article>/g)||[];if(!articles.length)throw Error('GitHub Trending 页面结构变化');
  const rows=[];for(const article of articles){const heading=article.match(/<h2\b[\s\S]*?<\/h2>/)?.[0]||'',id=heading.match(/href="\/([^"?#]+\/[^"?#]+)"/)?.[1],label=decode(article.replace(/<[^>]*>/g,' ')).replace(/\s+/g,' '),count=label.match(/([\d,]+)\s+stars this week/i)?.[1];if(id&&policy.repoPattern.test(id)&&count)rows.push({id:id.toLowerCase(),delta:Number(count.replace(/,/g,'')),metric:'github-trending',observedAt:now,periodStart:new Date(Date.parse(now)-7*DAY).toISOString(),periodEnd:now});}
  if(!rows.length)throw Error('GitHub Trending 未提供可识别的周增长');return rows;
}
function plainReadme(value){
 const text=value.replace(/<script\b[\s\S]*?<\/script>/gi,'').replace(/<style\b[\s\S]*?<\/style>/gi,'').replace(/<h([1-4])\b[^>]*>([\s\S]*?)<\/h\1>/gi,(_m,n,title)=>'\n'+'#'.repeat(Number(n))+' '+title.replace(/<[^>]+>/g,'')+'\n').replace(/!\[[^\]]*\]\([^)]*\)/g,'').replace(/<[^>]+>/g,'').replace(/\r\n/g,'\n');
 if(text.length<=6000)return text;
 const selected=[text.slice(0,2200)],headings=[...text.matchAll(/^#{1,4}\s+(.+)$/gm)];let size=2200;const used=new Set();
 // Reserve room for setup and actual use instead of letting a long sponsor or
 // prerequisite section consume the entire source window.
 for(const [pattern,budget]of [[/requirements|prerequisites|前置|依赖/i,700],[/install|set.?up|download|deploy|pick.an.agent|安装|下载|部署/i,1500],[/quick.?start|getting.?started|get.started|usage|how.to|creat(?:e|ing)|使用|入门|快速|示例/i,1400]]){
  let remaining=budget;
  for(let i=0;i<headings.length&&remaining>100;i++){const h=headings[i];if(h.index<2200||used.has(i)||!pattern.test(h[1]))continue;const end=headings[i+1]?.index||text.length,section=text.slice(h.index,Math.min(end,h.index+1000,h.index+remaining));if(section.trim().length<32)continue;selected.push(section);used.add(i);remaining-=section.length+2;size+=section.length+2;}
 }
 if(selected.length===1)return text.slice(0,6000);return selected.join('\n\n').slice(0,6000);
}

function categoryFor(repo){const s=(repo.full_name+' '+(repo.description||'')+' '+(repo.topics||[]).join(' ')).toLowerCase();const cats=[];
 for(const [name,re]of [['3D 与游戏',/\b(blender|3d|game|godot|threejs|three\.js)\b/],['设计与创意',/design|drawing|canvas|ui-ux|illustration|figma|shadcn|bootstrap/],['图像、视频与音频',/video|audio|image|diffusion|comfyui|youtube|yt-dlp|iptv/],['学习与教程',/awesome|tutorial|learn|course|interview|roadmap|book|algorithm|beginners|cs-notes/],['AI 与智能体',/\b(ai|llm|agent|gpt|claude|codex|model|skills|ollama|transformers|tensorflow)\b/],['数据与知识管理',/database|knowledge|note-taking|rag|vector|search|markitdown|graphify/],['效率与办公',/productivity|automation|workflow|office|self-hosted|selfhosted|n8n/],['系统与实用工具',/linux|system|terminal|proxy|vpn|scrcpy|rustdesk|powertoys|zsh|activation|v2ray|free-for-dev|freedomain/]])if(re.test(s))cats.push(name);
 return cats.length?cats.slice(0,3):['开发与编程'];}
function normalize(repo,editorial,readme,now){const custom=editorial[repo.full_name.toLowerCase()]||{},cats=custom.categories||categoryFor(repo),home=repo.homepage||'';let homepage='';try{homepage=policy.httpsUrl(home);}catch(_){}
 const item=enrich({id:repo.full_name.toLowerCase(),fullName:repo.full_name,url:'https://github.com/'+repo.full_name,homepage,stars:repo.stargazers_count,forks:repo.forks_count||0,archived:false,fork:false,description:(repo.description||'').slice(0,3000),summary:'',categories:cats,platforms:custom.platforms||['按官方说明'],readmeUrl:readme?.url||'https://github.com/'+repo.full_name+'#readme',readmeExcerpt:readme?.text||'',readmeFetchedAt:readme?.fetchedAt||null,language:repo.language||'未标注',license:repo.license?.spdx_id||'未标注',pushedAt:repo.pushed_at||now,checkedAt:now,topics:(repo.topics||[]).slice(0,50)});
 // Keep project-specific overrides when maintained, rather than replacing them with category boilerplate.
 for(const key of ['scenarios','usage','requirements','quickStart'])if(custom[key])item[key]=custom[key];
 return item;}
function metricFor(repo,snapshots,now,trending){const target=Date.parse(now)-policy.WEEK_MS,candidates=snapshots.filter(s=>Math.abs(Date.parse(s.at)-target)<=policy.SNAPSHOT_TOLERANCE_MS&&Number.isSafeInteger(s.stars?.[repo.id])&&s.stars[repo.id]>=0);candidates.sort((a,b)=>Math.abs(Date.parse(a.at)-target)-Math.abs(Date.parse(b.at)-target)||Date.parse(a.at)-Date.parse(b.at));if(candidates.length)return {delta:Math.max(0,repo.stars-candidates[0].stars[repo.id]),metric:'snapshot',observedAt:now,periodStart:candidates[0].at,periodEnd:now};return trending.find(x=>x.id===repo.id)||null;}
function guideTargets(items,metrics,pending={}){const eligible=new Set(items.map(i=>i.id));return [...new Set([...items].sort((a,b)=>b.stars-a.stars||a.id.localeCompare(b.id)).slice(0,policy.STAR_MAX).map(r=>r.id).concat(items.filter(r=>r.stars>policy.THRESHOLD&&metrics.get(r.id)).sort((a,b)=>metrics.get(b.id).delta-metrics.get(a.id).delta||b.stars-a.stars||a.id.localeCompare(b.id)).slice(0,policy.MAX).map(r=>r.id),Object.keys(pending).filter(id=>eligible.has(id))))];}
function guidePriorities(items,metrics,previous){
 const stars=[...items].sort((a,b)=>b.stars-a.stars||a.id.localeCompare(b.id)).slice(0,policy.STAR_MAX);
 const weekly=items.filter(r=>r.stars>policy.THRESHOLD&&metrics.get(r.id)).sort((a,b)=>metrics.get(b.id).delta-metrics.get(a.id).delta||b.stars-a.stars||a.id.localeCompare(b.id)).slice(0,policy.MAX);
 const prior={stars:new Map(previous?policy.starRows(previous).map(x=>[x.id,x]):[]),weekly:new Map(previous?.boards?.weekly?.map(x=>[x.id,x])||[])};
 // Keep the current edition's new entries prioritized during later daily runs,
 // rather than losing their priority immediately after publishing the edition.
 const priorities={};if(previous)for(const [kind,rows]of [['stars',stars],['weekly',weekly]])for(const item of rows)if(!prior[kind].has(item.id)||prior[kind].get(item.id).change===null)priorities[item.id]=1;
 for(const item of weekly.slice(0,30))priorities[item.id]=0;
 return priorities;
}
async function fetchEligibleRepositories(fetch, token) {
 const search = async (range, page) => {
  const query=encodeURIComponent('stars:'+range+' archived:false fork:false is:public');
  const data=JSON.parse((await fetch('https://api.github.com/search/repositories?q='+query+'&sort=stars&order=desc&per_page=100&page='+page,{token})).toString());
  if(data.incomplete_results||!Array.isArray(data.items)||!Number.isInteger(data.total_count)||data.total_count<0)throw Error('GitHub 搜索结果不完整，保留原榜单');
  return data;
 };
 const read = async (min,max) => {
  const range=max===undefined?'>'+(min-1):min+'..'+max;
  const first=await search(range,1);
  if(first.total_count>1000){
   const upper=max??first.items[0]?.stargazers_count;
   if(!Number.isSafeInteger(upper)||upper<=min)throw Error('同星级候选超出 GitHub 查询上限，保留原榜单');
   const middle=Math.floor((min+upper)/2);
   return (await read(middle+1,upper)).concat(await read(min,middle));
  }
  const rows=[...first.items];
  for(let page=2;page<=Math.ceil(first.total_count/100);page++)rows.push(...(await search(range,page)).items);
  if(rows.length<first.total_count)throw Error('候选采集不完整，保留原榜单');
  return rows;
 };
 const eligible = repos => repos.filter(r=>r.stargazers_count>policy.STAR_THRESHOLD&&!r.archived&&!r.fork&&!r.private&&!r.disabled);
 const upper = eligible(await read(policy.THRESHOLD+1));
 const lower = upper.length < policy.STAR_MAX ? eligible(await read(policy.STAR_THRESHOLD+1,policy.THRESHOLD)) : [];
 return [...new Map(upper.concat(lower).map(r=>[r.full_name.toLowerCase(),r])).values()];
}
function expandStars(items,previous,used) {
 const sorted=[...items].sort((a,b)=>b.stars-a.stars||a.id.localeCompare(b.id));
 const all=policy.boardRows(sorted,previous?policy.starRows(previous):[],null,policy.STAR_MAX);
 const byId=new Map(sorted.map(x=>[x.id,x]));
 const regular=all.filter(row=>byId.get(row.id).stars>policy.THRESHOLD);
 const stars=regular.slice(0,policy.MAX),rows=regular.slice(policy.MAX),lower=all.slice(regular.length);
 const base=new Set([...used,...stars.map(r=>r.id)]);
 return {stars,highStars:{limit:policy.STAR_MAX,rows,items:rows.filter(r=>!base.has(r.id)).map(r=>byId.get(r.id)),
  lowerTier:{thresholdExclusive:policy.STAR_THRESHOLD,rows:lower,items:lower.map(row=>byId.get(row.id))}}};
}
async function collect({directory,editorialFile,token='',publish=false,now=new Date().toISOString(),fetch=request,complete,aiConfig,aiKeys,maxGuideCompletions=6,retryPending=false}){
 if(!Number.isInteger(maxGuideCompletions)||maxGuideCompletions<0||maxGuideCompletions>1000)throw Error('单轮补全数量无效');
 await fs.mkdir(directory,{recursive:true});const read=async(name,fallback)=>{try{return JSON.parse(await fs.readFile(path.join(directory,name),'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}};
 const guideState=await read('github-hot-guide-state.json',newState());guideState.drafts??={};for(const [key,d]of Object.entries(guideState.drafts))if(!d?.savedAt||Date.parse(now)-Date.parse(d.savedAt)>7*DAY)delete guideState.drafts[key];
 const old=await read('github-hot.json',null),state=await read('github-hot-state.json',{snapshots:[],readmes:{}}),editorial=JSON.parse(await fs.readFile(editorialFile,'utf8'));if(old)policy.validateFeed(old);
 const eligible=await fetchEligibleRepositories(fetch,token);
 let trending=[],trendingError='';try{trending=parseTrending((await fetch('https://github.com/trending?since=weekly',{accept:'text/html'})).toString(),now);}catch(_){trendingError='GitHub 周榜暂不可用；只使用已积累的七天快照';}
 const snapshots=state.snapshots.filter(s=>Date.parse(now)-Date.parse(s.at)<45*DAY&&Date.parse(s.at)<Date.parse(now)-12*3600000);snapshots.push({at:now,stars:Object.fromEntries(eligible.map(r=>[r.full_name.toLowerCase(),r.stargazers_count]))});
 const beijing=new Date(Date.parse(now)+8*3600000),editionDate=beijing.toISOString().slice(0,10),monday=beijing.getUTCDay()===1,policyChanged=old&&(old.thresholdExclusive!==policy.THRESHOLD||old.maxItems!==policy.MAX||old.guidePolicyVersion!==3||(old.weeklyPolicyVersion||1)!==policy.WEEKLY_POLICY_VERSION);
 let editionId=editionDate;const sameDay=old?.editions.filter(e=>e.id.slice(0,10)===editionDate)||[];if(sameDay.length&&policyChanged){let revision=2;while(sameDay.some(e=>e.id===editionDate+'-r'+revision))revision++;editionId=editionDate+'-r'+revision;}
 const shouldPublish=(!old||publish||monday)&&(!sameDay.length||policyChanged);
 const rankingItems=eligible.map(r=>({id:r.full_name.toLowerCase(),stars:r.stargazers_count}));
 const metrics=new Map(rankingItems.filter(r=>r.stars>policy.THRESHOLD).map(r=>[r.id,metricFor(r,snapshots,now,trending)])),previous=old?.editions[0];
 const targets=guideTargets(rankingItems,metrics,guideState.pending),priorities=guidePriorities(rankingItems,metrics,previous);
 const targetIds=new Set(targets),readmeRepos=eligible.filter(r=>targetIds.has(r.full_name.toLowerCase()));
 let index=0,readmeFailures=0;const readmes=Object.fromEntries(Object.entries(state.readmes).filter(([id])=>Object.hasOwn(snapshots.at(-1).stars,id)));
 await Promise.all(Array.from({length:4},async()=>{for(;;){const r=readmeRepos[index++];if(!r)break;const id=r.full_name.toLowerCase(),cached=readmes[id];if(cached&&Date.parse(now)-Date.parse(cached.fetchedAt)<7*DAY)continue;try{const data=JSON.parse((await fetch('https://api.github.com/repos/'+r.full_name+'/readme',{token,maxBytes:1024*1024})).toString());if(data.encoding!=='base64'||typeof data.content!=='string')throw Error();readmes[id]={text:plainReadme(Buffer.from(data.content,'base64').toString('utf8')),url:data.html_url||'https://github.com/'+r.full_name+'#readme',fetchedAt:now};}catch(_){readmeFailures++;}}}));
 const allItems=eligible.map(r=>normalize(r,editorial,readmes[r.full_name.toLowerCase()],now));
 if(retryPending)for(const id of targets)if(guideState.pending[id])delete guideState.pending[id].nextAttemptAt;
 if(aiConfig===undefined){try{aiConfig=JSON.parse(await fs.readFile(path.join(directory,'github-hot-ai-config.json'),'utf8'));}catch(e){if(e.code!=='ENOENT')throw Error('中文补全服务配置异常');}}
 if(aiKeys===undefined){try{aiKeys=JSON.parse(process.env.COCKPIT_HOT_GUIDE_KEYS||'{}');}catch(_){throw Error('中文补全凭据配置异常');}}
 if(process.env.COCKPIT_GEMINI_API_KEY)aiKeys={...aiKeys,gemini:process.env.COCKPIT_GEMINI_API_KEY};
 const completer=complete||(aiConfig?.enabled&&Object.keys(aiKeys).length?createCompleter({providers:aiConfig.providers,keys:aiKeys,budget:guideState.budget,drafts:guideState.drafts}):undefined);
 const retainGuide = reviewedGuides(old);
 // Translate short descriptions before long guide retries can consume the daily budget.
 const intros = allItems.filter(item=>targetIds.has(item.id)&&!isReady(cachedGuide(item,guideState)))
   .map(item=>pendingItem(item,guideState.pending[item.id],now,policy.STAR_THRESHOLD)).filter(Boolean).map(retainGuide);
 await require('./github-hot-intros.cjs').prepareIntros(old,intros,
   !guideState.paused && maxGuideCompletions > 0 ? completer?.translateIntros : null);
 const introById = new Map(intros.map(item=>[item.id,item.introZh]));
 const prepared=await prepareGuides({items:allItems,targets,priorities,state:guideState,complete:completer,now,maxPerRun:maxGuideCompletions,checkpoint:value=>atomic(path.join(directory,'github-hot-guide-state.json'),value)});
 const preparedById = new Map(prepared.items.map(item => [item.id,item]));
 const items = allItems.flatMap(item => {
  const approved = preparedById.get(item.id);
  if (approved) return [approved];
  const pending = pendingItem(item,guideState.pending[item.id],now,policy.STAR_THRESHOLD);
  if(pending && introById.get(item.id)) pending.introZh=introById.get(item.id);
  return pending ? [retainGuide(pending)] : [];
 });
 const updateStatus=summarize(guideState,now);
 if (old) {
  old.guidePolicyVersion=3;old.updateStatus=updateStatus;old.generatedAt=now;
  const currentById = new Map(allItems.map(item => [item.id,item]));
  for (const edition of old.editions) {
   const update = item => {
    if (!isUnfinished(item)) return item;
    const ready = cachedGuide(currentById.get(item.id) || item,guideState);
    if (!isReady(ready)) return retainGuide(item);
    const { publication, previousGuide, introZh, ...replacement } = item;
    for (const key of ['description','readmeExcerpt','readmeUrl','readmeFetchedAt',...CONTENT]) replacement[key] = ready[key];
    return replacement;
   };
   edition.items = edition.items.map(update);
   if (edition.highStars) edition.highStars.items=edition.highStars.items.map(update);
   if (edition.highStars?.lowerTier) edition.highStars.lowerTier.items=edition.highStars.lowerTier.items.map(update);
   const records=policy.editionItems(edition);
   if (Number.isInteger(edition.guideReadyCount)) edition.guideReadyCount = records.filter(isReady).length;
   if (Number.isInteger(edition.guidePendingCount)) edition.guidePendingCount = records.filter(isUnfinished).length;
  }
  await atomic(path.join(directory,'github-hot.json'),policy.validateFeed(old));
 }
 await atomic(path.join(directory,'github-hot-guide-state.json'),guideState);
 await atomic(path.join(directory,'github-hot-state.json'),{snapshots,readmes});
 if(!shouldPublish||!items.length)return {published:false,candidates:allItems.length,ready:prepared.items.length,pending:prepared.pendingCount,completed:prepared.completed,reason:!items.length?'awaiting-complete-chinese-guides':'edition-preserved'};

 const weeklyItems=items.filter(r=>metrics.get(r.id)).sort((a,b)=>metrics.get(b.id).delta-metrics.get(a.id).delta||b.stars-a.stars||a.id.localeCompare(b.id)),weekly=policy.boardRows(weeklyItems,previous?.boards.weekly,r=>metrics.get(r.id));
 const {stars,highStars}=expandStars(items,previous,weekly.map(row=>row.id));
 const used=new Set([...stars,...weekly].map(r=>r.id)),edition={id:editionId,thresholdExclusive:policy.THRESHOLD,publishedAt:now,windowStart:new Date(Date.parse(now)-7*DAY).toISOString(),windowEnd:now,candidateCount:allItems.length,guideReadyCount:items.filter(isReady).length,guidePendingCount:prepared.pendingCount,coverage:'高星榜收录 Star > '+policy.STAR_THRESHOLD+' 的公开仓库，周榜仍要求 Star > '+policy.THRESHOLD+'。两榜均排除 Fork 和归档仓库。高星榜最多 '+policy.STAR_MAX+' 项，周榜最多 '+policy.MAX+' 项，不足显示实际数量。原文更新后，已核对的中文导读保留供参考。周热榜只包含可验证七天增长的项目，不代表 GitHub 官方全球 Top'+policy.MAX+'。',weeklyNote:'周增长优先使用最接近七天的真实 Star 快照，允许采集时刻偏差 ±12 小时，并逐项展示实际起止时间；净增下降按 0 展示。缺少合格快照时采用 GitHub 周榜页面的 stars this week。'+(trendingError?' '+trendingError:'')+(readmeFailures?' 部分 README 暂不可用，保留原文入口。':''),items:items.filter(r=>used.has(r.id)),boards:{stars,weekly},highStars};
 const feed={schemaVersion:1,guidePolicyVersion:3,weeklyPolicyVersion:policy.WEEKLY_POLICY_VERSION,updateStatus,thresholdExclusive:policy.THRESHOLD,maxItems:policy.MAX,generatedAt:now,editions:[edition,...(old?.editions||[]).map(e=>({...e,thresholdExclusive:e.thresholdExclusive??old.thresholdExclusive}))].slice(0,12)};policy.validateFeed(feed);assertPublished(feed);
 await atomic(path.join(directory,'github-hot.json'),feed);return {published:true,candidates:allItems.length,stars:policy.starRows(edition).length,weekly:weekly.length,ready:prepared.items.length,pending:prepared.pendingCount,completed:prepared.completed,readmeFailures};
}
async function atomic(file,value){
 const pending=file+'.tmp';
 await fs.writeFile(pending,JSON.stringify(value,null,2)+'\n');
 for(let attempt=0;;attempt++){
  try{await fs.rename(pending,file);return;}
  catch(error){
   if(attempt>=6||!['EPERM','EACCES','EBUSY'].includes(error.code))throw error;
   await new Promise(resolve=>setTimeout(resolve,20*2**attempt));
  }
 }
}
module.exports={collect,parseTrending,metricFor,normalize,categoryFor,request,plainReadme,guideTargets,guidePriorities,fetchEligibleRepositories,expandStars};
if(require.main===module){const args=process.argv.slice(2),value=key=>args[args.indexOf(key)+1];collect({directory:path.resolve(args.includes('--directory')?value('--directory'):'catalog/github-hot-data'),editorialFile:path.resolve(args.includes('--editorial')?value('--editorial'):'catalog/github-hot-editorial.json'),token:process.env.GITHUB_TOKEN||'',publish:args.includes('--publish'),retryPending:args.includes('--retry-guides'),maxGuideCompletions:args.includes('--collect-only')?0:6}).then(result=>console.log(JSON.stringify(result))).catch(error=>{console.error(error.message);process.exitCode=1;});}
