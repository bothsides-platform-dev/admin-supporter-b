import {initConnectionHealth,markDisconnected,observeTokenExchange,observeAuthenticatedRequest} from './connection-health.js';
import { disclosedTarget } from '../public/coupang.js';
import { refundFailedX } from './billing-x.js';
import { billingAllows } from './billing-store.js';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { publicBase, digest, fail, opaque, requireManager, stringField, transaction } from './common.js';

import { setTimeout as delay } from 'node:timers/promises';
import { metaProviders, metaProfiles, metaTargetIssue, publishMeta } from './meta.js';

import {
  videoProviders,
  videoExchange,
  videoProfile,
  videoOptions,
  validateVideoTarget,
  publishVideo,
} from './video-social.js';

import { issueMediaUrl, libraryAsset } from './publish-media.js';
import { threadsTargetIssue, threadsPublish } from './threads.js';
import { initXMedia, setMediaGrant, xTargetIssue, uploadXMedia } from './x-media.js';
import { initInboxGrants, dmScopes } from './inbox-feeds.js';
import { initLinkedInVideos } from './linkedin-video.js';
import {
  organizationSelector,
  organizationProfile,
  linkedinTargetIssue,
  publishLinkedIn,
} from './linkedin.js';

const graph = 'https://graph.threads.net';
const providers = {
  ...metaProviders,
  ...videoProviders,
  threads: {
    authorize: 'https://threads.net/oauth/authorize',
    token: graph + '/oauth/access_token',
    scope: 'threads_basic,threads_content_publish,threads_manage_insights',
  },
  linkedin: {
    authorize: 'https://www.linkedin.com/oauth/v2/authorization',
    token: 'https://www.linkedin.com/oauth/v2/accessToken',
    scope: 'openid profile w_member_social',
  },
  x: {
    authorize: 'https://x.com/i/oauth2/authorize',
    token: 'https://api.x.com/2/oauth2/token',
    scope: 'tweet.read users.read tweet.write media.write offline.access',
  },
};

export function initSocial(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS social_accounts (
      id TEXT PRIMARY KEY, workspace_id TEXT REFERENCES workspaces(id), channel TEXT NOT NULL,
      external_id TEXT NOT NULL, name TEXT NOT NULL, credentials TEXT NOT NULL, UNIQUE(workspace_id,channel,external_id)
    );
    CREATE TABLE IF NOT EXISTS social_connected_by(account TEXT PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,user_id TEXT REFERENCES users(id));
    CREATE TABLE IF NOT EXISTS account_groups(id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id),name TEXT NOT NULL COLLATE NOCASE,UNIQUE(workspace_id,name));
    CREATE TABLE IF NOT EXISTS account_group_members(account TEXT PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,group_id TEXT NOT NULL REFERENCES account_groups(id) ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS thread_parts (
      post_id TEXT NOT NULL,account_id TEXT NOT NULL,position INTEGER NOT NULL,
      state TEXT NOT NULL,external_id TEXT,owner TEXT NOT NULL,
      PRIMARY KEY(post_id,account_id,position),
      FOREIGN KEY(post_id,account_id) REFERENCES deliveries(post_id,account_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS oauth_requests (
      hash TEXT PRIMARY KEY, workspace_id TEXT REFERENCES workspaces(id), session TEXT NOT NULL,
      channel TEXT NOT NULL, verifier TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS client_links (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), hash TEXT UNIQUE NOT NULL,
      label TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS social_refresh_locks (
      account_id TEXT PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE, holder TEXT NOT NULL, until INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS deliveries (
      post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE, account_id TEXT NOT NULL,
      status TEXT NOT NULL, external_id TEXT, message TEXT, updated INTEGER NOT NULL, PRIMARY KEY(post_id,account_id)
    );
  `);
  if (
    !db
      .prepare('PRAGMA table_info(oauth_requests)')
      .all()
      .some((c) => c.name === 'link_id')
  )
    db.exec('ALTER TABLE oauth_requests ADD COLUMN link_id TEXT');
  if (
    !db
      .prepare('PRAGMA table_info(oauth_requests)')
      .all()
      .some((c) => c.name === 'organization')
  )
    db.exec('ALTER TABLE oauth_requests ADD COLUMN organization TEXT');
  if (
    !db
      .prepare('PRAGMA table_info(oauth_requests)')
      .all()
      .some((c) => c.name === 'x_media_requested')
  )
    db.exec('ALTER TABLE oauth_requests ADD COLUMN x_media_requested INTEGER NOT NULL DEFAULT 0');
  initConnectionHealth(db);
  initXMedia(db);
  initInboxGrants(db);
  initLinkedInVideos(db);
  if (
    !db
      .prepare('PRAGMA table_info(oauth_requests)')
      .all()
      .some((c) => c.name === 'dm_account')
  )
    db.exec('ALTER TABLE oauth_requests ADD COLUMN dm_account TEXT');
}

export function seal(value, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64');
}

export function unseal(value, key) {
  const bytes = Buffer.from(value, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
}

function config(env, channel) {
  const prefix = channel.toUpperCase();
  return { id: env[prefix + '_CLIENT_ID'], secret: env[prefix + '_CLIENT_SECRET'] };
}

async function remote(request, url, options = {}) {
  const response = await request(url, {
    ...options,
    signal: AbortSignal.timeout(25_000),
    redirect: 'error',
  });
  if (!response.ok)
    fail(
      502,
      `채널에서 요청을 거절했습니다 (HTTP ${response.status}). 계정 권한과 연결을 확인해 주세요.`,
    );
  return response;
}

async function tokenExchange(ctx, channel, fields) {
  if (Object.hasOwn(videoProviders, channel)) return videoExchange(ctx, channel, fields);
  const { id, secret } = config(ctx.env, channel);
  const headers = {};
  if (channel === 'x')
    headers.Authorization = 'Basic ' + Buffer.from(id + ':' + secret).toString('base64');
  else Object.assign(fields, { client_id: id, client_secret: secret });
  const res = await remote(ctx.request, providers[channel].token, {
    method: 'POST',
    headers,
    body: new URLSearchParams(fields),
  });
  return res.json();
}

function credential(data) {
  if (typeof data.access_token !== 'string' || !data.access_token)
    fail(502, '채널에서 액세스 토큰을 받지 못했습니다.');
  return {
    access: data.access_token,
    page: data.page_token,
    refresh: data.refresh_token,
    expires: data.expires_in ? Date.now() + Number(data.expires_in) * 1000 : null,
  };
}

export async function callback(ctx, channel) {
  if (!Object.hasOwn(providers, channel)) fail(404, '채널을 찾을 수 없습니다.');
  const client = ctx.req.headers.cookie?.match(/(?:^|;\s*)client_connect=([\w-]+)(?:;|$)/)?.[1];
  const state = ctx.url.searchParams.get('state') || '';
  const row = ctx.db
    .prepare(
      'DELETE FROM oauth_requests WHERE hash=? AND channel=? AND ((link_id IS NULL AND session=?) OR (link_id IS NOT NULL AND session=?)) RETURNING *',
    )
    .get(digest(state), channel, ctx.session || '', client ? digest(client) : '');
  if (!row || row.expires < Date.now()) fail(403, '연결 요청이 만료되었습니다.');
  function verifyAccess() {
    if (row.link_id) {
      if (
        !ctx.db
          .prepare('SELECT 1 FROM client_links WHERE id=? AND workspace_id=? AND expires>?')
          .get(row.link_id, row.workspace_id, Date.now())
      )
        fail(403, '계정 연결 링크가 만료되었거나 철회되었습니다.');
    } else {
      const actor = ctx.db
        .prepare(
          'SELECT m.role,m.user_id FROM members m JOIN sessions s ON s.user_id=m.user_id WHERE m.workspace_id=? AND s.hash=? AND s.expires>?',
        )
        .get(row.workspace_id, ctx.session, Date.now());
      if (!actor) fail(403, '워크스페이스 구성원 권한이 필요합니다.');
      return actor;
    }
  }
  verifyAccess();
  const code = ctx.url.searchParams.get('code');
  if (!code) fail(400, '채널에서 계정 연결을 승인하지 않았습니다.');
  const fields = {
    grant_type: 'authorization_code',
    code,
    redirect_uri: publicBase(ctx) + '/oauth/' + channel + '/callback',
  };
  if (channel === 'x') fields.code_verifier = row.verifier;
  let data = await tokenExchange(ctx, channel, fields);
  if (channel === 'threads') {
    const url = new URL(graph + '/access_token');
    url.search = new URLSearchParams({
      grant_type: 'th_exchange_token',
      client_secret: config(ctx.env, channel).secret,
      access_token: data.access_token,
    });
    data = await (await remote(ctx.request, url)).json();
  }
  let profiles;
  if (Object.hasOwn(videoProviders, channel))
    profiles = [{ ...(await videoProfile(ctx, channel, credential(data).access)), token: data }];
  else if (Object.hasOwn(metaProviders, channel)) profiles = await metaProfiles(ctx, channel, data);
  else if (channel === 'linkedin' && row.organization)
    profiles = [await organizationProfile(ctx, data, row.organization)];
  else {
    const credentials = credential(data);
    const endpoints = {
      x: 'https://api.x.com/2/users/me',
      threads: graph + '/v1.0/me?fields=id,username',
      linkedin: 'https://api.linkedin.com/v2/userinfo',
    };
    const profile = await (
      await remote(ctx.request, endpoints[channel], {
        headers: { Authorization: 'Bearer ' + credentials.access },
      })
    ).json();
    profiles = [
      {
        id: profile.sub || profile.id || profile.data?.id,
        name: profile.name || profile.username || profile.data?.username,
        token: data,
      },
    ];
  }
  transaction(ctx.db, () => {
    const actor = verifyAccess();
    for (const profile of profiles) {
      if (!profile.id) fail(502, '소셜 계정 정보를 받지 못했습니다.');
      const matches = ctx.db
        .prepare(
          'SELECT a.id,a.workspace_id,l.user_id FROM social_accounts a LEFT JOIN social_connected_by l ON l.account=a.id WHERE a.channel=? AND a.external_id=?',
        )
        .all(channel, String(profile.id));
      const prior = matches.find((a) => a.workspace_id === row.workspace_id);
      if (row.dm_account) {
        if (
          !actor ||
          actor.role === 'client' ||
          prior?.id !== row.dm_account ||
          ctx.env.SOCIAL_INBOX !== '1'
        )
          fail(403, '선택한 워크스페이스의 X 계정으로 DM을 승인하세요.');
        if (!billingAllows(ctx.db, row.workspace_id, 'pro'))
          fail(402, 'X DM은 Pro 이상에서 이용할 수 있습니다.');
        if (!['owner', 'admin'].includes(actor.role) && prior.user_id !== actor.user_id)
          fail(403, '본인이 연결한 계정의 DM만 승인할 수 있습니다.');
        if (!dmScopes(data.scope)) fail(403, 'X DM 읽기 및 쓰기 권한을 다시 승인하세요.');
        ctx.db
          .prepare('INSERT OR REPLACE INTO inbox_dm_grants VALUES(?,?,?)')
          .run(prior.id, row.workspace_id, seal(credential(data), ctx.key));
        continue;
      }
      if (!prior && matches.length)
        fail(409, '다른 워크스페이스에 연결한 계정입니다. 팀 관리에서 이동할 수 있습니다.');
      if (prior && actor && !['owner', 'admin'].includes(actor.role) && prior.user_id !== actor.user_id)
        fail(403, '본인이 연결한 계정만 다시 연결할 수 있습니다.');
      const accountId = prior?.id ?? randomUUID();
      ctx.db
        .prepare(
          `INSERT INTO social_accounts VALUES(?,?,?,?,?,?) ON CONFLICT(workspace_id,channel,external_id)
        DO UPDATE SET name=excluded.name, credentials=excluded.credentials`,
        )
        .run(
          accountId,
          row.workspace_id,
          channel,
          String(profile.id),
          profile.name || String(profile.id),
          seal(credential(profile.token), ctx.key),
        );
      if (channel === 'x')
        setMediaGrant(ctx.db, accountId, profile.token.scope, Boolean(row.x_media_requested));
      if (!prior && actor)
        ctx.db.prepare('INSERT INTO social_connected_by VALUES(?,?)').run(accountId, actor.user_id);
    }
  });
  ctx.res
    .writeHead(303, {
      Location: (ctx.basePath || '') + (row.dm_account ? '/#inbox' : row.link_id ? '/#connected' : '/#accounts'),
    })
    .end();
}

function availableChannels(env) {
  return Object.keys(providers).filter((channel) => {
    const c = config(env, channel);
    return c.id && c.secret;
  });
}
function startOAuth(ctx, channel, workspaceId, session, linkId) {
  if (!Object.hasOwn(providers, channel)) fail(400, '지원하는 채널을 선택해 주세요.');
  const c = config(ctx.env, channel);
  const dmAccount = ctx.body?.dmAccount;
  if (dmAccount !== undefined) {
    if (
      !dmAccount ||
      typeof dmAccount !== 'string' ||
      channel !== 'x' ||
      linkId ||
      !ctx.user ||
      ctx.role === 'client' ||
      ctx.env.SOCIAL_INBOX !== '1'
    )
      fail(403, '팀 멤버가 X 인박스에서 DM을 연결해야 합니다.');
    if (!billingAllows(ctx.db, workspaceId, 'pro')) fail(402, 'X DM은 Pro 이상에서 이용할 수 있습니다.');
    const own = ctx.db
      .prepare(
        "SELECT a.id,l.user_id FROM social_accounts a LEFT JOIN social_connected_by l ON l.account=a.id WHERE a.id=? AND a.workspace_id=? AND a.channel='x'",
      )
      .get(dmAccount, workspaceId);
    if (!own) fail(404, '연결한 X 계정을 찾을 수 없습니다.');
    if (!['owner', 'admin'].includes(ctx.role) && own.user_id !== ctx.user.id)
      fail(403, '본인이 연결한 계정의 DM만 승인할 수 있습니다.');
  }
  if (!c.id || !c.secret) fail(503, '이 채널의 OAuth 앱 설정이 필요합니다.');
  const organization =
    ctx.body?.organization === undefined ? null : organizationSelector(ctx.body.organization);
  if (organization && (channel !== 'linkedin' || ctx.env.LINKEDIN_ORGANIZATIONS !== '1'))
    fail(403, 'LinkedIn 회사 페이지 연결이 활성화되지 않았습니다.');
  const state = opaque(),
    verifier = opaque();
  ctx.db.prepare('DELETE FROM oauth_requests WHERE expires<=?').run(Date.now());
  ctx.db
    .prepare(
      'INSERT INTO oauth_requests(hash,workspace_id,session,channel,verifier,expires,link_id,organization,x_media_requested,dm_account) VALUES(?,?,?,?,?,?,?,?,?,?)',
    )
    .run(
      digest(state),
      workspaceId,
      session,
      channel,
      verifier,
      Date.now() + 600000,
      linkId,
      organization,
      Number(channel === 'x'),
      dmAccount ?? null,
    );
  const url = new URL(providers[channel].authorize);
  const inboxScopes = {
    youtube: ' https://www.googleapis.com/auth/youtube.force-ssl',
    instagram: ',instagram_manage_comments',
    facebook: ',pages_manage_engagement',
    threads: ',threads_read_replies,threads_manage_mentions',
  };
  const scope = organization
    ? 'rw_organization_admin w_organization_social'+(ctx.env.LINKEDIN_POST_READBACK==='1'?' r_organization_social':'')
    : providers[channel].scope +
      (channel==='linkedin' && ctx.env.LINKEDIN_POST_READBACK==='1'?' r_member_social':'')+
      (channel === 'linkedin' && ctx.env.LINKEDIN_ANALYTICS === '1'
        ? ' r_member_postAnalytics r_member_profileAnalytics'
        : '') +
      (ctx.env.SOCIAL_INBOX === '1' ? inboxScopes[channel] || '' : '') +
      (channel === 'instagram' && ctx.env.COMPETITOR_INSTAGRAM === '1'
        ? ',instagram_manage_insights'
        : '') +
      (channel === 'threads' && ctx.env.COMPETITOR_THREADS === '1' ? ',threads_profile_discovery' : '');
  const messagingScope =
    ctx.env.SOCIAL_MESSAGING === '1' && Object.hasOwn(metaProviders, channel)
      ? channel === 'instagram'
        ? ',instagram_manage_messages,instagram_manage_comments,pages_manage_metadata,pages_messaging'
        : ',pages_messaging,pages_manage_metadata,pages_manage_engagement'
      : '';
  url.search = new URLSearchParams({
    client_id: c.id,
    redirect_uri: publicBase(ctx) + '/oauth/' + channel + '/callback',
    scope: dmAccount
      ? 'tweet.read users.read dm.read dm.write offline.access'
      : messagingScope
        ? [...new Set((scope + messagingScope).split(','))].join(',')
        : scope,
    response_type: 'code',
    state,
  });
  if (channel === 'youtube') {
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
  }
  if (channel === 'tiktok') {
    url.searchParams.delete('client_id');
    url.searchParams.set('client_key', c.id);
  }
  if (channel === 'x') {
    url.searchParams.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'));
    url.searchParams.set('code_challenge_method', 'S256');
  }
  ctx.send(200, { url: String(url) });
}

export function publicConnect(ctx) {
  const match = /^\/api\/client-connect\/([\w-]+)$/.exec(ctx.pathname);
  if (!match) return false;
  const row = ctx.db
    .prepare(
      'SELECT l.*,w.name FROM client_links l JOIN workspaces w ON w.id=l.workspace_id WHERE l.hash=? AND l.expires>?',
    )
    .get(digest(match[1]), Date.now());
  if (!row) fail(404, '만료되었거나 철회된 계정 연결 링크입니다.');
  if (ctx.method === 'GET')
    ctx.send(200, {
      workspace: row.name,
      available: availableChannels(ctx.env),
      linkedinOrganizations: ctx.env.LINKEDIN_ORGANIZATIONS === '1',
      expires: row.expires,
    });
  else if (ctx.method === 'POST') {
    const browser = opaque();
    ctx.res.setHeader(
      'Set-Cookie',
      'client_connect=' +
        browser +
        '; HttpOnly; Path=' + (ctx.basePath || '') + '/oauth/; SameSite=Lax; Max-Age=600' +
        (ctx.origin.startsWith('https:') ? '; Secure' : ''),
    );
    startOAuth(ctx, ctx.body.channel, row.workspace_id, digest(browser), row.id);
  } else fail(405, '요청 방식을 확인해 주세요.');
  return true;
}

export async function socialRoute(ctx) {
  const { db, pathname, method, workspaceId, send } = ctx;
  if (pathname === '/api/accounts' && method === 'GET') {
    const accounts = db
      .prepare(
        "SELECT a.id,a.channel,a.name,g.id AS groupId,g.name AS groupName,CASE WHEN channel='linkedin' AND external_id LIKE 'urn:li:organization:%' THEN 'organization' WHEN channel='linkedin' THEN 'person' END AS accountType,EXISTS(SELECT 1 FROM connection_problems h WHERE h.account=a.id AND h.workspace=a.workspace_id) AS needsReconnect,CASE WHEN channel='x' THEN EXISTS(SELECT 1 FROM x_media_grants x WHERE x.account_id=a.id) END AS mediaWrite FROM social_accounts a LEFT JOIN account_group_members gm ON gm.account=a.id LEFT JOIN account_groups g ON g.id=gm.group_id AND g.workspace_id=a.workspace_id WHERE a.workspace_id=? ORDER BY g.name,a.rowid",
      )
      .all(workspaceId);
    const available = availableChannels(ctx.env);
    send(200, { accounts, available, linkedinOrganizations: ctx.env.LINKEDIN_ORGANIZATIONS === '1' });
  } else if (
    /^\/api\/accounts\/(threads|linkedin|x|facebook|instagram|youtube|tiktok)\/connect$/.test(
      pathname,
    ) &&
    method === 'POST'
  ) {
    if (!ctx.user || !ctx.session || ctx.keyId) fail(403, '계정 연결에는 사용자 로그인이 필요합니다.');
    const channel = pathname.split('/')[3];
    startOAuth(ctx, channel, workspaceId, ctx.session, null);
  } else if (/^\/api\/accounts\/[\w-]+\/video-options$/.test(pathname) && method === 'GET') {
    const account = db
      .prepare('SELECT * FROM social_accounts WHERE workspace_id=? AND id=?')
      .get(workspaceId, pathname.split('/')[3]);
    if (!account) fail(404, '연결된 계정을 찾을 수 없습니다.');
    send(200, await videoOptions(ctx, account, await accessToken(ctx, account)));
  } else if (pathname === '/api/client-links' && method === 'POST') {
    requireManager(ctx.role);
    const token = opaque(),
      id = randomUUID(),
      expires = Date.now() + 7 * 86400000;
    const label = stringField(ctx.body.label, '고객사 이름', 120);
    db.prepare('INSERT INTO client_links VALUES(?,?,?,?,?)').run(
      id,
      workspaceId,
      digest(token),
      label,
      expires,
    );
    send(201, { id, url: publicBase(ctx) + '/#connect/' + token, expires });
  } else if (pathname === '/api/client-links' && method === 'GET') {
    requireManager(ctx.role);
    send(
      200,
      db
        .prepare(
          'SELECT id,label,expires FROM client_links WHERE workspace_id=? AND expires>? ORDER BY expires DESC',
        )
        .all(workspaceId, Date.now()),
    );
  } else if (pathname.startsWith('/api/client-links/') && method === 'DELETE') {
    requireManager(ctx.role);
    if (
      !db
        .prepare('DELETE FROM client_links WHERE id=? AND workspace_id=?')
        .run(pathname.split('/').pop(), workspaceId).changes
    )
      fail(404, '연결 링크를 찾을 수 없습니다.');
    send(200, { ok: true });
  } else if (pathname.startsWith('/api/accounts/') && method === 'DELETE') {
    requireManager(ctx.role);
    const result = db
      .prepare('DELETE FROM social_accounts WHERE workspace_id=? AND id=?')
      .run(workspaceId, pathname.split('/').pop());
    if (!result.changes) fail(404, '연결된 계정을 찾을 수 없습니다.');
    send(200, { ok: true });
  } else if (pathname === '/api/deliveries' && method === 'GET') {
    const comments = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='first_comments'").get()
      ? db.prepare('SELECT state,remote,detail FROM first_comments WHERE post_id=? AND account_id=? AND workspace_id=?')
      : null;
    send(
      200,
      db
        .prepare(
          `SELECT d.post_id AS postId,p.title,d.account_id AS accountId,a.name,d.status,d.message,d.external_id AS externalId,d.updated
      FROM deliveries d JOIN posts p ON p.id=d.post_id LEFT JOIN social_accounts a ON a.id=d.account_id
      WHERE p.workspace_id=? ORDER BY d.updated DESC LIMIT 200`,
        )
        .all(workspaceId)
        .map((row) => ({
          ...row,
          firstComment: comments?.get(row.postId, row.accountId, workspaceId) ?? null,
          parts: db
            .prepare(
              'SELECT position+1 AS position,state,external_id AS externalId FROM thread_parts WHERE post_id=? AND account_id=? ORDER BY position',
            )
            .all(row.postId, row.accountId),
        })),
    );
  } else return false;
  return true;
}

export function validateSchedule(db, { workspaceId, targets, text }, origin, env = {}) {
  if (!billingAllows(db, workspaceId, 'publish'))
    return '발행과 예약은 Creator 이상 또는 콘텐츠 플랜 체험에서 이용할 수 있습니다.';
  if (!targets?.length) return '게시할 계정을 선택해 주세요.';
  const parts = targets.flatMap((target) => [
    target,
    ...(target.options?.replies ?? []).map((reply) => ({
      ...target,
      media: reply.media ?? [],
      text: reply.text,
    })),
  ]);
  for (let target of parts) {
    if (
      target.options?.firstComment &&
      ['instagram', 'facebook', 'youtube'].includes(target.channel) &&
      env.SOCIAL_INBOX !== '1'
    )
      return '첫 댓글에는 채널 댓글 권한이 필요합니다. 서버에 SOCIAL_INBOX=1을 설정하고 계정을 다시 연결하세요.';
    const account =
      target.accountId &&
      db
        .prepare('SELECT external_id,name FROM social_accounts WHERE id=? AND workspace_id=? AND channel=?')
        .get(target.accountId, workspaceId, target.channel);
    if (!account) return '계정 연결에서 발행할 소셜 계정을 먼저 연결해 주세요.';
    if (
      target.channel === 'linkedin' &&
      account.external_id.startsWith('urn:li:organization:') &&
      env.LINKEDIN_ORGANIZATIONS !== '1'
    )
      return 'LinkedIn 회사 페이지 발행이 비활성화되었습니다.';
    if (Object.hasOwn(videoProviders, target.channel)) {
      const error = validateVideoTarget(db, workspaceId, target, text, { origin, env });
      if (error) return error;
      continue;
    }
    if (
      ['threads', 'facebook', 'instagram'].includes(target.channel) &&
      target.media?.some((m) => m.mediaId)
    ) {
      if (!origin?.startsWith('https://'))
        return '라이브러리 미디어를 이 채널에 게시하려면 공개 HTTPS APP_ORIGIN을 설정해 주세요.';
      try {
        target = {
          ...target,
          media: target.media.map((m) => {
            if (!m.mediaId) return m;
            const asset = libraryAsset(db, workspaceId, m);
            return {
              ...m,
              mime: asset.mime,
              size: asset.size,
              url: origin + '/publish-media/' + asset.id,
            };
          }),
        };
      } catch (error) {
        if (error.status) return error.message;
        throw error;
      }
    }
    if (target.channel === 'x') {
      const error = xTargetIssue(db, workspaceId, target, text);
      if (error) return error;
      continue;
    }
    if (target.channel === 'linkedin') {
      const error = linkedinTargetIssue(db, workspaceId, target, text);
      if (error) return error;
      continue;
    }
    if (target.channel === 'threads') {
      const error = threadsTargetIssue(target);
      if (error) return error;
      continue;
    }
    if (Object.hasOwn(metaProviders, target.channel)) {
      const error = metaTargetIssue(target,account.name);
      if (error) return error;
      continue;
    }
    if (
      !Object.hasOwn(providers, target.channel) ||
      target.media?.length ||
      !(target.text ?? text)?.trim()
    )
      return '현재 연결된 채널에서는 텍스트 게시물을 발행할 수 있습니다.';
  }
  return null;
}

export async function accessToken(ctx, account, purpose) {
  const { db } = ctx;
  const dm = purpose === 'x-dm';
  const select = db.prepare(
    dm
      ? 'SELECT credentials FROM inbox_dm_grants WHERE account_id=? AND workspace_id=?'
      : 'SELECT credentials FROM social_accounts WHERE id=? AND workspace_id=?',
  );
  const acquire = db.prepare(`INSERT INTO social_refresh_locks VALUES(?,?,?) ON CONFLICT(account_id)
    DO UPDATE SET holder=excluded.holder,until=excluded.until WHERE social_refresh_locks.until<=?`);
  const holder = randomUUID();
  const timeout = Date.now() + 65000;
  while (Date.now() < timeout) {
    const row = select.get(account.id, account.workspace_id);
    if (!row) fail(409, dm ? '인박스에서 X DM을 별도로 연결하세요.' : '계정 연결이 해제되었습니다.');
    const c = unseal(row.credentials, ctx.key);
    if (purpose === 'messaging' && account.channel === 'instagram') {
      if (!c.page) fail(409, 'Instagram과 연결된 페이지를 다시 승인하세요.');
      return c.page;
    }
    if (purpose === 'inbox' && account.channel === 'instagram' && c.page) return c.page;
    const margin = account.channel === 'threads' ? 5 * 86400000 : 60000;
    if (!c.expires || c.expires > Date.now() + margin) return c.access;
    if (!acquire.run(account.id, holder, Date.now() + 60000, Date.now()).changes) {
      await delay(200);
      continue;
    }
    try {
      // A different worker (or an OAuth reconnect) can finish between the read and the lease.
      if (select.get(account.id, account.workspace_id)?.credentials !== row.credentials) continue;
      let tokens;
      const exchangeCtx=dm?ctx:observeTokenExchange(ctx,account,row.credentials);
      if (account.channel === 'threads' && c.expires > Date.now()) {
        const url = new URL(graph + '/refresh_access_token');
        url.search = new URLSearchParams({ grant_type: 'th_refresh_token', access_token: c.access });
        tokens = await (await remote(exchangeCtx.request, url)).json();
      } else if (c.refresh)
        tokens = await tokenExchange(exchangeCtx, account.channel, {
          grant_type: 'refresh_token',
          refresh_token: c.refresh,
        });
      else {
        if (c.expires>Date.now()) return c.access;
        if (!dm) markDisconnected(ctx,account,row.credentials);
        fail(409, '계정 연결이 만료되었습니다. 다시 연결해 주세요.');
      }
      const next = credential(tokens);
      next.refresh ||= c.refresh;
      const changed = transaction(db, () => {
        if (dm && tokens.scope !== undefined && !dmScopes(tokens.scope)) {
          db.prepare('DELETE FROM inbox_dm_grants WHERE account_id=? AND credentials=?').run(
            account.id,
            row.credentials,
          );
          return false;
        }
        const updated = db
          .prepare(
            dm
              ? 'UPDATE inbox_dm_grants SET credentials=? WHERE account_id=? AND credentials=?'
              : 'UPDATE social_accounts SET credentials=? WHERE id=? AND credentials=?',
          )
          .run(seal(next, ctx.key), account.id, row.credentials).changes;
        if (updated && !dm && account.channel === 'x' && typeof tokens.scope === 'string')
          setMediaGrant(db, account.id, tokens.scope);
        return updated;
      });
      if (changed) return next.access;
    } finally {
      db.prepare('DELETE FROM social_refresh_locks WHERE account_id=? AND holder=?').run(
        account.id,
        holder,
      );
    }
  }
  fail(503, '소셜 계정 토큰 갱신을 기다리고 있습니다.');
}

export async function maintainThreadsTokens(ctx) {
  for (const account of ctx.db.prepare("SELECT * FROM social_accounts WHERE channel='threads'").all()) {
    const c = unseal(account.credentials, ctx.key);
    if (c.expires && c.expires <= Date.now() && !c.refresh) {
      markDisconnected(ctx,account,account.credentials);
    } else if (c.expires && c.expires <= Date.now() + 5 * 86400000) {
      try {
        await accessToken(ctx, account);
      } catch (error) {
        console.error('Threads 토큰 갱신 실패', error.status || error.name);
      }
    }
  }
}

async function publish(ctx, account, target, text, replyTo) {
  const access = await accessToken(ctx, account);
  const tokenRow=ctx.db.prepare('SELECT credentials FROM social_accounts WHERE id=? AND workspace_id=?').get(account.id,account.workspace_id);
  if (tokenRow) {
    const credential=unseal(tokenRow.credentials,ctx.key);
    if (credential.access===access) ctx=observeAuthenticatedRequest(ctx,access,()=>{
      if (credential.refresh && account.channel!=='threads')
        ctx.db.prepare('UPDATE social_accounts SET credentials=? WHERE id=? AND credentials=?')
          .run(seal({...credential,expires:Date.now()-1},ctx.key),account.id,tokenRow.credentials);
      else markDisconnected(ctx,account,tokenRow.credentials);
    });
  }
  const headers = { Authorization: 'Bearer ' + access };
  if (
    ['threads', 'facebook', 'instagram'].includes(account.channel) &&
    target.media?.some((m) => m.mediaId)
  ) {
    target = {
      ...target,
      media: target.media.map((m) => {
        if (!m.mediaId) return m;
        const asset = libraryAsset(ctx.db, account.workspace_id, m);
        return { ...m, mime: asset.mime, size: asset.size, url: issueMediaUrl(ctx, asset) };
      }),
    };
  }
  let id;
  if (Object.hasOwn(videoProviders, account.channel))
    id = await publishVideo(ctx, account, access, target, text);
  else if (Object.hasOwn(metaProviders, account.channel))
    id = await publishMeta(ctx, account, access, target, text);
  else if (account.channel === 'x') {
    const fields = text?.trim() ? { text } : {};
    if (target.media?.length) {
      fields.media = { media_ids: await uploadXMedia(ctx, account, access, target) };
      ctx.startPublicPart();
    }
    if (replyTo) fields.reply = { in_reply_to_tweet_id: replyTo };
    else if (target.options?.communityId) fields.community_id = target.options.communityId;
    const result = await ctx.request('https://api.x.com/2/tweets', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(fields),
      signal: AbortSignal.timeout(25000),
      redirect: 'error',
    });
    if (!result.ok) {
      if ([400, 401, 403, 404, 422, 429].includes(result.status))
        fail(
          409,
          'X에서 게시물을 거절했습니다 (HTTP ' +
            result.status +
            '). 계정 권한과 발행 한도를 확인해 주세요.',
        );
      fail(502, 'X의 게시 응답을 확인하지 못했습니다. 채널에서 결과를 확인해 주세요.');
    }
    id = (await result.json()).data?.id;
  } else if (account.channel === 'threads') {
    id = await threadsPublish(ctx, access, target, text, replyTo);
  } else if (account.channel === 'linkedin') {
    id = await publishLinkedIn(ctx, account, access, target, text);
  }
  if (!id) fail(502, '채널에서 발행 ID를 받지 못했습니다. 원래 채널에서 결과를 확인해 주세요.');
  return String(id);
}

function claimTarget(db, postId, target) {
  const accountId = target.accountId || '';
  const count = (target.options?.replies?.length ?? 0) + 1;
  const trackParts = count > 1 || (target.channel === 'x' && !!target.media?.length);
  const owner = randomUUID();
  return transaction(db, () => {
    const prior = db
      .prepare('SELECT status FROM deliveries WHERE post_id=? AND account_id=?')
      .get(postId, accountId);
    if (prior) {
      if (prior.status !== 'thread_ready') return null;
      if (
        db
          .prepare('SELECT 1 FROM x_media_uploads WHERE post_id=? AND account_id=? AND next_check>?')
          .get(postId, accountId, Date.now())
      )
        return null;
      db.prepare(
        "UPDATE deliveries SET status='sending',updated=? WHERE post_id=? AND account_id=?",
      ).run(Date.now(), postId, accountId);
      db.prepare('UPDATE thread_parts SET owner=? WHERE post_id=? AND account_id=?').run(
        owner,
        postId,
        accountId,
      );
    } else {
      db.prepare("INSERT INTO deliveries VALUES(?,?,'sending',NULL,NULL,?)").run(
        postId,
        accountId,
        Date.now(),
      );
      if (trackParts) {
        const insert = db.prepare("INSERT INTO thread_parts VALUES(?,?,?,'pending',NULL,?)");
        for (let index = 0; index < count; index++) insert.run(postId, accountId, index, owner);
      }
    }
    return { owner, chain: trackParts };
  });
}

function stillHolds(db, postId, accountId, claim) {
  if (!claim.chain) return true;
  return !!db
    .prepare(
      "SELECT 1 FROM thread_parts t JOIN deliveries d USING(post_id,account_id) WHERE t.post_id=? AND t.account_id=? AND t.position=0 AND t.owner=? AND d.status='sending'",
    )
    .get(postId, accountId, claim.owner);
}

async function publishChain(ctx, account, target, text, owner) {
  const { db, postId } = ctx;
  const parts = [
    { text, media: target.media, topicTag: target.options?.topicTag },
    ...(target.options?.replies ?? []),
  ];
  const receipts = db
    .prepare(
      'SELECT position,state,external_id FROM thread_parts WHERE post_id=? AND account_id=? ORDER BY position',
    )
    .all(postId, account.id);
  if (receipts.length !== parts.length) fail(409, '연속 글의 저장된 회차 수를 확인해 주세요.');
  let previous, root;
  for (const [idx, part] of parts.entries()) {
    const prior = receipts[idx];
    if (prior.state === 'sent') {
      previous = prior.external_id;
      root ??= previous;
      continue;
    }
    const startPublicPart = () => {
      const started = db
        .prepare(
          `UPDATE thread_parts SET state='sending' WHERE post_id=? AND account_id=? AND position=? AND owner=? AND state='pending'
          AND EXISTS(SELECT 1 FROM deliveries d WHERE d.post_id=thread_parts.post_id AND d.account_id=thread_parts.account_id AND d.status='sending')`,
        )
        .run(postId, account.id, idx, owner);
      if (!started.changes) fail(409, '처리 중인 연속 글의 발행 결과를 확인해 주세요.');
    };
    const preparingMedia = account.channel === 'x' && !!part.media?.length;
    if (!preparingMedia) startPublicPart();
    try {
      const segment = {
        ...target,
        media: part.media ?? [],
        options: { communityId: target.options?.communityId, topicTag: part.topicTag },
      };
      const operation = preparingMedia
        ? { ...ctx, position: idx, partOwner: owner, startPublicPart }
        : ctx;
      const external = await publish(operation, account, segment, part.text, previous);
      transaction(db, () => {
        const updated = db
          .prepare(
            "UPDATE thread_parts SET state='sent',external_id=? WHERE post_id=? AND account_id=? AND position=? AND owner=? AND state='sending'",
          )
          .run(external, postId, account.id, idx, owner);
        if (!updated.changes) fail(409, '연속 글을 처리하던 작업이 종료되었습니다.');
        if (preparingMedia)
          db.prepare('DELETE FROM x_media_uploads WHERE post_id=? AND account_id=? AND position=?').run(
            postId,
            account.id,
            idx,
          );
        db.prepare(
          "UPDATE deliveries SET external_id=COALESCE(external_id,?),updated=? WHERE post_id=? AND account_id=? AND status='sending'",
        ).run(external, Date.now(), postId, account.id);
      });
      previous = external;
      root ??= external;
    } catch (err) {
      if (err.pendingX) throw err;
      // Pending parts have made only private upload or authentication requests.
      const beforePublicRequest =
        preparingMedia &&
        db
          .prepare(
            "SELECT 1 FROM thread_parts WHERE post_id=? AND account_id=? AND position=? AND owner=? AND state='pending'",
          )
          .get(postId, account.id, idx, owner);
      if (beforePublicRequest && err.status !== 409)
        err = Object.assign(
          new Error('X 미디어를 준비하지 못했습니다. 계정 연결과 첨부 파일을 확인해 주세요.'),
          { status: 409 },
        );
      const state = err.status === 409 ? 'failed' : 'unknown';
      db.prepare(
        "UPDATE thread_parts SET state=? WHERE post_id=? AND account_id=? AND position=? AND owner=? AND state IN ('pending','sending')",
      ).run(state, postId, account.id, idx, owner);
      if (parts.length === 1) throw err;
      const count = db
        .prepare("SELECT count(1) n FROM thread_parts WHERE post_id=? AND account_id=? AND state='sent'")
        .get(postId, account.id).n;
      fail(
        err.status ?? 502,
        '연속 글 ' +
          count +
          '/' +
          parts.length +
          '개 게시. ' +
          (idx + 1) +
          (err.status === 409 ? '번째 글 · ' + err.message : '번째 글의 채널 결과를 확인해 주세요.'),
      );
    }
  }
  return root;
}

export async function runDue(ctx) {
  const { db } = ctx;
  // A process can stop after the platform accepted a request. An ambiguous delivery
  // must be reconciled on its channel instead of blindly submitting it again.
  const now = Date.now();
  transaction(db, () => {
    db.prepare(
      `UPDATE deliveries SET status='processing' WHERE status='sending' AND external_id IS NOT NULL AND updated<?
      AND (external_id LIKE 'meta:%' OR external_id LIKE 'li-video:%' OR EXISTS(SELECT 1 FROM social_accounts WHERE id=deliveries.account_id AND channel='tiktok'))`,
    ).run(now - 10 * 60000);
    // Only resume at a known boundary. An in-flight part may have been accepted remotely.
    db.prepare(
      `UPDATE deliveries SET status='thread_ready' WHERE status='sending' AND updated<?
      AND EXISTS(SELECT 1 FROM thread_parts t WHERE t.post_id=deliveries.post_id AND t.account_id=deliveries.account_id)
      AND NOT EXISTS(SELECT 1 FROM thread_parts t WHERE t.post_id=deliveries.post_id AND t.account_id=deliveries.account_id AND t.state NOT IN ('pending','sent'))`,
    ).run(now - 600000);
    db.prepare(
      `UPDATE thread_parts SET state='unknown' WHERE state='sending' AND EXISTS(
      SELECT 1 FROM deliveries d WHERE d.post_id=thread_parts.post_id AND d.account_id=thread_parts.account_id AND d.status='sending' AND d.updated<?)`,
    ).run(now - 600000);
    db.prepare(
      "UPDATE deliveries SET status='unknown', message='응답을 확인하지 못했습니다. 채널에서 발행 여부를 확인해 주세요.' WHERE status='sending' AND updated<?",
    ).run(now - 10 * 60000);
  });
  const row = db
    .prepare(
      `UPDATE posts SET status='publishing',version=version+1,updated_at=? WHERE id=(
    SELECT id FROM posts WHERE (status='scheduled' AND scheduled_at<=?) OR
      (status='publishing' AND NOT EXISTS(SELECT 1 FROM deliveries d WHERE d.post_id=posts.id AND d.status='sending')
       AND EXISTS(SELECT 1 FROM x_media_uploads x JOIN deliveries d USING(post_id,account_id)
        WHERE x.post_id=posts.id AND x.next_check>0 AND x.next_check<=? AND d.status='thread_ready')) OR
      (status='publishing' AND updated_at<? AND NOT EXISTS(
        SELECT 1 FROM deliveries d WHERE d.post_id=posts.id AND d.status='sending')
       AND (EXISTS(SELECT 1 FROM json_each(posts.targets) t WHERE NOT EXISTS(
         SELECT 1 FROM deliveries d WHERE d.post_id=posts.id AND d.account_id=json_extract(t.value,'$.accountId')))
         OR EXISTS(SELECT 1 FROM deliveries d WHERE d.post_id=posts.id AND d.status='thread_ready')
         OR NOT EXISTS(SELECT 1 FROM deliveries d WHERE d.post_id=posts.id AND d.status='processing')))
    ORDER BY scheduled_at LIMIT 1)
    RETURNING *`,
    )
    .get(
      new Date(now).toISOString(),
      new Date(now).toISOString(),
      now,
      new Date(now - 600000).toISOString(),
    );
  if (!row) return false;

  for (const rawTarget of JSON.parse(row.targets)) {
    const target = disclosedTarget(rawTarget, row.text, row.coupang_disclosure);
    const accountId = target.accountId || '';
    const claim = claimTarget(db, row.id, target);
    if (!claim) continue;
    const heartbeat = setInterval(() => {
      if (!stillHolds(db, row.id, accountId, claim)) return;
      const stamp = Date.now();
      db.prepare(
        "UPDATE deliveries SET updated=? WHERE post_id=? AND account_id=? AND status='sending'",
      ).run(stamp, row.id, accountId);
      db.prepare("UPDATE posts SET updated_at=? WHERE id=? AND status='publishing'").run(
        new Date(stamp).toISOString(),
        row.id,
      );
    }, 30000);
    try {
      const account = db
        .prepare('SELECT * FROM social_accounts WHERE workspace_id=? AND id=? AND channel=?')
        .get(row.workspace_id, accountId, target.channel);
      if (!billingAllows(db, row.workspace_id, 'publish'))
        fail(409, '예약 이후 발행 가능한 구독 또는 체험이 종료되었습니다.');
      if (!account) fail(409, '예약 후 계정 연결이 해제되었습니다.');
      const operation = { ...ctx, postId: row.id };
      const id = claim.chain
        ? await publishChain(operation, account, target, target.text ?? row.text, claim.owner)
        : await publish(operation, account, target, target.text ?? row.text);
      if (!stillHolds(db, row.id, accountId, claim)) continue;
      db.prepare(
        "UPDATE deliveries SET status='sent',external_id=?,message=NULL,updated=? WHERE post_id=? AND account_id=?",
      ).run(id, Date.now(), row.id, accountId);
    } catch (err) {
      if (!stillHolds(db, row.id, accountId, claim)) continue;
      if (err.pendingX) {
        db.prepare(
          "UPDATE deliveries SET status='thread_ready',message=?,updated=? WHERE post_id=? AND account_id=?",
        ).run(err.message, Date.now(), row.id, accountId);
      } else if (err.pendingVideo) {
        db.prepare(
          "UPDATE deliveries SET status='processing',external_id=?,message=?,updated=? WHERE post_id=? AND account_id=?",
        ).run(err.receipt, err.message, Date.now(), row.id, accountId);
      } else {
        db.prepare(
          'UPDATE deliveries SET status=?,message=?,updated=? WHERE post_id=? AND account_id=?',
        ).run(
          err.status === 409 ? 'failed' : 'unknown',
          err.status ? err.message : '채널 응답을 확인할 수 없습니다. 발행 여부를 확인해 주세요.',
          Date.now(),
          row.id,
          accountId,
        );
      }
    } finally {
      clearInterval(heartbeat);
    }
    db.prepare('UPDATE posts SET updated_at=? WHERE id=?').run(new Date().toISOString(), row.id);
  }
  transaction(db, () => refundFailedX(ctx, row.id));
  const statuses = db
    .prepare('SELECT status FROM deliveries WHERE post_id=?')
    .all(row.id)
    .map((d) => d.status);
  const status = statuses.some((s) => ['processing', 'sending', 'thread_ready'].includes(s))
    ? 'publishing'
    : statuses.every((s) => s === 'sent')
      ? 'published'
      : 'failed';
  db.prepare('UPDATE posts SET status=?,updated_at=?,version=version+1 WHERE id=?').run(
    status,
    new Date().toISOString(),
    row.id,
  );
  return true;
}
