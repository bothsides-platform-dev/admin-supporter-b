import { DatabaseSync } from 'node:sqlite';
import { unseal } from './social.js';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { commissionState, lastClosed, recordSettlement } from './affiliate-ledger.js';
import { fail } from './common.js';

// The operator reconciles an existing Wise transfer. No provider or network connection is made.
const [command, code, period = lastClosed(), amount, reference, reviewed] = process.argv.slice(2);
const path = resolve(process.env.DATA_DIR || 'data', 'workspace.sqlite');
let db;
try {
  if (!existsSync(path)) fail(404, '운영 데이터베이스 경로를 확인하세요.');
  if (!['preview', 'review', 'exclude', 'record'].includes(command) || !code)
    fail(400, 'preview CODE [YYYY-MM] 또는 record CODE YYYY-MM KRW WISE_REFERENCE --reviewed');
  db = new DatabaseSync(path, { readOnly: ['review', 'preview'].includes(command) });
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
  const p = db
    .prepare('SELECT id,payee FROM affiliate_partners WHERE code=? AND user IS NOT NULL')
    .get(code);
  if (!p) fail(404, '제휴 회원을 찾을 수 없습니다.');
  if (command === 'review') {
    const recipient =
      p.payee &&
      unseal(p.payee, readFileSync(resolve(process.env.DATA_DIR || 'data', 'credential.key')));
    const customers = db
      .prepare(
        `SELECT c.org,c.self,group_concat(s.invoice) invoices FROM affiliate_customers c LEFT JOIN affiliate_sales s ON s.org=c.org
      WHERE c.partner=? GROUP BY c.org ORDER BY c.at`,
      )
      .all(p.id);
    console.log(JSON.stringify({ recipient, customers }));
  } else if (command === 'exclude') {
    if (amount !== '--reviewed')
      fail(400, 'exclude CODE ORG --reviewed 형식으로 본인·중복 결제 확인 후 기록하세요.');
    const changes = db
      .prepare('UPDATE affiliate_customers SET self=1 WHERE org=? AND partner=?')
      .run(period, p.id).changes;
    if (!changes) fail(404, '제휴 회원에게 귀속된 고객을 찾을 수 없습니다.');
    console.log(JSON.stringify({ excluded: true }));
  } else if (command === 'preview') {
    const { closed, customers, eligible, hasPayee, dueBy } = commissionState(db, p.id, period);
    console.log(
      JSON.stringify({
        code,
        period,
        closed,
        customers,
        eligible,
        hasPayee,
        dueBy: new Date(dueBy).toISOString(),
      }),
    );
  } else
    console.log(
      JSON.stringify(
        recordSettlement(db, {
          code,
          period,
          amount: Number(amount),
          reference,
          reviewed: reviewed === '--reviewed',
        }),
      ),
    );
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  db?.close();
}
