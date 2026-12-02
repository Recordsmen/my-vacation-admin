/*
 * My Vacation admin — Roadmap tab. The plan is private, so it comes from the prod server's /admin/roadmap
 * (server/src/main/resources/admin/roadmap.json) with the admin's Google token, never from this public site.
 * Demo data shows a made-up plan from demo-roadmap.json.
 */
const rm = { data: null, error: "", loading: false, area: "all", q: "", open: new Set(), demo: null };

const RM_STATUS = {
  in_progress: { label: "In progress", cls: "st-progress" },
  blocked: { label: "Blocked", cls: "st-blocked" },
  decision: { label: "Needs a decision", cls: "st-decision" },
  planned: { label: "Planned", cls: "st-planned" },
  parked: { label: "Parked", cls: "st-parked" },
};
const RM_AREA_CLS = ["release", "growth", "core", "money", "social", "platform", "ops"];

async function refreshRoadmap() {
  if (prefs.tab !== "roadmap") return;
  rm.error = "";
  if (!prefs.demo && !auth) { rm.data = null; renderRoadmap(); return; }
  rm.loading = true;
  renderRoadmap();
  try {
    if (prefs.demo) {
      rm.demo ||= await (await fetch("demo-roadmap.json", { cache: "no-cache" })).json();
      rm.data = rm.demo;
    } else {
      const res = await fetch(`${MV_CONFIG.moderationApi.prod}/admin/roadmap`, { headers: { Authorization: `Bearer ${auth.token}` } });
      const who = auth.email || "This Google account";
      if (res.status === 401) throw new Error(`${who} isn’t an admin on the server (MV_ADMIN_EMAILS).`);
      if (res.status === 429) throw new Error(`Too many refused requests from this network, so the server is pausing them for up to an hour. Usually it means ${who} isn’t an admin: sign in with the admin account.`);
      if (!res.ok) throw new Error(`The server answered ${res.status}.`);
      rm.data = await res.json();
    }
  } catch (e) {
    rm.data = null;
    rm.error = e.message || "Couldn’t load the roadmap.";
  }
  rm.loading = false;
  renderRoadmap();
}

const rmMatches = (it) => (rm.area === "all" || it.area === rm.area)
  && (!rm.q || `${it.id} ${it.title} ${it.summary} ${it.next || ""}`.toLowerCase().includes(rm.q));

function rmStatus(s) {
  const st = RM_STATUS[s] || RM_STATUS.planned;
  return `<span class="rm-status ${st.cls}"><i></i>${st.label}</span>`;
}
function rmArea(d, a) {
  const cls = RM_AREA_CLS.includes(a) ? a : "ops";
  return `<span class="rm-area area-${cls}">${esc(d.areas?.[a] || a)}</span>`;
}
function rmOwner(o) {
  return o ? `<span class="rm-owner ${o === "Alex" ? "is-alex" : ""}" title="Owner">${esc(o)}</span>` : "";
}

function rmCard(d, it) {
  const open = rm.open.has(it.id);
  const links = (it.links || []).map((l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)} ↗</a>`).join("");
  return `<article class="rm-card ${it.status === "parked" ? "is-parked" : ""} ${open ? "is-open" : ""}" data-id="${esc(it.id)}" tabindex="0" role="button" aria-expanded="${open}">
    <div class="rm-card-top">${rmArea(d, it.area)}<span class="rm-id">${esc(it.id)}</span></div>
    <h3>${esc(it.title)}</h3>
    <p class="rm-sum">${esc(it.summary)}</p>
    ${open && it.next ? `<p class="rm-next"><strong>Next</strong>${esc(it.next)}</p>` : ""}
    ${open && links ? `<div class="rm-links">${links}</div>` : ""}
    <div class="rm-card-foot">${rmStatus(it.status)}<span class="spacer"></span>${rmOwner(it.owner)}</div>
  </article>`;
}

function rmNeedsYou(d) {
  const mine = d.items.filter((it) => it.owner === "Alex" && it.lane === "now");
  if (!mine.length) return "";
  return `<section class="rm-you" aria-label="Waiting on Alex">
    <div class="rm-you-head"><span class="rm-you-dot"></span><h2>Waiting on you</h2><span class="rm-count">${mine.length}</span></div>
    <ol>${mine.map((it) => `<li>
      <div><strong>${esc(it.title)}</strong>${rmStatus(it.status)}</div>
      <p>${esc(it.next || it.summary)}</p>
    </li>`).join("")}</ol>
  </section>`;
}

function rmStats(d) {
  const by = (f) => d.items.filter(f).length;
  const shipped = (d.shipped || []).reduce((n, v) => n + v.items.length, 0);
  const stats = [
    ["Shipped", shipped, "ok"],
    ["In progress", by((i) => i.status === "in_progress"), "progress"],
    ["Blocked", by((i) => i.status === "blocked"), "blocked"],
    ["Planned", by((i) => i.status === "planned" || i.status === "decision"), "planned"],
  ];
  return `<div class="rm-stats">${stats.map(([l, n, c]) => `<div class="rm-stat rm-stat-${c}"><b>${n}</b><span>${l}</span></div>`).join("")}</div>`;
}

function rmToolbar(d) {
  const counts = {};
  d.items.forEach((it) => (counts[it.area] = (counts[it.area] || 0) + 1));
  const chips = [["all", "All", d.items.length], ...Object.keys(d.areas || {}).filter((a) => counts[a]).map((a) => [a, d.areas[a], counts[a]])];
  return `<div class="rm-toolbar">
    <div class="rm-chips" role="group" aria-label="Area">${chips.map(([k, l, n]) =>
      `<button data-area="${esc(k)}" class="${rm.area === k ? "active" : ""}" aria-pressed="${rm.area === k}">${esc(l)}<span>${n}</span></button>`).join("")}</div>
    <label class="rm-search"><span aria-hidden="true">⌕</span><input id="rm-q" type="search" placeholder="Search the plan" value="${esc(rm.q)}" aria-label="Search the roadmap" /></label>
  </div>`;
}

function rmBoard(d) {
  return `<div class="rm-board">${d.lanes.map((lane) => {
    const items = d.items.filter((it) => it.lane === lane.id && rmMatches(it));
    return `<section class="rm-lane rm-lane-${esc(lane.id)}" aria-label="${esc(lane.title)}">
      <header><h2>${esc(lane.title)}</h2><span class="rm-count">${items.length}</span><span class="rm-when">${esc(lane.when || "")}</span></header>
      <div class="rm-cards">${items.map((it) => rmCard(d, it)).join("") || '<p class="rm-empty">Nothing here for this filter.</p>'}</div>
    </section>`;
  }).join("")}</div>`;
}

function rmShipped(d) {
  if (!d.shipped?.length) return "";
  return `<section class="rm-shipped" aria-label="Shipped">
    <header class="rm-shipped-head"><h2>Shipped</h2><span class="rm-when">newest first</span></header>
    <ol class="rm-timeline">${d.shipped.map((v) => `<li>
      <div class="rm-ver"><b>${esc(v.version)}</b><span>${esc(v.date || "")}</span></div>
      <ul>${v.items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>
    </li>`).join("")}</ol>
  </section>`;
}

function renderRoadmap() {
  const host = $("#roadmap-body");
  if (!host) return;
  if (!prefs.demo && !auth) {
    host.innerHTML = '<div class="notice">Sign in with an admin Google account to see the roadmap, or switch on demo data.</div>';
    return;
  }
  if (rm.error) { host.innerHTML = `<div class="card-error">${esc(rm.error)}</div>`; return; }
  const d = rm.data;
  if (!d) { host.innerHTML = rm.loading ? '<div class="rm-loading"><span></span><span></span><span></span></div>' : ""; return; }
  host.innerHTML = `
    <section class="rm-hero">
      <div class="rm-hero-text">
        <p class="rm-kicker">Roadmap · updated ${esc(d.updated || "")}${prefs.demo ? ' <span class="demo-pill">demo</span>' : ""}</p>
        <h1>${esc(d.headline || "")}</h1>
      </div>
      ${rmStats(d)}
    </section>
    ${rmNeedsYou(d)}
    ${rmToolbar(d)}
    ${rmBoard(d)}
    ${rmShipped(d)}`;
}

function rmToggle(card) {
  const id = card.dataset.id;
  rm.open.has(id) ? rm.open.delete(id) : rm.open.add(id);
  renderRoadmap();
  document.querySelector(`.rm-card[data-id="${CSS.escape(id)}"]`)?.focus();
}

(function wireRoadmap() {
  const host = $("#roadmap-body");
  host.addEventListener("click", (e) => {
    if (e.target.closest("a")) return;
    const chip = e.target.closest("button[data-area]");
    if (chip) { rm.area = chip.dataset.area; renderRoadmap(); return; }
    const card = e.target.closest(".rm-card");
    if (card) rmToggle(card);
  });
  host.addEventListener("keydown", (e) => {
    const card = e.target.closest(".rm-card");
    if (card && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); rmToggle(card); }
  });
  host.addEventListener("input", (e) => {
    if (e.target.id !== "rm-q") return;
    rm.q = e.target.value.trim().toLowerCase();
    const pos = e.target.selectionStart;
    renderRoadmap();
    const q = $("#rm-q");
    q.focus();
    q.setSelectionRange(pos, pos);
  });
  if (prefs.tab === "roadmap") refreshRoadmap();
})();
