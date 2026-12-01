import { test } from 'node:test';
import assert from 'node:assert/strict';
import { facets } from '../lib/platforms/bluesky.js';
import { escapeText } from '../lib/platforms/linkedin.js';
import { channelState } from '../lib/queue.js';

test('bluesky link and tag facets use UTF-8 byte offsets', () => {
  const text = '日本の家 https://hanjo.app/ja #家づくり';
  const f = facets(text);
  const bytes = Buffer.from(text, 'utf8');
  const link = f.find((x) => x.features[0].uri);
  assert.equal(bytes.subarray(link.index.byteStart, link.index.byteEnd).toString(), 'https://hanjo.app/ja');
  const tag = f.find((x) => x.features[0].tag);
  assert.equal(tag.features[0].tag, '家づくり');
  assert.equal(bytes.subarray(tag.index.byteStart, tag.index.byteEnd).toString(), '#家づくり');
});

test('bluesky link facet drops trailing punctuation', () => {
  const f = facets('See https://spdigitallabs.app/lift/.');
  assert.equal(f[0].features[0].uri, 'https://spdigitallabs.app/lift/');
});

test('linkedin escapes markup characters', () => {
  assert.equal(escapeText('Lift (beta) #gym @me'), 'Lift \\(beta\\) \\#gym \\@me');
});

test('channel states', () => {
  const now = Date.parse('2026-12-05T00:00:00Z');
  const p = (raw) => ({ raw });
  assert.equal(channelState(p({ publishAt: '2026-12-06T00:00:00Z', posts: { a: {} } }), 'a', now), 'waiting');
  assert.equal(channelState(p({ publishAt: '2026-12-04T23:50:00Z', posts: { a: {} } }), 'a', now), 'due');
  assert.equal(channelState(p({ publishAt: '2026-12-03T00:00:00Z', posts: { a: {} } }), 'a', now), 'missed');
  assert.equal(channelState(p({ publishAt: '2026-12-03T00:00:00Z', results: { a: { status: 'retrying' } } }), 'a', now), 'due');
  assert.equal(channelState(p({ publishAt: '2026-12-04T23:50:00Z', status: 'draft' }), 'a', now), 'draft');
  assert.equal(channelState(p({ publishAt: '2026-12-04T23:50:00Z', results: { a: { status: 'posted' } } }), 'a', now), 'posted');
});

import { weightedLength } from '../lib/platforms/x.js';

test('X weighted length', () => {
  assert.equal(weightedLength('hello'), 5);
  assert.equal(weightedLength('日本'), 4);
  assert.equal(weightedLength('see https://spdigitallabs.app/lift/'), 4 + 23);
});
