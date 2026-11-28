import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { initAccess } from '../server/access.js';
import { initFeeds, refreshFeed } from '../server/feeds.js';
import { extractSource } from '../server/sources.js';
import { reviewLinkRoute } from '../server/review-links.js';

test('refreshing an Atom subscription keeps the external link and imports each entry once', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  initAccess(db);
  initFeeds(db);
  db.prepare('INSERT INTO workspaces VALUES(?,?)').run('w', 'test');
  const feed = { id: 'f', url: 'https://example.org/feed' };
  db.prepare("INSERT INTO feeds VALUES('f','w',?,'피드',0,NULL)").run(feed.url);
  const source = async () =>
    '<feed xmlns="http://www.w3.org/2005/Atom"><title>알림</title><entry><id>urn:example:release</id><title>신규 공개</title><updated>2025-01-02T00:00:00Z</updated><link href="https://example.org/release"/><summary>첫 공개</summary></entry></feed>';
  try {
    await refreshFeed({ db }, feed, source);
    await refreshFeed({ db }, feed, source);
    const rows = db.prepare('SELECT * FROM feed_items').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].title, '신규 공개');
    assert.equal(rows[0].link, 'https://example.org/release');
    await assert.rejects(refreshFeed({ db }, feed, async () => '<html>oops</html>'));
    assert.equal(db.prepare('SELECT count(*) AS n FROM feed_items').get().n, 1);
  } finally {
    db.close();
  }
});

test('article extraction uses the article text, preserves paragraphs and returns the page title', async () => {
  const html =
    '<title>서울 전시</title><nav>메뉴</nav><main><article><h1>봄</h1><p>첫 장</p><p>다음 장</p></article></main>';
  const result = await extractSource({
    body: { url: 'https://example.org/article' },
    publicDownload: async () => {
      const stream = Readable.from([Buffer.from(html)]);
      stream.headers = { 'content-type': 'text/html; charset=utf-8' };
      return stream;
    },
  });
  assert.equal(result.title, '서울 전시');
  assert.equal(result.text, '봄\n첫 장\n다음 장');
});

test('a Google Place ID yields a review URI and printable PNG bytes without an API key', async () => {
  let result;
  await reviewLinkRoute({
    method: 'POST',
    pathname: '/api/tools/reviews/qr',
    body: { value: 'ChIJKoreaFixture' },
    send(_s, d) {
      result = d;
    },
  });
  assert.equal(result.url, 'https://search.google.com/local/writereview?placeid=ChIJKoreaFixture');
  const png = Buffer.from(result.png.split(',')[1], 'base64');
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  assert.equal(png.readUInt32BE(16), 1024);
});
