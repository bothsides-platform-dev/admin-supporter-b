import { supportedVideoSource } from './video-probe.js';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { publicBase, digest, opaque, fail, stringField, transaction } from './common.js';
import { seal, unseal } from './social.js';
import { storeMedia } from './library.js';
import { fetchPublic } from './public-download.js';

const drive = 'https://www.googleapis.com/drive/v3',
  figma = 'https://api.figma.com/v1',
  canva = 'https://api.canva.com/rest/v1';
const providers = {
  drive: {
    name: 'Google Drive',
    auth: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/drive.readonly',
  },
  figma: {
    name: 'Figma',
    auth: 'https://www.figma.com/oauth',
    token: figma + '/oauth/token',
    scope: 'file_content:read',
  },
  canva: {
    name: 'Canva',
    auth: 'https://www.canva.com/api/oauth/authorize',
    token: canva + '/oauth/token',
    scope: 'design:meta:read design:content:read',
  },
};
const edits = ['owner', 'admin', 'member'];
const refreshing = new WeakMap();

export function initImports(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS import_connections (
      user_id TEXT NOT NULL,provider TEXT NOT NULL,id TEXT NOT NULL,credentials TEXT NOT NULL,
      PRIMARY KEY(user_id,provider));
    CREATE TABLE IF NOT EXISTS import_oauth (
      state TEXT PRIMARY KEY,user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,session TEXT NOT NULL,
      provider TEXT NOT NULL,verifier TEXT NOT NULL,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS import_batches (
      id TEXT NOT NULL,user_id TEXT NOT NULL,workspace_id TEXT NOT NULL,provider TEXT NOT NULL,
      signature TEXT NOT NULL, PRIMARY KEY(id,user_id,workspace_id,provider));
    CREATE TABLE IF NOT EXISTS import_exports (
      id TEXT PRIMARY KEY,job TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS import_saved (
      id TEXT PRIMARY KEY,media TEXT NOT NULL);`);
}

function client(ctx, p) {
  const key = p.toUpperCase();
  return { id: ctx.env[key + '_CLIENT_ID'], secret: ctx.env[key + '_CLIENT_SECRET'] };
}
function ready(ctx, p) {
  const c = client(ctx, p);
  return Boolean(c.id && c.secret);
}
function redirect(ctx, p) {
  return publicBase(ctx) + '/oauth/import/' + p + '/callback';
}
function listed(ctx, p) {
  return ctx.db
    .prepare('SELECT * FROM import_connections WHERE user_id=? AND provider=?')
    .get(ctx.user.id, p);
}
function member(ctx, id = ctx.workspaceId) {
  const role = ctx.db
    .prepare('SELECT role FROM members WHERE workspace_id=? AND user_id=?')
    .get(id, ctx.user?.id ?? '')?.role;
  if (!ctx.user || ctx.keyId || !edits.includes(role))
    fail(403, '로그인한 워크스페이스 편집 구성원만 가져올 수 있습니다.');
}

async function remote(ctx, url, options = {}, bytes = false) {
  const r = await ctx.request(url, {
    ...options,
    redirect: 'manual',
    signal: AbortSignal.timeout(bytes ? 7200000 : 30000),
  });
  if (!r.ok && !(bytes && [301, 302, 303, 307, 308].includes(r.status))) {
    await r.body?.cancel();
    fail(
      r.status === 401 ? 409 : 502,
      '외부 서비스가 요청을 거절했습니다 (HTTP ' + r.status + '). 계정 권한과 연결을 확인해 주세요.',
    );
  }
  return r;
}
async function metadata(ctx, url, access, options = {}) {
  const r = await remote(ctx, url, {
    ...options,
    headers: { Authorization: 'Bearer ' + access, ...options.headers },
  });
  const size = Number(r.headers.get('content-length'));
  if (size > 32 * 1024 ** 2) {
    await r.body?.cancel();
    fail(422, '파일 구조가 너무 큽니다. Figma 프레임 링크로 범위를 좁혀 주세요.');
  }
  const chunks = [];
  let total = 0;
  for await (const part of r.body) {
    total += part.length;
    if (total > 32 * 1024 ** 2)
      fail(422, '파일 구조가 너무 큽니다. Figma 프레임 링크로 범위를 좁혀 주세요.');
    chunks.push(Buffer.from(part));
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    fail(502, '외부 서비스의 응답을 읽을 수 없습니다.');
  }
}
async function tokens(ctx, p, fields, refresh = false) {
  const c = client(ctx, p);
  const url = refresh && p === 'figma' ? figma + '/oauth/refresh' : providers[p].token;
  const headers = {};
  if (p === 'drive') Object.assign(fields, { client_id: c.id, client_secret: c.secret });
  else headers.Authorization = 'Basic ' + Buffer.from(c.id + ':' + c.secret).toString('base64');
  const result = await (
    await remote(ctx, url, { method: 'POST', headers, body: new URLSearchParams(fields) })
  ).json();
  if (!result.access_token) fail(502, '서비스에서 연결 토큰을 받지 못했습니다.');
  return {
    access: result.access_token,
    refresh: result.refresh_token ?? null,
    until: Date.now() + Number(result.expires_in ?? 3600) * 1000,
  };
}

function start(ctx, p) {
  member(ctx);
  if (!ctx.session) fail(403, '사용자 로그인이 필요합니다.');
  if (!ready(ctx, p)) fail(503, providers[p].name + ' OAuth 앱 설정이 필요합니다.');
  const state = opaque(),
    verifier = opaque(),
    url = new URL(providers[p].auth);
  const params = {
    response_type: 'code',
    state,
    scope: providers[p].scope,
    redirect_uri: redirect(ctx, p),
    client_id: client(ctx, p).id,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  };
  if (p === 'drive') Object.assign(params, { access_type: 'offline', prompt: 'consent' });
  url.search = new URLSearchParams(params);
  ctx.db.prepare('DELETE FROM import_oauth WHERE expires<=?').run(Date.now());
  ctx.db
    .prepare('INSERT INTO import_oauth VALUES(?,?,?,?,?,?,?)')
    .run(digest(state), ctx.user.id, ctx.workspaceId, ctx.session, p, verifier, Date.now() + 600000);
  return { url: String(url) };
}
export async function importCallback(ctx, p) {
  if (!Object.hasOwn(providers, p) || !ctx.user || !ctx.session)
    fail(403, '외부 서비스 연결을 다시 시작해 주세요.');
  const row = ctx.db
    .prepare(
      'DELETE FROM import_oauth WHERE state=? AND provider=? AND user_id=? AND session=? RETURNING *',
    )
    .get(digest(ctx.url.searchParams.get('state') ?? ''), p, ctx.user.id, ctx.session);
  if (!row || row.expires < Date.now()) fail(403, '연결 요청이 만료되었습니다.');
  member(ctx, row.workspace_id);
  const code = ctx.url.searchParams.get('code');
  if (!code) fail(400, '외부 서비스에서 연결이 취소됐습니다.');
  const value = await tokens(ctx, p, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirect(ctx, p),
    code_verifier: row.verifier,
  });
  member(ctx, row.workspace_id);
  if (
    !ctx.db
      .prepare('SELECT 1 FROM sessions WHERE hash=? AND user_id=? AND expires>?')
      .get(ctx.session, ctx.user.id, Date.now())
  )
    fail(403, '로그인이 만료되었습니다.');
  ctx.db
    .prepare(
      `INSERT INTO import_connections VALUES(?,?,?,?) ON CONFLICT(user_id,provider)
    DO UPDATE SET id=excluded.id,credentials=excluded.credentials`,
    )
    .run(ctx.user.id, p, randomUUID(), seal(value, ctx.key));
  ctx.res.writeHead(303, { Location: (ctx.basePath || '') + '/#imports' }).end();
}

async function accessToken(ctx, p, connection) {
  const value = unseal(connection.credentials, ctx.key);
  if (value.until > Date.now() + 60000) return value.access;
  if (!value.refresh) fail(409, '연결이 만료되었습니다. 외부 계정을 다시 연결해 주세요.');
  let outstanding = refreshing.get(ctx.db);
  if (!outstanding) {
    outstanding = new Map();
    refreshing.set(ctx.db, outstanding);
  }
  if (outstanding.has(connection.id)) return outstanding.get(connection.id);
  const task = (async () => {
    const fresh = await tokens(
      ctx,
      p,
      p === 'figma'
        ? { refresh_token: value.refresh }
        : { grant_type: 'refresh_token', refresh_token: value.refresh },
      true,
    );
    fresh.refresh ||= value.refresh;
    const changed = ctx.db
      .prepare('UPDATE import_connections SET credentials=? WHERE id=? AND credentials=?')
      .run(seal(fresh, ctx.key), connection.id, connection.credentials);
    if (!changed.changes) fail(409, '연결이 변경됐습니다. 목록을 다시 열어 주세요.');
    return fresh.access;
  })();
  outstanding.set(connection.id, task);
  try {
    return await task;
  } finally {
    outstanding.delete(connection.id);
  }
}

function figmaFile(input) {
  const url = URL.parse(input);
  const key = url?.pathname.match(/^\/(?:design|file|slides|board)\/([\w-]+)(?:\/|$)/)?.[1];
  if (!key || !['www.figma.com', 'figma.com'].includes(url.hostname) || url.protocol !== 'https:')
    fail(400, 'Figma 파일 또는 프레임의 HTTPS 링크를 입력해 주세요.');
  const selected = url.searchParams.get('node-id')?.replace(/-/g, ':');
  if (selected && !/^\d+:\d+$/.test(selected)) fail(400, '프레임 링크의 노드 ID를 확인해 주세요.');
  return { key, selected };
}
async function sources(ctx, p, access) {
  const query = stringField(ctx.body.query ?? '', '검색', 400, false),
    cursor = stringField(ctx.body.cursor ?? '', '페이지', 4096, false);
  if (p === 'figma') {
    const { key, selected } = figmaFile(query);
    const u = new URL(figma + '/files/' + key + (selected ? '/nodes' : ''));
    if (selected) u.searchParams.set('ids', selected);
    const data = await metadata(ctx, u, access);
    const tree = selected ? data.nodes?.[selected]?.document : data.document;
    if (!tree) fail(404, 'Figma 파일 또는 프레임을 찾을 수 없습니다.');
    const stack = [tree],
      items = [];
    while (stack.length) {
      const node = stack.pop();
      if (node.type === 'FRAME') items.push({ id: node.id, key, name: node.name, mime: 'image/png' });
      if (Array.isArray(node.children))
        for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]);
    }
    return { items };
  }
  if (p === 'canva') {
    const u = new URL(canva + '/designs');
    if (query) u.searchParams.set('query', query);
    if (cursor) u.searchParams.set('continuation', cursor);
    const d = await metadata(ctx, u, access);
    return {
      items: (d.items ?? []).map((i) => ({
        id: i.id,
        name: i.title || i.id,
        mime: 'image/png',
        pages: i.page_count,
      })),
      next: d.continuation,
    };
  }
  const u = new URL(drive + '/files');
  let q = "trashed = false and mimeType != 'application/vnd.google-apps.folder'";
  if (query) q += " and name contains '" + query.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
  u.search = new URLSearchParams({
    q,
    pageSize: '100',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
    fields: 'nextPageToken,files(id,name,mimeType,size,capabilities(canDownload))',
    orderBy: 'modifiedTime desc',
  });
  if (cursor) u.searchParams.set('pageToken', cursor);
  const d = await metadata(ctx, u, access);
  return {
    items: (d.files ?? [])
      .filter(
        (f) =>
          f.capabilities?.canDownload !== false &&
          (!f.mimeType.startsWith('application/vnd.google-apps.') || nativeType(f.mimeType)),
      )
      .map((f) => ({ id: f.id, name: f.name, mime: f.mimeType })),
    next: d.nextPageToken,
  };
}

function nativeType(mime) {
  const map = {
    'application/vnd.google-apps.document': ['application/pdf', '.pdf'],
    'application/vnd.google-apps.presentation': ['application/pdf', '.pdf'],
    'application/vnd.google-apps.spreadsheet': [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.xlsx',
    ],
    'application/vnd.google-apps.drawing': ['image/png', '.png'],
  };
  return Object.hasOwn(map, mime) ? map[mime] : null;
}

async function publicStream(ctx, url, timeout) {
  // Do not forward OAuth credentials to an asset CDN or redirect.
  const stream = ctx.fetchPublic ? await ctx.fetchPublic(url) : await fetchPublic(url, 3, timeout);
  if (stream.statusCode && (stream.statusCode < 200 || stream.statusCode >= 300)) {
    stream.destroy();
    fail(502, '외부 파일을 다운로드할 수 없습니다.');
  }
  return stream;
}

async function driveFile(ctx, item, access) {
  const native = nativeType(item.mime),
    url = new URL(drive + '/files/' + encodeURIComponent(item.id) + (native ? '/export' : ''));
  if (native) url.searchParams.set('mimeType', native[0]);
  else {
    url.searchParams.set('alt', 'media');
    url.searchParams.set('supportsAllDrives', 'true');
  }
  const r = await remote(ctx, url, { headers: { Authorization: 'Bearer ' + access } }, true);
  let stream;
  if (r.status >= 300) {
    await r.body?.cancel();
    const location = r.headers.get('location');
    if (!location) fail(502, '다운로드 위치를 확인할 수 없습니다.');
    stream = await publicStream(ctx, new URL(location, url).href, 7200000);
  } else stream = Readable.fromWeb(r.body);
  return { stream, name: item.name + (native?.[1] ?? ''), mime: native?.[0] ?? item.mime };
}

async function images(ctx, p, item, access, tokenId) {
  if (p === 'figma') {
    const url = new URL(figma + '/images/' + encodeURIComponent(item.key));
    url.search = new URLSearchParams({ ids: item.id, format: 'png', scale: '2' });
    const data = await metadata(ctx, url, access);
    if (!data.images?.[item.id]) fail(422, '선택한 프레임을 내보낼 수 없습니다.');
    return [data.images[item.id]];
  }
  const saved = ctx.db.prepare('SELECT job FROM import_exports WHERE id=?').get(tokenId);
  let job;
  if (saved)
    job = (await metadata(ctx, canva + '/exports/' + encodeURIComponent(saved.job), access)).job;
  else {
    job = (
      await metadata(ctx, canva + '/exports', access, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ design_id: item.id, format: { type: 'png', as_single_image: false } }),
      })
    ).job;
    if (!job?.id) fail(502, 'Canva에서 내보내기 작업을 생성하지 못했습니다.');
    ctx.db
      .prepare('INSERT INTO import_exports VALUES(?,?) ON CONFLICT(id) DO UPDATE SET job=excluded.job')
      .run(tokenId, job.id);
  }
  if (job?.status === 'in_progress') return null;
  if (job?.status !== 'success' || !job.urls?.length) {
    ctx.db.prepare('DELETE FROM import_exports WHERE id=?').run(tokenId);
    fail(422, 'Canva 디자인을 PNG로 내보낼 수 없습니다. 계정 권한과 디자인 유형을 확인해 주세요.');
  }
  return job.urls;
}

function selection(ctx, p, connection, ticket) {
  let grant;
  try {
    if (typeof ticket !== 'string' || ticket.length > 20000) throw Error();
    grant = unseal(ticket, ctx.key);
  } catch {
    fail(400, '파일 목록을 다시 열고 가져올 항목을 선택해 주세요.');
  }
  if (
    grant.w !== ctx.workspaceId ||
    grant.u !== ctx.user.id ||
    grant.p !== p ||
    grant.c !== connection.id ||
    grant.until < Date.now()
  ) {
    fail(403, '선택한 파일의 접근 권한이 만료되었습니다. 목록을 다시 열어 주세요.');
  }
  return grant.item;
}

function receipt(db, id) {
  const row = db.prepare('SELECT media FROM import_saved WHERE id=?').get(id);
  return row ? JSON.parse(row.media) : null;
}
function verifyActive(ctx, p, connection) {
  member(ctx);
  if (
    listed(ctx, p)?.id !== connection.id ||
    !ctx.db
      .prepare('SELECT 1 FROM sessions WHERE hash=? AND user_id=? AND expires>?')
      .get(ctx.session, ctx.user.id, Date.now())
  )
    fail(403, '외부 계정 연결 또는 로그인이 변경됐습니다.');
}
async function keep(ctx, p, connection, id, folder, file) {
  const saved = receipt(ctx.db, id);
  if (saved) {
    file.stream.destroy();
    return saved;
  }
  try {
    return await storeMedia(ctx, file.stream, {
      name: file.name.slice(0, 240),
      mime: file.mime,
      videoSource: p === 'drive' && supportedVideoSource(file),
      folder,
      onStored(record) {
        verifyActive(ctx, p, connection);
        ctx.db.prepare('INSERT INTO import_saved VALUES(?,?)').run(id, JSON.stringify(record));
      },
    });
  } catch (error) {
    // Another process may have completed the same download during this request.
    const existing = receipt(ctx.db, id);
    if (existing) return existing;
    throw error;
  } finally {
    file.stream.destroy();
  }
}

async function copyOne(ctx, p, item, connection, access, id, folder) {
  const cached = receipt(ctx.db, id + '/complete');
  if (cached) return { name: item.name, status: 'saved', files: cached };
  const files = [];
  if (p === 'drive') {
    const previous = receipt(ctx.db, id + '/1');
    files.push(
      previous ??
        (await keep(ctx, p, connection, id + '/1', folder, await driveFile(ctx, item, access))),
    );
  } else {
    const urls = await images(ctx, p, item, access, id);
    if (!urls) return { name: item.name, status: 'pending', files };
    const errors = [];
    for (const [i, url] of urls.entries()) {
      try {
        const page = i + 1,
          partId = id + '/' + page;
        const saved = receipt(ctx.db, partId);
        if (saved) {
          files.push(saved);
          continue;
        }
        verifyActive(ctx, p, connection);
        const name = item.name + (urls.length > 1 ? ' - ' + page : '') + '.png';
        files.push(
          await keep(ctx, p, connection, partId, folder, {
            name,
            mime: 'image/png',
            stream: await publicStream(ctx, url),
          }),
        );
      } catch (error) {
        errors.push(i + 1 + '페이지 · ' + (error.status ? error.message : '다운로드에 실패했습니다.'));
      }
    }
    if (errors.length) return { name: item.name, status: 'failed', files, error: errors.join(' / ') };
  }
  ctx.db
    .prepare('INSERT INTO import_saved VALUES(?,?) ON CONFLICT(id) DO NOTHING')
    .run(id + '/complete', JSON.stringify(files));
  return { name: item.name, status: 'saved', files };
}

const activeBatches = new WeakMap();
async function copy(ctx, p, connection, access) {
  const { db, user, workspaceId, body } = ctx;
  const requestId = stringField(body.requestId, '요청 ID', 128),
    folder = stringField(body.folder ?? '', '폴더', 200, false);
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 100)
    fail(400, '한 번에 파일 또는 디자인 1~100개를 선택해 주세요.');
  const items = body.items.map((t) => selection(ctx, p, connection, t));
  const sources = items.map((i) => [i.key ?? '', i.id]);
  if (new Set(sources.map((source) => JSON.stringify(source))).size !== items.length)
    fail(400, '같은 파일이 중복 선택되었습니다.');
  const signature = digest(JSON.stringify([connection.id, folder, sources]));
  const key = digest(JSON.stringify([user.id, workspaceId, p, requestId]));
  transaction(db, () => {
    const prev = db
      .prepare(
        'SELECT signature FROM import_batches WHERE id=? AND user_id=? AND workspace_id=? AND provider=?',
      )
      .get(requestId, user.id, workspaceId, p);
    if (prev && prev.signature !== signature) fail(409, '요청 ID가 다른 파일 선택에 사용됐습니다.');
    if (!prev)
      db.prepare('INSERT INTO import_batches VALUES(?,?,?,?,?)').run(
        requestId,
        user.id,
        workspaceId,
        p,
        signature,
      );
  });
  let active = activeBatches.get(db);
  if (!active) {
    active = new Map();
    activeBatches.set(db, active);
  }
  if (active.has(key)) return active.get(key);
  const task = (async () => {
    const outcomes = [];
    for (const [index, item] of items.entries()) {
      try {
        verifyActive(ctx, p, connection);
        outcomes.push(await copyOne(ctx, p, item, connection, access, key + '/' + index, folder));
      } catch (error) {
        outcomes.push({
          name: item.name,
          status: 'failed',
          files: [],
          error: error.status ? error.message : '외부 파일 다운로드에 실패했습니다.',
        });
      }
    }
    return { items: outcomes };
  })();
  active.set(key, task);
  try {
    return await task;
  } finally {
    active.delete(key);
  }
}

export async function handleImports(ctx) {
  const { pathname, method, send } = ctx;
  if (!/^\/api\/imports(?:\/|$)/.test(pathname)) return false;
  member(ctx);
  if (pathname === '/api/imports' && method === 'GET') {
    send(
      200,
      Object.entries(providers).map(([id, { name }]) => ({
        id,
        name,
        configured: ready(ctx, id),
        connected: Boolean(listed(ctx, id)),
      })),
    );
    return true;
  }
  const match = /^\/api\/imports\/(drive|figma|canva)(?:\/(connect|list|save))?$/.exec(pathname);
  if (!match) return false;
  const [, p, action] = match;
  if (action === 'connect' && method === 'POST') send(200, start(ctx, p));
  else if (!action && method === 'DELETE') {
    ctx.db.prepare('DELETE FROM import_connections WHERE user_id=? AND provider=?').run(ctx.user.id, p);
    ctx.db.prepare('DELETE FROM import_oauth WHERE user_id=? AND provider=?').run(ctx.user.id, p);
    send(200, { ok: true });
  } else if (['list', 'save'].includes(action) && method === 'POST') {
    const connection = listed(ctx, p);
    if (!connection) fail(409, '외부 서비스 계정을 먼저 연결해 주세요.');
    const access = await accessToken(ctx, p, connection);
    if (action === 'save') send(200, await copy(ctx, p, connection, access));
    else {
      const { items, next } = await sources(ctx, p, access);
      verifyActive(ctx, p, connection);
      send(200, {
        items: items.map((item) => ({
          id: item.id,
          name: item.name,
          pages: item.pages,
          mime: item.mime,
          ticket: seal(
            {
              w: ctx.workspaceId,
              u: ctx.user.id,
              c: connection.id,
              p,
              item,
              until: Date.now() + 3600000,
            },
            ctx.key,
          ),
        })),
        next: next ?? null,
      });
    }
  } else fail(405, '지원하지 않는 가져오기 요청입니다.');
  return true;
}
