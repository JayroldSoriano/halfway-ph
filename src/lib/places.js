// Address search: local landmarks first (instant, offline), then Photon (OSM) for everything else.
const PHOTON = 'https://photon.komoot.io';
// Search area: Greater Manila and the provinces around it (minLon, minLat, maxLon, maxLat).
// Wider than the routing area on purpose, so people can still find their place and see a clear message.
const BBOX = '120.45,13.85,121.65,15.25';

export async function searchPlaces(q, signal) {
  const url = `${PHOTON}/api/?q=${encodeURIComponent(q)}&limit=12&lat=14.55&lon=121.0&bbox=${BBOX}`;
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error('search failed');
  const data = await r.json();
  // The same mall often comes back as the building, its bus stop and its footpaths. Keep the best one per name.
  const rank = f => (f.properties.osm_key === 'highway' ? 2 : f.properties.osm_key === 'place' ? 1 : 0);
  const seen = new Set();
  const features = data.features
    .filter(f => !f.properties.countrycode || f.properties.countrycode === 'PH')
    .sort((a, b) => rank(a) - rank(b))
    .filter(f => {
      const key = (f.properties.name || '') + '|' + (f.properties.city || f.properties.county || '');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 7);
  return features.map(f => {
    const p = f.properties;
    const [lon, lat] = f.geometry.coordinates;
    const label = p.name || [p.housenumber, p.street].filter(Boolean).join(' ') || p.city || 'Unnamed place';
    const detail = [p.street && p.name ? p.street : null, p.district, p.city || p.county, p.state].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(', ');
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

// Accent- and case-insensitive: "dasmarinas" matches "Dasmariñas".
const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function matchLocal(q, venues) {
  const s = q.trim().toLowerCase();
  if (s.length < 2) return [];
  return venues
    .filter(v => norm(v.name).includes(norm(s)) || norm(v.area || '').includes(norm(s)))
    .slice(0, 4)
    .map(v => ({ label: v.name, detail: v.area, lat: v.lat, lon: v.lon, key: v.id }));
}
