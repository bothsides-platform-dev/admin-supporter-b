import { notFound } from 'next/navigation';
import { AdminPageHeader } from '@/components/AdminPageHeader';
import { TermEditor } from '@/components/docs-content/TermEditor';
import { DocsUnavailable } from '@/components/docs-content/DocsUnavailable';
import { getDocsGlossary } from '@/lib/server/queries/admin/docsContent';

export const dynamic = 'force-dynamic';
export const metadata = { title: '용어 편집' };

export default async function DocsTermPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const result = await getDocsGlossary();
  const term = result.ok ? result.data.terms.find(item => item.slug === slug) : undefined;
  if (result.ok && !term) notFound();
  const publicSlugs = result.ok ? result.data.terms.filter(item => !item.data.draft).map(item => item.slug) : [];
  return <div className="mx-auto max-w-5xl space-y-6">
    <AdminPageHeader title={term?.data.title ?? '용어 편집'} breadcrumbs={[{ label: '용어 사전', href: '/docs-content/glossary' }]} meta={<code>{slug}</code>}>
      {term && !term.data.draft && <a href={`https://docs.support-b.com/glossary/${slug}`} target="_blank" rel="noreferrer" className="text-body-small text-primary hover:underline">공개 페이지 열기</a>}
    </AdminPageHeader>
    {result.ok && term ? <TermEditor key={term.sha} term={term} termSlugs={publicSlugs} />
      : !result.ok && <DocsUnavailable message={result.message} retryHref={`/docs-content/glossary/${slug}`} />}
  </div>;
}
