import { cookies } from 'next/headers';
import { signOut } from '@/auth';
import { clearMfaCookie } from '@/lib/auth/mfa-cookie';

/** Sign-out for pages drawn outside React, such as the marketing workspace sidebar. */
export async function POST(request: Request) {
  // The marketing pages send no referrer, so their form posts arrive with `Origin: null`;
  // the browser-set fetch metadata still tells a same-origin post from a forged one.
  const origin = request.headers.get('origin');
  const sameOrigin = request.headers.get('sec-fetch-site') === 'same-origin' ||
    (!!origin && URL.parse(origin)?.host === request.headers.get('host'));
  if (!sameOrigin) return new Response(null, { status: 403 });
  clearMfaCookie(await cookies());
  await signOut({ redirect: false });
  return new Response(null, { status: 303, headers: { Location: '/login' } });
}
