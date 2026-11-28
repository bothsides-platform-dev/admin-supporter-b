import { describe, expect, it, vi } from 'vitest';
import { signOut } from '@/auth';
import { POST } from './route';

const jar = { set: vi.fn() };
vi.mock('next/headers', () => ({ cookies: async () => jar }));
vi.mock('@/auth', () => ({ signOut: vi.fn() }));

describe('로그아웃 요청', () => {
  const request = (origin?: string, site?: string) => new Request('http://localhost/logout', {
    method: 'POST', headers: { host: 'admin.example.test', ...(origin && { origin }), ...(site && { 'sec-fetch-site': site }) },
  });

  it('다른 출처나 출처 없는 요청은 세션을 건드리지 않는다', async () => {
    expect((await POST(request('https://other.example.test'))).status).toBe(403);
    expect((await POST(request('null', 'cross-site'))).status).toBe(403);
    expect((await POST(request())).status).toBe(403);
    expect(signOut).not.toHaveBeenCalled();
    expect(jar.set).not.toHaveBeenCalled();
  });

  it('2단계 인증 쿠키와 로그인 세션을 지우고 로그인 화면으로 보낸다', async () => {
    const response = await POST(request('https://admin.example.test'));
    expect(jar.set).toHaveBeenCalledWith('admin-mfa', '', expect.objectContaining({ maxAge: 0 }));
    expect(signOut).toHaveBeenCalledWith({ redirect: false });
    expect([response.status, response.headers.get('location')]).toEqual([303, '/login']);
  });

  it('리퍼러를 보내지 않는 마케팅 화면의 같은 출처 요청도 처리한다', async () => {
    expect((await POST(request('null', 'same-origin'))).status).toBe(303);
  });
});
