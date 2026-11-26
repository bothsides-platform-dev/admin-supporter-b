export const coupangModes = {
  standard: '표준 문장',
  short: '짧은 [광고]',
  topic: 'Threads 첫 글에 광고 주제 태그',
};
export const standardDisclosure =
  '이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.';

// Match whole URLs before inspecting their hosts. A redirect parameter on another site is not a Coupang link.
const links =
  /(?<![\w.@/%+-])(?:[a-z][a-z0-9+.-]*:\/\/[^\s<>"'()\[\]{}]+|(?:[a-z\d-]+\.)+[a-z]{2,}(?=[/?#])[^\s<>"'()\[\]{}]*)/gi;
export function hasCoupangLink(text = '') {
  for (const [token] of text.matchAll(links)) {
    const raw = token.replace(/[.,!?;:。，！？…]+$/u, '');
    const url = URL.parse(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : 'https://' + raw);
    if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port)
      continue;
    const host = url.hostname.toLowerCase();
    if (host === 'coupa.ng' && /^\/[a-z\d_-]+\/?$/i.test(url.pathname)) return true;
    if (host === 'link.coupang.com' && /^\/(?:a|re)\/[a-z\d_-]+\/?$/i.test(url.pathname)) return true;
    if (
      (host === 'coupang.com' || host.endsWith('.coupang.com')) &&
      url.searchParams.getAll('lptag').some((tag) => tag.trim().length)
    )
      return true;
  }
  return false;
}
export function affiliateTarget(target, shared) {
  return (
    hasCoupangLink(target.text ?? shared) ||
    (target.options?.replies ?? []).some((r) => hasCoupangLink(r.text)) ||
    hasCoupangLink(target.options?.firstComment ?? '')
  );
}
const knownDisclosure =
  /(?:이\s*(?:포스팅|게시물|글)은\s*)?쿠팡\s*파트너스\s*활동의\s*일환으로\s*,?\s*이에\s*따른\s*일정액의\s*수수료를\s*제공받(?:습니다|을\s*수\s*있습니다)[.!]?|\[\s*(?:유료\s*)?광고\s*\]/u;
function prefix(text, mode) {
  const trimmed = text.trimStart();
  const marker = knownDisclosure.exec(trimmed);
  if (marker?.index === 0) return trimmed;
  // Reuse the author's wording when the notice occurs later in the copy.
  let notice = mode === 'standard' ? standardDisclosure : '[광고]';
  let rest = text;
  if (marker) {
    notice = marker[0];
    const before = trimmed.slice(0, marker.index);
    const after = trimmed.slice(marker.index + marker[0].length);
    const separator = /\n\s*$/.test(before) || /^\s*\n/.test(after) ? '\n' : ' ';
    rest = before.trimEnd() + separator + after.trimStart();
  }
  const body = rest.trim();
  return notice + (body ? (notice.startsWith('[') ? ' ' : '\n\n') + body : '');
}

// Keep the authoring text intact. Only this representation is previewed, approved and sent.
export function disclosedTarget(target, shared, mode) {
  if (typeof mode !== 'string' || !Object.hasOwn(coupangModes, mode) || !affiliateTarget(target, shared))
    return target;
  const tagMode = mode === 'topic' && target.channel === 'threads';
  const copy = { ...target, text: target.text ?? shared };
  if (!tagMode) copy.text = prefix(copy.text, mode);
  const comment = target.options?.firstComment;
  if (tagMode || target.options?.replies?.length || hasCoupangLink(comment ?? '')) {
    copy.options = { ...target.options };
    // A link placed in the first comment is disclosed both there and at the start of the post.
    if (hasCoupangLink(comment ?? '')) copy.options.firstComment = prefix(comment, mode === 'topic' ? 'short' : mode);
    if (tagMode) copy.options.topicTag = '광고';
    if (target.options?.replies)
      copy.options.replies = target.options.replies.map((reply) =>
        hasCoupangLink(reply.text) ? { ...reply, text: prefix(reply.text, mode) } : reply,
      );
  }
  return copy;
}
