import { createHash } from 'node:crypto';
import { fail, stringField, transaction } from './common.js';
import { prepareBulkPost, insertBulkPost } from './posts.js';
import { localScheduleClock } from '../public/post-recurrence.js';
import { firstCommentLimits } from '../public/post-channels.js';
import { csvRows, readWorkbook } from './import-table.js';
import { voiceSettings } from './personas.js';
import { findExpressions } from '../public/expressions.js';

const columns = {
  accounts: '계정',
  text: '본문',
  media: '미디어',
  scheduledAt: '예약 시각',
  firstComment: '첫 댓글',
  postType: '게시 유형',
  title: '제목',
  privacy: '공개 범위',
  audience: '시청자층',
};
const dayMs = 86400000;
const writable = ['owner', 'admin', 'member'];
export function initBulk(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS timetables (
    workspace_id TEXT NOT NULL,account_id TEXT NOT NULL,time_zone TEXT NOT NULL,slots TEXT NOT NULL,
    PRIMARY KEY(workspace_id,account_id));
    CREATE TABLE IF NOT EXISTS bulk_batches (
    workspace_id TEXT NOT NULL,request_id TEXT NOT NULL,digest TEXT NOT NULL,result TEXT NOT NULL,
    PRIMARY KEY(workspace_id,request_id));`);
}

function accounts(ctx) {
  return ctx.db
    .prepare('SELECT id,channel,name FROM social_accounts WHERE workspace_id=? ORDER BY channel,name')
    .all(ctx.workspaceId);
}

function timetables(ctx) {
  return ctx.db
    .prepare(
      `SELECT t.account_id AS accountId,t.time_zone AS timeZone,t.slots
    FROM timetables t JOIN social_accounts a ON a.workspace_id=t.workspace_id AND a.id=t.account_id
    WHERE t.workspace_id=?`,
    )
    .all(ctx.workspaceId)
    .map((r) => ({ ...r, slots: JSON.parse(r.slots) }));
}

function clockFor(zone) {
  try {
    return localScheduleClock(zone);
  } catch (error) {
    fail(400, error.message);
  }
}

function requireAccounts(ids, all) {
  if (
    !Array.isArray(ids) ||
    !ids.length ||
    ids.length > 100 ||
    ids.some((id) => !all.some((a) => a.id === id))
  )
    fail(400, '연결된 계정을 선택해 주세요.');
  return [...new Set(ids)];
}

function saveTimetable(ctx) {
  const { slots, timeZone } = ctx.body;
  clockFor(timeZone);
  const ids = requireAccounts(ctx.body.accountIds, accounts(ctx));
  if (!Array.isArray(slots) || slots.length > 1440) fail(400, '발행 시간표를 확인해 주세요.');
  const unique = new Map();
  for (const row of slots) {
    if (
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(row?.time) ||
      !Array.isArray(row.weekdays) ||
      !row.weekdays.length ||
      row.weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)
    )
      fail(400, '각 시각에 발행할 요일을 선택해 주세요.');
    unique.set(row.time, new Set([...(unique.get(row.time) || []), ...row.weekdays]));
  }
  const value = JSON.stringify(
    [...unique.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([time, days]) => ({ time, weekdays: [...days].sort() })),
  );
  transaction(ctx.db, () => {
    for (const id of ids)
      ctx.db
        .prepare(
          `INSERT INTO timetables VALUES(?,?,?,?) ON CONFLICT(workspace_id,account_id)
      DO UPDATE SET time_zone=excluded.time_zone,slots=excluded.slots`,
        )
        .run(ctx.workspaceId, id, timeZone, value);
  });
}

function slotPlanner(ctx) {
  const now = Date.now(),
    end = new Date(now);
  end.setUTCFullYear(end.getUTCFullYear() + 1);
  const occupied = new Set();
  const key = (id, iso) => id + ' ' + iso.slice(0, 16);
  const reserve = (ids, iso) => ids.forEach((id) => occupied.add(key(id, iso)));
  const free = (ids, iso) => ids.every((id) => !occupied.has(key(id, iso)));
  for (const p of ctx.db
    .prepare(
      `SELECT scheduled_at,targets FROM posts WHERE workspace_id=? AND scheduled_at>=?
    AND status IN ('scheduled','publishing','pending_review','pending_approval','changes_requested','awaiting_time')`,
    )
    .all(ctx.workspaceId, new Date(now - 60000).toISOString())) {
    reserve(
      JSON.parse(p.targets)
        .map((t) => t.accountId)
        .filter(Boolean),
      p.scheduled_at,
    );
  }
  const schedules = new Map(
    timetables(ctx).map((s) => {
      const hours = Array.from({ length: 7 }, () => new Set());
      for (const row of s.slots) for (const weekday of row.weekdays) hours[weekday].add(row.time);
      return [s.accountId, { zone: s.timeZone, clock: clockFor(s.timeZone), hours }];
    }),
  );
  const cursors = new Map();
  function next(ids) {
    const schedule = ids.map((id) => schedules.get(id));
    if (!schedule.length || schedule.some((s) => !s || !s.hours.some((h) => h.size)))
      fail(400, '예약 시각을 입력하거나 계정별 시간표를 저장해 주세요.');
    const group = JSON.stringify([...ids].sort());
    const after = cursors.get(group) ?? now;
    const primary = schedule[0];
    const start = Date.parse(primary.clock.localDate(new Date(after)));
    const sameZone = schedule.every((s) => s.zone === primary.zone);
    const allowed = primary.hours.map((set, d) =>
      [...set].filter((h) => !sameZone || schedule.every((s) => s.hours[d].has(h))).sort(),
    );
    if (sameZone && !allowed.some((h) => h.length))
      fail(400, '선택한 계정들의 공통 발행 시각이 없습니다.');
    for (let day = start; day <= end.getTime() + dayMs; day += dayMs) {
      const date = new Date(day),
        keyDay = date.toISOString().slice(0, 10);
      for (const hour of allowed[date.getUTCDay()]) {
        let iso;
        try {
          iso = primary.clock.toInstant(keyDay + ' ' + hour);
        } catch {
          continue;
        }
        const ms = Date.parse(iso);
        if (ms <= after || ms > end.getTime() || !free(ids, iso)) continue;
        if (
          !sameZone &&
          !schedule.every((s) => {
            const local = s.clock.localMinute(new Date(ms));
            return s.hours[new Date(local.slice(0, 10)).getUTCDay()].has(local.slice(11));
          })
        )
          continue;
        cursors.set(group, ms);
        return iso;
      }
    }
    fail(400, '1년 이내에 모든 계정이 비어 있는 발행 시각이 없습니다.');
  }
  return { next, reserve, free };
}

function resolveIds(value, defaults, all) {
  if (!value.trim()) return requireAccounts(defaults, all);
  const clean = (s) =>
    s
      .trim()
      .toLowerCase()
      .replace(/(^|\s)@/g, '$1');
  const ids = value.split(',').map((part) => {
    const text = clean(part);
    const found = all.filter((a) =>
      [a.id, a.name, a.channel + ' ' + a.name].some((key) => clean(key) === text),
    );
    if (found.length !== 1)
      fail(400, part.trim() + ' 계정을 식별할 수 없습니다. 플랫폼과 계정 이름을 함께 적어 주세요.');
    return found[0].id;
  });
  return requireAccounts(ids, all);
}

function explicitTime(value, clock) {
  if (!value) return null;
  if (/(Z|[+-]\d\d:\d\d)$/i.test(value)) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) fail(400, '예약 시각을 확인해 주세요.');
    return date.toISOString();
  }
  try {
    return clock.toInstant(value.trim());
  } catch (error) {
    fail(400, error.message);
  }
}

function filesFor(value, library) {
  return value
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((ref) => {
      if (ref.startsWith('https://')) {
        const url = URL.parse(ref);
        if (!url) fail(400, '미디어 주소를 확인해 주세요.');
        const ext = url.pathname.split('.').at(-1).toLowerCase();
        return {
          url: ref,
          type: ['mp4', 'mov', 'webm', 'm4v'].includes(ext)
            ? 'video'
            : ext === 'gif'
              ? 'gif'
              : ext === 'pdf'
                ? 'document'
                : 'image',
        };
      }
      const found = library.filter((m) => m.id === ref || m.name === ref);
      if (found.length !== 1) fail(400, '라이브러리에서 파일을 식별할 수 없습니다. ' + ref);
      const f = found[0];
      return {
        mediaId: f.id,
        type:
          f.mime === 'image/gif'
            ? 'gif'
            : f.mime.startsWith('image/')
              ? 'image'
              : f.mime.startsWith('video/')
                ? 'video'
                : 'document',
      };
    });
}

function postBody(row, ids, all, library, due, tiktokConsent) {
  const media = filesFor(row.media, library);
  const targets = ids.map((id) => {
    const a = all.find((a) => a.id === id);
    const target = { channel: a.channel, accountId: id, media };
    // Threads and X continue the post as a reply; other channels comment after publishing.
    if (row.firstComment && ['threads', 'x'].includes(a.channel))
      target.options = { replies: [{ text: row.firstComment }] };
    else if (row.firstComment && !Object.hasOwn(firstCommentLimits, a.channel))
      fail(400, '이 채널은 첫 댓글을 지원하지 않습니다.');
    if (
      row.postType &&
      !(
        ['facebook', 'instagram'].includes(a.channel) &&
        row.postType === (media.length === 1 && media[0].type === 'video' ? '릴스' : '피드')
      )
    )
      fail(400, '이 채널·첨부 조합의 게시 유형을 확인해 주세요.');
    if (a.channel === 'youtube') {
      const privacy =
        { 공개: 'public', '일부 공개': 'unlisted', 비공개: 'private' }[row.privacy] ?? row.privacy;
      if (!['아동용', '아동용 아님'].includes(row.audience))
        fail(400, 'YouTube 시청자층을 아동용 또는 아동용 아님으로 지정해 주세요.');
      target.options = {
        title: row.title || row.text.split('\n')[0],
        privacyStatus: privacy,
        madeForKids: row.audience === '아동용',
      };
    } else if (a.channel === 'tiktok') {
      const privacy =
        {
          '전체 공개': 'PUBLIC_TO_EVERYONE',
          친구: 'MUTUAL_FOLLOW_FRIENDS',
          팔로워: 'FOLLOWER_OF_CREATOR',
          '나만 보기': 'SELF_ONLY',
        }[row.privacy] ?? row.privacy;
      target.options = {
        privacyLevel: privacy,
        consent: tiktokConsent === true,
        disableComment: true,
        disableDuet: true,
        disableStitch: true,
      };
    } else if (row.privacy && row.privacy !== '전체 공개' && row.privacy !== '공개')
      fail(400, '이 채널의 공개 범위를 확인해 주세요.');
    if (row.firstComment && Object.hasOwn(firstCommentLimits, a.channel))
      (target.options ??= {}).firstComment = row.firstComment;
    return target;
  });
  return { status: 'scheduled', title: row.title, text: row.text, targets, scheduledAt: due };
}

function inspect(ctx) {
  const { rows, defaultAccounts = [], timeZone, tiktokConsent } = ctx.body;
  if (!Array.isArray(rows) || !rows.length || rows.length > 200)
    fail(400, '한 번에 1~200행을 등록할 수 있습니다.');
  const clock = clockFor(timeZone),
    all = accounts(ctx),
    planner = slotPlanner(ctx),
    terms = voiceSettings(ctx.db, ctx.workspaceId).terms;
  const library = ctx.db
    .prepare('SELECT id,name,mime FROM media WHERE workspace_id=?')
    .all(ctx.workspaceId);
  const details = rows.map((record, index) => {
    try {
      if (!record || typeof record !== 'object' || Array.isArray(record))
        fail(400, '표의 행을 확인해 주세요.');
      const row = Object.fromEntries(
        Object.keys(columns).map((k) => [
          k,
          stringField(record[k] ?? '', columns[k], k === 'text' ? 100000 : 5000, false),
        ]),
      );
      // Keep multiline post contents exactly as written, including leading spaces.
      row.text = record.text ?? '';
      const ids = resolveIds(row.accounts, defaultAccounts, all);
      const due = explicitTime(row.scheduledAt, clock);
      if (due) {
        if (!planner.free(ids, due)) fail(400, '같은 계정에 해당 시각 예약이 있습니다.');
        planner.reserve(ids, due);
      }
      return { index, row, ids, due };
    } catch (error) {
      if (error.status !== 400) throw error;
      return { index, error: error.message };
    }
  });
  return details.map((item) => {
    if (item.error) return item;
    try {
      const due = item.due ?? planner.next(item.ids);
      const body = postBody(item.row, item.ids, all, library, due, tiktokConsent);
      const prepared = prepareBulkPost(ctx, body);
      if (!item.due) planner.reserve(item.ids, due);
      // Banned expressions are reported in the row status but do not stop scheduling.
      const banned = findExpressions(terms, [
        { label: '본문', text: item.row.text },
        { label: '첫 댓글', text: item.row.firstComment },
        { label: '제목', text: item.row.title },
      ]);
      return {
        index: item.index,
        accountNames: item.ids.map((id) => all.find((a) => a.id === id).name),
        scheduledAt: due,
        banned: { total: banned.total, places: [...new Set(banned.matches.map((m) => m.label + ' "' + m.text + '"'))] },
        prepared,
      };
    } catch (error) {
      if (error.status !== 400) throw error;
      return { index: item.index, error: error.message };
    }
  });
}

async function readTable(body) {
  let rows;
  if (['csv', 'tsv'].includes(body.format)) {
    if (typeof body.text !== 'string' || Buffer.byteLength(body.text) > 2 * 1024 ** 2)
      fail(400, '2MB 이하의 표를 입력해 주세요.');
    rows = csvRows(body.text, { delimiter: body.format === 'tsv' ? '\t' : ',', maxRows: 200 });
  } else if (body.format === 'xlsx') {
    if (
      typeof body.base64 !== 'string' ||
      body.base64.length > 2800000 ||
      !/^[\w+/]+=*$/.test(body.base64)
    )
      fail(400, '2MB 이하의 XLSX를 선택해 주세요.');
    rows = await readWorkbook(Buffer.from(body.base64, 'base64'), { maxRows: 200, includeDate: true });
  } else fail(400, 'CSV, TSV, XLSX를 선택해 주세요.');
  const [header = [], ...data] = rows;
  const names = Object.values(columns);
  const title = header.map((v) => String(v).trim());
  if (
    !title.includes('본문') ||
    title.some((s) => s && !names.includes(s)) ||
    new Set(title.filter(Boolean)).size !== title.filter(Boolean).length
  )
    fail(400, '양식의 열 이름과 필수 열 본문을 확인해 주세요.');
  const items = data
    .filter((line) => line.some((v) => String(v ?? '').trim()))
    .map((line) =>
      Object.fromEntries(
        Object.entries(columns).map(([k, label]) => [k, String(line[title.indexOf(label)] ?? '')]),
      ),
    );
  if (!items.length || items.length > 200) fail(400, '1~200행의 원고를 넣어 주세요.');
  return items;
}

async function template(ctx) {
  const { default: Excel } = await import('exceljs');
  const book = new Excel.Workbook();
  const data = book.addWorksheet('예약 게시물');
  data.columns = Object.values(columns).map((header) => ({
    header,
    width: header === '본문' ? 60 : 22,
  }));
  const guide = book.addWorksheet('작성 방법');
  guide.columns = [{ width: 20 }, { width: 85 }];
  guide.addRows([
    ['계정', '여러 계정은 쉼표로 구분합니다. 비우면 기본 계정을 선택합니다.'],
    ['예약 시각', 'YYYY-MM-DD HH:mm. 비우면 시간표의 다음 빈 시각을 사용합니다.'],
    [
      '미디어',
      '공개 HTTPS URL 또는 라이브러리 파일 이름을 적습니다. 여러 파일은 쉼표 또는 줄바꿈으로 구분합니다.',
    ],
    [
      '제목·공개 범위',
      'YouTube 영상은 제목과 공개·일부 공개·비공개, 시청자층을 입력합니다. TikTok은 계정에서 허용된 공개 범위를 입력합니다.',
    ],
    ['시청자층', 'YouTube 영상은 아동용 또는 아동용 아님으로 표시합니다.'],
    [],
    ['사용할 수 있는 계정'],
    ...accounts(ctx).map((a) => [a.channel + ' ' + a.name]),
  ]);
  return {
    name: '대량-예약-양식.xlsx',
    base64: Buffer.from(await book.xlsx.writeBuffer()).toString('base64'),
  };
}

function commit(ctx) {
  const id = stringField(ctx.body.requestId, '요청 ID', 128);
  const request = {
    rows: ctx.body.rows,
    defaultAccounts: ctx.body.defaultAccounts,
    timeZone: ctx.body.timeZone,
    tiktokConsent: ctx.body.tiktokConsent,
    expectedTimes: ctx.body.expectedTimes,
  };
  const digest = createHash('sha256').update(JSON.stringify(request)).digest('hex');
  return transaction(ctx.db, () => {
    const old = ctx.db
      .prepare('SELECT digest,result FROM bulk_batches WHERE workspace_id=? AND request_id=?')
      .get(ctx.workspaceId, id);
    if (old) {
      if (old.digest !== digest) fail(409, '이 요청 ID는 다른 표에 사용됐습니다.');
      return JSON.parse(old.result);
    }
    const entries = inspect(ctx);
    const invalid = entries.find((i) => i.error);
    if (invalid) fail(400, invalid.index + 1 + '번째 원고 · ' + invalid.error);
    if (
      !Array.isArray(request.expectedTimes) ||
      entries.some((e, i) => e.scheduledAt !== request.expectedTimes[i])
    )
      fail(409, '빈 시각이 변경되었습니다. 표를 다시 검사해 주세요.');
    const ids = entries.map((e) => insertBulkPost(ctx, e.prepared));
    const result = { count: ids.length, ids };
    ctx.db
      .prepare('INSERT INTO bulk_batches VALUES(?,?,?,?)')
      .run(ctx.workspaceId, id, digest, JSON.stringify(result));
    return result;
  });
}

export async function handleBulk(ctx) {
  const { pathname, method, send } = ctx;
  if (!/^\/api\/bulk(?:\/|$)/.test(pathname)) return false;
  if (pathname === '/api/bulk' && method === 'GET')
    send(200, { accounts: accounts(ctx), timetables: timetables(ctx), columns });
  else if (pathname === '/api/bulk/template' && method === 'GET') send(200, await template(ctx));
  else {
    if (!writable.includes(ctx.role)) fail(403, '게시물 편집 권한이 필요합니다.');
    if (pathname === '/api/bulk/timetables' && method === 'PUT') {
      saveTimetable(ctx);
      send(200, { ok: true });
    } else if (pathname === '/api/bulk/next' && method === 'POST')
      send(200, {
        scheduledAt: slotPlanner(ctx).next(requireAccounts(ctx.body.accountIds, accounts(ctx))),
      });
    else if (pathname === '/api/bulk/read' && method === 'POST')
      send(200, { rows: await readTable(ctx.body) });
    else if (pathname === '/api/bulk/preview' && method === 'POST')
      send(200, { rows: inspect(ctx).map(({ prepared, ...item }) => item) });
    else if (pathname === '/api/bulk/commit' && method === 'POST') send(201, commit(ctx));
    else fail(405, '지원하지 않는 대량 예약 요청입니다.');
  }
  return true;
}
