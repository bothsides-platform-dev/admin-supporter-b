import { randomUUID } from 'node:crypto';
import { fail } from './common.js';

export const day = 86400000;
export const list = (value) => (Array.isArray(value) ? value : []);
export const validId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 512;
export const polled = (channel) => ['threads', 'youtube'].includes(channel);
export const configured = (env, channel) =>
  polled(channel)
    ? env.SOCIAL_INBOX === '1'
    : env.SOCIAL_MESSAGING === '1' &&
      !!env.META_WEBHOOK_VERIFY_TOKEN &&
      !!env[channel.toUpperCase() + '_CLIENT_SECRET'];

export function initEngagement(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS engagement_accounts (
      account TEXT PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,
      channel TEXT NOT NULL, external TEXT NOT NULL, since INTEGER NOT NULL, enabled INTEGER NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS engagement_active ON engagement_accounts(channel,external) WHERE enabled=1;
    CREATE TABLE IF NOT EXISTS engagement_rules (
      id TEXT PRIMARY KEY,account TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
      name TEXT NOT NULL,enabled INTEGER NOT NULL,config TEXT NOT NULL,created INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS engagement_rule_account ON engagement_rules(account,enabled);
    CREATE TABLE IF NOT EXISTS engagement_events (
      id TEXT PRIMARY KEY,account TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,remote TEXT NOT NULL,person TEXT NOT NULL,label TEXT NOT NULL,body TEXT NOT NULL,
      post TEXT NOT NULL,stamp INTEGER NOT NULL, UNIQUE(account,kind,remote));
    CREATE INDEX IF NOT EXISTS engagement_person ON engagement_events(account,person,kind,stamp);
    CREATE TABLE IF NOT EXISTS engagement_actions (
      id TEXT PRIMARY KEY,event TEXT NOT NULL REFERENCES engagement_events(id) ON DELETE CASCADE,
      rule TEXT,kind TEXT NOT NULL,request_key TEXT NOT NULL,payload TEXT NOT NULL,expires INTEGER NOT NULL,
      state TEXT NOT NULL,receipt TEXT,detail TEXT,updated INTEGER NOT NULL,UNIQUE(event,request_key));
    CREATE INDEX IF NOT EXISTS engagement_pending ON engagement_actions(state,updated);
    CREATE TABLE IF NOT EXISTS engagement_prompts (
      account TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE, person TEXT NOT NULL,
      rule TEXT NOT NULL REFERENCES engagement_rules(id) ON DELETE CASCADE,stamp INTEGER NOT NULL,expires INTEGER NOT NULL,
      PRIMARY KEY(account,person));
    CREATE TABLE IF NOT EXISTS engagement_leads (
      id TEXT PRIMARY KEY,rule TEXT NOT NULL REFERENCES engagement_rules(id) ON DELETE CASCADE,
      person TEXT NOT NULL,email TEXT NOT NULL,stamp INTEGER NOT NULL, UNIQUE(rule,person,email));
  `);
  const actions = db.prepare('PRAGMA table_info(engagement_actions)').all();
  for (const column of ['due', 'attempts', 'seen', 'clicked', 'rule_version'])
    if (!actions.some((r) => r.name === column))
      db.exec('ALTER TABLE engagement_actions ADD COLUMN ' + column + ' INTEGER NOT NULL DEFAULT 0');
  const ruleCols = db.prepare('PRAGMA table_info(engagement_rules)').all();
  for (const column of ['revision', 'active_since'])
    if (!ruleCols.some((r) => r.name === column))
      db.exec('ALTER TABLE engagement_rules ADD COLUMN ' + column + ' INTEGER NOT NULL DEFAULT 0');
  if (
    !db
      .prepare('PRAGMA table_info(engagement_prompts)')
      .all()
      .some((r) => r.name === 'stage')
  )
    db.exec("ALTER TABLE engagement_prompts ADD COLUMN stage TEXT NOT NULL DEFAULT 'email'");
}

export function enqueue(db, event, rule, kind, key, payload, expires) {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO engagement_actions(id,event,rule,kind,request_key,payload,expires,state,receipt,detail,updated,rule_version) VALUES(?,?,?,?,?,?,?,'queued',NULL,NULL,?,COALESCE((SELECT revision FROM engagement_rules WHERE id=?),0))
    ON CONFLICT(event,request_key) DO NOTHING`,
  ).run(id, event.id, rule, kind, key, JSON.stringify(payload), expires, Date.now(), rule);
  return db
    .prepare('SELECT id,state FROM engagement_actions WHERE event=? AND request_key=?')
    .get(event.id, key);
}

export function afterFollow(c) {
  return c.collectEmail
    ? { text: c.emailPrompt, prompt: 'email' }
    : { text: c.message, link: c.link, title: c.buttonTitle, trackLink: c.trackLink };
}
export function afterOpening(c, rule) {
  return c.followPrompt
    ? { text: c.followPrompt, prompt: 'follow', postback: rule, title: '팔로우 확인' }
    : afterFollow(c);
}

export function accountFor(ctx, id) {
  const a = ctx.db
    .prepare(
      "SELECT * FROM social_accounts WHERE id=? AND workspace_id=? AND channel IN ('facebook','instagram','threads','youtube')",
    )
    .get(id, ctx.workspaceId);
  if (!a) fail(404, '워크스페이스에서 계정을 찾을 수 없습니다.');
  return a;
}
