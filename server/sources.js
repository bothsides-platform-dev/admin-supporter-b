import { execFile } from 'node:child_process';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { load } from 'cheerio';
import { fetchPublic } from './public-download.js';
import { fail, stringField } from './common.js';

const exec = promisify(execFile);
const maxBytes = 16 * 1024 ** 2;
export function articleText(html) {
  const $ = load(html);
  const title = ($('meta[property="og:title"]').attr('content') || $('title').first().text())
    .trim()
    .slice(0, 200);
  $('script,style,noscript,nav,header,footer,aside,form,template,[hidden]').remove();
  const main = $('article').first().length
    ? $('article').first()
    : $('main').first().length
      ? $('main').first()
      : $('body');
  main.find('br').replaceWith('\n');
  main.find('p,h1,h2,h3,li,blockquote,section,div').append('\n');
  const text = main
    .text()
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
  return { title, text };
}
async function binaryText(ctx, path, mime) {
  try {
    const options = {
      encoding: 'utf8',
      timeout: 45000,
      killSignal: 'SIGKILL',
      maxBuffer: 2 * 1024 ** 2,
    };
    if (mime === 'application/pdf') {
      const { stdout } = await exec('mutool', ['draw', '-F', 'txt', '-o', '-', path, '1-60'], options);
      return stdout.trim();
    }
    const requested = ctx.env.OCR_LANGUAGES || 'eng';
    if (!/^[a-z0-9_]+(?:\+[a-z0-9_]+)*$/i.test(requested))
      fail(503, 'OCR_LANGUAGES 설정을 확인해 주세요.');
    const { stdout: languages } = await exec('tesseract', ['--list-langs'], options);
    if (
      requested.split('+').some((lang) => !languages.split(/\r?\n/).some((line) => line.trim() === lang))
    )
      fail(503, '설정한 Tesseract 언어 데이터를 설치해 주세요.');
    const { stdout } = await exec('tesseract', [path, 'stdout', '-l', requested], options);
    return stdout.trim();
  } catch (err) {
    if (err.status) throw err;
    if (err.code === 'ENOENT')
      fail(
        503,
        mime === 'application/pdf'
          ? '서버에 MuPDF(mutool)를 설치해 주세요.'
          : '서버에 Tesseract OCR을 설치해 주세요.',
      );
    fail(422, '문서의 글자를 읽을 수 없습니다. 분량과 파일 형식을 확인해 주세요.');
  }
}
export async function extractSource(ctx) {
  const { body } = ctx;
  let title = '',
    text = '',
    mime = '',
    bytes,
    path,
    folder;
  try {
    if (body.url) {
      const raw = stringField(body.url, '소재 링크', 2048);
      const stream = await (ctx.publicDownload || fetchPublic)(raw);
      mime = String(stream.headers['content-type'] || '')
        .split(';')[0]
        .toLowerCase();
      const chunks = [];
      let count = 0;
      for await (const chunk of stream) {
        count += chunk.length;
        if (count > maxBytes) {
          stream.destroy();
          fail(413, '16MiB 이하 소재를 가져올 수 있습니다.');
        }
        chunks.push(chunk);
      }
      bytes = Buffer.concat(chunks);
      title = new URL(raw).hostname;
    } else {
      const id = stringField(body.mediaId, '미디어', 100);
      const row = ctx.db
        .prepare('SELECT id,name,mime,size FROM media WHERE workspace_id=? AND id=?')
        .get(ctx.workspaceId, id);
      if (!row) fail(404, '미디어를 찾을 수 없습니다.');
      if (row.size > maxBytes) fail(413, '16MiB 이하 소재를 가져올 수 있습니다.');
      title = row.name;
      mime = row.mime;
      path = join(ctx.dataDir, 'media', row.id);
    }
    if (mime === 'text/html' || mime === 'application/xhtml+xml') {
      const parsed = articleText((bytes || (await readFile(path))).toString('utf8'));
      title = parsed.title || title;
      text = parsed.text;
    } else if (mime.startsWith('text/') || (!body.url && /\.(txt|md|csv)$/i.test(title)))
      text = (bytes || (await readFile(path))).toString('utf8').trim();
    else if (mime === 'application/pdf' || ['image/png', 'image/webp', 'image/jpeg'].includes(mime)) {
      if (!path) {
        folder = await mkdtemp(join(tmpdir(), 'onair-source-'));
        path = join(folder, 'source');
        await writeFile(path, bytes);
      }
      text = await binaryText(ctx, path, mime);
    } else fail(422, '웹 문서·텍스트·PDF·PNG·JPEG·WebP에서 원문을 가져올 수 있습니다.');
    if (!text.trim()) fail(422, '읽을 수 있는 원문이 없습니다.');
    return { title, text: text.slice(0, 50000), truncated: text.length > 50000 };
  } finally {
    if (folder) await rm(folder, { recursive: true, force: true });
  }
}
export async function sourceRoute(ctx) {
  if (ctx.pathname !== '/api/sources/extract' || ctx.method !== 'POST') return false;
  ctx.send(200, await extractSource(ctx));
  return true;
}
