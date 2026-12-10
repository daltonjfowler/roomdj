// Spotify sign-in (protocol.js SPOTIFY SIGN-IN): src/auth.js with a fake Spotify and a fake KV.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { RENEW_AFTER_MS, handleAuth, teacherSession } from '../src/auth.js';
import { handleProfiles, requestProfile, signedIn } from '../src/profiles.js';
import { OWN_APPS_END, appOf, cleanClientId, ownAppsClosed, startName } from '../shared/accounts.js';
import { OWN_PROFILE_PREFIX, SESSION_PATTERN, SESSION_TTL_S } from '../shared/protocol.js';

const SHARED = 'cb5810b6e2e64ca38407949a4615f160';
const OWN = '0123456789abcdef0123456789abcdef';
const ORIGIN = 'https://roomdj.com';

function fakeKv() {
  const map = new Map();
  return {
    map,
    async get(k, type) {
      const v = map.get(k);
      return v === undefined ? null : type === 'json' ? JSON.parse(v) : v;
    },
    puts: [],
    async put(k, v, opts) { this.puts.push({ k, ttl: opts?.expirationTtl }); map.set(k, v); },
    async delete(k) { map.delete(k); },
  };
}

// The fake Spotify: every code is good; `who` decides which Spotify user it is.
let who = { id: 'dalton', display_name: 'Mr Fowler' };
let tokenCalls = 0;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u === 'https://accounts.spotify.com/api/token') {
    tokenCalls++;
    const body = new URLSearchParams(init.body);
    assert.equal(body.get('grant_type'), 'authorization_code');
    assert.ok(body.get('code_verifier'));
    return Response.json({ access_token: `ACCESS-${who.id}`, refresh_token: `REFRESH-${who.id}`, expires_in: 3600 });
  }
  if (u === 'https://api.spotify.com/v1/me') {
    if (who.forbidden) return new Response('{}', { status: 403 });
    return Response.json(who);
  }
  throw new Error(`unexpected fetch ${u}`);
};

// OWN_APPS_END 'never': these tests are about own apps working (they would fail from 2026-12-19).
const env = () => ({ CLASS_KV: fakeKv(), SPOTIFY_CLIENT_ID: SHARED, OWN_APPS_END: 'never' });
const verifier = 'v'.repeat(64);

async function call(e, path, { body, session, method = 'POST' } = {}) {
  const headers = { 'content-type': 'application/json', ...(session ? { authorization: `Bearer ${session}` } : {}) };
  const req = new Request(`${ORIGIN}${path}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
  const r = await handleAuth(req, e, new URL(req.url));
  return { status: r.status, data: await r.json() };
}
const signIn = (e, clientId, extra = {}) => call(e, '/api/auth/spotify', { body: { code: 'CODE', verifier, clientId, redirectUri: `${ORIGIN}/host/`, ...extra } });

test('accounts: client ids, which app, start names', () => {
  assert.equal(cleanClientId(` ${SHARED.toUpperCase()} `), SHARED);
  assert.equal(cleanClientId('not-an-id'), null);
  assert.equal(appOf(SHARED, SHARED), 'shared');
  assert.equal(appOf(OWN, SHARED), 'own');
  assert.equal(appOf(OWN, ''), 'own', 'no shared app on the server: everyone is own');
  assert.equal(startName('Ms Rivera'), 'Ms Rivera');
  assert.equal(startName(null), 'Teacher');
  assert.equal(startName('a'.repeat(60)), 'Teacher', 'too long for students to see');
});

test('own app: a private teacher, the same one next time; tokens back to the page, never stored', async () => {
  const e = env();
  who = { id: 'stranger', display_name: 'Ms Rivera' };
  const a = await signIn(e, OWN);
  assert.equal(a.status, 200);
  assert.ok(SESSION_PATTERN.test(a.data.session));
  assert.equal(a.data.account.app, 'own');
  assert.equal(a.data.account.clientId, OWN);
  assert.ok(a.data.account.profile.id.startsWith(OWN_PROFILE_PREFIX));
  assert.equal(a.data.account.profile.name, 'Ms Rivera');
  assert.equal(a.data.tokens.access, 'ACCESS-stranger');
  const b = await signIn(e, OWN);
  assert.equal(b.data.account.profile.id, a.data.account.profile.id, 'same Spotify user, same teacher');
  for (const [k, v] of e.CLASS_KV.map) {
    assert.ok(!v.includes('ACCESS-') && !v.includes('REFRESH-'), `no Spotify token in KV ${k}`);
    assert.ok(!k.includes('stranger') && !v.includes('stranger'), 'the Spotify user id is kept only as a hash');
    assert.ok(!k.includes(a.data.session), 'the session is kept only as a hash');
  }
  assert.equal(e.CLASS_KV.map.has('profiles'), false, 'an own-app teacher is never put on the list');
});

test('own app: sees and renames only themselves; the list stays hidden', async () => {
  const e = env();
  who = { id: 'stranger2', display_name: 'Mx Lee' };
  const { data } = await signIn(e, OWN);
  const me = data.account.profile;
  const req = (method, path, body) => new Request(`${ORIGIN}${path}`, { method, headers: { authorization: `Bearer ${data.session}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const run = async (r) => {
    const s = await teacherSession(r, e);
    signedIn.set(r, s);
    const res = await handleProfiles(r, e, new URL(r.url));
    return { status: res.status, data: await res.json() };
  };
  const list = await run(req('GET', '/api/teacher/profiles'));
  assert.deepEqual(list.data.profiles.map((p) => p.id), [me.id]);
  assert.equal((await run(req('PATCH', '/api/teacher/profiles/teacher-1', { archived: true }))).status, 403);
  const renamed = await run(req('PATCH', `/api/teacher/profiles/${me.id}`, { name: 'Mx Lee Room 12' }));
  assert.equal(renamed.data.profile.name, 'Mx Lee Room 12');
  const r = req('GET', '/api/teacher/settings');
  signedIn.set(r, await teacherSession(r, e));
  assert.equal((await requestProfile(r, e, 'teacher-1')).name, 'Mx Lee Room 12', 'a body profile is ignored: the session decides');
});

const link = async (e, email, id) => e.CLASS_KV.put(`link:v1:${createHash('sha256').update(`email:${email}`).digest('hex')}`, id);

test('shared app: the Spotify email decides the teacher; nobody can sign in as someone else', async () => {
  const e = env();
  await call(e, '/api/auth/me', { method: 'GET' }); // nothing
  who = { id: 'x0', display_name: 'Seed', email: 'seed@example.com' };
  await signIn(e, SHARED); // writes the seed list (Teacher 1, Teacher 2) + a new "Seed"
  await link(e, 'dalton@example.com', 'teacher-1');
  await link(e, 'peter@example.com', 'teacher-2');

  who = { id: 'dalton', display_name: 'Peter', email: 'Dalton@Example.com ' };
  const d = await signIn(e, SHARED);
  assert.equal(d.status, 200);
  assert.equal(d.data.account.profile.id, 'teacher-1', 'linked by email (case and spaces do not matter), not by display name');
  assert.equal(d.data.account.app, 'shared');
  assert.equal((await signIn(e, SHARED)).data.account.profile.id, 'teacher-1', 'next time: the same');

  who = { id: 'impostor', display_name: 'Teacher 2', email: 'someone@example.com' };
  const i = await signIn(e, SHARED);
  assert.notEqual(i.data.account.profile.id, 'teacher-2', 'a name match is not enough');
  assert.equal(i.data.account.profile.name, 'Teacher 2 2', 'a new teacher with the Spotify name, numbered when taken');

  who = { id: 'peter', display_name: 'Peter', email: 'peter@example.com' };
  assert.equal((await signIn(e, SHARED)).data.account.profile.id, 'teacher-2');
  who = { id: 'peter-second-account', display_name: 'Peter', email: 'peter@example.com' };
  assert.equal((await signIn(e, SHARED)).status, 409, 'a linked teacher is taken once');
  for (const [k, v] of e.CLASS_KV.map) assert.ok(!k.includes('example.com') && !v.includes('example.com'), `no email stored (${k})`);
  assert.equal((await call(e, '/api/auth/claim', { body: { claim: 'x'.repeat(43), profile: 'teacher-1' } })).status, 404, 'no picking route');
});

test('hidden teachers are signed out and cannot sign in; logout ends a session', async () => {
  const e = env();
  who = { id: 'seed', display_name: 'Seed', email: 'seed@example.com' };
  await signIn(e, SHARED);
  await link(e, 'evan@example.com', 'teacher-2');
  who = { id: 'evan', display_name: 'Evan', email: 'evan@example.com' };
  const s = await signIn(e, SHARED);
  assert.equal((await call(e, '/api/auth/me', { method: 'GET', session: s.data.session })).status, 200);
  const list = JSON.parse(e.CLASS_KV.map.get('profiles')).map((p) => (p.id === 'teacher-2' ? { ...p, archived: true } : p));
  await e.CLASS_KV.put('profiles', JSON.stringify(list));
  const me = await call(e, '/api/auth/me', { method: 'GET', session: s.data.session });
  assert.equal(me.status, 401);
  assert.equal(me.data.error, 'hidden');
  assert.equal((await signIn(e, SHARED)).status, 403);

  who = { id: 'stranger3', display_name: 'Ms Kay' };
  const o = await signIn(e, OWN);
  await call(e, '/api/auth/logout', { session: o.data.session });
  assert.equal((await call(e, '/api/auth/me', { method: 'GET', session: o.data.session })).status, 401);
});

test('refused: wrong redirect, bad client id, bad verifier, a Spotify user not on the app', async () => {
  const e = env();
  who = { id: 'x', display_name: 'X' };
  const calls = tokenCalls;
  assert.equal((await signIn(e, OWN, { redirectUri: 'https://evil.example/host/' })).status, 400);
  assert.equal((await signIn(e, 'nope')).status, 400);
  assert.equal((await signIn(e, OWN, { verifier: 'short' })).status, 400);
  assert.equal(tokenCalls, calls, 'Spotify is not even asked');
  who = { id: 'y', forbidden: true };
  const r = await signIn(e, OWN);
  assert.equal(r.status, 400);
  assert.match(r.data.message, /User Management/);
  assert.equal((await call(e, '/api/auth/me', { method: 'GET', session: 'garbage' })).status, 401);
});

// ---- Free teachers' caps, per Spotify account (protocol.js FREE TEACHERS) ----
import { FREE_CAPS, capsFor, freeUsage, spendFree } from '../src/free.js';
import { aiThemeCheck } from '../shared/filter.js';
import { FREE_SIGNUPS_PER_DAY, freeUseKey } from '../shared/protocol.js';

test('free caps: counted per teacher per day; RoomDJ\'s own app is never counted', async () => {
  const e = env();
  const free = { id: 'u-abc' }, other = { id: 'u-def' }, listed = { id: 'teacher-1', legacy: true };
  const day = Date.UTC(2026, 9, 14, 12);
  for (let i = 0; i < FREE_CAPS.rooms; i++) assert.equal(await spendFree(e, free, 'rooms', day), true);
  assert.equal(await spendFree(e, free, 'rooms', day), false, 'the cap');
  assert.equal(await spendFree(e, other, 'rooms', day), true, 'another Spotify account has its own');
  assert.equal(await spendFree(e, free, 'rooms', day + 24 * 3600_000), true, 'a new day');
  assert.equal(await spendFree(e, free, 'ai', day), true, 'ai counts apart from rooms');
  assert.equal(JSON.parse(e.CLASS_KV.map.get(freeUseKey('u-abc', day))).rooms, FREE_CAPS.rooms);
  // One teacher's own caps (KV caps:v1:<profile>): only that kind, only that teacher; nonsense ignored.
  e.CLASS_KV.map.set('caps:v1:u-abc', JSON.stringify({ rooms: FREE_CAPS.rooms + 2, ai: 'lots', art: 5000 }));
  assert.equal(await spendFree(e, free, 'rooms', day), true, 'a raised cap lets more through');
  assert.equal(await spendFree(e, free, 'rooms', day), true);
  assert.equal(await spendFree(e, free, 'rooms', day), false, 'up to the raised cap');
  assert.deepEqual(await capsFor(e, 'u-abc'), { ...FREE_CAPS, rooms: FREE_CAPS.rooms + 2 }, 'a word or a number over FREE_CAP_MAX is ignored');
  assert.deepEqual(await capsFor(e, 'u-other'), FREE_CAPS);
  const usage = await freeUsage(e, free, day);
  assert.deepEqual([usage.caps.rooms, usage.left.rooms], [FREE_CAPS.rooms + 2, 0]);
  for (let i = 0; i < 500; i++) assert.equal(await spendFree(e, listed, 'ai', day), true);
  assert.equal([...e.CLASS_KV.map.keys()].some((k) => k.includes('teacher-1')), false, 'nothing stored for a list teacher');
});

test('free caps: AI used up → the song waits for the teacher, the AI is not asked', async () => {
  let asked = 0;
  const e = { ...env(), AI: { run: async () => { asked++; return { response: '{"verdict":"OK"}' }; } } };
  const song = { id: 'it:123', title: 'New Song', artist: 'Someone', album: 'A', explicit: 'notExplicit' };
  const r = await aiThemeCheck(song, e, { budget: async () => false });
  assert.equal(asked, 0);
  assert.equal(r.verdict, 'unknown');
  assert.equal(r.source, 'limit');
  assert.equal(r.failed, false, 'not an AI failure (no warning on the host)');
});

test('free sign-ups: at most FREE_SIGNUPS_PER_DAY new own-app teachers a day', async () => {
  const e = env();
  await e.CLASS_KV.put(`signups:v1:${new Date().toISOString().slice(0, 10)}`, String(FREE_SIGNUPS_PER_DAY));
  who = { id: 'late', display_name: 'Late' };
  const r = await signIn(e, OWN);
  assert.equal(r.status, 503);
  assert.equal(r.data.error, 'full');
  who = { id: 'dalton', display_name: 'Mr Fowler' };
  assert.equal((await signIn(e, SHARED)).status, 200, 'RoomDJ\'s own app is not capped');
});

test('signed in: no Add teacher (teachers are added on the Spotify app)', async () => {
  const e = env();
  who = { id: 'one', display_name: 'One', email: 'one@example.com' };
  const r = await signIn(e, SHARED);
  const req = new Request(`${ORIGIN}/api/teacher/profiles`, { method: 'POST', headers: { authorization: `Bearer ${r.data.session}` }, body: JSON.stringify({ name: 'Someone' }) });
  signedIn.set(req, await teacherSession(req, e));
  assert.equal((await handleProfiles(req, e, new URL(req.url))).status, 403);
});

test('Sign out my other devices: older sign-ins of this teacher stop, this computer gets a new one, others untouched', async () => {
  const { signOutOthers } = await import('../src/auth.js');
  const { sessOutKey } = await import('../shared/protocol.js');
  const e = env();
  who = { id: 'stranger', display_name: 'Ms Rivera' };
  const a = await signIn(e, OWN); // this computer
  const b = await signIn(e, OWN); // a computer left signed in
  who = { id: 'someone-else', display_name: 'Mr Lee' };
  const other = await signIn(e, OWN); // another teacher
  const me = (s) => call(e, '/api/auth/me', { method: 'GET', session: s });
  assert.equal((await me(b.data.session)).status, 200);
  // a session written before sessions had `at` (live data from before 2026-11-16)
  const oldHash = createHash('sha256').update('o'.repeat(43)).digest('hex');
  e.CLASS_KV.map.set(`sess:v1:${oldHash}`, JSON.stringify({ acct: 'x', profileId: a.data.account.profile.id, clientId: OWN, app: 'own' }));
  assert.equal((await me('o'.repeat(43))).status, 200);

  const t = await teacherSession(new Request(`${ORIGIN}/x`, { headers: { authorization: `Bearer ${a.data.session}` } }), e);
  const fresh = await signOutOthers(e, t);
  assert.ok(SESSION_PATTERN.test(fresh.session));
  assert.notEqual(fresh.session, a.data.session, 'a NEW session: an edge-cached old one must not count');
  assert.equal(fresh.account.profile.id, a.data.account.profile.id);
  assert.ok(Number(e.CLASS_KV.map.get(sessOutKey(a.data.account.profile.id))) > 0);
  assert.equal((await me(fresh.session)).status, 200, 'this computer stays signed in');
  assert.equal((await me(b.data.session)).status, 401, 'the computer left signed in is out');
  assert.equal((await me(a.data.session)).status, 401, 'the old session of this computer is gone');
  assert.equal((await me('o'.repeat(43))).status, 401, 'a session with no time is out too');
  assert.equal((await me(other.data.session)).status, 200, 'another teacher is not touched');
});

test('a sign-in in use stays: renewed once a day with a fresh 30 days, `at` kept', async () => {
  const e = env();
  who = { id: 'renew', display_name: 'Mx Day' };
  const { data } = await signIn(e, OWN);
  const key = `sess:v1:${createHash('sha256').update(data.session).digest('hex')}`;
  const at = JSON.parse(e.CLASS_KV.map.get(key)).at;
  const ask = () => teacherSession(new Request(`${ORIGIN}/x`, { headers: { authorization: `Bearer ${data.session}` } }), e);
  const writes = () => e.CLASS_KV.puts.filter((p) => p.k === key);

  const before = writes().length;
  assert.ok((await ask()).profile, 'signed in');
  assert.equal(writes().length, before + 1, 'first call: renewed');
  assert.equal(writes().at(-1).ttl, SESSION_TTL_S, 'a fresh 30 days');
  const s1 = JSON.parse(e.CLASS_KV.map.get(key));
  assert.equal(s1.at, at, '`at` never changes (Sign out my other devices)');
  assert.equal(typeof s1.seen, 'number');

  await ask();
  await ask();
  assert.equal(writes().length, before + 1, 'same day: no more writes');

  e.CLASS_KV.map.set(key, JSON.stringify({ ...s1, seen: Date.now() - RENEW_AFTER_MS - 1000 }));
  await ask();
  assert.equal(writes().length, before + 2, 'a day later: renewed again');
  assert.ok(JSON.parse(e.CLASS_KV.map.get(key)).seen > Date.now() - 5000);

  // KV refuses the write (one write a second per key): the call still works
  e.CLASS_KV.map.set(key, JSON.stringify({ ...s1, seen: 0 }));
  const put = e.CLASS_KV.put;
  e.CLASS_KV.put = async () => { throw new Error('KV PUT failed: 429'); };
  assert.ok((await ask()).profile, 'a failed renewal never signs a teacher out');
  e.CLASS_KV.put = put;
});

test('own apps end: Friday night, 2026-12-19 00:00 Eastern by default; OWN_APPS_END moves it or says never', () => {
  const end = Date.parse('2026-12-19T05:00:00Z');
  assert.equal(Date.parse(OWN_APPS_END), end);
  assert.equal(ownAppsClosed({}, Date.parse('2026-12-18T23:59:00-05:00')), false, 'all of Friday still works');
  assert.equal(ownAppsClosed({}, end), true, 'Saturday 00:00 Eastern: off');
  assert.equal(ownAppsClosed({ OWN_APPS_END: 'never' }, end + 1e12), false);
  assert.equal(ownAppsClosed({ OWN_APPS_END: '2027-01-01T00:00:00-05:00' }, end), false, 'moved later');
  assert.equal(ownAppsClosed({ OWN_APPS_END: '2020-01-01' }, end - 1e10), true, 'moved earlier');
  assert.equal(ownAppsClosed({ OWN_APPS_END: 'garbage' }, end), true, 'a bad value keeps the default');
});

test('own apps end: no own-app sign-in or sign-up, own sessions stop, nothing deleted; the shared app still works', async () => {
  const e = env();
  who = { id: 'stranger', display_name: 'Ms Rivera' };
  const own = await signIn(e, OWN);
  assert.equal(own.status, 200);
  who = { id: 'invited', display_name: 'Mr Shared', email: 'shared@example.com' };
  const shared = await signIn(e, SHARED);
  assert.equal(shared.status, 200);
  const before = new Map(e.CLASS_KV.map);

  e.OWN_APPS_END = '2020-01-01T00:00:00Z';
  who = { id: 'stranger', display_name: 'Ms Rivera' };
  const again = await signIn(e, OWN);
  assert.equal(again.status, 403, 'a known own-app teacher cannot sign in');
  assert.equal(again.data.error, 'own_closed');
  assert.match(again.data.message, /^New sign-ups coming soon/);
  who = { id: 'brand-new', display_name: 'Ms New' };
  const fresh = await signIn(e, OWN);
  assert.equal(fresh.status, 403, 'no new own-app sign-ups');
  assert.equal(fresh.data.error, 'own_closed');
  const me = await call(e, '/api/auth/me', { method: 'GET', session: own.data.session });
  assert.equal(me.status, 401, 'an own-app session already signed in stops');
  assert.equal(me.data.error, 'own_closed');
  for (const [k, v] of before) assert.equal(e.CLASS_KV.map.get(k), v, `kept: ${k}`);
  assert.equal(e.CLASS_KV.map.size, before.size, 'nothing new written either');

  const meShared = await call(e, '/api/auth/me', { method: 'GET', session: shared.data.session });
  assert.equal(meShared.status, 200, 'the shared app session still works');
  who = { id: 'invited', display_name: 'Mr Shared', email: 'shared@example.com' };
  assert.equal((await signIn(e, SHARED)).status, 200, 'the shared app still signs in');
});
