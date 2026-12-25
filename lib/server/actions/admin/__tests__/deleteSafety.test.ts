import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { deleteWorkspaceAction } from '../deleteWorkspaceAction';
import { deleteUserAction } from '../deleteUserAction';
import { deleteRfpAction } from '../deleteRfpAction';
import { getRfpDeletionImpact, getUserDeletionImpact, getWorkspaceDeletionImpact } from '@/lib/server/queries/admin/deletion-impact';

let client: PGlite;
let db: ReturnType<typeof drizzle>;
vi.mock('@/lib/server/actions/auth/_shared', () => ({ actionDb: () => db }));
vi.mock('@/lib/auth/admin-session', () => ({ requireAdminPermission: async () => ({ adminId: 'admin@example.com', role: 'super_admin' }) }));
vi.mock('next/navigation', () => ({ redirect: (path: string) => { throw new Error(`REDIRECT:${path}`); } }));

const buyer = '10000000-0000-4000-8000-000000000001';
const seller = '10000000-0000-4000-8000-000000000002';
const rfp = '20000000-0000-4000-8000-000000000001';
const invitation = '30000000-0000-4000-8000-000000000001';
const bid = '40000000-0000-4000-8000-000000000001';
const user = '50000000-0000-4000-8000-000000000001';

beforeEach(async () => {
  client = new PGlite();
  db = drizzle(client);
  await client.exec(`
    CREATE TABLE workspaces (id uuid PRIMARY KEY, name text NOT NULL, type text NOT NULL, status text NOT NULL);
    CREATE TABLE admin_audit_logs (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor text NOT NULL, action text NOT NULL, entity_type text NOT NULL, entity_id uuid NOT NULL, payload_json jsonb, occurred_at timestamptz DEFAULT now());
    CREATE TABLE users (id uuid PRIMARY KEY, email text NOT NULL, name text NOT NULL);
    CREATE TABLE biz_profiles (grade_confirmed_by uuid);
    CREATE TABLE rfps (id uuid PRIMARY KEY, code text NOT NULL, title text NOT NULL, status text NOT NULL, buyer_ws_id uuid NOT NULL REFERENCES workspaces(id), created_by uuid, awarded_bid_id uuid);
    CREATE TABLE rfp_invitations (id uuid PRIMARY KEY, rfp_id uuid REFERENCES rfps(id) ON DELETE CASCADE, pg_ws_id uuid REFERENCES workspaces(id));
    CREATE TABLE bids (id uuid PRIMARY KEY, rfp_id uuid NOT NULL REFERENCES rfps(id) ON DELETE CASCADE, pg_ws_id uuid NOT NULL REFERENCES workspaces(id), invitation_id uuid REFERENCES rfp_invitations(id), submitted_by uuid);
    CREATE TABLE contracts (id uuid PRIMARY KEY, rfp_id uuid REFERENCES rfps(id) ON DELETE CASCADE, bid_id uuid REFERENCES bids(id), awarded_by uuid);
    CREATE TABLE pg_agreement_rates (pg_ws_id uuid PRIMARY KEY REFERENCES workspaces(id));
    CREATE TABLE workspace_members (workspace_id uuid, user_id uuid);
    CREATE TABLE verification_applications (workspace_id uuid);
    CREATE TABLE rfp_allowed_pg (rfp_id uuid, pg_ws_id uuid);
    CREATE TABLE rfp_pg_requests (rfp_id uuid, pg_ws_id uuid, created_by_user_id uuid);
    CREATE TABLE workspace_invitations (workspace_id uuid, invited_by_user_id uuid);
    CREATE TABLE rfp_requote_requests (rfp_id uuid, pg_ws_id uuid, created_by_user_id uuid);
    CREATE TABLE bid_notes (id uuid PRIMARY KEY, bid_id uuid, author_id uuid);
    CREATE TABLE attachments (rfp_id uuid, bid_id uuid, bid_note_id uuid, chat_message_id uuid, rfp_team_message_id uuid, uploaded_by uuid);
    CREATE TABLE chat_conversations (id uuid PRIMARY KEY, buyer_ws_id uuid, pg_ws_id uuid);
    CREATE TABLE chat_messages (id uuid PRIMARY KEY, conversation_id uuid, author_user_id uuid);
    CREATE TABLE rfp_team_messages (id uuid PRIMARY KEY, workspace_id uuid, rfp_id uuid, author_user_id uuid);
    CREATE TABLE notifications (workspace_id uuid);
    CREATE TABLE columns (workspace_id uuid);
    CREATE TABLE pg_profiles (workspace_id uuid);
    CREATE TABLE pg_recommendation_members (pg_ws_id uuid);
    CREATE TABLE bid_quote_templates (created_by uuid);
    CREATE TABLE chat_message_templates (created_by uuid);
    CREATE TABLE rfp_pg_reviews (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rfp_id uuid REFERENCES rfps(id) ON DELETE CASCADE, pg_ws_id uuid REFERENCES workspaces(id) ON DELETE CASCADE);
    CREATE TABLE signing_contracts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rfp_id uuid REFERENCES rfps(id) ON DELETE CASCADE, created_by uuid REFERENCES users(id), claimed_for_send_by uuid REFERENCES users(id));
    CREATE TABLE signing_participants (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), contract_id uuid REFERENCES signing_contracts(id) ON DELETE CASCADE, user_id uuid REFERENCES users(id));
    CREATE TABLE contract_archives (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid REFERENCES workspaces(id) ON DELETE CASCADE, created_by uuid REFERENCES users(id));
    CREATE TABLE instant_requests (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), buyer_id uuid REFERENCES workspaces(id), creator uuid REFERENCES users(id));
    CREATE TABLE instant_attempts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), pg_id uuid REFERENCES workspaces(id), consent_by uuid REFERENCES users(id), selected_by uuid REFERENCES users(id));
    CREATE TABLE user_signup_consents (user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE);
    INSERT INTO users VALUES ('${user}', 'member@example.com', '테스트 회원');
    INSERT INTO workspaces VALUES ('${buyer}', '테스트 구매사', 'buyer', 'active'), ('${seller}', '테스트 PG', 'pg', 'active');
    INSERT INTO rfps (id, code, title, status, buyer_ws_id) VALUES ('${rfp}', 'P-TEST-1', '테스트 RFP', 'sent', '${buyer}');
    INSERT INTO rfp_invitations VALUES ('${invitation}', '${rfp}', '${seller}');
    INSERT INTO bids (id, rfp_id, pg_ws_id, invitation_id) VALUES ('${bid}', '${rfp}', '${seller}', '${invitation}');
    INSERT INTO contracts (id, rfp_id, bid_id) VALUES (gen_random_uuid(), '${rfp}', '${bid}');
    INSERT INTO attachments (rfp_id) VALUES ('${rfp}');
  `);
});

it('회원의 보존 대상 기록을 차단으로 표시하고 삭제 액션에서도 거부한다', async () => {
  await client.query('UPDATE rfps SET created_by = $1 WHERE id = $2', [user, rfp]);
  expect(await getUserDeletionImpact(user)).toEqual(expect.arrayContaining([{ label: '생성한 RFP', count: 1, kind: 'blocked' }]));
  expect(await deleteUserAction(user, '테스트 회원')).toMatchObject({ status: 'error' });
  expect((await client.query('SELECT * FROM users WHERE id = $1', [user])).rows).toHaveLength(1);
  expect((await client.query('SELECT * FROM admin_audit_logs')).rows).toHaveLength(0);
});

it('보존 대상 기록은 종류마다 화면 표시와 삭제 거부가 일치한다', async () => {
  await client.exec(`
    INSERT INTO rfp_requote_requests DEFAULT VALUES;
    INSERT INTO rfp_pg_requests DEFAULT VALUES;
    INSERT INTO chat_message_templates DEFAULT VALUES;
    INSERT INTO chat_messages (id) VALUES (gen_random_uuid());
    INSERT INTO bid_notes (id) VALUES (gen_random_uuid());
    INSERT INTO rfp_team_messages (id) VALUES (gen_random_uuid());
    INSERT INTO signing_contracts DEFAULT VALUES;
    INSERT INTO signing_participants DEFAULT VALUES;
    INSERT INTO contract_archives DEFAULT VALUES;
    INSERT INTO instant_requests DEFAULT VALUES;
    INSERT INTO instant_attempts DEFAULT VALUES;
  `);
  for (const [label, table, column] of [
    ['생성한 RFP', 'rfps', 'created_by'],
    ['제출한 입찰', 'bids', 'submitted_by'],
    ['체결한 계약', 'contracts', 'awarded_by'],
    ['업로드한 첨부파일', 'attachments', 'uploaded_by'],
    ['작성한 채팅 템플릿', 'chat_message_templates', 'created_by'],
    ['생성한 재견적 요청', 'rfp_requote_requests', 'created_by_user_id'],
    ['작성한 채팅', 'chat_messages', 'author_user_id'],
    ['작성한 입찰 메모', 'bid_notes', 'author_id'],
    ['작성한 RFP 팀 메시지', 'rfp_team_messages', 'author_user_id'],
    ['생성한 RFP 참여 요청', 'rfp_pg_requests', 'created_by_user_id'],
    ['만들거나 발송한 전자계약', 'signing_contracts', 'created_by'],
    ['만들거나 발송한 전자계약', 'signing_contracts', 'claimed_for_send_by'],
    ['서명자로 등록된 전자계약', 'signing_participants', 'user_id'],
    ['보관한 계약서', 'contract_archives', 'created_by'],
    ['즉시 견적 요청', 'instant_requests', 'creator'],
    ['즉시 견적 신청', 'instant_attempts', 'consent_by'],
    ['즉시 견적 신청', 'instant_attempts', 'selected_by'],
  ]) {
    await client.query(`UPDATE ${table} SET ${column} = $1`, [user]);
    expect(await getUserDeletionImpact(user)).toEqual([{ label, count: 1, kind: 'blocked' }]);
    expect(await deleteUserAction(user, '테스트 회원'), label).toMatchObject({ status: 'error' });
    await client.exec(`UPDATE ${table} SET ${column} = NULL`);
  }
  expect((await client.query('SELECT * FROM users WHERE id = $1', [user])).rows).toHaveLength(1);
});

it('함께 지워지는 기록만 있는 회원은 삭제할 수 있다', async () => {
  await client.query('INSERT INTO workspace_members VALUES ($1, $2)', [buyer, user]);
  await client.query('INSERT INTO workspace_invitations VALUES ($1, $2)', [buyer, user]);
  await client.query('INSERT INTO bid_quote_templates VALUES ($1)', [user]);
  await client.query('INSERT INTO user_signup_consents VALUES ($1)', [user]);
  expect(await getUserDeletionImpact(user)).toEqual([
    { label: '소속 멤버십', count: 1, kind: 'deleted' },
    { label: '발송한 초대', count: 1, kind: 'deleted' },
    { label: '저장한 견적 템플릿', count: 1, kind: 'deleted' },
    { label: '가입 약관 동의', count: 1, kind: 'deleted' },
  ]);
  await expect(deleteUserAction(user, '테스트 회원', '/users')).rejects.toThrow('REDIRECT:/users');
  expect((await client.query('SELECT * FROM users')).rows).toHaveLength(0);
});

it('회원 삭제도 현재 이름을 서버에서 검증한다', async () => {
  expect(await deleteUserAction(user, '틀린 이름')).toMatchObject({ status: 'error' });
  expect((await client.query('SELECT * FROM users WHERE id = $1', [user])).rows).toHaveLength(1);
});
afterEach(async () => { await client.close(); });

it('확인 이름이 다르면 삭제와 감사 로그 기록을 모두 막는다', async () => {
  expect(await deleteWorkspaceAction(buyer, '/buyers', '다른 회사')).toMatchObject({ status: 'error' });
  expect((await client.query('SELECT id FROM workspaces WHERE id = $1', [buyer])).rows).toHaveLength(1);
  expect((await client.query('SELECT * FROM admin_audit_logs')).rows).toHaveLength(0);
});

it('RFP 삭제 시 연결 기록을 미리 보여주고 제목 확인 뒤 관련 행과 감사 로그를 처리한다', async () => {
  expect(await getRfpDeletionImpact(rfp)).toEqual(expect.arrayContaining([
    { label: '입찰', count: 1, kind: 'deleted' },
    { label: '계약', count: 1, kind: 'deleted' },
    { label: '첨부파일', count: 1, kind: 'deleted' },
  ]));
  expect(await deleteRfpAction(rfp, '틀린 제목')).toMatchObject({ status: 'error' });
  expect((await client.query('SELECT * FROM admin_audit_logs')).rows).toHaveLength(0);

  await expect(deleteRfpAction(rfp, '테스트 RFP', '/rfps?status=sent')).rejects.toThrow('REDIRECT:/rfps?status=sent');
  expect((await client.query('SELECT * FROM rfps')).rows).toHaveLength(0);
  expect((await client.query('SELECT * FROM bids')).rows).toHaveLength(0);
  expect((await client.query('SELECT * FROM contracts')).rows).toHaveLength(0);
  expect((await client.query('SELECT * FROM admin_audit_logs')).rows).toMatchObject([
    { action: 'rfp.hard_delete', entity_type: 'rfp', entity_id: rfp },
  ]);
});

it('RFP 삭제가 실패하면 감사 로그와 연결 기록을 롤백한다', async () => {
  await client.exec(`CREATE FUNCTION deny_rfp_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'blocked'; END $$;
    CREATE TRIGGER deny_delete BEFORE DELETE ON rfps FOR EACH ROW EXECUTE FUNCTION deny_rfp_delete();`);
  await expect(deleteRfpAction(rfp, '테스트 RFP')).rejects.toThrow('Failed query');
  expect((await client.query('SELECT * FROM admin_audit_logs')).rows).toHaveLength(0);
  expect((await client.query('SELECT * FROM rfps')).rows).toHaveLength(1);
  expect((await client.query('SELECT * FROM bids')).rows).toHaveLength(1);
  expect((await client.query('SELECT * FROM contracts')).rows).toHaveLength(1);
});

it('연쇄 삭제될 RFP, 입찰, 계약, 첨부파일을 미리 센다', async () => {
  const impact = await getWorkspaceDeletionImpact(buyer);
  expect(impact).toEqual(expect.arrayContaining([
    { label: 'RFP', count: 1, kind: 'deleted' },
    { label: '입찰', count: 1, kind: 'deleted' },
    { label: '계약', count: 1, kind: 'deleted' },
    { label: '첨부파일', count: 1, kind: 'deleted' },
    { label: 'RFP 초대', count: 1, kind: 'deleted' },
  ]));
});

it('확인된 구매사 삭제 시 참조 순서대로 지우고 감사 기록을 남긴다', async () => {
  await expect(deleteWorkspaceAction(buyer, '/buyers', '테스트 구매사')).rejects.toThrow('REDIRECT:/buyers');
  expect((await client.query('SELECT * FROM workspaces WHERE id = $1', [buyer])).rows).toHaveLength(0);
  expect((await client.query('SELECT * FROM rfps')).rows).toHaveLength(0);
  expect((await client.query('SELECT * FROM bids')).rows).toHaveLength(0);
  expect((await client.query('SELECT action FROM admin_audit_logs')).rows).toEqual([{ action: 'workspace.hard_delete' }]);
});

it('감사 로그 삽입 뒤 삭제가 실패하면 전체 트랜잭션을 롤백한다', async () => {
  await client.exec(`CREATE FUNCTION deny_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'blocked'; END $$;
    CREATE TRIGGER deny_workspace_delete BEFORE DELETE ON workspaces FOR EACH ROW EXECUTE FUNCTION deny_delete();`);
  await expect(deleteWorkspaceAction(buyer, '/buyers', '테스트 구매사')).rejects.toThrow('Failed query');
  expect((await client.query('SELECT * FROM admin_audit_logs')).rows).toHaveLength(0);
  expect((await client.query('SELECT * FROM rfps')).rows).toHaveLength(1);
  expect((await client.query('SELECT * FROM bids')).rows).toHaveLength(1);
});

const count = async (table: string) => (await client.query(`SELECT 1 FROM ${table}`)).rows.length;

it('전자계약이 있는 RFP는 이유를 표시하고 삭제하지 않는다', async () => {
  await client.query('INSERT INTO signing_contracts (rfp_id) VALUES ($1)', [rfp]);
  expect(await getRfpDeletionImpact(rfp)).toContainEqual({ label: '전자계약', count: 1, kind: 'blocked' });
  expect(await deleteRfpAction(rfp, '테스트 RFP')).toEqual({ status: 'error', message: '보존 대상 기록(전자계약)이 있어 삭제할 수 없습니다.' });
  expect([await count('rfps'), await count('signing_contracts'), await count('admin_audit_logs')]).toEqual([1, 1, 0]);
});

it('워크스페이스의 보존 대상 기록은 종류마다 화면 표시와 삭제 거부가 일치한다', async () => {
  for (const [label, table, column, id, path, name] of [
    ['즉시 견적 요청', 'instant_requests', 'buyer_id', buyer, '/buyers', '테스트 구매사'],
    ['즉시 견적 신청', 'instant_attempts', 'pg_id', seller, '/sellers', '테스트 PG'],
    ['보관한 계약서', 'contract_archives', 'workspace_id', buyer, '/buyers', '테스트 구매사'],
    ['보관한 계약서', 'contract_archives', 'workspace_id', seller, '/sellers', '테스트 PG'],
    ['전자계약', 'signing_contracts', 'rfp_id', buyer, '/buyers', '테스트 구매사'],
  ] as const) {
    await client.query(`INSERT INTO ${table} (${column}) VALUES ($1)`, [table === 'signing_contracts' ? rfp : id]);
    expect((await getWorkspaceDeletionImpact(id)).filter((item) => item.kind === 'blocked'), label).toEqual([{ label, count: 1, kind: 'blocked' }]);
    expect(await deleteWorkspaceAction(id, path, name), label).toMatchObject({ status: 'error', message: expect.stringContaining(label) });
    await client.exec(`DELETE FROM ${table}`);
  }
  expect([await count('workspaces'), await count('rfps'), await count('bids'), await count('admin_audit_logs')]).toEqual([2, 1, 1, 0]);
});

it('PG는 선정된 견적에 전자계약이 있을 때만 삭제를 막는다', async () => {
  await client.query('INSERT INTO signing_contracts (rfp_id) VALUES ($1)', [rfp]);
  expect((await getWorkspaceDeletionImpact(seller)).some((item) => item.kind === 'blocked')).toBe(false);
  await client.query('UPDATE rfps SET awarded_bid_id = $1', [bid]);
  expect(await getWorkspaceDeletionImpact(seller)).toContainEqual({ label: '전자계약', count: 1, kind: 'blocked' });
  expect(await deleteWorkspaceAction(seller, '/sellers', '테스트 PG')).toMatchObject({ status: 'error' });
});

it('함께 지워지는 맞춤 상담을 RFP와 워크스페이스 화면에 표시한다', async () => {
  await client.query('INSERT INTO rfp_pg_reviews (rfp_id, pg_ws_id) VALUES ($1, $2)', [rfp, seller]);
  const consultation = { label: '맞춤 상담', count: 1, kind: 'deleted' };
  expect(await getRfpDeletionImpact(rfp)).toContainEqual(consultation);
  expect(await getWorkspaceDeletionImpact(buyer)).toContainEqual(consultation);
  expect(await getWorkspaceDeletionImpact(seller)).toContainEqual(consultation);
});

it('목록에 없는 기록이 외래키로 삭제를 막아도 오류 화면 대신 안내하고 롤백한다', async () => {
  await client.exec(`
    CREATE TABLE new_records (user_id uuid REFERENCES users(id), workspace_id uuid REFERENCES workspaces(id), rfp_id uuid REFERENCES rfps(id));
    INSERT INTO new_records VALUES ('${user}', NULL, NULL), (NULL, '${buyer}', NULL), (NULL, NULL, '${rfp}');
  `);
  const refused = { status: 'error', message: '다른 기록에서 사용 중이라 삭제할 수 없습니다. 개발팀에 확인해 주세요.' };
  expect(await deleteUserAction(user, '테스트 회원')).toEqual(refused);
  expect(await deleteRfpAction(rfp, '테스트 RFP')).toEqual(refused);
  await client.exec('DELETE FROM new_records WHERE rfp_id IS NOT NULL');
  expect(await deleteWorkspaceAction(buyer, '/buyers', '테스트 구매사')).toEqual(refused);
  expect([await count('users'), await count('workspaces'), await count('rfps'), await count('contracts'), await count('admin_audit_logs')]).toEqual([1, 2, 1, 1, 0]);
});
