// Coverage: Greater Manila — Metro Manila plus Cavite, Laguna, Rizal and Bulacan towns that commute into it.
// [south, west, north, east]
export const REGION = [14.1, 120.7, 15.0, 121.4];
export const REGION_OVERPASS = REGION.join(',');                            // s,w,n,e
export const REGION_OSMIUM = [REGION[1], REGION[0], REGION[3], REGION[2]].join(','); // w,s,e,n
