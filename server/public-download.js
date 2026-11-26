import { lookup } from 'node:dns/promises';
import https from 'node:https';
import ipaddr from 'ipaddr.js';
import { fail } from './common.js';

export function publicUrl(input) {
  const url = URL.parse(input);
  if (
    !url ||
    url.protocol !== 'https:' ||
    (url.port && url.port !== '443') ||
    url.username ||
    url.password
  )
    fail(400, '공개 HTTPS 주소를 입력해 주세요.');
  url.hash = '';
  return url;
}

export async function fetchPublic(url, remaining = 3, timeout = 120000) {
  const parsed = publicUrl(url);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const records = await lookup(host, { all: true, verbatim: true });
  if (!records.length || records.some((r) => ipaddr.process(r.address).range() !== 'unicast'))
    fail(400, '공개 인터넷 주소만 사용할 수 있습니다.');
  // Pin the vetted addresses on this request, including after every redirect.
  const opts = {
    agent: false,
    signal: AbortSignal.timeout(timeout),
    headers: { Accept: '*/*', 'User-Agent': 'MarketingWorkspace/1.0' },
    lookup(_host, options, cb) {
      const r = records.filter((r) => !options.family || r.family === options.family);
      if (!r.length) return cb(new Error('주소를 찾을 수 없습니다.'));
      if (options.all) cb(null, r);
      else cb(null, r[0].address, r[0].family);
    },
  };
  const response = await new Promise((resolve, reject) =>
    https.get(parsed, opts, resolve).on('error', reject),
  );
  if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
    response.destroy();
    if (!remaining || !response.headers.location) fail(400, '주소 이동을 확인해 주세요.');
    return fetchPublic(String(new URL(response.headers.location, parsed)), remaining - 1, timeout);
  }
  if (response.statusCode !== 200) {
    response.destroy();
    fail(502, '외부 자료를 읽을 수 없습니다 (HTTP ' + response.statusCode + ').');
  }
  return response;
}
