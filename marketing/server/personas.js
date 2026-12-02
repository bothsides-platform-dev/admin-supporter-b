import { randomUUID } from 'node:crypto';
import { fail, stringField, transaction } from './common.js';
import { findExpressions } from '../public/expressions.js';
import { officialFor, sameName } from '../public/brand-rules.js';
import { phrasePlaces, placeInText } from '../public/required-phrases.js';

const fields = ['name', 'voice', 'hook', 'structure', 'cta'];
const normalize = (s) => s.trim().normalize('NFC').toLocaleLowerCase();
const optional = (s, label, max) => stringField(s ?? '', label, max, false);
export function initPersonas(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS personas(
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    account_id TEXT REFERENCES social_accounts(id) ON DELETE CASCADE, slot INTEGER NOT NULL CHECK(slot IN (1,2)),
    name TEXT NOT NULL,voice TEXT NOT NULL,hook TEXT NOT NULL,structure TEXT NOT NULL,cta TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1
  );
  CREATE UNIQUE INDEX IF NOT EXISTS personas_by_account ON personas(workspace_id,COALESCE(account_id,''),slot);
  CREATE TABLE IF NOT EXISTS voice_settings(
    workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    locales TEXT NOT NULL,terms TEXT NOT NULL,version INTEGER NOT NULL
  );`);
  // Proper nouns, confusable names and company facts, saved with the same version as the terms.
  if (!db.prepare('PRAGMA table_info(voice_settings)').all().some((c) => c.name === 'rules'))
    db.exec("ALTER TABLE voice_settings ADD COLUMN rules TEXT NOT NULL DEFAULT '{}'");
}
const emptyRules = () => ({
  nouns: [],
  confusables: [],
  company: { homepage: '', intro: '' },
  phrases: [],
  sources: { stock: true, ai: true },
});
const getPersona = (db, ws, id) =>
  db
    .prepare(
      'SELECT id,account_id AS accountId,slot,name,voice,hook,structure,cta,version FROM personas WHERE workspace_id=? AND id=?',
    )
    .get(ws, id);
function profile(db, ws, id) {
  if (id == null || id === '') return null;
  stringField(id, '소셜 계정', 128);
  const account = db
    .prepare('SELECT id,channel,name FROM social_accounts WHERE id=? AND workspace_id=?')
    .get(id, ws);
  if (!account) fail(404, '선택한 소셜 계정을 찾을 수 없습니다.');
  return account;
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
export function voiceSettings(db, ws) {
  const row = db.prepare('SELECT * FROM voice_settings WHERE workspace_id=?').get(ws);
  return row
    ? {
        locales: JSON.parse(row.locales),
        terms: JSON.parse(row.terms),
        ...emptyRules(),
        ...JSON.parse(row.rules ?? '{}'),
        version: row.version,
      }
    : { locales: [], terms: [], ...emptyRules(), version: 0 };
}
export function writingPreferences(ctx, language, settings = voiceSettings(ctx.db, ctx.workspaceId)) {
  const id = ctx.body?.personaId;
  const persona = id ? getPersona(ctx.db, ctx.workspaceId, stringField(id, '페르소나', 128)) : null;
  if (id && !persona) fail(404, '선택한 페르소나를 찾을 수 없습니다.');
  const locale = settings.locales.find((item) => normalize(item.language) === normalize(language || ''));
  const { homepage, intro } = settings.company;
  return {
    forbiddenExpressions: settings.terms,
    ...(persona ? { persona: Object.fromEntries(fields.map((k) => [k, persona[k]])) } : {}),
    ...(locale ? { localization: locale } : {}),
    ...(settings.nouns.length && {
      properNouns: settings.nouns.map((n) => ({
        official: officialFor(n, language),
        wrongSpellings: n.wrong,
        ...(n.note && { note: n.note }),
      })),
    }),
    ...(settings.confusables.length && { confusableNames: settings.confusables }),
    ...((homepage || intro) && { companyFacts: { homepage, intro } }),
  };
}

export async function generatePostDraft(ctx, language, buildPrompt) {
  // Read the brand, selected persona and rules together before waiting for the provider.
  const rules = transaction(ctx.db, () => {
    const settings = voiceSettings(ctx.db, ctx.workspaceId);
    return {
      brand: { ...brandFor(ctx.db, ctx.workspaceId), language },
      preferences: writingPreferences(ctx, language, settings),
      nouns: settings.nouns,
      phrases: settings.phrases,
    };
  });
  const generated = await ctx.generate(buildPrompt(rules.preferences), rules);
  const content = placeInText(generated, rules.phrases, language);
  return {
    content,
    ...checkExpressions(rules.preferences.forbiddenExpressions, [{ label: '원고', text: content }]),
  };
}

function brandRules(body, old) {
  const list = (value, label, max) => {
    if (!Array.isArray(value) || value.length > max) fail(400, label + ' 개수를 확인하세요. 최대 ' + max + '개입니다.');
    return value;
  };
  const nouns = (body.nouns === undefined ? old.nouns : list(body.nouns, '고유명사', 100)).map((n) => ({
    official: stringField(n?.official, '정식 표기', 100),
    wrong: [...new Set(list(n?.wrong ?? [], '틀리기 쉬운 표기', 20).map((w) => stringField(w, '틀리기 쉬운 표기', 100)))],
    note: optional(n?.note, '고유명사 설명', 200),
    languages: list(n?.languages ?? [], '언어별 표기', 20).map((l) => ({
      language: stringField(l?.language, '언어', 80),
      official: stringField(l?.official, '언어별 표기', 100),
    })),
  }));
  const confusables = (
    body.confusables === undefined ? old.confusables : list(body.confusables, '헷갈리기 쉬운 이름 묶음', 50)
  ).map((group) => {
    const names = list(group?.names ?? [], '헷갈리기 쉬운 이름', 10).map((x) => ({
      name: stringField(x?.name, '헷갈리기 쉬운 이름', 100),
      note: optional(x?.note, '이름 설명', 200),
    }));
    if (names.length < 2) fail(400, '헷갈리기 쉬운 이름은 묶음마다 두 개 이상 적어 주세요.');
    return { names };
  });
  const phrases = (body.phrases === undefined ? old.phrases : list(body.phrases, '필수 문구', 10)).map((p) => {
    if (!Object.hasOwn(phrasePlaces, p?.at)) fail(400, '필수 문구를 넣을 자리를 선택하세요.');
    return {
      text: stringField(p.text, '필수 문구', 100),
      at: p.at,
      languages: list(p.languages ?? [], '언어별 문구', 20).map((l) => ({
        language: stringField(l?.language, '언어', 80),
        text: stringField(l?.text, '언어별 문구', 100),
      })),
    };
  });
  // Media sources: free stock photos and AI images. Off sources are hidden and blocked for new use.
  const sources = body.sources === undefined ? old.sources : body.sources;
  if (!sources || typeof sources.stock !== 'boolean' || typeof sources.ai !== 'boolean')
    fail(400, '소재 출처 설정을 확인하세요.');
  const company = body.company === undefined ? old.company : body.company;
  if (!company || typeof company !== 'object') fail(400, '회사 사실을 확인하세요.');
  const homepage = optional(company.homepage, '공식 홈페이지 주소', 300);
  if (homepage && !/^https?:\/\/[^\s]+$/u.test(homepage)) fail(400, '공식 홈페이지 주소는 http 또는 https로 시작해야 합니다.');
  const officials = nouns.flatMap((n) => [n.official, ...n.languages.map((l) => l.official)]);
  const seen = [];
  for (const n of nouns)
    for (const wrong of n.wrong) {
      // Corrections are exact, so 'posteady' may be listed as a wrong spelling of 'Posteady'.
      if (officials.includes(wrong)) fail(400, '정식 표기를 틀리기 쉬운 표기로 넣을 수 없습니다: ' + wrong);
      if (seen.includes(wrong)) fail(400, '같은 틀리기 쉬운 표기를 두 번 넣을 수 없습니다: ' + wrong);
      // Posteady keeps confusable names apart, so none of them may be replaced as a wrong spelling.
      if (confusables.some((g) => g.names.some((x) => sameName(x.name, wrong))))
        fail(400, '헷갈리기 쉬운 이름에 적은 이름은 틀리기 쉬운 표기로 넣을 수 없습니다: ' + wrong);
      seen.push(wrong);
    }
  return { nouns, confusables, company: { homepage, intro: optional(company.intro, '회사 소개', 2000) }, phrases, sources: { stock: sources.stock, ai: sources.ai } };
}
function values(input) {
  return {
    name: stringField(input.name, '이름', 120),
    voice: optional(input.voice, '말투', 1500),
    hook: optional(input.hook, '첫 문장', 1500),
    structure: optional(input.structure, '전개', 1500),
    cta: optional(input.cta, '행동 유도', 1500),
  };
}
function assertContent(v) {
  if (![v.voice, v.hook, v.structure, v.cta].some(Boolean))
    fail(400, '말투, 첫 문장, 전개, 행동 유도 중 하나 이상 입력하세요.');
}
function updateSettings(ctx) {
  const { db, body, workspaceId } = ctx;
  if (
    !Array.isArray(body.terms) ||
    body.terms.length > 150 ||
    !Array.isArray(body.locales) ||
    body.locales.length > 60
  )
    fail(400, '금칙어는 150개, 언어는 60개까지 등록할 수 있습니다.');
  const terms = [...new Set(body.terms.map((v) => stringField(v, '금칙어', 150)))];
  const locales = body.locales.map((item) => {
    if (!item || typeof item !== 'object') fail(400, '언어별 규칙을 확인하세요.');
    return {
      language: stringField(item.language, '언어', 80),
      voice: optional(item.voice, '말투', 1500),
      cta: optional(item.cta, '마무리 CTA', 1500),
    };
  });
  if (new Set(locales.map((row) => normalize(row.language))).size !== locales.length)
    fail(400, '같은 언어의 규칙을 두 번 등록할 수 없습니다.');
  return transaction(db, () => {
    const old = voiceSettings(db, workspaceId);
    if (old.version !== body.version) fail(409, '규칙이 변경되었습니다. 최신 내용을 다시 열어 주세요.');
    const rules = brandRules(body, old);
    db.prepare(
      `INSERT INTO voice_settings(workspace_id,locales,terms,version,rules) VALUES(?,?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET
      locales=excluded.locales,terms=excluded.terms,version=excluded.version,rules=excluded.rules`,
    ).run(workspaceId, JSON.stringify(locales), JSON.stringify(terms), old.version + 1, JSON.stringify(rules));
    return { locales, terms, ...rules, version: old.version + 1 };
  });
}
export function checkExpressions(terms, sections) {
  if (!Array.isArray(sections) || !sections.length || sections.length > 100)
    fail(400, '검사할 구간을 1~100개 입력하세요.');
  let length = 0;
  const checked = sections.map((item) => {
    const label = optional(item?.label, '구간', 120),
      text = item?.text;
    if (typeof text !== 'string' || (length += text.length) > 100000)
      fail(400, '검사 원문은 총 100,000자까지 지원합니다.');
    return { label, text };
  });
  return findExpressions(terms, checked);
}
async function analyze(ctx) {
  const { body, db, workspaceId } = ctx;
  const account = profile(db, workspaceId, body.accountId);
  let source;
  if (body.sourceType === 'posts') {
    if (!account) fail(400, '게시물을 분석할 계정을 선택하세요.');
    source = db
      .prepare(
        "SELECT title AS text FROM analytics_posts WHERE account_id=? AND trim(title)<>'' ORDER BY published DESC LIMIT 20",
      )
      .all(account.id)
      .map((p) => p.text);
    if (!source.length)
      fail(422, '분석할 게시물이 없습니다. 성과 분석에서 내 게시물을 먼저 수집하세요.');
  } else if (body.sourceType === 'brand') {
    source = [stringField(body.source, '브랜드 설명 또는 글 샘플', 20000)];
  } else fail(400, '분석할 자료를 선택하세요.');
  const lang = stringField(body.language || '한국어', '언어', 80);
  const raw = await ctx.generate(
    '자료에 나타나는 글쓰기 패턴으로 페르소나를 분석하세요. 자료에 없는 패턴은 빈 문자열로 남기세요. ' +
      'JSON 객체 하나만 반환하고 name은 60자, 나머지 항목은 500자 이내로 작성하세요. 키는 name(이름), voice(말투), hook(첫 문장 패턴과 예), structure(전개 패턴), cta(행동 유도 패턴)입니다.\n' +
      JSON.stringify({ outputLanguage: lang, channel: account?.channel, source }),
  );
  try {
    const data = JSON.parse(raw.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/giu, ''));
    const result = values(data);
    assertContent(result);
    return { ...result, accountId: account?.id || null, sampleCount: source.length };
  } catch {
    fail(502, 'AI 결과를 페르소나로 읽지 못했습니다. 다시 분석해 주세요.');
  }
}

function remixMetrics(m) {
  const seen = Object.entries(m).filter(
    ([k, v]) =>
      ['likes', 'comments', 'shares', 'reposts', 'quotes', 'reactions'].includes(k) &&
      Number.isFinite(v),
  );
  const reactions = seen.length ? seen.reduce((n, [, v]) => n + v, 0) : null;
  const views = m.views ?? m.impressions ?? null;
  return {
    views,
    likes: m.likes ?? m.reactions ?? null,
    reactions,
    shares: m.shares ?? m.reposts ?? null,
    engagement: views > 0 && reactions !== null ? (100 * reactions) / views : null,
  };
}
const remixRow = (row) => ({
  accountId: row.account_id,
  accountName: row.accountName,
  id: row.external_id,
  channel: row.channel,
  text: row.title,
  published: row.published,
  ...remixMetrics(JSON.parse(row.metrics)),
});
const remixSelect = `SELECT p.*,a.channel,a.name AS accountName FROM analytics_posts p JOIN social_accounts a ON a.id=p.account_id
    WHERE a.workspace_id=? AND a.channel IN ('threads','linkedin','instagram','x') AND trim(p.title)<>''`;
function bestContent(ctx) {
  const sort = ctx.url.searchParams.get('sort') || 'likes',
    acct = ctx.url.searchParams.get('account') || '';
  if (!['published', 'views', 'likes', 'reactions', 'shares', 'engagement'].includes(sort))
    fail(400, '정렬할 지표를 확인하세요.');
  if (acct) profile(ctx.db, ctx.workspaceId, acct);
  return ctx.db
    .prepare(remixSelect + " AND (?='' OR a.id=?)")
    .all(ctx.workspaceId, acct, acct)
    .map(remixRow)
    .sort(
      (a, b) =>
        (b[sort] ?? -1) - (a[sort] ?? -1) || b.published - a.published || a.id.localeCompare(b.id),
    )
    .slice(0, 100);
}
async function remix(ctx) {
  const { body, db, workspaceId } = ctx;
  if (!Array.isArray(body.posts) || body.posts.length < 1 || body.posts.length > 5)
    fail(400, '리믹스할 게시물을 1~5개 선택하세요.');
  const keys = new Set(),
    query = db.prepare(remixSelect + ' AND a.id=? AND p.external_id=?');
  const chosen = body.posts.map((item) => {
    if (!item || typeof item.accountId !== 'string' || typeof item.id !== 'string')
      fail(400, '게시물 정보를 확인하세요.');
    const row = query.get(workspaceId, item.accountId, item.id);
    if (!row) fail(404, '리믹스할 게시물을 찾을 수 없습니다.');
    const key = JSON.stringify([item.accountId, item.id]);
    if (keys.has(key)) fail(400, '같은 게시물이 두 번 선택되었습니다.');
    keys.add(key);
    return remixRow(row);
  });
  const language = stringField(body.language || '한국어', '언어', 80),
    topic = optional(body.topic, '새 주제', 2000),
    channel = optional(body.channel || '일반', '채널', 80);
  return generatePostDraft(
    ctx,
    language,
    (preferences) =>
      '선택한 내 게시물에서 효과적인 첫 문장과 전개를 찾아, 이 패턴을 결합한 새로운 게시물 원고 하나를 작성하세요. ' +
      '새 주제가 있으면 그 주제로 쓰고 채널, 언어, 페르소나·표기 설정을 적용하세요. 수치·경험을 지어내지 말고 완성된 본문만 반환하세요.\n' +
      JSON.stringify({ topic, outputLanguage: language, channel, preferences, sources: chosen }),
  );
}

export async function handlePersonas(ctx) {
  const match = /^\/api\/personas(?:\/([^/]+))?$/.exec(ctx.pathname);
  if (!match) return false;
  const { db, workspaceId, send, method, body } = ctx,
    id = match[1];
  if (id === 'settings' && method === 'PUT') send(200, updateSettings(ctx));
  else if (id === 'check' && method === 'POST')
    send(
      200,
      checkExpressions(
        voiceSettings(db, workspaceId).terms,
        body.sections || [{ label: '원고', text: body.text }],
      ),
    );
  else if (id === 'analyze' && method === 'POST') send(200, await analyze(ctx));
  else if (id === 'best' && method === 'GET') send(200, bestContent(ctx));
  else if (id === 'import' && method === 'GET') {
    // Fills the form with another workspace's rules; nothing changes until the person saves.
    // Per-language tone and CTA belong to localization in Posteady, so they are not copied.
    if (!ctx.user || ctx.keyId) fail(403, '구성원으로 로그인하세요.');
    const from = stringField(ctx.url.searchParams.get('workspace') ?? '', '워크스페이스', 128);
    const member = db
      .prepare('SELECT role FROM members WHERE workspace_id=? AND user_id=?')
      .get(from, ctx.user?.id);
    if (!member || member.role === 'client') fail(404, '가져올 워크스페이스를 찾을 수 없습니다.');
    const { version: _version, locales: _locales, ...rules } = voiceSettings(db, from);
    send(200, rules);
  }
  else if (id === 'remix' && method === 'POST') send(200, await remix(ctx));
  else if (!id && method === 'GET') {
    const personas = db
      .prepare(
        'SELECT id,account_id AS accountId,slot,name,voice,hook,structure,cta,version FROM personas WHERE workspace_id=? ORDER BY account_id,slot',
      )
      .all(workspaceId);
    const accounts = db
      .prepare('SELECT id,name,channel FROM social_accounts WHERE workspace_id=? ORDER BY name')
      .all(workspaceId);
    send(200, { personas, accounts, settings: voiceSettings(db, workspaceId) });
  } else if (!id && method === 'POST') {
    const v = values(body);
    assertContent(v);
    const created = transaction(db, () => {
      const acc = profile(db, workspaceId, body.accountId),
        accountId = acc?.id || null;
      const used = db
        .prepare('SELECT slot FROM personas WHERE workspace_id=? AND account_id IS ?')
        .all(workspaceId, accountId);
      const slot = [1, 2].find((n) => !used.some((row) => row.slot === n));
      if (!slot) fail(409, '이 계정의 페르소나 두 자리를 모두 사용 중입니다.');
      const key = randomUUID();
      db.prepare(
        'INSERT INTO personas(id,workspace_id,account_id,slot,name,voice,hook,structure,cta) VALUES(?,?,?,?,?,?,?,?,?)',
      ).run(key, workspaceId, accountId, slot, ...fields.map((k) => v[k]));
      return getPersona(db, workspaceId, key);
    });
    send(201, created);
  } else if (id) {
    const p = getPersona(db, workspaceId, id);
    if (!p) fail(404, '페르소나를 찾을 수 없습니다.');
    if (method === 'GET') send(200, p);
    else if (method === 'PUT' || method === 'DELETE') {
      if (body.version !== p.version) fail(409, '페르소나가 변경되었습니다. 다시 열어 주세요.');
      let changed;
      if (method === 'DELETE')
        changed = db
          .prepare('DELETE FROM personas WHERE id=? AND workspace_id=? AND version=?')
          .run(id, workspaceId, p.version);
      else {
        const v = values(body);
        assertContent(v);
        changed = db
          .prepare(
            'UPDATE personas SET name=?,voice=?,hook=?,structure=?,cta=?,version=version+1 WHERE id=? AND workspace_id=? AND version=?',
          )
          .run(...fields.map((k) => v[k]), id, workspaceId, p.version);
      }
      if (!changed.changes) fail(409, '페르소나가 변경되었습니다. 다시 열어 주세요.');
      send(200, method === 'DELETE' ? { ok: true } : getPersona(db, workspaceId, id));
    } else fail(405, '허용하지 않는 요청입니다.');
  } else fail(405, '허용하지 않는 요청입니다.');
  return true;
}
