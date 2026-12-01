// Curated meetup landmarks for Metro Manila.
// Coordinates: entrances/front roads, rounded to ~50-150 m. Where a 2015 GTFS stop is named after the
// mall, its coordinates were used. Others are approximate and should be checked against OSM before launch.
// q = how good a meetup anchor it is (3 = large mall, easy to find, many places to wait).
// Rail stations are added at runtime from the transit network.

export const VENUES = [
  // Ortigas / Mandaluyong / San Juan
  { id: 'sm-megamall', name: 'SM Megamall', cat: 'mall', area: 'Ortigas, Mandaluyong', lat: 14.5849, lon: 121.0563, q: 3 },
  { id: 'robinsons-galleria', name: 'Robinsons Galleria', cat: 'mall', area: 'Ortigas, Quezon City', lat: 14.5911, lon: 121.0597, q: 3 },
  { id: 'shangri-la-plaza', name: 'Shangri-La Plaza', cat: 'mall', area: 'Shaw, Mandaluyong', lat: 14.5812, lon: 121.0538, q: 3 },
  { id: 'greenhills', name: 'Greenhills Shopping Center', cat: 'mall', area: 'San Juan', lat: 14.6020, lon: 121.0495, q: 3 },
  // Cubao / Quezon City
  { id: 'araneta-gateway', name: 'Gateway Mall, Araneta City', cat: 'mall', area: 'Cubao, Quezon City', lat: 14.6216, lon: 121.0530, q: 3 },
  { id: 'trinoma', name: 'TriNoma', cat: 'mall', area: 'North Ave, Quezon City', lat: 14.6535, lon: 121.0336, q: 3 },
  { id: 'sm-north', name: 'SM North EDSA', cat: 'mall', area: 'North Ave, Quezon City', lat: 14.6565, lon: 121.0290, q: 3 },
  { id: 'vertis-north', name: 'Ayala Malls Vertis North', cat: 'mall', area: 'North Ave, Quezon City', lat: 14.6513, lon: 121.0362, q: 2 },
  { id: 'up-town-center', name: 'UP Town Center', cat: 'mall', area: 'Katipunan, Quezon City', lat: 14.6503, lon: 121.0754, q: 2 },
  { id: 'robinsons-magnolia', name: 'Robinsons Magnolia', cat: 'mall', area: 'New Manila, Quezon City', lat: 14.6156, lon: 121.0389, q: 2 },
  { id: 'fisher-mall', name: 'Fisher Mall', cat: 'mall', area: 'Quezon Ave, Quezon City', lat: 14.6337, lon: 121.0200, q: 2 },
  { id: 'eastwood', name: 'Eastwood Mall', cat: 'mall', area: 'Eastwood, Quezon City', lat: 14.6088, lon: 121.0806, q: 2 },
  { id: 'sm-fairview', name: 'SM City Fairview', cat: 'mall', area: 'Fairview, Quezon City', lat: 14.7321, lon: 121.0590, q: 2 },
  { id: 'qc-circle', name: 'Quezon Memorial Circle', cat: 'landmark', area: 'Quezon City', lat: 14.6516, lon: 121.0493, q: 2 },
  // Makati / BGC / Pasay
  { id: 'glorietta', name: 'Glorietta', cat: 'mall', area: 'Ayala Center, Makati', lat: 14.5510, lon: 121.0252, q: 3 },
  { id: 'greenbelt', name: 'Greenbelt', cat: 'mall', area: 'Ayala Center, Makati', lat: 14.5525, lon: 121.0215, q: 3 },
  { id: 'ayala-triangle', name: 'Ayala Triangle Gardens', cat: 'landmark', area: 'Makati CBD', lat: 14.5571, lon: 121.0236, q: 2 },
  { id: 'power-plant', name: 'Power Plant Mall', cat: 'mall', area: 'Rockwell, Makati', lat: 14.5648, lon: 121.0367, q: 2 },
  { id: 'market-market', name: 'Market! Market!', cat: 'mall', area: 'BGC, Taguig', lat: 14.5495, lon: 121.0560, q: 3 },
  { id: 'high-street', name: 'Bonifacio High Street', cat: 'mall', area: 'BGC, Taguig', lat: 14.5510, lon: 121.0508, q: 2 },
  { id: 'uptown-bgc', name: 'Uptown Mall', cat: 'mall', area: 'BGC, Taguig', lat: 14.5565, lon: 121.0544, q: 2 },
  { id: 'sm-aura', name: 'SM Aura Premier', cat: 'mall', area: 'BGC, Taguig', lat: 14.5465, lon: 121.0547, q: 3 },
  { id: 'venice', name: 'Venice Grand Canal Mall', cat: 'mall', area: 'McKinley Hill, Taguig', lat: 14.5355, lon: 121.0516, q: 2 },
  { id: 'moa', name: 'SM Mall of Asia', cat: 'mall', area: 'Pasay', lat: 14.5351, lon: 120.9821, q: 3 },
  { id: 'pitx', name: 'PITX', cat: 'landmark', area: 'Parañaque', lat: 14.5098, lon: 120.9915, q: 2 },
  // Manila
  { id: 'robinsons-manila', name: 'Robinsons Place Manila', cat: 'mall', area: 'Ermita, Manila', lat: 14.5763, lon: 120.9840, q: 3 },
  { id: 'sm-manila', name: 'SM City Manila', cat: 'mall', area: 'Ermita, Manila', lat: 14.5899, lon: 120.9834, q: 2 },
  { id: 'sm-san-lazaro', name: 'SM City San Lazaro', cat: 'mall', area: 'Santa Cruz, Manila', lat: 14.6153, lon: 120.9853, q: 2 },
  { id: 'lucky-chinatown', name: 'Lucky Chinatown Mall', cat: 'mall', area: 'Binondo, Manila', lat: 14.6038, lon: 120.9738, q: 2 },
  { id: 'tutuban', name: 'Tutuban Center', cat: 'mall', area: 'Divisoria, Manila', lat: 14.6063, lon: 120.9730, q: 2 },
  { id: 'sm-sta-mesa', name: 'SM City Sta. Mesa', cat: 'mall', area: 'Sta. Mesa, Manila', lat: 14.6040, lon: 121.0170, q: 2 },
  { id: 'quiapo-church', name: 'Quiapo Church', cat: 'landmark', area: 'Quiapo, Manila', lat: 14.5987, lon: 120.9838, q: 2 },
  { id: 'rizal-park', name: 'Rizal Park (Luneta)', cat: 'landmark', area: 'Ermita, Manila', lat: 14.5826, lon: 120.9790, q: 2 },
  { id: 'intramuros', name: 'Intramuros (Manila Cathedral)', cat: 'landmark', area: 'Intramuros, Manila', lat: 14.5915, lon: 120.9737, q: 2 },
  // North
  { id: 'ever-gotesco', name: 'Ever Gotesco Grand Central', cat: 'mall', area: 'Monumento, Caloocan', lat: 14.6556, lon: 120.9840, q: 2 },
  { id: 'sm-valenzuela', name: 'SM Center Valenzuela', cat: 'mall', area: 'Valenzuela', lat: 14.6862, lon: 120.9760, q: 2 },
  // East
  { id: 'sm-marikina', name: 'SM City Marikina', cat: 'mall', area: 'Marikina', lat: 14.6262, lon: 121.0850, q: 3 },
  { id: 'robinsons-metro-east', name: 'Robinsons Metro East', cat: 'mall', area: 'Cainta', lat: 14.6187, lon: 121.0990, q: 2 },
  { id: 'sta-lucia', name: 'Sta. Lucia East Grand Mall', cat: 'mall', area: 'Cainta', lat: 14.6181, lon: 121.1010, q: 2 },
  { id: 'sm-masinag', name: 'SM City Masinag', cat: 'mall', area: 'Antipolo', lat: 14.6249, lon: 121.1220, q: 2 },
  // South
  { id: 'sm-bicutan', name: 'SM City Bicutan', cat: 'mall', area: 'Parañaque', lat: 14.4877, lon: 121.0448, q: 2 },
  { id: 'sm-southmall', name: 'SM Southmall', cat: 'mall', area: 'Las Piñas', lat: 14.4335, lon: 121.0105, q: 2 },
  { id: 'atc', name: 'Alabang Town Center', cat: 'mall', area: 'Alabang, Muntinlupa', lat: 14.4235, lon: 121.0300, q: 3 },
  { id: 'festival-mall', name: 'Festival Mall', cat: 'mall', area: 'Alabang, Muntinlupa', lat: 14.4153, lon: 121.0410, q: 3 },
];
