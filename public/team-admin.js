import { el, field, form, panel, heading, muted, record, option, button, actionButton } from './ui.js';

const base = '/api/team-admin';
const names = { owner: '소유자', admin: '관리자', member: '멤버', client: '클라이언트' };
const states = { pending: '대기 중', accepted: '수락', expired: '만료', revoked: '철회' };
const statusNames = {
  draft: '초안',
  scheduled: '예약',
  published: '발행 완료',
  failed: '실패',
  template: '템플릿',
  pending_review: '검토 대기',
  pending_approval: '승인 대기',
  changes_requested: '수정 요청',
  awaiting_time: '예약 시각 대기',
};
const pick = (name, values) => el('select', { name }, ...values.map(([v, l]) => option(v, l)));
const input = (name, other = {}) => el('input', { name, required: true, ...other });
const confirmButton = (label, question, fn, ctx) =>
  actionButton(
    label,
    async () => {
      if (confirm(question)) await fn();
    },
    ctx.notify,
  );
const archiveTypes = {
  comments: '댓글',
  replies: '댓글 답변',
  messages: '대화',
  actions: '응답 내역',
  rules: '자동화 규칙',
  leads: '연락처',
  approval: '결재 기록',
};

export async function renderTeamAdmin(root, ctx) {
  const s = await ctx.api(base),
    manager = ['owner', 'admin'].includes(s.role),
    own = s.organization.owned;
  const api = (path, method, body) => ctx.api(base + path, { method, body });
  const reload = () => ctx.refreshWorkspace(ctx.workspaceId);
  const grid = el('div', { className: 'stack' });
  root.append(heading('팀 관리'), grid);
  grid.append(
    panel(el('h2', {}, s.organization.name), muted(ctx.workspace.name + ' · ' + names[s.role])),
  );
  if (s.role === 'client') return;
  if (own) {
    const organization = panel(
      el('h2', {}, '조직과 워크스페이스'),
      form(
        '조직 이름 저장',
        [field('조직 이름', input('name', { value: s.organization.name, maxLength: 80 }))],
        async (d) => {
          await api('/organization', 'PATCH', { name: d.get('name') });
          await reload();
        },
      ),
      form(
        '워크스페이스 만들기',
        [field('새 워크스페이스 이름', input('name', { maxLength: 80 }))],
        async (d) => {
          const { id } = await api('/workspaces', 'POST', { name: d.get('name') });
          await ctx.refreshWorkspace(id);
        },
      ),
    );
    const eligible = s.people.filter((p) => p.role !== 'client' && p.id !== s.userId);
    if (eligible.length)
      organization.append(
        form(
          '조직 소유권 이전',
          [
            field(
              '새 조직 소유자',
              pick(
                'userId',
                eligible.map((p) => [p.id, p.name + ' · ' + p.email]),
              ),
            ),
          ],
          async (d) => {
            if (!confirm('조직 전체의 소유권과 모든 워크스페이스 관리 권한을 이전할까요?')) return;
            await api('/organization/owner', 'PATCH', { userId: d.get('userId') });
            await reload();
          },
        ),
      );
    grid.append(organization);
  }
  const users = panel(el('h2', {}, '워크스페이스 구성원'));
  for (const person of s.people) {
    const allowed =
      manager &&
      person.id !== s.userId &&
      person.role !== 'owner' &&
      !person.organizationOwner &&
      (s.role === 'owner' || person.role !== 'admin');
    const row = el(
      'div',
      { className: 'record' },
      el(
        'div',
        {},
        el('strong', {}, person.name),
        el('small', {}, person.email + ' · ' + names[person.role]),
      ),
    );
    const controls = el('div', { className: 'actions' });
    row.append(controls);
    if (allowed) {
      const choices = s.role === 'owner' ? ['admin', 'member', 'client'] : ['member', 'client'];
      const role = pick(
        'role',
        choices.map((v) => [v, names[v]]),
      );
      role.value = person.role;
      role.setAttribute('aria-label', person.name + '의 역할');
      controls.append(
        role,
        actionButton(
          '역할 저장',
          async () => {
            await api('/members/' + person.id, 'PATCH', { role: role.value, expectedRole: person.role });
            await reload();
          },
          ctx.notify,
        ),
        confirmButton(
          '구성원 제거',
          person.name + ' 님의 워크스페이스 접근을 해제할까요?',
          async () => {
            await api('/members/' + person.id, 'DELETE', { expectedRole: person.role });
            await reload();
          },
          ctx,
        ),
      );
    }
    if (manager && person.role==='client') {
      const access=pick('rankAccess',[['none','접근 없음'],['view','조회'],['manage','키워드 관리']]);
      access.value=person.rankAccess; access.setAttribute('aria-label',person.name+'의 네이버 순위 권한');
      controls.append(access, actionButton('순위 권한 저장',async()=>{
        await api('/members/'+person.id+'/rank-access','PATCH',{access:access.value,expected:person.rankAccess});
        await reload();
      },ctx.notify));
    }
    if (s.role === 'owner' && ['member', 'admin'].includes(person.role))
      controls.append(
        confirmButton(
          '워크스페이스 소유권 이전',
          person.name + ' 님에게 워크스페이스 소유권을 이전할까요?',
          async () => {
            await api('/members/' + person.id + '/owner', 'PATCH', { expectedRole: person.role });
            await reload();
          },
          ctx,
        ),
      );
    users.append(row);
  }
  grid.append(users);
  if (!manager) return;
  const invitations = panel(el('h2', {}, '초대 관리'));
  const issued = el('output', { className: 'secret-output' });
  const list = el('div', { className: 'records' });
  const display = async (r) => {
    const latest = await ctx.api(base);
    issued.replaceChildren(el('a', { href: r.url }, r.url));
    if (r.mail)
      issued.prepend(
        r.mail === 'sent'
          ? '메일을 보냈습니다. '
          : r.mail === 'failed'
            ? '메일 발송에 실패했습니다. 링크를 직접 전달하세요. '
            : '메일 수신 여부를 확인하고 링크를 전달하세요. ',
      );
    invitationsList(latest.invitations);
  };
  const language = [
    ['ko', '한국어'],
    ['en', 'English'],
  ];
  if (own) {
    const fields = [
      field('초대 이메일', input('email', { type: 'email', maxLength: 254 })),
      field(
        '초대 역할',
        pick(
          'role',
          ['member', 'admin', 'client'].map((v) => [v, names[v]]),
        ),
      ),
      field('초대 언어', pick('language', language)),
    ];
    if (s.emailEnabled)
      fields.push(
        field('초대 메일 발송', el('input', { type: 'checkbox', name: 'sendEmail', checked: true })),
      );
    invitations.append(
      form('초대 만들기', fields, async (d) =>
        display(
          await api('/invites', 'POST', {
            email: d.get('email'),
            role: d.get('role'),
            language: d.get('language'),
            sendEmail: d.has('sendEmail'),
          }),
        ),
      ),
      issued,
    );
  }
  function invitationsList(rows) {
    list.replaceChildren();
    for (const i of rows) {
      const actions = [];
      if (own && ['pending', 'expired'].includes(i.state))
        actions.push(
          actionButton(
            '초대 재발급',
            async () =>
              display(
                await api('/invites/' + i.id + '/renew', 'POST', {
                  sendEmail: s.emailEnabled && !!i.email,
                }),
              ),
            ctx.notify,
          ),
          confirmButton(
            '초대 철회',
            '이 초대를 철회할까요?',
            async () => {
              await api('/invites/' + i.id, 'DELETE');
              await reload();
            },
            ctx,
          ),
        );
      list.append(
        record(
          i.email || '기존 공유 링크',
          names[i.role] +
            ' · ' +
            states[i.state] +
            ' · ' +
            new Date(i.expires).toLocaleDateString('ko-KR'),
          ...actions,
        ),
      );
    }
  }
  invitationsList(s.invitations);
  invitations.append(list);
  grid.append(invitations);
  const groups = panel(
    el('h2', {}, '소셜 계정 그룹'),
    form('그룹 만들기', [field('새 그룹 이름', input('name', { maxLength: 80 }))], async (d) => {
      await api('/groups', 'POST', { name: d.get('name') });
      await reload();
    }),
  );
  for (const g of s.groups)
    groups.append(
      form(
        '그룹 이름 저장',
        [field('그룹 이름', input('name', { value: g.name, maxLength: 80 }))],
        async (d) => {
          await api('/groups/' + g.id, 'PATCH', { name: d.get('name') });
          await reload();
        },
      ),
      confirmButton(
        g.name + ' 그룹 삭제',
        '그룹을 삭제할까요? 계정은 현재 워크스페이스에 남습니다.',
        async () => {
          await api('/groups/' + g.id, 'DELETE');
          await reload();
        },
        ctx,
      ),
    );
  grid.append(groups);
  for (const a of s.accounts) {
    const group = pick('group', [['', '그룹 없음'], ...s.groups.map((g) => [g.id, g.name])]);
    group.value = a.groupId ?? '';
    const block = panel(
      el('h3', {}, a.name + ' · ' + a.channel),
      form('계정 그룹 저장', [field('계정 그룹', group)], async (d) => {
        const groupId = d.get('group') || null;
        await api('/accounts/' + a.id + '/group', 'PATCH', { groupId });
        a.groupId = groupId;
        ctx.notify('계정 그룹을 저장했습니다.');
      }),
    );
    const destinations = s.areas.filter(
      (w) => w.id !== ctx.workspaceId && ['owner', 'admin'].includes(w.role),
    );
    if (own && destinations.length) {
      const area = pick(
          'destination',
          destinations.map((w) => [w.id, w.name]),
        ),
        summary = el('div', { className: 'stack' });
      area.onchange = () => summary.replaceChildren();
      block.append(
        form('이동할 내용 확인', [field('받는 워크스페이스', area)], async (d) => {
          const destination = d.get('destination'),
            p = await api('/accounts/' + a.id + '/preview', 'POST', { destination });
          const counts =
            Object.entries(p.counts)
              .map(([k, v]) => (statusNames[k] ?? k) + ' ' + v + '건')
              .join(' · ') || '게시물 0건';
          summary.replaceChildren(
            muted(
              counts +
                ' · 공유 게시물 ' +
                p.shared +
                '건 · 첨부 ' +
                p.files +
                '개 · 계정 페르소나 ' +
                p.personas +
                '개',
            ),
            muted(
              '여러 계정에 작성한 게시물은 선택한 계정의 원고만 이동합니다. 이전 팀의 대화와 결재 기록은 이곳에 보관합니다.',
            ),
            confirmButton(
              '계정 이동',
              a.name + ' 계정과 표시한 게시물을 이동할까요?',
              async () => {
                await api('/accounts/' + a.id + '/move', 'POST', { destination, revision: p.revision });
                await reload();
              },
              ctx,
            ),
          );
        }),
        summary,
      );
    }
    grid.append(block);
  }
  if (s.archives.length) {
    const archives = panel(el('h2', {}, '이동한 계정의 이전 기록'));
    for (const ar of s.archives) {
      const lines = el('div', { className: 'records' });
      let offset = 0;
      const more = actionButton(
        '기록 보기',
        async () => {
          const rows = await ctx.api(base + '/archives/' + ar.id + '?offset=' + offset);
          offset += rows.length;
          for (const r of rows) {
            const v = r.record;
            lines.append(
              record(
                archiveTypes[r.kind] ?? r.kind,
                [
                  v.label || v.author || v.name || v.email || v.action,
                  v.body || v.note || v.detail || v.post,
                ]
                  .filter(Boolean)
                  .join(' · ') ||
                  v.kind ||
                  v.state,
              ),
            );
          }
          if (!offset) lines.append(muted('보관된 대화가 없습니다.'));
          more.hidden = rows.length < 100;
          more.textContent = '더 보기';
        },
        ctx.notify,
      );
      archives.append(record(ar.accountName, new Date(ar.created).toLocaleString('ko-KR'), more), lines);
    }
    grid.append(archives);
  }
}
