import { el, field, form, button, record } from './ui.js';
export function renderReviewLinks(root, ctx) {
  const matches = el('div', { className: 'records' }),
    output = el('div', { className: 'stack' });
  const source = el('input', { name: 'value', required: true, maxLength: 1500 });
  const qr = form(
    'QR 코드 만들기',
    [field('Google 리뷰 작성 링크 또는 Place ID', source)],
    async (data) => {
      const { url, png } = await ctx.api('/api/tools/reviews/qr', {
        method: 'POST',
        body: Object.fromEntries(data),
      });
      output.replaceChildren(
        el('img', { src: png, width: 220, height: 220, alt: 'Google 리뷰 작성 QR 코드' }),
        el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, '리뷰 링크 열기'),
        el(
          'a',
          { className: 'button', href: png, download: 'google-review-qr.png' },
          '인쇄용 QR 코드 내려받기',
        ),
      );
    },
  );
  const lookup = form(
    'Google Maps에서 검색',
    [field('매장명 또는 주소', el('input', { name: 'query', required: true, maxLength: 200 }))],
    async (data) => {
      const rows = await ctx.api('/api/tools/reviews/search', {
        method: 'POST',
        body: Object.fromEntries(data),
      });
      matches.replaceChildren(
        ...(rows.length
          ? rows.map((r) =>
              record(
                r.name,
                r.address,
                button('선택', () => {
                  source.value = r.url || r.id;
                  qr.requestSubmit();
                }),
              ),
            )
          : [el('p', {}, '검색된 매장이 없습니다.')]),
      );
    },
  );
  root.append(
    el(
      'div',
      { className: 'split' },
      el('div', { className: 'panel stack' }, lookup, matches),
      el('div', { className: 'panel stack' }, qr, output),
    ),
  );
}
