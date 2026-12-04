// Two RoomDJ tabs share one Spotify login (web/src/spotify-auth.js): a refresh in one tab must not
// sign the other out when Spotify swaps the refresh token (Dalton 2026-12-04 "teachers stay logged in").
import assert from 'node:assert/strict';
import test from 'node:test';

function area() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
globalThis.localStorage = area();
globalThis.sessionStorage = area();
globalThis.location ??= { origin: 'https://roomdj.com' };
const { createSpotifyAuth } = await import('../web/src/spotify-auth.js');

const CLIENT = '0123456789abcdef0123456789abcdef';
// The fake Spotify: each refresh token works ONCE and comes back as a new one.
let live = new Set(), n = 0, calls = 0;
globalThis.fetch = async (url, init) => {
  assert.equal(String(url), 'https://accounts.spotify.com/api/token');
  calls++;
  const rt = new URLSearchParams(init.body).get('refresh_token');
  if (!live.delete(rt)) return Response.json({ error: 'invalid_grant' }, { status: 400 });
  const next = `RT${++n}`;
  live.add(next);
  return Response.json({ access_token: `AT${n}`, refresh_token: next, expires_in: 3600 });
};

function start() {
  live = new Set(['RT0']); n = 0; calls = 0;
  localStorage.setItem('cq.spotify', JSON.stringify({ access: 'AT0', refresh: 'RT0', expiresAt: Date.now() - 1000, clientId: CLIENT }));
}

test('second tab takes the first tab\'s new login instead of failing and deleting it', async () => {
  start();
  const host = createSpotifyAuth(CLIENT), board = createSpotifyAuth(CLIENT); // both loaded RT0
  assert.equal(await host.token(), 'AT1');
  assert.equal(await board.token(), 'AT1', 'the board uses the host page\'s fresh token');
  assert.equal(calls, 1, 'one refresh for both tabs');
  assert.equal(JSON.parse(localStorage.getItem('cq.spotify')).refresh, 'RT1', 'login still saved');
  assert.ok(host.connected() && board.connected());
});

test('a refused refresh does not delete a login another tab saved meanwhile', async () => {
  start();
  const a = createSpotifyAuth(CLIENT), b = createSpotifyAuth(CLIENT);
  assert.equal(await a.token(), 'AT1');
  // b's refresh races: it read RT0 before a saved RT1 (simulated: Spotify refuses RT0, RT1 is saved)
  const saved = localStorage.getItem('cq.spotify');
  localStorage.setItem('cq.spotify', JSON.stringify({ ...JSON.parse(saved), access: 'AT1', expiresAt: Date.now() - 1000 }));
  live = new Set(['RT1']);
  assert.equal(await b.token(), 'AT2', 'b refreshed with the newest refresh token, not its old one');
  assert.ok(localStorage.getItem('cq.spotify'), 'login kept');
});

test('a login Spotify really took back is still forgotten', async () => {
  start();
  live = new Set(); // revoked
  const a = createSpotifyAuth(CLIENT);
  assert.equal(await a.token(), null);
  assert.equal(localStorage.getItem('cq.spotify'), null);
  assert.equal(a.connected(), false);
});
