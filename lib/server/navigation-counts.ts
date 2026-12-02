import 'server-only';
import { and, count, eq, inArray } from 'drizzle-orm';
import { cache } from 'react';
import type { AdminNavigationCounts } from '@/lib/admin-navigation';
import type { DB } from '@/lib/db';
import {
  verificationApplications,
  workspaceMembers,
  workspaceNameChangeRequests,
  workspaces,
} from '@/lib/db/schema';
import { REVIEW_OPEN_STATUSES } from '@/lib/review-queue';
import { actionDb } from '@/lib/server/actions/auth/_shared';

export const getReviewQueueCounts = cache(async (db: DB) => {
  const [[review], [nameChange], [pgMembers]] = await Promise.all([
    db.select({ total: count() })
      .from(verificationApplications)
      .where(inArray(verificationApplications.status, [...REVIEW_OPEN_STATUSES])),
    db.select({ total: count() })
      .from(workspaceNameChangeRequests)
      .where(eq(workspaceNameChangeRequests.status, 'pending')),
    db.select({ total: count() })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
      .where(and(eq(workspaces.type, 'pg'), eq(workspaceMembers.approvalStatus, 'pending_approval'))),
  ]);
  return { review: review.total, nameChange: nameChange.total, pgMembers: pgMembers.total };
});

/** 메뉴 뱃지용 대기 건수. 조회가 실패해도 화면은 떠야 하므로 뱃지만 생략한다. */
export async function navigationCounts(db?: DB): Promise<AdminNavigationCounts> {
  try {
    return await getReviewQueueCounts(db ?? actionDb());
  } catch {
    return {};
  }
}
