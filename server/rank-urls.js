export function canonical(raw) {
  const u = URL.parse(raw);
  if (!u || !u.hostname || !['http:', 'https:'].includes(u.protocol)) return null;
  const host = u.hostname
    .toLowerCase()
    .replace(/^m\.(?=(?:blog|cafe|smartstore|search\.shopping)\.naver\.com$)/, '');
  let path = u.pathname.replace(/\/+$/, '');
  try {
    path = decodeURI(path);
  } catch {}
  if (
    host === 'blog.naver.com' &&
    /^\/PostView\.(?:naver|nhn)$/i.test(path) &&
    u.searchParams.has('blogId') &&
    u.searchParams.has('logNo')
  ) {
    return host + '/' + u.searchParams.get('blogId') + '/' + u.searchParams.get('logNo');
  }
  if (host === 'cafe.naver.com') {
    const old = u.searchParams;
    if (/\/ArticleRead\.(?:naver|nhn)$/i.test(path) && old.has('clubid') && old.has('articleid'))
      return host + '/cafes/' + old.get('clubid') + '/articles/' + old.get('articleid');
    if (/^\/ca-fe\/(?:web\/)?cafes\/\d+\/articles\/\d+$/.test(path))
      return host + path.slice(path.indexOf('/cafes/'));
  }
  if (
    host.endsWith('.naver.com') &&
    (/^\/[\w.-]+\/\d+$/.test(path) || /^\/[^/]+\/products\/\d+$/.test(path))
  )
    return host + path;
  for (const key of Array.from(u.searchParams.keys())) {
    if (/^(?:utm_|NaPm$|n_media$|n_query$|trackingCode$|from$)/i.test(key)) u.searchParams.delete(key);
  }
  u.searchParams.sort();
  return (
    host +
    (u.port ? ':' + u.port : '') +
    path +
    (u.searchParams.size ? '?' + u.searchParams.toString() : '')
  );
}

export function shopCatalog(raw) {
  const url = URL.parse(raw);
  if (
    !url ||
    !['search.shopping.naver.com', 'shopping.naver.com', 'msearch.shopping.naver.com'].includes(
      url.hostname,
    )
  )
    return null;
  return url.pathname.match(/^\/(?:catalog|product)\/(\d+)\/?$/)?.[1] || null;
}
