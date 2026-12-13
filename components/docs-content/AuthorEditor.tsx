'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { DocsAuthor, DocsAuthorData } from '@/lib/server/docs-content';
import { saveDocsAuthorAction, type DocsActionResult } from '@/lib/server/actions/admin/docsContent';
import { ListField, ResultMessage, TextArea, TextField, primaryButtonClass } from './fields';

/** 저자 프로필 추가·수정. 실제 이름과 이력만 등록한다. 수정은 이 저자를 참조하는 공개 글에 배포 후 반영된다. */
export function AuthorEditor({ author }: { author: DocsAuthor | null }) {
  const router = useRouter();
  const [slug, setSlug] = useState(author?.slug ?? '');
  const [data, setData] = useState<DocsAuthorData>(author?.data ?? { name: '' });
  const [result, setResult] = useState<DocsActionResult | null>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof DocsAuthorData>(key: K, value: DocsAuthorData[K]) => setData(previous => ({ ...previous, [key]: value }));
  function save() {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) { setResult({ ok: false, message: 'ID는 영문 소문자·숫자·하이픈으로 입력해 주세요.' }); return; }
    // 빈 선택 항목은 보내지 않는다(docs는 url에 빈 문자열이나 https 주소만 허용).
    const payload = Object.fromEntries(Object.entries(data).filter(([, value]) => !(value === '' || (Array.isArray(value) && value.length === 0)))) as DocsAuthorData;
    setResult(null);
    start(async () => {
      try {
        const outcome = await saveDocsAuthorAction({ slug, sha: author?.sha ?? null, data: { ...payload, name: data.name } });
        setResult(outcome);
        if (outcome.ok) { if (!author) { setSlug(''); setData({ name: '' }); } router.refresh(); }
      } catch { setResult({ ok: false, message: '연결을 확인하고 다시 시도해 주세요.' }); }
    });
  }
  return <form className="space-y-3" onSubmit={event => { event.preventDefault(); save(); }}>
    <fieldset disabled={pending} className="grid gap-3 md:grid-cols-2">
      <TextField label="ID" value={slug} onChange={value => setSlug(value.toLowerCase())} readOnly={Boolean(author)} hint={author ? undefined : '글의 작성자로 선택할 때 쓰여요. 저장 후 바꿀 수 없어요.'} />
      <TextField label="이름" value={data.name} onChange={value => set('name', value)} required />
      <TextField label="직함" value={data.jobTitle ?? ''} onChange={value => set('jobTitle', value)} />
      <TextField label="프로필 주소" type="url" value={data.url ?? ''} onChange={value => set('url', value)} placeholder="https://" />
      <div className="md:col-span-2"><TextArea label="소개" value={data.bio ?? ''} onChange={value => set('bio', value)} /></div>
      <div className="md:col-span-2"><ListField label="다른 프로필 주소 (쉼표 구분)" value={data.sameAs ?? []} onChange={value => set('sameAs', value)} hint="https 주소만 저장돼요." /></div>
    </fieldset>
    <ResultMessage result={result} />
    <button type="submit" disabled={pending} className={primaryButtonClass}>{pending ? '저장 중…' : author ? '저장' : '저자 추가'}</button>
  </form>;
}
