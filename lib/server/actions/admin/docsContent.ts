'use server';
import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { requireAdminPermission } from '@/lib/auth/admin-session';
import {
  saveDocsArticle, saveDocsAuthor, saveDocsTerm, setDocsArticleVisibility, uploadDocsImage,
  type DocsArticleData, type DocsAuthorData, type DocsResult, type DocsTermData,
} from '@/lib/server/docs-content';

/**
 * 문서 사이트 원고 저장. 필드 규칙(요약 길이, 날짜 순서, 링크·관련 글 공개 여부 등)은 docs 서버가
 * 같은 함수로 검사하므로 여기서는 모양만 본다. docs의 한국어 오류 문구를 그대로 화면에 보여준다.
 * 감사 기록은 docs D1(admin_audit)과 커밋 trailer에 `main-admin:<관리자 ID>`로 남는다.
 */
export type DocsActionResult = { ok: true; message: string } | { ok: false; message: string; conflict?: boolean };

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]*$/).max(100);
const sha = z.string().min(1).max(100);
const record = z.record(z.string(), z.unknown());

function done(result: DocsResult<{ message?: string }>, success: string, paths: string[]): DocsActionResult {
  if (!result.ok) return { ok: false, message: result.message, conflict: result.status === 409 };
  for (const path of paths) revalidatePath(path);
  return { ok: true, message: result.data.message ?? success };
}

const ArticleInput = z.object({
  slug, publishedSha: sha.nullable(), draftSha: sha.nullable(), action: z.enum(['draft', 'publish']), data: record,
}).strict();
export async function saveDocsArticleAction(input: unknown): Promise<DocsActionResult> {
  const session = await requireAdminPermission('docs.edit');
  const parsed = ArticleInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: '입력값을 확인해 주세요.' };
  const { data, ...rest } = parsed.data;
  const result = await saveDocsArticle(session.adminUserId, { ...rest, data: data as DocsArticleData });
  return done(result, parsed.data.action === 'publish' ? '발행했어요. 자동 배포가 끝나면 사이트에 반영돼요.' : '초안을 저장했어요.',
    ['/docs-content/articles', `/docs-content/articles/${parsed.data.slug}`]);
}

const VisibilityInput = z.object({ slug, publishedSha: sha, draftSha: sha.nullable(), isPublished: z.boolean() }).strict();
export async function setDocsArticleVisibilityAction(input: unknown): Promise<DocsActionResult> {
  const session = await requireAdminPermission('docs.edit');
  const parsed = VisibilityInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: '입력값을 확인해 주세요.' };
  const result = await setDocsArticleVisibility(session.adminUserId, parsed.data);
  return done(result, parsed.data.isPublished ? '공개로 바꿨어요.' : '비공개로 바꿨어요.',
    ['/docs-content/articles', `/docs-content/articles/${parsed.data.slug}`]);
}

const AuthorInput = z.object({ slug, sha: sha.nullable(), data: record }).strict();
export async function saveDocsAuthorAction(input: unknown): Promise<DocsActionResult> {
  const session = await requireAdminPermission('docs.edit');
  const parsed = AuthorInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: '입력값을 확인해 주세요.' };
  const result = await saveDocsAuthor(session.adminUserId, { ...parsed.data, data: parsed.data.data as DocsAuthorData });
  return done(result, '저자 정보를 저장했어요.', ['/docs-content/authors']);
}

const TermInput = z.object({ slug, sha, data: record }).strict();
export async function saveDocsTermAction(input: unknown): Promise<DocsActionResult> {
  const session = await requireAdminPermission('docs.edit');
  const parsed = TermInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: '입력값을 확인해 주세요.' };
  const result = await saveDocsTerm(session.adminUserId, { ...parsed.data, data: parsed.data.data as DocsTermData });
  return done(result, '용어를 저장했어요.', ['/docs-content/glossary', `/docs-content/glossary/${parsed.data.slug}`]);
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export async function uploadDocsImageAction(formData: FormData): Promise<{ ok: true; url: string } | { ok: false; message: string }> {
  const session = await requireAdminPermission('docs.edit');
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: '이미지 파일을 선택해 주세요.' };
  if (file.size > 5 * 1024 * 1024) return { ok: false, message: '이미지는 5MB 이하만 올릴 수 있어요.' };
  if (!IMAGE_TYPES.has(file.type)) return { ok: false, message: 'PNG, JPG, GIF, WebP 이미지를 선택해 주세요.' };
  // 파일 시그니처는 docs 서버가 다시 검사한다.
  const result = await uploadDocsImage(session.adminUserId, new Uint8Array(await file.arrayBuffer()), file.type);
  return result.ok ? { ok: true, url: result.data.url } : { ok: false, message: result.message };
}
