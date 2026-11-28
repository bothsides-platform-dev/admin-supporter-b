import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {digest,fail,transaction} from './common.js';
import {active,billingOrg,debitLots,monthlyCredits} from './billing-store.js';
import {restoreCredits} from './billing-refunds.js';
import {probeVideo,supportedVideoSource} from './video-probe.js';

const tables={clip:'video_clips',analysis:'video_analyses',scenes:'video_scene_jobs'};
export function initVideoBilling(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS video_billing_jobs(job TEXT PRIMARY KEY,ws TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, fingerprint TEXT NOT NULL, spec TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS video_billing_lookup ON video_billing_jobs(ws,kind,fingerprint);
    CREATE TABLE IF NOT EXISTS video_billing_requests(ws TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,kind TEXT NOT NULL,request TEXT NOT NULL,
      input TEXT NOT NULL,job TEXT NOT NULL REFERENCES video_billing_jobs(job) ON DELETE CASCADE,PRIMARY KEY(ws,kind,request));
    CREATE TABLE IF NOT EXISTS video_billing_reuse(job TEXT PRIMARY KEY REFERENCES video_billing_jobs(job) ON DELETE CASCADE,media TEXT NOT NULL,timings TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS video_billing_parts(job TEXT NOT NULL REFERENCES video_billing_jobs(job) ON DELETE CASCADE,
      stage TEXT NOT NULL,receipt TEXT NOT NULL,speech TEXT NOT NULL,PRIMARY KEY(job,stage));
    CREATE TABLE IF NOT EXISTS video_billing_speech(job TEXT NOT NULL REFERENCES video_billing_jobs(job) ON DELETE CASCADE,
      hash TEXT NOT NULL,PRIMARY KEY(job,hash));
    CREATE TABLE IF NOT EXISTS video_billing_narrations(project TEXT NOT NULL REFERENCES video_projects(id) ON DELETE CASCADE, voice TEXT NOT NULL,PRIMARY KEY(project,voice));
    CREATE TABLE IF NOT EXISTS video_billing_durations(media TEXT PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,seconds REAL NOT NULL);`);
}
export function videoPlan(ctx){
  return ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='billing_org'").get() && billingOrg(ctx);
}
export function analysisCredits(seconds){
  // One video frame of tolerance handles muxer rounding immediately after a whole minute.
  return 10+Math.max(1,Math.ceil((seconds-1/30)/60));
}
export const renderCredits=seconds=>seconds>90?10:5;
export async function analysisDuration(ctx){
  if(!videoPlan(ctx)?.enrolled) return 0;
  const {db,workspaceId}=ctx,id=typeof ctx.body.sourceId==='string'?ctx.body.sourceId:'';
  const src=db.prepare('SELECT id,mime,name FROM media WHERE workspace_id=? AND id=?').get(workspaceId,id);
  if(!src || !supportedVideoSource(src))fail(404,'이 워크스페이스의 원본 영상을 선택하세요.');
  const cached=db.prepare('SELECT seconds FROM video_billing_durations WHERE media=?').get(id);
  if(cached)return cached.seconds;
  let info;
  try{info=await probeVideo(join(ctx.dataDir,'media',id));}catch(e){fail(422,e.message);}
  if(!db.prepare('SELECT id FROM media WHERE workspace_id=? AND id=?').get(workspaceId,id))fail(404,'원본 영상이 삭제되었습니다.');
  db.prepare('INSERT OR IGNORE INTO video_billing_durations VALUES(?,?)').run(id,info.duration);
  return info.duration;
}
export function speechKey(ws,config,voice,script){
  return digest(JSON.stringify([ws,config.base,config.model,voice,script]));
}
export function sceneSpec(ctx,p,config){
  const inputs=new Map();let seconds=0;
  for(const s of p.scenes){
    const spoken=p.voice!=='none' && s.script && config;
    seconds+=s.duration!==null && s.duration!==undefined?Math.ceil(s.duration*30-1e-8)/30:spoken?60:Math.max(2,s.textEnd||s.textAt+1);
    if(spoken)inputs.set(speechKey(ctx.workspaceId,config,p.voice,s.script),Math.min(5,Math.max(1,Math.ceil([...s.script].length/100))));
  }
  return {project:p.id,voice:p.voice,speech:[...inputs],seconds,variable:p.scenes.some(s=>s.duration==null && s.script && p.voice!=='none'),
    cacheKey:digest(JSON.stringify([p.id,p.voice,p.scenes,config?.model||'',config?.base||''])),
    identity:[p.id,p.version,p.title,p.voice,p.scenes,config?.model||'',config?.base||'']};
}
function findOutput(ctx,kind,spec) {
  const t=tables[kind], hasOutput=kind==='analysis'?"t.status='done'":"(t.status='done' AND t.result_id IS NOT NULL)";
  return ctx.db.prepare(`SELECT t.id,t.status FROM video_billing_jobs b JOIN ${t} t ON t.id=b.job AND t.workspace_id=b.ws
    WHERE b.ws=? AND b.kind=? AND b.fingerprint=? AND (${hasOutput} OR t.status IN ('queued','running')) ORDER BY t.created DESC LIMIT 1`).get(ctx.workspaceId,kind,digest(JSON.stringify(spec.identity)));
}
function fees(ctx,kind,spec){
  const b=videoPlan(ctx);
  const speech=new Map((spec.speech||[]).filter(([hash])=>!ctx.db.prepare('SELECT 1 FROM video_speech_cache WHERE workspace_id=? AND hash=? AND audio IS NOT NULL').get(ctx.workspaceId,hash)));
  const full=speech.size>0 && !ctx.db.prepare('SELECT 1 FROM video_billing_narrations WHERE project=? AND voice=?').get(spec.project,spec.voice);
  return {managed:!!b?.enrolled,tracking:spec.trackSeconds?5*Math.ceil(spec.trackSeconds/60):0,render:kind==='analysis'?0:renderCredits(spec.seconds),analysis:kind==='analysis'?analysisCredits(spec.seconds):0,
    voice:full?5:[...speech.values()].reduce((a,v)=>a+v,0),full,speech:[...speech],variable:!!spec.variable};
}
function reusableScenes(ctx,spec){
  if(!spec.cacheKey)return null;
  return ctx.db.prepare(`SELECT j.result_id media,j.timings FROM video_billing_jobs b JOIN video_scene_jobs j ON j.id=b.job JOIN media m ON m.id=j.result_id AND m.workspace_id=j.workspace_id
    WHERE b.ws=? AND b.kind='scenes' AND json_extract(b.spec,'$.cacheKey')=? AND j.status='done' LIMIT 1`).get(ctx.workspaceId,spec.cacheKey);
}
function inputFingerprint(ctx){
  return digest(JSON.stringify(Object.entries(ctx.body).filter(([k])=>!['requestId','maxCredits'].includes(k)).sort(([a],[b])=>a.localeCompare(b))));
}
export function replayVideo(ctx,kind){
  if(ctx.quoteOnly)return null;
  const r=ctx.db.prepare('SELECT job,input FROM video_billing_requests WHERE ws=? AND kind=? AND request=?').get(ctx.workspaceId,kind,ctx.body.requestId);
  if(r && r.input!==inputFingerprint(ctx))fail(409,'같은 영상 요청의 내용이 변경되었습니다.');
  return r?.job;
}
export function rememberVideo(ctx,kind,job){
  ctx.db.prepare('INSERT OR IGNORE INTO video_billing_requests VALUES(?,?,?,?,?)').run(ctx.workspaceId,kind,ctx.body.requestId,inputFingerprint(ctx),job);
  return {id:job};
}
export function videoEstimate(ctx,kind,spec) {
  const existing=findOutput(ctx,kind,spec), f=fees(ctx,kind,spec);
  if(existing || reusableScenes(ctx,spec) || !f.managed)f.render=f.analysis=f.voice=f.tracking=0;
  return {managed:f.managed,render:f.render,analysis:f.analysis,voice:f.voice,tracking:f.tracking,total:f.render+f.analysis+f.voice+f.tracking,maximum:f.variable,existing:existing?.id};
}
export function registerVideo(ctx,kind,id,spec) {
  ctx.db.prepare('INSERT INTO video_billing_jobs VALUES(?,?,?,?,?)').run(id,ctx.workspaceId,kind,digest(JSON.stringify(spec.identity)),JSON.stringify({...spec,identity:undefined}));
  reserveVideo(ctx,id);
}
function requirePlan(b){
  if(!['creator','pro','team'].includes(active(b).plan))fail(402,'영상 제작은 Creator 이상 콘텐츠 플랜에서 이용할 수 있습니다.');
}
export function reserveVideo(ctx,id){
  const {db}=ctx,meta=db.prepare('SELECT * FROM video_billing_jobs WHERE job=? AND ws=?').get(id,ctx.workspaceId);
  const b=videoPlan(ctx);
  if(meta){
    const cached=reusableScenes(ctx,JSON.parse(meta.spec));
    db.prepare('DELETE FROM video_billing_reuse WHERE job=?').run(id);
    if(cached){
      if(b?.enrolled)requirePlan(b);
      db.prepare('INSERT INTO video_billing_reuse VALUES(?,?,?)').run(id,cached.media,cached.timings);return;
    }
  }
  if(!b?.enrolled)return;
  if(!meta) fail(409,'이전 작업은 새 요청을 만들어 현재 비용을 확인하세요.');
  requirePlan(b);
  const spec=JSON.parse(meta.spec), f=fees(ctx,meta.kind,spec);
  const total=f.render+f.analysis+f.voice+f.tracking;
  if(ctx.body?.maxCredits!==undefined && (!Number.isSafeInteger(ctx.body.maxCredits) || ctx.body.maxCredits<total))fail(409,'작업 비용이 변경되었습니다. 다시 확인하세요.');
  monthlyCredits(db,b);
  db.prepare('DELETE FROM video_billing_speech WHERE job=?').run(id);
  for(const [stage,cost,action] of [['render',f.render,'영상 렌더'],['tracking',f.tracking,'영상 화자 따라가기'],['analysis',f.analysis,'원본 영상 분석'],['voice',f.voice,'영상 내레이션']]){
    if(!cost)continue;
    const allocation=debitLots(db,b.org,cost),receipt=randomUUID();
    db.prepare("INSERT INTO billing_uses VALUES(?,?,?,?,?,?,?,?,?,'video_pending',NULL,?)").run(receipt,b.org,ctx.workspaceId,ctx.user?.id||null,'video:'+receipt,meta.fingerprint,action,cost,JSON.stringify(allocation),Date.now());
    db.prepare('INSERT OR REPLACE INTO video_billing_parts VALUES(?,?,?,?)').run(id,stage,receipt,JSON.stringify({full:f.full,speech:f.speech}));
  }
}
export function canRunVideo(ctx,job){
  const b=videoPlan({...ctx,workspaceId:job.workspace_id});
  if(!b?.enrolled)return;
  requirePlan(b);
  if(ctx.db.prepare('SELECT 1 FROM video_billing_reuse WHERE job=?').get(job.id))return;
  if(!ctx.db.prepare("SELECT 1 FROM video_billing_parts p JOIN billing_uses u ON u.id=p.receipt WHERE p.job=? AND u.org=? AND u.state='video_pending'").get(job.id,b.org))
    fail(409,'현재 조직에서 승인된 영상 크레딧이 없습니다. 비용을 확인하고 새 작업을 요청하세요.');
}
export function producedSpeech(db,id,attempt,hash){
  if(db.prepare("SELECT 1 FROM video_scene_jobs WHERE id=? AND status='running' AND attempt_id=?").get(id,attempt)
    && db.prepare('SELECT 1 FROM video_billing_jobs WHERE job=?').get(id))
    db.prepare('INSERT OR IGNORE INTO video_billing_speech VALUES(?,?)').run(id,hash);
}
function settlePart(db,row,amount,reason){
  if(row.state!=='video_pending')return;
  const retained=[];let remain=amount;
  for(const [lot,held] of JSON.parse(row.allocation)){
    const kept=Math.min(held,remain);
    if(kept)retained.push([lot,kept]);
    if(kept<held)restoreCredits(db,lot,held-kept);
    remain-=kept;
  }
  db.prepare('UPDATE billing_uses SET cost=?,allocation=?,state=?,result=? WHERE id=?').run(amount,JSON.stringify(retained),amount?'done':'refunded',JSON.stringify({reserved:row.cost,charged:amount,refunded:row.cost-amount,reason}),row.id);
}
function finishNarration(db,meta,p,reason){
  const spec=JSON.parse(meta.spec),cfg=JSON.parse(p.speech);
  const produced=new Set(db.prepare('SELECT hash FROM video_billing_speech WHERE job=?').all(meta.job).map(r=>r.hash));
  const allReady=spec.speech.every(([hash])=>db.prepare('SELECT 1 FROM video_speech_cache WHERE workspace_id=? AND hash=? AND audio IS NOT NULL').get(meta.ws,hash));
  if(allReady)db.prepare('INSERT OR IGNORE INTO video_billing_narrations VALUES(?,?)').run(spec.project,spec.voice);
  // A completed initial script is one stage. Edited scenes are separate, reusable assets.
  const cost=cfg.full?(allReady && produced.size?5:0):cfg.speech.reduce((sum,[hash,cost])=>sum+(produced.has(hash)?cost:0),0);
  settlePart(db,p,Math.min(p.cost,cost),reason);
}
export function finishVideoBilling(db,id,ok,duration,reason=ok?'완료':'실패'){
  const meta=db.prepare('SELECT * FROM video_billing_jobs WHERE job=?').get(id);
  if(!meta || !db.prepare("SELECT 1 FROM sqlite_master WHERE name='billing_uses'").get())return;
  for(const row of db.prepare("SELECT u.*,p.stage,p.speech FROM video_billing_parts p JOIN billing_uses u ON u.id=p.receipt WHERE p.job=? AND u.state='video_pending'").all(id)){
    if(row.stage==='voice')finishNarration(db,meta,row,reason);
    else settlePart(db,row,ok?(row.stage==='render'?Math.min(row.cost,renderCredits(duration)):row.cost):0,reason);
  }
}
export function cancelVideo(ctx,kind,id){
  if(!Object.hasOwn(tables,kind))fail(404,'영상 작업을 찾을 수 없습니다.');
  if(ctx.role==='client')fail(403,'영상 작업을 취소할 권한이 없습니다.');
  transaction(ctx.db,()=>{
    const db=ctx.db,t=tables[kind],row=db.prepare('SELECT status FROM '+t+' WHERE workspace_id=? AND id=?').get(ctx.workspaceId,id);
    if(!row)fail(404,'영상 작업을 찾을 수 없습니다.');
    if(row.status==='cancelled')return;
    if(!['queued','running'].includes(row.status))fail(409,'대기 중이거나 진행 중인 작업만 취소할 수 있습니다.');
    db.prepare("UPDATE "+t+" SET status='cancelled',error='',progress=0,lease_until=NULL WHERE id=?").run(id);
    finishVideoBilling(db,id,false,0,'취소');
  });
}

export function retryEstimate(ctx,id){
  const meta=ctx.db.prepare('SELECT kind,spec FROM video_billing_jobs WHERE ws=? AND job=?').get(ctx.workspaceId,id);
  if(!meta)fail(404,'현재 비용을 확인할 수 없는 이전 작업입니다. 새 작업을 선택하세요.');
  return videoEstimate(ctx,meta.kind,JSON.parse(meta.spec));
}
