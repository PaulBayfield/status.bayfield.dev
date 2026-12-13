// The signed-in app's routes: monitors, projects, incidents, webhooks, account and users.

import { Hono } from "hono";
import { all, batch, first, run } from "./db.ts";
import { config } from "./config.ts";
import { randomToken, sha256 } from "./crypto.ts";
import { HttpError, bad, body, id, int, rateLimit, str } from "./http.ts";
import { requireAdmin, requireCollaborator, requireUser, signOutEverywhere, type AppEnv } from "./auth.ts";
import { TOO_RECENT, canRevoke, durations, isDuration, rememberDays, sessionExpiry } from "./sessions.ts";
import { JSON_OPS, checkNow, parseHostPort, type JsonOp, type Monitor, type MonitorType } from "./checks.ts";
import { EVENTS, WEBHOOK_KINDS, notify, request, send, testSubject, type Webhook } from "./notify.ts";
import { DETAILS, LANGUAGES, MESSAGE_EVENTS, PLACEHOLDERS, TemplateError, defaultTexts, parseTemplate, storedTemplate, type MessageEvent } from "./messages.ts";
import { daysByMonitor, expiryView, latencySeries, monitorView, uptime } from "./views.ts";
import { certificateTarget, checkExpiries, domainTarget, expiriesOf } from "./expiry.ts";
import { expiryChange } from "./checks.ts";
import { updateStatus } from "./updates.ts";
import { listPages, pageRoutes, pagesByMonitor } from "./pages.ts";
import { inMaintenance, maintenanceRoutes } from "./maintenance.ts";
import { postRoutes } from "./posts.ts";
import { isRole, meView, type User } from "./users.ts";

export const api = new Hono<AppEnv>();
api.use("*", requireUser);

const iso = (t: number | null | undefined) => (t ? new Date(t).toISOString() : null);
const DAY = 24 * 60 * 60_000;

api.get("/server", (c) => {
  const cfg = config();
  return c.json({
    version: cfg.appVersion,
    publicUrl: cfg.publicUrl,
    retentionDays: cfg.retentionDays,
    oidc: cfg.oidc ? { name: cfg.oidc.name, adminGroups: cfg.oidc.adminGroups.length > 0 } : null,
  });
});

api.get("/updates", async (c) => c.json(await updateStatus(c.req.query("refresh") === "1")));

// --- Projects ---

interface Project {
  id: number;
  name: string;
  color: string;
  position: number;
}

const COLOR = /^#[0-9a-fA-F]{6}$/;

api.get("/projects", async (c) => c.json(await all<Project>("SELECT id, name, color, position FROM projects ORDER BY position, lower(name)")));

api.post("/projects", requireCollaborator, async (c) => {
  const b = await body(c);
  const name = str(b.name, 80);
  if (!name) throw bad("A project needs a name");
  const color = COLOR.test(str(b.color)) ? str(b.color) : "#2383e2";
  const { id } = await run("INSERT INTO projects (name, color, position, created_at) VALUES (?, ?, (SELECT coalesce(max(position), 0) + 1 FROM projects), ?)", name, color, Date.now());
  return c.json(await first<Project>("SELECT id, name, color, position FROM projects WHERE id = ?", id), 201);
});

api.patch("/projects/:id", requireCollaborator, async (c) => {
  const pid = id(c);
  const b = await body(c);
  const p = await first<Project>("SELECT * FROM projects WHERE id = ?", pid);
  if (!p) throw new HttpError(404, "Not found");
  const name = b.name !== undefined ? str(b.name, 80) : p.name;
  if (!name) throw bad("A project needs a name");
  const color = b.color !== undefined && COLOR.test(str(b.color)) ? str(b.color) : p.color;
  await run("UPDATE projects SET name = ?, color = ? WHERE id = ?", name, color, pid);
  return c.json({ ...p, name, color });
});

/** The project goes; its monitors stay, without a project. */
api.delete("/projects/:id", requireCollaborator, async (c) => {
  await run("DELETE FROM projects WHERE id = ?", id(c));
  return c.body(null, 204);
});

// --- Status pages ---

api.route("/pages", pageRoutes);
api.route("/posts", postRoutes);
api.route("/maintenance", maintenanceRoutes);

// --- Monitors ---

const TYPES: MonitorType[] = ["http", "tcp", "heartbeat"];
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
const EXPECTED = /^\s*\d{3}(\s*-\s*\d{3})?(\s*,\s*\d{3}(\s*-\s*\d{3})?)*\s*$/;

const getMonitor = async (mid: number) => {
  const m = await first<Monitor>("SELECT * FROM monitors WHERE id = ?", mid);
  if (!m) throw new HttpError(404, "Not found");
  return m;
};

const canEdit = (u: User) => u.role !== "viewer";

/** Validates a monitor from the form; `old` when editing. */
async function parseMonitor(b: Record<string, unknown>, old?: Monitor) {
  const pick = <K extends keyof Monitor>(k: K) => (b[k] !== undefined ? b[k] : old?.[k]);
  const name = str(pick("name"), 100);
  if (!name) throw bad("A monitor needs a name");
  const type = pick("type") as MonitorType;
  if (!TYPES.includes(type)) throw bad("Unknown monitor type");

  let target = str(pick("target"), 2000);
  if (type === "http") {
    try {
      const u = new URL(target);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error();
      target = u.toString();
    } catch {
      throw bad("Enter a URL starting with http:// or https://");
    }
  } else if (type === "tcp") {
    if (!parseHostPort(target)) throw bad("Enter host:port, like example.com:22");
  } else target = "";

  const method = str(pick("method"), 10).toUpperCase() || "GET";
  if (!METHODS.includes(method)) throw bad("Unknown HTTP method");
  const expectedStatus = str(pick("expectedStatus"), 100) || "200-299";
  if (!EXPECTED.test(expectedStatus)) throw bad("Expected status codes look like 200-299 or 200,301");

  let projectId = pick("projectId") as number | null | undefined;
  projectId = typeof projectId === "number" ? projectId : null;
  if (projectId !== null && !(await first("SELECT 1 AS x FROM projects WHERE id = ?", projectId))) throw bad("Unknown project");

  return {
    name,
    type,
    target,
    projectId,
    method,
    expectedStatus: expectedStatus.replace(/\s+/g, ""),
    keyword: str(pick("keyword"), 200),
    headers: str(pick("headers"), 4000),
    followRedirects: pick("followRedirects") === undefined ? true : !!pick("followRedirects"),
    timeoutMs: int(pick("timeoutMs"), 1000, 30_000, 10_000),
    intervalS: int(pick("intervalS"), 60, type === "heartbeat" ? 7 * 86400 : 86400, 60),
    retries: int(pick("retries"), 1, 10, 2),
    degradedMs: int(pick("degradedMs"), 0, 60_000, 0),
    ...jsonCheck(type, pick),
    // Certificates need an https:// target; domains a host name (not an IP or a heartbeat).
    certCheck: type === "http" && /^https:/i.test(target) && !!pick("certCheck"),
    domainCheck: type !== "heartbeat" && !!pick("domainCheck"),
    domainName: domainName(pick("domainName")),
    expiryWarnDays: int(pick("expiryWarnDays"), 1, 90, 14),
  };
}

/** The JSON check of an HTTP monitor: a path, an operator, a value, and what a missing field means. */
function jsonCheck(type: MonitorType, pick: <K extends keyof Monitor>(k: K) => unknown) {
  const path = type === "http" ? str(pick("jsonPath"), 200) : "";
  if (path && !/^[\w$-]+(\[\d+\]|\.[\w$-]+)*$/.test(path)) throw bad("The JSON field looks like extra.database or shards[0].closed");
  const op = JSON_OPS.includes(pick("jsonOp") as JsonOp) ? (pick("jsonOp") as JsonOp) : "true";
  const value = str(pick("jsonValue"), 200);
  if ((op === "gt" || op === "lt") && path && !Number.isFinite(Number(value))) throw bad("Compare with a number");
  if ((op === "equals" || op === "not_equals" || op === "contains") && path && !value) throw bad("Enter the value to compare with");
  return { jsonPath: path, jsonOp: op, jsonValue: value, jsonMissing: pick("jsonMissing") === "down" ? ("down" as const) : ("unknown" as const) };
}

function domainName(v: unknown): string {
  const d = str(v, 253).toLowerCase().replace(/\.$/, "");
  if (!d) return "";
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(d)) throw bad("Enter a domain like example.com");
  return d;
}

/** After saving: check the certificate and the domain right away (or forget them when off). */
const refreshExpiries = (c: { executionCtx: { waitUntil(p: Promise<unknown>): void } }, m: Monitor) =>
  c.executionCtx.waitUntil(
    checkExpiries(m)
      .then(async (n) => {
        if (n.length) await notify(n.map(expiryChange));
      })
      .catch((e) => console.error(e)),
  );

api.get("/monitors", async (c) => {
  const monitors = await all<Monitor>("SELECT * FROM monitors ORDER BY lower(name)");
  const days = await daysByMonitor(monitors.map((m) => m.id));
  const pages = await pagesByMonitor();
  const expiries = await expiriesOf(monitors.map((m) => m.id));
  const maintenance = await inMaintenance();
  const secrets = canEdit(c.get("user"));
  return c.json(
    monitors.map((m) => monitorView(m, days.get(m.id) ?? [], { secrets, pages: pages.get(m.id), expiries: expiries.get(m.id), maintenance: maintenance.has(m.id) })),
  );
});

api.get("/monitors/:id", async (c) => {
  const m = await getMonitor(id(c));
  const days = (await daysByMonitor([m.id])).get(m.id) ?? [];
  const since = Date.now() - DAY;
  const day = await first<{ total: number; ok: number; avg: number | null; min: number | null; max: number | null }>(
    "SELECT sum(status <> 'unknown') AS total, sum(status IN ('up', 'degraded')) AS ok, avg(latency) AS avg, min(latency) AS min, max(latency) AS max FROM checks WHERE monitor_id = ? AND at >= ?",
    m.id,
    since,
  );
  const lastDays = (n: number) => days.filter((d) => d.day >= new Date(Date.now() - (n - 1) * DAY).toISOString().slice(0, 10));
  const latency30 = lastDays(30).reduce((a, d) => ({ sum: a.sum + d.latencySum, n: a.n + d.latencyCount }), { sum: 0, n: 0 });
  const open = await first<{ id: number; startedAt: number; cause: string }>("SELECT id, started_at, cause FROM incidents WHERE monitor_id = ? AND resolved_at IS NULL", m.id);
  return c.json({
    ...monitorView(m, days, {
      secrets: canEdit(c.get("user")),
      pages: (await pagesByMonitor()).get(m.id),
      expiries: (await expiriesOf([m.id])).get(m.id),
      maintenance: (await inMaintenance()).has(m.id),
    }),
    stats: {
      uptime24h: day?.total ? (day.ok ?? 0) / day.total : null,
      uptime7d: uptime(lastDays(7)),
      uptime30d: uptime(lastDays(30)),
      uptime90d: uptime(days),
      checks24h: day?.total ?? 0,
      avgLatency24h: day?.avg !== null && day?.avg !== undefined ? Math.round(day.avg) : null,
      minLatency24h: day?.min ?? null,
      maxLatency24h: day?.max ?? null,
      avgLatency30d: latency30.n ? Math.round(latency30.sum / latency30.n) : null,
    },
    openIncident: open ? { id: open.id, startedAt: iso(open.startedAt), cause: open.cause } : null,
  });
});

/** Response times over a range, in buckets: the chart on a monitor's page. */
api.get("/monitors/:id/series", async (c) => c.json(await latencySeries(id(c), c.req.query("range"))));

api.get("/monitors/:id/checks", async (c) => {
  const mid = id(c);
  const limit = int(c.req.query("limit"), 1, 200, 50);
  const failures = c.req.query("failures") === "1";
  const rows = await all<{ at: number; status: string; latency: number | null; code: number | null; message: string }>(
    `SELECT at, status, latency, code, message FROM checks WHERE monitor_id = ? ${failures ? "AND status <> 'up'" : ""} ORDER BY at DESC LIMIT ?`,
    mid,
    limit,
  );
  return c.json(rows.map((r) => ({ ...r, at: iso(r.at) })));
});

api.post("/monitors", requireCollaborator, async (c) => {
  const v = await parseMonitor(await body(c));
  const now = Date.now();
  const { id: mid } = await run(
    `INSERT INTO monitors (project_id, name, type, target, method, expected_status, keyword, headers, follow_redirects, timeout_ms, interval_s, retries, degraded_ms, push_token,
       cert_check, domain_check, domain_name, expiry_warn_days, json_path, json_op, json_value, json_missing, next_check_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    v.projectId,
    v.name,
    v.type,
    v.target,
    v.method,
    v.expectedStatus,
    v.keyword,
    v.headers,
    v.followRedirects,
    v.timeoutMs,
    v.intervalS,
    v.retries,
    v.degradedMs,
    v.type === "heartbeat" ? randomToken(18) : null,
    v.certCheck,
    v.domainCheck,
    v.domainName,
    v.expiryWarnDays,
    v.jsonPath,
    v.jsonOp,
    v.jsonValue,
    v.jsonMissing,
    // Heartbeats wait for their first ping; the others are checked straight away.
    v.type === "heartbeat" ? now + v.intervalS * 1000 : 0,
    now,
    now,
  );
  const m = await getMonitor(mid);
  if (m.type !== "heartbeat") c.executionCtx.waitUntil(checkNow(m).then((ch) => ch && notify([ch])).catch((e) => console.error(e)));
  if (m.certCheck || m.domainCheck) refreshExpiries(c, m);
  return c.json(monitorView(m, [], { secrets: true }), 201);
});

api.patch("/monitors/:id", requireCollaborator, async (c) => {
  const old = await getMonitor(id(c));
  const v = await parseMonitor(await body(c), old);
  // Pointing it somewhere else starts over: the old state says nothing about the new target.
  const retarget = v.type !== old.type || v.target !== old.target || v.jsonPath !== old.jsonPath || v.jsonOp !== old.jsonOp || v.jsonValue !== old.jsonValue;
  const pushToken = v.type === "heartbeat" ? (old.pushToken ?? randomToken(18)) : null;
  await run(
    `UPDATE monitors SET project_id = ?, name = ?, type = ?, target = ?, method = ?, expected_status = ?, keyword = ?, headers = ?, follow_redirects = ?,
       timeout_ms = ?, interval_s = ?, retries = ?, degraded_ms = ?, push_token = ?, cert_check = ?, domain_check = ?, domain_name = ?, expiry_warn_days = ?,
       json_path = ?, json_op = ?, json_value = ?, json_missing = ?, updated_at = ?,
       status = CASE WHEN ? THEN 'pending' ELSE status END, fail_count = CASE WHEN ? THEN 0 ELSE fail_count END,
       next_check_at = CASE WHEN ? THEN 0 ELSE min(next_check_at, ?) END
     WHERE id = ?`,
    v.projectId,
    v.name,
    v.type,
    v.target,
    v.method,
    v.expectedStatus,
    v.keyword,
    v.headers,
    v.followRedirects,
    v.timeoutMs,
    v.intervalS,
    v.retries,
    v.degradedMs,
    pushToken,
    v.certCheck,
    v.domainCheck,
    v.domainName,
    v.expiryWarnDays,
    v.jsonPath,
    v.jsonOp,
    v.jsonValue,
    v.jsonMissing,
    Date.now(),
    retarget,
    retarget,
    retarget && v.type !== "heartbeat",
    Date.now() + v.intervalS * 1000,
    old.id,
  );
  if (retarget) await run("UPDATE incidents SET resolved_at = ? WHERE monitor_id = ? AND resolved_at IS NULL", Date.now(), old.id);
  const m = await getMonitor(old.id);
  // Anything about the certificate or domain changed: check again (or drop them).
  if (
    retarget ||
    !!old.certCheck !== v.certCheck ||
    !!old.domainCheck !== v.domainCheck ||
    old.domainName !== v.domainName ||
    old.expiryWarnDays !== v.expiryWarnDays
  )
    refreshExpiries(c, m);
  return c.json(monitorView(m, (await daysByMonitor([m.id])).get(m.id) ?? [], { secrets: true, expiries: (await expiriesOf([m.id])).get(m.id) }));
});

/** "Check again" on the certificate and domain card. */
api.post("/monitors/:id/expiry-check", requireCollaborator, async (c) => {
  rateLimit(c, "expiry-check", 10, 60_000);
  const m = await getMonitor(id(c));
  if (!(m.certCheck && certificateTarget(m)) && !(m.domainCheck && domainTarget(m))) throw bad("This monitor doesn't watch a certificate or a domain");
  const notices = await checkExpiries(m);
  if (notices.length) c.executionCtx.waitUntil(notify(notices.map(expiryChange)));
  return c.json(((await expiriesOf([m.id])).get(m.id) ?? []).map(expiryView));
});

api.post("/monitors/:id/pause", requireCollaborator, async (c) => {
  const m = await getMonitor(id(c));
  const paused = !!(await body(c)).paused;
  // Resuming starts fresh: whatever happened while paused wasn't watched.
  await run(
    "UPDATE monitors SET paused = ?, status = CASE WHEN ? THEN status ELSE 'pending' END, fail_count = 0, next_check_at = ?, status_since = ?, updated_at = ? WHERE id = ?",
    paused,
    paused,
    paused ? m.nextCheckAt : 0,
    Date.now(),
    Date.now(),
    m.id,
  );
  if (paused) await run("UPDATE incidents SET resolved_at = ? WHERE monitor_id = ? AND resolved_at IS NULL", Date.now(), m.id);
  return c.json({ ok: true });
});

/** "Check now". */
api.post("/monitors/:id/check", requireCollaborator, async (c) => {
  rateLimit(c, "check", 30, 60_000);
  const m = await getMonitor(id(c));
  if (m.type === "heartbeat") throw bad("Heartbeats are checked when they ping");
  const change = await checkNow(m);
  if (change) c.executionCtx.waitUntil(notify([change]));
  const fresh = await getMonitor(m.id);
  return c.json({ status: fresh.status, latency: fresh.lastLatency, message: fresh.lastMessage });
});

api.post("/monitors/:id/push-token", requireCollaborator, async (c) => {
  const m = await getMonitor(id(c));
  if (m.type !== "heartbeat") throw bad("Only heartbeats have a push URL");
  const token = randomToken(18);
  await run("UPDATE monitors SET push_token = ? WHERE id = ?", token, m.id);
  return c.json({ pushUrl: `${config().publicUrl}/api/push/${token}` });
});

api.delete("/monitors/:id", requireCollaborator, async (c) => {
  await run("DELETE FROM monitors WHERE id = ?", id(c));
  return c.body(null, 204);
});

// --- Incidents ---

api.get("/incidents", async (c) => {
  const monitor = c.req.query("monitor");
  const limit = int(c.req.query("limit"), 1, 500, 100);
  const rows = await all<{ id: number; monitorId: number; monitorName: string; projectId: number | null; startedAt: number; resolvedAt: number | null; cause: string }>(
    `SELECT i.id, i.monitor_id, m.name AS monitor_name, m.project_id, i.started_at, i.resolved_at, i.cause
     FROM incidents i JOIN monitors m ON m.id = i.monitor_id
     ${monitor ? "WHERE i.monitor_id = ?" : ""}
     ORDER BY (i.resolved_at IS NULL) DESC, i.started_at DESC LIMIT ?`,
    ...(monitor ? [Number(monitor), limit] : [limit]),
  );
  return c.json(rows.map((r) => ({ ...r, startedAt: iso(r.startedAt), resolvedAt: iso(r.resolvedAt) })));
});

// --- Webhooks ---

const webhookView = (w: Webhook) => ({
  id: w.id,
  name: w.name,
  kind: w.kind,
  url: w.url,
  hasSecret: !!w.secret,
  events: w.events.split(",").filter(Boolean),
  projects: w.projects.split(",").filter(Boolean).map(Number),
  enabled: !!w.enabled,
  lastSentAt: iso(w.lastSentAt),
  lastError: w.lastError,
  template: storedTemplate(w.template),
});

const template = (v: unknown) => {
  try {
    return parseTemplate(v);
  } catch (e) {
    if (e instanceof TemplateError) throw bad(e.message);
    throw e;
  }
};

function parseWebhook(b: Record<string, unknown>, old?: Webhook) {
  const name = str(b.name ?? old?.name, 80);
  if (!name) throw bad("A webhook needs a name");
  const kind = (b.kind ?? old?.kind) as Webhook["kind"];
  if (!WEBHOOK_KINDS.includes(kind)) throw bad("Unknown webhook kind");
  const url = str(b.url ?? old?.url, 2000);
  try {
    if (new URL(url).protocol !== "https:" && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(url)) throw new Error();
  } catch {
    throw bad("The webhook URL must start with https://");
  }
  const events = Array.isArray(b.events) ? b.events.filter((e): e is string => EVENTS.includes(e)).join(",") : (old?.events ?? "down,up");
  const projects = Array.isArray(b.projects) ? b.projects.filter((p): p is number => Number.isInteger(p)).join(",") : (old?.projects ?? "");
  // An empty secret field keeps the old one; `clearSecret` removes it.
  const secret = b.clearSecret ? "" : str(b.secret, 200) || old?.secret || "";
  const enabled = b.enabled === undefined ? (old ? !!old.enabled : true) : !!b.enabled;
  const tpl = b.template !== undefined ? JSON.stringify(template(b.template)) : (old?.template ?? "");
  return { name, kind, url, events, projects, secret, enabled, template: tpl };
}

api.get("/webhooks", async (c) => c.json((await all<Webhook>("SELECT * FROM webhooks ORDER BY lower(name)")).map(webhookView)));

api.post("/webhooks", requireCollaborator, async (c) => {
  const v = parseWebhook(await body(c));
  const { id: wid } = await run(
    "INSERT INTO webhooks (name, kind, url, secret, events, projects, enabled, template, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    v.name,
    v.kind,
    v.url,
    v.secret,
    v.events,
    v.projects,
    v.enabled,
    v.template,
    Date.now(),
  );
  return c.json(webhookView((await first<Webhook>("SELECT * FROM webhooks WHERE id = ?", wid))!), 201);
});

api.patch("/webhooks/:id", requireCollaborator, async (c) => {
  const old = await first<Webhook>("SELECT * FROM webhooks WHERE id = ?", id(c));
  if (!old) throw new HttpError(404, "Not found");
  const v = parseWebhook(await body(c), old);
  await run(
    "UPDATE webhooks SET name = ?, kind = ?, url = ?, secret = ?, events = ?, projects = ?, enabled = ?, template = ? WHERE id = ?",
    v.name,
    v.kind,
    v.url,
    v.secret,
    v.events,
    v.projects,
    v.enabled,
    v.template,
    old.id,
  );
  return c.json(webhookView((await first<Webhook>("SELECT * FROM webhooks WHERE id = ?", old.id))!));
});

api.delete("/webhooks/:id", requireCollaborator, async (c) => {
  await run("DELETE FROM webhooks WHERE id = ?", id(c));
  return c.body(null, 204);
});

/** The message editor's defaults: texts per language, placeholders, events and details. */
api.get("/webhooks/defaults", (c) => c.json({ texts: defaultTexts(), placeholders: PLACEHOLDERS, events: MESSAGE_EVENTS, details: DETAILS, languages: LANGUAGES }));

const messageEventOf = (v: unknown): MessageEvent => (MESSAGE_EVENTS.includes(v as MessageEvent) ? (v as MessageEvent) : "down");

/** What a template sends for an event, without sending it: the editor's live preview. */
api.post("/webhooks/preview", async (c) => {
  const b = await body(c);
  const kind = WEBHOOK_KINDS.includes(b.kind as Webhook["kind"]) ? (b.kind as Webhook["kind"]) : "discord";
  const url = kind === "ntfy" ? "https://ntfy.sh/my-topic" : "https://example.com/webhook";
  // The webhook being edited, for the projects a test's status page comes from.
  const w = typeof b.webhookId === "number" ? await first<Webhook>("SELECT projects FROM webhooks WHERE id = ?", b.webhookId) : undefined;
  const r = await request({ kind, url, secret: "", template: "", projects: w?.projects ?? "" }, testSubject(messageEventOf(b.event)), template(b.template));
  // Discord only takes buttons to public https addresses: none from a local Status.
  return c.json({ kind, body: r.preview, buttonsNeedHttps: kind === "discord" && !/^https:\/\/(?!localhost|127\.)/.test(config().publicUrl) });
});

/** Sends a made-up change, to see it arrive: of the saved message, or of the editor's draft. */
api.post("/webhooks/:id/test", requireCollaborator, async (c) => {
  rateLimit(c, "webhook-test", 10, 60_000);
  const w = await first<Webhook>("SELECT * FROM webhooks WHERE id = ?", id(c));
  if (!w) throw new HttpError(404, "Not found");
  const b = await c.req.json().catch(() => ({}) as Record<string, unknown>);
  const error = await send(w, testSubject(messageEventOf(b.event)), b.template !== undefined ? template(b.template) : undefined);
  await run("UPDATE webhooks SET last_sent_at = ?, last_error = ? WHERE id = ?", Date.now(), error ?? "", w.id);
  if (error) throw bad(`The webhook failed: ${error}`);
  return c.json({ ok: true });
});

// --- Account ---

api.patch("/profile", async (c) => {
  const b = await body(c);
  const u = c.get("user");
  // An account linked to single sign-on gets its name from the identity provider.
  if (u.oidcSub && b.name !== undefined) throw new HttpError(403, "Your name comes from single sign-on.");
  const name = b.name !== undefined ? str(b.name, 100) : u.name;
  await run("UPDATE users SET name = ? WHERE id = ?", name, u.id);
  return c.json(meView({ ...u, name }));
});

/** Deletes my account (Settings → Profile). Not the last admin: someone has to run the server. */
api.post("/profile/delete-account", async (c) => {
  const user = c.get("user");
  const b = await body(c);
  if (str(b.confirm, 100) !== user.id) throw bad("Type your username to confirm");
  if (user.role === "admin") {
    const other = await first<{ id: string }>("SELECT id FROM users WHERE role = 'admin' AND id <> ? LIMIT 1", user.id);
    if (!other) throw bad("You're the only admin. Make someone else an admin first.");
  }
  // The projects, monitors and pages belong to the whole server: they stay.
  await batch([
    ["DELETE FROM sessions WHERE user_id = ?", user.id],
    ["DELETE FROM users WHERE id = ?", user.id],
  ]);
  return c.json({ ok: true });
});

api.get("/sessions", async (c) => {
  const rows = await all<{ id: string; method: string; userAgent: string; ip: string; createdAt: number; lastSeenAt: number }>(
    "SELECT id, method, user_agent, ip, created_at, last_seen_at FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC",
    c.get("user").id,
    Date.now(),
  );
  const current = c.get("session").id;
  // The id is the token's hash: hash it again so the page never holds anything usable.
  return c.json(
    await Promise.all(rows.map(async (s) => ({ id: (await sha256(s.id)).slice(0, 24), current: s.id === current, revocable: s.id !== current && canRevoke(c.get("session").createdAt, s.createdAt), method: s.method, userAgent: s.userAgent, ip: s.ip, createdAt: iso(s.createdAt), lastSeenAt: iso(s.lastSeenAt) }))),
  );
});

/** How long this device stays signed in without activity. */
api.get("/session-duration", (c) => c.json({ days: c.get("session").idleDays, choices: durations(), maxDays: config().sessionMaxDays }));

api.patch("/session-duration", async (c) => {
  const { days } = await body(c);
  if (!isDuration(days)) throw bad("Pick one of the offered durations");
  const s = c.get("session");
  await run("UPDATE sessions SET idle_days = ?, expires_at = ? WHERE id = ?", days, sessionExpiry(s.createdAt, days), s.id);
  rememberDays(c, days);
  return c.json({ ok: true });
});

api.delete("/sessions/:id", async (c) => {
  const want = c.req.param("id");
  const rows = await all<{ id: string; createdAt: number }>("SELECT id, created_at FROM sessions WHERE user_id = ?", c.get("user").id);
  for (const s of rows) {
    if ((await sha256(s.id)).slice(0, 24) !== want) continue;
    if (!canRevoke(c.get("session").createdAt, s.createdAt)) throw new HttpError(403, TOO_RECENT);
    await run("DELETE FROM sessions WHERE id = ?", s.id);
  }
  return c.body(null, 204);
});

api.post("/sessions/revoke-others", async (c) => {
  const { id, createdAt } = c.get("session");
  // Only the sessions this one may sign out (see canRevoke).
  const rows = await all<{ id: string; createdAt: number }>("SELECT id, created_at FROM sessions WHERE user_id = ? AND id <> ?", c.get("user").id, id);
  for (const s of rows) if (canRevoke(createdAt, s.createdAt)) await run("DELETE FROM sessions WHERE id = ?", s.id);
  return c.json({ ok: true });
});

/** Every project, monitor and webhook (without secrets), as JSON. */
api.get("/export", async (c) => {
  const projects = await all<Project>("SELECT id, name, color, position FROM projects ORDER BY position");
  const monitors = await all<Monitor>("SELECT * FROM monitors ORDER BY id");
  const webhooks = await all<Webhook>("SELECT * FROM webhooks ORDER BY id");
  c.header("Content-Disposition", `attachment; filename="status-${new Date().toISOString().slice(0, 10)}.json"`);
  return c.json({
    exportedAt: new Date().toISOString(),
    projects,
    monitors: monitors.map((m) => ({
      id: m.id,
      projectId: m.projectId,
      name: m.name,
      type: m.type,
      target: m.target,
      method: m.method,
      expectedStatus: m.expectedStatus,
      keyword: m.keyword,
      followRedirects: !!m.followRedirects,
      timeoutMs: m.timeoutMs,
      intervalS: m.intervalS,
      retries: m.retries,
      degradedMs: m.degradedMs,
      certCheck: !!m.certCheck,
      domainCheck: !!m.domainCheck,
      domainName: m.domainName,
      expiryWarnDays: m.expiryWarnDays,
      jsonPath: m.jsonPath,
      jsonOp: m.jsonOp,
      jsonValue: m.jsonValue,
      jsonMissing: m.jsonMissing,
      paused: !!m.paused,
    })),
    webhooks: webhooks.map((w) => ({ name: w.name, kind: w.kind, events: w.events, projects: w.projects, enabled: !!w.enabled, template: storedTemplate(w.template) })),
    statusPages: await listPages(),
  });
});

// --- Users (admins) ---

api.get("/users", requireAdmin, async (c) => {
  const users = await all<User>("SELECT * FROM users ORDER BY created_at");
  return c.json(users.map((u) => ({ ...meView(u), lastSeenAt: iso(u.lastSeenAt) })));
});

api.patch("/users/:user", requireAdmin, async (c) => {
  const target = c.req.param("user") ?? "";
  const role = (await body(c)).role;
  if (!isRole(role)) throw bad("Unknown role");
  if (target === c.get("user").id && role !== "admin") throw bad("You can't remove your own admin rights");
  if (config().oidc?.adminGroups.length && role === "admin") throw bad("Admins come from the identity provider's groups");
  const { changes } = await run("UPDATE users SET role = ? WHERE id = ?", role, target);
  if (!changes) throw new HttpError(404, "Not found");
  return c.json({ ok: true });
});

api.post("/users/:user/sign-out", requireAdmin, async (c) => {
  await signOutEverywhere(c.req.param("user") ?? "");
  return c.json({ ok: true });
});

api.delete("/users/:user", requireAdmin, async (c) => {
  const target = c.req.param("user") ?? "";
  if (target === c.get("user").id) throw bad("You can't delete yourself here");
  await batch([["DELETE FROM users WHERE id = ?", target]]);
  return c.body(null, 204);
});
