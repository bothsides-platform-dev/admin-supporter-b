// Drizzle outbox repository — enqueue, and `flush(sender, limit)` which sends the
// mails admin actions enqueue. bidit drains the same table with the same claim
// columns, so a row one app is sending is never sent by the other.
import { randomUUID } from 'node:crypto';
import { eq, gt, inArray, isNotNull, isNull, lte, and, or, sql } from 'drizzle-orm';
import { outboxEntries } from '@/lib/db/schema';
import type { DB } from '@/lib/db/index';
import type { OutboxEntry, OutboxEvent, Sender, SendResult } from '../../outbox/types';
import type { OutboxRepo, Tx } from '../types';

type OutboxRow = typeof outboxEntries.$inferSelect;

/**
 * 관리자 액션이 만드는 메일. 나머지는 bidit 만 보낸다 — 채팅의 읽음 여부, 상담 담당자,
 * 폐지된 안내처럼 보내기 직전에 bidit 이 다시 확인하는 조건을 이 앱은 모른다.
 */
const ADMIN_EVENTS = [
  'workspace.approved',
  'workspace.rejected',
  'membership.approved',
  'membership.rejected',
] as const satisfies readonly OutboxEvent[];

type ClaimedEntry = OutboxEntry & { claimToken: string };

function rowToEntry(row: OutboxRow): OutboxEntry {
  return {
    id: row.id,
    event: row.event as OutboxEvent,
    to: row.toAddr,
    subject: row.subject,
    html: row.html,
    dedupeKey: row.dedupeKey ?? undefined,
    status: row.status,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    scheduledAt: new Date(row.scheduledAt).toISOString(),
    sentAt: row.sentAt ? new Date(row.sentAt).toISOString() : undefined,
    lastError: row.lastError ?? undefined,
  };
}

export class DrizzleOutboxRepository implements OutboxRepo {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  constructor(private readonly _db: DB | any) {}

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private h(tx?: Tx): any {
    return tx ?? this._db;
  }

  async enqueue(
    params: {
      event: OutboxEvent;
      to: string;
      subject: string;
      html: string;
      dedupeKey?: string;
      maxAttempts?: number;
    },
    tx?: Tx,
  ): Promise<OutboxEntry | null> {
    const db = this.h(tx);
    // The dedupe_key unique index is partial (`WHERE dedupe_key IS NOT NULL`),
    // so the ON CONFLICT clause must repeat that predicate for the planner to
    // pick the right arbiter index. Without `where`, postgres errors with
    // "no unique or exclusion constraint matching the ON CONFLICT specification".
    const inserted = await db
      .insert(outboxEntries)
      .values({
        event: params.event,
        toAddr: params.to,
        subject: params.subject,
        html: params.html,
        dedupeKey: params.dedupeKey ?? null,
        maxAttempts: params.maxAttempts ?? 5,
      })
      .onConflictDoNothing({
        target: outboxEntries.dedupeKey,
        where: isNotNull(outboxEntries.dedupeKey),
      })
      .returning();
    return inserted.length > 0 ? rowToEntry(inserted[0]) : null;
  }

  /**
   * 보낼 메일 한 건을 선점한다. 트랜잭션은 바로 끝나므로 발송하는 동안 행을 잠그지 않는다.
   * 발송 중에 앱이 멈추면 5분 뒤 선점이 만료되어 어느 앱이든 이어받는다.
   */
  private claimNext(): Promise<ClaimedEntry | null> {
    return this._db.transaction(async (tx: DB) => {
      const [row] = await tx
        .select()
        .from(outboxEntries)
        .where(
          and(
            eq(outboxEntries.status, 'pending'),
            inArray(outboxEntries.event, ADMIN_EVENTS),
            lte(outboxEntries.scheduledAt, sql`now()`),
            or(isNull(outboxEntries.claimExpiresAt), lte(outboxEntries.claimExpiresAt, sql`now()`)),
          ),
        )
        .orderBy(outboxEntries.scheduledAt, outboxEntries.id)
        .limit(1)
        .for('update', { skipLocked: true });
      if (!row) return null;
      const claimToken = randomUUID();
      await tx
        .update(outboxEntries)
        .set({ claimToken, claimExpiresAt: sql`now() + interval '5 minutes'` })
        .where(eq(outboxEntries.id, row.id));
      return { ...rowToEntry(row), claimToken };
    });
  }

  /** 선점이 아직 유효할 때만 결과를 남긴다. 다른 실행기가 이어받았으면 false. */
  private async complete(entry: ClaimedEntry, result: SendResult): Promise<boolean> {
    const attempts = entry.attempts + 1;
    const updated = await this._db
      .update(outboxEntries)
      .set({
        claimToken: null,
        claimExpiresAt: null,
        attempts,
        ...(result.ok
          ? { status: 'sent' as const, sentAt: sql`now()` }
          : {
              status: attempts >= entry.maxAttempts ? ('failed' as const) : ('pending' as const),
              lastError: result.error ?? 'unknown',
              scheduledAt: sql`now() + interval '5 minutes'`,
            }),
      })
      .where(
        and(
          eq(outboxEntries.id, entry.id),
          eq(outboxEntries.status, 'pending'),
          eq(outboxEntries.claimToken, entry.claimToken),
          gt(outboxEntries.claimExpiresAt, sql`now()`),
        ),
      )
      .returning({ id: outboxEntries.id });
    return updated.length === 1;
  }

  /**
   * 관리자 메일을 최대 `limit` 건 보낸다. 한 건씩 선점하고 보내므로 앞 메일이 오래 걸려도
   * 뒤 메일의 선점이 그사이 만료되지 않는다. 실패한 메일은 5분 뒤 다시 보낼 수 있다.
   */
  async flush(sender: Sender, limit: number = 50): Promise<{ ok: number; failed: number }> {
    let ok = 0;
    let failed = 0;
    for (let i = 0; i < limit; i++) {
      const entry = await this.claimNext();
      if (!entry) break;
      const result = await sender(entry);
      if (!(await this.complete(entry, result))) continue;
      if (result.ok) ok++;
      else failed++;
    }
    return { ok, failed };
  }
}
