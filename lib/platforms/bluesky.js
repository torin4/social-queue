// Bluesky, through the AT Protocol. Signs in with the handle in channels.json
// and an app password (Settings > Privacy and security > App passwords).
import { request } from '../http.js';

const PDS = 'https://bsky.social/xrpc';
const PUBLIC = 'https://public.api.bsky.app/xrpc';
const MAX_IMAGE_BYTES = 1_000_000;

const graphemes = (s) => [...new Intl.Segmenter().segment(s)].length;

export function check(entry, infos) {
  const errors = [], warnings = [];
  if (!entry.text && !entry.media.length) errors.push('a Bluesky post needs text or an image');
  const n = graphemes(entry.text);
  if (n > 300) errors.push(`text is ${n} characters; the limit is 300`);
  if (entry.media.length > 4) errors.push('Bluesky takes at most 4 images');
  for (const i of infos) {
    if (i.bytes > MAX_IMAGE_BYTES) errors.push(`${i.path}: ${(i.bytes / 1e6).toFixed(2)} MB is over Bluesky's 1 MB limit`);
    if (!i.alt) warnings.push(`${i.path}: no alt text`);
  }
  return { errors, warnings };
}

// Links and hashtags only become clickable on Bluesky when they are marked as
// "facets", by UTF-8 byte position.
export function facets(text) {
  const out = [];
  const bytePos = (i) => Buffer.byteLength(text.slice(0, i), 'utf8');
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'）)]+[^\s<>"'）).,;:!?。、]/g)) {
    out.push({ index: { byteStart: bytePos(m.index), byteEnd: bytePos(m.index + m[0].length) }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: m[0] }] });
  }
  for (const m of text.matchAll(/(^|\s)#([^\s#.,;:!?。、]+)/gu)) {
    const start = m.index + m[1].length;
    out.push({ index: { byteStart: bytePos(start), byteEnd: bytePos(start + 1 + m[2].length) }, features: [{ $type: 'app.bsky.richtext.facet#tag', tag: m[2] }] });
  }
  return out;
}

async function session(ctx) {
  const { data } = await request(`${PDS}/com.atproto.server.createSession`, {
    method: 'POST', json: { identifier: ctx.channel.handle, password: ctx.token }, label: 'Bluesky sign-in',
  });
  return data;
}

export async function publish(entry, ctx) {
  const s = await session(ctx);
  const auth = { Authorization: `Bearer ${s.accessJwt}` };
  const record = { $type: 'app.bsky.feed.post', text: entry.text, createdAt: new Date().toISOString() };
  const f = facets(entry.text);
  if (f.length) record.facets = f;
  if (entry.lang) record.langs = [entry.lang];
  if (entry.media.length) {
    const images = [];
    for (const m of entry.media) {
      const { data } = await request(`${PDS}/com.atproto.repo.uploadBlob`, {
        method: 'POST', headers: { ...auth, 'Content-Type': ctx.info(m).mime }, body: ctx.readMedia(m), label: 'Bluesky image upload',
      });
      const info = ctx.info(m);
      images.push({ alt: m.alt || '', image: data.blob, aspectRatio: { width: info.width, height: info.height } });
    }
    record.embed = { $type: 'app.bsky.embed.images', images };
  }
  const { data } = await request(`${PDS}/com.atproto.repo.createRecord`, {
    method: 'POST', headers: auth, json: { repo: s.did, collection: 'app.bsky.feed.post', record }, label: 'Bluesky post',
  });
  const rkey = data.uri.split('/').pop();
  return { id: data.uri, url: `https://bsky.app/profile/${s.handle}/post/${rkey}` };
}

export async function stats(result) {
  const { data } = await request(`${PUBLIC}/app.bsky.feed.getPosts?uris=${encodeURIComponent(result.id)}`, { label: 'Bluesky post lookup' });
  const p = data.posts?.[0];
  if (!p) return {};
  return { likes: p.likeCount, reposts: p.repostCount, replies: p.replyCount, quotes: p.quoteCount };
}

export async function whoami(ctx) {
  const s = await session(ctx);
  return `@${s.handle}`;
}
