import { createHash, randomBytes } from 'node:crypto';

export const opaque = () => randomBytes(32).toString('base64url');
export const digest = (value) => createHash('sha256').update(value).digest('hex');

export const publicBase = (ctx) => ctx.origin + (ctx.basePath || '');

export function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function stringField(value, label, max, required = true) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    fail(400, `${label} 입력을 확인해 주세요. 최대 ${max}자입니다.`);
  }
  return value.trim();
}

export function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function requireManager(role) {
  if (!['owner', 'admin'].includes(role)) fail(403, '워크스페이스 관리자 권한이 필요합니다.');
}
