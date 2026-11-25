import { button, el, field, form, muted, option, panel } from './ui.js';

export async function ideaSearch(ctx, choose) {
  const [status, state] = await Promise.all([ctx.api('/api/idea-search'), ctx.api('/api/personas')]);
  const query = el('input', { name: 'query', required: true, maxLength: 160 });
  const source = el(
    'select',
    { name: 'source' },
    option('web', '웹'),
    option('youtube', 'YouTube'),
    option('reddit', 'Reddit'),
    option('x', 'X'),
  );
  const since = el(
    'select',
    { name: 'since' },
    option('pw', '최근 1주'),
    option('pm', '최근 한 달'),
    option('py', '최근 1년'),
  );
  since.value = 'pm';
  const persona = el(
    'select',
    {},
    option('', '워크스페이스 브랜드'),
    ...state.personas.map((p) => option(p.id, p.name)),
  );
  const results = el('div', { className: 'records', 'aria-live': 'polite' }),
    suggestions = el('div', { className: 'actions' });
  const suggest = button('AI로 검색어 제안', async () => {
    suggest.disabled = true;
    try {
      const result = await ctx.api('/api/idea-search/keywords', {
        method: 'POST',
        body: { query: query.value, source: source.value, personaId: persona.value },
      });
      suggestions.replaceChildren(
        ...result.keywords.map((k) =>
          button(k, () => {
            query.value = k;
            query.focus();
          }),
        ),
      );
    } catch (e) {
      ctx.notify(e.message);
    } finally {
      suggest.disabled = false;
    }
  });
  const search = form(
    '소재 검색',
    [field('검색 채널', source), field('게시 기간', since), field('검색어', query)],
    async () => {
      results.replaceChildren();
      const { items } = await ctx.api('/api/idea-search', {
        method: 'POST',
        body: { query: query.value, source: source.value, since: since.value },
      });
      if (!items.length) results.append(muted('선택한 기간에 검색된 글이 없습니다.'));
      for (const item of items)
        results.append(
          el(
            'article',
            { className: 'stack' },
            el('strong', {}, item.title),
            muted(item.excerpt),
            el(
              'div',
              { className: 'actions' },
              el('a', { href: item.url, target: '_blank', rel: 'noopener noreferrer' }, '원문 열기'),
              button('이 소재 가져오기', () =>
                choose({
                  title: item.title,
                  text: [item.excerpt, item.url].filter(Boolean).join('\n\n'),
                }),
              ),
            ),
          ),
        );
    },
  );
  if (!status.ready) search.querySelector('[type=submit]').disabled = true;
  return panel(
    el('h2', {}, '공개 콘텐츠에서 소재 찾기'),
    status.ready
      ? muted('공개 웹 검색 색인에서 채널별 글과 영상을 찾습니다.')
      : muted('웹 검색 연결을 설정하면 웹·YouTube·Reddit·X의 공개 소재를 찾을 수 있습니다.'),
    status.ai ? field('검색어를 제안할 페르소나', persona) : null,
    status.ai ? suggest : null,
    suggestions,
    search,
    results,
  );
}
