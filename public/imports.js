import { el, panel, heading, field, button, actionButton, muted, link } from './ui.js';

export async function renderImports(root, ctx) {
  const view = el('section', { className: 'stack' });
  root.replaceChildren(view);
  view.append(heading('외부 미디어 가져오기'));
  const providers = await ctx.api('/api/imports');
  for (const provider of providers) {
    const { id, name } = provider,
      endpoint = '/api/imports/' + id;
    const box = panel(el('h2', {}, name));
    view.append(box);
    if (!provider.configured || !provider.connected) {
      box.append(
        provider.configured
          ? actionButton(
              name + ' 연결',
              async () => {
                const r = await ctx.api(endpoint + '/connect', { method: 'POST' });
                location.assign(r.url);
              },
              ctx.notify,
            )
          : muted(name + ' OAuth 앱 설정이 필요합니다.'),
      );
      continue;
    }
    const rows = el('div', { className: 'stack' }),
      bottom = el('div', { className: 'actions' }),
      feedback = el('div', { 'aria-live': 'polite', className: 'stack' });
    const search = el('input', {
      className: 'post-control',
      type: id === 'figma' ? 'url' : 'search',
      placeholder: id === 'figma' ? 'https://www.figma.com/design/…' : name + '에서 검색',
    });
    const folder = el('input', {
      className: 'post-control',
      maxLength: 200,
      placeholder: '미디어 라이브러리 폴더 (선택)',
    });
    const found = new Map(),
      selection = new Set();
    let next = null,
      query = '',
      requestId = null,
      active = false,
      attempt = 0;
    async function list(more) {
      if (active) return;
      const generation = ++attempt;
      const params = { query: more ? query : search.value.trim(), cursor: more ? next : null };
      if (params.cursor === null) delete params.cursor;
      const r = await ctx.api(endpoint + '/list', { method: 'POST', body: params });
      if (generation !== attempt || !view.isConnected) return;
      if (!more) {
        found.clear();
        selection.clear();
        requestId = null;
        query = params.query;
        feedback.replaceChildren();
      }
      for (const item of r.items) found.set(item.id, item);
      next = r.next;
      draw();
    }
    function changed() {
      requestId = null;
      feedback.replaceChildren();
      drawActions();
    }
    folder.oninput = changed;
    function drawActions() {
      bottom.replaceChildren();
      if (next) bottom.append(actionButton('다음 목록', () => list(true), ctx.notify));
      const submit = actionButton('선택한 항목 ' + selection.size + '개 가져오기', save, ctx.notify);
      submit.disabled = !selection.size || active;
      bottom.append(submit);
    }
    function draw() {
      rows.replaceChildren();
      for (const item of found.values()) {
        const pick = el('input', {
          type: 'checkbox',
          checked: selection.has(item.id),
          disabled: active,
          onchange: (e) => {
            if (e.target.checked) selection.add(item.id);
            else selection.delete(item.id);
            changed();
          },
        });
        rows.append(
          el(
            'label',
            { className: 'post-check' },
            pick,
            item.name + (item.pages ? ' · ' + item.pages + '페이지' : ''),
          ),
        );
      }
      if (!found.size) rows.append(muted('가져올 항목이 없습니다.'));
      drawActions();
    }
    async function save() {
      if (active) return;
      active = true;
      folder.disabled = true;
      draw();
      const body = {
        requestId: (requestId ??= crypto.randomUUID()),
        folder: folder.value,
        items: [...selection].map((key) => found.get(key).ticket),
      };
      try {
        while (view.isConnected) {
          const result = await ctx.api(endpoint + '/save', { method: 'POST', body });
          feedback.replaceChildren(
            ...result.items.map((item) =>
              el(
                'div',
                {},
                el('strong', {}, item.name + ' · '),
                item.status === 'pending'
                  ? '내보내는 중'
                  : item.status === 'saved'
                    ? '저장 ' + item.files.length + '개'
                    : '저장 ' + item.files.length + '개 · ' + item.error,
              ),
            ),
          );
          if (!result.items.some((i) => i.status === 'pending')) break;
          await new Promise((r) => setTimeout(r, 2500));
        }
      } finally {
        active = false;
        folder.disabled = false;
        draw();
      }
    }
    box.append(
      el(
        'div',
        { className: 'actions' },
        actionButton(
          '연결 해제',
          async () => {
            await ctx.api(endpoint, { method: 'DELETE' });
            await renderImports(root, ctx);
          },
          ctx.notify,
        ),
      ),
      field(id === 'figma' ? '파일 또는 프레임 링크' : '검색어', search),
      actionButton(id === 'figma' ? '프레임 조회' : '목록 조회', () => list(false), ctx.notify),
      rows,
      field('저장할 폴더', folder),
      bottom,
      feedback,
    );
    drawActions();
  }
  view.append(link('미디어 라이브러리 열기', 'media'));
}
