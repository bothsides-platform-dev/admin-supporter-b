import { customerCatalog } from './pg-customer-catalog';

type Brand = keyof typeof customerCatalog;
const aliases: Record<Brand, string[]> = {
  토스페이먼츠: ['토스페이먼츠', 'tosspayments'],
  KG이니시스: ['kg이니시스', '이니시스', 'kginicis', 'inicis'],
  'NHN KCP': ['nhnkcp', 'kcp', 'nhn한국사이버결제', '한국사이버결제'],
  헥토파이낸셜: ['헥토파이낸셜', '세틀뱅크', 'hectofinancial'],
  나이스페이먼츠: ['나이스페이먼츠', '나이스페이', 'nicepayments', 'nicepay'],
  카카오페이: ['카카오페이'],
};

export function referenceBrand(name: string) {
  const key = name.replace(/㈜/g, '(주)').replace(/\s+/g, '').toLowerCase()
    .replace(/^(?:\(주\)|주식회사)|(?:\(주\)|주식회사)$/g, '');
  return (Object.keys(aliases) as Brand[]).find(brand => aliases[brand].includes(key));
}

export function validReferences(candidates: { pgWorkspaceId: string; customerNames?: string[] }[], pgs: { id: string; name: string }[]) {
  return candidates.every(({ pgWorkspaceId, customerNames }) => {
    if (!customerNames) return true;
    const brand = referenceBrand(pgs.find(pg => pg.id === pgWorkspaceId)?.name ?? '');
    return brand && customerNames.every(name => customerCatalog[brand].some(customer => customer === name));
  });
}
