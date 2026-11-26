import { appPath } from './app-path.js';
import { approvedExport, reviewStates } from './creative-check.js';
import { actionButton, button, el, field, form, option } from './ui.js';

export function openVideoExports(root, workspaceId, job, ctx) {
  const dialog = el('dialog', { className: 'vc-export', 'aria-label': '영상 내보내기' });
  const route = '/api/videos/exports/' + encodeURIComponent(job.resultId);
  const message = el('p', { role: 'status' });
  const cover = el('input', {
    type: 'number',
    name: 'coverSecond',
    min: '0',
    step: '0.001',
    value: '0',
    required: true,
  });
  const duration = job.outputDuration ?? job.duration;
  if (duration) cover.max = String(Math.max(0, Math.ceil(duration * 1000 - 1) / 1000));
  const preview = el('video', {
    src:
      appPath('/api/videos/preview/') +
      encodeURIComponent(job.resultId) +
      '?workspace=' +
      encodeURIComponent(workspaceId),
    controls: true,
    playsInline: true,
    preload: 'metadata',
    'aria-label': '완성 영상 표지 미리보기',
  });
  async function download(path, filename, data) {
    const headers = { 'X-Workspace-Id': workspaceId };
    if (data) headers['Content-Type'] = 'application/json';
    const response = await fetch(appPath(path), {
      method: data ? 'POST' : 'GET',
      headers,
      body: data ? JSON.stringify(data) : undefined,
    });
    if (!response.ok) throw Error((await response.json()).error || '파일을 내려받을 수 없습니다.');
    const href = URL.createObjectURL(await response.blob());
    if (dialog.isConnected) el('a', { href, download: filename }).click();
    setTimeout(() => URL.revokeObjectURL(href), 30000);
  }
  const editor = form(
    '채널용 ZIP 다운로드',
    [
      field(
        '게시 채널',
        el(
          'select',
          { name: 'platform' },
          option('douyin', '더우인 (抖音)'),
          option('xiaohongshu', '샤오홍슈 (小红书)'),
          option('bilibili', 'Bilibili (哔哩哔哩)'),
        ),
      ),
      field(
        '게시 제목',
        el('input', { name: 'title', value: job.title, maxLength: 150, required: true }),
      ),
      field('게시 본문', el('textarea', { name: 'caption', rows: 3, maxLength: 5000 })),
      field('해시태그', el('input', { name: 'tags', maxLength: 500 })),
      preview,
      field('표지 시각 (초)', cover),
      button('현재 영상 위치를 표지로', () => {
        cover.value = String(
          Math.min(Number(cover.max || Infinity), Math.floor((preview.currentTime || 0) * 1000) / 1000),
        );
      }),
    ],
    async (data) => {
      message.textContent = '영상과 표지를 묶는 중입니다.';
      try {
        const body = Object.fromEntries(data);
        body.coverSecond = Number(body.coverSecond);
        if (ctx)
          await approvedExport(ctx.api, 'video', job.resultId, { ...body, variant: body.platform });
        await download(route, job.title + '-' + body.platform + '.zip', body);
        message.textContent = 'ZIP 다운로드를 시작했습니다.';
      } catch (error) {
        message.textContent = '';
        throw error;
      }
    },
  );
  dialog.append(
    el('h2', {}, '영상 내보내기'),
    editor,
    actionButton(
      '자막 파일만 받기 (SRT)',
      async () => {
        if (ctx) await approvedExport(ctx.api, 'video', job.resultId);
        await download(route + '/subtitles', job.title + '.srt');
        message.textContent = 'SRT 다운로드를 시작했습니다.';
      },
      (error) => {
        message.textContent = error;
      },
    ),
    message,
    button('닫기', () => dialog.close()),
  );
  if (ctx)
    void ctx
      .api('/api/creative-reviews')
      .then(({ enabled }) => {
        if (!enabled || !dialog.isConnected) return;
        const controls = el(
          'section',
          { className: 'actions' },
          el('a', { href: '#approvals' }, '검토·승인'),
        );
        if (ctx.workspace.role !== 'client') {
          const request = async (channel) => {
            const data = Object.fromEntries(new FormData(editor));
            const body = channel
              ? { ...data, variant: data.platform, coverSecond: Number(data.coverSecond) }
              : {};
            await ctx.api('/api/creative-reviews/video/' + job.resultId + '/request', {
              method: 'POST',
              body,
            });
            message.textContent = '현재 판의 검토·승인을 요청했습니다.';
          };
          controls.append(
            actionButton(
              '영상 승인 요청',
              () => request(false),
              (e) => {
                message.textContent = e;
              },
            ),
            actionButton(
              '채널 원고·표지 승인 요청',
              () => request(true),
              (e) => {
                message.textContent = e;
              },
            ),
          );
        }
        dialog.prepend(controls);
        ctx
          .api('/api/creative-reviews/video/' + job.resultId + '/status', { method: 'POST', body: {} })
          .then((r) => {
            if (controls.isConnected) controls.prepend(el('span', {}, reviewStates[r.stage] ?? ''));
          })
          .catch((e) => {
            message.textContent = e.message;
          });
      })
      .catch((e) => {
        message.textContent = e.message;
      });
  dialog.addEventListener(
    'close',
    () => {
      preview.pause();
      dialog.remove();
    },
    { once: true },
  );
  root.append(dialog);
  dialog.showModal();
}
