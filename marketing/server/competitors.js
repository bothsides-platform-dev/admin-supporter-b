import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { fail, stringField, transaction } from './common.js';
import { metaGraph } from './meta.js';

const DAY = 86400000;
const day = (time) => new Date(time + 9 * 3600000).toISOString().slice(0, 10);
const nowOf = (ctx) => (typeof ctx.now === 'function' ? ctx.now() : Date.now());
const tomorrow = (time) => Date.parse(day(time) + 'T00:00:00+09:00') + DAY;
const validChannels = ['threads', 'instagram'];
const metricsNames = {
  followers: '팔로워',
  postCount: '프로필 게시물 수',
  likes7: '최근 7일 좋아요',
  replies7: '최근 7일 답글',
  quotes7: '최근 7일 인용',
  reposts7: '최근 7일 재게시',
  views7: '최근 7일 조회',
};
const postNames = { views: '조회', likes: '좋아요', comments: '댓글' };
const readMetrics = (fields) =>
  Object.fromEntries(Object.entries(fields).filter(([, n]) => Number.isSafeInteger(n) && n >= 0));
const text = (s, max = 5000) => (typeof s === 'string' ? s.slice(0, max) : '');

export function initCompetitors(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS competitor_tags(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,name TEXT NOT NULL,color TEXT NOT NULL,UNIQUE(workspace_id,name));
  CREATE TABLE IF NOT EXISTS competitors(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    channel TEXT NOT NULL,username TEXT NOT NULL,external_id TEXT,source_id TEXT NOT NULL,scope_id TEXT NOT NULL DEFAULT '',tag_ids TEXT NOT NULL DEFAULT '[]',
    next_at INTEGER NOT NULL,lease_id TEXT,lease_until INTEGER NOT NULL DEFAULT 0,last_error TEXT,UNIQUE(workspace_id,channel,username,scope_id));
  CREATE INDEX IF NOT EXISTS competitors_due ON competitors(next_at,lease_until);
  CREATE TABLE IF NOT EXISTS competitor_samples(target TEXT NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,day TEXT NOT NULL,at INTEGER NOT NULL,profile TEXT NOT NULL,PRIMARY KEY(target,day));
  CREATE TABLE IF NOT EXISTS competitor_post_samples(target TEXT NOT NULL REFERENCES competitors(id) ON DELETE CASCADE,post_id TEXT NOT NULL,day TEXT NOT NULL,at INTEGER NOT NULL,published INTEGER,format TEXT NOT NULL,body TEXT NOT NULL,url TEXT NOT NULL,metrics TEXT NOT NULL,PRIMARY KEY(target,post_id,day));
  CREATE INDEX IF NOT EXISTS competitor_post_days ON competitor_post_samples(target,day);
  CREATE TABLE IF NOT EXISTS competitor_previews(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,channel TEXT NOT NULL,username TEXT NOT NULL,source_id TEXT NOT NULL,at INTEGER NOT NULL,batch TEXT NOT NULL,saved_id TEXT);`);
}

function normalizeUsername(name) {
  const handle = stringField(name, '사용자명', 32).replace(/^@/u, '').toLowerCase();
  if (!/^[a-z0-9._]{1,30}$/u.test(handle)) fail(400, '공개 프로필의 정확한 사용자명을 입력하세요.');
  return handle;
}
function connected(ctx, id, channel) {
  if (typeof id !== 'string') fail(400, '조회에 사용할 연결 계정을 선택하세요.');
  const row = ctx.db
    .prepare('SELECT * FROM social_accounts WHERE workspace_id=? AND id=?')
    .get(ctx.workspaceId, id);
  if (!row || (channel && row.channel !== channel))
    fail(404, '워크스페이스에서 해당 연결 계정을 찾지 못했습니다.');
  return row;
}
function safePostUrl(channel, value) {
  try {
    const url = new URL(value);
    const hosts = channel === 'threads' ? ['threads.com', 'threads.net'] : ['instagram.com'];
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      hosts.includes(url.hostname.replace(/^www\./, ''))
      ? url.href
      : '';
  } catch {
    return '';
  }
}
function publicPost(channel, p) {
  const published = Date.parse(p.timestamp),
    types = {
      IMAGE: 'image',
      VIDEO: 'video',
      TEXT_POST: 'text',
      CAROUSEL: 'carousel',
      CAROUSEL_ALBUM: 'carousel',
      AUDIO: 'audio',
    };
  return {
    id: String(p.id),
    body: text(p.text ?? p.caption),
    format: types[p.media_type] || 'other',
    url: safePostUrl(channel, p.permalink),
    published: Number.isFinite(published) ? published : null,
    metrics:
      channel === 'instagram'
        ? readMetrics({ likes: p.like_count, comments: p.comments_count, views: p.view_count })
        : {},
  };
}
async function discover(ctx, channel, username, account) {
  if (!validChannels.includes(channel)) fail(400, 'Threads 또는 Instagram을 선택하세요.');
  if (channel === 'threads' && ctx.env?.COMPETITOR_THREADS !== '1')
    fail(503, 'COMPETITOR_THREADS와 Threads 프로필 검색 권한을 설정하고 계정을 다시 연결하세요.');
  if (channel === 'instagram' && ctx.env?.COMPETITOR_INSTAGRAM !== '1')
    fail(
      503,
      'COMPETITOR_INSTAGRAM과 Instagram Business Discovery 권한을 설정하고 계정을 다시 연결하세요.',
    );
  const access = await ctx.accountToken(account);
  async function get(endpoint, parameters) {
    const url = new URL(endpoint);
    url.search = new URLSearchParams(parameters);
    let res;
    try {
      res = await ctx.request(url, {
        headers: { Authorization: 'Bearer ' + access },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      fail(502, '공식 API에 연결할 수 없습니다. 잠시 후 다시 시도하세요.');
    }
    if (!res.ok) {
      await res.body?.cancel();
      fail(
        res.status === 429 ? 429 : 422,
        '공식 API가 조회를 거절했습니다 (HTTP ' +
          res.status +
          '). 공개 계정 조건, 앱 승인과 연결 계정 권한을 확인하세요.',
      );
    }
    const result = await res.json();
    if (result.error) fail(422, '공식 API가 공개 프로필 정보를 제공하지 않았습니다.');
    return result;
  }
  let p, posts, metrics;
  if (channel === 'threads') {
    const root = 'https://graph.threads.com/v1.0/';
    p = await get(root + 'profile_lookup', { username });
    if (p.username?.toLowerCase() !== username)
      fail(404, '조건에 맞는 Threads 공개 계정을 찾지 못했습니다.');
    const page = await get(root + 'profile_posts', {
      username,
      fields: 'id,username,text,media_type,permalink,timestamp',
      limit: '25',
    });
    if (!Array.isArray(page.data)) fail(502, 'Threads 게시물 응답을 읽지 못했습니다.');
    posts = page.data.filter((item) => !item.username || item.username.toLowerCase() === username);
    metrics = readMetrics({
      followers: p.follower_count,
      likes7: p.likes_count,
      quotes7: p.quotes_count,
      reposts7: p.reposts_count,
      views7: p.views_count,
      replies7: p.replies_count,
    });
  } else {
    const result = await get(metaGraph + '/' + encodeURIComponent(account.external_id), {
      fields:
        'business_discovery.username(' +
        username +
        '){id,username,name,biography,followers_count,media_count,media.limit(25){id,caption,timestamp,media_type,permalink,like_count,comments_count,view_count}}',
    });
    p = result.business_discovery;
    if (!p?.id || p.username?.toLowerCase() !== username)
      fail(404, '공개 Instagram 비즈니스·크리에이터 계정을 찾지 못했습니다.');
    if (p.media && !Array.isArray(p.media.data)) fail(502, 'Instagram 게시물 응답을 읽지 못했습니다.');
    posts = p.media?.data || [];
    metrics = readMetrics({ followers: p.followers_count, postCount: p.media_count });
  }
  return {
    profile: {
      username,
      externalId: p.id ? String(p.id) : null,
      name: text(p.name, 200) || username,
      bio: text(p.biography, 2000),
      metrics,
    },
    posts: posts
      .slice(0, 25)
      .filter((i) => i.id)
      .map((i) => publicPost(channel, i)),
  };
}
function saveSamples(db, id, batch, at) {
  const stamp = day(at);
  db.prepare(
    'INSERT INTO competitor_samples VALUES(?,?,?,?) ON CONFLICT(target,day) DO UPDATE SET at=excluded.at,profile=excluded.profile',
  ).run(id, stamp, at, JSON.stringify(batch.profile));
  const query = db.prepare(
    `INSERT INTO competitor_post_samples VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(target,post_id,day) DO UPDATE SET at=excluded.at,published=excluded.published,format=excluded.format,body=excluded.body,url=excluded.url,metrics=excluded.metrics`,
  );
  for (const p of batch.posts)
    query.run(id, p.id, stamp, at, p.published, p.format, p.body, p.url, JSON.stringify(p.metrics));
}
function settings(ctx, body, old) {
  const scope = stringField(body.scopeId ?? old?.scope_id ?? '', '공유할 계정', 100, false);
  if (scope) connected(ctx, scope);
  const tags = body.tags ?? JSON.parse(old?.tag_ids || '[]');
  if (
    !Array.isArray(tags) ||
    tags.length > 3 ||
    !tags.every(
      (t) =>
        typeof t === 'string' &&
        ctx.db
          .prepare('SELECT 1 FROM competitor_tags WHERE workspace_id=? AND id=?')
          .get(ctx.workspaceId, t),
    )
  )
    fail(400, '이 워크스페이스의 태그를 3개까지 선택하세요.');
  return { scope, tags: JSON.stringify([...new Set(tags)]) };
}
function loadTarget(ctx, id) {
  const row = ctx.db
    .prepare('SELECT * FROM competitors WHERE workspace_id=? AND id=?')
    .get(ctx.workspaceId, id);
  if (!row) fail(404, '경쟁 계정을 찾지 못했습니다.');
  return row;
}
async function syncTarget(ctx, row) {
  const db = ctx.db,
    now = nowOf(ctx),
    lease = randomUUID();
  if (
    !db
      .prepare(
        'UPDATE competitors SET lease_id=?,lease_until=? WHERE id=? AND workspace_id=? AND lease_until<=?',
      )
      .run(lease, now + 120000, row.id, row.workspace_id, now).changes
  )
    fail(409, '이미 이 계정을 수집하고 있습니다.');
  const targetCtx = { ...ctx, workspaceId: row.workspace_id };
  try {
    const account = connected(targetCtx, row.source_id, row.channel);
    const batch = await discover(targetCtx, row.channel, row.username, account);
    if (row.external_id && batch.profile.externalId && row.external_id !== batch.profile.externalId)
      fail(409, '사용자명의 소유 계정이 변경되었습니다. 기존 이력을 확인하고 새로 추가하세요.');
    const at = nowOf(ctx);
    transaction(db, () => {
      if (
        !db
          .prepare(
            'UPDATE competitors SET lease_id=NULL,lease_until=0,next_at=?,last_error=NULL WHERE id=? AND lease_id=? AND source_id=?',
          )
          .run(tomorrow(at), row.id, lease, row.source_id).changes
      )
        fail(409, '수집 중 계정 설정이 변경되었습니다.');
      saveSamples(db, row.id, batch, at);
    });
    return { at, posts: batch.posts.length };
  } catch (err) {
    db.prepare(
      'UPDATE competitors SET lease_id=NULL,lease_until=0,next_at=?,last_error=? WHERE id=? AND lease_id=?',
    ).run(
      now + (err.status === 429 ? 3600000 : 4 * 3600000),
      err.status ? err.message : '공식 API 수집에 실패했습니다.',
      row.id,
      lease,
    );
    throw err;
  }
}
export async function runCompetitorQueue(ctx) {
  const now = nowOf(ctx);
  const row = ctx.db
    .prepare('SELECT * FROM competitors WHERE next_at<=? AND lease_until<=? ORDER BY next_at,id LIMIT 1')
    .get(now, now);
  if (!row) return false;
  try {
    await syncTarget(ctx, row);
  } catch (err) {
    if (!err.status) console.error('경쟁사 수집 실패:', err.name);
  }
  return true;
}
function report(ctx, exporting = false) {
  const { db, workspaceId } = ctx,
    params = ctx.url.searchParams,
    now = nowOf(ctx);
  const from = params.get('from') || day(now - 29 * DAY),
    to = params.get('to') || day(now);
  const calendar = (s) =>
    /^\d{4}-\d\d-\d\d$/u.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(Date.parse(s)).toISOString().startsWith(s);
  if (!calendar(from) || !calendar(to) || to < from || Date.parse(to) - Date.parse(from) >= 366 * DAY)
    fail(400, '조회 기간을 1~366일로 입력하세요.');
  const tags = db
    .prepare('SELECT id,name,color FROM competitor_tags WHERE workspace_id=? ORDER BY name')
    .all(workspaceId);
  const accounts = db
    .prepare('SELECT id,name,channel FROM social_accounts WHERE workspace_id=? ORDER BY name')
    .all(workspaceId);
  const targets = db
    .prepare(
      'SELECT id,channel,username,scope_id AS scopeId,source_id AS sourceId,tag_ids AS tags,last_error AS error FROM competitors WHERE workspace_id=? ORDER BY channel,username',
    )
    .all(workspaceId)
    .map((t) => ({ ...t, tags: JSON.parse(t.tags) }));
  const filtered = targets.filter(
    (t) =>
      (!params.get('id') || params.get('id') === t.id) &&
      (!params.get('tag') || t.tags.includes(params.get('tag'))) &&
      (!params.get('scope') || !t.scopeId || t.scopeId === params.get('scope')),
  );
  const ids = JSON.stringify(filtered.map((t) => t.id));
  const history = db
    .prepare(
      'SELECT target,day,at,profile FROM competitor_samples WHERE target IN (SELECT value FROM json_each(?)) AND day BETWEEN ? AND ? ORDER BY day',
    )
    .all(ids, from, to)
    .map((r) => ({ ...r, profile: JSON.parse(r.profile) }));
  const rows = filtered.map((t) => {
    const points = history.filter((p) => p.target === t.id),
      first = points[0]?.profile.metrics.followers,
      last = points.at(-1),
      end = last?.profile.metrics.followers;
    return {
      ...t,
      last: last || null,
      change: points.length > 1 && first != null && end != null ? end - first : null,
    };
  });
  const format = params.get('format') || '';
  const orderMap = {
    recent: 'published',
    views: "json_extract(metrics,'$.views')",
    likes: "json_extract(metrics,'$.likes')",
    comments: "json_extract(metrics,'$.comments')",
  };
  const sort = params.get('sort') || 'recent';
  if (!Object.hasOwn(orderMap, sort)) fail(400, '게시물 정렬 기준을 확인하세요.');
  const page = Number(params.get('page') || 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000000)
    fail(400, '게시물 페이지를 확인하세요.');
  const candidates = `FROM (
    SELECT *,ROW_NUMBER() OVER(PARTITION BY target,post_id ORDER BY day DESC) AS n FROM competitor_post_samples
    WHERE target IN (SELECT value FROM json_each(?)) AND day BETWEEN ? AND ?) WHERE n=1 AND (?='' OR format=?)`;
  const filters = [ids, from, to, format, format];
  const total = db.prepare('SELECT COUNT(*) AS n ' + candidates).get(...filters).n;
  const posts = db
    .prepare(
      'SELECT target,post_id AS id,at,published,format,body,url,metrics ' +
        candidates +
        ' ORDER BY ' +
        orderMap[sort] +
        ' DESC NULLS LAST,published DESC,post_id LIMIT ? OFFSET ?',
    )
    .all(...filters, exporting ? -1 : 50, exporting ? 0 : (page - 1) * 50)
    .map((p) => ({ ...p, metrics: JSON.parse(p.metrics) }));
  return {
    from,
    to,
    tags,
    accounts,
    targets,
    rows,
    history,
    posts,
    total,
    page,
    threadsEnabled: ctx.env?.COMPETITOR_THREADS === '1',
    instagramEnabled: ctx.env?.COMPETITOR_INSTAGRAM === '1',
  };
}
function exportData(data, type) {
  const byId = new Map(data.rows.map((t) => [t.id, t]));
  const profileRows = [
    ['채널', '사용자명', '기준일', ...Object.values(metricsNames)],
    ...data.history.map((p) => [
      byId.get(p.target).channel,
      byId.get(p.target).username,
      p.day,
      ...Object.keys(metricsNames).map((k) => p.profile.metrics[k] ?? null),
    ]),
  ];
  const postRows = [
    [
      '채널',
      '사용자명',
      '게시물 ID',
      '게시일',
      '수집일',
      '형식',
      '본문',
      '원문 URL',
      ...Object.values(postNames),
    ],
    ...data.posts.map((p) => [
      byId.get(p.target).channel,
      byId.get(p.target).username,
      p.id,
      p.published ? new Date(p.published).toISOString() : null,
      day(p.at),
      p.format,
      p.body,
      p.url,
      ...Object.keys(postNames).map((k) => p.metrics[k] ?? null),
    ]),
  ];
  const file = (mime, buffer) => ({
    mime,
    name: '경쟁사-' + data.from + '-' + data.to + '.' + type,
    base64: Buffer.from(buffer).toString('base64'),
  });
  if (type === 'json')
    return file(
      'application/json',
      JSON.stringify({ profiles: data.rows, history: data.history, posts: data.posts }, null, 2),
    );
  if (type === 'csv') {
    const cell = (v) => {
      if (v == null) return '';
      const s = String(v);
      return (
        '"' +
        ((typeof v === 'string' && /^[\s]*[=+@-]/u.test(s) ? "'" : '') + s).replaceAll('"', '""') +
        '"'
      );
    };
    return file(
      'text/csv;charset=utf-8',
      '\uFEFF' + postRows.map((r) => r.map(cell).join(',')).join('\r\n'),
    );
  }
  if (type !== 'xlsx') fail(400, '내보낼 형식을 고르세요.');
  const book = new ExcelJS.Workbook();
  book.addWorksheet('게시물').addRows(postRows);
  book.addWorksheet('프로필 추세').addRows(profileRows);
  return book.xlsx
    .writeBuffer()
    .then((b) => file('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', b));
}
export async function handleCompetitors(ctx) {
  const { db, workspaceId, body = {}, method, pathname, send } = ctx;
  const match = /^\/api\/competitors(?:\/([\w-]+))?(?:\/([\w-]+))?$/u.exec(pathname);
  if (!match) return false;
  const [, id, sub] = match;
  if (method === 'GET' && !sub && (!id || id === 'export')) {
    const data = report(ctx, id === 'export');
    send(200, id ? await exportData(data, ctx.url.searchParams.get('file')) : data);
  } else if (id === 'lookup' && !sub && method === 'POST') {
    const channel = body.channel,
      username = normalizeUsername(body.username);
    if (!validChannels.includes(channel)) fail(400, '공식 검색을 지원하는 채널을 선택하세요.');
    const account = connected(ctx, body.sourceId, channel);
    const batch = await discover(ctx, channel, username, account),
      token = randomUUID(),
      at = nowOf(ctx);
    db.prepare('DELETE FROM competitor_previews WHERE at<?').run(at - 600000);
    db.prepare('INSERT INTO competitor_previews VALUES(?,?,?,?,?,?,?,NULL)').run(
      token,
      workspaceId,
      channel,
      username,
      account.id,
      at,
      JSON.stringify(batch),
    );
    send(200, { token, profile: batch.profile, count: batch.posts.length });
  } else if (!id && method === 'POST') {
    const now = nowOf(ctx);
    send(
      201,
      transaction(db, () => {
        const p = db
          .prepare('SELECT * FROM competitor_previews WHERE workspace_id=? AND id=? AND at>=?')
          .get(workspaceId, stringField(body.token, '검색 결과', 100), now - 600000);
        if (!p) fail(404, '검색 결과가 만료되었습니다. 계정을 다시 검색하세요.');
        if (p.saved_id) {
          loadTarget(ctx, p.saved_id);
          return { id: p.saved_id };
        }
        connected(ctx, p.source_id, p.channel);
        const s = settings(ctx, body),
          batch = JSON.parse(p.batch),
          id = randomUUID();
        const saved = db
          .prepare(
            'INSERT OR IGNORE INTO competitors(id,workspace_id,channel,username,external_id,source_id,scope_id,tag_ids,next_at) VALUES(?,?,?,?,?,?,?,?,?)',
          )
          .run(
            id,
            workspaceId,
            p.channel,
            p.username,
            batch.profile.externalId,
            p.source_id,
            s.scope,
            s.tags,
            tomorrow(p.at),
          );
        if (!saved.changes) fail(409, '이 범위에 같은 경쟁 계정이 이미 있습니다.');
        saveSamples(db, id, batch, p.at);
        db.prepare('UPDATE competitor_previews SET saved_id=? WHERE id=?').run(id, p.id);
        return { id };
      }),
    );
  } else if (
    id === 'tags' &&
    ((!sub && method === 'POST') || (sub && ['PATCH', 'DELETE'].includes(method)))
  ) {
    const tid = sub || randomUUID();
    if (
      sub &&
      !db.prepare('SELECT 1 FROM competitor_tags WHERE workspace_id=? AND id=?').get(workspaceId, tid)
    )
      fail(404, '태그를 찾지 못했습니다.');
    if (method === 'DELETE') {
      transaction(db, () => {
        for (const t of db
          .prepare('SELECT id,tag_ids FROM competitors WHERE workspace_id=?')
          .all(workspaceId)) {
          const tags = JSON.parse(t.tag_ids);
          if (tags.includes(tid))
            db.prepare('UPDATE competitors SET tag_ids=? WHERE id=?').run(
              JSON.stringify(tags.filter((key) => key !== tid)),
              t.id,
            );
        }
        db.prepare('DELETE FROM competitor_tags WHERE id=? AND workspace_id=?').run(tid, workspaceId);
      });
    } else {
      const name = stringField(body.name, '태그 이름', 40),
        color = body.color;
      if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/iu.test(color))
        fail(400, '태그 색상을 확인하세요.');
      if (
        db
          .prepare('SELECT 1 FROM competitor_tags WHERE workspace_id=? AND name=? AND id<>?')
          .get(workspaceId, name, tid)
      )
        fail(409, '같은 이름의 태그가 있습니다.');
      db.prepare(
        'INSERT INTO competitor_tags VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,color=excluded.color',
      ).run(tid, workspaceId, name, color);
    }
    send(200, { id: tid });
  } else if (
    id &&
    ((sub === 'sync' && method === 'POST') || (!sub && ['PATCH', 'DELETE'].includes(method)))
  ) {
    const row = loadTarget(ctx, id);
    if (sub === 'sync') send(200, await syncTarget(ctx, row));
    else if (method === 'DELETE') {
      db.prepare('DELETE FROM competitors WHERE id=? AND workspace_id=?').run(id, workspaceId);
      send(200, { id });
    } else {
      const s = settings(ctx, body, row),
        source = connected(ctx, body.sourceId ?? row.source_id, row.channel);
      if (
        db
          .prepare(
            'SELECT 1 FROM competitors WHERE workspace_id=? AND channel=? AND username=? AND scope_id=? AND id<>?',
          )
          .get(workspaceId, row.channel, row.username, s.scope, id)
      )
        fail(409, '같은 공유 범위에 이미 있는 경쟁사입니다.');
      db.prepare(
        'UPDATE competitors SET scope_id=?,tag_ids=?,source_id=?,lease_until=0,lease_id=NULL WHERE workspace_id=? AND id=?',
      ).run(s.scope, s.tags, source.id, workspaceId, id);
      send(200, { id });
    }
  } else fail(405, '지원하지 않는 경쟁사 요청입니다.');
  return true;
}
