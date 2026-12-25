import { count, eq, inArray, or } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import {
  attachments, bidNotes, bids, bidQuoteTemplates, chatConversations, chatMessageTemplates, chatMessages,
  columns, contracts, notifications, pgAgreementRates, pgProfiles, pgRecommendationMembers,
  rfpAllowedPg, rfpInvitations, rfpPgRequests, rfpRequoteRequests, rfpTeamMessages,
  rfps, verificationApplications, workspaceInvitations, workspaceMembers,
} from '@/lib/db/schema';
import { actionDb } from '@/lib/server/actions/auth/_shared';

export type ImpactItem = { label: string; count: number; kind: 'deleted' | 'blocked' };

export async function getRfpDeletionImpact(id: string): Promise<ImpactItem[]> {
  const db = actionDb();
  const bidIds = db.select({ id: bids.id }).from(bids).where(eq(bids.rfpId, id));
  const noteIds = db.select({ id: bidNotes.id }).from(bidNotes).where(inArray(bidNotes.bidId, bidIds));
  const teamMessageIds = db.select({ id: rfpTeamMessages.id }).from(rfpTeamMessages).where(eq(rfpTeamMessages.rfpId, id));
  const queries = [
    ['입찰', db.select({ total: count() }).from(bids).where(eq(bids.rfpId, id))],
    ['계약', db.select({ total: count() }).from(contracts).where(or(eq(contracts.rfpId, id), inArray(contracts.bidId, bidIds)))],
    ['RFP 초대', db.select({ total: count() }).from(rfpInvitations).where(eq(rfpInvitations.rfpId, id))],
    ['RFP 참여 요청', db.select({ total: count() }).from(rfpPgRequests).where(eq(rfpPgRequests.rfpId, id))],
    ['재견적 요청', db.select({ total: count() }).from(rfpRequoteRequests).where(eq(rfpRequoteRequests.rfpId, id))],
    ['RFP 팀 메시지', db.select({ total: count() }).from(rfpTeamMessages).where(eq(rfpTeamMessages.rfpId, id))],
    ['입찰 메모', db.select({ total: count() }).from(bidNotes).where(inArray(bidNotes.bidId, bidIds))],
    ['첨부파일', db.select({ total: count() }).from(attachments).where(or(eq(attachments.rfpId, id), inArray(attachments.bidId, bidIds), inArray(attachments.bidNoteId, noteIds), inArray(attachments.rfpTeamMessageId, teamMessageIds)))],
  ] as const;
  const counts = await Promise.all(queries.map(async ([label, query]) => ({ label, count: Number((await query)[0]?.total ?? 0) })));
  return counts.filter(item => item.count > 0).map(item => ({ ...item, kind: 'deleted' as const }));
}

export async function getWorkspaceDeletionImpact(id: string): Promise<ImpactItem[]> {
  const db = actionDb();
  const rfpIds = db.select({ id: rfps.id }).from(rfps).where(eq(rfps.buyerWsId, id));
  const bidCondition = or(eq(bids.pgWsId, id), inArray(bids.rfpId, rfpIds))!;
  const bidIds = db.select({ id: bids.id }).from(bids).where(bidCondition);
  const noteIds = db.select({ id: bidNotes.id }).from(bidNotes).where(inArray(bidNotes.bidId, bidIds));
  const conversationIds = db.select({ id: chatConversations.id }).from(chatConversations).where(or(eq(chatConversations.buyerWsId, id), eq(chatConversations.pgWsId, id)));
  const messageIds = db.select({ id: chatMessages.id }).from(chatMessages).where(inArray(chatMessages.conversationId, conversationIds));
  const teamMessageIds = db.select({ id: rfpTeamMessages.id }).from(rfpTeamMessages).where(or(eq(rfpTeamMessages.workspaceId, id), inArray(rfpTeamMessages.rfpId, rfpIds)));
  const queries = [
    ['멤버십', db.select({ total: count() }).from(workspaceMembers).where(eq(workspaceMembers.workspaceId, id))],
    ['심사 신청', db.select({ total: count() }).from(verificationApplications).where(eq(verificationApplications.workspaceId, id))],
    ['RFP', db.select({ total: count() }).from(rfps).where(eq(rfps.buyerWsId, id))],
    ['입찰', db.select({ total: count() }).from(bids).where(bidCondition)],
    ['계약', db.select({ total: count() }).from(contracts).where(or(inArray(contracts.rfpId, rfpIds), inArray(contracts.bidId, bidIds)))],
    ['RFP 초대', db.select({ total: count() }).from(rfpInvitations).where(or(eq(rfpInvitations.pgWsId, id), inArray(rfpInvitations.rfpId, rfpIds)))],
    ['RFP 허용 PG', db.select({ total: count() }).from(rfpAllowedPg).where(or(eq(rfpAllowedPg.pgWsId, id), inArray(rfpAllowedPg.rfpId, rfpIds)))],
    ['RFP 참여 요청', db.select({ total: count() }).from(rfpPgRequests).where(or(eq(rfpPgRequests.pgWsId, id), inArray(rfpPgRequests.rfpId, rfpIds)))],
    ['워크스페이스 초대', db.select({ total: count() }).from(workspaceInvitations).where(eq(workspaceInvitations.workspaceId, id))],
    ['재견적 요청', db.select({ total: count() }).from(rfpRequoteRequests).where(or(eq(rfpRequoteRequests.pgWsId, id), inArray(rfpRequoteRequests.rfpId, rfpIds)))],
    ['입찰 메모', db.select({ total: count() }).from(bidNotes).where(inArray(bidNotes.bidId, bidIds))],
    ['첨부파일', db.select({ total: count() }).from(attachments).where(or(inArray(attachments.rfpId, rfpIds), inArray(attachments.bidId, bidIds), inArray(attachments.bidNoteId, noteIds), inArray(attachments.chatMessageId, messageIds), inArray(attachments.rfpTeamMessageId, teamMessageIds)))],
    ['채팅 대화', db.select({ total: count() }).from(chatConversations).where(or(eq(chatConversations.buyerWsId, id), eq(chatConversations.pgWsId, id)))],
    ['채팅 메시지', db.select({ total: count() }).from(chatMessages).where(inArray(chatMessages.conversationId, conversationIds))],
    ['RFP 팀 메시지', db.select({ total: count() }).from(rfpTeamMessages).where(or(eq(rfpTeamMessages.workspaceId, id), inArray(rfpTeamMessages.rfpId, rfpIds)))],
    ['알림', db.select({ total: count() }).from(notifications).where(eq(notifications.workspaceId, id))],
    ['작업 칸', db.select({ total: count() }).from(columns).where(eq(columns.workspaceId, id))],
    ['PG 프로필', db.select({ total: count() }).from(pgProfiles).where(eq(pgProfiles.workspaceId, id))],
    ['PG 추천 멤버십', db.select({ total: count() }).from(pgRecommendationMembers).where(eq(pgRecommendationMembers.pgWsId, id))],
    ['수수료 기준', db.select({ total: count() }).from(pgAgreementRates).where(eq(pgAgreementRates.pgWsId, id))],
  ] as const;
  const counts = await Promise.all(queries.map(async ([label, query]) => ({ label, count: Number((await query)[0]?.total ?? 0) })));
  return counts.filter((item) => item.count > 0).map((item) => ({ ...item, kind: 'deleted' as const }));
}

/**
 * 회원과 연결된 기록. `blocked` 는 다른 회원·워크스페이스의 거래와 대화 이력이기도 해서
 * 하나라도 있으면 회원을 삭제하지 않는다. 화면의 안내와 deleteUserAction 의 거부가 모두
 * 이 목록을 쓴다.
 */
export const USER_LINKED_RECORDS: { label: string; kind: ImpactItem['kind']; table: PgTable; column: PgColumn }[] = [
  { label: '소속 멤버십', kind: 'deleted', table: workspaceMembers, column: workspaceMembers.userId },
  { label: '생성한 RFP', kind: 'blocked', table: rfps, column: rfps.createdBy },
  { label: '제출한 입찰', kind: 'blocked', table: bids, column: bids.submittedBy },
  { label: '체결한 계약', kind: 'blocked', table: contracts, column: contracts.awardedBy },
  { label: '업로드한 첨부파일', kind: 'blocked', table: attachments, column: attachments.uploadedBy },
  { label: '발송한 초대', kind: 'deleted', table: workspaceInvitations, column: workspaceInvitations.invitedByUserId },
  { label: '저장한 견적 템플릿', kind: 'deleted', table: bidQuoteTemplates, column: bidQuoteTemplates.createdBy },
  { label: '작성한 채팅 템플릿', kind: 'blocked', table: chatMessageTemplates, column: chatMessageTemplates.createdBy },
  { label: '생성한 재견적 요청', kind: 'blocked', table: rfpRequoteRequests, column: rfpRequoteRequests.createdByUserId },
  { label: '작성한 채팅', kind: 'blocked', table: chatMessages, column: chatMessages.authorUserId },
  { label: '작성한 입찰 메모', kind: 'blocked', table: bidNotes, column: bidNotes.authorId },
  { label: '작성한 RFP 팀 메시지', kind: 'blocked', table: rfpTeamMessages, column: rfpTeamMessages.authorUserId },
  { label: '생성한 RFP 참여 요청', kind: 'blocked', table: rfpPgRequests, column: rfpPgRequests.createdByUserId },
];

export async function getUserDeletionImpact(id: string): Promise<ImpactItem[]> {
  const db = actionDb();
  const items = await Promise.all(USER_LINKED_RECORDS.map(async ({ label, kind, table, column }) => {
    const [row] = await db.select({ total: count() }).from(table).where(eq(column, id));
    return { label, count: Number(row?.total ?? 0), kind };
  }));
  return items.filter((item) => item.count > 0);
}
