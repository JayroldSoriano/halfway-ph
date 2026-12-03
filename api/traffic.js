// Live traffic proxy. Keeps the TomTom key on the server and lets Vercel's CDN cache answers,
// so a busy road like EDSA is fetched once every few minutes for everyone.
//   GET /api/traffic?kind=status            -> { enabled }
//   GET /api/traffic?kind=flow&lat=&lon=    -> { current, free, confidence, closed } (km/h)
//   GET /api/traffic?kind=tile&z=&x=&y=     -> 256px PNG of the traffic flow layer
//   GET /api/traffic?kind=route&from=lat,lon&to=lat,lon[&depart=ISO][&avoid=1]
//        -> { sec, m, delay, pts: [[lon,lat]...], jams: [{from,to,level}], tolls: [{from,to}], source }
// MAPBOX_TOKEN (optional) is a backup for driving routes when TomTom fails or runs out of free requests.
const KEY = process.env.TOMTOM_API_KEY;
const MAPBOX = process.env.MAPBOX_TOKEN;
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
    return res.status(200).json({ enabled: Boolean(KEY), driving: Boolean(KEY || MAPBOX) });
  }
  if (q.kind === 'route') return route(q, res);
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

const pair = v => {
  const [a, b] = String(v || '').split(',').map(Number);
  const lat = Math.round(a * 1e4) / 1e4, lon = Math.round(b * 1e4) / 1e4;
  return Number.isFinite(lat) && Number.isFinite(lon) && inBox(lat, lon) ? [lat, lon] : null;
};
// TomTom traffic sections: magnitudeOfDelay 1 minor, 2 moderate, 3 major, 4 closure.
const jamLevel = m => (m >= 3 ? 'heavy' : m === 2 ? 'moderate' : null);

async function route(q, res) {
  const a = pair(q.from), b = pair(q.to);
  if (!a || !b) return res.status(400).json({ error: 'Point outside the service area.' });
  const depart = q.depart && !Number.isNaN(Date.parse(q.depart)) && Date.parse(q.depart) > Date.now() + 60000 ? new Date(q.depart).toISOString() : null;
  const avoid = q.avoid === '1';
  if (KEY) {
    const url = `https://api.tomtom.com/routing/1/calculateRoute/${a.join(',')}:${b.join(',')}/json?traffic=true&travelMode=car&routeType=fastest`
      + `&sectionType=toll&sectionType=traffic&routeRepresentation=polyline${depart ? `&departAt=${encodeURIComponent(depart)}` : ''}${avoid ? '&avoid=tollRoads' : ''}&key=${KEY}`;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        const d = (await r.json()).routes?.[0];
        if (d) {
          const pts = (d.legs?.[0]?.points || []).map(p => [Math.round(p.longitude * 1e5) / 1e5, Math.round(p.latitude * 1e5) / 1e5]);
          const secs = d.sections || [];
          cache(res, depart ? 900 : 180);
          return res.status(200).json({
            source: 'tomtom', sec: d.summary.travelTimeInSeconds, m: d.summary.lengthInMeters,
            delay: d.summary.trafficDelayInSeconds || 0, pts,
            jams: secs.filter(x => x.sectionType === 'TRAFFIC' && jamLevel(x.magnitudeOfDelay))
              .map(x => ({ from: x.startPointIndex, to: x.endPointIndex, level: jamLevel(x.magnitudeOfDelay) })),
            tolls: secs.filter(x => x.sectionType === 'TOLL' || x.sectionType === 'TOLL_ROAD').map(x => ({ from: x.startPointIndex, to: x.endPointIndex })),
          });
        }
      }
    } catch { /* fall through to the backup */ }
  }
  if (MAPBOX) {
    const url = `https://api.mapbox.com/directions/v5/mapbox/driving-traffic/${a[1]},${a[0]};${b[1]},${b[0]}?geometries=geojson&overview=full${avoid ? '&exclude=toll' : ''}&access_token=${MAPBOX}`;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
      const d = r.ok ? (await r.json()).routes?.[0] : null;
      if (d) {
        cache(res, 180);
        return res.status(200).json({ source: 'mapbox', sec: Math.round(d.duration), m: Math.round(d.distance), delay: null, pts: d.geometry.coordinates, jams: [], tolls: [] });
      }
    } catch { /* no backup answer */ }
  }
  return res.status(KEY || MAPBOX ? 502 : 503).json({ error: 'No driving route available.' });
}
