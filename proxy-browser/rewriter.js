import { JSDOM } from "jsdom";

const PROXY_PATH = "/p?url=";

export function toProxy(target, base) {
  try {
    const abs = new URL(target, base);
    // Leave non-web schemes alone (mailto:, javascript:, data:, blob:, tel: ...)
    if (abs.protocol !== "http:" && abs.protocol !== "https:") return null;
    return PROXY_PATH + encodeURIComponent(abs.href);
  } catch {
    return null;
  }
}

// Rewrite anything that would otherwise escape back to the open web.
const URL_ATTRS = {
  a: ["href"],
  area: ["href"],
  link: ["href"],
  img: ["src", "srcset"],
  script: ["src"],
  iframe: ["src"],
  frame: ["src"],
  embed: ["src"],
  source: ["src", "srcset"],
  video: ["src", "poster"],
  audio: ["src"],
  track: ["src"],
  input: ["src"],
  form: ["action"],
  object: ["data"],
};

function rewriteSrcset(value, base) {
  return value
    .split(",")
    .map((part) => {
      const [url, ...rest] = part.trim().split(/\s+/);
      const proxied = toProxy(url, base);
      return proxied ? [proxied, ...rest].join(" ") : part.trim();
    })
    .join(", ");
}

// Rewrite url(...) and @import "..." in CSS. Used for <style>, style="", and .css files.
export function rewriteCss(css, base) {
  return css
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (m, q, url) => {
      if (url.startsWith("data:") || url.startsWith("blob:") || url.startsWith("#")) return m;
      const proxied = toProxy(url.trim(), base);
      return proxied ? `url(${q}${proxied}${q})` : m;
    })
    .replace(/@import\s+(['"])([^'"]+)\1/gi, (m, q, url) => {
      const proxied = toProxy(url, base);
      return proxied ? `@import ${q}${proxied}${q}` : m;
    });
}

export function rewriteHtml(html, finalUrl) {
  const dom = new JSDOM(html, { url: finalUrl });
  const { document } = dom.window;
  // Resolve against <base href> if the page has one (it is removed further down).
  const baseUrl = document.baseURI || finalUrl;

  for (const [tag, attrs] of Object.entries(URL_ATTRS)) {
    for (const el of document.querySelectorAll(tag)) {
      for (const attr of attrs) {
        const val = el.getAttribute(attr);
        if (!val) continue;
        if (attr === "srcset") {
          el.setAttribute(attr, rewriteSrcset(val, baseUrl));
        } else {
          const proxied = toProxy(val, baseUrl);
          if (proxied) el.setAttribute(attr, proxied);
        }
      }
    }
  }

  // GET forms: the browser throws away the query string in "action" and replaces
  // it with the form fields, which would lose ?url=. Send the target in a hidden
  // field instead; the server folds the other fields back into the target URL.
  for (const form of document.querySelectorAll("form")) {
    const method = (form.getAttribute("method") || "get").toLowerCase();
    if (method !== "get") continue;
    let target;
    try {
      target = new URL(form.getAttribute("action") ? decodeProxied(form.getAttribute("action")) : baseUrl, baseUrl);
    } catch {
      continue;
    }
    form.setAttribute("action", "/p");
    const hidden = document.createElement("input");
    hidden.type = "hidden";
    hidden.name = "__target";
    hidden.value = target.origin + target.pathname;
    form.insertBefore(hidden, form.firstChild);
  }

  for (const style of document.querySelectorAll("style")) {
    style.textContent = rewriteCss(style.textContent, baseUrl);
  }
  for (const el of document.querySelectorAll("[style]")) {
    el.setAttribute("style", rewriteCss(el.getAttribute("style"), baseUrl));
  }

  // SRI and crossorigin no longer match rewritten URLs — drop them.
  for (const el of document.querySelectorAll("[integrity]")) el.removeAttribute("integrity");
  for (const el of document.querySelectorAll("[crossorigin]")) el.removeAttribute("crossorigin");

  // <base> would send relative URLs back to the origin site.
  for (const base of document.querySelectorAll("base")) base.remove();

  // A note the user can always see.
  const banner = document.createElement("div");
  banner.setAttribute(
    "style",
    "position:fixed;z-index:2147483647;left:0;right:0;bottom:0;padding:6px 10px;" +
      "font:12px/1.4 system-ui,sans-serif;background:#111;color:#eee;opacity:.92;" +
      "border-top:1px solid #333"
  );
  banner.textContent = `Proxied view of ${finalUrl} — this page is fetched and rewritten by your local proxy.`;
  document.body?.appendChild(banner);

  // If this page is shown inside another app's frame (e.g. Enrus), tell it which
  // page this is so its address bar can follow clicked links. Read-only: it
  // doesn't intercept or change anything on the page.
  const where = document.createElement("script");
  where.textContent =
    "try{if(parent!==window)parent.postMessage({type:'proxy-browser:location',url:" +
    JSON.stringify(finalUrl) + ",title:document.title},'*')}catch(e){}";
  document.body?.appendChild(where);

  return dom.serialize();
}

// "/p?url=https%3A..." -> "https://..." (used when a form action was already rewritten)
function decodeProxied(value) {
  if (value.startsWith(PROXY_PATH)) return decodeURIComponent(value.slice(PROXY_PATH.length));
  return value;
}
