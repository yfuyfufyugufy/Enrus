const addr = document.getElementById("addr");
const view = document.getElementById("view");
const status = document.getElementById("status");
const logPanel = document.getElementById("logPanel");
const logList = document.getElementById("logList");

// "" on your own computer, "/k/<key>" on a hosted proxy (taken from this page's address)
const PREFIX = (location.pathname.match(/^\/k\/[^/]+/) || [""])[0];

const history_ = [];
let cursor = -1;

function normalise(url) {
  url = url.trim();
  // Let people type "wikipedia.org" without the https://
  if (url && !/^[a-z][a-z0-9+.-]*:/i.test(url)) url = "https://" + url;
  return url;
}

function push(href) {
  if (history_[cursor] === href) return;
  history_.splice(cursor + 1);
  history_.push(href);
  cursor = history_.length - 1;
}

function show(url, pushIt = true) {
  let parsed;
  try {
    parsed = new URL(normalise(url));
  } catch {
    status.textContent = "That isn't a valid URL.";
    return;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    status.textContent = "Only http and https.";
    return;
  }

  const proxied = PREFIX + "/p?url=" + encodeURIComponent(parsed.href);
  view.src = proxied;
  addr.value = parsed.href;
  status.textContent = "Loading " + parsed.hostname + "…";

  if (pushIt) push(parsed.href);
  loadLog();
}

document.getElementById("go").onclick = () => show(addr.value);
addr.addEventListener("keydown", (e) => {
  if (e.key === "Enter") show(addr.value);
});

document.getElementById("back").onclick = () => {
  if (cursor > 0) {
    cursor -= 1;
    show(history_[cursor], false);
  }
};
document.getElementById("reload").onclick = () => {
  if (addr.value) show(addr.value, false);
};

// Work out which real page the frame is showing (links clicked inside it
// change the frame without going through show()).
function currentTarget() {
  try {
    const loc = view.contentWindow.location;
    if (loc.pathname !== PREFIX + "/p") return null;
    const q = new URLSearchParams(loc.search);
    if (q.get("url")) return q.get("url");
    if (q.get("__target")) {
      const t = new URL(q.get("__target"));
      for (const [k, v] of q) if (k !== "__target") t.searchParams.append(k, v);
      return t.href;
    }
  } catch {
    /* frame not readable */
  }
  return null;
}

view.addEventListener("load", () => {
  const now = currentTarget();
  if (now) {
    addr.value = now;
    push(now);
  }
  status.textContent = "Loaded — see the banner at the bottom of the frame.";
  loadLog();
});
view.addEventListener("error", () => {
  status.textContent = "The frame failed to load. Check the request log.";
});

document.getElementById("logToggle").onclick = () => {
  logPanel.classList.toggle("hidden");
  loadLog();
};
document.getElementById("logClose").onclick = () =>
  logPanel.classList.add("hidden");

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");

async function loadLog() {
  if (logPanel.classList.contains("hidden")) return;
  const rows = await fetch(PREFIX + "/__log")
    .then((r) => r.json())
    .catch(() => []);
  logList.innerHTML = "";
  for (const row of rows) {
    const li = document.createElement("li");
    li.className = row.status >= 400 ? "bad" : "";
    li.title = row.note || row.type || "";
    li.innerHTML = `<span class="code">${esc(row.status ?? "—")}</span>
      <span class="url">${esc(row.url)}</span>
      <span class="time">${new Date(row.at).toLocaleTimeString()}</span>`;
    logList.appendChild(li);
  }
}

show("https://developer.mozilla.org", true);
