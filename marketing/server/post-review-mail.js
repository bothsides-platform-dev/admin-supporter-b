import { billingAllows } from './billing-store.js';

const fields=`SELECT a.id,a.post_id,a.version,a.stage,a.author,p.workspace_id,p.status,p.scheduled_at,
  s.mode,s.reviewers,s.approvers FROM approval_items a JOIN posts p ON p.id=a.post_id
  JOIN approval_settings s ON s.workspace_id=p.workspace_id`;

export function initPostReviewMail(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS post_review_notices(
    ref TEXT PRIMARY KEY,item TEXT NOT NULL REFERENCES approval_items(id) ON DELETE CASCADE,version INTEGER NOT NULL,
    stage TEXT NOT NULL,scheduled TEXT NOT NULL,reason TEXT NOT NULL,users TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS post_review_notices_item ON post_review_notices(item);`);
}

function store(db,item,reason,ref,actor,now) {
  const authorOnly=['changes','approved','comment'].includes(reason)||item.stage==='changes';
  const users=authorOnly ? [item.author] : item.stage==='review'?JSON.parse(item.reviewers):
    item.stage==='approval'?JSON.parse(item.approvers):[];
  const intended=[...new Set(users.filter(u=>u && u!==actor))];
  if (!intended.length) return;
  const added=db.prepare('INSERT OR IGNORE INTO post_review_notices VALUES(?,?,?,?,?,?,?)')
    .run(ref,item.id,item.version,item.stage,item.scheduled_at??'',reason,JSON.stringify(intended));
  if (added.changes) db.prepare("INSERT INTO notice_events(ws,account,kind,ref,stamp,post) VALUES(?,'','post_review',?,?,?)")
    .run(item.workspace_id,ref,now,item.post_id);
}
export function postReviewMail(db,row,action,event,actor) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='post_review_notices'").get()) return;
  const item=db.prepare(fields+' WHERE a.post_id=? AND a.destination=?').get(row.post_id,row.destination);
  if (!item||item.mode==='off'||action==='author_approved') return;
  const reason=action==='reviewed'&&item.stage==='approved'?'approved':action;
  store(db,item,reason,'event:'+event,actor,Date.now());
}

export function dueReviewMail(db,now) {
  const items=db.prepare(fields+` WHERE p.status IN ('pending_review','pending_approval','changes_requested')
    AND a.stage IN ('review','approval','changes') AND s.mode<>'off' AND p.scheduled_at>? AND p.scheduled_at<=?`)
    .all(new Date(now).toISOString(),new Date(now+86400000).toISOString());
  for (const item of items) {
    const diff=Date.parse(item.scheduled_at)-now;
    const reason=diff<=3600000?'deadline1':'deadline24';
    store(db,item,reason,JSON.stringify([reason,item.id,item.version,item.scheduled_at]),null,now);
  }
}
export function postMailRecipient(db,event,user,now) {
  const notice=db.prepare(`SELECT * FROM post_review_notices WHERE ref=? AND EXISTS(SELECT 1 FROM json_each(users) WHERE value=?)`).get(event.ref,user);
  if (!notice || !billingAllows(db,event.ws,'pro')) return false;
  const item=db.prepare(fields+' WHERE a.id=? AND p.workspace_id=?').get(notice.item,event.ws);
  if (!item || item.mode==='off' || item.version!==notice.version || item.stage!==notice.stage) return false;
  if (notice.reason.startsWith('deadline') && (item.scheduled_at!==notice.scheduled || Date.parse(item.scheduled_at)<=now)) return false;
  if (['changes','approved','comment'].includes(notice.reason) || item.stage==='changes') return item.author===user;
  return ['pending_review','pending_approval','changes_requested'].includes(item.status) &&
    (item.stage==='review'?JSON.parse(item.reviewers):item.stage==='approval'?JSON.parse(item.approvers):[]).includes(user);
}
