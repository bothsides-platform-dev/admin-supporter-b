import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initFeeds, refreshFeed } from '../server/feeds.js';
import { subscriptionUrl } from '../server/feed-channels.js';
test('channel inputs become official feeds, Telegram preserves only that public channel, and Reddit refresh drops removed posts', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec("CREATE TABLE workspaces(id TEXT PRIMARY KEY); INSERT INTO workspaces VALUES ('w')");
  initFeeds(db);
  assert.equal(
    subscriptionUrl({ kind: 'github', url: 'https://github.com/nodejs/node' }),
    'https://github.com/nodejs/node/releases.atom',
  );
  assert.equal(
    subscriptionUrl({
      kind: 'youtube',
      url: 'https://www.youtube.com/channel/UC_x5XG1OV2P6uZZ5FSM9Ttw',
    }),
    'https://www.youtube.com/feeds/videos.xml?channel_id=UC_x5XG1OV2P6uZZ5FSM9Ttw',
  );
  assert.throws(() => subscriptionUrl({ kind: 'telegram', url: 'https://other.example/TelegramTips' }), {
    status: 400,
  });
  const setup = (kind, url) => {
    const feed = { id: kind, url: subscriptionUrl({ kind, url }) };
    db.prepare("INSERT INTO feeds(id,workspace_id,url,name,next_run) VALUES(?,'w',?,'public',0)").run(
      feed.id,
      feed.url,
    );
    return feed;
  };
  const telegram = setup('telegram', '@TelegramTips');
  await refreshFeed(
    { db },
    telegram,
    async () =>
      '<div class="tgme_widget_message" data-post="TelegramTips/123"><div class="tgme_widget_message_text">첫 줄<br>두 번째 줄</div><time datetime="2026-01-01T12:00:00Z"></time></div><div class="tgme_widget_message" data-post="other/124"><span class="tgme_widget_message_text">other</span></div>',
  );
  const [post] = db.prepare("SELECT * FROM feed_items WHERE feed_id='telegram'").all();
  assert.equal(post.title, '첫 줄');
  assert.equal(post.excerpt, '첫 줄\n두 번째 줄');
  assert.equal(post.link, 'https://t.me/telegramtips/123');
  const reddit = setup('reddit', 'r/Marketing');
  let deleted = false,
    n = 0;
  const ctx = {
    db,
    env: { REDDIT_CLIENT_ID: 'demo', REDDIT_CLIENT_SECRET: 'secret', REDDIT_USER_AGENT: 'demo-test' },
    request: async (url, opts) => {
      if (url.includes('access_token')) {
        n++;
        assert.ok(opts.headers.Authorization.startsWith('Basic '));
        return Response.json({ access_token: 'approved', expires_in: 3600 });
      }
      assert.equal(opts.headers.Authorization, 'Bearer approved');
      assert.equal(url, 'https://oauth.reddit.com/r/marketing/new?limit=25&raw_json=1');
      return Response.json({
        data: {
          children: [
            {
              kind: 't3',
              data: {
                id: 'abc1',
                subreddit: 'marketing',
                title: '원글',
                selftext: deleted ? '[deleted]' : '원문',
                created_utc: 1700000000,
              },
            },
          ],
        },
      });
    },
  };
  await refreshFeed(ctx, reddit);
  assert.equal(db.prepare("SELECT title FROM feed_items WHERE feed_id='reddit'").get().title, '원글');
  deleted = true;
  await refreshFeed(ctx, reddit);
  assert.equal(n, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM feed_items WHERE feed_id='reddit'").get().n, 0);
});
