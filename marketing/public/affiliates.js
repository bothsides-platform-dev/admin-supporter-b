import { actionButton, el, field, form, heading, muted, panel, record } from './ui.js';

const won = (n) => new Intl.NumberFormat('ko-KR').format(n) + '원';
const date = (n) =>
  new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeZone: 'Asia/Seoul' }).format(n);
const input = (name, props = {}) => el('input', { name, ...props });
export async function renderAffiliates(root, ctx, tab, page = 1) {
  const b = await ctx.api('/api/affiliate?page=' + page);
  if (!root.isConnected) return;
  const d = b.dashboard,
    dashboard = !!d && tab !== 'about';
  const open = (t, n = 1) => {
    root.replaceChildren();
    return renderAffiliates(root, ctx, t, n);
  };
  const submit = async (path, data) => {
    await ctx.api('/api/affiliate/' + path, { method: 'POST', body: data });
    await open('dashboard');
  };
  root.append(
    heading('제휴 프로그램'),
    el(
      'nav',
      { 'aria-label': '제휴 메뉴', className: 'actions' },
      actionButton('프로그램 안내', () => open('about'), ctx.notify),
      d ? actionButton('내 대시보드', () => open('dashboard'), ctx.notify) : null,
    ),
  );
  if (!dashboard) {
    const about = panel(
      el('h2', {}, '추천과 수수료'),
      muted(
        '추천 고객은 월간·연간 구독의 첫 결제를 20% 할인받습니다. 제휴 회원에게는 실제 구독료와 추가 좌석 결제액의 30%를 적립합니다.',
      ),
      muted(
        '링크 방문 후 60일 안에 가입하면 추천이 연결됩니다. 다른 기기에서 가입한 고객은 첫 결제 때 추천 코드를 입력할 수 있습니다.',
      ),
    );
    const details = el(
      'details',
      {},
      el('summary', {}, '제휴 프로그램 약관'),
      muted(
        '연간 결제 수수료는 12개월에 나누어 적립됩니다. 환불액은 적립금에서 차감됩니다. 해지를 예약하면 다음 회차부터 적립이 멈춥니다. 자발적 해지 뒤 재가입한 결제는 제외하며, 결제 실패 후 다시 구독한 경우에는 적립을 이어갑니다.',
      ),
      muted(
        '본인 또는 소속 조직을 추천해 적립하거나, 스팸·쿠폰 배포 사이트·허위 후기 등으로 홍보할 수 없습니다. 운영사 임직원은 참여할 수 없습니다. 정산 때 수취인과 자가 추천 여부를 확인합니다.',
      ),
      muted(
        '한국 시간 월말까지의 적립분은 다음 달 15일까지 Wise로 지급합니다. 결제 고객 2명과 정산액 10만 원을 충족하고 수취인 및 계좌 정보를 확인한 뒤 지급합니다. 미달액은 이월하며 소득 신고는 수취인이 담당합니다.',
      ),
    );
    about.append(details);
    if (!b.eligible) about.append(muted('클라이언트 계정에서는 프로그램 안내를 볼 수 있습니다.'));
    else if (!d)
      about.append(
        form(
          '동의하고 참여하기',
          [
            field(
              '추천 코드',
              input('code', {
                required: true,
                pattern: '[A-Za-z0-9]{4,20}',
                minLength: 4,
                maxLength: 20,
                placeholder: '영문·숫자 4~20자, 등록 후 변경 불가',
              }),
            ),
            field(
              '제휴 프로그램 약관과 참여 자격을 확인했습니다.',
              input('accepted', { required: true, type: 'checkbox' }),
            ),
          ],
          (v) => submit('join', { code: v.get('code'), accepted: v.has('accepted'), terms: b.terms }),
        ),
      );
    root.append(about);
    return;
  }
  const l = d.ledger;
  const copy = (label, value) =>
    record(
      label,
      value,
      actionButton(
        '복사',
        async () => {
          await navigator.clipboard.writeText(value);
          ctx.notify('복사했습니다.');
        },
        ctx.notify,
      ),
    );
  root.append(
    panel(
      el('h2', {}, '내 추천 링크와 코드'),
      copy('추천 코드', d.code),
      copy('기본 링크', d.base),
      copy('네이버 순위 플랜', d.base + '?plan=rank'),
      ...d.channels.map((c) => copy(c.label, d.base + '?channel=' + encodeURIComponent(c.id))),
      form(
        '채널 링크 만들기',
        [
          field(
            '채널 이름',
            input('label', {
              required: true,
              maxLength: 80,
              placeholder: '블로그, 인스타그램 프로필 등',
            }),
          ),
        ],
        (v) => submit('channels', { label: v.get('label') }),
      ),
    ),
  );
  root.append(
    panel(
      el('h2', {}, '추천 실적'),
      record(
        '추천 고객 ' + d.referred + '명',
        '현재 유료 고객 ' + d.active + '명 · 누적 적립 ' + won(l.accrued),
      ),
      record(
        '링크 방문 ' + d.visits + '회',
        '링크 가입 ' + d.signups + '명 · 체험 시작 ' + d.trials + '명 · 결제 고객 ' + d.paying + '명',
      ),
      muted(
        '체험 중 ' +
          d.trialing +
          '명 · 체험 종료 ' +
          d.trialEnded +
          '명 · 구독 종료 ' +
          d.churned +
          '명',
      ),
    ),
    panel(
      el('h2', {}, '방문 출처'),
      ...(d.sources.length
        ? d.sources.map((s) => record(s.channel + ' · ' + s.source, s.visits + '회'))
        : [muted('기록된 방문이 없습니다.')]),
    ),
  );
  root.append(
    panel(
      el('h2', {}, '다음 정산'),
      record(
        l.period + ' 마감 · ' + won(l.closed),
        date(l.dueBy) + '까지 · ' + (l.eligible ? '지급 대상' : '이월 또는 정산 정보 확인 대기'),
      ),
      muted(
        '마감일까지 결제한 고객 ' +
          l.customers +
          '명 · 첫 지급 기준 2명 · 최소 100,000원 · 누적 지급 ' +
          won(l.settled),
      ),
    ),
  );
  const r = d.recipient || {};
  root.append(
    panel(
      el('h2', {}, '정산 정보'),
      form(
        '정산 정보 저장',
        [
          field('수취인 이름', input('name', { value: r.name || '', required: true, maxLength: 100 })),
          field('정산 이메일', input('email', { type: 'email', value: r.email || '', required: true })),
          field(
            '거주 국가',
            input('country', { value: r.country || '', required: true, maxLength: 80 }),
          ),
        ],
        (v) => submit('recipient', Object.fromEntries(v)),
      ),
      muted(
        d.contact
          ? '계좌 정보는 정산 담당자 ' + d.contact + '에게 별도로 보내 주세요.'
          : '계좌 정보를 제출할 정산 담당자 이메일이 아직 설정되지 않았습니다.',
      ),
    ),
  );
  const status = {
    excluded: '적립 제외',
    refunded: '전액 환불',
    adjustment: '차기 정산에서 환수',
    paid: '지급 완료',
    accruing: '적립',
  };
  root.append(
    panel(
      el('h2', {}, '결제별 수수료'),
      ...(l.history.length
        ? l.history.map((h) =>
            record(
              date(h.at) + ' · ' + status[h.status],
              '결제 ' +
                won(h.paidWon) +
                ' · 적립 대상 ' +
                won(h.eligibleWon) +
                ' · 환불 ' +
                won(h.refundedWon) +
                ' · 적립 ' +
                won(h.earned) +
                ' (' +
                h.installments +
                '/' +
                h.months +
                '회) · 지급 ' +
                won(h.settled),
            ),
          )
        : [muted('적립된 결제 내역이 없습니다.')]),
      l.page > 1 ? actionButton('이전 결제 내역', () => open('dashboard', page - 1), ctx.notify) : null,
      l.more ? actionButton('다음 결제 내역', () => open('dashboard', page + 1), ctx.notify) : null,
    ),
    panel(
      el('h2', {}, '지급 내역'),
      ...(d.payouts.length
        ? d.payouts.map((p) => record(p.period + ' 마감 · ' + won(p.amount), date(p.at) + ' 지급 확인'))
        : [muted('지급 내역이 없습니다.')]),
    ),
  );
}
