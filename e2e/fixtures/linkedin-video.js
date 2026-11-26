import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../../server/app.js';
import { seal } from '../../server/social.js';

export async function linkedVideoFixture(){
  const dir=await mkdtemp(join(tmpdir(),'linkedin-video-'));
  const path=join(dir,'sample.mp4');execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=size=320x240:rate=15','-t','4','-c:v','mpeg4','-q:v','2',path]);
  const bytes=await readFile(path);assert.ok(bytes.length>75000);
  const state={sessions:0,status:'AVAILABLE',accepted:[],attempts:[],uploaded:[],finalized:[],readback:[],ig:[],comments:[],errors:[]};
  const env={LINKEDIN_CLIENT_ID:'id',LINKEDIN_CLIENT_SECRET:'fixture',LINKEDIN_ORGANIZATIONS:'1',LINKEDIN_POST_READBACK:'1'};
  async function remote(raw,init){try{
    const u=new URL(raw), auth=init.headers.Authorization, payload=typeof init.body==='string'?JSON.parse(init.body):null;
    if(u.hostname==='graph.facebook.com'){
      if(u.pathname.endsWith('/media')){const data=Object.fromEntries(init.body);state.ig.push(data);return Response.json({id:String(500+state.ig.length)});}
      if(u.pathname.endsWith('/media_publish'))return Response.json({id:'600'});
      return Response.json({status_code:'FINISHED'});
    }
    if(u.hostname==='www.linkedin.com'){
      assert.ok(!auth);assert.equal(init.headers['Content-Type'],'application/octet-stream');assert.equal(init.redirect,'error');
      const [s,i]=u.pathname.split('/').slice(-2).map(Number);const part=Buffer.from(await init.body.arrayBuffer());assert.deepEqual(part,bytes.subarray(i*60000,(i+1)*60000));state.uploaded.push([s,i,part.length]);
      if(state.interruptPart===i){delete state.interruptPart;return Response.json({}, {status:503});}
      return new Response(null,{headers:{etag:'"slice-'+s+'-'+i+'"'}});
    }
    assert.equal(u.hostname,'api.linkedin.com');assert.ok(auth.startsWith('Bearer token-'));assert.ok(init.headers['Linkedin-Version']);
    if(u.searchParams.get('action')==='initializeUpload'){
      const s=++state.sessions, input=payload.initializeUploadRequest;assert.equal(input.fileSizeBytes,bytes.length);const ranges=Array.from({length:Math.ceil(bytes.length/60000)},(_,i)=>({uploadUrl:(state.badHost?'https://other.example':'https://www.linkedin.com')+'/dms-uploads/'+s+'/'+i,firstByte:i*60000,lastByte:(i+1)*60000-1}));
      return Response.json({value:{video:'urn:li:video:asset'+s,uploadToken:'s-'+s,uploadUrlsExpireAt:Date.now()+1800000,uploadInstructions:ranges}});
    }
    if(u.searchParams.get('action')==='finalizeUpload'){
      const v=payload.finalizeUploadRequest,s=Number(v.video.split('asset')[1]);assert.deepEqual(v.uploadedPartIds,Array.from({length:Math.ceil(bytes.length/60000)},(_,i)=>'slice-'+s+'-'+i));assert.equal(v.uploadToken,'s-'+s);state.finalized.push(s);return new Response(null,{status:200});
    }
    if(u.pathname.startsWith('/rest/videos/'))return Response.json({status:state.status,id:decodeURIComponent(u.pathname.split('/').at(-1)),owner:auth==='Bearer token-org'?'urn:li:organization:101':'urn:li:person:person-id'});
    if(u.pathname.startsWith('/rest/socialActions/') && init.method==='POST'){
      state.comments.push({on:decodeURIComponent(u.pathname.split('/')[3]),...payload});
      return new Response(null,{status:201,headers:{'x-restli-id':'urn:li:comment:'+state.comments.length}});
    }
    if(u.pathname==='/rest/posts' && init.method==='POST'){
      state.attempts.push(payload);if(state.rejectPost)return new Response(null,{status:403});
      const id='urn:li:share:'+String(900+state.accepted.length);state.accepted.push({...payload,id});
      if(state.loseResponse)return new Response(null,{status:503});
      return new Response(null,{status:201,headers:{'x-restli-id':id}});
    }
    if(u.pathname==='/rest/posts'){
      const owner=u.searchParams.get('author');state.readback.push(owner);assert.equal(u.searchParams.get('q'),'author');
      if(state.denyRead)return new Response(null,{status:403});
      return Response.json({elements:[{...state.accepted[0],author:'urn:li:organization:999',id:'urn:li:share:111'},{...state.accepted[0],content:{media:{id:'urn:li:video:other'}},id:'urn:li:share:222'},...state.accepted],paging:{links:[]}});
    }
    throw Error(u.pathname);
  }catch(error){state.errors.push(error);return new Response(null,{status:503});}}
  const app=createApp({dataDir:dir,origin:'https://unit.test',env,request:remote});app.server.listen(0,'127.0.0.1');await once(app.server,'listening');const url='http://127.0.0.1:'+app.server.address().port;
  const r=await fetch(url+'/api/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'편집자',email:'video@test.local',password:'video-test-12345678'})});const cookie=r.headers.get('set-cookie').split(';')[0];
  async function call(path,body,method){const res=await fetch(url+path,{method:method || (body?'POST':'GET'),headers:{cookie,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});return {status:res.status,data:await res.json()};}
  const {data:s}=await call('/api/session'),ws=s.workspaces[0].id;const key=await readFile(join(dir,'credential.key'));
  for(const [id,remoteId,channel,name] of [['personal','person-id','linkedin','나'],['org','urn:li:organization:101','linkedin','회사'],['ig','55','instagram','studio']])app.db.prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)').run(id,ws,channel,remoteId,name,seal({access:'token-'+id},key));
  const upload=await fetch(url+'/api/media',{method:'POST',headers:{cookie,'X-File-Name':'sample.mp4','Content-Type':'video/mp4'},body:bytes});const asset=await upload.json();assert.ok(asset.id);
  const schedule=(accountId='org')=>call('/api/posts',{publishNow:true,status:'scheduled',text:'영상 소개',targets:[{channel:'linkedin',accountId,media:[{type:'video',mediaId:asset.id}]}]});
  async function tick(){app.db.prepare("UPDATE deliveries SET updated=0 WHERE status='processing'").run();return app.reconcileVideo();}
  const delivery=(id)=>app.db.prepare('SELECT * FROM deliveries WHERE post_id=?').get(id);
  return {app,env,state,ws,url,cookie,bytes,asset,call,schedule,tick,delivery,close:async()=>{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));app.close();await rm(dir,{recursive:true,force:true});assert.deepEqual(state.errors,[]);}};
}
