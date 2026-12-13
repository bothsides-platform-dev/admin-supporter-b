'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { DocsArticle, DocsArticleData } from '@/lib/server/docs-content';
import { saveDocsArticleAction, setDocsArticleVisibilityAction, type DocsActionResult } from '@/lib/server/actions/admin/docsContent';
import { datesForPublish } from '@/lib/docs-content-dates';
import { Field, ListField, MarkdownBody, ResultMessage, SourcesField, TextArea, TextField, buttonClass, inputClass, primaryButtonClass, today } from './fields';

const SLUG = /^[a-z0-9][a-z0-9-]*$/;

function blankArticle(): DocsArticleData {
  const day = today();
  return { title: '', summary: '', body: '', published: day, updated: day, reviewed: day, sources: [], relatedTerms: [], relatedArticles: [], draft: true };
}

/**
 * 도입 가이드 글 편집. 초안 저장은 공개본을 바꾸지 않고 content/drafts에 쓰고,
 * 발행은 공개 원고 저장과 초안 제거를 한 커밋으로 처리한다(docs 서버 동작).
 */
export function ArticleEditor({ article, authors, publishedArticles }: {
  article: DocsArticle | null;
  authors: { slug: string; name: string }[];
  publishedArticles: { slug: string; title: string }[];
}) {
  const router = useRouter();
  const [slug, setSlug] = useState(article?.slug ?? '');
  const [data, setData] = useState<DocsArticleData>(() => article?.data ?? blankArticle());
  const [result, setResult] = useState<DocsActionResult | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof DocsArticleData>(key: K, value: DocsArticleData[K]) => setData(previous => ({ ...previous, [key]: value }));
  const isNew = article === null;
  const summaryLength = data.summary.trim().length;

  function run(action: () => Promise<DocsActionResult>, after?: string) {
    setResult(null);
    start(async () => {
      try {
        const outcome = await action();
        setResult(outcome);
        if (outcome.ok) { if (after) router.push(after); else router.refresh(); }
      } catch {
        setResult({ ok: false, message: '연결을 확인하고 다시 시도해 주세요. 작성한 내용은 화면에 남아 있어요.' });
      }
    });
  }
  function save(action: 'draft' | 'publish') {
    if (!SLUG.test(slug)) { setResult({ ok: false, message: '주소는 영문 소문자·숫자·하이픈으로 입력해 주세요.' }); return; }
    const payload = action === 'publish'
      ? { ...data, ...datesForPublish(data, { today: today(), firstPublish: !article?.publishedSha }) }
      : data;
    run(() => saveDocsArticleAction({ slug, publishedSha: article?.publishedSha ?? null, draftSha: article?.draftSha ?? null, action, data: payload }),
      isNew ? `/docs-content/articles/${slug}` : undefined);
  }
  function toggleVisibility() {
    if (!article?.publishedSha) return;
    const isPublished = !article.isPublished;
    if (!isPublished && !confirm('이 글을 비공개로 바꿀까요? 배포가 끝나면 목록·상세·사이트맵에서 빠져요.')) return;
    run(() => setDocsArticleVisibilityAction({ slug: article.slug, publishedSha: article.publishedSha!, draftSha: article.draftSha, isPublished }));
  }

  return <form className="space-y-6" onSubmit={event => { event.preventDefault(); save('draft'); }}>
    <fieldset disabled={pending} className="space-y-6">
      <section className="grid gap-4 rounded border border-outline-variant bg-surface p-4 md:grid-cols-2">
        <div className="md:col-span-2"><TextField label="제목" value={data.title} onChange={value => set('title', value)} required /></div>
        <TextField label="영문 주소 (slug)" value={slug} onChange={value => setSlug(value.toLowerCase())} readOnly={!isNew} pattern="[a-z0-9][a-z0-9\-]*"
          hint={isNew ? '첫 저장 후에는 바꿀 수 없어요. 영문 소문자·숫자·하이픈.' : `docs.support-b.com/articles/${slug}`} />
        <Field label="작성자">
          <select value={data.author ?? ''} onChange={event => set('author', event.target.value || undefined)} className={inputClass}>
            <option value="">서포트비 (기본)</option>
            {authors.map(author => <option key={author.slug} value={author.slug}>{author.name}</option>)}
          </select>
        </Field>
        <div className="md:col-span-2">
          <TextArea label="요약" value={data.summary} onChange={value => set('summary', value)} maxLength={160}
            hint={<>목록·메타 설명·구조화 데이터에 함께 쓰여요. 발행하려면 20~160자 ({summaryLength}자).</>} />
        </div>
        <TextField label="최초 발행일" type="date" value={data.published} onChange={value => set('published', value)} readOnly={Boolean(article?.publishedSha)}
          hint={article?.publishedSha ? '이미 발행한 글은 바꿀 수 없어요.' : undefined} />
        <TextField label="수정일" type="date" value={data.updated} onChange={value => set('updated', value)} hint="실제로 내용을 고친 날. 발행일·자료 확인일보다 같거나 뒤." />
        <TextField label="자료 확인일" type="date" value={data.reviewed} onChange={value => set('reviewed', value)} hint="출처와 본문을 실제로 대조한 날." />
      </section>

      <section className="space-y-2">
        <MarkdownBody value={data.body} onChange={value => set('body', value)} />
      </section>

      <section className="space-y-4 rounded border border-outline-variant bg-surface p-4">
        <SourcesField value={data.sources} onChange={value => set('sources', value)} />
        <ListField label="관련 용어 (slug, 쉼표 구분)" value={data.relatedTerms} onChange={value => set('relatedTerms', value)}
          hint="공개된 용어만 연결할 수 있어요. 예: pg, settlement-cycle" />
        <Field label="관련 글" hint="공개된 글만 선택할 수 있어요.">
          <select multiple value={data.relatedArticles} className={`${inputClass} h-32`}
            onChange={event => set('relatedArticles', [...event.target.selectedOptions].map(option => option.value))}>
            {publishedArticles.filter(item => item.slug !== slug).map(item => <option key={item.slug} value={item.slug}>{item.title}</option>)}
          </select>
        </Field>
        {(data.faq?.length || data.image || data.searchTerms?.length) ? <p className="text-body-small text-on-surface-variant">
          이 글의 FAQ·대표 이미지·검색어는 기존 값을 그대로 유지해요.
        </p> : null}
      </section>
    </fieldset>

    <ResultMessage result={result} />
    <div className="sticky bottom-0 flex flex-wrap items-center gap-3 border-t border-outline-variant bg-surface py-3">
      <button type="submit" disabled={pending} className={buttonClass}>{pending ? '저장 중…' : '초안 저장'}</button>
      <button type="button" disabled={pending} className={primaryButtonClass} onClick={() => {
        if (confirm(article?.publishedSha ? '수정 내용을 공개 글에 발행할까요?' : '이 글을 발행할까요? 자동 배포가 끝나면 공개돼요.')) save('publish');
      }}>{article?.publishedSha ? (article.isPublished ? '수정 내용 발행' : '수정 내용 발행·공개') : '새 글 발행'}</button>
      {article?.publishedSha && <button type="button" disabled={pending} className={buttonClass} onClick={toggleVisibility}>
        {article.isPublished ? '비공개로 변경' : '공개로 변경'}
      </button>}
      <span className="text-body-small text-on-surface-variant">
        {article?.draftSha ? '저장된 수정 초안을 편집하는 중이에요.' : article?.publishedSha ? '공개 원고를 편집하는 중이에요.' : '새 글'}
      </span>
    </div>
  </form>;
}
