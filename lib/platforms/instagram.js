// Instagram. Two kinds of key work:
//  - a system user token from a Meta business portfolio ("Unified login"). It
//    never expires and goes to graph.facebook.com; the channel needs its
//    "igUserId" in channels.json (find it with: sq.js ig-accounts).
//  - an Instagram Login token (graph.instagram.com), which lasts 60 days and is
//    renewed by the Refresh tokens workflow.
// The account must be a business or creator account. Instagram fetches each
// image from a public URL, so media must be pushed to GitHub before posting.
import { request, poll } from '../http.js';

const IG_HOST = 'https://graph.instagram.com';
const FB_HOST = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v27.0'}`;
const usesSystemToken = (ch) => Boolean(ch?.igUserId && ch.igUserId !== 'FILL-IN');
const hostFor = (ctx) => (usesSystemToken(ctx.channel) ? FB_HOST : IG_HOST);

const auth = (token) => ({ Authorization: `Bearer ${token}` });

function kind(entry) {
  if (entry.type) return entry.type;
  return entry.media.length > 1 ? 'carousel' : 'feed';
}

export function check(entry, infos) {
  const errors = [], warnings = [];
  const type = kind(entry);
  if (!['feed', 'carousel', 'story'].includes(type)) errors.push(`type must be feed, carousel or story, not ${type}`);
  if (!entry.media.length) errors.push('Instagram needs an image');
  if (type === 'feed' && entry.media.length !== 1) errors.push('a feed post takes one image; use type "carousel" for 2 to 10');
  if (type === 'story' && entry.media.length !== 1) errors.push('a story takes one image');
  if (type === 'carousel' && (entry.media.length < 2 || entry.media.length > 10)) errors.push('a carousel takes 2 to 10 images');
  if (entry.text.length > 2200) errors.push(`caption is ${entry.text.length} characters; the limit is 2,200`);
  if ((entry.text.match(/#[^\s#]+/g) || []).length > 30) errors.push('Instagram allows at most 30 hashtags');
  if (type === 'story' && entry.text) warnings.push('stories have no caption; the text will not be shown');
  for (const i of infos) {
    if (i.type !== 'jpeg') errors.push(`${i.path}: Instagram only takes JPEG images`);
    if (i.bytes > 8 * 1024 * 1024) errors.push(`${i.path}: over Instagram's 8 MB limit`);
    const ratio = i.width / i.height;
    if (type !== 'story' && (ratio < 0.8 - 0.005 || ratio > 1.91 + 0.005)) errors.push(`${i.path}: ${i.width}x${i.height} is outside Instagram's 4:5 to 1.91:1 range for feed posts`);
    if (type === 'story' && Math.abs(ratio - 9 / 16) > 0.02) warnings.push(`${i.path}: stories look best at 9:16 (1080x1920)`);
  }
  return { errors, warnings };
}

async function me(ctx) {
  if (usesSystemToken(ctx.channel)) {
    const { data } = await request(`${FB_HOST}/${ctx.channel.igUserId}?fields=id,username`, { headers: auth(ctx.token), label: 'Instagram account lookup' });
    return { user_id: data.id, username: data.username };
  }
  const { data } = await request(`${IG_HOST}/me?fields=user_id,username`, { headers: auth(ctx.token), label: 'Instagram account lookup' });
  return data;
}

async function container(HOST, userId, token, fields) {
  const { data } = await request(`${HOST}/${userId}/media`, { method: 'POST', headers: auth(token), form: fields, label: 'Instagram media upload' });
  await poll(async () => {
    const { data: s } = await request(`${HOST}/${data.id}?fields=status_code,status`, { headers: auth(token), label: 'Instagram media status' });
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new Error(`Instagram could not process the media: ${s.status || s.status_code}`);
    return s.status_code === 'FINISHED';
  }, { what: 'Instagram media' });
  return data.id;
}

export async function publish(entry, ctx) {
  const { token } = ctx;
  const HOST = hostFor(ctx);
  const { user_id: userId, username } = await me(ctx);
  const type = kind(entry);
  let creationId;
  if (type === 'carousel') {
    const children = [];
    for (const m of entry.media) children.push(await container(HOST, userId, token, { image_url: ctx.mediaUrl(m), is_carousel_item: true }));
    creationId = await container(HOST, userId, token, { media_type: 'CAROUSEL', children: children.join(','), caption: entry.text });
  } else if (type === 'story') {
    creationId = await container(HOST, userId, token, { media_type: 'STORIES', image_url: ctx.mediaUrl(entry.media[0]) });
  } else {
    creationId = await container(HOST, userId, token, { image_url: ctx.mediaUrl(entry.media[0]), caption: entry.text });
  }
  const { data } = await request(`${HOST}/${userId}/media_publish`, { method: 'POST', headers: auth(token), form: { creation_id: creationId }, label: 'Instagram publish' });
  let url = `https://www.instagram.com/${username}/`;
  try {
    const { data: m } = await request(`${HOST}/${data.id}?fields=permalink`, { headers: auth(token), label: 'Instagram permalink' });
    if (m.permalink) url = m.permalink;
  } catch { /* stories often have no permalink */ }
  return { id: data.id, url, type };
}

export async function stats(result, ctx) {
  const metrics = result.type === 'story' ? 'views,reach,replies,shares' : 'views,reach,likes,comments,saved,shares';
  const { data } = await request(`${hostFor(ctx)}/${result.id}/insights?metric=${metrics}`, { headers: auth(ctx.token), label: 'Instagram insights' });
  return Object.fromEntries((data.data || []).map((m) => [m.name, m.values?.[0]?.value ?? m.total_value?.value]));
}

export async function whoami(ctx) {
  const d = await me(ctx);
  return `@${d.username}`;
}

export async function refresh(token, channel) {
  if (channel?.igUserId) return null; // system user tokens do not expire
  const { data } = await request(`${IG_HOST}/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(token)}`, { label: 'Instagram token refresh' });
  return { token: data.access_token, expiresIn: data.expires_in };
}

// Lists the Instagram accounts a system user token can reach, with the
// igUserId each one needs in channels.json.
export async function listAccounts(token, businessId) {
  const out = [];
  const { data: pages } = await request(`${FB_HOST}/me/accounts?fields=name,instagram_business_account{id,username}`, { headers: auth(token), label: 'Facebook Pages lookup' }).catch(() => ({ data: { data: [] } }));
  for (const p of pages.data || []) if (p.instagram_business_account) out.push({ igUserId: p.instagram_business_account.id, username: p.instagram_business_account.username, via: `Page ${p.name}` });
  if (businessId) {
    for (const edge of ['owned_instagram_accounts', 'instagram_accounts']) {
      try {
        const { data } = await request(`${FB_HOST}/${businessId}/${edge}?fields=id,username`, { headers: auth(token), label: `Business ${edge}` });
        for (const a of data.data || []) if (!out.some((o) => o.igUserId === a.id)) out.push({ igUserId: a.id, username: a.username, via: edge });
      } catch (e) { out.push({ error: e.message }); }
    }
  }
  return out;
}
