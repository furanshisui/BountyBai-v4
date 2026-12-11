import { matiBarangayPaths, municipalities } from './maps-data.js';
import { escapeHtml, icon } from './ui.js';

const mati = municipalities.find(place => place.name === 'City of Mati');
const cityView = '94 137 129 138';
// The same linear projection as the bundled boundaries, fitted to their rounded coordinates.
const projection = { longitude: 126.267636, latitude: 7.198273, x: 158.764, y: 130.891, longitudeScale: 145.71, latitudeScale: 146.614 };
const cityCenter = { latitude: 6.95196, longitude: 126.21626 };
const contextLabels = [
  { name: 'Mati City', ...cityCenter, dx: -6, dy: -4, anchor: 'end', kind: 'city' },
  { name: 'Dahican', latitude: 6.942272, longitude: 126.274528, dx: 7, dy: 3, anchor: 'start' },
  { name: 'Pujada Bay', latitude: 6.878, longitude: 126.215, dx: 0, dy: 0, anchor: 'middle', kind: 'water' },
  { name: 'Macambol', latitude: 6.751172, longitude: 126.22275, dx: 5, dy: 2, anchor: 'start' },
  { name: 'Langka', latitude: 6.413661, longitude: 126.196147, dx: 5, dy: 2, anchor: 'start' }
];

function mapLink(latitude, longitude, zoom, showMarker = false) {
  const marker = showMarker ? `?mlat=${latitude}&amp;mlon=${longitude}` : '';
  return `<a class="text-button map-link" href="https://www.openstreetmap.org/${marker}#map=${zoom}/${latitude}/${longitude}" target="_blank" rel="noopener noreferrer">
    Open in OpenStreetMap ${icon('arrow-up-right', 15)}<span class="visually-hidden"> in a new tab</span>
  </a>`;
}

function mapAttribution() {
  return `<p class="map-attribution">Simplified boundaries from <a href="https://data.humdata.org/dataset/philippines-administrative-levels-0-to-3" target="_blank" rel="noopener noreferrer">NAMRIA and PSA via OCHA</a> · <a href="https://creativecommons.org/licenses/by/3.0/igo/" target="_blank" rel="noopener noreferrer">CC BY 3.0 IGO</a></p>`;
}

function boundaryPaths(activeLocation) {
  return municipalities.map(({ name, path }) => {
    const state = name === activeLocation ? ' map-land-active' : '';
    return `<path class="map-land${state}" d="${path}"/>`;
  }).join('');
}

function barangayPaths(activeBarangay) {
  return `<g aria-hidden="true">${matiBarangayPaths.map(({ name, path }) =>
    `<path class="map-barangay${activeBarangay === name ? ' map-barangay-active' : ''}" d="${path}"/>`).join('')}</g>`;
}

function mapPoint({ latitude, longitude }) {
  return {
    x: projection.x + (longitude - projection.longitude) * projection.longitudeScale,
    y: projection.y - (latitude - projection.latitude) * projection.latitudeScale
  };
}

function renderContextLabels() {
  return contextLabels.map(place => {
    const { x, y } = mapPoint(place);
    const { name, dx, dy, anchor, kind = 'barangay' } = place;
    return `${kind === 'city' ? `<circle class="map-city-center" cx="${x}" cy="${y}" r="2"/>` : ''}
      <text class="map-context-label map-label-${kind}" x="${x + dx}" y="${y + dy}" text-anchor="${anchor}">${name}</text>`;
  }).join('');
}

function mapGraphic(place, label, width, height, viewBox = place.viewBox) {
  const labels = place === mati ? barangayPaths() + renderContextLabels()
    : `<text class="map-context-label map-label-municipality" x="${place.x}" y="${place.y}" text-anchor="middle">${label}</text>`;
  return `<svg class="map-graphic" viewBox="${viewBox}" width="${width}" height="${height}" role="img" aria-label="Map highlighting ${label} in Davao Oriental">
    ${boundaryPaths(place.name)}${labels}
  </svg>`;
}

function placeMapView(place) {
  const { x, y } = mapPoint(place);
  const size = place.precision === 'barangay' ? 24 : 12;
  const height = size * 0.7;
  return { x, y, size, viewBox: `${x - size / 2} ${y - height * 0.58} ${size} ${height}` };
}

function placePin({ x, y, size }, precision) {
  const style = precision === 'landmark' ? ' map-landmark-pin' : '';
  return `<g class="map-place-pin${style}" transform="translate(${x} ${y}) scale(${size / 100})" aria-hidden="true">
    <path d="M0 0C-2-4-5-6-5-9a5 5 0 0 1 10 0C5-6 2-4 0 0Z"/>
    <circle cy="-9" r="1.8"/>
  </g>`;
}

function placeGraphic(place, picker) {
  const view = place ? placeMapView(place) : null;
  const area = place?.precision === 'barangay';
  const locality = place ? [...new Set([place.purok, place.barangay].filter(name => name && name !== place.name))].join(' · ') : '';
  const label = place
    ? `${area ? 'Approximate area' : 'Map pin'} for ${escapeHtml(place.name)} in Mati City`
    : 'Mati City map for placing a job pin';
  const marker = view && !area ? placePin(view, place.precision) : '';
  return `<div class="place-map-frame">
    <svg class="map-graphic place-map" viewBox="${view?.viewBox || cityView}" width="360" height="252"
    role="img" aria-label="${label}"${picker ? ' data-place-picker' : ''}>
      ${boundaryPaths(mati.name)}${barangayPaths(place?.barangay)}
      ${view ? marker : renderContextLabels()}
    </svg>
    ${place ? `<div class="map-pin-label${area ? ' map-area-label' : ''}" title="${escapeHtml([place.name, locality].filter(Boolean).join(', '))}">
      <strong>${escapeHtml(place.name)}</strong>
      ${locality ? `<small>${escapeHtml(locality)}</small>` : ''}
    </div>` : ''}
  </div>`;
}

export function renderPlacePreview(place) {
  const { latitude, longitude, precision } = place;
  const area = precision === 'barangay';
  const offset = area ? 0.035 : 0.004;
  const bbox = [longitude - offset * 1.4, latitude - offset, longitude + offset * 1.4, latitude + offset]
    .map(value => value.toFixed(6)).join(',');
  const query = new URLSearchParams({ bbox, layer: 'mapnik' });
  if (!area) query.set('marker', `${latitude},${longitude}`);
  return `<div class="place-map-preview">
    <details class="job-street-map" data-street-map="https://www.openstreetmap.org/export/embed.html?${escapeHtml(query.toString())}">
      <summary>Street map</summary>
    </details>
    ${placeGraphic(place, false)}
  </div>`;
}

export function showStreetMap(panel) {
  if (!panel.open || panel.querySelector('iframe')) return;
  const frame = document.createElement('iframe');
  frame.title = 'OpenStreetMap street map of the job location';
  frame.loading = 'lazy';
  frame.referrerPolicy = 'strict-origin-when-cross-origin';
  frame.src = panel.dataset.streetMap;
  panel.append(frame);
}

export function renderPlacePicker(place) {
  return placeGraphic(place, true);
}

export function coordinatesAtPoint(svg, clientX, clientY) {
  const matrix = svg.getScreenCTM();
  if (!matrix) return null;
  const point = new DOMPoint(clientX, clientY).matrixTransform(matrix.inverse());
  const { x, y, width, height } = svg.viewBox.baseVal;
  if (point.x < x || point.x > x + width || point.y < y || point.y > y + height) return null;
  return {
    latitude: Number((projection.latitude - (point.y - projection.y) / projection.latitudeScale).toFixed(6)),
    longitude: Number((projection.longitude + (point.x - projection.x) / projection.longitudeScale).toFixed(6))
  };
}

export function renderAreaMap(jobs) {
  const count = jobs?.filter(job => job.location === mati.name).length;
  return `<div class="area-map">
    ${mapGraphic(mati, 'Mati City', 320, 322, cityView)}
    ${count === undefined ? '' : `<p class="map-count">${count} ${count === 1 ? 'job' : 'jobs'} shown in Mati City</p>`}
    <div class="map-credit">${mapLink(cityCenter.latitude, cityCenter.longitude, 12)}${mapAttribution()}</div>
  </div>`;
}

export function jobLocationLabel(job) {
  const { place, location } = job;
  if (!place) return location;
  if (place.precision === 'landmark') return `Near ${place.name}`;
  return place.precision === 'barangay' ? `Barangay ${place.barangay}` : place.name;
}

export function renderJobMap(location, jobPlace) {
  if (jobPlace?.conflict) {
    return `<section class="job-map" aria-labelledby="job-map-title">
      <h3 id="job-map-title">Confirm the workplace location</h3>
      <p class="dialog-meta">The saved pin falls outside the listed area. Ask the employer for the correct meeting point.</p>
    </section>`;
  }
  if (jobPlace) {
    const { name, barangay, purok, latitude, longitude, precision } = jobPlace;
    const address = [...new Set([name, purok, barangay].filter(Boolean))].join(', ');
    const area = precision === 'barangay';
    const landmark = precision === 'landmark';
    const heading = area ? 'Job area' : landmark ? 'Nearby landmark' : 'Workplace location';
    const note = area ? 'Approximate barangay area. Confirm the exact workplace with the employer.'
      : landmark ? 'This pin marks the landmark. Confirm the exact workplace with the employer.' : '';
    const destination = new URLSearchParams({ api: '1', destination: `${latitude},${longitude}`, dir_action: 'navigate' });
    return `<section class="job-map" aria-labelledby="job-map-title">
      <h3 id="job-map-title">${heading}</h3>
      <p class="dialog-meta">${escapeHtml(address)}, Mati City</p>
      ${note ? `<p class="dialog-meta">${note}</p>` : ''}
      ${renderPlacePreview(jobPlace)}
      <div class="map-credit">
        ${area ? '' : `<a class="text-button map-link map-directions" href="https://www.google.com/maps/dir/?${escapeHtml(destination.toString())}" target="_blank" rel="noopener noreferrer">
          ${landmark ? 'Directions to landmark' : 'Get directions'} ${icon('arrow-up-right', 15)}<span class="visually-hidden"> in a new tab</span>
        </a>`}
        ${mapLink(latitude, longitude, area ? 13 : 16, !area)}${mapAttribution()}
        <p class="map-attribution">Landmark data from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>.</p>
      </div>
    </section>`;
  }

  const place = municipalities.find(municipality => municipality.name === location);
  if (!place) return '';
  const label = place === mati ? 'Mati City' : escapeHtml(place.name);

  return `<section class="job-map" aria-labelledby="job-map-title">
    <h3 id="job-map-title">Job area</h3>
    <p class="dialog-meta">${label}, Davao Oriental. The map highlights the general work area.</p>
    ${place === mati ? mapGraphic(place, label, 320, 322, cityView) : mapGraphic(place, label, 470, 200)}
    <div class="map-credit">${mapLink(place.lat, place.lon, 12)}${mapAttribution()}</div>
  </section>`;
}
