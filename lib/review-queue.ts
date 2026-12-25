/**
 * 입점 심사 상태 묶음의 단일 출처. 목록, "다음 대기 건", 처리 가능 여부가 모두 여기를
 * 따라야 목록에 보이는 건과 실제로 처리할 수 있는 건이 어긋나지 않는다.
 */

/** 목록의 "처리 대기" 필터 값. */
export const REVIEW_OPEN_STATUS = 'open';
/** 아직 아무 결정도 내리지 않은 상태. 일괄 보완 요청도 이 상태만 받는다. */
export const REVIEW_OPEN_STATUSES = ['submitted', 'review_pending'] as const;
/** 운영자가 승인·반려·보완 요청을 할 수 있는 상태. 목록에 대기 일수를 보여 준다. */
export const REVIEW_WAITING_STATUSES = [...REVIEW_OPEN_STATUSES, 'needs_more_info'] as const;

export function isReviewOpen(status: string): status is (typeof REVIEW_OPEN_STATUSES)[number] {
  return (REVIEW_OPEN_STATUSES as readonly string[]).includes(status);
}

export function isReviewWaiting(status: string): status is (typeof REVIEW_WAITING_STATUSES)[number] {
  return (REVIEW_WAITING_STATUSES as readonly string[]).includes(status);
}
