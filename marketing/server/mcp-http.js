import { createHash, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { createOAuthMetadata, mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidRequestError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { identify } from './access.js';
import { digest, fail, opaque, transaction } from './common.js';
import { marketingMcp } from './mcp.js';
import { seal, unseal } from './social.js';

const read = 'workspace.read';
const write = 'workspace.write';
const scopesSupported = [read, write];
const now = () => Math.floor(Date.now() / 1000);
const authorizationMetadata = '/.well-known/oauth-authorization-server';
const resourceMetadata = '/.well-known/oauth-protected-resource';
export function isMcpDiscovery(pathname, basePath) {
  return pathname === authorizationMetadata + basePath || pathname === resourceMetadata + basePath + '/mcp';
}
const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const routes = new Set([
  '/mcp',
  '/authorize',
  '/token',
  '/register',
  '/revoke',
  '/mcp/connections',
]);

function init(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcp_clients(id TEXT PRIMARY KEY, config TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mcp_requests(
      hash TEXT PRIMARY KEY, browser TEXT NOT NULL, session TEXT, client TEXT NOT NULL, redirect TEXT NOT NULL,
      resource TEXT NOT NULL, scopes TEXT NOT NULL, challenge TEXT NOT NULL, state TEXT, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS mcp_codes(
      hash TEXT PRIMARY KEY, client TEXT NOT NULL, workspace TEXT NOT NULL, user TEXT NOT NULL, redirect TEXT NOT NULL,
      resource TEXT NOT NULL, scopes TEXT NOT NULL, challenge TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS mcp_grants(
      id TEXT PRIMARY KEY, client TEXT NOT NULL, workspace TEXT NOT NULL, user TEXT NOT NULL,
      resource TEXT NOT NULL, scopes TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mcp_tokens(
      hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES mcp_grants(id) ON DELETE CASCADE,
      kind TEXT NOT NULL, scopes TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS mcp_tokens_grant ON mcp_tokens(grant_id);
  `);
}

function safeRedirect(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\\#\s]/u.test(value)) return false;
  try {
    const u = new URL(value);
    return (
      !u.username &&
      !u.password &&
      (u.protocol === 'https:' ||
        (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)))
    );
  } catch {
    return false;
  }
}

function checkScopes(scopes, allowed = scopesSupported) {
  if (!Array.isArray(scopes) || !scopes.length || scopes.some((s) => !allowed.includes(s)))
    throw new InvalidScopeError('요청한 접근 권한을 확인해 주세요.');
  return [...new Set(scopes)];
}

function buildApp({ db, origin, basePath = '', key, env = {} }, dispatch) {
  const issuer = new URL(origin + basePath);
  const resource = new URL(basePath + '/mcp', issuer);
  const app = createMcpExpressApp({ allowedHosts: [issuer.hostname] });
  const allowedOrigins = new Set([issuer.origin]);
  for (const item of (env.MCP_ALLOWED_ORIGINS || '').split(',')) {
    const value = item.trim();
    if (!value) continue;
    if (!safeRedirect(value) || new URL(value).origin !== value)
      throw new Error('MCP_ALLOWED_ORIGINS에는 경로 없는 HTTPS 또는 로컬 출처를 입력해 주세요.');
    allowedOrigins.add(value);
  }
  const member =
    db.prepare(`SELECT u.id, u.name, u.email, m.role FROM members m JOIN users u ON m.user_id=u.id
    WHERE m.workspace_id=? AND m.user_id=?`);
  const clientsStore = {
    getClient(id) {
      const row = db.prepare('SELECT config FROM mcp_clients WHERE id=?').get(id);
      return row && unseal(row.config, key);
    },
    registerClient(client) {
      if (
        !client.redirect_uris?.length ||
        client.redirect_uris.length > 16 ||
        !client.redirect_uris.every(safeRedirect) ||
        (client.client_name?.length || 0) > 160 ||
        !['none', 'client_secret_post'].includes(
          client.token_endpoint_auth_method || 'client_secret_post',
        ) ||
        client.grant_types?.some((t) => !['authorization_code', 'refresh_token'].includes(t)) ||
        client.response_types?.some((t) => t !== 'code') ||
        (client.scope && client.scope.split(' ').some((s) => !scopesSupported.includes(s)))
      )
        throw new InvalidClientMetadataError('지원하는 리디렉션 주소와 권한을 등록해 주세요.');
      db.prepare('INSERT INTO mcp_clients(id,config) VALUES(?,?)').run(
        client.client_id,
        seal(client, key),
      );
      return client;
    },
  };

  function checkResource(value) {
    if (value?.href !== resource.href)
      throw new InvalidTargetError('이 MCP 서버의 resource 주소가 필요합니다.');
  }
  function grantMember(workspace, user, scopes) {
    const membership = member.get(workspace, user);
    if (!membership || (scopes.includes(write) && membership.role === 'client'))
      throw new InvalidGrantError('워크스페이스 권한이 변경되었습니다. 다시 연결해 주세요.');
    return membership;
  }
  function issueTokens(grant, scopes) {
    const access = opaque(),
      refresh = opaque();
    const scope = scopes.join(' ');
    const save = db.prepare(
      'INSERT INTO mcp_tokens(hash,grant_id,kind,scopes,expires) VALUES(?,?,?,?,?)',
    );
    save.run(digest(access), grant, 'access', scope, now() + 3600);
    save.run(digest(refresh), grant, 'refresh', scope, now() + 30 * 86400);
    return {
      access_token: access,
      token_type: 'Bearer',
      refresh_token: refresh,
      scope,
      expires_in: 3600,
    };
  }
  function removeGrant(id) {
    db.prepare('DELETE FROM mcp_tokens WHERE grant_id=?').run(id);
    db.prepare('DELETE FROM mcp_grants WHERE id=?').run(id);
  }
  const tokenQuery = db.prepare(`SELECT t.*,g.workspace,g.user,g.client,g.resource FROM mcp_tokens t
    JOIN mcp_grants g ON g.id=t.grant_id WHERE t.hash=?`);
  const provider = {
    clientsStore,
    authorize(client, params, res) {
      checkResource(params.resource);
      const scopes = checkScopes(
        params.scopes.length ? params.scopes : [read],
        client.scope ? client.scope.split(' ') : scopesSupported,
      );
      if (!/^[a-zA-Z0-9_-]{43}$/.test(params.codeChallenge) || (params.state?.length || 0) > 4096)
        throw new InvalidRequestError('PKCE 또는 state 값을 확인해 주세요.');
      const id = opaque(),
        proof = opaque(),
        path = basePath + '/mcp/consent/' + id;
      transaction(db, () => {
        db.prepare('DELETE FROM mcp_requests WHERE expires<=?').run(now());
        db.prepare('DELETE FROM mcp_codes WHERE expires<=?').run(now());
        db.prepare('DELETE FROM mcp_tokens WHERE expires<=?').run(now());
        db.exec(
          'DELETE FROM mcp_grants WHERE NOT EXISTS(SELECT 1 FROM mcp_tokens WHERE grant_id=mcp_grants.id)',
        );
        db.prepare('INSERT INTO mcp_requests VALUES(?,?,NULL,?,?,?,?,?,?,?)').run(
          digest(id),
          digest(proof),
          client.client_id,
          params.redirectUri,
          resource.href,
          scopes.join(' '),
          params.codeChallenge,
          params.state ?? null,
          now() + 600,
        );
      });
      res.cookie('mcp_browser', proof, {
        path,
        httpOnly: true,
        sameSite: 'lax',
        secure: issuer.protocol === 'https:',
        maxAge: 600000,
      });
      res.redirect(302, path);
    },
    // Enforce the RFC 7636 verifier grammar as well as the S256 challenge comparison.
    skipLocalPkceValidation: true,
    exchangeAuthorizationCode(client, code, verifier, redirectUri, target) {
      checkResource(target);
      return transaction(db, () => {
        const row = db
          .prepare('SELECT * FROM mcp_codes WHERE hash=? AND client=? AND expires>?')
          .get(digest(code), client.client_id, now());
        if (
          !row ||
          row.resource !== resource.href ||
          row.redirect !== redirectUri ||
          !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier || '')
        )
          throw new InvalidGrantError('승인 코드 또는 리디렉션 주소를 확인해 주세요.');
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        if (!timingSafeEqual(Buffer.from(challenge), Buffer.from(row.challenge)))
          throw new InvalidGrantError('PKCE 검증에 실패했습니다.');
        const scopes = row.scopes.split(' ');
        grantMember(row.workspace, row.user, scopes);
        db.prepare('DELETE FROM mcp_codes WHERE hash=?').run(row.hash);
        const grant = opaque();
        db.prepare('INSERT INTO mcp_grants VALUES(?,?,?,?,?,?)').run(
          grant,
          row.client,
          row.workspace,
          row.user,
          row.resource,
          row.scopes,
        );
        return issueTokens(grant, scopes);
      });
    },
    exchangeRefreshToken(client, token, requested, target) {
      if (target) checkResource(target);
      const result = transaction(db, () => {
        const row = tokenQuery.get(digest(token));
        if (
          !row ||
          row.client !== client.client_id ||
          row.kind !== 'refresh' ||
          row.resource !== resource.href ||
          row.expires <= now()
        )
          throw new InvalidGrantError('갱신 토큰을 확인해 주세요.');
        if (row.used) {
          removeGrant(row.grant_id);
          return null;
        }
        const permitted = row.scopes.split(' ');
        const scopes = checkScopes(requested?.length ? requested : permitted, permitted);
        grantMember(row.workspace, row.user, scopes);
        db.prepare('UPDATE mcp_tokens SET used=1 WHERE hash=?').run(row.hash);
        return issueTokens(row.grant_id, scopes);
      });
      if (!result) throw new InvalidGrantError('이미 사용한 갱신 토큰입니다. 다시 연결해 주세요.');
      return result;
    },
    revokeToken(client, { token }) {
      transaction(db, () => {
        const row = tokenQuery.get(digest(token));
        if (row?.client === client.client_id) removeGrant(row.grant_id);
      });
    },
    verifyAccessToken(token) {
      const apiKey = db.prepare('SELECT id,workspace_id FROM api_keys WHERE hash=?').get(digest(token));
      if (apiKey)
        return {
          token,
          clientId: 'workspace-api-key',
          scopes: scopesSupported,
          resource,
          expiresAt: Number.MAX_SAFE_INTEGER,
          extra: { keyId: apiKey.id, workspaceId: apiKey.workspace_id, role: 'member' },
        };
      const row = tokenQuery.get(digest(token));
      if (!row || row.kind !== 'access' || row.resource !== resource.href || row.expires <= now())
        throw new InvalidTokenError('Invalid or expired access token');
      const user = member.get(row.workspace, row.user);
      if (!user) throw new InvalidTokenError('Workspace access was revoked');
      const scopes = row.scopes.split(' ').filter((s) => s !== write || user.role !== 'client');
      return {
        token,
        clientId: row.client,
        scopes,
        resource,
        expiresAt: row.expires,
        extra: {
          workspaceId: row.workspace,
          role: user.role,
          user: { id: user.id, email: user.email, name: user.name },
        },
      };
    },
  };

  const session = (req) => basePath
    ? req.marketingAdmin || {}
    : identify({ db, req: { headers: { cookie: req.headers.cookie } } });
  function browserRequest(req) {
    const proof = req.headers.cookie?.match(/(?:^|;\s*)mcp_browser=([\w-]{43})(?:;|$)/)?.[1];
    const row =
      proof &&
      db
        .prepare('SELECT * FROM mcp_requests WHERE hash=? AND browser=? AND expires>?')
        .get(digest(req.params.id), digest(proof), now());
    if (!row) fail(400, '승인 요청이 만료되었습니다. 연결을 다시 시작해 주세요.');
    const identity = session(req);
    if (row.session && row.session !== identity.session)
      fail(403, '승인을 시작한 계정으로 로그인해 주세요.');
    if (identity.user && !row.session)
      db.prepare('UPDATE mcp_requests SET session=? WHERE hash=?').run(identity.session, row.hash);
    return { row, ...identity };
  }
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    });
    next();
  });
  // Check questionable URIs before the SDK can redirect authorization errors to the client.
  app.all('/authorize', (req, res, next) => {
    if (req.method !== 'GET') return res.set('Allow', 'GET').sendStatus(405);
    if (req.query.redirect_uri !== undefined && !safeRedirect(req.query.redirect_uri))
      return res.status(400).json({ error: 'invalid_request' });
    next();
  });
  const oauth = { issuerUrl: issuer, resourceServerUrl: resource, provider, scopesSupported, resourceName: '마케팅 워크스페이스' };
  if (basePath) {
    // The SDK mounts its handlers at root-relative paths. Advertise their public mount in discovery.
    const metadata = createOAuthMetadata(oauth);
    for (const field of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint'])
      metadata[field] = origin + basePath + new URL(metadata[field]).pathname;
    app.get(authorizationMetadata + basePath, (_req, res) => res.set('Access-Control-Allow-Origin', '*').json(metadata));
  }
  app.use(mcpAuthRouter(oauth));
  app.use('/mcp/consent', (req, res, next) => {
    res.set(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    res.set('X-Frame-Options', 'DENY');
    next();
  });
  app.get('/mcp/consent/:id', (req, res) => {
    browserRequest(req);
    // Relative to a root so a dot directory above the checkout doesn't hide the page.
    res.sendFile('mcp-consent.html', { root: publicDir });
  });
  app.get('/mcp/consent/:id/info', (req, res) => {
    const { row, user } = browserRequest(req);
    const workspaces = user
      ? db
          .prepare(
            `SELECT w.id,w.name,m.role FROM workspaces w JOIN members m ON m.workspace_id=w.id
      WHERE m.user_id=? ORDER BY w.name`,
          )
          .all(user.id)
      : [];
    res.json({
      client: clientsStore.getClient(row.client).client_name || row.client,
      destination: new URL(row.redirect).origin,
      scopes: row.scopes.split(' '),
      user: user?.email,
      workspaces,
    });
  });
  app.post('/mcp/consent/:id', (req, res) => {
    if (req.headers.origin !== issuer.origin) fail(403, '승인 페이지의 출처를 확인해 주세요.');
    const { row, user } = browserRequest(req);
    if (!user) fail(401, '로그인이 필요합니다.');
    const { decision, workspaceId, scopes } = req.body || {};
    const redirect = new URL(row.redirect);
    transaction(db, () => {
      if (decision === 'approve') {
        const selected = checkScopes(scopes, row.scopes.split(' '));
        if (typeof workspaceId !== 'string' || !member.get(workspaceId, user.id))
          fail(403, '참여 중인 워크스페이스를 선택해 주세요.');
        grantMember(workspaceId, user.id, selected);
        const code = opaque();
        db.prepare('INSERT INTO mcp_codes VALUES(?,?,?,?,?,?,?,?,?)').run(
          digest(code),
          row.client,
          workspaceId,
          user.id,
          row.redirect,
          row.resource,
          selected.join(' '),
          row.challenge,
          now() + 180,
        );
        redirect.searchParams.set('code', code);
      } else if (decision === 'deny') redirect.searchParams.set('error', 'access_denied');
      else fail(400, '승인 여부를 선택해 주세요.');
      db.prepare('DELETE FROM mcp_requests WHERE hash=?').run(row.hash);
    });
    if (row.state != null) redirect.searchParams.set('state', row.state);
    redirect.searchParams.set('iss', issuer.href);
    res.clearCookie('mcp_browser', { path: basePath + '/mcp/consent/' + req.params.id });
    res.json({ redirect: redirect.href });
  });
  app.get('/mcp/connections', (req, res) => {
    const { user } = session(req);
    if (!user) fail(401, '로그인이 필요합니다.');
    const rows = db
      .prepare(
        `SELECT g.id,g.client,g.scopes,w.name AS workspace FROM mcp_grants g JOIN workspaces w
      ON w.id=g.workspace WHERE g.user=? AND EXISTS(SELECT 1 FROM mcp_tokens t WHERE t.grant_id=g.id AND t.expires>? AND t.used=0)`,
      )
      .all(user.id, now());
    res.json(
      rows.map((row) => ({
        ...row,
        client: clientsStore.getClient(row.client).client_name || row.client,
      })),
    );
  });
  app.delete('/mcp/connections/:id', (req, res) => {
    const { user } = session(req);
    if (!user) fail(401, '로그인이 필요합니다.');
    if (req.headers.origin !== issuer.origin) fail(403, '요청 출처를 확인해 주세요.');
    transaction(db, () => {
      if (!db.prepare('SELECT 1 FROM mcp_grants WHERE id=? AND user=?').get(req.params.id, user.id))
        fail(404, '연결을 찾을 수 없습니다.');
      removeGrant(req.params.id);
    });
    res.json({ ok: true });
  });
  app.use('/mcp', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && !allowedOrigins.has(origin)) return res.sendStatus(403);
    res.vary('Origin');
    if (origin)
      res.set({
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Expose-Headers': 'WWW-Authenticate, MCP-Protocol-Version',
        'Access-Control-Allow-Headers':
          'Authorization, Content-Type, Accept, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
      });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.all(
    '/mcp',
    requireBearerAuth({
      verifier: provider,
      expectedResource: resource,
      resourceMetadataUrl: origin + resourceMetadata + resource.pathname,
    }),
    async (req, res) => {
      if (req.method !== 'POST') return res.set('Allow', 'POST').sendStatus(405);
      const server = marketingMcp((path, method = 'GET', body) => {
        const auth = provider.verifyAccessToken(req.auth.token);
        if (!auth.scopes.includes(method === 'GET' ? read : write))
          fail(403, '이 도구에 필요한 접근 권한을 승인해 주세요.');
        return dispatch(auth.extra, path, method, body);
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      res.once('close', () => {
        void server.close().catch(() => {});
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    },
  );
  app.use((err, _req, res, next) => {
    if (res.headersSent) return next(err);
    const status =
      err.status || (err instanceof InvalidScopeError || err instanceof InvalidGrantError ? 400 : 500);
    res.status(status).json({ error: status >= 500 ? 'MCP 요청을 처리하지 못했습니다.' : err.message });
  });
  return app;
}

export function createMcpHttp(base, dispatch) {
  init(base.db);
  let app;
  return (req, res, pathname, admin) => {
    if (
      !routes.has(pathname) && !isMcpDiscovery(pathname, base.basePath || '') &&
      !pathname.startsWith('/mcp/consent/') &&
      !pathname.startsWith('/mcp/connections/')
    )
      return false;
    app ||= buildApp(base, dispatch);
    if (base.basePath) req.url = pathname + new URL(req.url, base.origin).search;
    req.marketingAdmin = admin;
    app(req, res);
    return true;
  };
}
