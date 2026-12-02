import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { pathToFileURL } from 'node:url';

const target = z.object({
  channel: z.enum(['threads', 'linkedin', 'x', 'instagram', 'facebook', 'youtube', 'tiktok']),
  accountId: z.string().optional(),
  text: z.string().optional(),
  media: z
    .array(
      z.object({
        type: z.enum(['image', 'gif', 'video', 'document']),
        url: z.string().url().optional(),
        mediaId: z.string().optional(),
      }),
    )
    .optional(),
  options: z.record(z.union([z.string(), z.boolean()])).optional(),
});
export function marketingMcp(api) {
  const server = new McpServer({ name: 'marketing-workspace', version: '0.1.0' });
  function tool(name, description, inputSchema, run) {
    server.registerTool(name, { description, inputSchema }, async (args) => {
      try {
        return { content: [{ type: 'text', text: JSON.stringify(await run(args)) }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error.message }] };
      }
    });
  }
  tool('list_accounts', '연결된 발행 계정 목록', {}, () => api('/api/accounts'));
  tool('list_posts', '초안, 예약, 발행 결과 목록', {}, () => api('/api/posts'));
  tool(
    'create_draft',
    '게시물 임시 저장',
    {
      title: z.string().optional(),
      text: z.string(),
      targets: z.array(target).default([]),
      requestId: z.string().optional(),
    },
    (body) => api('/api/posts', 'POST', { ...body, status: 'draft' }),
  );
  tool(
    'schedule_post',
    '연결 계정에 초안을 예약합니다. 시간대가 포함된 ISO 시각이 필요합니다.',
    {
      id: z.string(),
      version: z.number().int(),
      scheduledAt: z.string().datetime({ offset: true }),
      targets: z.array(target).min(1),
    },
    ({ id, ...body }) =>
      api('/api/posts/' + encodeURIComponent(id), 'PATCH', { ...body, status: 'scheduled' }),
  );
  tool(
    'publish_post',
    '저장된 게시물을 지정한 소셜 계정으로 지금 발행 요청합니다. 승인 정책이 있으면 검토 대기열에 들어갑니다.',
    { id: z.string(), version: z.number().int(), targets: z.array(target).min(1) },
    ({ id, ...body }) =>
      api('/api/posts/' + encodeURIComponent(id), 'PATCH', {
        ...body,
        status: 'scheduled',
        publishNow: true,
      }),
  );
  tool(
    'cancel_schedule',
    '예약 한 건을 취소하고 초안으로 보관합니다.',
    { id: z.string(), version: z.number().int() },
    ({ id, version }) =>
      api('/api/posts/' + encodeURIComponent(id), 'PATCH', { status: 'draft', version }),
  );
  tool(
    'create_carousel',
    '원문을 카드뉴스 여러 장으로 만들고 워크스페이스에 저장합니다.',
    { source: z.string(), mode: z.enum(['text', 'ai']).default('text') },
    async (args) => {
      const deck = await api('/api/carousels/generate', 'POST', args);
      const saved = await api('/api/carousels', 'POST', deck);
      return {
        id: saved.id, title: saved.title, slideCount: saved.slides.length,
        ...(deck.unplacedPhrases?.length && { unplacedPhrases: deck.unplacedPhrases }),
      };
    },
  );
  tool(
    'read_analytics',
    '워크스페이스 성과와 직전 기간 비교를 조회합니다.',
    { from: z.string().date().optional(), to: z.string().date().optional() },
    (args) => api('/api/analytics?' + new URLSearchParams(args)),
  );
  tool('list_publish_results', '채널이 반환한 발행 식별자와 실패 결과를 조회합니다.', {}, () =>
    api('/api/deliveries'),
  );
  return server;
}

export function remoteApi(origin, key) {
  const base = new URL(origin);
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  return async (path, method = 'GET', body) => {
    const response = await fetch(new URL('.' + path, base), {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(100000),
      headers: {
        Authorization: 'Bearer ' + key,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '워크스페이스 요청에 실패했습니다.');
    return result;
  };
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (!process.env.WORKSPACE_API_KEY) throw new Error('WORKSPACE_API_KEY가 필요합니다.');
  const origin = new URL(process.env.WORKSPACE_URL || 'http://localhost:4317');
  if (
    origin.protocol !== 'https:' &&
    !(origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))
  )
    throw new Error('원격 워크스페이스는 HTTPS 주소를 입력하세요.');
  await marketingMcp(remoteApi(origin, process.env.WORKSPACE_API_KEY)).connect(
    new StdioServerTransport(),
  );
}
