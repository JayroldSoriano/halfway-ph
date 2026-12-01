// Fare rules. Every number here has a source and an as-of date: fares changed twice in 2026.
// Road fares: LTFRB increases approved Mar 17, 2026; suspension lifted by DOTr, effective Sep 28, 2026.
// Rail: 50% across-the-board discount on MRT-3 and LRT-2 since Mar 23, 2026 (DOTr).

export const FARES_AS_OF = '2026-12-02';

export const FARE_RULES = {
  jeep: { base: 14, baseKm: 4, perKm: 2.0, label: 'Traditional jeepney', source: 'https://mb.com.ph/2026/03/17/ltfrb-approves-balanced-fare-hikes-for-jeepneys-other-puvs' },
  mjeep: { base: 17, baseKm: 4, perKm: 2.3, label: 'Modern jeepney', source: 'https://philstarlife.com/amp/article/664822-attention-commuters-updated-fares-puvs' },
  bus: { base: 15, baseKm: 5, perKm: 2.49, label: 'City bus (ordinary)', source: 'https://www.sunstar.com.ph/manila/ltfrb-announces-puv-fare-hikes-for-land-transport' },
  // Aircon city bus minimum is P18 (LTFRB, Mar 2026). Per-km rate assumed equal to ordinary until confirmed.
  carousel: { base: 18, baseKm: 5, perKm: 2.49, label: 'EDSA Carousel (approx.)', source: 'https://www.mexc.com/tr-CT/news/944049' },
  bgc: { flat: 15, label: 'BGC Bus (approx.)' },
  free: { flat: 0, label: 'Free city bus (QCityBus, Pasig Bus)' },
  uv: { unknown: true, label: 'UV Express (fare varies)' },
  p2p: { unknown: true, label: 'P2P bus (fixed fare, varies by route)' },
  mrt3: { min: 6, max: 14, label: 'MRT-3 (50% discount)', source: 'https://mb.com.ph/2026/03/19/mrt-3-lrt-2-to-implement-50-fare-discount-starting-march-23' },
  lrt2: { min: 8, max: 18, label: 'LRT-2 (50% discount)', source: 'https://mb.com.ph/2026/03/19/mrt-3-lrt-2-to-implement-50-fare-discount-starting-march-23' },
  lrt1: { boarding: 16.25, perKm: 1.47, max: 55, label: 'LRT-1' },
};

// Road distance is longer than the straight line between stops.
const ROAD_FACTOR = 1.2;
// Student / senior / PWD discount on road fares.
export const DISCOUNT = 0.2;

/**
 * @param {string} mode
 * @param {number} km straight-line distance summed stop to stop
 * @param {number} stations number of stations travelled (rail)
 * @param {number} lineStations total stations on the line (rail)
 * @param {boolean} discounted
 * @returns {number|null} pesos, or null when the fare isn't known
 */
export function legFare(mode, km, stations, lineStations, discounted) {
  const r = FARE_RULES[mode];
  if (!r || r.unknown) return null;
  if (r.flat !== undefined) return r.flat;
  if (r.base !== undefined) {
    const roadKm = km * ROAD_FACTOR;
    let f = r.base + Math.max(0, Math.ceil(roadKm - r.baseKm)) * r.perKm;
    if (discounted) f *= 1 - DISCOUNT;
    return Math.round(f * 4) / 4; // fares are set in 25-centavo steps
  }
  if (mode === 'mrt3' || mode === 'lrt2') {
    const span = Math.max(1, lineStations - 1);
    return Math.round(r.min + ((Math.max(1, stations) - 1) / span) * (r.max - r.min));
  }
  if (mode === 'lrt1') {
    return Math.min(r.max, Math.ceil(r.boarding + r.perKm * km));
  }
  return null;
}
