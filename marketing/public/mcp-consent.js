import { appPath } from './app-path.js';
const byId = (id) => document.getElementById(id);
const login = byId('login'),
  consent = byId('consent'),
  message = byId('message');
const endpoint = location.pathname;
const select = consent.elements.workspaceId;
const permissions = byId('permissions');
const labels = {
  'workspace.read': '연결 계정, 게시물, 발행 결과와 성과 보기',
  'workspace.write': '초안과 카드뉴스 만들기, 게시물 예약 및 예약 취소',
};
let info;

async function request(url, data) {
  const response = await fetch(
    url,
    data
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }
      : {},
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '요청에 실패했습니다.');
  return result;
}
function selectWorkspace() {
  const readonly = info.workspaces.find((w) => w.id === select.value)?.role === 'client';
  for (const input of permissions.querySelectorAll('input')) {
    input.disabled = !select.value || (readonly && input.value === 'workspace.write');
    input.checked = !input.disabled;
  }
}
async function load() {
  info = await request(endpoint + '/info');
  byId('app').textContent =
    info.client + ' 앱이 접근을 요청했습니다. 승인 결과를 받을 주소는 ' + info.destination + '입니다.';
  login.hidden = Boolean(info.user);
  consent.hidden = !info.user;
  message.textContent = info.user ? '' : '워크스페이스 계정으로 로그인해 주세요.';
  if (!info.user) return;
  byId('account').textContent = '로그인 계정 · ' + info.user;
  select.replaceChildren(
    new Option('워크스페이스 선택', ''),
    ...info.workspaces.map((w) => new Option(w.name, w.id)),
  );
  permissions.replaceChildren(
    ...info.scopes.map((scope) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = scope;
      label.append(input, labels[scope]);
      return label;
    }),
  );
  selectWorkspace();
}
select.onchange = selectWorkspace;
async function submit(decision) {
  const scopes = [...permissions.querySelectorAll('input:checked')].map((input) => input.value);
  if (decision === 'approve' && !scopes.length) throw new Error('허용할 권한을 선택해 주세요.');
  const result = await request(endpoint, { decision, workspaceId: select.value, scopes });
  location.assign(result.redirect);
}
function action(form, fn) {
  return async (event) => {
    event.preventDefault();
    const buttons = [...form.querySelectorAll('button')];
    buttons.forEach((button) => {
      button.disabled = true;
    });
    try {
      await fn();
    } catch (error) {
      message.textContent = error.message;
    } finally {
      buttons.forEach((button) => {
        button.disabled = false;
      });
    }
  };
}
login.onsubmit = action(login, async () => {
  await request(appPath('/api/login'), Object.fromEntries(new FormData(login)));
  login.reset();
  await load();
});
consent.onsubmit = action(consent, () => submit('approve'));
byId('deny').onclick = action(consent, () => submit('deny'));
load().catch((error) => {
  message.textContent = error.message;
});
