// How long a device stays signed in. Each device picks its own duration without activity (Settings →
// Security), remembered in a cookie for its next sign-in, as on Prisme. Whatever the activity, a session
// never outlives SESSION_MAX_DAYS after its sign-in.

import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { config } from "./config.ts";

const DAY = 24 * 60 * 60_000;
const COOKIE = "session-days";

const defaultDays = () => Math.min(config().sessionIdleDays, config().sessionMaxDays);
/** The durations on offer, in days without activity. */
export const durations = () => [...new Set([1, 7, 30, 90, defaultDays()])].filter((d) => d <= config().sessionMaxDays).sort((a, b) => a - b);

export const isDuration = (v: unknown): v is number => typeof v === "number" && durations().includes(v);

/** This device's choice. The cookie can be edited: only an offered duration counts. */
export function preferredDays(c: Context): number {
  const days = Number(getCookie(c, COOKIE));
  return isDuration(days) ? days : defaultDays();
}

export function rememberDays(c: Context, days: number) {
  setCookie(c, COOKIE, String(days), { httpOnly: true, secure: config().secureCookies, sameSite: "Lax", path: "/", maxAge: 365 * 24 * 60 * 60 });
}

/** When a session active now ends: after its idle days, or at its maximum age if that's sooner. */
export const sessionExpiry = (createdAt: number, idleDays: number, now = Date.now()) =>
  Math.min(now + Math.min(idleDays, config().sessionMaxDays) * DAY, createdAt + config().sessionMaxDays * DAY);

/**
 * A session can sign out newer ones, but older ones only once it is itself 72 hours old: someone who
 * got in as you can't lock your own devices out before you notice.
 */
export const canRevoke = (actorCreatedAt: number, targetCreatedAt: number, now = Date.now()) =>
  targetCreatedAt > actorCreatedAt || actorCreatedAt < now - 3 * DAY;

export const TOO_RECENT = "This session is too recent to sign out an older one. Use an older device, or try again in 72 hours.";
