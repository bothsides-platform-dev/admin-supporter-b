import { randomUUID } from 'node:crypto';
import { fail, transaction } from './common.js';

export function initEditions(db) {
  db.exec(
    `CREATE TABLE IF NOT EXISTS creative_editions(workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,kind TEXT NOT NULL,asset TEXT NOT NULL,family TEXT NOT NULL,language TEXT NOT NULL,PRIMARY KEY(workspace_id,kind,asset),UNIQUE(workspace_id,kind,family,language));`,
  );
}
function language(value) {
  if (typeof value !== 'string' || value.length > 35) fail(400, '언어 코드를 확인하세요.');
  try {
    return Intl.getCanonicalLocales(value)[0] || fail(400, '언어를 선택하세요.');
  } catch {
    fail(400, '언어 코드를 확인하세요.');
  }
}
export function tagClip(ctx, id, locale) {
  if (locale && locale !== 'und')
    ctx.db
      .prepare('INSERT INTO creative_editions VALUES(?,?,?,?,?)')
      .run(ctx.workspaceId, 'clip', id, id, language(locale));
}
export function editionLanguage(ctx, kind, id) {
  return (
    ctx.db
      .prepare('SELECT language FROM creative_editions WHERE workspace_id=? AND kind=? AND asset=?')
      .get(ctx.workspaceId, kind, id)?.language ?? 'und'
  );
}
export function editionRoute(ctx) {
  const m = /^\/api\/creative-editions\/(carousel|scenes)\/([\w-]+)$/.exec(ctx.pathname);
  if (!m) return false;
  if (!ctx.user || ctx.keyId) fail(403, '구성원으로 로그인하세요.');
  const { db, workspaceId: w } = ctx,
    [, kind, asset] = m,
    table = kind === 'carousel' ? 'carousels' : 'video_projects';
  const source = db.prepare('SELECT * FROM ' + table + ' WHERE workspace_id=? AND id=?').get(w, asset);
  if (!source) fail(404, '편집본을 찾을 수 없습니다.');
  const lookup = () =>
    db
      .prepare('SELECT * FROM creative_editions WHERE workspace_id=? AND kind=? AND asset=?')
      .get(w, kind, asset);
  const family = lookup()?.family ?? asset;
  if (ctx.method === 'GET') {
    const list = db
      .prepare(
        'SELECT e.asset AS id,e.language FROM creative_editions e JOIN ' +
          table +
          ' p ON p.id=e.asset AND p.workspace_id=e.workspace_id WHERE e.workspace_id=? AND e.kind=? AND e.family=? ORDER BY e.rowid',
      )
      .all(w, kind, family);
    ctx.send(200, { editions: list.length ? list : [{ id: asset, language: 'und' }] });
  } else if (ctx.method === 'POST') {
    if (ctx.role === 'client') fail(403, '언어판 편집에는 멤버 권한이 필요합니다.');
    const locale = language(ctx.body.language);
    ctx.send(
      200,
      transaction(db, () => {
        if (!lookup())
          db.prepare('INSERT INTO creative_editions VALUES(?,?,?,?,?)').run(
            w,
            kind,
            asset,
            family,
            'und',
          );
        const prior = db
          .prepare(
            'SELECT e.asset FROM creative_editions e JOIN ' +
              table +
              ' p ON p.id=e.asset AND p.workspace_id=e.workspace_id WHERE e.workspace_id=? AND e.kind=? AND e.family=? AND e.language=?',
          )
          .get(w, kind, family, locale);
        if (prior) return { id: prior.asset, language: locale };
        if (ctx.body.revision !== (source.revision ?? source.version))
          fail(409, '최신 편집본을 열어 언어판을 추가하세요.');
        const id = randomUUID(),
          now = new Date().toISOString();
        if (kind === 'carousel')
          db.prepare(
            'INSERT INTO carousels(id,workspace_id,title,design,slides,revision,updated_at) VALUES(?,?,?,?,?,1,?)',
          ).run(id, w, source.title, source.design, source.slides, now);
        else {
          db.prepare(
            'INSERT INTO video_projects(id,workspace_id,request_id,title,voice,scenes,version,updated) VALUES(?,?,?,?,?,?,1,?)',
          ).run(id, w, randomUUID(), source.title, source.voice, source.scenes, now);
          db.prepare(
            `INSERT INTO video_project_phrase_requirements(project_id,requirements)
             SELECT ?,requirements FROM video_project_phrase_requirements WHERE project_id=?`,
          ).run(id, source.id);
        }
        db.prepare(
          'DELETE FROM creative_editions WHERE workspace_id=? AND kind=? AND family=? AND language=?',
        ).run(w, kind, family, locale);
        db.prepare('INSERT INTO creative_editions VALUES(?,?,?,?,?)').run(w, kind, id, family, locale);
        return { id, language: locale };
      }),
    );
  } else fail(405, '지원하지 않는 요청입니다.');
  return true;
}
