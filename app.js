/* Mini-Bloomberg – Aktien-Watchlist (PWA)
 * Datenquellen:
 *   - Twelve Data  (td): US-Aktien/ETFs, Gold/Silber/Platin (XAU/USD …) und EUR/USD
 *   - Yahoo Finance (yf): europäische Börsen (z. B. XDWT.DE = Xetra), ~15 Min. verzögert,
 *                         über den eigenen Cloudflare-Worker (worker/worker.js)
 *   - Alpha Vantage (av): alt/optional, nur Schlusskurse (Symbol.DEX)
 * Alles läuft im Browser; Schlüssel, Watchlist und Kurs-Cache liegen im localStorage.
 */
'use strict';

/* ---------- Konstanten ---------- */

const TD_BASE = 'https://api.twelvedata.com';
const AV_BASE = 'https://www.alphavantage.co/query';
const TD_PER_MIN = 8;        // Gratis-Tarif: 8 Credits pro Minute
const TD_PER_DAY = 800;      // Gratis-Tarif: 800 Credits pro Tag
const AV_PER_DAY = 25;       // Gratis-Tarif: 25 Abrufe pro Tag
const TD_OUTPUT = 300;       // Tageskerzen pro Abruf (gut 1 Jahr)
const MAX_ITEMS = 30;
const SOFT_MAX = 25;

const METALS = { XAU: 'Gold', XAG: 'Silber', XPT: 'Platin' };
// Ersatz über Yahoo (Future in USD), falls Twelve Data das Metall im Gratis-Tarif nicht liefert
const METAL_YF = { XAU: 'GC=F', XAG: 'SI=F', XPT: 'PL=F' };
const YF_FX = 'EURUSD=X';

const DEFAULT_LIST = [
  { src: 'yf', sym: 'XDWT.DE', name: 'Xtrackers MSCI World IT', cur: 'EUR' },
  { src: 'td', sym: 'NVDA', name: 'NVIDIA', cur: 'USD' },
  { src: 'td', sym: 'ASML', name: 'ASML', cur: 'USD' },
  { src: 'td', sym: 'AVGO', name: 'Broadcom', cur: 'USD' },
  { src: 'yf', sym: 'MTE.DE', name: 'Micron', cur: 'EUR' },
  { src: 'td', sym: 'INTC', name: 'Intel', cur: 'USD' },
  { src: 'td', sym: 'WDC', name: 'Western Digital', cur: 'USD' },
  { src: 'td', sym: 'AAPL', name: 'Apple', cur: 'USD' },
  { src: 'td', sym: 'MSFT', name: 'Microsoft', cur: 'USD' },
  { src: 'td', sym: 'GOOGL', name: 'Alphabet', cur: 'USD' },
  { src: 'td', sym: 'AMZN', name: 'Amazon', cur: 'USD' },
  { src: 'td', sym: 'META', name: 'Meta', cur: 'USD' },
  { src: 'td', sym: 'PLTR', name: 'Palantir', cur: 'USD' },
  { src: 'td', sym: 'NOW', name: 'ServiceNow', cur: 'USD' },
  { src: 'td', sym: 'SAP', name: 'SAP', cur: 'USD' },
  { src: 'td', sym: 'VLO', name: 'Valero Energy', cur: 'USD' },
  { src: 'td', sym: 'VST', name: 'Vistra', cur: 'USD' },
  { src: 'td', sym: 'MRNA', name: 'Moderna', cur: 'USD' },
  { src: 'td', sym: 'LLY', name: 'Eli Lilly', cur: 'USD' },
  { src: 'td', sym: 'NVO', name: 'Novo Nordisk', cur: 'USD' },
  { src: 'metal', sym: 'XAU', name: 'Gold', cur: 'EUR' },
  { src: 'metal', sym: 'XAG', name: 'Silber', cur: 'EUR' },
];

const RANGES = [
  { id: '1T', label: '1 T', intraday: true },
  { id: '10T', label: '10 T', bars: 11 },
  { id: '3M', label: '3 M', months: 3 },
  { id: '6M', label: '6 M', months: 6 },
  { id: '1J', label: '1 J', months: 12 },
];

const PALETTE = ['#f5a524', '#3b82f6', '#22c55e', '#e879f9', '#f87171', '#2dd4bf',
  '#facc15', '#a78bfa', '#fb923c', '#60a5fa', '#a3e635', '#f472b6'];

const US_MICS = new Set(['XNAS', 'XNYS', 'ARCX', 'BATS', 'XASE', 'XNGS', 'XNMS', 'XNCM', 'IEXG']);
const AV_SUFFIX = { XETR: 'DEX', XLON: 'LON', XTSE: 'TRT' };
// Yahoo: Börsen-Endung → [Anzeigename, Währung]
const YF_SUFFIX = {
  DE: ['Xetra', 'EUR'], F: ['Frankfurt', 'EUR'], SG: ['Stuttgart', 'EUR'], MU: ['München', 'EUR'],
  DU: ['Düsseldorf', 'EUR'], BE: ['Berlin', 'EUR'], HM: ['Hamburg', 'EUR'], PA: ['Paris', 'EUR'],
  AS: ['Amsterdam', 'EUR'], MI: ['Mailand', 'EUR'], MC: ['Madrid', 'EUR'], VI: ['Wien', 'EUR'],
  BR: ['Brüssel', 'EUR'], HE: ['Helsinki', 'EUR'], L: ['London', 'GBp'], SW: ['Zürich', 'CHF'],
  CO: ['Kopenhagen', 'DKK'], ST: ['Stockholm', 'SEK'], OL: ['Oslo', 'NOK'], TO: ['Toronto', 'CAD'],
};
const YF_US_EXCH = new Set(['NYQ', 'NMS', 'NGM', 'NCM', 'ASE', 'PCX', 'BTS', 'NAS', 'NYS']);
const yfSuffix = sym => { const m = /\.([A-Z]{1,2})$/.exec(sym); return m ? m[1] : ''; };

/* ---------- Speicher ---------- */

const LS = {
  get(k, d) {
    try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); }
    catch { return d; }
  },
  set(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); return true; }
    catch { return false; }
  },
  del(k) { try { localStorage.removeItem(k); } catch { /* egal */ } },
  keys() {
    try { return Object.keys(localStorage); } catch { return []; }
  },
};

let settings = Object.assign({ td: '', av: '', proxy: '', interval: 30, avInterval: 4 }, LS.get('wl.settings', {}));
let list = LS.get('wl.list', null) || DEFAULT_LIST.map(x => ({ ...x }));

// Einmalige Umstellung: Xetra-Werte von Alpha Vantage (XYZ.DEX) auf Yahoo (XYZ.DE)
if (!LS.get('wl.mig.yf', false)) {
  list = list.map(it => it.src === 'av' && /\.DEX$/.test(it.sym)
    ? { ...it, src: 'yf', sym: it.sym.replace(/\.DEX$/, '.DE') } : it);
  LS.set('wl.list', list);
  LS.set('wl.mig.yf', true);
}
// Börsen-Indizes (^NDX, ^GSPC) laufen nur zur US-Handelszeit → durch die Indikation (Future) ersetzen
{
  const IDX = { '^NDX': ['NQ=F', 'Nasdaq 100 (Indikation)'], '^GSPC': ['ES=F', 'S&P 500 (Indikation)'] };
  let changed = false;
  list = list.flatMap(it => {
    const m = it.src === 'yf' && IDX[it.sym];
    if (!m) return [it];
    changed = true;
    if (list.some(x => x.src === 'yf' && x.sym === m[0])) return [];   // Indikation schon drin
    return [{ ...it, sym: m[0], name: m[1], cur: 'USD' }];
  });
  if (changed) LS.set('wl.list', list);
}
let range = LS.get('wl.range', '3M');
if (!RANGES.some(r => r.id === range)) range = '3M';
let cmpSel = LS.get('wl.cmp', null);
const mem = {};              // Cache im Speicher

const idOf = it => it.src + ':' + it.sym;
const $ = s => document.querySelector(s);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function saveList() { LS.set('wl.list', list); }
function saveSettings() { LS.set('wl.settings', settings); }

function cacheGet(src, sym) {
  const k = 'wl.c.' + src + ':' + sym;
  if (!(k in mem)) mem[k] = LS.get(k, null);
  return mem[k];
}
function cacheSet(src, sym, v) {
  const k = 'wl.c.' + src + ':' + sym;
  mem[k] = v;
  if (!LS.set(k, v)) toast('Speicher voll – Cache konnte nicht gesichert werden');
}

/* ---------- Kontingent-Zähler ---------- */

const utcDay = () => new Date().toISOString().slice(0, 10);
function usage() {
  const u = LS.get('wl.usage', null);
  return u && u.d === utcDay() ? u : { d: utcDay(), td: 0, av: 0 };
}
function addUsage(kind, n) {
  const u = usage(); u[kind] += n; LS.set('wl.usage', u);
}

/* ---------- Formatierung ---------- */

const nf2 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf4 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const nf1 = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtPrice = v => (v == null || !isFinite(v)) ? '–' : (Math.abs(v) < 1 ? nf4 : nf2).format(v);
const fmtPct = (v, f = nf2) => {
  if (v == null || !isFinite(v)) return '–';
  let s = f.format(v);
  if (/^-?0(,0+)?$/.test(s)) return s.replace('-', '') + ' %';   // gerundet 0 → ohne Vorzeichen
  return (v > 0 ? '+' : '') + s + ' %';
};
const curSym = c => ({ USD: '$', EUR: '€', GBP: '£', CHF: 'CHF', GBp: 'p' }[c] || c || '');
const cls = v => v >= 0.005 ? 'up' : v <= -0.005 ? 'down' : 'flat';
const fmtDay = t => new Date(t).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
const fmtDayLong = t => new Date(t).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
const fmtMonth = t => new Date(t).toLocaleDateString('de-DE', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const fmtTime = t => new Date(t).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const toT = d => Date.parse(d.slice(0, 10) + 'T00:00:00Z');

/* ---------- Datenreihen ---------- */

// liefert { pts: [[t, close], ...], t: Abrufzeit, err }
// USD-Kurs ÷ EUR/USD = EUR-Kurs (Devisenkurs vom gleichen oder letzten Tag davor)
function inEur(mBars, fxBars) {
  const fxPts = fxBars.map(b => [toT(b[0]), b[1]]);
  const pts = [];
  let j = 0;
  for (const b of mBars) {
    const t = toT(b[0]);
    while (j + 1 < fxPts.length && fxPts[j + 1][0] <= t) j++;
    if (!fxPts.length || fxPts[j][0] > t) continue;
    pts.push([t, b[1] / fxPts[j][1]]);
  }
  return pts;
}

// Twelve Data liefert dieses Metall nicht (Gratis-Tarif) → Yahoo-Ersatz verwenden
function metalViaYahoo(m) {
  if (!settings.proxy) return false;
  const c = cacheGet('td', m + '/USD');
  return !!(c && c.err && !(c.bars && c.bars.length));
}

function seriesOf(it) {
  if (it.src === 'metal') {
    if (metalViaYahoo(it.sym)) {
      const m = cacheGet('yf', METAL_YF[it.sym]);
      const fx = cacheGet('yf', YF_FX);
      if (!m || !m.bars || !fx || !fx.bars) return { pts: [], t: 0, err: (m && m.err) || (fx && fx.err) || null, viaYf: true };
      return { pts: inEur(m.bars, fx.bars), t: Math.min(m.t, fx.t), err: m.err || fx.err || null, mt: m.mt, viaYf: true };
    }
    const m = cacheGet('td', it.sym + '/USD');
    const fx = cacheGet('td', 'EUR/USD');
    if (!m || !m.bars || !fx || !fx.bars) {
      return { pts: [], t: 0, err: (m && m.err) || (fx && fx.err) || null };
    }
    return { pts: inEur(m.bars, fx.bars), t: Math.min(m.t, fx.t), err: m.err || fx.err || null };
  }
  const c = cacheGet(it.src, it.sym);
  if (!c || !c.bars) return { pts: [], t: 0, err: c && c.err };
  const native = (it.src === 'yf' && c.cur) || it.cur;
  if (it.eur && native === 'USD') {
    const fx = fxBars();
    if (fx) return { pts: inEur(c.bars, fx), t: c.t, err: c.err || null, cur: 'EUR', native, conv: true, mt: c.mt };
  }
  return { pts: c.bars.map(b => [toT(b[0]), b[1]]), t: c.t, err: c.err || null, cur: native, native, mt: c.mt };
}

// Euro-Dollar-Tageskurse: von Twelve Data, sonst von Yahoo
function fxBars() {
  const a = cacheGet('td', 'EUR/USD');
  if (a && a.bars && a.bars.length) return a.bars;
  const b = cacheGet('yf', YF_FX);
  if (b && b.bars && b.bars.length) return b.bars;
  return null;
}
const anyEur = () => list.some(it => it.eur);

const curOf = (it, s) => (s && s.cur) || it.cur;

function slice(pts, rid) {
  if (!pts.length) return [];
  const r = RANGES.find(x => x.id === rid) || RANGES[1];
  if (r.bars) return pts.slice(-r.bars);
  const d = new Date(pts[pts.length - 1][0]);
  d.setUTCMonth(d.getUTCMonth() - r.months);
  const cut = d.getTime();
  let i = pts.findIndex(p => p[0] >= cut);
  if (i < 0) i = 0;
  if (i > 0 && pts[i][0] > cut) i--;          // Basiswert direkt vor dem Stichtag
  return pts.slice(i);
}

function metrics(pts, rid) {
  const s = slice(pts, rid);
  const last = pts.length ? pts[pts.length - 1][1] : null;
  const prev = pts.length > 1 ? pts[pts.length - 2][1] : null;
  const day = last != null && prev ? (last / prev - 1) * 100 : null;
  const perf = s.length > 1 ? (s[s.length - 1][1] / s[0][1] - 1) * 100 : null;
  let hi = -Infinity, lo = Infinity;
  for (const p of s) { if (p[1] > hi) hi = p[1]; if (p[1] < lo) lo = p[1]; }
  return { s, last, prev, day, perf, hi, lo, lastT: pts.length ? pts[pts.length - 1][0] : null };
}

/* ---------- Tagesverlauf (1 T) über Yahoo, 5-Minuten-Kerzen ---------- */

const imem = {};
function iGet(sym) {
  const k = 'wl.i.' + sym;
  if (!(k in imem)) imem[k] = LS.get(k, null);
  return imem[k];
}
function iSet(sym, v) { imem['wl.i.' + sym] = v; LS.set('wl.i.' + sym, v); }

// Yahoo-Symbol für den Tagesverlauf eines Watchlist-Eintrags
function yfSymOf(it) {
  if (it.src === 'yf') return it.sym;
  if (it.src === 'av') return it.sym.replace(/\.DEX$/, '.DE');
  if (it.src === 'td') return it.sym.replace(/\./g, '-');     // z. B. BRK.B → BRK-B
  return null;
}
function iSyms(it) {
  if (it.src === 'metal') return [METAL_YF[it.sym], YF_FX];
  const s = yfSymOf(it);
  return s ? (it.eur ? [s, YF_FX] : [s]) : [];
}

async function yfIntraday(sym) {
  const r = await fetch(`${proxyBase()}/chart?symbol=${encodeURIComponent(sym)}&range=5d&interval=5m`, { cache: 'no-store' });
  const j = await r.json();
  const res = j && j.chart && j.chart.result && j.chart.result[0];
  if (!res) throw new Error((j && j.chart && j.chart.error && j.chart.error.description) || 'keine Daten');
  const meta = res.meta || {};
  const off = (meta.gmtoffset || 0) * 1000;
  const cl = ((res.indicators && res.indicators.quote && res.indicators.quote[0]) || {}).close || [];
  const all = [];
  (res.timestamp || []).forEach((t, i) => { if (cl[i] != null && isFinite(cl[i])) all.push([t * 1000, +cl[i]]); });
  if (!all.length) throw new Error('keine Kurse');
  // Futures: der Handelstag beginnt am Vorabend um 18 Uhr New Yorker Zeit → 6 h nach vorn schieben
  const shift = /=F$/.test(sym) ? 6 * 3600000 : 0;
  const dayKey = ms => new Date(ms + off + shift).toISOString().slice(0, 10);
  const lastDay = dayKey(all[all.length - 1][0]);
  const pts = all.filter(p => dayKey(p[0]) === lastDay);
  const before = all.filter(p => dayKey(p[0]) < lastDay);
  const prev = before.length ? before[before.length - 1][1] : (meta.chartPreviousClose || null);
  const mt = meta.regularMarketTime ? meta.regularMarketTime * 1000 : pts[pts.length - 1][0];
  if (meta.regularMarketPrice && mt > pts[pts.length - 1][0] && dayKey(mt) === lastDay) pts.push([mt, +meta.regularMarketPrice]);
  return { t: Date.now(), pts, prev, mt, cur: meta.currency, day: lastDay };
}

// Tagesverlauf eines Eintrags: { pts, prev, mt } – Metalle in EUR umgerechnet
function intradayOf(it) {
  if (it.src === 'metal') {
    const f = iGet(METAL_YF[it.sym]), fx = iGet(YF_FX);
    if (!f || !f.pts || !fx || !fx.pts || !fx.pts.length) return null;
    const fxNow = fx.pts[fx.pts.length - 1][1];
    return { pts: f.pts.map(p => [p[0], p[1] / fxNow]), prev: f.prev ? f.prev / (fx.prev || fxNow) : null, mt: f.mt, t: Math.min(f.t, fx.t), err: f.err || fx.err };
  }
  const s = yfSymOf(it);
  return s ? iGet(s) : null;
}

let iBusy = false;
async function ensureIntraday(items, force = false) {
  if (!settings.proxy || iBusy || !navigator.onLine) return;
  const maxAge = (force ? 1 : 5) * 60000;
  const queue = [...new Set(items.flatMap(iSyms))].filter(s => stale(iGet(s), maxAge));
  if (!queue.length) return;
  iBusy = true;
  try {
    const work = async () => {
      while (queue.length) {
        const sym = queue.shift();
        try { iSet(sym, await yfIntraday(sym)); }
        catch (e) { const o = iGet(sym) || {}; iSet(sym, { ...o, t: Date.now(), err: e.message }); }
      }
    };
    await Promise.all([work(), work(), work(), work()]);
  } finally {
    iBusy = false;
  }
  rerenderViews();
}

// Kennzahlen für einen Eintrag und Zeitraum (1 T = Tagesverlauf, sonst Tageskerzen)
function metricsOf(it, rid) {
  const s = seriesOf(it);
  if (rid !== '1T') return { ...metrics(s.pts, rid), mt: s.mt };
  const m = metrics(s.pts, '10T');
  const d = intradayOf(it);
  if (!d || !d.pts || !d.pts.length) return { ...m, s: [], perf: null, hi: null, lo: null, base: null, noIntraday: true };
  let pts = d.pts, prev = d.prev;
  // Futures: Vortag = offizieller Abrechnungskurs aus den Tageskerzen (wie bei Bank-Indikationen)
  if (it.src === 'yf' && /=F$/.test(it.sym)) {
    const c = cacheGet('yf', it.sym);
    const b = c && c.bars;
    if (b && b.length > 1) prev = b[b.length - 1][0] === d.day ? b[b.length - 2][1] : b[b.length - 1][1];
  }
  if (it.src !== 'metal' && it.eur && (d.cur || s.native) === 'USD') {
    const fx = iGet(YF_FX);
    if (fx && fx.pts && fx.pts.length) {
      const rate = fx.pts[fx.pts.length - 1][1];
      pts = pts.map(p => [p[0], p[1] / rate]);
      prev = prev ? prev / (fx.prev || rate) : null;
    }
  }
  const last = pts[pts.length - 1][1];
  let hi = -Infinity, lo = Infinity;
  for (const p of pts) { if (p[1] > hi) hi = p[1]; if (p[1] < lo) lo = p[1]; }
  const perf = prev ? (last / prev - 1) * 100 : null;
  return { s: pts, last, prev, day: perf, perf, hi, lo, base: prev, lastT: d.mt, mt: d.mt, intraday: true };
}

/* ---------- Twelve Data ---------- */

let statusMsg = '';
function setProgress(msg) { statusMsg = msg; renderStatus(); }

async function tdWait(n) {
  for (;;) {
    const now = Date.now();
    const log = LS.get('wl.tdlog', []).filter(t => now - t < 61000);
    if (log.length + n <= TD_PER_MIN) {
      for (let i = 0; i < n; i++) log.push(now);
      LS.set('wl.tdlog', log);
      return;
    }
    const need = log.length + n - TD_PER_MIN;
    const waitMs = 61000 - (now - log[need - 1]) + 300;
    setProgress(`Warte auf API-Minutenlimit … ${Math.ceil(waitMs / 1000)} s`);
    await sleep(Math.min(1000, Math.max(200, waitMs)));
  }
}

async function tdFetchSeries(syms) {
  const url = `${TD_BASE}/time_series?symbol=${encodeURIComponent(syms.join(','))}` +
    `&interval=1day&outputsize=${TD_OUTPUT}&order=asc&apikey=${encodeURIComponent(settings.td)}`;
  const r = await fetch(url, { cache: 'no-store' });
  const j = await r.json();
  addUsage('td', syms.length);
  if (syms.length === 1) {
    if (j.status === 'error' && [401, 429].includes(j.code)) return { global: j };
    return { per: { [syms[0]]: j } };
  }
  if (j.status === 'error' && j.code) return { global: j };
  return { per: j };
}

function tdBars(o) {
  const vals = (o.values || []).map(v => [v.datetime.slice(0, 10), parseFloat(v.close)])
    .filter(b => isFinite(b[1]));
  vals.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return vals;
}

function tdNeeded() {
  const s = new Set();
  for (const it of list) {
    if (it.src === 'td') s.add(it.sym);
    if (it.src === 'metal') {
      // nicht im Gratis-Tarif? Dann nur einmal pro Tag erneut probieren, sonst kommt es von Yahoo
      const c = cacheGet('td', it.sym + '/USD');
      if (metalViaYahoo(it.sym) && Date.now() - (c.errT || 0) < 24 * 3600000) continue;
      s.add(it.sym + '/USD'); s.add('EUR/USD');
    }
  }
  if (anyEur()) s.add('EUR/USD');
  return [...s];
}

function yfNeeded() {
  const s = new Set();
  for (const it of list) {
    if (it.src === 'yf') s.add(it.sym);
    if (it.src === 'metal' && metalViaYahoo(it.sym)) { s.add(METAL_YF[it.sym]); s.add(YF_FX); }
  }
  if (anyEur()) s.add(YF_FX);      // Ersatz-Wechselkurs, falls Twelve Data fehlt
  return [...s];
}

function isWeekend() { const d = new Date().getUTCDay(); return d === 0 || d === 6; }

function stale(c, maxAgeMs) {
  if (!c || !c.t) return true;
  return Date.now() - c.t > maxAgeMs;
}

async function refreshTD(force) {
  if (!settings.td) return;
  let maxAge = (force ? 2 : settings.interval) * 60000;
  if (!force && isWeekend()) maxAge = Math.max(maxAge, 6 * 3600000);
  const todo = tdNeeded().filter(s => stale(cacheGet('td', s), maxAge));
  if (!todo.length) return;
  if (usage().td + todo.length > TD_PER_DAY) {
    showNotice('Twelve-Data-Tageskontingent (800) ist fast aufgebraucht – es werden gespeicherte Kurse angezeigt. Reset um 01:00 Uhr (UTC-Mitternacht).');
    return;
  }
  let done = 0, retried = false;
  for (let i = 0; i < todo.length; i += TD_PER_MIN) {
    const chunk = todo.slice(i, i + TD_PER_MIN);
    await tdWait(chunk.length);
    setProgress(`Lade Kurse … ${done}/${todo.length}`);
    let res;
    try { res = await tdFetchSeries(chunk); }
    catch (e) { setProgress(''); toast('Netzwerkfehler beim Laden der Kurse'); return; }
    if (res.global) {
      const g = res.global;
      const msg = String(g.message || '');
      if (g.code === 429 && /minute/i.test(msg) && !retried) {
        retried = true;
        LS.set('wl.tdlog', Array(TD_PER_MIN).fill(Date.now()));
        i -= TD_PER_MIN;            // gleichen Block nochmal
        continue;
      }
      if (g.code === 429) showNotice('Twelve Data: Tageskontingent aufgebraucht. Es werden gespeicherte Kurse angezeigt.');
      else if (g.code === 401) showNotice('Twelve Data: API-Schlüssel ungültig. Bitte unter ⚙ prüfen („Schlüssel anzeigen“ antippen) und ggf. neu aus dem Twelve-Data-Dashboard einfügen.', true);
      else showNotice('Twelve Data: ' + msg);
      return;
    }
    for (const sym of chunk) {
      const o = res.per[sym] || res.per[sym.toUpperCase()];
      const old = cacheGet('td', sym) || {};
      if (o && o.status === 'ok' && o.values) {
        cacheSet('td', sym, { t: Date.now(), bars: tdBars(o), cur: o.meta && o.meta.currency, ex: o.meta && o.meta.exchange });
      } else {
        const err = o ? (o.message || 'Fehler') : 'keine Antwort';
        cacheSet('td', sym, { ...old, t: old.t || 0, err, errT: Date.now() });
      }
    }
    done += chunk.length;
    renderGrid();
  }
  setProgress('');
}

/* ---------- Alpha Vantage ---------- */

async function avCall(fn, sym) {
  if (usage().av >= AV_PER_DAY) throw new Error('Alpha-Vantage-Tageskontingent (25) aufgebraucht');
  const url = `${AV_BASE}?function=${fn}&symbol=${encodeURIComponent(sym)}&apikey=${encodeURIComponent(settings.av)}`;
  const r = await fetch(url, { cache: 'no-store' });
  const j = await r.json();
  addUsage('av', 1);
  if (j['Error Message']) throw new Error('Symbol nicht gefunden');
  if (j.Note || j.Information) throw new Error(j.Note || j.Information);
  const key = Object.keys(j).find(k => /Time Series/i.test(k));
  if (!key) throw new Error('Unerwartete Antwort');
  const bars = Object.entries(j[key]).map(([d, v]) => [d, parseFloat(v['4. close'])]).filter(b => isFinite(b[1]));
  bars.sort((a, b) => a[0] < b[0] ? -1 : 1);
  return bars;
}

function mergeAV(daily, weekly) {
  if (!daily || !daily.length) return weekly || [];
  const first = daily[0][0];
  return (weekly || []).filter(b => b[0] < first).concat(daily);
}

async function refreshAV(force) {
  const items = list.filter(it => it.src === 'av');
  if (!items.length || !settings.av) return;
  const maxAge = force ? 30 * 60000 : settings.avInterval * 3600000;
  let calls = 0;
  for (const it of items) {
    const old = cacheGet('av', it.sym) || {};
    const needDaily = stale(old, isWeekend() && !force ? Math.max(maxAge, 12 * 3600000) : maxAge);
    const needWeekly = !old.weekly || Date.now() - (old.wT || 0) > 20 * 3600000;
    if (!needDaily && !needWeekly) continue;
    try {
      const next = { ...old };
      if (needDaily) {
        if (calls++) await sleep(13000);       // max. 5 Abrufe/Minute
        setProgress(`Lade ${it.name} (Xetra) …`);
        next.daily = await avCall('TIME_SERIES_DAILY', it.sym);
        next.t = Date.now();
      }
      if (needWeekly) {
        if (calls++) await sleep(13000);
        setProgress(`Lade ${it.name} (Wochenkurse) …`);
        next.weekly = await avCall('TIME_SERIES_WEEKLY', it.sym);
        next.wT = Date.now();
        if (!next.t) next.t = Date.now();
      }
      next.bars = mergeAV(next.daily, next.weekly);
      next.err = null;
      cacheSet('av', it.sym, next);
    } catch (e) {
      cacheSet('av', it.sym, { ...old, err: e.message, errT: Date.now() });
      if (/kontingent|rate limit|requests per day/i.test(e.message)) break;
    }
    renderGrid();
  }
  setProgress('');
}

/* ---------- Yahoo Finance (über eigenen Cloudflare-Worker) ---------- */

const proxyBase = () => settings.proxy.replace(/\/+$/, '');

function yfParse(j) {
  const r = j && j.chart && j.chart.result && j.chart.result[0];
  if (!r) {
    const e = j && j.chart && j.chart.error;
    throw new Error(e ? (e.description || e.code) : (j && j.error) || 'keine Daten');
  }
  const meta = r.meta || {};
  const off = (meta.gmtoffset || 0) * 1000;
  const day = sec => new Date(sec * 1000 + off).toISOString().slice(0, 10);
  const ts = r.timestamp || [];
  const cl = ((r.indicators && r.indicators.quote && r.indicators.quote[0]) || {}).close || [];
  const map = new Map();
  ts.forEach((t, i) => { if (cl[i] != null && isFinite(cl[i])) map.set(day(t), +cl[i]); });
  // aktueller (verzögerter) Kurs ersetzt bzw. ergänzt die heutige Kerze
  if (meta.regularMarketPrice && meta.regularMarketTime) map.set(day(meta.regularMarketTime), +meta.regularMarketPrice);
  const bars = [...map].sort((a, b) => a[0] < b[0] ? -1 : 1);
  if (!bars.length) throw new Error('keine Kurse');
  return {
    bars, cur: meta.currency, mt: meta.regularMarketTime ? meta.regularMarketTime * 1000 : null,
    ex: meta.fullExchangeName, longName: meta.longName || meta.shortName,
  };
}

async function yfChart(sym) {
  const r = await fetch(`${proxyBase()}/chart?symbol=${encodeURIComponent(sym)}&range=1y&interval=1d`, { cache: 'no-store' });
  let j;
  try { j = await r.json(); } catch { throw new Error('Proxy antwortet nicht mit Daten (HTTP ' + r.status + ')'); }
  return yfParse(j);
}

async function refreshYF(force) {
  if (!settings.proxy) return;
  let maxAge = (force ? 1 : settings.interval) * 60000;
  if (!force && isWeekend()) maxAge = Math.max(maxAge, 6 * 3600000);
  const todo = yfNeeded().filter(sym => stale(cacheGet('yf', sym), maxAge));
  const queue = [...todo];
  const worker = async () => {
    while (queue.length) {
      const sym = queue.shift();
      const old = cacheGet('yf', sym) || {};
      try {
        const res = await yfChart(sym);
        cacheSet('yf', sym, { t: Date.now(), bars: res.bars, cur: res.cur, mt: res.mt, ex: res.ex, err: null });
      } catch (e) {
        cacheSet('yf', sym, { ...old, err: e.message === 'Failed to fetch' ? 'Proxy nicht erreichbar' : e.message, errT: Date.now() });
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (todo.length) renderGrid();
}

/* ---------- Aktualisieren ---------- */

let busy = false;
async function refresh(force = false) {
  if (busy) return;
  if (!navigator.onLine) { renderStatus(); if (force) toast('Offline – es werden gespeicherte Daten angezeigt'); return; }
  if (!settings.td && !settings.av && !settings.proxy) { if (force) openSettings(); return; }
  busy = true;
  if (settings.td && !noticeSticky) $('#notice').hidden = true;
  $('#btnRefresh').classList.add('spin');
  try {
    // Yahoo ist schnell und ohne Minutenlimit → parallel zu Twelve Data
    await Promise.all([refreshYF(force), refreshTD(force)]);
    await refreshYF(false);        // Metalle, die Twelve Data gerade abgelehnt hat, gleich über Yahoo holen
    await refreshAV(force);
  } catch (e) {
    console.error(e);
    toast('Fehler: ' + e.message);
  } finally {
    busy = false;
    $('#btnRefresh').classList.remove('spin');
    setProgress('');
    renderAll();
    if (!$('#detail').hidden) renderDetail();
    if (!$('#compare').hidden) renderCompare();
  }
}

/* ---------- Chart ---------- */

function niceStep(span, n) {
  const raw = span / n;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * p;
}

function nearest(pts, t) {
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (pts[m][0] < t) lo = m; else hi = m;
  }
  return Math.abs(pts[lo][0] - t) <= Math.abs(pts[hi][0] - t) ? pts[lo] : pts[hi];
}

/* series: [{ pts, color, name }]
 * o: { spark, percent, fill, hoverX, cur, intraday, base } */
const fmtClock = t => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
const fmtClockLong = t => new Date(t).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) + ' Uhr';
function drawChart(cv, series, o = {}) {
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  const W = Math.round(w * dpr), H = Math.round(h * dpr);
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const spark = !!o.spark;
  const pad = spark ? { l: 1, r: 1, t: 3, b: 3 } : { l: 8, r: 64, t: 14, b: 26 };
  let tMin = Infinity, tMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const s of series) for (const p of s.pts) {
    if (p[0] < tMin) tMin = p[0]; if (p[0] > tMax) tMax = p[0];
    if (p[1] < vMin) vMin = p[1]; if (p[1] > vMax) vMax = p[1];
  }
  if (!isFinite(tMin)) {
    if (!spark) {
      ctx.fillStyle = '#8a96a8'; ctx.font = '14px system-ui'; ctx.textAlign = 'center';
      ctx.fillText('Keine Daten', w / 2, h / 2);
    }
    return;
  }
  if (o.percent) { vMin = Math.min(vMin, 0); vMax = Math.max(vMax, 0); }
  if (o.base != null && isFinite(o.base)) { vMin = Math.min(vMin, o.base); vMax = Math.max(vMax, o.base); }
  if (vMax === vMin) { const d = Math.abs(vMax) * 0.01 || 1; vMin -= d; vMax += d; }
  const m = (vMax - vMin) * (spark ? 0.04 : 0.07);
  vMin -= m; vMax += m;
  const iw = w - pad.l - pad.r, ih = h - pad.t - pad.b;
  const X = t => pad.l + (tMax === tMin ? iw / 2 : (t - tMin) / (tMax - tMin) * iw);
  const Y = v => pad.t + (vMax - v) / (vMax - vMin) * ih;

  if (!spark) {
    // Raster + Y-Achse rechts
    const step = niceStep(vMax - vMin, 5);
    const dec = Math.max(0, -Math.floor(Math.log10(step)));
    const yf = new Intl.NumberFormat('de-DE', { minimumFractionDigits: Math.min(dec, 4), maximumFractionDigits: Math.min(dec, 4) });
    ctx.font = '12px system-ui';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    for (let v = Math.ceil(vMin / step) * step; v <= vMax; v += step) {
      const y = Math.round(Y(v)) + 0.5;
      ctx.strokeStyle = (o.percent && Math.abs(v) < step / 2) ? '#4a5568' : '#1f2733';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r + 4, y); ctx.stroke();
      ctx.fillStyle = '#8a96a8';
      ctx.fillText(yf.format(v) + (o.percent ? ' %' : ''), w - pad.r + 8, y);
    }
    // X-Achse
    const days = (tMax - tMin) / 86400000;
    const nX = Math.max(2, Math.min(6, Math.floor(iw / 80)));
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let i = 0; i <= nX; i++) {
      const t = tMin + (tMax - tMin) * i / nX;
      const x = X(t);
      ctx.fillStyle = '#8a96a8';
      const lbl = o.intraday ? fmtClock(t) : days > 120 ? fmtMonth(t) : fmtDay(t);
      const tw = ctx.measureText(lbl).width;
      ctx.fillText(lbl, Math.min(Math.max(x, pad.l + tw / 2), w - pad.r - tw / 2), h - pad.b + 8);
    }
  }

  // Vortagesschluss als gestrichelte Linie (Tagesverlauf)
  if (o.base != null && isFinite(o.base)) {
    const y = Math.round(Y(o.base)) + 0.5;
    ctx.strokeStyle = spark ? 'rgba(138,150,168,.45)' : '#6b7789';
    ctx.lineWidth = 1; ctx.setLineDash(spark ? [2, 3] : [5, 4]);
    ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
    ctx.setLineDash([]);
    if (!spark) {
      ctx.font = '11px system-ui'; ctx.fillStyle = '#8a96a8'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      ctx.fillText('Vortag', pad.l + 4, y - 3);
    }
  }

  // Linien
  for (const s of series) {
    if (!s.pts.length) continue;
    ctx.beginPath();
    s.pts.forEach((p, i) => { const x = X(p[0]), y = Y(p[1]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.strokeStyle = s.color;
    ctx.lineWidth = spark ? 1.6 : 2;
    ctx.lineJoin = 'round';
    ctx.stroke();
    if (o.fill && series.length === 1) {
      ctx.lineTo(X(s.pts[s.pts.length - 1][0]), h - pad.b);
      ctx.lineTo(X(s.pts[0][0]), h - pad.b);
      ctx.closePath();
      const g = ctx.createLinearGradient(0, pad.t, 0, h - pad.b);
      g.addColorStop(0, s.color + '55'); g.addColorStop(1, s.color + '00');
      ctx.fillStyle = g; ctx.fill();
    }
  }

  // Fadenkreuz
  if (!spark && o.hoverX != null && o.hoverX >= pad.l && o.hoverX <= w - pad.r) {
    const t = tMin + (o.hoverX - pad.l) / iw * (tMax - tMin);
    const ref = series.find(s => s.pts.length);
    const tp = nearest(ref.pts, t)[0];
    const x = Math.round(X(tp)) + 0.5;
    ctx.strokeStyle = '#8a96a8'; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(x, pad.t); ctx.lineTo(x, h - pad.b); ctx.stroke();
    ctx.setLineDash([]);
    const lines = [o.intraday ? fmtClockLong(tp) : fmtDayLong(tp)];
    for (const s of series) {
      if (!s.pts.length) continue;
      const p = nearest(s.pts, tp);
      ctx.fillStyle = s.color;
      ctx.beginPath(); ctx.arc(X(p[0]), Y(p[1]), 4, 0, Math.PI * 2); ctx.fill();
      const val = o.percent ? fmtPct(p[1]) : fmtPrice(p[1]) + ' ' + curSym(o.cur);
      lines.push({ c: s.color, t: (series.length > 1 ? s.name + ': ' : '') + val });
    }
    ctx.font = '13px system-ui'; ctx.textBaseline = 'top'; ctx.textAlign = 'left';
    const tw = Math.max(...lines.map(l => ctx.measureText(typeof l === 'string' ? l : l.t).width)) + 20;
    const th = lines.length * 18 + 10;
    let bx = x + 10; if (bx + tw > w - pad.r) bx = x - 10 - tw;
    bx = Math.max(2, bx);
    const by = pad.t;
    ctx.fillStyle = 'rgba(18,23,32,.94)'; ctx.strokeStyle = '#263040';
    ctx.beginPath(); ctx.roundRect ? ctx.roundRect(bx, by, tw, th, 8) : ctx.rect(bx, by, tw, th); ctx.fill(); ctx.stroke();
    lines.forEach((l, i) => {
      const y = by + 6 + i * 18;
      if (typeof l === 'string') { ctx.fillStyle = '#8a96a8'; ctx.fillText(l, bx + 10, y); }
      else {
        ctx.fillStyle = l.c; ctx.fillRect(bx + 10, y + 6, 6, 6);
        ctx.fillStyle = '#e7ecf3'; ctx.fillText(l.t, bx + 22, y);
      }
    });
  }
}

function bindHover(cv, redraw) {
  const at = e => { const r = cv.getBoundingClientRect(); redraw(e.clientX - r.left); };
  cv.addEventListener('pointermove', at);
  cv.addEventListener('pointerdown', at);
  cv.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') redraw(null); });
}

/* ---------- Oberfläche: Zeitraum-Leisten ---------- */

function rangeBar(el, cur, onPick) {
  el.innerHTML = RANGES.map(r =>
    `<button data-r="${r.id}" class="${r.id === cur ? 'on' : ''}" role="tab">${r.label}</button>`).join('');
  el.onclick = e => {
    const b = e.target.closest('button[data-r]');
    if (b) onPick(b.dataset.r);
  };
}

/* ---------- Oberfläche: Kacheln ---------- */

function symLabel(it) {
  if (it.src === 'metal') return it.sym + '/EUR';
  if (it.src === 'av') return it.sym.replace(/\.DEX$/, '') + ' · Xetra';
  if (it.src === 'yf') {
    if (/=F$/.test(it.sym)) return 'Future';
    if (it.sym.startsWith('^')) return it.sym.slice(1) + ' · Index';
    const suf = yfSuffix(it.sym);
    return YF_SUFFIX[suf] ? it.sym.slice(0, -suf.length - 1) + ' · ' + YF_SUFFIX[suf][0] : it.sym;
  }
  return it.sym;
}

// Fußzeile: bei Yahoo-Kursen von heute die Uhrzeit, sonst das Datum
function stampOf(s, lastT) {
  if (s.mt && new Date(s.mt).toDateString() === new Date().toDateString()) {
    return new Date(s.mt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  }
  return lastT ? fmtDay(lastT) : '';
}

function renderGrid() {
  const grid = $('#grid');
  const html = list.map((it, idx) => {
    const s = seriesOf(it);
    const m = metricsOf(it, range);
    const err = !s.pts.length && !m.intraday;
    let price;
    if (!err) price = `${fmtPrice(m.last)}<span class="t-cur">${esc(curSym(curOf(it, s)))}</span>`;
    else if (it.src === 'av' && !settings.av) price = 'Alpha-Vantage-Schlüssel fehlt';
    else if (it.src === 'yf' && !settings.proxy) price = 'Proxy-Adresse fehlt (⚙)';
    else if (!settings.td && (it.src === 'td' || it.src === 'metal')) price = 'Schlüssel fehlt';
    else price = s.err ? esc(shortErr(s.err)) : 'noch keine Daten';
    const warn = s.err && !err ? ' ⚠' : '';
    return `<div class="tile ${err ? 'err' : ''} ${warn ? 'stale' : ''}" data-idx="${idx}">
      <div class="t-head"><span class="t-name">${esc(it.name)}</span><span class="t-sym">${esc(symLabel(it))}${s.conv ? ' · $→€' : ''}</span></div>
      <div class="t-row"><span class="t-price num">${price}</span>
        <span class="chg num ${cls(m.day)}">${err ? '' : fmtPct(m.day)}</span></div>
      <canvas class="t-spark"></canvas>
      <div class="t-foot num"><span class="${cls(m.perf)}">${err ? '' : m.noIntraday ? (settings.proxy ? 'Tagesverlauf lädt …' : '1 T braucht Proxy') : RANGES.find(r => r.id === range).label + ' ' + fmtPct(m.perf, nf1)}</span>
        <span title="${s.err ? esc(s.err) : ''}">${stampOf(m.intraday ? { mt: m.mt } : s, m.lastT)}${warn}</span></div>
    </div>`;
  }).join('');
  grid.innerHTML = html;
  drawSparks();
}

function drawSparks() {
  document.querySelectorAll('#grid .tile').forEach(el => {
    const it = list[+el.dataset.idx];
    const m = metricsOf(it, range);
    const color = m.perf >= 0 ? '#22c55e' : '#f04444';
    drawChart(el.querySelector('canvas'), [{ pts: m.s, color }], { spark: true, fill: !m.intraday, base: m.base });
  });
}

function shortErr(e) {
  if (/plan|upgrade|grow|pro\b|subscription/i.test(e)) return 'nicht im Gratis-Tarif';
  if (/not found|invalid|symbol/i.test(e)) return 'Symbol nicht gefunden';
  if (/kontingent|limit|frequency|per day|per minute/i.test(e)) return 'API-Limit erreicht';
  return e.length > 40 ? e.slice(0, 40) + '…' : e;
}

function renderStatus() {
  const el = $('#status');
  const u = usage();
  const ts = list.map(it => seriesOf(it).t).filter(Boolean);
  const newest = ts.length ? Math.max(...ts) : 0;
  const parts = [];
  if (!navigator.onLine) parts.push('<span class="off">Offline</span>');
  if (statusMsg) parts.push(esc(statusMsg));
  else if (newest) parts.push('Stand ' + fmtTime(newest));
  parts.push(`TD ${u.td}/${TD_PER_DAY}`);
  if (list.some(it => it.src === 'av')) parts.push(`AV ${u.av}/${AV_PER_DAY}`);
  el.innerHTML = parts.join(' · ');
}

let noticeSticky = false;
function showNotice(html, sticky = false) {
  const n = $('#notice');
  n.innerHTML = html;
  n.hidden = false;
  noticeSticky = sticky;
}
function renderNotice() {
  const n = $('#notice');
  if (!settings.td) {
    n.hidden = false;
    n.innerHTML = `<b>Willkommen!</b> Für die Kurse brauchst du einen kostenlosen API-Schlüssel:<br>
      1. Auf <a href="https://twelvedata.com/register" target="_blank" rel="noopener">twelvedata.com/register</a> anmelden → im Dashboard unter <i>API Keys</i> den Schlüssel kopieren.<br>
      2. Für Xetra-Werte zusätzlich den eigenen Yahoo-Proxy (Cloudflare Worker) einrichten – Anleitung im README.<br>
      <button class="btn primary" id="nOpen">Schlüssel eingeben</button>`;
    $('#nOpen').onclick = openSettings;
  }
  // sonst: Hinweise aus Abrufen (Limit, Schlüssel ungültig) bleiben stehen
}

function renderAll() {
  rangeBar($('#rangeBar'), range, r => {
    range = r; LS.set('wl.range', r); renderAll();
    if (r === '1T') ensureIntraday(list);
  });
  renderNotice();
  renderGrid();
  renderStatus();
}

// Euro-Anzeige für Einträge ein-/ausschalten (Wechselkurs wird bei Bedarf nachgeladen)
function setEur(items, on) {
  for (const it of items) {
    if (it.src === 'metal') continue;
    if (on) it.eur = true; else delete it.eur;
  }
  saveList();
  rerenderViews();
  if (on) { refresh(false); intradayTick(); }
}

// nach dem Laden des Tagesverlaufs alle sichtbaren Ansichten neu zeichnen
function rerenderViews() {
  renderGrid();
  if (!$('#detail').hidden) renderDetail();
  if (!$('#compare').hidden) renderCompare();
}

// Tagesverlauf für alles nachladen, was gerade auf „1 T“ steht
function intradayTick(force = false) {
  const items = [];
  if (range === '1T') items.push(...list);
  if (!$('#detail').hidden && dRange === '1T' && dItem) items.push(dItem);
  if (!$('#compare').hidden && cRange === '1T') items.push(...cmpSel.map(id => list.find(x => idOf(x) === id)).filter(Boolean));
  if (items.length) ensureIntraday(items, force);
}

/* ---------- Overlays (mit Zurück-Taste) ---------- */

function openOverlay(id) {
  document.querySelectorAll('.overlay').forEach(o => { o.hidden = o.id !== id; });
  if (!history.state || !history.state.ov) history.pushState({ ov: id }, '');
  else history.replaceState({ ov: id }, '');
  document.body.style.overflow = 'hidden';
}
function closeOverlays() {
  const wasEditor = !$('#editor').hidden;
  document.querySelectorAll('.overlay').forEach(o => { o.hidden = true; });
  document.body.style.overflow = '';
  renderAll();
  if (wasEditor) { refresh(false); intradayTick(); }     // neu hinzugefügte Werte gleich laden
}
window.addEventListener('popstate', closeOverlays);
document.querySelectorAll('.overlay').forEach(o => {
  o.addEventListener('click', e => {
    if (e.target === o || e.target.closest('[data-close]')) history.back();
  });
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.querySelector('.overlay:not([hidden])')) history.back();
});

/* ---------- Detailansicht ---------- */

let dItem = null, dRange = range, dHover = null;

function openDetail(it) {
  dItem = it; dRange = range; dHover = null;
  openOverlay('detail');
  renderDetail();
}

function renderDetail() {
  const it = dItem; if (!it) return;
  const s = seriesOf(it);
  const m = metricsOf(it, dRange);
  const y1 = metrics(s.pts, '1J');
  $('#dName').textContent = it.name;
  const srcName = s.viaYf ? 'Yahoo Finance (Future-Kurs ÷ EUR/USD)'
    : { av: 'Alpha Vantage', yf: 'Yahoo Finance, ca. 15 Min. verzögert' }[it.src] || 'Twelve Data';
  const cur = curOf(it, s);
  $('#dSub').textContent = `${symLabel(it)} · ${cur}${s.conv ? ' (umgerechnet aus USD)' : ''} · ${srcName}`;
  // Umschalter Dollar / Euro (nur für Dollar-Werte)
  const cb = $('#dCurBar');
  if ((s.native || it.cur) === 'USD' && it.src !== 'metal') {
    cb.hidden = false;
    cb.innerHTML = `<button data-eur="0" class="${it.eur ? '' : 'on'}">In Dollar $</button>` +
      `<button data-eur="1" class="${it.eur ? 'on' : ''}">In Euro €</button>`;
    cb.onclick = e => {
      const b = e.target.closest('button[data-eur]'); if (!b) return;
      setEur([it], b.dataset.eur === '1');
    };
  } else {
    cb.hidden = true;
  }
  $('#dPrice').innerHTML = `${fmtPrice(m.last)} <span class="t-cur">${esc(curSym(cur))}</span>`;
  const dc = $('#dChg');
  dc.className = 'chg num ' + cls(m.day);
  dc.textContent = m.day == null ? '' : fmtPct(m.day) + ' heute';
  rangeBar($('#dRangeBar'), dRange, r => {
    dRange = r; dHover = null; renderDetail();
    if (r === '1T') ensureIntraday([it]);
  });
  drawDetail();
  const stat = (k, v, c = '') => `<div class="stat"><div class="k">${k}</div><div class="v num ${c}">${v}</div></div>`;
  const rl = dRange === '1T' ? 'heute' : RANGES.find(r => r.id === dRange).label;
  $('#dStats').innerHTML = [
    stat('Veränderung ' + rl, fmtPct(m.perf), 'chg ' + cls(m.perf)),
    stat('Hoch ' + rl, fmtPrice(m.hi)),
    stat('Tief ' + rl, fmtPrice(m.lo)),
    stat('Vortag', fmtPrice(m.prev)),
    stat('1-Jahres-Hoch', fmtPrice(y1.hi)),
    stat('1-Jahres-Tief', fmtPrice(y1.lo)),
    stat('Letzter Kurs vom', m.mt ? fmtTime(m.mt) + ' Uhr' : m.lastT ? fmtDayLong(m.lastT) : '–'),
    stat('Abgerufen', s.t ? fmtTime(s.t) : '–'),
    ...(s.err ? [stat('Letzter Fehler', esc(shortErr(s.err)))] : []),
  ].join('');
}

function drawDetail() {
  const it = dItem; if (!it) return;
  const m = metricsOf(it, dRange);
  const color = m.perf >= 0 ? '#22c55e' : '#f04444';
  drawChart($('#dCanvas'), [{ pts: m.s, color, name: it.name }],
    { fill: true, hoverX: dHover, cur: curOf(it, seriesOf(it)), intraday: m.intraday, base: m.base });
}
bindHover($('#dCanvas'), x => { dHover = x; drawDetail(); });

/* ---------- Vergleich ---------- */

let cRange = range, cHover = null;

function openCompare() {
  cRange = range; cHover = null;
  const ids = list.map(idOf);
  if (!cmpSel) cmpSel = ids.slice(0, 4);
  cmpSel = cmpSel.filter(id => ids.includes(id));
  openOverlay('compare');
  renderCompare();
}

function cmpSeries() {
  return cmpSel.map((id, i) => {
    const it = list.find(x => idOf(x) === id);
    const m = metricsOf(it, cRange);
    // Basis: im Tagesverlauf der Vortagesschluss, sonst der erste Kurs im Zeitraum
    const base = m.intraday && m.base ? m.base : (m.s.length ? m.s[0][1] : 1);
    return { name: it.name, color: PALETTE[i % PALETTE.length], pts: m.s.map(p => [p[0], (p[1] / base - 1) * 100]) };
  });
}

function renderCompare() {
  rangeBar($('#cRangeBar'), cRange, r => { cRange = r; cHover = null; renderCompare(); if (r === '1T') intradayTick(); });
  const ser = cmpSeries();
  $('#cLegend').innerHTML = ser.map(s => {
    const last = s.pts.length ? s.pts[s.pts.length - 1][1] : null;
    return `<span class="li"><span class="sw" style="background:${s.color}"></span>${esc(s.name)}
      <b class="num chg ${cls(last)}">${fmtPct(last, nf1)}</b></span>`;
  }).join('');
  $('#cChips').innerHTML = list.map(it => {
    const id = idOf(it);
    const i = cmpSel.indexOf(id);
    const c = i >= 0 ? PALETTE[i % PALETTE.length] : '';
    return `<button class="chip ${i >= 0 ? 'on' : ''}" data-id="${esc(id)}" style="${c ? '--c:' + c : ''}">${esc(it.name)}</button>`;
  }).join('');
  drawCompare();
}

function drawCompare() {
  drawChart($('#cCanvas'), cmpSeries(), { percent: true, hoverX: cHover, intraday: cRange === '1T' });
}
bindHover($('#cCanvas'), x => { cHover = x; drawCompare(); });
$('#cChips').addEventListener('click', e => {
  const b = e.target.closest('.chip'); if (!b) return;
  const id = b.dataset.id;
  const i = cmpSel.indexOf(id);
  if (i >= 0) cmpSel.splice(i, 1); else cmpSel.push(id);
  LS.set('wl.cmp', cmpSel);
  renderCompare();
  intradayTick();
});

/* ---------- Watchlist bearbeiten ---------- */

function openEditor() {
  openOverlay('editor');
  $('#searchInput').value = '';
  $('#searchResults').innerHTML = '';
  renderEditList();
}

function renderEditList() {
  $('#editCount').textContent = `${list.length} Werte` + (list.length > SOFT_MAX ? ` – mehr als ${SOFT_MAX} verbrauchen viel API-Kontingent` : '') +
    ' · Reihenfolge per ≡ ziehen oder mit ▲▼';
  $('#editList').innerHTML = list.map((it, i) => `
    <li data-idx="${i}">
      <span class="grip" title="Ziehen">≡</span>
      <span class="n">${esc(it.name)}<span class="s">${esc(symLabel(it))}</span></span>
      <button class="icon-btn" data-act="up" ${i === 0 ? 'disabled' : ''} aria-label="nach oben">▲</button>
      <button class="icon-btn" data-act="down" ${i === list.length - 1 ? 'disabled' : ''} aria-label="nach unten">▼</button>
      <button class="icon-btn del" data-act="del" aria-label="entfernen">✕</button>
    </li>`).join('');
}

function addItem(it) {
  if (list.some(x => idOf(x) === idOf(it))) { toast(`${it.name} ist schon in der Watchlist`); return false; }
  if (list.length >= MAX_ITEMS) { toast(`Maximal ${MAX_ITEMS} Werte`); return false; }
  list.push(it); saveList(); renderEditList();
  toast(`${it.name} hinzugefügt`);
  if (it.src === 'av' && !settings.av) toast('Für diesen Wert bitte Alpha-Vantage-Schlüssel eintragen');
  if (it.src === 'yf' && !settings.proxy) toast('Für diesen Wert bitte die Proxy-Adresse eintragen');
  return true;
}

$('#editList').addEventListener('click', e => {
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const i = +b.closest('li').dataset.idx;
  const act = b.dataset.act;
  if (act === 'up' && i > 0) [list[i - 1], list[i]] = [list[i], list[i - 1]];
  if (act === 'down' && i < list.length - 1) [list[i + 1], list[i]] = [list[i], list[i + 1]];
  if (act === 'del') {
    if (!confirm(`${list[i].name} aus der Watchlist entfernen?`)) return;
    list.splice(i, 1);
  }
  saveList(); renderEditList();
});

// Ziehen mit dem ≡-Griff (Maus und Touch)
(function dragSort() {
  const ul = $('#editList');
  let dragIdx = -1, li = null;
  ul.addEventListener('pointerdown', e => {
    const g = e.target.closest('.grip'); if (!g) return;
    li = g.closest('li'); dragIdx = +li.dataset.idx;
    li.classList.add('drag');
    g.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  ul.addEventListener('pointermove', e => {
    if (dragIdx < 0) return;
    const items = [...ul.children];
    let target = items.length - 1;
    for (let k = 0; k < items.length; k++) {
      const r = items[k].getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) { target = k; break; }
    }
    if (target > dragIdx) target--;   // wegen Entnahme
    if (target !== dragIdx && target >= 0) {
      const [x] = list.splice(dragIdx, 1);
      list.splice(target, 0, x);
      dragIdx = target;
      renderEditList();
      li = ul.children[dragIdx]; li.classList.add('drag');
    }
  });
  const end = () => {
    if (dragIdx < 0) return;
    dragIdx = -1; saveList(); renderEditList();
  };
  ul.addEventListener('pointerup', end);
  ul.addEventListener('pointercancel', end);
})();

let searchTimer = 0, searchSeq = 0;
$('#searchInput').addEventListener('input', e => {
  clearTimeout(searchTimer);
  const q = e.target.value.trim();
  if (!q) { $('#searchResults').innerHTML = ''; return; }
  searchTimer = setTimeout(() => search(q), 400);
});

async function searchTD(q) {
  if (!settings.td) return [];
  const r = await fetch(`${TD_BASE}/symbol_search?symbol=${encodeURIComponent(q)}&outputsize=30&apikey=${encodeURIComponent(settings.td)}`);
  const j = await r.json();
  const rows = [];
  for (const d of j.data || []) {
    const us = d.country === 'United States' || US_MICS.has(d.mic_code);
    const meta = `${d.symbol} · ${d.exchange} · ${d.currency || ''} · ${d.instrument_type || ''}`;
    if (us) {
      rows.push({ name: d.instrument_name, meta, rank: 0, tag: '<span class="tag free">Twelve Data</span>',
        item: { src: 'td', sym: d.symbol, name: d.instrument_name, cur: d.currency || 'USD' } });
    } else if (!settings.proxy) {
      // ohne Yahoo-Proxy: Xetra notfalls über Alpha Vantage (nur Schlusskurse)
      const avSuf = AV_SUFFIX[d.mic_code];
      rows.push(avSuf
        ? { name: d.instrument_name, meta, rank: 2, tag: '<span class="tag av">Alpha Vantage, nur Schlusskurse</span>',
          item: { src: 'av', sym: d.symbol + '.' + avSuf, name: d.instrument_name, cur: d.currency || 'EUR' } }
        : { name: d.instrument_name, meta, rank: 3, tag: '<span class="tag paid">nicht im Gratis-Tarif</span>', item: null });
    }
  }
  return rows;
}

async function searchYF(q) {
  if (!settings.proxy) return [];
  const r = await fetch(`${proxyBase()}/search?q=${encodeURIComponent(q)}`);
  const j = await r.json();
  const rows = [];
  for (const d of j.quotes || []) {
    if (!['EQUITY', 'ETF', 'INDEX', 'FUTURE'].includes(d.quoteType) || !d.symbol) continue;
    const ind = INDEX_FUT[{ '^NDX': 'NDX', '^GSPC': 'SPX' }[d.symbol]];
    if (ind) {   // Index → Indikation über den Future (läuft fast rund um die Uhr)
      if (!rows.some(r => r.item.sym === ind.sym)) rows.push({
        name: ind.name, rank: 0.6, meta: `${ind.sym} · statt ${d.symbol}, das nur zur US-Börsenzeit läuft`,
        tag: '<span class="tag av">Indikation, fast rund um die Uhr</span>',
        item: { src: 'yf', sym: ind.sym, name: ind.name, cur: 'USD' },
      });
      continue;
    }
    const us = YF_US_EXCH.has(d.exchange);
    if (us && settings.td && ['EQUITY', 'ETF'].includes(d.quoteType)) continue;   // US-Aktien kommen von Twelve Data
    const suf = yfSuffix(d.symbol);
    const info = YF_SUFFIX[suf];
    const name = d.longname || d.shortname || d.symbol;
    const fut = d.quoteType === 'FUTURE';
    rows.push({
      name, rank: suf === 'DE' ? 0.5 : d.quoteType === 'INDEX' ? 0.7 : 1,
      meta: `${d.symbol} · ${d.exchDisp || d.exchange} · ${d.typeDisp || d.quoteType}`,
      tag: fut ? '<span class="tag av">Future, fast rund um die Uhr</span>' : '<span class="tag av">Yahoo, ~15 Min.</span>',
      item: { src: 'yf', sym: d.symbol, name, cur: info ? info[1] : (us || fut || d.symbol.startsWith('^') ? 'USD' : 'EUR') },
    });
  }
  return rows;
}

async function search(q) {
  const box = $('#searchResults');
  if (!settings.td && !settings.proxy) { box.innerHTML = '<div class="hint">Für die Suche bitte zuerst den Twelve-Data-Schlüssel oder die Proxy-Adresse eintragen.</div>'; return; }
  if (!navigator.onLine) { box.innerHTML = '<div class="hint">Offline – Suche nicht möglich.</div>'; return; }
  const seq = ++searchSeq;
  box.innerHTML = '<div class="hint">Suche …</div>';
  const [a, b] = await Promise.allSettled([searchTD(q), searchYF(q)]);
  if (seq !== searchSeq) return;
  const rows = [...(a.value || []), ...(b.value || [])];
  rows.sort((x, y) => x.rank - y.rank);
  if (!rows.length) {
    box.innerHTML = `<div class="hint">${a.status === 'rejected' && b.status === 'rejected' ? 'Suche fehlgeschlagen.' : 'Nichts gefunden.'}</div>`;
    return;
  }
  box.innerHTML = rows.slice(0, 20).map((r, i) => `
    <div class="sr">
      <div class="info">
        <div class="n">${esc(r.name)}</div>
        <div class="m">${esc(r.meta)} ${r.tag}</div>
      </div>
      ${r.item ? `<button class="icon-btn" data-i="${i}" aria-label="hinzufügen">＋</button>` : ''}
    </div>`).join('');
  box.onclick = e => {
    const btn = e.target.closest('button[data-i]'); if (!btn) return;
    const row = rows[+btn.dataset.i];
    addItem({ ...row.item, name: shortName(row.item.name) });
  };
}

function shortName(n) {
  return n.replace(/,?\s+(Inc\.?|Corporation|Corp\.?|Co\.|Ltd\.?|plc|N\.V\.|SE|AG|Holdings?|Class [A-C]|Common Stock|Incorporated)\b\.?/gi, '')
    .replace(/\s{2,}/g, ' ').trim() || n;
}

// Indizes als „Indikation“ über den Future (läuft fast rund um die Uhr, wie die Bank-Indikationen)
const INDEX_FUT = {
  NDX: { sym: 'NQ=F', name: 'Nasdaq 100 (Indikation)' },
  SPX: { sym: 'ES=F', name: 'S&P 500 (Indikation)' },
};

document.querySelector('.quick-add').addEventListener('click', e => {
  const b = e.target.closest('[data-metal],[data-index]'); if (!b) return;
  if (b.dataset.index) {
    if (!settings.proxy) { toast('Dafür bitte zuerst die Proxy-Adresse eintragen'); return; }
    const x = INDEX_FUT[b.dataset.index];
    addItem({ src: 'yf', sym: x.sym, name: x.name, cur: 'USD' });
    return;
  }
  const m = b.dataset.metal;
  addItem({ src: 'metal', sym: m, name: METALS[m], cur: 'EUR' });
});

$('#mAdd').addEventListener('click', () => {
  const name = $('#mName').value.trim();
  const sym = $('#mSym').value.trim().toUpperCase();
  const src = $('#mSrc').value;
  const cur = $('#mCur').value.trim().toUpperCase() || 'USD';
  if (!name || !sym) { toast('Bitte Name und Symbol angeben'); return; }
  if (addItem({ src, sym, name, cur })) { $('#mName').value = ''; $('#mSym').value = ''; }
});

/* ---------- Einstellungen ---------- */

function openSettings() {
  openOverlay('settings');
  $('#sTd').value = settings.td;
  $('#sAv').value = settings.av;
  $('#sProxy').value = settings.proxy;
  $('#sProxyRes').textContent = '';
  $('#sInterval').value = String(settings.interval);
  $('#sAvInterval').value = String(settings.avInterval);
  $('#sExport').value = '';
  renderUsage();
}

function renderUsage() {
  const u = usage();
  const tdPer = tdNeeded().length;
  $('#sUsage').innerHTML = `Heute verbraucht: Twelve Data ${u.td}/${TD_PER_DAY} Credits, Alpha Vantage ${u.av}/${AV_PER_DAY} Abrufe.<br>
    Ein vollständiges Aktualisieren kostet ${tdPer} Twelve-Data-Credits (≈ ${Math.ceil(tdPer / TD_PER_MIN)} Min. wegen 8/Minute).`;
}

// Schlüsselfelder sind normale Textfelder (nur optisch maskiert), damit der
// Passwort-Manager des Browsers dort kein gespeichertes Passwort einfügt.
$('#sShow').addEventListener('change', e => {
  $('#sTd').classList.toggle('masked', !e.target.checked);
  $('#sAv').classList.toggle('masked', !e.target.checked);
});

$('#sSave').addEventListener('click', () => {
  const hadTd = !!settings.td;
  settings.td = $('#sTd').value.trim();
  settings.av = $('#sAv').value.trim();
  const hadProxy = !!settings.proxy;
  settings.proxy = normProxy($('#sProxy').value);
  settings.interval = +$('#sInterval').value;
  settings.avInterval = +$('#sAvInterval').value;
  saveSettings();
  $('#notice').hidden = true; noticeSticky = false;
  toast('Gespeichert');
  history.back();
  if ((settings.td && !hadTd) || (settings.proxy && !hadProxy)) setTimeout(() => refresh(false), 300);
});

function normProxy(v) {
  v = v.trim().replace(/\/+$/, '');
  if (v && !/^https?:\/\//i.test(v)) v = 'https://' + v;
  return v;
}

$('#sProxyTest').addEventListener('click', async () => {
  const base = normProxy($('#sProxy').value);
  const out = $('#sProxyRes');
  if (!base) { out.textContent = 'Bitte zuerst die Adresse eintragen.'; return; }
  out.textContent = 'Teste …';
  try {
    const r = await fetch(`${base}/chart?symbol=XDWT.DE&range=5d&interval=1d`, { cache: 'no-store' });
    const d = yfParse(await r.json());
    const last = d.bars[d.bars.length - 1];
    out.textContent = `✓ Funktioniert: Xtrackers MSCI World IT ${fmtPrice(last[1])} ${d.cur}` +
      (d.mt ? ` (Stand ${fmtTime(d.mt)} Uhr)` : '');
  } catch (e) {
    out.textContent = '✗ Fehler: ' + (e.message === 'Failed to fetch' ? 'Adresse nicht erreichbar – stimmt sie?' : e.message);
  }
});

$('#sAllEur').addEventListener('click', () => {
  setEur(list, true);
  toast('Dollar-Werte werden in Euro angezeigt');
});
$('#sAllOrig').addEventListener('click', () => {
  setEur(list, false);
  toast('Alle Werte in Originalwährung');
});

$('#sCopy').addEventListener('click', async () => {
  const txt = JSON.stringify(list);
  $('#sExport').value = txt;
  try { await navigator.clipboard.writeText(txt); toast('Watchlist in die Zwischenablage kopiert'); }
  catch { $('#sExport').select(); toast('Text markiert – bitte kopieren'); }
});

$('#sImport').addEventListener('click', () => {
  try {
    const arr = JSON.parse($('#sExport').value);
    if (!Array.isArray(arr)) throw 0;
    const clean = arr.filter(x => x && ['td', 'yf', 'av', 'metal'].includes(x.src) && x.sym && x.name)
      .slice(0, MAX_ITEMS).map(x => ({ src: x.src, sym: String(x.sym), name: String(x.name), cur: String(x.cur || 'USD'), ...(x.eur ? { eur: true } : {}) }));
    if (!clean.length) throw 0;
    if (!confirm(`Aktuelle Watchlist durch ${clean.length} importierte Werte ersetzen?`)) return;
    list = clean; saveList(); toast('Watchlist importiert');
    history.back(); setTimeout(() => refresh(false), 300);
  } catch { toast('Ungültiger Text – bitte exportierte Watchlist einfügen'); }
});

$('#sReset').addEventListener('click', () => {
  if (!confirm('Watchlist auf die Start-Watchlist (22 Werte) zurücksetzen?')) return;
  list = DEFAULT_LIST.map(x => ({ ...x })); saveList(); toast('Start-Watchlist wiederhergestellt');
  history.back(); setTimeout(() => refresh(false), 300);
});

$('#sClearCache').addEventListener('click', () => {
  if (!confirm('Alle gespeicherten Kurse löschen? Danach müssen sie neu geladen werden.')) return;
  LS.keys().filter(k => k.startsWith('wl.c.') || k.startsWith('wl.i.')).forEach(k => LS.del(k));
  for (const k of Object.keys(mem)) delete mem[k];
  for (const k of Object.keys(imem)) delete imem[k];
  toast('Kurs-Cache geleert');
  renderUsage();
});

/* ---------- Toast ---------- */

let toastTimer = 0;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

/* ---------- Start ---------- */

$('#grid').addEventListener('click', e => {
  const t = e.target.closest('.tile'); if (!t) return;
  openDetail(list[+t.dataset.idx]);
});
$('#btnRefresh').addEventListener('click', () => { intradayTick(true); refresh(true); });
$('#btnCompare').addEventListener('click', openCompare);
$('#btnEdit').addEventListener('click', openEditor);
$('#btnSettings').addEventListener('click', openSettings);

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    drawSparks();
    if (!$('#detail').hidden) drawDetail();
    if (!$('#compare').hidden) drawCompare();
  }, 120);
});
window.addEventListener('online', () => { renderStatus(); refresh(false); });
window.addEventListener('offline', renderStatus);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { intradayTick(); refresh(false); }
});
// Tagesverlauf alle 5 Minuten, Tageskurse laut Einstellung
setInterval(() => {
  if (document.visibilityState === 'visible') { intradayTick(); refresh(false); }
}, 5 * 60000);

if (history.state && history.state.ov) history.replaceState(null, '');
renderAll();
intradayTick();
refresh(false);

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('./sw.js').catch(() => { /* egal */ });
}
