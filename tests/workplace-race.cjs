const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

// Run the real workplace-picker function with minimal DOM doubles. This tests
// ordering independently of Chromium and does not require a real map service.
const source = fs.readFileSync(path.join(__dirname, '../public/accounts.js'), 'utf8');
const pickerSource = source.slice(source.indexOf('  function setUpWorkplace('), source.indexOf('  function apply(job)'));
function element() {
  const handlers = {};
  return {
    value: '', hidden: false, options: [''], children: [],
    get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); },
    addEventListener(type, callback) { handlers[type] = callback; },
    trigger(type, event = {}) { return handlers[type](event); },
    replaceChildren() { this.children.length = 0; },
    append(child) { this.children.push(child); },
    add(option) { this.options.push(option); },
    focus() {}
  };
}
function fixture() {
  const fields = Object.fromEntries(['placeQuery','placeBarangay','placePurok','placeLatitude','placeLongitude'].map(key => [key, element()]));
  const controls = Object.fromEntries(['[data-place-search]','[data-place-results]','[data-place-status]','[data-place-preview]', '.job-place-picker','.job-place-manual','[data-place-lookup]','[data-place-exact]','[data-place-reset]'].map(key => [key, element()]));
  let resolveSearch;
  const searchResponse = new Promise(resolve => { resolveSearch = resolve; });
  const context = {
    URLSearchParams, Set, Option: function(name) { this.value = name; },
    document: { createElement: element }, active: () => true,
    renderPlacePicker: () => '', renderPlacePreview: () => '', coordinatesAtPoint: () => null,
    api: url => url.includes('?') ? searchResponse : Promise.resolve({ barangays: ['Dahican'] })
  };
  const setup = vm.runInNewContext(pickerSource + '\nsetUpWorkplace', context);
  const readPlace = setup({ elements: fields, querySelector: key => controls[key] });
  fields.placeQuery.value = 'Dahican';
  const search = controls['[data-place-search]'].trigger('click');
  const result = { name: 'Dahican', barangay: 'Dahican', purok: '', latitude: 6.94, longitude: 126.27, precision: 'barangay' };
  const chooseManual = () => {
    fields.placeLatitude.value = '6.942272';
    fields.placeLongitude.value = '126.274528';
    fields.placeLongitude.trigger('input');
  };
  return { fields, controls, resolveSearch, search, readPlace, result, chooseManual };
}

test('a slow place lookup cannot overwrite a newer manual pin', async () => {
  const f = fixture();
  f.chooseManual();
  f.resolveSearch({ barangays: ['Dahican'], places: [f.result] });
  await f.search;
  assert.equal(f.readPlace().precision, 'pin');
  assert.equal(f.readPlace().latitude, 6.942272);
  assert.equal(f.readPlace().longitude, 126.274528);
});

test('manual pin selection hides and invalidates older place suggestions', async () => {
  const f = fixture();
  f.resolveSearch({ barangays: ['Dahican'], places: [f.result, { ...f.result, name: 'Dahican Beach' }] });
  await f.search;
  const results = f.controls['[data-place-results]'];
  assert.equal(results.hidden, false);
  const oldSuggestion = results.children[0];
  f.chooseManual();
  assert.equal(results.hidden, true);
  oldSuggestion.trigger('click');
  assert.equal(f.readPlace().precision, 'pin');
  assert.equal(f.readPlace().longitude, 126.274528);
});
