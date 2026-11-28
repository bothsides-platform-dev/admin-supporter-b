import { creativeCard } from './creative-review.js';
import { el, panel, heading, field, option, muted, button, form, actionButton } from './ui.js';
import { channels, metaType, metaTypeNames } from './post-channels.js';
import { isTikTokPhoto, tiktokPrivacy } from './tiktok-post.js';
import { findExpressions } from './expressions.js';

const stageNames = {
  review: '검토 대기',
  approval: '승인 대기',
  changes: '수정 요청',
  approved: '승인 완료',
};
const actions = {
  requested: '검토·승인 요청',
  reviewed: '검토 완료',
  approved: '승인 완료',
  author_approved: '작성자 담당 단계 승인',
  comment: '의견',
  changes: '수정 요청',
};
const time = (value) =>
  new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));

function setup(config, members, ctx, reload) {
  const mode = el(
    'select',
    { name: 'mode' },
    ...Object.entries({ off: '사용 안 함', one: '승인 한 단계', two: '검토 후 승인 두 단계' }).map(
      ([key, label]) => option(key, label),
    ),
  );
  mode.value = config.mode;
  function people(key, title) {
    return el(
      'fieldset',
      { className: 'approval-people' },
      el('legend', {}, title),
      ...members.map((m) =>
        el(
          'label',
          { className: 'post-check' },
          el('input', { type: 'checkbox', name: key, value: m.id, checked: config[key].includes(m.id) }),
          m.name + ' (' + m.email + ')',
        ),
      ),
    );
  }
  const reviewers = people('reviewers', '검토 담당');
  const approvers = people('approvers', '승인 담당');
  const clientAccess = el('fieldset', {}, el('legend', {}, '고객사 보기 권한'));
  for (const m of members.filter((m) => m.role === 'client'))
    for (const [kind, label] of [
      ['carousel', '카드뉴스'],
      ['video', '영상'],
    ])
      clientAccess.append(
        el(
          'label',
          { className: 'post-check' },
          el('input', {
            type: 'checkbox',
            name: 'clientView',
            value: JSON.stringify({ id: m.id, kind }),
            checked: config.clientViews?.some((v) => v.id === m.id && v.kind === kind),
          }),
          m.name + ' · ' + label + ' 보기',
        ),
      );
  const existing = el(
    'label',
    { className: 'post-check' },
    el('input', { type: 'checkbox', name: 'existing' }),
    '이미 예약한 게시물에도 적용',
  );
  const off = muted('검토·승인을 끄면 결정 대기 중인 게시물은 초안으로 돌아갑니다.');
  function refresh() {
    reviewers.hidden = mode.value !== 'two';
    clientAccess.hidden = mode.value === 'off' || !members.some((m) => m.role === 'client');
    approvers.hidden = existing.hidden = mode.value === 'off';
    off.hidden = mode.value !== 'off' || config.mode === 'off';
  }
  mode.onchange = refresh;
  refresh();
  const section = el(
    'details',
    { className: 'panel' },
    el('summary', {}, '검토·승인 설정'),
    form(
      '설정 저장',
      [field('워크스페이스 승인 절차', mode), reviewers, approvers, clientAccess, existing, off],
      async (data) => {
        await ctx.api('/api/approvals/settings', {
          method: 'PATCH',
          body: {
            mode: mode.value,
            version: config.version,
            reviewers: data.getAll('reviewers'),
            approvers: data.getAll('approvers'),
            applyExisting: data.has('existing'),
            clientViews: data.getAll('clientView').map((v) => JSON.parse(v)),
          },
        });
        ctx.notify('검토·승인 설정을 저장했습니다.');
        await reload();
      },
    ),
  );
  return section;
}

function changes(before, after) {
  if (before === after) return document.createTextNode(after);
  const a = before.split(/(\s+)/),
    b = after.split(/(\s+)/);
  let prefix = 0,
    commonEnd = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  while (
    commonEnd < a.length - prefix &&
    commonEnd < b.length - prefix &&
    a[a.length - commonEnd - 1] === b[b.length - commonEnd - 1]
  )
    commonEnd++;
  const start = b.slice(0, prefix).join(''),
    deleted = a.slice(prefix, a.length - commonEnd).join(''),
    added = b.slice(prefix, b.length - commonEnd).join('');
  return el(
    'span',
    {},
    start,
    deleted ? el('del', {}, deleted) : null,
    deleted && added ? ' ' : null,
    added ? el('ins', {}, added) : null,
    b.slice(b.length - commonEnd).join(''),
  );
}

function attachmentList(media, ctx) {
  return el(
    'ul',
    {},
    ...media.map((m) =>
      el(
        'li',
        {},
        el(
          'a',
          { href: m.mediaId ? ctx.mediaUrl(m.mediaId) : m.url, rel: 'noreferrer', target: '_blank' },
          m.type + ' · ' + (m.mediaId ? '첨부 파일 열기' : m.url),
        ),
      ),
    ),
  );
}

function card(item, ctx, reload, selection, updateSelection) {
  const s = item.current;
  const title = s.title || s.text.trim().split('\n')[0]?.slice(0, 80) || '미디어 게시물';
  const choice = el('input', {
    type: 'checkbox',
    checked: selection.has(item.id),
    'aria-label': title + ' 일괄 선택',
    onchange: (e) => {
      if (e.target.checked) selection.set(item.id, item.version);
      else selection.delete(item.id);
      updateSelection();
    },
  });
  const top = el(
    'div',
    { className: 'post-actions' },
    item.mine ? choice : null,
    el('strong', {}, title),
    el('span', { className: 'post-status' }, stageNames[item.stage]),
    el('small', {}, channels[s.channel]?.name ?? s.channel),
  );
  const wrap = panel(top, muted('예약 ' + time(item.scheduledAt)));
  if (item.status === 'awaiting_time')
    wrap.append(muted('승인이 끝난 후 예약 시각이 지났습니다. 새 시각을 선택해 주세요.'));
  const doc = el(
    'p',
    { className: 'approval-copy' },
    item.previous ? changes(item.previous.text, s.text) : s.text,
  );
  const meta = ['instagram', 'facebook'].includes(s.channel);
  if (!meta || metaType(s) !== 'story') wrap.append(doc);
  const comment = s.options?.firstComment,
    oldComment = item.previous?.options?.firstComment;
  if (comment || oldComment)
    wrap.append(
      el(
        'section',
        {},
        el('strong', {}, '첫 댓글'),
        el(
          'p',
          { className: 'approval-copy' },
          item.previous ? changes(oldComment ?? '', comment ?? '') : comment,
        ),
      ),
    );
  // Approvers see the same banned-expression warning as the author before deciding.
  const banned = findExpressions(ctx.bannedTerms ?? [], [
    { label: '원고', text: s.text ?? '' },
    ...(s.options?.replies ?? []).map((r, i) => ({ label: i + 2 + '번째 글', text: r.text ?? '' })),
    { label: '첫 댓글', text: comment ?? '' },
    { label: 'YouTube 제목', text: s.channel === 'youtube' ? (s.options?.title ?? '') : '' },
  ]);
  if (banned.total)
    wrap.append(
      el(
        'p',
        { className: 'approval-banned', role: 'note' },
        '금칙어 ' +
          banned.total +
          '곳 · ' +
          [...new Set(banned.matches.map((m) => m.label + ' "' + m.text + '"'))].join(', '),
      ),
    );
  if (meta) {
    const label = metaTypeNames[metaType(s)];
    if(s.options?.collaborators?.length || item.previous?.options?.collaborators?.length) {
      const names=(s)=>s?.options?.collaborators?.map(h=>'@'+h).join(', ') || '없음';
      wrap.append(el('p',{},'공동 작업자 초대 · ',item.previous ? changes(names(item.previous),names(s)) : names(s)));
    }
    wrap.append(
      el(
        'p',
        {},
        '게시 유형 ',
        item.previous ? changes(metaTypeNames[metaType(item.previous)], label) : label,
      ),
    );
    if (metaType(s) === 'story') wrap.append(muted('스토리에는 첨부한 미디어만 게시됩니다.'));
  }
  if (item.previous && item.previous.title !== s.title)
    wrap.append(el('p', {}, '제목 ', changes(item.previous.title, s.title)));
  if (s.media.length) wrap.append(attachmentList(s.media, ctx));
  if (isTikTokPhoto(s)) {
    const o = s.options ?? {};
    wrap.append(
      el('p', {}, 'TikTok 사진 · ' + s.media.length + '장 · 표지 ' + ((o.coverIndex ?? 0) + 1) + '번째'),
      el(
        'p',
        {},
        '사진 제목 ',
        item.previous
          ? changes(item.previous.options?.photoTitle ?? '', o.photoTitle ?? '')
          : (o.photoTitle ?? ''),
      ),
      muted(
        [
          tiktokPrivacy[o.privacyLevel],
          o.disableComment === false ? '댓글 허용' : '댓글 끔',
          o.autoAddMusic ? '추천 음악 자동 추가' : '추천 음악 끔',
          o.brandContentToggle ? '유료 파트너십' : o.brandOrganicToggle ? '홍보 콘텐츠' : '',
          o.containsSyntheticMedia ? 'AI 생성 콘텐츠' : '',
        ]
          .filter(Boolean)
          .join(' · '),
      ),
    );
  }
  if (['threads', 'x'].includes(s.channel)) {
    const opts = s.options ?? {};
    if (opts.topicTag) wrap.append(muted('주제 · ' + opts.topicTag));
    if (opts.repostMinutes != null)
      wrap.append(muted('자동 재게시 · 발행 ' + opts.repostMinutes + '분 후'));
    if (opts.communityId) wrap.append(muted('커뮤니티 · ' + opts.communityId));
    const old = item.previous?.options?.replies ?? [],
      replies = opts.replies ?? [];
    for (let i = 0; i < Math.max(old.length, replies.length); i++) {
      const entry = replies[i],
        was = old[i];
      const section = el(
        'section',
        {},
        el('strong', {}, i + 2 + '번째 글'),
        el('p', { className: 'approval-copy' }, was ? changes(was.text, entry?.text ?? '') : entry.text),
      );
      if (entry?.topicTag) section.append(muted('주제 · ' + entry.topicTag));
      if (entry?.media?.length) section.append(attachmentList(entry.media, ctx));
      wrap.append(section);
    }
  } else if (!meta && !isTikTokPhoto(s) && s.options && Object.keys(s.options).length)
    wrap.append(
      el(
        'details',
        {},
        el('summary', {}, '채널 발행 설정'),
        el('pre', {}, JSON.stringify(s.options, null, 2)),
      ),
    );
  const viewPost = actionButton(
    '게시물 열기',
    async () => ctx.openPost(await ctx.api('/api/posts/' + item.postId)),
    ctx.notify,
  );
  wrap.append(viewPost);
  if (item.mine) {
    const note = el('textarea', { rows: 2, maxLength: 3000, placeholder: '검토 의견 또는 수정 사유' });
    async function decision(action, publishNow = false) {
      await ctx.api('/api/approvals/' + item.id + '/decision', {
        method: 'POST',
        body: { version: item.version, action, note: note.value, publishNow },
      });
      await reload();
    }
    const buttons = el(
      'div',
      { className: 'actions' },
      actionButton(
        item.stage === 'review' ? '검토 완료' : '승인',
        () => decision('approve'),
        ctx.notify,
      ),
      actionButton('수정 요청', () => decision('changes'), ctx.notify),
      actionButton('의견 남기기', () => decision('comment'), ctx.notify),
    );
    if (
      ctx.workspace.role !== 'client' &&
      item.stage === 'approval' &&
      Date.parse(item.scheduledAt) <= Date.now()
    )
      buttons.append(actionButton('승인하고 지금 발행', () => decision('approve', true), ctx.notify));
    wrap.append(field('의견', note), buttons);
  }
  wrap.append(
    el(
      'details',
      {},
      el('summary', {}, '결정 이력 ' + item.events.length + '건'),
      el(
        'ul',
        {},
        ...item.events.map((e) =>
          el(
            'li',
            {},
            time(e.created) +
              ' · ' +
              (e.name ?? 'API') +
              ' · ' +
              (actions[e.action] ?? e.action) +
              (e.note ? ' · ' + e.note : ''),
          ),
        ),
      ),
    ),
  );
  return wrap;
}

export async function renderApprovals(root, ctx) {
  const view = el('section', { className: 'approval-view stack' });
  root.replaceChildren(view);
  const manager = ['owner', 'admin'].includes(ctx.workspace.role);
  let filter = 'mine',
    kind = 'all';
  async function load() {
    root.dispatchEvent(new Event('creative-review-updated'));
    const [payload, team, bannedTerms] = await Promise.all([
      ctx.api('/api/approvals'),
      manager ? ctx.api('/api/team') : [],
      ctx
        .api('/api/personas')
        .then((r) => r.settings.terms)
        .catch(() => []),
    ]);
    const selected = new Map();
    const mine = payload.items.filter((i) => i.mine);
    if (!mine.length && filter === 'mine') filter = 'all';
    const tabs = el('div', { className: 'post-chips' });
    const list = el('div', { className: 'stack' });
    const bulk = el('div', { className: 'panel stack' });
    function batch() {
      bulk.hidden = selected.size === 0;
      const note = el('textarea', { rows: 2, placeholder: '공통 의견 또는 수정 사유', maxLength: 3000 });
      const send = async (action) => {
        const entries = [...selected].map(([id, version]) => ({ id, version }));
        await ctx.api('/api/approvals/batch/decision', {
          method: 'POST',
          body: { entries, action, note: note.value },
        });
        await load();
      };
      bulk.replaceChildren(
        el('strong', {}, '선택한 요청 ' + selected.size + '건'),
        field('일괄 의견', note),
        el(
          'div',
          { className: 'actions' },
          actionButton('선택 승인', () => send('approve'), ctx.notify),
          actionButton('선택 수정 요청', () => send('changes'), ctx.notify),
        ),
      );
    }
    function draw() {
      tabs.replaceChildren();
      for (const [key, label] of [
        ['mine', '내 차례 ' + mine.length],
        ['all', '전체 ' + payload.items.length],
      ]) {
        const tab = button(label, () => {
          filter = key;
          draw();
        });
        tab.setAttribute('aria-pressed', String(filter === key));
        tabs.append(tab);
      }
      const selector = el(
        'select',
        { 'aria-label': '콘텐츠 종류' },
        ...Object.entries({
          all: '모든 콘텐츠',
          post: '게시물',
          carousel: '카드뉴스',
          video: '영상',
        }).map(([v, l]) => option(v, l)),
      );
      selector.value = kind;
      selector.onchange = () => {
        kind = selector.value;
        draw();
      };
      tabs.append(selector);
      const rows = (filter === 'mine' ? mine : payload.items).filter(
        (i) => kind === 'all' || (i.kind ?? 'post') === kind,
      );
      list.replaceChildren(
        ...rows.map((item) =>
          (item.creative ? creativeCard : card)(item, { ...ctx, bannedTerms }, load, selected, batch),
        ),
      );
      if (!rows.length) list.append(muted('검토할 콘텐츠가 없습니다.'));
    }
    view.replaceChildren(heading('검토·승인'));
    if (manager) view.append(setup(payload.settings, team, ctx, load));
    view.append(tabs, bulk, list);
    draw();
    batch();
  }
  await load();
}
