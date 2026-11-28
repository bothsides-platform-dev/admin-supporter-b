import { appPath } from './app-path.js';
import { el, heading, button, field, option, muted } from './ui.js';

const names = {
  youtube: 'YouTube',
  instagram: 'Instagram',
  facebook: 'Facebook',
  threads: 'Threads',
  x: 'X',
};
const types = { comment: '댓글', dm: 'DM', mention: '멘션' };
const states = {
  sent: '답변함',
  failed: '전송 실패',
  unknown: '채널 확인 필요',
  sending: '전송 확인 중',
  received: '받은 메시지',
};
const when = (time) =>
  new Date(time).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' });

export async function renderInbox(root, ctx) {
  const { api, workspaceId, workspace } = ctx;
  const readonly = workspace?.role === 'client';
  const search = el('input', {
    type: 'search',
    placeholder: '본문, 작성자, 게시물 검색',
    'aria-label': '대화 검색',
  });
  const channel = el(
    'select',
    { 'aria-label': '채널' },
    option('', '모든 채널'),
    ...Object.entries(names).map(([k, name]) => option(k, name)),
  );
  const post = el('select', { 'aria-label': '게시물' }, option('', '모든 게시물'));
  const kind = el(
    'select',
    { 'aria-label': '대화 종류' },
    option('', '모든 대화'),
    ...Object.entries(types)
      .filter(([key]) => !readonly || key !== 'dm')
      .map(([key, label]) => option(key, label)),
  );
  const xControls = el('div', { className: 'ib-controls' });
  const xAccount = el('select', { 'aria-label': 'X 계정' });
  const state = el(
    'select',
    { 'aria-label': '처리 상태' },
    ...Object.entries({
      all: '전체 상태',
      unanswered: '미답변',
      answered: '답변함',
      resolved: '해결됨',
    }).map(([k, v]) => option(k, v)),
  );
  const list = el('section', { className: 'ib-list', 'aria-label': '댓글' });
  const editor = el('aside', { className: 'ib-detail', 'aria-label': '댓글 답변' });
  const report = el('p', { role: 'status', className: 'ib-status' });
  const sourcesInfo = el('div', { className: 'ib-info' });
  const pager = el('div', { className: 'ib-controls' });
  const exportLink = el('a', { className: 'button', download: 'inbox-comments.csv' }, 'CSV 다운로드');
  let page = 1,
    generation = 0,
    detailGeneration = 0,
    active = null,
    data,
    timer,
    searchTimer;
  const selected = new Set();
  function filters() {
    const params = new URLSearchParams({ page: String(page), state: state.value });
    if (channel.value) params.set('channel', channel.value);
    if (kind.value) params.set('kind', kind.value);
    if (search.value.trim()) params.set('q', search.value.trim());
    if (post.value) {
      const [acc, remote] = JSON.parse(post.value);
      params.set('accountId', acc);
      params.set('post', remote);
    }
    return params;
  }
  async function sync(enabled) {
    try {
      await api('/api/inbox/sync', { method: 'POST', body: { enabled } });
      report.textContent = enabled ? '댓글 동기화를 요청했습니다.' : '자동 동기화를 멈췄습니다.';
      await load();
    } catch (error) {
      report.textContent = error.message;
    }
  }
  const start = button('댓글 동기화', () => sync(true)),
    stop = button('자동 동기화 중지', () => sync(false));
  function xTools() {
    xControls.replaceChildren();
    if (readonly || !data.xAccounts?.length || (channel.value && channel.value !== 'x')) return;
    const selection = xAccount.value;
    xAccount.replaceChildren(...data.xAccounts.map((a) => option(a.id, a.name)));
    if (data.xAccounts.some((a) => a.id === selection)) xAccount.value = selection;
    const a = data.xAccounts.find((x) => x.id === xAccount.value);
    if (!a) return;
    const run = (label, action, disabled = false) => {
      const b = button(label, async () => {
        b.disabled = true;
        try {
          await action();
        } catch (error) {
          report.textContent = error.message;
        } finally {
          b.disabled = disabled;
        }
      });
      b.disabled = disabled;
      return b;
    };
    const refresh = (key) =>
      run(
        'X ' + types[key] + ' 새로고침',
        async () => {
          const r = await api('/api/inbox/refresh', {
            method: 'POST',
            body: { accountId: a.id, kind: key },
          });
          report.textContent =
            '새 ' + types[key] + ' ' + r.received + '건' + (r.pending ? ' · 추가 페이지 수집 중' : '');
          kind.value = key;
          channel.value = 'x';
          post.value = '';
          reset();
        },
        !data.configured,
      );
    xAccount.onchange = xTools;
    xControls.append(field('X 계정', xAccount), refresh('mention'));
    if (!data.dmAllowed) xControls.append(muted('X DM은 Pro 플랜부터 이용할 수 있습니다.'));
    else {
      if (a.dmConnected) xControls.append(refresh('dm'));
      xControls.append(
        run(
          a.dmConnected ? 'X DM 다시 연결' : 'X DM 연결',
          async () => {
            const { url } = await api('/api/accounts/x/connect', {
              method: 'POST',
              body: { dmAccount: a.id },
            });
            location.assign(url);
          },
          !data.configured,
        ),
      );
    }
  }
  const resolve = button('선택한 댓글 해결', async () => {
    try {
      await api('/api/inbox/resolve', { method: 'POST', body: { ids: [...selected], resolved: true } });
      selected.clear();
      await load();
    } catch (error) {
      report.textContent = error.message;
    }
  });
  const all = el('input', {
    type: 'checkbox',
    'aria-label': '현재 페이지 전체 선택',
    onchange: () => {
      for (const item of data?.items || []) {
        if (all.checked) selected.add(item.id);
        else selected.delete(item.id);
      }
      drawList();
    },
  });
  function drawList() {
    list.replaceChildren();
    resolve.disabled = !selected.size;
    all.checked = !!data.items.length && data.items.every((i) => selected.has(i.id));
    if (!data.items.length) {
      list.append(muted('조건에 맞는 대화가 없습니다.'));
      return;
    }
    for (const item of data.items) {
      const check = el('input', {
        type: 'checkbox',
        checked: selected.has(item.id),
        'aria-label': item.author + ' 댓글 선택',
        onchange: () => {
          if (check.checked) selected.add(item.id);
          else selected.delete(item.id);
          all.checked = data.items.every((i) => selected.has(i.id));
          resolve.disabled = !selected.size;
        },
      });
      const info = el(
        'button',
        {
          type: 'button',
          className: 'ib-item',
          onclick: () => open(item),
          'aria-pressed': String(active === item.id),
        },
        el(
          'span',
          { className: 'ib-byline' },
          item.author +
            ' · ' +
            names[item.channel] +
            ' ' +
            (types[item.kind] || '댓글') +
            ' · ' +
            when(item.created),
        ),
        el('strong', {}, item.body || '미디어 댓글'),
        el(
          'small',
          {},
          item.accountName +
            ' · ' +
            (item.title || '게시물') +
            ' · ' +
            (item.resolved ? '해결됨' : item.answered ? '답변함' : '미답변'),
        ),
      );
      list.append(el('article', {}, readonly ? null : check, info));
    }
  }
  async function open(item) {
    const version = ++detailGeneration;
    active = item.id;
    drawList();
    editor.replaceChildren();
    const history = el('div', { className: 'ib-history' });
    const draft = el('textarea', {
      rows: 4,
      maxLength: item.channel === 'threads' ? 500 : item.channel === 'instagram' ? 2200 : 10000,
    });
    let requestId = crypto.randomUUID();
    draft.addEventListener('input', () => {
      requestId = crypto.randomUUID();
    });
    const msg = el('p', { role: 'status', className: 'ib-status' }),
      candidates = el('div', { className: 'ib-candidates' });
    const suggest = button('AI 답글 3개 추천', async () => {
      suggest.disabled = true;
      msg.textContent = '답글을 작성하고 있습니다.';
      try {
        const { suggestions } = await api('/api/inbox/' + item.id + '/suggest', { method: 'POST' });
        candidates.replaceChildren(
          ...suggestions.map((text) =>
            button(text, () => {
              draft.value = text;
              requestId = crypto.randomUUID();
              draft.focus();
            }),
          ),
        );
        msg.textContent = '후보를 선택해 수정할 수 있습니다.';
      } catch (error) {
        msg.textContent = error.message;
      } finally {
        suggest.disabled = false;
      }
    });
    const send = button(
      item.kind === 'dm' ? 'DM 답장 보내기' : '채널에 답글 보내기',
      async () => {
        if (!draft.value.trim()) {
          msg.textContent = '보낼 답글을 입력하세요.';
          return;
        }
        send.disabled = true;
        try {
          await api('/api/inbox/' + item.id + '/reply', {
            method: 'POST',
            body: { text: draft.value, requestId },
          });
          draft.value = '';
          requestId = crypto.randomUUID();
          msg.textContent = '원래 채널에 답글을 보냈습니다.';
          await load();
          await loadHistory();
        } catch (error) {
          msg.textContent = error.message;
          await loadHistory();
        } finally {
          send.disabled = false;
        }
      },
      true,
    );
    async function loadHistory() {
      try {
        const rows = await api('/api/inbox/' + item.id + '/history');
        if (version !== detailGeneration) return;
        history.replaceChildren(
          ...rows.map((row) =>
            el(
              'div',
              {},
              el('small', {}, (states[row.status] || row.status) + ' · ' + when(row.created)),
              el('p', {}, row.body),
            ),
          ),
        );
        if (
          !readonly &&
          rows.some(
            (r) => r.status === 'unknown' || (r.status === 'sending' && r.created < Date.now() - 90000),
          )
        ) {
          history.append(
            button('원래 채널에 답글이 없는 것을 확인했어요', async () => {
              try {
                await api('/api/inbox/' + item.id + '/confirm', {
                  method: 'POST',
                  body: { absent: true },
                });
                await loadHistory();
              } catch (error) {
                msg.textContent = error.message;
              }
            }),
          );
        }
      } catch (error) {
        if (version === detailGeneration) msg.textContent = error.message;
      }
    }
    editor.append(
      el('small', {}, names[item.channel] + ' · ' + item.accountName),
      el('h2', {}, item.title || '게시물 댓글'),
      ...(item.kind === 'dm'
        ? []
        : [el('blockquote', {}, el('strong', {}, item.author), el('p', {}, item.body))]),
      history,
    );
    if (item.permalink)
      editor.append(
        el(
          'a',
          { href: item.permalink, target: '_blank', rel: 'noopener noreferrer' },
          '원본 멘션 열기',
        ),
      );
    if (!readonly) {
      const toggle = button(item.resolved ? '해결 다시 열기' : '해결로 표시', async () => {
        try {
          await api('/api/inbox/resolve', {
            method: 'POST',
            body: { ids: [item.id], resolved: !item.resolved },
          });
          item.resolved = !item.resolved;
          toggle.textContent = item.resolved ? '해결 다시 열기' : '해결로 표시';
          await load();
        } catch (error) {
          msg.textContent = error.message;
        }
      });
      editor.append(toggle);
      if (item.channel === 'x' && item.kind === 'mention')
        editor.append(muted('링크가 포함된 X 답글은 유료 플랜에서 20크레딧을 사용합니다.'));
      if (item.canReply)
        editor.append(
          field(item.kind === 'dm' ? 'DM 답장' : '답글', draft),
          el('div', { className: 'ib-controls' }, suggest, send),
          candidates,
        );
      else
        editor.append(
          muted(
            item.channel === 'instagram' && item.kind === 'mention'
              ? 'Instagram에서 원본 멘션을 확인하고 답장하세요.'
              : '채널에서 이 댓글의 답글을 허용하지 않습니다.',
          ),
        );
    }
    editor.append(msg);
    await loadHistory();
  }
  async function load() {
    const current = ++generation;
    clearTimeout(timer);
    try {
      const next = await api('/api/inbox?' + filters());
      if (current !== generation || !root.contains(list)) return;
      data = next;
      xTools();
      const selectedPost = post.value;
      post.replaceChildren(
        option('', '모든 게시물'),
        ...data.sources
          .filter((s) => (!channel.value || s.channel === channel.value) && !s.post.startsWith('@'))
          .map((s) =>
            option(JSON.stringify([s.accountId, s.post]), s.name + ' · ' + (s.title || s.post)),
          ),
      );
      post.value = selectedPost;
      const params = filters();
      params.set('workspace', workspaceId);
      params.delete('page');
      exportLink.href = appPath('/api/inbox/export?') + params;
      start.disabled = !data.configured;
      stop.hidden = !data.enabled;
      const last = Math.max(0, ...data.sources.map((s) => s.synced || 0));
      const errors = data.sources.filter((s) => s.error);
      sourcesInfo.replaceChildren(
        muted(
          !data.configured
            ? '서버에 SOCIAL_INBOX=1을 설정한 뒤 소셜 계정을 다시 연결하세요.'
            : data.enabled
              ? '동기화 켜짐 · 게시물 ' +
                data.sources.length +
                '개' +
                (last ? ' · 최근 수집 ' + when(last) : '')
              : '동기화를 켜면 연결된 계정의 댓글과 Threads 멘션을 가져옵니다.',
        ),
      );
      if (errors.length)
        sourcesInfo.append(
          el(
            'details',
            {},
            el('summary', {}, '동기화 오류 ' + errors.length + '개'),
            ...errors.map((s) => muted(s.name + ' · ' + (s.title || s.post) + ' · ' + s.error)),
          ),
        );
      if (kind.value === 'mention' && (!channel.value || channel.value === 'instagram'))
        sourcesInfo.append(
          muted(
            'Instagram 멘션은 동기화를 켜고 DM 및 수신 설정에서 계정 수신을 활성화한 뒤부터 표시됩니다.',
          ),
        );
      drawList();
      pager.replaceChildren();
      const pages = Math.max(1, Math.ceil(data.total / 50));
      if (page > pages) {
        page = pages;
        await load();
        return;
      }
      const prev = button('이전', () => {
          page--;
          selected.clear();
          load();
        }),
        more = button('다음', () => {
          page++;
          selected.clear();
          load();
        });
      prev.disabled = page <= 1;
      more.disabled = page >= pages;
      pager.append(el('span', {}, '대화 ' + data.total + '개 · ' + page + ' / ' + pages), prev, more);
      if (data.enabled || data.xAccounts?.length)
        timer = setTimeout(() => {
          if (list.isConnected) load();
        }, 12000);
    } catch (error) {
      if (current === generation) report.textContent = error.message;
    }
  }
  function reset() {
    page = 1;
    selected.clear();
    active = null;
    detailGeneration++;
    editor.replaceChildren(muted('댓글을 선택해 답변 내역을 확인하세요.'));
    load();
  }
  channel.addEventListener('change', () => {
    post.value = '';
    reset();
  });
  state.addEventListener('change', reset);
  kind.addEventListener('change', reset);
  post.addEventListener('change', reset);
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(reset, 170);
  });
  root.replaceChildren(
    el(
      'section',
      { className: 'inbox-page' },
      heading('소셜 인박스'),
      muted('댓글과 멘션, X DM을 확인하고 답장합니다.'),
      el(
        'div',
        { className: 'ib-controls' },
        readonly ? null : start,
        readonly ? null : stop,
        exportLink,
        readonly
          ? null
          : el('a', { className: 'button', href: '#engagement' }, 'Instagram·Facebook DM 및 수신 설정'),
      ),
      sourcesInfo,
      xControls,
      report,
      el('div', { className: 'ib-filters' }, kind, channel, post, state, search),
      readonly
        ? null
        : el(
            'div',
            { className: 'ib-controls' },
            el('label', {}, all, ' 현재 페이지 전체 선택'),
            resolve,
          ),
      el('div', { className: 'ib-grid' }, el('div', {}, list, pager), editor),
    ),
  );
  editor.append(muted('댓글을 선택해 답변 내역을 확인하세요.'));
  await load();
}
