const icons = {
  brand: '<path d="M5 5h6.5a3.5 3.5 0 0 1 0 7H5m0-7v14h8a3.5 3.5 0 0 0 0-7H5m13-8v5m-2.5-2.5h5"/>',
  map: '<path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6Zm6-3v15m6-12v15"/>',
  pin: '<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  'arrow-right': '<path d="M4 12h15m-6-6 6 6-6 6"/>',
  'arrow-left': '<path d="M20 12H5m6-6-6 6 6 6"/>',
  'arrow-up-right': '<path d="M7 17 17 7M7 7h10v10"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  filter: '<path d="M4 7h16M7 12h10m-7 5h4"/>',
  coffee: '<path d="M4 8h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V8Zm13 1h2a2 2 0 1 1 0 4h-2M3 22h17M8 2v3m5-3v3"/>',
  bag: '<path d="M5 8h14l1 12H4L5 8Zm4 1V6a3 3 0 0 1 6 0v3"/>',
  truck: '<path d="M2 5h13v12H2V5Zm13 5h4l3 3v4h-7"/><circle cx="6" cy="18" r="2" fill="var(--icon-bg, transparent)"/><circle cx="18" cy="18" r="2" fill="var(--icon-bg, transparent)"/>',
  home: '<path d="m3 10 9-7 9 7v10H3V10Z"/><path d="M9 20v-6h6v6"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V4h8v3M3 12a18 18 0 0 0 18 0m-9 1v2"/>',
  party: '<path d="m4 20 3.5-12L16 16 4 20Zm9-11 2-4m3 7 4-2m-5-3 2-2M9 15l1.7 1.7M20 3h.01M21 15h.01m-9-12h.01"/>',
  tool: '<path d="M14.5 6.5 17.7 3a6.1 6.1 0 0 0-7.5 7.5l-6.8 6.8a2.3 2.3 0 0 0 3.3 3.3l6.8-6.8A6.1 6.1 0 0 0 21 6.3l-3.5 3.2-3-3Z"/>',
  grid: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4m8-4v4M3 10h18"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 21v-2a7 7 0 0 1 14 0v2"/>',
  star: '<path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9L12 3Z"/>',
  shield: '<path d="M12 22s7-3 7-10V5l-7-3-7 3v7c0 7 7 10 7 10Z"/><path d="m9 12 2 2 4-4"/>'
};

export function icon(name, size = 20) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true" focusable="false">${icons[name] || ''}</svg>`;
}

export function escapeHtml(value) {
  const replacements = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value ?? '').replace(/[&<>"']/g, character => replacements[character]);
}
