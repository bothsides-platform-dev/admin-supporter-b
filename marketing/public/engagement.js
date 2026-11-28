import { appPath } from './app-path.js';
import {
  el,
  panel,
  heading,
  field,
  option,
  muted,
  record,
  button,
  actionButton,
  link,
  form,
} from './ui.js';

const types = { instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube', threads: 'Threads' };
const states = {
  queued: '전송 대기',
  sending: '전송 중',
  sent: '완료',
  unknown: '채널에서 결과 확인 필요',
  failed: '실패',
  expired: '답장 기한 만료',
  cancelled: '중지됨',
  checked: '확인 완료',
};
const actions = {
  hide: '댓글 숨김',
  public: '공개 답글',
  private: '댓글에 DM',
  dm: '자동 DM',
  manual: '직접 답장',
  email: '자료 이메일',
  follow: '팔로우 확인',
};
const date = (n) => new Date(n).toLocaleString('ko-KR');
const checkbox = (name, label, checked) =>
  el('label', {}, el('input', { name, type: 'checkbox', checked: !!checked }), ' ' + label);

export async function renderEngagement(root, ctx) {
  if (ctx.workspace?.role === 'client') {
    root.replaceChildren(heading('DM과 자동 응답'), muted('팀 멤버가 대화를 관리합니다.'));
    return;
  }
  const manager = ['owner', 'admin'].includes(ctx.workspace?.role);
  const api = (path = '', opts) => ctx.api('/api/engagement' + path, opts);
  const doButton = (label, fn) => actionButton(label, fn, ctx.notify);
  let data,
    page = 1,
    active = null,
    turn = 0,
    conversationTurn = 0;
  const conversation = el('div', {}),
    editor = el('div', {});
  function account(id) {
    return data.accounts.find((a) => a.id === id);
  }
  async function ruleForm(rule) {
    const media = await ctx.api('/api/media');
    const c = rule?.config || {};
    const input = (key, max, props = {}) =>
      el('input', { name: key, maxLength: max, value: c[key] || '', ...props });
    const area = (key, max) =>
      el('textarea', { name: key, maxLength: max, rows: 2, value: c[key] || '' });
    const picker = el(
      'select',
      { name: 'account', disabled: !!rule },
      ...data.accounts.map((a) => option(a.id, types[a.channel] + ' · ' + a.name)),
    );
    if (rule) picker.value = rule.account;
    const trigger = el(
      'select',
      { name: 'trigger' },
      option('comment', '게시물 댓글'),
      option('dm', '받은 DM'),
    );
    trigger.value = c.trigger || 'comment';
    const post = field('특정 게시물 ID (선택)', input('post', 512));
    const publicReply = field('공개 답글', area('publicReply', 1000));
    const hide = checkbox('hide', '일치한 댓글 숨기기', c.hide);
    const dm = field('보낼 DM', area('message', 1000));
    const linkField = field('버튼 링크 (선택)', input('link', 2000, { type: 'url' }));
    const title = field('버튼 이름', input('buttonTitle', 20));
    const track = checkbox('trackLink', '버튼 링크 클릭 수 집계', c.trackLink);
    const opening = field('오프닝 DM (선택)', area('openingText', 640));
    const follow = field('팔로우 확인 전 보낼 문구 (선택)', area('followPrompt', 640));
    const collect = checkbox('collectEmail', '이메일 주소를 받은 후 DM 보내기', c.collectEmail);
    const prompt = field('이메일 요청 문구', area('emailPrompt', 1000));
    const resource = checkbox('sendMail', '자료를 이메일로 보내기', !!c.mail);
    const subject = field(
      '메일 제목',
      el('input', { name: 'subject', maxLength: 180, value: c.mail?.subject || '' }),
    );
    const mailText = field(
      '메일 본문',
      el('textarea', { name: 'mailText', rows: 3, maxLength: 5000, value: c.mail?.text || '' }),
    );
    const replyTo = field(
      '답장 받을 이메일 (선택)',
      el('input', { name: 'replyTo', type: 'email', value: c.mail?.replyTo || '' }),
    );
    const resourceLink = field(
      '메일에 넣을 자료 링크',
      el('input', { name: 'resourceLink', type: 'url', value: c.mail?.link || '' }),
    );
    const documents = el(
      'select',
      { name: 'document' },
      option('', 'PDF 선택 (선택 사항)'),
      ...media
        .filter((m) => m.mime === 'application/pdf' && m.size <= 10 * 1024 * 1024)
        .map((m) => option(m.id, m.name)),
    );
    documents.value = c.mail?.document || '';
    const doc = field('첨부할 PDF', documents);
    const confirm = checkbox(
      'confirmMaterial',
      '이 게시물에서 답글로 신청한 사람에게 자료를 보낸다고 안내했습니다.',
      c.confirmMaterial,
    );
    const enabled = checkbox('enabled', '규칙 사용', rule ? rule.enabled : true);
    const words = input('keywords', 2100, { value: (c.keywords || []).join(', ') });
    function visible(node, on) {
      node.hidden = !on;
      node.querySelectorAll('input,textarea,select').forEach((n) => (n.disabled = !on));
    }
    function controls() {
      const channel = account(picker.value)?.channel;
      const polled = ['threads', 'youtube'].includes(channel);
      trigger.querySelector('option[value="dm"]').disabled = polled;
      if (polled) trigger.value = 'comment';
      const comment = trigger.value === 'comment',
        hiding = !polled && comment && hide.querySelector('input').checked;
      visible(post, comment);
      visible(hide, comment && !polled);
      visible(publicReply, comment && !hiding && channel !== 'threads');
      visible(dm, !hiding && !polled);
      visible(linkField, !hiding && !polled);
      visible(title, !hiding && !polled);
      const lead = !hiding && account(picker.value)?.channel === 'instagram';
      visible(track, !polled && !hiding);
      visible(opening, lead);
      visible(follow, lead);
      visible(collect, lead);
      const emailGate = lead && collect.querySelector('input').checked;
      visible(prompt, emailGate);
      visible(resource, emailGate);
      const mail = channel === 'threads' || (emailGate && resource.querySelector('input').checked);
      for (const node of [subject, mailText, replyTo, resourceLink, doc]) visible(node, mail);
      visible(confirm, channel === 'threads');
      words.required = channel !== 'threads';
      post.querySelector('input').required = polled;
    }
    for (const node of [picker, trigger, hide, collect, resource])
      node.addEventListener('change', controls);
    controls();
    const f = form(
      '규칙 저장',
      [
        field('규칙 이름', input('name', 100, { required: true, value: rule?.name || '' })),
        field('채널 계정', picker),
        field('감지할 이벤트', trigger),
        field('키워드 (쉼표로 구분)', words),
        post,
        hide,
        publicReply,
        dm,
        linkField,
        title,
        track,
        opening,
        follow,
        collect,
        prompt,
        resource,
        subject,
        mailText,
        replyTo,
        resourceLink,
        doc,
        confirm,
        enabled,
      ],
      async (values) => {
        const obj = Object.fromEntries(values);
        // Send empty values for controls that disappeared while editing an existing rule.
        for (const k of [
          'post',
          'publicReply',
          'message',
          'link',
          'buttonTitle',
          'emailPrompt',
          'openingText',
          'followPrompt',
        ])
          obj[k] ??= '';
        obj.keywords = obj.keywords
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean);
        obj.hide = values.has('hide');
        obj.collectEmail = values.has('collectEmail');
        obj.trackLink = values.has('trackLink');
        obj.enabled = values.has('enabled');
        obj.confirmMaterial = values.has('confirmMaterial');
        obj.mail = values.has('subject')
          ? {
              subject: obj.subject,
              text: obj.mailText,
              replyTo: obj.replyTo,
              link: obj.resourceLink,
              document: obj.document,
            }
          : null;
        await api(rule ? '/rules/' + rule.id : '/rules', { method: rule ? 'PATCH' : 'POST', body: obj });
        editor.replaceChildren();
        ctx.notify('규칙을 저장했습니다.');
        await load();
      },
    );
    f.classList.add('engagement-form');
    editor.replaceChildren(
      panel(
        el('h2', {}, rule ? '규칙 수정' : '새 자동 응답 규칙'),
        f,
        button('닫기', () => editor.replaceChildren()),
      ),
    );
    f.querySelector('input').focus();
  }
  async function openConversation(c, p = 1) {
    const n = ++conversationTurn;
    active = c;
    const params = new URLSearchParams({ account: c.account, person: c.person, page: p });
    const d = await api('/conversation?' + params);
    if (n !== conversationTurn) return;
    const history = d.history.map((row) =>
      record(
        row.kind === 'dm' ? '받은 DM' : '보낸 DM',
        row.body || '첨부 메시지',
        muted(date(row.stamp) + (row.state ? ' · ' + states[row.state] : '')),
      ),
    );
    const draft = el('textarea', { name: 'text', rows: 3, maxLength: 1000, required: true });
    let key = crypto.randomUUID();
    draft.addEventListener('input', () => (key = crypto.randomUUID()));
    conversation.replaceChildren(
      panel(
        el('h2', {}, c.person + ' 대화'),
        ...history,
        el(
          'div',
          { className: 'actions' },
          p > 1 ? doButton('최근 메시지', () => openConversation(c, p - 1)) : null,
          d.more ? doButton('이전 메시지', () => openConversation(c, p + 1)) : null,
        ),
        d.canReply
          ? form('답장 보내기', [field('답장 내용', draft)], async (f) => {
              await api('/reply/' + d.latest.id, {
                method: 'POST',
                body: { text: f.get('text'), requestId: key },
              });
              ctx.notify('답장을 전송 대기열에 추가했습니다.');
              await load();
            })
          : muted('새 메시지를 받으면 24시간 동안 답장할 수 있습니다.'),
      ),
    );
  }
  async function load() {
    const n = ++turn;
    const next = await api('?page=' + page);
    if (n !== turn) return;
    data = next;
    const accountsPanel = panel(
      el('h2', {}, '수신 계정'),
      ...(data.accounts.length
        ? data.accounts.map((a) => {
            const btn = manager
              ? doButton(a.enabled ? '수신 중지' : '수신 시작', async () => {
                  await api('/accounts/' + a.id, { method: 'POST', body: { enabled: !a.enabled } });
                  await load();
                })
              : null;
            if (btn) btn.disabled = !a.configured && !a.enabled;
            return record(
              types[a.channel] + ' · ' + a.name,
              a.enabled
                ? '수신 중'
                : a.configured
                  ? '수신 중지됨'
                  : ['youtube', 'threads'].includes(a.channel)
                    ? '댓글 동기화 설정 필요'
                    : 'Meta 웹훅 설정 필요',
              btn,
            );
          })
        : [
            muted(
              'DM은 Instagram과 Facebook에서, 댓글 규칙은 Instagram·Facebook·YouTube·Threads에서 사용할 수 있습니다.',
            ),
            link('채널 연결', 'accounts'),
          ]),
    );
    const rulesPanel = panel(
      el(
        'div',
        { className: 'view-head' },
        el('h2', {}, '자동 응답 규칙'),
        manager && data.accounts.length ? doButton('규칙 만들기', () => ruleForm(null)) : null,
      ),
      ...(data.rules.length
        ? data.rules.map((r) =>
            record(
              r.name,
              [
                account(r.account)?.name,
                r.enabled ? '사용 중' : '중지됨',
                r.config.keywords.join(', '),
                '처리 ' + r.sent + '건',
                '리드 ' + r.leads + '명',
                '읽음 ' + r.seen + '건',
                '버튼 클릭 ' + r.clicked + '건',
              ].join(' · '),
              manager ? doButton('수정', () => ruleForm(r)) : null,
              manager
                ? doButton(r.enabled ? '중지' : '사용', async () => {
                    await api('/rules/' + r.id, { method: 'PATCH', body: { enabled: !r.enabled } });
                    await load();
                  })
                : null,
            ),
          )
        : [muted('등록한 규칙이 없습니다.')]),
      data.accounts.some((a) => ['youtube', 'threads'].includes(a.channel))
        ? link('댓글 동기화 설정', 'inbox')
        : null,
      data.rules.length ? muted('여러 규칙에 일치하면 먼저 만든 규칙을 적용합니다.') : null,
      manager && data.rules.some((r) => r.config.collectEmail || r.leads)
        ? el(
            'a',
            {
              className: 'button',
              href: appPath('/api/engagement/leads.csv?workspace=') + encodeURIComponent(ctx.workspaceId),
              download: 'leads.csv',
            },
            '리드 CSV 다운로드',
          )
        : null,
    );
    const conversations = panel(
      el('div', { className: 'view-head' }, el('h2', {}, '받은 DM'), doButton('새로고침', load)),
      ...(data.conversations.length
        ? data.conversations.map((c) =>
            record(
              c.person,
              account(c.account)?.name + ' · ' + date(c.stamp),
              doButton('대화 열기', () => openConversation(c)),
            ),
          )
        : [muted('수신을 시작한 후 도착한 DM이 여기에 표시됩니다.')]),
      el(
        'div',
        { className: 'actions' },
        page > 1
          ? doButton('이전 대화 목록', async () => {
              page--;
              await load();
            })
          : null,
        data.more
          ? doButton('다음 대화 목록', async () => {
              page++;
              await load();
            })
          : null,
      ),
    );
    const log = panel(
      el('h2', {}, '최근 처리 결과'),
      ...(data.recent.length
        ? data.recent.map((r) =>
            record(
              (r.name || '직접 답장') + ' · ' + actions[r.kind],
              [r.accountName, states[r.state], r.detail, date(r.updated)].filter(Boolean).join(' · '),
              (manager || !r.name) && ['failed', 'unknown'].includes(r.state)
                ? doButton(r.state === 'unknown' ? '미전송 확인 후 재시도' : '재시도', async () => {
                    if (
                      r.state === 'unknown' &&
                      !window.confirm('원래 채널에서 이 메시지가 전송되지 않았음을 확인하셨나요?')
                    )
                      return;
                    await api('/actions/' + r.id + '/retry', {
                      method: 'POST',
                      body: { confirmedAbsent: r.state === 'unknown' },
                    });
                    await load();
                  })
                : null,
            ),
          )
        : [muted('아직 처리한 메시지가 없습니다.')]),
    );
    root.replaceChildren(
      heading('DM과 자동 응답'),
      el(
        'div',
        { className: 'stack' },
        accountsPanel,
        rulesPanel,
        editor,
        conversations,
        conversation,
        log,
      ),
    );
    if (active) await openConversation(active);
  }
  await load();
}
