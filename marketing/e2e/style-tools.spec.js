import { test, expect } from '@playwright/test';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

test('anonymous style card can be read, then explicitly edited and saved after signup', async ({
  page,
}) => {
  const dir = await mkdtemp(join(tmpdir(), 'style-browser-')),
    app = createApp({ dataDir: dir, env: {}, origin: 'http://127.0.0.1:0' });
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    await page.route('**/api/personas', async (route) => {
      const workspace = app.db.prepare('SELECT id FROM workspaces LIMIT 1').get();
      if (workspace)
        app.db
          .prepare('INSERT OR IGNORE INTO social_accounts VALUES(?,?,?,?,?,?)')
          .run('author-account', workspace.id, 'threads', 'writer', '작가 계정', 'fixture');
      await route.continue();
    });
    await page.goto('http://127.0.0.1:' + app.server.address().port + '/#tools');
    await page.getByRole('button', { name: 'Threads 글쓰기 스타일 분석기' }).click();
    await page.getByLabel('글 샘플 직접 입력').filter({ visible: true }).check();
    await page
      .locator('[data-panel=threads] textarea')
      .fill(
        Array.from({ length: 5 }, (_, i) => '오늘의 기록 ' + i + '\n여러분도 경험하셨나요?').join(
          '\n---\n',
        ),
      );
    await page.getByRole('button', { name: '스타일 분석하기' }).click();
    await expect(page.getByText('5개 중 5개가 물음표로 끝납니다.')).toBeVisible();
    await page.getByRole('button', { name: '로그인 후 페르소나로 가져오기' }).click();
    await page.getByRole('button', { name: '회원가입' }).click();
    await page.getByLabel('이름', { exact: true }).fill('저자');
    await page.getByLabel('이메일', { exact: true }).fill('style@example.test');
    await page.getByLabel('비밀번호', { exact: true }).fill('sample-style-password');
    await page.getByRole('button', { name: '워크스페이스 만들기' }).click();
    await expect(page.getByLabel('이름', { exact: true })).toHaveValue('Threads 글쓰기 스타일');
    await expect(page.getByText('직접 입력한 글 5개 · 표현 빈도 분석')).toBeVisible();
    await page.getByLabel('이름', { exact: true }).fill('편집한 문체');
    await page.getByRole('combobox', { name: '소셜 계정' }).selectOption('author-account');
    await expect(page.getByLabel('이름', { exact: true })).toHaveValue('편집한 문체');
    await page.getByRole('button', { name: '페르소나 저장', exact: true }).click();
    await expect(page.getByRole('heading', { name: '편집한 문체' })).toBeVisible();
    expect(app.db.prepare('SELECT count(*) n FROM personas').get().n).toBe(1);
    expect(app.db.prepare('SELECT account_id FROM personas').get().account_id).toBe('author-account');
  } finally {
    app.server.closeAllConnections();
    await new Promise((resolve) => app.server.close(resolve));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
