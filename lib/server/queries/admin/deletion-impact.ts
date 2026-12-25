import { count, eq, inArray, or, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import {
  attachments, bidNotes, bids, bidQuoteTemplates, chatConversations, chatMessageTemplates, chatMessages,
  columns, contractArchives, contracts, instantAttempts, instantRequests, notifications, pgAgreementRates,
  pgProfiles, pgRecommendationMembers, rfpAllowedPg, rfpInvitations, rfpPgRequests, rfpPgReviews,
  rfpRequoteRequests, rfpTeamMessages, rfps, signingContracts, signingParticipants, userSignupConsents,
  verificationApplications, workspaceInvitations, workspaceMembers,
} from '@/lib/db/schema';
import type { DB } from '@/lib/db/index';
import { actionDb } from '@/lib/server/actions/auth/_shared';

export type ImpactItem = { label: string; count: number; kind: 'deleted' | 'blocked' };

/** 삭제를 막는 기록. 화면의 안내와 삭제 액션의 거부가 같은 목록을 쓴다. */
export type PreservedRecord = { label: string; table: PgTable; where: SQL };

type Reader = Pick<DB, 'select'>;

async function countPreserved(db: Reader, records: PreservedRecord[]): Promise<ImpactItem[]> {
  const items = await Promise.all(records.map(async ({ label, table, where }) => {
    const [row] = await db.select({ total: count() }).from(table).where(where);
    return { label, count: Number(row?.total ?? 0), kind: 'blocked' as const };
  }));
  return items.filter((item) => item.count > 0);
}

/** 상태와 관계없이 막는다. 발송 전 계약도 외부 전자서명 서비스의 초안과 연결돼 있을 수 있다. */
export function rfpPreservedRecords(id: string): PreservedRecord[] {
  return [{ label: '전자계약', table: signingContracts, where: eq(signingContracts.rfpId, id) }];
}

export function workspacePreservedRecords(db: Reader, id: string): PreservedRecord[] {
  const ownBids = db.select({ id: bids.id }).from(bids).where(eq(bids.pgWsId, id));
  // 구매사로서 만든 RFP 와 PG사로서 선정된 RFP.
  const dealRfps = db.select({ id: rfps.id }).from(rfps).where(or(eq(rfps.buyerWsId, id), inArray(rfps.awardedBidId, ownBids)));
  return [
    { label: '전자계약', table: signingContracts, where: inArray(signingContracts.rfpId, dealRfps) },
    { label: '보관한 계약서', table: contractArchives, where: eq(contractArchives.workspaceId, id) },
    { label: '즉시 견적 요청', table: instantRequests, where: eq(instantRequests.buyerId, id) },
    { label: '즉시 견적 신청', table: instantAttempts, where: eq(instantAttempts.pgId, id) },
  ];
}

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
    ['맞춤 상담', db.select({ total: count() }).from(rfpPgReviews).where(eq(rfpPgReviews.rfpId, id))],
    ['RFP 팀 메시지', db.select({ total: count() }).from(rfpTeamMessages).where(eq(rfpTeamMessages.rfpId, id))],
    ['입찰 메모', db.select({ total: count() }).from(bidNotes).where(inArray(bidNotes.bidId, bidIds))],
    ['첨부파일', db.select({ total: count() }).from(attachments).where(or(eq(attachments.rfpId, id), inArray(attachments.bidId, bidIds), inArray(attachments.bidNoteId, noteIds), inArray(attachments.rfpTeamMessageId, teamMessageIds)))],
  ] as const;
  const counts = await Promise.all(queries.map(async ([label, query]) => ({ label, count: Number((await query)[0]?.total ?? 0) })));
  return [
    ...await countPreserved(db, rfpPreservedRecords(id)),
    ...counts.filter(item => item.count > 0).map(item => ({ ...item, kind: 'deleted' as const })),
  ];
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
    ['맞춤 상담', db.select({ total: count() }).from(rfpPgReviews).where(or(eq(rfpPgReviews.pgWorkspaceId, id), inArray(rfpPgReviews.rfpId, rfpIds)))],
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
  return [
    ...await countPreserved(db, workspacePreservedRecords(db, id)),
    ...counts.filter((item) => item.count > 0).map((item) => ({ ...item, kind: 'deleted' as const })),
  ];
}

/**
 * 회원과 연결된 기록. `blocked` 는 다른 회원·워크스페이스의 거래와 대화 이력이기도 해서
 * 하나라도 있으면 회원을 삭제하지 않는다.
 */
export const USER_LINKED_RECORDS: { label: string; kind: ImpactItem['kind']; table: PgTable; columns: PgColumn[] }[] = [
  { label: '소속 멤버십', kind: 'deleted', table: workspaceMembers, columns: [workspaceMembers.userId] },
  { label: '생성한 RFP', kind: 'blocked', table: rfps, columns: [rfps.createdBy] },
  { label: '제출한 입찰', kind: 'blocked', table: bids, columns: [bids.submittedBy] },
  { label: '체결한 계약', kind: 'blocked', table: contracts, columns: [contracts.awardedBy] },
  { label: '업로드한 첨부파일', kind: 'blocked', table: attachments, columns: [attachments.uploadedBy] },
  { label: '발송한 초대', kind: 'deleted', table: workspaceInvitations, columns: [workspaceInvitations.invitedByUserId] },
  { label: '저장한 견적 템플릿', kind: 'deleted', table: bidQuoteTemplates, columns: [bidQuoteTemplates.createdBy] },
  { label: '작성한 채팅 템플릿', kind: 'blocked', table: chatMessageTemplates, columns: [chatMessageTemplates.createdBy] },
  { label: '생성한 재견적 요청', kind: 'blocked', table: rfpRequoteRequests, columns: [rfpRequoteRequests.createdByUserId] },
  { label: '작성한 채팅', kind: 'blocked', table: chatMessages, columns: [chatMessages.authorUserId] },
  { label: '작성한 입찰 메모', kind: 'blocked', table: bidNotes, columns: [bidNotes.authorId] },
  { label: '작성한 RFP 팀 메시지', kind: 'blocked', table: rfpTeamMessages, columns: [rfpTeamMessages.authorUserId] },
  { label: '생성한 RFP 참여 요청', kind: 'blocked', table: rfpPgRequests, columns: [rfpPgRequests.createdByUserId] },
  { label: '만들거나 발송한 전자계약', kind: 'blocked', table: signingContracts, columns: [signingContracts.createdBy, signingContracts.claimedForSendBy] },
  { label: '서명자로 등록된 전자계약', kind: 'blocked', table: signingParticipants, columns: [signingParticipants.userId] },
  { label: '보관한 계약서', kind: 'blocked', table: contractArchives, columns: [contractArchives.createdBy] },
  { label: '즉시 견적 요청', kind: 'blocked', table: instantRequests, columns: [instantRequests.creator] },
  { label: '즉시 견적 신청', kind: 'blocked', table: instantAttempts, columns: [instantAttempts.consentBy, instantAttempts.selectedBy] },
  { label: '가입 약관 동의', kind: 'deleted', table: userSignupConsents, columns: [userSignupConsents.userId] },
];

const linkedTo = (columns: PgColumn[], userId: string) => or(...columns.map((column) => eq(column, userId)))!;

export function userPreservedRecords(id: string): PreservedRecord[] {
  return USER_LINKED_RECORDS.filter(({ kind }) => kind === 'blocked')
    .map(({ label, table, columns }) => ({ label, table, where: linkedTo(columns, id) }));
}

export async function getUserDeletionImpact(id: string): Promise<ImpactItem[]> {
  const db = actionDb();
  const items = await Promise.all(USER_LINKED_RECORDS.map(async ({ label, kind, table, columns }) => {
    const [row] = await db.select({ total: count() }).from(table).where(linkedTo(columns, id));
    return { label, count: Number(row?.total ?? 0), kind };
  }));
  return items.filter((item) => item.count > 0);
}
