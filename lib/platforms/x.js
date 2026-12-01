// X, through the v2 API with OAuth 2.0 (apps made from December 2026 on can't
// use OAuth 1.0a). Sign in once on a laptop with `node sq.js x-login`; it saves
// the client ID, client secret and a refresh token as GitHub secrets.
//
// Every use of the refresh token returns a new one and voids the old, so each
// refresh saves the new token straight back to GitHub (needs GH_TOKEN with
// permission to write this repository's secrets). Workflows that touch X share
// one concurrency group so two runs never refresh at once.
//
// X charges per call: roughly $0.015 a post, and much more for a post with a
// link, so prefer the link in the profile.
//
// Secrets, for a channel whose "secret" is X_JOE_REFRESH_TOKEN:
//   X_JOE_CLIENT_ID, X_JOE_CLIENT_SECRET, X_JOE_REFRESH_TOKEN
import { request } from '../http.js';

const API = 'https://api.x.com/2';
export const SCOPES = 'tweet.read tweet.write users.read media.write offline.access';

export const prefixOf = (channel) => channel.secret.replace(/_REFRESH_TOKEN$/, '');

export const basicAuth = (id, secret) => 'Basic ' + Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString('base64');

// One access token per run; refreshing again would void the token just saved.
const cache = new Map();

async function accessToken(ctx) {
  const prefix = prefixOf(ctx.channel);
  if (cache.has(prefix)) return cache.get(prefix);
  const id = ctx.secret(`${prefix}_CLIENT_ID`), secret = ctx.secret(`${prefix}_CLIENT_SECRET`), refresh = ctx.secret(`${prefix}_REFRESH_TOKEN`);
  if (!id || !secret || !refresh) throw new Error(`X is not signed in: run "node sq.js x-login" on your laptop`);
  const { data } = await request(`${API}/oauth2/token`, {
    method: 'POST', headers: { Authorization: basicAuth(id, secret) },
    form: { grant_type: 'refresh_token', refresh_token: refresh, client_id: id }, label: 'X token refresh',
  });
  // Save the new refresh token before anything else: the old one no longer works.
  ctx.saveSecret(`${prefix}_REFRESH_TOKEN`, data.refresh_token);
  cache.set(prefix, data.access_token);
  return data.access_token;
}

const bearer = async (ctx) => ({ Authorization: `Bearer ${await accessToken(ctx)}` });

// X counts a link as 23 characters and Japanese, Chinese and Korean characters
// as 2 each, out of 280.
export function weightedLength(text) {
  let n = 0;
  const withoutUrls = text.replace(/https?:\/\/\S+/g, () => { n += 23; return ''; });
  for (const ch of withoutUrls) {
    const cp = ch.codePointAt(0);
    n += (cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || cp >= 0x1f000 ? 2 : 1;
  }
  return n;
}

export function check(entry, infos) {
  const errors = [], warnings = [];
  if (!entry.text && !entry.media.length) errors.push('an X post needs text or an image');
  const n = weightedLength(entry.text);
  if (n > 280) errors.push(`text counts as ${n} of X's 280 (links count 23, Japanese characters 2)`);
  if (entry.media.length > 4) errors.push('X takes at most 4 images');
  if (/https?:\/\//.test(entry.text)) warnings.push('a link makes this post cost much more on X; consider the profile link instead');
  for (const i of infos) if (i.bytes > 5 * 1024 * 1024) errors.push(`${i.path}: over X's 5 MB limit`);
  return { errors, warnings };
}

export async function publish(entry, ctx) {
  const headers = await bearer(ctx);
  const mediaIds = [];
  for (const m of entry.media) {
    const { data } = await request(`${API}/media/upload`, {
      method: 'POST', headers, json: { media: ctx.readMedia(m).toString('base64'), media_category: 'tweet_image' }, label: 'X image upload',
    });
    const id = data.data?.id || data.media_id_string;
    if (m.alt) {
      await request(`${API}/media/metadata`, { method: 'POST', headers, json: { id, metadata: { alt_text: { text: m.alt.slice(0, 1000) } } }, label: 'X alt text' }).catch(() => {});
    }
    mediaIds.push(id);
  }
  const body = { text: entry.text };
  if (mediaIds.length) body.media = { media_ids: mediaIds };
  const { data } = await request(`${API}/tweets`, { method: 'POST', headers, json: body, label: 'X post' });
  const id = data.data.id;
  return { id, url: `https://x.com/i/status/${id}` };
}

export async function stats(result, ctx) {
  const { data } = await request(`${API}/tweets/${result.id}?tweet.fields=public_metrics`, { headers: await bearer(ctx), label: 'X post lookup' });
  const m = data.data?.public_metrics || {};
  return { views: m.impression_count, likes: m.like_count, reposts: m.retweet_count, replies: m.reply_count, quotes: m.quote_count };
}

export async function whoami(ctx) {
  const { data } = await request(`${API}/users/me`, { headers: await bearer(ctx), label: 'X account lookup' });
  return `@${data.data.username}`;
}

// Using the refresh token keeps it from going stale; the weekly workflow calls
// this.
export async function keepAlive(ctx) {
  await accessToken(ctx);
}
