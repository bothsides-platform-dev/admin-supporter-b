import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { marketingMcp } from '../server/mcp.js';

test('MCP session lists tools, saves an actual draft payload and reports upstream failures', async () => {
  const saves = [];
  const unplacedPhrases = [{ at: 'every', text: '안'.repeat(80), place: '모든 장', index: null }];
  const server = marketingMcp(async (path, method, body) => {
    if (path === '/api/posts' && method === 'POST') {
      saves.push(body);
      return { id: 'saved' };
    }
    if (path === '/api/carousels/generate') return { title: '카드', slides: [{ heading: '첫 장' }], unplacedPhrases };
    if (path === '/api/carousels' && method === 'POST') return { ...body, id: 'card' };
    throw new Error('워크스페이스 접근이 거부되었습니다.');
  });
  const client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  try {
    assert.ok((await client.listTools()).tools.some((t) => t.name === 'schedule_post'));
    const result = await client.callTool({ name: 'create_draft', arguments: { text: '이번 주 소식' } });
    assert.equal(JSON.parse(result.content[0].text).id, 'saved');
    assert.deepEqual(saves, [{ text: '이번 주 소식', status: 'draft', targets: [] }]);
    const carousel = await client.callTool({ name: 'create_carousel', arguments: { source: '카드' } });
    assert.deepEqual(JSON.parse(carousel.content[0].text), { id: 'card', title: '카드', slideCount: 1, unplacedPhrases });
    assert.equal((await client.callTool({ name: 'list_posts', arguments: {} })).isError, true);
  } finally {
    await client.close();
    await server.close();
  }
});
