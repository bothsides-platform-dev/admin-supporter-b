import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DocsChatTranscript } from '../DocsChatTranscript';
import { safeListReturnTo } from '@/lib/admin-return-to';

it('shows both speakers, full multiline content and KST while escaping user-authored markup', () => {
  const html = renderToStaticMarkup(<DocsChatTranscript turns={[{
    id: '10000000-0000-4000-8000-000000000001', question: '<script>alert(1)</script>\n수수료 질문',
    answer: '첫 안내\n\n' + '긴 답변 '.repeat(300), mode: 'answer', kbVersion: 'pg-v6', policyVersion: 'chat-1.0',
    documentContext: 'articles/pg-preparation', createdAt: Date.parse('2026-12-01T15:00:00Z') / 1000,
  }]} />);
  expect(html).toContain('방문자'); expect(html).toContain('모아');
  expect(html).toContain('&lt;script&gt;'); expect(html).not.toContain('<script>');
  expect(html).toContain('2026. 12. 02. 00:00:00');
  expect(html).toContain('긴 답변 '.repeat(300));
  expect(html).toContain('https://docs.support-b.com/articles/pg-preparation');
});

it('returns to the filtered list but rejects off-site return links', () => {
  expect(safeListReturnTo('/docs-chat?q=정산&page=2', '/docs-chat')).toBe('/docs-chat?q=%EC%A0%95%EC%82%B0&page=2');
  expect(safeListReturnTo('https://evil.test/docs-chat', '/docs-chat')).toBe('/docs-chat');
  expect(safeListReturnTo('/docs-chat-other', '/docs-chat')).toBe('/docs-chat');
});
