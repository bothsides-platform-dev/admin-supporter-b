import { z } from 'zod';
import { requireAdminPermission } from '@/lib/auth/admin-session';
import { pageNumber, type ListParams } from '@/lib/admin-list';

const id = z.string().regex(/^[a-f0-9]{64}$/);
const timestamp = z.number().int().nonnegative().max(9999999999);
const summary = z.object({ id, turnCount: z.number().int().positive(), startedAt: timestamp, lastMessageAt: timestamp, firstQuestion: z.string().max(2000) });
const pagination = { total: z.number().int().nonnegative(), page: z.number().int().positive() };
const listSchema = z.object({ rows: z.array(summary).max(25), ...pagination });
const detailSchema = z.object({
  id, startedAt: timestamp, lastMessageAt: timestamp, ...pagination,
  turns: z.array(z.object({
    id: z.uuid(), question: z.string().max(2000), answer: z.string().max(24000),
    mode: z.enum(['answer', 'clarify', 'partial', 'abstain', 'blocked', 'unavailable', 'general']),
    kbVersion: z.string().max(80), policyVersion: z.string().max(80),
    documentContext: z.string().regex(/^(?:articles|glossary)\/[a-z0-9][a-z0-9-]{0,79}$/).nullable(), createdAt: timestamp,
  })).max(25),
});
export type DocsChatDetail = z.infer<typeof detailSchema>;
export type DocsChatResult<T> = { state: 'ready'; data: T } | { state: 'unconfigured' | 'error'; message: string } | { state: 'not_found' };

async function readHistory<T>(params: URLSearchParams, schema: z.ZodType<T>): Promise<DocsChatResult<T>> {
  const token = process.env.DOCS_CHAT_READ_TOKEN;
  if (!token) return { state: 'unconfigured', message: '문서 사이트의 대화 기록 연결이 아직 설정되지 않았어요. 연결 후 새로 기록된 대화를 확인할 수 있어요.' };
  try {
    const origin = new URL(process.env.DOCS_CHAT_ORIGIN ?? 'https://docs.support-b.com');
    if (origin.protocol !== 'https:' || origin.username || origin.password || !/^[a-f0-9]{64}$/i.test(token)) throw new Error('configuration');
    const url = new URL('/api/internal/chat-history', origin);
    url.search = params.toString();
    const response = await fetch(url, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000), headers: { Authorization: `Bearer ${token}` } });
    if (response.status === 404 && params.has('id') && (await response.json()).error === 'not_found') return { state: 'not_found' };
    if (!response.ok) throw new Error('upstream');
    return { state: 'ready', data: schema.parse(await response.json()) };
  } catch {
    // Responses and raw errors can contain transcript text or credentials.
    return { state: 'error', message: '대화 기록을 불러오지 못했어요. 잠시 후 다시 시도해 주세요. 계속되면 문서 사이트의 조회 API와 연결 설정을 확인해 주세요.' };
  }
}

export async function listDocsChats(params: ListParams = {}) {
  await requireAdminPermission('data.view');
  const query = new URLSearchParams({ page: String(pageNumber(params.page)), sort: params.sort === 'oldest' ? 'oldest' : 'newest' });
  if (typeof params.q === 'string' && params.q.trim()) query.set('q', params.q.trim().slice(0, 200));
  for (const key of ['from', 'to'] as const) {
    const value = params[key];
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00+09:00`))) query.set(key, value);
  }
  return readHistory(query, listSchema);
}

export async function getDocsChat(conversationId: string, page?: string): Promise<DocsChatResult<DocsChatDetail>> {
  await requireAdminPermission('data.view');
  if (!id.safeParse(conversationId).success) return { state: 'not_found' };
  return readHistory(new URLSearchParams({ id: conversationId, page: String(pageNumber(page)) }), detailSchema);
}
