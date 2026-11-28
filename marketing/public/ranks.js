import { appPath } from './app-path.js';
const labels = { blog: '블로그', cafe: '카페', shop: '쇼핑', place: '플레이스' };
const esc = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const koreaTime = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  dateStyle: 'medium',
  timeStyle: 'short',
});
const when = (time) => koreaTime.format(time);
function resultLabel(check) {
  if (!check) return '측정 전';
  if (check.status === 'queued') return '모바일 측정 접수';
  if (check.status === 'found') return check.position + '위';
  if (check.status === 'missing') return check.scanned + '건 중 미발견';
  return '측정 오류';
}
function mobileLabel(c) {
  if (!c) return '측정 전';
  if (c.state === 'error') return c.detail || '측정 오류';
  if (!['ready', 'capturing'].includes(c.state)) return '측정 중';
  return [
    c.visible ? '첫 페이지 노출' : '첫 페이지 미노출',
    c.adRank ? '광고 ' + c.adRank + '위' : '',
    c.localRank ? '플레이스 영역 ' + c.localRank + '위' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
function download(file) {
  const bytes = Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: file.mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function asBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(new Error('파일을 읽을 수 없습니다.'));
    reader.readAsDataURL(file);
  });
}

export async function renderRanks(root, ctx) {
  const { api, notify } = ctx,
    canEdit = ctx.workspace?.role !== 'client' || ctx.workspace?.rankAccess === 'manage';
  let state = await api('/api/ranks'),
    panel = null,
    editing = null,
    filter = '',
    category = '',
    history = [],
    nextOffset = null,
    view = 'daily',
    metric = 'rank';
  const $ = (selector) => root.querySelector(selector);
  const evidenceUrl = (id, params = {}) =>
    appPath('/api/ranks/evidence/') + id + '?' + new URLSearchParams({ ...params, workspace: ctx.workspaceId });
  const captureLink = (c) =>
    c?.hasCapture
      ? `<a href="${esc(evidenceUrl(c.id))}" target="_blank" rel="noopener">캡처 보기</a> · <a href="${esc(evidenceUrl(c.id, { download: '1' }))}" download>캡처 저장</a>`
      : '';
  const byId = (id) => state.targets.find((item) => item.id === id);
  const field = (label, name, max, value, type = 'text', required = false) =>
    `<label>${label}<input type="${type}" name="${name}" maxlength="${max}" value="${esc(value)}" ${required ? 'required' : ''}></label>`;
  const options = (value) =>
    Object.entries(labels)
      .map(
        ([code, label]) =>
          `<option value="${code}" ${value === code ? 'selected' : ''}>${label}</option>`,
      )
      .join('');
  const btn = (action, text, extra = '') =>
    `<button type="button" data-act="${action}" ${extra}>${text}</button>`;
  function listHtml() {
    const term = filter.trim().toLocaleLowerCase(),
      shown = state.targets.filter(
        (row) =>
          (!category || category === row.category) &&
          (!term ||
            [row.keyword, row.advertiser, row.memo, row.region, row.url].some((v) =>
              v.toLocaleLowerCase().includes(term),
            )),
      );
    if (!shown.length)
      return `<p class="rk-empty">${state.targets.length ? '조건에 맞는 키워드가 없습니다.' : '등록한 키워드가 없습니다.'}</p>`;
    if (view === 'daily' && shown[0].days) return dailyHtml(shown);
    return `<div class="rk-scroll"><table><thead><tr><th>키워드 · 대상</th><th>광고주 · 지역</th><th>측정 시각</th><th>검색 API 순위</th><th>모바일 첫 페이지</th><th>작업</th></tr></thead><tbody>${shown
      .map(
        (row) =>
          `<tr><td><strong>${esc(row.keyword)}</strong><small>${labels[row.category]} · <a href="${esc(row.url)}" target="_blank" rel="noreferrer">링크 열기 ↗</a></small></td>
      <td>${esc(row.advertiser || '—')}<small>${esc(row.region)}</small></td><td>${!row.nextAt ? '—' : esc(row.time) + ' KST'}</td>
      <td><strong>${row.category === 'place' ? '측정 미지원' : resultLabel(row.latest)}</strong><small>${row.latest ? esc(when(row.latest.checkedAt)) : ''}</small></td>
      <td><strong>${esc(mobileLabel(row.mobile))}</strong><small>${captureLink(row.mobile)}</small>
      ${canEdit && state.mobileConfigured ? btn('capture', row.captureEnabled ? '캡처 끄기' : '캡처 켜기', `data-id="${row.id}"`) : ''}</td>
      <td><div class="rk-actions">${state.mobileConfigured || row.mobile ? btn('mobile-history', '모바일 이력', `data-id="${row.id}"`) : ''}${btn('history', '이력', `data-id="${row.id}"`)}${
        canEdit
          ? btn('edit', '수정', `data-id="${row.id}"`) +
            btn(
              'measure',
              '다시 측정',
              `data-id="${row.id}" ${!state.mobileConfigured && (!state.configured || row.category === 'place') ? 'disabled' : ''}`,
            )
          : ''
      }</div></td></tr>`,
      )
      .join('')}</tbody></table></div>`;
  }
  const dayNames = ['5일 전', '4일 전', '3일 전', '2일 전', '어제', '오늘'];
  function dayCell(d, measured, value) {
    if (!d[measured]) return '<span class="rk-none" title="측정 기록 없음">–</span>';
    return d[value] ? String(d[value]) : '<span class="rk-out" title="측정했지만 순위에 없음">권외</span>';
  }
  function change(days, value) {
    const [before, today] = days.slice(-2).map((d) => d[value]);
    if (!before || !today || before === today) return '';
    const up = today < before;
    return ` <small class="${up ? 'rk-up' : 'rk-down'}" aria-label="어제보다 ${Math.abs(before - today)}계단 ${up ? '상승' : '하락'}">${up ? '▲' : '▼'}${Math.abs(before - today)}</small>`;
  }
  function dailyHtml(shown) {
    const measured = metric === 'rank' ? 'rankMeasured' : 'adMeasured';
    const note =
      metric === 'rank'
        ? '블로그·카페·쇼핑은 검색 API 정확도순, 플레이스는 모바일 첫 페이지의 플레이스 영역 순위입니다.'
        : '모바일 통합검색 첫 페이지의 광고끼리의 순위입니다.';
    return `<p class="rk-note">${note} 날짜는 한국 시각이며 하루 중 마지막 측정을 표시합니다.</p>
      <div class="rk-scroll"><table class="rk-daily"><thead><tr><th>키워드 · 대상</th>${shown[0].days
        .map((d, i) => `<th scope="col"><abbr title="${esc(d.date)}">${dayNames[i]}</abbr></th>`)
        .join('')}</tr></thead><tbody>${shown
        .map((row) => {
          const days = row.days;
          return `<tr><th scope="row"><span class="rk-badge rk-${row.category}">${labels[row.category]}</span> <strong>${esc(row.keyword)}</strong>
          <small>${esc(row.advertiser || new URL(row.url).hostname)}</small></th>${days
            .map(
              (d, i) =>
                `<td${i === days.length - 1 ? ' class="rk-today"' : ''}>${dayCell(d, measured, metric)}${i === days.length - 1 ? change(days, metric) : ''}</td>`,
            )
            .join('')}</tr>`;
        })
        .join('')}</tbody></table></div>`;
  }
  function form() {
    const row = editing || {};
    return `<form class="rk-panel"><h2>${editing ? '키워드 수정' : '키워드 추가'}</h2><div class="rk-fields">
      ${field('키워드', 'keyword', 200, row.keyword, 'text', true)}${field('대상 링크', 'url', 2048, row.url, 'url', true)}
      <label>검색 유형<select name="category"><option value="">링크로 자동 선택</option>${options(row.category)}</select></label>
      ${field('측정 시각 (한국 시각)', 'time', 5, row.time || '09:00', 'time', true)}${field('광고주', 'advertiser', 150, row.advertiser)}${field('지역', 'region', 150, row.region)}
      <label class="rk-wide">상품·업체·글 이름 (AI 추천에 사용)<input name="sourceTitle" maxlength="200" placeholder="이름을 비우면 공개 링크를 읽습니다"></label>
      <div class="rk-wide">${btn('suggest', 'AI 키워드 추천')} <span data-suggestions></span></div>
      <label class="rk-wide">메모<textarea name="memo" maxlength="1000" rows="2">${esc(row.memo)}</textarea></label></div>
      <div class="rk-actions"><button class="rk-main" type="submit">저장</button>${btn('close', '취소')}${editing ? btn('delete', '키워드 삭제', 'class="rk-danger"') : ''}</div></form>`;
  }
  function panelHtml() {
    if (panel === 'form') return form();
    if (panel === 'import')
      return `<section class="rk-panel"><h2>키워드 일괄 등록</h2><p>첫 시트에 키워드와 링크를 입력하세요. 파일당 최대 2MB, 1,000행까지 등록할 수 있습니다.</p>
      <div class="rk-actions">${btn('template', 'Excel 양식 내려받기')}<label class="rk-file">Excel·CSV 파일 선택<input type="file" data-import accept=".xlsx,.csv"></label>${btn('close', '닫기')}</div></section>`;
    if (panel === 'export')
      return `<section class="rk-panel"><h2>내보내기</h2><div class="rk-fields"><label>데이터<select data-kind><option value="targets">키워드 및 최근 순위</option><option value="history">전체 측정 이력</option></select></label>
      <label>형식<select data-format><option value="xlsx">Excel (.xlsx)</option><option value="csv">CSV</option></select></label></div><div class="rk-actions">${btn('download', '다운로드', 'class="rk-main"')}${btn('close', '닫기')}</div>
      <h3>순위 캡처 묶음 (ZIP)</h3><div class="rk-fields"><label>시작일<input type="date" data-from></label><label>종료일<input type="date" data-to></label><label>광고주<input data-advertiser placeholder="모든 광고주"></label></div>${btn('archive', '캡처 ZIP 다운로드')}</section>`;
    if (panel === 'mobile-history')
      return `<section class="rk-panel"><div class="rk-header"><h2>${esc(editing.keyword)} 모바일 이력</h2>${btn('close', '닫기')}</div>
      ${
        history.length
          ? `<div class="rk-scroll"><table><thead><tr><th>측정 시각 (KST)</th><th>검색어</th><th>모바일 첫 페이지</th><th>증빙</th></tr></thead><tbody>
      ${history.map((c) => `<tr><td>${esc(when(c.checkedAt ?? c.requested))}</td><td>${esc(c.keyword)}</td><td>${esc(mobileLabel(c))}</td><td>${captureLink(c) || esc(c.captureError) || '—'}</td></tr>`).join('')}</tbody></table></div>`
          : '<p>측정 이력이 없습니다.</p>'
      }
      ${nextOffset !== null ? btn('more', '이력 더 보기') : ''}</section>`;
    if (panel === 'history')
      return `<section class="rk-panel"><div class="rk-header"><h2>${esc(editing.keyword)} 측정 이력</h2>${btn('close', '닫기')}</div>
      ${
        history.length
          ? `<div class="rk-scroll"><table><thead><tr><th>측정 시각 (KST)</th><th>키워드 · 대상</th><th>결과</th><th>측정 방식</th></tr></thead><tbody>${history
              .map(
                (c) => `<tr>
      <td>${esc(when(c.checkedAt))}</td><td>${esc(c.keyword)}<small><a href="${esc(c.url)}" rel="noreferrer" target="_blank">${labels[c.category]} 검색 API</a></small></td>
      <td>${resultLabel(c)}<small>${esc(c.detail)}</small></td><td>${c.trigger === 'manual' ? '직접' : '예약'}</td></tr>`,
              )
              .join('')}</tbody></table></div>`
          : '<p>측정 이력이 없습니다.</p>'
      }
      ${nextOffset !== null ? btn('more', '이력 더 보기') : ''}</section>`;
    return '';
  }
  function render() {
    root.innerHTML = `<section class="rk"><header class="rk-header"><h1>네이버 순위</h1><div class="rk-actions">${canEdit ? btn('new', '키워드 추가', 'class="rk-main"') + btn('import', '일괄 등록') : ''}${btn('export', '내보내기')}${btn('refresh', '새로고침')}</div></header>
      <div class="rk-info"><strong>네이버 검색 API 정확도순</strong><p>블로그·카페·쇼핑에서 최대 1,000건을 확인합니다. 모바일 첫 페이지에는 광고끼리의 순위와 플레이스 영역의 순위를 따로 표시합니다. 지역은 관리용으로 저장합니다.</p>
      <p>${state.mobileConfigured ? '모바일 첫 페이지를 수집합니다. 조직당 무료 캡처는 키워드 3개까지 지정할 수 있습니다. 한 번 지정한 무료 키워드는 교체할 수 없으며, 캡처 파일은 90일 동안 보관합니다.' : '모바일 노출과 캡처를 측정하려면 서버에 DataForSEO를 연결하세요.'}</p>
      ${state.configured ? '' : '<p>서버에 NAVER_CLIENT_ID와 NAVER_CLIENT_SECRET을 설정하면 블로그·카페·쇼핑 검색 API 순위를 측정합니다.</p>'}</div>
      <p data-error role="alert"></p>${panelHtml()}
      <section class="rk-panel"><div class="rk-header"><h2>등록 키워드 <small>${state.targets.length}</small></h2><div class="rk-actions">
      <input type="search" data-filter aria-label="키워드, 광고주, 지역 검색" placeholder="키워드·광고주·지역 검색" value="${esc(filter)}">
      <select data-category aria-label="검색 유형"><option value="">모든 유형</option>${options(category)}</select></div></div>
      <div class="rk-tabs"><div role="group" aria-label="보기 방식">${btn('view-daily', '날짜별 순위', `aria-pressed="${view === 'daily'}"`)}${btn('view-detail', '상세 관리', `aria-pressed="${view === 'detail'}"`)}</div>
      ${view === 'daily' ? `<div role="group" aria-label="순위 종류">${btn('metric-rank', '일반 순위', `aria-pressed="${metric === 'rank'}"`)}${btn('metric-ad', '광고 순위', `aria-pressed="${metric === 'ad'}"`)}</div>` : ''}</div>
      <div data-list>${listHtml()}</div></section></section>`;
  }
  const refresh = async () => {
    state = await api('/api/ranks');
    render();
  };
  let busy = false;
  const run = async (fn) => {
    if (busy) return;
    busy = true;
    root.inert = true;
    root.setAttribute('aria-busy', 'true');
    if ($('[data-error]')) $('[data-error]').textContent = '';
    try {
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
  root.oninput = (e) => {
    if (e.target.matches('[data-filter]')) {
      filter = e.target.value;
      $('[data-list]').innerHTML = listHtml();
    }
  };
  root.onchange = (e) => {
    if (e.target.matches('[data-category]')) {
      category = e.target.value;
      $('[data-list]').innerHTML = listHtml();
      return;
    }
    if (!e.target.matches('[data-import]')) return;
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    void run(async () => {
      if (file.size > 2 * 1024 ** 2) throw new Error('2MB 이하의 파일을 선택하세요.');
      const format = file.name.split('.').pop().toLowerCase();
      if (!['csv', 'xlsx'].includes(format)) throw new Error('XLSX 또는 CSV 파일을 선택하세요.');
      const body =
        format === 'csv'
          ? { format, text: await file.text() }
          : { format, base64: await asBase64(file) };
      const data = await api('/api/ranks/import', { method: 'POST', body });
      panel = null;
      await refresh();
      notify(data.count + '개 키워드를 등록했습니다.');
    });
  };
  root.onsubmit = (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target)),
      id = editing?.id;
    if (id) body.version = editing.version;
    void run(async () => {
      await api('/api/ranks' + (id ? '/' + id : ''), { method: id ? 'PUT' : 'POST', body });
      panel = null;
      await refresh();
      notify('키워드를 저장했습니다.');
    });
  };
  root.onclick = (e) => {
    const button = e.target.closest('[data-act]');
    if (!button) return;
    void run(async () => {
      const action = button.dataset.act,
        id = button.dataset.id;
      if (action === 'view-daily' || action === 'view-detail') {
        view = action === 'view-daily' ? 'daily' : 'detail';
        render();
      } else if (action === 'metric-rank' || action === 'metric-ad') {
        metric = action === 'metric-rank' ? 'rank' : 'ad';
        render();
      } else if (action === 'suggest') {
        const f = $('form').elements;
        const { keywords } = await api('/api/ranks/suggest', {
          method: 'POST',
          body: { url: f.url.value, title: f.sourceTitle.value, region: f.region.value },
        });
        $('[data-suggestions]').innerHTML = keywords
          .map((k) => btn('use-keyword', esc(k), 'data-keyword="' + esc(k) + '"'))
          .join(' ');
      } else if (action === 'use-keyword') {
        $('form').elements.keyword.value = button.dataset.keyword;
      } else if (action === 'new' || action === 'edit') {
        editing = id ? byId(id) : null;
        panel = 'form';
        render();
      } else if (action === 'close') {
        panel = null;
        render();
      } else if (['import', 'export'].includes(action)) {
        panel = action;
        render();
      } else if (action === 'delete') {
        if (!window.confirm('키워드와 측정 이력을 삭제할까요?')) return;
        await api('/api/ranks/' + editing.id, { method: 'DELETE', body: { version: editing.version } });
        panel = null;
        await refresh();
      } else if (action === 'refresh') {
        panel = null;
        await refresh();
      } else if (action === 'capture') {
        const enabled = !byId(id).captureEnabled;
        if (
          enabled &&
          !window.confirm(
            '이 키워드의 검색결과를 캡처할까요? 무료로 지정한 키워드는 다른 키워드로 바꿀 수 없습니다.',
          )
        )
          return;
        await api('/api/ranks/' + id + '/capture', { method: 'PUT', body: { enabled } });
        await refresh();
      } else if (action === 'archive') {
        const params = {};
        for (const key of ['from', 'to', 'advertiser'])
          if ($('[data-' + key + ']').value) params[key] = $('[data-' + key + ']').value;
        const result = await fetch(evidenceUrl('archive', params));
        if (!result.ok) throw new Error((await result.json()).error);
        const href = URL.createObjectURL(await result.blob()),
          a = document.createElement('a');
        a.href = href;
        a.download = '네이버 순위 캡처.zip';
        a.click();
        setTimeout(() => URL.revokeObjectURL(href), 30000);
      } else if (['history', 'mobile-history', 'more'].includes(action)) {
        const target = action === 'more' ? editing : byId(id),
          offset = action === 'more' ? nextOffset : 0;
        const section = action === 'more' ? panel : action;
        const data = await api('/api/ranks/' + target.id + '/' + section + '?offset=' + offset);
        history = action === 'more' ? [...history, ...data.records] : data.records;
        nextOffset = data.nextOffset;
        editing = target;
        panel = section;
        render();
      } else if (action === 'measure') {
        const measured = await api('/api/ranks/' + id + '/check', { method: 'POST', body: {} });
        await refresh();
        const label = measured.status === 'error' ? measured.detail : resultLabel(measured);
        notify(measured.mobileDetail ? label + ' · ' + measured.mobileDetail : label);
      } else if (action === 'template' || action === 'download') {
        const kind = action === 'template' ? 'template' : $('[data-kind]').value;
        const format = action === 'template' ? 'xlsx' : $('[data-format]').value;
        download(await api('/api/ranks/export?' + new URLSearchParams({ kind, format })));
      }
    });
  };
  render();
}
