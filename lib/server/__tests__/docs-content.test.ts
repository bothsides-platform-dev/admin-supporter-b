import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const permission = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth/admin-session', () => ({ requireAdminPermission: permission }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const { readDocsState, saveDocsArticle } = await import('../docs-content');
const { saveDocsArticleAction, uploadDocsImageAction } = await import('../actions/admin/docsContent');

const token = 'd'.repeat(64);
const adminUserId = '3f1c2a4b-5d6e-4f70-8a9b-0c1d2e3f4a5b';
const fetchMock = vi.fn();
const article = { title: '제목', summary: '요약', body: '본문', published: '2026-12-01', updated: '2026-12-01', reviewed: '2026-12-01',
  sources: [], relatedTerms: [], relatedArticles: [], draft: true, faq: [{ question: 'q', answer: 'a' }], futureField: 1 };
beforeEach(() => {
  permission.mockReset().mockResolvedValue({ adminId: 'admin@example.com', adminUserId, role: 'super_admin' });
  fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('DOCS_CONTENT_TOKEN', token);
  vi.stubEnv('DOCS_ORIGIN', 'https://docs.support-b.com');
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('키가 없거나 https가 아니면 요청하지 않고 설정 안내를 돌려준다', async () => {
  vi.stubEnv('DOCS_CONTENT_TOKEN', '');
  expect(await readDocsState()).toMatchObject({ ok: false, status: 503 });
  vi.stubEnv('DOCS_CONTENT_TOKEN', token);
  vi.stubEnv('DOCS_ORIGIN', 'http://docs.support-b.com');
  expect(await readDocsState()).toMatchObject({ ok: false, status: 503 });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('조회는 서버 키·no-store·리다이렉트 거부로 보내고 행위자 헤더를 붙이지 않는다', async () => {
  fetchMock.mockResolvedValue(Response.json({ articles: [], authors: [], terms: [] }));
  expect(await readDocsState()).toMatchObject({ ok: true });
  const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
  expect(url.toString()).toBe('https://docs.support-b.com/api/internal/content/state');
  expect(init).toMatchObject({ method: 'GET', cache: 'no-store', redirect: 'error', headers: { Authorization: `Bearer ${token}` } });
  expect(init.headers).not.toHaveProperty('X-Admin-Actor');
});

it('저장은 관리자 ID를 행위자로 보내고 모르는 원고 필드도 지우지 않는다', async () => {
  fetchMock.mockResolvedValue(Response.json({ commit: 'abc', message: '초안을 저장했어요.' }));
  await saveDocsArticle(adminUserId, { slug: 'guide', publishedSha: null, draftSha: null, action: 'draft', data: article });
  const [, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
  expect(init).toMatchObject({ method: 'POST', headers: { 'X-Admin-Actor': adminUserId, 'Content-Type': 'application/json' } });
  expect(JSON.parse(init.body as string).data).toEqual(article);
});

it('docs의 한국어 오류와 충돌(409)을 그대로 전달하고, 영어·원문 오류는 일반 문구로 바꾼다', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ error: '다른 관리자가 먼저 수정했어요.' }, { status: 409 }));
  expect(await saveDocsArticleAction({ slug: 'guide', publishedSha: 'a', draftSha: null, action: 'publish', data: article }))
    .toEqual({ ok: false, message: '다른 관리자가 먼저 수정했어요.', conflict: true });
  fetchMock.mockResolvedValueOnce(Response.json({ error: 'stack trace with secret' }, { status: 500 }));
  expect(await saveDocsArticleAction({ slug: 'guide', publishedSha: 'a', draftSha: null, action: 'publish', data: article }))
    .toMatchObject({ ok: false, message: expect.not.stringContaining('secret') });
  fetchMock.mockRejectedValueOnce(new Error('network'));
  expect(await saveDocsArticleAction({ slug: 'guide', publishedSha: 'a', draftSha: null, action: 'draft', data: article })).toMatchObject({ ok: false });
});

it('권한과 입력 모양을 docs 호출 전에 확인한다', async () => {
  expect(await saveDocsArticleAction({ slug: 'Bad Slug', publishedSha: null, draftSha: null, action: 'draft', data: article })).toMatchObject({ ok: false });
  permission.mockRejectedValueOnce(new Error('PermissionDenied'));
  await expect(saveDocsArticleAction({ slug: 'guide', publishedSha: null, draftSha: null, action: 'draft', data: article })).rejects.toThrow('PermissionDenied');
  expect(permission).toHaveBeenCalledWith('docs.edit');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('이미지는 형식·크기를 먼저 확인하고 docs가 준 업로드 경로만 받아들인다', async () => {
  const form = (file: File) => { const data = new FormData(); data.set('file', file); return data; };
  expect(await uploadDocsImageAction(form(new File(['x'], 'a.svg', { type: 'image/svg+xml' })))).toMatchObject({ ok: false });
  expect(fetchMock).not.toHaveBeenCalled();
  const url = '/uploads/0b7a2a3e-1c2d-4e5f-8a9b-0c1d2e3f4a5b.png';
  fetchMock.mockResolvedValueOnce(Response.json({ url, commit: 'abc' }));
  expect(await uploadDocsImageAction(form(new File([new Uint8Array([0x89, 0x50])], 'a.png', { type: 'image/png' })))).toEqual({ ok: true, url });
  fetchMock.mockResolvedValueOnce(Response.json({ url: 'https://evil.example/x.png', commit: 'abc' }));
  expect(await uploadDocsImageAction(form(new File([new Uint8Array([0x89])], 'a.png', { type: 'image/png' })))).toMatchObject({ ok: false });
});
