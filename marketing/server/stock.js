import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { fail, stringField, transaction } from './common.js';
import { requireSource, sourcesOn } from './media-sources.js';
import { fetchPublic } from './public-download.js';
import { seal, unseal } from './social.js';
import { storeMedia } from './library.js';

const providers = {
  pexels: {
    name: 'Pexels',
    key: 'PEXELS_API_KEY',
    home: 'https://www.pexels.com',
    assets: ['images.pexels.com'],
    sites: ['www.pexels.com', 'pexels.com'],
  },
  pixabay: {
    name: 'Pixabay',
    key: 'PIXABAY_API_KEY',
    home: 'https://pixabay.com',
    assets: ['cdn.pixabay.com', 'pixabay.com'],
    sites: ['pixabay.com', 'www.pixabay.com'],
  },
  unsplash: {
    name: 'Unsplash',
    key: 'UNSPLASH_ACCESS_KEY',
    home: 'https://unsplash.com',
    assets: ['images.unsplash.com', 'plus.unsplash.com'],
    sites: ['unsplash.com', 'www.unsplash.com'],
  },
};
const day = 86400000,
  perPage = 12,
  maxBytes = 24 * 1024 * 1024;
const flights = new WeakMap();

export function initStock(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS stock_assets(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),provider TEXT NOT NULL,
    remote TEXT NOT NULL,details TEXT NOT NULL,media_id TEXT REFERENCES media(id) ON DELETE SET NULL,listed INTEGER NOT NULL DEFAULT 1,UNIQUE(workspace_id,provider,remote));
    CREATE TABLE IF NOT EXISTS stock_uses(workspace_id TEXT NOT NULL,request_id TEXT NOT NULL,provider TEXT NOT NULL,remote TEXT NOT NULL,
    state TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(workspace_id,request_id));
    CREATE TABLE IF NOT EXISTS stock_cache(lookup TEXT PRIMARY KEY,response TEXT NOT NULL,expires INTEGER NOT NULL);`);
}

function safe(raw, hosts) {
  const u = URL.parse(raw ?? '');
  if (!u || u.protocol !== 'https:' || u.username || u.password || u.port || !hosts.includes(u.hostname))
    return null;
  u.hash = '';
  return u;
}
function sourceLink(raw, p) {
  const u = safe(raw, providers[p].sites);
  if (!u) return null;
  if (p === 'unsplash') {
    u.searchParams.set('utm_source', 'onair_studio');
    u.searchParams.set('utm_medium', 'referral');
  }
  return u.href;
}
function normalize(row, p) {
  const id = String(row?.id ?? '');
  if (!/^[\w-]{1,128}$/.test(id)) return;
  const source = sourceLink(
    p === 'pexels' ? row.url : p === 'pixabay' ? row.pageURL : row.links?.html,
    p,
  );
  const author = String(
    p === 'pexels' ? row.photographer : p === 'pixabay' ? row.user : row.user?.name,
  ).slice(0, 160);
  const authorUrl = sourceLink(
    p === 'pexels'
      ? row.photographer_url
      : p === 'pixabay'
        ? 'https://pixabay.com/users/' +
          encodeURIComponent(row.user ?? '') +
          '-' +
          encodeURIComponent(row.user_id ?? '') +
          '/'
        : row.user?.links?.html,
    p,
  );
  const image = safe(
    p === 'pexels'
      ? (row.src?.large2x ?? row.src?.large)
      : p === 'pixabay'
        ? (row.largeImageURL ?? row.webformatURL)
        : row.urls?.regular,
    providers[p].assets,
  );
  const thumb = safe(
    p === 'pexels' ? row.src?.medium : p === 'pixabay' ? row.previewURL : row.urls?.small,
    providers[p].assets,
  );
  if (!source || !image || !thumb || !author || author === 'undefined') return;
  const title = String(
    (p === 'pexels' ? row.alt : p === 'pixabay' ? row.tags : (row.alt_description ?? row.description)) ||
      author,
  ).slice(0, 200);
  const track = p === 'unsplash' ? safe(row.links?.download_location, ['api.unsplash.com']) : null;
  if (p === 'unsplash' && (!track || track.pathname !== '/photos/' + id + '/download')) return;
  return {
    provider: p,
    remote: id,
    title,
    author,
    authorUrl: authorUrl ?? source,
    source,
    image: image.href,
    thumb: thumb.href,
    track: track?.href,
  };
}
function clientDetails(d) {
  return {
    provider: d.provider,
    remote: d.remote,
    title: d.title,
    author: d.author,
    authorUrl: d.authorUrl,
    source: d.source,
    thumb: d.thumb,
    ...(d.provider === 'unsplash' ? { image: d.image } : {}),
  };
}
function authorized(ctx) {
  if (!ctx.user || !['member', 'admin', 'owner'].includes(ctx.role))
    fail(403, '팀원 로그인이 필요합니다.');
}
function providerFor(ctx, p) {
  if (!Object.hasOwn(providers, p)) fail(400, '스톡 제공사를 확인해 주세요.');
  if (!ctx.env[providers[p].key]) fail(503, providers[p].name + ' API 키를 설정해 주세요.');
  return providers[p];
}
async function search(ctx, p, q, page) {
  const spec = providerFor(ctx, p);
  const key = JSON.stringify([p, q, page]);
  if (p === 'pixabay') {
    ctx.db.prepare('DELETE FROM stock_cache WHERE expires<=?').run(Date.now());
    const old = ctx.db.prepare('SELECT response FROM stock_cache WHERE lookup=?').get(key);
    if (old) return JSON.parse(old.response);
  }
  const endpoints = {
    pexels: 'https://api.pexels.com/v1/search',
    pixabay: 'https://pixabay.com/api/',
    unsplash: 'https://api.unsplash.com/search/photos',
  };
  const u = new URL(endpoints[p]);
  u.search = new URLSearchParams({ [p === 'pixabay' ? 'q' : 'query']: q, page, per_page: perPage });
  const headers = { Accept: 'application/json' };
  if (p === 'pexels') headers.Authorization = ctx.env[spec.key];
  if (p === 'unsplash') {
    headers.Authorization = 'Client-ID ' + ctx.env[spec.key];
    u.searchParams.set('content_filter', 'high');
    headers['Accept-Version'] = 'v1';
  }
  if (p === 'pixabay') {
    u.searchParams.set('key', ctx.env[spec.key]);
    u.searchParams.set('image_type', 'photo');
    if (/\p{Script=Hangul}/u.test(q)) u.searchParams.set('lang', 'ko');
    u.searchParams.set('safesearch', 'true');
  }
  const res = await ctx.request(u, { headers, redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (!res.ok)
    fail(
      res.status === 429 ? 429 : 502,
      spec.name + ' 검색 요청을 완료하지 못했습니다 (HTTP ' + res.status + ').',
    );
  const data = await res.json(),
    raw = p === 'pexels' ? data.photos : p === 'pixabay' ? data.hits : data.results;
  if (!Array.isArray(raw)) fail(502, spec.name + ' 사진 목록을 읽을 수 없습니다.');
  const total = p === 'pexels' ? data.total_results : p === 'pixabay' ? data.totalHits : data.total;
  const result = {
    items: raw
      .slice(0, perPage)
      .map((row) => normalize(row, p))
      .filter(Boolean),
    next: page * perPage < Number(total) && page < 100 ? page + 1 : null,
  };
  if (p === 'pixabay')
    ctx.db
      .prepare('INSERT OR REPLACE INTO stock_cache VALUES(?,?,?)')
      .run(key, JSON.stringify(result), Date.now() + day);
  return result;
}
const assetById = (ctx, id) =>
  ctx.db.prepare('SELECT * FROM stock_assets WHERE workspace_id=? AND id=?').get(ctx.workspaceId, id);
const assetByPhoto = (ctx, d) =>
  ctx.db
    .prepare('SELECT * FROM stock_assets WHERE workspace_id=? AND provider=? AND remote=?')
    .get(ctx.workspaceId, d.provider, d.remote);
function saved(row) {
  return { id: row.id, mediaId: row.media_id, ...clientDetails(JSON.parse(row.details)) };
}
export function deckStock(ctx, id) {
  const row = ctx && typeof id === 'string' && assetById(ctx, id);
  if (!row) fail(400, '이 워크스페이스에 저장한 스톡 사진을 선택하세요.');
  const picture = saved(row);
  if (!picture.mediaId && picture.provider !== 'unsplash')
    fail(400, '라이브러리의 스톡 원본이 삭제되었습니다.');
  return {
    ...picture,
    image:
      picture.provider === 'unsplash'
        ? picture.image
        : '/api/media/' +
          encodeURIComponent(picture.mediaId) +
          '/file?workspace=' +
          encodeURIComponent(ctx.workspaceId),
  };
}
async function download(ctx, d) {
  const stream = await (ctx.stockDownload ?? fetchPublic)(d.image);
  try {
    if (Number(stream.headers?.['content-length']) > maxBytes)
      fail(413, '24MB 이하 스톡 사진을 선택하세요.');
    let size = 0;
    const chunks = [];
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > maxBytes) fail(413, '24MB 이하 스톡 사진을 선택하세요.');
      chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks),
      h = bytes.subarray(0, 12);
    let mime = '';
    if (
      bytes.length >= 45 &&
      h.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
      bytes.toString('ascii', 12, 16) === 'IHDR' &&
      bytes.toString('ascii', bytes.length - 8, bytes.length - 4) === 'IEND' &&
      bytes.readUInt32BE(16) > 0 &&
      bytes.readUInt32BE(20) > 0 &&
      bytes.readUInt32BE(16) * bytes.readUInt32BE(20) <= 64000000
    )
      mime = 'image/png';
    if (
      bytes.length > 12 &&
      h.subarray(0, 3).toString('hex') === 'ffd8ff' &&
      bytes.subarray(-2).toString('hex') === 'ffd9'
    )
      mime = 'image/jpeg';
    if (
      bytes.length >= 20 &&
      h.toString('ascii', 0, 4) === 'RIFF' &&
      h.toString('ascii', 8, 12) === 'WEBP' &&
      h.readUInt32LE(4) === bytes.length - 8 &&
      ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16))
    )
      mime = 'image/webp';
    if (!mime) fail(422, '제공된 파일이 JPEG, PNG 또는 WebP 사진이 아닙니다.');
    return { bytes, mime };
  } finally {
    stream.destroy();
  }
}
async function track(ctx, d, requestId) {
  const { db, workspaceId } = ctx;
  const needsEvent = transaction(db, () => {
    const use = db
      .prepare('SELECT * FROM stock_uses WHERE workspace_id=? AND request_id=?')
      .get(workspaceId, requestId);
    if (use && (use.provider !== d.provider || use.remote !== d.remote))
      fail(409, '다른 사진에 사용한 작업 ID입니다.');
    if (use && ['tracked', 'done'].includes(use.state)) return false;
    if (use && use.state !== 'retry')
      fail(409, 'Unsplash 선택 기록의 응답을 확인할 수 없습니다. 같은 요청을 중복 전송하지 않았습니다.');
    db.prepare(
      "INSERT INTO stock_uses VALUES(?,?,?,?,'sending',?) ON CONFLICT(workspace_id,request_id) DO UPDATE SET state='sending',updated=excluded.updated",
    ).run(workspaceId, requestId, d.provider, d.remote, Date.now());
    return true;
  });
  if (!needsEvent) return;
  if (d.provider === 'unsplash') {
    providerFor(ctx, 'unsplash');
    const state = db.prepare(
      'UPDATE stock_uses SET state=?,updated=? WHERE workspace_id=? AND request_id=?',
    );
    try {
      const r = await ctx.request(d.track, {
        headers: { Authorization: 'Client-ID ' + ctx.env.UNSPLASH_ACCESS_KEY, 'Accept-Version': 'v1' },
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
      });
      if (!r.ok) {
        state.run(r.status >= 500 ? 'unknown' : 'retry', Date.now(), workspaceId, requestId);
        fail(502, 'Unsplash 선택 기록을 등록하지 못했습니다 (HTTP ' + r.status + ').');
      }
    } catch (e) {
      if (!e.status) {
        state.run('unknown', Date.now(), workspaceId, requestId);
        fail(502, 'Unsplash 선택 기록의 응답을 확인할 수 없습니다.');
      }
      throw e;
    }
  }
  db.prepare(
    "UPDATE stock_uses SET state='tracked',updated=? WHERE workspace_id=? AND request_id=?",
  ).run(Date.now(), workspaceId, requestId);
}
async function save(ctx) {
  authorized(ctx);
  const { body, db, workspaceId } = ctx;
  const requestId = stringField(body.requestId, '작업 ID', 128);
  let d;
  if (body.savedId) {
    const asset = assetById(ctx, stringField(body.savedId, '스톡 사진', 128));
    if (!asset?.listed) fail(404, '저장한 사진을 찾을 수 없습니다.');
    d = JSON.parse(asset.details);
  } else {
    let ticket;
    try {
      ticket = unseal(stringField(body.ticket, '사진 선택', 16384), ctx.key);
    } catch {
      fail(400, '검색 결과에서 사진을 선택해 주세요.');
    }
    if (
      ticket.type !== 'stock' ||
      ticket.workspace !== workspaceId ||
      ticket.user !== ctx.user.id ||
      ticket.until <= Date.now()
    )
      fail(403, '검색 결과를 새로 열어 주세요.');
    d = ticket.photo;
  }
  if (!body.savedId || d.provider === 'unsplash') providerFor(ctx, d.provider);
  let active = flights.get(db);
  if (!active) {
    active = new Map();
    flights.set(db, active);
  }
  const op = JSON.stringify([workspaceId, requestId]);
  if (active.has(op)) {
    const prev = active.get(op);
    if (prev.photo !== d.provider + '/' + d.remote) fail(409, '다른 사진에 사용한 작업 ID입니다.');
    return prev.promise;
  }
  const task = (async () => {
    await track(ctx, d, requestId);
    const existing = assetByPhoto(ctx, d);
    const remember = (mediaId) => {
      const member = db
        .prepare('SELECT role FROM members WHERE workspace_id=? AND user_id=?')
        .get(workspaceId, ctx.user.id);
      if (!member || !['member', 'admin', 'owner'].includes(member.role))
        fail(403, '워크스페이스 편집 권한이 변경되었습니다.');
      const id = existing?.id ?? randomUUID();
      db.prepare(
        `INSERT INTO stock_assets(id,workspace_id,provider,remote,details,media_id,listed) VALUES(?,?,?,?,?,?,1)
      ON CONFLICT(workspace_id,provider,remote) DO UPDATE SET details=excluded.details,media_id=excluded.media_id,listed=1`,
      ).run(id, workspaceId, d.provider, d.remote, JSON.stringify(d), mediaId);
      db.prepare(
        "UPDATE stock_uses SET state='done',updated=? WHERE workspace_id=? AND request_id=?",
      ).run(Date.now(), workspaceId, requestId);
    };
    if (d.provider === 'unsplash' || existing?.media_id) {
      transaction(db, () => remember(existing?.media_id ?? null));
      return saved(assetByPhoto(ctx, d));
    }
    const transferKey = JSON.stringify(['photo', workspaceId, d.provider, d.remote]);
    if (active.has(transferKey)) {
      await active.get(transferKey);
      const row = assetByPhoto(ctx, d);
      if (!row?.media_id) fail(409, '사진 보관을 다시 시도하세요.');
      transaction(db, () => remember(row.media_id));
      return saved(row);
    }
    const transfer = (async () => {
      const { bytes, mime } = await download(ctx, d);
      const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[mime];
      try {
        await storeMedia(ctx, Readable.from([bytes]), {
          name: d.provider + '-' + d.remote + '.' + ext,
          folder: '스톡 사진',
          mime,
          onStored(row) {
            if (assetByPhoto(ctx, d)?.media_id) fail(409, '이미 보관한 스톡 사진입니다.');
            remember(row.id);
          },
        });
      } catch (e) {
        if (e.status !== 409 || !assetByPhoto(ctx, d)?.media_id) throw e;
        db.prepare(
          "UPDATE stock_uses SET state='done',updated=? WHERE workspace_id=? AND request_id=?",
        ).run(Date.now(), workspaceId, requestId);
      }
    })();
    active.set(transferKey, transfer);
    try {
      await transfer;
    } finally {
      active.delete(transferKey);
    }
    return saved(assetByPhoto(ctx, d));
  })();
  active.set(op, { photo: d.provider + '/' + d.remote, promise: task });
  try {
    return await task;
  } finally {
    active.delete(op);
  }
}

export async function handleStock(ctx) {
  const { pathname, method, send, db, workspaceId } = ctx;
  if (pathname !== '/api/stock' && !pathname.startsWith('/api/stock/')) return false;
  if (pathname === '/api/stock' && method === 'GET') {
    const assets = db
      .prepare(
        "SELECT * FROM stock_assets WHERE workspace_id=? AND listed=1 AND (provider='unsplash' OR media_id IS NOT NULL) ORDER BY rowid DESC",
      )
      .all(workspaceId);
    send(200, {
      providers: Object.entries(providers).map(([id, p]) => ({
        id,
        name: p.name,
        home: p.home,
        configured: !!ctx.env[p.key],
      })),
      saved: assets.map(saved),
      blocked: !sourcesOn(db, workspaceId).stock,
    });
  } else if (pathname === '/api/stock/search' && method === 'POST') {
    authorized(ctx);
    requireSource(db, workspaceId, 'stock');
    const { provider, page = 1 } = ctx.body,
      q = stringField(ctx.body.query, '사진 검색어', 100);
    if (!Number.isInteger(page) || page < 1 || page > 100) fail(400, '검색 페이지를 확인하세요.');
    let active = flights.get(db);
    if (!active) {
      active = new Map();
      flights.set(db, active);
    }
    const lookup = JSON.stringify(['search', provider, q, page]);
    if (!active.has(lookup))
      active.set(
        lookup,
        search(ctx, provider, q, page).finally(() => active.delete(lookup)),
      );
    const data = await active.get(lookup);
    send(200, {
      next: data.next,
      items: data.items.map((photo) => ({
        ...clientDetails(photo),
        ticket: seal(
          {
            type: 'stock',
            photo,
            workspace: workspaceId,
            user: ctx.user.id,
            until: Date.now() + 3600000,
          },
          ctx.key,
        ),
      })),
    });
  } else if (pathname === '/api/stock/save' && method === 'POST') {
    requireSource(db, workspaceId, 'stock');
    send(201, await save(ctx));
  } else if (method === 'DELETE' && /^\/api\/stock\/[\w-]+$/.test(pathname)) {
    authorized(ctx);
    const row = assetById(ctx, pathname.split('/').pop());
    if (!row || row.provider !== 'unsplash' || !row.listed)
      fail(404, '보관한 원본 링크를 찾을 수 없습니다.');
    db.prepare('UPDATE stock_assets SET listed=0 WHERE id=?').run(row.id);
    send(200, { ok: true });
  } else fail(405, '스톡 사진 요청을 확인해 주세요.');
  return true;
}
