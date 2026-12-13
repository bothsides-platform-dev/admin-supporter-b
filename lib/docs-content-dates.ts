/**
 * 문서 사이트 글의 날짜 세 가지(docs README 기준):
 * - published: 최초 발행일. 이미 발행한 글은 docs 서버가 변경을 거부한다.
 * - updated: 실제 콘텐츠를 고친 날. sitemap lastmod에 쓰인다. published·reviewed보다 같거나 뒤여야 한다.
 * - reviewed: 출처와 본문을 실제로 대조한 날. 빌드·저장 날짜로 자동 갱신하지 않는다.
 *
 * 발행 버튼을 누를 때 화면이 날짜를 어떻게 채워 줄지 정한다. 반환값이 그대로 docs로 전송된다.
 */
export type ArticleDates = { published: string; updated: string; reviewed: string };

export function datesForPublish(dates: ArticleDates, context: { today: string; firstPublish: boolean }): ArticleDates {
  // TODO(사용자 결정): 발행 시 날짜 기본값 정책.
  // 지금은 편집자가 입력한 값을 그대로 보낸다(가장 보수적). 예를 들어
  // - 첫 발행이면 published를 오늘로 맞출지,
  // - updated가 오늘보다 이르면 오늘로 올릴지(본문을 고쳤다는 전제),
  // - reviewed는 절대 건드리지 않을지
  // 를 정해 여기서 구현한다. 날짜는 'YYYY-MM-DD' 문자열이라 문자열 비교가 곧 날짜 비교다.
  void context;
  return dates;
}
