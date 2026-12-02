import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getDocsChat, listDocsChats } from '../docsChat';

const permission = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth/admin-session', () => ({ requireAdminPermission: permission }));
const fetchMock = vi.fn();
const id = 'a'.repeat(64);
beforeEach(() => {
  permission.mockReset().mockResolvedValue({ role: 'super_admin' });
  fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock);
  vi.stubEnv('DOCS_CHAT_READ_TOKEN', 'b'.repeat(64));
  vi.stubEnv('DOCS_CHAT_ORIGIN', 'https://docs.support-b.com');
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('checks permission before configuration, identifier validation or any network request', async () => {
  permission.mockRejectedValue(new Error('PermissionDenied'));
  await expect(listDocsChats()).rejects.toThrow('PermissionDenied');
  await expect(getDocsChat('invalid')).rejects.toThrow('PermissionDenied');
  expect(permission).toHaveBeenCalledWith('data.view');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('uses server credentials, uncached requests, a timeout and no redirects', async () => {
  fetchMock.mockResolvedValue(Response.json({ rows: [], total: 0, page: 1 }));
  expect((await listDocsChats({ q: ' 수수료 & 정산 ', from: '2026-12-01', to: '2026-12-02', sort: 'oldest', page: '2' })).state).toBe('ready');
  const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
  expect(url.origin).toBe('https://docs.support-b.com');
  expect(url.pathname).toBe('/api/internal/chat-history');
  expect(Object.fromEntries(url.searchParams)).toEqual({ q: '수수료 & 정산', from: '2026-12-01', to: '2026-12-02', sort: 'oldest', page: '2' });
  expect(url.toString()).not.toContain('b'.repeat(64));
  expect(init).toMatchObject({ cache: 'no-store', redirect: 'error', headers: { Authorization: `Bearer ${'b'.repeat(64)}` } });
  expect(init.signal).toBeInstanceOf(AbortSignal);
});

it('distinguishes no configuration, no conversations, unavailable API and expired conversation', async () => {
  vi.stubEnv('DOCS_CHAT_READ_TOKEN', '');
  expect((await listDocsChats()).state).toBe('unconfigured');
  expect(fetchMock).not.toHaveBeenCalled();
  vi.stubEnv('DOCS_CHAT_READ_TOKEN', 'b'.repeat(64));
  fetchMock.mockResolvedValueOnce(Response.json({ rows: [], total: 0, page: 1 }));
  expect(await listDocsChats()).toEqual({ state: 'ready', data: { rows: [], total: 0, page: 1 } });
  fetchMock.mockResolvedValueOnce(new Response('private error details', { status: 503 }));
  const unavailable = await listDocsChats();
  expect(unavailable.state).toBe('error'); expect(JSON.stringify(unavailable)).not.toContain('private error details');
  fetchMock.mockResolvedValueOnce(Response.json({ error: 'not_found' }, { status: 404 }));
  expect((await getDocsChat(id)).state).toBe('not_found');
});

it('rejects invalid IDs, insecure destinations and malformed upstream content', async () => {
  expect((await getDocsChat('../api')).state).toBe('not_found');
  expect(fetchMock).not.toHaveBeenCalled();
  vi.stubEnv('DOCS_CHAT_ORIGIN', 'http://docs.support-b.com');
  expect((await listDocsChats()).state).toBe('error'); expect(fetchMock).not.toHaveBeenCalled();
  vi.stubEnv('DOCS_CHAT_ORIGIN', 'https://docs.support-b.com');
  fetchMock.mockResolvedValueOnce(Response.json({ rows: [{ question: 'unexpected raw response' }], total: 1, page: 1 }));
  expect((await listDocsChats()).state).toBe('error');
});

it('reads a complete typed transcript page without exposing unknown upstream fields', async () => {
  const data = { id, startedAt: 1796000000, lastMessageAt: 1796000050, page: 2, total: 26, turns: [{
    id: '10000000-0000-4000-8000-000000000001', question: '정산 일정이 궁금해요', answer: '계약 조건을 확인해 주세요.',
    mode: 'answer', kbVersion: 'pg-v6', policyVersion: 'chat-1.0', documentContext: 'articles/pg-preparation', createdAt: 1796000050,
  }] };
  fetchMock.mockResolvedValueOnce(Response.json({ ...data, sessionSecret: 'must-not-leave-server' }));
  expect(await getDocsChat(id, '2')).toEqual({ state: 'ready', data });
  expect(fetchMock.mock.calls[0][0].searchParams.get('page')).toBe('2');
});
