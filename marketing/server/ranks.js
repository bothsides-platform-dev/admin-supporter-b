import { suggestRankKeywords } from './rank-keywords.js';
import {
  rankEntitlementFilter,
  initRankMobile,
  mobileConfigured,
  queueMobile,
  captureState,
  setCapture,
  mobileHistory,
} from './rank-mobile.js';
import { rankEvidence } from './rank-evidence.js';
import { canonical, shopCatalog } from './rank-urls.js';
import { randomUUID } from 'node:crypto';
import { csvRows, readWorkbook } from './import-table.js';
import { fail, stringField, transaction } from './common.js';

const categories = { blog: '블로그', cafe: '카페', shop: '쇼핑', place: '플레이스' };
const searchTypes = { blog: 'blog', cafe: 'cafearticle', shop: 'shop' };
const fields = ['keyword', 'url', 'category', 'advertiser', 'memo', 'region', 'time'];
const headers = ['키워드', '링크', '유형', '광고주', '메모', '지역', '측정 시각'];
const statusText = { found: '순위 확인', missing: '조회 범위 밖', error: '측정 오류' };
const day = 86400000;
const clean = (value, label, max) => stringField(value ?? '', label, max, false);
const nowOf = (ctx) => (ctx.now ? ctx.now() : Date.now());
const configured = (ctx) => Boolean(ctx.env.NAVER_CLIENT_ID && ctx.env.NAVER_CLIENT_SECRET);

export function initRanks(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS rank_targets (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    keyword TEXT NOT NULL, url TEXT NOT NULL, category TEXT NOT NULL, advertiser TEXT NOT NULL,
    memo TEXT NOT NULL, region TEXT NOT NULL, time TEXT NOT NULL, next_at INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1, lease_until INTEGER NOT NULL DEFAULT 0, lease_token TEXT
  );
  CREATE INDEX IF NOT EXISTS rank_targets_workspace ON rank_targets(workspace_id);
  CREATE INDEX IF NOT EXISTS rank_targets_due ON rank_targets(next_at,lease_until);
  CREATE TABLE IF NOT EXISTS rank_checks (
    id TEXT PRIMARY KEY, target_id TEXT NOT NULL REFERENCES rank_targets(id) ON DELETE CASCADE,
    checked_at INTEGER NOT NULL, keyword TEXT NOT NULL, url TEXT NOT NULL, category TEXT NOT NULL,
    status TEXT NOT NULL, position INTEGER, scanned INTEGER NOT NULL, detail TEXT NOT NULL, trigger TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS rank_checks_latest ON rank_checks(target_id,checked_at DESC);`);
  initRankMobile(db);
}

function categoryOf(value, link) {
  const matched = Object.entries(categories).find(([code, label]) => value === code || value === label);
  if (matched) return matched[0];
  if (value) fail(400, '유형은 블로그, 카페, 쇼핑, 플레이스 중에서 선택하세요.');
  if (/(^|\.)blog\.naver\.com$/.test(link.hostname)) return 'blog';
  if (/(^|\.)cafe\.naver\.com$/.test(link.hostname)) return 'cafe';
  if (/(^|\.)(place|map)\.naver\.com$/.test(link.hostname)) return 'place';
  if (/(^|\.)(shopping|smartstore|brand)\.naver\.com$/.test(link.hostname)) return 'shop';
  fail(400, '이 링크는 유형을 직접 선택해 주세요.');
}

function parseTarget(input) {
  const keyword = stringField(input.keyword, '키워드', 200);
  const url = stringField(input.url, '링크', 2048);
  const parsed = URL.parse(url);
  if (!parsed || !['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password)
    fail(400, 'HTTP 또는 HTTPS 링크를 입력하세요.');
  let time = input.time || '09:00';
  if (typeof time !== 'string' || !/^([01]?\d|2[0-3]):[0-5]\d$/.test(time))
    fail(400, '측정 시각을 HH:MM으로 입력하세요.');
  time = time.padStart(5, '0');
  return {
    keyword,
    url,
    category: categoryOf(input.category, parsed),
    advertiser: clean(input.advertiser, '광고주', 150),
    memo: clean(input.memo, '메모', 1000),
    region: clean(input.region, '지역', 150),
    time,
  };
}

function nextAt(time, now) {
  const [hour, minute] = time.split(':').map(Number);
  const startOfKstDay = Math.floor((now + 9 * 3600000) / day) * day - 9 * 3600000;
  const target = startOfKstDay + (hour * 60 + minute) * 60000;
  return target > now ? target : target + day;
}

function insert(db, workspace, row, now) {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO rank_targets(id,workspace_id,${fields.join(',')},next_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
  ).run(id, workspace, ...fields.map((key) => row[key]), nextAt(row.time, now));
  return id;
}

async function measure(ctx, row) {
  const expected = canonical(row.url),
    product = row.category === 'shop' && shopCatalog(row.url);
  let scanned = 0;
  try {
    for (let start = 1; start < 1000; start += 100) {
      const url = new URL('https://openapi.naver.com/v1/search/' + searchTypes[row.category] + '.json');
      url.search = new URLSearchParams({
        query: row.keyword,
        start: String(start),
        display: '100',
        sort: 'sim',
      });
      const response = await ctx.request(url, {
        headers: {
          'X-Naver-Client-Id': ctx.env.NAVER_CLIENT_ID,
          'X-Naver-Client-Secret': ctx.env.NAVER_CLIENT_SECRET,
        },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok)
        throw new Error('네이버 검색 API가 HTTP ' + response.status + '을 반환했습니다.');
      const { items, total, start: responseStart } = await response.json();
      if (
        !Array.isArray(items) ||
        !Number.isInteger(total) ||
        total < 0 ||
        responseStart !== start ||
        items.length > 100
      )
        throw new Error('네이버 검색 API 응답 형식을 확인할 수 없습니다.');
      for (const [index, item] of items.entries()) {
        if (typeof item?.link !== 'string') throw new Error('검색 결과 링크를 읽을 수 없습니다.');
        scanned++;
        if (canonical(item.link) === expected || (product && String(item.productId) === product)) {
          return { status: 'found', position: start + index, scanned, detail: '' };
        }
      }
      if (items.length < 100 || scanned >= total) break;
    }
    return { status: 'missing', position: null, scanned, detail: '' };
  } catch (e) {
    const known =
      e.message?.startsWith('네이버 검색 API') || e.message === '검색 결과 링크를 읽을 수 없습니다.';
    return {
      status: 'error',
      position: null,
      scanned,
      detail: known ? e.message : '네이버 검색 API에 연결하지 못했습니다.',
    };
  }
}

const getRow = (db, workspaceId, id) =>
  db.prepare('SELECT * FROM rank_targets WHERE workspace_id=? AND id=?').get(workspaceId, id);
const allRows = (db, ws) =>
  db.prepare('SELECT * FROM rank_targets WHERE workspace_id=? ORDER BY keyword, rowid').all(ws);
const historyFields =
  'checked_at AS checkedAt, keyword,url,category,status,position,scanned,detail,trigger';
const tableDays = 6;
// Six Korean calendar days ending today. The last measurement of each day is shown.
// 일반 순위 is the search API rank, or the place-section rank for places; 광고 순위 comes from mobile.
function dailyRanks(ctx, row) {
  const { db } = ctx,
    now = nowOf(ctx);
  const today = Math.floor((now + 9 * 3600000) / day) * day - 9 * 3600000,
    start = today - (tableDays - 1) * day;
  const days = Array.from({ length: tableDays }, (_, i) => ({
    date: new Date(start + i * day + 9 * 3600000).toISOString().slice(0, 10),
    rank: null,
    rankMeasured: false,
    ad: null,
    adMeasured: false,
  }));
  const at = (time) => days[Math.floor((time - start) / day)];
  const key = [row.id, row.keyword, row.url, row.category, start];
  if (row.category !== 'place')
    for (const c of db
      .prepare(
        `SELECT checked_at,status,position FROM rank_checks WHERE target_id=? AND keyword=? AND url=? AND category=?
        AND checked_at>=? AND status<>'error' ORDER BY checked_at,rowid`,
      )
      .all(...key)) {
      const d = at(c.checked_at);
      if (!d) continue;
      d.rankMeasured = true;
      d.rank = c.status === 'found' ? c.position : null;
    }
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='rank_mobile'").get())
    for (const m of db
      .prepare(
        `SELECT checked_at,ad_rank,local_rank FROM rank_mobile WHERE target=? AND keyword=? AND url=? AND category=?
        AND checked_at>=? AND state IN ('ready','capturing') ORDER BY checked_at,rowid`,
      )
      .all(...key)) {
      const d = at(m.checked_at);
      if (!d) continue;
      d.adMeasured = true;
      d.ad = m.ad_rank ?? null;
      if (row.category === 'place') {
        d.rankMeasured = true;
        d.rank = m.local_rank ?? null;
      }
    }
  return days;
}
function readTarget(ctx, row) {
  const { db } = ctx;
  const mobile = mobileConfigured(ctx.env);
  const result = {
    id: row.id,
    version: row.version,
    nextAt: row.category === 'place' && !mobile ? null : row.next_at,
    mobile: mobileHistory(ctx, row, { latest: true }),
    captureEnabled: mobile && captureState(ctx, row),
  };
  for (const key of fields) result[key] = row[key];
  result.latest =
    db
      .prepare(
        `SELECT ${historyFields} FROM rank_checks WHERE target_id=? AND keyword=? AND url=? AND category=? ORDER BY checked_at DESC, rowid DESC LIMIT 1`,
      )
      .get(row.id, row.keyword, row.url, row.category) || null;
  result.days = dailyRanks(ctx, row);
  return result;
}

async function checkTarget(ctx, row, trigger) {
  if (
    !ctx.db
      .prepare('SELECT 1 FROM rank_targets t WHERE t.id=? AND ' + rankEntitlementFilter(ctx.db))
      .get(row.id)
  )
    fail(402, '현재 조직의 측정 한도를 벗어난 키워드입니다.');
  const mobile = mobileConfigured(ctx.env);
  const useApi = configured(ctx) && Object.hasOwn(searchTypes, row.category);
  if (!mobile && !Object.hasOwn(searchTypes, row.category))
    fail(422, '플레이스 순위는 이 검색 API에서 측정할 수 없습니다.');
  if (!configured(ctx) && !mobile)
    fail(503, '네이버 검색 API 연결에 NAVER_CLIENT_ID와 NAVER_CLIENT_SECRET이 필요합니다.');
  const now = nowOf(ctx),
    token = randomUUID();
  const claimed = ctx.db
    .prepare(
      'UPDATE rank_targets SET lease_until=?,lease_token=? WHERE id=? AND version=? AND lease_until<=? AND (?=0 OR next_at<=?)',
    )
    .run(now + 4 * 60000, token, row.id, row.version, now, Number(trigger === 'schedule'), now);
  if (!claimed.changes) {
    if (trigger === 'schedule') return null;
    fail(409, '이미 측정 중이거나 키워드가 수정되었습니다.');
  }
  let mobileJob, mobileDetail;
  try {
    if (mobile) mobileJob = queueMobile(ctx, row, trigger);
  } catch (err) {
    // A mobile rate limit still lets the free search API measurement run.
    if (err.status === 429 && useApi) mobileDetail = err.message;
    else {
      ctx.db
        .prepare('UPDATE rank_targets SET lease_until=0,lease_token=NULL WHERE id=? AND lease_token=?')
        .run(row.id, token);
      throw err;
    }
  }
  const result = useApi
    ? await measure(ctx, row)
    : { status: 'queued', detail: '모바일 첫 페이지 측정을 접수했습니다.' };
  const finished = nowOf(ctx);
  return transaction(ctx.db, () => {
    const overdue = row.next_at <= finished;
    const next = overdue
      ? result.status === 'error'
        ? finished + 3600000
        : nextAt(row.time, finished)
      : row.next_at;
    const updated = ctx.db
      .prepare(
        'UPDATE rank_targets SET lease_until=0,lease_token=NULL,next_at=? WHERE id=? AND lease_token=? AND version=?',
      )
      .run(next, row.id, token, row.version);
    if (!updated.changes) {
      if (trigger === 'schedule') return null;
      fail(409, '측정 중에 키워드가 변경되었습니다. 다시 측정해 주세요.');
    }
    if (useApi)
      ctx.db
        .prepare('INSERT INTO rank_checks VALUES(?,?,?,?,?,?,?,?,?,?,?)')
        .run(
          randomUUID(),
          row.id,
          finished,
          row.keyword,
          row.url,
          row.category,
          result.status,
          result.position,
          result.scanned,
          result.detail,
          trigger,
        );
    return {
      ...result,
      ...(mobileJob && { mobileJob }),
      ...(mobileDetail && { mobileDetail }),
      checkedAt: finished,
      keyword: row.keyword,
      url: row.url,
      category: row.category,
      trigger,
    };
  });
}

export async function runRankQueue(ctx) {
  if (!configured(ctx) && !mobileConfigured(ctx.env)) return false;
  const now = nowOf(ctx);
  const row = ctx.db
    .prepare(
      `SELECT t.* FROM rank_targets t WHERE (category<>'place' OR ?=1) AND next_at<=? AND lease_until<=?
      AND ${rankEntitlementFilter(ctx.db)} ORDER BY next_at,id LIMIT 1`,
    )
    .get(Number(mobileConfigured(ctx.env)), now, now);
  if (!row) return false;
  return Boolean(await checkTarget(ctx, row, 'schedule'));
}

async function importTargets(ctx) {
  let rows;
  if (ctx.body.format === 'csv') {
    if (typeof ctx.body.text !== 'string' || Buffer.byteLength(ctx.body.text) > 2 * 1024 ** 2)
      fail(400, '2MB 이하의 CSV를 선택하세요.');
    rows = csvRows(ctx.body.text);
  } else if (ctx.body.format === 'xlsx') {
    const src = ctx.body.base64;
    if (typeof src !== 'string' || src.length > 2800000 || !/^[\w+/]+=*$/u.test(src))
      fail(400, '2MB 이하의 XLSX를 선택하세요.');
    const buffer = Buffer.from(src, 'base64');
    if (buffer.length > 2 * 1024 ** 2) fail(400, '2MB 이하의 XLSX를 선택하세요.');
    rows = await readWorkbook(buffer);
  } else fail(400, 'CSV 또는 XLSX 파일을 선택하세요.');
  const [head = [], ...data] = rows;
  const cols = headers.map((label) => head.indexOf(label));
  if (cols[0] < 0 || cols[1] < 0 || head.length !== new Set(head.filter(Boolean)).size)
    fail(400, '서로 다른 열 이름과 필수 열 키워드, 링크를 확인하세요.');
  if (data.length > 1000) fail(400, '한 번에 최대 1,000개를 등록할 수 있습니다.');
  const parsed = [];
  for (const [index, row] of data.entries()) {
    if (!row.some((cell) => String(cell ?? '').trim())) continue;
    const input = {};
    cols.forEach((col, i) => {
      if (col >= 0) input[fields[i]] = String(row[col] ?? '').replace(/^'(?=[=+@\-\t\r])/u, '');
    });
    try {
      parsed.push(parseTarget(input));
    } catch (err) {
      fail(400, index + 2 + '행 · ' + err.message);
    }
  }
  if (!parsed.length) fail(400, '등록할 키워드가 없습니다.');
  const now = nowOf(ctx);
  transaction(ctx.db, () => parsed.forEach((row) => insert(ctx.db, ctx.workspaceId, row, now)));
  return { count: parsed.length };
}

const asTime = (stamp) => new Date(stamp + 9 * 3600000).toISOString().replace('T', ' ').slice(0, 19);
const sourceLabel = (category) => '네이버 ' + categories[category] + ' 검색 API 정확도순';
const csvField = (value) => {
  let text = String(value ?? '');
  if (/^\s*[=+@\-]|^[\t\r]/u.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
};

async function exportFile(ctx) {
  const format = ctx.url.searchParams.get('format') || 'xlsx';
  const kind = ctx.url.searchParams.get('kind') || 'targets';
  if (!['xlsx', 'csv'].includes(format) || !['targets', 'template', 'history'].includes(kind))
    fail(400, '파일 형식과 내보낼 항목을 확인하세요.');
  const rows = [],
    mobileRows = [];
  const mobileColumns = ['모바일 첫 페이지 노출', '모바일 광고 순위', '모바일 플레이스 영역 순위'];
  const exposure = (v) => (v == null ? '' : v ? '노출' : '미노출');
  if (kind === 'template') rows.push(headers);
  else if (kind === 'history') {
    rows.push([
      '키워드',
      '링크',
      '유형',
      '측정 시각(KST)',
      '데이터 출처',
      '측정 결과',
      '순위',
      '조회 건수',
      '오류',
      '측정 방식',
      ...mobileColumns,
    ]);
    const history = ctx.db.prepare(
      'SELECT c.* FROM rank_checks c JOIN rank_targets t ON t.id=c.target_id WHERE t.workspace_id=? ORDER BY c.checked_at DESC, c.rowid DESC',
    );
    for (const c of history.iterate(ctx.workspaceId))
      rows.push([
        c.keyword,
        c.url,
        categories[c.category],
        asTime(c.checked_at),
        sourceLabel(c.category),
        statusText[c.status],
        c.position ?? '',
        c.scanned,
        c.detail,
        c.trigger === 'manual' ? '직접' : '예약',
      ]);
    const mobile = ctx.db.prepare(`SELECT j.* FROM rank_mobile j JOIN rank_targets t ON t.id=j.target
      WHERE t.workspace_id=? AND j.state IN ('ready','error','capturing') ORDER BY j.requested DESC,j.rowid DESC`);
    for (const j of mobile.iterate(ctx.workspaceId))
      mobileRows.push([
        j.keyword,
        j.url,
        categories[j.category],
        asTime(j.checked_at ?? j.requested),
        'DataForSEO 네이버 모바일 첫 페이지',
        j.state === 'error' ? '측정 오류' : '측정 완료',
        '',
        '',
        j.detail,
        j.trigger === 'manual' ? '직접' : '예약',
        exposure(j.visible),
        j.ad_rank ?? '',
        j.local_rank ?? '',
      ]);
    if (format === 'csv') for (const record of mobileRows) rows.push(record);
  } else {
    rows.push([
      ...headers,
      '최근 측정(KST)',
      '데이터 출처',
      '최근 결과',
      '최근 순위',
      '모바일 측정(KST)',
      ...mobileColumns,
    ]);
    for (const row of allRows(ctx.db, ctx.workspaceId)) {
      const { latest: check, mobile } = readTarget(ctx, row);
      rows.push([
        ...fields.map((k) => (k === 'category' ? categories[row[k]] : row[k])),
        check ? asTime(check.checkedAt) : '',
        check ? sourceLabel(row.category) : '',
        check ? statusText[check.status] : '',
        check?.position ?? '',
        mobile?.checkedAt ? asTime(mobile.checkedAt) : '',
        exposure(mobile?.visible),
        mobile?.adRank ?? '',
        mobile?.localRank ?? '',
      ]);
    }
  }
  const name =
    (kind === 'template'
      ? '네이버 순위 양식'
      : kind === 'history'
        ? '네이버 순위 이력'
        : '네이버 순위') +
    '.' +
    format;
  if (format === 'csv') {
    const text = '\uFEFF' + rows.map((row) => row.map(csvField).join(',')).join('\r\n');
    return { name, mime: 'text/csv;charset=utf-8', base64: Buffer.from(text).toString('base64') };
  }
  const { default: Excel } = await import('exceljs');
  const book = new Excel.Workbook(),
    sheet = book.addWorksheet(kind === 'history' ? '측정 이력' : '네이버 순위');
  if (kind === 'history') {
    const mobileSheet = book.addWorksheet('모바일 일반·광고');
    mobileSheet.addRow(rows[0]);
    mobileSheet.addRows(mobileRows);
    mobileSheet.views = [{ state: 'frozen', ySplit: 1 }];
    mobileSheet.getRow(1).font = { bold: true };
    mobileSheet.columns.forEach((col, i) => {
      col.width = i === 1 ? 50 : 23;
    });
  }
  sheet.addRows(rows);
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).eachCell((cell) => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF285C50' } };
  });
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.columns.forEach((col, i) => {
    col.width = i === 1 ? 50 : 23;
  });
  if (kind === 'template') {
    const guide = book.addWorksheet('작성 방법');
    guide.addRows([
      ['열', '입력 방법'],
      ['키워드 · 링크', '필수. 한 줄에 키워드 하나와 대상 게시물·상품 링크를 적습니다.'],
      ['유형', '블로그, 카페, 쇼핑, 플레이스 중 하나. 네이버 링크에서는 일부 유형이 자동 선택됩니다.'],
      ['광고주 · 메모 · 지역', '선택 항목. 지역은 관리용으로 기록합니다.'],
      ['측정 시각', '한국 시각 HH:MM. 입력하지 않으면 09:00.'],
      [
        '측정 범위',
        '블로그·카페·쇼핑 검색 API 정확도순 상위 1,000건. DataForSEO 연결 시 모바일 통합검색 첫 페이지의 일반 노출·광고·플레이스 영역도 기록합니다.',
      ],
    ]);
    guide.columns = [{ width: 24 }, { width: 95 }];
  }
  return {
    name,
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    base64: Buffer.from(await book.xlsx.writeBuffer()).toString('base64'),
  };
}

export async function handleRanks(ctx) {
  if (!ctx.pathname.startsWith('/api/ranks')) return false;
  if (await rankEvidence(ctx)) return true;
  const match = /^\/api\/ranks(?:\/([^/]+))?(?:\/(check|history|mobile-history|capture))?$/.exec(
    ctx.pathname,
  );
  if (!match) return false;
  const { db, workspaceId, method, body, send } = ctx;
  const [, id, action] = match,
    now = nowOf(ctx);
  if (id === 'suggest' && !action && method === 'POST') send(200, await suggestRankKeywords(ctx));
  else if (id === 'import' && !action && method === 'POST') send(201, await importTargets(ctx));
  else if (id === 'export' && !action && method === 'GET') send(200, await exportFile(ctx));
  else if (!id && method === 'GET')
    send(200, {
      configured: configured(ctx),
      mobileConfigured: mobileConfigured(ctx.env),
      targets: allRows(db, workspaceId).map((row) => readTarget(ctx, row)),
    });
  else if (!id && method === 'POST') {
    const target = parseTarget(body),
      newId = insert(db, workspaceId, target, now);
    send(201, readTarget(ctx, getRow(db, workspaceId, newId)));
  } else if (id) {
    const row = getRow(db, workspaceId, id);
    if (!row) fail(404, '등록한 키워드를 찾을 수 없습니다.');
    if (action === 'check' && method === 'POST') send(200, await checkTarget(ctx, row, 'manual'));
    else if (action === 'capture' && method === 'PUT') send(200, setCapture(ctx, row));
    else if (['history', 'mobile-history'].includes(action) && method === 'GET') {
      const rawOffset = ctx.url.searchParams.get('offset') || '0';
      if (!/^\d{1,8}$/.test(rawOffset)) fail(400, '이력 조회 위치를 확인하세요.');
      const records =
        action === 'mobile-history'
          ? mobileHistory(ctx, row, { offset: Number(rawOffset) })
          : db
              .prepare(
                `SELECT ${historyFields} FROM rank_checks WHERE target_id=? ORDER BY checked_at DESC, rowid DESC LIMIT 51 OFFSET ?`,
              )
              .all(id, Number(rawOffset));
      send(200, {
        records: records.slice(0, 50),
        nextOffset: records.length === 51 ? Number(rawOffset) + 50 : null,
      });
    } else if (!action && method === 'GET') send(200, readTarget(ctx, row));
    else if (!action && ['PUT', 'DELETE'].includes(method)) {
      if (row.version !== body.version || row.lease_until > now)
        fail(409, '측정 중이거나 다른 창에서 수정했습니다. 목록을 새로고침하세요.');
      if (method === 'PUT') {
        const target = parseTarget(body);
        const result = db
          .prepare(
            `UPDATE rank_targets SET ${fields.map((k) => k + '=?').join(',')},version=version+1,next_at=? WHERE id=? AND version=? AND lease_until<=?`,
          )
          .run(
            ...fields.map((k) => target[k]),
            target.time === row.time ? row.next_at : nextAt(target.time, now),
            id,
            body.version,
            now,
          );
        if (!result.changes) fail(409, '키워드가 변경되었습니다. 다시 열어 주세요.');
        send(200, readTarget(ctx, getRow(db, workspaceId, id)));
      } else {
        if (
          !db
            .prepare('DELETE FROM rank_targets WHERE id=? AND version=? AND lease_until<=?')
            .run(id, body.version, now).changes
        )
          fail(409, '키워드가 변경되었습니다. 다시 열어 주세요.');
        send(200, { ok: true });
      }
    } else fail(405, '허용하지 않는 요청입니다.');
  } else fail(405, '허용하지 않는 요청입니다.');
  return true;
}
