import { fail } from './common.js';
import { voiceSettings } from './personas.js';

// Posteady's brand rules can turn off free stock photos and AI images for card news and scene
// videos. Media already placed stays; adding new media from an off source is refused.
export const sourceNames = { stock: '무료 이미지', ai: 'AI 생성' };
const table = (db, name) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

export const sourcesOn = (db, ws) =>
  table(db, 'voice_settings') ? voiceSettings(db, ws).sources : { stock: true, ai: true };

export function mediaSource(db, ws, id) {
  if (!id) return null;
  if (table(db, 'stock_assets') && db.prepare('SELECT 1 FROM stock_assets WHERE workspace_id=? AND media_id=?').get(ws, id))
    return 'stock';
  if (
    table(db, 'carousel_ai_requests') &&
    db
      .prepare(
        "SELECT 1 FROM carousel_ai_requests WHERE workspace_id=? AND json_extract(result,'$.id')=? AND json_extract(result,'$.mime') IS NOT NULL",
      )
      .get(ws, id)
  )
    return 'ai';
  return null;
}

export function requireSource(db, ws, source) {
  if (!sourcesOn(db, ws)[source])
    fail(403, '브랜드 규칙에서 끈 출처예요. ' + sourceNames[source] + ' 출처를 켜야 사용할 수 있습니다.');
}

// Checks media that is new compared with the saved version.
export function checkNewMedia(db, ws, ids, kept = []) {
  const on = sourcesOn(db, ws);
  for (const id of new Set(ids))
    if (id && !kept.includes(id)) {
      const source = mediaSource(db, ws, id);
      if (source && !on[source]) requireSource(db, ws, source);
    }
}

// Media ids from sources that are off, for hiding them in pickers.
export function blockedMedia(db, ws) {
  const on = sourcesOn(db, ws),
    ids = [];
  if (!on.stock && table(db, 'stock_assets'))
    ids.push(
      ...db
        .prepare('SELECT media_id AS id FROM stock_assets WHERE workspace_id=? AND media_id IS NOT NULL')
        .all(ws)
        .map((r) => r.id),
    );
  if (!on.ai && table(db, 'carousel_ai_requests'))
    ids.push(
      ...db
        .prepare(
          "SELECT json_extract(result,'$.id') AS id FROM carousel_ai_requests WHERE workspace_id=? AND json_extract(result,'$.mime') IS NOT NULL",
        )
        .all(ws)
        .map((r) => r.id),
    );
  return ids;
}
