// The whole meetup lives in the URL hash: no server, no account, nothing stored.
// #p=Ana~Cubao~14.61950~121.05300~0|Ben~Alabang~14.42350~121.03000~1&c=mall&pr=fair&rush=0

const enc = s => encodeURIComponent(s).replace(/~/g, '%7E').replace(/\|/g, '%7C');

export function writeHash(state) {
  const p = state.people
    .filter(x => x.lat != null)
    .map(x => [enc(x.name), enc(x.label || ''), x.lat.toFixed(5), x.lon.toFixed(5), x.discounted ? 1 : 0].join('~'))
    .join('|');
  const params = new URLSearchParams();
  if (p) params.set('p', p);
  params.set('c', state.category);
  params.set('pr', state.priority);
  if (state.rush) params.set('rush', '1');
  return '#' + params.toString();
}

export function readHash(hash) {
  if (!hash || hash.length < 2) return null;
  const params = new URLSearchParams(hash.slice(1));
  const p = params.get('p');
  const people = (p ? p.split('|') : []).map((row, i) => {
    const [name, label, lat, lon, d] = row.split('~');
    return {
      id: 'p' + i + Date.now(),
      name: decodeURIComponent(name || '') || `Person ${i + 1}`,
      label: decodeURIComponent(label || ''),
      lat: Number(lat), lon: Number(lon),
      discounted: d === '1',
    };
  }).filter(x => Number.isFinite(x.lat) && Number.isFinite(x.lon));
  return {
    people,
    category: params.get('c') || 'mall',
    priority: params.get('pr') || 'fair',
    rush: params.get('rush') === '1',
  };
}

export function mapsUrl(person, venue, mode = 'transit') {
  const dest = encodeURIComponent([venue.name, venue.area, 'Philippines'].filter(Boolean).join(', '));
  return `https://www.google.com/maps/dir/?api=1&origin=${person.lat},${person.lon}&destination=${dest}&travelmode=${mode}`;
}

export function shareText(result, people, link) {
  const lines = [`Let's meet at ${result.venue.name}${result.venue.area ? ` (${result.venue.area})` : ''}.`];
  result.trips.forEach((t, i) => {
    lines.push(`${people[i].name}: about ${Math.round(t.time / 60)} min, ₱${formatFare(t.fare)}${t.fareUnknown ? '+' : ''}`);
  });
  lines.push(`Directions: ${link}`);
  return lines.join('\n');
}

export function formatFare(f) {
  return Number.isInteger(f) ? String(f) : f.toFixed(2);
}
