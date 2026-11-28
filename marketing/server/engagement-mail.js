import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fail, stringField } from './common.js';

export const mailConfigured = (env) => !!(env.RESEND_API_KEY && env.AUTOMATION_EMAIL_FROM);
const address = /^[^\s@<>,";:\\]+@[^\s@<>,";:\\]+\.[^\s@<>,";:\\]+$/;
export const validEmail = (value) =>
  typeof value === 'string' && value.length <= 254 && address.test(value);

export function commentEmail(text) {
  const items = text.match(/[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi) || [];
  return items.length === 1 && validEmail(items[0]) ? items[0] : '';
}

function documentFor(ctx, id) {
  const row = ctx.db
    .prepare("SELECT id,name,size FROM media WHERE workspace_id=? AND id=? AND mime='application/pdf'")
    .get(ctx.workspaceId, id);
  if (!row || row.size > 10 * 1024 * 1024) fail(400, '워크스페이스에서 10MiB 이하 PDF를 선택하세요.');
  return row;
}

export function mailSettings(ctx, value) {
  if (!value) return null;
  const field = (k, len, required = false) => stringField(value[k] ?? '', k, len, required);
  const mail = {
    subject: field('subject', 180, true),
    text: field('text', 5000, true),
    replyTo: field('replyTo', 254),
    document: field('document', 100),
    link: field('link', 2000),
  };
  if (mail.replyTo && !validEmail(mail.replyTo)) fail(400, '답장을 받을 이메일 주소를 확인하세요.');
  if (mail.document) documentFor(ctx, mail.document);
  if (mail.link) {
    let parsed;
    try {
      parsed = new URL(mail.link);
    } catch {}
    if (parsed?.protocol !== 'https:' || parsed.username || parsed.password)
      fail(400, '자료 링크에 HTTPS 주소를 입력하세요.');
  }
  if (!mail.link && !mail.document) fail(400, '자료 링크 또는 PDF가 필요합니다.');
  return mail;
}

export async function emailRequest(ctx, claim) {
  if (!mailConfigured(ctx.env)) fail(503, '자료 이메일 발신 계정을 설정하세요.');
  const { email, mail } = JSON.parse(claim.payload);
  const body = {
    from: ctx.env.AUTOMATION_EMAIL_FROM,
    to: [email],
    subject: mail.subject,
    text: [mail.text, mail.link].filter(Boolean).join('\n\n'),
  };
  if (mail.replyTo) body.reply_to = mail.replyTo;
  if (mail.document) {
    const row = documentFor({ ...ctx, workspaceId: claim.workspace_id }, mail.document);
    const bytes = await readFile(join(ctx.dataDir, 'media', row.id));
    if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) fail(400, 'PDF 파일의 형식을 확인하세요.');
    body.attachments = [{ filename: row.name, content: bytes.toString('base64') }];
  }
  return {
    url: 'https://api.resend.com/emails',
    headers: {
      Authorization: 'Bearer ' + ctx.env.RESEND_API_KEY,
      'Idempotency-Key': 'resource/' + claim.id,
    },
    body,
  };
}
