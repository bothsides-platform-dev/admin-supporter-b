import { redditItems, sourceKind, subscriptionUrl, telegramItems } from './feed-channels.js';
import { fetchPublic } from './public-download.js';
import { randomUUID } from 'node:crypto';
import Parser from 'rss-parser';
import { fail, stringField, transaction, digest } from './common.js';

export function initFeeds(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS feeds(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),url TEXT NOT NULL,
    name TEXT NOT NULL,next_run INTEGER NOT NULL,error TEXT,UNIQUE(workspace_id,url));
    CREATE TABLE IF NOT EXISTS feed_items(id TEXT PRIMARY KEY,feed_id TEXT NOT NULL REFERENCES feeds(id) ON DELETE CASCADE,
    title TEXT NOT NULL,link TEXT NOT NULL,excerpt TEXT NOT NULL,published TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS feed_due ON feeds(next_run);`);
}

async function readFeed(url) {
  const response = await fetchPublic(url);
  let length = 0;
  const chunks = [];
  for await (const chunk of response) {
    length += chunk.length;
    if (length > 2 * 1024 ** 2) {
      response.destroy();
      fail(413, '피드가 2MiB를 초과합니다.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readItems(ctx, feed, read) {
  const kind = sourceKind(feed.url);
  if (kind === 'reddit') return redditItems(ctx, feed.url);
  const xml = await read(feed.url);
  if (kind === 'telegram') return telegramItems(xml, feed.url);
  const markup = xml.replace(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->/g, '');
  if (/<!DOCTYPE/i.test(markup)) fail(400, '외부 문서 정의가 있는 피드는 지원하지 않습니다.');
  return (await new Parser().parseString(xml)).items;
}

export async function refreshFeed(ctx, feed, read = readFeed) {
  const { db } = ctx;
  try {
    const items = await readItems(ctx, feed, read);
    transaction(db, () => {
      if (!db.prepare('SELECT 1 FROM feeds WHERE id=?').get(feed.id)) return;
      if (['reddit', 'telegram'].includes(sourceKind(feed.url)))
        db.prepare('DELETE FROM feed_items WHERE feed_id=?').run(feed.id);
      const insert = db.prepare('INSERT OR IGNORE INTO feed_items VALUES(?,?,?,?,?,?)');
      for (const item of items.slice(0, 100)) {
        const link = URL.parse(item.link || '', feed.url);
        if (!link || !['http:', 'https:'].includes(link.protocol) || !item.title) continue;
        const date = new Date(item.isoDate || item.pubDate);
        insert.run(
          digest(feed.id + ':' + (item.guid || link.href)),
          feed.id,
          item.title.slice(0, 600),
          link.href,
          String(item.contentSnippet || item.summary || '').slice(0, 3000),
          Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString(),
        );
      }
      db.prepare('UPDATE feeds SET error=NULL,next_run=? WHERE id=?').run(
        Date.now() + 60 * 60000,
        feed.id,
      );
    });
  } catch (error) {
    const errorText = error.status ? error.message : 'RSS 또는 Atom 피드를 읽을 수 없습니다.';
    db.prepare('UPDATE feeds SET error=?,next_run=? WHERE id=?').run(
      errorText,
      Date.now() + 60 * 60000,
      feed.id,
    );
    fail(502, errorText);
  }
}

export async function runFeedQueue(ctx) {
  const feed = ctx.db
    .prepare(
      'UPDATE feeds SET next_run=? WHERE id=(SELECT id FROM feeds WHERE next_run<=? ORDER BY next_run LIMIT 1) RETURNING *',
    )
    .get(Date.now() + 120000, Date.now());
  if (!feed) return false;
  await refreshFeed(ctx, feed);
  return true;
}

export async function feedRoute(ctx) {
  const { method, pathname, db, workspaceId, body, send } = ctx;
  if (pathname === '/api/feeds' && method === 'GET') {
    send(200, {
      feeds: db
        .prepare('SELECT id,name,url,error FROM feeds WHERE workspace_id=? ORDER BY name')
        .all(workspaceId)
        .map((f) => ({ ...f, kind: sourceKind(f.url) })),
      items: db
        .prepare(
          'SELECT i.*, f.name AS feedName FROM feed_items i JOIN feeds f ON f.id=i.feed_id WHERE f.workspace_id=? ORDER BY published DESC LIMIT 500',
        )
        .all(workspaceId),
    });
  } else if (pathname === '/api/feeds' && method === 'POST') {
    const entries = body.feeds || [body];
    if (!Array.isArray(entries) || !entries.length || entries.length > 300)
      fail(400, '한 번에 1~300개 피드를 등록할 수 있습니다.');
    const count = transaction(db, () =>
      entries.reduce((n, f) => {
        const url = new URL(subscriptionUrl(f || {}));
        const name = stringField(
          f.name || (f.kind && f.kind !== 'rss' ? f.url : url.hostname),
          '피드 이름',
          200,
        );
        const result = db
          .prepare(
            'INSERT INTO feeds(id,workspace_id,url,name,next_run) VALUES(?,?,?,?,0) ON CONFLICT(workspace_id,url) DO NOTHING',
          )
          .run(randomUUID(), workspaceId, String(url), name);
        return n + result.changes;
      }, 0),
    );
    send(201, { added: count });
  } else if (/^\/api\/feeds\/[\w-]+(?:\/refresh)?$/.test(pathname)) {
    const id = pathname.split('/')[3];
    const feed = db.prepare('SELECT * FROM feeds WHERE workspace_id=? AND id=?').get(workspaceId, id);
    if (!feed) fail(404, '구독 소스를 찾을 수 없습니다.');
    if (method === 'POST' && pathname.endsWith('/refresh')) {
      await refreshFeed(ctx, feed);
      send(200, { ok: true });
    } else if (method === 'DELETE' && !pathname.endsWith('/refresh')) {
      db.prepare('DELETE FROM feeds WHERE id=?').run(id);
      send(200, { ok: true });
    } else return false;
  } else return false;
  return true;
}
