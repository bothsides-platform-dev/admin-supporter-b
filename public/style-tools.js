import { button, el, field, form, muted } from './ui.js';

const labels = { voice: '말투', hook: '첫 문장', structure: '글 구성', cta: '마무리' };
export function renderStyleTool(root, ctx, channel, name) {
  const input = el('input', {
    name: 'profile',
    maxLength: 300,
    required: true,
    placeholder: channel === 'linkedin' ? 'https://www.linkedin.com/in/계정' : '@계정명',
  });
  const useSamples = el('input', { type: 'checkbox' });
  const analysis = el(
    'select',
    { 'aria-label': '분석 방식' },
    el('option', { value: 'measured' }, '글 길이와 표현 빈도'),
    el('option', { value: 'ai' }, '외부 AI로 글쓰기 패턴 분석'),
  );
  const aiHint = muted(
    '글 5~10개에서 각 글의 앞부분 최대 2,800자를 운영자가 연결한 AI 서비스에 보냅니다.',
  );
  aiHint.hidden = true;
  analysis.onchange = () => {
    aiHint.hidden = analysis.value !== 'ai';
  };
  const sourceHint = muted(
    {
      threads:
        'Meta가 조회를 허용한 팔로워 100명 이상의 공개 프로필을 분석합니다. 앱의 접근 권한에 따라 일부 Meta 계정만 조회할 수 있습니다.',
      x: 'X API에서 공개 계정의 최근 게시물 최대 25개를 조회합니다.',
      linkedin:
        'Brave 검색에서 프로필 이름과 일치하는 게시물 주소의 발췌를 찾습니다. 발췌에는 댓글·화면 문구가 섞일 수 있습니다.',
    }[channel],
  );
  const samples = el('textarea', { name: 'samples', rows: 8, maxLength: 50000 });
  const sampleField = field('직접 작성한 글 5~10개 · 글 사이에 ---를 한 줄 입력하세요', samples);
  const profileField = field(
    channel === 'linkedin' ? '공개 프로필 또는 회사 페이지 URL' : '공개 계정명 또는 프로필 URL',
    input,
  );
  sampleField.hidden = true;
  useSamples.onchange = () => {
    sampleField.hidden = !useSamples.checked;
    profileField.hidden = useSamples.checked;
    input.required = !useSamples.checked;
    samples.required = useSamples.checked;
    sourceHint.hidden = useSamples.checked;
  };
  const output = el('div', { 'aria-live': 'polite' });
  root.append(
    form(
      '스타일 분석하기',
      [
        profileField,
        sourceHint,
        field('글 샘플 직접 입력', useSamples),
        sampleField,
        field('분석 방식', analysis),
        aiHint,
      ],
      async () => {
        output.replaceChildren();
        const body = useSamples.checked
          ? {
              samples: samples.value
                .trim()
                .split(/^\s*---\s*$/m)
                .map((t) => t.trim())
                .filter(Boolean),
            }
          : { profile: input.value };
        body.analysis = analysis.value;
        const result = await ctx.api('/api/tools/style/' + channel, { method: 'POST', body });
        const card = el('dl');
        const headings =
          result.mode === 'ai'
            ? labels
            : { voice: '이모지 사용', hook: '첫 줄', structure: '글자와 줄 수', cta: '마지막 물음표' };
        for (const [key, label] of Object.entries(headings))
          card.append(el('dt', {}, label), el('dd', {}, result.persona[key]));
        const basis = {
          manual: '직접 입력한 글',
          timeline: '공개 게시물',
          index: '공개 검색에 색인된 LinkedIn 게시물 발췌',
        };
        output.append(
          el('h3', {}, result.persona.name),
          muted(
            basis[result.source] +
              ' ' +
              result.sampleCount +
              '개 · ' +
              (result.mode === 'ai' ? 'AI 분석' : '글의 길이와 표현 빈도 분석'),
          ),
          card,
        );
        if (result.links.length)
          output.append(
            el(
              'details',
              {},
              el('summary', {}, '분석에 사용한 글'),
              el(
                'ol',
                {},
                ...result.links.map((url, i) =>
                  el(
                    'li',
                    {},
                    el(
                      'a',
                      { href: url, target: '_blank', rel: 'noopener noreferrer' },
                      name + ' 게시물 ' + (i + 1),
                    ),
                  ),
                ),
              ),
            ),
          );
        if (ctx.workspace?.role !== 'client')
          output.append(
            button(ctx.workspace ? '내 페르소나로 가져오기' : '로그인 후 페르소나로 가져오기', () => {
              sessionStorage.setItem(
                'style-persona-handoff',
                JSON.stringify({
                  persona: result.persona,
                  source: result.source,
                  mode: result.mode,
                  sampleCount: result.sampleCount,
                  workspaceId: ctx.workspace?.id ?? null,
                  expires: Date.now() + 15 * 60000,
                }),
              );
              ctx.navigate('personas');
            }),
          );
      },
    ),
    output,
  );
}
