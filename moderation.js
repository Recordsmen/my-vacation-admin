/*
 * My Vacation admin — Moderation tab (vanilla JS, zero build step; loaded after app.js).
 *
 * The feed's review queue, the review modes and the link/group reports, read from the server's
 * /admin API with the signed-in admin's Google token. The server checks that the token's email is
 * in MV_ADMIN_EMAILS. Demo data (demo-moderation.json) fills the same views and never touches the
 * network. Helpers (esc, fmt, human, readJson, writeJson, relDate, toast, auth, prefs, $, cfg, syncTabs)
 * come from app.js.
 */

const MOD_KINDS = [
  { key: "post", label: "Posts" },
  { key: "group_veto", label: "Group vetoes" },
  { key: "veto_pattern", label: "Veto pattern" },
  // Reports on a post or a profile (feed-release-blockers): Remove (reject with a reason), Dismiss (approve), Ban author.
  { key: "report", label: "Reports" },
  { key: "profile_sticker", label: "Trip stickers" },
  { key: "comment", label: "Comments" },
  { key: "nick", label: "Nicknames" },
  { key: "avatar", label: "Photo avatars" },
  { key: "tagline", label: "Taglines" },
  { key: "cover", label: "Trip Film covers" },
];
const MOD_MODES = { pre: "Before publishing", auto: "Automatic" };
const MOD_ENV_KEY = "mv.admin.modEnv.v1";
const REJECT_LABELS = {
  home_private: "Home or private place",
  no_consent: "No consent",
  nudity_violence_hate: "Nudity, violence or hate",
  spam_ad: "Spam or ads",
  child_safety: "Child safety",
  other: "Other",
  member_objection: "Member objection",
};
// Why a group member's veto came to the queue: "my child is in it", a removed member, or the veto limit.
const VETO_LABELS = { me: "I'm in it", my_child: "My child is in it" };
const VERDICTS = {
  clean: { cls: "clean", label: "Clean" },
  unsure: { cls: "unsure", label: "Unsure" },
  violation: { cls: "violation", label: "Violation" },
  unchecked: { cls: "unchecked", label: "Not checked" },
};
const FORMAT_LABELS = { collage: "Collage", film: "Film", stickers: "Stickers" };

const mod = {
  env: readJson(localStorage, MOD_ENV_KEY) === "dev" ? "dev" : "prod",
  kind: "post",
  sub: "queue", // "queue" | "reports" | "purchases"
  purchases: null, // { events, subs } from the server; null while loading
  queues: {}, // kind -> open items, in the server's order (priority first, then oldest)
  settings: {}, // kind -> "pre" | "auto"
  reports: null, // open reports; null while loading
  index: 0, // selected item of the current queue
  reason: "", // reject reason picked for the selected item
  postAutoLocked: false, // the server answered 409 post_auto_locked
  loaded: false,
  busy: false,
  status: "",
  error: false,
  demo: null, // demo-moderation.json, read once per page load
};
let modSeq = 0;
let modReportSeq = 0;

const modBase = () => cfg.moderationApi[mod.env];
const canModerate = () => prefs.demo || !!auth;
const queue = () => mod.queues[mod.kind] || [];
const current = () => queue()[mod.index] || null;
const openTotal = () => MOD_KINDS.reduce((n, k) => n + (mod.queues[k.key] || []).length, 0);
const kindLabel = (key) => MOD_KINDS.find((k) => k.key === key)?.label || key;

// ── Helpers ──────────────────────────────────────────────────────────────────

function waitFor(ms) {
  const min = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} d`;
}
const initial = (s) => String(s || "?").trim().charAt(0).toUpperCase() || "?";
const cssColor = (v) => (/^#[0-9a-f]{6}$/i.test(v || "") ? v : "#E3E7EC");
const verdictOf = (it) => VERDICTS[it.filters?.verdict] || VERDICTS.unchecked;
const linkPage = (id) => (prefs.demo ? "#" : `${modBase()}/v/${encodeURIComponent(id)}`);

// Demo media: "demo:<label>:<hue>" becomes a generated placeholder picture; anything else is a real URL.
function mediaSrc(url) {
  if (!String(url || "").startsWith("demo:")) return url || "";
  const [, label = "photo", hue = "40"] = url.split(":");
  const h2 = (Number(hue) + 40) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240">`
    + `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 80% 74%)"/>`
    + `<stop offset="1" stop-color="hsl(${h2} 70% 52%)"/></linearGradient></defs>`
    + `<rect width="320" height="240" fill="url(#g)"/>`
    + `<text x="160" y="128" text-anchor="middle" font-family="Inter, sans-serif" font-size="20" fill="#11161F" fill-opacity=".7">${label}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

// What the item is about: post title, comment text, nickname.
// "Group trip · 5 people · 2 vetoes", the count words in English (the admin page is not localised).
const groupLine = (g) => `Group trip · ${g.people} ${g.people === 1 ? "person" : "people"} · ${g.vetoes} ${g.vetoes === 1 ? "veto" : "vetoes"}`;
const nickOf = (u, id) => u?.nick || (id ? `${id.slice(0, 8)}…` : "—");

function titleOf(it) {
  if (it.pattern) return `${nickOf(it.pattern.vetoer, it.pattern.vetoerId)} → ${nickOf(it.pattern.author, it.pattern.authorId)}`;
  if (it.post) return it.post.title || "(untitled)";
  if (it.cover) return it.cover.nick || "(cover)";
  if (it.profile) return it.kind === "tagline" ? it.profile.tagline || it.profile.nick : it.profile.nick;
  if (it.sticker) return "Trip sticker";
  const text = it.comment?.text || "";
  return text.length > 70 ? `${text.slice(0, 70)}…` : text;
}
function typeOf(it) {
  if (it.kind === "report") {
    const reasons = Object.entries(it.filters?.reasons || {}).map(([r, n]) => `${human(r)} ${n}`).join(", ");
    return `Report · ${it.filters?.reporters ?? 0} ${it.filters?.reporters === 1 ? "person" : "people"}${reasons ? ` · ${reasons}` : ""}`;
  }
  if (it.kind === "profile_sticker") return "Trip sticker, in review";
  if (it.kind === "veto_pattern") return "Veto pattern";
  if (it.kind === "group_veto") return "Group veto";
  if (it.post) return FORMAT_LABELS[it.post.format] || human(it.post.format);
  if (it.comment) return it.comment.reportReason ? "Reported comment" : "Comment";
  if (it.kind === "tagline") return "Tagline";
  if (it.cover) return "Trip Film cover";
  return it.kind === "avatar" ? "Photo avatar" : "Nickname";
}
const authorIdOf = (it) => it.post?.authorId || it.comment?.authorId || it.profile?.userId || it.cover?.userId || it.sticker?.userId || "";
const authorNameOf = (it) => it.post?.authorNick || it.comment?.authorNick || it.profile?.nick || it.cover?.nick || "";

// ── Data ─────────────────────────────────────────────────────────────────────

async function modDemo() {
  if (!mod.demo) {
    const raw = await (await fetch("demo-moderation.json", { cache: "no-cache" })).json();
    const now = Date.now();
    const age = ({ ageMinutes, ...rest }) => ({ ...rest, createdAt: now - ageMinutes * 60_000 });
    mod.demo = { settings: { ...raw.settings }, items: raw.queue.map(age), reports: raw.reports.map(age) };
  }
  return mod.demo;
}

// One request with the admin's token. Errors carry the HTTP status and the server's stable code.
async function modApi(path, { method = "GET", body } = {}) {
  const res = await fetch(modBase() + path, {
    method,
    headers: { Authorization: `Bearer ${auth.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || `HTTP ${res.status}`), { status: res.status, code: data.error || "" });
  return data;
}

function modErrorText(e) {
  if (e.status === 401) return "This Google account isn’t a moderator.";
  if (e.code === "item_decided" || e.code === "not_pending" || e.status === 404) return "This item was already decided or is gone. The queue is refreshed.";
  return e.message || "Something went wrong.";
}
const isStale = (e) => e.code === "item_decided" || e.code === "not_pending" || e.status === 404;

async function liveSnapshot() {
  const [queues, settings] = await Promise.all([
    Promise.all(MOD_KINDS.map(({ key }) => modApi(`/admin/feed/queue?kind=${key}&limit=200`))),
    modApi("/admin/feed/settings"),
  ]);
  return { queues: Object.fromEntries(MOD_KINDS.map(({ key }, i) => [key, queues[i]])), settings };
}

async function demoSnapshot() {
  const d = await modDemo();
  return {
    queues: Object.fromEntries(MOD_KINDS.map(({ key }) => [key, d.items.filter((i) => i.kind === key)])),
    settings: { ...d.settings },
  };
}

// Reads the queues and the modes. Each call replaces the previous view (the newest call wins).
async function refreshModeration() {
  const seq = ++modSeq;
  if (!canModerate()) {
    Object.assign(mod, { queues: {}, settings: {}, reports: null, loaded: false, error: false, status: "Sign in with Google (top right) to moderate, or switch on Demo data." });
    renderModeration();
    return;
  }
  mod.busy = true;
  mod.status = "Loading…";
  mod.error = false;
  renderModeration();

  let data = null;
  try {
    data = prefs.demo ? await demoSnapshot() : await liveSnapshot();
  } catch (e) {
    if (seq !== modSeq) return;
    mod.queues = {};
    mod.settings = {};
    mod.loaded = false;
    mod.status = modErrorText(e);
    mod.error = true;
  }
  if (seq !== modSeq) return;
  if (data) {
    mod.queues = data.queues;
    mod.settings = data.settings;
    mod.loaded = true;
    mod.status = prefs.demo ? "Demo data: decisions stay on this page." : "";
  }
  mod.reports = null;
  mod.purchases = null;
  mod.busy = false;
  clampIndex();
  renderModeration();
  if (mod.sub === "reports") loadReports();
  if (mod.sub === "purchases") loadPurchases();
}

// Store sales and trials. The stores' own notifications (store_events) include people without an account, who
// never prove a purchase to the server; /admin/purchases lists the subscriptions some account proved. No buyer is shown:
// the server keeps no account id or store token in these answers.
let modPurchaseSeq = 0;
const DEMO_PURCHASES = {
  events: [
    { subscription: "Q2x9e1Abc0", platform: "ios", productId: "plus_yearly", plan: "yearly", status: "expired", trial: true, sandbox: false, willRenew: false, claimed: false, receivedAt: Date.now() - 864e5 },
    { subscription: "Q2x9e1Abc0", platform: "ios", productId: "plus_yearly", plan: "yearly", status: "trial", trial: true, sandbox: false, willRenew: false, claimed: false, receivedAt: Date.now() - 2 * 864e5 },
    { subscription: "Pz81kLmn42", platform: "android", productId: "plus_monthly", plan: "monthly", status: "active", trial: false, sandbox: true, willRenew: true, claimed: true, receivedAt: Date.now() - 3 * 864e5 },
  ],
  subs: [
    { platform: "android", productId: "plus_monthly", plan: "monthly", status: "active", trial: false, sandbox: true, willRenew: true, expiresAt: Date.now() + 27 * 864e5, verifiedAt: Date.now() - 3 * 864e5, updatedAt: Date.now() - 3 * 864e5 },
  ],
};

async function loadPurchases() {
  const seq = ++modPurchaseSeq;
  mod.purchases = null;
  renderModeration();
  let data;
  try {
    data = prefs.demo ? DEMO_PURCHASES : {
      events: await modApi("/admin/store-events?limit=200"),
      subs: await modApi("/admin/purchases?limit=100"),
    };
  } catch (e) {
    data = { events: [], subs: [] };
    mod.status = modErrorText(e);
    mod.error = true;
  }
  if (seq !== modPurchaseSeq) return;
  mod.purchases = data;
  renderModeration();
}

async function loadReports() {
  const seq = ++modReportSeq;
  mod.reports = null;
  renderModeration();
  let rows;
  try {
    rows = prefs.demo ? (await modDemo()).reports : await modApi("/admin/reports?status=open&limit=50");
  } catch (e) {
    rows = [];
    mod.status = modErrorText(e);
    mod.error = true;
  }
  if (seq !== modReportSeq) return;
  mod.reports = rows;
  renderModeration();
}

// ── Actions ──────────────────────────────────────────────────────────────────

function clampIndex() {
  mod.index = Math.max(0, Math.min(mod.index, queue().length - 1));
}

function selectIndex(i) {
  if (!queue().length) return;
  mod.index = Math.max(0, Math.min(i, queue().length - 1));
  mod.reason = "";
  renderModeration();
}

function selectKind(kind) {
  Object.assign(mod, { kind, sub: "queue", index: 0, reason: "" });
  renderModeration();
}

function selectSub(sub) {
  mod.sub = sub;
  if (sub === "reports" && mod.reports === null) loadReports();
  if (sub === "purchases" && mod.purchases === null) loadPurchases();
  renderModeration();
}

// Approve or reject the selected item. The next item becomes the selected one, as the list shifts up.
async function decide(action) {
  const item = current();
  if (!item || mod.busy) return;
  // A veto pattern's "Dismiss" needs no reason: the server closes it as dismissed.
  const dismiss = item.kind === "veto_pattern";
  if (action === "reject" && !dismiss && !mod.reason) {
    mod.status = "Pick a reject reason first.";
    mod.error = true;
    renderModeration();
    return;
  }
  mod.busy = true;
  mod.status = "";
  mod.error = false;
  renderModeration();
  try {
    if (prefs.demo) {
      const d = await modDemo();
      d.items = d.items.filter((i) => i.id !== item.id);
    } else {
      await modApi(`/admin/feed/${encodeURIComponent(item.id)}/${action}`, {
        method: "POST",
        body: action === "reject" ? { reason: dismiss ? "dismissed" : mod.reason } : undefined,
      });
    }
    mod.queues[mod.kind] = queue().filter((i) => i.id !== item.id);
    const report = item.kind === "report";
    mod.status = action === "approve" ? (dismiss ? "Veto approved." : report ? "Dismissed." : "Approved.") : dismiss ? "Dismissed." : `Rejected: ${REJECT_LABELS[mod.reason]}.`;
    mod.reason = "";
    mod.busy = false;
    clampIndex();
    renderModeration();
  } catch (e) {
    mod.busy = false;
    mod.status = modErrorText(e);
    mod.error = true;
    renderModeration();
    if (isStale(e)) refreshModeration();
  }
}

// Bans the item's author. The item itself stays in the queue for a decision.
async function banAuthor(item) {
  const userId = item && authorIdOf(item);
  if (!userId || mod.busy) return;
  const name = authorNameOf(item) || "this author";
  const reason = mod.reason || "other";
  if (!confirm(`Ban ${name}? Their share links go down and “${REJECT_LABELS[reason]}” is recorded as the reason.`)) return;
  mod.busy = true;
  mod.status = "";
  renderModeration();
  try {
    if (!prefs.demo) await modApi(`/admin/users/${encodeURIComponent(userId)}/ban`, { method: "POST", body: { reason } });
    mod.status = prefs.demo ? `Demo: ${name} would be banned.` : `Banned ${name}. The item stays in the queue for you to decide.`;
    mod.error = false;
  } catch (e) {
    mod.status = modErrorText(e);
    mod.error = true;
  }
  mod.busy = false;
  renderModeration();
}

// Sets or clears an author flag: `creator` (Creator label, creator backgrounds; the owner's own account only) or
// `founder` (the founder-only background). Audit-logged on the server.
const AUTHOR_FLAGS = {
  creator: { path: "creators", label: "a creator", ask: "That shows the Creator label and unlocks creator backgrounds. Creators are invited by the owner only." },
  founder: { path: "founders", label: "a founder", ask: "That unlocks the founder-only background for them." },
};

async function toggleFlag(item, flag) {
  const author = item?.author;
  const spec = AUTHOR_FLAGS[flag];
  if (!author || !spec || mod.busy) return;
  const on = !author[flag];
  const name = author.nick || "this author";
  const question = on ? `Make ${name} ${spec.label}? ${spec.ask}` : `Remove ${spec.label.replace(/^an? /, "the ")} flag from ${name}?`;
  if (!confirm(question)) return;
  mod.busy = true;
  mod.status = "";
  renderModeration();
  try {
    if (!prefs.demo) {
      await modApi(`/admin/feed/${spec.path}/${encodeURIComponent(author.userId)}`, { method: on ? "POST" : "DELETE" });
    }
    author[flag] = on;
    mod.status = prefs.demo ? `Demo: ${name} would ${on ? "" : "no longer "}be ${spec.label}.` : `${name} is ${on ? "" : "no longer "}${spec.label}.`;
    mod.error = false;
  } catch (e) {
    mod.status = modErrorText(e);
    mod.error = true;
  }
  mod.busy = false;
  renderModeration();
}

// Review mode per kind. Automatic posts need MV_FEED_POST_AUTO on the server; a 409 locks the option.
async function setMode(kind, mode) {
  if (mod.busy || mod.settings[kind] === mode || (kind === "post" && mode === "auto" && mod.postAutoLocked)) return;
  mod.busy = true;
  mod.status = "";
  renderModeration();
  try {
    if (prefs.demo) {
      const d = await modDemo();
      d.settings[kind] = mode;
      mod.settings = { ...d.settings };
    } else {
      mod.settings = await modApi("/admin/feed/settings", { method: "PUT", body: { [kind]: mode } });
    }
    mod.status = `${kindLabel(kind)}: ${MOD_MODES[mode].toLowerCase()}.`;
    mod.error = false;
  } catch (e) {
    if (e.code === "post_auto_locked") {
      mod.postAutoLocked = true;
      mod.status = "Automatic posts are locked: the server needs MV_FEED_POST_AUTO=true.";
    } else {
      mod.status = modErrorText(e);
    }
    mod.error = true;
  }
  mod.busy = false;
  renderModeration();
}

function setEnv(env) {
  if (prefs.demo || env === mod.env) return;
  mod.env = env;
  writeJson(localStorage, MOD_ENV_KEY, env);
  refreshModeration();
}

function runAction(act) {
  if (act === "refresh") return refreshModeration();
  if (act === "next") return selectIndex(mod.index + 1);
  if (act === "prev") return selectIndex(mod.index - 1);
  if (act === "ban") return banAuthor(current());
  if (act === "creator") return toggleFlag(current(), "creator");
  if (act === "founder") return toggleFlag(current(), "founder");
  return decide(act); // approve | reject
}

// A: approve, R: reject, J / K: next / previous. Not while typing, and only in the queue.
function onModKey(e) {
  if (prefs.tab !== "moderation" || mod.sub !== "queue" || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest?.("input, select, textarea, [contenteditable]")) return;
  switch (e.key.toLowerCase()) {
    case "a": decide("approve"); break;
    case "r": decide("reject"); break;
    case "j": selectIndex(mod.index + 1); break;
    case "k": selectIndex(mod.index - 1); break;
    default: return;
  }
  e.preventDefault();
}

// ── Rendering ────────────────────────────────────────────────────────────────

function thumbHtml(it) {
  const src = it.sticker?.url || it.post?.media?.find((m) => m.kind !== "video")?.url || it.profile?.avatar?.photoUrl;
  return src ? `<img src="${esc(mediaSrc(src))}" alt="">` : esc(initial(authorNameOf(it) || titleOf(it)));
}

function mediaHtml(it) {
  if (it.cover) {
    // The loop in order: the frames side by side, so the reviewer sees the motion.
    const frames = (it.cover.frames || [])
      .map((m) => `<img src="${esc(mediaSrc(m.url))}" alt="" width="${m.w}" height="${m.h}" loading="lazy">`).join("");
    return `<div class="item-media cover-frames">${frames}</div>`;
  }
  if (it.post) {
    const media = it.post.media || [];
    const pictures = media.filter((m) => m.kind !== "video")
      .map((m) => `<img src="${esc(mediaSrc(m.url))}" alt="" width="${m.w}" height="${m.h}" loading="lazy">`).join("");
    const videos = media.filter((m) => m.kind === "video")
      .map((m) => `<a class="video-link" href="${esc(prefs.demo ? "#" : m.url)}" target="_blank" rel="noopener">Play video ↗</a>`).join("");
    return `<div class="item-media">${pictures}${videos}</div>`;
  }
  if (it.profile) {
    const avatar = it.profile.avatar || {};
    const face = avatar.photoUrl ? `<img src="${esc(mediaSrc(avatar.photoUrl))}" alt="">` : esc(initial(it.profile.nick));
    return `<div class="item-media"><div class="avatar-preview" style="background:${cssColor(avatar.bg)}">${face}</div></div>`;
  }
  return "";
}

function kindTabsHtml() {
  const tabs = MOD_KINDS.map(({ key, label }) => {
    const on = mod.sub === "queue" && mod.kind === key;
    return `<button role="tab" data-kind="${key}" aria-selected="${on}"${on ? ' class="active"' : ""}>${label}`
      + `<span class="count">${(mod.queues[key] || []).length}</span></button>`;
  }).join("");
  const reports = `<button role="tab" data-sub="reports" aria-selected="${mod.sub === "reports"}"${mod.sub === "reports" ? ' class="active"' : ""}>Reports</button>`;
  const purchases = `<button role="tab" data-sub="purchases" aria-selected="${mod.sub === "purchases"}"${mod.sub === "purchases" ? ' class="active"' : ""}>Purchases</button>`;
  return `<div class="seg" role="group" aria-label="Kinds">${tabs}${reports}${purchases}</div>`;
}

function modesHtml() {
  const items = MOD_KINDS.map(({ key, label }) => {
    const mode = mod.settings[key] || "pre";
    const locked = key === "post" && mod.postAutoLocked;
    const buttons = Object.keys(MOD_MODES).map((m) => {
      const disabled = mod.busy || !mod.loaded || (m === "auto" && locked);
      return `<button data-mode-kind="${key}" data-mode="${m}"${mode === m ? ' class="active"' : ""}${disabled ? " disabled" : ""}>${MOD_MODES[m]}</button>`;
    }).join("");
    return `<div class="mode-item"><span>${label}</span><div class="seg" role="group" aria-label="${label} review mode">${buttons}</div>`
      + `${locked ? '<span class="mode-lock">Automatic is locked: the server has no MV_FEED_POST_AUTO</span>' : ""}</div>`;
  }).join("");
  return `<span class="mod-label">Review mode</span>${items}`;
}

function queueRowHtml(it, i) {
  const v = verdictOf(it);
  const selected = i === mod.index;
  return `<button class="q-item${selected ? " selected" : ""}" data-select="${i}" aria-current="${selected}">`
    + `<span class="q-thumb">${thumbHtml(it)}</span>`
    + `<span class="q-main"><span class="q-title">${esc(titleOf(it))}</span>`
    + `<span class="q-meta">${esc(typeOf(it))} · ${esc(authorNameOf(it) || "—")} · ${waitFor(it.createdAt)}</span></span>`
    + `<span class="verdict-dot ${v.cls}" title="${esc(v.label)}"></span></button>`;
}

function itemHtml(it) {
  const v = verdictOf(it);
  const { post, comment, profile, pattern } = it;
  const reasons = it.filters?.reasons || [];
  const authorId = authorIdOf(it);
  const options = Object.entries(REJECT_LABELS)
    .map(([k, l]) => `<option value="${k}"${mod.reason === k ? " selected" : ""}>${esc(l)}</option>`).join("");
  return `<article class="item-view" aria-label="Selected item">
    <header class="item-head">
      <div class="chip-row">
        <span class="chip">${esc(typeOf(it))}</span>
        <span class="verdict-pill ${v.cls}">${esc(v.label)}</span>
        ${comment?.reportReason ? `<span class="chip chip-report">Reported: ${esc(human(comment.reportReason))}</span>` : ""}
        ${it.group ? `<span class="chip">${esc(groupLine(it.group))}</span>` : ""}
        ${it.priority > 0 ? '<span class="chip">Priority</span>' : ""}
      </div>
      <span class="wait">Waiting ${waitFor(it.createdAt)}</span>
    </header>
    ${mediaHtml(it)}
    <h3 class="item-title">${esc(titleOf(it))}</h3>
    ${comment ? `<p class="item-text">${esc(comment.text)}</p>` : ""}
    <dl class="facts">
      <dt>Author</dt><dd>${esc(authorNameOf(it) || "—")} <code>${esc(authorId)}</code></dd>
      ${post ? `<dt>Post</dt><dd>${esc(FORMAT_LABELS[post.format] || human(post.format))} · ${esc(human(post.capsuleType))}${post.country ? ` · ${esc(post.country)}` : ""}</dd>` : ""}
      ${pattern ? `<dt>Pattern</dt><dd>${esc(nickOf(pattern.vetoer, pattern.vetoerId))} vetoed ${esc(nickOf(pattern.author, pattern.authorId))}’s posts ${pattern.count} times in 30 days</dd>` : ""}
      ${it.kind === "group_veto" ? `<dt>Veto</dt><dd>${esc(VETO_LABELS[it.filters?.reason] || human(it.filters?.reason || ""))} · ${esc(human(it.filters?.standing || ""))} · ${it.filters?.fast ? "already off the Feed" : "waiting for a moderator"}${it.filters?.prior ? ` · ${esc(String(it.filters.prior))} earlier vetoes on this author in 30 days` : ""}</dd>` : ""}
      ${comment ? `<dt>On post</dt><dd><code>${esc(comment.postId)}</code></dd>` : ""}
      ${comment?.reporterId ? `<dt>Reported by</dt><dd><code>${esc(comment.reporterId)}</code></dd>` : ""}
      ${profile ? `<dt>Nickname</dt><dd>${esc(profile.nick)} · ${esc(human(profile.nickStatus))}</dd><dt>Avatar</dt><dd>${esc(human(profile.avatarStatus))}</dd>` : ""}
      ${it.kind === "tagline" && profile ? `<dt>Tagline</dt><dd>${esc(profile.tagline || "—")} · ${esc(human(profile.taglineStatus || "pending"))}</dd>` : ""}
      ${it.author?.creator || it.author?.founder ? `<dt>Flags</dt><dd>${[it.author.creator && "Creator", it.author.founder && "Founder"].filter(Boolean).join(" · ")}</dd>` : ""}
      ${it.cover ? `<dt>Cover</dt><dd>${(it.cover.frames || []).length} frames, looped on the profile · ${esc(human(it.cover.status))}</dd>` : ""}
      <dt>Checks</dt><dd>${esc(v.label)}${reasons.length ? `<ul class="reasons">${reasons.map((r) => `<li>${esc(human(r))}</li>`).join("")}</ul>` : ""}</dd>
    </dl>
    <div class="decide">
      ${pattern ? "" : `<label class="reason-field">Reject reason
        <select id="reject-reason"><option value="">Choose a reason…</option>${options}</select>
      </label>`}
      <div class="actions">
        ${pattern
          ? `<button class="btn btn-ok" data-act="approve"${mod.busy ? " disabled" : ""}>Approve veto <kbd>A</kbd></button>
        <button class="btn btn-danger" data-act="reject"${mod.busy ? " disabled" : ""}>Dismiss <kbd>R</kbd></button>`
          : `<button class="btn btn-ok" data-act="approve"${mod.busy ? " disabled" : ""}>Approve <kbd>A</kbd></button>
        <button class="btn btn-danger" data-act="reject"${mod.busy || !mod.reason ? " disabled" : ""}>Reject <kbd>R</kbd></button>`}
        <button class="btn btn-ghost" data-act="creator"${mod.busy || !it.author ? " disabled" : ""}>${it.author?.creator ? "Remove creator" : "Make creator"}</button>
        <button class="btn btn-ghost" data-act="founder"${mod.busy || !it.author ? " disabled" : ""}>${it.author?.founder ? "Remove founder" : "Make founder"}</button>
        <button class="btn btn-ghost" data-act="ban"${mod.busy || !authorId ? " disabled" : ""}>Ban author</button>
        <span class="spacer"></span>
        <button class="btn btn-ghost" data-act="prev"${mod.index === 0 ? " disabled" : ""}>Previous <kbd>K</kbd></button>
        <button class="btn btn-ghost" data-act="next"${mod.index >= queue().length - 1 ? " disabled" : ""}>Next <kbd>J</kbd></button>
      </div>
    </div>
  </article>`;
}

function queueHtml() {
  if (!mod.loaded) return `<div class="empty-state">${mod.busy ? "Loading the queue…" : "Nothing loaded yet."}</div>`;
  if (!queue().length) return `<div class="empty-state">Nothing waiting in ${esc(kindLabel(mod.kind).toLowerCase())}.</div>`;
  const it = current();
  return `<div class="mod-grid">
    <div class="queue-list" aria-label="${esc(kindLabel(mod.kind))} waiting">${queue().map(queueRowHtml).join("")}</div>
    ${itemHtml(it)}
  </div>`;
}

function reportsHtml() {
  if (mod.reports === null) return `<div class="empty-state">Loading reports…</div>`;
  if (!mod.reports.length) return `<div class="empty-state">No open reports.</div>`;
  const rows = mod.reports.map((r) => `<tr>
      <td>${esc(human(r.kind))}<br><code>${esc(r.id)}</code></td>
      <td>${esc(human(r.reason))}</td>
      <td class="num">${fmt(r.reportersLast24h || 0)}</td>
      <td>${esc(human(r.linkStatus || r.status))}</td>
      <td>${relDate(new Date(r.createdAt).toISOString())}</td>
      <td>${r.kind === "link" ? `<a href="${esc(linkPage(r.id))}" target="_blank" rel="noopener">Link page ↗</a>` : "—"}</td>
    </tr>`).join("");
  return `<p class="card-sub">Open reports, read only. Acting on them stays in the API for now.</p>
    <div class="table-wrap"><table class="tbl">
      <thead><tr><th>Kind</th><th>Reason</th><th class="num">Reporters, 24 h</th><th>Status</th><th>Opened</th><th>Link</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>`;
}

function purchasesHtml() {
  const p = mod.purchases;
  if (p === null) return `<div class="empty-state">Loading purchases…</div>`;
  const when = (ms) => (ms ? relDate(new Date(ms).toISOString()) : "—");
  const kind = (e) => (e.sandbox ? "Test (sandbox)" : "Real");
  const what = (e) => `${esc(human(e.plan || e.productId))}${e.trial ? " · trial" : ""}`;
  // One line per subscription: its latest event (the list is newest first).
  const latest = new Map();
  p.events.forEach((e) => { if (!latest.has(e.subscription)) latest.set(e.subscription, e); });
  const subsList = [...latest.values()];
  const real = subsList.filter((e) => !e.sandbox);
  const paying = real.filter((e) => !e.trial && ["active", "grace"].includes(e.status)).length;
  const trials = real.filter((e) => e.trial && e.status === "trial").length;
  const summary = `<p class="card-sub">Real subscriptions: <b>${fmt(real.length)}</b> · paying now <b>${fmt(paying)}</b> · in a free trial <b>${fmt(trials)}</b>. Test purchases are listed but not counted. Buyers are not known: the server keeps no account or store id here.</p>`;
  const eventRows = p.events.map((e) => `<tr>
      <td>${when(e.receivedAt)}</td>
      <td>${esc(e.platform === "ios" ? "iOS" : "Android")}</td>
      <td>${what(e)}</td>
      <td>${esc(human(e.status))}</td>
      <td>${e.willRenew === null || e.willRenew === undefined ? "—" : e.willRenew ? "Renews" : "Won't renew"}</td>
      <td>${kind(e)}</td>
      <td>${e.claimed ? "Account" : "No account"}</td>
      <td><code>${esc(e.subscription)}</code></td>
    </tr>`).join("");
  const events = p.events.length
    ? `<div class="table-wrap"><table class="tbl">
        <thead><tr><th>Received</th><th>Store</th><th>Plan</th><th>Status</th><th>Renewal</th><th>Kind</th><th>Linked</th><th>Subscription</th></tr></thead>
        <tbody>${eventRows}</tbody></table></div>`
    : `<div class="empty-state">No store notifications yet. They appear here as the App Store and Google Play send them.</div>`;
  const subRows = p.subs.map((s) => `<tr>
      <td>${esc(s.platform === "ios" ? "iOS" : "Android")}</td><td>${what(s)}</td><td>${esc(human(s.status))}</td>
      <td>${kind(s)}</td><td>${when(s.expiresAt)}</td><td>${when(s.updatedAt)}</td></tr>`).join("");
  const subs = p.subs.length
    ? `<div class="table-wrap"><table class="tbl">
        <thead><tr><th>Store</th><th>Plan</th><th>Status</th><th>Kind</th><th>Ends</th><th>Updated</th></tr></thead>
        <tbody>${subRows}</tbody></table></div>`
    : `<div class="empty-state">No account has proved a subscription yet (solo users never do; see the notifications above).</div>`;
  return `${summary}<h3 class="card-title">Store notifications</h3>${events}<h3 class="card-title">Proved by an account</h3>${subs}`;
}

function syncRejectButton() {
  const reject = document.querySelector('#mod-body [data-act="reject"]');
  if (reject) reject.disabled = mod.busy || (!mod.reason && current()?.kind !== "veto_pattern");
}

function renderModeration() {
  if (!$("#moderation")) return;
  const open = openTotal();
  const badge = $("#mod-badge");
  badge.hidden = !open;
  badge.textContent = open > 99 ? "99+" : String(open);

  document.querySelectorAll("#mod-env button").forEach((b) => {
    b.classList.toggle("active", b.dataset.env === mod.env);
    b.disabled = prefs.demo;
    b.title = prefs.demo ? "Turn Demo data off to use the server" : "";
  });
  const status = $("#mod-status");
  status.textContent = mod.status;
  status.classList.toggle("err", mod.error);
  $("#mod-kinds").innerHTML = kindTabsHtml();
  $("#mod-modes").innerHTML = modesHtml();
  $("#mod-body").innerHTML = mod.sub === "reports" ? reportsHtml() : mod.sub === "purchases" ? purchasesHtml() : queueHtml();
  syncRejectButton();
}

function wireModeration() {
  const root = $("#moderation");
  root.addEventListener("click", (e) => {
    const t = e.target.closest("button[data-kind], button[data-sub], button[data-select], button[data-mode], button[data-env], button[data-act]");
    if (!t || t.disabled) return;
    if (t.dataset.kind) selectKind(t.dataset.kind);
    else if (t.dataset.sub) selectSub(t.dataset.sub);
    else if (t.dataset.select !== undefined) selectIndex(Number(t.dataset.select));
    else if (t.dataset.mode) setMode(t.dataset.modeKind, t.dataset.mode);
    else if (t.dataset.env) setEnv(t.dataset.env);
    else runAction(t.dataset.act);
  });
  root.addEventListener("change", (e) => {
    if (e.target.id !== "reject-reason") return;
    mod.reason = e.target.value;
    syncRejectButton();
  });
  document.addEventListener("keydown", onModKey);
}

wireModeration();
renderModeration();
refreshModeration();
