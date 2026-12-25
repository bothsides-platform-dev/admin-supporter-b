import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { describe, expect, it, vi } from 'vitest';
import { getRfpDetail, listAllRfpsPage } from '../rfps';

vi.mock('@/lib/auth/admin-session', () => ({ requireAdminPermission: vi.fn() }));

// getRfpDetail 이 select(rfps) 로 테이블 전체를 조회하므로(부분 컬럼 select 가 아님),
// 여기 rfps 테이블 DDL 은 lib/db/schema/rfps.ts 의 전 컬럼을 그대로 반영해야 한다 —
// 하나라도 빠지면 drizzle 이 생성한 SELECT 가 존재하지 않는 컬럼을 조회해 즉시 에러난다.
const SCHEMA_SQL = `
  CREATE TABLE users (id uuid PRIMARY KEY, name text NOT NULL, email text NOT NULL);
  CREATE TABLE workspaces (id uuid PRIMARY KEY, name text NOT NULL);
  CREATE TABLE biz_profiles (
    id uuid PRIMARY KEY, biz_no text, tax_type text, grade text, grade_source text NOT NULL
  );
  CREATE TABLE rfps (
    id uuid PRIMARY KEY,
    code text NOT NULL,
    buyer_ws_id uuid NOT NULL,
    biz_profile_id uuid,
    title text NOT NULL,
    memo text NOT NULL DEFAULT '',
    website_url text,
    main_products text,
    deadline timestamptz NOT NULL,
    share_token text NOT NULL,
    status text NOT NULL DEFAULT 'draft',
    awarded_bid_id uuid,
    created_by uuid NOT NULL,
    board_column_id uuid,
    required_payment_methods text[] NOT NULL DEFAULT '{}',
    custom_payment_methods jsonb NOT NULL DEFAULT '[]',
    board_visible boolean NOT NULL DEFAULT true,
    current_terms jsonb NOT NULL DEFAULT '{"_v":1}',
    hidden_from_pg text[] NOT NULL DEFAULT '{}',
    contract_type text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz
  );
  CREATE TABLE rfp_invitations (
    rfp_id uuid NOT NULL, pg_ws_id uuid NOT NULL, status text NOT NULL DEFAULT 'pending',
    sent_at timestamptz NOT NULL DEFAULT now(), opened_at timestamptz,
    UNIQUE (rfp_id, pg_ws_id)
  );
  CREATE TABLE bids (
    id uuid PRIMARY KEY,
    rfp_id uuid NOT NULL,
    pg_ws_id uuid NOT NULL,
    settle_cycle text NOT NULL,
    settle_limit numeric(14,2) NOT NULL DEFAULT '0',
    guarantee_insurance numeric(14,2) DEFAULT '0',
    signup_fee numeric(14,2) DEFAULT '0',
    quote_terms jsonb NOT NULL DEFAULT '{"_v":1}',
    payment_fees jsonb NOT NULL DEFAULT '{}',
    custom_fees jsonb NOT NULL DEFAULT '{}',
    memo text NOT NULL DEFAULT '',
    round integer NOT NULL DEFAULT 1,
    status text NOT NULL DEFAULT 'submitted',
    submitted_by uuid NOT NULL,
    submitted_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE contracts (
    id uuid PRIMARY KEY, rfp_id uuid NOT NULL, bid_id uuid NOT NULL,
    awarded_at timestamptz NOT NULL DEFAULT now(), awarded_by uuid NOT NULL
  );
  CREATE TABLE attachments (
    id uuid PRIMARY KEY, name text NOT NULL, size integer NOT NULL, mime_type text NOT NULL,
    uploaded_by uuid NOT NULL, rfp_id uuid, bid_id uuid, status text NOT NULL DEFAULT 'ready',
    uploaded_at timestamptz NOT NULL DEFAULT now()
  );
`;

const BUYER_WS = '10000000-0000-4000-8000-000000000001';
const PG_ALPHA_WS = '10000000-0000-4000-8000-000000000002';
const PG_BETA_WS = '10000000-0000-4000-8000-000000000003';
const CREATOR = '30000000-0000-4000-8000-000000000001';
const PG_ALPHA_USER = '30000000-0000-4000-8000-000000000002';
const PG_BETA_USER = '30000000-0000-4000-8000-000000000003';
const AWARDER = '30000000-0000-4000-8000-000000000004';
const BIZ_PROFILE = '40000000-0000-4000-8000-000000000001';
const RFP_ID = '20000000-0000-4000-8000-000000000001';
const BID_ALPHA_R1 = '50000000-0000-4000-8000-000000000001';
const BID_BETA_R1 = '50000000-0000-4000-8000-000000000002';
const BID_ALPHA_R2 = '50000000-0000-4000-8000-000000000003';

async function seedFullRfp(client: PGlite) {
  await client.exec(SCHEMA_SQL);
  await client.exec(`
    INSERT INTO users VALUES
      ('${CREATOR}', '작성자박', 'buyer@example.com'),
      ('${PG_ALPHA_USER}', '김PG', 'alpha@example.com'),
      ('${PG_BETA_USER}', '이PG', 'beta@example.com'),
      ('${AWARDER}', '관리자김', 'admin@example.com');
    INSERT INTO workspaces VALUES
      ('${BUYER_WS}', '테스트구매사'),
      ('${PG_ALPHA_WS}', 'AlphaPG'),
      ('${PG_BETA_WS}', 'BetaPG');
    INSERT INTO biz_profiles VALUES
      ('${BIZ_PROFILE}', '123-45-67890', 'general', 'sme1', 'admin_confirmed');
    INSERT INTO rfps (
      id, code, buyer_ws_id, biz_profile_id, title, memo, deadline, share_token,
      status, awarded_bid_id, created_by, required_payment_methods, custom_payment_methods,
      current_terms, contract_type
    ) VALUES (
      '${RFP_ID}', 'P-2609-0001', '${BUYER_WS}', '${BIZ_PROFILE}', '테스트 RFP', 'RFP 메모',
      '2026-09-20T00:00:00Z', 'share-token-xyz',
      'sent', '${BID_ALPHA_R1}', '${CREATOR}', '{card,virtual_account}',
      '[{"id":"custom-x","label":"기타수단"}]',
      '{"_v":1,"feeRate":"3.5"}', 'new'
    );
    INSERT INTO rfp_invitations (rfp_id, pg_ws_id, status, sent_at, opened_at) VALUES
      ('${RFP_ID}', '${PG_ALPHA_WS}', 'opened', '2026-09-14T00:00:00Z', '2026-09-14T00:15:00Z'),
      ('${RFP_ID}', '${PG_BETA_WS}', 'pending', '2026-09-14T00:00:00Z', NULL);
    INSERT INTO bids (id, rfp_id, pg_ws_id, settle_cycle, settle_limit, guarantee_insurance, payment_fees, custom_fees, memo, round, status, submitted_by) VALUES
      ('${BID_ALPHA_R1}', '${RFP_ID}', '${PG_ALPHA_WS}', 'D+1', '5000000.00', '1000000.00', '{"card":0.0125,"virtual_account":300}', '{"custom-x":0.02}', '견적 메모1', 1, 'submitted', '${PG_ALPHA_USER}'),
      ('${BID_ALPHA_R2}', '${RFP_ID}', '${PG_ALPHA_WS}', 'D+2', '6000000.00', '1200000.00', '{}', '{}', '', 2, 'submitted', '${PG_ALPHA_USER}'),
      ('${BID_BETA_R1}', '${RFP_ID}', '${PG_BETA_WS}', 'W+1', '3000000.00', '500000.00', '{}', '{}', 'B사 메모', 1, 'submitted', '${PG_BETA_USER}');
    INSERT INTO contracts (id, rfp_id, bid_id, awarded_by) VALUES
      ('70000000-0000-4000-8000-000000000001', '${RFP_ID}', '${BID_ALPHA_R1}', '${AWARDER}');
    INSERT INTO attachments (id, name, size, mime_type, uploaded_by, rfp_id, status) VALUES
      ('80000000-0000-4000-8000-000000000001', '견적요청서.pdf', 1024, 'application/pdf', '${CREATOR}', '${RFP_ID}', 'ready'),
      ('80000000-0000-4000-8000-000000000003', '업로드중.pdf', 10, 'application/pdf', '${CREATOR}', '${RFP_ID}', 'pending');
    INSERT INTO attachments (id, name, size, mime_type, uploaded_by, bid_id, status) VALUES
      ('80000000-0000-4000-8000-000000000002', '제안서.pdf', 2048, 'application/pdf', '${PG_ALPHA_USER}', '${BID_ALPHA_R1}', 'ready');
  `);
}

describe('getRfpDetail', () => {
  it('발송한 초대의 열람 기록을 반환하고 다른 RFP의 견적이나 초안은 응답으로 세지 않는다', async ({ onTestFinished }) => {
    const client = new PGlite();
    onTestFinished(() => client.close());
    await seedFullRfp(client);
    const unsentPg = '10000000-0000-4000-8000-000000000004';
    const otherRfp = '20000000-0000-4000-8000-000000000002';
    await client.exec(`
      INSERT INTO workspaces VALUES ('${unsentPg}', 'GammaPG');
      INSERT INTO rfps (id, code, buyer_ws_id, title, deadline, share_token, status, created_by)
      VALUES ('${otherRfp}', 'P-2609-0002', '${BUYER_WS}', '다른 RFP', now(), 'other', 'sent', '${CREATOR}');
      INSERT INTO rfp_invitations (rfp_id, pg_ws_id, status) VALUES
        ('${RFP_ID}', '${unsentPg}', 'draft'),
        ('${otherRfp}', '${unsentPg}', 'pending'),
        ('${otherRfp}', '${PG_ALPHA_WS}', 'accepted');
      UPDATE bids SET rfp_id = '${otherRfp}' WHERE pg_ws_id = '${PG_ALPHA_WS}';
      UPDATE bids SET status = 'draft' WHERE id = '${BID_BETA_R1}';
    `);

    const detail = await getRfpDetail(RFP_ID, drizzle(client));
    const sentAt = new Date('2026-09-14T00:00:00Z');
    expect(detail?.pgResponses).toEqual([
      { pgWsId: PG_ALPHA_WS, pgWsName: 'AlphaPG', sentAt, openedAt: new Date('2026-09-14T00:15:00Z'), latestBid: null },
      { pgWsId: PG_BETA_WS, pgWsName: 'BetaPG', sentAt, openedAt: null, latestBid: null },
    ]);
  });

  it('재견적은 PG당 한 줄로 묶고, 이후 초안이 있어도 마지막 제출 회차와 철회를 보존한다', async ({ onTestFinished }) => {
    const client = new PGlite();
    onTestFinished(() => client.close());
    await seedFullRfp(client);
    await client.exec(`
      UPDATE bids SET status = 'withdrawn' WHERE id = '${BID_ALPHA_R2}';
      INSERT INTO bids (id, rfp_id, pg_ws_id, settle_cycle, round, status, submitted_by)
      VALUES (gen_random_uuid(), '${RFP_ID}', '${PG_ALPHA_WS}', 'D+1', 3, 'draft', '${PG_ALPHA_USER}');
    `);

    const detail = await getRfpDetail(RFP_ID, drizzle(client));
    expect(detail?.pgResponses.map(({ pgWsId, latestBid }) => [pgWsId, latestBid])).toEqual([
      [PG_ALPHA_WS, { round: 2, status: 'withdrawn' }],
      [PG_BETA_WS, { round: 1, status: 'submitted' }],
    ]);
  });

  it('v2 상태가 숫자 열보다 우선하며 NULL을 0으로 노출하지 않는다', async () => {
    const client = new PGlite();
    await seedFullRfp(client);
    const terms = {
      _v: 2,
      signupFee: { state: 'negotiable' },
      guaranteeInsurance: { state: 'not_applicable' },
      fees: {
        'card:general': { state: 'unset' },
        virtual_account: { state: 'confirmed', value: 0 },
      },
    };
    await client.query(
      'UPDATE bids SET quote_terms=$1, signup_fee=NULL, guarantee_insurance=NULL WHERE id=$2',
      [JSON.stringify(terms), BID_ALPHA_R1],
    );
    const detail = await getRfpDetail(RFP_ID, drizzle(client));
    expect(detail!.bids[0]).toMatchObject({
      signupFee: null,
      guaranteeInsurance: null,
      signupFeeText: '협의 필요',
      guaranteeInsuranceText: '해당 없음',
      quoteTerms: terms,
      paymentFees: { virtual_account: 0 },
      customFees: {},
    });
    expect(detail!.bids[0].paymentFees.card).toBeUndefined();
    await client.close();
  });
  it.each([
    ['알 수 없는 판본', { _v: 99 }],
    ['판본 누락', {}],
    ['정액 수수료 단위 오류', {
      _v: 2,
      signupFee: { state: 'confirmed', value: 1 },
      guaranteeInsurance: { state: 'negotiable' },
      fees: { virtual_account: { state: 'confirmed', value: 0.2 } },
    }],
  ])('%s이면 조건 전체를 미입력으로 읽는다', async (_reason, document) => {
    const client = new PGlite();
    try {
      await seedFullRfp(client);
      await client.query('UPDATE bids SET quote_terms=$1 WHERE id=$2', [
        JSON.stringify(document),
        BID_ALPHA_R1,
      ]);
      const detail = await getRfpDetail(RFP_ID, drizzle(client));
      expect(detail?.bids[0]).toMatchObject({
        signupFee: null,
        guaranteeInsurance: null,
        signupFeeText: '미입력',
        guaranteeInsuranceText: '미입력',
        paymentFees: {},
        customFees: {},
        quoteTerms: { _v: 2, signupFee: { state: 'unset' }, guaranteeInsurance: { state: 'unset' }, fees: {} },
      });
      expect(detail?.feeRows.find(row => row.label === '가상계좌')?.cells[0].value).toBe('미입력');
    } finally {
      await client.close();
    }
  });

  it('같은 PG의 v1·v2 재견적을 한 표에서 요청 순서와 판본별 표시로 읽는다', async ({ onTestFinished }) => {
    const client = new PGlite();
    onTestFinished(() => client.close());
    await seedFullRfp(client);
    await client.exec(`
      UPDATE rfps SET required_payment_methods = '{card,naver_pay,card,virtual_account}',
        custom_payment_methods = '[{"id":"requested","label":"요청 기타수단"},{"id":"unfilled","label":"미제출 기타수단"}]';
    `);
    await client.query(
      'UPDATE bids SET signup_fee=0, guarantee_insurance=NULL, payment_fees=$1, custom_fees=$2 WHERE id=$3',
      [
        JSON.stringify({ card: 0.028, naver_pay: { general: 0.025, sole: 0 }, virtual_account: 300, overseas_card: 0.033 }),
        JSON.stringify({ 'legacy-extra': 0.012 }),
        BID_ALPHA_R1,
      ],
    );
    await client.query('UPDATE bids SET quote_terms=$1 WHERE id=$2', [
      JSON.stringify({
        _v: 2,
        signupFee: { state: 'negotiable' },
        guaranteeInsurance: { state: 'confirmed', value: 0 },
        fees: {
          'card:general': { state: 'confirmed', value: 0.028 },
          virtual_account: { state: 'confirmed', value: 300 },
          mobile: { state: 'negotiable' },
          gift_card: { state: 'confirmed', value: 0.01387654 },
          requested: { state: 'not_applicable' },
          'open-extra': { state: 'negotiable' },
          'confirmed-extra': { state: 'confirmed', value: 0 },
        },
      }),
      BID_ALPHA_R2,
    ]);
    const detail = await getRfpDetail(RFP_ID, drizzle(client));
    if (!detail) throw new Error('detail must not be null');
    expect(detail.bids.slice(0, 2).map(bid => [bid.round, bid.signupFeeText, bid.guaranteeInsuranceText])).toEqual([
      [1, '0원', '미입력'], [2, '협의 필요', '0원'],
    ]);
    const emptyTiers = ['영세', '중소1', '중소2', '중소3', '일반'].map(label => ({ label, value: '미입력' }));
    expect(detail.feeRows.map(row => row.cells.map(cell => cell.bidId))).toEqual(
      detail.feeRows.map(() => [BID_ALPHA_R1, BID_ALPHA_R2, BID_BETA_R1]),
    );
    expect(detail.feeRows.map(row => [row.label, ...row.cells.slice(0, 2).map(cell => cell.value)])).toEqual([
      ['카드', '2.80%', { lines: [...emptyTiers.slice(0, 4), { label: '일반', value: '2.8%' }], compact: false }],
      ['네이버페이',
        { lines: [{ label: '영세', value: '0.00%' }, { label: '일반', value: '2.50%' }], compact: true },
        { lines: emptyTiers, compact: false }],
      ['가상계좌', '300원 (건당)', '300원/건'],
      ['해외카드', '3.30%', '미입력'],
      ['상품권', null, '1.387654%'],
      ['휴대폰결제', null, '협의 필요'],
      ['요청 기타수단', null, '해당 없음'],
      ['미제출 기타수단', null, '미입력'],
      ['legacy-extra', '1.20%', '미입력'],
      ['confirmed-extra', null, '0%'],
      ['open-extra', null, '협의 필요'],
    ]);
  });

  it('구매사/작성자/사업자정보/견적/낙찰/첨부를 모두 정규화해 반환한다', async () => {
    const client = new PGlite();
    await seedFullRfp(client);
    const db = drizzle(client);

    const detail = await getRfpDetail(RFP_ID, db);
    if (!detail) throw new Error('detail must not be null');

    expect(detail.rfp.code).toBe('P-2609-0001');
    expect(detail.buyerName).toBe('테스트구매사');
    expect(detail.createdByName).toBe('작성자박');
    expect(detail.bizProfile).toEqual({
      bizNo: '123-45-67890',
      taxType: 'general',
      grade: 'sme1',
      gradeSource: 'admin_confirmed',
    });
    expect(detail.currentTerms.feeRate).toBe('3.5');
    expect(detail.customPaymentMethods).toEqual([{ id: 'custom-x', label: '기타수단' }]);

    // 정렬: pgWsName asc, round asc — 같은 PG(AlphaPG)가 라운드별로 분리된 열이 된다.
    expect(detail.bids.map((b) => [b.pgWsName, b.round])).toEqual([
      ['AlphaPG', 1],
      ['AlphaPG', 2],
      ['BetaPG', 1],
    ]);

    const first = detail.bids[0];
    // numeric(14,2) 컬럼은 drizzle-postgres 가 문자열로 반환한다 — Number 변환 확인.
    expect(first.settleLimit).toBe(5000000);
    expect(typeof first.settleLimit).toBe('number');
    expect(first.guaranteeInsurance).toBe(1000000);
    expect(first.paymentFees).toEqual({ card: 0.0125, virtual_account: 300 });
    expect(first.customFees).toEqual({ 'custom-x': 0.02 });

    expect(detail.contract).toEqual(
      expect.objectContaining({
        bidId: BID_ALPHA_R1,
        awardedByName: '관리자김',
      }),
    );

    // status='pending' 인 업로드중 첨부는 제외되어야 한다.
    expect(detail.attachments).toEqual([expect.objectContaining({ name: '견적요청서.pdf' })]);
    expect(detail.proposalAttachments).toEqual([expect.objectContaining({ name: '제안서.pdf' })]);
  });

  it('존재하지 않는 RFP id 는 null 을 반환한다', async () => {
    const client = new PGlite();
    await seedFullRfp(client);
    const db = drizzle(client);

    expect(await getRfpDetail('99999999-0000-4000-8000-000000000099', db)).toBeNull();
  });

  it('bizProfile 이 없고 견적이 하나도 없으면 bizProfile=null, 견적/계약/제안서 첨부가 모두 빈 배열이다', async () => {
    const client = new PGlite();
    await client.exec(SCHEMA_SQL);
    await client.exec(`
      INSERT INTO users VALUES ('${CREATOR}', '작성자박', 'buyer@example.com');
      INSERT INTO workspaces VALUES ('${BUYER_WS}', '테스트구매사');
      INSERT INTO rfps (id, code, buyer_ws_id, biz_profile_id, title, deadline, share_token, created_by)
      VALUES ('${RFP_ID}', 'P-2609-0002', '${BUYER_WS}', NULL, '견적 없는 RFP', '2026-09-20T00:00:00Z', 'tok', '${CREATOR}');
    `);
    const db = drizzle(client);

    const detail = await getRfpDetail(RFP_ID, db);
    if (!detail) throw new Error('detail must not be null');

    expect(detail.bizProfile).toBeNull();
    expect(detail.pgResponses).toEqual([]);
    expect(detail.bids).toEqual([]);
    expect(detail.contract).toBeNull();
    // bidIds가 비어있으면 proposalAttachments 쿼리 자체를 건너뛴다(단축 분기).
    expect(detail.proposalAttachments).toEqual([]);
    expect(detail.currentTerms._v).toBe(1);
  });

  it('customPaymentMethods/paymentFees가 배열/객체가 아닌 잘못된 모양으로 저장돼 있어도 500 대신 빈 값으로 fail-safe 처리한다', async () => {
    const client = new PGlite();
    await client.exec(SCHEMA_SQL);
    const bidId = '50000000-0000-4000-8000-000000000099';
    await client.exec(`
      INSERT INTO users VALUES ('${CREATOR}', '작성자박', 'buyer@example.com'), ('${PG_ALPHA_USER}', '김PG', 'alpha@example.com');
      INSERT INTO workspaces VALUES ('${BUYER_WS}', '테스트구매사'), ('${PG_ALPHA_WS}', 'AlphaPG');
      INSERT INTO rfps (id, code, buyer_ws_id, biz_profile_id, title, deadline, share_token, created_by, custom_payment_methods)
      VALUES ('${RFP_ID}', 'P-2609-0004', '${BUYER_WS}', NULL, '모양이 잘못된 RFP', '2026-09-20T00:00:00Z', 'tok3', '${CREATOR}', '{}'::jsonb);
      INSERT INTO bids (id, rfp_id, pg_ws_id, settle_cycle, payment_fees, custom_fees, round, status, submitted_by)
      VALUES ('${bidId}', '${RFP_ID}', '${PG_ALPHA_WS}', 'D+1', '"오타로 문자열이 들어감"'::jsonb, '[1,2,3]'::jsonb, 1, 'submitted', '${PG_ALPHA_USER}');
    `);
    const db = drizzle(client);

    const detail = await getRfpDetail(RFP_ID, db);
    if (!detail) throw new Error('detail must not be null');

    // customPaymentMethods 는 배열이어야 하는데 객체({})로 저장됨 → 크래시 없이 [].
    expect(detail.customPaymentMethods).toEqual([]);
    // paymentFees 는 객체여야 하는데 문자열로 저장됨, customFees 는 배열로 저장됨 → 둘 다 {}.
    expect(detail.bids[0].paymentFees).toEqual({});
    expect(detail.bids[0].customFees).toEqual({});
  });

  it('customPaymentMethods 배열 안에 모양이 잘못된 원소(null, id/label 이 문자열 아님)가 섞여 있어도 그 원소만 걸러낸다', async () => {
    const client = new PGlite();
    await client.exec(SCHEMA_SQL);
    await client.exec(`
      INSERT INTO users VALUES ('${CREATOR}', '작성자박', 'buyer@example.com');
      INSERT INTO workspaces VALUES ('${BUYER_WS}', '테스트구매사');
      INSERT INTO rfps (id, code, buyer_ws_id, biz_profile_id, title, deadline, share_token, created_by, custom_payment_methods)
      VALUES (
        '${RFP_ID}', 'P-2609-0005', '${BUYER_WS}', NULL, '원소가 섞인 RFP', '2026-09-20T00:00:00Z', 'tok4', '${CREATOR}',
        '[null, {"id": 123, "label": "숫자 id"}, {"id": "ok-1", "label": {}}, {"id": "ok-2", "label": "정상"}]'::jsonb
      );
    `);
    const db = drizzle(client);

    const detail = await getRfpDetail(RFP_ID, db);
    if (!detail) throw new Error('detail must not be null');

    expect(detail.customPaymentMethods).toEqual([{ id: 'ok-2', label: '정상' }]);
  });
});

describe('listAllRfpsPage', () => {
  it('구매사명을 조인해 반환하고 q/status 로 필터링한다', async () => {
    const client = new PGlite();
    await seedFullRfp(client);
    const db = drizzle(client);

    expect(await listAllRfpsPage({}, db)).toEqual({
      rows: [
        expect.objectContaining({
          code: 'P-2609-0001',
          buyerName: '테스트구매사',
          status: 'sent',
        }),
      ],
      total: 1,
      page: 1,
    });

    expect(await listAllRfpsPage({ q: '존재하지않음' }, db)).toMatchObject({ rows: [], total: 0 });
    expect(await listAllRfpsPage({ status: 'draft' }, db)).toMatchObject({ rows: [], total: 0 });
    expect(await listAllRfpsPage({ status: 'sent' }, db)).toMatchObject({ total: 1 });
  });
});
