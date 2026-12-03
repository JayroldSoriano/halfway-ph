// The whole meetup lives in the URL hash: no server, no account, nothing stored.
// #p=Ana~Cubao~14.61950~121.05300~0|Ben~Alabang~14.42350~121.03000~0~c.3.12.1&c=mall&pr=fair&rush=0
// A driver's 6th field is c.<plate last digit or blank>.<km per litre>.<avoid tolls 1/0>.
// Group: t=<YYYY-MM-DDTHH:mm> for later, pk=0 when parking isn't needed, fuel=<₱ per litre>.

const enc = s => encodeURIComponent(s).replace(/~/g, '%7E').replace(/\|/g, '%7C');

export function writeHash(state) {
  const p = state.people
    .filter(x => x.lat != null)
    .map(x => {
      const row = [enc(x.name), enc(x.label || ''), x.lat.toFixed(5), x.lon.toFixed(5), x.discounted ? 1 : 0];
      if (x.mode === 'car') row.push(['c', x.plate ?? '', x.kmpl || '', x.avoidTolls ? 1 : 0].join('.'));
      return row.join('~');
    })
    .join('|');
  const params = new URLSearchParams();
  if (p) params.set('p', p);
  params.set('c', state.category);
  params.set('pr', state.priority);
  if (state.rush) params.set('rush', '1');
  if (state.later) params.set('t', state.later);
  if (state.people.some(x => x.mode === 'car')) {
    if (state.needsParking === false) params.set('pk', '0');
    if (state.fuelPrice && state.fuelPrice !== 65) params.set('fuel', String(state.fuelPrice));
  }
  return '#' + params.toString();
}

export function readHash(hash) {
  if (!hash || hash.length < 2) return null;
  const params = new URLSearchParams(hash.slice(1));
  const p = params.get('p');
  const people = (p ? p.split('|') : []).map((row, i) => {
    const [name, label, lat, lon, d, m] = row.split('~');
    const car = m && m.startsWith('c.') ? m.split('.') : null;
    return {
      id: 'p' + i + Date.now(),
      name: decodeURIComponent(name || '') || `Person ${i + 1}`,
      label: decodeURIComponent(label || ''),
      lat: Number(lat), lon: Number(lon),
      discounted: d === '1',
      mode: car ? 'car' : 'transit',
      plate: car && /^\d$/.test(car[1]) ? car[1] : '',
      kmpl: car && Number(car[2]) > 0 ? Number(car[2]) : 10,
      avoidTolls: car ? car[3] === '1' : false,
    };
  }).filter(x => Number.isFinite(x.lat) && Number.isFinite(x.lon));
  return {
    people,
    category: params.get('c') || 'mall',
    priority: params.get('pr') || 'fair',
    rush: params.get('rush') === '1',
    later: /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(params.get('t') || '') ? params.get('t') : '',
    needsParking: params.get('pk') !== '0',
    fuelPrice: Number(params.get('fuel')) > 0 ? Number(params.get('fuel')) : 65,
  };
}

export function mapsUrl(person, venue, mode = 'transit', parking = null) {
  // Drivers go to the parking spot when one is mapped, else to the venue itself.
  const dest = parking && parking.kind !== 'likely'
    ? `${parking.lat.toFixed(5)},${parking.lon.toFixed(5)}`
    : encodeURIComponent([venue.name, venue.area, 'Philippines'].filter(Boolean).join(', '));
  const avoid = mode === 'driving' && person.avoidTolls ? '&avoid=tolls' : '';
  return `https://www.google.com/maps/dir/?api=1&origin=${person.lat},${person.lon}&destination=${dest}&travelmode=${mode}${avoid}`;
}

export function shareText(result, people, link) {
  const lines = [`Let's meet at ${result.venue.name}${result.venue.area ? ` (${result.venue.area})` : ''}.`];
  result.trips.forEach((t, i) => {
    lines.push(t.driver
      ? `${people[i].name}: about ${Math.round(t.time / 60)} min by car, about ₱${Math.round(t.gas)} gas${parkingNote(t)}`
      : `${people[i].name}: about ${Math.round(t.time / 60)} min, ₱${formatFare(t.fare)}${t.fareUnknown ? '+' : ''}`);
  });
  lines.push(`Directions: ${link}`);
  return lines.join('\n');
}

export function formatFare(f) {
  return Number.isInteger(f) ? String(f) : f.toFixed(2);
}

const PARK = { onsite: ', parking on site', nearby: ', parking nearby', likely: ', mall parking' };
const parkingNote = t => PARK[t.legs[0]?.parking] || '';
