=====================================================================
PROXY BROWSER — SETUP AND FULL SOURCE
A local, honest fetch-and-rewrite proxy. No service worker, no
disguise layer. For debugging, regional rendering checks, and
request inspection on your own machine.
=====================================================================

CONTENTS
  0. What this is / what it deliberately is not
  1. Requirements
  2. Folder layout
  3. The files
  4. Run it
  5. Add hosts to the allowlist
  6. Known limits
  7. Troubleshooting
  8. Security notes
  9. Changes from the original guide
 10. "All sites" mode (current default)
 11. Hosting it (no install on any computer)
 12. Letting your site's visitors use it (Turnstile passes)

=====================================================================
0. WHAT THIS IS / WHAT IT DELIBERATELY IS NOT
=====================================================================

This is a server-side proxy: your local Node process fetches the
target page, rewrites its URLs so links stay inside the proxy, and
serves that to an iframe in the browser UI. A request log shows every
fetch it made.

It does NOT include:
  - a service worker that hijacks navigation
  - tab title / favicon disguise
  - a decoy tab, exit key, or auto-cover behaviour
  - an encrypted transport channel
  - a hidden second endpoint
  - User-Agent spoofing

Every proxied page carries a visible banner saying what it is, and
the User-Agent identifies the tool honestly. Those are the point:
the traffic tells the truth about itself.

=====================================================================
1. REQUIREMENTS
=====================================================================

  - Node.js 20 or newer (needs built-in fetch)  (check: node --version)
  - npm
  - A terminal
  - Hearty appetite for pages that build URLs in JavaScript, which
    will break (see section 6)

=====================================================================
=====================================================================
2. FOLDER LAYOUT
=====================================================================

  proxy-browser/
    package.json
    server.js
    rewriter.js
    public/
      index.html
      app.js
      style.css
    README.txt

=====================================================================
3. THE FILES
=====================================================================

All files are already in this folder. Edit ALLOWED_HOSTS in server.js
to choose which sites it may fetch.

=====================================================================
4. RUN IT
=====================================================================

EASIEST (Mac, no Terminal): download Enrus-Proxy-Mac.zip (the Download
  installer button in the Enrus browser), open it, double-click
  "Enrus Proxy", press Install. It downloads Node.js too if you don't have
  it (checksum-verified), and the proxy then starts at every login.
  First time only, if macOS blocks it: System Settings > Privacy &
  Security > Open Anyway. See mac-app/BUILD.txt to rebuild the app.

ALSO EASY (Mac, Terminal): install once, starts by itself at every login
  Paste into Terminal:
    curl -fsSL https://raw.githubusercontent.com/yfuyfufyugufy/Enrus/main/proxy-browser/install-mac.sh | bash
  It installs to ~/enrus-proxy and runs as a login item (launchd).
  Restart it after editing server.js:
    launchctl kickstart -k gui/$(id -u)/com.enrus.proxy-browser
  Remove it:
    bash ~/enrus-proxy/uninstall-mac.sh

BY HAND (any computer):

  cd proxy-browser
  npm install
  npm start

Then open http://localhost:3000 in your browser.

The address bar starts on developer.mozilla.org because that host is
already in the allowlist. You can type addresses with or without
https://. Click "Log" to watch requests come in.

=====================================================================
5. ADD HOSTS TO THE ALLOWLIST
=====================================================================

Open server.js and edit:

  const ALLOWED_HOSTS = [
    "example.com",
    "wikipedia.org",
    "developer.mozilla.org",
    "news.ycombinator.com",
  ];

Add bare domains, no scheme and no www:

  "github.com",        matches github.com and gist.github.com
  "news.bbc.co.uk",    matches that host and its subdomains

Subdomains are matched automatically, so "github.com" covers
"api.github.com" too. Restart the server after editing.

Leave BLOCKED_HOSTS and the raw-IP check alone. They are what stops
  /p?url=http://169.254.169.254/latest/meta-data/
from reading cloud instance credentials.

=====================================================================
6. KNOWN LIMITS
=====================================================================

JAVASCRIPT-BUILT URLS WILL BREAK.
Pages that construct URLs at runtime with fetch, XMLHttpRequest, or
window.location produce URLs the rewriter never sees. Those requests
escape to the real origin or fail. Fixing this properly means
injecting a script into the proxied page to intercept those calls —
that is a different project and deliberately not included here.

Search boxes and other GET forms DO work: the rewriter sends the
target in a hidden field and the server folds the form fields back
into the real URL.

Other limits:
  - POST forms (logins, comments) are not proxied.
  - No cookie jar. Sessions usually will not survive past the first
    request, so login flows break.
  - Sites that block non-browser User-Agents will block you. This
    tool identifies itself honestly instead of pretending otherwise.
  - WebSockets are not proxied.
  - Source maps, service workers, and web workers inside proxied
    pages will misbehave or fail.

=====================================================================
7. TROUBLESHOOTING
=====================================================================

"SyntaxError: Cannot use import statement outside a module"
  -> package.json is missing "type": "module".

"Host not on the allowlist"
  -> Add the domain to ALLOWED_HOSTS in server.js and restart.

Blank white frame
  -> Open the Log panel. A 403 means the host is not allowed. A 502
     means the upstream fetch failed. A 200 with a blank page usually
     means the site needs JavaScript to render.

Links inside the frame do nothing
  -> Some pages write URLs via JavaScript. See section 6.

Port 3000 already in use
  -> PORT=4000 npm start

npm install fails behind a proxy or firewall
  -> Check your npm registry config: npm config get registry

=====================================================================
8. SECURITY NOTES
=====================================================================

This server fetches URLs on request. That is exactly the shape of an
SSRF vulnerability if it is exposed.

  - Run it on localhost only. Do not bind it to a public interface.
  - Do not deploy it to a VPS with the allowlist widened to "*".
  - Keep the allowlist narrow.
  - Keep BLOCKED_HOSTS and the raw-IP rejection.
  - If you ever need it reachable remotely, put authentication in
    front of it first — there is none in this code.

The tool is meant to run on your machine, for your own debugging, and
to say plainly what it is while doing it.
=====================================================================
=====================================================================
10. "ALL SITES" MODE (current default)
=====================================================================

ALLOWED_HOSTS is now ["*"]: any public website. To lock it down again,
replace it with a list of domains and restart.

What still keeps it safe:
  - It only listens on 127.0.0.1, so other computers can't use it.
  - Raw IPs, localhost, *.local / *.internal / *.lan, bare names like
    "router", and BLOCKED_HOSTS are always refused.
  - Every site name is looked up first, and anything that points at a
    private address (127.x, 10.x, 172.16-31.x, 192.168.x, 169.254.x,
    100.64-127.x, IPv6 private/link-local) is refused — so a public
    name can't be used to reach your router or your own computer.
  - The same checks run again on every redirect.

What changed to make more sites work:
  - The visiting browser's own User-Agent is passed on (plus a
    "Via: 1.1 proxy-browser" header) instead of the tool's name, because
    many sites refuse unknown programs.
  - POST/PUT/DELETE forms are proxied (logins, comments).
  - A small in-memory cookie jar keeps sessions between pages. It is
    forgotten when the proxy stops. Don't log into anything sensitive
    through it.
  - A script shim at the top of every page sends fetch/XHR, images and
    scripts added later, window.open and history changes through the
    proxy. CSP meta tags are removed so the shim can run.
  - A Referer-based fallback catches any URL the shim missed (like
    location.href = "/page") and sends it to the right site.

Still won't work well: WebSockets (live chat, multiplayer games), video
sites that stream with signed/encrypted URLs (e.g. YouTube), Google
sign-in and other heavy anti-bot logins, and sites that check where
their scripts are running from.

=====================================================================
9. CHANGES FROM THE ORIGINAL GUIDE
=====================================================================

  - The server listens on 127.0.0.1 only (the guide's app.listen(PORT)
    listened on every network interface, against its own section 8).
  - Redirects are followed by hand and every hop is checked against
    the allowlist and BLOCKED_HOSTS. With redirect: "follow", an
    allowed site could redirect the proxy to 169.254.169.254 or
    localhost and skip the checks.
  - Raw IPv6 addresses are rejected too, not only raw IPv4.
  - External .css files are rewritten (url(...) and @import), not
    passed through, so their images and fonts stay in the proxy.
  - mailto:, javascript:, tel: and other non-web links are left alone.
  - <base href> is honoured when resolving links, then removed.
  - GET forms (search boxes) work.
  - The address bar follows links you click inside the frame, and
    Back works for them.
  - The starting URL and placeholder were markdown links
    ("[developer.mozilla.org](https://...)"), which are not valid
    URLs. Fixed to https://developer.mozilla.org.
  - Log entries are HTML-escaped properly.
  - GET /__info returns { ok, name, allowed } with CORS open, so another
    page (the Enrus site's browser) can check the proxy is running and
    list the allowed sites. It exposes nothing beyond the allowlist.
  - Each proxied page posts its own URL to the parent frame
    ({ type: "proxy-browser:location", url, title }) so an embedding app
    can keep its address bar in sync. It is read-only: it does not
    intercept fetch/XHR or change the page.

Note: the viewer iframe uses allow-scripts + allow-same-origin, and the
proxied pages are served from the same origin as the viewer. That means
a proxied page's scripts can reach the viewer page. That is fine for a
local debugging tool on allowlisted sites, but it is one more reason to
keep the allowlist narrow.

=====================================================================
11. HOSTING IT (NO INSTALL ON ANY COMPUTER)
=====================================================================

Run the same server on a host instead of your own computer, and the
Enrus browser works anywhere with nothing installed.

Hosted mode turns on when PROXY_KEY is set (16+ characters; only
letters, digits, - and _ are used). Then:
  - it listens publicly (0.0.0.0) instead of 127.0.0.1
  - everything lives under /k/<PROXY_KEY>/ — no key, no proxy
    (the viewer is at https://YOUR-HOST/k/<PROXY_KEY>/)
  - each visitor (by IP) gets their own cookie jar
  - the private-network guard still applies (no 169.254.x metadata,
    no private ranges), checked on every redirect too

Render (free tier):
  1. render.com > New > Blueprint > pick this repo (render.yaml is at
     the repo root). It creates "enrus-proxy" with a random PROXY_KEY.
  2. Copy the service address (https://enrus-proxy-xxxx.onrender.com)
     and PROXY_KEY (service > Environment).
  3. Enrus browser > status pill > "Or use a hosted proxy" > paste both.
  Free services sleep when idle; the first page after a while can take
  up to a minute while it wakes up.

Things to know:
  - Anyone with the key can use it, and it costs the host's bandwidth.
    Don't post the key. Change PROXY_KEY to lock everyone out.
  - Whoever runs the host can see the traffic. That's you here, but
    the host company can too. Don't log into anything important.
  - Hosts have rules about running proxies; heavy use can get the
    service suspended.

=====================================================================
12. LETTING YOUR SITE'S VISITORS USE IT (TURNSTILE PASSES)
=====================================================================

So people on the Enrus site can use the hosted proxy without a key,
while nobody can just take the proxy address and use it elsewhere:

  1. The Enrus page runs a Cloudflare Turnstile check (usually silent).
  2. It sends the Turnstile token to POST /__pass. The proxy only
     answers pages from SITE_ORIGINS, checks the token with Cloudflare
     (and that it came from your site's hostname), and returns a pass.
  3. The pass is used in place of the key (/k/<pass>/...). It's signed
     with a secret made from PROXY_KEY and expires after PASS_HOURS.

Settings (Render > Environment):
  TURNSTILE_SECRET  the widget's secret key (required for passes)
  SITE_ORIGINS      sites allowed to ask for passes
                    (default https://yfuyfufyugufy.github.io)
  PASS_HOURS        how long a pass lasts (default 6)
  RATE_PER_MIN      requests per visitor per minute (default 600;
                    your own PROXY_KEY isn't limited)

The Turnstile site key (public) is in index.html (PB_SHARED).
Changing PROXY_KEY cancels every pass at once.
