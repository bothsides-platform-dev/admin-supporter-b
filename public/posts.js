import { affiliateTarget, coupangModes, disclosedTarget, hasCoupangLink } from './coupang.js';
import { excerpt, findExpressions } from './expressions.js';
import {
  channels,
  characterCount,
  metaType,
  metaTypeNames,
  targetIssue,
  xMediaTypes,
  firstCommentLimits,
} from './post-channels.js';
import { recurringDates } from './post-recurrence.js';
import { isTikTokPhoto } from './tiktok-post.js';
import { clearTikTokConsent, tikTokControls } from './tiktok-options.js';

const waitingStates = ['pending_review', 'pending_approval', 'changes_requested', 'awaiting_time'];
const labels = {
  pending_review: '검토 대기',
  pending_approval: '승인 대기',
  changes_requested: '수정 요청',
  awaiting_time: '시각 재설정 필요',
  draft: '임시 저장',
  scheduled: '예약됨',
  published: '게시 완료',
  publishing: '발행 중',
  failed: '발행 실패',
  template: '템플릿',
};
const dayNames = ['일', '월', '화', '수', '목', '금', '토'];
const dateFormat = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' });
const clockFormat = new Intl.DateTimeFormat('ko-KR', {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function element(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(label, action, kind = '') {
  const node = element('button', 'post-button ' + kind, label);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

function field(label, control) {
  const node = element('label', 'post-field');
  control.setAttribute('aria-label', label);
  node.append(element('span', '', label), control);
  return node;
}

function head(title, ...actions) {
  const header = element('header', 'post-heading');
  const nav = element('div', 'post-actions');
  nav.append(...actions);
  header.append(element('h1', '', title), nav);
  return header;
}

function dateInputValue(date) {
  const offsetDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return offsetDate.toISOString().slice(0, 16);
}

function titleOf(post) {
  return (
    post.title ||
    post.text.trim().split('\n')[0] ||
    post.targets.find((t) => t.text?.trim())?.text?.split('\n')[0] ||
    '미디어 게시물'
  );
}

function targetKey(target) {
  return JSON.stringify([target.channel, target.accountId ?? null]);
}

function stateLabel(status) {
  const pill = element('span', 'post-status', labels[status] ?? status);
  pill.dataset.status = status;
  return pill;
}

function setError(box, error) {
  box.textContent = error?.message || String(error);
  box.hidden = false;
  box.scrollIntoView?.({ block: 'nearest' });
}

function makeSelect(options, selected) {
  const select = element('select', 'post-control');
  for (const [value, label] of options) {
    const option = element('option', '', label);
    option.value = value;
    select.append(option);
  }
  select.value = selected;
  return select;
}

function showPreview(preview, target, text, accounts, library, ctx) {
  preview.replaceChildren(element('h2', '', '게시물 미리보기'));
  if (!target) {
    preview.append(element('p', 'post-empty', '채널을 선택하면 게시물 모양을 미리 볼 수 있습니다.'));
    return;
  }
  preview.append(previewCard(target, text, accounts, library, ctx));
  for (const [index, reply] of (target.options?.replies ?? []).entries()) {
    const segment = { ...target, media: reply.media, options: { topicTag: reply.topicTag } };
    const card = previewCard(segment, reply.text, accounts, library, ctx);
    card.prepend(element('small', 'post-hint', index + 2 + '번째 글'));
    preview.append(card);
  }
}

function previewCard(target, text, accounts, library, ctx) {
  const channel = channels[target.channel];
  const card = element('article', 'post-preview-card');
  card.dataset.platform = target.channel;
  const byline = element('div', 'post-preview-byline');
  const avatar = element('span', 'post-channel-icon', channel.icon);
  const name = accounts.find((a) => a.id === target.accountId)?.name || channel.name;
  const identity = element('div');
  const kind = ['facebook', 'instagram'].includes(target.channel) ? metaType(target) : null;
  identity.append(
    element('strong', '', name),
    element('small', '', channel.name + (kind ? ' ' + metaTypeNames[kind] : '') + ' · 미리보기'),
  );
  byline.append(avatar, identity);
  if (target.channel === 'linkedin') byline.append(element('span', 'post-linkedin', 'in'));
  card.append(byline);
  const photoPost = isTikTokPhoto(target);
  if(target.options?.collaborators?.length) card.append(element('small','post-hint','공동 작업자 초대 · '+target.options.collaborators.map(h=>'@'+h).join(', ')));
  if (photoPost && target.options?.photoTitle) card.append(element('h3', '', target.options.photoTitle));
  if (target.options?.topicTag)
    card.append(element('small', 'post-hint', '주제 · ' + target.options.topicTag));
  if (target.options?.communityId)
    card.append(element('small', 'post-hint', '커뮤니티 · ' + target.options.communityId));
  if (kind !== 'story' && (text || !target.media?.length))
    card.append(element('p', 'post-preview-text', text || '여기에 원고가 표시됩니다.'));
  if (target.options?.firstComment && kind !== 'story')
    card.append(element('p', 'post-hint', '첫 댓글 · ' + target.options.firstComment));
  for (const [index, medium] of (target.media ?? []).entries()) {
    // Explicit links avoid fetching third-party tracking content when opening a draft.
    const link = element(
      'a',
      'post-media-preview',
      { image: '이미지', video: '동영상', document: '문서', gif: 'GIF' }[medium.type] + ' 열기 ↗',
    );
    const parsed = medium.url ? URL.parse(medium.url) : null;
    if (medium.mediaId) {
      link.textContent = library.find((m) => m.id === medium.mediaId)?.name || '라이브러리 파일 열기';
      link.href = ctx.mediaUrl(medium.mediaId);
      link.target = '_blank';
      link.rel = 'noreferrer';
    } else if (parsed?.protocol === 'https:') {
      link.href = parsed.href;
      link.target = '_blank';
      link.rel = 'noreferrer';
    }
    if (photoPost && medium.type === 'image') {
      const caption =
        index + 1 + '번째 사진' + (index === (target.options?.coverIndex ?? 0) ? ' · 표지' : '');
      const figure = element('figure', 'post-photo-preview');
      figure.append(element('figcaption', '', caption));
      const display = () => {
        const img = element('img');
        img.alt = caption;
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        img.src = link.href;
        figure.prepend(img);
      };
      if (medium.mediaId) display();
      else if (parsed?.protocol === 'https:')
        figure.append(
          button('사진 미리보기', (e) => {
            e.currentTarget.remove();
            display();
          }),
        );
      figure.append(link);
      card.append(figure);
    } else card.append(link);
  }
  const foot = element(
    'div',
    'post-preview-foot',
    {
      threads: '좋아요　 답글　 리포스트',
      linkedin: '추천　 댓글　 퍼가기',
      instagram: '좋아요　 댓글　 공유',
      facebook: '좋아요　 댓글　 공유',
      x: '답글　 재게시　 마음',
      tiktok: '좋아요　 댓글　 공유',
      youtube: '좋아요　 공유',
    }[target.channel],
  );
  card.append(foot);
  return card;
}

function repetitionControls(timing, time, working) {
  if (working.status === 'template') return () => ({});
  if (working.seriesId && ['scheduled', ...waitingStates].includes(working.status)) {
    const remaining = element('input');
    remaining.type = 'checkbox';
    const row = element('label', 'post-check');
    row.append(remaining, document.createTextNode('이번 회차부터 남은 예약에도 원고 변경·취소 적용'));
    timing.append(element('small', '', '반복 예약 ' + working.seriesIndex + '회차'), row);
    return (action) =>
      remaining.checked && ['schedule', 'draft'].includes(action) ? { applyToRemaining: true } : {};
  }
  if (working.status !== 'draft') return () => ({});
  const enabled = element('input');
  enabled.type = 'checkbox';
  enabled.dataset.repeatEnabled = '';
  const row = element('label', 'post-check');
  row.append(enabled, document.createTextNode('이 게시물 반복'));
  const controls = element('div', 'post-repeat');
  const unit = makeSelect(
    [
      ['day', '일'],
      ['week', '주'],
      ['month', '개월'],
    ],
    'week',
  );
  const interval = element('input', 'post-control');
  interval.type = 'number';
  interval.min = '1';
  interval.max = '12';
  interval.value = '1';
  const ending = makeSelect(
    [
      ['count', '횟수 지정'],
      ['until', '날짜 지정'],
    ],
    'count',
  );
  const count = element('input', 'post-control');
  count.type = 'number';
  count.min = '1';
  count.max = '60';
  count.value = '4';
  const until = element('input', 'post-control');
  until.type = 'date';
  const weekdays = element('div', 'post-chips');
  const checks = dayNames.map((name, n) => {
    const input = element('input');
    input.type = 'checkbox';
    input.checked = n === (time.value ? new Date(time.value) : new Date()).getDay();
    const label = element('label', 'post-check');
    label.append(input, document.createTextNode(name));
    weekdays.append(label);
    return input;
  });
  const times = field('총 회차', count);
  const last = field('종료일', until);
  const summary = element('p', 'post-repeat-summary');
  summary.setAttribute('aria-live', 'polite');
  controls.append(
    field('간격', interval),
    field('단위', unit),
    weekdays,
    field('종료 방식', ending),
    times,
    last,
    summary,
  );
  const rule = () => ({
    unit: unit.value,
    interval: Number(interval.value),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(unit.value === 'week'
      ? { weekdays: checks.flatMap((check, i) => (check.checked ? [i] : [])) }
      : {}),
    ...(ending.value === 'count' ? { count: Number(count.value) } : { until: until.value }),
  });
  function preview() {
    controls.hidden = !enabled.checked;
    weekdays.hidden = unit.value !== 'week';
    times.hidden = ending.value !== 'count';
    last.hidden = ending.value !== 'until';
    if (!enabled.checked) return;
    try {
      const dates = recurringDates(time.value, rule());
      const first = new Date(dates[0]),
        lastDate = new Date(dates.at(-1));
      summary.textContent =
        '총 ' +
        dates.length +
        '회 · 첫 예약 ' +
        dateFormat.format(first) +
        ' ' +
        clockFormat.format(first) +
        ' · 마지막 ' +
        dateFormat.format(lastDate) +
        ' ' +
        clockFormat.format(lastDate);
    } catch (err) {
      summary.textContent = err.message;
    }
  }
  controls.addEventListener('input', preview);
  enabled.onchange = preview;
  time.addEventListener('input', preview);
  timing.append(row, controls);
  preview();
  return (action) => (action === 'schedule' && enabled.checked ? { repeat: rule() } : {});
}

function youtubeControls(target, editable, changed) {
  const box = element('section', 'post-video-options');
  const options = (target.options ??= {});
  box.append(element('h3', '', '영상 발행 설정'));
  function toggle(text, key, initial = false, locked = false) {
    const control = element('input');
    control.type = 'checkbox';
    control.checked = options[key] ?? initial;
    control.disabled = !editable || locked;
    control.onchange = () => {
      options[key] = control.checked;
    };
    const label = element('label', 'post-check');
    label.append(control, document.createTextNode(text));
    return label;
  }
  function choice(text, key, choices) {
    const input = makeSelect([['', '선택해 주세요'], ...choices], options[key] ?? '');
    input.disabled = !editable;
    input.onchange = () => {
      if (input.value) options[key] = input.value;
      else delete options[key];
    };
    return field(text, input);
  }

  const title = element('input', 'post-control');
  title.maxLength = 100;
  title.value = options.title ?? '';
  title.disabled = !editable;
  title.oninput = () => {
    options.title = title.value;
    changed();
  };
  const audience = makeSelect(
    [
      ['', '선택해 주세요'],
      ['yes', '아동용'],
      ['no', '아동용 아님'],
    ],
    options.madeForKids === undefined ? '' : options.madeForKids ? 'yes' : 'no',
  );
  audience.disabled = !editable;
  audience.onchange = () => {
    if (audience.value) options.madeForKids = audience.value === 'yes';
    else delete options.madeForKids;
  };
  box.append(
    field('동영상 제목', title),
    choice('공개 범위', 'privacyStatus', [
      ['private', '비공개'],
      ['unlisted', '일부 공개'],
      ['public', '공개'],
    ]),
    field('시청자층', audience),
    toggle('사실적으로 보이는 변경·합성 콘텐츠', 'containsSyntheticMedia'),
  );
  return box;
}

async function editor(page, ctx, original, options = {}) {
  page.replaceChildren();
  const working = original
    ? structuredClone(original)
    : { title: '', text: '', targets: [], status: 'draft' };
  const template = working.status === 'template';
  const isScheduled = ['scheduled', ...waitingStates].includes(working.status);
  const editable =
    !['client'].includes(ctx.workspace?.role) &&
    (isScheduled || ['template', 'draft'].includes(working.status));
  const back = () => (options.back ? options.back() : ctx.navigate('posts'));
  const heading = head(
    template ? '템플릿 편집' : original?.id ? (editable ? '게시물 편집' : '게시물 상세') : '새 게시물',
    button('게시물 목록', back),
  );
  const errorBox = element('div', 'post-error');
  errorBox.hidden = true;
  errorBox.setAttribute('role', 'alert');
  const left = element('div', 'post-form-column');
  const preview = element('aside', 'post-preview panel');
  const columns = element('div', 'post-columns');
  columns.append(left, preview);
  // Banned expressions only warn, as in Posteady: scheduling and publishing stay available.
  const bannedBox = element('div', 'post-banned');
  bannedBox.setAttribute('role', 'status');
  bannedBox.hidden = true;
  page.append(heading, errorBox, bannedBox, columns);
  let accounts, library, brand, terms;
  const platformOptions = new Map();
  try {
    const [accountData, media, preferences, voice] = await Promise.all([
      ctx.api('/api/accounts'),
      ctx.api('/api/media'),
      ctx.api('/api/brand'),
      ctx.api('/api/personas').catch(() => null),
    ]);
    terms = voice?.settings?.terms ?? [];
    brand = preferences;
    accounts = accountData.accounts;
    library = media;
  } catch (error) {
    setError(errorBox, error);
    return;
  }
  const destinations = Object.keys(channels).flatMap((channel) => {
    const matched = accounts.filter((a) => a.channel === channel);
    return matched.length ? matched.map((a) => ({ channel, accountId: a.id })) : [{ channel }];
  });
  for (const target of working.targets) {
    if (!destinations.some((d) => targetKey(d) === targetKey(target)))
      destinations.push({ channel: target.channel, accountId: target.accountId });
  }
  let active = working.targets[0];
  const channelPanel = element('section', 'post-section panel');
  const chips = element('div', 'post-chips');
  const groupWarning = element('p', 'post-hint');
  groupWarning.setAttribute('role', 'status');
  channelPanel.append(element('h2', '', '발행 채널'), chips, groupWarning);
  const writing = element('section', 'post-section panel');
  const title = element('input', 'post-control');
  title.maxLength = 300;
  title.value = working.title;
  title.placeholder = '게시물을 구분할 이름';
  const shared = element('textarea', 'post-control post-primary-text');
  shared.rows = 6;
  shared.placeholder = '채널에 공유할 내용을 작성하세요.';
  shared.value = working.text;
  const disclosure = makeSelect(
    Object.entries(coupangModes),
    working.coupangDisclosure ?? brand.coupangDisclosure ?? 'standard',
  );
  disclosure.disabled = !editable;
  const disclosureField = field('쿠팡 파트너스 대가성 표시', disclosure);
  const disclosureHelp = element('small', 'post-hint');
  disclosureField.append(disclosureHelp);
  const displayMode = () => (editable ? disclosure.value : working.coupangDisclosure);
  const publication = (target) => disclosedTarget(target, shared.value, displayMode());
  disclosure.onchange = () => {
    for (const t of working.targets)
      if (affiliateTarget(t, shared.value)) clearTikTokConsent(t, variants);
    refreshPreview();
  };
  writing.append(field('관리용 제목', title), field('공통 원고', shared), disclosureField);
  const variants = element('section', 'post-section panel');
  const timing = element('section', 'post-section panel');
  const actions = element('div', 'post-actions post-save');
  left.append(channelPanel, writing, variants, timing, actions);
  const scheduleTime = element('input', 'post-control');
  scheduleTime.type = 'datetime-local';
  if (working.scheduledAt) scheduleTime.value = dateInputValue(new Date(working.scheduledAt));
  else if (options.date) scheduleTime.value = dateInputValue(options.date);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  timing.append(
    field('예약 시각 · ' + timezone, scheduleTime),
    button('시간표의 다음 빈 시각', async () => {
      try {
        const ids = working.targets.map((t) => t.accountId);
        const { scheduledAt } = await ctx.api('/api/bulk/next', {
          method: 'POST',
          body: { accountIds: ids },
        });
        scheduleTime.value = dateInputValue(new Date(scheduledAt));
        scheduleTime.dispatchEvent(new Event('input'));
      } catch (error) {
        setError(errorBox, error);
      }
    }),
  );
  const suggestion = element('small', 'post-hint');
  timing.append(
    button('성과로 시각 추천', async () => {
      try {
        const { recommendation: r } = await ctx.api('/api/schedule/recommend', {
          method: 'POST',
          body: { accountIds: working.targets.map((t) => t.accountId), timezone },
        });
        if (!r) {
          suggestion.textContent = '최근 90일 동안 발행한 게시물의 반응 데이터가 필요합니다.';
          return;
        }
        scheduleTime.value = dateInputValue(new Date(r.scheduledAt));
        scheduleTime.dispatchEvent(new Event('input'));
        suggestion.textContent =
          '같은 요일·시간대 게시물 ' + r.samples + '건의 평균 반응 ' + r.average.toFixed(1) + '건';
      } catch (err) {
        setError(errorBox, err);
      }
    }),
    suggestion,
  );
  if (!editable || template) timing.hidden = true;
  const repeating = repetitionControls(timing, scheduleTime, working);
  let counter, issue;
  function bannedReport() {
    const sections = [{ label: '공통 원고', text: shared.value }];
    for (const t of working.targets) {
      const account = accounts.find((a) => a.id === t.accountId);
      const name = channels[t.channel].name + (account ? ' · ' + account.name : '');
      if (typeof t.text === 'string') sections.push({ label: name + ' 원고', text: t.text });
      for (const [i, reply] of (t.options?.replies ?? []).entries())
        sections.push({ label: name + ' ' + (i + 2) + '번째 글', text: reply.text ?? '' });
      if (t.options?.firstComment) sections.push({ label: name + ' 첫 댓글', text: t.options.firstComment });
      if (t.channel === 'youtube' && t.options?.title) sections.push({ label: name + ' 제목', text: t.options.title });
    }
    return { sections, ...findExpressions(terms, sections) };
  }
  function showBanned() {
    const report = bannedReport();
    bannedBox.hidden = !editable || !report.total;
    if (bannedBox.hidden) return report;
    const list = element('ul');
    for (const m of report.matches.slice(0, 10))
      list.append(element('li', '', m.label + ' · ' + m.term + ' — ' + excerpt(report.sections[m.section].text, m)));
    bannedBox.replaceChildren(
      element('strong', '', '금칙어 ' + report.total + '곳'),
      list,
      element(
        'small',
        '',
        (report.total > 10 ? '먼저 나온 10곳을 표시했습니다. ' : '') + '금칙어가 있어도 예약과 게시는 막지 않습니다.',
      ),
    );
    return report;
  }
  function refreshPreview() {
    showBanned();
    const disclosureMissing = working.targets.some(
      (t) =>
        t.channel === 'tiktok' &&
        t.options?.discloseContent &&
        !t.options.brandOrganicToggle &&
        !t.options.brandContentToggle,
    );
    for (const submit of actions.querySelectorAll('[data-publish]')) {
      submit.disabled = !!page.dataset.saving || disclosureMissing;
      submit.title = disclosureMissing ? 'TikTok 홍보 콘텐츠 유형을 선택하세요.' : '';
    }
    const repeat = timing.querySelector('[data-repeat-enabled]');
    if (repeat) {
      repeat.disabled = working.targets.some((t) => t.options?.replies?.length);
      if (repeat.disabled && repeat.checked) {
        repeat.checked = false;
        repeat.dispatchEvent(new Event('change'));
      }
    }
    disclosureField.hidden =
      (!editable && !working.coupangDisclosure) ||
      (!hasCoupangLink(shared.value) && !working.targets.some((t) => affiliateTarget(t, shared.value)));
    disclosureHelp.textContent =
      disclosure.value === 'topic'
        ? 'Threads 첫 글의 주제 태그는 광고로 표시됩니다. 링크가 있는 답글·첫 댓글과 다른 채널에는 [광고]가 붙습니다.'
        : '문구는 첫 글과 제휴 링크가 있는 답글·첫 댓글 맨 앞에 표시됩니다.';
    const output = active && publication(active);
    const caption = output?.text ?? shared.value;
    showPreview(preview, output, caption, accounts, library, ctx);
    const tagInput = variants.querySelector('[data-first-topic]');
    if (tagInput) {
      const locked = displayMode() === 'topic' && affiliateTarget(active, shared.value);
      tagInput.disabled = locked || !editable;
      if (locked) {
        tagInput.value = '광고';
        tagInput.dataset.adTag = '';
      } else if (tagInput.hasAttribute('data-ad-tag')) {
        tagInput.value = active.options?.topicTag ?? '';
        delete tagInput.dataset.adTag;
      }
    }
    for (const count of variants.querySelectorAll('[data-reply-count]')) {
      const reply = output?.options?.replies?.[Number(count.dataset.replyCount)];
      if (reply)
        count.textContent =
          characterCount(active.channel, reply.text) + '/' + channels[active.channel].limit;
    }
    if (active && counter) {
      const count = characterCount(active.channel, caption);
      const limit = isTikTokPhoto(active) ? 4000 : channels[active.channel].limit;
      counter.textContent =
        count.toLocaleString('ko-KR') +
        '/' +
        limit.toLocaleString('ko-KR') +
        (active.channel === 'youtube' ? '바이트' : '');
      counter.classList.toggle('over', count > limit);
      issue.textContent = targetIssue(active, shared.value, displayMode());
      counter.hidden =
        ['instagram', 'facebook'].includes(active.channel) && metaType(active) === 'story';
    }
  }
  function renderChips() {
    chips.replaceChildren();
    const assigned = new Set(
      working.targets.map((t) => accounts.find((a) => a.id === t.accountId)?.groupName).filter(Boolean),
    );
    groupWarning.textContent =
      assigned.size > 1
        ? '여러 그룹의 계정을 함께 선택했습니다. 발행 대상을 확인하세요. ' + [...assigned].join(' · ')
        : '';
    const ordered = [...destinations].sort((a, b) =>
      (accounts.find((x) => x.id === a.accountId)?.groupName ?? '').localeCompare(
        accounts.find((x) => x.id === b.accountId)?.groupName ?? '',
        'ko',
      ),
    );
    let lastGroup = '';
    for (const target of ordered) {
      const key = targetKey(target);
      const selected = working.targets.find((t) => targetKey(t) === key);
      const account = accounts.find((a) => a.id === target.accountId);
      if (account?.groupName && lastGroup !== account.groupName) {
        chips.append(element('strong', 'post-hint', account.groupName));
        lastGroup = account.groupName;
      }
      const chip = button(
        channels[target.channel].name +
          (account
            ? ' · ' + account.name + (account.accountType === 'organization' ? ' (회사 페이지)' : '')
            : ''),
        () => {
          if (selected) {
            working.targets = working.targets.filter((t) => t !== selected);
            if (active === selected) active = working.targets[0];
          } else {
            const placeholder =
              target.accountId &&
              working.targets.find((t) => t.channel === target.channel && !t.accountId);
            if (placeholder) {
              placeholder.accountId = target.accountId;
              active = placeholder;
            } else {
              active = { ...target };
              working.targets.push(active);
            }
          }
          renderChips();
          renderVariants();
        },
        'post-chip',
      );
      chip.setAttribute('aria-pressed', String(Boolean(selected)));
      chip.disabled = !editable;
      chips.append(chip);
    }
  }
  function mediaFields(target, channel = target.channel, accountId = target.accountId) {
    const wrap = element('div', 'post-media');
    wrap.append(element('h3', '', '첨부 미디어'));
    const photo = isTikTokPhoto(target);
    function changeMedia(action) {
      const cover = target.media?.[target.options?.coverIndex ?? 0];
      action();
      if (photo && target.options) target.options.coverIndex = Math.max(0, target.media.indexOf(cover));
      clearTikTokConsent(target, variants);
      renderVariants();
    }
    function order(line, index) {
      if (!editable || (!photo && channel !== 'x') || target.media.length < 2) return;
      const move = (offset) =>
        changeMedia(() => {
          const [item] = target.media.splice(index, 1);
          target.media.splice(index + offset, 0, item);
        });
      if (index > 0) line.append(button('앞으로 이동', () => move(-1)));
      if (index < target.media.length - 1) line.append(button('뒤로 이동', () => move(1)));
    }
    for (const [index, file] of (target.media ?? []).entries()) {
      const line = element('div', 'post-media-row');
      if (file.mediaId) {
        const name = library.find((m) => m.id === file.mediaId)?.name || '삭제된 라이브러리 파일';
        line.append(element('span', '', name));
        if (editable)
          line.append(
            button('제거', () =>
              changeMedia(() => {
                target.media = target.media.filter((f) => f !== file);
              }),
            ),
          );
        order(line, index);
        wrap.append(line);
        continue;
      }
      const type = makeSelect(
        [
          ['image', '이미지'],
          ['video', '동영상'],
          ['gif', 'GIF'],
          ['document', '문서'],
        ],
        file.type,
      );
      const input = element('input', 'post-control');
      input.type = 'url';
      input.placeholder = 'https://…';
      input.value = file.url;
      input.setAttribute('aria-label', '미디어 HTTPS 주소');
      type.setAttribute('aria-label', '첨부 형식');
      input.disabled = !editable;
      type.disabled = !editable || photo;
      type.onchange = () => {
        file.type = type.value;
        clearTikTokConsent(target, variants);
        if (target.channel === 'instagram' && !target.options?.postType) renderVariants();
        else refreshPreview();
      };
      input.oninput = () => {
        file.url = input.value.trim();
        clearTikTokConsent(target, variants);
        refreshPreview();
      };
      line.append(type, input);
      if (editable)
        line.append(
          button('제거', () =>
            changeMedia(() => {
              target.media = target.media.filter((f) => f !== file);
            }),
          ),
        );
      order(line, index);
      wrap.append(line);
    }
    if (editable && library.length) {
      const files =
        target.channel === 'linkedin'
          ? library.filter((m) =>
              ['image/jpeg', 'image/png', 'image/gif', 'application/pdf','video/mp4'].includes(m.mime),
            )
          : channel === 'tiktok'
            ? library.filter((m) =>
                photo
                  ? ['image/jpeg', 'image/webp'].includes(m.mime)
                  : ['video/webm', 'video/quicktime', 'video/mp4'].includes(m.mime),
              )
            : channel === 'x'
              ? library.filter((m) => Object.hasOwn(xMediaTypes, m.mime))
              : library;
      const pick = makeSelect([['', '파일 선택'], ...files.map((m) => [m.id, m.name])], '');
      pick.onchange = () => {
        const m = library.find((m) => m.id === pick.value);
        if (!m) return;
        const type =
          m.mime === 'image/gif'
            ? 'gif'
            : m.mime.startsWith('video/')
              ? 'video'
              : m.mime.startsWith('image/')
                ? 'image'
                : 'document';
        changeMedia(() => (target.media ??= []).push({ mediaId: m.id, type }));
      };
      wrap.append(field('라이브러리에서 첨부', pick));
    }
    if (target.channel === 'linkedin')
      wrap.append(
        element(
          'small',
          'post-hint',
          '사진 최대 20개, MP4 영상 한 개 또는 PDF 한 개를 선택하세요. PDF는 100MB, 300페이지까지 지원합니다.',
        ),
      );
    if (channel === 'x') {
      wrap.append(
        element(
          'small',
          'post-hint',
          '이 글에 사진 최대 4장(각 5MB), GIF 한 개(15MB) 또는 동영상 한 개(4GB)를 첨부할 수 있습니다.',
        ),
      );
      if (target.media?.some((file) => file.type === 'video'))
        wrap.append(
          element(
            'small',
            'post-hint',
            'X 영상은 0.5초 이상이어야 합니다. 일반 계정은 최대 20분, Premium·인증 계정은 최대 125분입니다. MP4(H.264·AAC)를 권장합니다.',
          ),
        );
      if (accountId && !accounts.find((a) => a.id === accountId)?.mediaWrite)
        wrap.append(
          element(
            'small',
            'post-hint',
            '미디어를 발행하려면 계정 연결에서 X 업로드 권한을 다시 승인하세요.',
          ),
        );
    }
    if (editable && !['x', 'linkedin'].includes(channel) && (channel !== 'tiktok' || photo))
      wrap.append(
        button('미디어 URL 추가', () => {
          changeMedia(() =>
            (target.media ??= []).push({
              type: target.options?.postType === 'reel' ? 'video' : 'image',
              url: '',
            }),
          );
          variants.querySelector('.post-media-row:last-of-type input')?.focus();
        }),
      );
    return wrap;
  }
  function chainFields(target) {
    const platform = channels[target.channel],
      limits = platform.chainLimit;
    const settings = (target.options ??= {});
    const outer = element('section', 'post-form-column');
    function optionField(key, label, holder) {
      const input = element('input', 'post-control');
      input.disabled = !editable;
      input.value = holder[key] ?? '';
      if (key === 'topicTag' && holder === settings) input.dataset.firstTopic = '';
      input.oninput = () => {
        if (input.value.trim()) holder[key] = input.value.trim();
        else delete holder[key];
        refreshPreview();
      };
      return field(label, input);
    }
    if (target.channel === 'threads') outer.append(optionField('topicTag', '첫 글 주제 태그', settings));
    else outer.append(optionField('communityId', 'X 커뮤니티 ID (선택)', settings));
    const replies = settings.replies ?? [];
    replies.forEach((reply, index) => {
      const box = element('section', 'post-section');
      const text = element('textarea', 'post-control');
      text.rows = 3;
      text.value = reply.text;
      text.disabled = !editable;
      const count = element('small', 'post-count');
      count.dataset.replyCount = String(index);
      const drawCount = () => {
        count.textContent = characterCount(target.channel, text.value) + '/' + platform.limit;
      };
      text.oninput = () => {
        reply.text = text.value;
        drawCount();
        refreshPreview();
      };
      drawCount();
      box.append(field(index + 2 + '번째 글', text), count);
      if (target.channel === 'threads')
        box.append(optionField('topicTag', index + 2 + '번째 글 주제 태그', reply));
      const media = element('details');
      media.append(
        element('summary', '', '이 글의 미디어 ' + (reply.media?.length ?? 0) + '개'),
        mediaFields(reply, target.channel, target.accountId),
      );
      box.append(media);
      if (editable) {
        const actions = element('div', 'post-actions');
        const move = (offset) => {
          [replies[index], replies[index + offset]] = [replies[index + offset], replies[index]];
          renderVariants();
        };
        if (index > 0) actions.append(button('앞으로 이동', () => move(-1)));
        if (index < replies.length - 1) actions.append(button('뒤로 이동', () => move(1)));
        actions.append(
          button('이 글 제거', () => {
            replies.splice(index, 1);
            renderVariants();
          }),
        );
        box.append(actions);
      }
      outer.append(box);
    });
    if (editable) {
      const add = button('이어 쓸 글 추가', () => {
        (settings.replies ??= []).push({ text: '' });
        renderVariants();
      });
      add.disabled = !!working.seriesId || replies.length + 1 >= limits;
      outer.append(
        add,
        element('small', 'post-hint', '첫 글 포함 ' + (replies.length + 1) + '/' + limits + '개'),
      );
    }
    return outer;
  }
  function renderVariants() {
    counter = issue = null;
    variants.replaceChildren(element('h2', '', '채널별 원고'));
    if (!active) {
      variants.hidden = true;
      refreshPreview();
      return;
    }
    variants.hidden = false;
    const tabs = element('div', 'post-chips');
    for (const target of working.targets) {
      const account = accounts.find((a) => a.id === target.accountId);
      const tab = button(
        channels[target.channel].name +
          (account
            ? ' · ' + account.name + (account.accountType === 'organization' ? ' (회사 페이지)' : '')
            : ''),
        () => {
          active = target;
          renderVariants();
        },
        'post-tab',
      );
      tab.setAttribute('aria-pressed', String(target === active));
      tabs.append(tab);
    }
    const customize = element('input');
    customize.type = 'checkbox';
    customize.checked = active.text !== undefined;
    customize.disabled = !editable;
    const label = element('label', 'post-check');
    label.append(customize, document.createTextNode('이 채널의 원고를 따로 작성'));
    customize.onchange = () => {
      clearTikTokConsent(active, variants);
      if (customize.checked) active.text = shared.value;
      else delete active.text;
      renderVariants();
    };
    variants.append(tabs);
    if (active.channel === 'tiktok') {
      const photo = isTikTokPhoto(active);
      const select = makeSelect(
        [
          ['video', '동영상'],
          ['photo', '사진'],
        ],
        photo ? 'photo' : 'video',
      );
      select.disabled = !editable;
      select.onchange = () => {
        (active.options ??= {}).postType = select.value;
        if(select.value==='story') delete active.options.collaborators;
        clearTikTokConsent(active, variants);
        renderVariants();
      };
      variants.append(field('TikTok 게시 유형', select));
      if (photo)
        variants.append(
          element(
            'p',
            'post-hint',
            'JPEG·WebP 사진 1~35장, 한 장당 최대 20MB·1080p. 외부 사진은 TikTok에 등록된 공개 HTTPS 주소를 사용하세요.',
          ),
        );
    }
    const meta = ['instagram', 'facebook'].includes(active.channel);
    const kind = meta ? metaType(active) : null;
    if (meta) {
      const select = makeSelect(Object.entries(metaTypeNames), kind);
      select.disabled = !editable;
      select.onchange = () => {
        (active.options ??= {}).postType = select.value;
        // Stories accept neither collaborators nor comments.
        if (select.value === 'story') {
          delete active.options.collaborators;
          delete active.options.firstComment;
        }
        renderVariants();
      };
      variants.append(field(channels[active.channel].name + ' 게시 유형', select));
      if(active.channel==='instagram' && kind!=='story'){
        const handles=element('input','post-control');
        handles.placeholder='@사용자명, @사용자명';
        handles.disabled=!editable;handles.value=(active.options?.collaborators||[]).map(h=>'@'+h).join(', ');
        handles.oninput=()=>{
          const values=handles.value.split(/[,\s]+/).filter(Boolean).map(h=>h.replace(/^@/,'').toLowerCase());
          if(values.length) (active.options??={}).collaborators=values;
          else if(active.options) delete active.options.collaborators;
          refreshPreview();
        };
        variants.append(field('Instagram 공동 작업자',handles),element('small','post-hint','최대 3명까지 초대할 수 있습니다. 상대가 수락하면 공동 게시물로 표시됩니다.'));
      }
      const note =
        kind === 'story'
          ? (active.channel === 'instagram'
              ? 'JPEG 한 장(8MB 이하) 또는 MOV·MP4 영상 3~60초.'
              : '사진 한 장(10MB 이하) 또는 9:16 영상 3~60초.') + ' 스토리에는 미디어만 올라갑니다.'
          : kind === 'reel'
            ? active.channel === 'facebook'
              ? '9:16 영상 한 개, 3~90초.'
              : 'MOV·MP4 영상 한 개, 3초~15분.'
            : active.channel === 'instagram' &&
                active.media?.length === 1 &&
                active.media[0].type === 'video'
              ? '한 개의 영상은 릴스로 게시되어 피드에도 공유됩니다.'
              : '';
      if (note) variants.append(element('p', 'post-hint', note));
    }
    if (kind !== 'story') variants.append(label);
    if (active.text !== undefined && kind !== 'story') {
      const custom = element('textarea', 'post-control');
      custom.rows = 4;
      custom.value = active.text;
      custom.disabled = !editable;
      custom.setAttribute('aria-label', channels[active.channel].name + ' 원고');
      custom.oninput = () => {
        active.text = custom.value;
        clearTikTokConsent(active, variants);
        refreshPreview();
      };
      variants.append(custom);
    }
    if (Object.hasOwn(firstCommentLimits, active.channel) && kind !== 'story') {
      const comment = element('textarea', 'post-control');
      comment.rows = 2;
      comment.value = active.options?.firstComment ?? '';
      comment.disabled = !editable;
      comment.placeholder = '발행 직후 내 계정으로 남길 댓글 (선택)';
      comment.oninput = () => {
        if (comment.value.trim()) (active.options ??= {}).firstComment = comment.value;
        else if (active.options) delete active.options.firstComment;
        refreshPreview();
      };
      variants.append(
        field(channels[active.channel].name + ' 첫 댓글', comment),
        element(
          'small',
          'post-hint',
          '게시가 확인된 뒤 한 번만 남깁니다. ' +
            (active.channel === 'linkedin'
              ? '최대 1,250자.'
              : '댓글 권한을 승인한 계정이 필요합니다.' +
                (active.channel === 'youtube' ? ' 아동용 동영상에는 달 수 없습니다.' : '')),
        ),
      );
    }
    counter = element('span', 'post-count');
    issue = element('span', 'post-hint');
    const checks = element('div', 'post-checks');
    checks.append(issue, counter);
    variants.append(checks, mediaFields(active));
    if (channels[active.channel].chainLimit) variants.append(chainFields(active));
    if (['x', 'linkedin', 'threads'].includes(active.channel)) {
      const minutes = element('input', 'post-control');
      minutes.type = 'number';
      minutes.min = 0;
      minutes.max = 43200;
      minutes.step = 1;
      minutes.disabled = !editable;
      minutes.value = active.options?.repostMinutes?.toString() ?? '';
      minutes.placeholder = '사용 안 함';
      minutes.oninput = () => {
        if (minutes.value === '') {
          if (active.options) delete active.options.repostMinutes;
        } else (active.options ??= {}).repostMinutes = Number(minutes.value);
      };
      variants.append(field('발행 후 자동 재게시까지 (분, 최대 30일)', minutes));
    }
    if (active.channel === 'tiktok')
      variants.append(tikTokControls(active, ctx, editable, platformOptions, refreshPreview));
    if (active.channel === 'youtube') variants.append(youtubeControls(active, editable, refreshPreview));
    refreshPreview();
  }
  title.disabled = shared.disabled = !editable;
  shared.oninput = () => {
    for (const t of working.targets) if (t.text === undefined) clearTikTokConsent(t, variants);
    refreshPreview();
  };
  renderChips();
  renderVariants();

  let pendingCreate;
  async function save(action) {
    if (page.dataset.saving) return;
    page.dataset.saving = '1';
    actions.querySelectorAll('button').forEach((b) => (b.disabled = true));
    errorBox.hidden = true;
    try {
      const copy = action === 'save-template' && !template;
      const status =
        action === 'save-template'
          ? 'template'
          : ['schedule', 'publish'].includes(action)
            ? 'scheduled'
            : 'draft';
      const path = status === 'template' ? '/api/templates' : '/api/posts';
      const patch = Boolean(original?.id && !copy);
      const body = {
        title: title.value,
        text: shared.value,
        targets: working.targets,
        coupangDisclosure: disclosure.value,
        status,
        ...repeating(action),
      };
      if (patch) body.version = original.version;
      if (action === 'schedule') {
        const date = new Date(scheduleTime.value);
        if (!Number.isFinite(date.getTime())) throw new Error('예약 날짜와 시간을 선택해 주세요.');
        body.scheduledAt =
          working.scheduledAt && scheduleTime.value === dateInputValue(new Date(working.scheduledAt))
            ? working.scheduledAt
            : date.toISOString();
      } else if (action === 'publish') body.publishNow = true;
      const banned = status === 'scheduled' ? bannedReport().total : 0;
      if (
        banned &&
        !window.confirm(
          '금칙어 ' + banned + '곳이 남아 있습니다. 그래도 ' + (action === 'publish' ? '발행할까요?' : '예약할까요?'),
        )
      )
        return;
      if (status === 'scheduled' && working.targets.some((t) => t.channel === 'x')) {
        const quote = await ctx.api('/api/billing/x-quote', {
          method: 'POST',
          body: { ...body, postId: patch ? original.id : undefined },
        });
        if (
          quote.enabled &&
          !window.confirm(
            'X 예약 총 ' +
              quote.total +
              '크레딧 · 이번 변경 ' +
              (quote.change >= 0 ? '차감 ' : '환급 ') +
              Math.abs(quote.change) +
              '크레딧. 진행할까요?',
          )
        )
          return;
      }
      if (!patch) {
        const signature = JSON.stringify([path, body]);
        if (pendingCreate?.signature !== signature)
          pendingCreate = { signature, id: crypto.randomUUID() };
        body.requestId = pendingCreate.id;
      }
      const saved = await ctx.api(path + (patch ? '/' + original.id : ''), {
        method: patch ? 'PATCH' : 'POST',
        body,
      });
      pendingCreate = null;
      ctx.notify(
        waitingStates.includes(saved.status)
          ? labels[saved.status] + ' 상태로 저장했습니다.'
          : {
              draft: '임시 저장했습니다.',
              schedule: '예약을 저장했습니다.',
              publish: '발행을 요청했습니다.',
              'save-template': '템플릿을 저장했습니다.',
            }[action],
      );
      if (copy) return;
      await back();
    } catch (error) {
      setError(errorBox, error);
    } finally {
      delete page.dataset.saving;
      actions.querySelectorAll('button').forEach((b) => (b.disabled = false));
      refreshPreview();
    }
  }
  if (editable) {
    actions.append(button('템플릿 저장', () => save('save-template')));
    if (!template) {
      const publish = button('지금 발행', () => save('publish'));
      const schedule = button(isScheduled ? '예약 변경' : '예약하기', () => save('schedule'), 'primary');
      publish.dataset.publish = schedule.dataset.publish = '';
      actions.append(
        button(isScheduled ? '예약 취소 후 임시 저장' : '임시 저장', () => save('draft')),
        publish,
        schedule,
      );
      refreshPreview();
    }
  } else {
    actions.append(stateLabel(working.status));
    if (ctx.workspace?.role !== 'client')
      actions.append(button('새 초안으로 복사', () => editor(page, ctx, asDraft(original), options)));
  }
}

function asDraft(post) {
  const targets = structuredClone(post.targets);
  for (const t of targets) if (t.channel === 'tiktok' && t.options) t.options.consent = false;
  return {
    title: post.title,
    text: post.text,
    targets,
    coupangDisclosure: post.coupangDisclosure,
    status: 'draft',
  };
}

async function listing(page, ctx, filter = 'all', searchTerm = '') {
  const refresh = () => listing(page, ctx, filter, search.value);
  const open = (post) => editor(page, ctx, post, { back: refresh });
  const heading = head(
    '게시물',
    button('대량 예약', () => ctx.navigate('bulk')),
    button('새 게시물', () => open(null), 'primary'),
  );
  const tabs = element('div', 'post-chips post-list-tabs');
  const search = element('input', 'post-control post-search');
  search.type = 'search';
  search.placeholder = '제목 또는 원고 검색';
  search.setAttribute('aria-label', '게시물 검색');
  search.value = searchTerm;
  const errorBox = element('div', 'post-error');
  errorBox.setAttribute('role', 'alert');
  errorBox.hidden = true;
  const items = element('div', 'post-list panel');
  const contents = element('div', 'post-list-view');
  contents.append(heading, tabs, search, errorBox, items);
  page.replaceChildren(contents);
  try {
    const [posts, templates] = await Promise.all([ctx.api('/api/posts'), ctx.api('/api/templates')]);
    const groups = [
      ['all', '전체'],
      ['draft', '임시 저장'],
      ['scheduled', '예약'],
      ['published', '게시 완료'],
      ['failed', '발행 실패'],
      ['approval', '검토·승인'],
      ['template', '템플릿'],
    ];
    function drawTabs() {
      tabs.replaceChildren();
      for (const [key, name] of groups) {
        const tab = button(
          name,
          () => {
            filter = key;
            drawTabs();
            drawRows();
          },
          'post-tab',
        );
        tab.setAttribute('aria-pressed', String(key === filter));
        tabs.append(tab);
      }
    }
    function drawRows() {
      const needle = search.value.trim().toLocaleLowerCase();
      const source = filter === 'template' ? templates : posts;
      const rows = source.filter(
        (p) =>
          (filter === 'all' ||
            filter === p.status ||
            (filter === 'approval' && waitingStates.includes(p.status))) &&
          [p.title, p.text, ...p.targets.map((t) => t.text || '')].some((s) =>
            s.toLocaleLowerCase().includes(needle),
          ),
      );
      items.replaceChildren();
      if (!rows.length) {
        items.append(
          element(
            'p',
            'post-empty',
            needle
              ? '검색 결과가 없습니다.'
              : filter === 'template'
                ? '저장한 템플릿이 없습니다.'
                : '표시할 게시물이 없습니다.',
          ),
        );
        return;
      }
      for (const post of rows) {
        const row = element('article', 'post-list-row');
        const info = element('div', 'post-list-info');
        const link = button(titleOf(post), () => open(post), 'post-title-link');
        const badges = element('div', 'post-actions');
        const platforms = [...new Set(post.targets.map((t) => channels[t.channel]?.name))].join(' · ');
        const date = new Date(post.scheduledAt || post.updatedAt);
        badges.append(stateLabel(post.status), element('small', '', platforms));
        if (post.seriesId) badges.append(element('small', '', '반복 ' + post.seriesIndex + '회차'));
        info.append(
          badges,
          link,
          element('small', '', dateFormat.format(date) + ' ' + clockFormat.format(date)),
        );
        const actions = element('div', 'post-actions');
        if (post.status === 'template')
          actions.append(button('초안으로 사용', () => open(asDraft(post)), 'primary'));
        if (['draft', 'template'].includes(post.status) && ctx.workspace?.role !== 'client') {
          actions.append(
            button('삭제', async () => {
              if (
                !window.confirm(
                  '이 ' + (post.status === 'template' ? '템플릿' : '초안') + '을 삭제할까요?',
                )
              )
                return;
              try {
                await ctx.api(
                  (post.status === 'template' ? '/api/templates/' : '/api/posts/') + post.id,
                  { method: 'DELETE', body: { version: post.version } },
                );
                await refresh();
              } catch (error) {
                setError(errorBox, error);
              }
            }),
          );
        }
        row.append(info, actions);
        items.append(row);
      }
    }
    search.oninput = drawRows;
    drawTabs();
    drawRows();
  } catch (error) {
    setError(errorBox, error);
  }
}

function shifted(date, days) {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  return copy;
}

function localKey(date) {
  return dateInputValue(date).slice(0, 10);
}

async function calendar(page, ctx, anchor = new Date(), mode = 'month') {
  const refresh = () => calendar(page, ctx, anchor, mode);
  function move(amount) {
    const next =
      mode === 'week'
        ? shifted(anchor, amount * 7)
        : new Date(anchor.getFullYear(), anchor.getMonth() + amount, 1);
    return calendar(page, ctx, next, mode);
  }
  const month = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const weekStart = shifted(anchor, -anchor.getDay());
  const period =
    mode === 'week'
      ? dateFormat.format(weekStart) + ' – ' + dateFormat.format(shifted(weekStart, 6))
      : new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long' }).format(month);
  const bar = element('div', 'post-calendar-bar');
  const nav = element('div', 'post-actions');
  nav.append(
    button('이전', () => move(-1)),
    button('오늘', () => calendar(page, ctx, new Date(), mode)),
    button('다음', () => move(1)),
  );
  const modes = element('div', 'post-chips');
  for (const [key, label] of [
    ['month', '월간'],
    ['week', '주간'],
  ]) {
    const option = button(label, () => calendar(page, ctx, anchor, key), 'post-tab');
    option.setAttribute('aria-pressed', String(key === mode));
    modes.append(option);
  }
  bar.append(element('h2', '', period), nav, modes);
  const grid = element('div', 'post-calendar ' + mode);
  const scroll = element('div', 'post-calendar-scroll');
  scroll.append(grid);
  const errorBox = element('div', 'post-error');
  errorBox.setAttribute('role', 'alert');
  errorBox.hidden = true;
  const frame = element('div', 'post-calendar-view');
  frame.append(
    head(
      '캘린더',
      button('대량 예약', () => ctx.navigate('bulk')),
      button('새 게시물', () => editor(page, ctx, null, { back: refresh }), 'primary'),
    ),
    bar,
    errorBox,
    scroll,
  );
  page.replaceChildren(frame);
  let posts;
  try {
    posts = (await ctx.api('/api/posts')).filter((p) => p.scheduledAt);
  } catch (error) {
    setError(errorBox, error);
    return;
  }
  const byDay = new Map();
  for (const post of posts) {
    const key = localKey(new Date(post.scheduledAt));
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key).push(post);
  }
  for (const values of byDay.values()) values.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
  const today = localKey(new Date());
  let dragged;
  function cell(date, hour) {
    const cell = element('div', 'post-calendar-cell');
    const key = localKey(date);
    cell.classList.toggle('is-today', key === today);
    if (mode === 'month') cell.classList.toggle('other-month', date.getMonth() !== month.getMonth());
    const newDate = new Date(date);
    newDate.setHours(hour ?? 9, 0, 0, 0);
    const create = button(
      hour === undefined ? String(date.getDate()) : '+',
      () => editor(page, ctx, null, { back: refresh, date: newDate }),
      'post-cell-create',
    );
    create.setAttribute(
      'aria-label',
      dateFormat.format(date) + ' ' + clockFormat.format(newDate) + ' 게시물 작성',
    );
    cell.append(create);
    for (const post of byDay.get(key) ?? []) {
      const due = new Date(post.scheduledAt);
      if (hour !== undefined && due.getHours() !== hour) continue;
      const event = button(
        clockFormat.format(due) + ' ' + titleOf(post),
        () => editor(page, ctx, post, { back: refresh }),
        'post-event',
      );
      event.title = (labels[post.status] ?? post.status) + ' · ' + titleOf(post);
      event.draggable =
        ['scheduled', ...waitingStates].includes(post.status) && ctx.workspace?.role !== 'client';
      event.ondragstart = (e) => {
        dragged = post;
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', post.id);
      };
      event.ondragend = () => {
        dragged = null;
      };
      cell.append(event);
    }
    cell.ondragover = (e) => {
      if (dragged) e.preventDefault();
    };
    cell.ondrop = async (e) => {
      e.preventDefault();
      const post = dragged;
      if (!post) return;
      dragged = null;
      const old = new Date(post.scheduledAt);
      const due = new Date(date);
      due.setHours(hour ?? old.getHours(), old.getMinutes(), 0, 0);
      try {
        await ctx.api('/api/posts/' + post.id, {
          method: 'PATCH',
          body: { version: post.version, scheduledAt: due.toISOString() },
        });
        ctx.notify('예약 시각을 변경했습니다.');
        await refresh();
      } catch (error) {
        setError(errorBox, error);
      }
    };
    return cell;
  }
  if (mode === 'month') {
    for (const name of dayNames) grid.append(element('div', 'post-day-name', name));
    const start = shifted(month, -month.getDay());
    const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
    const days = 7 * Math.ceil((month.getDay() + last.getDate()) / 7);
    for (let i = 0; i < days; i++) grid.append(cell(shifted(start, i)));
  } else {
    grid.append(element('div', 'post-day-name', '시간'));
    for (let day = 0; day < 7; day++)
      grid.append(
        element('div', 'post-day-name', dayNames[day] + ' ' + shifted(weekStart, day).getDate()),
      );
    for (let hour = 0; hour < 24; hour++) {
      grid.append(element('div', 'post-hour', String(hour).padStart(2, '0') + ':00'));
      for (let day = 0; day < 7; day++) grid.append(cell(shifted(weekStart, day), hour));
    }
  }
}

export async function renderPosts(root, ctx, view, post) {
  const page = element('section', 'post-workspace');
  root.replaceChildren(page);
  if (view === 'posts') return listing(page, ctx);
  if (view === 'calendar') return calendar(page, ctx);
  return editor(page, ctx, post);
}
