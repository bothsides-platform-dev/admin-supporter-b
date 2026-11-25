import {
  listCreativeMedia,
  checkCreativeMedia,
  checkSlideOrigin,
  markSlideOrigin,
} from './creative-reviews.js';
import { coupangModes } from '../public/coupang.js';
import { probeVideo, supportedVideoSource } from './video-probe.js';
import { resourceMailInUse, videoMediaInUse } from './media-usage.js';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { rm, stat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { fail, stringField, transaction } from './common.js';
import { writingPreferences, checkExpressions, voiceSettings } from './personas.js';
import { correctContent, nameFixes } from '../public/brand-rules.js';
import { placeInText } from '../public/required-phrases.js';

export function initLibrary(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS media (
      id TEXT PRIMARY KEY, workspace_id TEXT REFERENCES workspaces(id), name TEXT NOT NULL, mime TEXT NOT NULL,
      size INTEGER NOT NULL, folder TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '', created TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS carousel_video_results (
      media_id TEXT PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS brands (
      workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id), brand TEXT NOT NULL DEFAULT '', audience TEXT NOT NULL DEFAULT '',
      voice TEXT NOT NULL DEFAULT '', rules TEXT NOT NULL DEFAULT '', cta TEXT NOT NULL DEFAULT '', language TEXT NOT NULL DEFAULT '한국어'
    );
    CREATE TABLE IF NOT EXISTS ideas (
      id TEXT PRIMARY KEY, workspace_id TEXT REFERENCES workspaces(id), title TEXT NOT NULL, source TEXT NOT NULL, created TEXT NOT NULL
    );
  `);
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='creative_media_origins'").get())
    db.exec(
      'CREATE TRIGGER IF NOT EXISTS creative_output_removed AFTER DELETE ON media BEGIN DELETE FROM creative_media_origins WHERE media_id=OLD.id; END;',
    );
  if (
    !db
      .prepare('PRAGMA table_info(brands)')
      .all()
      .some((c) => c.name === 'coupang_disclosure')
  )
    db.exec("ALTER TABLE brands ADD COLUMN coupang_disclosure TEXT NOT NULL DEFAULT 'standard'");
  if (
    !db
      .prepare('PRAGMA table_info(media)')
      .all()
      .some((c) => c.name === 'content_sha256')
  )
    db.exec('ALTER TABLE media ADD COLUMN content_sha256 TEXT');
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS media_retry ON media(workspace_id,name,mime,content_sha256) WHERE content_sha256 IS NOT NULL',
  );
}

export function brandFor(db, workspaceId) {
  return (
    db
      .prepare(
        'SELECT brand,audience,voice,rules,cta,language,coupang_disclosure AS coupangDisclosure FROM brands WHERE workspace_id=?',
      )
      .get(workspaceId) || {
      brand: '',
      audience: '',
      voice: '',
      rules: '',
      cta: '',
      language: '한국어',
      coupangDisclosure: 'standard',
    }
  );
}

export async function generate(ctx, prompt) {
  const { env } = ctx;
  if (!env.AI_API_KEY || !env.AI_MODEL)
    fail(503, 'AI_API_KEY와 AI_MODEL을 설정하면 AI 생성을 사용할 수 있습니다.');
  const { coupangDisclosure: _disclosure, ...brand } = brandFor(ctx.db, ctx.workspaceId);
  const language = typeof ctx.body?.language === 'string' ? ctx.body.language : brand.language;
  const writing = writingPreferences(ctx, language);
  const rules = [
    writing.properNouns &&
      'Write each proper noun exactly as its `official` spelling and never use its `wrongSpellings`.',
    writing.confusableNames &&
      'Each group in `confusableNames` lists different names; never substitute one name for another.',
    writing.companyFacts &&
      'When introducing the company, use only `companyFacts` and the source material; never invent achievements or figures.',
  ].filter(Boolean);
  const response = await ctx.request(
    (env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '') + '/chat/completions',
    {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.AI_API_KEY, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(90000),
      body: JSON.stringify({
        model: env.AI_MODEL,
        messages: [
          {
            role: 'system',
            content:
              'You are a marketing editor. Apply these workspace brand preferences to the requested output: ' +
              JSON.stringify({ ...brand, ...writing }) +
              (rules.length ? '\n' + rules.join('\n') : ''),
          },
          { role: 'user', content: prompt },
        ],
      }),
    },
  );
  if (!response.ok) fail(502, `AI 서비스 요청을 완료할 수 없습니다 (HTTP ${response.status}).`);
  const content = (await response.json()).choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) fail(502, 'AI 서비스가 빈 결과를 반환했습니다.');
  // Posteady replaces listed wrong spellings in AI results with the official spelling.
  return correctContent(content, nameFixes(voiceSettings(ctx.db, ctx.workspaceId).nouns, language));
}

const safeMedia = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['video/mp4', '.mp4'],
  ['video/webm', '.webm'],
  ['audio/mpeg', '.mp3'],
  ['audio/wav', '.wav'],
  ['application/pdf', '.pdf'],
]);
const jsonCols = 'id,name,mime,size,folder,tags,created';

export async function storeMedia(
  ctx,
  stream,
  { name, mime, folder = '', onStored, contentHash, videoSource = false, reuse, slideHeight },
) {
  const { db, workspaceId } = ctx;
  name = stringField(name, '파일 이름', 255);
  mime = stringField(mime || 'application/octet-stream', '파일 형식', 150);
  folder = stringField(folder, '폴더', 200, false);
  const id = randomUUID();
  const file = join(ctx.dataDir, 'media', id);
  if (videoSource && !supportedVideoSource({ mime, name }))
    fail(400, '영상 원본은 MP4, MOV, WebM, MKV 파일을 선택하세요.');
  const limitGiB = videoSource ? 10 : 4;
  const max = slideHeight ? 10 * 1024 ** 2 : limitGiB * 1024 ** 3;
  const sizeError = slideHeight
    ? '장 이미지당 최대 용량은 10MB입니다.'
    : '파일당 최대 용량은 ' + limitGiB + 'GB입니다.';
  if (Number(stream.headers?.['content-length']) > max) fail(413, sizeError);
  if (
    contentHash !== undefined &&
    (typeof contentHash !== 'string' || !/^[a-f0-9]{64}$/.test(contentHash))
  )
    fail(400, '파일 해시를 확인해 주세요.');
  const hash = contentHash ? createHash('sha256') : null;
  let size = 0;
  const count = new Transform({
    transform(chunk, encoding, cb) {
      size += chunk.length;
      hash?.update(chunk);
      cb(size > max ? Object.assign(new Error(sizeError), { status: 413 }) : null, chunk);
    },
  });
  try {
    await pipeline(stream, count, createWriteStream(file, { flags: 'wx', mode: 0o600 }));
    if (!size) fail(400, '빈 파일입니다.');
    if (slideHeight) {
      const handle = await open(file, 'r');
      try {
        const header = Buffer.alloc(24),
          read = await handle.read(header, 0, 24, 0);
        if (
          read.bytesRead !== 24 ||
          header.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
          header.toString('ascii', 12, 16) !== 'IHDR' ||
          header.readUInt32BE(16) !== 1080 ||
          header.readUInt32BE(20) !== slideHeight
        )
          fail(400, '현재 카드뉴스의 비율과 일치하는 1080px PNG를 사용하세요.');
      } finally {
        await handle.close();
      }
    }
    if (
      videoSource &&
      (size > 4 * 1024 ** 3 || ctx.url?.searchParams.get('purpose') === 'video-source')
    ) {
      try {
        await probeVideo(file);
      } catch (err) {
        fail(422, err.message);
      }
    }
    if (hash && hash.digest('hex') !== contentHash) fail(400, '전송한 파일의 해시가 일치하지 않습니다.');
    const media = transaction(db, () => {
      const prior = reuse
        ? reuse()
        : contentHash &&
          db
            .prepare(
              'SELECT id,name,mime,size,folder FROM media WHERE workspace_id=? AND name=? AND mime=? AND content_sha256=?',
            )
            .get(workspaceId, name, mime, contentHash);
      if (prior) return prior;
      db.prepare(
        'INSERT INTO media(id,workspace_id,name,mime,size,folder,created,content_sha256) VALUES(?,?,?,?,?,?,?,?)',
      ).run(
        id,
        workspaceId,
        name,
        mime,
        size,
        folder,
        new Date().toISOString(),
        reuse ? null : (contentHash ?? null),
      );
      const saved = { id, name, mime, size, folder };
      onStored?.(saved);
      return saved;
    });
    if (media.id !== id) await rm(file, { force: true });
    return media;
  } catch (err) {
    await rm(file, { force: true });
    throw err;
  }
}

async function upload(ctx) {
  let name;
  try {
    name = decodeURIComponent(ctx.req.headers['x-file-name'] || '');
  } catch {
    fail(400, '파일 이름을 확인해 주세요.');
  }
  const mime = String(ctx.req.headers['content-type'] || '')
    .split(';')[0]
    .toLowerCase();
  const params = ctx.url?.searchParams,
    slide = params?.get('purpose') === 'carousel-slide';
  const deckId = params?.get('deck'),
    revision = Number(params?.get('revision')),
    index = Number(params?.get('slide'));
  const hash = ctx.req.headers['x-content-sha256'];
  let slideHeight;
  const layout = params?.get('layout') ?? 'base';
  if (slide) {
    if (!hash) fail(400, '슬라이드 파일 해시가 필요합니다.');
    if (mime !== 'image/png') fail(400, '카드뉴스 장은 PNG를 사용하세요.');
    const asset = checkSlideOrigin(ctx, deckId, revision, index);
    if (layout !== 'base' && !(layout === 'tall' && asset.design.format === 'story'))
      fail(400, '지원하지 않는 카드뉴스 출력 비율입니다.');
    slideHeight =
      layout === 'tall'
        ? 1440
        : { square: 1080, portrait: 1350, tall: 1440, story: 1920 }[asset.design.format];
  }
  ctx.send(
    201,
    await storeMedia(ctx, ctx.req, {
      name,
      mime,
      contentHash: ctx.req.headers['x-content-sha256'],
      slideHeight,
      reuse: slide
        ? () =>
            ctx.db
              .prepare(
                'SELECT m.id,m.name,m.mime,m.size,m.folder FROM creative_media_origins o JOIN media m ON m.id=o.media_id WHERE o.workspace_id=? AND o.deck_id=? AND o.revision=? AND o.slide=? AND o.signature=? AND o.layout=?',
              )
              .get(ctx.workspaceId, deckId, revision, index, hash, layout)
        : undefined,
      onStored: slide
        ? (m) => markSlideOrigin(ctx, m, deckId, revision, index, hash, layout)
        : undefined,
      videoSource: ctx.url?.searchParams.get('purpose') === 'video-source',
    }),
  );
}

export async function libraryRoute(ctx) {
  const { db, pathname, method, workspaceId, body, send } = ctx;
  if (pathname === '/api/brand' && method === 'GET') send(200, brandFor(db, workspaceId));
  else if (pathname === '/api/brand' && method === 'PUT') {
    const values = ['brand', 'audience', 'voice', 'rules', 'cta', 'language'].map((key) =>
      stringField(body[key] ?? '', key, 5000, false),
    );
    const mode = body.coupangDisclosure ?? brandFor(db, workspaceId).coupangDisclosure;
    if (typeof mode !== 'string' || !Object.hasOwn(coupangModes, mode))
      fail(400, '쿠팡 파트너스 대가성 표시 방식을 선택하세요.');
    db.prepare(
      'INSERT OR REPLACE INTO brands(workspace_id,brand,audience,voice,rules,cta,language,coupang_disclosure) VALUES(?,?,?,?,?,?,?,?)',
    ).run(workspaceId, ...values, mode);
    send(200, brandFor(db, workspaceId));
  } else if (pathname === '/api/ideas' && method === 'GET') {
    send(
      200,
      db
        .prepare('SELECT id,title,source,created FROM ideas WHERE workspace_id=? ORDER BY created DESC')
        .all(workspaceId),
    );
  } else if (pathname === '/api/ideas' && method === 'POST') {
    const id = randomUUID();
    db.prepare('INSERT INTO ideas VALUES(?,?,?,?,?)').run(
      id,
      workspaceId,
      stringField(body.title, '제목', 200),
      stringField(body.source, '소재', 50000),
      new Date().toISOString(),
    );
    send(201, { id });
  } else if (pathname.startsWith('/api/ideas/') && method === 'DELETE') {
    if (
      !db
        .prepare('DELETE FROM ideas WHERE id=? AND workspace_id=?')
        .run(pathname.split('/').pop(), workspaceId).changes
    )
      fail(404, '소재를 찾을 수 없습니다.');
    send(200, { ok: true });
  } else if (pathname === '/api/write' && method === 'POST') {
    const tasks = {
      draft: '소재를 바탕으로 게시할 수 있는 원고를 작성',
      rewrite: '자연스러운 문장으로 다시 작성',
      proofread: '맞춤법과 문장 호응을 교정',
      translate: '지정 언어로 번역',
      ideas: '다음 콘텐츠 소재 5개를 제안',
    };
    if (!Object.hasOwn(tasks, body.action)) fail(400, 'AI 작업을 선택해 주세요.');
    const source = stringField(body.source, '원고 또는 소재', 50000);
    const language = stringField(body.language || '한국어', '언어', 80);
    const channel = stringField(body.channel || '일반', '채널', 80);
    const generated = await ctx.generate(
      `${channel} 채널에 맞게 ${tasks[body.action]}하세요. 언어는 ${language}입니다. 완성된 결과만 출력하세요.\n\n${source}`,
    );
    // New drafts get the brand's required phrases; edits of existing text are left as written.
    const content =
      body.action === 'draft'
        ? placeInText(generated, voiceSettings(db, workspaceId).phrases, language)
        : generated;
    send(200, {
      content,
      ...checkExpressions(voiceSettings(db, workspaceId).terms, [{ label: '원고', text: content }]),
    });
  } else if (pathname === '/api/media' && method === 'GET') {
    send(
      200,
      listCreativeMedia(
        ctx,
        db
          .prepare(`SELECT ${jsonCols} FROM media WHERE workspace_id=? ORDER BY created DESC`)
          .all(workspaceId),
      ),
    );
  } else if (pathname === '/api/media' && method === 'POST') await upload(ctx);
  else if (/^\/api\/media\/[\w-]+(?:\/file)?$/.test(pathname)) {
    const id = pathname.split('/')[3];
    const row = db
      .prepare(`SELECT ${jsonCols} FROM media WHERE id=? AND workspace_id=?`)
      .get(id, workspaceId);
    if (!row) fail(404, '파일을 찾을 수 없습니다.');
    const file = join(ctx.dataDir, 'media', row.id);
    if (method === 'GET' && pathname.endsWith('/file')) {
      checkCreativeMedia(ctx, id);
      const type = safeMedia.has(row.mime) ? row.mime : 'application/octet-stream';
      const { size } = await stat(file);
      checkCreativeMedia(ctx, id);
      ctx.res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': size,
        'Content-Disposition':
          "attachment; filename*=UTF-8''" + encodeURIComponent(row.name).replace(/'/g, '%27'),
        'Content-Security-Policy': "sandbox; default-src 'none'",
      });
      await pipeline(createReadStream(file), ctx.res);
    } else if (method === 'PATCH' && !pathname.endsWith('/file')) {
      db.prepare('UPDATE media SET folder=?,tags=? WHERE id=?').run(
        stringField(body.folder ?? '', '폴더', 200, false),
        stringField(body.tags ?? '', '태그', 500, false),
        row.id,
      );
      send(200, { ok: true });
    } else if (method === 'DELETE' && !pathname.endsWith('/file')) {
      transaction(db, () => {
        const post = db
          .prepare(
            `SELECT 1 FROM posts p, json_each(p.targets) target,
          json_tree(target.value) attachment
          WHERE p.workspace_id=? AND p.status IN ('scheduled','publishing','pending_review','pending_approval','changes_requested','awaiting_time')
          AND attachment.key='mediaId' AND attachment.value=? LIMIT 1`,
          )
          .get(workspaceId, id);
        if (resourceMailInUse(db, workspaceId, id))
          fail(409, '자료 발송 규칙에서 이 PDF를 사용하고 있습니다. 규칙을 중지한 후 삭제하세요.');
        const usedInCard = db
          .prepare(
            "SELECT 1 FROM carousels c,json_each(c.slides) s WHERE c.workspace_id=? AND json_extract(s.value,'$.stock.mediaId')=? LIMIT 1",
          )
          .get(workspaceId, id);
        if (usedInCard)
          fail(409, '카드뉴스에서 이 스톡 사진을 사용하고 있습니다. 사진을 교체한 뒤 삭제하세요.');
        if (post || videoMediaInUse(db, workspaceId, id))
          fail(
            409,
            '이 파일을 사용하는 예약·승인 또는 영상 렌더 작업이 있습니다. 작업을 마치거나 예약을 취소한 후 삭제해 주세요.',
          );
        db.prepare('DELETE FROM media WHERE id=? AND workspace_id=?').run(id, workspaceId);
      });
      await rm(file, { force: true });
      send(200, { ok: true });
    } else return false;
  } else return false;
  return true;
}
