import { appPath } from './app-path.js';
import { el, panel, heading, field, muted, form, actionButton, record, option } from './ui.js';

function check(name, label, checked) {
  return el('label', {}, el('input', { type: 'checkbox', name, checked }), ' ' + label);
}
function vapidBytes(s) {
  const b64 = s.replaceAll('-', '+').replaceAll('_', '/');
  return Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
}
async function deviceHash(sub) {
  if (!sub) return '';
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sub.endpoint));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}
export async function renderNotifications(root, { api, workspace, notify }) {
  const prefix = '/api/notifications';
  const say = (message) => {
    if (notify) notify(message);
    else status.textContent = message;
  };
  const status = el('p', { role: 'status' });
  let state = await api(prefix);
  async function load() {
    state = await api(prefix);
    await view();
  }
  async function view() {
    const p = state.preferences,
      w = state.workspace;
    const times = el(
      'select',
      { name: 'frequency' },
      option('quarter', '15분마다'),
      option('hour', '1시간마다'),
      option('daily', '하루 한 번 · 오전 9시 (한국 시간)'),
    );
    times.value = p.frequency;
    const accounts = el(
      'div',
      { className: 'stack' },
      ...state.accounts.map((a) =>
        check('account:' + a.id, a.name + ' · ' + a.channel, w.accounts.includes(a.id)),
      ),
    );
    const all = check('all', '연결 계정 전체 받기', w.all);
    accounts.hidden = w.all;
    all.querySelector('input').onchange = (e) => {
      accounts.hidden = e.target.checked;
    };
    const settings = form(
      '내 알림 설정 저장',
      [
        el('h2', {}, '개인 알림 방법'),
        check('email', '이메일 요약 받기', p.email.on),
        muted(state.email + (state.mailConfigured ? '' : ' · 서버의 메일 발신 설정이 필요합니다.')),
        field('이메일 주기', times),
        check('approvalMail','콘텐츠 검토·승인 이메일 받기 (15분 요약)',p.approvalMail!==false),
        check('email-comment', '이메일로 새 댓글 받기', p.email.comment),
        check('email-dm', '이메일로 새 DM 받기', p.email.dm),
        check('push', '웹 푸시 받기', p.push.on),
        check('push-comment', '푸시로 새 댓글 받기', p.push.comment),
        check('push-dm', '푸시로 새 DM 받기', p.push.dm),
        muted('푸시는 워크스페이스별로 1분 동안 모아 등록한 기기로 보냅니다.'),
        el('h2', {}, workspace?.name || '현재 워크스페이스'),
        check('workspace', '이 워크스페이스의 댓글·DM 받기', w.on),
        all,
        accounts,
      ],
      async (fd) => {
        const subset = (key) => ({
          on: fd.has(key),
          comment: fd.has(key + '-comment'),
          dm: fd.has(key + '-dm'),
        });
        state = await api(prefix, {
          method: 'PUT',
          body: {
            frequency: fd.get('frequency'), approvalMail:fd.has('approvalMail'),
            email: subset('email'),
            push: subset('push'),
            workspace: {
              on: fd.has('workspace'),
              all: fd.has('all'),
              accounts: state.accounts.filter((a) => fd.has('account:' + a.id)).map((a) => a.id),
            },
          },
        });
        say('개인 알림 설정을 저장했습니다.');
        await view();
      },
    );
    const supported =
      'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
    let local = null;
    if (supported) {
      try {
        const registration = await navigator.serviceWorker.getRegistration('/');
        local = await registration?.pushManager.getSubscription();
      } catch {}
    }
    const currentHash = await deviceHash(local);
    const label = el('input', { maxLength: 80, placeholder: '예: 회사 노트북' });
    const devices = panel(
      el('h2', {}, '등록 기기'),
      ...state.devices.map((d) =>
        record(
          d.label + (d.hash === currentHash ? ' · 이 기기' : ''),
          new Date(d.created).toLocaleDateString('ko-KR'),
          actionButton(
            '기기 등록 해제',
            async () => {
              await api(prefix + '/devices/' + d.id, { method: 'DELETE' });
              if (d.hash === currentHash && local) await local.unsubscribe();
              say('기기 등록을 해제했습니다.');
              await load();
            },
            say,
          ),
        ),
      ),
    );
    if (!state.devices.length) devices.append(muted('등록된 기기가 없습니다.'));
    if (!state.publicKey || !supported)
      devices.append(
        muted(
          !state.publicKey
            ? '서버에 웹 푸시 키를 설정하면 기기를 등록할 수 있습니다.'
            : '이 브라우저에서 웹 푸시를 사용할 수 없습니다. iPhone과 iPad에서는 Safari로 홈 화면에 앱을 추가해 여세요.',
        ),
      );
    else {
      devices.append(
        field('이 기기 이름', label),
        actionButton(
          '이 기기에서 받기',
          async () => {
            if (!label.value.trim()) throw new Error('등록할 기기의 이름을 입력하세요.');
            const permission = await Notification.requestPermission();
            if (permission !== 'granted')
              throw new Error('브라우저의 사이트 설정에서 알림을 허용해 주세요.');
            await navigator.serviceWorker.register(appPath('/sw.js'), { type: 'module' });
            const reg = await navigator.serviceWorker.ready;
            const sub =
              (await reg.pushManager.getSubscription()) ||
              (await reg.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: vapidBytes(state.publicKey),
              }));
            await api(prefix + '/devices', {
              method: 'POST',
              body: { label: label.value.trim(), subscription: sub.toJSON() },
            });
            say('이 기기를 등록했습니다.');
            await load();
          },
          say,
        ),
      );
      if (local && !state.devices.some((d) => d.hash === currentHash))
        devices.append(
          actionButton(
            '이 브라우저의 이전 구독 해제',
            async () => {
              await local.unsubscribe();
              await load();
            },
            say,
          ),
        );
    }
    const sections = [heading('알림 설정'), panel(settings), devices];
    if (state.manager) {
      const address = el('input', {
        type: 'email',
        name: 'email',
        value: state.shared?.pending || state.shared?.active || '',
        maxLength: 254,
      });
      const team = form(
        '공용 주소 저장',
        [
          el('h2', {}, '워크스페이스 공용 이메일'),
          muted(
            '신규 주소는 확인 메일의 버튼을 누르면 적용됩니다. 적용 후 댓글·DM 요약, 검토·승인, 계정 재연결과 발행 실패 메일을 이 주소로 보냅니다.',
          ),
          field('알림 받을 공용 이메일', address),
          check('allManaged', '내가 관리하는 모든 워크스페이스에 적용', false),
          muted(
            state.shared?.pending
              ? '확인 대기 · ' + state.shared.pending
              : state.shared?.active
                ? '사용 중 · ' + state.shared.active
                : '개인 주소로 발송',
          ),
        ],
        async (fd) => {
          state = await api(prefix + '/shared', {
            method: 'PUT',
            body: { email: fd.get('email'), allManaged: fd.has('allManaged') },
          });
          say('공용 메일 설정을 저장했습니다.');
          await view();
        },
      );
      sections.push(panel(team));
    }
    sections.push(status);
    root.replaceChildren(...sections);
  }
  await view();
}
