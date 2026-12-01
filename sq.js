#!/usr/bin/env node
// social-queue command line.
//
//   node sq.js validate [file...]   check post files without posting anything
//   node sq.js list                 what is queued and when it goes out
//   node sq.js publish [--dry-run]  post everything that is due (GitHub Actions runs this)
//   node sq.js stats [--days 14]    views and likes for recent posts
//   node sq.js whoami               check that each channel's key works
//   node sq.js refresh-tokens [--save]  renew Instagram and Threads keys
//   node sq.js ig-accounts          find each Instagram account's igUserId
//   node sq.js x-login              sign in to X once and save its keys
//
// Keys come from environment variables named in channels.json, or from
// SECRETS_JSON (GitHub Actions passes every repository secret that way).
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  ROOT, QUEUE, SENT, MAX_ATTEMPTS, LATE_LIMIT_HOURS,
  loadChannels, listFiles, loadPost, savePost, moveToSent, entryFor, mediaFile, checkPost, channelState,
} from './lib/queue.js';
import { platforms } from './lib/platforms/index.js';
import { imageInfo } from './lib/image.js';

const args = process.argv.slice(2);
const cmd = args[0];
const flag = (name) => args.includes(name);
const opt = (name, dflt) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : dflt; };

let secretsJson = {};
try { secretsJson = JSON.parse(process.env.SECRETS_JSON || '{}'); } catch { /* ignore */ }
const secret = (name) => (process.env[name] || secretsJson[name] || '').trim();

const REPO = process.env.GITHUB_REPOSITORY || 'torin4/social-queue';

// Writes a GitHub secret with the gh CLI (on Actions, GH_TOKEN must allow
// writing this repository's secrets). Retries, because a token that was just
// rotated is lost if it is not saved.
function saveSecret(name, value) {
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      execFileSync('gh', ['secret', 'set', name, '--repo', REPO], { input: value, stdio: ['pipe', 'ignore', 'pipe'] });
      secretsJson[name] = value; process.env[name] = value;
      return;
    } catch (e) { last = e; }
  }
  throw new Error(`could not save the new ${name} to GitHub (${String(last?.stderr || last?.message).trim()}); sign in again with "node sq.js x-login"`);
}

const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim();

// Instagram and Threads fetch images from a public URL. Media is served from
// GitHub at the commit being run, so it must be pushed first.
function mediaBase() {
  if (process.env.MEDIA_BASE_URL) return process.env.MEDIA_BASE_URL.replace(/\/?$/, '/');
  const repo = process.env.GITHUB_REPOSITORY || 'torin4/social-queue';
  const sha = process.env.GITHUB_SHA || git('rev-parse', 'HEAD');
  return `https://raw.githubusercontent.com/${repo}/${sha}/`;
}

function ctxFor(channelId, channels) {
  const channel = channels[channelId];
  let base;
  return {
    channel,
    token: secret(channel.secret),
    secret,
    saveSecret,
    mediaUrl: (m) => (base ??= mediaBase()) + m.path.split('/').map(encodeURIComponent).join('/'),
    readMedia: (m) => readFileSync(mediaFile(m)),
    info: (m) => imageInfo(mediaFile(m)),
  };
}

function targetFiles() {
  const named = args.slice(1).filter((a) => !a.startsWith('--') && a.endsWith('.json'));
  return named.length ? named.map((f) => resolve(f)) : listFiles(QUEUE);
}

function fmtDate(iso) {
  return new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Tokyo', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' JST';
}

function validate() {
  const channels = loadChannels();
  let bad = 0;
  const files = targetFiles();
  for (const f of files) {
    const post = loadPost(f);
    const { errors, warnings } = checkPost(post, channels);
    const mark = errors.length ? 'FAIL' : 'ok';
    console.log(`${mark.padEnd(4)}  ${post.name}`);
    for (const e of errors) console.log(`      error: ${e}`);
    for (const w of warnings) console.log(`      warning: ${w}`);
    if (errors.length) bad++;
  }
  if (!files.length) console.log('No post files in queue/.');
  if (bad) { console.log(`\n${bad} file(s) have errors.`); process.exit(1); }
}

function list() {
  const files = listFiles(QUEUE);
  if (!files.length) return console.log('Nothing queued.');
  for (const f of files) {
    const post = loadPost(f);
    console.log(`${fmtDate(post.raw.publishAt)}  ${post.name}${post.raw.status === 'draft' ? '  (draft)' : ''}`);
    for (const id of Object.keys(post.raw.posts || {})) {
      const st = channelState(post, id);
      const r = post.raw.results?.[id];
      console.log(`    ${id.padEnd(24)} ${st}${r?.url ? '  ' + r.url : ''}${r?.error ? '  ' + r.error : ''}`);
    }
  }
}

async function publish() {
  const dry = flag('--dry-run');
  const channels = loadChannels();
  let failures = 0, posted = 0;
  for (const f of targetFiles()) {
    const post = loadPost(f);
    post.raw.results ??= {};
    const ids = Object.keys(post.raw.posts || {});
    const due = ids.filter((id) => ['due', 'missed'].includes(channelState(post, id)));
    if (!due.length) continue;
    const { errors } = checkPost(post, channels);
    for (const id of due) {
      const ch = channels[id];
      const now = new Date().toISOString();
      if (channelState(post, id) === 'missed') {
        console.log(`${post.name} → ${id}: not sent, more than ${LATE_LIMIT_HOURS} hours late`);
        if (!dry) post.raw.results[id] = { status: 'failed', error: `missed: more than ${LATE_LIMIT_HOURS} hours past publishAt`, at: now };
        failures++;
        continue;
      }
      if (ch?.enabled === false) {
        console.log(`${post.name} → ${id}: skipped, channel is turned off`);
        if (!dry) post.raw.results[id] = { status: 'skipped', reason: 'channel turned off in channels.json', at: now };
        continue;
      }
      const mine = errors.filter((e) => e.startsWith(id + ':'));
      if (mine.length) {
        console.log(`${post.name} → ${id}: not sent, ${mine.join('; ')}`);
        if (!dry) post.raw.results[id] = { status: 'failed', error: mine.join('; '), at: now };
        failures++;
        continue;
      }
      if (dry) { console.log(`${post.name} → ${id}: would post now`); continue; }
      const ctx = ctxFor(id, channels);
      if (!ctx.token) {
        console.log(`${post.name} → ${id}: not sent, secret ${ch.secret} is not set`);
        post.raw.results[id] = { status: 'failed', error: `secret ${ch.secret} is not set`, at: now };
        failures++;
        savePost(post);
        continue;
      }
      try {
        const res = await platforms[ch.platform].publish(entryFor(post, id), ctx);
        post.raw.results[id] = { status: 'posted', ...res, at: new Date().toISOString() };
        console.log(`${post.name} → ${id}: posted ${res.url || res.id}`);
        posted++;
      } catch (e) {
        const attempts = (post.raw.results[id]?.attempts || 0) + 1;
        const gaveUp = attempts >= MAX_ATTEMPTS;
        post.raw.results[id] = { status: gaveUp ? 'failed' : 'retrying', error: e.message, attempts, at: now };
        console.log(`${post.name} → ${id}: ${gaveUp ? 'FAILED, giving up' : 'failed, will retry'}: ${e.message}`);
        failures++;
      }
      // Save after every channel, so a crash never causes a second post.
      savePost(post);
    }
    if (dry) continue;
    savePost(post);
    const done = ids.every((id) => ['posted', 'failed', 'skipped'].includes(channelState(post, id)));
    if (done) { moveToSent(post); console.log(`${post.name}: finished, moved to sent/`); }
  }
  console.log(`\n${posted} posted, ${failures} problem(s).`);
  if (failures) process.exit(1);
}

async function stats() {
  const days = Number(opt('--days', 14));
  const since = Date.now() - days * 86400e3;
  const channels = loadChannels();
  const files = [...listFiles(SENT), ...listFiles(QUEUE)];
  for (const f of files) {
    const post = loadPost(f);
    for (const [id, r] of Object.entries(post.raw.results || {})) {
      if (r.status !== 'posted' || Date.parse(r.at) < since || !channels[id]) continue;
      let line;
      try {
        const s = await platforms[channels[id].platform].stats(r, ctxFor(id, channels));
        line = Object.entries(s).map(([k, v]) => `${k} ${v ?? '-'}`).join(', ') || 'no data';
      } catch (e) { line = `could not fetch: ${e.message}`; }
      console.log(`${fmtDate(r.at)}  ${id.padEnd(22)} ${post.name}\n    ${line}`);
    }
  }
}

async function whoami() {
  const channels = loadChannels();
  for (const [id, ch] of Object.entries(channels)) {
    if (ch.enabled === false) { console.log(`${id.padEnd(24)} off`); continue; }
    const ctx = ctxFor(id, channels);
    if (!ctx.token) { console.log(`${id.padEnd(24)} no key (${ch.secret} not set)`); continue; }
    try { console.log(`${id.padEnd(24)} ok, ${await platforms[ch.platform].whoami(ctx)}`); }
    catch (e) { console.log(`${id.padEnd(24)} FAILED: ${e.message}`); process.exitCode = 1; }
  }
}

// Instagram and Threads keys last 60 days; refreshing resets the clock. With
// --save, the new key is written back to the GitHub secret (needs `gh` and a
// token allowed to edit this repository's secrets).
async function refreshTokens() {
  const channels = loadChannels();
  for (const [id, ch] of Object.entries(channels)) {
    const p = platforms[ch.platform];
    if (ch.enabled === false) continue;
    if (p.keepAlive) {
      if (!secret(ch.secret)) { console.log(`${id}: not signed in`); continue; }
      try { await p.keepAlive(ctxFor(id, channels)); console.log(`${id}: refreshed and saved`); }
      catch (e) { console.log(`${id}: FAILED: ${e.message}`); process.exitCode = 1; }
      continue;
    }
    if (!p.refresh) continue;
    const token = secret(ch.secret);
    if (!token) { console.log(`${id}: no key set`); continue; }
    try {
      const r = await p.refresh(token, ch);
      if (!r) { console.log(`${id}: key does not expire, nothing to do`); continue; }
      const daysLeft = Math.round(r.expiresIn / 86400);
      if (flag('--save')) {
        execFileSync('gh', ['secret', 'set', ch.secret, '--repo', process.env.GITHUB_REPOSITORY || 'torin4/social-queue'], { input: r.token, stdio: ['pipe', 'ignore', 'inherit'] });
        console.log(`${id}: renewed, good for ${daysLeft} days, saved to ${ch.secret}`);
      } else {
        console.log(`${id}: renewed, good for ${daysLeft} days (not saved; pass --save)`);
      }
    } catch (e) { console.log(`${id}: FAILED: ${e.message}`); process.exitCode = 1; }
  }
}

// Prints the igUserId for each Instagram account a key can reach. Uses the
// first Instagram key it finds; set META_BUSINESS_ID to also search the
// business portfolio's accounts.
async function igAccounts() {
  const channels = loadChannels();
  const ch = Object.values(channels).find((c) => c.platform === 'instagram' && secret(c.secret));
  if (!ch) { console.log('No Instagram key is set.'); process.exitCode = 1; return; }
  const list = await platforms.instagram.listAccounts(secret(ch.secret), secret('META_BUSINESS_ID'));
  if (!list.length) console.log('The key reaches no Instagram accounts. Assign them to the system user in Business settings.');
  for (const a of list) console.log(a.error ? `error: ${a.error}` : `${a.username}  igUserId ${a.igUserId}  (${a.via})`);
}

// Signs in to X once, in a browser, and saves the client ID, client secret
// and refresh token as GitHub secrets. Run it on a laptop, in a real terminal.
async function xLogin() {
  const { createServer } = await import('node:http');
  const { createHash, randomBytes } = await import('node:crypto');
  const readline = await import('node:readline');
  const channels = loadChannels();
  const id = opt('--channel', 'x/joe');
  const ch = channels[id];
  if (ch?.platform !== 'x') { console.log(`${id} is not an X channel in channels.json`); process.exit(1); }
  const prefix = platforms.x.prefixOf(ch);
  const ask = (q, hidden) => new Promise((res) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = (s) => { if (s.startsWith(q)) process.stdout.write(q); };
    rl.question(q, (a) => { rl.close(); if (hidden) process.stdout.write('\n'); res(a.trim()); });
  });
  const clientId = await ask('OAuth 2.0 Client ID: ');
  const clientSecret = await ask('OAuth 2.0 Client Secret (hidden): ', true);
  const redirect = 'http://127.0.0.1:8723/callback';
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(16).toString('hex');
  const url = 'https://x.com/i/oauth2/authorize?' + new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: redirect, scope: platforms.x.SCOPES,
    state, code_challenge: challenge, code_challenge_method: 'S256',
  });
  const code = await new Promise((res, rej) => {
    const srv = createServer((req, resp) => {
      const u = new URL(req.url, redirect);
      if (u.pathname !== '/callback') { resp.writeHead(404).end(); return; }
      const ok = u.searchParams.get('state') === state && u.searchParams.get('code');
      resp.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(ok ? 'Signed in. You can close this tab.' : 'Sign-in failed. Check the terminal.');
      srv.close();
      ok ? res(u.searchParams.get('code')) : rej(new Error(u.searchParams.get('error_description') || u.searchParams.get('error') || 'state did not match'));
    }).listen(8723, '127.0.0.1', () => {
      console.log('\nOpening X in your browser. Sign in as the account to post from and click Authorize.');
      console.log('If no browser opens, visit:\n' + url + '\n');
      try { execFileSync('open', [url]); } catch { /* not macOS */ }
    });
  });
  const { request } = await import('./lib/http.js');
  const { data } = await request('https://api.x.com/2/oauth2/token', {
    method: 'POST', headers: { Authorization: platforms.x.basicAuth(clientId, clientSecret) },
    form: { grant_type: 'authorization_code', code, redirect_uri: redirect, code_verifier: verifier, client_id: clientId }, label: 'X sign-in',
  });
  if (!data.refresh_token) throw new Error('X returned no refresh token; check that offline.access is allowed for the app');
  saveSecret(`${prefix}_CLIENT_ID`, clientId);
  saveSecret(`${prefix}_CLIENT_SECRET`, clientSecret);
  saveSecret(`${prefix}_REFRESH_TOKEN`, data.refresh_token);
  const { data: me } = await request('https://api.x.com/2/users/me', { headers: { Authorization: `Bearer ${data.access_token}` }, label: 'X account lookup' });
  console.log(`Signed in as @${me.data.username}. Saved ${prefix}_CLIENT_ID, _CLIENT_SECRET and _REFRESH_TOKEN to GitHub.`);
}

const commands = { 'x-login': xLogin, 'ig-accounts': igAccounts, validate, list, publish, stats, whoami, 'refresh-tokens': refreshTokens };
if (!commands[cmd]) {
  console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(1, 14).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(cmd ? 1 : 0);
}
await commands[cmd]();
