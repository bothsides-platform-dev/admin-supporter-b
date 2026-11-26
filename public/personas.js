import { el, form, field, panel, heading, muted, button, option, link, actionButton } from './ui.js';
import { sourcePicker } from './sources.js';
import { phrasePlaces } from './required-phrases.js';

const channels = {
  threads: 'Threads',
  x: 'X',
  instagram: 'Instagram',
  linkedin: 'LinkedIn',
  facebook: 'Facebook',
  youtube: 'YouTube',
  tiktok: 'TikTok',
};
const patternLabels = { voice: '말투', hook: '첫 문장', structure: '글 전개', cta: '마무리 CTA' };
const select = (name, items, value = '') => {
  const node = el('select', { name }, ...items.map(([v, label]) => option(v, label)));
  node.value = value;
  return node;
};
const input = (name, value, maxLength) => el('input', { name, value, maxLength });
const area = (name, value, rows = 3, maxLength = 1500) =>
  el('textarea', { name, value, rows, maxLength });
const actions = (...children) => el('div', { className: 'actions' }, ...children);
const acctName = (state, id) => {
  const a = state.accounts.find((a) => a.id === id);
  return a ? channels[a.channel] + ' · ' + a.name : '워크스페이스 공통';
};
export const personaOptions = (state) => [
  ['', '기본 브랜드 말투'],
  ...state.personas.map((p) => [p.id, acctName(state, p.accountId) + ' · ' + p.name]),
];

export function showWarnings(container, textArea, report) {
  container.replaceChildren();
  if (!report.total) {
    container.append(muted('금칙어가 발견되지 않았습니다.'));
    return;
  }
  container.append(el('strong', {}, '금칙어 ' + report.total + '곳'));
  for (const m of report.matches)
    container.append(
      button(m.line + '줄 ' + m.column + '열 · ' + m.term, () => {
        textArea.focus();
        textArea.setSelectionRange(m.start, m.end);
      }),
    );
  if (report.total > report.matches.length)
    container.append(muted('먼저 나온 ' + report.matches.length + '곳을 표시했습니다.'));
}

export async function renderPersonas(root, ctx) {
  const [initial, brand] = await Promise.all([ctx.api('/api/personas'), ctx.api('/api/brand')]);
  let state = initial,
    tab = 'profiles',
    account = '',
    pending = null,
    sectionVersion = 0;
  const canEdit = ctx.workspace?.role !== 'client';
  const handoff = sessionStorage.getItem('style-persona-handoff');
  if (handoff && canEdit) {
    try {
      const { persona, expires, workspaceId, source, mode, sampleCount } = JSON.parse(handoff);
      if (
        !(expires > Date.now()) ||
        !['name', 'voice', 'hook', 'structure', 'cta'].every((key) => typeof persona?.[key] === 'string')
      ) {
        sessionStorage.removeItem('style-persona-handoff');
      } else if (!workspaceId || workspaceId === ctx.workspace?.id) {
        const basis = {
          manual: '직접 입력한 글',
          timeline: '공개 게시물',
          index: '공개 검색에 색인된 발췌문',
        };
        const evidence =
          Object.hasOwn(basis, source) &&
          Number.isInteger(sampleCount) &&
          sampleCount >= 5 &&
          sampleCount <= 10
            ? basis[source] +
              ' ' +
              sampleCount +
              '개 · ' +
              (mode === 'ai' ? 'AI 분석' : '표현 빈도 분석')
            : '';
        pending = {
          name: persona.name,
          voice: persona.voice,
          hook: persona.hook,
          structure: persona.structure,
          cta: persona.cta,
          fromStyleTool: true,
          evidence,
        };
        sessionStorage.removeItem('style-persona-handoff');
      }
    } catch {
      sessionStorage.removeItem('style-persona-handoff');
    }
  }
  const frame = el('section', { className: 'voice-page stack' }),
    tabs = el('div', { className: 'voice-tabs' }),
    content = el('div', { className: 'stack' });
  const error = el('p', { className: 'error', role: 'alert' });
  root.replaceChildren(frame);
  frame.append(heading('페르소나와 브랜드 규칙'), tabs, error, content);
  const refresh = async () => {
    state = await ctx.api('/api/personas');
    await show();
  };
  const safe = (fn) => async () => {
    try {
      error.textContent = '';
      await fn();
    } catch (err) {
      error.textContent = err.message;
    }
  };
  for (const [key, label] of [
    ['profiles', '페르소나'],
    ['settings', '브랜드 규칙'],
    ['remix', '베스트 콘텐츠 리믹스'],
  ]) {
    const control = button(
      label,
      safe(async () => {
        tab = key;
        pending = null;
        await show();
      }),
    );
    control.dataset.tab = key;
    tabs.append(control);
  }
  async function profiles(version) {
    const choose = select(
      'account',
      [
        ['', '워크스페이스 공통'],
        ...state.accounts.map((a) => [a.id, channels[a.channel] + ' · ' + a.name]),
      ],
      account,
    );
    choose.onchange = safe(async () => {
      if (pending?.fromStyleTool) {
        const form = content.querySelector('form');
        if (form) Object.assign(pending, Object.fromEntries(new FormData(form)));
      } else pending = null;
      account = choose.value;
      await show();
    });
    const list = state.personas.filter((p) => (p.accountId || '') === account);
    const records = el('div', { className: 'voice-grid' });
    for (const p of list) {
      const dl = el('dl', { className: 'voice-patterns' });
      for (const [key, label] of Object.entries(patternLabels))
        if (p[key]) dl.append(el('dt', {}, label), el('dd', {}, p[key]));
      const edit = button(
        '수정',
        safe(async () => {
          pending = { ...p };
          await show();
        }),
      );
      const remove = actionButton(
        '삭제',
        async () => {
          if (!confirm(p.name + ' 페르소나를 삭제할까요?')) return;
          await ctx.api('/api/personas/' + p.id, { method: 'DELETE', body: { version: p.version } });
          pending = null;
          await refresh();
        },
        ctx.notify,
      );
      records.append(panel(el('h3', {}, p.name), dl, ...(canEdit ? [actions(edit, remove)] : [])));
    }
    content.append(
      panel(
        field('소셜 계정', choose),
        el('h2', {}, '저장한 페르소나 ' + list.length + ' / 2'),
        list.length ? records : muted('이 계정에 저장한 페르소나가 없습니다.'),
      ),
    );
    if (!canEdit) return;
    if (pending) {
      const p = pending;
      const name = input('name', p.name || '', 120);
      name.required = true;
      const editForm = form(
        '페르소나 저장',
        [
          field('이름', name),
          ...Object.entries(patternLabels).map(([key, label]) => field(label, area(key, p[key] || ''))),
        ],
        async (data) => {
          const body = {
            ...Object.fromEntries(data),
            accountId: account || null,
            ...(p.id ? { version: p.version } : {}),
          };
          await ctx.api('/api/personas' + (p.id ? '/' + p.id : ''), {
            method: p.id ? 'PUT' : 'POST',
            body,
          });
          pending = null;
          await refresh();
          ctx.notify('페르소나를 저장했습니다.');
        },
      );
      content.append(
        panel(
          el('h2', {}, p.id ? '페르소나 수정' : '페르소나 저장'),
          p.evidence ? muted(p.evidence) : null,
          p.sampleCount ? muted('분석 자료 ' + p.sampleCount + '건') : null,
          editForm,
          button(
            '취소',
            safe(async () => {
              pending = null;
              await show();
            }),
          ),
        ),
      );
      return;
    }
    if (list.length === 2) return;
    const type = select(
      'sourceType',
      [['brand', '브랜드 자료와 글 샘플'], ...(account ? [['posts', '수집한 내 게시물']] : [])],
      'brand',
    );
    const sample = area(
      'source',
      [brand.brand, brand.voice, brand.audience].filter(Boolean).join('\n'),
      5,
      20000,
    );
    const sourceBox = field('브랜드 설명과 글 샘플', sample),
      language = input('language', brand.language || '한국어', 80);
    const lookup = el('details', {}, el('summary', {}, '링크·파일에서 자료 가져오기'));
    type.onchange = () => {
      sourceBox.hidden = lookup.hidden = type.value === 'posts';
    };
    const analysis = form(
      'AI로 패턴 분석',
      [field('분석할 자료', type), sourceBox, field('분석 결과 언어', language)],
      async (data) => {
        const response = await ctx.api('/api/personas/analyze', {
          method: 'POST',
          body: { ...Object.fromEntries(data), accountId: account || null },
        });
        if (version !== sectionVersion) return;
        pending = response;
        await show();
      },
    );
    content.append(
      panel(
        el('h2', {}, '새 페르소나'),
        analysis,
        lookup,
        button(
          '직접 작성',
          safe(async () => {
            pending = {};
            await show();
          }),
        ),
      ),
    );
    const picker = await sourcePicker(ctx, (r) => {
      sample.value = [r.title, r.text].filter(Boolean).join('\n').slice(0, 20000);
    });
    if (version === sectionVersion) lookup.append(picker);
  }
  function settings() {
    const original = state.settings,
      rows = el('div', { className: 'stack' });
    const addRow = (locale) => {
      const language = input('language', locale.language || '', 80);
      language.required = true;
      const line = el(
        'div',
        { className: 'voice-locale' },
        field('언어', language),
        field('말투·표기 지침', area('voice', locale.voice || '', 2)),
        field('마지막 CTA', area('cta', locale.cta || '', 2)),
      );
      if (canEdit) line.append(button('언어 삭제', () => line.remove()));
      rows.append(line);
    };
    original.locales.forEach(addRow);
    const terms = area('terms', original.terms.join('\n'), 5, 24000);
    // Proper nouns: official spelling, wrong spellings replaced in AI results, and per-language spellings.
    const nouns = el('div', { className: 'stack' });
    const lines = (value) =>
      value
        .split(/\r?\n/)
        .map((x) => x.trim())
        .filter(Boolean);
    const addNoun = (noun) => {
      const row = el(
        'div',
        { className: 'voice-locale' },
        field('정식 표기', input('official', noun.official || '', 100)),
        field('틀리기 쉬운 표기 (한 줄에 하나)', area('wrong', (noun.wrong || []).join('\n'), 2, 2100)),
        field('설명', input('note', noun.note || '', 200)),
        field(
          '언어별 표기 (한 줄에 "언어: 표기")',
          area('languages', (noun.languages || []).map((l) => l.language + ': ' + l.official).join('\n'), 2, 4000),
        ),
      );
      row.dataset.noun = '';
      row.append(button('고유명사 삭제', () => row.remove()));
      nouns.append(row);
    };
    original.nouns.forEach(addNoun);
    // Confusable names: each group lists different names that must not be swapped.
    const groups = el('div', { className: 'stack' });
    const addGroup = (group) => {
      const row = el(
        'div',
        { className: 'voice-locale' },
        field(
          '이름 (한 줄에 "이름: 설명")',
          area('names', (group.names || []).map((x) => (x.note ? x.name + ': ' + x.note : x.name)).join('\n'), 3, 3100),
        ),
      );
      row.dataset.group = '';
      row.append(button('묶음 삭제', () => row.remove()));
      groups.append(row);
    };
    original.confusables.forEach(addGroup);
    // Required phrases are placed in new card news, AI scripts and AI drafts, and checked before
    // a card or video is downloaded, rendered or turned into a post.
    const phraseRows = el('div', { className: 'stack' });
    const addPhrase = (phrase) => {
      const row = el(
        'div',
        { className: 'voice-locale' },
        field('문구', input('phrase', phrase.text || '', 100)),
        field('넣을 자리', select('at', Object.entries(phrasePlaces), phrase.at || 'closing')),
        field(
          '언어별 문구 (한 줄에 "영어: 문구"처럼)',
          area('phraseLanguages', (phrase.languages || []).map((l) => l.language + ': ' + l.text).join('\n'), 2, 2100),
        ),
      );
      row.append(button('문구 삭제', () => row.remove()));
      phraseRows.append(row);
    };
    original.phrases.forEach(addPhrase);
    const sourceBox = (name, label) => {
      const box = el('input', { type: 'checkbox', name, checked: original.sources[name] });
      return el('label', { className: 'check' }, box, ' ' + label);
    };
    const stockSource = sourceBox('stock', '무료 이미지 (Pexels·Pixabay·Unsplash)'),
      aiSource = sourceBox('ai', 'AI 생성 이미지');
    const homepage = input('homepage', original.company.homepage, 300);
    homepage.type = 'url';
    const intro = area('intro', original.company.intro, 4, 2000);
    const pair = (line) => {
      const at = line.indexOf(':');
      return at < 0 ? [line, ''] : [line.slice(0, at).trim(), line.slice(at + 1).trim()];
    };
    const rules = () => ({
      nouns: [...nouns.children].map((row) => ({
        official: row.querySelector('[name=official]').value.trim(),
        wrong: lines(row.querySelector('[name=wrong]').value),
        note: row.querySelector('[name=note]').value.trim(),
        languages: lines(row.querySelector('[name=languages]').value).map((line) => {
          const [language, official] = pair(line);
          return { language, official };
        }),
      })),
      confusables: [...groups.children].map((row) => ({
        names: lines(row.querySelector('[name=names]').value).map((line) => {
          const [name, note] = pair(line);
          return { name, note };
        }),
      })),
      company: { homepage: homepage.value.trim(), intro: intro.value.trim() },
      sources: {
        stock: stockSource.querySelector('input').checked,
        ai: aiSource.querySelector('input').checked,
      },
      phrases: [...phraseRows.children].map((row) => ({
        text: row.querySelector('[name=phrase]').value.trim(),
        at: row.querySelector('[name=at]').value,
        languages: lines(row.querySelector('[name=phraseLanguages]').value).map((line) => {
          const [language, text] = pair(line);
          return { language, text };
        }),
      })),
    });
    if (!canEdit) {
      content.append(
        panel(
          el('h2', {}, '고유명사'),
          ...(original.nouns.length
            ? original.nouns.map((n) =>
                el('p', {}, n.official + (n.wrong.length ? ' · 틀리기 쉬운 표기 ' + n.wrong.join(', ') : '')),
              )
            : [muted('등록된 고유명사가 없습니다.')]),
        ),
        panel(
          el('h2', {}, '헷갈리기 쉬운 이름'),
          ...(original.confusables.length
            ? original.confusables.map((g) => el('p', {}, g.names.map((x) => x.name).join(' ≠ ')))
            : [muted('등록된 이름이 없습니다.')]),
        ),
        panel(
          el('h2', {}, '소재 출처'),
          el(
            'p',
            {},
            '무료 이미지 ' + (original.sources.stock ? '켜짐' : '꺼짐') + ' · AI 생성 ' + (original.sources.ai ? '켜짐' : '꺼짐'),
          ),
        ),
        panel(
          el('h2', {}, '필수 문구'),
          ...(original.phrases.length
            ? original.phrases.map((p) => el('p', {}, phrasePlaces[p.at] + ' · ' + p.text))
            : [muted('등록된 필수 문구가 없습니다.')]),
        ),
        panel(
          el('h2', {}, '회사 사실'),
          el('p', {}, [original.company.homepage, original.company.intro].filter(Boolean).join(' · ') || '등록된 회사 사실이 없습니다.'),
        ),
        panel(
          el('h2', {}, '언어별 작성 규칙'),
          ...original.locales.map((l) =>
            el('p', {}, [l.language, l.voice, l.cta].filter(Boolean).join(' · ')),
          ),
        ),
        panel(
          el('h2', {}, '금칙어'),
          el('p', {}, original.terms.join(', ') || '등록된 금칙어가 없습니다.'),
        ),
      );
      return;
    }
    // Another workspace's rules fill this form; they apply only after 규칙 저장.
    const importer = el('div', { className: 'actions' });
    ctx.api('/api/session').then((session) => {
      const others = session.workspaces.filter((w) => w.id !== ctx.workspaceId && w.role !== 'client');
      if (!others.length || !importer.isConnected) return;
      const from = select('importFrom', others.map((w) => [w.id, w.name]));
      from.setAttribute('aria-label', '가져올 워크스페이스');
      importer.append(
        from,
        actionButton(
          '다른 워크스페이스에서 가져오기',
          async () => {
            const has =
              original.terms.length ||
              original.nouns.length ||
              original.phrases.length ||
              original.confusables.length ||
              original.company.homepage ||
              original.company.intro ||
              !original.sources.stock ||
              !original.sources.ai;
            if (has && !window.confirm('지금 규칙 대신 가져온 규칙으로 채울까요? 언어별 말투와 CTA는 그대로 두며, 저장해야 적용됩니다.'))
              return;
            const imported = await ctx.api('/api/personas/import?workspace=' + encodeURIComponent(from.value));
            state.settings = { ...imported, locales: original.locales, version: original.version };
            await show();
            ctx.notify('가져온 규칙을 확인하고 규칙 저장을 누르세요.');
          },
          ctx.notify,
        ),
      );
    });
    content.append(
      panel(
        el('h2', {}, '브랜드 규칙'),
        muted('저장한 뒤 새로 만드는 AI 결과부터 적용합니다. 틀리기 쉬운 표기는 AI 결과와 음성 전사 자막에서 정식 표기로 바꿉니다.'),
        importer,
        form(
          '규칙 저장',
          [
            el('h3', {}, '고유명사'),
            nouns,
            button('고유명사 추가', () => addNoun({})),
            el('h3', {}, '금칙어'),
            field('금칙어 (한 줄에 한 표현)', terms),
            el('h3', {}, '회사 사실'),
            field('공식 홈페이지 주소', homepage),
            field('회사 소개', intro),
            el('h3', {}, '필수 문구'),
            muted('표지는 첫 장·첫 장면, 마무리는 마지막 장·장면, 모든 장은 카드뉴스 아래쪽 줄, 아무 곳은 없을 때 마지막에, 캡션은 게시물 본문 끝에 넣습니다. 영상의 모든 장과 롱폼 클립에는 아직 넣지 않습니다.'),
            phraseRows,
            button('필수 문구 추가', () => addPhrase({})),
            el('h3', {}, '소재 출처'),
            muted('끈 출처는 카드뉴스와 대본 영상의 미디어 선택에서 숨기고 새로 넣을 수 없습니다. 이미 넣은 미디어와 직접 올린 파일은 그대로 씁니다. 웹 사진 출처는 이 앱에 아직 없습니다.'),
            stockSource,
            aiSource,
            el('h3', {}, '헷갈리기 쉬운 이름'),
            muted('같은 묶음의 이름은 서로 바꿔 쓰지 않습니다. 이 이름들은 틀리기 쉬운 표기로 넣을 수 없습니다.'),
            groups,
            button('묶음 추가', () => addGroup({})),
            el('h3', {}, '언어별 말투와 CTA'),
            rows,
            button('언어 추가', () => addRow({})),
          ],
          async () => {
            const locales = [...rows.children].map((row) =>
              Object.fromEntries(
                [...row.querySelectorAll('[name]')].map((node) => [node.name, node.value]),
              ),
            );
            await ctx.api('/api/personas/settings', {
              method: 'PUT',
              body: {
                version: original.version,
                locales,
                terms: terms.value
                  .split(/\r?\n/)
                  .map((s) => s.trim())
                  .filter(Boolean),
                ...rules(),
              },
            });
            await refresh();
            ctx.notify('브랜드 규칙을 저장했습니다.');
          },
        ),
      ),
      panel(el('h2', {}, '원문 검사'), ...checker(ctx)),
    );
  }
  function checker(ctx) {
    const text = area('inspect', '', 5, 100000),
      result = el('div', { className: 'voice-warnings', 'aria-live': 'polite' });
    text.oninput = () => result.replaceChildren();
    return [
      field('원고', text),
      actionButton(
        '금칙어 위치 확인',
        async () => {
          showWarnings(
            result,
            text,
            await ctx.api('/api/personas/check', { method: 'POST', body: { text: text.value } }),
          );
        },
        ctx.notify,
      ),
      result,
    ];
  }
  async function remix(version) {
    const sort = select(
      'sort',
      [
        ['likes', '좋아요·반응 수'],
        ['views', '조회·노출 수'],
        ['reactions', '반응 합계'],
        ['engagement', '참여율'],
        ['shares', '공유·재게시'],
        ['published', '최신순'],
      ],
      'likes',
    );
    const filter = select('account', [
      ['', '모든 계정'],
      ...state.accounts
        .filter((a) => ['threads', 'x', 'linkedin', 'instagram'].includes(a.channel))
        .map((a) => [a.id, channels[a.channel] + ' · ' + a.name]),
    ]);
    const rows = el('div', { className: 'voice-best' }),
      checked = new Map(),
      count = el('p', {}, '선택 0 / 5');
    let page = 0;
    async function reload() {
      const req = ++page;
      const posts = await ctx.api(
        '/api/personas/best?' + new URLSearchParams({ sort: sort.value, account: filter.value }),
      );
      if (req !== page || version !== sectionVersion) return;
      rows.replaceChildren();
      if (!posts.length)
        rows.append(
          muted(
            '소재로 쓸 글이 없습니다. 성과 분석에서 내 Threads·X·LinkedIn·Instagram 게시물을 수집하세요.',
          ),
          link('성과 분석', 'analytics'),
        );
      for (const post of posts) {
        const key = JSON.stringify([post.accountId, post.id]);
        const control = el('input', { type: 'checkbox', checked: checked.has(key), disabled: !canEdit });
        control.onchange = () => {
          if (control.checked && checked.size >= 5) {
            control.checked = false;
            ctx.notify('한 번에 다섯 개까지 선택할 수 있습니다.');
            return;
          }
          if (control.checked) checked.set(key, { accountId: post.accountId, id: post.id });
          else checked.delete(key);
          count.textContent = '선택 ' + checked.size + ' / 5';
        };
        const val = post[sort.value],
          score =
            sort.value === 'published'
              ? new Date(post.published).toLocaleDateString('ko-KR')
              : val === null
                ? '제공되지 않음'
                : val.toLocaleString('ko-KR', { maximumFractionDigits: 2 }) +
                  (sort.value === 'engagement' ? '%' : '');
        rows.append(
          el(
            'label',
            {},
            control,
            el(
              'span',
              {},
              el('strong', {}, post.text),
              el('small', {}, channels[post.channel] + ' · ' + post.accountName + ' · ' + score),
            ),
          ),
        );
      }
    }
    sort.onchange = safe(reload);
    filter.onchange = safe(async () => {
      checked.clear();
      count.textContent = '선택 0 / 5';
      await reload();
    });
    const result = area('result', '', 9, 100000),
      warning = el('div', { className: 'voice-warnings' });
    result.oninput = () => warning.replaceChildren();
    const topic = input('topic', '', 2000),
      person = select('personaId', personaOptions(state));
    const lang = input('language', brand.language || '한국어', 80),
      channel = select(
        'channel',
        [['일반', '공통 원고'], ...Object.values(channels).map((c) => [c, c])],
        '일반',
      );
    content.append(
      panel(
        el('h2', {}, '리믹스할 게시물'),
        actions(field('계정', filter), field('정렬', sort)),
        muted('참여율은 제공된 반응의 합계를 조회 또는 노출 수로 나눈 값입니다.'),
        rows,
        count,
      ),
      panel(
        el('h2', {}, '베스트 콘텐츠 리믹스'),
        form(
          '선택한 글로 초안 만들기',
          [
            field('새 주제 (선택)', topic),
            field('페르소나', person),
            field('채널', channel),
            field('언어', lang),
          ],
          async (formData) => {
            if (!checked.size) throw new Error('게시물을 하나 이상 선택하세요.');
            const reply = await ctx.api('/api/personas/remix', {
              method: 'POST',
              body: { ...Object.fromEntries(formData), posts: [...checked.values()] },
            });
            result.value = reply.content;
            showWarnings(warning, result, reply);
          },
        ),
        field('생성한 원고', result),
        warning,
        button('글 작성기에서 열기', () => {
          if (!result.value.trim()) {
            ctx.notify('원고를 먼저 생성하세요.');
            return;
          }
          ctx.openPost({ title: topic.value, text: result.value, targets: [], status: 'draft' });
        }),
      ),
    );
    if (!canEdit) content.lastElementChild.remove();
    await reload();
  }
  async function show() {
    const version = ++sectionVersion;
    content.replaceChildren();
    for (const control of tabs.children)
      control.setAttribute('aria-pressed', String(control.dataset.tab === tab));
    if (tab === 'profiles') await profiles(version);
    else if (tab === 'settings') settings();
    else await remix(version);
  }
  await show();
}
