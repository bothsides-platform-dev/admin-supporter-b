import { el, panel, heading, field, button, actionButton, muted, option } from './ui.js';
const dayNames = ['일', '월', '화', '수', '목', '금', '토'];
const accountLabel = (a) => a.channel + ' ' + a.name;
const timeLabel = (iso, zone) =>
  new Intl.DateTimeFormat('ko-KR', { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  );

async function encode(blob) {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('파일을 읽을 수 없습니다.'));
    reader.readAsDataURL(blob);
  });
}

function download(template) {
  const bytes = Uint8Array.from(atob(template.base64), (c) => c.charCodeAt(0));
  const href = URL.createObjectURL(
    new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
  );
  const a = el('a', { href, download: template.name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 30000);
}

function scheduleEditor(ctx, accounts, tables) {
  const wrap = el('details', { className: 'panel' }, el('summary', {}, '계정별 발행 시간표'));
  if (!accounts.length) {
    wrap.append(muted('소셜 계정을 연결한 뒤 발행 시간표를 만들 수 있습니다.'));
    return wrap;
  }
  const pick = el(
    'select',
    { 'aria-label': '시간표를 편집할 계정' },
    ...accounts.map((a) => option(a.id, accountLabel(a))),
  );
  const others = el('div', { className: 'post-chips' });
  const fields = el('div', { className: 'stack' });
  const tz = el('input', {
    className: 'post-control',
    'aria-label': '시간표 시간대',
    value: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  let rows = [];
  function drawSlots() {
    fields.replaceChildren(
      ...rows.map((s, index) => {
        const input = el('input', {
          type: 'time',
          value: s.time,
          'aria-label': index + 1 + '번째 발행 시각',
          oninput: (e) => (s.time = e.target.value),
        });
        const days = dayNames.map((name, n) =>
          el(
            'label',
            { className: 'post-check' },
            el('input', {
              type: 'checkbox',
              checked: s.weekdays.includes(n),
              onchange: (e) => {
                s.weekdays = e.target.checked ? [...s.weekdays, n] : s.weekdays.filter((d) => d !== n);
              },
            }),
            name,
          ),
        );
        return el(
          'div',
          { className: 'post-chips' },
          input,
          ...days,
          button('시각 삭제', () => {
            rows.splice(index, 1);
            drawSlots();
          }),
        );
      }),
    );
  }
  function change() {
    const current = tables.find((s) => s.accountId === pick.value);
    rows = structuredClone(current?.slots ?? []);
    tz.value = current?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    others.replaceChildren(
      ...accounts
        .filter((a) => a.id !== pick.value)
        .map((a) =>
          el(
            'label',
            { className: 'post-check' },
            el('input', { type: 'checkbox', value: a.id }),
            accountLabel(a),
          ),
        ),
    );
    drawSlots();
  }
  pick.onchange = change;
  change();
  wrap.append(
    field('계정', pick),
    field('시간대', tz),
    fields,
    button('발행 시각 추가', () => {
      rows.push({ time: '09:00', weekdays: [1, 2, 3, 4, 5] });
      drawSlots();
    }),
  );
  if (accounts.length > 1) wrap.append(el('p', {}, '같은 시간표를 적용할 추가 계정'), others);
  wrap.append(
    actionButton(
      '시간표 저장',
      async () => {
        const ids = [pick.value, ...[...others.querySelectorAll('input:checked')].map((i) => i.value)];
        await ctx.api('/api/bulk/timetables', {
          method: 'PUT',
          body: { accountIds: ids, timeZone: tz.value, slots: rows },
        });
        for (const id of ids) {
          const current = tables.find((s) => s.accountId === id);
          const saved = { accountId: id, timeZone: tz.value, slots: structuredClone(rows) };
          if (current) Object.assign(current, saved);
          else tables.push(saved);
        }
        ctx.notify('발행 시간표를 저장했습니다.');
      },
      ctx.notify,
    ),
  );
  return wrap;
}

export async function renderBulk(root, ctx) {
  const { accounts, timetables, columns } = await ctx.api('/api/bulk');
  const view = el('section', { className: 'stack bulk-view' });
  root.replaceChildren(view);
  view.append(heading('대량 예약'));
  if (ctx.workspace.role === 'client') {
    view.append(muted('예약은 게시물 편집 권한이 필요합니다.'));
    return;
  }
  const timetable = scheduleEditor(ctx, accounts, timetables);
  const zone = el('input', {
    className: 'post-control',
    value: Intl.DateTimeFormat().resolvedOptions().timeZone,
    'aria-label': '표의 시간대',
  });
  const defaults = el(
    'div',
    { className: 'post-chips' },
    ...accounts.map((a) =>
      el(
        'label',
        { className: 'post-check' },
        el('input', { type: 'checkbox', value: a.id }),
        accountLabel(a),
      ),
    ),
  );
  const input = el('input', { type: 'file', accept: '.csv,.tsv,.xlsx', 'aria-label': '예약 표 파일' });
  const media = el('input', {
    type: 'file',
    multiple: true,
    accept: 'image/*,video/*',
    'aria-label': '미디어 라이브러리에 추가할 파일',
  });
  const paste = el('textarea', {
    rows: 4,
    placeholder: '열 이름을 포함해 Excel 또는 구글 시트에서 복사한 표를 붙여넣으세요.',
  });
  const table = el('div', { className: 'stack' });
  const status = el('p', { 'aria-live': 'polite' });
  const tools = el('div', { className: 'actions' });
  const consent = el('input', { type: 'checkbox' });
  const hasTikTok = accounts.some((a) => a.channel === 'tiktok');
  let rows = [],
    checked = null,
    requestId = crypto.randomUUID();
  function clear() {
    checked = null;
    requestId = crypto.randomUUID();
    status.textContent = '';
    commit.disabled = true;
  }
  const args = () => ({
    rows,
    defaultAccounts: [...defaults.querySelectorAll(':checked')].map((i) => i.value),
    timeZone: zone.value,
    tiktokConsent: consent.checked,
  });
  const test = actionButton(
    '표 검사',
    async () => {
      checked = (await ctx.api('/api/bulk/preview', { method: 'POST', body: args() })).rows;
      draw();
      const n = checked.filter((r) => r.error).length,
        banned = checked.filter((r) => r.banned?.total).length;
      status.textContent =
        (n ? n + '행의 내용을 수정한 뒤 다시 검사해 주세요.' : checked.length + '행을 예약할 수 있습니다.') +
        (banned ? ' 금칙어가 있는 행 ' + banned + '개는 행 상태에서 확인하세요. 예약은 막지 않습니다.' : '');
      commit.disabled = n > 0 || !checked.length;
    },
    ctx.notify,
  );
  const commit = button(
    '검사한 행 예약',
    async () => {
      if (!checked) return;
      commit.disabled = true;
      test.disabled = true;
      try {
        const result = await ctx.api('/api/bulk/commit', {
          method: 'POST',
          body: { ...args(), requestId, expectedTimes: checked.map((r) => r.scheduledAt) },
        });
        ctx.notify(result.count + '건의 예약을 등록했습니다.');
        ctx.navigate('calendar');
      } catch (error) {
        ctx.notify(error.message);
        commit.disabled = false;
      } finally {
        test.disabled = false;
      }
    },
    true,
  );
  commit.disabled = true;
  function draw() {
    table.replaceChildren();
    const summary = el('strong', {}, '등록할 원고 ' + rows.length + '행');
    table.append(summary);
    rows.forEach((row, index) => {
      const result = checked?.[index];
      const container = el('details', { className: 'panel' });
      const state =
        result?.error ??
        (result
          ? result.accountNames.join(', ') +
            ' · ' +
            timeLabel(result.scheduledAt, zone.value) +
            (result.banned?.total ? ' · 금칙어 ' + result.banned.total + '곳: ' + result.banned.places.join(', ') : '')
          : '검사 전');
      container.append(
        el(
          'summary',
          {},
          index + 1 + ' · ' + (row.title || row.text || '빈 원고').slice(0, 50) + ' · ' + state,
        ),
      );
      for (const [key, name] of Object.entries(columns)) {
        const editor = el(['text', 'media', 'firstComment'].includes(key) ? 'textarea' : 'input', {
          className: 'post-control',
          value: row[key] ?? '',
          'aria-label': index + 1 + '행 ' + name,
          oninput: (e) => {
            row[key] = e.target.value;
            clear();
          },
        });
        container.append(field(name, editor));
      }
      container.append(
        button('이 행 제외', () => {
          rows.splice(index, 1);
          clear();
          draw();
        }),
      );
      table.append(container);
    });
    tools.hidden = !rows.length;
  }
  async function load(format, fileOrText) {
    const body = { format };
    if (format === 'xlsx') body.base64 = await encode(fileOrText);
    else body.text = typeof fileOrText === 'string' ? fileOrText : await fileOrText.text();
    rows = (await ctx.api('/api/bulk/read', { method: 'POST', body })).rows;
    clear();
    draw();
  }
  defaults.onchange = zone.oninput = consent.onchange = clear;
  const source = panel(
    el('h2', {}, '예약 표'),
    actionButton(
      '엑셀 양식 내려받기',
      async () => download(await ctx.api('/api/bulk/template')),
      ctx.notify,
    ),
    field('CSV·TSV·XLSX 파일', input),
    actionButton(
      '파일 읽기',
      async () => {
        const f = input.files[0];
        if (!f) throw new Error('표 파일을 선택해 주세요.');
        await load(f.name.split('.').at(-1).toLowerCase(), f);
      },
      ctx.notify,
    ),
    field('표 붙여넣기', paste),
    actionButton(
      '붙여넣은 표 읽기',
      () => load(paste.value.split(/\r?\n/)[0].includes('\t') ? 'tsv' : 'csv', paste.value),
      ctx.notify,
    ),
  );
  const attachments = el(
    'details',
    { className: 'panel' },
    el('summary', {}, '표에 적은 미디어 파일 올리기'),
    field('이미지·동영상', media),
    actionButton(
      '라이브러리에 업로드',
      async () => {
        if (!media.files.length) throw new Error('첨부할 파일을 선택해 주세요.');
        for (const file of media.files) await ctx.upload(file);
        media.value = '';
        clear();
        ctx.notify('미디어를 업로드했습니다.');
      },
      ctx.notify,
    ),
  );
  const config = panel(
    field('표의 시간대', zone),
    el('h2', {}, '계정 칸이 비어 있을 때 적용할 계정'),
    defaults,
  );
  if (hasTikTok)
    config.append(
      el(
        'label',
        { className: 'post-check' },
        consent,
        'TikTok 음악 사용 조건을 확인했으며 이 표의 영상을 지정한 계정에 게시하는 데 동의합니다.',
      ),
    );
  tools.append(test, commit);
  view.append(timetable, source, attachments, config, table, tools, status);
  draw();
}
