import { el, field, form, option, panel, muted } from './ui.js';
export async function sourcePicker(ctx, acceptText) {
  const library = await ctx.api('/api/media');
  const url = el('input', { type: 'url', placeholder: 'https://', name: 'url' });
  const files = el(
    'select',
    { name: 'mediaId' },
    option('', '파일 선택'),
    ...library.map((f) => option(f.id, f.name)),
  );
  url.oninput = () => {
    if (url.value) files.value = '';
  };
  files.onchange = () => {
    if (files.value) url.value = '';
  };
  return form(
    '원문 불러오기',
    [field('웹 문서 또는 이미지 링크', url), field('라이브러리 문서 · 사진', files)],
    async (data) => {
      if (!url.value && !files.value) throw Error('링크를 입력하거나 파일을 선택해 주세요.');
      const result = await ctx.api('/api/sources/extract', {
        method: 'POST',
        body: Object.fromEntries(data),
      });
      acceptText(result);
      if (result.truncated) ctx.notify('원문 앞 50,000자를 가져왔습니다.');
    },
  );
}
