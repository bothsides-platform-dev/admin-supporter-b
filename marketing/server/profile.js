import { recordReferralSignup } from './affiliates.js';
import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto';
import { addWorkspace, setSession, hashPassword, verifyPassword } from './access.js';
import { digest, fail, opaque, stringField, transaction } from './common.js';

const callbackPath = '/oauth/login/google';
const timeout = 10 * 60 * 1000;

export function initProfile(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_profiles(user TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      joined INTEGER,google_sub TEXT UNIQUE,google_email TEXT);
    CREATE TRIGGER IF NOT EXISTS profile_created AFTER INSERT ON users BEGIN
      INSERT INTO account_profiles(user,joined) VALUES(NEW.id,CAST(unixepoch('subsec')*1000 AS INTEGER)); END;
    INSERT OR IGNORE INTO account_profiles(user) SELECT id FROM users;
    CREATE TABLE IF NOT EXISTS google_signins(state TEXT PRIMARY KEY,browser TEXT NOT NULL,verifier TEXT NOT NULL,
      nonce TEXT NOT NULL,session TEXT NOT NULL,user TEXT NOT NULL,action TEXT NOT NULL,return_to TEXT NOT NULL,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS account_reauth(session TEXT PRIMARY KEY REFERENCES sessions(hash) ON DELETE CASCADE,expires INTEGER NOT NULL);
  `);
}
const enabled = (env) => !!(env.GOOGLE_LOGIN_CLIENT_ID && env.GOOGLE_LOGIN_CLIENT_SECRET);
const cookieValue = (req, name) =>
  req.headers.cookie
    ?.split(';')
    .map((v) => v.trim())
    .find((v) => v.startsWith(name + '='))
    ?.slice(name.length + 1) || '';

async function verifiedClaims(ctx, token, nonce) {
  const bad = () => fail(401, 'Google 로그인 정보를 검증할 수 없습니다.');
  let header, claims, parts;
  try {
    parts = token.split('.');
    if (parts.length !== 3) bad();
    header = JSON.parse(Buffer.from(parts[0], 'base64url'));
    claims = JSON.parse(Buffer.from(parts[1], 'base64url'));
  } catch {
    bad();
  }
  const seconds = Date.now() / 1000;
  if (
    header?.alg !== 'RS256' ||
    !header.kid ||
    !claims ||
    !['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss) ||
    claims.aud !== ctx.env.GOOGLE_LOGIN_CLIENT_ID ||
    (claims.azp && claims.azp !== ctx.env.GOOGLE_LOGIN_CLIENT_ID) ||
    claims.nonce !== nonce ||
    !Number.isFinite(claims.iat) ||
    claims.iat > seconds + 60 ||
    !Number.isFinite(claims.exp) ||
    claims.exp <= seconds ||
    typeof claims.sub !== 'string' ||
    !claims.sub ||
    claims.sub.length > 255 ||
    claims.email_verified !== true ||
    typeof claims.email !== 'string' ||
    claims.email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claims.email)
  )
    bad();
  const res = await ctx.request('https://www.googleapis.com/oauth2/v3/certs', {
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) fail(502, 'Google 서명 확인 키를 가져오지 못했습니다.');
  const key = (await res.json()).keys?.find(
    (k) => k.kty === 'RSA' && k.kid === header.kid && (!k.alg || k.alg === 'RS256'),
  );
  if (
    !key ||
    !verify(
      'RSA-SHA256',
      Buffer.from(parts[0] + '.' + parts[1]),
      createPublicKey({ key, format: 'jwk' }),
      Buffer.from(parts[2], 'base64url'),
    )
  )
    bad();
  return claims;
}

async function start(ctx) {
  if (!enabled(ctx.env)) fail(503, 'Google 로그인 앱을 설정하세요.');
  const { db, body } = ctx;
  const action = body.action || 'login';
  if (!['login', 'link', 'reauth'].includes(action)) fail(400, '로그인 동작을 확인하세요.');
  if (action === 'login' && ctx.user) fail(409, '이미 로그인했습니다.');
  if (action !== 'login' && !ctx.user) fail(401, '로그인이 필요합니다.');
  if (action === 'link') {
    const account = db.prepare('SELECT password FROM users WHERE id=?').get(ctx.user.id);
    if (!(await verifyPassword(body.currentPassword, account.password)))
      fail(403, '현재 비밀번호를 확인하세요.');
  }
  const returnTo =
    action === 'login' &&
    (['#billing', '?plan=rank#billing'].includes(body.returnTo) ||
      /^#invite\/[a-zA-Z0-9_-]{1,128}$/.test(body.returnTo))
      ? body.returnTo
      : action === 'login'
        ? '#home'
        : '#profile';
  const state = opaque(),
    browser = opaque(),
    verifier = opaque(),
    nonce = opaque();
  db.prepare('DELETE FROM google_signins WHERE expires<=?').run(Date.now());
  db.prepare('INSERT INTO google_signins VALUES(?,?,?,?,?,?,?,?,?)').run(
    digest(state),
    digest(browser),
    verifier,
    nonce,
    ctx.session || '',
    ctx.user?.id || '',
    action,
    returnTo,
    Date.now() + timeout,
  );
  ctx.res.setHeader(
    'Set-Cookie',
    'oauth_login=' +
      browser +
      '; HttpOnly; Path=/oauth/login; SameSite=Lax; Max-Age=600' +
      (ctx.origin.startsWith('https:') ? '; Secure' : ''),
  );
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: ctx.env.GOOGLE_LOGIN_CLIENT_ID,
    redirect_uri: ctx.origin + callbackPath,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    nonce,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  ctx.send(200, { url: url.href });
}

async function callback(ctx) {
  const { db, url } = ctx;
  if (!enabled(ctx.env)) fail(503, 'Google 로그인 앱을 설정하세요.');
  const browser = cookieValue(ctx.req, 'oauth_login'),
    state = url.searchParams.get('state') || '';
  const flow = db
    .prepare('DELETE FROM google_signins WHERE state=? AND browser=? RETURNING *')
    .get(digest(state), digest(browser));
  if (!flow || flow.expires < Date.now() || flow.session !== (ctx.session || ''))
    fail(403, 'Google 로그인 요청이 만료되었습니다.');
  const code = url.searchParams.get('code');
  if (!code) {
    ctx.res.writeHead(303, { Location: '/' + flow.return_to }).end();
    return;
  }
  const token = await ctx.request('https://oauth2.googleapis.com/token', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({
      client_id: ctx.env.GOOGLE_LOGIN_CLIENT_ID,
      client_secret: ctx.env.GOOGLE_LOGIN_CLIENT_SECRET,
      code,
      code_verifier: flow.verifier,
      redirect_uri: ctx.origin + callbackPath,
      grant_type: 'authorization_code',
    }),
  });
  if (!token.ok) fail(401, 'Google 로그인 승인을 확인할 수 없습니다.');
  const claims = await verifiedClaims(ctx, (await token.json()).id_token, flow.nonce);
  const email = claims.email.toLowerCase();
  transaction(db, () => {
    if (
      flow.user &&
      !db
        .prepare('SELECT 1 FROM sessions WHERE hash=? AND user_id=? AND expires>?')
        .get(flow.session, flow.user, Date.now())
    )
      fail(401, '다시 로그인해 주세요.');
    const existing = db.prepare('SELECT user FROM account_profiles WHERE google_sub=?').get(claims.sub);
    let user = existing?.user;
    if (flow.action === 'link') {
      if (
        (user && user !== flow.user) ||
        db.prepare('SELECT google_sub FROM account_profiles WHERE user=?').get(flow.user)?.google_sub
      )
        fail(409, '이미 연결된 Google 계정입니다.');
      user = flow.user;
    } else if (flow.action === 'reauth') {
      if (user !== flow.user) fail(403, '연결한 Google 계정으로 다시 확인해 주세요.');
    } else if (!user) {
      if (db.prepare('SELECT id FROM users WHERE email=?').get(email))
        fail(409, '이 이메일로 먼저 로그인한 후 내 계정에서 Google을 연결하세요.');
      user = randomUUID();
      const name =
        typeof claims.name === 'string' && claims.name.trim()
          ? claims.name.trim().slice(0, 80)
          : email.split('@')[0];
      db.prepare("INSERT INTO users VALUES(?,?,?,'')").run(user, email, name);
      recordReferralSignup(ctx, addWorkspace(db, name + '의 워크스페이스', user));
    }
    db.prepare('UPDATE account_profiles SET google_sub=?,google_email=? WHERE user=?').run(
      claims.sub,
      email,
      user,
    );
    const session = flow.action === 'login' ? setSession(ctx, user) : flow.session;
    db.prepare('INSERT OR REPLACE INTO account_reauth VALUES(?,?)').run(session, Date.now() + timeout);
  });
  ctx.res.writeHead(303, { Location: '/' + flow.return_to }).end();
}

export async function profileRoute(ctx) {
  const { db, method, pathname, body, user } = ctx;
  if (pathname === callbackPath && method === 'GET') {
    await callback(ctx);
    return true;
  }
  if (pathname === '/api/login/google' && method === 'POST') {
    await start(ctx);
    return true;
  }
  if (!['/api/profile', '/api/profile/password'].includes(pathname)) return false;
  if (!user || !ctx.session) fail(401, '로그인이 필요합니다.');
  const profile = db
    .prepare(
      `SELECT u.id,u.email,u.name,u.password,p.joined,p.google_email FROM users u
    JOIN account_profiles p ON p.user=u.id WHERE u.id=?`,
    )
    .get(user.id);
  if (pathname === '/api/profile' && method === 'GET') {
    ctx.send(200, {
      name: profile.name,
      email: profile.email,
      joined: profile.joined,
      hasPassword: !!profile.password,
      googleEmail: profile.google_email,
      googleEnabled: enabled(ctx.env),
      recent: !!db
        .prepare('SELECT 1 FROM account_reauth WHERE session=? AND expires>?')
        .get(ctx.session, Date.now()),
    });
  } else if (pathname === '/api/profile' && method === 'PATCH') {
    const name = stringField(body.name, '이름', 80);
    db.prepare('UPDATE users SET name=? WHERE id=?').run(name, user.id);
    ctx.send(200, { name });
  } else if (method === 'POST' && pathname.endsWith('/password')) {
    if (profile.password && !(await verifyPassword(body.currentPassword, profile.password)))
      fail(403, '현재 비밀번호를 확인하세요.');
    const hash = await hashPassword(body.password);
    transaction(db, () => {
      if (
        !db
          .prepare('SELECT 1 FROM sessions WHERE hash=? AND user_id=? AND expires>?')
          .get(ctx.session, user.id, Date.now())
      )
        fail(401, '다시 로그인해 주세요.');
      if (
        !profile.password &&
        !db
          .prepare('SELECT 1 FROM account_reauth WHERE session=? AND expires>?')
          .get(ctx.session, Date.now())
      )
        fail(403, '먼저 Google 계정을 다시 확인하세요.');
      if (
        !db
          .prepare('UPDATE users SET password=? WHERE id=? AND password=?')
          .run(hash, user.id, profile.password).changes
      )
        fail(409, '로그인 정보가 변경되었습니다. 다시 로그인하세요.');
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(user.id);
      setSession(ctx, user.id);
    });
    ctx.send(200, { ok: true });
  } else fail(405, '요청 방식을 확인하세요.');
  return true;
}
