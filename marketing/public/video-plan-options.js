// Shared by the scene planner form and its server validation.
export const planLanguages = [
  '한국어',
  '영어',
  '일본어',
  '중국어(간체)',
  '중국어(번체)',
  '스페인어',
  '독일어',
  '프랑스어',
  '포르투갈어',
  '이탈리아어',
  '네덜란드어',
];
export const planTypes = {
  info: ['정보·설명', '핵심 정보를 순서대로 쉽게 설명합니다'],
  list: ['리스트·순위·비교', '번호가 붙은 항목, 순위 또는 비교로 구성합니다'],
  story: ['사연·스토리', '상황, 전환, 결말이 있는 이야기로 구성합니다'],
  quote: ['글귀·감성', '장면마다 짧고 여운 있는 문장 하나를 보여 줍니다'],
  store: ['가게·제품 소개', '가게나 제품의 특징, 이용 방법과 방문 이유를 소개합니다'],
};
export const phrasePlaces = { any: '아무 곳', first: '첫 장면', last: '마지막 장면' };
// Posteady's CTA limits: Korean 32, Japanese and Chinese 26, other languages 70 characters.
export const ctaLimit = (language) =>
  language === '한국어' ? 32 : /^(일본어|중국어)/u.test(language) ? 26 : 70;
