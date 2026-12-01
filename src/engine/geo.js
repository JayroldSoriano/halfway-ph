const R = 6371000;
const RAD = Math.PI / 180;

/** Equirectangular distance in metres. Accurate to <0.5% at Metro Manila scales. */
export function dist(lat1, lon1, lat2, lon2) {
  const x = (lon2 - lon1) * RAD * Math.cos(((lat1 + lat2) / 2) * RAD);
  const y = (lat2 - lat1) * RAD;
  return R * Math.hypot(x, y);
}

/** Walking: straight-line distance * 1.3 for street detours, at 1.2 m/s (Manila sidewalks, crossings). */
export const WALK_DETOUR = 1.3;
export const WALK_SPEED = 1.2;
export const walkSeconds = metres => (metres * WALK_DETOUR) / WALK_SPEED;

/** Fixed-size grid index over points for radius queries. ~550 m cells. */
export class Grid {
  constructor(lat, lon, cell = 0.005) {
    this.cell = cell;
    this.lat = lat;
    this.lon = lon;
    this.map = new Map();
    for (let i = 0; i < lat.length; i++) {
      const k = this.key(lat[i], lon[i]);
      let arr = this.map.get(k);
      if (!arr) this.map.set(k, (arr = []));
      arr.push(i);
    }
  }
  key(la, lo) {
    return Math.floor(la / this.cell) * 100000 + Math.floor(lo / this.cell);
  }
  /** Returns [[index, metres], ...] within radius, nearest first. */
  near(la, lo, radius) {
    const span = Math.ceil(radius / (this.cell * 111000)) + 0;
    const ci = Math.floor(la / this.cell), cj = Math.floor(lo / this.cell);
    const out = [];
    for (let di = -span - 1; di <= span + 1; di++) {
      for (let dj = -span - 1; dj <= span + 1; dj++) {
        const arr = this.map.get((ci + di) * 100000 + (cj + dj));
        if (!arr) continue;
        for (const i of arr) {
          const d = dist(la, lo, this.lat[i], this.lon[i]);
          if (d <= radius) out.push([i, d]);
        }
      }
    }
    out.sort((a, b) => a[1] - b[1]);
    return out;
  }
}
