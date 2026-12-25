import { expect, it, vi } from 'vitest';
import type { OutboxEntry } from '@/lib/server/outbox/types';

const send = vi.hoisted(() => vi.fn().mockResolvedValue({ data: { id: 'provider-1' }, error: null }));
vi.mock('resend', () => ({ Resend: class { emails = { send }; } }));
import { ResendSender } from '../resend';

it('같은 메일을 다시 보내도 한 번만 전달되도록 메일 id 를 멱등 키로 보낸다', async () => {
  vi.stubEnv('RESEND_API_KEY', 'test-key');
  const entry = { id: 'entry-1', event: 'workspace.approved', to: 'member@example.test', subject: '승인', html: '승인' } as OutboxEntry;
  expect(await ResendSender(entry)).toEqual({ ok: true });
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: entry.to }), { idempotencyKey: 'entry-1' });
  vi.unstubAllEnvs();
});
