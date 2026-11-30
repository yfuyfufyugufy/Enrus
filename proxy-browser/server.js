import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { rewriteHtml, rewriteCss } from "./rewriter.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3000;
const HOST = "127.0.0.1"; // localhost only — never bind this to a public interface
const MAX_REDIRECTS = 5;

// ---- Configure this. An open proxy is an SSRF foothold, so the
// ---- allowlist is mandatory, not optional.
const ALLOWED_HOSTS = [
  "example.com",
  "wikipedia.org",
  "developer.mozilla.org",
  "news.ycombinator.com",
];

// Hosts the proxy itself must never be able to reach.
const BLOCKED_HOSTS = [
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "169.254.169.254",
  "metadata.google.internal",
];

function hostAllowed(hostname) {
  hostname = hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
  if (BLOCKED_HOSTS.includes(hostname)) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) return false; // no raw IPv4
  if (hostname.includes(":")) return false; // no raw IPv6
  return ALLOWED_HOSTS.some(
    (d) => hostname === d || hostname.endsWith("." + d)
  );
}

// ---- Request log, exposed at /__log for the viewer UI.
const log = [];
function record(entry) {
  log.unshift({ ...entry, at: new Date().toISOString() });
  if (log.length > 200) log.pop();
}

app.use(express.static(path.join(__dirname, "public")));

app.get("/__log", (_req, res) => res.json(log));

// Lets a page on another origin (like the Enrus site) check the proxy is
// running and list the allowed sites. Nothing private in here.
app.get("/__info", (_req, res) => {
  res.set("access-control-allow-origin", "*");
  res.set("access-control-allow-private-network", "true");
  res.json({ ok: true, name: "proxy-browser", allowed: ALLOWED_HOSTS });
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

// Follow redirects by hand so every hop is checked against the allowlist.
// (redirect: "follow" would happily follow a redirect to a blocked address.)
async function fetchChecked(target, headers) {
  let url = target;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(url, { redirect: "manual", headers });
    const loc = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && loc) {
      const next = new URL(loc, url);
      if ((next.protocol !== "http:" && next.protocol !== "https:") || !hostAllowed(next.hostname)) {
        const err = new Error(`Redirect to a host that is not allowed: ${next.hostname}`);
        err.status = 403;
        throw err;
      }
      url = next;
      continue;
    }
    return { res, finalUrl: url.href };
  }
  const err = new Error("Too many redirects.");
  err.status = 508;
  throw err;
}

app.get("/p", async (req, res) => {
  let target;
  try {
    target = targetFromQuery(req.query);
  } catch {
    return res.status(400).send("Not a valid URL.");
  }
  if (!target) return res.status(400).send("Missing ?url=");

  if (target.protocol !== "http:" && target.protocol !== "https:") {
    return res.status(400).send("Only http and https are supported.");
  }
  if (!hostAllowed(target.hostname)) {
    record({ url: target.href, status: 403, note: "host not on allowlist" });
    return res.status(403).send(`Host not on the allowlist: ${target.hostname}`);
  }

  let upstream, finalUrl;
  try {
    ({ res: upstream, finalUrl } = await fetchChecked(target, {
      // Identify honestly. Do not impersonate a browser to dodge blocking.
      "user-agent": "my-proxy-browser/1.0 (+local debugging tool)",
      accept: req.headers.accept || "*/*",
      "accept-language": req.headers["accept-language"] || "en",
    }));
  } catch (err) {
    const status = err.status || 502;
    record({ url: target.href, status, note: String(err.message || err) });
    return res.status(status).send((status === 502 ? "Upstream fetch failed: " : "") + err.message);
  }

  const type =
    upstream.headers.get("content-type") || "application/octet-stream";

  record({
    url: target.href,
    finalUrl,
    status: upstream.status,
    type,
  });

  res.status(upstream.status);
  res.set("content-type", type);
  res.set("cache-control", "no-store");
  // Tell the viewer where we actually ended up (after redirects).
  res.set("x-proxy-final-url", finalUrl);

  if (type.includes("text/html")) {
    const html = await upstream.text();
    return res.send(rewriteHtml(html, finalUrl));
  }
  if (type.includes("text/css")) {
    const css = await upstream.text();
    return res.send(rewriteCss(css, finalUrl));
  }

  const buf = Buffer.from(await upstream.arrayBuffer());
  res.send(buf);
});

app.listen(PORT, HOST, () => {
  console.log(`Proxy browser running at http://localhost:${PORT}`);
  console.log(`Allowed hosts: ${ALLOWED_HOSTS.join(", ")}`);
});
