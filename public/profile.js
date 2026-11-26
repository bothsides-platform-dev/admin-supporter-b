import { el, heading, form, field, panel, muted, actionButton, option, link } from './ui.js';

export async function renderProfile(root, ctx) {
  const p = await ctx.api('/api/profile');
  const login = async (action, currentPassword) => {
    const { url } = await ctx.api('/api/login/google', {
      method: 'POST',
      body: { action, currentPassword },
    });
    location.assign(url);
  };
  const passwordField = (name, label, autofill) =>
    field(
      label,
      el('input', {
        name,
        type: 'password',
        autoComplete: autofill,
        required: true,
        minLength: autofill === 'new-password' ? 10 : 1,
        maxLength: 512,
      }),
    );
  const info = panel(
    el('h2', {}, '프로필'),
    muted(
      [p.email, p.joined ? '가입일 ' + new Date(p.joined).toLocaleDateString('ko-KR') : '']
        .filter(Boolean)
        .join(' · '),
    ),
    form(
      '이름 저장',
      [field('이름', el('input', { name: 'name', value: p.name, required: true, maxLength: 80 }))],
      async (data) => {
        await ctx.api('/api/profile', { method: 'PATCH', body: { name: data.get('name') } });
        ctx.notify('이름을 저장했습니다.');
        await ctx.refreshWorkspace();
      },
    ),
  );
  if (ctx.adminConsole) {
    root.replaceChildren(heading('내 계정'), info);
    return;
  }
  const passwords = panel(el('h2', {}, p.hasPassword ? '비밀번호 변경' : '이메일 로그인 추가'));
  if (p.hasPassword || p.recent) {
    passwords.append(
      form(
        p.hasPassword ? '비밀번호 변경' : '비밀번호 등록',
        [
          p.hasPassword ? passwordField('currentPassword', '현재 비밀번호', 'current-password') : null,
          passwordField('password', '새 비밀번호 (10자 이상)', 'new-password'),
        ],
        async (data) => {
          await ctx.api('/api/profile/password', { method: 'POST', body: Object.fromEntries(data) });
          ctx.notify('비밀번호를 저장하고 다른 기기의 세션을 종료했습니다.');
          await ctx.reload();
        },
      ),
    );
  } else passwords.append(actionButton('Google 계정 다시 확인', () => login('reauth'), ctx.notify));
  const google = panel(el('h2', {}, 'Google 로그인'));
  if (p.googleEmail) google.append(muted('연결 계정 · ' + p.googleEmail));
  else if (!p.googleEnabled)
    google.append(muted('서버에서 Google 로그인 앱을 설정하면 연결할 수 있습니다.'));
  else
    google.append(
      form(
        'Google 계정 연결',
        [passwordField('currentPassword', '연결 확인용 비밀번호', 'current-password')],
        (data) => login('link', data.get('currentPassword')),
      ),
    );
  const removal = panel(el('h2', {}, '계정 탈퇴'));
  const startRemoval = actionButton(
    '탈퇴 시작',
    () => {
      removal.replaceChildren(
        el('h2', {}, '계정 탈퇴'),
        form(
          '탈퇴 내용 확인하기',
          [
            field(
              '탈퇴 사유',
              el(
                'select',
                { name: 'reason', 'aria-label': '탈퇴 사유', required: true },
                option('', '사유 선택'),
                ...['이용 빈도가 낮음', '필요한 기능 부족', '다른 서비스 이용', '기타'].map((v) =>
                  option(v, v),
                ),
              ),
            ),
            field(
              '이유를 알려주세요',
              el('textarea', { name: 'feedback', required: true, maxLength: 2000, rows: 2 }),
            ),
          ],
          async (data) => {
            const plan = await ctx.api('/api/profile/removal');
            const choices = [];
            const review = plan.organizations.map((o) => {
              const box = el(
                'section',
                {},
                el('h3', {}, o.name),
                muted(
                  {
                    delete: '탈퇴하면 아래 워크스페이스의 예약을 취소하고 파일과 콘텐츠를 삭제합니다.',
                    transfer: '아래 워크스페이스와 콘텐츠를 새 소유자에게 넘깁니다.',
                    leave: '탈퇴 후에도 조직에서 아래 콘텐츠와 발행 예약을 관리합니다.',
                  }[o.action],
                ),
                ...o.spaces.map((w) =>
                  muted(
                    w.name +
                      ' · 계정 ' +
                      w.accounts +
                      '개 · 예약 ' +
                      w.scheduled +
                      '건 · 파일 ' +
                      w.files +
                      '개',
                  ),
                ),
              );
              if (o.action === 'transfer') {
                const select = el(
                  'select',
                  { required: true },
                  option('', '선택'),
                  ...o.successors.map((v) => option(v.id, v.name + ' · ' + v.email)),
                );
                choices.push([o.id, select]);
                box.append(field('새 조직 소유자', select));
                if (!o.successors.length)
                  box.append(
                    muted('조직과 팀 관리에서 소유권을 넘길 멤버를 추가하거나 역할을 변경하세요.'),
                    link('조직과 팀 관리', 'team'),
                  );
              }
              return box;
            });
            const confirm = form(
              '계정과 개인 데이터 삭제',
              [
                ...review,
                plan.unknownKeys && plan.organizations.some((o) => o.action !== 'delete')
                  ? muted(
                      '발급자 기록이 없는 이전 API 키가 있습니다. 공동 워크스페이스의 키는 팀과 API 키에서 확인하고 폐기할 수 있습니다.',
                    )
                  : null,
                muted(
                  '개인 로그인, 발급한 API 키, AI 앱 연결과 외부 미디어 연결을 삭제합니다. 탈퇴는 되돌릴 수 없습니다.',
                ),
                field(
                  '확인용 이메일',
                  el('input', { type: 'email', name: 'email', required: true, autoComplete: 'off' }),
                ),
                p.hasPassword
                  ? passwordField('currentPassword', '탈퇴 확인용 비밀번호', 'current-password')
                  : null,
              ],
              async (values) => {
                await ctx.api('/api/profile/removal/confirm', {
                  method: 'POST',
                  body: {
                    ...Object.fromEntries(data),
                    ...Object.fromEntries(values),
                    version: plan.version,
                    successors: Object.fromEntries(choices.map(([id, node]) => [id, node.value])),
                  },
                });
                await ctx.refreshWorkspace();
                ctx.navigate('home');
              },
            );
            removal.replaceChildren(el('h2', {}, '탈퇴할 때 처리할 데이터'), confirm);
          },
        ),
      );
    },
    ctx.notify,
  );
  removal.append(
    !p.hasPassword && !p.recent
      ? actionButton('탈퇴 전 Google 본인 확인', () => login('reauth'), ctx.notify)
      : startRemoval,
  );
  root.replaceChildren(
    heading('내 계정'),
    el('div', { className: 'stack' }, info, google, passwords, removal),
  );
}
