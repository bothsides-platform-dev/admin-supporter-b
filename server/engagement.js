import { billingAllows } from './billing-store.js';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fail, requireManager, stringField, transaction } from './common.js';
import { metaGraph } from './meta.js';
import { mailConfigured, mailSettings } from './engagement-mail.js';
import { day, list, validId, configured, polled, enqueue, accountFor } from './engagement-store.js';

function readRule(ctx, body, channel) {
  const text = (key, max) => stringField(body[key] ?? '', key, max, false);
  const name = stringField(body.name, '규칙 이름', 100),
    trigger = body.trigger;
  if (!['comment', 'dm'].includes(trigger)) fail(400, '댓글 또는 DM을 선택하세요.');
  const keywords = [...new Set(list(body.keywords).map((k) => stringField(k, '키워드', 100)))];
  if ((!keywords.length && channel !== 'threads') || keywords.length > 20)
    fail(400, '키워드를 1~20개 입력하세요.');
  const config = {
    trigger,
    keywords,
    post: text('post', 512),
    publicReply: text('publicReply', 1000),
    message: text('message', 1000),
    collectEmail: body.collectEmail === true,
    emailPrompt: text('emailPrompt', 1000),
    link: text('link', 2000),
    buttonTitle: text('buttonTitle', 20),
    hide: body.hide === true,
  };
  if (config.link) {
    let url;
    try {
      url = new URL(config.link);
    } catch {}
    if (
      url?.protocol !== 'https:' ||
      url.username ||
      url.password ||
      !config.message ||
      !config.buttonTitle ||
      config.message.length > 640
    )
      fail(400, '버튼에는 HTTPS 링크, 20자 이내 버튼 이름과 640자 이내 DM이 필요합니다.');
  }
  config.trackLink = body.trackLink === true && !!config.link;
  config.openingText = text('openingText', 640);
  config.followPrompt = text('followPrompt', 640);
  if ((config.openingText || config.followPrompt) && (channel !== 'instagram' || !config.message))
    fail(400, '오프닝과 팔로우 요청에는 Instagram 계정과 보낼 DM이 필요합니다.');
  config.mail = mailSettings(ctx, body.mail);
  if (
    channel === 'threads' &&
    (trigger !== 'comment' ||
      !config.post ||
      !config.mail ||
      config.message ||
      config.publicReply ||
      config.hide ||
      body.confirmMaterial !== true)
  )
    fail(400, 'Threads 규칙에는 신청을 안내한 게시물 ID와 자료 메일, 발송 안내 확인이 필요합니다.');
  if (channel === 'threads') config.confirmMaterial = true;
  if (
    channel === 'youtube' &&
    (trigger !== 'comment' || !config.post || !config.publicReply || config.hide || config.message)
  )
    fail(400, 'YouTube 규칙에는 영상 ID와 공개 답글이 필요합니다.');
  if (config.mail && channel !== 'threads' && !(channel === 'instagram' && config.collectEmail))
    fail(400, '자료 이메일은 Threads 댓글 또는 Instagram 이메일 수집과 함께 설정하세요.');
  if (trigger === 'dm' && (config.post || config.publicReply || config.hide))
    fail(400, 'DM 규칙에 댓글 옵션을 사용할 수 없습니다.');
  if (config.hide && (config.publicReply || config.message))
    fail(400, '숨김 규칙에서는 답장을 보낼 수 없습니다.');
  if (!config.hide && !config.message && !config.publicReply && !config.mail)
    fail(400, '실행할 동작을 입력하세요.');
  if (config.collectEmail && (channel !== 'instagram' || !config.emailPrompt || !config.message))
    fail(400, 'Instagram 이메일 수집에는 요청 문구와 수집 후 보낼 DM이 필요합니다.');
  return { name, config };
}

async function toggleAccount(ctx, account, enabled) {
  const { db } = ctx;
  if (typeof enabled !== 'boolean') fail(400, '수신 여부를 선택하세요.');
  if (!enabled) {
    transaction(db, () => {
      db.prepare('UPDATE engagement_accounts SET enabled=0 WHERE account=?').run(account.id);
      db.prepare('DELETE FROM engagement_prompts WHERE account=?').run(account.id);
      db.prepare(
        `UPDATE engagement_actions SET state='cancelled' WHERE state='queued' AND event IN
        (SELECT id FROM engagement_events WHERE account=?)`,
      ).run(account.id);
    });
    return;
  }
  if (!configured(ctx.env, account.channel)) fail(503, '이 채널의 수신 설정을 확인하세요.');
  const owner = () =>
    db
      .prepare('SELECT account FROM engagement_accounts WHERE channel=? AND external=? AND enabled=1')
      .get(account.channel, account.external_id);
  if (owner()?.account === account.id) return;
  if (owner()) fail(409, '이 계정은 다른 워크스페이스에서 수신 중입니다.');
  if (polled(account.channel)) {
    if (
      !db.prepare('SELECT enabled FROM inbox_settings WHERE workspace_id=?').get(ctx.workspaceId)
        ?.enabled
    )
      fail(409, '댓글 인박스에서 댓글 동기화를 먼저 켜세요.');
  } else await subscribePage(ctx, account);
  transaction(db, () => {
    if (owner()?.account === account.id) return;
    if (owner()) fail(409, '이 계정은 다른 워크스페이스에서 수신 중입니다.');
    if (
      !db
        .prepare('SELECT 1 FROM social_accounts WHERE id=? AND workspace_id=?')
        .get(account.id, ctx.workspaceId)
    )
      fail(409, '계정 연결이 해제되었습니다.');
    db.prepare(
      `INSERT INTO engagement_accounts VALUES(?,?,?,?,1) ON CONFLICT(account)
      DO UPDATE SET enabled=1,since=excluded.since`,
    ).run(account.id, account.channel, account.external_id, Date.now());
  });
}

async function subscribePage(ctx, account) {
  const token = await ctx.accountToken(account, 'messaging');
  const options = {
    headers: { Authorization: 'Bearer ' + token },
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  };
  let page = account.external_id;
  if (account.channel === 'instagram') {
    const res = await ctx.request(metaGraph + '/me?fields=id', options);
    const id = res.ok && (await res.json()).id;
    if (!validId(id)) fail(502, '연결된 Facebook 페이지를 확인할 수 없습니다.');
    page = id;
  }
  const sub = await ctx.request(metaGraph + '/' + encodeURIComponent(page) + '/subscribed_apps', {
    ...options,
    method: 'POST',
    body: new URLSearchParams({ subscribed_fields: 'messages,feed,messaging_postbacks,message_reads' }),
  });
  if (!sub.ok || (await sub.json()).success !== true)
    fail(502, 'Meta 페이지 웹훅 구독을 확인할 수 없습니다. 권한을 확인한 뒤 다시 연결하세요.');
}

function pageOffset(ctx) {
  const page = Number(ctx.url.searchParams.get('page') || 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) fail(400, '페이지를 확인하세요.');
  return (page - 1) * 40;
}
export async function handleEngagement(ctx) {
  const { db, workspaceId, pathname, method, body, send, role } = ctx;
  if (pathname !== '/api/engagement' && !pathname.startsWith('/api/engagement/')) return false;
  if (role === 'client') fail(403, '대화에는 팀 멤버 권한이 필요합니다.');
  const tail = pathname.slice('/api/engagement'.length);
  if (!tail && method === 'GET') {
    const accounts = db
      .prepare(
        `SELECT a.id,a.name,a.channel,COALESCE(e.enabled,0) AS enabled
      FROM social_accounts a LEFT JOIN engagement_accounts e ON e.account=a.id
      WHERE a.workspace_id=? AND a.channel IN ('instagram','facebook','threads','youtube') ORDER BY a.name,a.id`,
      )
      .all(workspaceId)
      .map((a) => ({ ...a, configured: configured(ctx.env, a.channel) }));
    const rules = db
      .prepare(
        `SELECT r.id,r.account,r.name,r.enabled,r.config,(SELECT count(*) FROM engagement_actions j WHERE j.rule=r.id AND j.state='sent') AS sent,
      (SELECT count(*) FROM engagement_leads l WHERE l.rule=r.id) AS leads,
      (SELECT count(*) FROM engagement_actions j WHERE j.rule=r.id AND j.seen=1) AS seen,
      (SELECT count(*) FROM engagement_actions j WHERE j.rule=r.id AND j.clicked=1) AS clicked
      FROM engagement_rules r JOIN social_accounts a ON a.id=r.account WHERE a.workspace_id=? ORDER BY r.created,r.id`,
      )
      .all(workspaceId)
      .map((r) => ({ ...r, config: JSON.parse(r.config) }));
    const conversations = db
      .prepare(
        `SELECT e.account,e.person,max(e.stamp) AS stamp FROM engagement_events e
      JOIN social_accounts a ON a.id=e.account WHERE a.workspace_id=? AND e.kind='dm' GROUP BY e.account,e.person
      ORDER BY stamp DESC,e.account,e.person LIMIT 41 OFFSET ?`,
      )
      .all(workspaceId, pageOffset(ctx));
    const recent = db
      .prepare(
        `SELECT j.id,j.kind,j.state,j.detail,j.updated,r.name,a.name AS accountName FROM engagement_actions j
      JOIN engagement_events e ON e.id=j.event JOIN social_accounts a ON a.id=e.account LEFT JOIN engagement_rules r ON r.id=j.rule
      WHERE a.workspace_id=? ORDER BY j.updated DESC,j.rowid DESC LIMIT 40`,
      )
      .all(workspaceId);
    send(200, {
      accounts,
      rules,
      mailConfigured: mailConfigured(ctx.env),
      conversations: conversations.slice(0, 40),
      more: conversations.length > 40,
      recent,
    });
    return true;
  }
  const acct = /^\/accounts\/([\w-]+)$/.exec(tail);
  if (acct && method === 'POST') {
    requireManager(role);
    await toggleAccount(ctx, accountFor(ctx, acct[1]), body.enabled);
    send(200, { ok: true });
    return true;
  }
  const ruleMatch = /^\/rules\/([\w-]+)$/.exec(tail);
  if ((tail === '/rules' && method === 'POST') || (ruleMatch && method === 'PATCH')) {
    requireManager(role);
    const rule =
      ruleMatch &&
      db
        .prepare(
          `SELECT r.* FROM engagement_rules r JOIN social_accounts a ON a.id=r.account WHERE r.id=? AND a.workspace_id=?`,
        )
        .get(ruleMatch[1], workspaceId);
    if (ruleMatch && !rule) fail(404, '규칙을 찾을 수 없습니다.');
    const account = accountFor(ctx, rule?.account || stringField(body.account, '계정', 512));
    if ('enabled' in body && typeof body.enabled !== 'boolean')
      fail(400, '규칙의 사용 여부를 선택하세요.');
    const input = rule ? { ...JSON.parse(rule.config), name: rule.name, ...body } : body;
    const { name, config } = readRule(ctx, input, account.channel);
    const id = rule?.id || randomUUID(),
      enabled = Number(body.enabled ?? (rule ? rule.enabled : true));
    if (enabled && config.mail && !billingAllows(db, workspaceId, 'pro'))
      fail(402, '자료 이메일 발송은 Pro 이상에서 이용할 수 있습니다.');
    if (enabled && config.mail && !mailConfigured(ctx.env))
      fail(503, '자료 이메일 발신 설정을 확인하세요. 초안으로 저장할 수 있습니다.');
    transaction(db, () => {
      if (rule) {
        db.prepare(
          "UPDATE engagement_actions SET state='cancelled' WHERE rule=? AND state='queued'",
        ).run(id);
        db.prepare('DELETE FROM engagement_prompts WHERE rule=?').run(id);
        db.prepare(
          'UPDATE engagement_rules SET name=?,enabled=?,config=?,revision=revision+1,active_since=? WHERE id=?',
        ).run(name, enabled, JSON.stringify(config), Date.now(), id);
      } else
        db.prepare(
          'INSERT INTO engagement_rules(id,account,name,enabled,config,created) VALUES(?,?,?,?,?,?)',
        ).run(id, account.id, name, enabled, JSON.stringify(config), Date.now());
    });
    send(rule ? 200 : 201, { id });
    return true;
  }
  const retry = /^\/actions\/([\w-]+)\/retry$/.exec(tail);
  if (retry && method === 'POST') {
    const job = db
      .prepare(
        `SELECT j.*,r.enabled AS ruleEnabled,s.enabled FROM engagement_actions j
      JOIN engagement_events e ON e.id=j.event JOIN social_accounts a ON a.id=e.account JOIN engagement_accounts s ON s.account=a.id
      LEFT JOIN engagement_rules r ON r.id=j.rule WHERE j.id=? AND a.workspace_id=?`,
      )
      .get(retry[1], workspaceId);
    if (!job) fail(404, '발송 기록을 찾을 수 없습니다.');
    if (job.rule) requireManager(role);
    if (
      !['unknown', 'failed'].includes(job.state) ||
      !job.enabled ||
      (job.rule && !job.ruleEnabled) ||
      job.expires <= Date.now()
    )
      fail(409, '다시 보낼 수 없는 작업입니다.');
    if (job.state === 'unknown' && body.confirmedAbsent !== true)
      fail(409, '원래 채널에서 전송되지 않은 것을 먼저 확인하세요.');
    db.prepare(
      "UPDATE engagement_actions SET state='queued',due=0,attempts=0,updated=?,detail=NULL WHERE id=?",
    ).run(Date.now(), job.id);
    send(202, { id: job.id, state: 'queued' });
    return true;
  }
  if (tail === '/leads.csv' && method === 'GET') {
    requireManager(role);
    const rows = db.prepare(`SELECT l.email,r.name,a.name AS account,l.stamp FROM engagement_leads l
      JOIN engagement_rules r ON r.id=l.rule JOIN social_accounts a ON a.id=r.account WHERE a.workspace_id=? ORDER BY l.stamp DESC`);
    const cell = (s) =>
      '"' + (/^[\s]*[=+@-]|^[\t\r\n]/.test(s) ? "'" : '') + String(s).replaceAll('"', '""') + '"';
    function* csv() {
      yield '\uFEFF이메일,규칙,계정,수집 시각\r\n';
      for (const row of rows.iterate(workspaceId))
        yield [row.email, row.name, row.account, new Date(row.stamp).toISOString()].map(cell).join(',') +
          '\r\n';
    }
    ctx.res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="leads.csv"',
    });
    await pipeline(Readable.from(csv()), ctx.res);
    return true;
  }
  if (tail === '/conversation' && method === 'GET') {
    const account = accountFor(ctx, ctx.url.searchParams.get('account') || ''),
      person = ctx.url.searchParams.get('person') || '';
    const latest = db
      .prepare(
        "SELECT id,stamp FROM engagement_events WHERE account=? AND person=? AND kind='dm' ORDER BY stamp DESC,id DESC LIMIT 1",
      )
      .get(account.id, person);
    if (!latest) fail(404, '대화를 찾을 수 없습니다.');
    const history = db
      .prepare(
        `SELECT id,body,stamp,kind,NULL AS state FROM engagement_events e WHERE account=? AND person=? AND
      (kind='dm' OR (kind='echo' AND NOT EXISTS(SELECT 1 FROM engagement_actions x JOIN engagement_events src ON src.id=x.event WHERE src.account=e.account AND x.receipt=e.remote)))
      UNION ALL SELECT j.id,json_extract(j.payload,'$.text') AS body,j.updated AS stamp,'out' AS kind,j.state FROM engagement_actions j
      JOIN engagement_events e ON e.id=j.event WHERE e.account=? AND e.person=? AND j.kind IN ('dm','private','manual')
      ORDER BY stamp DESC,id DESC LIMIT 41 OFFSET ?`,
      )
      .all(account.id, person, account.id, person, pageOffset(ctx));
    send(200, {
      history: history.slice(0, 40).reverse(),
      more: history.length > 40,
      latest,
      canReply:
        latest.stamp + day > Date.now() &&
        !!db.prepare('SELECT enabled FROM engagement_accounts WHERE account=?').get(account.id)?.enabled,
    });
    return true;
  }
  const reply = /^\/reply\/([\w-]+)$/.exec(tail);
  if (reply && method === 'POST') {
    const e = db
      .prepare(
        `SELECT e.* FROM engagement_events e JOIN social_accounts a ON a.id=e.account
      JOIN engagement_accounts s ON s.account=a.id WHERE a.workspace_id=? AND e.id=? AND e.kind='dm' AND s.enabled=1`,
      )
      .get(workspaceId, reply[1]);
    if (!e) fail(404, '수신 중인 대화를 찾을 수 없습니다.');
    const text = stringField(body.text, '메시지', 1000),
      key = 'manual:' + stringField(body.requestId, '요청 ID', 100);
    const previous = db
      .prepare('SELECT id,state,payload FROM engagement_actions WHERE event=? AND request_key=?')
      .get(e.id, key);
    if (previous && JSON.parse(previous.payload).text !== text)
      fail(409, '다른 메시지가 같은 요청 ID를 사용 중입니다.');
    if (previous) {
      send(200, { id: previous.id, state: previous.state });
      return true;
    }
    if (e.stamp + day <= Date.now()) fail(409, '답장 가능 시간이 지났습니다.');
    const pending = db
      .prepare(
        `SELECT 1 FROM engagement_actions j JOIN engagement_events e ON e.id=j.event
      WHERE e.account=? AND e.person=? AND j.kind='manual' AND j.state IN ('queued','sending','unknown') AND json_extract(j.payload,'$.text')=?`,
      )
      .get(e.account, e.person, text);
    if (pending) fail(409, '같은 메시지의 전송 결과를 먼저 확인하세요.');
    send(202, enqueue(db, e, null, 'manual', key, { text }, e.stamp + day));
    return true;
  }
  fail(404, '요청한 대화 기능을 찾을 수 없습니다.');
}
