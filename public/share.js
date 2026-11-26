import { appPath } from './app-path.js';
import { shareStore } from './share-store.js';
import { el, panel, heading, field, form, button, muted, actionButton } from './ui.js';

export async function renderShare(root, ctx, key) {
  const store = key ? await shareStore('get', key) : null;
  const params = new URLSearchParams(location.search);
  if (key && !store) {
    root.append(heading('공유한 자료를 찾을 수 없습니다'));
    return;
  }
  const title = el('input', {
    value: (store?.title || params.get('title') || '').slice(0, 200),
    maxLength: 200,
  });
  const text = el('textarea', {
    rows: 8,
    value: [store?.text ?? params.get('text'), store?.url ?? params.get('url')]
      .filter(Boolean)
      .join('\n'),
  });
  async function done() {
    if (key) await shareStore('delete', key);
    history.replaceState(null, '', appPath('/#ideas'));
    await ctx.reload();
  }
  root.append(
    heading('공유한 자료 가져오기'),
    panel(
      field('제목', title),
      field('링크 또는 메모', text),
      actionButton(
        '소재로 저장',
        async () => {
          await ctx.api('/api/ideas', {
            method: 'POST',
            body: { title: title.value || text.value.slice(0, 80), source: text.value },
          });
          await done();
        },
        ctx.notify,
      ),
      button('글 작성기로 열기', () =>
        ctx.openPost({ title: title.value, text: text.value, targets: [], status: 'draft' }),
      ),
    ),
  );
  if (store?.files?.length) {
    const files = store.files.slice();
    root.append(
      panel(
        muted(files.map((f) => f.name).join(' · ')),
        actionButton(
          '미디어 라이브러리로 가져오기',
          async () => {
            while (files.length) {
              await ctx.upload(files[0]);
              files.shift();
              await shareStore('put', key, { ...store, files });
            }
            await done();
            ctx.navigate('media');
          },
          ctx.notify,
        ),
      ),
    );
  }
}
