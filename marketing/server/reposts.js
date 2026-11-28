import { billingAllows } from './billing-store.js';
import { fail, transaction } from './common.js';
import { localScheduleClock } from '../public/post-recurrence.js';

const day = 86400000;
export function initReposts(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS repost_jobs (
    post TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,account TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL,original TEXT NOT NULL,due INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'queued',receipt TEXT, detail TEXT,updated INTEGER NOT NULL,
    PRIMARY KEY(post,account));
    CREATE INDEX IF NOT EXISTS repost_due ON repost_jobs(status,due);`);
  // The original receipt and the reshare reservation are committed together.
  for (const event of ['INSERT', 'UPDATE OF status']) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS repost_on_${event === 'INSERT' ? 'insert' : 'update'} AFTER ${event} ON deliveries
      WHEN NEW.status='sent' AND NEW.external_id IS NOT NULL BEGIN
        INSERT OR IGNORE INTO repost_jobs(post,account,workspace_id,original,due,updated)
        SELECT p.id,a.id,p.workspace_id,NEW.external_id,NEW.updated+60000*json_extract(t.value,'$.options.repostMinutes'),NEW.updated
        FROM posts p JOIN social_accounts a ON a.workspace_id=p.workspace_id JOIN json_each(p.targets) t
        WHERE p.id=NEW.post_id AND a.id=NEW.account_id AND json_extract(t.value,'$.accountId')=a.id
        AND a.channel IN ('threads','x','linkedin') AND json_type(t.value,'$.options.repostMinutes')='integer'
        AND json_extract(t.value,'$.options.repostMinutes') BETWEEN 0 AND 43200;
      END`);
  }
}

export async function runRepostQueue(ctx) {
  const { db } = ctx,
    now = Date.now();
  const j = transaction(db, () => {
    db.prepare(
      "UPDATE repost_jobs SET status='unknown',detail='채널에서 재게시 여부를 확인하세요.' WHERE status='sending' AND updated<?",
    ).run(now - 180000);
    const row = db
      .prepare("SELECT * FROM repost_jobs WHERE status='queued' AND due<=? ORDER BY due LIMIT 1")
      .get(now);
    if (row)
      db.prepare("UPDATE repost_jobs SET status='sending',updated=? WHERE post=? AND account=?").run(
        now,
        row.post,
        row.account,
      );
    return row;
  });
  if (!j) return false;
  const done = (state, receipt, detail) =>
    db
      .prepare('UPDATE repost_jobs SET status=?,receipt=?,detail=?,updated=? WHERE post=? AND account=?')
      .run(state, receipt, detail, Date.now(), j.post, j.account);
  const account = db
    .prepare('SELECT * FROM social_accounts WHERE id=? AND workspace_id=?')
    .get(j.account, j.workspace_id);
  if (!account) {
    done('cancelled', null, '계정이 이동되었습니다.');
    return true;
  }
  let submitted = false;
  try {
    if (!billingAllows(db, j.workspace_id, 'publish')) {
      done('cancelled', null, '구독 또는 체험이 종료되었습니다.');
      return true;
    }
    const access = await ctx.accountToken(account);
    const opts = {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(25000),
      headers: { Authorization: 'Bearer ' + access },
    };
    let url;
    if (account.channel === 'x') {
      url = 'https://api.x.com/2/users/' + encodeURIComponent(account.external_id) + '/retweets';
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify({ tweet_id: j.original });
    } else if (account.channel === 'threads') {
      url = 'https://graph.threads.net/v1.0/' + encodeURIComponent(j.original) + '/repost';
    } else {
      if (
        account.external_id.startsWith('urn:li:organization:') &&
        ctx.env.LINKEDIN_ORGANIZATIONS !== '1'
      )
        fail(409, '회사 계정 권한이 필요합니다.');
      const author = account.external_id.startsWith('urn:li:organization:')
        ? account.external_id
        : 'urn:li:person:' + account.external_id;
      url = 'https://api.linkedin.com/rest/posts';
      Object.assign(opts.headers, {
        'Content-Type': 'application/json',
        'Linkedin-Version': ctx.env.LINKEDIN_VERSION || '202611',
        'X-Restli-Protocol-Version': '2.0.0',
      });
      opts.body = JSON.stringify({
        author,
        commentary: '',
        visibility: 'PUBLIC',
        distribution: {
          feedDistribution: 'MAIN_FEED',
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        lifecycleState: 'PUBLISHED',
        reshareContext: { parent: j.original },
      });
    }
    const stillOwned = db
      .prepare(
        `SELECT 1 FROM social_accounts a JOIN posts p ON p.workspace_id=a.workspace_id
      JOIN repost_jobs r ON r.post=p.id AND r.account=a.id WHERE r.status='sending' AND p.id=? AND a.id=? AND a.workspace_id=?`,
      )
      .get(j.post, j.account, j.workspace_id);
    if (!stillOwned) {
      done('cancelled', null, '계정 또는 게시물이 이동되었습니다.');
      return true;
    }
    submitted = true;
    const response = await ctx.request(url, opts);
    if (!response.ok) {
      done(
        response.status >= 500 || response.status === 408 ? 'unknown' : 'failed',
        null,
        '채널 응답 HTTP ' + response.status,
      );
      return true;
    }
    let receipt;
    if (account.channel === 'linkedin') receipt = response.headers.get('x-restli-id');
    else if (account.channel === 'x')
      receipt = (await response.json()).data?.retweeted === true ? j.original : null;
    else {
      const id = (await response.json()).id;
      if (id) {
        const verify = await ctx.request(
          'https://graph.threads.net/v1.0/' + encodeURIComponent(id) + '?fields=id,reposted_post',
          { headers: opts.headers, redirect: 'error', signal: AbortSignal.timeout(18000) },
        );
        if (verify.ok && (await verify.json()).reposted_post?.id === j.original) receipt = id;
      }
    }
    done(
      receipt ? 'sent' : 'unknown',
      receipt || null,
      receipt ? null : '채널에서 재게시 결과를 확인하세요.',
    );
  } catch (err) {
    done(
      submitted ? 'unknown' : 'failed',
      null,
      err.status ? err.message : '채널의 응답을 확인할 수 없습니다.',
    );
  }
  return true;
}

// Recommend only measured local hours. Use a complete local calendar week ahead, including DST transitions.
function recommendation(ctx) {
  const ids = ctx.body.accountIds,
    zone = ctx.body.timezone;
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 100 ||
    ids.some((id) => typeof id !== 'string' || !id)
  )
    fail(400, '연결한 채널을 선택하세요.');
  let clock;
  try {
    clock = localScheduleClock(zone);
  } catch {
    fail(400, '시간대를 확인하세요.');
  }
  const selected = [...new Set(ids)];
  const account = ctx.db.prepare('SELECT 1 FROM social_accounts WHERE id=? AND workspace_id=?');
  if (selected.some((id) => !account.get(id, ctx.workspaceId)))
    fail(404, '연결 계정을 찾을 수 없습니다.');
  const now = Date.now(),
    groups = new Map();
  const rows = ctx.db.prepare(
    'SELECT published,metrics FROM analytics_posts WHERE account_id=? AND published BETWEEN ? AND ?',
  );
  for (const id of selected)
    for (const row of rows.iterate(id, now - 90 * day, now - day)) {
      const metrics = JSON.parse(row.metrics),
        measure = ['likes', 'reactions', 'comments', 'reposts', 'shares', 'quotes', 'saves'].filter(
          (k) => Number.isFinite(metrics[k]),
        );
      if (!measure.length) continue;
      const time = clock.localMinute(new Date(row.published));
      const key = new Date(time + 'Z').getUTCDay() + '-' + time.slice(11, 13);
      const g = groups.get(key) || { count: 0, total: 0 };
      g.count++;
      g.total += measure.reduce((sum, k) => sum + metrics[k], 0);
      groups.set(key, g);
    }
  const choices = [];
  const first = Date.parse(clock.localDate(new Date(now)) + 'T00:00:00Z');
  for (let i = 0; i <= 7; i++) {
    const civil = new Date(first + i * day);
    for (let h = 0; h < 24; h++) {
      const hour = String(h).padStart(2, '0'),
        g = groups.get(civil.getUTCDay() + '-' + hour);
      if (!g) continue;
      let at;
      try {
        at = Date.parse(clock.toInstant(civil.toISOString().slice(0, 10) + 'T' + hour + ':00'));
      } catch {
        continue;
      }
      if (at < now + 60000) continue;
      choices.push({
        scheduledAt: new Date(at).toISOString(),
        average: g.total / g.count,
        samples: g.count,
      });
    }
  }
  choices.sort(
    (a, b) =>
      b.average - a.average || b.samples - a.samples || a.scheduledAt.localeCompare(b.scheduledAt),
  );
  return choices[0] || null;
}

export function handleReposts(ctx) {
  if (ctx.pathname === '/api/schedule/recommend' && ctx.method === 'POST') {
    ctx.send(200, { recommendation: recommendation(ctx) });
    return true;
  }
  if (ctx.pathname === '/api/reposts' && ctx.method === 'GET') {
    ctx.send(
      200,
      ctx.db
        .prepare(
          `SELECT j.post,j.account,j.status,j.receipt,j.detail,j.due,p.title,a.name FROM repost_jobs j JOIN posts p ON p.id=j.post
      JOIN social_accounts a ON a.id=j.account WHERE j.workspace_id=? AND p.workspace_id=j.workspace_id AND a.workspace_id=j.workspace_id ORDER BY j.due DESC LIMIT 100`,
        )
        .all(ctx.workspaceId),
    );
    return true;
  }
  if (ctx.pathname === '/api/reposts/cancel' && ctx.method === 'POST') {
    const r = ctx.db
      .prepare(
        `UPDATE repost_jobs SET status='cancelled',updated=? WHERE workspace_id=? AND post=? AND account=? AND status='queued'
      AND EXISTS (SELECT 1 FROM social_accounts a WHERE a.id=repost_jobs.account AND a.workspace_id=repost_jobs.workspace_id)`,
      )
      .run(
        Date.now(),
        ctx.workspaceId,
        typeof ctx.body.post === 'string' ? ctx.body.post : '',
        typeof ctx.body.account === 'string' ? ctx.body.account : '',
      );
    if (!r.changes) fail(409, '취소할 수 있는 재게시 예약이 없습니다.');
    ctx.send(200, { ok: true });
    return true;
  }
  return false;
}
