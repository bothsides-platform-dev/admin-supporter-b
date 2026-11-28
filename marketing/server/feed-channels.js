import { load } from 'cheerio';
import { fail, stringField } from './common.js';
import { publicUrl } from './public-download.js';

export function subscriptionUrl(input) {
  const raw = stringField(input.url, '구독할 주소 또는 계정', 2048);
  if (!input.kind || input.kind === 'rss') return publicUrl(raw).href;
  const url = URL.parse(raw);
  if (url && (url.protocol !== 'https:' || url.username || url.password || url.port))
    fail(400, '공개 HTTPS 주소 또는 계정명을 입력하세요.');
  const host = url?.hostname.replace(/^www\./, '');
  const path = (url ? url.pathname : raw).replace(/^\/|\/$/g, '');
  if (input.kind === 'github' && (!url || host === 'github.com')) {
    if (
      /^[a-z\d](?:[a-z\d-]{0,38})\/[a-z\d_.-]{1,100}$/i.test(path) &&
      !['.', '..'].includes(path.split('/')[1])
    )
      return 'https://github.com/' + path + '/releases.atom';
  }
  if (input.kind === 'youtube' && (!url || host === 'youtube.com')) {
    const id = path.replace(/^channel\//, '');
    if (/^UC[\w-]{22}$/.test(id)) return 'https://www.youtube.com/feeds/videos.xml?channel_id=' + id;
  }
  if (input.kind === 'telegram' && (!url || host === 't.me')) {
    const name = path.replace(/^s\//, '').replace(/^@/, '');
    if (/^[a-z]\w{3,31}$/i.test(name)) return 'https://t.me/s/' + name.toLowerCase();
  }
  if (input.kind === 'reddit' && (!url || host === 'reddit.com')) {
    const name = path.replace(/^r\//, '');
    if (/^[a-z0-9][a-z0-9_]{1,20}$/i.test(name))
      return 'https://www.reddit.com/r/' + name.toLowerCase() + '/';
  }
  fail(400, '선택한 플랫폼의 채널 ID, 저장소 또는 공개 계정명을 확인하세요.');
}
export function sourceKind(raw) {
  const u = URL.parse(raw);
  if (u?.hostname === 't.me' && /^\/s\/\w+\/?$/.test(u.pathname)) return 'telegram';
  if (u?.hostname === 'www.reddit.com' && /^\/r\/\w+\/$/.test(u.pathname)) return 'reddit';
  if (u?.hostname === 'github.com' && u.pathname.endsWith('/releases.atom')) return 'github';
  if (u?.hostname === 'www.youtube.com' && u.pathname === '/feeds/videos.xml') return 'youtube';
  return 'rss';
}
export function telegramItems(html, url) {
  const channel = new URL(url).pathname.split('/')[2].toLowerCase();
  const doc = load(html),
    items = [];
  for (const node of doc('.tgme_widget_message[data-post]')) {
    const el = doc(node),
      [author, id] = String(el.attr('data-post')).split('/');
    if (author?.toLowerCase() !== channel || !/^\d+$/.test(id)) continue;
    const text = el.find('.tgme_widget_message_text').first();
    text.find('br').replaceWith('\n');
    const excerpt = text.text().trim();
    if (excerpt)
      items.push({
        guid: channel + '/' + id,
        title: excerpt.split('\n')[0].slice(0, 180),
        contentSnippet: excerpt,
        link: 'https://t.me/' + channel + '/' + id,
        isoDate: el.find('time[datetime]').first().attr('datetime'),
      });
  }
  if (!items.length && !doc('.tgme_channel_info,.tgme_widget_message').length)
    fail(422, '공개 Telegram 채널을 볼 수 없습니다.');
  return items;
}
const redditTokens = new WeakMap();
export async function redditItems(ctx, url) {
  const { REDDIT_CLIENT_ID: id, REDDIT_CLIENT_SECRET: secret, REDDIT_USER_AGENT: agent } = ctx.env || {};
  if (!id || !secret || !agent) fail(503, '승인된 Reddit 앱과 User-Agent 설정이 필요합니다.');
  const base = { redirect: 'error', signal: AbortSignal.timeout(15000) };
  let cached = redditTokens.get(ctx.db);
  if (!cached || cached.until < Date.now()) {
    const response = await ctx.request('https://www.reddit.com/api/v1/access_token', {
      ...base,
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(id + ':' + secret).toString('base64'),
        'User-Agent': agent,
      },
      body: new URLSearchParams({ grant_type: 'client_credentials' }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      fail(502, 'Reddit 앱 인증을 확인하세요.');
    }
    const auth = await response.json();
    if (typeof auth.access_token !== 'string' || !auth.access_token)
      fail(502, 'Reddit 읽기 권한을 확인하세요.');
    cached = {
      token: auth.access_token,
      until: Date.now() + Math.max(0, Math.min(Number(auth.expires_in) || 0, 86400) - 60) * 1000,
    };
    redditTokens.set(ctx.db, cached);
  }
  const name = new URL(url).pathname.split('/')[2];
  const response = await ctx.request('https://oauth.reddit.com/r/' + name + '/new?limit=25&raw_json=1', {
    ...base,
    headers: { Authorization: 'Bearer ' + cached.token, 'User-Agent': agent },
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401) redditTokens.delete(ctx.db);
    fail(
      response.status === 429 ? 429 : 502,
      'Reddit 공개 커뮤니티를 읽지 못했습니다 (HTTP ' + response.status + ').',
    );
  }
  const json = await response.json();
  if (!Array.isArray(json.data?.children)) fail(502, 'Reddit 피드 응답을 확인하세요.');
  return json.data.children.flatMap(({ kind, data: p }) => {
    if (
      kind !== 't3' ||
      !p ||
      p.subreddit?.toLowerCase() !== name ||
      p.removed_by_category ||
      ['[deleted]', '[removed]'].includes(p.selftext) ||
      !p.title ||
      !/^\w+$/.test(p.id)
    )
      return [];
    return [
      {
        guid: p.id,
        link: 'https://www.reddit.com/r/' + name + '/comments/' + p.id + '/',
        title: p.title,
        contentSnippet: typeof p.selftext === 'string' ? p.selftext : '',
        isoDate: p.created_utc ? new Date(p.created_utc * 1000) : null,
      },
    ];
  });
}
