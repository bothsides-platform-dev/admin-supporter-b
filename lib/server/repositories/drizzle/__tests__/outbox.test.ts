import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DrizzleOutboxRepository } from '../outbox';

let client: PGlite;
let outbox: DrizzleOutboxRepository;

beforeEach(async () => {
  client = new PGlite();
  outbox = new DrizzleOutboxRepository(drizzle(client) as never);
  await client.exec(`
    CREATE TABLE outbox_entries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), event text NOT NULL, to_addr text NOT NULL, subject text NOT NULL, html text NOT NULL,
      dedupe_key text, status text NOT NULL DEFAULT 'pending', attempts int NOT NULL DEFAULT 0, max_attempts int NOT NULL DEFAULT 5,
      scheduled_at timestamptz NOT NULL DEFAULT now(), claim_token uuid, claim_expires_at timestamptz, sent_at timestamptz, last_error text,
      provider_message_id text, provider_event text, provider_checked_at timestamptz,
      CHECK ((claim_token IS NULL) = (claim_expires_at IS NULL)));
    CREATE UNIQUE INDEX ON outbox_entries (dedupe_key) WHERE dedupe_key IS NOT NULL;
  `);
});
afterEach(() => client.close());

async function add(event: string, columns: Record<string, unknown> = {}): Promise<string> {
  const row = { event, to_addr: 'member@example.test', subject: event, html: event, scheduled_at: '2026-01-01T00:00:00Z', ...columns };
  const names = Object.keys(row);
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO outbox_entries (${names}) VALUES (${names.map((_, i) => `$${i + 1}`)}) RETURNING id`, Object.values(row));
  return rows[0].id;
}
const read = async (id: string) =>
  (await client.query<Record<string, unknown>>('SELECT *, scheduled_at > now() AS waiting FROM outbox_entries WHERE id = $1', [id])).rows[0];
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

it('관리자 액션이 만든 메일만 보내고 나머지는 bidit 에 남긴다', async () => {
  const own = ['workspace.approved', 'workspace.rejected', 'membership.approved', 'membership.rejected'];
  const others = ['auth.verify', 'rfp.awarded', 'chat.message', 'team_chat.message', 'signing.awaiting_template', 'rfp.consultation'];
  for (const event of [...others, ...own]) await add(event);
  const sender = vi.fn().mockResolvedValue({ ok: true });

  expect(await outbox.flush(sender)).toEqual({ ok: 4, failed: 0 });
  expect(sender.mock.calls.map(([entry]) => entry.event).sort()).toEqual([...own].sort());
  const left = await client.query<{ event: string }>("SELECT event FROM outbox_entries WHERE status = 'pending'");
  expect(left.rows.map((row) => row.event).sort()).toEqual([...others].sort());
});

it('bidit 이 선점한 메일은 건너뛰고 선점이 만료된 메일은 이어받는다', async () => {
  const claimed = await add('workspace.approved', { claim_token: randomUUID(), claim_expires_at: minutes(3) });
  const expired = await add('workspace.approved', { claim_token: randomUUID(), claim_expires_at: minutes(-1) });
  const sender = vi.fn().mockResolvedValue({ ok: true });

  expect(await outbox.flush(sender)).toEqual({ ok: 1, failed: 0 });
  expect(sender).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: expired }));
  expect(await read(claimed)).toMatchObject({ status: 'pending', attempts: 0 });
  expect(await read(expired)).toMatchObject({ status: 'sent', attempts: 1, claim_token: null, claim_expires_at: null });
});

it('보내는 동안 선점을 남겨 다른 실행기가 같은 메일을 가져가지 못한다', async () => {
  const id = await add('membership.approved');
  const second = vi.fn().mockResolvedValue({ ok: true });
  const result = await outbox.flush(async () => {
    expect(await read(id)).toMatchObject({ status: 'pending', claim_token: expect.any(String), claim_expires_at: expect.any(Date) });
    await outbox.flush(second);
    return { ok: true };
  });
  expect(result).toEqual({ ok: 1, failed: 0 });
  expect(second).not.toHaveBeenCalled();
});

it('실패한 메일은 선점을 풀고 나중에 다시 보내며 최대 횟수에 이르면 멈춘다', async () => {
  const retry = await add('workspace.rejected');
  const last = await add('workspace.rejected', { attempts: 4 });
  const sender = vi.fn().mockResolvedValue({ ok: false, error: 'rate_limit' });

  expect(await outbox.flush(sender)).toEqual({ ok: 0, failed: 2 });
  expect(sender).toHaveBeenCalledTimes(2);
  expect(await read(retry)).toMatchObject({ status: 'pending', attempts: 1, last_error: 'rate_limit', claim_token: null, waiting: true });
  expect(await read(last)).toMatchObject({ status: 'failed', attempts: 5, claim_token: null });
});

it('다른 실행기가 이어받은 메일에는 늦은 결과를 적용하지 않는다', async () => {
  const id = await add('workspace.approved');
  const token = randomUUID();
  const result = await outbox.flush(async () => {
    await client.query('UPDATE outbox_entries SET claim_token = $1, claim_expires_at = $2 WHERE id = $3', [token, minutes(5), id]);
    return { ok: false, error: 'late' };
  });
  expect(result).toEqual({ ok: 0, failed: 0 });
  expect(await read(id)).toMatchObject({ status: 'pending', attempts: 0, last_error: null, claim_token: token });
});
