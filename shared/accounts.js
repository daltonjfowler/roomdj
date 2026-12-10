// Spotify sign-in rules (protocol.js SPOTIFY SIGN-IN). Pure JS: the Worker (src/auth.js) and the
// Node tests use it.

import { OWN_PROFILE_PREFIX, SPOTIFY_CLIENT_ID_PATTERN } from './protocol.js';
import { cleanProfileName, newProfileId } from './profiles.js';

/** A Client ID as typed (spaces dropped, lower case), or null when it is not 32 hex characters. */
export function cleanClientId(raw) {
  const id = String(raw ?? '').trim().toLowerCase();
  return SPOTIFY_CLIENT_ID_PATTERN.test(id) ? id : null;
}

// Own Spotify apps end (Dalton, 2026-12-10): Spotify's developer terms no longer allow teachers'
// personal developer apps, so after Friday 2026-12-18 (Saturday 00:00 US Eastern; Dalton: "Friday night
// it goes down") no sign-in, sign-up or session from an own app works (src/auth.js). Nothing is deleted. RoomDJ's shared app is not affected.
// The wrangler var OWN_APPS_END moves it without a code change: an ISO time, or 'never'.
export const OWN_APPS_END = '2026-12-19T00:00:00-05:00';
export const OWN_CLOSED = {
  error: 'own_closed',
  message: 'New sign-ups coming soon. RoomDJ is paused for your own Spotify developer app while Dalton applies to Spotify for an approved way to keep RoomDJ free.',
};

/** True once own Spotify apps are turned off (env.OWN_APPS_END, else OWN_APPS_END). */
export function ownAppsClosed(env, now = Date.now()) {
  const raw = String(env?.OWN_APPS_END ?? '').trim();
  if (raw === 'never') return false;
  const end = Date.parse(raw);
  return now >= (Number.isFinite(end) ? end : Date.parse(OWN_APPS_END));
}

/** 'shared' when the login came from this server's own Spotify app, else 'own'. */
export function appOf(clientId, sharedClientId) {
  const shared = cleanClientId(sharedClientId);
  return shared && cleanClientId(clientId) === shared ? 'shared' : 'own';
}

/** The name a new teacher starts with: their Spotify display name if students may see it, else "Teacher". */
export function startName(displayName) {
  const v = cleanProfileName(displayName);
  return v.ok ? v.name : 'Teacher';
}

/** A private profile's id (never one of the list's ids: those have no OWN_PROFILE_PREFIX). */
export function newOwnProfileId(random) {
  return OWN_PROFILE_PREFIX + newProfileId([], random) + newProfileId([], random);
}

/** What a page learns about the signed-in teacher. */
export function accountView(profile, app, clientId) {
  return {
    profile: { id: profile.id, name: profile.name, ...(profile.legacy ? { legacy: true } : {}) },
    app,
    clientId,
  };
}
