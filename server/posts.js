import { coupangModes, disclosedTarget } from '../public/coupang.js';
import { syncXReservation } from './billing-x.js';
import { randomUUID } from 'node:crypto';
import { channels, targetIssue, collaboratorsIssue, firstCommentLimits } from '../public/post-channels.js';
import { recurringDates } from '../public/post-recurrence.js';
import { transaction, digest } from './common.js';
import { initApprovals, syncPostApprovals, waitingStates } from './approvals.js';

export function initPosts(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS posts (
      id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL,
      title TEXT NOT NULL, text TEXT NOT NULL, targets TEXT NOT NULL,
      status TEXT NOT NULL, scheduled_at TEXT, created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS posts_workspace ON posts(workspace_id, updated_at);
    CREATE INDEX IF NOT EXISTS posts_due ON posts(status, scheduled_at);
    CREATE TABLE IF NOT EXISTS post_requests (
      workspace_id TEXT NOT NULL,request_id TEXT NOT NULL,fingerprint TEXT NOT NULL,response TEXT NOT NULL,
      PRIMARY KEY(workspace_id,request_id)
    );
  `);
  const existing = db
    .prepare('PRAGMA table_info(posts)')
    .all()
    .map((column) => column.name);
  if (!existing.includes('coupang_disclosure'))
    db.exec('ALTER TABLE posts ADD COLUMN coupang_disclosure TEXT');
  if (!existing.includes('author_id')) db.exec('ALTER TABLE posts ADD COLUMN author_id TEXT');
  if (!existing.includes('series_id')) db.exec('ALTER TABLE posts ADD COLUMN series_id TEXT');
  if (!existing.includes('series_index')) db.exec('ALTER TABLE posts ADD COLUMN series_index INTEGER');
  db.exec('CREATE INDEX IF NOT EXISTS posts_series ON posts(workspace_id,series_id,series_index)');
  initApprovals(db);
}

function result(row) {
  return {
    id: row.id,
    title: row.title,
    text: row.text,
    targets: JSON.parse(row.targets),
    coupangDisclosure: row.coupang_disclosure ?? null,
    status: row.status,
    scheduledAt: row.scheduled_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
    seriesId: row.series_id,
    seriesIndex: row.series_index,
  };
}

class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function check(condition, message) {
  if (!condition) throw new InputError(message);
}

function isRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function checkString(value, max, label) {
  check(typeof value === 'string' && value.length <= max, label + ' 입력값을 확인해 주세요.');
  return value;
}

function parseVideoOptions(channel, options) {
  check(['youtube', 'tiktok'].includes(channel) && isRecord(options), '채널 발행 옵션을 확인해 주세요.');
  const shape =
    channel === 'youtube'
      ? {
          title: 'text',
          privacyStatus: ['private', 'unlisted', 'public'],
          madeForKids: 'boolean',
          containsSyntheticMedia: 'boolean',
        }
      : {
          postType: ['photo', 'video'],
          photoTitle: 'photoTitle',
          coverIndex: 'coverIndex',
          autoAddMusic: 'boolean',
          discloseContent: 'boolean',
          privacyLevel: [
            'SELF_ONLY',
            'MUTUAL_FOLLOW_FRIENDS',
            'FOLLOWER_OF_CREATOR',
            'PUBLIC_TO_EVERYONE',
          ],
          disableComment: 'boolean',
          disableDuet: 'boolean',
          disableStitch: 'boolean',
          containsSyntheticMedia: 'boolean',
          brandContentToggle: 'boolean',
          brandOrganicToggle: 'boolean',
          consent: 'boolean',
        };
  const values = {};
  for (const [key, value] of Object.entries(options)) {
    check(Object.hasOwn(shape, key), '알 수 없는 영상 발행 옵션입니다.');
    const type = shape[key];
    if (Array.isArray(type))
      check(type.includes(value), '채널 게시 유형 또는 공개 범위를 확인해 주세요.');
    else if (type === 'coverIndex')
      check(Number.isInteger(value) && value >= 0 && value < 35, '사진 표지 번호를 확인해 주세요.');
    else if (type === 'photoTitle') checkString(value, 90, 'TikTok 사진 제목');
    else if (type === 'text') checkString(value, 100, '영상 제목');
    else check(typeof value === type, '영상 옵션의 값을 확인해 주세요.');
    values[key] = value;
  }
  return values;
}

function parseMedia(media, ctx, oldTargets) {
  check(Array.isArray(media) && media.length <= 35, '첨부 목록을 확인해 주세요.');
  return media.map((file) => {
    check(
      isRecord(file) && ['image', 'video', 'gif', 'document'].includes(file.type),
      '미디어 형식을 확인해 주세요.',
    );
    if (file.mediaId !== undefined) {
      const mediaId = checkString(file.mediaId, 200, '미디어');
      check(mediaId && file.url === undefined, '라이브러리 파일과 URL 중 하나를 선택해 주세요.');
      const row = ctx.db
        .prepare('SELECT mime FROM media WHERE workspace_id=? AND id=?')
        .get(ctx.workspaceId, mediaId);
      const previouslyOwned = oldTargets.some((t) =>
        [...(t.media ?? []), ...(t.options?.replies ?? []).flatMap((r) => r.media ?? [])].some(
          (m) => m.mediaId === mediaId && m.type === file.type,
        ),
      );
      check(row || previouslyOwned, '이 워크스페이스의 미디어 파일을 선택해 주세요.');
      if (row) {
        const type =
          row.mime === 'image/gif'
            ? 'gif'
            : row.mime.startsWith('video/')
              ? 'video'
              : row.mime.startsWith('image/')
                ? 'image'
                : 'document';
        check(type === file.type, '첨부 형식이 라이브러리 파일과 다릅니다.');
      }
      return { mediaId, type: file.type };
    }
    const url = checkString(file.url, 4096, '미디어 주소');
    const parsed = URL.parse(url);
    check(
      parsed?.protocol === 'https:' && !parsed.username && !parsed.password,
      '미디어에는 HTTPS 주소를 입력해 주세요.',
    );
    return { url, type: file.type };
  });
}

function chainOptions(channel, options, ctx, oldTargets) {
  check(isRecord(options), '연속 글 옵션을 확인해 주세요.');
  const values = {};
  function topic(value) {
    const tag = checkString(value, 200, '주제 태그').trim();
    check(
      [...tag].length <= 50 && !/[.&]/u.test(tag),
      'Threads 주제 태그는 마침표와 &를 제외한 50자 이내입니다.',
    );
    return tag;
  }
  for (const [key, value] of Object.entries(options)) {
    if (key === 'topicTag' && channel === 'threads') values.topicTag = topic(value);
    else if (key === 'communityId' && channel === 'x') {
      check(
        typeof value === 'string' && /^\d{1,19}$/.test(value),
        'X 커뮤니티의 숫자 ID를 입력해 주세요.',
      );
      values.communityId = value;
    } else if (key === 'replies') {
      check(
        Array.isArray(value) && value.length < channels[channel].chainLimit,
        channels[channel].name +
          ' 연속 글은 첫 글을 포함해 최대 ' +
          channels[channel].chainLimit +
          '개입니다.',
      );
      values.replies = value.map((part) => {
        check(
          isRecord(part) && Object.keys(part).every((k) => ['text', 'media', 'topicTag'].includes(k)),
          '이어 쓸 원고를 확인해 주세요.',
        );
        const reply = { text: checkString(part.text ?? '', 100000, '연속 글') };
        if (part.media !== undefined) reply.media = parseMedia(part.media, ctx, oldTargets);
        if (part.topicTag !== undefined) {
          check(channel === 'threads', '주제 태그는 Threads에서 지원합니다.');
          reply.topicTag = topic(part.topicTag);
        }
        return reply;
      });
    } else throw new InputError('지원하지 않는 연속 글 옵션입니다.');
  }
  return values;
}

function parseTargets(targets, ctx, oldTargets = []) {
  check(Array.isArray(targets) && targets.length <= 100, '채널 선택을 확인해 주세요.');
  const destinations = new Set();
  return targets.map((item) => {
    check(isRecord(item) && Object.hasOwn(channels, item.channel), '지원하는 채널을 선택해 주세요.');
    const target = { channel: item.channel };
    if (item.accountId != null) {
      target.accountId = checkString(item.accountId, 200, '계정');
      check(target.accountId.length > 0, '연결 계정을 선택해 주세요.');
    }
    const destination = JSON.stringify([target.channel, target.accountId]);
    check(!destinations.has(destination), '같은 채널 계정이 두 번 선택되었습니다.');
    destinations.add(destination);
    if (item.text !== undefined) target.text = checkString(item.text, 100000, '채널 원고');
    if (item.options !== undefined) {
      check(isRecord(item.options), '채널 옵션을 확인해 주세요.');
      const { repostMinutes, firstComment, ...options } = item.options;
      if (channels[item.channel].chainLimit)
        target.options = chainOptions(item.channel, options, ctx, oldTargets);
      else if (['youtube', 'tiktok'].includes(item.channel))
        target.options = parseVideoOptions(item.channel, options);
      else if (['facebook', 'instagram'].includes(item.channel)) {
        check(
          Object.keys(options).every((key) => key === 'postType' || (item.channel==='instagram' && key==='collaborators')) &&
            (options.postType === undefined || ['feed', 'story', 'reel'].includes(options.postType)),
          'Meta 게시 유형을 확인해 주세요.',
        );
        if (options.postType) target.options = { postType: options.postType };
        if(options.collaborators!==undefined){
          const raw=options.collaborators;
          check(Array.isArray(raw) && raw.length<=3 && raw.every(h=>typeof h==='string'),'Instagram 공동 작업자 사용자 이름을 최대 3명 입력하세요.');
          const handles=raw.map(h=>h.trim().replace(/^@/,'').toLowerCase());
          const issue=collaboratorsIssue(handles,options.postType);
          check(!issue,issue);
          if(handles.length) (target.options??={}).collaborators=handles;
        }
      } else check(!Object.keys(options).length, '지원하지 않는 채널 옵션입니다.');
      if (repostMinutes !== undefined) {
        check(
          ['threads', 'x', 'linkedin'].includes(item.channel) &&
            Number.isInteger(repostMinutes) &&
            repostMinutes >= 0 &&
            repostMinutes <= 43200,
          '자동 재게시는 0분부터 30일 사이로 지정하세요.',
        );
        (target.options ??= {}).repostMinutes = repostMinutes;
      }
      if (firstComment !== undefined) {
        check(
          Object.hasOwn(firstCommentLimits, item.channel),
          channels[item.channel].name + '에는 첫 댓글을 예약할 수 없습니다.',
        );
        check(typeof firstComment === 'string' && firstComment.length <= 20000, '첫 댓글을 확인해 주세요.');
        if (firstComment.trim()) (target.options ??= {}).firstComment = firstComment;
      }
    }
    if (item.media !== undefined) target.media = parseMedia(item.media, ctx, oldTargets);
    return target;
  });
}

function prepare(body, old, template, ctx) {
  check(isRecord(body), '게시물 정보를 입력해 주세요.');
  const title = checkString(body.title ?? old?.title ?? '', 300, '제목').trim();
  const text = checkString(body.text ?? old?.text ?? '', 100000, '공통 원고');
  const targets = parseTargets(body.targets ?? old?.targets ?? [], ctx, old?.targets);
  const brandMode = () =>
    ctx.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='brands'").get()
      ? ctx.db
          .prepare('SELECT coupang_disclosure AS mode FROM brands WHERE workspace_id=?')
          .get(ctx.workspaceId)?.mode
      : null;
  const coupangDisclosure =
    body.coupangDisclosure ?? old?.coupangDisclosure ?? brandMode() ?? 'standard';
  check(
    typeof coupangDisclosure === 'string' && Object.hasOwn(coupangModes, coupangDisclosure),
    '쿠팡 파트너스 대가성 표시 방식을 선택하세요.',
  );
  check(
    title || text.trim() || targets.some((target) => target.text?.trim() || target.media?.length),
    '제목, 원고 또는 미디어를 입력해 주세요.',
  );
  const status =
    body.status ??
    (waitingStates.includes(old?.status) ? 'scheduled' : old?.status) ??
    (template ? 'template' : 'draft');
  check(
    template ? status === 'template' : ['draft', 'scheduled'].includes(status),
    '허용되지 않은 게시물 상태입니다.',
  );
  check(
    body.publishNow === undefined || typeof body.publishNow === 'boolean',
    '발행 방식을 확인해 주세요.',
  );
  check(!body.publishNow || status === 'scheduled', '즉시 발행은 발행 요청으로 저장해야 합니다.');
  check(
    body.applyToRemaining === undefined || typeof body.applyToRemaining === 'boolean',
    '반복 예약 수정 범위를 확인해 주세요.',
  );
  check(
    !(
      (body.repeat || (old?.seriesId && status === 'scheduled')) &&
      targets.some((t) => t.options?.replies?.length)
    ),
    '연속 글에는 반복 예약을 적용할 수 없습니다.',
  );
  let scheduledAt = null;
  if (status === 'scheduled') {
    check(targets.length, '예약할 채널을 선택해 주세요.');
    const now = new Date();
    const rawTime = body.scheduledAt ?? old?.scheduledAt;
    check(
      body.publishNow || (typeof rawTime === 'string' && /(Z|[+-]\d{2}:\d{2})$/i.test(rawTime)),
      '시간대가 포함된 예약 시각을 입력해 주세요.',
    );
    const due = body.publishNow ? now : new Date(rawTime);
    const max = new Date(now);
    max.setUTCFullYear(max.getUTCFullYear() + 1);
    check(
      Number.isFinite(due.getTime()) && due >= now && due <= max,
      '예약 시각은 현재부터 1년 이내로 선택해 주세요.',
    );
    for (const target of targets) {
      const issue = targetIssue(target, text, coupangDisclosure);
      check(!issue, issue);
    }
    check(typeof ctx.validateSchedule === 'function', '발행 계정 연결을 확인할 수 없습니다.');
    const issue = ctx.validateSchedule({
      workspaceId: ctx.workspaceId,
      targets: targets.map((t) => disclosedTarget(t, text, coupangDisclosure)),
      text,
    });
    check(!issue, issue);
    scheduledAt = due.toISOString();
  }
  return { title, text, targets: JSON.stringify(targets), status, scheduledAt, coupangDisclosure };
}

function repeating(body, post, found) {
  if (body.repeat === undefined) return null;
  check(
    post.status === 'scheduled' && !body.publishNow && (!found || found.status === 'draft'),
    '새 예약에서 반복 주기를 설정해 주세요.',
  );
  try {
    return recurringDates(post.scheduledAt, body.repeat);
  } catch (error) {
    throw new InputError(error.message);
  }
}

function insertPost(db, id, workspaceId, post, due, date, seriesId, index, authorId) {
  db.prepare(
    'INSERT INTO posts(id,workspace_id,title,text,targets,status,scheduled_at,created_at,updated_at,series_id,series_index,author_id,coupang_disclosure) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).run(
    id,
    workspaceId,
    post.title,
    post.text,
    post.targets,
    post.status,
    due,
    date,
    date,
    seriesId,
    index,
    authorId,
    post.coupangDisclosure,
  );
}

function savePost(ctx, post, id, found, insideTransaction = false) {
  const { db, workspaceId, body } = ctx;
  const dates = repeating(body, post, found);
  const seriesId = dates ? randomUUID() : (found?.series_id ?? null);
  const firstDue = dates?.[0] ?? post.scheduledAt;
  const approvalIds = [id];
  const date = new Date().toISOString();
  const persist = () => {
    if (!found) {
      check(!body.applyToRemaining, '새 게시물에 수정 범위를 지정할 수 없습니다.');
      insertPost(
        db,
        id,
        workspaceId,
        post,
        firstDue,
        date,
        seriesId,
        dates ? 1 : null,
        ctx.user?.id ?? null,
      );
    } else {
      if (body.applyToRemaining) {
        check(
          found.series_id && ['scheduled', ...waitingStates].includes(found.status) && !body.publishNow,
          '반복 예약의 원고 변경 또는 취소에서만 사용할 수 있습니다.',
        );
        check(
          post.status === 'draft' || firstDue === found.scheduled_at,
          '남은 회차를 함께 수정할 때는 예약 시각을 그대로 두세요.',
        );
      }
      const updated = db
        .prepare(
          'UPDATE posts SET title=?, text=?, targets=?, coupang_disclosure=?, status=?, scheduled_at=?, updated_at=?, version=version+1, series_id=?, series_index=? WHERE id=? AND workspace_id=? AND version=? AND status=?',
        )
        .run(
          post.title,
          post.text,
          post.targets,
          post.coupangDisclosure,
          post.status,
          firstDue,
          date,
          post.status === 'scheduled' ? seriesId : null,
          post.status === 'scheduled' ? (dates ? 1 : found.series_index) : null,
          id,
          workspaceId,
          found.version,
          found.status,
        );
      if (!updated.changes) return false;
      if (body.applyToRemaining) {
        const rest = db
          .prepare(
            "SELECT id FROM posts WHERE workspace_id=? AND series_id=? AND series_index>? AND status IN ('scheduled','pending_review','pending_approval','changes_requested','awaiting_time')",
          )
          .all(workspaceId, found.series_id, found.series_index);
        approvalIds.push(...rest.map((row) => row.id));
        if (post.status === 'draft') {
          db.prepare(
            "UPDATE posts SET status='draft',scheduled_at=NULL,series_id=NULL,series_index=NULL,updated_at=?,version=version+1 WHERE workspace_id=? AND series_id=? AND series_index>? AND status IN ('scheduled','pending_review','pending_approval','changes_requested','awaiting_time')",
          ).run(date, workspaceId, found.series_id, found.series_index);
        } else {
          db.prepare(
            "UPDATE posts SET title=?,text=?,targets=?,coupang_disclosure=?,updated_at=?,version=version+1 WHERE workspace_id=? AND series_id=? AND series_index>? AND status IN ('scheduled','pending_review','pending_approval','changes_requested','awaiting_time')",
          ).run(
            post.title,
            post.text,
            post.targets,
            post.coupangDisclosure,
            date,
            workspaceId,
            found.series_id,
            found.series_index,
          );
        }
      }
    }
    dates?.slice(1).forEach((due, idx) => {
      const nextId = randomUUID();
      insertPost(
        db,
        nextId,
        workspaceId,
        post,
        due,
        date,
        seriesId,
        idx + 2,
        found ? found.author_id : (ctx.user?.id ?? null),
      );
      approvalIds.push(nextId);
    });
    for (const postId of approvalIds) {
      syncPostApprovals(ctx, postId);
      syncXReservation(ctx, postId);
    }
    return true;
  };
  return insideTransaction ? persist() : transaction(db, persist);
}

// Bulk scheduling owns a single SQLite transaction for the entire validated table.
export function prepareBulkPost(ctx, body) {
  try {
    return prepare(body, null, false, ctx);
  } catch (error) {
    if (error instanceof InputError) error.status = 400;
    throw error;
  }
}

export function insertBulkPost(ctx, post) {
  const id = randomUUID();
  savePost({ ...ctx, body: {} }, post, id, null, true);
  return id;
}

function createPost(ctx, template) {
  const { db, workspaceId, body } = ctx;
  check(isRecord(body), '게시물 정보를 입력해 주세요.');
  const { requestId, ...payload } = body;
  let fingerprint;
  if (requestId !== undefined) {
    check(
      typeof requestId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(requestId),
      '게시물 작업 ID를 확인해 주세요.',
    );
    const ordered = (_key, value) =>
      isRecord(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((k) => [k, value[k]]),
          )
        : value;
    fingerprint = digest(JSON.stringify([template ? 'template' : 'post', payload], ordered));
  }
  return transaction(db, () => {
    if (requestId) {
      const prior = db
        .prepare('SELECT fingerprint,response FROM post_requests WHERE workspace_id=? AND request_id=?')
        .get(workspaceId, requestId);
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw new InputError('작업 ID가 다른 게시물 요청에 사용됐습니다.', 409);
        return JSON.parse(prior.response);
      }
    }
    // Replays are resolved before checking the clock or connection. A retry of an accepted
    // request must not recreate an already published post or fail after its due time.
    const post = prepare(body, null, template, ctx),
      id = randomUUID();
    savePost(ctx, post, id, null, true);
    const response = result(
      db.prepare('SELECT * FROM posts WHERE workspace_id=? AND id=?').get(workspaceId, id),
    );
    if (requestId)
      db.prepare('INSERT INTO post_requests VALUES(?,?,?,?)').run(
        workspaceId,
        requestId,
        fingerprint,
        JSON.stringify(response),
      );
    return response;
  });
}

export function handlePosts(ctx) {
  const match = /^\/api\/(posts|templates)(?:\/([^/]+))?$/.exec(ctx.pathname);
  if (!match) return false;
  const { db, workspaceId, method, body, send } = ctx;
  const template = match[1] === 'templates';
  const id = match[2];
  const scope = template ? "status = 'template'" : "status <> 'template'";
  const found = id
    ? db
        .prepare(`SELECT * FROM posts WHERE workspace_id = ? AND id = ? AND ${scope}`)
        .get(workspaceId, id)
    : null;
  if (id && !found) {
    send(404, { error: '게시물을 찾을 수 없습니다.' });
    return true;
  }

  const replyWithPost = (code, postId) =>
    send(
      code,
      result(
        db.prepare('SELECT * FROM posts WHERE workspace_id = ? AND id = ?').get(workspaceId, postId),
      ),
    );
  try {
    if (method === 'GET') {
      if (id) send(200, result(found));
      else
        send(
          200,
          db
            .prepare(
              `SELECT * FROM posts WHERE workspace_id = ? AND ${scope} ORDER BY updated_at DESC, rowid DESC`,
            )
            .all(workspaceId)
            .map(result),
        );
    } else if (method === 'POST' && !id) {
      send(201, createPost(ctx, template));
    } else if (id && ['PATCH', 'DELETE'].includes(method)) {
      if (
        !['draft', 'scheduled', 'template', ...waitingStates].includes(found.status) ||
        found.version !== body?.version
      ) {
        send(409, { error: '게시물 상태가 변경됐습니다. 목록을 다시 열어 최신 내용을 확인해 주세요.' });
        return true;
      }
      if (method === 'DELETE') {
        check(['draft', 'template'].includes(found.status), '예약을 취소한 뒤 삭제해 주세요.');
        const deleted = db
          .prepare('DELETE FROM posts WHERE id=? AND workspace_id=? AND version=? AND status=?')
          .run(id, workspaceId, found.version, found.status);
        if (deleted.changes) send(200, { id });
        else send(409, { error: '게시물이 변경됐습니다. 다시 열어 주세요.' });
      } else {
        const post = prepare(body, result(found), template, ctx);
        if (savePost(ctx, post, id, found)) replyWithPost(200, id);
        else send(409, { error: '게시물이 변경됐습니다. 다시 열어 주세요.' });
      }
    } else {
      send(405, { error: '지원하지 않는 요청입니다.' });
    }
  } catch (error) {
    if (!(error instanceof InputError)) throw error;
    send(error.status, { error: error.message });
  }
  return true;
}
