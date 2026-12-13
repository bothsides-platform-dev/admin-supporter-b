import 'server-only';
import { z } from 'zod';

/**
 * docs.support-b.com 의 콘텐츠 API(`/api/internal/content/*`) 서버 간 클라이언트.
 * 검증·충돌 감지(sha 비교)·GitHub 커밋은 모두 docs 쪽이 한다. 여기서는 응답 모양만 확인하고
 * 원고 필드는 docs 스키마를 그대로 왕복시킨다(모르는 필드도 지우지 않는다).
 * 키(DOCS_CONTENT_TOKEN)는 대화 기록 조회 키와 다른 값이며 브라우저로 내보내지 않는다.
 */
const sha = z.string().min(1).max(100);
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]*$/).max(100);
const source = z.object({ title: z.string(), url: z.string(), note: z.string() }).passthrough();
const image = z.object({ src: z.string(), alt: z.string(), width: z.number(), height: z.number() }).passthrough();

const articleData = z.object({
  title: z.string(), summary: z.string(), body: z.string(),
  published: z.string(), updated: z.string(), reviewed: z.string(),
  sources: z.array(source), relatedTerms: z.array(z.string()), relatedArticles: z.array(z.string()),
  draft: z.boolean().optional(), author: z.string().optional(), image: image.optional(),
  faq: z.array(z.object({ question: z.string(), answer: z.string() }).passthrough()).optional(),
  searchTerms: z.array(z.string()).optional(),
}).passthrough();
const authorData = z.object({
  name: z.string(), jobTitle: z.string().optional(), bio: z.string().optional(),
  url: z.string().optional(), sameAs: z.array(z.string()).optional(),
}).passthrough();
const termData = z.object({
  title: z.string(), summary: z.string(), body: z.string(), category: z.string(), english: z.string(), scope: z.string(),
  aliases: z.array(z.string()), related: z.array(z.string()), sources: z.array(source),
  reviewed: z.string(), updated: z.string(), draft: z.boolean().optional(), image: image.optional(),
}).passthrough();

const stateSchema = z.object({
  articles: z.array(z.object({ slug, data: articleData, publishedSha: sha.nullable(), draftSha: sha.nullable(), isPublished: z.boolean() })),
  authors: z.array(z.object({ slug, data: authorData, sha })),
  terms: z.array(z.string()),
});
const glossarySchema = z.object({ terms: z.array(z.object({ slug, sha, data: termData })) });
const writeSchema = z.object({ commit: z.string(), message: z.string().optional() }).passthrough();

export type DocsArticleData = z.infer<typeof articleData>;
export type DocsAuthorData = z.infer<typeof authorData>;
export type DocsTermData = z.infer<typeof termData>;
export type DocsContentState = z.infer<typeof stateSchema>;
export type DocsArticle = DocsContentState['articles'][number];
export type DocsAuthor = DocsContentState['authors'][number];
export type DocsTerm = z.infer<typeof glossarySchema>['terms'][number];

export type DocsResult<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

const UNCONFIGURED = '문서 사이트 편집 연결이 아직 설정되지 않았어요. 운영 담당자에게 DOCS_CONTENT_TOKEN 설정을 요청해 주세요.';
const UNREACHABLE = '문서 사이트에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.';

function connection() {
  const token = process.env.DOCS_CONTENT_TOKEN;
  if (!token) return null;
  const origin = new URL(process.env.DOCS_ORIGIN ?? process.env.DOCS_CHAT_ORIGIN ?? 'https://docs.support-b.com');
  if (origin.protocol !== 'https:' || origin.username || origin.password || !/^[a-f0-9]{64}$/i.test(token)) return null;
  return { token, origin };
}

/** docs 응답 본문 중 사람이 읽을 오류 문구만 꺼낸다. 원고 내용을 로그로 남기지 않는다. */
async function upstreamMessage(response: Response) {
  try {
    const body: unknown = await response.json();
    const error = typeof body === 'object' && body && 'error' in body ? (body as { error: unknown }).error : null;
    if (typeof error === 'string' && /[가-힣]/.test(error)) return error.slice(0, 2000);
  } catch { /* JSON이 아닌 응답 */ }
  if (response.status === 401 || response.status === 503) return UNCONFIGURED;
  return UNREACHABLE;
}

async function call<T>(path: string, schema: z.ZodType<T>, init?: { body: BodyInit; contentType: string; actorId: string; timeoutMs?: number }): Promise<DocsResult<T>> {
  const target = connection();
  if (!target) return { ok: false, status: 503, message: UNCONFIGURED };
  try {
    const response = await fetch(new URL(`/api/internal/content${path}`, target.origin), {
      method: init ? 'POST' : 'GET', cache: 'no-store', redirect: 'error',
      // 저장은 GitHub 커밋까지 기다리므로 조회보다 길게 둔다.
      signal: AbortSignal.timeout(init?.timeoutMs ?? (init ? 30_000 : 15_000)),
      headers: { Authorization: `Bearer ${target.token}`, ...(init ? { 'Content-Type': init.contentType, 'X-Admin-Actor': init.actorId } : {}) },
      body: init?.body,
    });
    if (!response.ok) return { ok: false, status: response.status, message: await upstreamMessage(response) };
    return { ok: true, data: schema.parse(await response.json()) };
  } catch {
    return { ok: false, status: 502, message: UNREACHABLE };
  }
}

export const readDocsState = () => call('/state', stateSchema);
export const readDocsGlossary = () => call('/glossary', glossarySchema);

const writeJson = (path: string, actorId: string, body: unknown) =>
  call(path, writeSchema, { body: JSON.stringify(body), contentType: 'application/json', actorId });

export type SaveArticleInput = { slug: string; publishedSha: string | null; draftSha: string | null; action: 'draft' | 'publish'; data: DocsArticleData };
export const saveDocsArticle = (actorId: string, input: SaveArticleInput) => writeJson('/articles', actorId, input);
export type ArticleVisibilityInput = { slug: string; publishedSha: string; draftSha: string | null; isPublished: boolean };
export const setDocsArticleVisibility = (actorId: string, input: ArticleVisibilityInput) => writeJson('/articles/visibility', actorId, input);
export const saveDocsAuthor = (actorId: string, input: { slug: string; sha: string | null; data: DocsAuthorData }) => writeJson('/authors', actorId, input);
export const saveDocsTerm = (actorId: string, input: { slug: string; sha: string; data: DocsTermData }) => writeJson('/glossary', actorId, input);
export const uploadDocsImage = (actorId: string, bytes: Uint8Array, contentType: string) =>
  call('/images', z.object({ url: z.string().regex(/^\/uploads\/[0-9a-f-]{36}\.(png|jpg|gif|webp)$/), commit: z.string() }),
    { body: bytes as BodyInit, contentType, actorId, timeoutMs: 60_000 });
