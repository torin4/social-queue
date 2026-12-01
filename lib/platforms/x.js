// X, through the v2 API with OAuth 1.0a user keys (the app's API key and
// secret, plus the access token and secret for the account, all from the X
// developer console). X charges per call: roughly $0.015 a post, and much more
// for a post that contains a link, so prefer the link in the profile.
//
// Secrets, for a channel whose "secret" is X_JOE_ACCESS_TOKEN:
//   X_JOE_API_KEY, X_JOE_API_SECRET, X_JOE_ACCESS_TOKEN, X_JOE_ACCESS_SECRET
import { createHmac, randomBytes } from 'node:crypto';
import { request } from '../http.js';

const API = 'https://api.x.com/2';

const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

function keys(ctx) {
  const prefix = ctx.channel.secret.replace(/_ACCESS_TOKEN$/, '');
  const k = {
    consumerKey: ctx.secret(`${prefix}_API_KEY`),
    consumerSecret: ctx.secret(`${prefix}_API_SECRET`),
    token: ctx.secret(`${prefix}_ACCESS_TOKEN`),
    tokenSecret: ctx.secret(`${prefix}_ACCESS_SECRET`),
  };
  const missing = Object.entries(k).filter(([, v]) => !v).map(([n]) => n);
  if (missing.length) throw new Error(`X keys missing: ${missing.join(', ')} (secrets ${prefix}_API_KEY, _API_SECRET, _ACCESS_TOKEN, _ACCESS_SECRET)`);
  return k;
}

// OAuth 1.0a header. JSON bodies are not part of the signature; query
// parameters are.
export function oauthHeader(method, url, k, { nonce = randomBytes(16).toString('hex'), timestamp = Math.floor(Date.now() / 1000), formParams = {} } = {}) {
  const u = new URL(url);
  const oauth = {
    oauth_consumer_key: k.consumerKey,
    oauth_nonce: nonce,
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(timestamp),
    oauth_token: k.token,
    oauth_version: '1.0',
  };
  const params = [...Object.entries(oauth), ...u.searchParams.entries(), ...Object.entries(formParams)].map(([a, b]) => [enc(a), enc(b)]).sort(([a, b], [c, d]) => (a === c ? (b < d ? -1 : 1) : a < c ? -1 : 1));
  const base = [method.toUpperCase(), enc(u.origin + u.pathname), enc(params.map(([a, b]) => `${a}=${b}`).join('&'))].join('&');
  const signature = createHmac('sha1', `${enc(k.consumerSecret)}&${enc(k.tokenSecret)}`).update(base).digest('base64');
  return 'OAuth ' + Object.entries({ ...oauth, oauth_signature: signature }).map(([a, b]) => `${enc(a)}="${enc(b)}"`).join(', ');
}

const call = (method, url, k, opts = {}) => request(url, { method, headers: { Authorization: oauthHeader(method, url, k) }, ...opts });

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
  const k = keys(ctx);
  const mediaIds = [];
  for (const m of entry.media) {
    const { data } = await call('POST', `${API}/media/upload`, k, {
      json: { media: ctx.readMedia(m).toString('base64'), media_category: 'tweet_image' }, label: 'X image upload',
    });
    const id = data.data?.id || data.media_id_string;
    if (m.alt) {
      await call('POST', `${API}/media/metadata`, k, { json: { id, metadata: { alt_text: { text: m.alt.slice(0, 1000) } } }, label: 'X alt text' }).catch(() => {});
    }
    mediaIds.push(id);
  }
  const body = { text: entry.text };
  if (mediaIds.length) body.media = { media_ids: mediaIds };
  const { data } = await call('POST', `${API}/tweets`, k, { json: body, label: 'X post' });
  const id = data.data.id;
  return { id, url: `https://x.com/i/status/${id}` };
}

export async function stats(result, ctx) {
  const { data } = await call('GET', `${API}/tweets/${result.id}?tweet.fields=public_metrics`, keys(ctx), { label: 'X post lookup' });
  const m = data.data?.public_metrics || {};
  return { views: m.impression_count, likes: m.like_count, reposts: m.retweet_count, replies: m.reply_count, quotes: m.quote_count };
}

export async function whoami(ctx) {
  const { data } = await call('GET', `${API}/users/me`, keys(ctx), { label: 'X account lookup' });
  return `@${data.data.username}`;
}
