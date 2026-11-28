import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

test('proper nouns, confusable names and company facts are saved and rejected when they conflict', async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), 'brand-rules-web-'));
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: {},
    request: async () => {
      throw Error('No external request is expected');
    },
  });
  try {
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    const url = 'http://127.0.0.1:' + app.server.address().port;
    expect(
      (
        await page.request.post(url + '/api/register', {
          data: { name: 'brand', email: 'brand@local.test', password: 'fixture-445511' },
        })
      ).ok(),
    ).toBeTruthy();
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(url + '/#personas');
    await page.getByRole('button', { name: '브랜드 규칙' }).click();
    await page.getByRole('button', { name: '고유명사 추가' }).click();
    await page.getByLabel('정식 표기').fill('포스테디');
    await page.getByLabel('틀리기 쉬운 표기 (한 줄에 하나)').fill('포스티디\nPosteddy');
    await page.getByLabel('설명', { exact: true }).fill('회사명');
    await page.getByLabel('언어별 표기 (한 줄에 "언어: 표기")').fill('English: Posteady');
    await page.getByLabel('공식 홈페이지 주소').fill('https://posteady.test');
    await page.getByLabel('회사 소개').fill('소셜 예약 도구');
    await page.getByRole('button', { name: '묶음 추가' }).click();
    await page.getByLabel('이름 (한 줄에 "이름: 설명")').fill('김민수: 대표\n김민서: 디자이너');
    await page.getByRole('button', { name: '필수 문구 추가' }).click();
    await page.getByLabel('문구', { exact: true }).fill('문의 1588-0000');
    await page.getByLabel('넣을 자리').selectOption({ label: '마무리' });
    await page.getByLabel('언어별 문구 (한 줄에 "영어: 문구"처럼)').fill('영어: Call 1588-0000');
    await page.getByRole('button', { name: '규칙 저장' }).click();
    await expect(page.getByText('브랜드 규칙을 저장했습니다.')).toBeVisible();
    const saved = JSON.parse(app.db.prepare('SELECT rules FROM voice_settings').get().rules);
    expect(saved).toEqual({
      nouns: [
        {
          official: '포스테디',
          wrong: ['포스티디', 'Posteddy'],
          note: '회사명',
          languages: [{ language: 'English', official: 'Posteady' }],
        },
      ],
      confusables: [
        {
          names: [
            { name: '김민수', note: '대표' },
            { name: '김민서', note: '디자이너' },
          ],
        },
      ],
      company: { homepage: 'https://posteady.test', intro: '소셜 예약 도구' },
      phrases: [{ text: '문의 1588-0000', at: 'closing', languages: [{ language: '영어', text: 'Call 1588-0000' }] }],
      sources: { stock: true, ai: true },
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    await page.reload();
    await page.getByRole('button', { name: '브랜드 규칙' }).click();
    await expect(page.getByLabel('정식 표기')).toHaveValue('포스테디');
    await expect(page.getByLabel('언어별 표기 (한 줄에 "언어: 표기")')).toHaveValue('English: Posteady');
    await page.getByLabel('틀리기 쉬운 표기 (한 줄에 하나)').fill('포스티디\n김민서');
    await page.getByRole('button', { name: '규칙 저장' }).click();
    await expect(page.locator('form').getByRole('alert')).toContainText('헷갈리기 쉬운 이름에 적은 이름은 틀리기 쉬운 표기로 넣을 수 없습니다: 김민서');
    expect(JSON.parse(app.db.prepare('SELECT rules FROM voice_settings').get().rules).nouns[0].wrong).toEqual([
      '포스티디',
      'Posteddy',
    ]);

    // Turning off both media sources hides stock search and AI image generation in card news.
    await page.getByLabel('틀리기 쉬운 표기 (한 줄에 하나)').fill('포스티디');
    await page.getByLabel('무료 이미지 (Pexels·Pixabay·Unsplash)').uncheck();
    await page.getByLabel('AI 생성 이미지').uncheck();
    await page.getByRole('button', { name: '규칙 저장' }).click();
    await expect(page.getByText('브랜드 규칙을 저장했습니다.')).toBeVisible();
    expect(JSON.parse(app.db.prepare('SELECT rules FROM voice_settings').get().rules).sources).toEqual({
      stock: false,
      ai: false,
    });
    await page.goto(url + '/#carousels');
    await page.getByRole('button', { name: '빈 카드로 시작' }).click();
    await page.getByText('스톡 사진 선택', { exact: true }).click();
    await expect(page.getByText('브랜드 규칙에서 끈 출처예요. 무료 이미지 출처를 켜야')).toBeVisible();
    await page.getByText('AI 이미지와 참고 템플릿', { exact: true }).click();
    await expect(page.locator('[data-ai-image-provider]')).toHaveText(
      '브랜드 규칙에서 AI 생성 출처를 꺼서 이미지를 만들 수 없습니다.',
    );
    await expect(page.getByRole('button', { name: '현재 장 이미지 생성' })).toBeHidden();

    // Rules from another workspace fill the form, and apply only after saving.
    const user = (await (await page.request.get(url + '/api/session')).json()).user.id;
    app.db.prepare("INSERT INTO workspaces VALUES('second','둘째 브랜드')").run();
    app.db.prepare("INSERT INTO members VALUES('second',?,'owner')").run(user);
    app.db
      .prepare("INSERT INTO voice_settings(workspace_id,locales,terms,version,rules) VALUES('second','[]',?,1,?)")
      .run(JSON.stringify(['과장 표현']), JSON.stringify({ phrases: [{ text: '둘째 고지', at: 'every', languages: [] }] }));
    await page.goto(url + '/#personas');
    await page.getByRole('button', { name: '브랜드 규칙' }).click();
    await page.getByLabel('가져올 워크스페이스').selectOption({ label: '둘째 브랜드' });
    page.once('dialog', (d) => d.accept());
    await page.getByRole('button', { name: '다른 워크스페이스에서 가져오기' }).click();
    await expect(page.getByLabel('금칙어 (한 줄에 한 표현)')).toHaveValue('과장 표현');
    await expect(page.getByLabel('문구', { exact: true })).toHaveValue('둘째 고지');
    expect(JSON.parse(app.db.prepare("SELECT terms FROM voice_settings WHERE workspace_id<>'second'").get().terms)).toEqual([]);
    await page.getByRole('button', { name: '규칙 저장' }).click();
    await expect(page.getByText('브랜드 규칙을 저장했습니다.')).toBeVisible();
    expect(JSON.parse(app.db.prepare("SELECT terms FROM voice_settings WHERE workspace_id<>'second'").get().terms)).toEqual([
      '과장 표현',
    ]);
  } finally {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
