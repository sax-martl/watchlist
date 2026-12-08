/* Kurs-Proxy für die Mini-Bloomberg-Watchlist (Cloudflare Worker)
 *
 * Reicht nur zwei Arten von Anfragen an Yahoo Finance weiter und erlaubt dem Browser den Zugriff (CORS):
 *   /chart?symbol=XDWT.DE&range=1y&interval=1d   → Kursverlauf + aktueller Kurs
 *   /search?q=SAP                                → Suche nach Name/Ticker
 * Die Auswertung der Daten macht die App – bei Änderungen muss dieser Code also nicht angepasst werden.
 *
 * Optional: Zugriff auf deine eigene App beschränken. Adressen eintragen, z. B.
 *   const ALLOWED_ORIGINS = ['https://DEINNAME.github.io', 'http://localhost:8765'];
 * Leer lassen = jede Webseite darf den Proxy benutzen.
 */
const ALLOWED_ORIGINS = ['https://sax-martl.github.io', 'http://localhost:8765'];

const RANGES = new Set(['5d', '1mo', '3mo', '6mo', '1y', '2y', '5y']);
const INTERVALS = new Set(['1d', '1wk', '1h', '30m', '15m', '5m']);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin') || '';
    const allowed = ALLOWED_ORIGINS.length === 0 || ALLOWED_ORIGINS.includes(origin);
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.length === 0 ? '*' : (allowed ? origin : 'null'),
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (request.method !== 'GET') return reply({ error: 'nur GET' }, 405, cors);
    if (!allowed) return reply({ error: 'Herkunft nicht erlaubt' }, 403, cors);

    let path;
    if (url.pathname === '/chart') {
      const sym = url.searchParams.get('symbol') || '';
      const range = url.searchParams.get('range') || '1y';
      const interval = url.searchParams.get('interval') || '1d';
      if (!/^[A-Za-z0-9.\-=^]{1,24}$/.test(sym) || !RANGES.has(range) || !INTERVALS.has(interval)) {
        return reply({ error: 'ungültige Anfrage' }, 400, cors);
      }
      path = `/v8/finance/chart/${encodeURIComponent(sym)}?range=${range}&interval=${interval}`;
    } else if (url.pathname === '/search') {
      const q = (url.searchParams.get('q') || '').trim().slice(0, 40);
      if (!q) return reply({ error: 'Suchbegriff fehlt' }, 400, cors);
      path = `/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=15&newsCount=0&listsCount=0`;
    } else if (url.pathname === '/' || url.pathname === '/ping') {
      return reply({ ok: true, dienst: 'kurs-proxy' }, 200, cors);
    } else {
      return reply({ error: 'unbekannter Pfad' }, 404, cors);
    }

    let last = null;
    for (const host of ['query1', 'query2']) {
      try {
        const r = await fetch(`https://${host}.finance.yahoo.com${path}`, {
          headers: { 'User-Agent': UA, 'Accept': 'application/json' },
        });
        if (r.ok || r.status === 404) {
          return new Response(r.body, {
            status: r.status,
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors },
          });
        }
        last = r.status;
      } catch (e) {
        last = String(e);
      }
    }
    return reply({ error: 'Yahoo nicht erreichbar', detail: last }, 502, cors);
  },
};

function reply(obj, status, cors) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors },
  });
}
