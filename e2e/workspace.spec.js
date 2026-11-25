import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server/app.js';

let app, dir, url;
test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'onair-browser-'));
  app = createApp({ dataDir: dir, env: {}, origin: 'http://127.0.0.1:0' });
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  url = 'http://127.0.0.1:' + app.server.address().port;
});
test.afterAll(async () => {
  if (app) {
    await new Promise((done) => app.server.close(done));
    app.close();
  }
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('a signed-out visitor downloads a review QR, then signs up, edits and reopens a workspace draft', async ({
  page,
}) => {
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.goto(url + '/#tools');
  await page.getByRole('button', { name: '구글 리뷰 QR' }).click();
  await page.getByLabel('Google 리뷰 작성 링크 또는 Place ID').fill('ChIJN1t_tDeuEmsRUsoyG83frY4');
  await page.getByRole('button', { name: 'QR 코드 만들기' }).click();
  await expect(page.getByRole('link', { name: '인쇄용 QR 코드 내려받기' })).toHaveAttribute(
    'href',
    /^data:image\/png;base64,/,
  );
  await page.getByRole('link', { name: '로그인' }).click();
  await page.getByRole('button', { name: '회원가입' }).click();
  await page.getByLabel('이름', { exact: true }).fill('편집팀');
  await page.getByLabel('이메일', { exact: true }).fill('editor@example.test');
  await page.getByLabel('비밀번호', { exact: true }).fill('workspace-fixture');
  await page.getByRole('button', { name: '워크스페이스 만들기' }).click();
  await expect(page.getByRole('heading', { level: 1, name: '작업 공간' })).toBeVisible();
  await page.locator('nav a[href="#studio"]').click();
  await page.getByLabel('관리용 제목').fill('이번 주 전시');
  await page.getByLabel('공통 원고').fill('서울의 새로운 전시를 소개합니다.');
  await page.getByRole('button', { name: '임시 저장', exact: true }).click();
  await expect(page.locator('#notice')).toContainText('임시 저장');
  await page.reload();
  await page.locator('nav a[href="#posts"]').click();
  await expect(page.locator('main')).toContainText('이번 주 전시');
  for (const view of [
    'bulk',
    'imports',
    'inbox',
    'calendar',
    'carousels',
    'videos',
    'ranks',
    'approvals',
    'analytics',
    'ideas',
    'feeds',
    'brand',
    'media',
    'accounts',
    'settings',
  ]) {
    await page.locator('nav a[href="#' + view + '"]').click();
    await expect(page.locator('main h1')).toBeVisible();
    await expect(page.locator('main h1')).not.toHaveText('화면을 열 수 없습니다');
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '메뉴', exact: true }).click();
  await page.locator('nav a[href="#home"]').click();
  await expect(page.getByRole('heading', { level: 1, name: '작업 공간' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('retrying an immediate publication after a lost HTTP response queues exactly one post', async ({
  page,
}) => {
  const registered = await page.request.post(url + '/api/register', {
    data: { name: '발행 담당', email: 'post-retry@example.test', password: 'workspace-retry-fixture' },
  });
  expect(registered.ok()).toBe(true);
  const session = await (await page.request.get(url + '/api/session')).json();
  const workspace = session.workspaces[0].id;
  app.db
    .prepare(
      'INSERT INTO social_accounts(id,workspace_id,channel,external_id,name,credentials) VALUES(?,?,?,?,?,?)',
    )
    .run('retry-threads', workspace, 'threads', 'fixture-id', '검증 채널', 'unused');
  await page.goto(url + '/#studio');
  await page.getByRole('button', { name: 'Threads · 검증 채널', exact: true }).click();
  await page.getByLabel('공통 원고', { exact: true }).fill('예약 재시도 확인');
  const ids = [];
  await page.route('**/api/posts', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    ids.push(route.request().postDataJSON().requestId);
    if (ids.length === 1) {
      // SQLite has committed; simulate the browser losing the response in transit.
      expect((await route.fetch()).status()).toBe(201);
      return route.abort('failed');
    }
    return route.continue();
  });
  await page.getByRole('button', { name: '지금 발행', exact: true }).click();
  await expect(page.locator('.post-error')).toBeVisible();
  await page.getByRole('button', { name: '지금 발행', exact: true }).click();
  await expect(page.getByRole('heading', { name: '게시물', exact: true })).toBeVisible();
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBeTruthy();
  expect(ids[1]).toBe(ids[0]);
  expect(
    app.db
      .prepare("SELECT count(*) AS n FROM posts WHERE workspace_id=? AND status='scheduled'")
      .get(workspace).n,
  ).toBe(1);
});

test('compose Threads and X chains, preview each part and reopen the saved variants', async ({
  page,
}) => {
  const registration = await page.request.post(url + '/api/register', {
    data: { name: '콘텐츠팀', email: 'chain@example.test', password: 'workspace-chains-fixture' },
  });
  expect(registration.ok()).toBe(true);
  await page.goto(url + '/#studio');
  await page.getByRole('button', { name: 'Threads', exact: true }).click();
  await page.getByLabel('관리용 제목', { exact: true }).fill('브랜드 이야기');
  await page.getByLabel('공통 원고', { exact: true }).fill('첫 번째 게시물');
  await page.getByLabel('첫 글 주제 태그', { exact: true }).fill('브랜드 소식');
  await page.getByRole('button', { name: '이어 쓸 글 추가', exact: true }).click();
  await page.getByLabel('2번째 글', { exact: true }).fill('스레드 두 번째 원고');
  await page.getByLabel('2번째 글 주제 태그', { exact: true }).fill('출시 소식');
  await expect(page.locator('.post-preview-card')).toHaveCount(2);
  await expect(page.locator('.post-preview')).toContainText('출시 소식');
  await expect(page.getByLabel('이 게시물 반복')).toBeDisabled();
  await page.getByRole('button', { name: 'X', exact: true }).click();
  await page.getByLabel('X 커뮤니티 ID (선택)', { exact: true }).fill('1234567890123456789');
  await page.getByRole('button', { name: '이어 쓸 글 추가', exact: true }).click();
  await page.getByLabel('2번째 글', { exact: true }).fill('X 두 번째');
  await page.getByRole('button', { name: '이어 쓸 글 추가', exact: true }).click();
  await page.getByLabel('3번째 글', { exact: true }).fill('X 세 번째');
  await expect(page.locator('.post-preview-card')).toHaveCount(3);
  await page.getByRole('button', { name: '임시 저장', exact: true }).click();
  await page.getByRole('button', { name: '브랜드 이야기', exact: true }).waitFor();
  await page.reload();
  await page.getByRole('button', { name: '브랜드 이야기', exact: true }).click();
  await expect(page.getByLabel('2번째 글', { exact: true })).toHaveValue('스레드 두 번째 원고');
  await page.locator('.post-tab').filter({ hasText: /^X$/ }).click();
  await expect(page.getByLabel('3번째 글', { exact: true })).toHaveValue('X 세 번째');
  await expect(page.getByLabel('X 커뮤니티 ID (선택)', { exact: true })).toHaveValue(
    '1234567890123456789',
  );
});

test('profile name and a rotated password persist across browser sessions', async ({ page }) => {
  const email = 'profile-ui@example.test',
    oldPassword = 'initial-password-demo',
    newPassword = 'updated-password-demo';
  expect(
    (
      await page.request.post(url + '/api/register', {
        data: { name: '운영', email, password: oldPassword },
      })
    ).ok(),
  ).toBe(true);
  await page.goto(url + '/#profile');
  await page.getByLabel('이름', { exact: true }).fill('팀 운영자');
  await page.getByRole('button', { name: '이름 저장' }).click();
  await expect(page.locator('#notice')).toContainText('이름을 저장');
  await page.getByLabel('현재 비밀번호', { exact: true }).fill(oldPassword);
  await page.getByLabel('새 비밀번호 (10자 이상)').fill(newPassword);
  await page.getByRole('button', { name: '비밀번호 변경', exact: true }).click();
  await expect(page.locator('#notice')).toContainText('비밀번호를 저장');
  await page.getByRole('button', { name: '로그아웃' }).click();
  await page.getByLabel('이메일', { exact: true }).fill(email);
  await page.getByLabel('비밀번호', { exact: true }).fill(newPassword);
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  await expect(page.getByLabel('이름', { exact: true })).toHaveValue('팀 운영자');
});

test('a disposable solo account reviews the exact workspace and confirms deletion using its own email', async ({
  page,
}) => {
  const email = 'retire-ui@example.test',
    password = 'solo-retire-fixture';
  expect(
    (
      await page.request.post(url + '/api/register', {
        data: { email, password, name: '탈퇴 흐름 테스트' },
      })
    ).ok(),
  ).toBe(true);
  await page.goto(url + '/#profile');
  await page.getByRole('button', { name: '탈퇴 시작' }).click();
  await page.getByLabel('탈퇴 사유', { exact: true }).selectOption('기타');
  await page.getByLabel('이유를 알려주세요').fill('임시 워크스페이스 검증');
  await page.getByRole('button', { name: '탈퇴 내용 확인하기' }).click();
  await expect(page.getByRole('heading', { name: '탈퇴할 때 처리할 데이터' })).toBeVisible();
  await expect(
    page.getByText('탈퇴 흐름 테스트의 워크스페이스 · 계정 0개 · 예약 0건 · 파일 0개'),
  ).toBeVisible();
  await page.getByLabel('확인용 이메일').fill(email);
  await page.getByLabel('탈퇴 확인용 비밀번호').fill(password);
  await page.getByRole('button', { name: '계정과 개인 데이터 삭제' }).click();
  await expect(page.getByRole('heading', { name: '워크스페이스 로그인' })).toBeVisible();
  expect((await (await page.request.get(url + '/api/session')).json()).user).toBeNull();
});
