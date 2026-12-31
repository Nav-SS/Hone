'use strict';
/* Hone — offline training, nutrition, sleep and body-weight tracker.
   All data lives in localStorage on this device. */

const KEY = 'hone.v1';
const OFF_URL = 'https://world.openfoodfacts.org/api/v2/product/';
const OFF_FIELDS = 'product_name,brands,serving_size,serving_quantity,nutriments';

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const r0 = n => Math.round(n || 0);
const r1 = n => Math.round((n || 0) * 10) / 10;
const fmt = n => r0(n).toLocaleString();
const num = v => { const n = parseFloat(String(v ?? '').replace(',', '.')); return isFinite(n) ? n : null; };
const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
const sign = n => (n > 0 ? '+' : n < 0 ? '−' : '');
const plural = (n, w) => `${n} ${w}${Math.abs(n) === 1 ? '' : 's'}`;

const ds = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const parseD = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const today = () => ds(new Date());
const addDays = (s, n) => { const d = parseD(s); d.setDate(d.getDate() + n); return ds(d); };
const daysBetween = (a, b) => Math.round((parseD(b) - parseD(a)) / 864e5);
const fmtD = (s, o) => parseD(s).toLocaleDateString(undefined, o || { month: 'short', day: 'numeric' });
function relD(s) {
  const n = daysBetween(s, today());
  if (n === 0) return 'Today';
  if (n === 1) return 'Yesterday';
  return fmtD(s, { weekday: 'short', month: 'short', day: 'numeric' });
}
const fmtHM = h => { const m = Math.round(h * 60); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`; };

/* ---------- data ---------- */
const SEED = [
  ['Chest', ['Bench Press', 'Incline Bench Press', 'Dumbbell Bench Press', 'Incline Dumbbell Press', 'Chest Fly', 'Cable Crossover', 'Push-Up', 'Dip']],
  ['Back', ['Deadlift', 'Pull-Up', 'Chin-Up', 'Lat Pulldown', 'Barbell Row', 'Dumbbell Row', 'Seated Cable Row', 'T-Bar Row', 'Face Pull']],
  ['Shoulders', ['Overhead Press', 'Dumbbell Shoulder Press', 'Lateral Raise', 'Rear Delt Fly', 'Shrug']],
  ['Arms', ['Barbell Curl', 'Dumbbell Curl', 'Hammer Curl', 'Preacher Curl', 'Tricep Pushdown', 'Skull Crusher', 'Overhead Tricep Extension']],
  ['Legs', ['Back Squat', 'Front Squat', 'Leg Press', 'Romanian Deadlift', 'Walking Lunge', 'Bulgarian Split Squat', 'Leg Extension', 'Leg Curl', 'Hip Thrust', 'Calf Raise']],
  ['Core', ['Hanging Leg Raise', 'Cable Crunch', 'Ab Wheel Rollout']],
];
function fresh() {
  return {
    v: 1,
    settings: { calories: 2105, calAuto: true, protein: 180, carbs: 200, fat: 65, goalWeight: '', sleepTarget: 8 },
    exercises: SEED.flatMap(([g, l]) => l.map((n, i) => ({ id: 'x' + g.slice(0, 2) + i, name: n, group: g }))),
    workouts: {},   // date -> [{exId, sets:[{w, r}]}]
    foods: [],      // {id,name,brand,barcode,serving,grams,kcal,p,c,f,used}
    recipes: [],    // {id,name,yields,items:[{foodId,amount,unit,servings}],used}
    log: [],        // food log entries
    weights: {},    // date -> lb
    sleep: {},      // date (morning) -> hours
  };
}
function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const d = JSON.parse(raw), f = fresh();
      return Object.assign(f, d, { settings: Object.assign(f.settings, d.settings || {}) });
    }
  } catch (e) { /* fall through */ }
  return fresh();
}
let S = load();
let saveT;
function save() {
  clearTimeout(saveT);
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch (e) { toast('Could not save — storage is full'); }
}
const saveSoon = () => { clearTimeout(saveT); saveT = setTimeout(save, 300); };
window.addEventListener('pagehide', save);
document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });

const exById = id => S.exercises.find(e => e.id === id);
const foodById = id => S.foods.find(f => f.id === id);
const recipeById = id => S.recipes.find(r => r.id === id);
const macroKcal = s => r0((num(s.protein) || 0) * 4 + (num(s.carbs) || 0) * 4 + (num(s.fat) || 0) * 9);
const calTarget = () => S.settings.calAuto ? macroKcal(S.settings) : (num(S.settings.calories) || 0);

/* ---------- ui state ---------- */
const ui = { trainDate: today(), fuelDate: today(), sleepDate: today(), exMetric: 'top', pickMode: 'log', draft: null, amt: null, foodCtx: 'log' };
let lastDay = today();

/* ---------- training analysis ---------- */
const validSet = s => num(s.r) > 0;
function metrics(sets) {
  const v = sets.filter(validSet);
  return {
    sets: v.length,
    top: v.length ? Math.max(...v.map(s => num(s.w) || 0)) : 0,
    reps: sum(v, s => num(s.r)),
    vol: sum(v, s => (num(s.w) || 0) * num(s.r)),
  };
}
function exSessions(exId) {
  return Object.keys(S.workouts).sort().map(d => {
    const e = S.workouts[d].find(x => x.exId === exId && x.sets.some(validSet));
    return e ? { date: d, list: e.sets.filter(validSet), ...metrics(e.sets) } : null;
  }).filter(Boolean);
}
function compare(exId, date) {
  const ss = exSessions(exId);
  const i = ss.findIndex(s => s.date === date);
  if (i < 0) return null;
  const cutoff = addDays(date, -14);
  let old = null;
  for (let j = i - 1; j >= 0; j--) if (ss[j].date <= cutoff) { old = ss[j]; break; }
  return { cur: ss[i], prev: ss[i - 1] || null, old, all: ss };
}
const chip = (n, text) => `<span class="chip ${n > 0 ? 'up' : n < 0 ? 'down' : ''}">${text}</span>`;
function deltas(a, b) {
  const out = [];
  const dS = a.sets - b.sets;
  if (dS) out.push(chip(dS, `${sign(dS)}${plural(Math.abs(dS), 'set')}`));
  const bw = a.top === 0 && b.top === 0;
  if (!bw) {
    const dT = r1(a.top - b.top);
    if (dT) out.push(chip(dT, `${sign(dT)}${Math.abs(dT)} lb top set`));
    const dV = r0(a.vol - b.vol);
    if (dV) out.push(chip(dV, `${sign(dV)}${fmt(Math.abs(dV))} lb volume`));
  } else {
    const dR = a.reps - b.reps;
    if (dR) out.push(chip(dR, `${sign(dR)}${plural(Math.abs(dR), 'rep')}`));
  }
  return out.length ? out.join('') : chip(0, 'Matched');
}
const statTxt = m => m.top > 0 ? `${plural(m.sets, 'set')} · top ${r1(m.top)} lb` : `${plural(m.sets, 'set')} · ${m.reps} reps`;
function cmpHTML(exId, d) {
  const c = compare(exId, d);
  if (!c) {
    const p = exSessions(exId).filter(s => s.date < d).pop();
    return p ? `<div class="cmp-line"><span class="lbl">Last time · ${fmtD(p.date)}</span><span class="chip">${statTxt(p)}</span></div>` : '';
  }
  let o = c.prev
    ? `<div class="cmp-line"><span class="lbl">vs ${fmtD(c.prev.date)}</span>${deltas(c.cur, c.prev)}</div>`
    : `<div class="cmp-line muted">First time logged — this is your baseline.</div>`;
  if (c.old && c.old !== c.prev) {
    const wk = Math.round(daysBetween(c.old.date, d) / 7);
    o += `<div class="cmp-line"><span class="lbl">vs ${wk} wks ago</span>${deltas(c.cur, c.old)}</div>`;
  }
  return o;
}
function lastSetsBefore(exId, d) {
  const p = exSessions(exId).filter(s => s.date < d).pop();
  return p ? p.list : null;
}
function weekStats(end) {
  let sessions = 0, sets = 0, vol = 0;
  for (let i = 0; i < 7; i++) {
    const w = S.workouts[addDays(end, -i)];
    if (!w) continue;
    const m = w.map(e => metrics(e.sets));
    const s = sum(m, x => x.sets);
    if (s) { sessions++; sets += s; vol += sum(m, x => x.vol); }
  }
  return { sessions, sets, vol };
}

/* ---------- nutrition helpers ---------- */
const ZERO = { kcal: 0, p: 0, c: 0, f: 0 };
const scale = (m, k) => ({ kcal: m.kcal * k, p: m.p * k, c: m.c * k, f: m.f * k });
const add = (a, b) => ({ kcal: a.kcal + b.kcal, p: a.p + b.p, c: a.c + b.c, f: a.f + b.f });
const dayTotals = d => S.log.filter(e => e.date === d).reduce(add, { ...ZERO });
function recipeTotals(r) {
  return r.items.reduce((t, it) => { const f = foodById(it.foodId); return f ? add(t, scale(f, it.servings)) : t; }, { ...ZERO });
}
function foodItem(f) {
  return { type: 'food', ref: f.id, name: f.name, brand: f.brand, serving: f.serving || '1 serving', grams: num(f.grams), base: { kcal: f.kcal, p: f.p, c: f.c, f: f.f } };
}
function recipeItem(r) {
  return { type: 'recipe', ref: r.id, name: r.name, serving: 'portion', grams: null, base: scale(recipeTotals(r), 1 / (num(r.yields) || 1)) };
}
function amountLabel(e) {
  if (e.type === 'quick') return 'Quick add';
  if (e.unit === 'g') return `${r1(e.amount)} g`;
  if (e.unit === 'portion') return plural(r1(e.amount), 'portion');
  return `${r1(e.amount)} × ${e.serving}`;
}
const findByCode = code => {
  const z = c => String(c || '').replace(/^0+/, '');
  return S.foods.find(f => f.barcode && z(f.barcode) === z(code));
};

/* ---------- charts ---------- */
let CH = {}, chN = 0;
const niceStep = x => { const p = 10 ** Math.floor(Math.log10(x || 1)); const n = x / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p; };
function axisTicks(y0, y1) {
  const st = niceStep((y1 - y0) / 3); const t = [];
  for (let v = Math.ceil(y0 / st) * st; v <= y1 + 1e-9; v += st) t.push(r1(v));
  return t;
}
const vFmt = (v, unit) => `${unit === ' hrs' ? r1(v) : fmt(v)}${unit}`;
function lineChart(pts, o = {}) {
  if (pts.length < 2) return `<div class="chart-empty muted sm">${o.empty || 'Log at least 2 entries to see a trend.'}</div>`;
  const W = 340, H = o.h || 150, L = 38, R = 14, T = 12, B = 22;
  const t0 = parseD(pts[0].d).getTime(), t1 = parseD(pts[pts.length - 1].d).getTime(), span = Math.max(1, t1 - t0);
  const goal = num(o.goal);
  const ys = pts.map(p => p.y).concat(goal != null ? [goal] : []);
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (y0 === y1) { y0 -= 1; y1 += 1; }
  const pad = (y1 - y0) * .12; y0 -= pad; y1 += pad;
  const X = t => L + (t - t0) / span * (W - L - R), Y = v => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  const co = pts.map(p => ({ x: X(parseD(p.d).getTime()), y: Y(p.y), p }));
  const id = 'ch' + chN++; CH[id] = { co, unit: o.unit || '', W };
  const ticks = axisTicks(y0, y1);
  const path = co.map((c, i) => (i ? 'L' : 'M') + c.x.toFixed(1) + ' ' + c.y.toFixed(1)).join('');
  const area = `${path}L${co[co.length - 1].x.toFixed(1)} ${H - B}L${co[0].x.toFixed(1)} ${H - B}Z`;
  const last = co[co.length - 1];
  return `<div class="chart" data-chart="${id}"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.label || 'Trend')}">
    ${ticks.map(v => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${L - 6}" y="${Y(v) + 3}" text-anchor="end">${fmt(v)}</text>`).join('')}
    <path class="area" d="${area}" opacity=".6"/>
    ${goal != null ? `<line class="goal" x1="${L}" x2="${W - R}" y1="${Y(goal)}" y2="${Y(goal)}"/><text class="goal-l" x="${W - R}" y="${Y(goal) - 4}" text-anchor="end">Goal ${fmt(goal)}</text>` : ''}
    <path class="line" d="${path}"/>
    <circle class="dot" cx="${last.x}" cy="${last.y}" r="4"/>
    <text class="axis" x="${L}" y="${H - 6}">${fmtD(pts[0].d)}</text>
    <text class="axis" x="${W - R}" y="${H - 6}" text-anchor="end">${fmtD(pts[pts.length - 1].d)}</text>
    <line class="xh" x1="0" x2="0" y1="${T}" y2="${H - B}"/><circle class="hdot" r="5" cx="0" cy="0"/>
  </svg><div class="tip" hidden></div></div>`;
}
function barChart(pts, o = {}) {
  const vals = pts.filter(p => p.y != null);
  if (!vals.length) return `<div class="chart-empty muted sm">${o.empty || 'Nothing logged yet.'}</div>`;
  const W = 340, H = o.h || 130, L = 38, R = 14, T = 12, B = 22;
  const tgt = num(o.target);
  const y1 = Math.max(...vals.map(p => p.y), tgt || 0) * 1.12 || 1;
  const Y = v => T + (1 - v / y1) * (H - T - B);
  const slot = (W - L - R) / pts.length, bw = Math.max(4, slot - 6);
  const id = 'ch' + chN++;
  const co = [];
  let bars = '';
  pts.forEach((p, i) => {
    const cx = L + slot * i + slot / 2;
    if (p.y == null) return;
    const y = Y(p.y), h = H - B - y, x = cx - bw / 2, r = Math.min(4, bw / 2, h);
    const lo = tgt && o.loBelow && p.y < tgt;
    bars += `<path class="barm${lo ? ' lo' : ''}" d="M${x} ${H - B}V${y + r}Q${x} ${y} ${x + r} ${y}H${x + bw - r}Q${x + bw} ${y} ${x + bw} ${y + r}V${H - B}Z"/>`;
    co.push({ x: cx, y, p });
  });
  CH[id] = { co, unit: o.unit || '', W };
  const ticks = axisTicks(0, y1);
  return `<div class="chart" data-chart="${id}"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.label || 'Chart')}">
    ${ticks.map(v => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text class="axis" x="${L - 6}" y="${Y(v) + 3}" text-anchor="end">${vFmt(v, '')}</text>`).join('')}
    ${bars}
    ${tgt ? `<line class="goal" x1="${L}" x2="${W - R}" y1="${Y(tgt)}" y2="${Y(tgt)}"/><text class="goal-l" x="${W - R}" y="${Y(tgt) - 4}" text-anchor="end">Target</text>` : ''}
    <text class="axis" x="${L + slot / 2}" y="${H - 6}" text-anchor="middle">${fmtD(pts[0].d)}</text>
    <text class="axis" x="${W - R - slot / 2}" y="${H - 6}" text-anchor="middle">${fmtD(pts[pts.length - 1].d)}</text>
    <line class="xh" x1="0" x2="0" y1="${T}" y2="${H - B}"/><circle class="hdot" r="0" cx="0" cy="0"/>
  </svg><div class="tip" hidden></div></div>`;
}
function bindCharts() {
  document.querySelectorAll('.chart[data-chart]').forEach(el => {
    const c = CH[el.dataset.chart]; if (!c || !c.co.length) return;
    const svg = el.querySelector('svg'), tip = el.querySelector('.tip'), xh = el.querySelector('.xh'), hd = el.querySelector('.hdot');
    let hideT;
    const show = e => {
      clearTimeout(hideT);
      const rect = svg.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width * c.W;
      let best = c.co[0];
      for (const p of c.co) if (Math.abs(p.x - x) < Math.abs(best.x - x)) best = p;
      xh.setAttribute('x1', best.x); xh.setAttribute('x2', best.x);
      hd.setAttribute('cx', best.x); hd.setAttribute('cy', best.y);
      tip.hidden = false;
      tip.textContent = `${fmtD(best.p.d, { weekday: 'short', month: 'short', day: 'numeric' })} · ${best.p.label || vFmt(best.p.y, c.unit)}`;
      const px = best.x / c.W * rect.width;
      tip.style.left = Math.min(rect.width - tip.offsetWidth / 2, Math.max(tip.offsetWidth / 2, px)) + 'px';
      el.classList.add('hover');
    };
    const hide = () => { el.classList.remove('hover'); tip.hidden = true; };
    svg.addEventListener('pointerdown', show);
    svg.addEventListener('pointermove', show);
    svg.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') hide(); });
    svg.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') hideT = setTimeout(hide, 2200); });
    svg.addEventListener('pointercancel', hide);
  });
}

/* ---------- shared bits ---------- */
const ICON = {
  scan: '<svg viewBox="0 0 24 24"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 8v8M11 8v8M14 8v8M17 8v8"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  bolt: '<svg viewBox="0 0 24 24"><path d="M13 3 5 14h6l-1 7 8-11h-6z"/></svg>',
  flame: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22c4 0 7-2.8 7-6.8 0-3.4-2.2-5.6-3.6-7.4-.4 1.6-1.3 2.8-2.4 3.4C13.3 7.8 12 4.6 9.5 2c.3 3.2-1.6 5.3-3.1 7.3C5.2 11 5 12.6 5 15.2 5 19.2 8 22 12 22z"/></svg>',
  target: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1.2" class="fillc"/></svg>',
};
function dateNav(key) {
  const d = ui[key];
  return `<div class="datenav"><button class="icon-btn" data-act="shiftDate" data-key="${key}" data-n="-1" aria-label="Previous day">‹</button><button class="dlabel" data-act="resetDate" data-key="${key}">${relD(d)}</button><button class="icon-btn" data-act="shiftDate" data-key="${key}" data-n="1" aria-label="Next day" ${d >= today() ? 'disabled' : ''}>›</button></div>`;
}
const bar = (v, t) => `<div class="bar${t && v > t ? ' over' : ''}"><i style="width:${t > 0 ? Math.min(100, v / t * 100) : 0}%"></i></div>`;
function ring(pct, size, sw, inner, color) {
  const r = (size - sw) / 2, C = 2 * Math.PI * r, p = Math.max(0, Math.min(1, pct || 0)), c = size / 2;
  return `<div class="ring" style="width:${size}px;height:${size}px"><svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true"><circle class="trk" cx="${c}" cy="${c}" r="${r}" stroke-width="${sw}"/>${p > 0 ? `<circle class="val" cx="${c}" cy="${c}" r="${r}" stroke-width="${sw}" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${(C * (1 - p)).toFixed(1)}" style="--circ:${C.toFixed(1)}${color ? `;--rc:${color}` : ''}"/>` : ''}</svg><div class="in">${inner}</div></div>`;
}
const MAC = [['Protein', 'p', 'protein', '--mp'], ['Carbs', 'c', 'carbs', '--mcb'], ['Fat', 'f', 'fat', '--mf']];
function macroRows(t, s) {
  return MAC.map(([lbl, k, sk, col]) => {
    const tg = num(s[sk]), v = t[k];
    return `<div class="mrow" style="--mc:var(${col})"><div class="top"><span><i class="dotc"></i>${lbl}</span><span class="num"><b>${r0(v)}</b><span class="muted"> / ${tg || '–'}g</span></span></div><div class="bar"><i style="width:${tg ? Math.min(100, v / tg * 100) : 0}%"></i></div></div>`;
  }).join('');
}
function fuelSummary(d) {
  const t = dayTotals(d), s = S.settings, target = calTarget(), rem = target - t.kcal, over = rem < 0;
  return `<div class="fuel-hero">${ring(target ? t.kcal / target : 0, 128, 11,
      `<div class="mid num">${fmt(t.kcal)}</div><div class="muted sm">of ${fmt(target)} kcal</div><div class="sm num${over ? ' warn' : ''}" style="margin-top:3px;font-weight:600">${fmt(Math.abs(rem))} ${over ? 'over' : 'left'}</div>`,
      over ? 'var(--down)' : null)}
    <div class="mlist">${macroRows(t, s)}</div></div>`;
}
function mixHTML(s) {
  const k = [(num(s.protein) || 0) * 4, (num(s.carbs) || 0) * 4, (num(s.fat) || 0) * 9], tot = k[0] + k[1] + k[2];
  if (!tot) return '';
  const pc = k.map(x => Math.round(x / tot * 100));
  return `<div class="mix">${MAC.map(([, , , col], i) => `<i style="flex:${k[i] || 0.0001};background:var(${col})"></i>`).join('')}</div>
    <div class="mix-l">${MAC.map(([lbl, , , col], i) => `<span><i class="dotc" style="--mc:var(${col})"></i>${lbl} ${pc[i]}%</span>`).join('')}</div>`;
}
function streak() {
  const has = d => (S.workouts[d] || []).some(e => e.sets.some(validSet)) || S.weights[d] != null || S.sleep[d] != null || S.log.some(e => e.date === d);
  let d = today(), n = 0;
  if (!has(d)) d = addDays(d, -1);
  while (has(d) && n < 3660) { n++; d = addDays(d, -1); }
  return n;
}
function weekStrip() {
  const t = today(); let cells = '', n = 0;
  for (let i = 6; i >= 0; i--) {
    const d = addDays(t, -i), on = (S.workouts[d] || []).some(e => e.sets.some(validSet));
    if (on) n++;
    cells += `<div><div class="d">${parseD(d).toLocaleDateString(undefined, { weekday: 'narrow' })}</div><div class="c${on ? ' on' : ''}${i === 0 ? ' today' : ''}">${parseD(d).getDate()}</div></div>`;
  }
  return { cells, n };
}
const sortedWeights = () => Object.keys(S.weights).sort().map(d => ({ d, y: S.weights[d] }));
function weightOn(d) { // latest weigh-in on or before d
  const w = sortedWeights().filter(p => p.d <= d); return w.length ? w[w.length - 1] : null;
}

/* ---------- views ---------- */
function viewToday() {
  const t = today(), s = S.settings, y = parseD(t).getFullYear();
  const doy = daysBetween(`${y}-01-01`, t) + 1, hr = new Date().getHours();
  const greet = hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
  const st = streak(), wk = weekStrip();
  let h = `<header class="hd"><div><div class="brand">Hone</div><div class="greet">${greet} · Day ${doy} of ${y}</div></div>
    <div class="row gap">${st ? `<span class="streak" title="Days in a row with something logged">${ICON.flame}${st}<span class="muted">${st === 1 ? 'day' : 'days'}</span></span>` : ''}<button class="icon-btn goal-btn" data-act="editGoals" aria-label="Edit goals">${ICON.target}</button></div></header>`;

  h += `<button class="card" data-act="nav" data-to="#train"><div class="card-hd"><h3>This week</h3><span class="muted sm">${plural(wk.n, 'workout')}</span></div><div class="week">${wk.cells}</div></button>`;

  h += `<button class="card" data-act="nav" data-to="#fuel"><div class="card-hd"><h3>Fuel</h3><span class="muted sm">›</span></div>${fuelSummary(t)}</button>`;

  // Training insights
  const dates = Object.keys(S.workouts).filter(d => d <= t && S.workouts[d].some(e => e.sets.some(validSet))).sort();
  const ld = dates[dates.length - 1];
  h += `<button class="card" data-act="nav" data-to="#train"><div class="card-hd"><h3>Progress</h3><span class="muted sm">${ld ? (ld === t ? 'Today' : 'Last · ' + relD(ld)) : ''} ›</span></div>`;
  if (!ld) h += `<div class="muted">No workouts yet. Log your first one in Train.</div>`;
  else {
    S.workouts[ld].filter(e => e.sets.some(validSet)).forEach(e => {
      h += `<div class="insight"><div class="name">${esc(exById(e.exId)?.name || 'Exercise')}</div>${cmpHTML(e.exId, ld)}</div>`;
    });
    const a = weekStats(t), b = weekStats(addDays(t, -7));
    h += `<div class="insight"><div class="name">Last 7 days</div><div class="cmp-line"><span class="chip">${plural(a.sessions, 'session')} · ${a.sets} sets · ${fmt(a.vol)} lb</span>${b.sets ? `<span class="lbl">vs prior week</span>${chip(a.sets - b.sets, `${sign(a.sets - b.sets)}${plural(Math.abs(a.sets - b.sets), 'set')}`)}${chip(a.vol - b.vol, `${sign(a.vol - b.vol)}${fmt(Math.abs(a.vol - b.vol))} lb`)}` : ''}</div></div>`;
  }
  h += `</button>`;

  // Body + sleep
  const w = weightOn(t), w7 = weightOn(addDays(t, -7)), goal = num(s.goalWeight), first = sortedWeights()[0];
  const sl = S.sleep[t], tgt = num(s.sleepTarget) || 8;
  const gp = w && goal && first && first.y !== goal ? Math.max(0, Math.min(1, (first.y - w.y) / (first.y - goal))) : null;
  h += `<div class="duo">
    <button class="card" data-act="nav" data-to="#me"><h3>Weight</h3>
      <div class="mid num">${w ? r1(w.y) : '—'}<span class="unit"> lb</span></div>
      <div class="muted sm">${w && w7 && w7.d !== w.d ? `${sign(r1(w.y - w7.y))}${Math.abs(r1(w.y - w7.y))} lb vs 7d ago` : w ? 'Keep weighing in' : 'Log a weigh-in'}</div>
      ${gp != null ? `<div class="bar goalbar"><i style="width:${gp * 100}%"></i></div><div class="muted sm">${r1(Math.abs(w.y - goal))} lb to ${fmt(goal)}</div>` : goal ? '' : `<div class="sm" style="color:var(--accent);margin-top:6px">Set a goal ›</div>`}</button>
    <button class="card" data-act="nav" data-to="#sleep"><h3>Sleep</h3>
      <div class="row gap">${ring(sl != null ? sl / tgt : 0, 54, 6, `<span class="sm num" style="font-weight:600">${sl != null ? r1(sl) : '—'}</span>`)}
      <div class="sm">${sl != null ? (sl >= tgt ? '<span class="on-t">On target</span>' : `<span class="off-t">${fmtHM(tgt - sl)} short</span>`) : '<span class="muted">Log last night</span>'}</div></div></button>
  </div>`;
  return h;
}

function viewTrain() {
  const d = ui.trainDate, entries = S.workouts[d] || [];
  let h = `<header class="hd"><h1>Train</h1>${dateNav('trainDate')}</header>`;
  if (!entries.length) h += `<div class="empty">Nothing logged ${d === today() ? 'today' : 'this day'}.</div>`;
  entries.forEach((e, i) => {
    const ex = exById(e.exId), prev = lastSetsBefore(e.exId, d);
    const ph = (j, k) => { const v = prev ? (prev[j] || prev[prev.length - 1])[k] : ''; return k === 'w' && prev && v === '' ? 'BW' : v; };
    h += `<section class="card ex"><div class="row between"><button class="link-title" data-act="openEx" data-id="${e.exId}">${esc(ex?.name || 'Exercise')} <span class="muted">›</span></button><button class="ghost sm" data-act="rmEntry" data-i="${i}">Remove</button></div>
      <div class="sets-head muted sm"><span class="center">Set</span><span class="center">lb</span><span class="center">Reps</span><span></span></div>
      ${e.sets.map((s, j) => `<div class="set"><span class="n">${j + 1}</span>
        <input class="num-in" inputmode="decimal" data-input="set" data-i="${i}" data-j="${j}" data-k="w" value="${esc(s.w)}" placeholder="${esc(ph(j, 'w'))}" aria-label="Weight set ${j + 1}">
        <input class="num-in" inputmode="numeric" data-input="set" data-i="${i}" data-j="${j}" data-k="r" value="${esc(s.r)}" placeholder="${esc(ph(j, 'r'))}" aria-label="Reps set ${j + 1}">
        <button class="x" data-act="rmSet" data-i="${i}" data-j="${j}" aria-label="Remove set">×</button></div>`).join('')}
      <button class="add-set" data-act="addSet" data-i="${i}">+ Add set</button>
      <div class="cmp" id="cmp-${i}">${cmpHTML(e.exId, d)}</div></section>`;
  });
  h += `<button class="primary block" data-act="pickEx">+ Add exercise</button>`;
  const recent = Object.keys(S.workouts).filter(x => x !== d && S.workouts[x].some(e => e.sets.some(validSet))).sort().reverse().slice(0, 8);
  if (recent.length) {
    h += `<div class="card" style="margin-top:16px"><h3>Recent sessions</h3><div class="list">${recent.map(x => {
      const w = S.workouts[x].filter(e => e.sets.some(validSet));
      return `<button class="row-btn" data-act="gotoTrainDate" data-d="${x}"><span>${relD(x)}<small>${esc(w.map(e => exById(e.exId)?.name).filter(Boolean).slice(0, 3).join(', '))}${w.length > 3 ? '…' : ''}</small></span><span class="muted sm">${sum(w, e => metrics(e.sets).sets)} sets</span></button>`;
    }).join('')}</div></div>`;
  }
  return h;
}

function viewExercise(id) {
  const ex = exById(id);
  if (!ex) { go('#train', true); return ''; }
  const ss = exSessions(id), bw = ss.length && ss.every(s => s.top === 0);
  const m = ui.exMetric;
  const pts = ss.map(s => ({ d: s.date, y: m === 'vol' ? (bw ? s.reps : s.vol) : (bw ? Math.max(...s.list.map(x => num(x.r))) : s.top) }));
  const unit = bw ? ' reps' : ' lb';
  const best = ss.length ? Math.max(...ss.map(s => s.top)) : 0;
  const bestVol = ss.length ? Math.max(...ss.map(s => bw ? s.reps : s.vol)) : 0;
  let h = `<header class="hd sub"><button class="back" data-act="back" data-to="#train">‹ Train</button><button class="ghost sm" data-act="renameEx" data-id="${id}">Rename</button></header>
    <h1 class="title">${esc(ex.name)}</h1><div class="muted sm">${esc(ex.group)}</div>
    <div class="card" style="margin-top:14px"><div class="stats" style="margin-top:0">
      <div class="stat"><div class="k">Sessions</div><div class="v num">${ss.length}</div></div>
      <div class="stat"><div class="k">${bw ? 'Best set' : 'Best top set'}</div><div class="v num">${bw ? (ss.length ? Math.max(...ss.flatMap(s => s.list.map(x => num(x.r)))) : 0) + ' reps' : r1(best) + ' lb'}</div></div>
      <div class="stat"><div class="k">${bw ? 'Most reps' : 'Best volume'}</div><div class="v num">${fmt(bestVol)}${bw ? '' : ' lb'}</div></div>
    </div></div>
    <div class="card"><div class="card-hd"><h3>Progress</h3><div class="seg"><button class="${m === 'top' ? 'on' : ''}" data-act="exMetric" data-m="top">${bw ? 'Best set' : 'Top set'}</button><button class="${m === 'vol' ? 'on' : ''}" data-act="exMetric" data-m="vol">${bw ? 'Total reps' : 'Volume'}</button></div></div>
      ${lineChart(pts, { unit, label: ex.name + ' progress', empty: 'Log this exercise in 2+ sessions to see progress.' })}</div>`;
  if (ss.length) {
    h += `<div class="card"><h3>History</h3><div class="list">${ss.slice().reverse().map(s => `<button class="row-btn" data-act="gotoTrainDate" data-d="${s.date}"><span>${relD(s.date)}</span><span class="muted sm num">${s.list.map(x => bw ? `${num(x.r)}` : `${r1(num(x.w) || 0)}×${num(x.r)}`).join(' · ')}</span></button>`).join('')}</div></div>`;
  }
  h += `<button class="ghost danger block" data-act="delEx" data-id="${id}">Delete exercise</button>`;
  return h;
}

function viewFuel() {
  const d = ui.fuelDate, items = S.log.filter(e => e.date === d);
  let h = `<header class="hd"><h1>Fuel</h1>${dateNav('fuelDate')}</header>
    <div class="card">${fuelSummary(d)}<div class="right" style="margin:6px -6px -8px 0"><button class="ghost sm" data-act="editGoals">Edit targets</button></div></div>
    <div class="tiles"><button class="tile" data-act="scan" data-mode="log">${ICON.scan}Scan</button><button class="tile" data-act="addFood">${ICON.plus}Add food</button><button class="tile" data-act="quickAdd">${ICON.bolt}Quick add</button></div>`;
  h += `<div class="sec-hd"><h3>Recipes</h3>${S.recipes.length ? `<button data-act="nav" data-to="#fuel/recipes">Manage ›</button>` : ''}</div>
    <div class="rscroll">${S.recipes.slice().sort((a, b) => (b.used || 0) - (a.used || 0)).map(r => { const p = recipeItem(r).base; return `<button class="chipcard" data-act="logRecipe" data-id="${r.id}"><span class="nm">${esc(r.name)}</span><span class="kc num">${fmt(p.kcal)} kcal · ${r0(p.p)}g protein</span><span class="go">+ Log</span></button>`; }).join('')}
      <button class="chipcard new" data-act="nav" data-to="#fuel/recipe/new">${ICON.plus}<span>New recipe</span></button></div>`;
  h += `<div class="card"><h3>${d === today() ? 'Eaten today' : 'Eaten'}</h3>${items.length ? `<div class="list">${items.map(e => `<button class="log-row" data-act="editLog" data-id="${e.id}"><div><div>${esc(e.name)}</div><div class="muted sm">${esc(amountLabel(e))} · P ${r0(e.p)} · C ${r0(e.c)} · F ${r0(e.f)}</div></div><div class="num">${fmt(e.kcal)}</div></button>`).join('')}</div>` : '<div class="muted">Nothing logged yet.</div>'}</div>`;
  h += `<button class="link-row" data-act="nav" data-to="#fuel/foods"><span>My foods</span><span class="muted sm">${S.foods.length}</span>›</button>`;
  const pts = [];
  for (let i = 13; i >= 0; i--) { const x = addDays(d, -i); const k = dayTotals(x).kcal; pts.push({ d: x, y: S.log.some(e => e.date === x) ? r0(k) : null }); }
  const logged = pts.filter(p => p.y != null);
  h += `<div class="card"><div class="card-hd"><h3>Last 14 days</h3><span class="muted sm">${logged.length ? `avg ${fmt(sum(logged, p => p.y) / logged.length)} kcal` : ''}</span></div>${barChart(pts, { target: calTarget(), unit: ' kcal', label: 'Calories, last 14 days', empty: 'Log food to see your calorie history.' })}</div>`;
  return h;
}

function viewRecipes() {
  let h = `<header class="hd sub"><button class="back" data-act="back" data-to="#fuel">‹ Fuel</button><button class="primary sm" data-act="nav" data-to="#fuel/recipe/new">+ New</button></header><h1 class="title">Recipes</h1>
    <p class="muted sm">Build a meal once from your foods, then log it in one tap.</p>`;
  h += S.recipes.length ? `<div class="card"><div class="list">${S.recipes.map(r => { const p = recipeItem(r).base; return `<button class="row-btn" data-act="nav" data-to="#fuel/recipe/${r.id}"><span>${esc(r.name)}<small>${plural(r.items.length, 'ingredient')}</small></span><span class="muted sm num">${fmt(p.kcal)} kcal / portion</span></button>`; }).join('')}</div></div>`
    : `<div class="empty">No recipes yet.</div>`;
  return h;
}

function viewRecipe(id) {
  if (!ui.draft || ui.draft._for !== id) {
    const r = recipeById(id);
    if (id !== 'new' && !r) { go('#fuel/recipes', true); return ''; }
    ui.draft = r ? JSON.parse(JSON.stringify(r)) : { id: null, name: '', yields: 1, items: [] };
    ui.draft._for = id;
  }
  const dr = ui.draft;
  let h = `<header class="hd sub"><button class="back" data-act="back" data-to="#fuel/recipes">‹ Recipes</button><button class="primary sm" data-act="saveRecipe">Save</button></header>
    <input class="title-in" placeholder="Recipe name, e.g. Morning smoothie" value="${esc(dr.name)}" data-input="rname">
    <div class="field-row"><span class="muted">Makes</span><input class="num-in" inputmode="decimal" value="${esc(dr.yields)}" data-input="ryield" aria-label="Portions"><span class="muted">portion(s)</span></div>
    <div class="card"><h3>Ingredients</h3>${dr.items.length ? dr.items.map((it, i) => {
      const f = foodById(it.foodId);
      const m = f ? scale(f, it.servings) : ZERO;
      return `<div class="ing"><div><div>${esc(f ? f.name : 'Deleted food')}</div><div class="muted sm">${it.unit === 'g' ? r1(it.amount) + ' g' : r1(it.amount) + ' × ' + esc(f?.serving || 'serving')}</div></div><div class="row gap"><span class="num">${fmt(m.kcal)}</span><button class="x" data-act="rmIng" data-i="${i}" aria-label="Remove">×</button></div></div>`;
    }).join('') : '<div class="muted">Add the foods that go into this recipe.</div>'}</div>
    <button class="secondary block" data-act="addIng">+ Add ingredient</button>
    <div class="card" id="rper">${recipePer()}</div>`;
  if (dr.id) h += `<button class="ghost danger block" data-act="delRecipe">Delete recipe</button>`;
  return h;
}
function recipePer() {
  const dr = ui.draft, tot = recipeTotals(dr), per = scale(tot, 1 / (num(dr.yields) || 1));
  return `<h3>Per portion</h3><div class="mgrid"><div><b>${fmt(per.kcal)}</b><span>kcal</span></div><div><b>${r0(per.p)}</b><span>protein</span></div><div><b>${r0(per.c)}</b><span>carbs</span></div><div><b>${r0(per.f)}</b><span>fat</span></div></div><div class="muted sm">Whole recipe: ${fmt(tot.kcal)} kcal</div>`;
}

function viewFoods() {
  const list = S.foods.slice().sort((a, b) => a.name.localeCompare(b.name));
  let h = `<header class="hd sub"><button class="back" data-act="back" data-to="#fuel">‹ Fuel</button><button class="primary sm" data-act="newFood" data-ctx="manage">+ New</button></header><h1 class="title">My foods</h1>
    <p class="muted sm">Everything you've scanned or added. Saved on this phone, so it works offline.</p>`;
  h += list.length ? `<div class="card"><div class="list">${list.map(f => `<button class="row-btn" data-act="editFood" data-id="${f.id}"><span>${esc(f.name)}${f.brand ? `<small>${esc(f.brand)}</small>` : ''}</span><span class="muted sm num">${fmt(f.kcal)} kcal / ${esc(f.serving)}</span></button>`).join('')}</div></div>` : `<div class="empty">No foods yet. Scan a barcode or add one.</div>`;
  return h;
}

function viewSleep() {
  const d = ui.sleepDate, v = S.sleep[d], tgt = num(S.settings.sleepTarget) || 8;
  let h = `<header class="hd"><h1>Sleep</h1>${dateNav('sleepDate')}</header>
    <div class="card center"><div class="muted sm">${d === today() ? 'Last night' : 'Night before ' + fmtD(d, { weekday: 'short', month: 'short', day: 'numeric' })}</div>
    <div class="stepper"><button class="step" data-act="sleepStep" data-n="-0.25" aria-label="Less">−</button>
      ${ring(v != null ? v / tgt : 0, 176, 12, `<div class="hours"><input inputmode="decimal" value="${v != null ? r1(v * 100) / 100 : ''}" placeholder="—" data-change="sleepH" aria-label="Hours slept"><span class="muted sm">${v != null ? fmtHM(v) : 'hours'}</span></div>`, 'var(--sleep)')}
      <button class="step" data-act="sleepStep" data-n="0.25" aria-label="More">+</button></div>
    ${v != null ? (v >= tgt ? `<span class="pill on">✓ On target</span>` : `<span class="pill off">✕ Off · ${fmtHM(tgt - v)} short</span>`) : `<div class="muted sm">Target ${fmtHM(tgt)}. Tap ± or type the hours.</div>`}
    <details class="times"><summary>Use bed &amp; wake times</summary><form data-submit="sleepTimes" class="row gap"><label>Bed<input type="time" name="bed" value="23:00"></label><label>Wake<input type="time" name="wake" value="07:00"></label><button class="secondary sm" style="align-self:flex-end">Set</button></form></details>
    ${v != null ? `<button class="ghost sm" data-act="sleepClear" style="margin-top:8px">Clear</button>` : ''}</div>`;
  const win = (end) => { const a = []; for (let i = 0; i < 7; i++) { const x = S.sleep[addDays(end, -i)]; if (x != null) a.push(x); } return a; };
  const a = win(d), b = win(addDays(d, -7));
  const avg = a.length ? sum(a, x => x) / a.length : null, avgB = b.length ? sum(b, x => x) / b.length : null;
  h += `<div class="card"><div class="stats" style="margin-top:0">
    <div class="stat"><div class="k">7-night avg</div><div class="v num">${avg != null ? fmtHM(avg) : '—'}</div></div>
    <div class="stat"><div class="k">On target</div><div class="v num">${a.filter(x => x >= tgt).length}/${a.length || 0}</div></div>
    <div class="stat"><div class="k">vs prior week</div><div class="v num">${avg != null && avgB != null ? `${sign(r0((avg - avgB) * 60))}${Math.abs(r0((avg - avgB) * 60))}m` : '—'}</div></div></div>`;
  const pts = []; for (let i = 13; i >= 0; i--) { const x = addDays(d, -i); pts.push({ d: x, y: S.sleep[x] ?? null, label: S.sleep[x] != null ? fmtHM(S.sleep[x]) : '' }); }
  h += barChart(pts, { target: tgt, unit: ' hrs', loBelow: true, label: 'Sleep, last 14 nights', empty: 'Log a few nights to see the pattern.' }) + `</div>`;
  return h;
}

let installEvt = null;
function viewMe() {
  const s = S.settings, t = today(), ws = sortedWeights(), last = ws[ws.length - 1], first = ws[0];
  const w7 = weightOn(addDays(t, -7)), goal = num(s.goalWeight);
  let h = `<header class="hd"><h1>Me</h1></header>
    <div class="card"><div class="row between" style="align-items:flex-start"><div><h3 style="margin-bottom:4px">Body weight</h3><div class="big num">${last ? r1(last.y) : '—'}<span class="unit"> lb</span></div><div class="muted sm">${last ? relD(last.d) : 'No weigh-ins yet'}</div></div>
      <form data-submit="logWeight" class="wform"><input name="w" class="num-in" inputmode="decimal" placeholder="lb" value="${esc(S.weights[t] ?? '')}" aria-label="Today's weight"><button class="primary sm">${S.weights[t] != null ? 'Update' : 'Log'}</button></form></div>
    <div class="stats">
      <div class="stat"><div class="k">vs 7 days ago</div><div class="v num">${last && w7 && w7.d !== last.d ? `${sign(r1(last.y - w7.y))}${Math.abs(r1(last.y - w7.y))}` : '—'}</div></div>
      <div class="stat"><div class="k">Since start</div><div class="v num">${last && first !== last ? `${sign(r1(last.y - first.y))}${Math.abs(r1(last.y - first.y))}` : '—'}</div></div>
      <div class="stat"><div class="k">To goal</div><div class="v num">${last && goal ? r1(Math.abs(last.y - goal)) : '—'}</div></div></div>
    ${last && goal && first && first.y !== goal ? `<div class="bar goalbar" style="margin-top:14px"><i style="width:${Math.max(0, Math.min(100, (first.y - last.y) / (first.y - goal) * 100))}%"></i></div><div class="muted sm" style="margin-top:4px">${r0(Math.max(0, Math.min(100, (first.y - last.y) / (first.y - goal) * 100)))}% of the way from ${r1(first.y)} to ${fmt(goal)} lb</div>` : ''}
    ${lineChart(ws.filter(p => p.d >= addDays(t, -180)), { goal: s.goalWeight, unit: ' lb', label: 'Body weight', empty: 'Weigh in on 2+ days to see your trend.' })}
    ${ws.length ? `<details class="times"><summary>All weigh-ins</summary><div class="list">${ws.slice().reverse().slice(0, 60).map(p => `<div class="row-btn"><span>${relD(p.d)}</span><span class="row gap"><span class="num">${r1(p.y)} lb</span><button class="x" data-act="delWeight" data-d="${p.d}" aria-label="Delete">×</button></span></div>`).join('')}</div></details>` : ''}
    </div>`;
  const row = (label, val) => `<div class="setting"><span>${label}</span><span class="num gv">${val}</span></div>`;
  h += `<div class="card"><div class="card-hd"><h3>Goals</h3><button class="primary sm" data-act="editGoals">Edit</button></div>
    ${row('Goal weight', goal ? fmt(goal) + ' lb' : '<span class="muted">Not set</span>')}
    ${row('Daily calories', `${fmt(calTarget())} kcal${s.calAuto ? ' <span class="muted sm">auto</span>' : ''}`)}
    ${MAC.map(([lbl, , sk, col]) => row(`<i class="dotc" style="--mc:var(${col})"></i>${lbl}`, (num(s[sk]) || 0) + ' g')).join('')}
    ${row('Sleep target', fmtHM(num(s.sleepTarget) || 8))}
    <div style="margin-top:12px">${mixHTML(s)}</div></div>
    <div class="card"><h3>Data</h3>
      <p class="muted sm" style="margin-top:0">Everything is stored only on this phone. Export a backup now and then — save it to Drive or Files.</p>
      <button class="secondary block" data-act="exportData">Export backup</button>
      <button class="secondary block" data-act="importData">Restore from backup</button>
      ${installEvt ? `<button class="primary block" data-act="install">Install Hone on this phone</button>` : ''}
      <button class="ghost danger block" data-act="eraseAll">Erase all data</button></div>
    <div class="foot muted sm">Hone · works offline</div>`;
  return h;
}

/* ---------- routing ---------- */
let sheetOpen = false, lastRoute = '';
function route() {
  const hash = location.hash.slice(1) || 'today';
  const [tab, a, b] = hash.split('/');
  CH = {}; chN = 0;
  let html = '';
  if (tab === 'train') html = a === 'ex' ? viewExercise(b) : viewTrain();
  else if (tab === 'fuel') html = a === 'recipes' ? viewRecipes() : a === 'recipe' ? viewRecipe(b) : a === 'foods' ? viewFoods() : viewFuel();
  else if (tab === 'sleep') html = viewSleep();
  else if (tab === 'me') html = viewMe();
  else html = viewToday();
  if (!html) return;
  if (tab !== 'fuel' || a !== 'recipe') { if (!(sheetOpen && ui.pickMode === 'ing')) ui.draft = null; }
  $('#app').innerHTML = html;
  document.querySelectorAll('#tabs a').forEach(el => el.classList.toggle('on', el.dataset.tab === (['train', 'fuel', 'sleep', 'me'].includes(tab) ? tab : 'today')));
  bindCharts();
  if (hash !== lastRoute) {
    window.scrollTo(0, 0); lastRoute = hash;
    const app = $('#app'); app.classList.add('anim'); clearTimeout(route.t); route.t = setTimeout(() => app.classList.remove('anim'), 1200);
  }
}
const render = route;
function go(h, replace) {
  if (sheetOpen) { sheetOpen = false; $('#sheet').classList.remove('open'); stopScan(); history.replaceState(null, '', h); }
  else if (replace) history.replaceState(null, '', h);
  else history.pushState({ sub: 1 }, '', h);
  route();
}
window.addEventListener('popstate', () => { if (sheetOpen) { closeSheet(true); return; } route(); });
document.getElementById('tabs').addEventListener('click', e => {
  const a = e.target.closest('a'); if (!a) return;
  e.preventDefault();
  const t = a.getAttribute('href');
  if (t === '#train') ui.trainDate = today();
  go(t, true);
});

/* ---------- sheets ---------- */
function openSheet(html) {
  const el = $('#sheet');
  el.innerHTML = `<div class="sheet-card">${html}</div>`;
  if (!sheetOpen) { history.pushState({ sheet: 1 }, ''); sheetOpen = true; }
  requestAnimationFrame(() => { if (sheetOpen) el.classList.add('open'); });
}
function closeSheet(fromPop) {
  if (!sheetOpen) return;
  sheetOpen = false; stopScan();
  $('#sheet').classList.remove('open');
  if (!fromPop) history.back();
}
$('#sheet').addEventListener('click', e => { if (e.target.id === 'sheet') closeSheet(); });
const sheetHd = (title, left = '') => `<div class="sheet-hd">${left || '<span style="width:44px"></span>'}<h2>${esc(title)}</h2><button class="ghost" data-act="closeSheet">Close</button></div>`;

function pickExSheet() {
  openSheet(`${sheetHd('Add exercise')}<input class="search" placeholder="Search or create…" data-input="exq" autocomplete="off"><div id="exlist" class="list">${exList('')}</div>`);
}
function exList(q) {
  const ql = q.trim().toLowerCase();
  const item = e => `<button class="row-btn" data-act="addEx" data-id="${e.id}"><span>${esc(e.name)}</span><span class="muted sm">${esc(e.group)}</span></button>`;
  if (ql) {
    const m = S.exercises.filter(e => e.name.toLowerCase().includes(ql));
    const exact = S.exercises.some(e => e.name.toLowerCase() === ql);
    return m.map(item).join('') + (exact ? '' : `<button class="row-btn create" data-act="createEx" data-name="${esc(q.trim())}">+ Create “${esc(q.trim())}”</button>`);
  }
  const used = {};
  Object.keys(S.workouts).sort().forEach(d => S.workouts[d].forEach(e => used[e.exId] = d));
  const recent = S.exercises.filter(e => used[e.id]).sort((a, b) => used[b.id].localeCompare(used[a.id])).slice(0, 6);
  let h = recent.length ? `<div class="group-label">Recent</div>${recent.map(item).join('')}` : '';
  const groups = [...new Set(S.exercises.map(e => e.group))];
  groups.forEach(g => { h += `<div class="group-label">${esc(g)}</div>` + S.exercises.filter(e => e.group === g).map(item).join(''); });
  return h;
}

function foodPicker(mode) {
  ui.pickMode = mode; ui.foodCtx = mode;
  openSheet(`${sheetHd(mode === 'ing' ? 'Add ingredient' : 'Add food')}
    <input class="search" placeholder="Search your foods${mode === 'log' ? ' & recipes' : ''}…" data-input="fq" autocomplete="off">
    <div class="row gap" style="margin-bottom:4px"><button class="secondary grow sm" data-act="scan" data-mode="${mode}">Scan barcode</button><button class="secondary grow sm" data-act="newFood" data-ctx="${mode}">New food</button></div>
    <div id="flist" class="list">${foodList('')}</div>`);
}
function foodList(q) {
  const ql = q.trim().toLowerCase();
  const rs = ui.pickMode === 'log' ? S.recipes.map(r => ({ t: 'recipe', o: r, used: r.used || 0 })) : [];
  const fs = S.foods.map(f => ({ t: 'food', o: f, used: f.used || 0 }));
  const all = rs.concat(fs).filter(x => !ql || (x.o.name + ' ' + (x.o.brand || '')).toLowerCase().includes(ql)).sort((a, b) => b.used - a.used || a.o.name.localeCompare(b.o.name));
  if (!all.length) return `<div class="muted" style="padding:16px 0">${ql ? 'No match. Scan it or add it as a new food.' : 'No foods yet. Scan a barcode or add a new food.'}</div>`;
  return all.map(x => {
    const it = x.t === 'recipe' ? recipeItem(x.o) : foodItem(x.o);
    return `<button class="row-btn" data-act="pickItem" data-t="${x.t}" data-id="${x.o.id}"><span>${esc(x.o.name)}<small>${x.t === 'recipe' ? 'Recipe' : esc(x.o.brand || '')}</small></span><span class="muted sm num">${fmt(it.base.kcal)} kcal / ${esc(it.serving)}</span></button>`;
  }).join('');
}

function amountSheet(item, opts = {}) {
  const unit = opts.unit || (item.type === 'recipe' ? 'portion' : 'serving');
  ui.amt = { item, amount: opts.amount ?? 1, unit, editId: opts.editId || null };
  const units = item.type === 'recipe' ? [['portion', 'portion']] : item.type === 'quick' ? [['serving', '× entry']] :
    [['serving', `serving (${item.serving})`]].concat(item.grams ? [['g', 'grams']] : []);
  const backBtn = opts.editId || opts.direct ? '' : `<button class="ghost" data-act="backToPicker">‹</button>`;
  openSheet(`${sheetHd(item.name, backBtn)}
    <div class="muted sm center">${item.brand ? esc(item.brand) + ' · ' : ''}${fmt(item.base.kcal)} kcal per ${esc(item.serving)}${item.grams ? ` (${r1(item.grams)} g)` : ''}</div>
    <div class="amt-row"><input id="amt" class="num-in" inputmode="decimal" value="${r1(ui.amt.amount * 100) / 100}" data-input="amt" aria-label="Amount">
      <select data-change="unit" aria-label="Unit">${units.map(([v, l]) => `<option value="${v}" ${v === unit ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
    <div id="amtprev">${amtPrev()}</div>
    <button class="primary block" data-act="confirmAmt">${opts.editId ? 'Save' : ui.pickMode === 'ing' && !opts.editId ? 'Add to recipe' : 'Add'}</button>
    ${opts.editId ? `<button class="ghost danger block" data-act="delLog">Delete entry</button>` : ''}`);
}
const servingsOf = a => a.unit === 'g' ? (num(a.amount) || 0) / (a.item.grams || 1) : (num(a.amount) || 0);
function amtPrev() {
  const m = scale(ui.amt.item.base, servingsOf(ui.amt));
  return `<div class="mgrid"><div><b>${fmt(m.kcal)}</b><span>kcal</span></div><div><b>${r0(m.p)}</b><span>protein</span></div><div><b>${r0(m.c)}</b><span>carbs</span></div><div><b>${r0(m.f)}</b><span>fat</span></div></div>`;
}

function foodForm(f = {}, opts = {}) {
  ui.foodEdit = f;
  const v = k => esc(f[k] ?? '');
  openSheet(`${sheetHd(f.id ? 'Edit food' : 'New food')}
    ${opts.note ? `<div class="note">${esc(opts.note)}</div>` : ''}
    <form data-submit="saveFood" class="form" autocomplete="off">
      <label class="full">Name<input name="name" value="${v('name')}" required placeholder="e.g. Greek yogurt"></label>
      <label>Brand<input name="brand" value="${v('brand')}" placeholder="optional"></label>
      <label>Barcode<input name="barcode" value="${v('barcode')}" inputmode="numeric" placeholder="optional"></label>
      <label>Serving<input name="serving" value="${esc(f.serving ?? '1 serving')}" placeholder="1 cup, 1 scoop…"></label>
      <label>Grams per serving<input name="grams" value="${v('grams')}" inputmode="decimal" placeholder="optional"></label>
      <label class="full">Calories per serving<input name="kcal" value="${v('kcal')}" inputmode="decimal" required placeholder="kcal"></label>
      <label>Protein (g)<input name="p" value="${v('p')}" inputmode="decimal" placeholder="0"></label>
      <label>Carbs (g)<input name="c" value="${v('c')}" inputmode="decimal" placeholder="0"></label>
      <label>Fat (g)<input name="f" value="${v('f')}" inputmode="decimal" placeholder="0"></label>
      <span></span>
      <button class="primary full" style="grid-column:1/-1">${f.id ? 'Save' : 'Save food'}</button>
    </form>
    ${f.id ? `<button class="ghost danger block" data-act="delFood">Delete food</button>` : ''}`);
}

/* ---------- barcode scanning ---------- */
const scan = { stream: null, timer: null };
function scanSheet() {
  openSheet(`${sheetHd('Scan barcode')}
    <div class="scanbox"><video id="vid" playsinline muted></video><div class="reticle"></div></div>
    <div id="scanmsg" class="muted sm center" style="margin-bottom:12px">Starting camera…</div>
    <form data-submit="manualCode" class="row gap"><input name="code" class="grow" inputmode="numeric" placeholder="Or type the barcode number"><button class="secondary sm">Look up</button></form>`);
  startScan();
}
async function startScan() {
  const msg = $('#scanmsg');
  if (!('BarcodeDetector' in window)) { msg.textContent = 'Camera scanning isn’t supported in this browser — type the number instead.'; return; }
  try {
    const supported = await BarcodeDetector.getSupportedFormats();
    const want = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'].filter(f => supported.includes(f));
    const det = want.length ? new BarcodeDetector({ formats: want }) : new BarcodeDetector();
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    const v = $('#vid');
    if (!v || !sheetOpen) { stream.getTracks().forEach(t => t.stop()); return; }
    scan.stream = stream; v.srcObject = stream; await v.play();
    msg.textContent = 'Point the camera at the barcode';
    const tick = async () => {
      if (!scan.stream) return;
      try {
        const r = await det.detect(v);
        if (r.length && r[0].rawValue) { const code = r[0].rawValue; stopScan(); navigator.vibrate?.(40); handleCode(code); return; }
      } catch (e) { /* frame not ready */ }
      scan.timer = setTimeout(tick, 160);
    };
    tick();
  } catch (e) {
    if (msg) msg.textContent = e.name === 'NotAllowedError' ? 'Camera permission was denied — type the barcode instead.' : 'Couldn’t start the camera — type the barcode instead.';
  }
}
function stopScan() {
  clearTimeout(scan.timer);
  scan.stream?.getTracks().forEach(t => t.stop());
  scan.stream = null;
}
function fromOFF(p, code) {
  const n = p.nutriments || {};
  const k100 = n['energy-kcal_100g'] ?? (n.energy_100g != null ? n.energy_100g / 4.184 : null);
  const sq = parseFloat(p.serving_quantity);
  const g = (k) => n[k + '_100g'] || 0;
  let base, serving, grams;
  if (sq > 0) {
    const k = sq / 100; grams = sq; serving = p.serving_size || `${sq} g`;
    base = { kcal: n['energy-kcal_serving'] ?? (k100 || 0) * k, p: n.proteins_serving ?? g('proteins') * k, c: n.carbohydrates_serving ?? g('carbohydrates') * k, f: n.fat_serving ?? g('fat') * k };
  } else {
    grams = 100; serving = '100 g';
    base = { kcal: k100 || 0, p: g('proteins'), c: g('carbohydrates'), f: g('fat') };
  }
  return { name: p.product_name || '', brand: (p.brands || '').split(',')[0].trim(), barcode: code, serving, grams: r1(grams), kcal: r0(base.kcal), p: r1(base.p), c: r1(base.c), f: r1(base.f) };
}
async function handleCode(raw) {
  const code = String(raw).replace(/\D/g, '');
  if (!code) return;
  const local = findByCode(code);
  if (local) { amountSheet(foodItem(local)); return; }
  openSheet(`${sheetHd('Looking up')}<div class="spinner"></div><div class="muted center">Barcode ${esc(code)}</div>`);
  let p = null, offline = !navigator.onLine;
  if (!offline) {
    try {
      const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 8000);
      const r = await fetch(`${OFF_URL}${encodeURIComponent(code)}.json?fields=${OFF_FIELDS}`, { signal: ctl.signal });
      clearTimeout(to);
      const j = await r.json();
      if (j.status === 1 && j.product) p = j.product;
    } catch (e) { offline = true; }
  }
  if (!sheetOpen) return;
  if (p) foodForm(fromOFF(p, code), { note: 'Found it. Check the numbers against the label, then save — Hone will remember this barcode offline.' });
  else foodForm({ barcode: code }, { note: offline ? 'No connection right now. Enter it once from the label — Hone remembers this barcode.' : 'Not in the food database. Enter it once from the label — Hone remembers this barcode.' });
}

/* ---------- actions ---------- */
function toast(t) {
  const el = $('#toast'); el.textContent = t; el.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('show'), 1800);
}
const A = {
  nav: d => go(d.to),
  back: d => { if (history.state && history.state.sub) history.back(); else go(d.to || '#today', true); },
  closeSheet: () => closeSheet(),
  shiftDate: d => { const n = addDays(ui[d.key], +d.n); if (n <= today()) { ui[d.key] = n; render(); } },
  resetDate: d => { ui[d.key] = today(); render(); },

  // train
  pickEx: () => pickExSheet(),
  addEx: d => {
    const day = ui.trainDate;
    (S.workouts[day] = S.workouts[day] || []).push({ exId: d.id, sets: [{ w: '', r: '' }] });
    save(); closeSheet(); render();
  },
  createEx: d => {
    const name = d.name.trim(); if (!name) return;
    const ex = { id: uid(), name, group: 'Custom' };
    S.exercises.push(ex); A.addEx({ id: ex.id });
  },
  addSet: d => {
    const e = S.workouts[ui.trainDate][+d.i];
    const last = e.sets[e.sets.length - 1], prev = lastSetsBefore(e.exId, ui.trainDate);
    const src = last && (last.w !== '' || last.r !== '') ? last : prev ? (prev[e.sets.length] || prev[prev.length - 1]) : null;
    e.sets.push({ w: src ? src.w : '', r: src ? src.r : '' });
    save(); render();
  },
  rmSet: d => {
    const day = ui.trainDate, e = S.workouts[day][+d.i];
    e.sets.splice(+d.j, 1);
    if (!e.sets.length) e.sets.push({ w: '', r: '' });
    save(); render();
  },
  rmEntry: d => {
    const day = ui.trainDate, e = S.workouts[day][+d.i];
    if (e.sets.some(validSet) && !confirm(`Remove ${exById(e.exId)?.name || 'this exercise'} and its sets from this day?`)) return;
    S.workouts[day].splice(+d.i, 1);
    if (!S.workouts[day].length) delete S.workouts[day];
    save(); render();
  },
  openEx: d => go('#train/ex/' + d.id),
  gotoTrainDate: d => { ui.trainDate = d.d; go('#train', !location.hash.startsWith('#train/')); },
  exMetric: d => { ui.exMetric = d.m; render(); },
  renameEx: d => {
    const ex = exById(d.id);
    openSheet(`${sheetHd('Rename')}<form data-submit="doRename" data-id="${d.id}" class="row gap"><input name="name" class="grow" value="${esc(ex.name)}" required><button class="primary sm">Save</button></form>`);
  },
  delEx: d => {
    const ex = exById(d.id), n = exSessions(d.id).length;
    if (!confirm(n ? `Delete ${ex.name}? This also removes it from ${plural(n, 'logged session')}.` : `Delete ${ex.name}?`)) return;
    S.exercises = S.exercises.filter(e => e.id !== d.id);
    for (const day of Object.keys(S.workouts)) {
      S.workouts[day] = S.workouts[day].filter(e => e.exId !== d.id);
      if (!S.workouts[day].length) delete S.workouts[day];
    }
    save(); A.back({ to: '#train' });
  },

  // fuel
  addFood: () => foodPicker('log'),
  logRecipe: d => { ui.pickMode = 'log'; amountSheet(recipeItem(recipeById(d.id)), { direct: true }); },
  editGoals: () => {
    const s = S.settings, v = k => esc(s[k] ?? '');
    openSheet(`${sheetHd('Goals')}<form data-submit="saveGoals" class="form" id="goalform" autocomplete="off">
      <label class="full">Goal weight (lb)<input name="goalWeight" inputmode="decimal" value="${v('goalWeight')}" placeholder="e.g. 185"></label>
      <label><span><i class="dotc" style="--mc:var(--mp)"></i>Protein (g)</span><input name="protein" inputmode="decimal" value="${v('protein')}" data-input="goalM"></label>
      <label><span><i class="dotc" style="--mc:var(--mcb)"></i>Carbs (g)</span><input name="carbs" inputmode="decimal" value="${v('carbs')}" data-input="goalM"></label>
      <label><span><i class="dotc" style="--mc:var(--mf)"></i>Fat (g)</span><input name="fat" inputmode="decimal" value="${v('fat')}" data-input="goalM"></label>
      <label>Daily calories<input name="calories" id="gcal" inputmode="decimal" value="${s.calAuto ? macroKcal(s) : v('calories')}" ${s.calAuto ? 'readonly' : ''}></label>
      <label class="full switch"><input type="checkbox" name="calAuto" data-change="calAuto" ${s.calAuto ? 'checked' : ''}><span>Work out calories from macros<br><span class="muted">protein×4 + carbs×4 + fat×9</span></span></label>
      <div class="full" id="gmix">${mixHTML(s)}</div>
      <label class="full">Sleep target (hours)<input name="sleepTarget" inputmode="decimal" value="${v('sleepTarget')}"></label>
      <button class="primary" style="grid-column:1/-1">Save goals</button></form>`);
  },
  addIng: () => foodPicker('ing'),
  scan: d => { if (d.mode) ui.pickMode = d.mode; ui.foodCtx = ui.pickMode; scanSheet(); },
  newFood: d => { ui.foodCtx = d.ctx || 'log'; if (d.ctx && d.ctx !== 'manage') ui.pickMode = d.ctx; foodForm({}); },
  editFood: d => { ui.foodCtx = 'manage'; foodForm({ ...foodById(d.id) }); },
  delFood: () => {
    const f = ui.foodEdit, inR = S.recipes.filter(r => r.items.some(i => i.foodId === f.id));
    if (inR.length) { toast(`Used in ${inR[0].name} — remove it there first`); return; }
    if (!confirm(`Delete ${f.name}? Past log entries keep their numbers.`)) return;
    S.foods = S.foods.filter(x => x.id !== f.id); save(); closeSheet(); render();
  },
  pickItem: d => {
    if (d.t === 'recipe') amountSheet(recipeItem(recipeById(d.id)));
    else amountSheet(foodItem(foodById(d.id)));
  },
  backToPicker: () => foodPicker(ui.pickMode),
  quickAdd: () => {
    openSheet(`${sheetHd('Quick add')}<form data-submit="saveQuick" class="form">
      <label class="full">Label<input name="name" placeholder="optional, e.g. Restaurant dinner"></label>
      <label class="full">Calories<input name="kcal" inputmode="decimal" required placeholder="kcal"></label>
      <label>Protein (g)<input name="p" inputmode="decimal" placeholder="0"></label><label>Carbs (g)<input name="c" inputmode="decimal" placeholder="0"></label>
      <label>Fat (g)<input name="f" inputmode="decimal" placeholder="0"></label><span></span>
      <button class="primary" style="grid-column:1/-1">Add</button></form>`);
  },
  editLog: d => {
    const e = S.log.find(x => x.id === d.id); if (!e) return;
    const k = e.servings || 1;
    amountSheet({ type: e.type, ref: e.ref, name: e.name, serving: e.serving || 'entry', grams: e.grams || null, base: { kcal: e.kcal / k, p: e.p / k, c: e.c / k, f: e.f / k } },
      { amount: e.amount, unit: e.unit || 'serving', editId: e.id });
  },
  confirmAmt: () => {
    const a = ui.amt, sv = servingsOf(a);
    if (!(sv > 0)) { toast('Enter an amount'); return; }
    const m = scale(a.item.base, sv);
    if (a.editId) {
      const e = S.log.find(x => x.id === a.editId);
      Object.assign(e, { amount: num(a.amount), unit: a.unit, servings: sv, kcal: m.kcal, p: m.p, c: m.c, f: m.f });
      save(); closeSheet(); render(); return;
    }
    if (ui.pickMode === 'ing') {
      ui.draft.items.push({ foodId: a.item.ref, amount: num(a.amount), unit: a.unit, servings: sv });
      closeSheet(); render(); return;
    }
    S.log.push({ id: uid(), date: ui.fuelDate, type: a.item.type, ref: a.item.ref, name: a.item.name, serving: a.item.serving, grams: a.item.grams, amount: num(a.amount), unit: a.unit, servings: sv, kcal: m.kcal, p: m.p, c: m.c, f: m.f });
    const src = a.item.type === 'recipe' ? recipeById(a.item.ref) : foodById(a.item.ref);
    if (src) src.used = Date.now();
    save(); closeSheet(); toast(`Added ${a.item.name}`);
    if (!location.hash.startsWith('#fuel')) go('#fuel', true); else render();
  },
  delLog: () => { S.log = S.log.filter(x => x.id !== ui.amt.editId); save(); closeSheet(); render(); },
  rmIng: d => { ui.draft.items.splice(+d.i, 1); render(); },
  saveRecipe: () => {
    const dr = ui.draft;
    if (!dr.name.trim()) { toast('Give the recipe a name'); return; }
    if (!dr.items.length) { toast('Add at least one ingredient'); return; }
    const r = { id: dr.id || uid(), name: dr.name.trim(), yields: num(dr.yields) || 1, items: dr.items, used: dr.used || 0 };
    const i = S.recipes.findIndex(x => x.id === r.id);
    if (i >= 0) S.recipes[i] = r; else S.recipes.push(r);
    save(); ui.draft = null; toast('Recipe saved'); A.back({ to: '#fuel/recipes' });
  },
  delRecipe: () => {
    if (!confirm(`Delete ${ui.draft.name}? Past log entries keep their numbers.`)) return;
    S.recipes = S.recipes.filter(r => r.id !== ui.draft.id); save(); ui.draft = null; A.back({ to: '#fuel/recipes' });
  },

  // sleep
  sleepStep: d => {
    const day = ui.sleepDate, cur = S.sleep[day];
    S.sleep[day] = cur == null ? (num(S.settings.sleepTarget) || 8) : Math.min(24, Math.max(0, cur + +d.n));
    save(); render();
  },
  sleepClear: () => { delete S.sleep[ui.sleepDate]; save(); render(); },

  // me
  delWeight: d => { delete S.weights[d.d]; save(); render(); },
  exportData: async () => {
    const name = `hone-backup-${today()}.json`;
    const blob = new Blob([JSON.stringify(S)], { type: 'application/json' });
    const file = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: 'Hone backup' }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast('Backup saved to Downloads');
  },
  importData: () => {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'application/json,.json';
    inp.onchange = async () => {
      try {
        const d = JSON.parse(await inp.files[0].text());
        if (!d || d.v !== 1 || !d.settings) throw new Error('bad');
        if (!confirm('Replace everything on this phone with this backup?')) return;
        const f = fresh(); S = Object.assign(f, d, { settings: Object.assign(f.settings, d.settings) });
        save(); toast('Backup restored'); render();
      } catch (e) { toast('That file isn’t a Hone backup'); }
    };
    inp.click();
  },
  install: async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; render(); },
  eraseAll: () => {
    if (!confirm('Erase all Hone data on this phone? This can’t be undone. Export a backup first if you want one.')) return;
    S = fresh(); save(); toast('All data erased'); go('#today', true);
  },
};

const INPUT = {
  set: t => {
    const day = ui.trainDate, i = +t.dataset.i, e = S.workouts[day]?.[i]; if (!e) return;
    const v = t.value.trim().replace(',', '.');
    e.sets[+t.dataset.j][t.dataset.k] = v === '' ? '' : (num(v) ?? '');
    saveSoon();
    const c = $('#cmp-' + i); if (c) c.innerHTML = cmpHTML(e.exId, day);
  },
  exq: t => { $('#exlist').innerHTML = exList(t.value); },
  fq: t => { $('#flist').innerHTML = foodList(t.value); },
  amt: t => { ui.amt.amount = t.value; $('#amtprev').innerHTML = amtPrev(); },
  rname: t => { ui.draft.name = t.value; },
  goalM: t => {
    const f = t.form, s = { protein: f.protein.value, carbs: f.carbs.value, fat: f.fat.value };
    if (f.calAuto.checked) f.calories.value = macroKcal(s);
    $('#gmix').innerHTML = mixHTML(s);
  },
  ryield: t => { ui.draft.yields = t.value; $('#rper').innerHTML = recipePer(); },
};
const CHANGE = {
  unit: t => {
    const a = ui.amt, sv = servingsOf(a);
    a.unit = t.value;
    a.amount = r1(a.unit === 'g' ? sv * a.item.grams : sv);
    $('#amt').value = a.amount; $('#amtprev').innerHTML = amtPrev();
  },
  calAuto: t => {
    const f = t.form; f.calories.readOnly = t.checked;
    if (t.checked) f.calories.value = macroKcal({ protein: f.protein.value, carbs: f.carbs.value, fat: f.fat.value });
    else f.calories.focus();
  },
  setting: t => { const v = t.value.trim(); S.settings[t.dataset.k] = v === '' ? '' : (num(v) ?? ''); save(); },
  sleepH: t => {
    const v = num(t.value);
    if (v == null) delete S.sleep[ui.sleepDate]; else S.sleep[ui.sleepDate] = Math.min(24, Math.max(0, v));
    save(); render();
  },
};
const SUBMIT = {
  saveFood: f => {
    const fd = new FormData(f), g = k => (fd.get(k) || '').toString().trim();
    const kcal = num(g('kcal'));
    if (!g('name') || kcal == null) { toast('Name and calories are required'); return; }
    const old = ui.foodEdit || {};
    const food = { id: old.id || uid(), name: g('name'), brand: g('brand'), barcode: g('barcode').replace(/\D/g, ''), serving: g('serving') || '1 serving', grams: num(g('grams')), kcal, p: num(g('p')) || 0, c: num(g('c')) || 0, f: num(g('f')) || 0, used: old.used || 0 };
    const i = S.foods.findIndex(x => x.id === food.id);
    if (i >= 0) S.foods[i] = food; else S.foods.push(food);
    save();
    if (ui.foodCtx === 'manage') { closeSheet(); toast('Food saved'); render(); }
    else amountSheet(foodItem(food));
  },
  saveGoals: f => {
    const g = k => { const v = num(f[k].value); return v == null ? '' : v; };
    const s = S.settings;
    Object.assign(s, { goalWeight: g('goalWeight'), protein: g('protein'), carbs: g('carbs'), fat: g('fat'), sleepTarget: g('sleepTarget') || 8, calAuto: f.calAuto.checked });
    s.calories = s.calAuto ? macroKcal(s) : g('calories');
    save(); closeSheet(); toast('Goals saved'); render();
  },
  saveQuick: f => {
    const fd = new FormData(f), kcal = num(fd.get('kcal'));
    if (kcal == null) { toast('Enter calories'); return; }
    S.log.push({ id: uid(), date: ui.fuelDate, type: 'quick', ref: null, name: (fd.get('name') || '').toString().trim() || 'Quick add', serving: 'entry', grams: null, amount: 1, unit: 'serving', servings: 1, kcal, p: num(fd.get('p')) || 0, c: num(fd.get('c')) || 0, f: num(fd.get('f')) || 0 });
    save(); closeSheet(); render();
  },
  manualCode: f => { stopScan(); handleCode(new FormData(f).get('code')); },
  doRename: f => {
    const ex = exById(f.dataset.id), n = (new FormData(f).get('name') || '').toString().trim();
    if (ex && n) { ex.name = n; save(); }
    closeSheet(); render();
  },
  logWeight: f => {
    const v = num(new FormData(f).get('w'));
    if (!(v > 0)) { toast('Enter your weight'); return; }
    S.weights[today()] = r1(v); save(); toast('Weigh-in saved'); render();
  },
  sleepTimes: f => {
    const fd = new FormData(f), [bh, bm] = String(fd.get('bed')).split(':').map(Number), [wh, wm] = String(fd.get('wake')).split(':').map(Number);
    if ([bh, bm, wh, wm].some(isNaN)) return;
    let mins = (wh * 60 + wm) - (bh * 60 + bm); if (mins <= 0) mins += 1440;
    S.sleep[ui.sleepDate] = Math.round(mins / 60 * 100) / 100; save(); render();
  },
};

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el || el.disabled) return;
  const fn = A[el.dataset.act]; if (fn) { e.preventDefault(); fn(el.dataset, el); }
});
document.addEventListener('input', e => { const k = e.target.dataset?.input; if (k && INPUT[k]) INPUT[k](e.target); });
document.addEventListener('change', e => { const k = e.target.dataset?.change; if (k && CHANGE[k]) CHANGE[k](e.target); });
document.addEventListener('submit', e => { const k = e.target.dataset?.submit; if (k && SUBMIT[k]) { e.preventDefault(); SUBMIT[k](e.target); } });

/* ---------- boot ---------- */
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (location.hash === '#me') render(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && today() !== lastDay) {
    lastDay = today(); ui.trainDate = ui.fuelDate = ui.sleepDate = today(); if (!sheetOpen) render();
  }
});
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
navigator.storage?.persist?.().catch(() => {});
history.replaceState(null, '', location.hash || '#today');
route();
