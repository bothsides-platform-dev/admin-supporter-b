import { actionButton, el, muted, panel, record } from './ui.js';

const won = (n) => new Intl.NumberFormat('ko-KR', { style: 'currency', currency: 'KRW' }).format(n);
const day = (ms) =>
  new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(ms);

export function upgradeCard(q, b, post, refresh, notify) {
  const quoted = q.state === 'quoted';
  const box = panel(
    el('h3', {}, quoted ? '즉시 적용할 변경 견적' : '상향 결제 상태'),
    record(
      b.catalog[q.plan].name + ' · ' + (q.cycle === 'year' ? '연간' : '월간'),
      q.target
        ? '추가 팀원 ' +
            q.target.seats +
            '명 · 소셜 계정 ' +
            q.target.accounts +
            '개 · 워크스페이스 ' +
            q.target.spaces +
            '개' +
            (q.plan === 'rank' ? ' · 키워드 ' + q.target.blocks * 100 + '개' : '') +
            (q.target.captures ? ' · 전체 키워드 캡처' : '')
        : '',
    ),
    record('지금 청구할 금액', won(q.due)),
    record('남은 기존 결제 기간', day(q.effectiveAt) + ' ~ ' + day(q.previousEnd)),
    record('다음 결제일', day(q.nextAt)),
    record('다음 정기 상품 금액', won(b.pending?.at === q.nextAt ? b.pending.total : q.total)),
  );
  if (b.pending)
    box.append(
      muted(
        day(b.pending.at) + '에 예약한 ' + b.catalog[b.pending.spec.plan].name + ' 변경은 유지됩니다.',
      ),
    );
  if (quoted) box.append(muted('결제 후 새 플랜이나 좌석을 사용하면 청약철회가 제한될 수 있습니다.'));
  else if (q.needsReview)
    box.append(
      muted(
        '결제 제공자의 청구 내역과 승인 조건을 대조하고 있습니다. 영수증을 확인한 뒤 이 요청을 다시 확인하세요.',
      ),
    );
  else box.append(muted('결제 제공자가 결제를 확인하면 플랜과 좌석이 적용됩니다.'));
  if (q.paymentUrl)
    box.append(
      el(
        'a',
        { href: q.paymentUrl, target: '_blank', rel: 'noreferrer' },
        'Stripe에서 결제 인증 또는 결제 수단 변경',
      ),
    );
  box.append(
    actionButton(
      quoted ? won(q.due) + ' 결제 및 상향 승인' : '기존 결제 요청 확인',
      async () => {
        try {
          const result = await post('change', {
            quoteId: q.quoteId,
            requestId: q.quoteId,
            confirmedWon: q.due,
          });
          await refresh(
            result.state === 'paid'
              ? '결제를 확인하고 구독을 상향했습니다.'
              : result.state === 'closed'
                ? '결제 요청이 종료되었습니다.'
                : '결제 결과를 확인하고 있습니다.',
          );
        } catch (error) {
          await refresh(error.message);
        }
      },
      notify,
    ),
  );
  return box;
}
