import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server/app.js';

test('connect one LinkedIn Page and send its library PDF from the composer', async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), 'linkedin-studio-'));
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF');
  const outgoing = [],
    comments = [];
  const request = async (raw, opts) => {
    const u = new URL(raw);
    if (u.pathname === '/oauth/v2/accessToken') return Response.json({ access_token: 'fixture' });
    if (u.pathname === '/rest/organizationsLookup')
      return Response.json({ results: { 100: { id: 100, localizedName: '서울 출판사' } } });
    if (u.pathname === '/rest/organizationAcls')
      return Response.json({
        elements: [
          { state: 'APPROVED', role: 'ADMINISTRATOR', organizationTarget: 'urn:li:organization:100' },
        ],
      });
    if (u.pathname === '/rest/documents')
      return Response.json({
        value: { document: 'urn:li:document:1000', uploadUrl: 'https://www.linkedin.com/upload/1000' },
      });
    if (u.pathname === '/upload/1000') {
      expect(Buffer.from(await opts.body.arrayBuffer())).toEqual(pdf);
      return new Response(null, { status: 201 });
    }
    if (u.pathname.startsWith('/rest/socialActions/')) {
      comments.push({ on: decodeURIComponent(u.pathname.split('/')[3]), ...JSON.parse(opts.body) });
      return new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:comment:7' } });
    }
    if (u.pathname === '/rest/posts') {
      outgoing.push(JSON.parse(opts.body));
      return new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:990' } });
    }
    throw Error('Unexpected request ' + u.pathname);
  };
  const app = createApp({
    dataDir: dir,
    env: { LINKEDIN_ORGANIZATIONS: '1', LINKEDIN_CLIENT_ID: 'local', LINKEDIN_CLIENT_SECRET: 'local' },
    origin: 'http://127.0.0.1:0',
    request,
  });
  try {
    app.server.listen(0, '127.0.0.1');
    await once(app.server, 'listening');
    const url = 'http://127.0.0.1:' + app.server.address().port;
    expect(
      (
        await page.request.post(url + '/api/register', {
          data: { name: '편집팀', email: 'linkedin@local.test', password: 'fixture-pass-1234' },
        })
      ).ok(),
    ).toBeTruthy();
    await page.route('https://www.linkedin.com/oauth/v2/authorization?**', async (route) => {
      const redirect = new URL(route.request().url());
      expect(redirect.searchParams.get('scope')).toBe('rw_organization_admin w_organization_social');
      await route.fulfill({
        status: 302,
        headers: {
          location: url + '/oauth/linkedin/callback?code=ok&state=' + redirect.searchParams.get('state'),
        },
      });
    });
    await page.goto(url + '/#accounts');
    await page.getByLabel('LinkedIn 회사 페이지 주소 또는 ID').fill('100');
    await page.getByRole('button', { name: '회사 페이지 연결', exact: true }).click();
    await expect(page.getByText('서울 출판사', { exact: true })).toBeVisible();
    const asset = await page.request.post(url + '/api/media', {
      data: pdf,
      headers: { 'Content-Type': 'application/pdf', 'X-File-Name': 'report.pdf' },
    });
    expect(asset.ok()).toBeTruthy();
    await page.locator('nav a[href="#studio"]').click();
    await page
      .getByRole('button', { name: 'LinkedIn · 서울 출판사 (회사 페이지)', exact: true })
      .click();
    await page.getByLabel('공통 원고', { exact: true }).fill('월간 출판 보고서');
    await page.getByLabel('라이브러리에서 첨부').selectOption({ label: 'report.pdf' });
    await expect(
      page.locator('.post-preview-card').getByRole('link', { name: 'report.pdf' }),
    ).toBeVisible();
    await page.getByLabel('LinkedIn 첫 댓글').fill('전체 보고서는 첨부 PDF를 확인하세요.');
    await page.getByRole('button', { name: '지금 발행', exact: true }).click();
    await expect(page.getByRole('heading', { name: '게시물', exact: true })).toBeVisible();
    expect(await app.runDue()).toBeTruthy();
    expect(outgoing).toHaveLength(1);
    expect(outgoing[0].author).toBe('urn:li:organization:100');
    expect(outgoing[0].content.media.title).toBe('report.pdf');
    expect(await app.runFirstComments()).toBeTruthy();
    expect(comments).toEqual([
      {
        on: 'urn:li:share:990',
        actor: 'urn:li:organization:100',
        object: 'urn:li:share:990',
        message: { text: '전체 보고서는 첨부 PDF를 확인하세요.' },
      },
    ]);
    await page.locator('nav a[href="#accounts"]').click();
    await expect(page.getByText(/발행 완료.*urn:li:share:990/)).toBeVisible();
    await expect(page.getByText('첫 댓글 게시됨 · urn:li:comment:7')).toBeVisible();
  } finally {
    app.server.closeAllConnections();
    await new Promise((done) => app.server.close(done));
    app.close();
    await rm(dir, { recursive: true, force: true });
  }
});
