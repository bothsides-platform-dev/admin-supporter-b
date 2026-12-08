import { expect, it } from 'vitest';
import { matchingPolicySchema, storedMatchingPolicySchema, parseMatchingFeesForm, parseMatchingTextForm } from '../pg-matching-policy';
const empty = { sole: null, sme1: null, sme2: null, sme3: null, general: null };
it('구형 정책의 후보와 조건을 보존하고 최저·최고를 판가로 변환하지 않는다', () => {
 const candidate = { pgWorkspaceId: '20000000-0000-4000-8000-000000000001', reason: '상담', feeMin: 0.8, feeMax: 0.9, feeNote: '카드' };
 expect(storedMatchingPolicySchema.parse({ risk: 'white', candidates: [candidate] })).toEqual({ risk: 'white', candidates: [{ pgWorkspaceId: candidate.pgWorkspaceId, reason: '상담', feesByTier: empty, feeNote: '카드' }] });
});
it('폼의 빈 값과 0%를 구분하고 모든 등급을 파싱한다', () => {
 const form = new FormData();
 form.set('pg:sole', '0'); form.set('pg:sme1', '1.2'); form.set('pg:sme2', '2'); form.set('pg:sme3', '3'); form.set('pg:general', '100');
 expect(parseMatchingFeesForm(form, 'pg')).toEqual({ sole: 0, sme1: 1.2, sme2: 2, sme3: 3, general: 100 });
 expect(parseMatchingFeesForm(new FormData(), 'pg')).toEqual(empty);
});
it('상세 설명은 선택이라 없는 정책과 있는 정책을 모두 읽고, 500자를 넘으면 저장하지 않는다', () => {
 const candidate = { pgWorkspaceId: '20000000-0000-4000-8000-000000000001', reason: '온라인 판매에 맞아요.', feesByTier: empty, feeNote: '' };
 expect(storedMatchingPolicySchema.parse({ risk: 'white', candidates: [candidate] }).candidates[0]).toEqual(candidate);
 const detailed = { ...candidate, detail: '정산이 빨라요.\n해외 결제도 지원해요.' };
 expect(storedMatchingPolicySchema.parse({ risk: 'white', candidates: [detailed] }).candidates[0]).toEqual(detailed);
 expect(matchingPolicySchema.safeParse({ risk: 'white', candidates: [{ ...candidate, detail: '가'.repeat(501) }] }).success).toBe(false);
 const legacy = { pgWorkspaceId: candidate.pgWorkspaceId, reason: '상담', detail: '근거', feeMin: null, feeMax: null, feeNote: '' };
 expect(storedMatchingPolicySchema.parse({ risk: 'white', candidates: [legacy] }).candidates[0]).toMatchObject({ reason: '상담', detail: '근거' });
});
it('폼의 상세 설명이 비어 있으면 키를 만들지 않고, 줄바꿈은 보존한다', () => {
 const form = new FormData();
 form.set('pg:reason', '온라인 판매에 맞아요.'); form.set('pg:detail', '  \r\n ');
 expect(parseMatchingTextForm(form, 'pg')).toEqual({ reason: '온라인 판매에 맞아요.' });
 form.set('pg:detail', ' 정산이 빨라요.\r\n해외 결제도 지원해요. ');
 expect(parseMatchingTextForm(form, 'pg')).toEqual({ reason: '온라인 판매에 맞아요.', detail: '정산이 빨라요.\n해외 결제도 지원해요.' });
});
