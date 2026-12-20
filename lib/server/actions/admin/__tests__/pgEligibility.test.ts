// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { randomUUID } from 'node:crypto';
import { assessProducts, kstDay, effective } from '@/lib/product-eligibility';
import { newDraft, emptyState } from '@/lib/eligibility-editor';

const mocks = vi.hoisted(() => ({ db: undefined as unknown, auth: vi.fn() }));
vi.mock('@/lib/auth/admin-session', () => ({ requireAdminPermission: mocks.auth }));
vi.mock('@/lib/server/actions/auth/_shared', () => ({ actionDb: () => mocks.db }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
import { editEligibility, type EligibilityChange } from '../pgEligibility';
import { eligibilityHistory, listEligibility } from '@/lib/server/queries/admin/pgEligibility';

const db = new PGlite();
const pgId = randomUUID(),
  other = randomUUID(),
  buyer = randomUUID();
const save = (revision: number, change: EligibilityChange) =>
  editEligibility({ pgId, revision, change, reason: '검수 테스트' });
beforeAll(async () => {
  mocks.auth.mockResolvedValue({ adminId: 'ops@example.test' });
  mocks.db = drizzle(db, { casing: 'snake_case' });
  await db.exec(`
    CREATE TABLE workspaces(id uuid primary key,type text,name text,status text,canonical_pg_key text);
    CREATE TABLE pg_matching_policies(group_id uuid,policy jsonb);
    CREATE TABLE pg_matching_defaults(id text,policy jsonb);
    CREATE TABLE pg_recommendation_groups(id uuid,name text);
    CREATE TABLE pg_recommendation_products(id uuid,name text,group_id uuid,examples text default '',keywords text[] default '{}');
    CREATE TABLE pg_eligibility_policies(pg_id uuid primary key,revision int,profile jsonb,drafts jsonb,published jsonb,paused_ids uuid[] NOT NULL DEFAULT '{}',updated_at timestamptz);
    CREATE TABLE admin_audit_logs(id uuid primary key default gen_random_uuid(),actor text,action text,entity_type text,entity_id uuid,
      payload_json jsonb,occurred_at timestamptz default now());`);
  await db.query(
    "INSERT INTO workspaces VALUES ($1,'pg','A','active','tosspayments'),($2,'pg','B','active','kcp'),($3,'buyer','매장','active',NULL)",
    [pgId, other, buyer],
  );
}, 30000);
beforeEach(async () => {
  vi.clearAllMocks();
  await db.exec('TRUNCATE pg_eligibility_policies, admin_audit_logs');
});
afterAll(async () => db.close());

function readyDraft() {
  const draft = structuredClone(newDraft(randomUUID(), '채팅', emptyState().profile));
  const facts = { mainProducts: '채팅', customIndustryName: '채팅' };
  const questionId = assessProducts(facts, { products: [], groups: [] }, [], kstDay()).questions[0].id;
  draft.rule.channels = ['signup'];
  draft.review = 'block';
  draft.coverage = 'admission';
  draft.source = 'PG 회신';
  draft.confirmed = kstDay();
  draft.note = '유료인 대화 서비스에 한함';
  draft.restricted = { ...facts, productAnswers: [{ questionId, choices: [{ id: 'paid' }] }] };
  draft.normal = { ...facts, productAnswers: [{ questionId, choices: [{ id: 'ai' }] }] };
  return draft;
}
describe('PG사별 검수와 적용', () => {
  it('60개를 넘는 표현과 예외를 초안에 저장하고 빠짐없이 발행한다', async () => {
    const draft = readyDraft();
    const question = draft.rule.question!;
    question.triggers.push(...Array.from({ length: 80 }, (_, i) => '대화 서비스' + i));
    question.exceptions.push(...Array.from({ length: 80 }, (_, i) => '문의 예외' + i));
    const saved = await save(0, { op: 'draft', draft });
    if (!saved.ok) throw Error(saved.error);
    expect(saved.state.published).toEqual([]);
    const applied = await save(saved.state.revision, { op: 'publish', id: draft.rule.id });
    if (!applied.ok) throw Error(applied.error);
    const row = (await listEligibility())?.rows.find((r) => r.id === pgId);
    expect(row?.state.published[0].question).toEqual(question);
  });

  it('권한을 서버에서 검사하고 구매사에 정책을 넣지 못한다', async () => {
    mocks.auth.mockRejectedValueOnce(new Error('denied'));
    await expect(save(0, { op: 'import', text: '채팅' })).rejects.toThrow('denied');
    expect(mocks.auth).toHaveBeenCalledWith('recommendation.edit');
    expect(
      await editEligibility({
        pgId: buyer,
        revision: 0,
        reason: 'x',
        change: { op: 'import', text: '채팅' },
      }),
    ).toMatchObject({ ok: false });
    expect((await listEligibility())?.rows.map((r) => r.state.profile.status)).toEqual([
      'unknown',
      'unknown',
    ]);
    expect(mocks.auth).toHaveBeenCalledWith('data.view');
  });
  it('목록을 가져와도 PG사의 수신 상태와 출처, 담당자를 바꾸지 않고 자료별 출처를 초안에 기록한다', async () => {
    const profile = {
      ...emptyState().profile,
      status: 'none' as const,
      source: 'PG 확인',
      owner: '영업팀',
      scope: '상담',
      received: kstDay(),
    };
    expect((await save(0, { op: 'profile', profile })).ok).toBe(true);
    const material = {
      title: '참고용',
      source: '분류표',
      owner: '운영팀',
      scope: '가입',
      received: kstDay(),
    };
    const result = await save(1, { op: 'import', text: '채팅', material });
    expect(result).toMatchObject({
      ok: true,
      state: {
        profile: { ...profile, materials: [expect.objectContaining(material)] },
        drafts: [{ source: '분류표', owner: '운영팀' }],
      },
    });
    expect(await save(1, { op: 'import', text: '다른 자료' })).toMatchObject({
      ok: false,
      latest: { revision: 2, drafts: [{ original: '채팅' }] },
    });
    expect(mocks.auth).toHaveBeenCalledWith('data.view');
  });

  it('미적용 초안만 사유와 감사 기록을 남겨 일괄 삭제한다. 적용 후 중지한 항목에는 허용하지 않는다', async () => {
    const draft = readyDraft();
    const id = draft.rule.id;
    await save(0, { op: 'draft', draft });
    await save(1, { op: 'publish', id });
    const imported = await save(2, { op: 'import', text: '상품권\n품목 오류' });
    if (!imported.ok) throw Error(imported.error);
    const ids = imported.state.drafts.slice(1).map((d) => d.rule.id);
    expect(await save(3, { op: 'discard', ids: [...ids, id] })).toMatchObject({ ok: false });
    expect(await save(3, { op: 'pause', id })).toMatchObject({ ok: true });
    expect(await save(4, { op: 'discard', ids: [id] })).toMatchObject({ ok: false });
    expect(await save(4, { op: 'discard', ids: [...ids, randomUUID()] })).toMatchObject({ ok: false });
    expect(
      await editEligibility({ pgId, revision: 4, reason: ' ', change: { op: 'discard', ids } }),
    ).toMatchObject({ ok: false });
    expect(await save(4, { op: 'discard', ids })).toMatchObject({
      ok: true,
      state: { revision: 5, drafts: [{ rule: { id } }] },
    });
    const [record] = (
      await db.query<{ payload_json: { removed: unknown[] } }>(
        "select payload_json from admin_audit_logs where action='pg_eligibility.discard'",
      )
    ).rows;
    expect(record.payload_json).toMatchObject({
      reason: '검수 테스트',
      removed: [{ original: '상품권' }, { original: '품목 오류' }],
    });
    expect((await listEligibility(pgId))?.rows.find((r) => r.id === pgId)?.state.pausedIds).toContain(id);
  });

  it('감사 이력 보관 기간과 무관하게 중지한 항목을 보호하고 재적용하면 중지 상태를 해제한다', async () => {
    const draft = readyDraft();
    const id = draft.rule.id;
    await save(0, { op: 'draft', draft });
    await save(1, { op: 'publish', id });
    expect(await save(2, { op: 'pause', id })).toMatchObject({ ok: true });
    await db.exec('TRUNCATE admin_audit_logs');
    expect((await listEligibility(pgId))?.rows.find((r) => r.id === pgId)?.state.pausedIds).toEqual([id]);
    expect(await save(3, { op: 'discard', ids: [id] })).toMatchObject({ ok: false });
    expect(await save(3, { op: 'publish', id })).toMatchObject({ ok: true, state: { pausedIds: [] } });
    expect((await listEligibility(pgId))?.rows.find((r) => r.id === pgId)?.state.pausedIds).toEqual([]);
  });

  it('표기가 다른 기존 자료는 원문과 검수 결과를 유지하며 변경점을 이력에 남긴다', async () => {
    const draft = readyDraft();
    await save(0, { op: 'draft', draft });
    const material = { title: '보완', source: '답변', owner: '운영팀', scope: '가입', received: kstDay() };
    expect(await save(1, { op: 'import', text: '채-팅', material })).toMatchObject({
      ok: true,
      state: { drafts: [{ original: '채팅', review: 'block' }] },
    });
    const [record] = (
      await db.query<{ payload_json: unknown }>(
        "select payload_json from admin_audit_logs where action='pg_eligibility.import'",
      )
    ).rows;
    expect(record.payload_json).toMatchObject({ spellingDifferences: ['채-팅'], added: [] });
  });

  it('일부 회신과 중복 자료, 검수, 적용, 중지, 초안 복구를 PG별로 격리한다', async () => {
    const profile = {
      ...emptyState().profile,
      status: 'partial' as const,
      scope: '신규 계약',
      source: '확인 자료',
      received: kstDay(),
    };
    expect((await save(0, { op: 'profile', profile: { ...profile, source: '' } })).ok).toBe(false);
    expect((await save(0, { op: 'profile', profile })).ok).toBe(true);
    expect((await save(0, { op: 'import', text: '대화권' })).ok).toBe(false);
    const imported = await save(1, { op: 'import', text: '채팅\n채-팅\n포인트(광고, 행사)' });
    if (!imported.ok) throw Error(imported.error);
    expect(imported.state.drafts).toHaveLength(2);
    expect(imported.state.published).toEqual([]);
    const draft = imported.state.drafts[0];
    const id = draft.rule.id;
    expect((await save(2, { op: 'publish', id })).ok).toBe(false);
    draft.rule.channels = ['signup'];
    draft.coverage = 'admission';
    draft.review = 'block';
    draft.confirmed = kstDay();
    draft.note = '사람과의 대화';
    const catalog = { products: [], groups: [] };
    const input = { mainProducts: '채팅', customIndustryName: '채팅' };
    const questionId = assessProducts(input, catalog, [], kstDay()).questions[0].id;
    draft.restricted = { ...input, productAnswers: [{ questionId, choices: [{ id: 'paid' }] }] };
    draft.normal = { mainProducts: '의류 판매, 문의는 채팅으로' };
    expect((await save(2, { op: 'draft', draft })).ok).toBe(true);
    expect((await save(2, { op: 'publish', id })).ok).toBe(false);
    const pub = await save(3, { op: 'publish', id });
    if (!pub.ok) throw Error(pub.error);
    expect(pub.state.published[0].channels).toEqual(['signup']);
    expect((await listEligibility())?.rows.find((r) => r.id === other)?.state.published).toEqual([]);
    const conflict = { ...draft, review: 'review' as const, conflict: '다른 근거' };
    const next = await save(4, { op: 'draft', draft: conflict });
    expect(next).toMatchObject({ ok: true, state: { published: pub.state.published } });
    expect(await save(5, { op: 'pause', id })).toMatchObject({ ok: true, state: { published: [] } });
    const history = await eligibilityHistory(pgId);
    expect(mocks.auth).toHaveBeenCalledWith('audit.view');
    expect(history).toHaveLength(6);
    const restored = await save(6, {
      op: 'restore',
      historyId: history.find((h) => h.action.endsWith('publish'))!.id,
    });
    expect(restored).toMatchObject({ ok: true, state: { published: [] } });
    expect(await save(7, { op: 'publish', id })).toMatchObject({
      ok: true,
      state: { published: [{ revision: 7 }] },
    });
  });
  it('원문 판본을 수신 순서대로 보존하며 중복 자료가 기존 규칙을 덮지 않는다', async () => {
    const material = {
      title: '분류표',
      owner: '운영팀',
      source: '내부 1',
      received: kstDay(),
      scope: '신규 가입',
    };
    const saveOther = (revision: number, change: EligibilityChange) =>
      editEligibility({ pgId: other, revision, change, reason: '자료 검토' });
    expect(await saveOther(0, { op: 'import', text: '채팅\n포인트(결제, 선불)', material })).toMatchObject({
      ok: true,
      state: { profile: { status: 'unknown' } },
    });
    expect(await saveOther(1, { op: 'import', text: '채팅\n포인트(결제, 선불)', material })).toMatchObject({
      ok: false,
    });
    const changed = await saveOther(1, {
      op: 'import',
      text: '채팅',
      material: { ...material, title: '요약본', source: '내부 2' },
    });
    if (!changed.ok) throw Error(changed.error);
    expect(changed.state.profile.materials.map((m) => m.original)).toEqual([
      '채팅\n포인트(결제, 선불)',
      '채팅',
    ]);
    expect(changed.state.drafts).toHaveLength(2);
    const updated = await saveOther(2, {
      op: 'profile',
      profile: { ...changed.state.profile, materials: [] },
    });
    if (!updated.ok) throw Error(updated.error);
    expect(updated.state.profile.materials).toHaveLength(2);
    const directory = await listEligibility();
    expect(directory?.rows.find((r) => r.id === other)?.state.profile.materials).toEqual([]);
    expect(directory?.rows.find((r) => r.id === other)?.state.drafts).toHaveLength(2);
    const selected = await listEligibility(other);
    expect(selected?.rows.find((r) => r.id === other)?.state.profile.materials).toHaveLength(2);
    const related = (await listEligibility(pgId))?.rows.find((r) => r.id === other)?.state;
    expect(related?.drafts).toEqual([]);
    expect(related?.profile.materials).toEqual([]);
  });
  it('서로 다른 자료의 재확인과 결제수단만 제한하는 항목을 구분한다', async () => {
    const { releaseProblem } = await import('@/lib/eligibility-editor');
    const draft = newDraft(randomUUID(), '채팅', emptyState().profile);
    const catalog = { products: [], groups: [] };
    expect(releaseProblem({ ...draft, coverage: 'limited' }, catalog, pgId, [])).toContain('입점 자체');
    draft.coverage = 'admission';
    draft.rule.channels = ['consult'];
    draft.review = 'block';
    draft.note = '조건';
    draft.confirmed = kstDay();
    draft.source = 'PG 회신';
    draft.conflict = '분류표에서 가능으로 표기';
    expect(releaseProblem(draft, catalog, pgId, [])).toContain('재확인');
  });
  it('같은 질문에 필수 답을 다르게 연결한 다른 PG의 판본은 적용하지 않는다', async () => {
    const first = readyDraft();
    expect(await save(0, { op: 'draft', draft: first })).toMatchObject({ ok: true });
    expect(await save(1, { op: 'publish', id: first.rule.id })).toMatchObject({ ok: true });
    const draft = readyDraft();
    const question = draft.rule.question!;
    question.choices[0].requiredBy = [];
    question.choices[1].requiredBy = ['유료-대화권'];
    const saveOther = (revision: number, change: EligibilityChange) =>
      editEligibility({ pgId: other, revision, change, reason: '공통 질문 검수' });
    expect(await saveOther(0, { op: 'draft', draft })).toMatchObject({ ok: true });
    expect(await saveOther(1, { op: 'publish', id: draft.rule.id })).toMatchObject({
      ok: false,
      error: expect.stringContaining('필수 답변'),
    });
    const rows = (await listEligibility(other))!.rows;
    expect(rows.find((p) => p.id === other)!.state.published).toEqual([]);
    expect(rows.find((p) => p.id === pgId)!.state.published).toHaveLength(1);
    expect(await eligibilityHistory(other)).toHaveLength(1);
  });
  it('미래 판본 전날까지 기존 판본을 쓰고 중지한 뒤 두 판본을 모두 제외한다', async () => {
    const draft = readyDraft();
    const id = draft.rule.id;
    expect(await save(0, { op: 'draft', draft })).toMatchObject({ ok: true });
    expect(await save(1, { op: 'publish', id })).toMatchObject({ ok: true });
    const tomorrow = kstDay(new Date(Date.now() + 86400000));
    draft.rule.starts = tomorrow;
    draft.rule.channels = ['consult'];
    expect(await save(2, { op: 'draft', draft })).toMatchObject({ ok: true });
    const saved = await save(3, { op: 'publish', id });
    if (!saved.ok) throw Error(saved.error);
    const live = (day: string) =>
      saved.state.published.filter((r) => effective(r, day)).map((r) => r.channels);
    expect(live(kstDay())).toEqual([['signup']]);
    expect(live(tomorrow)).toEqual([['consult']]);
    expect(await save(4, { op: 'pause', id })).toMatchObject({ ok: true, state: { published: [] } });
    expect(await eligibilityHistory(pgId)).toHaveLength(5);
  });
  it('암묵적 전체 적용을 피하고 별도 검수 전까지는 초안으로만 둔다', () => {
    expect(newDraft(randomUUID(), '채팅', emptyState().profile).rule.channels).toEqual([]);
  });
});
