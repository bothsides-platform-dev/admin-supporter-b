import { load } from 'cheerio';
import { fail, stringField } from './common.js';

const restrictions = {
  web: '',
  youtube: 'site:youtube.com',
  reddit: 'site:reddit.com',
  x: 'site:x.com',
};
const intervals = new Set(['pw', 'pm', 'py']);
const text = (value) => (typeof value === 'string' ? load(value, null, false).text().trim() : '');
function postUrl(raw, source) {
  const u = URL.parse(raw);
  if (!u || u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const h = u.hostname.replace(/^www\./, '');
  if (
    source === 'youtube' &&
    !(
      h === 'youtube.com' &&
      ((u.pathname === '/watch' && /^[\w-]{11}$/.test(u.searchParams.get('v'))) ||
        /^\/shorts\/[\w-]{11}\/?$/.test(u.pathname))
    )
  )
    return null;
  if (
    source === 'reddit' &&
    !(h === 'reddit.com' && /^\/r\/[\w]+\/comments\/[a-z0-9]+\b/i.test(u.pathname))
  )
    return null;
  if (
    source === 'x' &&
    !(['x.com', 'twitter.com'].includes(h) && /^\/\w+\/status\/\d+\/?$/.test(u.pathname))
  )
    return null;
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|ref$|si$)/i.test(k)) u.searchParams.delete(k);
  return u.href;
}
export async function handleIdeaSearch(ctx) {
  if (!['/api/idea-search', '/api/idea-search/keywords'].includes(ctx.pathname)) return false;
  const key = ctx.env.IDEA_SEARCH_BRAVE_KEY;
  if (ctx.method === 'GET' && ctx.pathname === '/api/idea-search') {
    ctx.send(200, { ready: Boolean(key), ai: Boolean(ctx.env.AI_MODEL && ctx.env.AI_API_KEY) });
    return true;
  }
  if (ctx.method !== 'POST') fail(405, 'POST 요청이 필요합니다.');
  const query = stringField(ctx.body.query ?? '', '검색어', 160, ctx.pathname === '/api/idea-search');
  const source = ctx.body.source ?? 'web';
  if (!Object.hasOwn(restrictions, source)) fail(400, '검색할 채널을 선택하세요.');
  if (ctx.pathname.endsWith('/keywords')) {
    const suggestion = await ctx.generate(
      '선택한 브랜드·페르소나의 독자가 ' +
        source +
        '에서 검색할 콘텐츠 소재 검색어 5개를 제안하세요. 각 항목은 실제 검색창에 넣을 한 구절이고 80자 이내입니다. JSON 문자열 배열만 반환하세요. 주제 참고: ' +
        query,
    );
    let parsed;
    try {
      parsed = JSON.parse(suggestion.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
    } catch {}
    const keywords = Array.isArray(parsed)
      ? [
          ...new Set(
            parsed
              .filter((v) => typeof v === 'string')
              .map((v) => v.trim())
              .filter((v) => v && v.length <= 80),
          ),
        ].slice(0, 5)
      : [];
    if (!keywords.length) fail(502, 'AI가 검색어 목록을 반환하지 않았습니다. 다시 시도하세요.');
    ctx.send(200, { keywords });
    return true;
  }
  if (!key) fail(503, '웹 소재 검색 키를 설정하세요.');
  const since = ctx.body.since ?? 'pm';
  if (!intervals.has(since)) fail(400, '검색 기간을 선택하세요.');
  const url = new URL('https://api.search.brave.com/res/v1/web/search');
  url.search = new URLSearchParams({
    q: [restrictions[source], query].filter(Boolean).join(' '),
    count: '20',
    freshness: since,
    text_decorations: 'false',
    safesearch: 'moderate',
  });
  let response;
  try {
    response = await ctx.request(url, {
      headers: { 'X-Subscription-Token': key, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    fail(502, '검색 제공자에 연결할 수 없습니다.');
  }
  if (!response.ok) {
    await response.body?.cancel();
    fail(
      response.status === 429 ? 429 : 502,
      '검색 제공자가 결과를 반환하지 않았습니다 (HTTP ' + response.status + ').',
    );
  }
  const payload = await response.json();
  const unique = new Map();
  for (const entry of payload.web?.results || []) {
    const href = postUrl(entry.url, source),
      title = text(entry.title).slice(0, 200);
    if (href && title && !unique.has(href))
      unique.set(href, {
        url: href,
        title,
        excerpt: text(entry.description).slice(0, 1500),
        age: typeof entry.age === 'string' ? entry.age.slice(0, 80) : '',
      });
  }
  ctx.send(200, { items: [...unique.values()].slice(0, 20) });
  return true;
}
