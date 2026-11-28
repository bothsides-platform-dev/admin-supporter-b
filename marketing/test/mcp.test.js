import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { marketingMcp } from '../server/mcp.js';

test('MCP session lists tools, saves an actual draft payload and reports upstream failures', async () => {
  const saves = [];
  const server = marketingMcp(async (path, method, body) => {
    if (path === '/api/posts' && method === 'POST') {
      saves.push(body);
      return { id: 'saved' };
    }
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
    assert.equal((await client.callTool({ name: 'list_posts', arguments: {} })).isError, true);
  } finally {
    await client.close();
    await server.close();
  }
});
