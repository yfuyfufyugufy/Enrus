import express from "express";
import path from "node:path";
import dns from "node:dns";
import net from "node:net";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { rewriteHtml, rewriteCss } from "./rewriter.js";
import { JSDOM } from "jsdom";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;

// ---- Two ways to run:
//  * On your own computer (default): listens on 127.0.0.1 only, no key needed.
//  * Hosted on a server: set PROXY_KEY (a long random secret). It then listens
//    publicly, and every page lives under /k/<PROXY_KEY>/ — no key, no proxy.
// Only letters, digits, - and _ are kept so the key is safe inside a URL
// (Render's generated keys can contain + / =).
const KEY = (process.env.PROXY_KEY || "").replace(/[^A-Za-z0-9_-]/g, "");
const HOSTED = KEY !== "";
if (HOSTED && KEY.length < 16) {
  console.error("PROXY_KEY must be at least 16 characters. Refusing to start an easy-to-guess public proxy.");
  process.exit(1);
}
const HOST = HOSTED ? "0.0.0.0" : "127.0.0.1";
const PREFIX = HOSTED ? "/k/" + KEY : "";
function sameText(x, y) {
  const a = Buffer.from(String(x || ""));
  const b = Buffer.from(String(y || ""));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- Passes: let visitors of your own site use the hosted proxy without a key.
// The Enrus page proves it's a real person with Cloudflare Turnstile, sends the
// result to /__pass, and gets back a pass that works like a key for a few hours.
// Needs TURNSTILE_SECRET. SITE_ORIGINS lists the sites allowed to ask for passes.
const TURNSTILE_SECRET = process.env.TURNSTILE_SECRET || "";
const SITE_ORIGINS = (process.env.SITE_ORIGINS || "https://yfuyfufyugufy.github.io")
  .split(",").map((o) => o.trim().replace(/\/$/, "")).filter(Boolean);
const SITE_HOSTNAMES = SITE_ORIGINS.map((o) => { try { return new URL(o).hostname; } catch { return ""; } });
const PASS_HOURS = Number(process.env.PASS_HOURS) || 6;
const PASS_SECRET = crypto.createHash("sha256").update("enrus-pass:" + KEY).digest();
function passSig(exp36) {
  return crypto.createHmac("sha256", PASS_SECRET).update(exp36).digest("base64url").slice(0, 32);
}
function makePass() {
  const exp = Date.now() + PASS_HOURS * 3600 * 1000;
  const e = exp.toString(36);
  return { pass: "p" + e + "_" + passSig(e), expires: exp };
}
function passOk(given) {
  const m = /^p([0-9a-z]+)_([A-Za-z0-9_-]{32})$/.exec(String(given || ""));
  if (!m) return false;
  if (!(parseInt(m[1], 36) > Date.now())) return false;
  return sameText(passSig(m[1]), m[2]);
}
// The owner's PROXY_KEY always works; a valid pass works until it expires.
function keyOk(given) {
  return sameText(given, KEY) || passOk(given);
}

// ---- Speed limit per visitor (hosted mode only).
const RATE_PER_MIN = Number(process.env.RATE_PER_MIN) || 600;
const buckets = new Map(); // ip -> { n, reset }
function overLimit(ip, limit) {
  const now = Date.now();
  let b = buckets.get(ip);
  if (!b || now > b.reset) { b = { n: 0, reset: now + 60000 }; buckets.set(ip, b); }
  b.n += 1;
  if (buckets.size > 5000) for (const [k, v] of buckets) if (now > v.reset) buckets.delete(k);
  return b.n > limit;
}
const MAX_REDIRECTS = 8;

// ---- Which sites the proxy may fetch.
// "*" = any public website. To lock it down again, replace it with a list
// of domains, e.g. ["wikipedia.org", "developer.mozilla.org"].
const ALLOWED_HOSTS = ["*"];

// Hosts the proxy itself must never be able to reach.
const BLOCKED_HOSTS = [
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "169.254.169.254",
  "metadata.google.internal",
];
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa"];

function hostAllowed(hostname) {
  hostname = hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (BLOCKED_HOSTS.includes(hostname)) return false;
  if (BLOCKED_SUFFIXES.some((s) => hostname.endsWith(s))) return false;
  if (net.isIP(hostname)) return false; // no raw IP addresses
  if (!hostname.includes(".")) return false; // no bare names like "router"
  if (ALLOWED_HOSTS.includes("*")) return true;
  return ALLOWED_HOSTS.some(
    (d) => hostname === d || hostname.endsWith("." + d)
  );
}

// ---- Private-network guard: a public-looking name can still point at your
// own computer or router (e.g. names that resolve to 127.0.0.1 or 192.168.x.x).
// Look the name up and refuse anything that isn't a public address.
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
      (a === 169 && b === 254) ||           // link-local / cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224                              // multicast / reserved
    );
  }
  const v6 = ip.toLowerCase();
  if (v6 === "::" || v6 === "::1") return true;
  if (v6.startsWith("::ffff:")) return isPrivateIp(v6.slice(7));
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v6);
}

async function resolvesPublic(hostname) {
  try {
    const addrs = await dns.promises.lookup(hostname, { all: true });
    return addrs.length > 0 && addrs.every((a) => !isPrivateIp(a.address));
  } catch {
    return false;
  }
}

async function checkTarget(url) {
  if (url.protocol !== "http:" && url.protocol !== "https:") return "Only http and https are supported.";
  if (!hostAllowed(url.hostname)) return `Host not allowed: ${url.hostname}`;
  if (!(await resolvesPublic(url.hostname))) return `Host doesn't resolve to a public address: ${url.hostname}`;
  return null;
}

// ---- Tiny cookie jar so sessions survive between pages (in memory only,
// forgotten when the proxy stops).
// Hosted: one jar per visitor (by IP) so people sharing the key don't share logins.
const jars = new Map(); // client -> Map(domain -> Map(name -> value))
function jarFor(client) {
  if (!jars.has(client)) jars.set(client, new Map());
  return jars.get(client);
}
function storeCookies(jar, url, setCookies) {
  for (const sc of setCookies) {
    const [pair, ...attrs] = sc.split(";");
    const eq = pair.indexOf("=");
    if (eq < 1) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    let domain = url.hostname;
    let expired = false;
    for (const a of attrs) {
      const [k, v = ""] = a.split("=").map((s) => s.trim());
      if (/^domain$/i.test(k) && v) {
        const d = v.replace(/^\./, "").toLowerCase();
        if (url.hostname === d || url.hostname.endsWith("." + d)) domain = d;
      }
      if (/^max-age$/i.test(k) && Number(v) <= 0) expired = true;
      if (/^expires$/i.test(k) && Date.parse(v) < Date.now()) expired = true;
    }
    if (!jar.has(domain)) jar.set(domain, new Map());
    if (expired) jar.get(domain).delete(name);
    else jar.get(domain).set(name, value);
  }
}
function cookieHeader(jar, url) {
  const out = [];
  for (const [domain, cookies] of jar) {
    if (url.hostname === domain || url.hostname.endsWith("." + domain)) {
      for (const [k, v] of cookies) out.push(k + "=" + v);
    }
  }
  return out.join("; ");
}

// ---- Request log, exposed at /__log for the viewer UI.
const log = [];
function record(entry) {
  log.unshift({ ...entry, at: new Date().toISOString() });
  if (log.length > 300) log.pop();
}

if (HOSTED) app.set("trust proxy", 1); // hosts like Render sit behind a load balancer

// Everything private (the viewer, the log, the proxy itself) is on this router:
// mounted at "/" on your own computer, or at "/k/<key>" when hosted.
const r = express.Router();
r.use(express.static(path.join(__dirname, "public")));
r.get("/__log", (_req, res) => res.json(log));
// Lets the Enrus site check that its saved key is right.
r.get("/__check", (_req, res) => {
  res.set("access-control-allow-origin", "*");
  res.json({ ok: true });
});

// Lets a page on another origin (like the Enrus site) check the proxy is
// running and list the allowed sites. Nothing private in here.
app.get("/__info", (_req, res) => {
  res.set("access-control-allow-origin", "*");
  res.set("access-control-allow-private-network", "true");
  res.json({ ok: true, name: "proxy-browser", allowed: ALLOWED_HOSTS, hosted: HOSTED, passes: HOSTED && !!TURNSTILE_SECRET });
});
app.options("/__info", (_req, res) => {
  res.set("access-control-allow-origin", "*");
  res.set("access-control-allow-private-network", "true");
  res.sendStatus(204);
});

// Build the target URL. Normal links use ?url=. GET forms use ?__target= plus
// their own fields, which get folded back into the target's query string.
function targetFromQuery(query) {
  if (typeof query.url === "string" && query.url) return new URL(query.url);
  if (typeof query.__target === "string" && query.__target) {
    const t = new URL(query.__target);
    for (const [k, v] of Object.entries(query)) {
      if (k === "__target") continue;
      for (const one of [].concat(v)) t.searchParams.append(k, String(one));
    }
    return t;
  }
  return null;
}

// Follow redirects by hand so every hop is checked again.
// (redirect: "follow" would happily follow a redirect to a blocked address.)
async function fetchChecked(target, { method, headers, body, jar }) {
  let url = target;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const cookie = cookieHeader(jar, url);
    const h = { ...headers };
    if (cookie) h.cookie = cookie;
    const res = await fetch(url, { method, headers: h, body, redirect: "manual" });
    const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    if (setCookies.length) storeCookies(jar, url, setCookies);
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      const next = new URL(loc, url);
      const problem = await checkTarget(next);
      if (problem) {
        const err = new Error("Redirect blocked — " + problem);
        err.status = 403;
        throw err;
      }
      // 301/302/303 turn a form POST into a normal GET
      if (res.status !== 307 && res.status !== 308) { method = "GET"; body = undefined; }
      url = next;
      continue;
    }
    return { res, finalUrl: url.href };
  }
  const err = new Error("Too many redirects.");
  err.status = 508;
  throw err;
}

async function proxy(req, res) {
  let target;
  try {
    target = targetFromQuery(req.query);
  } catch {
    return res.status(400).send("Not a valid URL.");
  }
  if (!target) return res.status(400).send("Missing ?url=");

  const problem = await checkTarget(target);
  if (problem) {
    record({ url: target.href, status: 403, note: problem });
    return res.status(403).send(problem);
  }

  const headers = {
    // Pass on the visiting browser's own User-Agent (it is a real browser
    // request, relayed), and say that it came through this proxy.
    "user-agent": req.headers["user-agent"] || "proxy-browser/1.1 (+local debugging tool)",
    via: "1.1 proxy-browser",
    accept: req.headers.accept || "*/*",
    "accept-language": req.headers["accept-language"] || "en",
  };
  let body;
  if (req.method !== "GET" && req.method !== "HEAD") {
    if (req.headers["content-type"]) headers["content-type"] = req.headers["content-type"];
    body = Buffer.isBuffer(req.body) && req.body.length ? req.body : undefined;
    headers.origin = target.origin;
    headers.referer = target.origin + "/";
  }

  let upstream, finalUrl;
  try {
    ({ res: upstream, finalUrl } = await fetchChecked(target, { method: req.method, headers, body, jar: jarFor(HOSTED ? req.ip : "local") }));
  } catch (err) {
    const status = err.status || 502;
    // Node's fetch only says "fetch failed"; the real reason is in err.cause.
    const c = err.cause;
    const why = c ? [c.code, c.message].filter(Boolean).join(" ") : "";
    const msg = err.message + (why && why !== err.message ? " (" + why + ")" : "");
    record({ url: target.href, status, note: msg });
    console.error("[proxy] " + status + " " + target.href + " — " + msg);
    return res.status(status).send((status === 502 ? "Upstream fetch failed: " : "") + msg);
  }

  const type =
    upstream.headers.get("content-type") || "application/octet-stream";

  record({
    url: target.href,
    finalUrl,
    status: upstream.status,
    type,
    method: req.method,
  });

  res.status(upstream.status);
  res.set("content-type", type);
  res.set("cache-control", "no-store");
  res.set("x-proxy-final-url", finalUrl);

  if (type.includes("text/html")) {
    const html = await upstream.text();
    return res.send(rewriteHtml(html, finalUrl, req.baseUrl || ""));
  }
  if (type.includes("text/css")) {
    const css = await upstream.text();
    return res.send(rewriteCss(css, finalUrl, req.baseUrl || ""));
  }

  const buf = Buffer.from(await upstream.arrayBuffer());
  res.send(buf);
}

// ---- Search: Enrus asks here and shows the results as its own list.
// Engines are tried in order; one that fails (e.g. DuckDuckGo blocks cloud
// servers) is skipped for 10 minutes so searches stay fast.
const SEARCH_ENGINES = [
  {
    name: "DuckDuckGo",
    url: (q) => "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(q),
    parse: (doc) => [...doc.querySelectorAll(".result")].map((r) => {
      const a = r.querySelector("a.result__a");
      if (!a) return null;
      let href = a.getAttribute("href") || "";
      try {
        const u = new URL(href, "https://duckduckgo.com");
        if (u.searchParams.get("uddg")) href = u.searchParams.get("uddg");
        else href = u.href;
      } catch { return null; }
      if (/duckduckgo\.com\/y\.js/.test(href)) return null; // ads
      const sn = r.querySelector(".result__snippet");
      return { title: a.textContent.trim(), url: href, snippet: sn ? sn.textContent.trim() : "" };
    }),
  },
  {
    name: "Bing",
    url: (q) => "https://www.bing.com/search?q=" + encodeURIComponent(q) + "&setlang=en",
    parse: (doc) => [...doc.querySelectorAll("li.b_algo")].map((r) => {
      const a = r.querySelector("h2 a");
      if (!a) return null;
      let href = a.getAttribute("href") || "";
      try {
        const u = new URL(href, "https://www.bing.com");
        // bing.com/ck/a?...&u=a1<base64url of the real address>
        const enc = u.hostname.endsWith("bing.com") && u.searchParams.get("u");
        if (enc && enc.startsWith("a1")) href = Buffer.from(enc.slice(2), "base64url").toString("utf8");
        else href = u.href;
      } catch { return null; }
      const sn = r.querySelector(".b_caption p, .b_lineclamp2, .b_lineclamp3, .b_paractl");
      return { title: a.textContent.trim(), url: href, snippet: sn ? sn.textContent.trim() : "" };
    }),
  },
  {
    name: "Brave",
    url: (q) => "https://search.brave.com/search?q=" + encodeURIComponent(q) + "&source=web",
    parse: (doc) => [...doc.querySelectorAll('[data-type="web"]')].map((r) => {
      const a = r.querySelector("a[href^='http']");
      if (!a) return null;
      const t = r.querySelector(".title, .search-snippet-title") || a;
      const sn = r.querySelector(".snippet-description, .generic-snippet, .description");
      return { title: t.textContent.trim(), url: a.getAttribute("href"), snippet: sn ? sn.textContent.trim() : "" };
    }),
  },
];
const engineDownUntil = new Map();

r.get("/__search", async (req, res) => {
  res.set("access-control-allow-origin", "*");
  res.set("cache-control", "no-store");
  const q = String(req.query.q || "").trim().slice(0, 300);
  if (!q) return res.status(400).json({ ok: false, error: "empty search" });
  const tried = [];
  for (const eng of SEARCH_ENGINES) {
    if ((engineDownUntil.get(eng.name) || 0) > Date.now()) { tried.push(eng.name + ": skipped (recently failed)"); continue; }
    try {
      const resp = await fetch(eng.url(q), {
        headers: {
          "user-agent": req.headers["user-agent"] || "Mozilla/5.0",
          accept: "text/html,application/xhtml+xml",
          "accept-language": req.headers["accept-language"] || "en",
        },
        signal: AbortSignal.timeout(6000),
      });
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      const html = await resp.text();
      const doc = new JSDOM(html).window.document;
      const seen = new Set();
      const results = eng.parse(doc).filter((x) => {
        if (!x || !x.title || !/^https?:\/\//i.test(x.url) || seen.has(x.url)) return false;
        seen.add(x.url);
        return true;
      }).slice(0, 20);
      if (!results.length) throw new Error("no results found on the page (blocked or a captcha?)");
      record({ url: eng.url(q), status: 200, note: "search via " + eng.name });
      return res.json({ ok: true, engine: eng.name, query: q, results });
    } catch (e) {
      const why = (e.cause && e.cause.code) || e.message;
      tried.push(eng.name + ": " + why);
      engineDownUntil.set(eng.name, Date.now() + 10 * 60 * 1000);
    }
  }
  console.error("[search] all engines failed: " + tried.join(" | "));
  res.status(502).json({ ok: false, error: "No search engine answered", tried });
});

// ---- Can the proxy load this page? Enrus asks before opening a game through
// the proxy, and opens it directly instead if the answer is no. Cached 30 min.
const probeCache = new Map(); // url -> { ok, at }
r.get("/__probe", async (req, res) => {
  res.set("access-control-allow-origin", "*");
  res.set("cache-control", "no-store");
  let target;
  try { target = new URL(String(req.query.url || "")); } catch { return res.json({ ok: false, why: "bad url" }); }
  const hit = probeCache.get(target.href);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return res.json({ ok: hit.ok, why: hit.why, cached: true });
  let ok = false, why = "";
  const problem = await checkTarget(target);
  if (problem) why = problem;
  else {
    try {
      const resp = await fetch(target, {
        headers: { "user-agent": req.headers["user-agent"] || "Mozilla/5.0", accept: "text/html,*/*" },
        redirect: "follow",
        signal: AbortSignal.timeout(8000),
      });
      const type = resp.headers.get("content-type") || "";
      const text = type.includes("text/html") ? await resp.text() : "";
      // Cloudflare/bot-check pages come back as 403/503 or with these markers
      const challenge = /cf-chl|challenge-platform|Just a moment\.\.\.|Attention Required/i.test(text);
      ok = resp.ok && !challenge;
      why = ok ? "" : challenge ? "bot check" : "HTTP " + resp.status;
    } catch (e) {
      why = (e.cause && e.cause.code) || e.message;
    }
  }
  probeCache.set(target.href, { ok, why, at: Date.now() });
  if (probeCache.size > 2000) probeCache.clear();
  res.json({ ok, why });
});

r.get("/p", proxy);
// Forms that send data (logins, comments, search boxes that POST)
r.post("/p", express.raw({ type: () => true, limit: "20mb" }), proxy);
r.put("/p", express.raw({ type: () => true, limit: "20mb" }), proxy);
r.delete("/p", express.raw({ type: () => true, limit: "20mb" }), proxy);

if (HOSTED) {
  // Your site asks for a pass here (after the Turnstile check).
  const passCors = (req, res) => {
    const origin = String(req.headers.origin || "").replace(/\/$/, "");
    if (SITE_ORIGINS.includes(origin)) {
      res.set("access-control-allow-origin", origin);
      res.set("vary", "Origin");
      res.set("access-control-allow-headers", "content-type");
      res.set("access-control-allow-methods", "POST, OPTIONS");
    }
    return SITE_ORIGINS.includes(origin);
  };
  app.options("/__pass", (req, res) => { passCors(req, res); res.sendStatus(204); });
  app.post("/__pass", express.json({ limit: "10kb" }), async (req, res) => {
    if (!passCors(req, res)) return res.status(403).json({ ok: false, error: "not allowed from this site" });
    if (!TURNSTILE_SECRET) return res.status(503).json({ ok: false, error: "passes aren't set up (no TURNSTILE_SECRET)" });
    if (overLimit("pass:" + req.ip, 20)) return res.status(429).json({ ok: false, error: "too many tries, wait a minute" });
    const token = req.body && typeof req.body.token === "string" ? req.body.token : "";
    if (!token) return res.status(400).json({ ok: false, error: "missing token" });
    try {
      const form = new URLSearchParams({ secret: TURNSTILE_SECRET, response: token, remoteip: req.ip || "" });
      const v = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
      const data = await v.json();
      if (!data.success) return res.status(403).json({ ok: false, error: "human check failed" });
      if (data.hostname && !SITE_HOSTNAMES.includes(data.hostname)) {
        return res.status(403).json({ ok: false, error: "check came from another site" });
      }
      return res.json({ ok: true, ...makePass() });
    } catch (e) {
      return res.status(502).json({ ok: false, error: "couldn't reach Cloudflare to check" });
    }
  });

  app.use("/k/:key", (req, res, next) => {
    if (!keyOk(req.params.key)) {
      res.set("access-control-allow-origin", "*");
      return res.status(401).send("Wrong key, or your pass has expired.");
    }
    if (!sameText(req.params.key, KEY) && overLimit(req.ip, RATE_PER_MIN)) {
      return res.status(429).send("Slow down — too many requests. Try again in a minute.");
    }
    next();
  }, r);
  app.get("/", (_req, res) => res.type("text").send("proxy-browser is running. Open /k/<your key>/ to use it."));
} else {
  app.use("/", r);
}

// Safety net: a page asked for "/something" on the proxy itself (a URL built
// by its own scripts that the shim missed). Work out which site it meant from
// the page that asked (the Referer) and send it to the right place.
app.use((req, res, next) => {
  const ref = req.headers.referer;
  if (!ref) return next();
  let base;
  let fallbackPrefix = "";
  try {
    const rf = new URL(ref);
    if (HOSTED) {
      const m = /^\/k\/([^/]+)\/p$/.exec(rf.pathname);
      if (!m || !keyOk(m[1])) return next();
      fallbackPrefix = "/k/" + m[1];
    } else if (rf.pathname !== "/p") {
      return next();
    }
    const q = rf.searchParams;
    base = q.get("url") || q.get("__target");
    if (!base) return next();
  } catch {
    return next();
  }
  let real;
  try {
    real = new URL(req.originalUrl, base);
  } catch {
    return next();
  }
  res.redirect(307, fallbackPrefix + "/p?url=" + encodeURIComponent(real.href));
});

app.listen(PORT, HOST, () => {
  if (HOSTED) console.log(`Proxy browser running (hosted mode) on port ${PORT}. Use it at /k/<PROXY_KEY>/`);
  else console.log(`Proxy browser running at http://localhost:${PORT}`);
  console.log(`Allowed hosts: ${ALLOWED_HOSTS.includes("*") ? "any public website" : ALLOWED_HOSTS.join(", ")}`);
});
