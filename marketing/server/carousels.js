import { randomUUID } from 'node:crypto';
import { digest, transaction } from './common.js';
import { carouselVideo } from './carousel-export.js';
import { deckStock } from './stock.js';
import { carouselAi, initCarouselAi } from './carousel-ai.js';
import { voiceSettings } from './personas.js';
import { brandFor } from './library.js';
import { deckProblems, footerLimit, placeInDeck } from '../public/required-phrases.js';
import { requireSource } from './media-sources.js';

const defaults = {
  format: 'portrait',
  background: '#f2f0e5',
  foreground: '#193a35',
  accent: '#d66644',
  font: 'sans',
  align: 'left',
  photoPosition: 'top',
  brand: '',
  logo: '',
  footer: '',
};

class InputError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function string(value, max, label, required = false) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    throw new InputError(`${label}을(를) ${required ? '1' : '0'}~${max}자로 입력하세요.`);
  }
  return value.trim();
}

function image(value = '') {
  if (value === '') return value;
  if (
    typeof value !== 'string' ||
    value.length > 2 * 1024 * 1024 ||
    !/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/u.test(value)
  ) {
    throw new InputError('PNG, JPEG, WebP 이미지를 사용하세요.');
  }
  return value;
}

function design(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new InputError('디자인 설정을 확인하세요.');
  const result = { ...defaults };
  for (const name of ['background', 'foreground', 'accent']) {
    if (input[name] === undefined) continue;
    if (typeof input[name] !== 'string' || !/^#[\da-f]{6}$/iu.test(input[name]))
      throw new InputError('색상 값을 확인하세요.');
    result[name] = input[name];
  }
  if (
    !['portrait', 'square', 'tall', 'story'].includes(input.format ?? result.format) ||
    !['sans', 'serif'].includes(input.font ?? result.font) ||
    !['left', 'center', 'right'].includes(input.align ?? result.align) ||
    !['top', 'bottom'].includes(input.photoPosition ?? result.photoPosition)
  )
    throw new InputError('지원하는 화면 비율·글꼴을 선택하세요.');
  return {
    ...result,
    format: input.format ?? result.format,
    font: input.font ?? result.font,
    align: input.align ?? result.align,
    photoPosition: input.photoPosition ?? result.photoPosition,
    brand: string(input.brand ?? '', 100, '브랜드 이름'),
    logo: image(input.logo),
    // A small line drawn on every card; brand phrases for "모든 장" go here.
    footer: string(input.footer ?? '', footerLimit, '아래쪽 줄'),
  };
}

function slides(input, ctx) {
  if (!Array.isArray(input) || !input.length || input.length > 20)
    throw new InputError('카드뉴스는 1~20장으로 구성하세요.');
  return input.map((item) => {
    if (!item || typeof item !== 'object') throw new InputError('장 내용을 확인하세요.');
    return {
      heading: string(item.heading ?? '', 160, '제목'),
      body: string(item.body ?? '', 640, '본문'),
      image: item.stock ? '' : image(item.image),
      ...(item.stock ? { stock: deckStock(ctx, item.stock.id) } : {}),
    };
  });
}

// New stock photos need the free-image source; photos already in the saved deck stay.
function checkNewStock(ctx, deck, saved = []) {
  const kept = saved.map((s) => s.stock?.id).filter(Boolean);
  if (deck.slides.some((s) => s.stock && !kept.includes(s.stock.id)))
    requireSource(ctx.db, ctx.workspaceId, 'stock');
}

function parseDeck(input, ctx, savedPhraseLanguage) {
  const phraseLanguage = input.phraseLanguage ?? savedPhraseLanguage;
  const result = {
    title: string(input.title, 120, '카드뉴스 이름', true),
    design: design(input.design),
    slides: slides(input.slides, ctx),
  };
  // Older create request IDs hash just title, design and slides.
  if (phraseLanguage != null) result.phraseLanguage = string(phraseLanguage, 5000, '문구 언어');
  if (Buffer.byteLength(JSON.stringify(result)) > 5 * 1024 * 1024)
    throw new InputError('이미지를 줄여 카드뉴스 크기를 5MB 이하로 맞춰 주세요.', 413);
  return result;
}

// A blank line separates cards. Large paragraphs flow onto following cards without dropping text.
export function textToSlides(source) {
  const result = [];
  const paragraphs = string(source, 12000, '원문', true).split(/\r?\n\s*\r?\n/u);
  for (const paragraph of paragraphs) {
    const [first, ...rest] = paragraph.trim().split(/\r?\n/u);
    const singleLine = !rest.length;
    const sentence = singleLine ? first.match(/^.*?[.!?。！？](?=\s|$)/u)?.[0] : first;
    const heading = [...(sentence || first)].slice(0, 78).join('');
    const content = (
      singleLine ? first.slice(heading.length) : first.slice(heading.length) + '\n' + rest.join('\n')
    ).trim();
    result.push({ heading, body: '', image: '' });
    let remaining = content;
    while (remaining) {
      let chunk = [...remaining].slice(0, 270).join('');
      if (chunk.length < remaining.length) {
        const split = Math.max(chunk.lastIndexOf(' '), chunk.lastIndexOf('\n'));
        if (split > chunk.length / 2) chunk = chunk.slice(0, split);
      }
      result.at(-1).body = chunk;
      remaining = remaining.slice(chunk.length).trimStart();
      if (remaining) result.push({ heading: '', body: '', image: '' });
    }
  }
  return slides(result);
}

export function initCarousels(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS carousels (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    title TEXT NOT NULL, design TEXT NOT NULL, slides TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, phrase_language TEXT
  );
  CREATE TABLE IF NOT EXISTS carousel_creates (
    workspace_id TEXT NOT NULL REFERENCES workspaces(id), request_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
    deck_id TEXT NOT NULL, PRIMARY KEY(workspace_id,request_id)
  );
  CREATE INDEX IF NOT EXISTS carousels_workspace ON carousels(workspace_id, updated_at DESC);`);
  if (!db.prepare('PRAGMA table_info(carousels)').all().some((column) => column.name === 'phrase_language'))
    db.exec('ALTER TABLE carousels ADD COLUMN phrase_language TEXT');
  initCarouselAi(db);
}

function read(row) {
  return {
    id: row.id,
    title: row.title,
    design: JSON.parse(row.design),
    slides: JSON.parse(row.slides),
    ...(row.phrase_language != null && { phraseLanguage: row.phrase_language }),
    revision: row.revision,
    updatedAt: row.updated_at,
  };
}

async function generateDraft(body, generate) {
  const source = string(body.source, 12000, '원문', true);
  if (body.mode === 'text') {
    return {
      title: [...source.split('\n')[0]].slice(0, 48).join(''),
      design: defaults,
      slides: textToSlides(source),
    };
  }
  if (body.mode !== 'ai') throw new InputError('원문 나누기 또는 AI 구성을 선택하세요.');
  if (!generate)
    throw new InputError('AI 연결 설정이 필요합니다. 원문 나누기는 바로 사용할 수 있습니다.', 503);
  const prompt = [
    '입력 자료로 카드뉴스를 기획하세요. 별도 요청이 없으면 한국어를 쓰세요.',
    'JSON 객체 하나만 출력하세요. 스키마는 {"title":"전체 제목","slides":[{"heading":"장 제목","body":"장 본문"}]}입니다.',
    '제목 60자 이하, 본문 180자 이하의 장 2~10개로 구성하세요. 원문에 없는 사실을 지어내지 마세요.',
    JSON.stringify({ source }),
  ].join('\n');
  const content = await generate(prompt);
  try {
    const parsed = JSON.parse(
      content.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/giu, ''),
    );
    return parseDeck({ title: parsed.title, slides: parsed.slides, design: defaults });
  } catch {
    throw new InputError('AI 응답을 카드뉴스로 읽을 수 없습니다. 다시 시도해 주세요.', 502);
  }
}

export async function handleCarousels(ctx) {
  const { db, pathname, method, workspaceId, body = {}, send, generate } = ctx;
  const match = /^\/api\/carousels(?:\/([^/]+))?\/?$/u.exec(pathname);
  if (!match) return false;
  const id = match[1];
  try {
    if (['ai-tools', 'slide-image', 'extract-template'].includes(id)) {
      if (method !== (id === 'ai-tools' ? 'GET' : 'POST'))
        throw new InputError('허용하지 않는 요청입니다.', 405);
      if (id === 'slide-image') requireSource(db, workspaceId, 'ai');
      send(id === 'ai-tools' ? 200 : 201, await carouselAi(ctx, id));
    } else if (id === 'export-video' || id === 'export-copy') {
      if (method !== 'POST') throw new InputError('허용하지 않는 요청입니다.', 405);
      if (id === 'export-video') send(201, await carouselVideo(ctx));
      else {
        const channel = { douyin: '抖音', xiaohongshu: '小红书' }[body.channel];
        if (!['douyin', 'xiaohongshu'].includes(body.channel))
          throw new InputError('중국 채널을 선택하세요.');
        if (!generate) throw new InputError('AI 연결 설정이 필요합니다.', 503);
        const cards = slides(body.slides, ctx).map(({ heading, body }) => ({ heading, body }));
        const generated = await generate(
          '다음 카드뉴스로 ' +
            channel +
            '에 올릴 자연스러운 중국어 간체 원고를 쓰세요. 제목은 20자 이내, 본문과 해시태그는 합쳐서 1000자 이내로 쓰세요. 자료에 없는 사실은 추가하지 마세요. JSON 객체 {"title":"...", "caption":"...", "tags":"#... #..."}만 출력하세요.\n' +
            JSON.stringify(cards),
        );
        let result;
        try {
          result = JSON.parse(generated.trim().replace(/^```(?:json)?\s*|\s*```$/giu, ''));
        } catch {}
        if (
          !result ||
          !['title', 'caption', 'tags'].every(
            (key) => typeof result[key] === 'string' && result[key].length <= 3000,
          ) ||
          !result.title.trim()
        )
          throw new InputError('채널 원고를 읽지 못했습니다. 다시 시도해 주세요.', 502);
        send(200, { title: result.title, caption: result.caption, tags: result.tags });
      }
    } else if (id === 'generate') {
      if (method !== 'POST') throw new InputError('허용하지 않는 요청입니다.', 405);
      // Brand required phrases are placed here so the editor, API and MCP drafts all get them.
      const draft = await generateDraft(body, generate);
      const { phrases } = voiceSettings(db, workspaceId);
      const { language } = brandFor(db, workspaceId);
      const placed = placeInDeck(draft, phrases, language);
      const unplacedPhrases = deckProblems(placed, phrases, language);
      send(200, { ...placed, phraseLanguage: language, ...(unplacedPhrases.length && { unplacedPhrases }) });
    } else if (!id && method === 'GET') {
      send(
        200,
        db
          .prepare(
            `SELECT id, title, json_array_length(slides) AS slideCount, updated_at AS updatedAt
        FROM carousels WHERE workspace_id = ? ORDER BY updated_at DESC, id`,
          )
          .all(workspaceId),
      );
    } else if (!id && method === 'POST') {
      const deck = parseDeck(body, ctx);
      const requestId =
        body.requestId === undefined ? null : string(body.requestId, 100, '요청 ID', true);
      const saved = transaction(db, () => {
        const fingerprint = requestId ? digest(JSON.stringify(deck)) : null;
        const existing =
          requestId &&
          db
            .prepare(
              'SELECT fingerprint,deck_id FROM carousel_creates WHERE workspace_id=? AND request_id=?',
            )
            .get(workspaceId, requestId);
        if (existing) {
          if (existing.fingerprint !== fingerprint)
            throw new InputError('다른 내용에 사용한 요청 ID입니다.', 409);
          const row = db
            .prepare('SELECT * FROM carousels WHERE workspace_id=? AND id=?')
            .get(workspaceId, existing.deck_id);
          if (!row) throw new InputError('이미 삭제한 카드뉴스입니다.', 410);
          return read(row);
        }
        // Checked after a replay, so a retried create returns the saved deck.
        checkNewStock(ctx, deck);
        const newId = randomUUID(),
          updatedAt = new Date().toISOString();
        db.prepare(
          'INSERT INTO carousels (id,workspace_id,title,design,slides,updated_at,phrase_language) VALUES(?,?,?,?,?,?,?)',
        ).run(
          newId,
          workspaceId,
          deck.title,
          JSON.stringify(deck.design),
          JSON.stringify(deck.slides),
          updatedAt,
          deck.phraseLanguage ?? null,
        );
        if (requestId)
          db.prepare('INSERT INTO carousel_creates VALUES(?,?,?,?)').run(
            workspaceId,
            requestId,
            fingerprint,
            newId,
          );
        return { ...deck, id: newId, revision: 1, updatedAt };
      });
      send(201, saved);
    } else if (id && ['GET', 'PUT', 'DELETE'].includes(method)) {
      const row = db
        .prepare('SELECT * FROM carousels WHERE workspace_id = ? AND id = ?')
        .get(workspaceId, id);
      if (!row) throw new InputError('카드뉴스를 찾을 수 없습니다.', 404);
      if (method === 'GET') send(200, read(row));
      else {
        if (body.revision !== row.revision)
          throw new InputError(
            '다른 창에서 수정했습니다. 목록에서 다시 열어 최신 버전을 확인하세요.',
            409,
          );
        if (method === 'DELETE') {
          const deleted = db
            .prepare('DELETE FROM carousels WHERE workspace_id = ? AND id = ? AND revision = ?')
            .run(workspaceId, id, body.revision);
          if (!deleted.changes)
            throw new InputError('다른 창에서 수정했습니다. 최신 버전을 다시 열어 주세요.', 409);
          send(200, { deleted: id });
        } else {
          const deck = parseDeck(body, ctx, row.phrase_language);
          checkNewStock(ctx, deck, JSON.parse(row.slides));
          const updatedAt = new Date().toISOString();
          const updated = db
            .prepare(
              `UPDATE carousels SET title=?, design=?, slides=?, phrase_language=?, revision=revision+1, updated_at=?
            WHERE workspace_id=? AND id=? AND revision=?`,
            )
            .run(
              deck.title,
              JSON.stringify(deck.design),
              JSON.stringify(deck.slides),
              deck.phraseLanguage ?? null,
              updatedAt,
              workspaceId,
              id,
              body.revision,
            );
          if (!updated.changes)
            throw new InputError('다른 창에서 수정했습니다. 최신 버전을 다시 열어 주세요.', 409);
          send(200, { ...deck, id, revision: row.revision + 1, updatedAt });
        }
      }
    } else throw new InputError('허용하지 않는 요청입니다.', 405);
  } catch (err) {
    if (!(err instanceof InputError)) throw err;
    send(err.status, { error: err.message });
  }
  return true;
}
