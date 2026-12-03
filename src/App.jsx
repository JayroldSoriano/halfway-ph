import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import MapView from './MapView.jsx';
import { searchPlaces, reverseLabel, matchLocal } from './lib/places.js';
import { readHash, writeHash, mapsUrl, shareText, formatFare } from './lib/share.js';
import { FARES_AS_OF } from './engine/fares.js';
import { track } from './posthog.js';
import { posthogLogger } from './posthog-logger.js';
import { trafficAvailable, liveResult } from './lib/traffic.js';
import { liveDriving, betterSpot, codingClash, departAt, manila } from './lib/drive.js';

const COLORS = ['#C8352B', '#1F5FBF', '#1E7B4F', '#C46A12', '#9C2F7A', '#0E7C86'];
const MAX_PEOPLE = 6;
const MODE_NAME = {
  jeep: 'Jeepney', mjeep: 'Modern jeep', bus: 'Bus', bgc: 'BGC Bus', free: 'Free bus', uv: 'UV Express',
  p2p: 'P2P', carousel: 'EDSA Carousel', lrt1: 'LRT-1', lrt2: 'LRT-2', mrt3: 'MRT-3',
};
const fareText = f => (f == null ? 'fare varies' : f === 0 ? 'free' : `₱${formatFare(f)}`);
const CATEGORIES = [
  ['mall', 'Mall'],
  ['station', 'Train station'],
  ['landmark', 'Park or landmark'],
  ['any', 'Anywhere'],
];
const PRIORITIES = [
  ['fair', 'Fairest', 'Nobody travels much longer than the others'],
  ['fast', 'Fastest', 'Least total travel time for the group'],
  ['cheap', 'Cheapest', 'Lowest total fare for the group'],
];

let seq = 0;
const newPerson = name => ({ id: 'p' + seq++, name, label: '', lat: null, lon: null, discounted: false, mode: 'transit', plate: '', kmpl: 10, avoidTolls: false });

// Hail points are named "Along <road>"; unnamed stops "near <stop>". Phrase them naturally.
const atStop = n => (/^along /i.test(n) ? `along ${n.slice(6)}` : /^near /i.test(n) || n === 'an unmarked stop' ? n : `at ${n}`);
const toStop = n => (/^along /i.test(n) ? `the stop along ${n.slice(6)}` : /^near /i.test(n) ? `the stop ${n}` : n);

const mins = s => Math.max(1, Math.round(s / 60));
// "For later" is a datetime-local value read as Manila time.
const pad = n => String(n).padStart(2, '0');
function defaultLater(aheadMin = 60) {
  const d = new Date(Date.now() + aheadMin * 60000 + 8 * 3600000); // shift to Manila, then read as UTC
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(Math.floor(d.getUTCMinutes() / 15) * 15)}`;
}
const formatLater = v => departAt(v).toLocaleString('en-PH', { timeZone: 'Asia/Manila', weekday: 'short', hour: 'numeric', minute: '2-digit' });
const PARK_TO = { onsite: v => `${v.name} parking`, nearby: () => 'a parking lot nearby', likely: v => `${v.name}` };
const PARK_STEP = {
  onsite: 'Park on site.',
  nearby: 'Park at the lot nearby.',
  likely: 'Park in the mall. Its parking isn\'t mapped yet, so check on arrival.',
};
const metres = m => (m < 1000 ? `${Math.max(10, Math.round(m / 10) * 10)} m` : `${(m / 1000).toFixed(1)} km`);

export default function App() {
  const initial = useMemo(() => readHash(window.location.hash), []);
  const [people, setPeople] = useState(() =>
    initial?.people.length ? initial.people : [newPerson('You'), newPerson('Friend')]);
  const [category, setCategory] = useState(initial?.category || 'mall');
  const [priority, setPriority] = useState(initial?.priority || 'fair');
  const [rush, setRush] = useState(initial?.rush || false);
  const [later, setLater] = useState(initial?.later || '');
  const [needsParking, setNeedsParking] = useState(initial?.needsParking ?? true);
  const [fuelPrice, setFuelPrice] = useState(initial?.fuelPrice || 65);
  const [better, setBetter] = useState(-1);
  const [rerun, setRerun] = useState(null);
  const [mapOk, setMapOk] = useState(true);
  const [status, setStatus] = useState('loading');
  const [venues, setVenues] = useState([]);
  const [meta, setMeta] = useState(null);
  const [busy, setBusy] = useState(false);
  const [solved, setSolved] = useState(null); // { res, people }
  const [selected, setSelected] = useState(0);
  const [picking, setPicking] = useState(null);
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState(true);
  const [traffic, setTraffic] = useState(false);
  useEffect(() => { trafficAvailable().then(setTraffic); }, []);
  const worker = useRef(null);
  const reqId = useRef(0);
  const autoRan = useRef(false);
  const captureSearch = useRef(null);

  useEffect(() => {
    const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.current = w;
    w.onmessage = e => {
      const msg = e.data;
      if (msg.type === 'ready') {
        setVenues(msg.venues);
        setMeta(msg.meta);
        setStatus('ready');
        posthogLogger.info('transit routing data ready', {
          venue_count: msg.venues.length,
          route_count: msg.meta.routes,
        });
      }
      else if (msg.type === 'error') { setStatus(s => (s === 'loading' ? 'error' : s)); setBusy(false); setNotice(msg.message); captureSearch.current = null; }
      else if (msg.type === 'result' && msg.id === reqId.current) {
        setSolved(prev => ({ res: msg.res, people: prev?.pending || [], opts: prev?.pendingOpts }));
        setBetter(-1);
        setSelected(0);
        setBusy(false);
        const search = captureSearch.current;
        if (search) {
          track('meetup_search_completed', {
            source: search.source,
            category: search.category,
            priority: search.priority,
            rush_hour: search.rush,
            group_size: search.groupSize,
            result_count: msg.res.results.length,
            top_venue: msg.res.results[0]?.venue.name,
            ...(msg.res.results.length ? {} : {
              no_result_reason: msg.res.stuck?.length ? msg.res.stuck.map(x => x.why).join(',') : 'no_common_spot',
              people_out_of_reach: msg.res.stuck?.length || 0,
            }),
            drivers: search.drivers,
            for_later: search.later,
            considered_venues_count: msg.res.considered,
            calculation_duration_ms: Math.round(msg.ms),
          });
        }
        posthogLogger.info('meetup search completed', {
          result_count: msg.res.results.length,
          considered_venues_count: msg.res.considered,
          calculation_duration_ms: Math.round(msg.ms),
        });
        captureSearch.current = null;
        if (msg.res.results.length) setEditing(false);
      }
    };
    return () => w.terminate();
  }, []);

  const located = people.filter(p => p.lat != null);
  const canSolve = status === 'ready' && located.length >= 2 && !busy;

  const run = useCallback((source = null) => {
    const group = people.filter(p => p.lat != null);
    if (group.length < 2 || !worker.current) return;
    const drivers = group.filter(p => p.mode === 'car').length;
    captureSearch.current = source ? { source, category, priority, rush, groupSize: group.length, drivers, later: !!later } : null;
    setBusy(true);
    setNotice('');
    const fuel = Number(fuelPrice) >= 20 ? Number(fuelPrice) : 65;
    const opts = { category, priority, rush, later, needsParking, fuelPrice: fuel, when: manila(departAt(later)) };
    setSolved(prev => ({ ...(prev || {}), pending: group, pendingOpts: opts }));
    const id = ++reqId.current;
    worker.current.postMessage({
      id,
      people: group.map(p => ({ name: p.name, lat: p.lat, lon: p.lon, discounted: p.discounted, mode: p.mode, kmpl: Number(p.kmpl) || 10, avoidTolls: p.avoidTolls })),
      opts,
    });
    history.replaceState(null, '', writeHash({ people: group, category, priority, rush, later, needsParking, fuelPrice: fuel }));
  }, [people, category, priority, rush, later, needsParking, fuelPrice]);

  // Picking a later time in weekday rush hours turns on "Rush hour".
  useEffect(() => {
    if (!later) return;
    const { day, hour } = manila(departAt(later));
    if (day >= 1 && day <= 5 && ((hour >= 7 && hour < 10) || (hour >= 17 && hour < 20))) setRush(true);
  }, [later]);

  // Re-run once state has settled after "Switch to commute".
  useEffect(() => {
    if (rerun) { setRerun(null); run(rerun); }
  }, [rerun, run]);

  // A shared link opens straight to results.
  useEffect(() => {
    if (status === 'ready' && !autoRan.current && initial?.people.length >= 2) {
      autoRan.current = true;
      track('shared_link_opened', { group_size: initial.people.length, category: initial.category });
      run('shared_link');
    }
  }, [status, initial, run]);

  const update = (id, patch) => setPeople(ps => ps.map(p => (p.id === id ? { ...p, ...patch } : p)));

  const onMapPick = useCallback(async (lat, lon) => {
    if (!picking) return;
    const id = picking;
    setPicking(null);
    update(id, { lat, lon, label: 'Pinned on map' });
    const label = await reverseLabel(lat, lon);
    if (label) update(id, { label });
  }, [picking]);

  const results = solved?.res?.results || [];
  const groupPeople = solved?.people || [];
  const current = results[selected] || null;
  const colorsForGroup = useMemo(
    () => groupPeople.map(gp => COLORS[people.findIndex(p => p.id === gp.id)] || COLORS[0]),
    [groupPeople, people]);
  const alternatives = useMemo(() => results.filter((_, i) => i !== selected), [results, selected]);

  // Live driving routes for drivers in every result, then check whether the ranking should change.
  const driveRun = useRef(0);
  useEffect(() => {
    const res = solved?.res;
    if (!traffic || !res || res.drivingLive || !res.results.some(r => r.trips.some(t => t.driver))) return;
    const id = ++driveRun.current;
    liveDriving(res.results, solved.people, { later: solved.opts?.later, fuelPrice: solved.opts?.fuelPrice || 65 }).then(updated => {
      if (id !== driveRun.current || !updated) return;
      setSolved(prev => (prev?.res === res ? { ...prev, res: { ...res, results: updated, drivingLive: true } } : prev));
      const b = betterSpot(updated, solved.opts?.priority || 'fair');
      setBetter(b);
      if (b > 0) track('fairer_spot_shown', { rank: b + 1 });
    });
  }, [solved, traffic]);
  const takeBetter = useCallback(() => {
    if (better < 1) return;
    setSolved(prev => {
      const list = [...prev.res.results];
      const [b] = list.splice(better, 1);
      return { ...prev, res: { ...prev.res, results: [b, ...list] } };
    });
    track('fairer_spot_selected', { rank: better + 1 });
    setBetter(-1);
    setSelected(0);
  }, [better]);

  // Number coding: drivers whose plate is coded during their drive to the shown spot.
  const coding = useMemo(() => {
    if (!current) return [];
    const depart = departAt(solved?.opts?.later);
    return current.trips.flatMap((t, i) => {
      const c = t.driver ? codingClash(groupPeople[i]?.plate, depart, t.legs[0].sec, current.venue) : null;
      return c ? [{ i, ...c }] : [];
    });
  }, [current, groupPeople, solved]);
  const codingSeen = useRef('');
  useEffect(() => {
    const key = coding.map(c => c.i).join(',') + '|' + (current?.venue.id || '');
    if (coding.length && key !== codingSeen.current) { codingSeen.current = key; track('coding_warning_shown', { drivers: coding.length }); }
  }, [coding, current]);
  const focusPerson = useCallback(personId => {
    setEditing(true);
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-person="${personId}"] .place input`);
      if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.focus({ preventScroll: true }); }
    });
  }, []);
  const switchToCommute = useCallback(personId => {
    setPeople(ps => ps.map(p => (p.id === personId ? { ...p, mode: 'transit' } : p)));
    track('mode_switched', { mode: 'transit', via: 'coding_warning' });
    setRerun('coding_switch');
  }, []);

  // live traffic for the shown result
  const [live, setLive] = useState(null);
  const [checking, setChecking] = useState(false);
  const liveRun = useRef(0);
  const checkLive = useCallback(fresh => {
    if (!traffic || !current) { setLive(null); return; }
    const run = ++liveRun.current;
    setChecking(true);
    liveResult(current, { fresh, predicted: !!solved?.opts?.later }).then(l => {
      if (run !== liveRun.current) return;
      setLive(l.checked ? { ...l, result: current } : null);
      setChecking(false);
      if (l.checked) track('live_eta_shown', { max_delay_min: Math.round(Math.max(...l.trips.map(t => t.extra)) / 60), legs_checked: l.checked, rank: selected + 1, refresh: fresh, demo: l.demo });
    }).catch(() => { if (run === liveRun.current) { setLive(null); setChecking(false); } });
  }, [current, traffic, selected, solved?.opts?.later]);
  useEffect(() => { setLive(null); checkLive(false); }, [checkLive]);
  // The reset above lands a render late, so never pair a new result with the previous one's traffic.
  const liveNow = live?.result === current ? live : null;
  const onSelectAlt = useCallback(i => {
    const others = results.map((_, k) => k).filter(k => k !== selected);
    setSelected(others[i]);
    track('alternative_selected', { rank: others[i] + 1, venue: results[others[i]]?.venue.name, via: 'list' });
  }, [results, selected]);
  const mapPeople = solved && results.length ? groupPeople : people;
  const mapColors = solved && results.length ? colorsForGroup : people.map((_, i) => COLORS[i]);

  const share = async () => {
    if (!current) return;
    const link = window.location.origin + window.location.pathname +
      writeHash({ people: groupPeople, category, priority, rush, later, needsParking, fuelPrice: solved?.opts?.fuelPrice });
    const text = shareText(current, groupPeople, link);
    try {
      const shareMethod = navigator.share ? 'native' : 'clipboard';
      track('share_tapped', { share_method: shareMethod, rank: selected + 1, venue: current.venue.name }, { leaving: true });
      if (navigator.share) await navigator.share({ title: 'Meetup spot', text });
      else { await navigator.clipboard.writeText(text); setNotice('Copied the plan and link. Paste it in your group chat.'); }
      track('meetup_shared', { share_method: shareMethod, rank: selected + 1, venue: current.venue.name });
      posthogLogger.info('meetup plan shared', { share_method: shareMethod });
    } catch { /* share sheet dismissed */ }
  };

  const trackExternalResource = destination => {
    track('external_resource_opened', { destination }, { leaving: true });
  };

  return (
    <div className={'app' + (current ? ' has-results' : '')}>
      <aside className="panel">
        <header className="masthead">
          <h1 className="wordmark">Halfway</h1>
          <p className="lede">Find a fair place to meet around Metro Manila, Cavite, Laguna, Rizal and Bulacan, based on each person's commute time and fare.</p>
        </header>

        {!editing && current ? (
          <section className="summary" aria-label="Meetup settings">
            <ul className="summary-people">
              {groupPeople.map((p, i) => (
                <li key={p.id} style={{ '--c': colorsForGroup[i] }}>
                  <span className="swatch" aria-hidden="true" />
                  <span className="sp-name">{p.name}</span>
                  <span className="sp-from">{p.label || 'Pinned location'}{p.mode === 'car' ? ' (driving)' : ''}</span>
                </li>
              ))}
            </ul>
            <p className="summary-opts">
              {CATEGORIES.find(c => c[0] === category)[1]}, {PRIORITIES.find(x => x[0] === priority)[1].toLowerCase()}{rush ? ', rush hour' : ''}
              {later ? `, leaving ${formatLater(later)}` : ''}{groupPeople.some(p => p.mode === 'car') && needsParking ? ', with parking' : ''}
            </p>
            <button type="button" className="secondary" onClick={() => setEditing(true)}>Change people or options</button>
          </section>
        ) : (
          <>
          <section className="block" aria-labelledby="who">
            <h2 id="who" className="block-title">Who's coming</h2>
            <ol className="people">
              {people.map((p, i) => (
                <PersonRow
                  key={p.id}
                  person={p}
                  color={COLORS[i]}
                  venues={venues}
                  canRemove={people.length > 2}
                  picking={picking === p.id}
                  canPick={mapOk}
                  onChange={patch => update(p.id, patch)}
                  onRemove={() => setPeople(ps => ps.filter(x => x.id !== p.id))}
                  onPickToggle={() => {
                  setPicking(cur => (cur === p.id ? null : p.id));
                  if (window.innerWidth < 860) window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                />
              ))}
            </ol>
            {people.length < MAX_PEOPLE && (
              <button type="button" className="link-btn" onClick={() => setPeople(ps => [...ps, newPerson(`Person ${ps.length + 1}`)])}>
                Add another person
              </button>
            )}
          </section>

          <section className="block" aria-labelledby="where">
            <h2 id="where" className="block-title">Meet at</h2>
            <div className="chips" role="radiogroup" aria-label="Kind of place">
              {CATEGORIES.map(([v, label]) => (
                <button key={v} type="button" role="radio" aria-checked={category === v}
                  className={'chip' + (category === v ? ' on' : '')} onClick={() => setCategory(v)}>{label}</button>
              ))}
            </div>
            <div className="segmented" role="radiogroup" aria-label="Priority">
              {PRIORITIES.map(([v, label, hint]) => (
                <button key={v} type="button" role="radio" aria-checked={priority === v} title={hint}
                  className={priority === v ? 'on' : ''} onClick={() => setPriority(v)}>{label}</button>
              ))}
            </div>
            <p className="hint">{PRIORITIES.find(p => p[0] === priority)[2]}.</p>
            <label className="check">
              <input type="checkbox" checked={rush} onChange={e => setRush(e.target.checked)} />
              Rush hour (slower jeepneys and buses)
            </label>
          </section>

          <section className="block" aria-labelledby="when">
            <h2 id="when" className="block-title">When</h2>
            <div className="segmented" role="radiogroup" aria-label="When">
              <button type="button" role="radio" aria-checked={!later} className={!later ? 'on' : ''} onClick={() => setLater('')}>Leave now</button>
              <button type="button" role="radio" aria-checked={!!later} className={later ? 'on' : ''} onClick={() => setLater(l => l || defaultLater())}>For later</button>
            </div>
            {later && (
              <label className="field">
                <span>Leaving at</span>
                <input type="datetime-local" value={later} min={defaultLater(0)} onChange={e => setLater(e.target.value)} />
              </label>
            )}
            {people.some(p => p.mode === 'car') && (
              <>
                <label className="check">
                  <input type="checkbox" checked={needsParking} onChange={e => { setNeedsParking(e.target.checked); track('parking_filter_toggled', { on: e.target.checked }); }} />
                  Needs parking (only spots with parking for drivers)
                </label>
                <label className="field inline">
                  <span>Gas price</span>
                  <span className="unit-input">₱<input type="number" inputMode="decimal" min="30" max="150" step="0.5" value={fuelPrice}
                    onChange={e => setFuelPrice(e.target.value)} aria-label="Gas price in pesos per litre" />per litre</span>
                </label>
              </>
            )}
          </section>

          <div className="action">
            <button type="button" className="primary" disabled={!canSolve} onClick={() => run('button')}>
              {busy ? 'Finding a spot…' : 'Find a meetup spot'}
            </button>
            {status === 'loading' && <p className="hint">Loading commute routes…</p>}
            {status === 'error' && <p className="error">Couldn't load commute routes. Refresh the page to try again.</p>}
            {status === 'ready' && located.length < 2 && <p className="hint">Add starting points for at least two people.</p>}
          </div>
          </>
        )}

        {notice && <p className="notice" role="status">{notice}</p>}

        {solved?.res && !busy && results.length === 0 && (
          <NoResult res={solved.res} people={solved.people} category={category}
            onEditPerson={i => focusPerson(solved.people[i].id)}
            onDrive={i => {
              const id = solved.people[i].id;
              setPeople(ps => ps.map(p => (p.id === id ? { ...p, mode: 'car' } : p)));
              track('mode_switched', { mode: 'car', via: 'no_result' });
              setRerun('no_result_drive');
            }} />
        )}

        {current && (
          <Results
            result={current}
            results={results}
            selected={selected}
            onSelect={i => { if (i !== selected) track('alternative_selected', { rank: i + 1, venue: results[i]?.venue.name, via: 'tabs' }); setSelected(i); }}
            people={groupPeople}
            colors={colorsForGroup}
            traffic={traffic}
            live={liveNow}
            checking={checking}
            onRefresh={() => checkLive(true)}
            later={solved?.opts?.later}
            coding={coding}
            onSwitchToCommute={i => switchToCommute(groupPeople[i].id)}
            better={better > 0 ? results[better] : null}
            onTakeBetter={takeBetter}
            onShare={share}
            onDirectionsOpen={mode => {
              track('directions_opened', { direction_mode: mode, rank: selected + 1, venue: current?.venue.name }, { leaving: true });
            }}
          />
        )}

        <footer className="colophon">
          <details>
            <summary>How this works</summary>
            <p>Halfway checks every landmark near your group and scores each one by how long and how much each person's commute would be. "Fairest" favours the spot where the longest trip is shortest and trips are closest in length.</p>
            <p>Routes and malls come from OpenStreetMap, where volunteers map the jeepney, bus, EDSA Carousel, LRT and MRT lines of Metro Manila and nearby provinces{meta?.osmBase ? `. This copy was updated ${new Date(meta.osmBase).toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' })}` : ''}{meta?.routes ? ` and has ${meta.routes} routes` : ''}. Jeepneys and buses stop where you flag them, so times are estimates. Fares as of {new Date(FARES_AS_OF).toLocaleDateString('en-PH', { month: 'long', day: 'numeric', year: 'numeric' })}, including the 50% MRT-3 and LRT-2 discount. Tricycle, UV Express and P2P fares vary and aren't counted.</p>
            <p>For drivers, Halfway uses TomTom's live or predicted traffic when it can, and otherwise an estimate for that time of day. Gas cost comes from the car's km per litre and the gas price you set. Toll fees and parking rates aren't included. Parking lots come from OpenStreetMap. The number-coding check follows the MMDA scheme (weekdays 7 to 10 AM and 5 to 8 PM, 7 AM to 7 PM in Makati) and doesn't know about holidays.</p>
            <p>Missing or wrong route? Fix it on <a href="https://www.openstreetmap.org/" target="_blank" rel="noreferrer" onClick={() => trackExternalResource('openstreetmap')}>OpenStreetMap</a> and Halfway picks it up within a week. Feedback or questions: <a href="mailto:jayroldchristiansoriano@gmail.com" onClick={() => trackExternalResource('email')}>jayroldchristiansoriano@gmail.com</a>.</p>
            <p>Your locations stay in your browser and in the link you share. Halfway counts anonymous usage (searches, shares, which result you pick) to improve the app, never names, addresses or places you type. The only place it records is the public venue Halfway picked. Map and route data © OpenStreetMap contributors (ODbL), tiles by OpenFreeMap, place search by Photon.</p>
          </details>
        </footer>
      </aside>

      <main className={mapOk ? 'stage' : 'stage stage-nomap'}>
        <MapView
          people={mapPeople}
          colors={mapColors}
          result={current}
          alternatives={alternatives}
          onSelectAlt={onSelectAlt}
          picking={!!picking}
          onPick={onMapPick}
          traffic={traffic}
          live={liveNow}
          onUnavailable={reason => { setMapOk(false); track('map_unavailable', { reason }); }}
        />
        {picking && (
          <div className="pick-banner" role="status">
            Tap the map to set {people.find(p => p.id === picking)?.name}'s starting point.
            <button type="button" onClick={() => setPicking(null)}>Cancel</button>
          </div>
        )}
      </main>
    </div>
  );
}

function PersonRow({ person, color, venues, canRemove, picking, canPick = true, onChange, onRemove, onPickToggle }) {
  const [locating, setLocating] = useState(false);
  const [err, setErr] = useState('');

  const useMyLocation = () => {
    if (!navigator.geolocation) { setErr('Location isn\'t available in this browser.'); return; }
    setLocating(true); setErr('');
    navigator.geolocation.getCurrentPosition(async pos => {
      const { latitude: lat, longitude: lon } = pos.coords;
      onChange({ lat, lon, label: 'Current location' });
      setLocating(false);
      const label = await reverseLabel(lat, lon);
      if (label) onChange({ label: label + ' (current location)' });
    }, () => { setLocating(false); setErr('Location permission was denied. Search for a place instead.'); },
    { enableHighAccuracy: true, timeout: 10000 });
  };

  return (
    <li className="person" data-person={person.id} style={{ '--c': color }}>
      <div className="person-head">
        <span className="swatch" aria-hidden="true" />
        <input className="name" value={person.name} aria-label="Name" maxLength={24}
          onChange={e => onChange({ name: e.target.value })} />
        {canRemove && <button type="button" className="icon-btn" aria-label={`Remove ${person.name}`} onClick={onRemove}>×</button>}
      </div>
      <PlaceField person={person} venues={venues} onChoose={pl => onChange({ lat: pl.lat, lon: pl.lon, label: pl.label })} />
      <div className="mode-toggle" role="radiogroup" aria-label={`How ${person.name} gets there`}>
        {[['transit', 'Commute'], ['car', 'Drive']].map(([m, label]) => (
          <button key={m} type="button" role="radio" aria-checked={person.mode === m} className={person.mode === m ? 'on' : ''}
            onClick={() => { if (person.mode !== m) { onChange({ mode: m }); track('mode_switched', { mode: m, via: 'toggle' }); } }}>{label}</button>
        ))}
      </div>
      {person.mode === 'car' && (
        <div className="car-opts">
          <label className="field inline">
            <span>Plate ends in</span>
            <select value={person.plate} onChange={e => onChange({ plate: e.target.value })} aria-label="Last digit of plate, for number coding">
              <option value="">Not set</option>
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map(d => <option key={d} value={String(d)}>{d}</option>)}
            </select>
          </label>
          <label className="field inline">
            <span>Mileage</span>
            <span className="unit-input"><input type="number" inputMode="decimal" min="3" max="40" step="0.5" value={person.kmpl}
              onChange={e => onChange({ kmpl: e.target.value })} aria-label="Fuel economy in km per litre" />km/L</span>
          </label>
          <label className="check small">
            <input type="checkbox" checked={person.avoidTolls} onChange={e => onChange({ avoidTolls: e.target.checked })} />
            Avoid tolls
          </label>
        </div>
      )}
      <div className="person-tools">
        <button type="button" className="link-btn" onClick={useMyLocation} disabled={locating}>
          {locating ? 'Locating…' : 'Use my location'}
        </button>
        {canPick && (
          <button type="button" className={'link-btn' + (picking ? ' active' : '')} onClick={onPickToggle}>
            {picking ? 'Tap the map…' : 'Pick on map'}
          </button>
        )}
        {person.mode !== 'car' && (
          <label className="check small">
            <input type="checkbox" checked={person.discounted} onChange={e => onChange({ discounted: e.target.checked })} />
            Student, senior or PWD
          </label>
        )}
      </div>
      {err && <p className="error small">{err}</p>}
    </li>
  );
}

function PlaceField({ person, venues, onChoose }) {
  const [q, setQ] = useState(person.label || '');
  const [items, setItems] = useState([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [state, setState] = useState('idle');
  const ctrl = useRef(null);
  const listId = 'list-' + person.id;

  useEffect(() => { setQ(person.label || ''); }, [person.label]);

  useEffect(() => {
    if (!open) return;
    const s = q.trim();
    const local = matchLocal(s, venues);
    setItems(local);
    if (s.length < 3) { setState('idle'); return; }
    setState('searching');
    const t = setTimeout(async () => {
      ctrl.current?.abort();
      ctrl.current = new AbortController();
      try {
        const remote = await searchPlaces(s, ctrl.current.signal);
        const seen = new Set(local.map(x => x.label.toLowerCase()));
        const merged = [...local, ...remote.filter(x => !seen.has(x.label.toLowerCase()))].slice(0, 8);
        setItems(merged);
        setState('done');
        // Query text is never sent; it can be someone's home address.
        if (!merged.length) track('place_search_failed', { reason: 'no_results', query_length: s.length });
      } catch (e) {
        if (e.name !== 'AbortError') { setState('failed'); track('place_search_failed', { reason: 'error' }); }
      }
    }, 280);
    return () => clearTimeout(t);
  }, [q, open, venues]);

  const choose = it => {
    onChoose(it);
    setQ(it.label);
    setOpen(false);
    setActive(-1);
  };

  return (
    <div className="place">
      <input
        type="text" value={q} placeholder="Starting point: area, street or landmark"
        aria-label={`${person.name}'s starting point`} role="combobox" aria-expanded={open && items.length > 0}
        aria-controls={listId} aria-autocomplete="list" autoComplete="off"
        className={person.lat != null ? 'set' : ''}
        onChange={e => { setQ(e.target.value); setOpen(true); setActive(-1); }}
        onFocus={e => { e.target.select(); setOpen(true); }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={e => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(items.length - 1, a + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(0, a - 1)); }
          else if (e.key === 'Enter' && items.length) { e.preventDefault(); choose(items[Math.max(0, active)]); }
          else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {open && (items.length > 0 || state === 'searching' || state === 'failed') && (
        <ul className="suggest" id={listId} role="listbox">
          {items.map((it, i) => (
            <li key={it.key + i} role="option" aria-selected={i === active}
              className={i === active ? 'active' : ''}
              onMouseDown={e => { e.preventDefault(); choose(it); }}>
              <span className="s-label">{it.label}</span>
              {it.detail && <span className="s-detail">{it.detail}</span>}
            </li>
          ))}
          {state === 'searching' && items.length === 0 && <li className="s-status">Searching…</li>}
          {state === 'failed' && <li className="s-status">Search is unavailable right now. Use "Pick on map" instead.</li>}
        </ul>
      )}
    </div>
  );
}

function Results({ result, results, selected, onSelect, people, colors, traffic, live, checking, onRefresh, later, coding, onSwitchToCommute, better, onTakeBetter, onShare, onDirectionsOpen }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick(n => n + 1), 30_000); return () => clearInterval(t); }, []);
  const liveTime = i => (live ? live.trips[i].time : result.trips[i].time);
  const delayed = i => live && live.trips[i].extra >= 120;
  const scale = Math.max(...results.flatMap(r => r.trips.map(t => t.time)));
  const [openSteps, setOpenSteps] = useState(() => new Set([0]));
  useEffect(() => { setOpenSteps(new Set([0])); }, [result]);
  const toggle = i => setOpenSteps(s => { const n = new Set(s); n.has(i) ? n.delete(i) : n.add(i); return n; });
  const longest = Math.max(...result.trips.map(t => t.time));
  const shortest = Math.min(...result.trips.map(t => t.time));

  return (
    <section className="results" aria-live="polite">
      <div className="pick">
        <p className="pick-kicker">{selected === 0 ? 'Best spot' : 'Other option'}</p>
        <h2 className="pick-name">{result.venue.name}</h2>
        {result.venue.area && <p className="pick-area">{result.venue.area}</p>}
        <p className="pick-why">
          {result.trips.length === 2
            ? `Trips differ by ${mins(longest - shortest)} min. The longer one is ${mins(longest)} min.`
            : `Longest trip is ${mins(longest)} min. Trips are within ${mins(longest - shortest)} min of each other.`}
        </p>
        {traffic && (live || checking) && <LiveNote live={live} checking={checking} longest={longest} onRefresh={onRefresh} later={later} />}
        {better && (
          <div className="better" role="status">
            <p>A fairer spot is available now: <strong>{better.venue.name}</strong>, longest trip {mins(Math.max(...better.trips.map(t => t.time)))} min with {later ? 'predicted' : 'current'} traffic.</p>
            <button type="button" className="secondary small" onClick={onTakeBetter}>Show it</button>
          </div>
        )}
        {coding.map(c => (
          <div key={c.i} className="coding" role="alert">
            <p><strong>{people[c.i].name}'s plate ends in {people[c.i].plate}</strong>, which is coded on {c.day}s from {c.hours}{c.makati ? ' in Makati' : ''}. The drive falls in that window unless it's a holiday.</p>
            <button type="button" className="secondary small" onClick={() => onSwitchToCommute(c.i)}>Switch {people[c.i].name} to commute</button>
          </div>
        ))}
      </div>

      <ul className="bars" aria-label="Travel time per person">
        {result.trips.map((t, i) => (
          <li key={i} style={{ '--c': colors[i] }}>
            <span className="bar-name">{people[i].name}</span>
            <span className="bar-track"><span className="bar-fill" style={{ width: `${(t.time / scale) * 100}%` }} /></span>
            <span className="bar-num"><strong>{mins(t.time)}</strong> min{delayed(i) && <span className="bar-live"> {mins(liveTime(i))} now</span>}</span>
            <span className="bar-fare">{t.driver ? `₱${Math.round(t.gas)} gas` : t.fare === 0 && !t.fareUnknown ? 'free' : `₱${formatFare(t.fare)}${t.fareUnknown ? '+' : ''}`}</span>
          </li>
        ))}
      </ul>

      <div className="trips">
        {result.trips.map((t, i) => (
          <article key={i} className="trip" style={{ '--c': colors[i] }}>
            <header className="trip-head">
              <button type="button" className="trip-toggle" aria-expanded={openSteps.has(i)} onClick={() => toggle(i)}>
                <span className="swatch" aria-hidden="true" />
                <span className="trip-who">{people[i].name}</span>
                <span className="trip-sum">
                  {t.driver ? 'Drive' : t.rides === 0 ? 'Walk' : `${t.rides} ${t.rides === 1 ? 'ride' : 'rides'}`}, {mins(t.time)} min{delayed(i) ? `, ${mins(liveTime(i))} min now` : ''}
                </span>
                <span className="chev" aria-hidden="true" />
              </button>
            </header>
            {openSteps.has(i) && (
              <div className="trip-body">
                <ol className="steps">
                  {t.legs.map((l, k) => <Step key={k} leg={l} venue={result.venue} live={live ? live.trips[i].legs[k] : null} anyLive={!!live} />)}
                </ol>
                <a className="maps-btn" href={t.driver ? mapsUrl(people[i], result.venue, 'driving', result.venue.pk) : mapsUrl(people[i], result.venue)}
                  target="_blank" rel="noreferrer" onClick={() => onDirectionsOpen(t.driver ? 'driving' : 'transit')}>
                  Open in Google Maps
                </a>
              </div>
            )}
          </article>
        ))}
      </div>

      <div className="share-row">
        <button type="button" className="secondary" onClick={onShare}>Share with the group</button>
      </div>

      {results.length > 1 && (
        <div className="alts">
          <h3 className="block-title">Other spots</h3>
          <ul>
            {results.map((r, i) => (
              <li key={r.venue.id}>
                <button type="button" className={'alt' + (i === selected ? ' on' : '')} aria-current={i === selected} onClick={() => onSelect(i)}>
                  <span className="alt-name">{r.venue.name}</span>
                  <span className="alt-area">{r.venue.area}</span>
                  <span className="alt-times">
                    {r.trips.map((t, k) => (
                      <span key={k} style={{ '--c': colors[k] }}>{mins(t.time)}</span>
                    ))}
                    <span className="alt-unit">min</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

const LEVEL = { light: 'Light traffic', moderate: 'Moderate traffic', heavy: 'Heavy traffic', closed: 'Road closure reported' };

function TrafficTag({ leg, live, anyLive }) {
  const rail = leg.mode === 'lrt1' || leg.mode === 'lrt2' || leg.mode === 'mrt3';
  if (rail) return anyLive ? <span className="traffic none">Train, no road traffic</span> : null;
  if (!live) return null;
  const extra = Math.round((live.shown ?? live.extra) / 60);
  const lane = leg.mode === 'carousel' ? ' (own lane)' : '';
  return (
    <span className={'traffic ' + live.level}>
      {LEVEL[live.level]}{lane}{extra >= 1 ? `: +${extra} min` : ''}
    </span>
  );
}

function LiveNote({ live, checking, longest, onRefresh, later }) {
  if (!live) return <p className="live-note">Checking traffic…</p>;
  if (live.predicted) {
    return (
      <p className="live-note">
        Driving times use predicted traffic for {formatLater(later)}. Jeepney and bus times are estimates.
        {' '}<span className="live-meta">{live.demo ? 'Simulated traffic for this preview.' : 'Traffic data © TomTom.'}</span>
      </p>
    );
  }
  const worst = Math.max(...live.trips.map(t => t.time));
  const ago = Math.round((Date.now() - live.at) / 60000);
  return (
    <p className="live-note">
      {worst - longest >= 120
        ? <>Live traffic: longest trip is <strong>{mins(worst)} min</strong> right now.</>
        : <>Live traffic: roads on these routes are moving normally.</>}
      {' '}<span className="live-meta">{live.demo ? 'Simulated traffic for this preview.' : <>Updated {ago < 1 ? 'just now' : `${ago} min ago`}. Traffic data © TomTom.</>}</span>
      {' '}<button type="button" className="linkish" onClick={onRefresh} disabled={checking}>{checking ? 'Checking…' : 'Refresh'}</button>
    </p>
  );
}

function Step({ leg, venue, live, anyLive }) {
  if (leg.kind === 'drive') {
    const to = leg.parking ? PARK_TO[leg.parking](venue) : venue.name;
    return (
      <li className="step ride drive">
        <span className="plate drive">Car</span>
        <p>Drive {leg.km.toFixed(leg.km < 10 ? 1 : 0)} km to {to}</p>
        <p className="step-meta">{mins(leg.sec)} min{leg.estimate ? ' (estimate for that time of day)' : ''}, about ₱{Math.round(leg.gas)} gas</p>
        {leg.tollKm >= 0.5 && <p className="step-note">Uses about {leg.tollKm.toFixed(0)} km of toll road. Toll fees aren't included.</p>}
        <TrafficTag leg={leg} live={live} anyLive={anyLive} />
      </li>
    );
  }
  if (leg.kind === 'park') {
    return (
      <li className="step walk">
        <p>{leg.parking ? PARK_STEP[leg.parking] : 'Find parking. None is mapped near here.'}</p>
        <p className="step-meta">About {mins(leg.sec)} min to park. Parking rate unknown.</p>
      </li>
    );
  }
  if (leg.kind === 'walk') {
    return (
      <li className="step walk">
        <p>Walk {metres(leg.m)} to {leg.final ? venue.name : toStop(leg.to)}</p>
        <p className="step-meta">{mins(leg.sec)} min</p>
      </li>
    );
  }
  if (leg.kind === 'trike') {
    return (
      <li className="step walk">
        <p>Take a tricycle to {toStop(leg.to)}, about {metres(leg.m * 1.3)}</p>
        <p className="step-meta">{mins(leg.sec)} min incl. waiting. Fare varies.</p>
      </li>
    );
  }
  const rail = leg.mode === 'lrt1' || leg.mode === 'lrt2' || leg.mode === 'mrt3';
  const stationLike = rail || leg.mode === 'carousel';
  return (
    <li className={'step ride ' + leg.mode}>
      {stationLike ? (
        <>
          <span className={'plate rail ' + leg.mode}>{MODE_NAME[leg.mode]}</span>
          <p>{leg.from} to {leg.to}, {leg.stops} {leg.stops === 1 ? 'stop' : 'stops'} toward {leg.toward.replace(/ (LRT|MRT)$/, '')}</p>
        </>
      ) : (
        <>
          <span className="plate sign"><span className="plate-mode">{MODE_NAME[leg.mode]}{leg.route && leg.route !== leg.routeLong ? ` ${leg.route}` : ''}</span>{leg.routeLong}</span>
          <p>Board {atStop(leg.from)}. Get off {atStop(leg.to)}.</p>
        </>
      )}
      <p className="step-meta">{mins(leg.sec)} min, {fareText(leg.fare)}</p>
      <TrafficTag leg={leg} live={live} anyLive={anyLive} />
    </li>
  );
}

const COVERAGE = 'Metro Manila and nearby parts of Cavite, Laguna, Rizal and Bulacan';
function NoResult({ res, people, category, onEditPerson, onDrive }) {
  const stuck = res.stuck || [];
  const what = category === 'any' ? 'place' : CATEGORIES.find(c => c[0] === category)[1].toLowerCase();
  if (!stuck.length) {
    return (
      <div className="error no-result" role="alert">
        <p>Everyone can reach some spots by commute, but no {what} works for the whole group.
          {category !== 'any' ? ' Try "Anywhere" as the type of place.' : ' Try a starting point closer to the others, or let someone drive.'}</p>
      </div>
    );
  }
  return (
    <div className="error no-result" role="alert">
      {stuck.map(({ i, why }) => {
        const p = people[i];
        if (!p) return null;
        return (
          <div key={i} className="stuck">
            <p>
              <strong>{p.name}</strong>{p.label ? ` (${p.label})` : ''}{' '}
              {why === 'no_transit'
                ? `is too far from any jeepney, bus or train route we know. Halfway covers ${COVERAGE}.`
                : 'has no commute route to the spots near the middle of the group.'}
            </p>
            <div className="stuck-actions">
              <button type="button" className="secondary small" onClick={() => onEditPerson(i)}>Change {p.name}'s starting point</button>
              <button type="button" className="secondary small" onClick={() => onDrive(i)}>{p.name} drives instead</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
