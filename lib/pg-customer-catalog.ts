// 구매사 앱과 관리자 콘솔이 같은 순서와 허용 목록을 사용한다. 앞 세 곳이 기본값이다.
export const customerCatalog = {
  '토스페이먼츠': ['배달의민족', '무신사', '여기어때', '올리브영', '크림', '디올', '세탁특공대', '쏘카'],
  'KG이니시스': ['Apple', '스타벅스', 'IKEA', '아디다스', '요기요'],
  'NHN KCP': ['쿠팡', '네이버', 'Apple', '크림', '번개장터', '노브랜드버거'],
  '헥토파이낸셜': ['배달의민족', '넥슨', '네이버파이낸셜'],
  '나이스페이먼츠': ['배달의민족', '쏘카', '여기어때'],
  '카카오페이': ['오늘의집', '올리브영', '무신사'],
} as const;

type Customer = (typeof customerCatalog)[keyof typeof customerCatalog][number];

const industries: Record<Customer, RegExp> = {
  배달의민족: /배달|음식|외식|식품|식당|푸드|식사|반찬/,
  무신사: /패션|의류|의복|옷|잡화|의상/,
  여기어때: /여행|관광|숙박|호텔|펜션|리조트|레저|항공/,
  올리브영: /뷰티|화장품|미용|건강|헬스|향수|스킨케어/,
  크림: /리셀|스니커즈|신발|운동화|한정판/,
  디올: /명품|럭셔리|주얼리|귀금속|보석/,
  세탁특공대: /세탁|클리닝|청소|가사/,
  쏘카: /차량|자동차|렌터카|렌트카|모빌리티|교통|운송/,
  스타벅스: /카페|커피|음료|제과|베이커리|디저트/,
  아디다스: /스포츠|운동|패션|의류|신발|잡화/,
  요기요: /음식|배달|외식|식품|식당|푸드/,
  Apple: /전자기기|전자제품|스마트폰|컴퓨터|태블릿/,
  IKEA: /가구|인테리어|생활용품|주방|리빙/,
  쿠팡: /종합쇼핑|종합몰|로켓배송/,
  네이버: /포털|검색서비스|스마트스토어/,
  번개장터: /중고|개인간거래|오픈마켓/,
  노브랜드버거: /음식|배달|외식|식품|식당|버거|푸드/,
  넥슨: /게임|콘텐츠|엔터테인먼트/,
  네이버파이낸셜: /금융|핀테크|송금|결제/,
  오늘의집: /가구|인테리어|생활용품|주방|가전|리빙/,
};

export function selectCustomers(pg: keyof typeof customerCatalog, industry: string, selected?: readonly string[]): Customer[] {
  const allowed: readonly Customer[] = customerCatalog[pg];
  const valid = selected?.filter((name): name is Customer => allowed.some(customer => customer === name));
  if (valid?.length) return [...new Set(valid)].slice(0, 3);

  const key = industry.replace(/\s/g, '');
  const matches = allowed.filter(name => industries[name].test(key));
  return [...new Set([...matches, ...allowed])].slice(0, 3);
}
