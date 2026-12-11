const boundaries = require('./data/mati-barangays.json');

const barangays = boundaries.map(place => place.name);
// Barangay points are approximate. The Pujada Bay landmark is its Baywalk meeting point.
const landmarks = [
  { name: 'Pujada Bay — Mati Park and Baywalk', barangay: 'Central', latitude: 6.950088, longitude: 126.216953,
    aliases: ['Pujada Bay', 'Baywalk', 'Mati Baywalk', 'Mati Baywalk Park', 'Mati Park and Baywalk'] },
  { name: 'Dahican Beach', barangay: 'Dahican', latitude: 6.92443, longitude: 126.28302, aliases: ['Dahikan Beach'] },
  { name: 'Mati Public Market', barangay: 'Central', latitude: 6.956799, longitude: 126.207539, aliases: ['Public Market', 'Madang'] },
  { name: 'Mati City Hall', barangay: 'Central', latitude: 6.95196, longitude: 126.21626, aliases: ['City Hall'] },
  { name: 'Subangan Museum', barangay: 'Dahican', latitude: 6.94425, longitude: 126.248333, aliases: ['Subangan'] }
];

function queryText(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/\b(?:city of mati|mati city|davao oriental|barangay|brgy)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

const catalog = [
  ...landmarks.map(place => ({ ...place, precision: 'landmark' })),
  ...boundaries.map(({ name, latitude, longitude }) => ({
    name, latitude, longitude, barangay: name, precision: 'barangay',
    aliases: { Central: ['Poblacion', 'City Proper'], Dahican: ['Dahikan'], Langka: ['Lanca'] }[name] || []
  }))
].map(({ aliases, ...place }) => ({
  keys: [place.name, ...aliases].map(queryText),
  place: { name: place.name, barangay: place.barangay, purok: '', latitude: place.latitude,
    longitude: place.longitude, precision: place.precision }
}));

function findPlace(name) {
  return catalog.find(entry => entry.place.name === name)?.place;
}

function searchPlaces(query) {
  // A labelled purok can accompany the barangay without inventing a separate map point.
  const parts = query.split(',').map(part => part.trim());
  const purok = parts.find(part => /^purok\s/i.test(part)) || '';
  const key = queryText(parts.filter(part => part !== purok).join(' '));
  if (key.length < 2) return [];
  const exact = catalog.filter(entry => entry.keys.includes(key));
  const results = exact.length ? exact : catalog.filter(entry => entry.keys.some(word => word.includes(key)));
  return results.slice(0, 8).map(({ place }) => ({ ...place, purok: purok.slice(0, 80) }));
}

function insideRing(ring, latitude, longitude) {
  let inside = false;
  for (let i = 0, previous = ring.length - 1; i < ring.length; previous = i++) {
    const [x, y] = ring[i];
    const [px, py] = ring[previous];
    if ((y > latitude) !== (py > latitude) && longitude < x + (px - x) * (latitude - y) / (py - y)) inside = !inside;
  }
  return inside;
}

function barangayAt(latitude, longitude) {
  return boundaries.find(({ polygons }) => polygons.some(([outer, ...holes]) =>
    insideRing(outer, latitude, longitude) && !holes.some(ring => insideRing(ring, latitude, longitude))))?.name;
}

module.exports = { barangayAt, barangays, findPlace, searchPlaces };
