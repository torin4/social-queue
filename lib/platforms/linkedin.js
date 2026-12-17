// LinkedIn, through the Posts API. A personal profile needs the "Share on
// LinkedIn" and "Sign In with LinkedIn using OpenID Connect" products on the
// LinkedIn app. A company page needs Community Management API approval and an
// "author": "urn:li:organization:<id>" in channels.json.
// LinkedIn access tokens last 60 days and most apps get no refresh token, so
// the token has to be renewed by hand every two months (see README).
import { request } from '../http.js';

const API = 'https://api.linkedin.com/rest';
// LinkedIn retires each version after about a year; 202611 stops on 2027-11-16.
const VERSION = process.env.LINKEDIN_VERSION || '202611';

const headers = (token) => ({ Authorization: `Bearer ${token}`, 'LinkedIn-Version': VERSION, 'X-Restli-Protocol-Version': '2.0.0' });

export function check(entry, infos) {
  const errors = [], warnings = [];
  if (!entry.text && !entry.media.length) errors.push('a LinkedIn post needs text or an image');
  if (entry.text.length > 3000) errors.push(`text is ${entry.text.length} characters; the limit is 3,000`);
  if (entry.media.length > 20) errors.push('LinkedIn takes at most 20 images');
  for (const i of infos) if (!i.alt) warnings.push(`${i.path}: no alt text`);
  return { errors, warnings };
}

// LinkedIn's "little text" format treats these characters as markup; unescaped,
// they make the API reject the post or cut the text short.
export function escapeText(s) {
  return s.replace(/[\\|{}@\[\]()<>#*_~]/g, (c) => '\\' + c);
}

async function author(ctx) {
  if (ctx.channel.author) return ctx.channel.author;
  const { data } = await request('https://api.linkedin.com/v2/userinfo', { headers: { Authorization: `Bearer ${ctx.token}` }, label: 'LinkedIn profile lookup' });
  return `urn:li:person:${data.sub}`;
}

async function uploadImage(owner, m, ctx) {
  const { data } = await request(`${API}/images?action=initializeUpload`, {
    method: 'POST', headers: headers(ctx.token), json: { initializeUploadRequest: { owner } }, label: 'LinkedIn image upload start',
  });
  const { uploadUrl, image } = data.value;
  await request(uploadUrl, { method: 'PUT', headers: { Authorization: `Bearer ${ctx.token}`, 'Content-Type': ctx.info(m).mime }, body: ctx.readMedia(m), label: 'LinkedIn image upload' });
  return { id: image, altText: m.alt || undefined };
}

export async function publish(entry, ctx) {
  const owner = await author(ctx);
  const body = {
    author: owner,
    commentary: escapeText(entry.text),
    visibility: 'PUBLIC',
    distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: 'PUBLISHED',
    isReshareDisabledByAuthor: false,
  };
  if (entry.media.length) {
    const imgs = [];
    for (const m of entry.media) imgs.push(await uploadImage(owner, m, ctx));
    body.content = imgs.length === 1 ? { media: imgs[0] } : { multiImage: { images: imgs } };
  }
  const { headers: h } = await request(`${API}/posts`, { method: 'POST', headers: headers(ctx.token), json: body, label: 'LinkedIn post' });
  const urn = h.get('x-restli-id');
  return { id: urn, url: urn ? `https://www.linkedin.com/feed/update/${urn}/` : null };
}

export async function stats() {
  return { note: 'LinkedIn does not give post stats for personal profiles through its API' };
}

export async function whoami(ctx) {
  const { data } = await request('https://api.linkedin.com/v2/userinfo', { headers: { Authorization: `Bearer ${ctx.token}` }, label: 'LinkedIn profile lookup' });
  return data.name || data.sub;
}
