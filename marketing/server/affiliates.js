import { randomUUID } from 'node:crypto';
import { publicBase, digest, fail, opaque, stringField, transaction } from './common.js';
import { seal, unseal } from './social.js';
import { bindReferral, commissionState, referralDays } from './affiliate-ledger.js';

const validCode = /^[A-Za-z0-9]{4,20}$/;
const lifetime = 86400000 * referralDays;
const terms = '2026-11-01';
function sourceOf(referrer) {
  try {
    const u = new URL(referrer);
    return ['http:', 'https:'].includes(u.protocol) ? u.hostname.slice(0, 253) : '직접 방문';
  } catch {
    return '직접 방문';
  }
}
export function affiliateVisit(ctx) {
  const { db, req, res, url, origin } = ctx;
  if (!['GET', 'HEAD'].includes(req.method)) fail(405, 'GET 요청이 필요합니다.');
  const code = url.pathname.slice('/r/affiliate/'.length);
  const p =
    validCode.test(code) &&
    db.prepare('SELECT id FROM affiliate_partners WHERE code=? AND user IS NOT NULL').get(code);
  if (!p) fail(404, '추천 링크를 찾을 수 없습니다.');
  const channel = url.searchParams.get('channel');
  if (
    channel &&
    !db.prepare('SELECT 1 FROM affiliate_channels WHERE id=? AND partner=?').get(channel, p.id)
  )
    fail(404, '제휴 채널을 찾을 수 없습니다.');
  if (req.method === 'GET') {
    const token = opaque();
    db.prepare('INSERT INTO affiliate_visits VALUES(?,?,?,?,?)').run(
      digest(token),
      p.id,
      channel || null,
      sourceOf(req.headers.referer),
      Date.now(),
    );
    res.setHeader(
      'Set-Cookie',
      'referral=' +
        token +
        '; HttpOnly; Path=' + (ctx.basePath || '') + '/; SameSite=Lax; Max-Age=' +
        lifetime / 1000 +
        (origin.startsWith('https:') ? '; Secure' : ''),
    );
  }
  res
    .writeHead(302, {
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      Location: (ctx.basePath || '') + (url.searchParams.get('plan') === 'rank' ? '/?plan=rank#billing' : '/#billing'),
    })
    .end();
}
export function recordReferralSignup(ctx, workspaceId, now = Date.now()) {
  const token = ctx.req.headers.cookie?.match(/(?:^|;\s*)referral=([\w-]{43})(?:;|$)/)?.[1];
  if (!token) return;
  const { db } = ctx;
  const visit = db
    .prepare(
      `SELECT v.* FROM affiliate_visits v JOIN affiliate_partners p ON p.id=v.partner
    WHERE v.token=? AND v.at>? AND v.at<=? AND p.user IS NOT NULL`,
    )
    .get(digest(token), now - lifetime, now);
  const org = db.prepare('SELECT org FROM workspace_org WHERE workspace_id=?').get(workspaceId)?.org;
  if (visit && org) bindReferral(db, org, visit.partner, 'signup', visit.channel, visit.source, now);
}
function metrics(ctx, p) {
  const { db } = ctx;
  const totals = db
    .prepare(
      `SELECT count(*) referred,count(CASE WHEN c.method='signup' THEN 1 END) signups,
    count(CASE WHEN c.trial>0 THEN 1 END) trials,count(CASE WHEN b.subscription IS NOT NULL AND b.end>? THEN 1 END) active,
    count(CASE WHEN c.trial>0 AND b.trial_end>? AND b.subscription IS NULL THEN 1 END) trialing,
    count(CASE WHEN c.trial>0 AND b.trial_end<=? AND COALESCE(b.paid_plan,'')='' THEN 1 END) trialEnded,
    count(CASE WHEN b.subscription IS NULL AND (COALESCE(b.paid_plan,'')<>'' OR c.ended>0) THEN 1 END) churned
    FROM affiliate_customers c LEFT JOIN billing_org b ON b.org=c.org WHERE c.partner=?`,
    )
    .get(Date.now(), Date.now(), Date.now(), p.id);
  const visits = db
    .prepare('SELECT count(*) count FROM affiliate_visits WHERE partner=?')
    .get(p.id).count;
  const sources = db
    .prepare(
      `SELECT COALESCE(ch.label,'기본 링크') channel, v.source,count(*) visits FROM affiliate_visits v
    LEFT JOIN affiliate_channels ch ON ch.id=v.channel WHERE v.partner=? GROUP BY v.channel,v.source ORDER BY visits DESC LIMIT 200`,
    )
    .all(p.id);
  const channels = db
    .prepare('SELECT id,label FROM affiliate_channels WHERE partner=? ORDER BY rowid')
    .all(p.id);
  const { lines, ...ledger } = commissionState(db, p.id);
  const page = Number(ctx.url.searchParams.get('page') || 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000000)
    fail(400, '올바른 내역 페이지를 선택하세요.');
  ledger.more = ledger.history.length > page * 50;
  ledger.page = page;
  ledger.history = ledger.history.slice((page - 1) * 50, page * 50);
  const payouts = db
    .prepare('SELECT period,amount,at FROM affiliate_payouts WHERE partner=? ORDER BY at DESC')
    .all(p.id);
  return {
    code: p.code,
    base: publicBase(ctx) + '/r/affiliate/' + p.code,
    visits,
    ...totals,
    paying: ledger.paying,
    sources,
    channels,
    ledger,
    payouts,
    recipient: p.payee ? unseal(p.payee, ctx.key) : null,
    contact: ctx.env.AFFILIATE_CONTACT_EMAIL || '',
  };
}
export function handleAffiliate(ctx) {
  const { pathname, db, user, session, method, body, send } = ctx;
  if (pathname !== '/api/affiliate' && !pathname.startsWith('/api/affiliate/')) return false;
  if (!user || !session) fail(403, '개인 계정으로 로그인하세요.');
  const eligible = !!db
    .prepare("SELECT 1 FROM members WHERE user_id=? AND role<>'client' LIMIT 1")
    .get(user.id);
  const p = db.prepare('SELECT * FROM affiliate_partners WHERE user=?').get(user.id);
  if (pathname === '/api/affiliate' && method === 'GET') {
    send(200, { eligible, terms, dashboard: eligible && p ? metrics(ctx, p) : null });
    return true;
  }
  if (!eligible) fail(403, '일반 워크스페이스 멤버로 참여할 수 있습니다.');
  if (method !== 'POST') fail(405, 'POST 요청이 필요합니다.');
  if (pathname === '/api/affiliate/join') {
    if (p) fail(409, '이미 제휴 프로그램에 참여했습니다.');
    if (
      typeof body.code !== 'string' ||
      !validCode.test(body.code) ||
      body.terms !== terms ||
      body.accepted !== true
    )
      fail(400, '영문·숫자 4~20자의 추천 코드와 약관 동의가 필요합니다.');
    transaction(db, () => {
      if (db.prepare('SELECT 1 FROM affiliate_partners WHERE code=? OR user=?').get(body.code, user.id))
        fail(409, '이미 사용한 추천 코드입니다.');
      db.prepare('INSERT INTO affiliate_partners(id,user,code,consent,joined) VALUES(?,?,?,?,?)').run(
        randomUUID(),
        user.id,
        body.code,
        terms,
        Date.now(),
      );
    });
  } else if (!p) fail(403, '제휴 프로그램에 먼저 참여하세요.');
  else if (pathname === '/api/affiliate/channels') {
    const label = stringField(body.label, '채널 이름', 80);
    transaction(db, () => {
      if (db.prepare('SELECT 1 FROM affiliate_channels WHERE partner=? AND label=?').get(p.id, label))
        fail(409, '이미 사용 중인 채널 이름입니다.');
      db.prepare('INSERT INTO affiliate_channels VALUES(?,?,?)').run(randomUUID(), p.id, label);
    });
  } else if (pathname === '/api/affiliate/recipient') {
    const name = stringField(body.name, '수취인 이름', 100),
      email = stringField(body.email, '정산 이메일', 254),
      country = stringField(body.country, '거주 국가', 80);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(400, '정산 이메일을 확인하세요.');
    db.prepare('UPDATE affiliate_partners SET payee=? WHERE id=?').run(
      seal({ name, email, country }, ctx.key),
      p.id,
    );
  } else fail(404, '제휴 메뉴를 찾을 수 없습니다.');
  send(200, { ok: true });
  return true;
}
