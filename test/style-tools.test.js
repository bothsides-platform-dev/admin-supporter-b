import test from 'node:test';
import assert from 'node:assert/strict';
import { handleStyleTools } from '../server/style-tools.js';

const posts = Array.from({ length: 12 }, (_, i) => ({
  id: String(100 + i),
  text: '오늘의 기록 ' + i + '\n어떻게 생각하세요?',
  time: new Date(Date.UTC(2025, 10, i + 1)).toISOString(),
}));
async function run(channel, body, env, request) {
  let data;
  assert.equal(
    await handleStyleTools({
      pathname: '/api/tools/style/' + channel,
      method: 'POST',
      body,
      env,
      request,
      send(status, result) {
        assert.equal(status, 200);
        data = result;
      },
    }),
    true,
  );
  return data;
}
test('public style cards require five original samples and select at most ten matching recent posts', async () => {
  const threads = async (url, opt) => {
    assert.equal(opt.headers.Authorization, 'Bearer read-token');
    assert.equal(url.origin, 'https://graph.threads.com');
    assert.equal(url.pathname, '/v1.0/profile_posts');
    assert.equal(url.searchParams.get('username'), 'writer');
    assert.deepEqual(
      new Set(url.searchParams.get('fields').split(',')),
      new Set(['id', 'username', 'text', 'permalink', 'timestamp', 'media_type', 'reposted_post']),
    );
    return Response.json({
      data: [
        { username: 'other', text: 'other voice', permalink: 'https://threads.com/@other/post/id' },
        {
          username: 'writer',
          id: 'duplicate',
          text: '다른 사람의 글',
          timestamp: '2030-01-01',
          permalink: 'https://threads.com/@other/post/id',
        },
        {
          username: 'writer',
          id: 'facade',
          media_type: 'REPOST_FACADE',
          text: '재게시',
          timestamp: '2030-01-01',
          permalink: 'https://threads.net/@writer/post/fa',
        },
        ...posts.map((p, i) => ({
          username: 'writer',
          id: p.id,
          text: p.text,
          permalink: 'https://www.threads.com/@writer/post/' + p.id,
          timestamp: p.time,
          reposted_post: i === 11 ? { id: 'old' } : undefined,
        })),
      ],
    });
  };
  const r = await run(
    'threads',
    { profile: 'https://www.threads.net/@writer' },
    { PUBLIC_STYLE_THREADS_TOKEN: 'read-token' },
    threads,
  );
  assert.equal(r.sampleCount, 10);
  assert.match(r.links[0], /110$/);
  assert.equal(r.mode, 'measured');
  assert.match(r.persona.cta, /10개 중 10개/);
  const x = async (raw) => {
    const url = new URL(raw);
    if (url.pathname.includes('/by/username/'))
      return Response.json({ data: { username: 'writer', protected: false, id: '2244' } });
    assert.equal(url.pathname, '/2/users/2244/tweets');
    assert.equal(url.searchParams.get('exclude'), 'retweets');
    return Response.json({
      data: posts.map((p, i) => ({
        id: p.id,
        text: p.text,
        author_id: '2244',
        created_at: p.time,
        referenced_tweets: i === 11 ? [{ type: 'retweeted' }] : undefined,
      })),
    });
  };
  assert.equal(
    (await run('x', { profile: '@writer' }, { PUBLIC_STYLE_X_BEARER: 'key' }, x)).links[0],
    'https://x.com/writer/status/110',
  );
  await assert.rejects(
    run('x', { profile: '@writer' }, { PUBLIC_STYLE_X_BEARER: 'key' }, () =>
      Response.json({ data: { id: '22', username: 'writer', protected: true } }),
    ),
    { status: 404 },
  );
  await assert.rejects(
    run('x', { samples: ['a', 'a', 'b', 'c', 'd'] }, {}, () => assert.fail()),
    { status: 422 },
  );
});
test('LinkedIn uses public author-matched indexed excerpts and returns structured AI output only', async () => {
  let calls = 0;
  const env = {
    PUBLIC_STYLE_BRAVE_KEY: 'search',
    PUBLIC_STYLE_AI: '1',
    AI_API_KEY: 'ai',
    AI_MODEL: 'fixture',
    AI_BASE_URL: 'https://ai.invalid/v1',
  };
  const options = {
    name: 'writer',
    voice: '대화형',
    hook: '질문',
    structure: '두 문단',
    cta: '의견 요청',
  };
  const request = (raw, init) => {
    calls++;
    if (String(raw).includes('brave.com')) {
      assert.equal(init.headers['X-Subscription-Token'], 'search');
      assert.equal(JSON.parse(init.body).operators_fallback, false);
      return Response.json({
        grounding: {
          generic: [
            ...posts.map((p) => ({
              url: 'https://www.linkedin.com/posts/writer_subject-activity-' + p.id,
              snippets: [p.text],
            })),
            { url: 'https://www.linkedin.com/posts/writer2_activity-bad', snippets: ['other account'] },
            {
              url: 'https://linkedin.com.evil.invalid/posts/writer_activity-bad',
              snippets: ['wrong host'],
            },
          ],
        },
      });
    }
    assert.equal(init.headers.Authorization, 'Bearer ai');
    const { samples } = JSON.parse(JSON.parse(init.body).messages[1].content);
    assert.equal(samples.length, 10);
    assert.ok(!samples.includes('other account'));
    return Response.json({ choices: [{ message: { content: JSON.stringify(options) } }] });
  };
  const result = await run(
    'linkedin',
    { profile: 'https://www.linkedin.com/company/writer/', analysis: 'ai' },
    env,
    request,
  );
  assert.equal(calls, 2);
  assert.equal(result.mode, 'ai');
  assert.equal(result.source, 'index');
  assert.equal(result.persona.hook, options.hook);
  await assert.rejects(
    run('linkedin', { profile: 'https://unrelated.example/in/writer/' }, env, () => assert.fail()),
    { status: 400 },
  );
  await assert.rejects(
    run('threads', { profile: 'writer' }, {}, () => assert.fail()),
    { status: 503 },
  );
});
test('measured analysis keeps manual samples on the server and checks AI settings before any paid lookup', async () => {
  const env = { PUBLIC_STYLE_AI: '1', AI_API_KEY: 'test', AI_MODEL: 'model' };
  const samples = posts.slice(0, 5).map((p) => p.text);
  for (const body of [{ samples }, { samples, analysis: 'measured' }]) {
    assert.equal(
      (await run('threads', body, env, () => assert.fail('unexpected external call'))).mode,
      'measured',
    );
  }
  for (const settings of [{}, { ...env, AI_BASE_URL: 'http://remote.example/v1' }])
    await assert.rejects(
      run('linkedin', { profile: 'https://linkedin.com/in/writer', analysis: 'ai' }, settings, () =>
        assert.fail(),
      ),
      { status: 503 },
    );
  await assert.rejects(
    run('threads', { samples: ['첫 글', '첫  글', '둘', '셋', '넷'] }, {}, () => assert.fail()),
    { status: 422 },
  );
  await assert.rejects(
    run('x', { profile: 'writer' }, { PUBLIC_STYLE_X_BEARER: 'key' }, () =>
      Response.json({ data: { id: '23', username: 'writer' } }),
    ),
    { status: 404 },
  );
});
test('distinct indexed activities count once even if excerpts and share slugs differ', async () => {
  const env = { PUBLIC_STYLE_BRAVE_KEY: 'search' };
  const generic = posts.slice(0, 5).map((p) => ({
    url: 'https://linkedin.com/posts/writer_demo-activity-' + p.id + '-abc',
    snippets: [p.text],
  }));
  generic.push({
    url: 'https://www.linkedin.com/posts/writer_other-activity-' + posts[0].id + '-xyz',
    snippets: ['같은 글에서 나온 다른 검색 발췌문'],
  });
  const r = await run('linkedin', { profile: 'https://linkedin.com/in/writer' }, env, () =>
    Response.json({ grounding: { generic } }),
  );
  assert.equal(r.sampleCount, 5);
  assert.match(r.persona.structure, /발췌문당/);
  assert.match(r.persona.cta, /발췌문 5개/);
});
