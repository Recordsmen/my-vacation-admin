/*
 * My Vacation — Admin dashboard (vanilla JS, zero build step).
 *
 * Product analytics (GA4 / Firebase Analytics) and crash health (Crashlytics →
 * BigQuery) for the app, read with the signed-in user's own Google token
 * (Google Identity Services token flow). No server, no keys in the page.
 *
 * Data loading lives in sources.js (loadReal → MODEL); this file owns filters,
 * sign-in, demo data and rendering. Demo mode fills the same MODEL from
 * demo-data.json so every card can be judged before real users exist.
 */

const cfg = window.MV_CONFIG;
const $ = (sel) => document.querySelector(sel);
const PREFS_KEY = "mv.admin.prefs.v1";
const TOKEN_KEY = "mv.admin.token.v1";

// ── State ─────────────────────────────────────────────────────────────────────

const prefs = Object.assign(
  { range: "7d", start: "", end: "", platform: "all", includeQa: false, demo: true, tab: "analytics" },
  readJson(localStorage, PREFS_KEY),
);
let auth = readJson(sessionStorage, TOKEN_KEY); // { token, exp, email } | null
if (auth && auth.exp < Date.now() + 60_000) auth = null;
let tokenClient = null;
let demoData = null;
let loadSeq = 0;

function readJson(storage, key) {
  try { return JSON.parse(storage.getItem(key)) || null; } catch { return null; }
}
function writeJson(storage, key, value) {
  try { value == null ? storage.removeItem(key) : storage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
}
const savePrefs = () => writeJson(localStorage, PREFS_KEY, prefs);

// ── Dates ─────────────────────────────────────────────────────────────────────

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };

// → { start, end } as YYYY-MM-DD plus the number of days.
function currentRange() {
  let start, end = iso(new Date());
  if (prefs.range === "today") start = end;
  else if (prefs.range === "30d") start = iso(daysAgo(29));
  else if (prefs.range === "custom" && prefs.start && prefs.end) {
    [start, end] = prefs.start <= prefs.end ? [prefs.start, prefs.end] : [prefs.end, prefs.start];
  } else start = iso(daysAgo(6));
  const days = Math.round((new Date(end) - new Date(start)) / 86_400_000) + 1;
  return { start, end, days };
}

// ── Formatting ────────────────────────────────────────────────────────────────

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nf = new Intl.NumberFormat("en");
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const fmt = (n) => (n >= 10_000 ? compact.format(n) : nf.format(Math.round(n)));
const pct = (a, b, digits = 0) => (b ? `${((a / b) * 100).toFixed(digits)}%` : "—");
const langNames = (() => { try { return new Intl.DisplayNames(["en"], { type: "language" }); } catch { return null; } })();

function human(key) {
  if (key === "(not set)") return "(not set)";
  const s = String(key).replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function language(code) {
  try { return langNames?.of(code) || code; } catch { return code; }
}
const regionNames = (() => { try { return new Intl.DisplayNames(["en"], { type: "region" }); } catch { return null; } })();
function regionName(code) {
  try { return regionNames?.of(code) || code; } catch { return code; }
}
// share_completed.target is a package id / iOS activity type, or "system".
const TARGETS = {
  "com.instagram.android": "Instagram", "com.burbn.instagram.shareextension": "Instagram",
  "com.whatsapp": "WhatsApp", "net.whatsapp.WhatsApp.ShareExtension": "WhatsApp",
  "org.telegram.messenger": "Telegram", "ph.telegra.Telegraph.Share": "Telegram",
  "com.google.android.apps.photos": "Google Photos",
  "com.apple.UIKit.activity.Message": "Messages", "com.apple.UIKit.activity.SaveToCameraRoll": "Save to Photos",
  "com.apple.UIKit.activity.AirDrop": "AirDrop", system: "System sheet",
};
const target = (id) => TARGETS[id] || id;
// Sums a map under new keys (e.g. both Instagram ids → "Instagram").
function regroup(obj, keyFn) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[keyFn(k)] = (out[keyFn(k)] || 0) + v;
  return out;
}
function relDate(isoStr) {
  const d = new Date(isoStr), days = Math.floor((Date.now() - d) / 86_400_000);
  const when = days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} d ago`;
  return `<span title="${esc(d.toLocaleString())}">${when}</span>`;
}

// ── Demo data ────────────────────────────────────────────────────────────────

// Sums numeric leaves of two same-shaped models (maps union their keys).
function addModels(a, b) {
  if (typeof a === "number" || typeof b === "number") return (a || 0) + (b || 0);
  if (Array.isArray(a)) return a.map((x, i) => (x.key ? { key: x.key, users: x.users + (b[i]?.users || 0) } : x));
  const out = {};
  for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) out[k] = addModels(a?.[k], b?.[k]);
  return out;
}
function scaleModel(m, f) {
  if (typeof m === "number") return Math.round(m * f);
  if (Array.isArray(m)) return m.map((x) => ({ ...x, users: Math.round(x.users * f) }));
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, scaleModel(v, f)]));
}

async function loadDemo(range) {
  demoData ||= await (await fetch("demo-data.json", { cache: "no-cache" })).json();
  const base = prefs.platform === "all" ? addModels(demoData.android, demoData.ios) : demoData[prefs.platform];
  const model = scaleModel(base, range.days / demoData.days);
  const platforms = prefs.platform === "all" ? ["android", "ios"] : [prefs.platform];
  model.crashes = Object.fromEntries(platforms.map((p) => [p, demoData.crashes[p]]));
  return { model, errors: {} };
}

// ── Sign-in (Google Identity Services, token flow) ───────────────────────────

function initAuth() {
  if (!cfg.clientId) {
    $("#btn-signin").disabled = true;
    $("#btn-signin").title = "Set clientId in config.js first";
    return;
  }
  const ready = () => {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: cfg.clientId,
      scope: cfg.scopes.join(" "),
      callback: onToken,
      error_callback: (e) => toast(e.message || "Sign-in was cancelled"),
    });
  };
  if (window.google?.accounts?.oauth2) ready();
  else {
    const t = setInterval(() => { if (window.google?.accounts?.oauth2) { clearInterval(t); ready(); } }, 100);
  }
}

function signIn() {
  if (!tokenClient) return toast("Google sign-in is still loading — try again in a second.");
  tokenClient.requestAccessToken({ prompt: "select_account" });
}

// Google's consent screen has a checkbox per scope; unticked ones aren't granted.
function regrant() {
  tokenClient?.requestAccessToken({ prompt: "consent" });
}

const SCOPE_NAMES = {
  "https://www.googleapis.com/auth/analytics.readonly": "Google Analytics",
  "https://www.googleapis.com/auth/bigquery.readonly": "BigQuery",
};

async function onToken(resp) {
  if (resp.error) return toast(`Sign-in failed: ${resp.error}`);
  const missing = cfg.scopes.filter((s) => s.startsWith("https://") && !google.accounts.oauth2.hasGrantedAllScopes(resp, s));
  auth = {
    token: resp.access_token, exp: Date.now() + Number(resp.expires_in) * 1000, email: "",
    missing: missing.map((s) => SCOPE_NAMES[s] || s),
  };
  try {
    const me = await (await fetch("https://www.googleapis.com/oauth2/v3/userinfo", { headers: { Authorization: `Bearer ${auth.token}` } })).json();
    auth.email = me.email || "";
  } catch { /* email is cosmetic */ }
  writeJson(sessionStorage, TOKEN_KEY, auth);
  if (prefs.demo) { prefs.demo = false; savePrefs(); }
  syncControls();
  load();
  refreshModeration();
  refreshRoadmap();
}

// Sessions saved before `missing` existed: ask Google which scopes the token has.
async function checkScopes() {
  if (!auth || auth.missing) return;
  try {
    const info = await (await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(auth.token)}`)).json();
    const granted = new Set((info.scope || "").split(" "));
    auth.missing = Object.keys(SCOPE_NAMES).filter((s) => !granted.has(s)).map((s) => SCOPE_NAMES[s]);
    writeJson(sessionStorage, TOKEN_KEY, auth);
    syncControls();
  } catch { /* the cards still say what failed */ }
}

function signOut() {
  if (auth?.token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(auth.token, () => {});
  auth = null;
  writeJson(sessionStorage, TOKEN_KEY, null);
  syncControls();
  load();
  refreshModeration();
  refreshRoadmap();
}

// ── Loading ──────────────────────────────────────────────────────────────────

async function load() {
  const seq = ++loadSeq;
  const range = currentRange();
  $("#range-label").textContent = range.start === range.end ? range.start : `${range.start} → ${range.end}`;
  $("#signin-hint").hidden = prefs.demo || !!auth;
  if (!prefs.demo && !auth) { $("#cards")?.remove(); $("#cards-crashes")?.remove(); return; }

  document.body.classList.add("loading");
  let result;
  try {
    if (prefs.demo) result = await loadDemo(range);
    else {
      const filters = { start: range.start, end: range.end, platform: prefs.platform, includeQa: prefs.includeQa };
      result = await loadReal(auth.token, cfg, filters, range);
      if (Object.values(result.errors).some((e) => e.status === 401)) {
        toast("Your Google session expired — sign in again.");
        auth = null;
        writeJson(sessionStorage, TOKEN_KEY, null);
        syncControls();
      }
    }
  } catch (e) {
    result = { model: {}, errors: { _all: e } };
  }
  if (seq !== loadSeq) return; // a newer load started meanwhile
  document.body.classList.remove("loading");
  render(result.model, result.errors, range);
}

// ── Rendering helpers ────────────────────────────────────────────────────────

function card(title, body, { span = 4, sub = "", key = "", errors = {}, empty = false, data = true } = {}) {
  const err = errors[key] || errors._all;
  let content = body;
  if (err) {
    const msg = err.status === 403 && /insufficient authentication scopes/i.test(err.message)
      ? "Google access for this card wasn’t granted at sign-in. Use “Grant access” above and tick every box."
      : err.message;
    content = `<div class="card-error"><strong>Couldn’t load.</strong> ${esc(msg)}</div>`;
  }
  else if (empty) content = `<div class="card-empty">No data in this range yet.</div>`;
  return `<section class="card span-${span}">
    <header class="card-head"><h2>${esc(title)}</h2>${prefs.demo && data ? '<span class="demo-pill">demo</span>' : ""}</header>
    ${sub ? `<p class="card-sub">${sub}</p>` : ""}
    ${content}
  </section>`;
}

const isEmpty = (obj) => !obj || Object.values(obj).every((v) => !v);

// Horizontal bar list, one series. `order` fixes row order (else by value).
function barList(obj, { order, label = human, total } = {}) {
  const entries = order ? order.map((k) => [k, obj[k] || 0]) : Object.entries(obj).sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...entries.map((e) => e[1]));
  const sum = total ?? entries.reduce((s, e) => s + e[1], 0);
  return `<div class="bars">${entries.map(([k, v]) => `
    <div class="bar-row" title="${esc(label(k))}: ${nf.format(v)} (${pct(v, sum, 1)})">
      <span class="bar-label">${esc(label(k))}</span>
      <span class="bar-track"><span class="bar" style="width:${(v / max) * 100}%"></span></span>
      <span class="bar-value">${fmt(v)} <small>${pct(v, sum)}</small></span>
    </div>`).join("")}</div>`;
}

function legend(items) {
  return `<div class="legend">${items.map(([cls, name]) => `<span><i class="sw ${cls}"></i>${esc(name)}</span>`).join("")}</div>`;
}

// ── Cards ────────────────────────────────────────────────────────────────────

function toplineHtml(t) {
  const tiles = [
    ["Active users", t.activeUsers],
    ["Real users", t.realUsers, "No debug builds, emulators, simulators or QA devices"],
    ["New users", t.newUsers],
    ["Vacations created", t.vacationsCreated],
    ["Vacations revealed", t.vacationsRevealed],
  ];
  return `<div class="tiles">${tiles.map(([l, v, hint]) => `<div class="tile"${hint ? ` title="${esc(hint)}"` : ""}><span class="tile-label">${l}</span><span class="tile-value">${fmt(v || 0)}</span></div>`).join("")}</div>`;
}

// Bars share one scale, the biggest step: an open funnel can grow from one step to the next (people who
// installed before the range still create and open trips in it), and then "% of prev" means nothing.
function funnelHtml(steps, stages = FUNNEL) {
  const max = Math.max(1, ...steps.map((s) => s.users));
  return `<div class="funnel">${steps.map((s, i) => {
    const meta = stages.find((f) => f.key === s.key);
    const prev = i ? steps[i - 1].users : null;
    return `<div class="funnel-row" title="${esc(meta.label)}: ${nf.format(s.users)} users">
      <span class="funnel-label">${esc(meta.label)}<small><code>${esc(s.key)}</code></small></span>
      <span class="bar-track"><span class="bar" style="width:${(s.users / max) * 100}%"></span></span>
      <span class="funnel-value">${fmt(s.users)} <small>${i ? (prev && s.users <= prev ? `${pct(s.users, prev)} of prev` : "— of prev") : "users"}</small></span>
    </div>`;
  }).join("")}</div>`;
}

const SLOTS = ["morning", "day", "evening"];

function slotsHtml(s) {
  const max = Math.max(1, ...SLOTS.flatMap((k) => [s.sealed[k] || 0, s.missed[k] || 0]));
  return legend([["sw-sealed", "Sealed"], ["sw-missed", "Missed"]]) + `<div class="slots">${SLOTS.map((k) => {
    const a = s.sealed[k] || 0, b = s.missed[k] || 0;
    return `<div class="slot">
      <span class="slot-name">${human(k)} <small>${pct(b, a + b)} missed</small></span>
      <div class="bar-row" title="Sealed: ${nf.format(a)}"><span class="bar-track"><span class="bar bar-sealed" style="width:${(a / max) * 100}%"></span></span><span class="bar-value">${fmt(a)}</span></div>
      <div class="bar-row" title="Missed: ${nf.format(b)}"><span class="bar-track"><span class="bar bar-missed" style="width:${(b / max) * 100}%"></span></span><span class="bar-value">${fmt(b)}</span></div>
    </div>`;
  }).join("")}</div>`;
}

function sourcesHtml(src) {
  const cam = src.camera || 0, gal = src.gallery || 0, sum = cam + gal || 1;
  const other = Object.entries(src).filter(([k]) => k !== "camera" && k !== "gallery");
  return `<div class="stack" role="img" aria-label="Camera ${pct(cam, sum)}, gallery ${pct(gal, sum)}">
      <span class="seg-fill bar-sealed" style="flex:${cam}" title="Camera: ${nf.format(cam)}"></span>
      <span class="seg-fill bar-missed" style="flex:${gal}" title="Gallery: ${nf.format(gal)}"></span>
    </div>
    <div class="stack-legend">
      <span><i class="sw sw-sealed"></i>Camera <b>${fmt(cam)}</b> ${pct(cam, sum)}</span>
      <span><i class="sw sw-missed"></i>Gallery <b>${fmt(gal)}</b> ${pct(gal, sum)}</span>
    </div>
    ${other.length ? `<p class="card-sub">Other values: ${other.map(([k, v]) => `${esc(k)} ${fmt(v)}`).join(", ")}</p>` : ""}`;
}

function semverDesc(a, b) {
  const pa = a.version.split(/[.\-]/).map(Number), pb = b.version.split(/[.\-]/).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pb[i] || 0) - (pa[i] || 0);
    if (d) return d;
  }
  return 0;
}

function crashFree(v) {
  if (!v.activeUsers) return { text: "—", cls: "", icon: "" };
  const r = Math.max(0, 1 - v.crashedUsers / v.activeUsers) * 100;
  const [cls, icon] = r >= 99.5 ? ["ok", "✓"] : r >= 98 ? ["warn", "!"] : ["bad", "✕"];
  return { text: `${r.toFixed(r >= 99.95 ? 1 : 2)}%`, cls, icon };
}

function crashPlatformHtml(p, data) {
  const name = p === "android" ? "Android" : "iOS";
  if (!data) return "";
  const versions = [...data.versions].sort(semverDesc);
  const issueUrl = (id) => prefs.demo
    ? `${cfg.firebaseConsole}/${cfg.firebaseApps[p]}/issues`
    : `${cfg.firebaseConsole}/${cfg.firebaseApps[p]}/issues/${encodeURIComponent(id)}`;
  return `<div class="crash-col">
    <h3>${name}</h3>
    ${data.note ? `<p class="card-empty">${esc(data.note)}</p>` : ""}
    <div class="table-wrap"><table class="tbl">
      <thead><tr><th>Version</th><th class="num">Users</th><th class="num">Crashed</th><th class="num">Crash-free</th></tr></thead>
      <tbody>${versions.length ? versions.map((v) => {
        const cf = crashFree(v);
        return `<tr><td>${esc(v.version)}</td><td class="num">${fmt(v.activeUsers)}</td><td class="num">${fmt(v.crashedUsers)}</td>
          <td class="num"><span class="status ${cf.cls}">${cf.icon ? `<i>${cf.icon}</i>` : ""}${cf.text}</span></td></tr>`;
      }).join("") : `<tr><td colspan="4" class="muted">No versions in this range.</td></tr>`}</tbody>
    </table></div>
    <h4>Top issues</h4>
    <div class="table-wrap"><table class="tbl issues">
      <thead><tr><th>Issue</th><th class="num">Events</th><th class="num">Users</th><th class="num">Last seen</th></tr></thead>
      <tbody>${data.issues.length ? data.issues.map((i) => `<tr>
        <td><a href="${issueUrl(i.id)}" target="_blank" rel="noopener">${esc(i.title)}</a>
          <span class="type type-${esc((i.type || "").toLowerCase())}">${esc(human((i.type || "").toLowerCase()))}</span>
          <small>${esc(i.subtitle)}</small></td>
        <td class="num">${fmt(i.events)}</td><td class="num">${fmt(i.users)}</td><td class="num">${relDate(i.lastSeen)}</td></tr>`).join("")
        : `<tr><td colspan="4" class="muted">No crashes in this range.</td></tr>`}</tbody>
    </table></div>
  </div>`;
}

// ── Feed, passport, onboarding, safety ───────────────────────────────────────

const tile = (label, value) => `<div class="tile"><span class="tile-label">${label}</span><span class="tile-value">${fmt(value || 0)}</span></div>`;
const tiles = (...items) => `<div class="tiles" style="grid-template-columns: repeat(${items.length}, 1fr)">${items.join("")}</div>`;
const noUsers = (funnel) => funnel.every((s) => !s.users);

const REPORT_REASONS = ["child_risk", "nudity", "violence_hate", "harassment", "spam_ad", "private_info", "no_consent", "other"];
const REPORT_LABEL = {
  child_risk: "Child risk", nudity: "Nudity", violence_hate: "Violence or hate", harassment: "Harassment",
  spam_ad: "Spam or ads", private_info: "Private info", no_consent: "No consent", other: "Other",
};
const SUBMIT_LABEL = { gallery_photo: "Gallery photo", profile: "Profile not set up", rules: "Rules not agreed", too_young: "Too young for the Feed" };
const AGE_LABEL = { under_13: "Under 13", "13_15": "13 to 15", "16_plus": "16 or older" };
const NEXT_LABEL = { home: "My Vacations", feed: "The Feed" };
const TOGGLE_LABEL = { "1": "Switched on", "0": "Switched off" };
const PROMPT_LABEL = { "1": "Collect stamps", "0": "Not now" };

function feedHtml(f) {
  return funnelHtml(f.funnel, FEED_FUNNEL)
    + `<h4>Posts submitted</h4>` + barList(f.submits, { order: ["collage", "film", "stickers"] })
    + `<h4>Submits held back</h4>` + barList(f.blocked, { order: Object.keys(SUBMIT_LABEL), label: (k) => SUBMIT_LABEL[k] || human(k) });
}

function safetyHtml(s) {
  const reason = (k) => REPORT_LABEL[k] || human(k);
  return tiles(tile("Blocks", s.blocks))
    + `<h4>Post reports</h4>` + barList(s.postReports, { order: REPORT_REASONS, label: reason })
    + `<h4>Profile reports</h4>` + barList(s.profileReports, { order: REPORT_REASONS, label: reason })
    + `<h4>Age gate</h4>` + barList(s.ageGate, { order: Object.keys(AGE_LABEL), label: (k) => AGE_LABEL[k] || human(k) })
    + `<h4>Group veto</h4>` + barList(s.groupVeto, { order: ["me", "my_child"] });
}

function passportHtml(p) {
  const top = Object.fromEntries(Object.entries(p.stamps).sort((a, b) => b[1] - a[1]).slice(0, 10));
  return tiles(tile("Passport opened", p.opened))
    + `<h4>Top countries stamped</h4>` + barList(top, { label: regionName })
    + `<h4>Stamps switch</h4>` + barList(p.toggles, { order: ["1", "0"], label: (k) => TOGGLE_LABEL[k] || human(k) })
    + `<h4>First-trip prompt</h4>` + barList(p.prompts, { order: ["1", "0"], label: (k) => PROMPT_LABEL[k] || human(k) });
}

function onboardingHtml(o) {
  return funnelHtml(o.steps, ONBOARDING_STEPS)
    + tiles(tile("Seal pressed", o.sealPressed), tile("Started a trip", o.startTrip))
    + `<h4>Landed on, after onboarding</h4>` + barList(o.done, { order: Object.keys(NEXT_LABEL), label: (k) => NEXT_LABEL[k] || human(k) });
}

function storeHtml() {
  return `<div class="store-grid">
    <div class="store"><h3>App Store</h3><span class="not-connected">Not connected</span>
      <p>App Store Connect Analytics needs a JWT signed with the team’s .p8 key, which can’t live in a public page. Open App Store Connect → Analytics.</p>
      <a href="https://appstoreconnect.apple.com/analytics" target="_blank" rel="noopener">App Store Connect →</a></div>
    <div class="store"><h3>Google Play</h3><span class="not-connected">Not connected</span>
      <p>The Play Developer Reporting API only accepts a service account, so it can’t run in the browser. Open Play Console → Statistics.</p>
      <a href="https://play.google.com/console" target="_blank" rel="noopener">Play Console →</a></div>
  </div>`;
}

function render(m, errors, range) {
  const share = range.days === 1 ? "today" : `${range.days} days`;
  const crashes = m.crashes || {};
  // Two tabs share one load: Analytics (everything but crashes) and Crashes.
  const crashesHtml = card("Crashes", Object.keys(crashes).map((p) => crashPlatformHtml(p, crashes[p])).join(""), { span: 12, key: "crashes", errors,
    sub: "Crash-free users = 1 − users with a fatal crash ÷ active users of that version (GA4; test devices as the toggle says). Crashlytics data arrives by daily BigQuery export." });
  const analyticsHtml = [
    card("Top line", m.topline ? toplineHtml(m.topline) : "", { span: 12, key: "topline", errors,
      sub: `${share} · ${{ all: "Android + iOS", android: "Android", ios: "iOS" }[prefs.platform]}${prefs.includeQa ? " · test devices included" : " · test devices excluded"}` }),
    card("Funnel", m.funnel ? funnelHtml(m.funnel) : "", { span: 7, key: "funnel", errors, empty: m.funnel && !m.funnel[0].users,
      sub: "Users who fired each step’s event in the range." }),
    card("Slots", m.slots ? slotsHtml(m.slots) : "", { span: 5, key: "slots", errors, empty: m.slots && isEmpty(m.slots.sealed) && isEmpty(m.slots.missed),
      sub: "Photos sealed vs slots missed." }),
    card("Camera vs gallery", m.sources ? sourcesHtml(m.sources) : "", { key: "sources", errors, empty: isEmpty(m.sources), sub: "Sealed photos by source." }),
    card("Rejected photos", m.rejections ? barList(m.rejections) : "", { key: "rejections", errors, empty: isEmpty(m.rejections), sub: "Gallery picks refused, by reason." }),
    card("Reminders opened", m.reminders ? barList(m.reminders) : "", { key: "reminders", errors, empty: isEmpty(m.reminders), sub: "By slot (or kind for non-slot reminders)." }),
    card("Shares by kind", m.shareKind ? barList(m.shareKind) : "", { key: "shareKind", errors, empty: isEmpty(m.shareKind) }),
    card("Shares by target", m.shareTarget ? barList(regroup(m.shareTarget, target), { label: String }) : "", { key: "shareTarget", errors, empty: isEmpty(m.shareTarget) }),
    card("Share links", m.links ? barList(m.links, { order: ["opened", "created", "shared", "revoked", "regenerated", "failed"] }) : "", { key: "links", errors, empty: isEmpty(m.links),
      sub: "Link screen opened → link created → copied / shared / QR; turned off, regenerated, failed. Page views stay on the server." }),
    card("Collage styles viewed", m.collages ? barList(m.collages) : "", { key: "collages", errors, empty: isEmpty(m.collages) }),
    card("My Vacation+", m.plus ? barList(m.plus, { order: PLUS_EVENTS }) : "", { span: 6, key: "plus", errors, empty: isEmpty(m.plus), sub: "Paywall views and purchases (events)." }),
    card("Group trips", m.groups ? barList(m.groups, { order: GROUP_EVENTS }) : "", { span: 6, key: "groups", errors, empty: isEmpty(m.groups), sub: "Created, join requests, approvals, opened together." }),
    card("Trip Film", m.film ? barList(m.film, { order: FILM_EVENTS }) : "", { span: 6, key: "film", errors, empty: isEmpty(m.film), sub: "Films made, shared and saved." }),
    card("Cloud backup", m.backup ? barList(m.backup, { order: BACKUP_EVENTS }) : "", { span: 6, key: "backup", errors, empty: isEmpty(m.backup), sub: "Turned on, snapshots, failures." }),
    card("Countries", m.countries ? barList(m.countries, { label: String }) : "", { span: 6, key: "countries", errors, empty: isEmpty(m.countries), sub: "Active users by country (GA4, from the IP)." }),
    card("App languages", m.languages ? barList(m.languages, { label: language }) : "", { span: 6, key: "languages", errors, empty: isEmpty(m.languages), sub: "Active users by app_language." }),
    card("Vacation types", m.vacationTypes ? barList(m.vacationTypes) : "", { span: 6, key: "vacationTypes", errors, empty: isEmpty(m.vacationTypes), sub: "Vacations created by type." }),
    card("Feed", m.feed ? feedHtml(m.feed) : "", { span: 7, key: "feed", errors,
      empty: m.feed && noUsers(m.feed.funnel) && isEmpty(m.feed.submits) && isEmpty(m.feed.blocked),
      sub: "Users who fired each step’s event in the range (an open funnel). Posts submitted and held back below." }),
    card("Onboarding", m.onboarding ? onboardingHtml(m.onboarding) : "", { span: 5, key: "onboarding", errors,
      empty: m.onboarding && noUsers(m.onboarding.steps),
      sub: "First launch: users who reached each screen, then the seal, the first trip and where onboarding ended." }),
    card("Passport", m.passport ? passportHtml(m.passport) : "", { span: 6, key: "passport", errors,
      empty: m.passport && !m.passport.opened && isEmpty(m.passport.stamps) && isEmpty(m.passport.toggles) && isEmpty(m.passport.prompts),
      sub: "Feed passport: screen opens, new stamps by country (top 10), the switch and the first-trip prompt." }),
    card("Safety", m.safety ? safetyHtml(m.safety) : "", { span: 6, key: "safety", errors,
      empty: m.safety && !m.safety.blocks && [m.safety.postReports, m.safety.profileReports, m.safety.ageGate, m.safety.groupVeto].every(isEmpty),
      sub: "Post and profile reports, blocks, the age gate and group vetoes. Comment reports are not logged in the app yet, so they are not counted." }),
    card("Store numbers", storeHtml(), { span: 12, data: false }),
  ].join("");
  for (const [id, html] of [["cards", analyticsHtml], ["cards-crashes", crashesHtml]]) {
    let host = document.getElementById(id);
    if (!host) { host = document.createElement("div"); host.id = id; host.className = "cards"; $("#dashboard").append(host); }
    host.innerHTML = html;
  }
  syncTabs();
}

// ── Controls ─────────────────────────────────────────────────────────────────

const TABS = ["analytics", "crashes", "moderation", "roadmap"];

// Shows the active section: Analytics and Crashes are two parts of the dashboard, Moderation is its own view.
function syncTabs() {
  if (!TABS.includes(prefs.tab)) prefs.tab = "analytics";
  document.querySelectorAll("#tabs button").forEach((b) => {
    const on = b.dataset.tab === prefs.tab;
    b.classList.toggle("active", on);
    b.setAttribute("aria-selected", String(on));
  });
  const moderating = prefs.tab === "moderation", planning = prefs.tab === "roadmap";
  $("#filters").hidden = moderating || planning;
  $("#dashboard").hidden = moderating || planning;
  $("#moderation").hidden = !moderating;
  $("#roadmap").hidden = !planning;
  const analytics = $("#cards"), crashes = $("#cards-crashes");
  if (analytics) analytics.hidden = prefs.tab !== "analytics";
  if (crashes) crashes.hidden = prefs.tab !== "crashes";
}

function setTab(tab) {
  prefs.tab = tab;
  savePrefs();
  syncTabs();
  if (tab === "moderation") refreshModeration();
  else if (tab === "roadmap") refreshRoadmap();
  else load();
}

function refreshCurrent() {
  if (prefs.tab === "moderation") refreshModeration();
  else if (prefs.tab === "roadmap") refreshRoadmap();
  else load();
}

function syncControls() {
  document.querySelectorAll("#range-seg button").forEach((b) => b.classList.toggle("active", b.dataset.range === prefs.range));
  document.querySelectorAll("#platform-seg button").forEach((b) => b.classList.toggle("active", b.dataset.platform === prefs.platform));
  $("#custom-range").hidden = prefs.range !== "custom";
  const r = currentRange();
  $("#date-start").value = prefs.start || r.start;
  $("#date-end").value = prefs.end || r.end;
  $("#qa-toggle").checked = prefs.includeQa;
  $("#demo-toggle").checked = prefs.demo;
  document.body.classList.toggle("demo", prefs.demo);
  $("#demo-banner").hidden = !prefs.demo;
  $("#btn-signin").hidden = !!auth;
  $("#btn-signout").hidden = !auth;
  $("#user-email").hidden = !auth;
  $("#user-email").textContent = auth?.email || "Signed in";
  const missing = (!prefs.demo && auth?.missing) || [];
  $("#scope-notice").hidden = !missing.length;
  $("#scope-missing").textContent = missing.join(" and ");
}

let toastTimer;
function toast(msg) {
  let el = $("#toast");
  if (!el) { el = document.createElement("div"); el.id = "toast"; el.className = "toast"; document.body.append(el); }
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 5000);
}

function wire() {
  $("#range-seg").addEventListener("click", (e) => {
    const r = e.target.dataset.range;
    if (!r) return;
    prefs.range = r;
    if (r === "custom" && !prefs.start) { const c = currentRange(); prefs.start = iso(daysAgo(13)); prefs.end = c.end; }
    savePrefs(); syncControls(); load();
  });
  for (const id of ["#date-start", "#date-end"]) {
    $(id).addEventListener("change", () => {
      prefs.start = $("#date-start").value; prefs.end = $("#date-end").value;
      savePrefs(); load();
    });
  }
  $("#platform-seg").addEventListener("click", (e) => {
    if (!e.target.dataset.platform) return;
    prefs.platform = e.target.dataset.platform;
    savePrefs(); syncControls(); load();
  });
  $("#qa-toggle").addEventListener("change", (e) => { prefs.includeQa = e.target.checked; savePrefs(); load(); });
  $("#demo-toggle").addEventListener("change", (e) => { prefs.demo = e.target.checked; savePrefs(); syncControls(); load(); refreshModeration(); refreshRoadmap(); });
  $("#tabs").addEventListener("click", (e) => { const t = e.target.closest("button[data-tab]"); if (t) setTab(t.dataset.tab); });
  $("#btn-refresh").addEventListener("click", refreshCurrent);
  $("#btn-signin").addEventListener("click", signIn);
  $("#btn-signout").addEventListener("click", signOut);
  $("#btn-regrant").addEventListener("click", regrant);
}

wire();
syncControls();
initAuth();
checkScopes();
syncTabs();
if (prefs.tab !== "moderation" && prefs.tab !== "roadmap") load(); // Moderation and Roadmap start themselves
