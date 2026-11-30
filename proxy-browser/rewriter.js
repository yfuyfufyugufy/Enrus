import { JSDOM } from "jsdom";

// Where proxied links point. "" on your own computer; "/k/<key>" on a hosted
// proxy, so every link carries the access key. Set per page by rewriteHtml/rewriteCss.
let PREFIX = "";
let PROXY_PATH = "/p?url=";
function usePrefix(prefix) {
  PREFIX = prefix || "";
  PROXY_PATH = PREFIX + "/p?url=";
}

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
export function rewriteCss(css, base, prefix) {
  if (prefix !== undefined) usePrefix(prefix);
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


// Runs first inside every proxied page: sends URLs that the page's own scripts
// build (fetch, XHR, new images/scripts, window.open, history) through the proxy
// too, resolving them against the REAL page address, not the proxy's.
function shimScript(baseUrl, proxyPath) {
  return `(function(){
  var BASE=${JSON.stringify(baseUrl)},P=${JSON.stringify(proxyPath)};
  function rw(u){
    try{
      if(u==null)return u;
      var s=String(u);
      if(!s||s.indexOf(P)===0||/^(data|blob|javascript|about|mailto|tel):/i.test(s))return u;
      var a=new URL(s,BASE);
      if(a.protocol!=='http:'&&a.protocol!=='https:')return u;
      if(a.origin===location.origin&&a.pathname.slice(-2)==='/p')return u;
      return P+encodeURIComponent(a.href);
    }catch(e){return u;}
  }
  var f=window.fetch;
  if(f)window.fetch=function(i,o){
    try{
      if(typeof i==='string'||i instanceof URL)i=rw(i);
      else if(i&&i.url)i=new Request(rw(i.url),i);
    }catch(e){}
    return f.call(this,i,o);
  };
  var xo=XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open=function(m,u){arguments[1]=rw(u);return xo.apply(this,arguments);};
  var wo=window.open;
  window.open=function(u){if(u)arguments[0]=rw(u);return wo.apply(this,arguments);};
  ['pushState','replaceState'].forEach(function(k){
    var o=history[k];
    history[k]=function(s,t,u){if(u!=null)arguments[2]=rw(u);return o.apply(this,arguments);};
  });
  [[window.HTMLImageElement,'src'],[window.HTMLScriptElement,'src'],[window.HTMLIFrameElement,'src'],
   [window.HTMLLinkElement,'href'],[window.HTMLSourceElement,'src'],[window.HTMLMediaElement,'src'],
   [window.HTMLFormElement,'action'],[window.HTMLAnchorElement,'href']].forEach(function(p){
    if(!p[0])return;
    var d=Object.getOwnPropertyDescriptor(p[0].prototype,p[1]);
    if(!d||!d.set)return;
    Object.defineProperty(p[0].prototype,p[1],{get:d.get,set:function(v){d.set.call(this,rw(v));},configurable:true,enumerable:d.enumerable});
  });
  var sa=Element.prototype.setAttribute;
  Element.prototype.setAttribute=function(n,v){
    var l=String(n).toLowerCase();
    if((l==='src'||l==='href'||l==='action'||l==='poster')&&typeof v==='string')v=rw(v);
    return sa.call(this,n,v);
  };
  if(navigator.sendBeacon){var sb=navigator.sendBeacon.bind(navigator);navigator.sendBeacon=function(u,d){return sb(rw(u),d);};}
})();`;
}

export function rewriteHtml(html, finalUrl, prefix) {
  usePrefix(prefix);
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
    form.setAttribute("action", PREFIX + "/p");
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

  // The script shim must run before the page's own scripts.
  const shimEl = document.createElement("script");
  shimEl.textContent = shimScript(baseUrl, PROXY_PATH);
  let head = document.head;
  if (!head) {
    head = document.createElement("head");
    document.documentElement.insertBefore(head, document.documentElement.firstChild);
  }
  head.insertBefore(shimEl, head.firstChild);

  // CSP would block the shim (and the rewritten URLs) — drop CSP meta tags.
  for (const m of document.querySelectorAll('meta[http-equiv]')) {
    if (/content-security-policy/i.test(m.getAttribute("http-equiv"))) m.remove();
  }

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
