import { test, expect } from '@playwright/test';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { balance, day, monthlyCredits } from '../server/billing-store.js';

test('material becomes a chosen topic and an editable scene script that saves as a new edit', async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), 'video-planner-web-'));
  const prompts = [];
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: { BILLING_MODE: 'managed', AI_API_KEY: 'fixture', AI_MODEL: 'writer', VIDEO_TTS_MODEL: 'voice' },
    request: async (url, opts) => {
      if (!url.endsWith('/chat/completions')) throw Error('Unexpected provider route');
      const prompt = JSON.parse(opts.body).messages.at(-1).content;
      prompts.push(prompt);
      const content = prompt.includes('주제 후보')
        ? {
            topics: [
              { title: '오픈 첫 주 할인', summary: '아메리카노 할인과 영업시간' },
              { title: '원두 고르는 법', summary: '매장 원두 세 가지 비교' },
              { title: '동네 카페 산책', summary: '근처 산책로와 함께 즐기기' },
            ],
          }
        : {
            title: '원두 고르는 법',
            scenes: [
              { text: '원두, 이렇게 고르세요', script: '' },
              { text: '산미가 좋다면 에티오피아', script: '' },
              { text: '고소함은 브라질', script: '' },
            ],
          };
      return Response.json({ choices: [{ message: { content: JSON.stringify(content) } }] });
    },
  });
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const url = 'http://127.0.0.1:' + app.server.address().port;
    expect(
      (
        await page.request.post(url + '/api/register', {
          data: { name: '영상 기획자', email: 'reels@example.test', password: 'fixture-reels-plan' },
        })
      ).ok(),
    ).toBeTruthy();
    const ws = (await (await page.request.get(url + '/api/session')).json()).workspaces[0].id;
    const org = app.db.prepare('SELECT org FROM workspace_org WHERE workspace_id=?').get(ws).org;
    app.db
      .prepare('UPDATE billing_org SET paid_plan=?,start=?,end=? WHERE org=?')
      .run('creator', Date.now() - 1000, Date.now() + 20 * day, org);
    monthlyCredits(app.db, app.db.prepare('SELECT * FROM billing_org WHERE org=?').get(org));
    const spent = (() => {
      const start = balance(app.db, org).total;
      return () => start - balance(app.db, org).total;
    })();
    const post = await page.request.post(url + '/api/posts', {
      headers: { 'x-workspace-id': ws },
      data: { title: '봄 메뉴 공지', text: '봄 한정 딸기 라떼를 출시했습니다.', targets: [{ channel: 'threads' }], status: 'draft' },
    });
    expect(post.status()).toBe(201);
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(url + '/#videos');
    await page.getByRole('button', { name: '대본으로 영상 만들기' }).click();
    await page.getByText('AI로 대본 기획', { exact: true }).click();
    await page.locator('[data-plan-source]').fill('새 카페는 오전 10시에 엽니다. 원두는 에티오피아와 브라질 두 가지입니다.');
    await page.getByLabel('여러 주제 중에서 직접 고르기').check();
    await page.getByRole('button', { name: '주제 후보 찾기 · 10크레딧' }).click();
    await expect(page.getByRole('radiogroup', { name: '주제 후보' }).getByRole('radio')).toHaveCount(3);
    await page.getByLabel(/원두 고르는 법/).check();
    await page.getByLabel('유형').selectOption({ label: '정보·설명' });
    await page.getByLabel(/안 넣기/).check();
    await page.getByLabel('CTA 문구').fill('프로필 링크에서 예약하세요');
    await page.getByLabel('문구 1').fill('오픈 기념');
    await page.locator('[data-phrase-at="0"]').selectOption('first');
    await page.getByRole('button', { name: '기획 시작 · 10크레딧' }).click();
    await expect(page.locator('[data-status]')).toContainText('3개 장면으로 대본을 만들었습니다');
    expect(spent()).toBe(20);
    expect(prompts[1]).toContain('원두 고르는 법');
    expect(prompts[1]).toContain('목소리 없이 화면 문구만으로');
    await expect(page.locator('[data-timeline] button')).toHaveCount(3);
    await expect(page.locator('[data-title]')).toHaveValue('원두 고르는 법');
    await expect(page.locator('[data-field=text]')).toHaveValue('오픈 기념\n원두, 이렇게 고르세요');
    await expect(page.locator('[data-voice]')).toHaveValue('none');
    await page.getByRole('button', { name: '3장면' }).click();
    await expect(page.locator('[data-field=text]')).toHaveValue('고소함은 브라질\n프로필 링크에서 예약하세요');
    await expect(page.locator('[data-field=duration]')).toHaveValue('4.5');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('button', { name: '편집본 저장' }).click();
    await expect(page.locator('[data-status]')).toHaveText('편집본을 저장했습니다.');
    const saved = app.db.prepare('SELECT title,voice,scenes FROM video_projects').all();
    expect(saved).toHaveLength(1);
    expect(saved[0].title).toBe('원두 고르는 법');
    expect(JSON.parse(saved[0].scenes).map((s) => s.text)).toEqual([
      '오픈 기념\n원두, 이렇게 고르세요',
      '산미가 좋다면 에티오피아',
      '고소함은 브라질\n프로필 링크에서 예약하세요',
    ]);

    // A post fills the material, and a prompt skips the topic step.
    await page.getByLabel('내 게시물').selectOption({ label: '봄 메뉴 공지' });
    await expect(page.locator('[data-plan-source]')).toHaveValue('봄 한정 딸기 라떼를 출시했습니다.');
    await page.getByRole('button', { name: '프롬프트' }).click();
    await expect(page.getByLabel('여러 주제 중에서 직접 고르기')).toBeHidden();
    await expect(page.getByLabel('웹 문서 링크')).toBeHidden();
    await expect(page.getByText('프롬프트는 주제를 고르지 않고')).toBeVisible();
    await page.locator('[data-plan-source]').fill('봄 신메뉴 딸기 라떼 소개');
    await page.getByRole('button', { name: '기획 시작 · 10크레딧' }).click();
    await expect(page.locator('[data-timeline] button')).toHaveCount(3);
    expect(prompts[2]).toContain('"request":"봄 신메뉴 딸기 라떼 소개"');
    await expect(page.locator('[data-project]')).toHaveValue('');
    expect(spent()).toBe(30);

    // Unsaved scenes are confirmed before any credits are used, and the same inputs ask the model again.
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.getByRole('button', { name: '기획 시작 · 10크레딧' }).click();
    await expect(page.getByRole('button', { name: '기획 시작 · 10크레딧' })).toBeEnabled();
    expect(prompts).toHaveLength(3);
    expect(spent()).toBe(30);
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '기획 시작 · 10크레딧' }).click();
    await expect.poll(() => prompts.length).toBe(4);
    await expect(page.locator('[data-status]')).toContainText('3개 장면으로 대본을 만들었습니다');
    expect(spent()).toBe(40);
  } finally {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
