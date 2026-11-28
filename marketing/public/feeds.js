import { el, heading, panel, field, form, record, muted, button, actionButton, option } from './ui.js';
export async function renderFeeds(root, ctx) {
  const { feeds, items } = await ctx.api('/api/feeds');
  const kinds = {
    rss: ['RSS · Atom URL', 'https://'],
    github: ['GitHub 저장소', 'nodejs/node'],
    youtube: ['YouTube 채널 ID 또는 /channel/ 주소', 'UC로 시작하는 채널 ID'],
    telegram: ['Telegram 공개 채널', '@TelegramTips'],
    reddit: ['Reddit 공개 커뮤니티', 'r/marketing'],
  };
  const kind = el(
    'select',
    { name: 'kind' },
    ...Object.entries(kinds).map(([value, [label]]) => option(value, label)),
  );
  const address = el('input', { name: 'url', required: true, maxLength: 2048 });
  const label = el('span');
  const change = () => {
    [label.textContent, address.placeholder] = kinds[kind.value];
    address.type = kind.value === 'rss' ? 'url' : 'text';
  };
  kind.onchange = change;
  change();
  const add = form(
    '피드 구독',
    [
      field('플랫폼', kind),
      field('소스 이름', el('input', { name: 'name', maxLength: 200 })),
      el('label', { className: 'field' }, label, address),
    ],
    async (data) => {
      await ctx.api('/api/feeds', { method: 'POST', body: Object.fromEntries(data) });
      await ctx.reload();
    },
  );
  const opml = el('input', { type: 'file', accept: '.opml,.xml', required: true });
  const upload = form('구독 목록 가져오기', [field('OPML 파일', opml)], async () => {
    if (opml.files[0].size > 2 * 1024 ** 2) throw Error('2MiB 이하 파일을 선택해 주세요.');
    const doc = new DOMParser().parseFromString(await opml.files[0].text(), 'application/xml');
    if (doc.querySelector('parsererror')) throw Error('OPML 문서를 읽을 수 없습니다.');
    const list = [...doc.querySelectorAll('outline[xmlUrl]')].map((n) => ({
      url: n.getAttribute('xmlUrl'),
      name: n.getAttribute('title') || n.getAttribute('text') || '',
    }));
    const { added } = await ctx.api('/api/feeds', { method: 'POST', body: { feeds: list } });
    ctx.notify(added + '개를 구독했습니다.');
    await ctx.reload();
  });
  const output = el('div', { className: 'records' });
  const filter = el(
    'select',
    { 'aria-label': '소스 필터' },
    option('', '전체 소스'),
    ...feeds.map((f) => option(f.id, f.name)),
  );
  const platform = el(
    'select',
    { 'aria-label': '플랫폼 필터' },
    option('', '전체 플랫폼'),
    ...[
      ['rss', 'RSS · Atom'],
      ['youtube', 'YouTube'],
      ['github', 'GitHub'],
      ['reddit', 'Reddit'],
      ['telegram', 'Telegram'],
    ].map(([id, label]) => option(id, label)),
  );
  const sources = new Map(feeds.map((f) => [f.id, f.kind]));
  const useItem = (i) =>
    button('초안으로 사용', () =>
      ctx.openPost({
        title: i.title,
        text: [i.title, i.excerpt, i.link].filter(Boolean).join('\n\n'),
        targets: [],
        status: 'draft',
      }),
    );
  const layout = el(
    'select',
    { 'aria-label': '보기 방식' },
    option('list', '목록 보기'),
    option('table', '표 보기'),
    option('grid', '그리드 보기'),
  );
  function update() {
    const rows = items.filter(
      (i) =>
        (!filter.value || i.feed_id === filter.value) &&
        (!platform.value || sources.get(i.feed_id) === platform.value),
    );
    if (layout.value === 'table' && rows.length) {
      output.className = 'feed-table-scroll';
      output.replaceChildren(
        el(
          'table',
          { className: 'feed-table' },
          el(
            'thead',
            {},
            el(
              'tr',
              {},
              ...['날짜', '플랫폼', '소스', '제목', '본문', '작업'].map((label) =>
                el('th', { scope: 'col' }, label),
              ),
            ),
          ),
          el(
            'tbody',
            {},
            ...rows.map((i) =>
              el(
                'tr',
                {},
                el('td', {}, i.published.slice(0, 10)),
                el('td', {}, sources.get(i.feed_id) || 'rss'),
                el('td', {}, i.feedName),
                el(
                  'td',
                  {},
                  el('a', { href: i.link, target: '_blank', rel: 'noopener noreferrer' }, i.title),
                ),
                el('td', {}, i.excerpt.slice(0, 240)),
                el('td', {}, useItem(i)),
              ),
            ),
          ),
        ),
      );
      return;
    }
    output.className = layout.value === 'grid' ? 'shortcut-grid' : 'records';
    output.replaceChildren(
      ...(rows.length
        ? rows.map((i) =>
            el(
              'article',
              { className: layout.value === 'grid' ? 'panel stack' : 'record' },
              el(
                'div',
                {},
                el('a', { href: i.link, target: '_blank', rel: 'noopener noreferrer' }, i.title),
                el('small', { className: 'muted' }, i.feedName + ' · ' + i.published.slice(0, 10)),
              ),
              useItem(i),
            ),
          )
        : [muted('수집한 글이 없습니다. 구독 소스에서 새로고침할 수 있습니다.')]),
    );
  }
  filter.onchange = platform.onchange = layout.onchange = update;
  update();
  root.append(
    heading('외부 콘텐츠 피드'),
    el(
      'div',
      { className: 'stack' },
      panel(el('div', { className: 'actions' }, platform, filter, layout), output),
      el(
        'div',
        { className: 'split' },
        panel(el('h2', {}, '소스 추가'), add, upload),
        panel(
          el('h2', {}, '구독 소스'),
          ...feeds.map((f) =>
            record(
              f.name,
              f.error || f.url,
              actionButton(
                '새로고침',
                async () => {
                  await ctx.api('/api/feeds/' + f.id + '/refresh', { method: 'POST' });
                  await ctx.reload();
                },
                ctx.notify,
              ),
              actionButton(
                '삭제',
                async () => {
                  if (confirm('이 소스의 구독을 해제할까요?')) {
                    await ctx.api('/api/feeds/' + f.id, { method: 'DELETE' });
                    await ctx.reload();
                  }
                },
                ctx.notify,
              ),
            ),
          ),
        ),
      ),
    ),
  );
}
