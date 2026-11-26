import { appPath } from './app-path.js';
import { editionName } from './creative-editions.js';
import { actionButton, el, field, muted, panel } from './ui.js';
import { drawSlide, exportDeck } from './carousels.js';

const stages = {
  review: '검토 대기',
  approval: '승인 대기',
  approved: '승인 완료',
  changes: '수정 요청',
  stale: '새 판 확인 필요',
};
const actions = {
  requested: '승인 요청',
  reviewed: '검토 완료',
  approved: '승인',
  changes: '수정 요청',
  comment: '의견',
};
function saveFile(blob, name) {
  const href = URL.createObjectURL(blob);
  el('a', { href, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}
export function creativeCard(item, ctx, reload, selected, batch) {
  const label = item.kind === 'carousel' ? '카드뉴스' : '영상',
    edition =
      item.variant === 'base'
        ? editionName(item.language)
        : editionName(item.language) + ' / ' + item.variant + ' · 중국어 원고';
  const card = panel(
    el(
      'div',
      { className: 'actions' },
      item.mine
        ? el('input', {
            type: 'checkbox',
            'aria-label': item.title + ' 일괄 선택',
            onchange: (e) => {
              if (e.target.checked) selected.set(item.id, item.version);
              else selected.delete(item.id);
              batch();
            },
          })
        : null,
      el('strong', {}, item.title),
    ),
    muted([label, edition, '버전 ' + item.revision, stages[item.stage]].join(' · ')),
  );
  const review = el('details', {}, el('summary', {}, '검토할 내용과 변경 비교'));
  let contents;
  review.ontoggle = async () => {
    if (!review.open || contents) return;
    contents = el('div', { className: 'stack' });
    review.append(contents);
    try {
      const data = await ctx.api('/api/creative-reviews/detail/' + item.id),
        cur = data.current,
        prev = data.previous;
      if (cur.details) contents.append(el('pre', {}, JSON.stringify(cur.details, null, 2)));
      if (prev?.details && JSON.stringify(prev.details) !== JSON.stringify(cur.details))
        contents.append(
          el(
            'details',
            {},
            el('summary', {}, '이전 원고·표지'),
            el('pre', {}, JSON.stringify(prev.details, null, 2)),
          ),
        );
      if (item.kind === 'video') {
        contents.append(
          el('video', {
            src: ctx.mediaUrl(item.asset),
            controls: true,
            preload: 'metadata',
            style: 'max-width:100%',
            'aria-label': '검토 영상',
          }),
        );
        if (prev) contents.append(muted('이전 판의 승인 이력을 확인할 수 있습니다.'));
      } else {
        for (let i = 0; i < Math.max(cur.asset.slides.length, prev?.asset.slides.length ?? 0); i++) {
          const changed =
            prev &&
            JSON.stringify([prev.asset.design, prev.asset.slides[i]]) !==
              JSON.stringify([cur.asset.design, cur.asset.slides[i]]);
          const row = el('div', { className: 'actions' });
          contents.append(el('strong', {}, i + 1 + '장' + (changed ? ' · 변경됨' : '')), row);
          for (const [caption, d] of [...(changed ? [['이전', prev.asset]] : []), ['현재', cur.asset]]) {
            if (!d.slides[i]) continue;
            const page = d.pages?.find((p) => p.slide === i);
            const canvas = page
              ? el('img', { src: ctx.mediaUrl(page.id), alt: caption + ' ' + (i + 1) + '장' })
              : await drawSlide(d, i);
            canvas.style.width = 'min(220px,100%)';
            canvas.style.height = 'auto';
            row.append(el('figure', {}, el('figcaption', {}, caption), canvas));
          }
        }
      }
      if (item.stage === 'approved') {
        const base = '/api/creative-reviews/' + item.kind + '/' + item.asset + '/check',
          body = { revision: item.revision, variant: item.variant, ...cur.details };
        const files =
          item.kind === 'carousel'
            ? item.variant === 'base'
              ? ['zip', 'pdf']
              : [item.variant]
            : [item.variant === 'base' ? 'MP4' : item.variant];
        for (const type of files)
          contents.append(
            actionButton(
              (type === 'MP4' ? 'MP4' : type === 'pdf' ? 'PDF' : 'ZIP') + ' 다운로드',
              async () => {
                await ctx.api('/api/billing/download');
                const result = await ctx.api(base, { method: 'POST', body });
                if (item.kind === 'carousel') {
                  const blob = await exportDeck(
                    result.deck ?? cur.asset,
                    type,
                    result.details ?? cur.details,
                  );
                  await ctx.api(base, { method: 'POST', body });
                  saveFile(blob, cur.asset.title + '.' + (type === 'pdf' ? 'pdf' : 'zip'));
                } else if (type === 'MP4') ctx.downloadMedia(item.asset, cur.asset.title + '.mp4');
                else {
                  const response = await fetch(appPath('/api/videos/exports/' + item.asset), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', 'X-Workspace-Id': ctx.workspace.id },
                    body: JSON.stringify({ ...cur.details, platform: item.variant }),
                  });
                  if (!response.ok) throw Error((await response.json()).error);
                  saveFile(await response.blob(), cur.asset.title + '.zip');
                }
              },
              ctx.notify,
            ),
          );
      }
    } catch (e) {
      contents.textContent = e.message;
    }
  };
  card.append(review);
  if (item.stage !== 'stale') {
    const note = el('textarea', { rows: 2, maxLength: 3000 }),
      decision = (action) => async () => {
        await ctx.api('/api/approvals/' + item.id + '/decision', {
          method: 'POST',
          body: { version: item.version, action, note: note.value },
        });
        await reload();
      };
    const controls = el(
      'div',
      { className: 'actions' },
      actionButton('의견 남기기', decision('comment'), ctx.notify),
    );
    if (item.mine)
      controls.append(
        actionButton(item.stage === 'review' ? '검토 완료' : '승인', decision('approve'), ctx.notify),
      );
    if (item.mine || item.canReturn)
      controls.append(actionButton('수정 요청', decision('changes'), ctx.notify));
    card.append(field('검토 의견', note), controls);
  }
  card.append(
    el(
      'details',
      {},
      el('summary', {}, '결정 이력 ' + item.events.length + '건'),
      ...item.events.map((e) =>
        muted(
          new Date(e.created).toLocaleString('ko-KR') +
            ' · ' +
            (e.name ?? '') +
            ' · ' +
            (actions[e.action] ?? e.action) +
            (e.note ? ' · ' + e.note : ''),
        ),
      ),
    ),
  );
  return card;
}
