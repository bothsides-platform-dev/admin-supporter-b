import { themeColor } from './ui.js';
const names = {
  x: 'X',
  threads: 'Threads',
  instagram: 'Instagram',
  facebook: 'Facebook',
  youtube: 'YouTube',
  tiktok: 'TikTok',
  linkedin: 'LinkedIn',
};
const metricNames = {
  likes: '좋아요',
  comments: '댓글',
  shares: '공유',
  reposts: '재게시',
  quotes: '인용',
  reactions: '반응',
  views: '조회',
  impressions: '노출',
  saves: '저장',
};
const formats = {
  text: '텍스트',
  photo: '사진',
  video: '영상',
  carousel: '캐러셀',
  post: '게시물',
  link: '링크',
};
const fmt = new Intl.NumberFormat('ko-KR');
const at = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const display = (v) => (v === null || v === undefined ? '—' : fmt.format(v));
const options = (items, current) =>
  items
    .map(
      ([id, label]) =>
        `<option value="${esc(id)}" ${id === current ? 'selected' : ''}>${esc(label)}</option>`,
    )
    .join('');
function graph(canvas, points, accounts) {
  const g = canvas.getContext('2d'),
    w = 900,
    h = 245;
  canvas.width = w;
  canvas.height = h;
  const colors = ['#286755', '#b45635', '#5355a4', '#91517c', '#2a729b', '#77691d'];
  const days = [...new Set(points.map((p) => p.day))].sort(),
    start = Date.parse(days[0]),
    end = Date.parse(days.at(-1));
  const values = points.map((p) => p.followers),
    min = Math.min(...values),
    max = Math.max(...values);
  const x = (day) =>
    start === end ? 470 : 70 + ((Date.parse(day) - start) / (end - start)) * (w - 110);
  const y = (n) => (max === min ? 100 : 180 - ((n - min) / (max - min)) * 145);
  g.font = '16px system-ui';
  g.fillStyle = themeColor('muted');
  for (const n of new Set([min, Math.round((min + max) / 2), max])) {
    g.fillText(fmt.format(n), 4, y(n) + 5);
    g.strokeStyle = themeColor('line');
    g.beginPath();
    g.moveTo(67, y(n));
    g.lineTo(w - 30, y(n));
    g.stroke();
  }
  g.fillText(days[0], 55, h - 12);
  if (days.length > 1) g.fillText(days.at(-1), w - 124, h - 12);
  accounts.forEach((a, index) => {
    const rows = points.filter((p) => p.accountId === a.id);
    g.strokeStyle = g.fillStyle = colors[index % colors.length];
    g.lineWidth = 3;
    g.beginPath();
    rows.forEach((p, i) =>
      i ? g.lineTo(x(p.day), y(p.followers)) : g.moveTo(x(p.day), y(p.followers)),
    );
    g.stroke();
    for (const p of rows) {
      g.beginPath();
      g.arc(x(p.day), y(p.followers), 4, 0, 2 * Math.PI);
      g.fill();
    }
  });
  return colors;
}
function download(file) {
  const blob = new Blob([Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0))], {
    type: file.mime,
  });
  const u = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = u;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 30000);
}

export async function renderAnalytics(root, ctx) {
  const { api, navigate, notify } = ctx,
    canEdit = ctx.workspace?.role !== 'client';
  let account = '',
    from = '',
    to = '',
    data,
    group = 'format',
    groupMetric = 'likes',
    report = '',
    history = null;
  const $ = (s) => root.querySelector(s);
  const query = () => {
    const q = new URLSearchParams();
    if (account) q.set('account', account);
    if (from) q.set('from', from);
    if (to) q.set('to', to);
    return q;
  };
  const fetchData = async () => {
    data = await api('/api/analytics?' + query());
    from = data.period.from;
    to = data.period.to;
  };
  await fetchData();
  const btn = (action, title, attrs = '') =>
    `<button type="button" data-action="${action}" ${attrs}>${title}</button>`;
  function comparison() {
    const keys = Object.keys(metricNames).filter((k) => data.summary[k] || data.previous[k]);
    if (!keys.length) return '<p>기간에 수집된 게시물 지표가 없습니다.</p>';
    return `<div class="an-metrics">${keys
      .map((key) => {
        const current = data.summary[key],
          old = data.previous[key],
          diff = current && old ? current.sum - old.sum : null;
        return `<article><span>${metricNames[key]}</span><strong>${display(current?.sum)}</strong><small>직전 기간 ${display(old?.sum)}${diff !== null ? ' (' + (diff > 0 ? '+' : '') + display(diff) + ')' : ''}</small><small>지표 제공 게시물 ${current?.measured ?? 0}개 / 직전 ${old?.measured ?? 0}개</small></article>`;
      })
      .join('')}</div>`;
  }
  function groupTable() {
    const entries = Object.entries(data.groups[group]);
    if (!entries.length) return '<p>비교할 게시물이 없습니다.</p>';
    const label = (k) =>
      group === 'hour'
        ? k + '시'
        : group === 'weekday'
          ? ['일', '월', '화', '수', '목', '금', '토'][Number(k)] + '요일'
          : formats[k] || k;
    return `<table><thead><tr><th>구분</th><th>발행 수</th><th>${metricNames[groupMetric]} 합계</th><th>측정 글당 평균</th></tr></thead><tbody>${entries
      .map(([key, g]) => {
        const m = g.metrics[groupMetric];
        return `<tr><td>${esc(label(key))}</td><td>${g.posts}</td><td>${display(m?.sum)}</td><td>${m ? display(Math.round((m.sum / m.measured) * 10) / 10) : '—'}</td></tr>`;
      })
      .join('')}</tbody></table>`;
  }
  function render() {
    if (!data.accounts.length) {
      root.innerHTML = `<section class="an"><h1>성과 분석</h1><section class="an-panel"><h2>분석할 채널을 연결하세요</h2><p>계정 연결 후 채널이 제공하는 게시물 지표와 팔로워 추이를 수집합니다.</p>${btn('connect', '채널 연결', 'class="an-main"')}</section></section>`;
      return;
    }
    const accounts = data.accounts.filter((a) => !account || a.id === account);
    const keys = Object.keys(metricNames).filter((k) =>
      data.posts.some((p) => p.metrics[k] !== undefined),
    );
    root.innerHTML = `<section class="an"><header class="an-head"><h1>성과 분석</h1><div class="an-actions"><select data-file aria-label="내보내기 형식">${options(
      [
        ['csv', 'CSV'],
        ['xlsx', 'Excel'],
        ['json', 'JSON'],
      ],
      'csv',
    )}</select>${btn('export', '내보내기')}</div></header>
      <form class="an-panel an-filters"><label>계정<select name="account">${options([['', '모든 계정'], ...data.accounts.map((a) => [a.id, names[a.channel] + ' · ' + a.name])], account)}</select></label>
      <label>발행일부터<input name="from" type="date" value="${esc(from)}" required></label><label>발행일까지<input name="to" type="date" value="${esc(to)}" required></label><button type="submit">조회</button></form>
      <p data-error role="alert"></p><section class="an-panel"><h2>데이터 수집</h2><div class="an-accounts">${accounts
        .map(
          (
            a,
          ) => `<div><span><strong>${esc(a.name)}</strong> · ${names[a.channel]}<small>${a.lastAt ? '최근 수집 ' + esc(at.format(a.lastAt)) : '수집 이력 없음'}${a.channel === 'linkedin' ? ' · 워크스페이스 발행 글' : ''}</small>
        ${a.error ? '<small>' + esc(a.error) + '</small>' : ''}${!a.supported ? '<small>Community Management 분석 권한을 설정하세요.</small>' : ''}</span>
        ${canEdit && a.supported ? '<div class="an-actions">' + btn('sync', '최신 글 수집', `data-id="${esc(a.id)}"`) + (a.hasOlder ? btn('older', '이전 글 더 수집', `data-id="${esc(a.id)}"`) : '') + '</div>' : ''}</div>`,
        )
        .join('')}</div></section>
      <section class="an-panel"><h2>발행 기간 비교</h2><p>${esc(from)} ~ ${esc(to)} 발행 ${data.posts.length}개와 직전 ${esc(data.period.previousFrom)} ~ ${esc(data.period.previousTo)} 발행 ${data.previousCount}개의 최근 누적 지표입니다. 빈칸은 채널에서 제공하지 않은 값입니다.</p>${comparison()}</section>
      <section class="an-panel"><h2>팔로워 추이</h2>${
        data.followers.length
          ? `<canvas data-trend role="img" aria-label="계정별 팔로워 수 추이. 아래 표에서 날짜별 수치를 확인할 수 있습니다."></canvas><div data-legend></div>
      <details><summary>날짜별 수치</summary><div class="an-scroll"><table><thead><tr><th>날짜</th><th>계정</th><th>팔로워</th></tr></thead><tbody>${data.followers.map((p) => `<tr><td>${esc(p.day)}</td><td>${esc(accounts.find((a) => a.id === p.accountId)?.name)}</td><td>${display(p.followers)}</td></tr>`).join('')}</tbody></table></div></details>`
          : '<p>기간에 기록된 팔로워 수가 없습니다.</p>'
      }</section>
      <section class="an-panel"><header class="an-head"><h2>형식·시간대별 성과</h2><div class="an-actions"><select data-group aria-label="분석 기준">${options(
        [
          ['format', '게시물 형식'],
          ['hour', '발행 시간 (KST)'],
          ['weekday', '발행 요일 (KST)'],
        ],
        group,
      )}</select>
      <select data-metric aria-label="집계 지표">${options(Object.entries(metricNames), groupMetric)}</select></div></header><div class="an-scroll" data-group-table>${groupTable()}</div></section>
      <section class="an-panel"><h2>게시물별 성과</h2>${
        data.posts.length
          ? `<div class="an-scroll"><table><thead><tr><th>게시물</th>${keys.map((k) => '<th>' + metricNames[k] + '</th>').join('')}<th>측정 이력</th></tr></thead><tbody>${data.posts
              .map(
                (
                  p,
                  i,
                ) => `<tr><td><strong>${esc(p.title || '제목 없는 게시물')}</strong><small>${esc(p.accountName)} · ${esc(at.format(p.published))}</small></td>
        ${keys.map((k) => '<td>' + display(p.metrics[k]) + '</td>').join('')}<td>${btn('history', '열기', `data-index="${i}"`)}</td></tr>`,
              )
              .join('')}</tbody></table></div>`
          : '<p>선택한 기간에 수집된 게시물이 없습니다.</p>'
      }
      ${
        history
          ? `<section class="an-history"><div class="an-head"><h3>${esc(history.title)} 측정 이력</h3>${btn('close', '닫기')}</div>${
              history.rows.length
                ? history.rows
                    .map(
                      (r) =>
                        `<p>${esc(r.day)} · ${
                          Object.entries(r.metrics)
                            .map(([k, v]) => metricNames[k] + ' ' + display(v))
                            .join(' / ') || '제공 지표 없음'
                        }</p>`,
                    )
                    .join('')
                : '<p>선택 기간에 측정한 이력이 없습니다.</p>'
            }</section>`
          : ''
      }</section>
      ${data.posts.some((p) => p.channel !== 'facebook' && Object.keys(p.metrics).length) ? `<section class="an-panel"><div class="an-head"><h2>AI 성과 보고서</h2>${canEdit ? btn('report', '30일 실행 계획 생성') : ''}</div>${report ? '<p class="an-report">' + esc(report) + '</p>' : ''}</section>` : ''}</section>`;
    const canvas = $('[data-trend]');
    if (canvas) {
      const series = accounts.filter((a) => data.followers.some((p) => p.accountId === a.id));
      const colors = graph(canvas, data.followers, series);
      $('[data-legend]').innerHTML = series
        .map((a, i) => `<span style="border-color:${colors[i % colors.length]}">${esc(a.name)}</span>`)
        .join('');
    }
  }
  let busy = false;
  const run = async (fn) => {
    if (busy) return;
    busy = true;
    root.inert = true;
    root.setAttribute('aria-busy', 'true');
    try {
      if ($('[data-error]')) $('[data-error]').textContent = '';
      await fn();
    } catch (e) {
      if ($('[data-error]')) $('[data-error]').textContent = e.message;
      notify(e.message);
    } finally {
      busy = false;
      root.inert = false;
      root.removeAttribute('aria-busy');
    }
  };
  root.onsubmit = (e) => {
    e.preventDefault();
    const values = new FormData(e.target);
    void run(async () => {
      const old = [account, from, to];
      account = values.get('account');
      from = values.get('from');
      to = values.get('to');
      try {
        await fetchData();
      } catch (err) {
        [account, from, to] = old;
        throw err;
      }
      history = null;
      report = '';
      render();
    });
  };
  root.onchange = (e) => {
    if (!e.target.matches('[data-group],[data-metric]')) return;
    group = $('[data-group]').value;
    groupMetric = $('[data-metric]').value;
    $('[data-group-table]').innerHTML = groupTable();
  };
  root.onclick = (e) => {
    const button = e.target.closest('[data-action]');
    if (!button) return;
    void run(async () => {
      const action = button.dataset.action;
      if (action === 'connect') {
        navigate('accounts');
        return;
      }
      if (action === 'export') {
        const q = query();
        q.set('format', $('[data-file]').value);
        download(await api('/api/analytics/export?' + q));
        return;
      }
      if (action === 'sync' || action === 'older') {
        const result = await api('/api/analytics/sync', {
          method: 'POST',
          body: { accountId: button.dataset.id, older: action === 'older' },
        });
        await fetchData();
        history = null;
        report = '';
        render();
        notify(result.count + '개 게시물의 성과를 수집했습니다.');
        return;
      }
      if (action === 'history') {
        const p = data.posts[Number(button.dataset.index)],
          q = query();
        q.set('account', p.accountId);
        q.set('post', p.id);
        history = { title: p.title || p.id, rows: await api('/api/analytics/history?' + q) };
        render();
        $('.an-history')?.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (action === 'close') {
        history = null;
        render();
        return;
      }
      if (action === 'report') {
        report = (await api('/api/analytics/report?' + query(), { method: 'POST', body: {} })).report;
        render();
      }
    });
  };
  render();
}
