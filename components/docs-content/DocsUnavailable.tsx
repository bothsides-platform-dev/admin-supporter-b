/** docs API를 못 불렀을 때의 안내. 원인 문구는 docs-content 클라이언트가 만든다. */
export function DocsUnavailable({ message, retryHref }: { message: string; retryHref: string }) {
  return <div role="status" className="rounded border border-outline-variant bg-surface p-6 text-body-medium">
    <p>{message}</p>
    <a href={retryHref} className="mt-3 inline-block text-primary hover:underline">다시 불러오기</a>
  </div>;
}
