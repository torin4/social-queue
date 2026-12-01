// Threads, through the Threads API (graph.threads.net). Like Instagram, it
// fetches images from public URLs.
import { request, poll } from '../http.js';

const HOST = 'https://graph.threads.net/v1.0';

const auth = (token) => ({ Authorization: `Bearer ${token}` });

export function check(entry, infos) {
  const errors = [], warnings = [];
  if (!entry.text && !entry.media.length) errors.push('a Threads post needs text or an image');
  if ([...entry.text].length > 500) errors.push(`text is ${[...entry.text].length} characters; the limit is 500`);
  if (entry.media.length > 20) errors.push('Threads takes at most 20 images');
  for (const i of infos) if (i.bytes > 8 * 1024 * 1024) errors.push(`${i.path}: over Threads' 8 MB limit`);
  return { errors, warnings };
}

async function userId(token) {
  const { data } = await request(`${HOST}/me?fields=id,username`, { headers: auth(token), label: 'Threads account lookup' });
  return data;
}

async function container(uid, token, fields) {
  const { data } = await request(`${HOST}/${uid}/threads`, { method: 'POST', headers: auth(token), form: fields, label: 'Threads media upload' });
  await poll(async () => {
    const { data: s } = await request(`${HOST}/${data.id}?fields=status,error_message`, { headers: auth(token), label: 'Threads media status' });
    if (s.status === 'ERROR' || s.status === 'EXPIRED') throw new Error(`Threads could not process the post: ${s.error_message || s.status}`);
    return s.status === 'FINISHED';
  }, { what: 'Threads media' });
  return data.id;
}

export async function publish(entry, ctx) {
  const { token } = ctx;
  const { id: uid } = await userId(token);
  let creationId;
  if (entry.media.length > 1) {
    const children = [];
    for (const m of entry.media) children.push(await container(uid, token, { media_type: 'IMAGE', image_url: ctx.mediaUrl(m), is_carousel_item: true, alt_text: m.alt }));
    creationId = await container(uid, token, { media_type: 'CAROUSEL', children: children.join(','), text: entry.text });
  } else if (entry.media.length === 1) {
    creationId = await container(uid, token, { media_type: 'IMAGE', image_url: ctx.mediaUrl(entry.media[0]), text: entry.text, alt_text: entry.media[0].alt });
  } else {
    creationId = await container(uid, token, { media_type: 'TEXT', text: entry.text });
  }
  const { data } = await request(`${HOST}/${uid}/threads_publish`, { method: 'POST', headers: auth(token), form: { creation_id: creationId }, label: 'Threads publish' });
  let url = null;
  try {
    const { data: m } = await request(`${HOST}/${data.id}?fields=permalink`, { headers: auth(token), label: 'Threads permalink' });
    url = m.permalink;
  } catch { /* the post is up even if the link lookup fails */ }
  return { id: data.id, url };
}

export async function stats(result, ctx) {
  const { data } = await request(`${HOST}/${result.id}/insights?metric=views,likes,replies,reposts,quotes,shares`, { headers: auth(ctx.token), label: 'Threads insights' });
  return Object.fromEntries((data.data || []).map((m) => [m.name, m.values?.[0]?.value ?? m.total_value?.value]));
}

export async function whoami(ctx) {
  const d = await userId(ctx.token);
  return `@${d.username}`;
}

export async function refresh(token) {
  const { data } = await request(`https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token&access_token=${encodeURIComponent(token)}`, { label: 'Threads token refresh' });
  return { token: data.access_token, expiresIn: data.expires_in };
}
