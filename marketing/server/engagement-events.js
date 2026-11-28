import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { transaction, fail } from './common.js';
import { validEmail, commentEmail } from './engagement-mail.js';
import { queueInstagramMentions } from './inbox-feeds.js';
import { day, list, validId, configured, polled, enqueue, afterOpening } from './engagement-store.js';

function receive(db, account, data) {
  if (
    !validId(data.remote) ||
    !validId(data.person) ||
    data.person === account.external ||
    !Number.isSafeInteger(data.stamp) ||
    data.stamp < account.since - 1000 ||
    data.stamp > Date.now() + 60000
  )
    return;
  const e = { ...data, id: randomUUID() };
  const added = db
    .prepare(`INSERT OR IGNORE INTO engagement_events VALUES(?,?,?,?,?,?,?,?,?)`)
    .run(
      e.id,
      account.account,
      e.kind,
      e.remote,
      e.person,
      String(e.label || e.person).slice(0, 200),
      String(e.body || '').slice(0, 8000),
      String(e.post || '').slice(0, 512),
      e.stamp,
    );
  if (!added.changes || !e.body || typeof e.body !== 'string' || e.kind === 'echo') return;
  if (e.kind === 'dm') {
    const prompt = db
      .prepare(
        `SELECT p.*,r.config FROM engagement_prompts p JOIN engagement_rules r ON r.id=p.rule
      WHERE p.account=? AND p.person=? AND r.enabled=1 AND p.stamp<=? AND p.expires>?`,
      )
      .get(account.account, e.person, e.stamp, e.stamp);
    const email = e.body.trim();
    if (
      prompt &&
      ['open', 'follow'].includes(prompt.stage) &&
      (data.postback === 'engage:' + prompt.rule || email === '계속' || email === '팔로우 확인')
    ) {
      const config = JSON.parse(prompt.config);
      if (prompt.stage === 'open') {
        db.prepare('DELETE FROM engagement_prompts WHERE account=? AND person=?').run(
          account.account,
          e.person,
        );
        enqueue(db, e, prompt.rule, 'dm', 'opened', afterOpening(config, prompt.rule), e.stamp + day);
      } else if (
        !db
          .prepare(
            `SELECT 1 FROM engagement_actions j JOIN engagement_events e ON e.id=j.event
        WHERE j.rule=? AND e.person=? AND j.kind='follow' AND j.state IN ('queued','sending')`,
          )
          .get(prompt.rule, e.person)
      ) {
        enqueue(db, e, prompt.rule, 'follow', 'verify', { stamp: prompt.stamp }, e.stamp + day);
      }
      return;
    }
    if (data.postback) return;
    if (prompt?.stage === 'email' && validEmail(email)) {
      const config = JSON.parse(prompt.config);
      const added = db
        .prepare('INSERT OR IGNORE INTO engagement_leads VALUES(?,?,?,?,?)')
        .run(randomUUID(), prompt.rule, e.person, email.toLowerCase(), e.stamp);
      if (config.mail && added.changes)
        enqueue(
          db,
          e,
          prompt.rule,
          'email',
          'resource',
          { email, mail: config.mail },
          e.stamp + 7 * day,
        );
      db.prepare('DELETE FROM engagement_prompts WHERE account=? AND person=?').run(
        account.account,
        e.person,
      );
      enqueue(
        db,
        e,
        prompt.rule,
        'dm',
        'lead',
        {
          text: config.message,
          link: config.link,
          title: config.buttonTitle,
          trackLink: config.trackLink,
        },
        e.stamp + day,
      );
      return;
    }
  }
  const rules = db
    .prepare(
      'SELECT * FROM engagement_rules WHERE account=? AND enabled=1 AND max(created,active_since)<=? ORDER BY created,id',
    )
    .all(account.account, e.stamp + 1000);
  const content = e.body.normalize('NFKC').toLocaleLowerCase();
  for (const rule of rules) {
    const c = JSON.parse(rule.config);
    if (
      c.trigger !== e.kind ||
      (c.post && c.post !== e.post) ||
      (c.keywords.length &&
        !c.keywords.some((keyword) => content.includes(keyword.normalize('NFKC').toLocaleLowerCase())))
    )
      continue;
    if (account.channel === 'threads') {
      const email = commentEmail(e.body);
      if (!email) continue;
      const added = db
        .prepare('INSERT OR IGNORE INTO engagement_leads VALUES(?,?,?,?,?)')
        .run(randomUUID(), rule.id, email.toLowerCase(), email.toLowerCase(), e.stamp);
      if (added.changes)
        enqueue(db, e, rule.id, 'email', 'resource', { email, mail: c.mail }, e.stamp + 7 * day);
    } else if (account.channel === 'youtube') {
      const prior = db
        .prepare(
          `SELECT 1 FROM engagement_actions j JOIN engagement_events e ON e.id=j.event
        WHERE j.rule=? AND e.person=? AND e.post=? AND j.kind='public' LIMIT 1`,
        )
        .get(rule.id, e.person, e.post);
      if (!prior) enqueue(db, e, rule.id, 'public', 'public', { text: c.publicReply }, e.stamp + day);
    } else if (c.hide) enqueue(db, e, rule.id, 'hide', 'hide', {}, e.stamp + 7 * day);
    else {
      if (c.publicReply)
        enqueue(db, e, rule.id, 'public', 'public', { text: c.publicReply }, e.stamp + 7 * day);
      if (c.message)
        enqueue(
          db,
          e,
          rule.id,
          e.kind === 'comment' ? 'private' : 'dm',
          'message',
          c.openingText
            ? { text: c.openingText, prompt: 'open', postback: rule.id, title: '계속' }
            : afterOpening(c, rule.id),
          e.stamp + (e.kind === 'comment' ? 7 : 1) * day,
        );
    }
    break;
  }
}

export function receiveInboxComments(db, account, job, page) {
  if (!polled(account.channel)) return;
  const setting = db
    .prepare('SELECT * FROM engagement_accounts WHERE account=? AND enabled=1')
    .get(account.id);
  if (!setting) return;
  for (const item of page.items) {
    if (item.own || item.parent || (!item.canReply && account.channel === 'youtube')) continue;
    const stamp = Date.parse(item.date);
    if (stamp < setting.since) continue;
    receive(db, setting, {
      kind: 'comment',
      person: item.authorId || (account.channel === 'threads' ? item.author : ''),
      label: item.author,
      remote: item.id,
      post: job.post,
      body: item.body,
      stamp,
    });
  }
}

function markReads(db, account, entry) {
  const changes = list(entry.changes)
    .filter((c) => ['messaging_seen', 'message_reads'].includes(c?.field))
    .map((c) => c.value);
  for (const m of [...list(entry.messaging), ...changes]) {
    if (!m?.read || m.recipient?.id !== entry.id || !validId(m.sender?.id) || m.sender.id === entry.id)
      continue;
    const mid = validId(m.read.mid) ? m.read.mid : '';
    const watermark = Number(m.read.watermark);
    if (
      !mid &&
      (!Number.isSafeInteger(watermark) || watermark > Date.now() + 60000 || watermark < account.since)
    )
      continue;
    db.prepare(
      `UPDATE engagement_actions SET seen=1 WHERE state='sent' AND kind IN ('dm','private','manual')
      AND event IN (SELECT id FROM engagement_events WHERE account=? AND person=?)
      AND ((?<>'' AND receipt=?) OR (?='' AND updated<=?))`,
    ).run(account.account, m.sender.id, mid, mid, mid, Number.isFinite(watermark) ? watermark : 0);
  }
}

export function visitEngagementLink(ctx, id) {
  if (!['GET', 'HEAD'].includes(ctx.req.method)) fail(405, '요청 방식을 확인하세요.');
  const row = ctx.db
    .prepare(
      `SELECT payload FROM engagement_actions WHERE id=? AND kind IN ('dm','private')
    AND state IN ('sending','sent','unknown')`,
    )
    .get(id);
  const payload = row && JSON.parse(row.payload);
  if (!payload?.trackLink || !payload.link?.startsWith('https://'))
    fail(404, '자료 링크를 찾을 수 없습니다.');
  if (ctx.req.method === 'GET')
    ctx.db.prepare('UPDATE engagement_actions SET clicked=1 WHERE id=?').run(id);
  ctx.res.writeHead(302, { Location: payload.link, 'Referrer-Policy': 'no-referrer' }).end();
}

function unpack(entry, channel) {
  const events = [];
  for (const m of list(entry.messaging)) {
    if (m?.postback && m.recipient?.id === entry.id && !m.is_self && validId(m.postback.mid)) {
      events.push({
        kind: 'dm',
        remote: 'postback:' + m.postback.mid + ':' + m.timestamp,
        person: m.sender?.id,
        body: m.postback.title || '계속',
        postback: m.postback.payload,
        stamp: Number(m.timestamp),
      });
      continue;
    }
    if (!m?.message || m.message.is_deleted || m.message.is_unsupported || !validId(m.message.mid))
      continue;
    const echo = m.message.is_echo === true;
    if (echo ? m.sender?.id !== entry.id : m.recipient?.id !== entry.id) continue;
    events.push({
      kind: echo ? 'echo' : 'dm',
      remote: m.message.mid,
      person: echo ? m.recipient?.id : m.sender?.id,
      body: m.message.text || (m.message.attachments?.length ? '[첨부 파일]' : ''),
      stamp: Number(m.timestamp),
    });
  }
  for (const change of list(entry.changes)) {
    const v = change?.value;
    if (
      !v ||
      (channel === 'instagram'
        ? change.field !== 'comments'
        : change.field !== 'feed' || v.item !== 'comment' || v.verb !== 'add')
    )
      continue;
    events.push({
      kind: 'comment',
      remote: v.comment_id || v.id,
      person: v.from?.id,
      label: v.from?.username || v.from?.name,
      body: v.text || v.message || '',
      post: v.media?.id || v.post_id,
      stamp: Number(v.created_time || entry.time) * 1000,
    });
  }
  return events;
}

export async function metaWebhook(ctx, channel) {
  const { req, res, env, url, db } = ctx;
  if (!configured(env, channel)) fail(503, 'Meta 웹훅 설정이 필요합니다.');
  if (req.method === 'GET') {
    const token = url.searchParams.get('hub.verify_token') || '';
    const hash = (value) => createHash('sha256').update(value).digest();
    if (
      url.searchParams.get('hub.mode') !== 'subscribe' ||
      !timingSafeEqual(hash(token), hash(env.META_WEBHOOK_VERIFY_TOKEN))
    )
      fail(403, '검증 토큰을 확인하세요.');
    res
      .writeHead(200, { 'Content-Type': 'text/plain' })
      .end(url.searchParams.get('hub.challenge') || '');
    return;
  }
  if (req.method !== 'POST') fail(405, '지원하지 않는 요청입니다.');
  const header = req.headers['x-hub-signature-256'];
  if (typeof header !== 'string' || !/^sha256=[a-f\d]{64}$/.test(header))
    fail(403, '서명이 필요합니다.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 2 * 1024 * 1024) fail(413, '웹훅 본문이 너무 큽니다.');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks);
  if (
    !timingSafeEqual(
      createHmac('sha256', env[channel.toUpperCase() + '_CLIENT_SECRET'])
        .update(raw)
        .digest(),
      Buffer.from(header.slice(7), 'hex'),
    )
  )
    fail(403, '웹훅 서명을 확인하세요.');
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    fail(400, '잘못된 웹훅 본문입니다.');
  }
  if (data?.object !== (channel === 'instagram' ? 'instagram' : 'page') || !Array.isArray(data.entry))
    fail(400, '웹훅 채널과 이벤트를 확인하세요.');
  transaction(db, () => {
    for (const entry of data.entry) {
      if (!validId(entry?.id)) continue;
      const account = db
        .prepare('SELECT * FROM engagement_accounts WHERE channel=? AND external=? AND enabled=1')
        .get(channel, entry.id);
      if (account) {
        if (channel === 'instagram' && env.SOCIAL_INBOX === '1') queueInstagramMentions(db, account, entry);
        markReads(db, account, entry);
        for (const event of unpack(entry, channel)) receive(db, account, event);
      }
    }
  });
  res.writeHead(200, { 'Content-Type': 'text/plain' }).end('EVENT_RECEIVED');
}
