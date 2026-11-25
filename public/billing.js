import { el, field, form, heading, muted, option, panel, record, actionButton } from './ui.js';
import { upgradeCard } from './billing-upgrades.js';

const won = (n) => new Intl.NumberFormat('ko-KR', { style: 'currency', currency: 'KRW' }).format(n);
const count = (n) => new Intl.NumberFormat('ko-KR').format(n);
const date = (ms) => new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium' }).format(ms);
const labels = {
  accounts: '소셜 계정',
  seats: '사용자',
  spaces: '워크스페이스',
  keywords: '순위 키워드',
};
const input = (name, props = {}) => el('input', { name, ...props });
const modes = { local: '로컬 운영', free: 'Free', trial: '무료 체험', paid: '유료 구독' };
export async function renderBilling(root, ctx, scope = 'organization') {
  const b = await ctx.api('/api/billing?scope=' + scope);
  if (!root.isConnected) return;
  const post = (op, body = {}) => ctx.api('/api/billing/' + op, { method: 'POST', body });
  async function refresh(msg) {
    root.replaceChildren();
    await renderBilling(root, ctx);
    if (msg) ctx.notify(msg);
  }
  const open = (url) => {
    location.assign(url);
  };
  const action = (label, fn) => actionButton(label, fn, ctx.notify);
  const title = (name) => el('h2', {}, name);
  const current = b.plan ? b.catalog[b.plan].name : modes[b.mode];
  root.append(
    heading('구독과 크레딧'),
    panel(
      title(b.organization + ' · ' + current),
      muted(
        b.mode === 'local'
          ? '이 조직은 기존 로컬 사용 설정을 유지합니다. 소유자가 체험이나 유료 구독을 시작하면 사용 한도와 크레딧이 적용됩니다.'
          : b.mode === 'trial'
            ? '카드 없이 시작한 체험이 ' +
              date(b.until) +
              '에 끝납니다. 원본과 완성 파일은 유료 구독 시 다운로드할 수 있습니다.'
            : b.mode === 'free'
              ? b.hadSubscription
                ? '유료 구독이 끝났습니다. 기존 자료는 보관됩니다.'
                : b.usedTrial
                  ? '무료 체험이 끝났습니다. 기존 자료는 보관됩니다.'
                  : '7일 무료 체험을 시작하거나 구독할 수 있습니다.'
              : (b.cycle === 'year' ? '연간' : '월간') +
                ' 결제 · ' +
                (b.cancelAt ? '구독 종료일 ' : '갱신일 ') +
                date(b.until),
      ),
      b.pending
        ? muted(
            date(b.pending.at) +
              '부터 ' +
              b.catalog[b.pending.spec.plan].name +
              ' · ' +
              won(b.pending.total) +
              ' 적용 예정',
          )
        : null,
      ...Object.entries(labels).map(([k, l]) =>
        record(l, count(b.counts[k]) + (b.limits ? ' / ' + count(b.limits[k]) : '')),
      ),
      record(
        '크레딧 잔액',
        count(b.balance.total) +
          '크레딧 · 이번 기간 ' +
          count(b.balance.monthly) +
          ' / 충전 ' +
          count(b.balance.purchased),
      ),
    ),
  );
  if (b.resourceUsage) {
    const usage = b.resourceUsage;
    const gb = (bytes) =>
      new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 3 }).format(bytes / 1e9) + ' GB';
    root.append(
      panel(
        title('미디어·구독 소스와 외부 API 사용량'),
        muted(
          '콘텐츠 구독 소스 ' +
            count(usage.sources) +
            (usage.sourceLimit === null ? '개' : ' / ' + count(usage.sourceLimit) + '개'),
        ),
        muted(
          '미디어 ' + gb(usage.bytes) + (usage.byteLimit === null ? '' : ' / ' + gb(usage.byteLimit)),
        ),
        muted(
          usage.callLimit === null
            ? b.mode === 'local'
              ? '로컬 운영 중에는 월간 호출 한도가 적용되지 않습니다.'
              : '외부 API와 MCP는 Creator 이상의 콘텐츠 플랜에서 이용할 수 있습니다.'
            : 'API·MCP 데이터 요청 ' +
                count(usage.calls) +
                ' / ' +
                count(usage.callLimit) +
                '회 · ' +
                date(usage.until) +
                '까지',
        ),
      ),
    );
  }
  const tier = panel(title('요금제'));
  for (const v of Object.values(b.catalog))
    tier.append(
      record(
        v.name,
        won(v.won) +
          (v.name === '네이버 순위 전용'
            ? ' / 키워드 100개·월'
            : ' / 월 · 소셜 계정 ' +
              v.accounts +
              '개 · 사용자 ' +
              v.seats +
              '명 · 워크스페이스 ' +
              v.spaces +
              '개 · 월 ' +
              count(v.credits) +
              '크레딧'),
      ),
    );
  tier.append(record('Custom', '인원·계정·크레딧은 별도 협의'));
  root.append(tier);
  if (b.owner) {
    if (!b.usedTrial && !b.hadSubscription && !b.hasSubscription) {
      const choose = el(
        'select',
        { name: 'plan' },
        ...Object.entries(b.catalog).map(([k, v]) => option(k, v.name)),
      );
      if (new URLSearchParams(location.search).get('plan') === 'rank') choose.value = 'rank';
      root.append(
        panel(
          title('7일 무료 체험'),
          muted(
            '조직당 한 번 이용할 수 있습니다. 체험용 AI 크레딧은 이 서버에서 ' +
              count(b.trialCredits) +
              '개로 설정했습니다.',
          ),
          form('이 조직에서 체험 시작', [field('체험할 플랜', choose)], async (values) => {
            if (confirm('이 조직에서 ' + choose.selectedOptions[0].text + ' 7일 체험을 시작할까요?')) {
              await post('trial', Object.fromEntries(values));
              await refresh('체험을 시작했습니다.');
            }
          }),
        ),
      );
    }
    const sub = panel(title('구독 관리'));
    if (!b.connected) sub.append(muted('결제 제공자 키가 설정되면 결제 창을 열 수 있습니다.'));
    for (const order of b.orders || [])
      sub.append(
        record(
          order.kind === 'credit' ? '진행 중인 충전' : '진행 중인 구독',
          date(order.created),
          action('결제 창 다시 열기', async () =>
            open((await post('continue-order', { orderId: order.id })).url),
          ),
          action('결제 결과 확인', async () => {
            await post('refresh', { orderId: order.id });
            await refresh('결제 제공자의 결과를 확인했습니다.');
          }),
          action('미결제 주문 닫기', async () => {
            if (confirm('미결제 주문을 닫을까요?')) {
              await post('close-order', { orderId: order.id });
              await refresh('주문을 닫았습니다.');
            }
          }),
        ),
      );
    if (b.connected && b.hasSubscription)
      sub.append(
        action('구독 상태 다시 확인', async () => {
          await post('refresh');
          await refresh('구독 상태를 갱신했습니다.');
        }),
      );
    if (b.connected) {
      const tier = el(
        'select',
        { name: 'plan' },
        ...Object.entries(b.catalog)
          .filter(([k]) => b.available.some((p) => p === k || p === k + '_year'))
          .map(([k, v]) => option(k, v.name)),
      );
      if (b.plan && [...tier.options].some((o) => o.value === b.plan)) tier.value = b.plan;
      if (
        !b.plan &&
        new URLSearchParams(location.search).get('plan') === 'rank' &&
        [...tier.options].some((o) => o.value === 'rank')
      )
        tier.value = 'rank';
      const cycle = el('select', { name: 'cycle' });
      const extra = Object.fromEntries(
        ['accounts', 'spaces', 'seats', 'blocks','captures'].map((k) => [
          k,
          input(k, {
            type: 'number',
            min: k === 'blocks' ? 1 : 0,
            max: k === 'blocks' ? 100 : k==='captures' ? 1 : 9999,
            value: b.extras[k] ?? (k === 'blocks' ? 1 : 0),
            required: true,
          }),
        ]),
      );
      function update() {
        const previous = cycle.value || b.cycle;
        cycle.replaceChildren(
          ...[
            ['month', '월간', ''],
            ['year', '연간', '_year'],
          ]
            .filter(([, , s]) => b.available.includes(tier.value + s))
            .map(([k, l]) => option(k, l)),
        );
        if ([...cycle.options].some((o) => o.value === previous)) cycle.value = previous;
        availability();
      }
      function availability() {
        for (const k of ['accounts', 'seats', 'spaces', 'blocks','captures']) {
          const disabled =
            k === 'blocks'
              ? tier.value !== 'rank'
              : !b.available.includes(k + (cycle.value === 'year' ? '_year' : '')) ||
                (tier.value === 'creator' && k === 'seats') ||
                (tier.value === 'rank' && k === 'accounts');
          extra[k].disabled = disabled;
        }
      }
      tier.addEventListener('change', update);
      cycle.addEventListener('change', availability);
      update();
      let attempt = {};
      const quoteBox = el('div', { 'aria-live': 'polite' });
      sub.addEventListener('input', () => quoteBox.replaceChildren());
      if (tier.options.length && !b.openUpgrade)
        sub.append(
          form(
            b.hasSubscription ? '구독 변경 금액 확인' : '구독 결제 창 열기',
            [
              field('플랜', tier),
              field('결제 주기', cycle),
              ...(!b.hasSubscription && !b.hadSubscription
                ? [
                    field(
                      '첫 결제 추천 코드 · 선택',
                      input('referralCode', {
                        value: b.referralCode || '',
                        readOnly: !!b.referralCode,
                        maxLength: 20,
                        placeholder: '첫 구독 결제 20% 할인',
                      }),
                    ),
                  ]
                : []),
              field('추가 소셜 계정 수', extra.accounts),
              field('추가 워크스페이스 수', extra.spaces),
              field('추가 팀원 수', extra.seats),
              field('키워드 100개 묶음 수', extra.blocks),
              ...(b.available.some((k) => k === 'captures' || k === 'captures_year')
                ? [field('전체 키워드 캡처 (1 사용, 0 해제)', extra.captures)]
                : []),
            ],
            async (values) => {
              const spec = Object.fromEntries(values);
              for (const k of Object.keys(extra)) if (k in spec) spec[k] = Number(spec[k]);
              const key = JSON.stringify(spec);
              if (attempt.key !== key) attempt = { key, id: crypto.randomUUID() };
              if (b.hasSubscription) {
                const q = await post('quote', spec);
                if (q.timing === 'now') {
                  quoteBox.replaceChildren(upgradeCard(q, b, post, refresh, ctx.notify));
                  return;
                }
                if (
                  confirm(
                    date(b.until) +
                      '부터 ' +
                      won(q.total) +
                      '을 ' +
                      (spec.cycle === 'year' ? '매년' : '매월') +
                      ' 결제하도록 변경할까요?',
                  )
                ) {
                  await post('change', { ...spec, requestId: attempt.id, confirmedWon: q.total });
                  await refresh('다음 갱신일에 변경됩니다.');
                }
              } else
                open(
                  (await post('checkout', { ...spec, kind: 'subscription', requestId: attempt.id })).url,
                );
            },
          ),
        );
      sub.append(quoteBox);
      if (b.openUpgrade) sub.append(upgradeCard(b.openUpgrade, b, post, refresh, ctx.notify));
      if (b.hasCustomer)
        sub.append(
          action('결제 수단·영수증 관리', async () =>
            open((await post('portal', { requestId: crypto.randomUUID() })).url),
          ),
        );
      if (b.pending)
        sub.append(
          action('예약한 변경 해제', async () => {
            await post('discard-change', { requestId: crypto.randomUUID() });
            await refresh('변경 예약을 해제했습니다.');
          }),
        );
      if (b.hasSubscription && !b.pending)
        sub.append(
          action(b.cancelAt ? '구독 취소 철회' : '갱신 시 구독 취소', async () => {
            if (
              confirm(b.cancelAt ? '구독을 다시 갱신할까요?' : date(b.until) + ' 이후 구독을 끝낼까요?')
            ) {
              await post(b.cancelAt ? 'resume' : 'cancel', { requestId: crypto.randomUUID() });
              await refresh('구독을 변경했습니다.');
            }
          }),
        );
      if (b.mode === 'paid' && b.available.includes(b.plan + '_credit')) {
        const unit = b.catalog[b.plan].creditWon;
        let attempt = {};
        sub.append(
          title('크레딧 충전'),
          muted(
            '1크레딧 ' +
              won(unit) +
              ' · 이번 기간 크레딧부터 사용합니다. 충전분은 다음 달로 이월되며 구독이 종료되면 소멸합니다.',
          ),
          form(
            '충전 결제 창 열기',
            [
              field(
                '충전할 크레딧',
                input('quantity', { type: 'number', min: 1, max: 999999, required: true }),
              ),
            ],
            async (values) => {
              const quantity = Number(values.get('quantity'));
              if (attempt.quantity !== quantity) attempt = { quantity, id: crypto.randomUUID() };
              open((await post('checkout', { kind: 'credit', quantity, requestId: attempt.id })).url);
            },
          ),
        );
      }
    }
    root.append(
      sub,
      panel(
        title('조직 청구 정보'),
        form(
          '청구 정보 저장',
          [
            ['company', '회사명'],
            ['number', '사업자등록번호'],
            ['representative', '대표자명'],
            ['email', '청구 이메일'],
            ['address', '주소'],
          ].map(([k, l]) =>
            field(
              l,
              input(k, {
                value: b.profile?.[k] || '',
                type: k === 'email' ? 'email' : 'text',
                maxLength: k === 'address' ? 300 : 160,
              }),
            ),
          ),
          async (values) => {
            await post('profile', Object.fromEntries(values));
            await refresh('청구 정보를 저장했습니다.');
          },
        ),
      ),
    );
    const bills = panel(title('결제 내역'));
    for (const r of b.invoices)
      bills.append(
        record(
          date(r.at),
          r.currency === 'KRW' ? won(r.amount) : r.amount + ' ' + r.currency,
          ...[
            [r.url, '영수증 보기'],
            [r.pdf, 'PDF 받기'],
          ]
            .filter(([u]) => u)
            .map(([href, l]) => el('a', { href, target: '_blank', rel: 'noreferrer' }, l)),
        ),
      );
    if (!b.invoices.length) bills.append(muted('확인된 결제가 없습니다.'));
    root.append(bills);
  }
  const history = panel(title(b.mine ? '내 크레딧 사용 내역' : '조직 크레딧 내역'));
  if (b.owner)
    history.append(
      action(b.mine ? '조직 사용량 보기' : '내 사용량 보기', async () => {
        root.replaceChildren();
        await renderBilling(root, ctx, b.mine ? 'organization' : 'mine');
      }),
    );
  if (b.stats) {
    history.append(
      record(
        '이번 기간 순사용량',
        count(b.stats.spent) +
          '크레딧 · 하루 평균 ' +
          count(b.stats.perDay) +
          ' · 기간 말 예상 ' +
          count(b.stats.estimated),
      ),
    );
    for (const [key, label] of [
      ['action', '기능별'],
      ['person', '멤버별'],
      ['account', '계정별'],
    ]) {
      if (b.stats.groups[key].length)
        history.append(
          el(
            'details',
            {},
            el('summary', {}, label + ' 사용량'),
            ...b.stats.groups[key].map((r) => record(r.name, count(r.cost) + '크레딧')),
          ),
        );
    }
  }
  for (const r of b.mine ? [] : b.grants)
    history.append(
      record(
        { monthly: '월 지급', trial: '체험 지급', purchase: '충전' }[r.kind],
        date(r.created) +
          ' · +' +
          count(r.amount) +
          '크레딧' +
          (r.expires ? ' · ' + date(r.expires) + ' 만료' : ''),
      ),
    );
  for (const r of b.refunds ?? []) {
    const detail =
      date(r.at) +
      ' · ' +
      won(r.refundedWon) +
      ' · 회수 대상 ' +
      count(r.revoked) +
      '크레딧 · 회수 ' +
      count(r.revoked - r.shortfall) +
      (r.shortfall
        ? ' · 사용·예약분 중 미회수 ' + count(r.shortfall) + '크레딧 (' + won(r.shortfallWon) + ')'
        : '');
    const journal = r.changes?.length
      ? el(
          'details',
          {},
          el('summary', {}, '환불 원장'),
          ...r.changes.map((c) =>
            el(
              'p',
              {},
              date(c.at) +
                ' · ' +
                {
                  refund: '환불 반영',
                  refund_reversal: '환불 취소',
                  reservation_return: '예약·작업 취소분 상계',
                }[c.reason] +
                ' · 잔액 변동 ' +
                (c.balance > 0 ? '+' : '') +
                count(c.balance) +
                ' · 미회수 변동 ' +
                (c.shortfall > 0 ? '+' : '') +
                count(c.shortfall),
            ),
          ),
        )
      : null;
    history.append(record('충전 환불', detail, journal));
  }
  for (const r of b.usage)
    history.append(
      record(
        r.action,
        date(r.created) +
          ' · ' +
          (r.cost < 0 ? '+' : '−') +
          Math.abs(r.cost) +
          '크레딧 · ' +
          r.workspace +
          ' · ' +
          (r.person || 'API') +
          (r.account ? ' · ' + r.account : ''),
      ),
    );
  if (!b.grants.length && !b.usage.length && !b.refunds?.length)
    history.append(muted('크레딧 내역이 없습니다.'));
  root.append(history);
}
