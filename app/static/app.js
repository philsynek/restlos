"use strict";
// Restlos – Frontend. Kein Framework, kein Build-Schritt.

const DAYS = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];
const state = { dishes: [], plan: { week_start: null, days: Array(7).fill(null) }, stats: null, config: {}, history: [] };
let editId = null;

// ---------- Helfer

const $ = (s) => document.querySelector(s);
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, "");
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) n.append(k instanceof Node ? k : String(k));
  return n;
}
async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Fehler ${res.status}`);
  return data;
}
function toast(msg, bad = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast show no-print" + (bad ? " bad" : "");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = "toast no-print"), 3500);
}
const lc = (s) => s.toLowerCase();
const byId = (id) => state.dishes.find((d) => d.id === id) || null;
const dayDish = (i) => (i >= 0 && i < 7 ? byId(state.plan.days[i]) : null);
function matched(dish, prev) {
  if (!dish || !prev) return [];
  const have = new Set(prev.leaves.map(lc));
  return dish.uses.filter((u) => have.has(lc(u)));
}
function dateOf(i) {
  const d = new Date(state.plan.week_start + "T12:00:00");
  d.setDate(d.getDate() + i);
  return d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit" });
}
function daysSince(dish) {
  const s = state.stats && state.stats.dishes.find((e) => lc(e.name) === lc(dish.name));
  return s ? s.days_since : Infinity; // nie gekocht = am „ältesten“
}

// ---------- Laden

async function loadAll() {
  [state.dishes, state.plan, state.stats, state.config, state.history] = await Promise.all([
    api("GET", "/api/dishes"), api("GET", "/api/plan"), api("GET", "/api/stats"), api("GET", "/api/config"),
    api("GET", "/api/history"),
  ]);
  renderAll();
}
function renderAll() {
  renderWeek();
  renderDishes();
  renderShop();
  renderStats();
}

// ---------- Wochenplan

async function savePlan() {
  try {
    await api("PUT", "/api/plan", { days: state.plan.days, week_start: state.plan.week_start });
  } catch (e) {
    toast(e.message, true);
  }
  renderWeek();
  renderShop();
}

function renderWeek() {
  $("#weekStart").value = state.plan.week_start;
  $("#printWeekTitle").textContent = `Restlos – Woche ab ${dateOf(0)}`;
  const list = $("#days");
  list.replaceChildren();
  const used = new Set(state.plan.days.filter(Boolean));

  DAYS.forEach((name, i) => {
    const dish = dayDish(i), prev = dayDish(i - 1), next = dayDish(i + 1);
    const chain = state.dishes.filter((d) => matched(d, prev).length);
    const others = state.dishes
      .filter((d) => !chain.includes(d))
      .sort((a, b) => daysSince(b) - daysSince(a) || a.name.localeCompare(b.name, "de"));

    const opt = (d) => el("option", { value: d.id, selected: dish && d.id === dish.id },
      d.name + (used.has(d.id) && (!dish || d.id !== dish.id) ? " (schon in der Woche)" : ""));
    const select = el("select", {
      "aria-label": name,
      onchange: (e) => {
        state.plan.days[i] = e.target.value ? Number(e.target.value) : null;
        savePlan();
      },
    },
      el("option", { value: "" }, "— frei —"),
      chain.length ? el("optgroup", { label: `♻ Passt zu Resten vom ${DAYS[i - 1]}` }, chain.map(opt)) : null,
      el("optgroup", { label: "Alle Gerichte" }, others.map(opt)),
    );

    const notes = [];
    const m = matched(dish, prev);
    if (m.length) notes.push(el("span", { class: "badge green" }, `♻ verwertet ${m.join(", ")}`));
    else if (dish && dish.uses.length)
      notes.push(el("span", { class: "badge grey" }, `kann ${dish.uses.join(", ")} verwerten – Vortag liefert nichts`));
    const forNext = matched(next, dish);
    if (forNext.length)
      notes.push(el("span", { class: "badge orange" }, `👉 Mehr kochen: morgen ${next.name} (${forNext.join(", ")})`));
    if (dish && dish.note) notes.push(el("span", { class: "note" }, dish.note));
    if (!dish && chain.length)
      notes.push(el("span", { class: "badge grey no-print" }, `Vorschlag: ${chain.map((d) => d.name).join(", ")}`));

    list.append(el("li", { class: "day" + (dish ? "" : " empty") },
      el("div", { class: "day-head" }, el("strong", {}, name), el("span", { class: "muted" }, dateOf(i))),
      el("div", { class: "no-print" }, select),
      el("div", { class: "print-only print-dish" }, dish ? dish.name : "—"),
      el("div", { class: "notes" }, notes),
    ));
  });
}

function fillRandom() {
  const days = state.plan.days;
  let filled = 0;
  for (let i = 0; i < 7; i++) {
    if (days[i]) continue;
    const used = new Set(days.filter(Boolean));
    const free = state.dishes.filter((d) => !used.has(d.id));
    if (!free.length) break;
    const prev = dayDish(i - 1);
    const chain = free.filter((d) => matched(d, prev).length);
    let pick;
    if (chain.length) {
      pick = chain.sort((a, b) => daysSince(b) - daysSince(a))[0];
    } else {
      // bevorzugt lange nicht Gekochtes: zufällig aus den drei „ältesten“
      const pool = free.slice().sort(() => Math.random() - 0.5).sort((a, b) => daysSince(b) - daysSince(a)).slice(0, 3);
      pick = pool[Math.floor(Math.random() * pool.length)];
    }
    days[i] = pick.id;
    filled++;
  }
  if (!filled) toast("Keine leeren Tage oder keine freien Gerichte mehr");
  savePlan();
}

async function resetBoard() {
  if (!state.plan.days.some(Boolean)) return toast("Der Plan ist schon leer");
  if (!confirm("Wochenplan leeren?")) return;
  try {
    const r = await api("POST", "/api/plan/reset");
    toast(r.archived ? "Woche archiviert, Plan geleert" : "Plan geleert");
    await loadAll();
  } catch (e) {
    toast(e.message, true);
  }
}

function printWith(cls) {
  document.body.classList.add(cls);
  const done = () => { document.body.classList.remove(cls); window.removeEventListener("afterprint", done); };
  window.addEventListener("afterprint", done);
  window.print();
}

// ---------- Gerichte

function renderDishes() {
  const leftovers = new Set();
  state.dishes.forEach((d) => [...d.leaves, ...d.uses].forEach((x) => leftovers.add(x)));
  $("#leftoverList").replaceChildren(...[...leftovers].sort().map((x) => el("option", { value: x })));

  const list = $("#dishList");
  list.replaceChildren();
  if (!state.dishes.length) list.append(el("li", { class: "muted" }, "Noch keine Gerichte angelegt."));
  for (const d of state.dishes) {
    const followers = state.dishes.filter((o) => matched(o, d).length).map((o) => o.name);
    list.append(el("li", { class: "card dish", tabindex: "0", onclick: () => editDish(d),
      onkeydown: (e) => e.key === "Enter" && editDish(d) },
      el("h3", {}, d.name),
      d.ingredients.length ? el("p", {}, el("b", {}, "Einkauf: "), d.ingredients.join(", ")) : null,
      d.leaves.length ? el("p", {}, el("b", {}, "Hinterlässt: "), d.leaves.join(", ")) : null,
      d.uses.length ? el("p", {}, el("b", {}, "Verwertet: "), d.uses.join(", ")) : null,
      followers.length ? el("p", { class: "muted" }, "→ Reste passen zu: " + followers.join(", ")) : null,
      d.note ? el("p", { class: "note" }, d.note) : null,
    ));
  }
  renderCards();
}

function editDish(d) {
  editId = d ? d.id : null;
  const f = $("#dishForm");
  f.name.value = d ? d.name : "";
  f.ingredients.value = d ? d.ingredients.join(", ") : "";
  f.leaves.value = d ? d.leaves.join(", ") : "";
  f.uses.value = d ? d.uses.join(", ") : "";
  f.note.value = d ? d.note : "";
  $("#dishFormTitle").textContent = d ? `${d.name} bearbeiten` : "Neues Gericht";
  $("#btnDeleteDish").classList.toggle("hidden", !d);
  f.classList.remove("hidden");
  f.scrollIntoView({ behavior: "smooth", block: "start" });
  f.name.focus();
}

async function saveDish(e) {
  e.preventDefault();
  const f = e.target;
  const body = { name: f.name.value, ingredients: f.ingredients.value, leaves: f.leaves.value,
    uses: f.uses.value, note: f.note.value };
  try {
    await api(editId ? "PUT" : "POST", editId ? `/api/dishes/${editId}` : "/api/dishes", body);
    f.classList.add("hidden");
    toast("Gespeichert");
    await loadAll();
  } catch (err) {
    toast(err.message, true);
  }
}

async function deleteDish() {
  const d = byId(editId);
  if (!d || !confirm(`„${d.name}“ wirklich löschen? Es wird auch aus dem Wochenplan entfernt.`)) return;
  try {
    await api("DELETE", `/api/dishes/${d.id}`);
    $("#dishForm").classList.add("hidden");
    toast("Gelöscht");
    await loadAll();
  } catch (err) {
    toast(err.message, true);
  }
}

// Karten im Visitenkartenformat (85 × 55 mm), 10 pro A4 (2 × 5).
// Rückseiten mit getauschten Spalten → passt beim Duplex über die lange Kante.
const PER_SHEET = 10;
function renderCards() {
  const box = $("#printCards");
  box.replaceChildren();
  for (let i = 0; i < state.dishes.length; i += PER_SHEET) {
    const chunk = state.dishes.slice(i, i + PER_SHEET);
    while (chunk.length < PER_SHEET) chunk.push(null);
    const front = chunk.map((d) => el("div", { class: "pcard" }, d ? [
      el("div", { class: "pcard-name" }, d.name),
      d.uses.length ? el("div", {}, "♻ verwertet: " + d.uses.join(", ")) : null,
      d.leaves.length ? el("div", {}, "hinterlässt: " + d.leaves.join(", ")) : null,
      d.note ? el("div", { class: "note" }, d.note) : null,
    ] : []));
    const mirrored = chunk.map((_, k) => chunk[k % 2 ? k - 1 : k + 1]);
    const back = mirrored.map((d) => el("div", { class: "pcard back" }, d ? [
      el("div", { class: "pcard-sub" }, d.name + " – Einkauf"),
      el("ul", {}, d.ingredients.map((x) => el("li", {}, "☐ " + x))),
    ] : []));
    box.append(el("div", { class: "sheet" }, front), el("div", { class: "sheet" }, back));
  }
}

// ---------- Einkauf

// „Hackfleisch (gemischt)“ → Name „Hackfleisch“, Detail „gemischt“ (Detail geht als Beschreibung an Bring!)
function splitIngredient(x) {
  const m = x.match(/^(.*?)\s*\(([^()]*)\)\s*$/);
  return m && m[1].trim() ? { name: m[1].trim(), detail: m[2].trim() } : { name: x.trim(), detail: "" };
}

function shopItems() {
  const map = new Map();
  state.plan.days.forEach((id) => {
    const d = byId(id);
    if (!d) return;
    for (const x of d.ingredients) {
      const { name, detail } = splitIngredient(x);
      const e = map.get(lc(name)) || { name, details: [], dishes: [] };
      for (const t of detail.split(",").map((s) => s.trim()).filter(Boolean))
        if (!e.details.some((u) => lc(u) === lc(t))) e.details.push(t);
      e.dishes.push(d.name);
      map.set(lc(name), e);
    }
  });
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, "de"));
}

// Beschreibung für Bring!: Details und Anzahl, z. B. „vegan, 3×“
function bringDescription(it) {
  const parts = [...it.details];
  if (it.dishes.length > 1) parts.push(`${it.dishes.length}×`);
  return parts.join(", ");
}

function renderShop() {
  const items = shopItems();
  const list = $("#shopList");
  list.replaceChildren();
  if (!items.length) list.append(el("li", { class: "muted" }, "Noch nichts geplant."));
  else list.append(el("li", { class: "shop-all" },
    el("label", {},
      el("input", { type: "checkbox", checked: true, id: "shopAll", onchange: toggleShopAll }),
      el("span", {}, "Alle"),
    )));
  items.forEach((it, i) => list.append(el("li", {},
    el("label", {},
      el("input", { type: "checkbox", checked: true, "data-i": i, onchange: syncShopAll }),
      el("span", {}, it.name + (bringDescription(it) ? ` (${bringDescription(it)})` : "")),
      el("small", { class: "muted" }, " für " + [...new Set(it.dishes)].join(", ")),
    ))));
  const ok = state.config.bring;
  $("#btnSendBring").disabled = !ok || !items.length;
  $("#bringInfo").textContent = ok ? "" : "Bring! ist noch nicht konfiguriert (siehe Doku).";
}

// „Alle“: setzt alle Zutaten; bei Teilauswahl („teilweise“) werden alle angehakt.
function toggleShopAll(e) {
  for (const c of document.querySelectorAll("#shopList input[data-i]")) c.checked = e.target.checked;
  e.target.indeterminate = false;
}

function syncShopAll() {
  const all = $("#shopAll");
  if (!all) return;
  const boxes = [...document.querySelectorAll("#shopList input[data-i]")];
  const n = boxes.filter((c) => c.checked).length;
  all.checked = n === boxes.length;
  all.indeterminate = n > 0 && n < boxes.length;
}

async function sendBring() {
  const items = shopItems();
  const chosen = [...document.querySelectorAll("#shopList input[data-i]:checked")].map((c) => items[Number(c.dataset.i)]);
  if (!chosen.length) return toast("Nichts ausgewählt");
  const btn = $("#btnSendBring");
  btn.disabled = true;
  try {
    const r = await api("POST", "/api/bring", {
      items: chosen.map((it) => ({ name: it.name, description: bringDescription(it) })),
    });
    if (r.failed.length) toast(`${r.sent.length} gesendet, Fehler bei: ${r.failed.map((f) => f.name).join(", ")}`, true);
    else toast(`${r.sent.length} Zutaten an Bring! gesendet`);
  } catch (e) {
    toast(e.message, true);
  }
  btn.disabled = false;
}

// ---------- Statistik

function renderStats() {
  const s = state.stats, box = $("#statsBox");
  box.replaceChildren();
  if (!s || !s.weeks) {
    box.append(el("p", { class: "hint" },
      "Noch keine Statistik. Sie entsteht, sobald du eine Woche mit „Board zurücksetzen“ abschließt."));
    return;
  }
  renderStatsBody(s, box);
  renderHistory(box);
}

async function deleteWeek(w) {
  const label = new Date(w.week_start + "T12:00:00").toLocaleDateString("de-DE");
  if (!confirm(`Woche ab ${label} aus Verlauf und Statistik löschen?`)) return;
  try {
    await api("DELETE", `/api/history/${w.id}`);
    toast("Woche gelöscht");
    await loadAll();
  } catch (e) {
    toast(e.message, true);
  }
}

function renderHistory(box) {
  box.append(el("h3", {}, "Verlauf"), el("ul", { class: "history" }, state.history.map((w) => el("li", {},
    el("div", {},
      el("b", {}, "Woche ab " + new Date(w.week_start + "T12:00:00").toLocaleDateString("de-DE")),
      el("div", { class: "muted" }, w.days.map((d, i) => d ? `${DAYS[i].slice(0, 2)}: ${d}` : null).filter(Boolean).join(" · ")),
    ),
    el("button", { class: "danger small", title: "Woche löschen", "aria-label": "Woche löschen", onclick: () => deleteWeek(w) }, "🗑"),
  ))));
}

function renderStatsBody(s, box) {
  const quote = s.planned_days ? Math.round((100 * s.chain_days) / s.planned_days) : 0;
  box.append(el("div", { class: "tiles" },
    el("div", { class: "tile" }, el("b", {}, s.weeks), "Wochen geplant"),
    el("div", { class: "tile" }, el("b", {}, s.planned_days), "Mittagessen"),
    el("div", { class: "tile" }, el("b", {}, quote + " %"), "mit Resten vom Vortag"),
  ));
  const rows = [...s.dishes];
  for (const d of state.dishes) if (!rows.some((r) => lc(r.name) === lc(d.name))) rows.push({ name: d.name, count: 0 });
  box.append(el("h3", {}, "Gerichte"), el("table", {},
    el("thead", {}, el("tr", {}, el("th", {}, "Gericht"), el("th", {}, "Wie oft"), el("th", {}, "Zuletzt"))),
    el("tbody", {}, rows.map((r) => el("tr", {},
      el("td", {}, r.name), el("td", { class: "num" }, r.count),
      el("td", {}, r.count ? `${new Date(r.last + "T12:00:00").toLocaleDateString("de-DE")} (${r.days_since > 0 ? `vor ${r.days_since} Tagen` : r.days_since === 0 ? "heute" : "geplant"})` : "noch nie"),
    ))),
  ));
  if (s.ingredients.length)
    box.append(el("h3", {}, "Häufigste Einkäufe"),
      el("ol", { class: "top-list" }, s.ingredients.map((i) => el("li", {}, `${i.name} (${i.count}×)`))));
}

// ---------- Start

document.querySelectorAll("nav button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll("nav button, .tab").forEach((x) => x.classList.remove("active"));
  b.classList.add("active");
  $("#" + b.dataset.tab).classList.add("active");
}));
$("#weekStart").addEventListener("change", (e) => {
  if (!e.target.value) return;
  state.plan.week_start = e.target.value;
  savePlan().then(() => api("GET", "/api/plan").then((p) => { state.plan = p; renderWeek(); }));
});
$("#btnRandom").addEventListener("click", fillRandom);
$("#btnReset").addEventListener("click", resetBoard);
$("#btnPrintWeek").addEventListener("click", () => printWith("print-week"));
$("#btnPrintCards").addEventListener("click", () => printWith("print-cards"));
$("#btnNewDish").addEventListener("click", () => editDish(null));
$("#btnCancelDish").addEventListener("click", () => $("#dishForm").classList.add("hidden"));
$("#btnDeleteDish").addEventListener("click", deleteDish);
$("#dishForm").addEventListener("submit", saveDish);
$("#btnSendBring").addEventListener("click", sendBring);
loadAll().catch((e) => toast(e.message, true));
