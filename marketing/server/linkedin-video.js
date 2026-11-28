import { randomUUID } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { join } from 'node:path';
import { fail, transaction } from './common.js';
import { probeVideo } from './video-probe.js';
import { billingAllows } from './billing-store.js';

const rest='https://api.linkedin.com/rest/';
const day=86400000;
const validVideo=(v)=>typeof v==='string' && /^urn:li:video:[A-Za-z0-9_-]+$/.test(v);
const validPost=(v)=>typeof v==='string' && /^urn:li:(?:share|ugcPost):[0-9]+$/.test(v);
export function linkedinVideoSize(size){return Number.isSafeInteger(size) && size>=75000 && size<=5_000_000_000;}
export function initLinkedInVideos(db){
  db.exec(`CREATE TABLE IF NOT EXISTS linkedin_video_jobs(id TEXT PRIMARY KEY,post TEXT NOT NULL,account TEXT NOT NULL,ws TEXT NOT NULL,author TEXT NOT NULL,file TEXT NOT NULL,payload TEXT NOT NULL,
    stage TEXT NOT NULL DEFAULT 'new',urn TEXT NOT NULL DEFAULT '',session TEXT NOT NULL DEFAULT '{}',parts TEXT NOT NULL DEFAULT '[]',remote TEXT NOT NULL DEFAULT '',message TEXT NOT NULL DEFAULT '',
    created INTEGER NOT NULL,lease INTEGER NOT NULL DEFAULT 0,claim TEXT NOT NULL DEFAULT '', UNIQUE(post,account),FOREIGN KEY(post,account) REFERENCES deliveries(post_id,account_id) ON DELETE CASCADE);`);
}
function uploadParts(value,size){
  if(!validVideo(value?.video) || typeof value.uploadToken!=='string' || !Array.isArray(value.uploadInstructions) || !value.uploadInstructions.length || value.uploadInstructions.length>1500) fail(409,'LinkedIn 영상 업로드 세션을 확인할 수 없습니다.');
  let start=0;
  return value.uploadInstructions.map((row,index)=>{
    const u=URL.parse(row.uploadUrl || ''),end=row.lastByte;
    if(!u || u.protocol!=='https:' || u.username || u.password || u.port || !/^(?:[\w-]+\.)*linkedin\.com$/.test(u.hostname) || !u.pathname.startsWith('/dms-uploads/') || row.firstByte!==start || start>=size || !Number.isSafeInteger(end) || end<start || (index===value.uploadInstructions.length-1 && end<size-1)) fail(409,'LinkedIn 영상 조각의 주소 또는 바이트 범위가 올바르지 않습니다.');
    const part={url:u.href,start,end:Math.min(end+1,size)};start=part.end;return part;
  });
}
function packet(auth,body){return {method:'POST',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify(body)};}
async function call(ctx,url,options){
  const res=await ctx.request(url,{...options,redirect:'error',signal:AbortSignal.timeout(120000)});
  if(!res.ok){
    await res.body?.cancel();
    const error=new Error('LinkedIn 영상 요청이 거절되었습니다 (HTTP '+res.status+').');
    error.providerStatus=res.status;
    error.definite=res.status>=400&&res.status<500&&![408,429].includes(res.status);
    throw error;
  }
  return res;
}
async function readback(ctx,job,auth){
  if(ctx.env.LINKEDIN_POST_READBACK!=='1') return {status:'unknown',message:'원래 LinkedIn 계정에서 게시 여부를 확인하세요. 작성자 게시물 조회 권한이 필요합니다.'};
  let start=0;
  for(let n=0;n<5;n++){
    const u=new URL(rest+'posts');u.search=new URLSearchParams({q:'author',author:job.author,sortBy:'LAST_MODIFIED',count:'100',start:String(start)});
    const p=await (await call(ctx,u,{headers:auth})).json();
    if(!Array.isArray(p.elements)) throw Error('게시물 목록을 확인할 수 없습니다.');
    const result=p.elements.find(row=>validPost(row.id) && row.author===job.author && row.lifecycleState==='PUBLISHED' && row.content?.media?.id===job.urn);
    if(result)return {status:'sent',id:result.id,message:''};
    if(!p.paging?.links?.some(l=>l.rel==='next')) break;
    if(p.paging.start!==start || !Number.isSafeInteger(p.paging.count) || p.paging.count<1) break;
    start+=p.paging.count;
  }
}

function pending(receipt,message){return {status:'processing',id:receipt,message};}
export async function advanceLinkedInVideo(ctx,account,auth,receipt){
  const {db}=ctx, id=receipt.slice('li-video:'.length), claim=randomUUID(), now=Date.now();
  const waiting=(s)=>pending(receipt,s);
  const job=db.prepare(`UPDATE linkedin_video_jobs SET claim=?,lease=? WHERE id=? AND account=? AND ws=? AND lease<=? AND EXISTS(SELECT 1 FROM social_accounts a JOIN posts p ON p.workspace_id=a.workspace_id WHERE a.id=linkedin_video_jobs.account AND p.id=linkedin_video_jobs.post AND a.workspace_id=linkedin_video_jobs.ws) RETURNING *`).get(claim,now+180000,id,account.id,account.workspace_id,now);
  if(!job){
    if(db.prepare('SELECT 1 FROM linkedin_video_jobs WHERE id=? AND account=? AND ws=?').get(id,account.id,account.workspace_id))return waiting('LinkedIn 영상 작업을 확인하고 있습니다.');
    return {status:'unknown',id:null,message:'이 워크스페이스의 LinkedIn 영상 작업을 찾을 수 없습니다.'};
  }
  const initialStage=job.stage;
  const update=(fields)=>{
    const keys=Object.keys(fields);
    if(!db.prepare('UPDATE linkedin_video_jobs SET '+keys.map(k=>k+'=?').join(',')+',lease=? WHERE id=? AND claim=?').run(...Object.values(fields),Date.now()+180000,id,claim).changes)throw Error('영상 작업 잠금이 바뀌었습니다.');
    Object.assign(job,fields);
  };
  const done=(status,remote,message='')=>{update({stage:status,remote:remote||'',message,session:'{}',parts:'[]'});return {status,id:remote||null,message};};
  try{
    if(['sent','failed','unknown'].includes(job.stage))return {status:job.stage,id:job.remote||null,message:job.message};
    if(now-job.created>day)return done(job.stage==='posting'?'unknown':'failed',null,'LinkedIn 영상 작업 유효 시간이 지났습니다. 채널의 게시 결과를 확인하세요.');
    if(job.stage==='posting'){
      const found=await readback(ctx,job,auth);
      return found?done(found.status,found.id,found.message):waiting('LinkedIn의 최종 게시물 ID를 확인하고 있습니다.');
    }
    if(/^urn:li:organization:/.test(job.author) && ctx.env.LINKEDIN_ORGANIZATIONS!=='1')return done('failed',null,'회사 페이지 발행이 비활성화되었습니다.');
    const asset=db.prepare('SELECT size,mime FROM media WHERE id=? AND workspace_id=?').get(job.file,job.ws);
    if(!asset || asset.mime!=='video/mp4' || !linkedinVideoSize(asset.size))return done('failed',null,'워크스페이스의 MP4 원본 영상을 확인할 수 없습니다.');
    if(job.stage==='new' || job.stage==='upload'){
      const path=join(ctx.dataDir,'media',job.file);
      const file=await openAsBlob(path,{type:'video/mp4'});
      if(file.size!==asset.size || Buffer.from(await file.slice(4,8).arrayBuffer()).toString()!=='ftyp')return done('failed',null,'MP4 파일 크기 또는 형식이 저장된 원본과 다릅니다.');
      if(job.stage==='new'){
        let info;try{info=await probeVideo(path);}catch(error){return done('failed',null,error.message);}
        if(info.duration<2.99 || info.duration>900.01)return done('failed',null,'LinkedIn 영상은 3초 이상 15분 이하로 선택하세요.');
        const {value}=await (await call(ctx,rest+'videos?action=initializeUpload',packet(auth,{initializeUploadRequest:{owner:job.author,fileSizeBytes:asset.size,uploadCaptions:false,uploadThumbnail:false}}))).json();
        const ranges=uploadParts(value,asset.size);
        update({stage:'upload',urn:value.video,session:JSON.stringify({ranges,token:value.uploadToken,expires:value.uploadUrlsExpireAt}),parts:'[]'});
      }
      const {ranges,expires}=JSON.parse(job.session),tags=JSON.parse(job.parts);
      if(expires!=null && Number(expires)<=Date.now()){update({stage:'new',urn:'',session:'{}',parts:'[]'});return waiting('LinkedIn 영상 업로드 주소를 새로 받습니다.');}
      for(let i=tags.length;i<ranges.length;i++){
        const range=ranges[i];const res=await call(ctx,range.url,{method:'PUT',headers:{'Content-Type':'application/octet-stream'},body:file.slice(range.start,range.end)});
        const etag=res.headers.get('etag')?.replace(/^"(.*)"$/,'$1');await res.body?.cancel();
        if(!etag || etag.length>8192)return done('failed',null,'LinkedIn에서 업로드한 조각의 ETag를 받지 못했습니다.');
        tags.push(etag);update({parts:JSON.stringify(tags)});
      }
      update({stage:'finish'});
    }
    let shouldFinish=job.stage==='finish';
    if(job.stage==='processing'){
      const v=await (await call(ctx,rest+'videos/'+encodeURIComponent(job.urn),{headers:auth})).json();
      if(v.id!==job.urn || (v.owner && v.owner!==job.author))return done('failed',null,'LinkedIn 영상의 소유자 또는 ID가 일치하지 않습니다.');
      if(v.status==='PROCESSING_FAILED')return done('failed',null,'LinkedIn에서 영상을 처리하지 못했습니다.');
      if(v.status==='AVAILABLE')update({stage:'ready',session:'{}',parts:'[]'});
      else if(v.status==='WAITING_UPLOAD')shouldFinish=true;
      else return waiting('LinkedIn에서 영상을 처리하고 있습니다.');
    }
    if(shouldFinish){
      update({stage:'processing'});
      const res=await call(ctx,rest+'videos?action=finalizeUpload',packet(auth,{finalizeUploadRequest:{video:job.urn,uploadToken:JSON.parse(job.session).token,uploadedPartIds:JSON.parse(job.parts)}}));await res.body?.cancel();
      return waiting('LinkedIn에서 영상을 처리하고 있습니다.');
    }
    if(job.stage==='ready'){
      if(!billingAllows(db,account.workspace_id,'publish'))return done('failed',null,'현재 플랜에서는 LinkedIn 영상을 발행할 수 없습니다.');
      const payload={...JSON.parse(job.payload),content:{media:{id:job.urn}}};
      update({stage:'posting'});
      const res=await call(ctx,rest+'posts',packet(auth,payload));
      const postId=res.headers.get('x-restli-id');await res.body?.cancel();
      if(validPost(postId))return done('sent',postId);
      return waiting('LinkedIn 게시물 ID를 확인하고 있습니다.');
    }
  } catch(error){
    if(job.stage==='posting' && initialStage==='posting')return error.definite ? done('unknown',null,'LinkedIn 게시물 조회 권한을 확인하세요. 원래 계정에서 게시 여부를 확인하세요.') : waiting('LinkedIn 게시 결과를 다시 확인합니다.');
    if(error.definite || error.status===409)return done('failed',null,error.message);
    return waiting(job.stage==='posting'?'LinkedIn 게시 응답을 확인하고 있습니다.':'LinkedIn 영상 업로드 상태를 다시 확인합니다.');
  }finally{db.prepare('UPDATE linkedin_video_jobs SET lease=0,claim=\'\' WHERE id=? AND claim=?').run(id,claim);}
}

export async function publishLinkedInVideo(ctx,account,auth,author,item,payload){
  const {db,postId}=ctx;
  const id=transaction(db,()=>{
    const old=db.prepare('SELECT id FROM linkedin_video_jobs WHERE post=? AND account=? AND ws=?').get(postId,account.id,account.workspace_id);
    const id=old?.id || randomUUID();
    if(!old)db.prepare('INSERT INTO linkedin_video_jobs(id,post,account,ws,author,file,payload,created) VALUES(?,?,?,?,?,?,?,?)').run(id,postId,account.id,account.workspace_id,author,item.id,JSON.stringify(payload),Date.now());
    if(!db.prepare("UPDATE deliveries SET external_id=?,updated=? WHERE post_id=? AND account_id=? AND status='sending'").run('li-video:'+id,Date.now(),postId,account.id).changes)fail(409,'LinkedIn 영상 발행 작업 상태가 변경되었습니다.');
    return id;
  });
  const receipt='li-video:'+id;
  const outcome=await advanceLinkedInVideo(ctx,account,auth,receipt);
  if(outcome.status==='sent')return outcome.id;
  if(outcome.status==='failed')fail(409,outcome.message);
  throw Object.assign(new Error(outcome.message),{pendingVideo:true,receipt});
}
