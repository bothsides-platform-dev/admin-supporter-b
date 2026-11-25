import { fetchPublic } from './public-download.js';
import { randomUUID } from 'node:crypto';
import { fail, transaction } from './common.js';
import { canonical, shopCatalog } from './rank-urls.js';

const day = 86_400_000;
export const captureDays = 90;
const clock = (ctx) => ctx.now?.() ?? Date.now();
const root = 'https://api.dataforseo.com/v3/serp/';
const idPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
export const mobileConfigured = (env) => Boolean(env.DATAFORSEO_LOGIN && env.DATAFORSEO_PASSWORD);

// The oldest targets across an organization keep measuring after a downgrade.
export function rankEntitlementFilter(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='billing_caps'").get()) return '1';
  return `NOT EXISTS (SELECT 1 FROM workspace_org w JOIN billing_org b ON b.org=w.org
    LEFT JOIN billing_caps c ON c.org=b.org WHERE w.workspace_id=t.workspace_id AND b.enrolled=1
    AND (COALESCE(c.keywords,0)<=0 OR COALESCE(c.keywords,0)<(
      SELECT count(*) FROM rank_targets r JOIN workspace_org wr ON wr.workspace_id=r.workspace_id
      WHERE wr.org=w.org AND r.rowid<=t.rowid)))`;
}

export function initRankMobile(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS rank_mobile (
    id TEXT PRIMARY KEY, target TEXT NOT NULL REFERENCES rank_targets(id) ON DELETE CASCADE,
    keyword TEXT NOT NULL,url TEXT NOT NULL,category TEXT NOT NULL,advertiser TEXT NOT NULL,
    requested INTEGER NOT NULL,trigger TEXT NOT NULL,state TEXT NOT NULL,next_at INTEGER NOT NULL,
    lease TEXT,lease_until INTEGER NOT NULL DEFAULT 0,provider_id TEXT,checked_at INTEGER,
    visible INTEGER,ad_rank INTEGER,local_rank INTEGER,title TEXT,detail TEXT NOT NULL DEFAULT '',
    capture_error TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS rank_mobile_target ON rank_mobile(target,requested DESC);
    CREATE INDEX IF NOT EXISTS rank_mobile_queue ON rank_mobile(state,next_at,lease_until);
    CREATE UNIQUE INDEX IF NOT EXISTS rank_mobile_pending ON rank_mobile(target)
      WHERE state IN ('queued','submitting','waiting','capturing');
    CREATE TABLE IF NOT EXISTS rank_capture_images(job TEXT PRIMARY KEY REFERENCES rank_mobile(id) ON DELETE CASCADE,
      at INTEGER NOT NULL, ext TEXT NOT NULL, image BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS rank_capture_expiry ON rank_capture_images(at);
    CREATE TABLE IF NOT EXISTS rank_capture_prefs(target TEXT PRIMARY KEY REFERENCES rank_targets(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS rank_manual_runs(org TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      keyword TEXT NOT NULL,requested INTEGER NOT NULL,job TEXT PRIMARY KEY);
    CREATE INDEX IF NOT EXISTS rank_manual_org_time ON rank_manual_runs(org,requested);
    CREATE TABLE IF NOT EXISTS rank_capture_slots(org TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      keyword TEXT NOT NULL,PRIMARY KEY(org,keyword));`);
}

function entitlement(ctx, workspace) {
  const row = ctx.db
    .prepare(
      `SELECT b.org,b.extras,b.start,b.end,b.paid_plan FROM workspace_org w
    JOIN billing_org b ON b.org=w.org WHERE w.workspace_id=?`,
    )
    .get(workspace);
  const now = clock(ctx);
  return {
    org: row?.org,
    full: Boolean(
      row && row.paid_plan && row.start <= now && now < row.end && JSON.parse(row.extras).captures === 1,
    ),
  };
}
const normalized = (s) => s.normalize('NFC').replace(/\s+/gu, '').toLowerCase();
export function captureState(ctx, row) {
  const { org, full } = entitlement(ctx, row.workspace_id);
  const keyword = normalized(row.keyword);
  const free = Boolean(
    ctx.db.prepare('SELECT 1 FROM rank_capture_slots WHERE org=? AND keyword=?').get(org, keyword),
  );
  const pref = ctx.db.prepare('SELECT enabled FROM rank_capture_prefs WHERE target=?').get(row.id);
  return full ? pref?.enabled !== 0 : free && pref?.enabled === 1;
}
export function setCapture(ctx, row) {
  if (!mobileConfigured(ctx.env)) fail(503, '모바일 검색결과 제공자 연결이 필요합니다.');
  if (typeof ctx.body.enabled !== 'boolean') fail(400, '캡처 설정을 선택하세요.');
  return transaction(ctx.db, () => {
    const { org, full } = entitlement(ctx, row.workspace_id);
    if (!org) fail(409, '키워드의 조직을 찾을 수 없습니다.');
    if (ctx.body.enabled && !full) {
      const keyword = normalized(row.keyword);
      if (
        !ctx.db.prepare('SELECT 1 FROM rank_capture_slots WHERE org=? AND keyword=?').get(org, keyword)
      ) {
        if (ctx.db.prepare('SELECT count(*) n FROM rank_capture_slots WHERE org=?').get(org).n >= 3)
          fail(402, '조직의 무료 캡처 키워드 3개를 모두 사용했습니다.');
        ctx.db.prepare('INSERT INTO rank_capture_slots VALUES(?,?)').run(org, keyword);
      }
    }
    ctx.db
      .prepare(
        'INSERT INTO rank_capture_prefs VALUES(?,?) ON CONFLICT(target) DO UPDATE SET enabled=excluded.enabled',
      )
      .run(row.id, Number(ctx.body.enabled));
    return { enabled: captureState(ctx, row) };
  });
}

const publicColumns = `j.id,j.keyword,j.url,j.category,j.requested,j.trigger,j.state,j.checked_at AS checkedAt,
  j.visible,j.ad_rank AS adRank,j.local_rank AS localRank,j.detail,j.capture_error AS captureError,
  EXISTS(SELECT 1 FROM rank_capture_images i WHERE i.job=j.id AND i.at>?) AS hasCapture`;
export function mobileHistory(ctx, row, { latest = false, offset = 0 } = {}) {
  const statement = latest
    ? `SELECT ${publicColumns} FROM rank_mobile j WHERE j.target=? AND j.keyword=? AND j.url=? AND j.category=? ORDER BY j.requested DESC,j.rowid DESC LIMIT 1`
    : `SELECT ${publicColumns} FROM rank_mobile j WHERE j.target=? ORDER BY j.requested DESC,j.rowid DESC LIMIT 51 OFFSET ?`;
  const q = ctx.db.prepare(statement),
    args = [clock(ctx) - captureDays * day, row.id];
  return latest ? (q.get(...args, row.keyword, row.url, row.category) ?? null) : q.all(...args, offset);
}

export function queueMobile(ctx, row, trigger) {
  return transaction(ctx.db, () => {
    const db = ctx.db,
      now = clock(ctx);
    const pending = db
      .prepare(
        "SELECT id,keyword,url,category FROM rank_mobile WHERE target=? AND state IN ('queued','submitting','waiting','capturing')",
      )
      .get(row.id);
    if (pending) {
      if (
        pending.keyword === row.keyword &&
        pending.url === row.url &&
        pending.category === row.category
      )
        return pending.id;
      db.prepare(
        "UPDATE rank_mobile SET state='error',detail='키워드 또는 대상이 수정되었습니다.',lease=NULL,lease_until=0 WHERE id=?",
      ).run(pending.id);
    }
    // Days are counted in Korea Standard Time.
    const start = Math.floor((now + 9 * 3600000) / day) * day - 9 * 3600000;
    const id = randomUUID();
    if (trigger === 'schedule') {
      // The Naver search API retries on its own; the paid mobile task runs once per target per day.
      const prior = db
        .prepare(
          'SELECT id FROM rank_mobile WHERE target=? AND keyword=? AND url=? AND category=? AND requested>=? ORDER BY requested DESC LIMIT 1',
        )
        .get(row.id, row.keyword, row.url, row.category, start);
      if (prior) return prior.id;
    } else {
      const org = db
        .prepare('SELECT org FROM workspace_org WHERE workspace_id=?')
        .get(row.workspace_id)?.org;
      if (!org) fail(409, '키워드의 조직을 찾을 수 없습니다.');
      // Manual runs are limited per organization and normalized keyword, so editing a target
      // or adding a duplicate target cannot request the same paid page again within the hour.
      const keyword = normalized(row.keyword);
      const prior = db
        .prepare(
          'SELECT job FROM rank_manual_runs WHERE org=? AND keyword=? AND requested>? ORDER BY requested DESC LIMIT 1',
        )
        .get(org, keyword, now - 3600000);
      if (prior) {
        const same = db
          .prepare(
            'SELECT state FROM rank_mobile WHERE id=? AND target=? AND keyword=? AND url=? AND category=?',
          )
          .get(prior.job, row.id, row.keyword, row.url, row.category);
        // A failed run of the same target may be retried at once; it still counts toward the daily cap.
        if (same && same.state !== 'error') return prior.job;
        if (!same) fail(429, '같은 키워드의 모바일 수동 측정은 한 시간 뒤에 다시 할 수 있습니다.');
      }
      const used = db
        .prepare('SELECT count(*) n FROM rank_manual_runs WHERE org=? AND requested>=?')
        .get(org, start).n;
      if (used >= 50) fail(429, '조직의 모바일 순위 수동 측정은 하루 50회까지 가능합니다.');
      db.prepare('INSERT INTO rank_manual_runs VALUES(?,?,?,?)').run(org, keyword, now, id);
    }
    db.prepare(
      `INSERT INTO rank_mobile(id,target,keyword,url,category,advertiser,requested,trigger,state,next_at)
      VALUES(?,?,?,?,?,?,?,?,'queued',?)`,
    ).run(id, row.id, row.keyword, row.url, row.category, row.advertiser, now, trigger, now);
    return id;
  });
}

async function provider(ctx, path, payload) {
  const response = await ctx.request(root + path, {
    method: payload ? 'POST' : 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(22000),
    headers: {
      Authorization:
        'Basic ' +
        Buffer.from(ctx.env.DATAFORSEO_LOGIN + ':' + ctx.env.DATAFORSEO_PASSWORD).toString('base64'),
      'Content-Type': 'application/json',
    },
    ...(payload && { body: JSON.stringify([payload]) }),
  });
  if (!response.ok) throw Error('모바일 검색 제공자 HTTP ' + response.status);
  const result = await response.json();
  if (result.status_code !== 20000 || result.tasks?.length !== 1)
    throw Error('모바일 검색 제공자 응답 오류');
  return result.tasks[0];
}

function placeId(link) {
  const url = URL.parse(link);
  if (!url || !/^(?:(?:m\.)?place|map)\.naver\.com$/.test(url.hostname)) return null;
  return (
    url.pathname.match(
      /\/(?:entry\/place|place|restaurant|hospital|accommodation|hairshop|nailshop|attraction|[a-z][a-z_-]*)\/(\d+)(?:\/|$)/i,
    )?.[1] ?? null
  );
}
export function mobileResult(job, page) {
  if (
    !Number.isInteger(page?.items_count) ||
    !(Array.isArray(page.items) || (page.items === null && page.items_count === 0)) ||
    page.items_count < 0 ||
    (page.items?.length ?? 0) > page.items_count
  )
    throw Error('모바일 검색 결과 형식 오류');
  const complete = page.items_count === (page.items?.length ?? 0);
  const expected = canonical(job.url),
    place = job.category === 'place' && placeId(job.url),
    product = job.category === 'shop' && shopCatalog(job.url);
  let visible = 0,
    adRank = null,
    localRank = null,
    title = null,
    ads = 0,
    locals = 0;
  const items = (page.items ?? [])
    .filter((i) => i?.page === undefined || i.page === 1)
    .sort((a, b) => (a.rank_absolute ?? Infinity) - (b.rank_absolute ?? Infinity));
  for (const item of items) {
    const paid = item.type === 'paid' || item.is_paid === true;
    if (paid) ads++;
    if (item.type === 'local_pack' && !paid) locals++;
    const candidates = [item, ...(Array.isArray(item.items) ? item.items : [])];
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== 'object') continue;
      const link = typeof candidate.url === 'string' ? candidate.url : null;
      if (
        !(
          (link &&
            (canonical(link) === expected ||
              (place && placeId(link) === place) ||
              (product && shopCatalog(link) === product))) ||
          (place && item.type === 'local_pack' && String(candidate.cid) === place)
        )
      )
        continue;
      visible = 1;
      if (typeof candidate.title === 'string') title ??= candidate.title.slice(0, 200);
      if (paid)
        adRank ??= complete
          ? ads
          : item.type === 'paid' && Number.isInteger(item.rank_group)
            ? item.rank_group
            : null;
      if (item.type === 'local_pack' && !paid) localRank ??= complete ? locals : null;
    }
  }
  if (!visible && !complete)
    throw Error('모바일 검색 제공자가 결과 일부만 반환해 미노출을 확인할 수 없습니다.');
  return { visible, adRank, localRank, title };
}

async function getCapture(ctx, remote) {
  const task = await provider(ctx, 'screenshot', { task_id: remote, browser_preset: 'mobile', page: 1 });
  const link = URL.parse(task.result?.[0]?.items?.[0]?.image);
  if (
    task.status_code !== 20000 ||
    !link ||
    link.origin !== 'https://api.dataforseo.com' ||
    !link.pathname.startsWith('/cdn/s/') ||
    link.username ||
    link.password
  )
    throw Error('캡처 주소를 확인할 수 없습니다.');
  const res = await ctx.request(link, { redirect: 'manual', signal: AbortSignal.timeout(22000) });
  let stream = res.body;
  if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location')) {
    await stream?.cancel();
    stream = await fetchPublic(new URL(res.headers.get('location'), link).href, 2, 22000);
  } else if (!res.ok) throw Error('캡처를 읽을 수 없습니다.');
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > 16 * 1024 ** 2) throw Error('캡처가 16MiB를 초과합니다.');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  const ext = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    ? 'png'
    : bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))
      ? 'jpg'
      : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
        ? 'webp'
        : null;
  if (!ext) throw Error('제공된 캡처가 이미지가 아닙니다.');
  return { bytes, ext };
}

export async function runMobileQueue(ctx) {
  const db = ctx.db,
    now = clock(ctx);
  db.prepare('DELETE FROM rank_manual_runs WHERE requested<=?').run(now-2*day);
  db.prepare('DELETE FROM rank_capture_images WHERE at<=?').run(now - captureDays * day);
  if (!mobileConfigured(ctx.env)) return false;
  const lease = randomUUID();
  const job = transaction(db, () => {
    const row = db
      .prepare(
        `SELECT j.*,t.workspace_id FROM rank_mobile j JOIN rank_targets t ON t.id=j.target
      WHERE j.state IN ('queued','submitting','waiting','capturing') AND j.next_at<=? AND j.lease_until<=?
      ORDER BY j.next_at,j.requested,j.rowid LIMIT 1`,
      )
      .get(now, now);
    if (row)
      db.prepare(
        "UPDATE rank_mobile SET lease=?,lease_until=?,state=CASE WHEN state='queued' THEN 'submitting' ELSE state END WHERE id=?",
      ).run(lease, now + 120000, row.id);
    return row;
  });
  if (!job) return false;
  function update(set, ...args) {
    return db
      .prepare('UPDATE rank_mobile SET lease=NULL,lease_until=0,' + set + ' WHERE id=? AND lease=?')
      .run(...args, job.id, lease).changes;
  }
  try {
    if (
      !db
        .prepare('SELECT 1 FROM rank_targets t WHERE t.id=? AND ' + rankEntitlementFilter(db))
        .get(job.target)
    ) {
      update("state='error',detail='현재 조직의 측정 한도를 벗어난 키워드입니다.'");
    } else if (job.state === 'queued') {
      const task = await provider(ctx, 'naver/organic/task_post/', {
        keyword: job.keyword,
        device: 'mobile',
        os: 'android',
        max_crawl_pages: 1,
        depth: 20,
        tag: job.id,
      });
      if (task.status_code !== 20100 || !idPattern.test(task.id))
        throw Error('작업 접수 응답을 확인할 수 없습니다.');
      update("state='waiting',provider_id=?,next_at=?", task.id, now + 15000);
    } else if (job.state === 'submitting') {
      update(
        "state='error',detail=?",
        '접수 결과를 확인할 수 없습니다. 이 요청은 중복 접수하지 않았습니다.',
      );
    } else if (job.state === 'waiting') {
      if (now - job.requested >= day) throw Error('모바일 검색 결과 대기 시간이 지났습니다.');
      const task = await provider(ctx, 'naver/organic/task_get/advanced/' + job.provider_id);
      if (task.id !== job.provider_id) throw Error('모바일 검색 작업 번호가 일치하지 않습니다.');
      if ([40601, 40602].includes(task.status_code)) update('next_at=?', now + 60000);
      else {
        if (task.status_code !== 20000 || task.result?.length !== 1)
          throw Error('모바일 검색 결과를 확인할 수 없습니다.');
        const result = mobileResult(job, task.result[0]),
          target = db.prepare('SELECT * FROM rank_targets WHERE id=?').get(job.target);
        const enabled =
          target &&
          target.keyword === job.keyword &&
          target.url === job.url &&
          captureState(ctx, target);
        update(
          'state=?,checked_at=?,visible=?,ad_rank=?,local_rank=?,title=?,next_at=?',
          enabled ? 'capturing' : 'ready',
          now,
          result.visible,
          result.adRank,
          result.localRank,
          result.title,
          now,
        );
      }
    } else {
      // Once the screenshot POST has started, a retry could charge for the same capture twice.
      if (job.capture_error) {
        update("state='ready'");
        return true;
      }
      const target = db.prepare('SELECT * FROM rank_targets WHERE id=?').get(job.target);
      if (
        !target ||
        target.keyword !== job.keyword ||
        target.url !== job.url ||
        !captureState(ctx, target)
      ) {
        update("state='ready'");
        return true;
      }
      db.prepare(
        "UPDATE rank_mobile SET capture_error='캡처 접수 결과를 확인할 수 없습니다.' WHERE id=? AND lease=?",
      ).run(job.id, lease);
      const { bytes, ext } = await getCapture(ctx, job.provider_id);
      transaction(db, () => {
        if (update("state='ready',capture_error=''"))
          db.prepare('INSERT INTO rank_capture_images VALUES(?,?,?,?)').run(
            job.id,
            job.checked_at,
            ext,
            bytes,
          );
      });
    }
  } catch (err) {
    const msg = /^(모바일 검색|캡처|제공된 캡처|작업 접수)/.test(err.message)
      ? err.message
      : '제공자 요청을 완료하지 못했습니다.';
    if (job.state === 'capturing') update("state='ready',capture_error=?", msg);
    else if (
      job.state === 'waiting' &&
      now - job.requested < day &&
      /HTTP (429|5\d\d)|^제공자 요청/.test(msg)
    )
      update('next_at=?', now + 60000);
    else update("state='error',detail=?", msg);
  }
  return true;
}
