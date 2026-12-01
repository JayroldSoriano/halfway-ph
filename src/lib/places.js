// Address search: local landmarks first (instant, offline), then Photon (OSM) for everything else.
const PHOTON = 'https://photon.komoot.io';
// Greater Manila: minLon, minLat, maxLon, maxLat
const BBOX = '120.88,14.33,121.22,14.80';

export async function searchPlaces(q, signal) {
  const url = `${PHOTON}/api/?q=${encodeURIComponent(q)}&limit=7&lat=14.58&lon=121.02&bbox=${BBOX}`;
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error('search failed');
  const data = await r.json();
  return data.features.map(f => {
    const p = f.properties;
    const [lon, lat] = f.geometry.coordinates;
    const label = p.name || [p.housenumber, p.street].filter(Boolean).join(' ') || p.city || 'Unnamed place';
    const detail = [p.street && p.name ? p.street : null, p.district, p.city || p.county].filter(Boolean).join(', ');
    return { label, detail, lat, lon, key: `${p.osm_type}${p.osm_id}` };
  });
}

export async function reverseLabel(lat, lon) {
  try {
    const r = await fetch(`${PHOTON}/reverse?lat=${lat}&lon=${lon}&limit=1`);
    const data = await r.json();
    const p = data.features?.[0]?.properties;
    if (!p) return null;
    return p.name || [p.street, p.district || p.city].filter(Boolean).join(', ') || null;
  } catch {
    return null;
  }
}

export function matchLocal(q, venues) {
  const s = q.trim().toLowerCase();
  if (s.length < 2) return [];
  return venues
    .filter(v => v.name.toLowerCase().includes(s) || (v.area || '').toLowerCase().includes(s))
    .slice(0, 4)
    .map(v => ({ label: v.name, detail: v.area, lat: v.lat, lon: v.lon, key: v.id }));
}
