// Loads, checks and saves post files. One JSON file per post in queue/;
// once every channel has posted, the file moves to sent/.
import { readFileSync, writeFileSync, readdirSync, existsSync, renameSync } from 'node:fs';
import { join, basename } from 'node:path';
import { imageInfo } from './image.js';
import { platforms } from './platforms/index.js';

export const ROOT = new URL('..', import.meta.url).pathname;
export const QUEUE = join(ROOT, 'queue');
export const SENT = join(ROOT, 'sent');

// Posts this late are not sent: a post meant for last Tuesday is more likely a
// mistake than something to publish now.
export const LATE_LIMIT_HOURS = 12;
// A channel that has failed this many runs in a row stops being retried.
export const MAX_ATTEMPTS = 3;

export function loadChannels() {
  return JSON.parse(readFileSync(join(ROOT, 'channels.json'), 'utf8'));
}

export function listFiles(dir = QUEUE) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => join(dir, f));
}

export function loadPost(file) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  return { file, name: basename(file), raw };
}

export function savePost(post) {
  writeFileSync(post.file, JSON.stringify(post.raw, null, 2) + '\n');
}

export function moveToSent(post) {
  const dest = join(SENT, post.name);
  renameSync(post.file, dest);
  post.file = dest;
}

// One channel's post, with the file-level text and media filled in where the
// channel does not set its own.
export function entryFor(post, channelId) {
  const c = post.raw.posts?.[channelId] ?? {};
  const media = (c.media ?? post.raw.media ?? []).map((m) => (typeof m === 'string' ? { path: m } : m));
  return { ...c, text: c.text ?? post.raw.text ?? '', media };
}

export function mediaFile(m) {
  return join(ROOT, m.path);
}

// Returns { errors, warnings } for a post file.
export function checkPost(post, channels) {
  const errors = [], warnings = [];
  const r = post.raw;
  if (!r.publishAt || Number.isNaN(Date.parse(r.publishAt))) errors.push('publishAt must be a date and time, for example 2026-12-04T09:00:00+09:00');
  else if (!/([+-]\d\d:\d\d|Z)$/.test(r.publishAt)) errors.push('publishAt needs a time zone, for example +09:00 for Japan');
  if (!['scheduled', 'draft'].includes(r.status ?? 'scheduled')) errors.push('status must be "scheduled" or "draft"');
  const ids = Object.keys(r.posts ?? {});
  if (!ids.length) errors.push('posts must name at least one channel');
  for (const id of ids) {
    const ch = channels[id];
    if (!ch) { errors.push(`${id}: not in channels.json`); continue; }
    if (ch.enabled === false) warnings.push(`${id}: channel is turned off in channels.json, so it will be skipped`);
    const entry = entryFor(post, id);
    const infos = [];
    for (const m of entry.media) {
      const f = mediaFile(m);
      if (!existsSync(f)) { errors.push(`${id}: media file not found: ${m.path}`); continue; }
      try { infos.push({ ...imageInfo(f), path: m.path, alt: m.alt }); } catch (e) { errors.push(`${id}: ${e.message}`); }
    }
    const p = platforms[ch.platform];
    if (!p) { errors.push(`${id}: unknown platform ${ch.platform}`); continue; }
    const res = p.check(entry, infos);
    errors.push(...res.errors.map((e) => `${id}: ${e}`));
    warnings.push(...res.warnings.map((w) => `${id}: ${w}`));
  }
  return { errors, warnings };
}

// What a run should do with this post's channel right now.
export function channelState(post, id, now = Date.now()) {
  const res = post.raw.results?.[id];
  if (res?.status === 'posted') return 'posted';
  if (res?.status === 'failed') return 'failed';
  if (res?.status === 'skipped') return 'skipped';
  if ((post.raw.status ?? 'scheduled') === 'draft') return 'draft';
  const at = Date.parse(post.raw.publishAt);
  if (at > now) return 'waiting';
  if (now - at > LATE_LIMIT_HOURS * 3600e3 && !res) return 'missed';
  return 'due';
}
