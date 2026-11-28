import { appPath } from './app-path.js';
import { coupangModes } from './coupang.js';
import {
  el,
  field,
  form,
  panel,
  heading,
  link,
  muted,
  record,
  button,
  option,
  actionButton,
} from './ui.js';

import { sourcePicker } from './sources.js';
import { stockPicker } from './stock.js';

const input = (name, props = {}) => el('input', { name, ...props });
const area = (name, props = {}) => el('textarea', { name, rows: 4, ...props });
const controls = (...items) => el('div', { className: 'actions' }, ...items);
const choice = (name, items) =>
  el('select', { name }, ...items.map(([value, title]) => option(value, title)));
const channelNames = {
  threads: 'Threads',
  linkedin: 'LinkedIn',
  x: 'X',
  facebook: 'Facebook',
  instagram: 'Instagram',
  youtube: 'YouTube',
  tiktok: 'TikTok',
};
const roleNames = { owner: '소유자', admin: '관리자', member: '멤버', client: '클라이언트' };
const draft = (ctx, title, text) => ctx.openPost({ title, text, targets: [], status: 'draft' });

export function linkedinPageForm(connect) {
  return form(
    '회사 페이지 연결',
    [
      field(
        'LinkedIn 회사 페이지 주소 또는 ID',
        input('organization', {
          required: true,
          placeholder: 'https://www.linkedin.com/company/…',
          maxLength: 512,
        }),
      ),
    ],
    async (data) => {
      const { url } = await connect(data.get('organization'));
      location.assign(url);
    },
  );
}

const firstCommentNames = {
  queued: '대기',
  sending: '보내는 중',
  sent: '게시됨',
  failed: '실패',
  unknown: '확인 필요',
  cancelled: '취소',
};
function firstCommentLine(d, ctx) {
  const c = d.firstComment;
  const retry =
    ['failed', 'unknown'].includes(c.state) && ctx.workspace.role !== 'client'
      ? actionButton(
          '첫 댓글 다시 보내기',
          async () => {
            const unknown = c.state === 'unknown';
            if (
              unknown &&
              !window.confirm('채널에 댓글이 이미 달렸을 수 있습니다. 채널에서 확인했고 다시 보낼까요?')
            )
              return;
            await ctx.api('/api/first-comments/retry', {
              method: 'POST',
              body: { post: d.postId, account: d.accountId, confirmUnknown: unknown },
            });
            await ctx.reload();
          },
          ctx.notify,
        )
      : null;
  return el(
    'p',
    { className: 'muted' },
    ['첫 댓글 ' + firstCommentNames[c.state], c.detail, c.remote].filter(Boolean).join(' · '),
    ...(retry ? [' ', retry] : []),
  );
}

export async function renderAccounts(root, ctx) {
  const [{ accounts, available, linkedinOrganizations }, deliveries, reposts] = await Promise.all([
    ctx.api('/api/accounts'),
    ctx.api('/api/deliveries'),
    ctx.api('/api/reposts'),
  ]);
  const manager = ['owner', 'admin'].includes(ctx.workspace.role);
  const providers = Object.entries(channelNames).map(([id, title]) => {
    const ready = available.includes(id);
    return record(
      title,
      ready
        ? {
            linkedin: '개인 계정 · 텍스트 · 사진 · PDF',
            x: '텍스트 · 사진 · GIF · 동영상 · 연속 글',
            facebook: '페이지 피드 · 사진 · 영상',
            instagram: '프로페셔널 계정 사진 · 캐러셀 · 릴스',
            youtube: '라이브러리 영상 · 쇼츠',
            tiktok: '동영상 · 사진 최대 35장',
          }[id] || '텍스트 게시 지원'
        : id.toUpperCase() + '_CLIENT_ID · CLIENT_SECRET 설정 필요',
      ...(ready
        ? [
            actionButton(
              '계정 연결',
              async () => {
                const { url } = await ctx.api('/api/accounts/' + id + '/connect', { method: 'POST' });
                location.assign(url);
              },
              ctx.notify,
            ),
          ]
        : []),
    );
  });
  if (linkedinOrganizations && available.includes('linkedin'))
    providers.push(
      linkedinPageForm((organization) =>
        ctx.api('/api/accounts/linkedin/connect', { method: 'POST', body: { organization } }),
      ),
    );
  const connected = accounts.map((a) =>
    record(
      a.name,
      channelNames[a.channel] +
        (a.needsReconnect ? ' · 다시 연결 필요' : '') +
        (a.accountType === 'organization'
          ? ' 회사 페이지'
          : a.accountType === 'person'
            ? ' 개인 계정'
            : ''),
      ...(manager
        ? [
            actionButton(
              '연결 해제',
              async () => {
                if (confirm(a.name + ' 연결을 해제할까요?')) {
                  await ctx.api('/api/accounts/' + a.id, { method: 'DELETE' });
                  ctx.reload();
                }
              },
              ctx.notify,
            ),
          ]
        : []),
    ),
  );
  const clientLinks = el('section', { className: 'panel stack' });
  if (manager) {
    const links = await ctx.api('/api/client-links');
    const output = el('output', { className: 'secret-output' });
    const list = el('div', { className: 'records' });
    function showLink(l) {
      return record(
        l.label,
        new Date(l.expires).toLocaleDateString('ko-KR') + '까지',
        actionButton(
          '철회',
          async () => {
            await ctx.api('/api/client-links/' + l.id, { method: 'DELETE' });
            await ctx.reload();
          },
          ctx.notify,
        ),
      );
    }
    list.append(...links.map(showLink));
    clientLinks.append(
      el('h2', {}, '고객사 계정 연결 링크'),
      form(
        '7일 연결 링크 만들기',
        [field('고객사 이름', input('label', { required: true, maxLength: 120 }))],
        async (data) => {
          const label = data.get('label'),
            r = await ctx.api('/api/client-links', { method: 'POST', body: { label } });
          output.textContent = r.url;
          list.prepend(showLink({ ...r, label }));
        },
      ),
      output,
      list,
    );
  }
  const status = {
    processing: '채널에서 영상 처리 중',
    thread_ready: '발행 재개 대기',
    sent: '발행 완료',
    unknown: '채널 확인 필요',
    failed: '발행 실패',
    sending: '발행 중',
  };
  root.append(
    heading('채널 연결'),
    ...(manager ? [link('계정 그룹과 워크스페이스 이동', 'team')] : []),
    el(
      'div',
      { className: 'stack' },
      el(
        'div',
        { className: 'split' },
        panel(el('h2', {}, '소셜 계정 연결'), ...providers),
        panel(
          el('h2', {}, '연결된 계정'),
          ...(connected.length ? connected : [muted('연결한 계정이 없습니다.')]),
        ),
      ),
      ...(manager ? [clientLinks] : []),
      reposts.length
        ? panel(
            el('h2', {}, '자동 재게시'),
            ...reposts.map((r) =>
              record(
                r.title || '게시물',
                [
                  r.name,
                  new Date(r.due).toLocaleString('ko-KR'),
                  {
                    queued: '예약',
                    sending: '발행 중',
                    sent: '재게시 완료',
                    failed: '실패',
                    unknown: '확인 필요',
                    cancelled: '예약 취소',
                  }[r.status],
                  r.detail,
                ]
                  .filter(Boolean)
                  .join(' · '),
                r.status === 'queued' && ctx.workspace.role !== 'client'
                  ? actionButton(
                      '재게시 취소',
                      async () => {
                        await ctx.api('/api/reposts/cancel', {
                          method: 'POST',
                          body: { post: r.post, account: r.account },
                        });
                        await ctx.reload();
                      },
                      ctx.notify,
                    )
                  : null,
              ),
            ),
          )
        : null,
      panel(
        el('h2', {}, '발행 결과'),
        ...(deliveries.length
          ? deliveries.map((d) =>
              record(
                d.title || '게시물',
                [d.name, status[d.status], d.message, d.externalId].filter(Boolean).join(' · '),
                ...(d.firstComment ? [firstCommentLine(d, ctx)] : []),
                ...(d.parts?.length > 1
                  ? [
                      el(
                        'details',
                        {},
                        el('summary', {}, '연속 글 발행 기록'),
                        el(
                          'ol',
                          {},
                          ...d.parts.map((part) =>
                            el(
                              'li',
                              {},
                              {
                                pending: '대기',
                                sending: '발행 중',
                                sent: '게시됨',
                                failed: '실패',
                                unknown: '확인 필요',
                              }[part.state] +
                                ' ' +
                                (part.externalId ?? ''),
                            ),
                          ),
                        ),
                      ),
                    ]
                  : []),
              ),
            )
          : [muted('발행을 시도한 게시물이 없습니다.')]),
      ),
    ),
  );
}

export async function renderBrand(root, ctx) {
  const prefs = await ctx.api('/api/brand');
  const disclosure = choice('coupangDisclosure', Object.entries(coupangModes));
  disclosure.value = prefs.coupangDisclosure ?? 'standard';
  const fields = [
    ['brand', '브랜드명'],
    ['audience', '독자와 고객'],
    ['voice', '말투와 참고 문장'],
    ['rules', '표기 규칙과 회사 정보'],
    ['cta', '마지막 행동 유도 문구'],
    ['language', '기본 언어'],
  ];
  root.append(
    heading('브랜드 보이스'),
    panel(
      form(
        '브랜드 규칙 저장',
        [
          ...fields.map(([key, label]) =>
            field(
              label,
              ['brand', 'language', 'cta'].includes(key)
                ? input(key, { value: prefs[key], maxLength: 5000 })
                : area(key, { value: prefs[key], maxLength: 5000 }),
            ),
          ),
          field('쿠팡 파트너스 기본 표시', disclosure),
        ],
        async (data) => {
          await ctx.api('/api/brand', { method: 'PUT', body: Object.fromEntries(data) });
          ctx.notify('브랜드 보이스를 저장했습니다.');
        },
      ),
      link('페르소나 · 언어별 말투 · 금칙어 관리', 'personas'),
    ),
  );
}

export async function renderWriter(root, ctx) {
  const [{ personaOptions, showWarnings }, brand, state] = await Promise.all([
    import('./personas.js'),
    ctx.api('/api/brand'),
    ctx.api('/api/personas'),
  ]);
  const result = area('result', { rows: 12, placeholder: '생성한 원고를 여기에서 편집할 수 있습니다.' });
  const source = area('source', { rows: 10, required: true, maxLength: 50000, value: ctx.source || '' });
  const warnings = el('div', { className: 'voice-warnings', 'aria-live': 'polite' });
  result.oninput = () => warnings.replaceChildren();
  const picker = await sourcePicker(ctx, (r) => {
    source.value = [r.title, r.text].filter(Boolean).join('\n').slice(0, 50000);
  });
  const f = form(
    'AI로 생성',
    [
      field(
        '작업',
        choice('action', [
          ['draft', '초안 만들기'],
          ['rewrite', '자연스럽게 다시 쓰기'],
          ['translate', '번역'],
          ['proofread', '맞춤법 교정'],
          ['ideas', '소재 제안'],
        ]),
      ),
      field('원고 또는 소재', source),
      field(
        '채널',
        choice(
          'channel',
          ['일반', 'Instagram', 'Threads', 'LinkedIn', 'Facebook', 'YouTube', 'TikTok', 'X'].map((x) => [
            x,
            x,
          ]),
        ),
      ),
      field('페르소나', choice('personaId', personaOptions(state))),
      field(
        '언어',
        input('language', {
          value: brand.language || '한국어',
          required: true,
          maxLength: 80,
          list: 'writing-languages',
        }),
      ),
      el(
        'datalist',
        { id: 'writing-languages' },
        ...state.settings.locales.map((l) => option(l.language, l.language)),
      ),
    ],
    async (data) => {
      const r = await ctx.api('/api/write', { method: 'POST', body: Object.fromEntries(data) });
      result.value = r.content;
      showWarnings(warnings, result, r);
    },
  );
  root.append(
    heading('AI 글쓰기'),
    el(
      'div',
      { className: 'split' },
      panel(el('details', {}, el('summary', {}, '웹·파일·이미지에서 원문 가져오기'), picker), f),
      panel(
        field('생성한 원고', result),
        warnings,
        actionButton(
          '금칙어 위치 확인',
          async () =>
            showWarnings(
              warnings,
              result,
              await ctx.api('/api/personas/check', { method: 'POST', body: { text: result.value } }),
            ),
          ctx.notify,
        ),
        button(
          '작성기에서 열기',
          () => {
            if (result.value.trim()) draft(ctx, '', result.value);
            else ctx.notify('먼저 원고를 생성해 주세요.');
          },
          true,
        ),
        link('브랜드 보이스 설정', 'brand'),
        link('페르소나와 콘텐츠 리믹스', 'personas'),
      ),
    ),
  );
}

export async function renderIdeas(root, ctx) {
  const items = await ctx.api('/api/ideas');
  const title = input('title', { required: true, maxLength: 200 }),
    source = area('source', { required: true, rows: 5, maxLength: 50000 });
  const picker = await sourcePicker(ctx, (r) => {
    title.value = r.title;
    source.value = r.text;
  });
  const search =
    ctx.workspace?.role === 'client'
      ? null
      : await (
          await import('./idea-search.js')
        ).ideaSearch(ctx, (item) => {
          title.value = item.title;
          source.value = item.text;
          title.focus();
        });
  const f = form('소재 저장', [field('제목', title), field('링크 또는 메모', source)], async (data) => {
    await ctx.api('/api/ideas', { method: 'POST', body: Object.fromEntries(data) });
    ctx.reload();
  });
  root.append(
    heading('콘텐츠 소재'),
    ...(search ? [search] : []),
    el(
      'div',
      { className: 'split' },
      panel(
        el('h2', {}, '새 소재'),
        f,
        el('details', {}, el('summary', {}, '링크·파일에서 글 가져오기'), picker),
      ),
      panel(
        el('h2', {}, '저장한 소재'),
        ...(items.length
          ? items.map((i) =>
              el(
                'article',
                { className: 'stack' },
                el('strong', {}, i.title),
                el('div', { className: 'idea-source' }, i.source),
                controls(
                  button('글 초안으로 사용', () => draft(ctx, i.title, i.source)),
                  button('AI 글쓰기', () => ctx.openSource('writer', i.source)),
                  button('카드뉴스', () => ctx.openSource('carousels', i.source)),
                  actionButton(
                    '삭제',
                    async () => {
                      if (confirm('이 소재를 삭제할까요?')) {
                        await ctx.api('/api/ideas/' + i.id, { method: 'DELETE' });
                        ctx.reload();
                      }
                    },
                    ctx.notify,
                  ),
                ),
              ),
            )
          : [muted('저장한 소재가 없습니다.')]),
      ),
    ),
  );
}

export async function renderMedia(root, ctx) {
  let items = await ctx.api('/api/media');
  const files = input('files', { type: 'file', multiple: true, required: true });
  const f = form('업로드', [field('사진 · 영상 · 문서 (파일당 최대 4GB)', files)], async () => {
    for (const file of files.files) await ctx.upload(file);
    await ctx.reload();
  });
  const list = el('div', { className: 'records' });
  function show(search = '') {
    const filtered = items.filter((i) =>
      (i.name + ' ' + i.tags + ' ' + i.folder).toLowerCase().includes(search.toLowerCase()),
    );
    list.replaceChildren(
      ...(filtered.length
        ? filtered.map((i) => {
            const edit = button('분류', () => {
              const folder = input('folder', { value: i.folder, maxLength: 200 });
              const tags = input('tags', { value: i.tags, maxLength: 500 });
              const editor = form(
                '분류 저장',
                [field('폴더', folder), field('태그', tags)],
                async (data) => {
                  await ctx.api('/api/media/' + i.id, {
                    method: 'PATCH',
                    body: Object.fromEntries(data),
                  });
                  await ctx.reload();
                },
              );
              edit.closest('.record').replaceWith(editor);
              folder.focus();
            });
            return record(
              i.name,
              [i.folder, i.tags, (i.size / 1048576).toFixed(2) + ' MB'].filter(Boolean).join(' · '),
              actionButton('다운로드',async()=>{
                await ctx.api('/api/billing/download');
                if(i.creative)await ctx.api('/api/creative-reviews/files/'+i.id+'/check');
                ctx.downloadMedia(i.id,i.name);
              },ctx.notify),
              i.creative?.editionPackage?link('채널 원고·표지 검토','approvals'):i.creative && ctx.workspace.role!=='client'?actionButton('다운로드 승인 요청',async()=>{
                await ctx.api('/api/creative-reviews/'+i.creative.kind+'/'+i.creative.id+'/request',{method:'POST',body:{revision:i.creative.revision}});ctx.notify('검토·승인을 요청했습니다.');
              },ctx.notify):null,
              edit,
              actionButton(
                '삭제',
                async () => {
                  if (confirm(i.name + ' 파일을 삭제할까요?')) {
                    await ctx.api('/api/media/' + i.id, { method: 'DELETE' });
                    ctx.reload();
                  }
                },
                ctx.notify,
              ),
            );
          })
        : [muted(search ? '검색 결과가 없습니다.' : '업로드한 파일이 없습니다.')]),
    );
  }
  show();
  root.append(
    heading('미디어 라이브러리'),
    el(
      'div',
      { className: 'stack' },
      stockPicker({
        ...ctx,
        onStockSave: async () => {
          items = await ctx.api('/api/media');
          show();
        },
      }),
      panel(f),
      panel(
        field(
          '이름 · 폴더 · 태그 검색',
          input('filter', { type: 'search', oninput: (e) => show(e.target.value) }),
        ),
        list,
      ),
    ),
  );
}

export async function renderSettings(root, ctx) {
  const manager = ['owner', 'admin'].includes(ctx.workspace.role);
  const keys = manager ? await ctx.api('/api/keys') : [];
  const token = el('output', { className: 'secret-output' }),
    keyList = el('div', { className: 'records' });
  function keyRow(k) {
    return record(
      k.name,
      '',
      actionButton(
        '폐기',
        async () => {
          if (confirm(k.name + ' API 키를 폐기할까요?')) {
            await ctx.api('/api/keys/' + k.id, { method: 'DELETE' });
            ctx.reload();
          }
        },
        ctx.notify,
      ),
    );
  }
  keyList.append(...keys.map(keyRow));
  const grid = el(
    'div',
    { className: 'split' },
    panel(
      el('h2', {}, ctx.workspace.name),
      muted(roleNames[ctx.workspace.role]),
      link('팀 관리', 'team'),
    ),
  );
  if (manager) {
    grid.append(
      panel(
        el('h2', {}, '워크스페이스 API 키'),
        form(
          '키 발급',
          [field('키 이름', input('name', { required: true, maxLength: 80 }))],
          async (data) => {
            const name = data.get('name'),
              r = await ctx.api('/api/keys', { method: 'POST', body: { name } });
            token.textContent = r.token;
            keyList.prepend(keyRow({ id: r.id, name }));
          },
        ),
        muted('발급 시 표시되는 키를 복사해 Bearer 인증에 사용하세요.'),
        token,
        keyList,
      ),
    );
  }
  const grants = await ctx.api('/mcp/connections');
  grid.append(
    panel(
      el('h2', {}, '연결한 AI 앱'),
      muted('원격 MCP 주소: ' + location.origin + appPath('/mcp')),
      ...(grants.length
        ? grants.map((g) =>
            record(
              g.client,
              g.workspace + ' · ' + g.scopes,
              actionButton(
                '연결 해제',
                async () => {
                  await ctx.api('/mcp/connections/' + g.id, { method: 'DELETE' });
                  await ctx.reload();
                },
                ctx.notify,
              ),
            ),
          )
        : [muted('승인한 AI 앱이 없습니다.')]),
    ),
  );
  root.append(heading('팀과 API 키'), grid);
}
