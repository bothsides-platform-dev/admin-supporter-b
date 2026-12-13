'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { DocsTerm, DocsTermData } from '@/lib/server/docs-content';
import { saveDocsTermAction, type DocsActionResult } from '@/lib/server/actions/admin/docsContent';
import { Field, ListField, MarkdownBody, ResultMessage, SourcesField, TextArea, TextField, inputClass, primaryButtonClass } from './fields';

/** docs lib/glossary-schema.ts의 분류. 바뀌면 docs 저장이 거부하므로 함께 고친다. */
const CATEGORIES = ['결제 주체', '결제 수단', '결제 처리', '정산·수수료', '보안·인증', '개발·연동'];

/** 용어 수정. 새 용어 추가와 공개 상태 변경은 docs 서버가 지원하지 않는다. */
export function TermEditor({ term, termSlugs }: { term: DocsTerm; termSlugs: string[] }) {
  const router = useRouter();
  const [data, setData] = useState<DocsTermData>(term.data);
  const [result, setResult] = useState<DocsActionResult | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof DocsTermData>(key: K, value: DocsTermData[K]) => setData(previous => ({ ...previous, [key]: value }));
  function save() {
    setResult(null);
    start(async () => {
      try {
        const outcome = await saveDocsTermAction({ slug: term.slug, sha: term.sha, data });
        setResult(outcome);
        if (outcome.ok) router.refresh();
      } catch { setResult({ ok: false, message: '연결을 확인하고 다시 시도해 주세요. 작성한 내용은 화면에 남아 있어요.' }); }
    });
  }
  return <form className="space-y-6" onSubmit={event => { event.preventDefault(); if (confirm('용어 수정 내용을 저장할까요? 자동 배포 후 사이트에 반영돼요.')) save(); }}>
    <fieldset disabled={pending} className="space-y-6">
      <section className="grid gap-4 rounded border border-outline-variant bg-surface p-4 md:grid-cols-2">
        <TextField label="용어" value={data.title} onChange={value => set('title', value)} required />
        <TextField label="영문명·약어" value={data.english} onChange={value => set('english', value)} required />
        <Field label="분류">
          <select value={data.category} onChange={event => set('category', event.target.value)} className={inputClass}>
            {CATEGORIES.map(category => <option key={category}>{category}</option>)}
          </select>
        </Field>
        <ListField label="별칭 (쉼표 구분)" value={data.aliases} onChange={value => set('aliases', value)} hint="검색에 쓰는 약어·별칭이에요." />
        <div className="md:col-span-2"><TextArea label="정의 (요약)" value={data.summary} maxLength={160} onChange={value => set('summary', value)}
          hint={`용어 이름을 포함한 1~2문장, 20~160자 (${data.summary.trim().length}자).`} /></div>
        <div className="md:col-span-2"><TextArea label="적용 범위" value={data.scope} onChange={value => set('scope', value)} hint="10자 이상." /></div>
        <TextField label="수정일" type="date" value={data.updated} onChange={value => set('updated', value)} hint="실제 콘텐츠를 고친 날. sitemap에 쓰여요." />
        <TextField label="자료 확인일" type="date" value={data.reviewed} onChange={value => set('reviewed', value)} hint="수정일보다 늦을 수 없어요." />
      </section>
      <MarkdownBody value={data.body} onChange={value => set('body', value)} />
      <section className="space-y-4 rounded border border-outline-variant bg-surface p-4">
        <SourcesField value={data.sources} onChange={value => set('sources', value)} />
        <Field label="관련 용어" hint="공개된 용어만 연결할 수 있어요.">
          <select multiple value={data.related} className={`${inputClass} h-32`} onChange={event => set('related', [...event.target.selectedOptions].map(option => option.value))}>
            {termSlugs.filter(slug => slug !== term.slug).map(slug => <option key={slug} value={slug}>{slug}</option>)}
          </select>
        </Field>
      </section>
    </fieldset>
    <ResultMessage result={result} />
    <div className="sticky bottom-0 border-t border-outline-variant bg-surface py-3">
      <button type="submit" disabled={pending} className={primaryButtonClass}>{pending ? '저장 중…' : '저장'}</button>
    </div>
  </form>;
}
