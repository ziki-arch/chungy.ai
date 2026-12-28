/* Infinity Loot Roll Checker
 * Roll math mirrors MMOCoreORB/src/server/zone/managers/loot/LootManagerImplementation.cpp
 * (createLootObject) and CraftingValues::recalculateValues. Data: data/items.js (tools/build_data.py).
 */
(function () {
  "use strict";
  const D = window.LOOT_DATA;
  const CFG = D.config;
  const LMIN = D.levelMin, LMAX = D.levelMax;
  const YMOD = CFG.yellowModifier;
  const $ = (s) => document.querySelector(s);
  const el = (tag, attrs, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k === "html") n.innerHTML = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat()) if (c != null) n.append(c.nodeType ? c : document.createTextNode(c));
    return n;
  };

  const CATS = [
    { id: "all", label: "All", icon: "icon_target" },
    { id: "ranged", label: "Ranged", icon: "icon_ranged", match: ["ranged"] },
    { id: "melee", label: "Melee", icon: "icon_melee", match: ["melee"] },
    { id: "armor", label: "Armor", icon: "icon_armor", match: ["armor", "clothing"] },
    { id: "comp", label: "Components", icon: "icon_component", match: ["wcomp", "acomp", "ocomp"] },
    { id: "other", label: "Other", icon: "icon_info", match: ["other"] },
  ];
  const CAT_ICON = { ranged: "icon_ranged", melee: "icon_melee", armor: "icon_armor", clothing: "icon_armor",
    wcomp: "icon_component", acomp: "icon_component", ocomp: "icon_component", other: "icon_info" };
  const CAT_NAME = { ranged: "Ranged weapon", melee: "Melee weapon", armor: "Armor", clothing: "Wearable",
    wcomp: "Weapon component", acomp: "Armor component", ocomp: "Component", other: "Misc." };
  const TIERS = {
    normal: { label: "Normal", exc: 1, yellow: false },
    yellow: { label: "Yellow", exc: 1, yellow: true },
    exceptional: { label: "Exceptional", exc: CFG.exceptionalModifier, yellow: false },
    legendary: { label: "Legendary", exc: CFG.legendaryModifier, yellow: false },
  };

  const state = { cat: "all", item: null, tier: "normal", level: "auto", customLevel: 300, values: {}, boost: {} };
  const ITEMS = D.items;
  const BY_ID = Object.fromEntries(ITEMS.map((x) => [x.id, x]));

  /* ---------- roll math (ported from C++) ---------- */
  const clampL = (L) => Math.max(LMIN, Math.min(LMAX, Math.round(L)));

  function levelScale(lo, hi, L, exc) {
    let min = lo, max = hi;
    let minMod = max > min ? 2000 : -2000, maxMod = max > min ? 500 : -500;
    if (max > min && min >= 0) { min = (min * L / minMod + min) * exc; max = (max * L / maxMod + max) * exc; }
    else if (max > min && max <= 0) { minMod *= -1; maxMod *= -1; min = (min * L / minMod + min) / exc; max = (max * L / maxMod + max) / exc; }
    else if (max > min) { minMod *= -1; min = (min * L / minMod + min) / exc; max = (max * L / maxMod + max) * exc; }
    else if (max < min && max >= 0) { min = (min * L / minMod + min) / exc; max = (max * L / maxMod + max) / exc; }
    else if (max < min && min <= 0) { minMod *= -1; maxMod *= -1; min = (min * L / minMod + min) * exc; max = (max * L / maxMod + max) * exc; }
    else { maxMod *= -1; min = (min * L / minMod + min) / exc; max = (max * L / maxMod + max) * exc; }
    return [min, max];
  }
  function yellowScale(min, max) {
    const y = YMOD;
    if (max > min && min >= 0) return [min * y, max * y];
    if (max > min && max <= 0) return [min / y, max / y];
    if (max > min) return [min / y, max * y];
    if (max < min && max >= 0) return [min / y, max / y];
    if (max < min && min <= 0) return [min * y, max * y];
    return [min / y, max * y];
  }
  /** [worst, best] for a stat. "best" is the template's max end (percentage 1.0). */
  function statRange(s, L, tierKey, boosted) {
    const t = TIERS[tierKey];
    let min = s.lo, max = s.hi;
    if (s.k === "U") return [min, max];
    if (s.k === "C") { if (t.exc > 1) { min *= YMOD; max *= YMOD; } }
    else [min, max] = levelScale(min, max, clampL(L), t.exc);
    if (t.exc === 1 && t.yellow && boosted) [min, max] = yellowScale(min, max);
    return [min, max];
  }
  /** Integer-precision stats roll one of R+1 evenly spaced steps (Mantis #7869 code path). */
  const steps = (s) => (s.p === 0 ? Math.trunc(Math.abs(s.hi - s.lo)) : 0);
  const canBoost = (s) => s.k !== "U";

  function tolFor(raw) {
    const m = String(raw).trim().match(/\.(\d+)/);
    const dec = m ? m[1].length : 0;
    return Math.max(0.5 * Math.pow(10, -dec), 0.005) + 1e-9;
  }
  /**
   * The true values that the examine window would show as `v`.
   * dm "t": the server stores the stat as a whole number with an (int) cast, cutting toward zero,
   * e.g. a rolled 9.8 Health cost shows as 9. "t1": cut to 1 decimal (Math::getPrecision), e.g.
   * a 0.68 attack speed shows as 0.6. "r0"/"r1": rounded to 0/1 decimals.
   * No dm: tolerance from the decimals typed.
   */
  function valInterval(s, raw, v) {
    const e = 1e-6;
    if (s.dm === "t") return v > 0 ? [v - e, v + 1 - e] : v < 0 ? [v - 1 + e, v + e] : [-1 + e, 1 - e];
    if (s.dm === "t1") return v >= 0 ? [v - e, v + 0.1 - e] : [v - 0.1 + e, v + e];
    if (s.dm === "r0") return [v - 0.5 - e, v + 0.5 + e];
    if (s.dm === "r1") return [v - 0.05 - e, v + 0.05 + e];
    const tol = tolFor(raw);
    return [v - tol, v + tol];
  }
  /** Show a computed value the way the examine window would. */
  function dispFmt(s, v) {
    if (!isFinite(v)) return "?";
    if (s.dm === "t") return String(Math.trunc(v));
    if (s.dm === "t1") return (Math.trunc(v * 10 + 1e-6) / 10).toFixed(1);
    if (s.dm === "r0") return String(Math.round(v));
    if (s.dm === "r1") return (Math.round(v * 10) / 10).toFixed(1);
    return fmt(v);
  }

  function isBoosted(s, v) {
    if (!TIERS[state.tier].yellow || !canBoost(s)) return false;
    const o = state.boost[s.a];
    if (o === true || o === false) return o;
    if (state.inferred) return s.a === state.inferred;
    return autoBoost(s, v);
  }
  const hasManualBoost = () => Object.values(state.boost).some((o) => o === true || o === false);

  /**
   * True if every entered stat lands exactly on one of its roll steps at level L.
   * Checked against a real drop on 2026-12-27: a yellow Jawa Ion Rifle fit exactly at one level,
   * with its one boosted stat, and at no level without the boost.
   */
  function exactFit(L, tierKey, entered, boostedSet) {
    for (const { s, v, raw } of entered) {
      const boosted = TIERS[tierKey].yellow && boostedSet.has(s.a);
      const [w, b] = statRange(s, L, tierKey, boosted);
      const [ilo, ihi] = valInterval(s, raw, v);
      const R = steps(s);
      if (R > 0) {
        let hit = false;
        for (let j = 0; j <= R && !hit; j++) { const val = w + (j / R) * (b - w); hit = val >= ilo && val <= ihi; }
        if (!hit) return false;
      } else if (!(ihi >= Math.min(w, b) && ilo <= Math.max(w, b))) return false;
    }
    return true;
  }
  function exactLevels(tierKey, entered, boostedSet) {
    const fl = fixedLevel();
    const levels = fl != null ? [fl] : Array.from({ length: LMAX - LMIN + 1 }, (_, i) => i + LMIN);
    return levels.filter((L) => exactFit(L, tierKey, entered, boostedSet));
  }
  /**
   * Yellow items: find the boosted stat. If no boost fits exactly but exactly one single-stat
   * boost does, that stat is the yellow one. Sets state.inferred and state.exact (levels).
   */
  function inferExact(entered) {
    state.inferred = null; state.exact = null;
    const stepped = entered.filter((e) => steps(e.s) > 0);
    if (stepped.length < 3) return;  // too few stats to tell anything apart
    const tier = state.tier;
    if (TIERS[tier].yellow && !hasManualBoost()) {
      const none = exactLevels(tier, entered, new Set());
      if (none.length) { state.exact = none; return; }
      const hits = entered.filter((e) => canBoost(e.s))
        .map((e) => ({ a: e.s.a, levels: exactLevels(tier, entered, new Set([e.s.a])) }))
        .filter((h) => h.levels.length);
      if (hits.length === 1) { state.inferred = hits[0].a; state.exact = hits[0].levels; }
      return;
    }
    const set = new Set(entered.filter((e) => isBoosted(e.s, e.v)).map((e) => e.s.a));
    const ex = exactLevels(tier, entered, set);
    if (ex.length) state.exact = ex;
  }
  function autoBoost(s, v) {
    if (v == null) return false;
    const L = fixedLevel() ?? LMAX;
    const [w, b] = statRange(s, L, "normal", false);
    const [ilo, ihi] = valInterval(s, state.values[s.a], v);
    return b >= w ? ilo > b : ihi < b;
  }

  /** Evaluate all entered stats at level L for a tier. */
  function evaluate(L, tierKey, entered, withPct = true) {
    let ok = true;
    const out = entered.map(({ s, v, raw }) => {
      const boosted = TIERS[tierKey].yellow && canBoost(s) && (tierKey === state.tier ? isBoosted(s, v) : autoBoost(s, v));
      const [w, b] = statRange(s, L, tierKey, boosted);
      const R = steps(s);
      const span = b - w;
      const [ilo, ihi] = valInterval(s, raw, v);
      const rlo = Math.min(w, b), rhi = Math.max(w, b);
      const inRange = ihi >= rlo && ilo <= rhi;
      if (!inRange) ok = false;
      // Position from the middle of the values that display as v, kept inside the range.
      const c = Math.max(rlo, Math.min(rhi, (Math.max(ilo, rlo) + Math.min(ihi, rhi)) / 2));
      let p = span === 0 ? 1 : (inRange ? c - w : v - w) / span;
      let k = null;
      if (R > 0) {
        k = Math.round(Math.max(0, Math.min(1, p)) * R);
        // Prefer a roll step whose value actually displays as v.
        let bestK = null, bestD = Infinity;
        for (let j = 0; j <= R; j++) {
          const val = w + (j / R) * span;
          if (val >= ilo && val <= ihi) { const d = Math.abs(val - c); if (d < bestD) { bestD = d; bestK = j; } }
        }
        if (bestK != null) k = bestK;
      }
      const pc = Math.max(0, Math.min(1, R > 0 ? k / R : p));
      return { s, v, w, b, R, k, p: pc, rawP: p, inRange, boosted };
    });
    return { L, ok, stats: out, pct: withPct ? overallPct(out) : null };
  }

  /** Percentile of the item's summed roll position among all possible items (exact-ish convolution). */
  function overallPct(stats) {
    const use = stats.filter((x) => !x.s.bad);
    if (!use.length) return null;
    const G = 60;
    let dist = [1], S = 0;
    for (const x of use) {
      const pmf = new Array(G + 1).fill(0);
      if (x.R > 0) for (let k = 0; k <= x.R; k++) pmf[Math.round((k / x.R) * G)] += 1 / (x.R + 1);
      else pmf.fill(1 / (G + 1));
      const nd = new Array(dist.length + G).fill(0);
      for (let i = 0; i < dist.length; i++) if (dist[i]) for (let j = 0; j <= G; j++) nd[i + j] += dist[i] * pmf[j];
      dist = nd;
      S += Math.round(x.p * G);
    }
    let below = 0;
    for (let i = 0; i < S; i++) below += dist[i];
    return Math.max(0, Math.min(1, below + dist[S] / 2));
  }

  /* ---------- tier odds (repo config; live may differ) ---------- */
  function tierOdds(L) {
    const adj = Math.floor((Math.max(clampL(L), 50) - 50) / 10 + 0.5);
    const pLeg = Math.min(1, (adj + 1) / (CFG.legendaryChance + 1));
    const pExc = (1 - pLeg) * Math.min(1, (adj + 1) / (CFG.exceptionalChance + 1));
    return { pLeg, pExc, pYellowStat: 1 / (CFG.yellowChance + 1) };
  }
  const oneIn = (p) => (p > 0 ? "1 in " + Math.round(1 / p).toLocaleString() : "never");

  /* ---------- formatting ---------- */
  function fmt(v) {
    if (!isFinite(v)) return "?";
    const a = Math.abs(v);
    const d = a >= 100 ? 0 : a >= 10 ? 1 : 2;
    return Number(v.toFixed(d)).toLocaleString(undefined, { maximumFractionDigits: d });
  }
  const pctTxt = (p) => Math.round(p * 100) + "%";
  function grade(p) {
    if (p >= 0.95) return ["God roll", "g-god"];
    if (p >= 0.85) return ["Excellent", "g-ex"];
    if (p >= 0.65) return ["Good", "g-good"];
    if (p >= 0.35) return ["Average", "g-avg"];
    if (p >= 0.15) return ["Below average", "g-low"];
    return ["Poor", "g-poor"];
  }
  const prettyKey = (id) => id.replace(/_/g, " ");

  /* ---------- level selection ---------- */
  function fixedLevel() {
    if (state.level === "auto") return null;
    if (state.level === "custom") return clampL(state.customLevel || LMAX);
    const i = +state.level.slice(4);
    const src = state.item && state.item.src[i];
    return src ? clampL(src[1]) : null;
  }

  /* ---------- UI: categories + search ---------- */
  function renderCats() {
    const box = $("#cats");
    box.replaceChildren(...CATS.map((c) => el("button", {
      type: "button", class: "cat", "aria-pressed": String(state.cat === c.id),
      onclick: () => { state.cat = c.id; renderCats(); openResults(true); $("#search").focus(); },
    }, el("img", { src: `img/${c.icon}.png`, alt: "" }), c.label)));
  }
  let activeIdx = -1, shown = [];
  function filtered() {
    const q = $("#search").value.trim().toLowerCase();
    const cat = CATS.find((c) => c.id === state.cat);
    const toks = q.split(/\s+/).filter(Boolean);
    return ITEMS.filter((x) => (!cat.match || cat.match.includes(x.c)) &&
      toks.every((t) => (x.n + " " + x.id + " " + (x.n2 || "")).toLowerCase().replace(/_/g, " ").includes(t)));
  }
  function openResults(force) {
    const ul = $("#results");
    const q = $("#search").value.trim();
    if (!q && !force) { closeResults(); return; }
    shown = filtered().slice(0, 80);
    activeIdx = shown.length ? 0 : -1;
    ul.replaceChildren(...(shown.length ? shown.map((x, i) => el("li", {
      role: "option", id: "opt-" + i, "aria-selected": String(i === activeIdx),
      onmousedown: (e) => { e.preventDefault(); pick(x); },
    }, el("img", { src: itemImg(x), alt: "", class: x.im ? "pic" : null, loading: "lazy" }),
      el("span", {}, x.n, x.n2 ? el("span", { class: "rsub", text: " · " + prettyKey(x.n2) }) : null),
      el("span", { class: "rmeta", text: x.srcN ? `${x.srcN} droppers` : "no public dropper" })))
      : [el("li", { class: "none", text: "No matching items." })]));
    ul.hidden = false;
    $("#search").setAttribute("aria-expanded", "true");
  }
  function closeResults() { $("#results").hidden = true; $("#search").setAttribute("aria-expanded", "false"); }
  function moveActive(d) {
    if (!shown.length) return;
    activeIdx = (activeIdx + d + shown.length) % shown.length;
    [...$("#results").children].forEach((li, i) => li.setAttribute("aria-selected", String(i === activeIdx)));
    const li = $("#opt-" + activeIdx);
    if (li) { li.scrollIntoView({ block: "nearest" }); $("#search").setAttribute("aria-activedescendant", li.id); }
  }

  function pick(item, keep) {
    state.item = item;
    if (!keep) { state.values = {}; state.boost = {}; state.level = "auto"; }
    $("#search").value = "";
    closeResults();
    renderPicked();
    renderLevelSelect();
    renderRows();
    update();
  }
  /** Rendered client model (tools/render_icons.py) when there is one, else the category icon. */
  const itemImg = (x) => (x.im ? `img/items/${x.id}.png` : `img/${CAT_ICON[x.c]}.png`);

  function renderPicked() {
    const x = state.item, box = $("#picked");
    if (!x) { box.hidden = true; return; }
    box.hidden = false;
    box.classList.toggle("has-pic", !!x.im);
    box.replaceChildren(el("img", { src: itemImg(x), alt: "", class: x.im ? "pic" : null }),
      el("div", {}, el("div", { class: "pname", text: x.n + (x.d ? " *" : "") }),
        el("div", { class: "pmeta", text: `${CAT_NAME[x.c]} · ${x.n2 ? prettyKey(x.n2) + " · " : ""}${x.s.length} rolled stat${x.s.length > 1 ? "s" : ""}` })));
    box.title = x.d ? "* Name made from the loot file name. The in-game name may differ." : "";
  }

  function renderLevelSelect() {
    const sel = $("#level-mode");
    const x = state.item;
    const opts = [el("option", { value: "auto", text: "Not sure: work it out from my numbers" }),
      el("option", { value: "custom", text: "Enter a creature level…" })];
    if (x && x.src.length) {
      opts.push(el("optgroup", { label: "Known droppers (public spawns)" },
        x.src.map((s, i) => el("option", { value: "src:" + i,
          text: `${s[0]}: level ${s[1]}${s[1] > LMAX ? " (counts as 300)" : ""}, ${s[2] >= 0.01 ? s[2].toFixed(2) : "<0.01"}% per kill` }))));
    }
    sel.replaceChildren(...opts);
    sel.value = state.level;
    if (sel.value !== state.level) { state.level = "auto"; sel.value = "auto"; }
    $("#custom-level-row").hidden = state.level !== "custom";
    $("#custom-level").value = state.customLevel;
  }

  /* ---------- stat rows ---------- */
  function renderRows() {
    const x = state.item, rows = $("#rows");
    $("#empty").hidden = !!x;
    $("#share").disabled = $("#clear").disabled = !x;
    if (!x) { rows.replaceChildren(); $("#verdict").hidden = true; $("#sources").hidden = true; return; }
    let lastGroup = null;
    rows.replaceChildren(...x.s.flatMap((s) => {
      const head = s.g && s.g !== lastGroup ? [el("div", { class: "grp", text: s.g })] : [];
      lastGroup = s.g || null;
      s.bad = s.p === 0 && steps(s) === 0;
      const id = "in-" + s.a;
      const input = el("input", { id, type: "text", inputmode: "decimal", placeholder: "—", value: state.values[s.a] ?? "",
        "aria-describedby": "bar-" + s.a, oninput: (e) => { state.values[s.a] = e.target.value; update(); } });
      const tagTxt = s.k === "U" ? "no level scaling" : s.k === "C" ? "count" : null;
      // No checkbox: a boosted / multiplied row is highlighted instead (see update()).
      // On yellow items, clicking the stat name marks or unmarks it as the ×1.5 stat by hand.
      const name = el("span", { class: "ln", id: "ln-" + s.a, onclick: (e) => {
        if (!TIERS[state.tier].yellow || !canBoost(s)) return;
        e.preventDefault();
        const v = enteredStats().find((x) => x.s.a === s.a)?.v;
        state.boost[s.a] = !isBoosted(s, v);
        update();
      } }, s.l, tagTxt ? el("span", { class: "tag", text: tagTxt }) : null, el("span", { class: "mult", id: "mult-" + s.a, hidden: true }));
      return [...head, el("div", { class: "row" + (s.g ? " in-grp" : ""), id: "row-" + s.a },
        el("label", { class: "lbl", for: id },
          name,
          s.h ? el("span", { class: "lh", text: s.h }) : null),
        el("div", {}, input),
        el("div", { class: "bar", id: "bar-" + s.a },
          el("div", { class: "track" }), el("div", { class: "ticks" }), el("div", { class: "marker", hidden: true }),
          el("div", { class: "ends" }, el("span"), el("span"))),
        el("div", { class: "pct", id: "pct-" + s.a }))];
    }));
  }

  function enteredStats() {
    const x = state.item;
    return x.s.map((s) => {
      const raw = (state.values[s.a] ?? "").toString().replace(/,/g, "").replace(/%$/, "").trim();
      const v = raw === "" ? null : Number(raw);
      return { s, v: raw === "" || !isFinite(v) ? null : v, raw };
    });
  }

  /* ---------- main update ---------- */
  function update() {
    const x = state.item;
    if (!x) return;
    const tier = state.tier;
    const all = enteredStats();
    const entered = all.filter((e) => e.v != null && !e.s.bad);
    const fixed = fixedLevel();
    let refL, evalRef, feasible = null, lo = null, hi = null;
    inferExact(entered);
    const exactL = fixed == null && state.exact && state.exact.length === 1 ? state.exact[0] : null;

    if (fixed != null) {
      refL = fixed;
      evalRef = evaluate(refL, tier, entered);
    } else if (exactL != null) {
      refL = exactL;
      evalRef = evaluate(refL, tier, entered);
      feasible = [evalRef];
    } else if (entered.length) {
      feasible = [];
      for (let L = LMIN; L <= LMAX; L++) { const r = evaluate(L, tier, entered, false); if (r.ok) feasible.push(r); }
      if (feasible.length) {
        lo = evaluate(feasible[0].L, tier, entered);
        hi = evaluate(feasible[feasible.length - 1].L, tier, entered);
        refL = hi.L; evalRef = hi;
      } else { refL = LMAX; evalRef = evaluate(refL, tier, entered); }
    } else {
      refL = topSourceLevel() ?? LMAX;
      evalRef = null;
    }

    // rows
    const byAttr = evalRef ? Object.fromEntries(evalRef.stats.map((r) => [r.s.a, r])) : {};
    for (const { s, v } of all) {
      const row = $("#row-" + s.a);
      const boosted = isBoosted(s, v);
      const [w, b] = statRange(s, refL, tier, boosted);
      const R = steps(s);
      const bar = $("#bar-" + s.a);
      bar.querySelector(".ends").replaceChildren(el("span", { html: `worst <b>${dispFmt(s, w)}</b>` }), el("span", { html: `best <b>${dispFmt(s, b)}</b>` }));
      const ticks = bar.querySelector(".ticks");
      ticks.replaceChildren(...(R > 0 && R <= 24 ? Array.from({ length: R + 1 }, (_, k) => el("i", { style: `left:${(k / R) * 100}%` })) : []));
      // Highlight multiplied rows: gold = yellow ×1.5 stat, blue = Exceptional, orange = Legendary.
      const tt = TIERS[tier];
      const multTxt = tt.yellow ? (boosted ? "×1.5" : null)
        : tt.exc > 1 && s.k !== "U" ? (s.k === "C" ? "×1.5" : "×" + tt.exc) : null;
      row.classList.toggle("hl-yellow", !!(tt.yellow && boosted));
      row.classList.toggle("hl-exc", !!multTxt && tier === "exceptional");
      row.classList.toggle("hl-leg", !!multTxt && tier === "legendary");
      const mb = $("#mult-" + s.a);
      mb.hidden = !multTxt; mb.textContent = multTxt || "";
      const ln = $("#ln-" + s.a);
      ln.classList.toggle("clickable", !!(tt.yellow && canBoost(s)));
      ln.title = tt.yellow && canBoost(s) ? (boosted ? "Click if this stat is NOT the boosted one" : "Click to mark this as the boosted (×1.5) stat") : "";
      const old = row.querySelector(".msg"); if (old) old.remove();
      const r = byAttr[s.a];
      const mk = bar.querySelector(".marker"), pc = $("#pct-" + s.a);
      row.classList.toggle("bad", !!(r && !r.inRange));
      row.classList.toggle("off", !r);
      if (s.bad) {
        pc.replaceChildren(el("small", { text: "not graded" }));
        row.append(el("div", { class: "msg", style: "color:var(--muted)", text: "This stat's base range is under 1 with whole-number precision, which hits a server edge case. Skipped." }));
        mk.hidden = true; continue;
      }
      if (!r) { mk.hidden = true; pc.className = "pct"; pc.replaceChildren(); continue; }
      mk.hidden = false;
      mk.style.left = (r.p * 100) + "%";
      pc.replaceChildren(pctTxt(r.p), el("small", { text: r.R > 0 ? `step ${r.k} of ${r.R}` : "of range" }));
      pc.className = "pct " + grade(r.p)[1];
      if (!r.inRange) {
        const above = (r.b >= r.w) ? r.v > Math.max(r.w, r.b) : r.v < Math.min(r.w, r.b);
        row.append(el("div", { class: "msg", text: above
          ? `Better than this tier can roll at level ${refL}.${TIERS[tier].yellow && !boosted ? " Click the stat name if this is the boosted one." : " Check the tier or the creature level."}`
          : `Worse than this tier can roll at level ${refL}. Check the tier, the creature level or the number.` }));
      }
    }

    renderVerdict({ entered, evalRef, refL, fixed, feasible, lo, hi, exactL });
    renderSources(feasible, fixed);
    writeHash();
  }

  function topSourceLevel() {
    const s = state.item && state.item.src[0];
    return s ? clampL(s[1]) : null;
  }

  function otherTiersThatFit(entered) {
    const fit = [];
    for (const t of Object.keys(TIERS)) {
      if (t === state.tier) continue;
      const fl = fixedLevel();
      const levels = fl != null ? [fl] : Array.from({ length: LMAX }, (_, i) => i + 1);
      if (levels.some((L) => evaluate(L, t, entered, false).ok)) fit.push(TIERS[t].label);
    }
    return fit;
  }

  function renderVerdict({ entered, evalRef, refL, fixed, feasible, lo, hi, exactL }) {
    const box = $("#verdict");
    const t = TIERS[state.tier];
    const odds = tierOdds(refL);
    const oddsLine = state.tier === "legendary" ? `Legendary odds at level ${refL}: about ${oneIn(odds.pLeg)} drops.`
      : state.tier === "exceptional" ? `Exceptional odds at level ${refL}: about ${oneIn(odds.pExc)} drops.`
      : state.tier === "yellow" ? `Each stat has about a ${oneIn(odds.pYellowStat)} chance to roll ×1.5.` : "";
    if (!entered.length) {
      box.hidden = false; box.className = "verdict";
      box.replaceChildren(el("div", { class: "score", html: "—<small>roll</small>" }),
        el("div", { class: "grade", text: "Enter your stats" }),
        el("div", { class: "vline", html: `Ranges shown are for a <b>${t.label}</b> drop at creature level <b>${refL}</b>${fixed == null ? " (the top dropper's level; it updates as you type)" : ""}.` }),
        el("div", { class: "vline", text: oddsLine }));
      return;
    }
    if (!evalRef.ok) {
      const fits = otherTiersThatFit(entered);
      box.hidden = false; box.className = "verdict warn";
      box.replaceChildren(el("div", { class: "score", html: "?<small>no fit</small>" }),
        el("div", { class: "grade", text: `These numbers don't fit a ${t.label} roll${fixed != null ? " at level " + refL : " at any level"}` }),
        el("div", { class: "vline", html: fits.length ? `They do fit: <b>${fits.join(", ")}</b>. Try switching the name color above.` :
          (t.yellow ? "If one stat looks boosted, click its name to mark it. " : "") + "Check for typos and make sure the right item is picked. Items from private Infinity loot tables can roll differently." }),
        el("div", { class: "vline", text: "Marked rows are outside the possible range." }));
      return;
    }
    const p = evalRef.pct;
    const [g, gc] = grade(p);
    const lines = [];
    if (state.inferred) {
      const bs = state.item.s.find((s) => s.a === state.inferred);
      const name = bs ? (bs.g ? `${bs.g}: ${bs.l}` : bs.l) : state.inferred;
      lines.push(`The yellow ×1.5 boost is on <b>${esc(name)}</b>. It's the only stat that makes every number land exactly on a possible roll.`);
    }
    if (fixed != null) {
      lines.push(`Better than <b>${pctTxt(p)}</b> of ${t.label.toLowerCase()} ${esc(state.item.n)} drops from a level-${refL} creature.`);
    } else if (exactL != null) {
      lines.push(`Every stat lands exactly on a possible roll only at creature level <b>${exactL}</b>, so that's almost certainly the level of whatever dropped it. Better than <b>${pctTxt(p)}</b> of drops at that level.`);
    } else if (lo && hi && lo.L !== hi.L) {
      lines.push(`Fits creature levels <b>${lo.L}–${hi.L}${hi.L === LMAX ? "+" : ""}</b>. From a level-${hi.L} creature it beats <b>${pctTxt(hi.pct)}</b> of drops. If it came from a level-${lo.L} creature, it beats <b>${pctTxt(lo.pct)}</b>.`);
    } else {
      lines.push(`Only fits creature level <b>${refL}</b>. Better than <b>${pctTxt(p)}</b> of drops at that level.`);
    }
    const n = evalRef.stats.length;
    lines.push(`Based on ${n} stat${n > 1 ? "s" : ""}. ${oddsLine}`);
    box.hidden = false; box.className = "verdict";
    box.replaceChildren(el("div", { class: "score " + gc, html: `${pctTxt(p)}<small>${fixed == null && lo && lo.L !== hi.L ? "worst case" : "percentile"}</small>` }),
      el("div", { class: "grade " + gc, text: g }),
      ...lines.map((l) => el("div", { class: "vline", html: l })));
  }
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function renderSources(feasible, fixed) {
    const x = state.item, box = $("#sources");
    box.hidden = false;
    if (!x.src.length) {
      box.replaceChildren(el("h3", {}, el("img", { src: "img/icon_info.png", alt: "" }), "Who drops it"),
        el("p", { class: "more", text: "No public creature drops this. It's probably handed out by private Infinity scripts (quests, events or custom bosses), so pick “Enter a creature level” if you know it." }));
      return;
    }
    const fitSet = feasible && feasible.length ? [feasible[0].L, feasible[feasible.length - 1].L] : null;
    const rows = x.src.slice(0, 12).map((s, i) => {
      const L = clampL(s[1]);
      const fit = fitSet && L >= fitSet[0] && L <= fitSet[1];
      return el("tr", { class: fit ? "fit" : null },
        el("td", { class: "who" },
          s[4] ? el("img", { class: "mob", src: `img/mobs/${s[4]}.png`, alt: "", loading: "lazy" }) : el("span", { class: "mob none" }),
          el("a", { href: "#", onclick: (e) => { e.preventDefault(); state.level = "src:" + i; renderLevelSelect(); update(); }, text: s[0] })),
        el("td", { class: "n", text: s[1] }),
        el("td", { class: "n", text: s[2] >= 0.01 ? s[2].toFixed(2) + "%" : "<0.01%" }),
        el("td", { text: s[3] ? s[3].replace(/,/g, ", ") : "—" }));
    });
    box.replaceChildren(
      el("h3", {}, el("img", { src: "img/icon_target.png", alt: "" }), "Who drops it"),
      el("table", {}, el("thead", {}, el("tr", {}, el("th", { text: "Creature" }), el("th", { class: "n", text: "Level" }), el("th", { class: "n", text: "Drop / kill" }), el("th", { text: "Planets" }))),
        el("tbody", {}, rows)),
      el("p", { class: "more", text: (x.srcN > 12 ? `Top 12 of ${x.srcN} public droppers. ` : "") + (fitSet ? "Green = level fits your numbers. " : "") + "Click a name to grade at its level. Drop % is per kill, before server bonuses." }));
  }

  /* ---------- share / hash ---------- */
  function writeHash() {
    if (!state.item) return;
    const h = new URLSearchParams();
    h.set("i", state.item.id);
    h.set("t", state.tier);
    h.set("l", state.level === "custom" ? "c" + state.customLevel : state.level);
    for (const [k, x] of Object.entries(state.values)) if (String(x).trim() !== "") h.set("s." + k, String(x).trim());
    if (state.tier === "yellow") for (const [k, x] of Object.entries(state.boost)) h.set("b." + k, x ? "1" : "0");
    history.replaceState(null, "", "#" + h.toString());
  }
  function readHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    const item = BY_ID[h.get("i")];
    if (!item) return false;
    state.item = item;
    if (TIERS[h.get("t")]) state.tier = h.get("t");
    const l = h.get("l") || "auto";
    if (l.startsWith("c")) { state.level = "custom"; state.customLevel = +l.slice(1) || 300; }
    else state.level = l;
    state.values = {};
    state.boost = {};
    for (const [k, x] of h.entries()) {
      if (k.startsWith("s.")) state.values[k.slice(2)] = x;
      else if (k.startsWith("b.")) state.boost[k.slice(2)] = x === "1";
    }
    return true;
  }
  function toast(msg) {
    const t = el("div", { class: "toast", role: "status", text: msg });
    document.body.append(t);
    setTimeout(() => t.remove(), 1800);
  }

  /* ---------- tier buttons ---------- */
  function renderTiers() {
    document.querySelectorAll("#tiers .tier").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.tier === state.tier)));
    const hint = {
      normal: "",
      yellow: "A yellow name means one or more stats rolled ×1.5, or the item got random skill mods. The checker finds the boosted stat for you and highlights it in gold. If it picks wrong, click a stat's name to mark or unmark it.",
      exceptional: "The name ends in “(Exceptional)”.",
      legendary: "The name ends in “(Legendary)”.",
    }[state.tier];
    $("#tier-hint").textContent = hint;
  }

  /* ---------- wire up ---------- */
  function init() {
    renderCats();
    const search = $("#search");
    search.addEventListener("input", () => openResults());
    search.addEventListener("focus", () => openResults(true));
    search.addEventListener("blur", () => setTimeout(closeResults, 120));
    search.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); if ($("#results").hidden) openResults(true); else moveActive(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); moveActive(-1); }
      else if (e.key === "Enter") { if (shown[activeIdx]) { e.preventDefault(); pick(shown[activeIdx]); } }
      else if (e.key === "Escape") closeResults();
    });
    document.querySelectorAll("#tiers .tier").forEach((b) => b.addEventListener("click", () => {
      state.tier = b.dataset.tier; renderTiers(); update();
    }));
    $("#tiers").addEventListener("keydown", (e) => {
      const keys = Object.keys(TIERS);
      const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      state.tier = keys[(keys.indexOf(state.tier) + d + keys.length) % keys.length];
      renderTiers(); update();
      document.querySelector(`#tiers [data-tier="${state.tier}"]`).focus();
    });
    $("#level-mode").addEventListener("change", (e) => {
      state.level = e.target.value; $("#custom-level-row").hidden = state.level !== "custom"; update();
    });
    $("#custom-level").addEventListener("input", (e) => { state.customLevel = +e.target.value || LMAX; update(); });
    $("#clear").addEventListener("click", () => { state.values = {}; state.boost = {}; renderRows(); update(); });
    $("#share").addEventListener("click", async () => {
      writeHash();
      try { await navigator.clipboard.writeText(location.href); toast("Link copied. Paste it to show off your roll."); }
      catch { prompt("Copy this link:", location.href); }
    });
    $("#built").textContent = `Data: ${D.snapshot}. Built ${D.built}. ${ITEMS.length} items.`;

    renderTiers();
    if (readHash()) { renderTiers(); pick(state.item, true); }
  }
  init();
})();
