import QRCode from 'qrcode';
import { fail, stringField } from './common.js';

export async function reviewLinkRoute(ctx) {
  const { pathname, method, send, body } = ctx;
  if (!pathname.startsWith('/api/tools/reviews/')) return false;
  if (method !== 'POST') fail(405, 'POST 요청이 필요합니다.');
  if (pathname === '/api/tools/reviews/search') {
    const query = stringField(body.query, '매장명 또는 주소', 200);
    if (!ctx.env.GOOGLE_PLACES_API_KEY)
      fail(
        503,
        '매장 검색에는 GOOGLE_PLACES_API_KEY 설정이 필요합니다. 매장 ID 또는 Google 리뷰 링크를 직접 입력할 수 있습니다.',
      );
    const r = await ctx.request('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST',
      signal: AbortSignal.timeout(15000),
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': ctx.env.GOOGLE_PLACES_API_KEY,
        'X-Goog-FieldMask':
          'places.id,places.displayName,places.formattedAddress,places.googleMapsLinks.writeAReviewUri',
      },
      body: JSON.stringify({ textQuery: query, languageCode: 'ko', pageSize: 10 }),
    });
    if (!r.ok) fail(502, 'Google 매장 검색을 완료할 수 없습니다 (HTTP ' + r.status + ').');
    send(
      200,
      ((await r.json()).places || []).map((p) => ({
        id: p.id,
        name: p.displayName?.text,
        address: p.formattedAddress,
        url: p.googleMapsLinks?.writeAReviewUri,
      })),
    );
  } else if (pathname === '/api/tools/reviews/qr') {
    const value = stringField(body.value, 'Google 리뷰 링크 또는 매장 ID', 1500);
    let url;
    if (/^[a-zA-Z0-9_-]{10,255}$/.test(value))
      url = 'https://search.google.com/local/writereview?placeid=' + encodeURIComponent(value);
    else {
      const p = URL.parse(value);
      if (
        p?.protocol !== 'https:' ||
        ![
          'www.google.com',
          'maps.google.com',
          'search.google.com',
          'g.page',
          'maps.app.goo.gl',
        ].includes(p.hostname) ||
        p.username ||
        p.password ||
        p.port
      )
        fail(400, 'Google에서 복사한 리뷰 작성 링크를 입력해 주세요.');
      url = p.href;
    }
    send(200, {
      url,
      png: await QRCode.toDataURL(url, { width: 1024, margin: 4, errorCorrectionLevel: 'M' }),
    });
  } else return false;
  return true;
}
