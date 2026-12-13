'use client';
import { useId, useRef, useState, type ReactNode } from 'react';
import { uploadDocsImageAction } from '@/lib/server/actions/admin/docsContent';

/** 문서 사이트 편집 화면에서 같이 쓰는 입력 조각. docs 원고의 필드 이름을 그대로 다룬다. */
export const inputClass = 'w-full rounded border border-outline-variant bg-surface px-3 py-2 text-body-medium';
export const buttonClass = 'rounded border border-outline-variant px-3 py-2 text-body-small disabled:opacity-50';
export const primaryButtonClass = 'rounded bg-primary px-4 py-2 text-on-primary disabled:opacity-50';

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return <label className="block space-y-1">
    <span className="text-body-small font-medium text-on-surface">{label}</span>
    {children}
    {hint && <span className="block text-body-small text-on-surface-variant">{hint}</span>}
  </label>;
}

export function TextField({ label, hint, value, onChange, ...rest }: {
  label: string; hint?: ReactNode; value: string; onChange: (value: string) => void;
  type?: string; maxLength?: number; placeholder?: string; required?: boolean; readOnly?: boolean; pattern?: string;
}) {
  return <Field label={label} hint={hint}>
    <input {...rest} value={value} onChange={event => onChange(event.target.value)} className={inputClass} />
  </Field>;
}

export function TextArea({ label, hint, value, onChange, rows = 3, maxLength }: {
  label: string; hint?: ReactNode; value: string; onChange: (value: string) => void; rows?: number; maxLength?: number;
}) {
  return <Field label={label} hint={hint}>
    <textarea value={value} rows={rows} maxLength={maxLength} onChange={event => onChange(event.target.value)} className={inputClass} />
  </Field>;
}

/** 쉼표로 구분한 slug·별칭 목록. 빈 항목은 버린다. */
export function ListField({ label, hint, value, onChange }: { label: string; hint?: ReactNode; value: string[]; onChange: (value: string[]) => void }) {
  const [text, setText] = useState(value.join(', '));
  return <TextField label={label} hint={hint} value={text} onChange={next => {
    setText(next);
    onChange(next.split(',').map(item => item.trim()).filter(Boolean));
  }} />;
}

export type Source = { title: string; url: string; note: string };
export function SourcesField({ value, onChange }: { value: Source[]; onChange: (value: Source[]) => void }) {
  const update = (index: number, patch: Partial<Source>) => onChange(value.map((source, at) => at === index ? { ...source, ...patch } : source));
  return <fieldset className="space-y-3">
    <legend className="text-body-small font-medium">참고 자료</legend>
    <p className="text-body-small text-on-surface-variant">직접 확인한 공식 자료의 제목·HTTPS 주소와, 그 자료로 확인한 내용을 적어요.</p>
    {value.map((source, index) => <div key={index} className="grid gap-2 rounded border border-outline-variant p-3 md:grid-cols-2">
      <TextField label="제목" value={source.title} onChange={title => update(index, { title })} />
      <TextField label="주소" type="url" value={source.url} onChange={url => update(index, { url })} placeholder="https://" />
      <div className="md:col-span-2"><TextField label="확인한 내용" value={source.note} onChange={note => update(index, { note })} /></div>
      <div><button type="button" className={buttonClass} onClick={() => onChange(value.filter((_, at) => at !== index))}>삭제</button></div>
    </div>)}
    <button type="button" className={buttonClass} onClick={() => onChange([...value, { title: '', url: '', note: '' }])}>참고 자료 추가</button>
  </fieldset>;
}

/** 본문 Markdown 편집. 이미지 업로드는 docs 저장소에 바로 커밋되고, 커서 위치에 이미지 문법을 넣는다. */
export function MarkdownBody({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [alt, setAlt] = useState('');
  const [status, setStatus] = useState<{ error: boolean; message: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileId = useId();
  async function upload(file: File) {
    if (!alt.trim()) { setStatus({ error: true, message: '이미지 설명을 먼저 입력해 주세요.' }); return; }
    setUploading(true); setStatus(null);
    try {
      const form = new FormData(); form.set('file', file);
      const result = await uploadDocsImageAction(form);
      if (!result.ok) { setStatus({ error: true, message: result.message }); return; }
      const at = ref.current?.selectionStart ?? value.length;
      const snippet = `\n\n![${alt.trim().replace(/[[\]]/g, '')}](${result.url})\n\n`;
      onChange(value.slice(0, at) + snippet + value.slice(at));
      setAlt('');
      setStatus({ error: false, message: '이미지를 올리고 본문에 넣었어요. 이미지는 바로 저장소에 저장돼요.' });
    } catch {
      setStatus({ error: true, message: '이미지를 올리지 못했어요. 다시 시도해 주세요.' });
    } finally { setUploading(false); }
  }
  return <div className="space-y-2">
    <Field label="본문 (Markdown)" hint={<>H2(<code>##</code>)가 목차가 돼요. 표준 Markdown과 <code>&lt;Callout&gt;…&lt;/Callout&gt;</code>을 쓸 수 있고, 실행되는 MDX 코드는 저장할 때 거부돼요.</>}>
      <textarea ref={ref} value={value} rows={24} maxLength={200_000} onChange={event => onChange(event.target.value)}
        className={`${inputClass} font-mono text-body-small leading-relaxed`} />
    </Field>
    <div className="flex flex-wrap items-end gap-2">
      <div className="w-72 max-w-full"><TextField label="본문 이미지 설명" value={alt} onChange={setAlt} maxLength={200} /></div>
      <label htmlFor={fileId} className={`${buttonClass} cursor-pointer ${uploading ? 'pointer-events-none opacity-50' : ''}`}>
        {uploading ? '올리는 중…' : '이미지 선택 (5MB 이하)'}
      </label>
      <input id={fileId} type="file" accept="image/png,image/jpeg,image/gif,image/webp" className="sr-only" disabled={uploading}
        onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void upload(file); }} />
    </div>
    {status && <p role={status.error ? 'alert' : 'status'} className={`text-body-small ${status.error ? 'text-error' : 'text-on-surface-variant'}`}>{status.message}</p>}
  </div>;
}

export function ResultMessage({ result }: { result: { ok: boolean; message: string; conflict?: boolean } | null }) {
  if (!result) return null;
  return <div role={result.ok ? 'status' : 'alert'} className={`whitespace-pre-wrap rounded border p-3 text-body-small ${result.ok ? 'border-outline-variant' : 'border-error text-error'}`}>
    {result.message}
    {result.conflict && <p className="mt-1">다른 관리자가 먼저 저장했어요. 작성한 내용을 복사해 두고 페이지를 새로고침한 뒤 합쳐 주세요.</p>}
  </div>;
}

export function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date());
}
