import { initEditions, editionLanguage } from './creative-editions.js';
import { randomUUID } from 'node:crypto';
import { digest, fail, transaction, stringField } from './common.js';
import { active, billingOrg, billingAllows } from './billing-store.js';

export function initCreativeReviews(db) {
  initEditions(db);
  db.exec(`CREATE TABLE IF NOT EXISTS creative_reviews(
    id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,asset TEXT NOT NULL,variant TEXT NOT NULL,revision INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,snapshot TEXT NOT NULL,previous TEXT,policy INTEGER NOT NULL,
    stage TEXT NOT NULL,version INTEGER NOT NULL,author TEXT,updated INTEGER NOT NULL,
    UNIQUE(workspace_id,kind,asset,variant));
  CREATE TABLE IF NOT EXISTS creative_review_events(
    id INTEGER PRIMARY KEY,review_id TEXT NOT NULL REFERENCES creative_reviews(id) ON DELETE CASCADE,
    action TEXT NOT NULL,actor TEXT,note TEXT NOT NULL,created TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS creative_notice_targets(
    event INTEGER NOT NULL REFERENCES creative_review_events(id) ON DELETE CASCADE,user TEXT NOT NULL,stage TEXT NOT NULL,version INTEGER NOT NULL,PRIMARY KEY(event,user));
  CREATE TABLE IF NOT EXISTS creative_client_views(
    workspace_id TEXT NOT NULL,user_id TEXT NOT NULL,kind TEXT NOT NULL,PRIMARY KEY(workspace_id,user_id,kind));
  CREATE TABLE IF NOT EXISTS creative_media_origins(
    media_id TEXT PRIMARY KEY,workspace_id TEXT NOT NULL,deck_id TEXT NOT NULL,revision INTEGER NOT NULL,slide INTEGER);

  CREATE INDEX IF NOT EXISTS creative_review_ws ON creative_reviews(workspace_id,updated DESC);`);
  if (hasTable(db, 'members'))
    db.exec(
      'CREATE TRIGGER IF NOT EXISTS creative_client_removed AFTER DELETE ON members BEGIN DELETE FROM creative_client_views WHERE workspace_id=OLD.workspace_id AND user_id=OLD.user_id; END;',
    );
  if (
    !db
      .prepare('PRAGMA table_info(creative_reviews)')
      .all()
      .some((c) => c.name === 'previous_at')
  )
    db.exec('ALTER TABLE creative_reviews ADD COLUMN previous_at INTEGER');
  if (
    !db
      .prepare('PRAGMA table_info(creative_media_origins)')
      .all()
      .some((c) => c.name === 'signature')
  )
    db.exec('ALTER TABLE creative_media_origins ADD COLUMN signature TEXT');
  if (
    !db
      .prepare('PRAGMA table_info(creative_media_origins)')
      .all()
      .some((col) => col.name === 'layout')
  )
    db.exec(
      "ALTER TABLE creative_media_origins ADD COLUMN layout TEXT NOT NULL DEFAULT 'base'; DROP INDEX IF EXISTS creative_media_page;",
    );
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS creative_media_layout_page ON creative_media_origins(workspace_id,deck_id,revision,layout,slide) WHERE slide IS NOT NULL;',
  );
}
const hasTable = (db, name) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
export function creativePolicy(ctx) {
  if (!hasTable(ctx.db, 'approval_settings')) return { mode: 'off', version: 0 };
  const row = ctx.db
    .prepare('SELECT * FROM approval_settings WHERE workspace_id=?')
    .get(ctx.workspaceId);
  return row
    ? { ...row, reviewers: JSON.parse(row.reviewers), approvers: JSON.parse(row.approvers) }
    : { mode: 'off', version: 0 };
}
const viewable = (ctx, kind) =>
  ctx.role !== 'client' ||
  !!ctx.db
    .prepare('SELECT 1 FROM creative_client_views WHERE workspace_id=? AND user_id=? AND kind=?')
    .get(ctx.workspaceId, ctx.user?.id ?? '', kind);
export function clientCreativeView(ctx, kind) {
  if (ctx.role === 'client' && creativePolicy(ctx).mode !== 'off' && !viewable(ctx, kind))
    fail(403, '이 콘텐츠의 고객사 보기 권한이 필요합니다.');
}
export function clientViews(db, ws) {
  return db.prepare('SELECT user_id AS id,kind FROM creative_client_views WHERE workspace_id=?').all(ws);
}
export function setClientViews(ctx, views) {
  if (views === undefined) return;
  if (!Array.isArray(views) || views.length > 500) fail(400, '고객사 보기 권한을 확인하세요.');
  ctx.db.prepare('DELETE FROM creative_client_views WHERE workspace_id=?').run(ctx.workspaceId);
  for (const v of views) {
    if (
      !['carousel', 'video'].includes(v?.kind) ||
      typeof v.id !== 'string' ||
      !ctx.db
        .prepare("SELECT 1 FROM members WHERE workspace_id=? AND user_id=? AND role='client'")
        .get(ctx.workspaceId, v.id)
    )
      fail(400, '워크스페이스의 고객사를 선택하세요.');
    ctx.db
      .prepare('INSERT OR IGNORE INTO creative_client_views VALUES(?,?,?)')
      .run(ctx.workspaceId, v.id, v.kind);
  }
}
function video(ctx, id) {
  const { db, workspaceId: w } = ctx;
  return db
    .prepare(
      `SELECT c.title,1 AS revision,1 AS current,c.subtitles AS text, c.output_duration AS duration,c.id AS edition,'clip' AS edition_kind FROM video_clips c WHERE c.workspace_id=? AND c.result_id=? AND c.status='done'
    UNION ALL SELECT j.title,j.version,p.version,j.scenes,j.output_duration,j.project_id,'scenes' FROM video_scene_jobs j JOIN video_projects p ON p.id=j.project_id AND p.workspace_id=j.workspace_id WHERE j.workspace_id=? AND j.result_id=? AND j.status='done'
    UNION ALL SELECT m.name,COALESCE(o.revision,1),CASE WHEN o.deck_id IS NULL THEN 1 ELSE COALESCE(c.revision,-1) END,'',NULL,o.deck_id,'carousel' FROM carousel_video_results v JOIN media m ON m.id=v.media_id LEFT JOIN creative_media_origins o ON o.media_id=m.id LEFT JOIN carousels c ON c.id=o.deck_id AND c.workspace_id=m.workspace_id WHERE m.workspace_id=? AND m.id=?`,
    )
    .get(w, id, w, id, w, id);
}
function subject(ctx, kind, id, layout = 'base') {
  if (kind === 'carousel') {
    const r = ctx.db
      .prepare('SELECT title,revision,design,slides FROM carousels WHERE workspace_id=? AND id=?')
      .get(ctx.workspaceId, id);
    if (r) {
      const pages = ctx.db
        .prepare(
          'SELECT media_id AS id, slide FROM creative_media_origins WHERE workspace_id=? AND deck_id=? AND revision=? AND layout=? AND slide IS NOT NULL ORDER BY slide',
        )
        .all(ctx.workspaceId, id, r.revision, layout);
      return {
        id,
        title: r.title,
        language: editionLanguage(ctx, 'carousel', id),
        revision: r.revision,
        design: JSON.parse(r.design),
        slides: JSON.parse(r.slides),
        pages,
      };
    }
  } else {
    const v = video(ctx, id);
    if (v) {
      if (v.revision !== v.current)
        fail(409, '편집본이 바뀌었습니다. 최신 판을 렌더해 승인을 요청하세요.');
      return {
        id,
        title: v.title,
        language: v.edition ? editionLanguage(ctx, v.edition_kind, v.edition) : 'und',
        revision: v.revision,
        text: v.text ?? '',
        duration: v.duration,
      };
    }
  }
  fail(404, '이 워크스페이스의 완성 콘텐츠를 찾을 수 없습니다.');
}
function variantFor(kind, body, asset) {
  const variant = body.variant ?? 'base';
  if (variant === 'base') return { variant, details: null };
  if (!['douyin', 'xiaohongshu', ...(kind === 'video' ? ['bilibili'] : [])].includes(variant))
    fail(400, '채널을 확인하세요.');
  const details = {
    title: stringField(body.title, '게시 제목', 150),
    caption: stringField(body.caption ?? '', '게시 본문', 5000, false),
    tags: stringField(body.tags ?? '', '태그', 500, false),
  };
  if (kind === 'carousel') {
    if (
      !Number.isInteger(body.cover) ||
      body.cover < 0 ||
      body.cover >= asset.slides.length ||
      typeof body.fit !== 'boolean'
    )
      fail(400, '표지 또는 화면 비율을 확인하세요.');
    Object.assign(details, { cover: body.cover, fit: body.fit });
  } else {
    if (
      !Number.isFinite(body.coverSecond) ||
      body.coverSecond < 0 ||
      body.coverSecond >= (asset.duration ?? 0)
    )
      fail(400, '표지 시각을 확인하세요.');
    details.coverSecond = body.coverSecond;
  }
  return { variant, details };
}
const assigned = (c, stage, id) =>
  stage === 'review' ? c.reviewers.includes(id) : stage === 'approval' && c.approvers.includes(id);
function event(ctx, id, act, note = '') {
  const { db } = ctx;
  const event = db
    .prepare('INSERT INTO creative_review_events(review_id,action,actor,note,created) VALUES(?,?,?,?,?)')
    .run(id, act, ctx.user?.id ?? null, note, new Date().toISOString()).lastInsertRowid;
  if (!hasTable(db, 'notice_events')) return;
  const config = creativePolicy(ctx),
    row = db.prepare('SELECT stage,version,author FROM creative_reviews WHERE id=?').get(id);
  const people = new Map();
  if (['requested', 'reviewed'].includes(act)) {
    for (const u of row.stage === 'review' ? config.reviewers : config.approvers)
      people.set(u, row.stage);
  }
  if (row.author && ['approved', 'changes', 'comment'].includes(act)) people.set(row.author, 'author');
  people.delete(ctx.user?.id);
  for (const [u, stage] of people)
    db.prepare('INSERT OR IGNORE INTO creative_notice_targets VALUES(?,?,?,?)').run(
      event,
      u,
      stage,
      row.version,
    );
  if (people.size)
    db.prepare(
      "INSERT OR IGNORE INTO notice_events(ws,account,kind,ref,stamp,post) VALUES(?,'','creative',?,?,?)",
    ).run(ctx.workspaceId, String(event), Date.now(), id);
}
export function reviewMailRecipient(db, event, user, role) {
  const r = db
    .prepare(
      'SELECT r.*,t.stage AS noticeStage,t.version AS noticeVersion FROM creative_notice_targets t JOIN creative_review_events e ON e.id=t.event JOIN creative_reviews r ON r.id=e.review_id WHERE t.event=? AND t.user=? AND r.workspace_id=? AND r.id=?',
    )
    .get(event.ref, user, event.ws, event.post);
  if (!r) return false;
  const ctx = { db, workspaceId: event.ws, user: { id: user }, role },
    config = creativePolicy(ctx);
  if (config.mode === 'off' || config.version !== r.policy || !viewable(ctx, r.kind)) return false;
  if (r.noticeStage === 'author') return r.author === user;
  if (r.version !== r.noticeVersion || r.stage !== r.noticeStage || !assigned(config, r.stage, user))
    return false;
  const asset = freshAsset(ctx, r);
  return (
    asset?.revision === r.revision &&
    digest(JSON.stringify({ asset, details: JSON.parse(r.snapshot).details })) === r.fingerprint
  );
}
function summarize(row, asset, ctx, config) {
  const fresh =
    asset?.revision === row.revision &&
    digest(JSON.stringify({ asset, details: JSON.parse(row.snapshot).details })) === row.fingerprint &&
    config.version === row.policy &&
    config.mode !== 'off';
  return {
    id: row.id,
    kind: row.kind,
    asset: row.asset,
    variant: row.variant,
    revision: row.revision,
    stage: fresh ? row.stage : 'stale',
    version: row.version,
    mine: !!fresh && assigned(config, row.stage, ctx.user?.id),
    title: asset?.title ?? '',
    language: asset?.language ?? 'und',
    canReturn: fresh && row.stage === 'approved' && config.approvers.includes(ctx.user?.id),
    events: ctx.db
      .prepare(
        'SELECT e.action,e.note,e.created,u.name FROM creative_review_events e LEFT JOIN users u ON u.id=e.actor WHERE review_id=? ORDER BY e.id DESC',
      )
      .all(row.id),
  };
}
function findReview(ctx, kind, id, variant) {
  return ctx.db
    .prepare('SELECT * FROM creative_reviews WHERE workspace_id=? AND kind=? AND asset=? AND variant=?')
    .get(ctx.workspaceId, kind, id, variant);
}
function freshAsset(ctx, row) {
  try {
    const previous = JSON.parse(row.snapshot);
    return subject(
      ctx,
      row.kind,
      row.asset,
      artworkLayout(row.variant, previous.details, previous.asset),
    );
  } catch (e) {
    if ([404, 409].includes(e.status)) return null;
    throw e;
  }
}
export function creativeList(ctx, config) {
  if (config.mode === 'off') return [];
  ctx.db
    .prepare(
      'UPDATE creative_reviews SET previous=NULL,previous_at=NULL WHERE workspace_id=? AND previous_at<?',
    )
    .run(ctx.workspaceId, Date.now() - 30 * 86400000);
  return ctx.db
    .prepare(
      "SELECT * FROM creative_reviews WHERE workspace_id=? AND (stage<>'approved' OR updated>?) ORDER BY updated DESC",
    )
    .all(ctx.workspaceId, Date.now() - 7 * 86400000)
    .filter((r) => viewable(ctx, r.kind))
    .map((row) => {
      const snap = JSON.parse(row.snapshot),
        asset = freshAsset(ctx, row);
      return {
        ...summarize(row, asset, ctx, config),
        title: asset?.title ?? snap.asset.title,
        creative: true,
      };
    });
}
export function decideCreative(ctx, id, body) {
  const row = ctx.db
    .prepare('SELECT * FROM creative_reviews WHERE workspace_id=? AND id=?')
    .get(ctx.workspaceId, id);
  if (!row) return false;
  clientCreativeView(ctx, row.kind);
  const config = creativePolicy(ctx),
    asset = freshAsset(ctx, row);
  if (
    row.version !== body.version ||
    !asset ||
    row.revision !== asset.revision ||
    digest(JSON.stringify({ asset, details: JSON.parse(row.snapshot).details })) !== row.fingerprint ||
    row.policy !== config.version ||
    config.mode === 'off'
  )
    fail(409, '확인한 판이나 승인 설정이 바뀌었습니다.');
  const reviewer = assigned(config, row.stage, ctx.user?.id);
  if (
    !reviewer &&
    !(
      body.action === 'changes' &&
      row.stage === 'approved' &&
      config.approvers.includes(ctx.user?.id)
    ) &&
    body.action !== 'comment'
  )
    fail(403, '현재 단계의 담당자만 결정할 수 있습니다.');
  if (!['approve', 'changes', 'comment'].includes(body.action) || body.publishNow)
    fail(400, '콘텐츠 검토 작업을 확인하세요.');
  const note = stringField(body.note ?? '', '의견', 3000, body.action !== 'approve');
  if (body.action === 'comment') {
    event(ctx, id, 'comment', note);
    return true;
  }
  const stage = body.action === 'changes' ? 'changes' : row.stage === 'review' ? 'approval' : 'approved';
  ctx.db
    .prepare('UPDATE creative_reviews SET stage=?,version=version+1,updated=? WHERE id=?')
    .run(stage, Date.now(), id);
  event(ctx, id, stage === 'approval' ? 'reviewed' : stage, note);
  return true;
}
function artworkLayout(variant, details, asset) {
  return variant === 'xiaohongshu' && details?.fit && asset.design?.format === 'story' ? 'tall' : 'base';
}
function verify(ctx, kind, id, body, op) {
  const config = creativePolicy(ctx);
  if (config.mode === 'off') return { enabled: false };
  clientCreativeView(ctx, kind);
  if (!billingAllows(ctx.db, ctx.workspaceId, 'pro'))
    fail(402, '기존 승인 설정을 해제하거나 Pro 이상으로 변경하세요.');
  let asset = subject(ctx, kind, id);
  if (body.revision !== undefined && asset.revision !== body.revision)
    fail(409, '작업 중인 판이 바뀌었습니다. 다시 열어 주세요.');
  const { variant, details } = variantFor(kind, body, asset);
  const layout = artworkLayout(variant, details, asset);
  if (layout !== 'base') asset = subject(ctx, kind, id, layout);
  const snapshot = JSON.stringify({ asset, details }),
    hash = digest(snapshot),
    old = findReview(ctx, kind, id, variant);
  if (op === 'request') {
    if (!ctx.user || ctx.keyId || ctx.role === 'client')
      fail(403, '구성원이 승인 요청을 보낼 수 있습니다.');
    if (!old || old.fingerprint !== hash || old.policy !== config.version || old.stage === 'changes') {
      const reviewId = old?.id ?? randomUUID(),
        stage = config.mode === 'two' ? 'review' : 'approval';
      ctx.db
        .prepare(
          `INSERT INTO creative_reviews(id,workspace_id,kind,asset,variant,revision,fingerprint,snapshot,previous,policy,stage,version,author,updated) VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?,?)
      ON CONFLICT(workspace_id,kind,asset,variant) DO UPDATE SET revision=excluded.revision,fingerprint=excluded.fingerprint,previous=creative_reviews.snapshot,previous_at=CAST(unixepoch('subsec')*1000 AS INTEGER),snapshot=excluded.snapshot,policy=excluded.policy,stage=excluded.stage,version=creative_reviews.version+1,author=excluded.author,updated=excluded.updated`,
        )
        .run(
          reviewId,
          ctx.workspaceId,
          kind,
          id,
          variant,
          asset.revision,
          hash,
          snapshot,
          null,
          config.version,
          stage,
          ctx.user.id,
          Date.now(),
        );
      event(ctx, reviewId, 'requested');
    }
  }
  const row = op === 'request' ? findReview(ctx, kind, id, variant) : old;
  const stage = row?.fingerprint === hash && row.policy === config.version ? row.stage : 'unrequested';
  if (op === 'check' && stage !== 'approved')
    fail(409, '이 판은 다운로드 승인이 필요합니다. 검토·승인에서 현재 판을 확인하세요.');
  return {
    enabled: true,
    stage,
    revision: asset.revision,
    ...(row && { id: row.id, version: row.version, mine: assigned(config, stage, ctx.user?.id) }),
    ...(op === 'check' &&
      kind === 'carousel' && {
        deck: { ...asset, workspaceId: ctx.workspaceId, reviewId: row.id },
        details,
      }),
  };
}
export function checkVideoDownload(ctx, id, body = {}) {
  return verify(ctx, 'video', id, body, 'check');
}
export function listCreativeMedia(ctx, items) {
  if (creativePolicy(ctx).mode === 'off') return items;
  const w = ctx.workspaceId;
  const map = new Map(
    ctx.db
      .prepare(
        `SELECT media_id,CASE WHEN slide IS NULL THEN 'video' ELSE 'carousel' END kind,CASE WHEN slide IS NULL THEN media_id ELSE deck_id END asset,revision FROM creative_media_origins WHERE workspace_id=?
    UNION ALL SELECT result_id,'video',result_id,1 FROM video_clips WHERE workspace_id=? AND result_id IS NOT NULL
    UNION ALL SELECT result_id,'video',result_id,version FROM video_scene_jobs WHERE workspace_id=? AND result_id IS NOT NULL
    UNION ALL SELECT m.id,'video',m.id,COALESCE(o.revision,1) FROM carousel_video_results c JOIN media m ON m.id=c.media_id LEFT JOIN creative_media_origins o ON o.media_id=m.id WHERE m.workspace_id=?`,
      )
      .all(w, w, w, w)
      .map((o) => [o.media_id, o]),
  );
  const editorialOnly = new Set(
    ctx.db
      .prepare("SELECT media_id FROM creative_media_origins WHERE workspace_id=? AND layout='tall'")
      .all(w)
      .map((r) => r.media_id),
  );
  return items.flatMap((item) => {
    const o = map.get(item.id);
    if (!o) return [item];
    return viewable(ctx, o.kind)
      ? [
          {
            ...item,
            creative: {
              kind: o.kind,
              id: o.asset,
              revision: o.revision,
              editionPackage: editorialOnly.has(item.id),
            },
          },
        ]
      : [];
  });
}
export function checkCreativeMedia(ctx, id) {
  if (creativePolicy(ctx).mode === 'off') return;
  const origin = ctx.db
    .prepare('SELECT * FROM creative_media_origins WHERE media_id=? AND workspace_id=?')
    .get(id, ctx.workspaceId);
  if (origin?.slide != null) {
    const proof = ctx.url?.searchParams.get('review');
    const row = proof
      ? ctx.db
          .prepare(
            "SELECT * FROM creative_reviews WHERE id=? AND workspace_id=? AND asset=? AND kind='carousel'",
          )
          .get(proof, ctx.workspaceId, origin.deck_id)
      : origin.layout === 'tall'
        ? findReview(ctx, 'carousel', origin.deck_id, 'xiaohongshu')
        : null;
    if ((proof || origin.layout === 'tall') && !row)
      fail(409, '현재 장의 승인 내역을 찾을 수 없습니다.');
    const body = row ? { variant: row.variant, ...JSON.parse(row.snapshot).details } : {};
    const result = verify(
      ctx,
      'carousel',
      origin.deck_id,
      { revision: origin.revision, ...body },
      'check',
    );
    if (!result.deck.pages.some((p) => p.id === id)) fail(409, '승인된 판에 없는 장 이미지입니다.');
    return result;
  }
  if (video(ctx, id)) return checkVideoDownload(ctx, id);
}
export function mediaNeedsPreview(ctx, id) {
  try {
    checkCreativeMedia(ctx, id);
    return false;
  } catch (e) {
    if (e.status === 403) throw e;
    if ([402, 404, 409].includes(e.status)) return true;
    throw e;
  }
}
export function checkSlideOrigin(ctx, id, revision, index) {
  const asset = subject(ctx, 'carousel', id);
  if (
    asset.revision !== revision ||
    (index != null && (!Number.isInteger(index) || index < 0 || index >= asset.slides.length))
  )
    fail(409, '카드뉴스 판과 장 번호를 확인하세요.');
  return asset;
}
export function markSlideOrigin(ctx, media, id, revision, index, hash = null, layout = 'base') {
  checkSlideOrigin(ctx, id, revision, index);
  if (index != null) {
    const old = ctx.db
      .prepare(
        'SELECT media_id FROM creative_media_origins WHERE workspace_id=? AND deck_id=? AND revision=? AND slide=? AND layout=?',
      )
      .get(ctx.workspaceId, id, revision, index, layout);
    if (old) {
      if (old.media_id !== media.id)
        fail(409, '이 판의 장 이미지는 이미 저장되었습니다. 수정한 내용은 새 판에 저장하세요.');
      return;
    }
  }
  ctx.db
    .prepare(
      'INSERT INTO creative_media_origins(media_id,workspace_id,deck_id,revision,slide,signature,layout) VALUES(?,?,?,?,?,?,?)',
    )
    .run(media.id, ctx.workspaceId, id, revision, index, hash, layout);
}
export function handleCreativeReviews(ctx) {
  if (!ctx.pathname.startsWith('/api/creative-reviews')) return false;
  if (!ctx.user || ctx.keyId) fail(403, '구성원으로 로그인해 주세요.');
  const base = '/api/creative-reviews';
  if (ctx.pathname === base && ctx.method === 'GET')
    ctx.send(200, { enabled: creativePolicy(ctx).mode !== 'off' });
  else if (
    ctx.method === 'GET' &&
    /^\/api\/creative-reviews\/files\/[\w-]+\/check$/.test(ctx.pathname)
  ) {
    const id = ctx.pathname.split('/')[4];
    if (!ctx.db.prepare('SELECT 1 FROM media WHERE workspace_id=? AND id=?').get(ctx.workspaceId, id))
      fail(404, '파일을 찾을 수 없습니다.');
    checkCreativeMedia(ctx, id);
    ctx.send(200, { ok: true });
  } else if (ctx.method === 'GET' && ctx.pathname === base + '/attention') {
    const c = creativePolicy(ctx);
    if (c.mode === 'off') {
      ctx.send(200, { count: 0 });
      return true;
    }
    const queue = ctx.db
      .prepare(
        "SELECT * FROM creative_reviews WHERE workspace_id=? AND policy=? AND stage IN ('review','approval')",
      )
      .all(ctx.workspaceId, c.version);
    const count = queue.filter(
      (r) =>
        assigned(c, r.stage, ctx.user.id) &&
        viewable(ctx, r.kind) &&
        summarize(r, freshAsset(ctx, r), ctx, c).mine,
    ).length;
    ctx.send(200, { count });
  } else if (
    ctx.method === 'GET' &&
    /^\/api\/creative-reviews\/carousel\/[\w-]+\/pages$/.test(ctx.pathname)
  ) {
    clientCreativeView(ctx, 'carousel');
    const asset = subject(
      ctx,
      'carousel',
      ctx.pathname.split('/')[4],
      ctx.url.searchParams.get('layout') === 'tall' ? 'tall' : 'base',
    );
    if (asset.revision !== Number(ctx.url.searchParams.get('revision')))
      fail(409, '카드뉴스 판이 변경됐습니다.');
    ctx.send(200, { pages: asset.pages });
  } else if (ctx.method === 'GET' && ctx.pathname.startsWith(base + '/detail/')) {
    const row = ctx.db
      .prepare('SELECT * FROM creative_reviews WHERE workspace_id=? AND id=?')
      .get(ctx.workspaceId, ctx.pathname.slice((base + '/detail/').length));
    if (!row || creativePolicy(ctx).mode === 'off') fail(404, '검토 요청을 찾을 수 없습니다.');
    clientCreativeView(ctx, row.kind);
    ctx.send(200, {
      ...summarize(row, freshAsset(ctx, row), ctx, creativePolicy(ctx)),
      current: JSON.parse(row.snapshot),
      previous:
        row.previous && row.previous_at > Date.now() - 30 * 86400000 ? JSON.parse(row.previous) : null,
    });
  } else {
    const m = /^\/api\/creative-reviews\/(carousel|video)\/([\w-]+)\/(request|status|check)$/.exec(
      ctx.pathname,
    );
    if (!m || ctx.method !== 'POST') return false;
    if (m[3] === 'check' && hasTable(ctx.db, 'billing_org')) {
      const b = billingOrg(ctx);
      if (b) {
        const { mode } = active(b);
        if (mode === 'trial' || (mode === 'free' && b.trial_start))
          fail(402, '유료 구독에서 완성 파일을 내려받을 수 있습니다.');
      }
    }
    const result = transaction(ctx.db, () => verify(ctx, m[1], m[2], ctx.body, m[3]));
    ctx.send(200, result);
  }
  return true;
}
