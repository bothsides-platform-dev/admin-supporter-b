import { el, field, form, button, actionButton, muted, option } from './ui.js';
const names = { pexels: 'Pexels', pixabay: 'Pixabay', unsplash: 'Unsplash' };
function link(label, url) {
  return el('a', { href: url, target: '_blank', rel: 'noreferrer' }, label);
}
export function photoCredit(photo) {
  return el(
    'small',
    { className: 'stock-credit' },
    link(photo.author, photo.authorUrl),
    ' · ',
    link(names[photo.provider], photo.source),
  );
}

export function stockPicker(ctx, apply) {
  const shell = el(
    'details',
    { className: 'panel stock-picker' },
    el('summary', {}, apply ? '스톡 사진 선택' : '스톡 사진 검색과 보관함'),
  );
  const content = el('div', { className: 'stack' });
  shell.append(content);
  let loaded = false,
    state,
    query,
    page,
    provider,
    generation = 0;
  const results = el('div', { className: 'stock-grid' }),
    savedList = el('div', { className: 'stock-grid' }),
    pager = el('div', { className: 'actions' });
  const error = el('p', { className: 'error', role: 'alert' });
  async function choose(photo, saved, requestId) {
    const selected = await ctx.api('/api/stock/save', {
      method: 'POST',
      body: { requestId, ...(saved ? { savedId: photo.id } : { ticket: photo.ticket }) },
    });
    if (apply) await apply(selected);
    else {
      ctx.notify('사진을 라이브러리에 보관했습니다.');
      await refresh();
      await ctx.onStockSave?.();
    }
  }
  function card(p, saved) {
    const requestId = crypto.randomUUID();
    const thumbnail = saved && p.mediaId ? ctx.mediaUrl(p.mediaId) : p.thumb;
    const box = el(
      'article',
      { className: 'stock-result' },
      el('img', { src: thumbnail, alt: p.title, loading: 'lazy', referrerPolicy: 'no-referrer' }),
      photoCredit(p),
    );
    if (!saved || apply)
      box.append(
        actionButton(
          apply ? '현재 장에 적용' : '라이브러리에 저장',
          async () => {
            await choose(p, saved, requestId);
          },
          ctx.notify,
        ),
      );
    else if (p.provider === 'unsplash' && ctx.workspace?.role !== 'client')
      box.append(
        actionButton(
          '원본 링크 보관 해제',
          async () => {
            await ctx.api('/api/stock/' + p.id, { method: 'DELETE' });
            await refresh();
          },
          ctx.notify,
        ),
      );
    return box;
  }
  async function refresh() {
    state = await ctx.api('/api/stock');
    savedList.replaceChildren(...state.saved.map((p) => card(p, true)));
    if (!state.saved.length) savedList.append(muted('보관한 스톡 사진이 없습니다.'));
  }
  async function search(next) {
    const order = ++generation;
    error.textContent = '';
    try {
      const data = await ctx.api('/api/stock/search', {
        method: 'POST',
        body: { provider, query, page: next },
      });
      if (order !== generation) return;
      page = next;
      results.replaceChildren(...data.items.map((p) => card(p, false)));
      if (!data.items.length) results.append(muted('검색 결과가 없습니다.'));
      pager.replaceChildren();
      if (page > 1) pager.append(button('이전 결과', () => search(page - 1)));
      if (data.next) pager.append(button('다음 결과', () => search(data.next)));
    } catch (err) {
      if (order === generation) error.textContent = err.message;
    }
  }
  shell.ontoggle = async () => {
    if (!shell.open || loaded) return;
    loaded = true;
    try {
      await refresh();
      if (state.blocked) {
        content.replaceChildren(
          muted('브랜드 규칙에서 끈 출처예요. 무료 이미지 출처를 켜야 스톡 사진을 검색하고 고를 수 있습니다.'),
        );
        return;
      }
      const ready = state.providers.filter((p) => p.configured);
      if (ready.length && ctx.workspace?.role !== 'client') {
        const select = el('select', { name: 'provider' }, ...ready.map((p) => option(p.id, p.name)));
        const credit = el('p');
        function selectSource() {
          const p = ready.find((v) => v.id === select.value);
          credit.replaceChildren(link(p.name + '에서 제공한 사진', p.home));
        }
        select.onchange = selectSource;
        selectSource();
        content.append(
          form(
            '사진 검색',
            [
              field('사진 제공사', select),
              field(
                '사진 검색어',
                el('input', { name: 'query', maxLength: 100, required: true, type: 'search' }),
              ),
            ],
            async (d) => {
              provider = d.get('provider');
              query = d.get('query');
              await search(1);
            },
          ),
          credit,
          error,
          results,
          pager,
        );
      } else if (ctx.workspace?.role !== 'client')
        content.append(muted('사진 검색에는 Pexels, Pixabay 또는 Unsplash API 키가 필요합니다.'));
      content.append(el('h3', {}, '보관한 스톡 사진'), savedList);
    } catch (err) {
      loaded = false;
      content.replaceChildren(muted(err.message));
    }
  };
  return shell;
}
