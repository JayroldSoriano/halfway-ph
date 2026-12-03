// Live traffic proxy. Keeps the TomTom key on the server and lets Vercel's CDN cache answers,
// so a busy road like EDSA is fetched once every few minutes for everyone.
//   GET /api/traffic?kind=status            -> { enabled }
//   GET /api/traffic?kind=flow&lat=&lon=    -> { current, free, confidence, closed } (km/h)
//   GET /api/traffic?kind=tile&z=&x=&y=     -> 256px PNG of the traffic flow layer
const KEY = process.env.TOMTOM_API_KEY;
// Greater Manila plus a margin: the proxy refuses anything else so it can't be used as an open relay.
const BOX = { s: 13.6, n: 15.4, w: 120.3, e: 121.8 };

const inBox = (lat, lon) => lat >= BOX.s && lat <= BOX.n && lon >= BOX.w && lon <= BOX.e;
const tileLon = (x, z) => (x / 2 ** z) * 360 - 180;
const tileLat = (y, z) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI;
const cache = (res, seconds) => res.setHeader('Cache-Control', `public, max-age=60, s-maxage=${seconds}, stale-while-revalidate=120`);

export default async function handler(req, res) {
  const q = req.query || {};
  if (q.kind === 'status') {
    cache(res, 300);
    return res.status(200).json({ enabled: Boolean(KEY) });
  }
  if (!KEY) return res.status(503).json({ error: 'Live traffic is not configured.' });

  if (q.kind === 'flow') {
    const lat = Math.round(Number(q.lat) * 1e4) / 1e4;
    const lon = Math.round(Number(q.lon) * 1e4) / 1e4;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !inBox(lat, lon)) return res.status(400).json({ error: 'Point outside the service area.' });
    const url = `https://api.tomtom.com/traffic/services/4/flowSegmentData/absolute/10/json?point=${lat},${lon}&unit=KMPH&key=${KEY}`;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!r.ok) { cache(res, 60); return res.status(r.status === 400 ? 200 : 502).json(r.status === 400 ? { current: null } : { error: `TomTom ${r.status}` }); }
      const d = (await r.json()).flowSegmentData || {};
      cache(res, 180);
      return res.status(200).json({ current: d.currentSpeed ?? null, free: d.freeFlowSpeed ?? null, confidence: d.confidence ?? null, closed: Boolean(d.roadClosure) });
    } catch {
      return res.status(504).json({ error: 'TomTom timed out.' });
    }
  }

  if (q.kind === 'tile') {
    const z = Number(q.z), x = Number(q.x), y = Number(q.y);
    if (![z, x, y].every(Number.isInteger) || z < 8 || z > 18 || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) return res.status(400).end();
    const w = tileLon(x, z), e = tileLon(x + 1, z), n = tileLat(y, z), s = tileLat(y + 1, z);
    if (e < BOX.w || w > BOX.e || n < BOX.s || s > BOX.n) return res.status(204).end();
    const url = `https://api.tomtom.com/traffic/map/4/tile/flow/relative0/${z}/${x}/${y}.png?tileSize=256&key=${KEY}`;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!r.ok) { cache(res, 60); return res.status(204).end(); }
      cache(res, 120);
      res.setHeader('Content-Type', 'image/png');
      return res.status(200).send(Buffer.from(await r.arrayBuffer()));
    } catch {
      return res.status(204).end();
    }
  }
  return res.status(400).json({ error: 'Unknown kind.' });
}
