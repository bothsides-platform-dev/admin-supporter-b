import test from 'node:test';
import assert from 'node:assert/strict';
import { linkedVideoFixture } from '../e2e/fixtures/linkedin-video.js';

for(const account of ['personal','org'])test('LinkedIn '+account+' uploads real MP4 ranges, waits for processing, and reconciles a lost final post receipt without resending',async(t)=>{
  const f=await linkedVideoFixture();t.after(f.close);const {app,state,call}=f;
  const oauth=await call('/api/accounts/linkedin/connect',account==='org'?{organization:'101'}:{});
  assert.ok(new URL(oauth.data.url).searchParams.get('scope').includes(account==='org'?'r_organization_social':'r_member_social'));
  const post=await f.schedule(account);assert.equal(post.status,201,JSON.stringify(post));const id=post.data.id;
  state.interruptPart=1;await app.runDue();assert.equal(f.delivery(id).status,'processing');assert.deepEqual(state.uploaded.map(r=>r[1]),[0,1]);
  await f.tick();assert.equal(state.sessions,1);assert.equal(state.uploaded.filter(r=>r[1]===0).length,1);assert.equal(state.finalized.length,1);
  state.status='PROCESSING';await f.tick();assert.equal(state.attempts.length,0);
  state.status='AVAILABLE';state.loseResponse=true;await f.tick();assert.equal(f.delivery(id).status,'processing');assert.equal(state.attempts.length,1);
  // Simulate a restart after the remote post exists but before the local delivery is acknowledged.
  app.db.prepare("UPDATE deliveries SET status='sending',updated=0 WHERE post_id=?").run(id);await app.runDue();
  await f.tick();const finished=f.delivery(id);assert.equal(finished.status,'sent');assert.equal(finished.external_id,'urn:li:share:900');assert.equal(state.attempts.length,1);assert.equal(app.db.prepare('SELECT status FROM posts WHERE id=?').get(id).status,'published');
  assert.equal(state.readback.length,1);assert.equal(state.accepted[0].author,account==='org'?'urn:li:organization:101':'urn:li:person:person-id');
});
test('LinkedIn refuses foreign upload destinations, failed media processing and uncertain final posts with no read permission',async(t)=>{
  const f=await linkedVideoFixture();t.after(f.close);const {app,state}=f;
  state.badHost=true;let post=await f.schedule();await app.runDue();assert.equal(f.delivery(post.data.id).status,'failed');assert.equal(state.uploaded.length,0);
  state.badHost=false;state.status='PROCESSING_FAILED';post=await f.schedule();await app.runDue();await f.tick();assert.equal(f.delivery(post.data.id).status,'failed');assert.equal(state.attempts.length,0);
  state.status='AVAILABLE';state.loseResponse=true;state.denyRead=true;post=await f.schedule();await app.runDue();await f.tick();await f.tick();assert.equal(f.delivery(post.data.id).status,'unknown');assert.equal(state.attempts.length,1);
  await f.tick();assert.equal(state.attempts.length,1);
});
test('Instagram feed, carousel parent, reel invite collaborators once and reject self, repeats, stories or other providers',async(t)=>{
  const f=await linkedVideoFixture();t.after(f.close);const {app,state}=f;
  const image={type:'image',url:'https://example.test/photo.jpg'},video={type:'video',url:'https://example.test/video.mp4'};
  const send=(media,options,accountId='ig',channel='instagram')=>f.call('/api/posts',{status:'scheduled',publishNow:true,text:'초대',targets:[{channel,accountId,options,media}]});
  for(const [type,media] of [['feed',[image]],['feed',[image,image]],['reel',[video]]]){
    const start=state.ig.length;
    const p=await send(media,{postType:type,collaborators:['@Publisher','designer']});assert.equal(p.status,201,JSON.stringify(p));assert.deepEqual(p.data.targets[0].options.collaborators,['publisher','designer']);
    await app.runDue();const calls=state.ig.slice(start);assert.equal(calls.filter(c=>c.collaborators).length,1);assert.deepEqual(JSON.parse(calls.at(-1).collaborators),['publisher','designer']);
    if(media.length>1){assert.equal(calls.length,3);assert.equal(calls.at(-1).media_type,'CAROUSEL');assert.equal(calls[0].is_carousel_item,'true');}
  }
  for(const [type,handles] of [['feed',['studio']],['story',['brand']],['feed',['Same','@same']],['feed',['one','two','three','four']],['feed',['https://other.example']]])assert.ok((await send([image],{postType:type,collaborators:handles})).status>=400);
  assert.ok((await send([image],{collaborators:['someone']},'org','linkedin')).status>=400);
});

test('a LinkedIn company post saved with a first comment comments once on the accepted post and reports it in delivery results',async(t)=>{
  const f=await linkedVideoFixture();t.after(f.close);const {app,state,call}=f;
  const post=await call('/api/posts',{publishNow:true,status:'scheduled',text:'회사 소식',targets:[{channel:'linkedin',accountId:'org',options:{firstComment:'자세한 내용은 링크에서 확인하세요.'}}]});
  assert.equal(post.status,201,JSON.stringify(post.data));
  assert.equal(post.data.targets[0].options.firstComment,'자세한 내용은 링크에서 확인하세요.');
  await app.runDue();assert.equal(f.delivery(post.data.id).status,'sent');
  assert.equal(await app.runFirstComments(),true);assert.equal(await app.runFirstComments(),false);
  assert.deepEqual(state.comments,[{on:'urn:li:share:900',actor:'urn:li:organization:101',object:'urn:li:share:900',message:{text:'자세한 내용은 링크에서 확인하세요.'}}]);
  const results=(await call('/api/deliveries')).data;
  assert.deepEqual(results.find(d=>d.postId===post.data.id).firstComment,{state:'sent',remote:'urn:li:comment:1',detail:null});
  // TikTok targets and Instagram stories reject a first comment before anything is scheduled.
  const story=await call('/api/posts',{status:'draft',text:'스토리',targets:[{channel:'instagram',accountId:'ig',media:[{type:'image',url:'https://example.test/s.jpg'}],options:{postType:'story',firstComment:'댓글'}}]});
  assert.equal(story.status,201,JSON.stringify(story.data));
  const scheduled=await call('/api/posts/'+story.data.id,{status:'scheduled',publishNow:true,version:story.data.version},'PATCH');
  assert.equal(scheduled.status,400);assert.match(scheduled.data.error,/스토리/);
  assert.equal((await call('/api/posts',{status:'draft',text:'틱톡',targets:[{channel:'tiktok',options:{firstComment:'댓글'}}]})).status,400);
});
