import Link from 'next/link';
import { Chip } from '@/components/primitives/Chip';
import { docsChatMode, docsChatTime } from '@/lib/docs-chat-display';
import type { DocsChatDetail } from '@/lib/server/queries/admin/docsChat';

export function DocsChatTranscript({ turns }: { turns: DocsChatDetail['turns'] }) {
  return <ol aria-label="방문자와 모아의 대화" className="space-y-6">
    {turns.map(turn => <li key={turn.id} className="space-y-3 border-b border-outline-variant pb-6 last:border-0">
      <div className="flex flex-wrap items-center gap-2 text-body-small text-on-surface-variant">
        <time dateTime={new Date(turn.createdAt * 1000).toISOString()}>{docsChatTime(turn.createdAt)} (KST)</time>
        <Chip label={docsChatMode[turn.mode] ?? turn.mode} color={turn.mode === 'unavailable' ? 'error' : 'surface'} />
        {turn.documentContext && <Link href={`https://docs.support-b.com/${turn.documentContext}`} target="_blank" rel="noreferrer" className="text-primary hover:underline">질문을 시작한 문서 ↗</Link>}
      </div>
      <div className="rounded border border-outline-variant bg-surface-container-low p-4">
        <h2 className="mb-2 text-label-medium font-semibold">방문자</h2>
        <p className="whitespace-pre-wrap break-words text-body-medium">{turn.question}</p>
      </div>
      <div className="rounded border border-outline-variant bg-surface p-4">
        <h2 className="mb-2 text-label-medium font-semibold">모아</h2>
        <p className="whitespace-pre-wrap break-words text-body-medium">{turn.answer || '표시할 답변이 없어요.'}</p>
        <p className="mt-3 text-label-small text-on-surface-variant">지식 버전 {turn.kbVersion} · 답변 정책 {turn.policyVersion}</p>
      </div>
    </li>)}
  </ol>;
}
