import { appPath } from './app-path.js';
import { billingAttempt } from './billing-requests.js';
import { el, field, form, panel, heading, link, muted, record, button, option } from './ui.js';
import {
  linkedinPageForm,
  renderSettings,
  renderMedia,
  renderIdeas,
  renderWriter,
  renderAccounts,
  renderBrand,
} from './workspace.js';
import { renderFeeds } from './feeds.js';
const app = document.querySelector('#app'),
  notice = document.querySelector('#notice');
// Inside the Support-B admin console the server marks the document, and the workspace wears its shell.
const inConsole = 'console' in document.documentElement.dataset;
const mark = () =>
  inConsole
    ? el('strong', { className: 'side-title' }, '마케팅툴')
    : el(
        'div',
        { className: 'wordmark' },
        el('span', { className: 'brand-icon', 'aria-hidden': 'true' }, '◧'),
        '온에어 스튜디오',
      );
const groups = [
  [
    '콘텐츠',
    [
      ['home', '작업 공간', '⌂'],
      ['studio', '글 작성', '✎'],
      ['posts', '게시물', '▤'],
      ['carousels', '카드뉴스', '▧'],
      ['videos', '숏폼 편집', '▷'],
      ['calendar', '발행 캘린더', '▦'],
      ['bulk', '대량 예약', '▤'],
    ],
  ],
  [
    '라이브러리',
    [
      ['ideas', '콘텐츠 소재', '◈'],
      ['feeds', '외부 피드', '≋'],
      ['writer', 'AI 글쓰기', '✧'],
      ['brand', '브랜드 보이스', '◎'],
      ['media', '미디어', '▣'],
      ['imports', '외부 미디어', '⇩'],
    ],
  ],
  [
    '운영',
    [
      ['approvals', '검토와 승인', '☑'],
      ['inbox', '소셜 인박스', '✉'],
      ['engagement', 'DM과 자동 응답', '↪'],
      ['analytics', '성과 분석', '◩'],
      ['competitors', '경쟁사 분석', '▥'],
      ['ranks', '네이버 순위', '▥'],
    ],
  ],
  [
    '워크스페이스',
    [
      ['accounts', '채널 연결', '⊕'],
      ['settings', '팀과 API 키', '⚙'],
      ['profile', '내 계정', '○'],
      ['notifications', '알림 설정', '♢'],
      ['team', '조직과 팀 관리', '♧'],
      ['billing', '요금제와 크레딧', '₩'],
      ['affiliate', '제휴 프로그램', '↗'],
      ['tools', '무료 도구', '◇'],
    ],
  ],
];
const workspaceKey = appPath('/') === '/' ? 'workspace' : 'onair.workspace';
let consoleShell,
  currentSession = { user: null, workspaces: [] },
  selected = localStorage.getItem(workspaceKey) || '',
  authView = 'login',
  generation = 0,
  timer;
function notify(message) {
  notice.textContent = message;
  clearTimeout(timer);
  timer = setTimeout(() => (notice.textContent = ''), 5500);
}
async function json(path, opts = {}, ws = selected) {
  const headers = { 'X-Workspace-Id': ws, ...opts.headers };
  const init = { ...opts, headers };
  if ('body' in opts && !(opts.body instanceof Blob)) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }
  const attempt = await billingAttempt(path, opts, ws, currentSession?.user?.id);
  if (attempt) headers['Idempotency-Key'] = attempt.id;
  const r = await fetch(appPath(path), init);
  const result = await r.json();
  if (r.ok || (r.status < 500 && r.status !== 409)) attempt?.finish();
  if (!r.ok) throw new Error(result.error || '요청을 완료하지 못했습니다.');
  return result;
}
async function loadSession() {
  currentSession = await json('/api/session');
  const dest = new URL(location.href);
  const requested = dest.searchParams.get('notificationWorkspace');
  if (requested && currentSession.user) {
    if (currentSession.workspaces.some((w) => w.id === requested)) select(requested);
    dest.searchParams.delete('notificationWorkspace');
    history.replaceState(null, '', dest.pathname + dest.search + dest.hash);
  }
  if (!currentSession.workspaces.some((w) => w.id === selected))
    select(currentSession.workspaces[0]?.id || '');
}
function select(id) {
  selected = id;
  localStorage.setItem(workspaceKey, id);
}
function navigate(view) {
  const hash = '#' + view;
  if (location.hash === hash) render();
  else location.hash = hash;
}
function auth() {
  const signup = authView === 'register';
  const inputs = [];
  if (signup)
    inputs.push(
      field('이름', el('input', { name: 'name', autoComplete: 'name', maxLength: 80, required: true })),
    );
  inputs.push(
    field(
      '이메일',
      el('input', { type: 'email', name: 'email', autoComplete: 'email', required: true }),
    ),
    field(
      '비밀번호',
      el('input', {
        type: 'password',
        name: 'password',
        minLength: signup ? 10 : 1,
        placeholder: signup ? '10자 이상' : '',
        autoComplete: signup ? 'new-password' : 'current-password',
        required: true,
      }),
    ),
  );
  const authForm = form(signup ? '워크스페이스 만들기' : '로그인', inputs, async (data) => {
    await json(signup ? '/api/register' : '/api/login', {
      method: 'POST',
      body: Object.fromEntries(data),
    });
    await loadSession();
    await render();
  });
  app.replaceChildren(
    el(
      'main',
      { className: 'auth' },
      mark(),
      panel(el('h1', {}, signup ? '워크스페이스 만들기' : '워크스페이스 로그인'), authForm),
      el(
        'div',
        { className: 'auth-actions' },
        button(signup ? '기존 계정으로 로그인' : '회원가입', () => {
          authView = signup ? 'login' : 'register';
          render();
        }),
        currentSession.googleLogin
          ? button('Google로 로그인', async () => {
              try {
                const { url } = await json('/api/login/google', {
                  method: 'POST',
                  body: {
                    action: 'login',
                    returnTo:
                      location.search === '?plan=rank' && location.hash === '#billing'
                        ? '?plan=rank#billing'
                        : location.hash,
                  },
                });
                location.assign(url);
              } catch (err) {
                notify(err.message);
              }
            })
          : null,
        link('무료 도구', 'tools'),
      ),
    ),
  );
}
// Selling the product has no place in the admin console's own workspace.
const consoleHidden = ['billing', 'affiliate', 'tools'];
function makeNav(view,workspace) {
  return el(
    'nav',
    { className: 'stack', 'aria-label': '워크스페이스 메뉴' },
    ...groups.map(([label, items]) =>
      el(
        'div',
        { className: 'nav-group' },
        el('small', {}, label),
        ...items.filter(([id])=>!(inConsole&&consoleHidden.includes(id))&&(id!=='ranks'||workspace?.role!=='client'||['view','manage'].includes(workspace.rankAccess))).map(([id, name, icon]) => {
          const a = el(
            'a',
            { href: '#' + id },
            el('span', { className: 'nav-icon', 'aria-hidden': 'true' }, icon),
            name,
          );
          if (view === id) a.setAttribute('aria-current', 'page');
          return a;
        }),
      ),
    ),
  );
}
async function renderHome(root, ctx) {
  const posts = await ctx.api('/api/posts');
  const shortcuts = [
    ['studio', '글 작성', '채널별 원고와 미리보기'],
    ['carousels', '카드뉴스 만들기', '슬라이드 편집과 내보내기'],
    ['videos', '숏폼 편집', '원본 영상에서 클립 만들기'],
  ];
  const status = {
    pending_review: '검토 대기',
    pending_approval: '승인 대기',
    changes_requested: '수정 요청',
    awaiting_time: '시각 재설정 필요',
    draft: '임시 저장',
    scheduled: '예약',
    published: '발행 완료',
    failed: '발행 확인 필요',
    publishing: '발행 중',
    cancelled: '예약 취소',
  };
  root.append(
    el(
      'div',
      { className: 'view-head' },
      el('h1', {}, '작업 공간'),
      el(
        'span',
        { className: 'home-date' },
        new Intl.DateTimeFormat('ko', { dateStyle: 'long' }).format(new Date()),
      ),
    ),
    el(
      'div',
      { className: 'stack' },
      el(
        'div',
        { className: 'shortcut-grid' },
        ...shortcuts.map(([id, title, detail]) =>
          el(
            'a',
            { className: 'shortcut', href: '#' + id },
            el('strong', {}, title),
            el('span', {}, detail),
          ),
        ),
      ),
      panel(
        el('div', { className: 'view-head' }, el('h2', {}, '최근 게시물'), link('전체 보기', 'posts')),
        ...(posts.length
          ? posts.slice(0, 6).map((p) =>
              record(
                p.title || p.text?.slice(0, 45) || '제목 없는 게시물',
                status[p.status] || p.status,
                button('열기', () => ctx.openPost(p)),
              ),
            )
          : [muted('아직 저장한 게시물이 없습니다.')]),
      ),
    ),
  );
}
let openingPost, sourceHandoff;
async function render() {
  const run = ++generation;
  let view = location.hash.slice(1) || 'home';
  if (view === 'home' && new URLSearchParams(location.search).has('url')) view = 'share';
  if (view.startsWith('connect/') || view === 'connected') {
    const main = el('main', { className: 'auth' }, mark());
    app.replaceChildren(main);
    if (view === 'connected') {
      main.append(
        panel(
          heading('계정 연결 완료'),
          muted('소셜 계정을 워크스페이스에 연결했습니다. 이 창을 닫아도 됩니다.'),
        ),
      );
      return;
    }
    const path = '/api/client-connect/' + encodeURIComponent(view.slice(8));
    try {
      const info = await json(path);
      const actions = info.available.map((channel) =>
        button(channel + ' 연결', async () => {
          try {
            const { url } = await json(path, { method: 'POST', body: { channel } });
            location.assign(url);
          } catch (err) {
            notify(err.message);
          }
        }),
      );
      if (info.linkedinOrganizations && info.available.includes('linkedin')) {
        actions.push(
          linkedinPageForm((organization) =>
            json(path, { method: 'POST', body: { channel: 'linkedin', organization } }),
          ),
        );
      }
      main.append(
        panel(
          heading('고객사 계정 연결'),
          muted(info.workspace + '에 연결할 계정을 선택하세요.'),
          ...(actions.length ? actions : [muted('관리자가 먼저 채널 OAuth 앱을 설정해야 합니다.')]),
        ),
      );
    } catch (err) {
      main.append(panel(heading('계정 연결'), muted(err.message)));
    }
    return;
  }
  if (view.startsWith('invite/') && currentSession.user) {
    const token = view.slice(7);
    app.replaceChildren(
      el(
        'main',
        { className: 'auth' },
        mark(),
        panel(
          el('h1', {}, '워크스페이스 초대'),
          form('초대 수락', [], async () => {
            const { id } = await json('/api/invites/accept', { method: 'POST', body: { token } });
            await loadSession();
            select(id);
            navigate('home');
          }),
          link('돌아가기', 'home'),
        ),
      ),
    );
    return;
  }
  if (!currentSession.user && view !== 'tools') {
    auth();
    return;
  }
  const root = el('main', { className: 'workspace-main', id: 'workspace-view' });
  const workspace = currentSession.workspaces.find((w) => w.id === selected);
  if (currentSession.user) {
    const selectWs = el(
      'select',
      {
        'aria-label': '워크스페이스 선택',
        onchange: (e) => {
          select(e.target.value);
          openingPost = null;
          render();
        },
      },
      ...currentSession.workspaces.map((w) => option(w.id, w.name)),
    );
    selectWs.value = selected;
    const side = el(
      'aside',
      { className: 'side' },
      mark(),
      inConsole && currentSession.workspaces.length < 2 ? null : selectWs,
      makeNav(view,workspace),
      inConsole ? null : el(
        'div',
        { className: 'side-bottom' },
        button('로그아웃', async () => {
          try {
            await json('/api/logout', { method: 'POST' });
            openingPost = null;
            await loadSession();
            render();
          } catch (e) {
            notify(e.message);
          }
        }),
      ),
    );
    const toggle = button('메뉴', () => {
      toggle.setAttribute('aria-expanded', String(side.classList.toggle('open')));
    });
    toggle.setAttribute('aria-expanded', 'false');
    app.replaceChildren(
      el(
        'div',
        { className: 'layout' },
        consoleShell?.(),
        el('div', { className: 'mobile-menu' }, mark(), toggle),
        side,
        root,
      ),
    );
  } else
    app.replaceChildren(
      el('div', { className: 'tools-public' }, el('header', {}, mark(), link('로그인', 'home')), root),
    );
  const ws = selected;
  const attention=app.querySelector('nav a[href="#approvals"]');
  if(attention){
    const badge=el('small',{'aria-live':'polite'});attention.append(badge);
    const update=()=>json('/api/creative-reviews/attention',{},ws).then(({count})=>{if(attention.isConnected)badge.textContent=count?' · 내 차례 '+count:'';}).catch(()=>{});
    update();
    root.addEventListener('creative-review-updated',update);
  }
  const ctx = {
    api: (path, opts) => json(path, opts, ws),
    workspace,
    workspaceId: ws,
    adminConsole: currentSession.adminConsole,
    notify,
    navigate,
    upload: (file, contentHash, purpose) =>
      json(
        purpose === 'video-source' ? '/api/media?purpose=video-source' : purpose?.deck ? '/api/media?'+new URLSearchParams({purpose:'carousel-slide',deck:purpose.deck,revision:purpose.revision,slide:purpose.slide,layout:purpose.layout??'base'}) : '/api/media',
        {
          method: 'POST',
          body: file,
          headers: {
            ...(contentHash ? { 'X-Content-SHA256': contentHash } : {}),
            'X-File-Name': encodeURIComponent(file.name),
            'Content-Type': file.type || 'application/octet-stream',
          },
        },
        ws,
      ),
    downloadMedia: (id, name) => {
      const a = el('a', {
        href: appPath('/api/media/') + encodeURIComponent(id) + '/file?workspace=' + encodeURIComponent(ws),
        download: name,
      });
      a.click();
    },
    mediaUrl: (id) =>
      appPath('/api/media/') + encodeURIComponent(id) + '/preview?workspace=' + encodeURIComponent(ws),
    openSource: (to, text) => {
      sourceHandoff = { to, ws, text };
      navigate(to);
    },
    source: sourceHandoff?.ws === ws && sourceHandoff.to === view ? sourceHandoff.text : '',
    openPost: (post) => {
      openingPost = { ws, post };
      navigate('studio');
    },
    reload: render,
    refreshWorkspace: async (id) => {
      await loadSession();
      if (id) select(id);
      await render();
    },
  };
  sourceHandoff = null;
  try {
    if (view === 'tools') return await (await import('./free-tools.js')).renderTools(root, ctx);
    if (['posts', 'calendar', 'studio'].includes(view)) {
      const post = view === 'studio' && openingPost?.ws === ws ? openingPost.post : undefined;
      openingPost = null;
      await (await import('./posts.js')).renderPosts(root, ctx, view, post);
    } else if (view === 'carousels') await (await import('./carousels.js')).renderCarousels(root, ctx);
    else if (view === 'videos') await (await import('./videos.js')).renderVideos(root, ctx);
    else if (view === 'bulk') await (await import('./bulk.js')).renderBulk(root, ctx);
    else if (view === 'imports') await (await import('./imports.js')).renderImports(root, ctx);
    else if (view === 'inbox') await (await import('./inbox.js')).renderInbox(root, ctx);
    else if (view === 'engagement') await (await import('./engagement.js')).renderEngagement(root, ctx);
    else if (view === 'approvals') await (await import('./approvals.js')).renderApprovals(root, ctx);
    else if (view === 'analytics') await (await import('./analytics.js')).renderAnalytics(root, ctx);
    else if (view === 'competitors')
      await (await import('./competitors.js')).renderCompetitors(root, ctx);
    else if (view === 'personas') await (await import('./personas.js')).renderPersonas(root, ctx);
    else if (view === 'affiliate') await (await import('./affiliates.js')).renderAffiliates(root, ctx);
    else if (view === 'billing') await (await import('./billing.js')).renderBilling(root, ctx);
    else if (view === 'team') await (await import('./team-admin.js')).renderTeamAdmin(root, ctx);
    else if (view === 'profile') await (await import('./profile.js')).renderProfile(root, ctx);
    else if (view === 'notifications')
      await (await import('./notifications.js')).renderNotifications(root, ctx);
    else if (view === 'ranks') await (await import('./ranks.js')).renderRanks(root, ctx);
    else if (view === 'share' || view.startsWith('share/'))
      await (await import('./share.js')).renderShare(root, ctx, view.split('/')[1]);
    else {
      const pages = {
        home: renderHome,
        accounts: renderAccounts,
        settings: renderSettings,
        media: renderMedia,
        ideas: renderIdeas,
        feeds: renderFeeds,
        writer: renderWriter,
        brand: renderBrand,
      };
      await (Object.hasOwn(pages, view) ? pages[view] : renderHome)(root, ctx);
    }
  } catch (err) {
    if (run === generation)
      root.replaceChildren(
        heading('화면을 열 수 없습니다'),
        muted(err.message),
        button('다시 열기', render),
      );
  }
}
window.addEventListener('hashchange', render);
if ('serviceWorker' in navigator)
  navigator.serviceWorker.register(appPath('/sw.js'), { type: 'module' }).catch(() => {});
try {
  await loadSession();
  if (inConsole) {
    const [{ adminSidebar }, menu] = await Promise.all([
      import('./admin-shell.js'),
      json('/api/admin-shell').catch(() => null),
    ]);
    consoleShell = () => adminSidebar(menu);
  }
  await render();
} catch (err) {
  app.replaceChildren(
    el(
      'main',
      { className: 'auth' },
      mark(),
      muted(err.message),
      button('다시 열기', () => location.reload()),
    ),
  );
}
