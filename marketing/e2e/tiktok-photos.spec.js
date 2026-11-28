import { expect, test } from '@playwright/test';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { seal } from '../server/social.js';

test('a creator previews photos, chooses a cover, consents, and schedules the approved TikTok photo carousel', async ({
  page,
  browser,
}) => {
  const dir = await mkdtemp(join(tmpdir(), 'tiktok-photo-ui-')),
    reviewer = await browser.newContext();
  let payload;
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: { TIKTOK_VERIFIED_URL_PREFIXES: 'https://photos.example/tiktok/' },
    request: async (raw, opts) => {
      const path = new URL(raw).pathname;
      let data;
      if (path.endsWith('/creator_info/query/'))
        data = {
          creator_nickname: '전시 TikTok',
          privacy_level_options: ['SELF_ONLY', 'PUBLIC_TO_EVERYONE'],
          comment_disabled: false,
        };
      else if (path.endsWith('/content/init/')) {
        payload = JSON.parse(opts.body);
        data = { publish_id: 'photo-receipt' };
      } else if (path.endsWith('/status/fetch/'))
        data = { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['12345'] };
      else throw Error('Unexpected TikTok endpoint');
      return Response.json({ data, error: { code: 'ok' } });
    },
  });
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const local = 'http://127.0.0.1:' + app.server.address().port;
    async function register(request, name, email) {
      expect(
        (
          await request.post(local + '/api/register', {
            data: { name, email, password: 'fixture-tiktok-photo' },
          })
        ).ok(),
      ).toBeTruthy();
      return (await request.get(local + '/api/session')).json();
    }
    const owner = await register(page.request, '콘텐츠 편집자', 'owner@example.test'),
      ws = owner.workspaces[0].id;
    const manager = await register(reviewer.request, '승인 담당자', 'review@example.test');
    app.db.prepare('INSERT INTO members VALUES(?,?,?)').run(ws, manager.user.id, 'member');
    app.db
      .prepare('INSERT INTO approval_settings VALUES(?,?,?,?,?)')
      .run(ws, 'one', '[]', JSON.stringify([manager.user.id]), 1);
    app.db
      .prepare('INSERT INTO social_accounts VALUES(?,?,?,?,?,?)')
      .run(
        'tt',
        ws,
        'tiktok',
        'remote-creator',
        '전시 사진',
        seal({ access: 'fixture' }, await readFile(join(dir, 'credential.key'))),
      );
    await page.goto(local + '/#studio');
    await page.getByRole('textbox', { name: '공통 원고' }).fill('사진 설명');
    await page.getByRole('button', { name: 'TikTok · 전시 사진', exact: true }).click();
    await page.getByRole('combobox', { name: 'TikTok 게시 유형' }).selectOption('photo');
    await expect(page.getByLabel('듀엣 허용')).toHaveCount(0);
    await expect(page.getByLabel('이어찍기 허용')).toHaveCount(0);
    await expect(page.getByLabel('댓글 허용')).not.toBeChecked();
    await expect(page.getByLabel('공개 범위', { exact: true })).toHaveValue('');
    await page.getByLabel('TikTok 사진 제목').fill('박물관 전시');
    const urls = ['https://photos.example/tiktok/one.jpg', 'https://photos.example/tiktok/two.webp'];
    for (const u of urls) {
      await page.getByRole('button', { name: '미디어 URL 추가' }).click();
      await page.getByRole('textbox', { name: '미디어 HTTPS 주소' }).last().fill(u);
    }
    await page.route(urls[1], (route) =>
      route.fulfill({
        contentType: 'image/webp',
        body: Buffer.from(
          'UklGRkgAAABXRUJQVlA4IDwAAAAwAwCdASoYABgAPpFCnEolo6KhqAgAsBIJZQDJAoAAQFBQAP7u09/8W5+3XSH/+LQ60OtDRFFInwgAAAA=',
          'base64',
        ),
      }),
    );
    await page.getByLabel('표지 사진').selectOption('1');
    await page.getByRole('button', { name: '앞으로 이동' }).click();
    await expect(page.getByLabel('표지 사진')).toHaveValue('0');
    await page
      .locator('.post-photo-preview')
      .first()
      .getByRole('button', { name: '사진 미리보기' })
      .click();
    await expect(page.getByRole('img', { name: '1번째 사진 · 표지' })).toBeVisible();
    await expect
      .poll(() => page.locator('.post-photo-preview img').evaluate((img) => img.naturalWidth))
      .toBe(24);
    await page.getByLabel('TikTok 추천 음악 자동 추가').check();
    await page.getByLabel('공개 범위', { exact: true }).selectOption('SELF_ONLY');
    await page.getByLabel('홍보 콘텐츠 공개').check();
    await expect(page.getByRole('button', { name: '예약하기', exact: true })).toBeDisabled();
    await expect(page.getByLabel('제3자 브랜드 유료 홍보')).toBeDisabled();
    await page.getByLabel('공개 범위', { exact: true }).selectOption('PUBLIC_TO_EVERYONE');
    await page.getByLabel('제3자 브랜드 유료 홍보').check();
    await expect(page.getByRole('link', { name: 'TikTok 브랜드 콘텐츠 정책' })).toBeVisible();
    const consent = page.locator('[data-tiktok-consent]');
    await consent.check();
    await page.getByLabel('TikTok 사진 제목').fill('전시 기록');
    await expect(consent).not.toBeChecked();
    await consent.check();
    const future = new Date(Date.now() + 86400000);
    await page
      .locator('input[type=datetime-local]')
      .fill(new Date(future.getTime() - future.getTimezoneOffset() * 60000).toISOString().slice(0, 16));
    await page.getByRole('button', { name: '예약하기', exact: true }).click();
    await expect(page.locator('#notice')).toContainText('승인 대기');
    const approval = await reviewer.newPage();
    await approval.goto(local + '/#approvals');
    await approval.getByRole('combobox', { name: '워크스페이스 선택' }).selectOption(ws);
    await expect(approval.getByText('TikTok 사진 · 2장 · 표지 1번째')).toBeVisible();
    await expect(approval.getByText('사진 제목 전시 기록')).toBeVisible();
    await approval.getByRole('button', { name: '승인', exact: true }).click();
    const state = () => app.db.prepare('SELECT status FROM posts').get().status;
    await expect.poll(state).toBe('scheduled');
    app.db.prepare('UPDATE posts SET scheduled_at=?').run(new Date(Date.now() - 1000).toISOString());
    await app.runDue();
    expect(state()).toBe('published');
    expect(payload.source_info).toEqual({
      source: 'PULL_FROM_URL',
      photo_cover_index: 0,
      photo_images: [urls[1], urls[0]],
    });
    expect(payload.post_info).toMatchObject({
      title: '전시 기록',
      privacy_level: 'PUBLIC_TO_EVERYONE',
      brand_content_toggle: true,
      description: '사진 설명',
      auto_add_music: true,
      disable_comment: true,
    });
    expect(app.db.prepare('SELECT external_id FROM deliveries').get().external_id).toBe('12345');
  } finally {
    await reviewer.close();
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { force: true, recursive: true });
  }
});
