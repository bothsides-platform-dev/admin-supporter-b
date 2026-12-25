import { sql } from 'drizzle-orm';
import type { ActionState } from '@/lib/action-state';
import type { DB } from '@/lib/db/index';
import { logServer } from '@/lib/observability/logger';
import type { PreservedRecord } from '@/lib/server/queries/admin/deletion-impact';

/** 보존 대상 기록이 하나라도 있으면 삭제를 거부한다. 대상 행을 잠근 뒤 같은 트랜잭션에서 부른다. */
export async function refuseIfPreserved(tx: Pick<DB, 'select'>, records: PreservedRecord[]): Promise<ActionState | null> {
  for (const { label, table, where } of records) {
    const existing = await tx.select({ found: sql`1` }).from(table).where(where).limit(1);
    if (existing.length) return { status: 'error', message: `보존 대상 기록(${label})이 있어 삭제할 수 없습니다.` };
  }
  return null;
}

/**
 * 외래키 때문에 실패한 삭제를 안내로 바꾼다. 테이블은 bidit 이 추가하므로, 위 목록에 아직 없는
 * 기록이 삭제를 막을 수 있다. 트랜잭션은 이미 롤백됐다. 다른 오류는 그대로 던진다.
 */
export function refuseIfReferenced(error: unknown): ActionState {
  type PgError = { code?: unknown; constraint_name?: unknown; constraint?: unknown };
  const pg = [error, (error as { cause?: unknown } | null)?.cause].find((e) => (e as PgError | null)?.code === '23503') as PgError | undefined;
  if (!pg) throw error;
  logServer('warn', 'admin delete blocked by foreign key', { constraint: pg.constraint_name ?? pg.constraint });
  return { status: 'error', message: '다른 기록에서 사용 중이라 삭제할 수 없습니다. 개발팀에 확인해 주세요.' };
}
