import { notFound } from 'next/navigation';
import { AdminPageHeader } from '@/components/AdminPageHeader';
import { ArticleEditor } from '@/components/docs-content/ArticleEditor';
import { DocsUnavailable } from '@/components/docs-content/DocsUnavailable';
import { getDocsContentState } from '@/lib/server/queries/admin/docsContent';
import { editorOptions } from '../editor-props';

export const dynamic = 'force-dynamic';
export const metadata = { title: '도입 가이드 편집' };

export default async function DocsArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const result = await getDocsContentState();
  const article = result.ok ? result.data.articles.find(item => item.slug === slug) : undefined;
  if (result.ok && !article) notFound();
  return <div className="mx-auto max-w-5xl space-y-6">
    <AdminPageHeader title={article?.data.title || '도입 가이드 편집'} breadcrumbs={[{ label: '도입 가이드', href: '/docs-content/articles' }]}
      meta={<code>{slug}</code>}>
      {article?.publishedSha && article.isPublished && <a href={`https://docs.support-b.com/articles/${slug}`} target="_blank" rel="noreferrer" className="text-body-small text-primary hover:underline">공개 페이지 열기</a>}
    </AdminPageHeader>
    {/* 저장 뒤 새 sha로 다시 그릴 때 편집기 상태도 새 원고로 맞춘다. */}
    {result.ok && article ? <ArticleEditor key={`${article.publishedSha}:${article.draftSha}:${article.isPublished}`} article={article} {...editorOptions(result.data)} />
      : !result.ok && <DocsUnavailable message={result.message} retryHref={`/docs-content/articles/${slug}`} />}
  </div>;
}
