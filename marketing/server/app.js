import {editionRoute} from './creative-editions.js';
import { clientRankAccess } from './access.js';
import {handleCreativeReviews,clientCreativeView} from './creative-reviews.js';
import { createServer } from 'node:http';
import { affiliateVisit, handleAffiliate } from './affiliates.js';
import { initAffiliates } from './affiliate-ledger.js';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolve, join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initTeamAdmin, handleTeamAdmin } from './team-admin.js';
import {
  initNotifications,
  handleNotifications,
  notificationLink,
  runNotificationQueue,
} from './notifications.js';
import { initStock, handleStock } from './stock.js';
import { initRemoval, removalRoute, runRetiredMedia } from './account-removal.js';
import { initProfile, profileRoute } from './profile.js';
import { initAccess, identify, selectWorkspace, authRoute, teamRoute } from './access.js';
import {
  accessToken,
  maintainThreadsTokens,
  callback,
  initSocial,
  publicConnect,
  socialRoute,
  runDue,
  validateSchedule,
} from './social.js';
import { initReposts, handleReposts, runRepostQueue } from './reposts.js';
import { initFirstComments, handleFirstComments, runFirstComments } from './first-comments.js';
import { initPosts, handlePosts } from './posts.js';
import { initCarousels, handleCarousels } from './carousels.js';
import { initLibrary, libraryRoute, generate } from './library.js';
import { initFeeds, feedRoute, runFeedQueue } from './feeds.js';
import { handleIdeaSearch } from './idea-search.js';
import { handleStyleTools } from './style-tools.js';
import { countExternalRequest, initBillingUsage } from './billing-usage.js';
import {
  billingWebhook,
  enforceBillingAccess,
  handleBilling,
  initBilling,
  meterBillingRoute,
} from './billing.js';
import { initVideos, handleVideos, runVideoQueue } from './videos.js';
import { handleVideoPlans } from './video-plans.js';
import { runMobileQueue } from './rank-mobile.js';
import { initRanks, handleRanks, runRankQueue } from './ranks.js';
import { handleApprovals } from './approvals.js';
import { reconcileVideoDelivery } from './video-social.js';
import { initBulk, handleBulk } from './bulk.js';
import { initInbox, handleInbox, runInboxQueue } from './inbox.js';
import { initEngagement } from './engagement-store.js';
import { metaWebhook, receiveInboxComments, visitEngagementLink } from './engagement-events.js';
import { runEngagementQueue } from './engagement-delivery.js';
import { handleEngagement } from './engagement.js';
import { initImports, handleImports, importCallback } from './imports.js';
import { servePublishMedia } from './publish-media.js';
import { sourceRoute } from './sources.js';
import { initPersonas, handlePersonas } from './personas.js';
import { reviewLinkRoute } from './review-links.js';
import { initAnalytics, handleAnalytics, runAnalyticsQueue } from './analytics.js';
import { initCompetitors, handleCompetitors, runCompetitorQueue } from './competitors.js';
import { createMcpHttp, isMcpDiscovery } from './mcp-http.js';
import { adminDocument, adminIdentity, adminPath, adminShell } from './support-b-admin.js';
import { fail, publicBase } from './common.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
// A 10 GiB long-form source can exceed Node's default five-minute request limit.
export const uploadRequestTimeout = 2 * 60 * 60 * 1000;
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.ico': 'image/x-icon',
};

async function parseBody(req) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return {};
  if (!Number(req.headers['content-length']) && !req.headers['transfer-encoding']) return {};
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    fail(415, 'JSON 본문이 필요합니다.');
  let bytes = 0;
  const chunks = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 8 * 1024 ** 2) fail(413, '요청이 8MiB를 초과합니다.');
    chunks.push(chunk);
  }
  if (!bytes) return {};
  try {
    const object = JSON.parse(Buffer.concat(chunks).toString());
    if (object && typeof object === 'object' && !Array.isArray(object)) return object;
  } catch {}
  fail(400, 'JSON 객체를 입력해 주세요.');
}

function loadKey(dir) {
  const path = join(dir, 'credential.key');
  try {
    writeFileSync(path, randomBytes(32), { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  const key = readFileSync(path);
  if (key.length !== 32) throw new Error('저장된 credential.key의 길이를 확인해 주세요.');
  return key;
}

export function createApp(options = {}) {
  const env = options.env || process.env;
  const { verifyAdmin, shell } = options;
  const basePath = verifyAdmin ? adminPath : '';
  const dataDir = resolve(options.dataDir || env.DATA_DIR || 'data');
  mkdirSync(join(dataDir, 'media'), { recursive: true, mode: 0o700 });
  const db = options.db || new DatabaseSync(join(dataDir, 'workspace.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
  initAccess(db);
  initProfile(db);
  initRemoval(db);
  initPosts(db);
  initCarousels(db);
  initSocial(db);
  initReposts(db);
  initFirstComments(db);
  initLibrary(db);
  initStock(db);
  initPersonas(db);
  initAnalytics(db);
  initCompetitors(db);
  initBulk(db);
  initInbox(db);
  initEngagement(db);
  initImports(db);
  initFeeds(db);
  initVideos(db);
  initRanks(db);
  initTeamAdmin(db);
  initBilling(db, env);
  initAffiliates(db);
  initBillingUsage(db);
  initNotifications(db, env);
  const key = loadKey(dataDir);
  let origin = new URL(options.origin || env.APP_ORIGIN || 'http://localhost:' + (env.PORT || 4317))
    .origin;
  const request = options.request || fetch;
  const base = {
    db,
    dataDir,
    env,
    origin,
    basePath,
    request,
    key,
    stockDownload: options.stockDownload,
    onInboxComments: receiveInboxComments,
  };
  base.accountToken = (account, purpose) => accessToken(base, account, purpose);
  const authAttempts = new Map();
  function checkAttempts(ip) {
    const now = Date.now();
    for (const [addr, entry] of authAttempts) if (entry.until <= now) authAttempts.delete(addr);
    const bucket = authAttempts.get(ip) || { count: 0, until: now + 60000 };
    if (++bucket.count > 40) fail(429, '잠시 후 다시 시도해 주세요.');
    authAttempts.set(ip, bucket);
  }

  const routes = [
    handleBilling,
    handleTeamAdmin,
    teamRoute,
    socialRoute,
    handleApprovals,
    handleCreativeReviews,
    editionRoute,
    handlePosts,
    handleReposts,
    handleFirstComments,
    handleCarousels,
    libraryRoute,
    handleIdeaSearch,
    handleStock,
    handlePersonas,
    sourceRoute,
    feedRoute,
    handleVideoPlans,
    handleVideos,
    handleRanks,
    handleAnalytics,
    handleCompetitors,
    handleBulk,
    handleInbox,
    handleEngagement,
    handleImports,
  ];
  async function workspaceRequest(ctx) {
    const { method, pathname } = ctx;
    if (handleAffiliate(ctx)) return;
    if (handleNotifications(ctx)) return;
    if(ctx.pathname.startsWith('/api/creative-editions/'))clientCreativeView(ctx,ctx.pathname.startsWith('/api/creative-editions/carousel/')?'carousel':'video');
    if(/^\/api\/carousels(?:\/|$)/.test(pathname))clientCreativeView(ctx,'carousel');
    if(/^\/api\/videos(?:\/|$)/.test(pathname))clientCreativeView(ctx,'video');
    const creativeRead = method==='POST' && /^\/api\/creative-reviews\/(?:video|carousel)\/[\w-]+\/(?:status|check)$/.test(pathname);
    const decision = method === 'POST' && /^\/api\/approvals\/[^/]+\/decision$/.test(pathname);
    const connect =
      method === 'POST' &&
      /^\/api\/accounts\/(threads|linkedin|x|facebook|instagram|youtube|tiktok)\/connect$/.test(
        pathname,
      );
    const clientRanks=ctx.role==='client' && /^\/api\/ranks(?:\/|$)/.test(pathname);
    if (clientRanks) {
      const access=clientRankAccess(db,ctx.workspaceId,ctx.user.id);
      if (access==='none' || (access==='view' && !['GET','HEAD'].includes(method))) fail(403,'네이버 순위 접근 권한이 필요합니다.');
    }
    const videoExport = method === 'POST' && /^\/api\/videos\/exports\/[\w-]+$/.test(pathname);
    if (
      ctx.role === 'client' &&
      !['GET', 'HEAD'].includes(method) &&
      !decision &&
      !clientRanks &&
      !connect &&
      !creativeRead && !videoExport
    )
      fail(403, '이 작업에는 멤버 권한이 필요합니다.');
    if(ctx.pathname.startsWith('/api/creative-editions/'))enforceBillingAccess({...ctx,pathname:ctx.pathname.startsWith('/api/creative-editions/carousel/')?'/api/carousels':'/api/videos'});
    enforceBillingAccess(ctx);
    countExternalRequest(ctx);
    ctx.generate = (prompt, draftRules) => generate(ctx, prompt, draftRules);
    ctx.validateSchedule = (input) => validateSchedule(db, input, publicBase(base), env);
    return meterBillingRoute(ctx, async (meteredCtx) => {
      for (const route of routes) if (await route(meteredCtx)) return;
      fail(404, '요청한 기능을 찾을 수 없습니다.');
    });
  }
  const mcp = createMcpHttp(base, async (identity, path, method, body) => {
    const url = new URL(path, base.origin);
    const accessible = {
      GET: /^\/api\/(accounts|posts|analytics|deliveries)$/,
      POST: /^\/api\/(posts|carousels(?:\/generate)?)$/,
      PATCH: /^\/api\/posts\/[\w-]+$/,
    };
    if (url.origin !== base.origin || !accessible[method]?.test(url.pathname))
      fail(403, '이 도구로 접근할 수 없는 기능입니다.');
    let result;
    await workspaceRequest({
      ...base,
      ...identity,
      mcp: true,
      url,
      pathname: url.pathname,
      method,
      body: body || {},
      send(status, data) {
        if (status >= 400) fail(status, data?.error || '워크스페이스 요청이 실패했습니다.');
        result = data;
      },
    });
    return result;
  });

  async function handleRequest(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; media-src 'self' https: blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(data));
    };
    try {
      const url = new URL(req.url, origin);
      if (basePath && !isMcpDiscovery(url.pathname, basePath)) {
        if (url.pathname === basePath)
          return res.writeHead(308, { Location: basePath + '/' + url.search }).end();
        if (!url.pathname.startsWith(basePath + '/')) fail(404, '페이지를 찾을 수 없습니다.');
        url.pathname = url.pathname.slice(basePath.length);
      }
      const pathname = url.pathname,
        method = req.method;
      const api = pathname.startsWith('/api/') || pathname.startsWith('/oauth/');
      if (api && !['HEAD', 'GET'].includes(method) &&
          ((req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site'))
        fail(403, '요청 출처를 확인해 주세요.');
      let admin;
      if (verifyAdmin) {
        if (/^\/api\/(?:register|login|logout|profile\/(?:password|removal))(?:\/|$)/.test(pathname) ||
            pathname === '/oauth/login/google')
          fail(403, '계정과 로그인은 서포트비 관리자 콘솔에서 관리합니다.');
        const document = pathname === '/' || pathname === '/index.html' ||
          /^\/mcp\/consent\/[\w-]+$/.test(pathname) || pathname.startsWith('/oauth/');
        const usesAdmin = document || pathname.startsWith('/mcp/consent/') ||
          /^\/mcp\/connections(?:\/|$)/.test(pathname) ||
          (pathname.startsWith('/api/') && !req.headers.authorization);
        if (usesAdmin) {
          try {
            admin = await adminIdentity(base, verifyAdmin, req);
          } catch (error) {
            if (error.signIn && document && method === 'GET') {
              const query = new URLSearchParams({ callbackUrl: basePath + pathname + url.search });
              return res.writeHead(302, { Location: error.signIn + '?' + query }).end();
            }
            throw error;
          }
        }
      }
      if (pathname.startsWith('/r/affiliate/')) return affiliateVisit({ ...base, req, res, url });
      if (mcp(req, res, pathname, admin)) return;
      if (pathname === '/webhooks/stripe' && method === 'POST')
        return await billingWebhook({ ...base, req, res });
      if (pathname === '/notifications/action' && notificationLink({ ...base, req, res, url })) return;
      const resourceLink = /^\/r\/message\/([a-f0-9-]{36})$/.exec(pathname);
      if (resourceLink) return visitEngagementLink({ db, req, res }, resourceLink[1]);
      const webhook = /^\/webhooks\/meta\/(instagram|facebook)$/.exec(pathname);
      if (webhook) return await metaWebhook({ ...base, req, res, url }, webhook[1]);
      if (pathname.startsWith('/publish-media/'))
        return await servePublishMedia({ ...base, req, res, url, method });
      if (api) {
        if (
          pathname === '/api/login' ||
          pathname === '/api/register' ||
          pathname === '/api/login/google' ||
          pathname === '/api/profile/password' ||
          pathname.startsWith('/api/tools/')
        )
          checkAttempts(
            req.socket.remoteAddress + ':' + (pathname.startsWith('/api/tools/') ? 'tools' : 'auth'),
          );
        const ctx = { ...base, req, res, send, url, method, pathname, body: {} };
        Object.assign(ctx, admin || identify(ctx));
        if (admin && shell && pathname === '/api/admin-shell' && method === 'GET')
          return send(200, await adminShell(shell.load, req));
        if (
          /^\/oauth\/(threads|linkedin|x|facebook|instagram|youtube|tiktok)\/callback$/.test(pathname) &&
          method === 'GET'
        )
          return await callback(ctx, pathname.split('/')[2]);
        const importAuth = /^\/oauth\/import\/(drive|canva|figma)\/callback$/.exec(pathname);
        if (importAuth && method === 'GET') return await importCallback(ctx, importAuth[1]);
        const rawUpload = pathname === '/api/media' && method === 'POST';
        if (!rawUpload) ctx.body = await parseBody(req);
        if (
          publicConnect(ctx) ||
          (await reviewLinkRoute(ctx)) ||
          (await handleStyleTools(ctx)) ||
          (await profileRoute(ctx)) ||
          (await removalRoute(ctx)) ||
          (await authRoute(ctx))
        )
          return;
        selectWorkspace(ctx);
        return await workspaceRequest(ctx);
      }
      if (!['HEAD', 'GET'].includes(method)) fail(405, '요청 방식을 확인해 주세요.');
      if (shell && pathname === '/admin-tokens.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
        return res.end(method === 'HEAD' ? undefined : shell.tokens);
      }
      if (shell && pathname === '/admin-font.woff2') {
        res.writeHead(200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'public, max-age=86400' });
        return res.end(method === 'HEAD' ? undefined : await readFile(shell.font));
      }
      const name = pathname === '/' ? 'index.html' : pathname.slice(1);
      const filename = resolve(publicDir, name);
      if (
        dirname(filename) !== resolve(publicDir) ||
        !Object.hasOwn(types, extname(filename)) ||
        !existsSync(filename)
      )
        fail(404, '페이지를 찾을 수 없습니다.');
      res.writeHead(200, { 'Content-Type': types[extname(filename)] });
      if (method === 'HEAD') return res.end();
      res.end(shell && name === 'index.html' ? adminDocument(await readFile(filename, 'utf8')) : await readFile(filename));
    } catch (err) {
      if (res.headersSent || res.destroyed) return;
      const capacity = /^billing_capacity:(seats|accounts|spaces|keywords|storage|sources)$/.exec(
        err.message,
      );
      if (capacity) {
        const names = {
          seats: '좌석',
          accounts: '소셜 계정',
          spaces: '워크스페이스',
          keywords: '순위 키워드',
          storage: '미디어 저장 용량',
          sources: '콘텐츠 구독 소스',
        };
        return send(409, { error: '조직 요금제의 ' + names[capacity[1]] + ' 한도에 도달했습니다.' });
      }
      if (err.message === 'billing_subscription_active')
        return send(409, {
          error: '결제 중인 주문이나 구독이 있습니다. 결제 상태와 해지 적용일을 확인한 뒤 탈퇴하세요.',
        });
      if (err.message === 'billing_plan_required')
        return send(402, { error: '이 작업에는 활성 요금제나 체험이 필요합니다.' });
      if (!err.status) console.error('Request failed:', err.code || err.name);
      send(err.status || 500, { error: err.status ? err.message : '요청을 완료할 수 없습니다.' });
    }
  }
  const server = options.httpServer || createServer({ requestTimeout: uploadRequestTimeout }, handleRequest);
  server.once('listening', () => {
    const bound = new URL(origin);
    if (bound.port === '0') {
      bound.port = String(server.address().port);
      base.origin = origin = bound.origin;
    }
  });
  return {
    server,
    handleRequest,
    db,
    maintainTokens: () => maintainThreadsTokens(base),
    reconcileVideo: () => reconcileVideoDelivery(base, base.accountToken),
    runDue: () => runDue(base),
    runRepostQueue: () => runRepostQueue(base),
    runFirstComments: () => runFirstComments(base),
    runVideoQueue: () => runVideoQueue(base),
    runFeedQueue: () => runFeedQueue(base),
    runInboxQueue: () => runInboxQueue(base),
    runNotificationQueue: () => runNotificationQueue(base),
    runRetiredMedia: () => runRetiredMedia(base),
    runEngagementQueue: () => runEngagementQueue(base),
    runAnalyticsQueue: () => runAnalyticsQueue(base),
    runCompetitorQueue: () => runCompetitorQueue(base),
    runRankQueue: () => runRankQueue(base),
    runRankMobile: () => runMobileQueue(base),
    close: () => db.close(),
  };
}
