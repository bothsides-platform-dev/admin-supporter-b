import { el, heading, panel, field, option, button, form, muted, actionButton, themeColor } from './ui.js';

const names = { threads: 'Threads', instagram: 'Instagram' };
const formats = {
  text: '텍스트',
  image: '사진',
  video: '영상',
  carousel: '캐러셀',
  audio: '오디오',
  other: '기타',
};
const colors = ['#246955', '#a5442d', '#5459a3', '#8c3877', '#1d6b89', '#7c5b27'];
const n = (value) => (value == null ? '—' : new Intl.NumberFormat('ko-KR').format(value));
const stamp = (value) =>
  value == null
    ? '—'
    : new Date(value).toLocaleString('ko-KR', {
        timeZone: 'Asia/Seoul',
        dateStyle: 'short',
        timeStyle: 'short',
      });
function select(entries, current, name) {
  const s = el(
    'select',
    { name },
    entries.map(([value, label]) => option(value, label)),
  );
  s.value = current;
  return s;
}
function table(headers, rows) {
  const h = el(
    'thead',
    {},
    el(
      'tr',
      {},
      headers.map((s) => el('th', { scope: 'col' }, s)),
    ),
  );
  const b = el(
    'tbody',
    {},
    rows.map((row) =>
      el(
        'tr',
        {},
        row.map((cell) => el('td', {}, cell)),
      ),
    ),
  );
  return el('div', { className: 'cp-scroll' }, el('table', {}, h, b));
}
function trend(history, rows) {
  const points = history.filter((p) => p.profile.metrics.followers != null);
  if (!points.length) return muted('선택한 기간에 수집한 팔로워 수가 없습니다.');
  const label = (id) => '@' + rows.find((r) => r.id === id).username;
  const series = rows.filter((r) => points.some((p) => p.target === r.id));
  const canvas = el('canvas', {
    width: 960,
    height: 210,
    role: 'img',
    'aria-label': '기간별 팔로워 추세. 아래 날짜별 수치에서 값을 확인할 수 있습니다.',
  });
  const g = canvas.getContext('2d'),
    days = [...new Set(points.map((r) => r.day))].sort();
  let min = Infinity,
    max = -Infinity;
  for (const p of points) {
    min = Math.min(min, p.profile.metrics.followers);
    max = Math.max(max, p.profile.metrics.followers);
  }
  const start = Date.parse(days[0]),
    end = Date.parse(days.at(-1));
  const x = (s) => (start === end ? 490 : 85 + ((Date.parse(s) - start) / (end - start)) * 825);
  const y = (v) => (min === max ? 90 : 160 - ((v - min) / (max - min)) * 138);
  g.font = '15px system-ui';
  g.fillStyle = themeColor('muted');
  for (const v of new Set([min, Math.round((min + max) / 2), max])) {
    g.fillText(n(v), 4, y(v) + 5);
    g.strokeStyle = themeColor('line');
    g.beginPath();
    g.moveTo(80, y(v));
    g.lineTo(924, y(v));
    g.stroke();
  }
  g.fillText(days[0], 75, 195);
  if (start !== end) g.fillText(days.at(-1), 850, 195);
  const legend = el('div', { className: 'cp-legend' });
  series.forEach((s, index) => {
    const color = colors[index % colors.length],
      seriesPoints = points.filter((p) => p.target === s.id);
    g.strokeStyle = g.fillStyle = color;
    g.lineWidth = 3;
    g.beginPath();
    seriesPoints.forEach((p, i) =>
      i
        ? g.lineTo(x(p.day), y(p.profile.metrics.followers))
        : g.moveTo(x(p.day), y(p.profile.metrics.followers)),
    );
    g.stroke();
    for (const p of seriesPoints) {
      g.beginPath();
      g.arc(x(p.day), y(p.profile.metrics.followers), 3, 0, Math.PI * 2);
      g.fill();
    }
    const chip = el('span', {}, names[s.channel] + ' ' + label(s.id));
    chip.style.borderColor = color;
    legend.append(chip);
  });
  return el(
    'div',
    {},
    canvas,
    legend,
    el(
      'details',
      {},
      el('summary', {}, '날짜별 수치'),
      table(
        ['날짜', '계정', '팔로워'],
        points.map((p) => [p.day, label(p.target), n(p.profile.metrics.followers)]),
      ),
    ),
  );
}
function download(file) {
  const url = URL.createObjectURL(
    new Blob([Uint8Array.from(atob(file.base64), (s) => s.charCodeAt(0))], { type: file.mime }),
  );
  const a = el('a', { href: url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
export async function renderCompetitors(root, ctx) {
  const { api, notify, openSource } = ctx,
    canEdit = ctx.workspace?.role !== 'client';
  let result,
    editing = null,
    grid = false,
    sequence = 0,
    preview = null;
  const filters = { from: '', to: '', id: '', tag: '', scope: '', format: '', sort: 'recent', page: 1 };
  const send = (path, body, method = 'POST') => api('/api/competitors' + path, { method, body });
  const act = (label, task) => actionButton(label, task, notify);
  const query = () => new URLSearchParams(Object.entries(filters).filter(([, v]) => v !== ''));
  async function refresh() {
    const seq = ++sequence;
    const latest = await api('/api/competitors?' + query());
    if (seq !== sequence || !root.isConnected) return;
    result = latest;
    filters.from = result.from;
    filters.to = result.to;
    draw();
  }
  const accountOptions = (channel) =>
    result.accounts
      .filter((a) => !channel || a.channel === channel)
      .map((a) => [a.id, (names[a.channel] || a.channel) + ' · ' + a.name]);
  function tagInputs(selected) {
    const fieldset = el('fieldset', { className: 'cp-tags' }, el('legend', {}, '태그 (최대 3개)'));
    for (const t of result.tags) {
      const box = el('input', {
        type: 'checkbox',
        name: 'tags',
        value: t.id,
        checked: selected.includes(t.id),
      });
      fieldset.append(el('label', {}, box, t.name));
    }
    if (!result.tags.length) fieldset.append(muted('태그 관리에서 태그를 만들 수 있습니다.'));
    return fieldset;
  }
  function settingsForm(previewOrTarget, source, save, initial) {
    const scope = select(
      [['', '모든 계정과 공유'], ...accountOptions()],
      initial?.scopeId || '',
      'scopeId',
    );
    const fields = [field('표시 범위', scope), tagInputs(initial?.tags || [])];
    if (initial) {
      const entries = accountOptions(initial.channel);
      const s = select(entries, source, 'sourceId');
      fields.unshift(field('조회에 쓸 연결 계정', s));
    }
    return form(save, fields, async (fd) => {
      const data = { scopeId: fd.get('scopeId'), tags: fd.getAll('tags') };
      if (initial) {
        data.sourceId = fd.get('sourceId');
        await send('/' + initial.id, data, 'PATCH');
        editing = null;
      } else {
        await send('', { ...data, token: previewOrTarget.token });
        preview = null;
      }
      await refresh();
    });
  }
  function addForm() {
    const box = el('details', { open: Boolean(preview) }, el('summary', {}, '경쟁 계정 추가'));
    const connectedChannels = Object.keys(names).filter(
      (c) =>
        result.accounts.some((a) => a.channel === c) &&
        (c === 'threads' ? result.threadsEnabled : result.instagramEnabled),
    );
    if (!connectedChannels.length) {
      box.append(
        muted(
          '앱의 경쟁사 검색 권한을 설정하고 Threads 또는 Instagram 계정을 연결하면 공개 계정을 검색할 수 있습니다.',
        ),
      );
      return box;
    }
    const channel = select(
      connectedChannels.map((c) => [c, names[c]]),
      connectedChannels[0],
      'channel',
    );
    const source = select(
      accountOptions(channel.value),
      accountOptions(channel.value)[0][0],
      'sourceId',
    );
    channel.onchange = () =>
      source.replaceChildren(...accountOptions(channel.value).map(([v, k]) => option(v, k)));
    const username = el('input', {
      name: 'username',
      required: true,
      maxLength: 31,
      placeholder: '@사용자명',
    });
    const f = form(
      '공개 계정 검색',
      [field('검색 채널', channel), field('조회에 쓸 연결 계정', source), field('사용자명', username)],
      async (fd) => {
        preview = null;
        const found = await send('/lookup', Object.fromEntries(fd));
        preview = { ...found, channel: channel.value };
        draw();
        root.querySelector('.cp-preview')?.scrollIntoView({ block: 'nearest' });
      },
    );
    box.append(f);
    if (preview)
      box.append(
        el(
          'div',
          { className: 'cp-preview' },
          el('strong', {}, '@' + preview.profile.username + ' · ' + preview.profile.name),
          muted(
            '팔로워 ' +
              n(preview.profile.metrics.followers) +
              ' · 최근 게시물 ' +
              n(preview.count) +
              '개',
          ),
          settingsForm(preview, null, '경쟁 계정 등록'),
        ),
      );
    return box;
  }
  function tagForm(t) {
    const color = el('input', { type: 'color', name: 'color', value: t?.color || '#286855' });
    return form(
      t ? '태그 변경' : '태그 만들기',
      [
        field(
          '태그 이름',
          el('input', { name: 'name', required: true, maxLength: 40, value: t?.name || '' }),
        ),
        field('태그 색', color),
      ],
      async (fd) => {
        await send('/tags' + (t ? '/' + t.id : ''), Object.fromEntries(fd), t ? 'PATCH' : 'POST');
        await refresh();
      },
    );
  }
  function tagsPanel() {
    const box = el('details', {}, el('summary', {}, '태그 관리'), tagForm());
    for (const t of result.tags)
      box.append(
        el(
          'details',
          {},
          el('summary', {}, t.name),
          tagForm(t),
          act('태그 삭제', async () => {
            if (!confirm('이 태그를 삭제할까요?')) return;
            await send('/tags/' + t.id, {}, 'DELETE');
            if (filters.tag === t.id) filters.tag = '';
            await refresh();
          }),
        ),
      );
    return box;
  }
  function filterPanel() {
    const controls = [
      field(
        '수집 시작일',
        el('input', { name: 'from', type: 'date', required: true, value: filters.from }),
      ),
      field('수집 종료일', el('input', { name: 'to', type: 'date', required: true, value: filters.to })),
      field(
        '경쟁 계정',
        select(
          [
            ['', '전체 경쟁 계정'],
            ...result.targets.map((t) => [t.id, names[t.channel] + ' @' + t.username]),
          ],
          filters.id,
          'id',
        ),
      ),
      field(
        '태그 필터',
        select([['', '모든 태그'], ...result.tags.map((t) => [t.id, t.name])], filters.tag, 'tag'),
      ),
      field('내 계정', select([['', '모든 범위'], ...accountOptions()], filters.scope, 'scope')),
      field(
        '게시물 형식',
        select([['', '전체 형식'], ...Object.entries(formats)], filters.format, 'format'),
      ),
      field(
        '게시물 정렬',
        select(
          [
            ['recent', '최근 게시일'],
            ['views', '조회 많은 순'],
            ['likes', '좋아요 많은 순'],
            ['comments', '댓글 많은 순'],
          ],
          filters.sort,
          'sort',
        ),
      ),
    ];
    const f = form('필터 적용', controls, async (fd) => {
      Object.assign(filters, Object.fromEntries(fd), { page: 1 });
      await refresh();
    });
    f.classList.add('cp-filters');
    return f;
  }
  function namesFor(t) {
    const id = new Set(t.tags);
    return result.tags
      .filter((tag) => id.has(tag.id))
      .map((tag) => {
        const span = el('span', {}, tag.name);
        span.style.borderColor = tag.color;
        return span;
      });
  }
  function profiles() {
    if (!result.rows.length)
      return muted(
        result.targets.length ? '필터에 맞는 경쟁 계정이 없습니다.' : '등록한 경쟁 계정이 없습니다.',
      );
    return table(
      [
        '경쟁 계정',
        '팔로워',
        '기간 변화',
        '프로필 게시물 수',
        '7일 조회',
        '7일 좋아요',
        '7일 답글',
        '7일 재게시',
        '7일 인용',
        '수집 시각',
        '관리',
      ],
      result.rows.map((t) => {
        const p = t.last?.profile,
          m = p?.metrics || {},
          profileUrl =
            t.channel === 'threads' ? 'https://www.threads.com/@' : 'https://www.instagram.com/';
        const scope = result.accounts.find((a) => a.id === t.scopeId)?.name;
        const profile = el(
          'div',
          { className: 'cp-profile' },
          el(
            'a',
            { href: profileUrl + t.username, target: '_blank', rel: 'noopener noreferrer' },
            names[t.channel] + ' @' + t.username,
          ),
          el('small', {}, p?.name || ''),
          el('small', {}, p?.bio || ''),
          el('small', {}, t.scopeId ? scope || '연결 해제한 계정' : '모든 계정과 공유'),
          el('div', { className: 'cp-tags-list' }, namesFor(t)),
          t.error ? el('small', { className: 'error' }, t.error) : null,
        );
        const actions = canEdit
          ? el(
              'div',
              { className: 'cp-actions' },
              act('지금 수집', async () => {
                try {
                  await send('/' + t.id + '/sync', {});
                } finally {
                  await refresh();
                }
              }),
              button('설정', () => {
                editing = t.id;
                draw();
              }),
              act('삭제', async () => {
                if (!confirm('@' + t.username + '의 수집 이력과 등록을 삭제할까요?')) return;
                await send('/' + t.id, {}, 'DELETE');
                if (filters.id === t.id) filters.id = '';
                await refresh();
              }),
            )
          : '—';
        return [
          profile,
          n(m.followers),
          t.change > 0 ? '+' + n(t.change) : n(t.change),
          n(m.postCount),
          n(m.views7),
          n(m.likes7),
          n(m.replies7),
          n(m.reposts7),
          n(m.quotes7),
          stamp(t.last?.at),
          actions,
        ];
      }),
    );
  }
  function postView() {
    if (!result.posts.length) return muted('선택한 수집 기간에 표시할 게시물이 없습니다.');
    const accounts = new Map(result.rows.map((t) => [t.id, t]));
    function textCell(p, t) {
      const node = el(
        'div',
        { className: 'cp-post' },
        el('small', {}, names[t.channel] + ' @' + t.username),
        el('p', {}, p.body || '텍스트 없는 게시물'),
      );
      if (p.url)
        node.append(el('a', { href: p.url, target: '_blank', rel: 'noopener noreferrer' }, '원문 보기'));
      if (t.channel === 'threads' && canEdit && p.body)
        node.append(
          button('내 말투로 초안 쓰기', () =>
            openSource(
              'writer',
              '참고한 공개 Threads 글의 주제와 근거만 참고해, 내 브랜드 보이스로 새로운 글을 작성해 주세요.\n\n' +
                p.body +
                '\n' +
                p.url,
            ),
          ),
        );
      return node;
    }
    if (grid)
      return el(
        'div',
        { className: 'cp-grid' },
        result.posts.map((p) =>
          el(
            'article',
            {},
            textCell(p, accounts.get(p.target)),
            muted(formats[p.format] + ' · ' + stamp(p.published)),
            el(
              'p',
              {},
              '조회 ' +
                n(p.metrics.views) +
                ' · 좋아요 ' +
                n(p.metrics.likes) +
                ' · 댓글 ' +
                n(p.metrics.comments),
            ),
          ),
        ),
      );
    return table(
      ['게시물', '형식', '게시 시각', '조회', '좋아요', '댓글', '수집 시각'],
      result.posts.map((p) => [
        textCell(p, accounts.get(p.target)),
        formats[p.format],
        stamp(p.published),
        n(p.metrics.views),
        n(p.metrics.likes),
        n(p.metrics.comments),
        stamp(p.at),
      ]),
    );
  }
  function draw() {
    if (!root.isConnected) return;
    const area = el('section', { className: 'cp stack' }, heading('경쟁사 분석'));
    if (canEdit) area.append(panel(addForm(), tagsPanel()));
    area.append(
      panel(
        filterPanel(),
        muted(
          'Threads는 승인된 연결 계정으로 팔로워 100명 이상인 공개 프로필을 조회합니다. Instagram은 공개 비즈니스·크리에이터 계정을 지원합니다. TikTok 외부 계정 조회는 제공하지 않습니다.',
        ),
      ),
    );
    area.append(
      panel(
        el('h2', {}, '계정 비교'),
        muted(
          '기간에 마지막으로 수집한 값입니다. 변화량은 첫 수집일에서 마지막 수집일까지의 차이이며, —는 제공된 값이 없는 항목입니다.',
        ),
        profiles(),
      ),
    );
    if (editing) {
      const t = result.targets.find((t) => t.id === editing);
      if (t)
        area.append(
          panel(
            el('h2', {}, '@' + t.username + ' 설정'),
            settingsForm(t, t.sourceId, '설정 저장', t),
            button('닫기', () => {
              editing = null;
              draw();
            }),
          ),
        );
    }
    area.append(panel(el('h2', {}, '팔로워 추세'), trend(result.history, result.rows)));
    const posts = panel(
      el('h2', {}, '게시물 비교 · ' + n(result.total)),
      muted(
        '계정마다 수집 시점의 최근 게시물 최대 25개를 확인합니다. Threads는 프로필 단위의 7일 반응을 제공합니다.',
      ),
      el(
        'div',
        { className: 'cp-actions' },
        button(grid ? '표 보기' : '그리드 보기', () => {
          grid = !grid;
          draw();
        }),
        ['xlsx', 'csv', 'json'].map((file) =>
          act(file.toUpperCase() + ' 받기', async () => {
            const q = query();
            q.set('file', file);
            download(await api('/api/competitors/export?' + q));
          }),
        ),
      ),
      postView(),
    );
    if (result.total > 50) {
      const max = Math.ceil(result.total / 50);
      posts.append(
        el(
          'div',
          { className: 'cp-actions' },
          filters.page > 1
            ? act('이전', async () => {
                filters.page--;
                await refresh();
              })
            : null,
          el('span', {}, filters.page + ' / ' + max),
          filters.page < max
            ? act('다음', async () => {
                filters.page++;
                await refresh();
              })
            : null,
        ),
      );
    }
    area.append(posts);
    root.replaceChildren(area);
  }
  await refresh();
}
