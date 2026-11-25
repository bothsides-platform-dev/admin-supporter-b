import assert from 'node:assert/strict';
import test from 'node:test';
import { estimateRevenue, imagePlacement } from '../public/free-tools.js';

test('defaults match the public entertainment benchmark at 100,000 views', () => {
  assert.deepEqual(estimateRevenue({ views: '100,000' }), {
    low: 120000,
    high: 682000,
    median: 330000,
    lowRpm: 1200,
    highRpm: 6820,
  });
});

test('one million engaged Shorts views matches the reference estimate', () => {
  assert.deepEqual(estimateRevenue({ kind: 'short', views: 1000000, category: '음악' }), {
    low: 95100,
    high: 272000,
    median: null,
    lowRpm: 95,
    highRpm: 272,
  });
});

test('the selected long-form category and custom RPM change the estimate', () => {
  const education = estimateRevenue({ views: 1000, category: '교육·과학' });
  assert.equal(education.median, 13900);
  assert.equal(education.low, 3140);
  assert.equal(education.high, 26500);
  assert.deepEqual(estimateRevenue({ views: '2,000', customRpm: '1,152.50' }), {
    low: 2305,
    high: 2305,
    lowRpm: 1152.5,
    highRpm: 1152.5,
    median: null,
  });
  assert.equal(estimateRevenue({ views: '0' }).high, 0);
  assert.equal(estimateRevenue({ views: 100000, customRpm: 0 }).high, 0);
});

test('empty, malformed, negative and overflowing inputs have no numeric estimate', () => {
  for (const views of ['', '1,00,000', -1, '1.5', '1e6', '9'.repeat(30)]) {
    assert.throws(() => estimateRevenue({ views }));
  }
  for (const customRpm of ['', -1, '1.2.3', Infinity, '9'.repeat(50)]) {
    assert.throws(() => estimateRevenue({ views: 1000000, customRpm }));
  }
});

test('a landscape image fills a portrait JPEG without exposing margins after panning', () => {
  const center = imagePlacement(200, 100, 1080, 1920, 'cover');
  assert.deepEqual(center, { width: 3840, height: 1920, x: -1380, y: 0, offsetX: 0, offsetY: 0 });
  const leftEdge = imagePlacement(200, 100, 1080, 1920, 'cover', 1, 10000, 10000);
  assert.equal(leftEdge.x, 0);
  assert.equal(leftEdge.y, 0);
  const rightEdge = imagePlacement(200, 100, 1080, 1920, 'cover', 1, -10000, 0);
  assert.equal(rightEdge.x + rightEdge.width, 1080);
});

test('contain preserves the full image, with positional control and independent zoom', () => {
  const letterboxed = imagePlacement(200, 100, 1080, 1920, 'contain');
  assert.deepEqual(letterboxed, { width: 1080, height: 540, x: 0, y: 690, offsetX: 0, offsetY: 0 });
  const zoomed = imagePlacement(200, 100, 1080, 1920, 'contain', 2, 100, -25);
  assert.deepEqual(zoomed, { width: 2160, height: 1080, x: -440, y: 395, offsetX: 100, offsetY: -25 });
});
