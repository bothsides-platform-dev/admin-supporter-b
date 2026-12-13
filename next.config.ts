import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  async redirects() {
    return [
      { source: '/admin/review', destination: '/review', permanent: true },
      { source: '/admin/review/:id', destination: '/review/:id', permanent: true },
    ];
  },
  serverExternalPackages: ['pino', 'pino-pretty'],
  experimental: {
    // 문서 사이트 원고(최대 200,000자)와 본문 이미지(최대 5MB)를 서버 액션으로 보낸다.
    serverActions: { bodySizeLimit: '6mb' },
  },
};

export default nextConfig;
