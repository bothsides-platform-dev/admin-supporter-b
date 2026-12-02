import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';

async function withWorkspace(page, run, modelReply) {
  const dir = await mkdtemp(join(tmpdir(), 'required-phrases-web-'));
  const app = createApp({
    dataDir: dir,
    origin: 'http://127.0.0.1:0',
    env: modelReply ? { AI_API_KEY: 'fixture', AI_MODEL: 'writer' } : {},
    request: async (url) => {
      if (modelReply && url.endsWith('/chat/completions')) {
        return Response.json({ choices: [{ message: { content: JSON.stringify(modelReply) } }] });
      }
      throw Error('No external request is expected');
    },
  });
  try {
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    const url = 'http://127.0.0.1:' + app.server.address().port;
    expect(
      (
        await page.request.post(url + '/api/register', {
          data: { name: 'phrases', email: 'phrases@local.test', password: 'fixture-667788' },
        })
      ).ok(),
    ).toBeTruthy();
    const ws = (await (await page.request.get(url + '/api/session')).json()).workspaces[0].id;
    await run({ app, url, ws });
  } finally {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('brand phrases are placed in new card news and confirmed before download and render', async ({ page }) => {
  await withWorkspace(page, async ({ app, url, ws }) => {
    expect(
      (
        await page.request.put(url + '/api/personas/settings', {
          headers: { 'x-workspace-id': ws },
          data: {
            version: 0,
            terms: [],
            locales: [],
            phrases: [
              { text: '(주)온에어', at: 'cover', languages: [] },
              { text: '문의 1588-0000', at: 'closing', languages: [] },
              { text: '광고 포함', at: 'every', languages: [] },
              { text: '#온에어', at: 'caption', languages: [] },
            ],
          },
        })
      ).ok(),
    ).toBeTruthy();

    // A new deck from text already has the phrases, so nothing is reported.
    await page.goto(url + '/#carousels');
    await page.locator('[data-source]').fill('첫 장\n반갑습니다\n\n둘째 장\n자세한 내용');
    await page.getByRole('button', { name: '원문으로 시작' }).click();
    const phrases = page.locator('[data-phrases]');
    await expect(page.locator('[data-key="body"]')).toHaveValue('반갑습니다\n(주)온에어');
    await expect(page.locator('[data-design="footer"]')).toHaveValue('광고 포함');
    await expect(phrases).toBeHidden();

    // Removing the cover phrase is reported and asked about before anything is downloaded.
    await page.locator('[data-key="body"]').fill('반갑습니다');
    await expect(phrases).toContainText('필수 문구 1개를 확인하세요');
    await page.getByRole('button', { name: '2장', exact: true }).click();
    await page.getByRole('button', { name: '"(주)온에어" · 표지에서 빠졌어요' }).click();
    await expect(page.getByRole('button', { name: '1장', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const dialog = page.getByRole('dialog', { name: '필수 문구를 확인해 주세요' });
    let downloads = 0;
    page.on('download', () => downloads++);
    await page.getByRole('button', { name: 'PNG 묶음 ZIP' }).click();
    await expect(dialog).toContainText('"(주)온에어" · 표지에서 빠졌어요');
    await dialog.getByRole('button', { name: '돌아가서 고치기' }).click();
    await expect(dialog).toHaveCount(0);
    expect(downloads).toBe(0);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'PNG 묶음 ZIP' }).click();
    await dialog.getByRole('button', { name: '그래도 내려받기' }).click();
    expect((await download).suggestedFilename()).toMatch(/\.zip$/);
    await page.getByRole('button', { name: 'PDF' }).click();
    await expect(dialog.getByRole('button', { name: '그래도 내려받기' })).toBeVisible();
    await dialog.getByRole('button', { name: '돌아가서 고치기' }).click();
    // Making a post asks the same question, and the caption phrase ends the post text.
    await page.getByRole('button', { name: '게시물로 사용' }).click();
    await dialog.getByRole('button', { name: '그래도 게시물 만들기' }).click();
    await expect(page.getByLabel('공통 원고')).toHaveValue('첫 장\n\n#온에어');

    // Scene videos: an empty new edit is missing the cover and closing phrases.
    await page.goto(url + '/#videos');
    await page.getByRole('button', { name: '대본으로 영상 만들기' }).click();
    const scenePhrases = page.locator('[data-scene-view] [data-phrases]');
    await expect(scenePhrases).toContainText('필수 문구 2개를 확인하세요');
    await page.locator('[data-field=text]').fill('(주)온에어 문의 1588-0000');
    await expect(scenePhrases).toBeHidden();
    await page.locator('[data-field=text]').fill('(주)온에어');
    await page.getByRole('button', { name: /세로 MP4 내보내기/ }).click();
    await expect(dialog).toContainText('"문의 1588-0000" · 마무리에서 빠졌어요');
    await dialog.getByRole('button', { name: '돌아가서 고치기' }).click();
    expect(app.db.prepare('SELECT count(*) n FROM video_projects').get().n).toBe(0);
  });
});

test('a deck keeps whole footer phrases and warns in its saved language before export', async ({ page }) => {
  await withWorkspace(page, async ({ url, ws }) => {
    const headers = { 'x-workspace-id': ws };
    expect((await page.request.put(url + '/api/brand', { headers, data: { language: '영어' } })).ok()).toBe(true);
    const longPhrases = ['X', 'Y', 'Z'].map(letter => letter.repeat(80));
    const phrases = ['Notice', ...longPhrases].map((text, i) => ({
      text: '기본 안내 ' + i, at: 'every', languages: [{ language: '영어', text }],
    }));
    const settings = await page.request.put(url + '/api/personas/settings', {
      headers,
      data: { version: 0, terms: [], locales: [], phrases },
    });
    expect(settings.ok()).toBe(true);

    await page.goto(url + '/#carousels');
    await page.locator('[data-source]').fill('표지\n소개합니다\n\n마무리\n감사합니다');
    await page.getByRole('button', { name: '원문으로 시작' }).click();
    await expect(page.locator('[data-key="body"]')).toHaveValue('소개합니다');
    const footer = await page.locator('[data-design="footer"]').inputValue();
    expect(footer).toContain('Notice');
    const omitted = longPhrases.filter(text => !footer.includes(text));
    expect(omitted.length).toBeGreaterThan(0);
    const warnings = page.locator('[data-phrases]');
    for (const text of omitted) {
      expect(footer).not.toContain(text[0]);
      await expect(warnings).toContainText(`"${text}" · 모든 장에서 빠졌어요`);
    }

    await page.getByRole('button', { name: '저장', exact: true }).click();
    await expect(page.locator('[data-status]')).toHaveText('저장됨');
    await page.reload();
    // The saved deck keeps its language even if another editor adds a brand rule.
    await expect(page.locator('[data-record]')).toBeVisible();
    const added = { at: 'closing', text: '새 고지', languages: [{ language: '영어', text: 'New notice' }] };
    expect((await page.request.put(url + '/api/personas/settings', {
      headers, data: { version: 1, terms: [], locales: [], phrases: [...phrases, added] },
    })).ok()).toBe(true);
    await page.locator('[data-record]').filter({ hasText: '표지' }).click();
    for (const text of omitted) await expect(warnings).toContainText(text);
    await expect(warnings).toContainText('"New notice" · 마무리에서 빠졌어요');
    await page.getByRole('button', { name: 'PNG 묶음 ZIP' }).click();
    const dialog = page.getByRole('dialog', { name: '필수 문구를 확인해 주세요' });
    for (const text of omitted) await expect(dialog).toContainText(text);
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: '그래도 내려받기' }).click();
    expect((await download).suggestedFilename()).toMatch(/\.zip$/);
  });
});

test('a planned video keeps its cover warnings and CTA through editing, reopening and render', async ({ page }) => {
  const modelReply = { title: '새 소식', scenes: [{ text: '처음 원고' }, { text: '마지막 원고' }] };
  await withWorkspace(page, async ({ url, ws }) => {
    const phrases = ['X', 'Y', 'Z'].map(letter => letter.repeat(80));
    const settings = await page.request.put(url + '/api/personas/settings', {
      headers: { 'x-workspace-id': ws },
      data: {
        version: 0, terms: [], locales: [],
        phrases: phrases.map((text, i) => ({
          text: '기본 표지 ' + i, at: 'cover', languages: [{ language: '영어', text }],
        })),
      },
    });
    expect(settings.ok()).toBe(true);

    await page.goto(url + '/#videos');
    await page.getByRole('button', { name: '대본으로 영상 만들기' }).click();
    await page.getByText('AI로 대본 기획', { exact: true }).click();
    await page.locator('[data-plan-source]').fill('우리 매장의 새 소식을 소개합니다.');
    await page.getByLabel('영상 언어').selectOption('영어');
    await page.getByLabel(/안 넣기/).check();
    await page.getByLabel('문구 1').fill('This edit only');
    await page.locator('[data-phrase-at="0"]').selectOption('first');
    await page.getByLabel('CTA 문구').fill('Read the menu');
    await page.getByRole('button', { name: /^기획 시작/ }).click();
    await expect(page.locator('[data-status]')).toContainText('장면으로 대본을 만들었습니다');

    const editor = page.locator('[data-scene-view]');
    const textField = editor.locator('[data-field=text]');
    const first = await textField.inputValue();
    expect(first).toContain('This edit only');
    const omitted = phrases.filter(text => !first.includes(text));
    expect(omitted.length).toBeGreaterThan(0);
    const warnings = editor.locator('[data-phrases]');
    for (const text of omitted) {
      expect(first).not.toContain(text[0]);
      await expect(warnings).toContainText(`"${text}" · 표지에서 빠졌어요`);
    }
    const scenes = editor.locator('[data-timeline] button');
    const sceneCount = await scenes.count();
    const sceneTexts = [first];
    for (let i = 1; i < sceneCount; i++) {
      await scenes.nth(i).click();
      const text = await textField.inputValue();
      sceneTexts.push(text);
      for (const phrase of omitted) expect(text).not.toContain(phrase);
    }
    expect(sceneTexts.join('\n')).toContain('처음 원고');
    await expect(textField).toHaveValue('마지막 원고\nRead the menu');
    await textField.fill('마지막 원고');
    await expect(warnings).toContainText('"Read the menu" · 마무리에서 빠졌어요');
    await page.getByRole('button', { name: '편집본 저장' }).click();
    await expect(page.locator('[data-status]')).toHaveText('편집본을 저장했습니다.');
    await page.reload();
    await page.getByRole('button', { name: '대본으로 영상 만들기' }).click();
    await page.getByLabel('저장한 편집본').selectOption({ label: '새 소식' });
    await expect(textField).toHaveValue(first);
    await expect(warnings).toContainText('"Read the menu" · 마무리에서 빠졌어요');

    await page.getByRole('button', { name: /세로 MP4 내보내기/ }).click();
    const dialog = page.getByRole('dialog', { name: '필수 문구를 확인해 주세요' });
    await expect(dialog).toContainText(omitted[0]);
    await expect(dialog.getByRole('button', { name: '그래도 렌더' })).toBeVisible();
    await dialog.getByRole('button', { name: '돌아가서 고치기' }).click();
    await scenes.first().click();
    await textField.fill(omitted[0]);
    await expect(warnings).not.toContainText(omitted[0]);
    await expect(warnings).toContainText('"This edit only" · 표지에서 빠졌어요');
    await page.getByRole('button', { name: /세로 MP4 내보내기/ }).click();
    await dialog.getByRole('button', { name: '그래도 렌더' }).click();
    await expect(page.locator('[data-status]')).toHaveText('영상 제작 대기열에 추가했습니다.');
  }, modelReply);
});
