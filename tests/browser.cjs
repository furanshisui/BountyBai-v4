const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const runEmploymentFlows = require('./browser-flows.cjs');
const runBrowserErrors = require('./browser-errors.cjs');
const runSessionRegressions = require('./browser-session-regressions.cjs');

const browserPath = process.env.BOUNTYBAI_BROWSER || 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe';
if (!fs.statSync(browserPath, { throwIfNoEntry: false })?.isFile()) {
  throw new Error('Set BOUNTYBAI_BROWSER to the path to an installed Chromium-based browser.');
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bountybai-brave-'));
const nodeCoverage = process.env.BOUNTYBAI_COVERAGE_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'bountybai-browser-v8-'));
fs.mkdirSync(nodeCoverage, { recursive: true });
const preload = path.join(__dirname, 'coverage-preload.cjs');
const server = spawn(process.execPath, ['--require', preload, 'server.js'], {
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  env: {
    ...process.env, NODE_ENV: 'test', MYSQL_HOST: '', HOST: '127.0.0.1', PORT: '0',
    JOB_FINDER_DATA_DIR: path.join(profile, 'jobs-test-db'), JOB_FINDER_SECURE_COOKIE: '0',
    JOB_FINDER_ADMIN_EMAIL: 'moderator@local.test', JOB_FINDER_ADMIN_PASSWORD: 'Moderator-test-927',
    JOB_FINDER_LOCAL_ADMIN_PASSWORD: 'admin123',
    NODE_V8_COVERAGE: nodeCoverage
  }
});
const serverReady = new Promise((resolve, reject) => {
  server.stdout.on('data', data => {
    const url = /http:\/\/127\.0\.0\.1:\d+/.exec(String(data));
    if (url) resolve(url[0]);
  });
  server.on('error', reject);
  server.on('exit', code => reject(Error('server exited ' + code)));
});
const browser = spawn(browserPath, [
  '--headless=new', '--disable-gpu', '--disable-extensions', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--remote-debugging-port=0',
  '--js-flags=--no-compilation-cache', '--v8-cache-options=none',
  '--user-data-dir=' + profile, 'about:blank'
], { windowsHide: true, stdio: 'ignore' });
const pause = delay => new Promise(resolve => setTimeout(resolve, delay));
async function eventually(action, label) {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const result = await action();
      if (result) return result;
    } catch {}
    await pause(125);
  }
  throw Error(label);
}
let socket;
async function main() {
  const browserReady = new Promise((resolve, reject) => {
    browser.once('error', reject);
    eventually(() => fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0], 'The browser did not start')
      .then(resolve, reject);
  });
  const [origin, port] = await Promise.all([serverReady, browserReady]);
  const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const callbacks = new Map();
  const browserErrors = [];
  let sequence = 0;
  socket.addEventListener('message', ({ data }) => {
    const result = JSON.parse(data);
    if (!result.id && result.method === 'Runtime.exceptionThrown') browserErrors.push(result.params.exceptionDetails.text);
    if (!result.id) return;
    const { resolve, reject } = callbacks.get(result.id);
    callbacks.delete(result.id);
    if (result.error) reject(new Error(result.error.message));
    else resolve(result.result);
  });
  function send(method, params = {}) {
    const id = ++sequence;
    socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => callbacks.set(id, { resolve, reject }));
  }
  async function run(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }

  async function checkMapPinLabel(mapSelector, names) {
    const label = await run(`(() => {
      const map = document.querySelector(${JSON.stringify(mapSelector)});
      const graphic = map.querySelector(".map-graphic").getBoundingClientRect();
      const name = map.querySelector(".map-pin-label");
      const box = name.getBoundingClientRect();
      return {
        text: name.textContent.trim(),
        fits: box.width > 0 && box.height > 0 &&
          box.left >= graphic.left - 1 && box.right <= graphic.right + 1 &&
          box.top >= graphic.top - 1 && box.bottom <= graphic.bottom + 1,
        hasOverflow: map.scrollWidth > map.clientWidth
      };
    })()`);
    for (const name of names) assert.ok(label.text.includes(name), mapSelector + ' is missing label for ' + name);
    assert.equal(label.fits, true, mapSelector + ' label does not fit in the map');
    assert.equal(label.hasOverflow, false, mapSelector + ' map has horizontal overflow');
  }

  const record = [];
  const visitedScripts = [];
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Network.setBlockedURLs', { urls: ['https://www.openstreetmap.org/export/embed.html*'] });
  await send('Profiler.enable');
  const coverageOptions = { callCount: true, detailed: true };
  await send('Profiler.startPreciseCoverage', coverageOptions);
  async function captureCoverage() {
    const { result } = await send('Profiler.takePreciseCoverage');
    visitedScripts.push(...result.filter(script => script.url.startsWith(origin + '/') && script.url.endsWith('.js')));
  }
  async function navigate(url) {
    // Collect block coverage before replacing the current page.
    await captureCoverage();
    await send('Profiler.stopPreciseCoverage');
    await send('Profiler.startPreciseCoverage', coverageOptions);
    return send('Page.navigate', { url });
  }
  await send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + function simulateReadFailure() {
    const settings = new URLSearchParams(location.search);
    const failPath = settings.get('testFail');
    const delayPath = settings.get('testDelay');
    const fetchRequest = window.fetch;
    window.fetch = (url, options) => {
      if (failPath && String(url).startsWith(failPath)) {
        window.fetch = fetchRequest;
        return Promise.resolve(new Response('{"error":"Temporary read failure."}', { status: 503 }));
      }
      if (delayPath && String(url).startsWith(delayPath)) {
        return new Promise(resolve => setTimeout(() => resolve(fetchRequest(url, options)), 1800));
      }
      return fetchRequest(url, options);
    };
  }.toString() + ')()' });
  for (const [width, height] of [[1440, 1000], [820, 1180], [390, 844]]) {
    const viewport = width + 'x' + height;
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width === 390 });
    const navigation = await navigate(origin + '/?layout=' + width);
    if (navigation.errorText) throw Error(navigation.errorText);
    try {
      await eventually(() => run('document.querySelectorAll(".job-card").length === 9'), 'jobs failed to render at ' + viewport);
    } catch (error) {
      console.error(await run('document.body?.innerText'), browserErrors);
      throw error;
    }
    const layout = await run('(async () => ({ width: innerWidth, clientWidth: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth, categories: getComputedStyle(document.querySelector(".category-grid")).gridTemplateColumns.split(" ").length, columns: getComputedStyle(document.querySelector(".job-grid")).gridTemplateColumns.split(" ").length, photo: (await fetch("/bountybai-cafe.jpg")).headers.get("content-type"), buttons: [...document.querySelectorAll(".header-actions button, .header-nav button")].filter(button => button.getBoundingClientRect().width).map(button => button.textContent.trim()), title: document.title, mapOpen: !document.querySelector("#area-map").hidden }))()');
    assert.equal(layout.width, width);
    assert.equal(layout.scrollWidth, layout.clientWidth);
    assert.equal(layout.photo, 'image/jpeg');
    assert.equal(layout.categories, width === 1440 ? 8 : 4);
    assert.equal(layout.columns, width === 390 ? 1 : 2);
    assert.equal(layout.title, 'BountyBai · Jobs in Mati City');
    assert.equal(layout.mapOpen, width === 1440);
    assert.equal(layout.buttons.filter(label => label === 'Post a job').length, 1);
    if (!layout.mapOpen) await run('document.querySelector("#map-toggle").click()');
    assert.equal(await run('document.querySelector(".map-count").textContent.trim()'), '9 jobs shown in Mati City');
    const areaLabels = await run('[...document.querySelectorAll("#area-map .map-context-label")].map(label => label.textContent.trim())');
    assert.ok(areaLabels.includes('Pujada Bay'), 'overview is missing its Pujada Bay label at ' + viewport);
    assert.ok(areaLabels.includes('Dahican'), 'overview is missing its Dahican label at ' + viewport);
    assert.equal(await run('Array.from(document.querySelectorAll(".card-location")).every(el => el.textContent.trim() === "City of Mati")'), true);
    assert.equal(await run('document.documentElement.scrollWidth === document.documentElement.clientWidth'), true);
    await run('document.querySelector("#jobs").scrollIntoView();');
    record.push({ viewport, layout });
  }
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.equal(await run('getComputedStyle(document.querySelector(".job-card")).transitionDuration'), '0s');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', windowsVirtualKeyCode: 9, key: 'Tab' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 9, key: 'Tab' });
  assert.equal(await run('document.activeElement.textContent.trim()'), 'Skip to content');
  await run('document.querySelector("#hire-mode").click()');
  assert.equal(await run('document.querySelector("#find-panel").hidden && !document.querySelector("#hire-panel").hidden'), true);
  await run('document.querySelector("#hero-post").click()');
  assert.equal(await run('document.querySelector("#dialog-title").textContent'), 'Log in');
  assert.equal(await run('!!document.querySelector("[data-admin-login]")'), false);
  await run('document.querySelector("#close-dialog").click(); document.querySelector("#find-mode").click()');
  await run('document.querySelector("#map-link").click()');
  await eventually(() => run('location.hash === "#map" && !document.querySelector("#area-map").hidden'), 'Explore map did not open the map');
  await run('document.querySelector("#browse-link").click()');
  await eventually(() => run('location.hash === "#jobs"'), 'Browse jobs did not open the job results');
  await run('document.querySelector("#jobs-search-keyword").value = "  Barista  "; document.querySelector("#jobs-search-submit").click()');
  await eventually(() => run('document.querySelectorAll(".job-card").length === 1 && document.querySelector(".map-count").textContent.includes("1 job shown")'), 'Browse search did not update listing and map counts');
  assert.equal(await run('document.querySelector("#search-keyword").value'), 'Barista');
  await run('document.querySelector("#pay-filter").value = "package"; document.querySelector("#pay-filter").dispatchEvent(new Event("change"))');
  await eventually(() => run('document.querySelector(".empty-state h3")?.textContent === "No matching jobs" && document.querySelector(".map-count").textContent.includes("0 jobs shown")'), 'incompatible payment filter did not display empty results');
  await run('document.querySelector("#clear-filters").click()');
  await eventually(() => run('document.querySelectorAll(".job-card").length === 9 && document.querySelector(".map-count").textContent.includes("9 jobs shown")'), 'filters did not reset listings and map count');
  assert.equal(await run('document.querySelector("#jobs-search-keyword").value'), '');
  const openSample = async title => {
    const name = JSON.stringify(title);
    await run(`Array.from(document.querySelectorAll(".job-card-link")).find(link => link.textContent.trim() === ${name}).click()`);
    await eventually(() => run(`document.querySelector("#dialog-title").textContent === ${name} && !!document.querySelector(".job-map")`),
      'sample job map did not open for ' + title);
  };
  const openStreetMap = async () => {
    assert.equal(await run('!!document.querySelector(".job-street-map iframe")'), false);
    await run('document.querySelector(".job-street-map summary").click()');
    await eventually(() => run('!!document.querySelector(".job-street-map iframe[src]")'), 'street map did not open');
    const url = new URL(await run('document.querySelector(".job-street-map iframe").src'));
    assert.equal(url.origin + url.pathname, 'https://www.openstreetmap.org/export/embed.html');
    assert.ok(await run('!!document.querySelector(".job-map .map-graphic")'), 'offline map outline is missing');
    return url.searchParams;
  };
  await openSample('Part-time Barista');
  assert.match(await run('document.querySelector(".detail-description").textContent'), /near (?:the )?Mati Public Market/i);
  assert.match(await run('document.querySelector(".job-map").textContent'), /(?:nearby|reference|landmark)/i);
  await checkMapPinLabel('.job-map', ['Mati Public Market']);
  assert.match(await run('document.querySelector(".map-directions").textContent.trim()'), /^Directions to landmark\b/);
  await run('document.querySelector("#close-dialog").click()');

  await openSample('Event Setup Crew');
  assert.match(await run('document.querySelector(".detail-description").textContent'), /Mati Park and Baywalk/);
  await checkMapPinLabel('.job-map', ['Mati Park and Baywalk']);
  assert.match(await run('document.querySelector(".map-directions").textContent.trim()'), /^Get directions\b/);
  const baywalkCoordinates = await run('fetch("/api/jobs/" + location.hash.slice(5)).then(response => response.json()).then(({job}) => `${job.place.latitude},${job.place.longitude}`)');
  assert.equal(await run('new URL(document.querySelector(".map-directions").href).searchParams.get("destination")'), baywalkCoordinates);
  const streetMap = await openStreetMap();
  assert.equal(streetMap.get('marker'), baywalkCoordinates);
  const [latitude, longitude] = baywalkCoordinates.split(',').map(Number);
  const [west, south, east, north] = streetMap.get('bbox').split(',').map(Number);
  assert.ok(west < longitude && longitude < east && south < latitude && latitude < north, 'street map does not contain the Baywalk marker');
  await run('document.querySelector("#close-dialog").click()');

  await run('document.querySelector("[data-category=Retail]").click()');
  await eventually(() => run('document.querySelectorAll(".job-card").length === 1'), 'category filter not applied');
  await run('document.querySelector(".job-card-link").click()');
  await eventually(() => run('document.querySelector(".detail-description")?.textContent'), 'job detail did not open');
  assert.equal(await run('document.querySelector(".dialog-body .job-tag").textContent.trim()'), 'Sample listing · Retail');
  assert.match(await run('document.querySelector(".detail-description").textContent'), /Central/i);
  assert.match(await run('document.querySelector(".job-map").textContent'), /Central/);
  assert.match(await run('document.querySelector(".job-map").textContent'), /(?:Approximate|Barangay area)/i);
  assert.equal(await run('!!document.querySelector(".job-map .map-directions")'), false);
  assert.equal(await run('!!document.querySelector(".job-map .map-place-pin")'), false);
  assert.ok(await run('!!document.querySelector(".job-map .map-barangay-active")'));
  assert.equal(await run('document.querySelector(".job-map svg").getAttribute("aria-label")'), 'Approximate area for Central in Mati City');
  await checkMapPinLabel('.job-map', ['Central']);
  assert.equal((await openStreetMap()).has('marker'), false);
  await run('document.querySelector(".dialog-body a").click()');
  await eventually(() => run('document.querySelector(".profile-avatar")?.textContent'), 'employer profile did not open');
  assert.equal(await run('document.querySelector("#profile-page h1").textContent === "Profile"'), false);
  await run('document.querySelector("#profile-page a").click()');
  await eventually(() => run('document.querySelector("#browse-page").hidden === false'), 'return to board did not work');
  await run('document.querySelector("#search-keyword").value = "zz-no-job-zz"; document.querySelector("#search-form").requestSubmit()');
  await eventually(() => run('document.querySelector(".empty-state h3")?.textContent === "No matching jobs"'), 'empty state did not show');
  await run('document.querySelector("#clear-filters").click()');
  await eventually(() => run('document.querySelectorAll(".job-card").length === 9'), 'clear filters did not reset list');
  await run('document.querySelector("[data-login]").click()');
  assert.equal(await run('document.activeElement.name'), 'email');
  await run('document.querySelector("[name=showPassword]").click()');
  assert.equal(await run('document.querySelector("[name=password]").type'), 'text');
  await run('document.querySelector("[data-register]").click()');
  assert.equal(await run('document.querySelector("[name=identity]").required'), true);
  assert.equal(await run('document.querySelector("[name=education]").options.length > 1'), true);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', windowsVirtualKeyCode: 27, key: 'Escape' });
  await eventually(() => run('!document.querySelector("dialog").open'), 'Escape did not close dialog');
  await navigate(origin + '/?testDelay=/api/meta');
  await eventually(() => run('!!document.querySelector("[data-register]")'), 'guest navigation did not load');
  await run('document.querySelector("[data-register]").click()');
  assert.equal(await run('!!document.querySelector("[data-loading]")'), true);
  await eventually(() => run('document.querySelector("[name=location]")?.value === "City of Mati"'), 'delayed metadata did not initialize registration');
  assert.equal(await run('document.querySelector("[name=location]").readOnly'), true);
  await run(String(function register() {
    const form = document.querySelector('.dialog-form');
    for (const [name, value] of Object.entries({
      role: 'employer', name: 'Browser Test Employer', email: 'employer@local.test', password: 'Employer-test-927', phone: '09171234567',
      education: 'College'
    })) {
      form.elements.namedItem(name).value = value;
    }
    const file = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf1cAAAAASUVORK5CYII='), character => character.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([file], 'synthetic-id.png', { type: 'image/png' }));
    form.elements.namedItem('identity').files = transfer.files;
    form.requestSubmit();
  }).replace('function register()', '(function register()') + ')()');
  await eventually(() => run('document.querySelector(".profile-summary h3")?.textContent === "Browser Test Employer"'), 'registration did not reach the pending account');
  assert.equal(await run('document.querySelector(".dialog-notice").textContent'), 'Registration submitted for ID verification.');
  await run('document.querySelector("[data-logout]").click()');
  await eventually(() => run('!!document.querySelector("[data-login]") && !document.querySelector("dialog").open'), 'could not log out from pending account');
  async function login(email, password) {
    await run('document.querySelector("[data-login]").click()');
    await run('document.querySelector("[name=email]").value = ' + JSON.stringify(email) + '; document.querySelector("[name=password]").value = ' + JSON.stringify(password) + '; document.querySelector(".dialog-form").requestSubmit()');
    await eventually(() => run('!!document.querySelector("[data-account]") && !document.querySelector("dialog").open'), 'could not log in to ' + email);
  }
  await run('document.querySelector("[data-login]").click()');
  await eventually(() => run('document.querySelector("[data-admin-login]")?.getClientRects().length'), 'local Admin login option did not appear');
  await run('document.querySelector("[data-admin-login]").click()');
  assert.equal(await run('document.querySelector("#dialog-title").textContent'), 'Admin login');
  assert.equal(await run('document.activeElement.name'), 'username');
  await run('document.querySelector("[data-email-login]").click()');
  assert.equal(await run('document.querySelector("#dialog-title").textContent'), 'Log in');
  assert.equal(await run('document.activeElement.name'), 'email');
  assert.equal(await run('document.querySelector(".dialog-form [name=email]").type'), 'email');
  await run('document.querySelector("[data-admin-login]").click()');
  await run('document.querySelector(".dialog-form [name=username]").value = "admin"; document.querySelector(".dialog-form [name=password]").value = "admin123"; document.querySelector(".dialog-form [name=showPassword]").click()');
  assert.equal(await run('document.querySelector(".dialog-form [name=password]").type'), 'text');
  await run('document.querySelector(".dialog-form [name=showPassword]").click(); document.querySelector(".dialog-form").requestSubmit()');
  await eventually(() => run('document.querySelector("#account-actions [data-task]")?.textContent.trim() === "Review IDs" && !document.querySelector("dialog").open'), 'local administrator could not sign in');
  await run('document.querySelector("[data-task]").click()');
  await eventually(() => run('!!document.querySelector("[data-decision=approved]")'), 'moderation list did not load');
  await run('document.querySelector("[data-decision=approved]").click()');
  await eventually(() => run('document.querySelector("[data-account] .dialog-badge")?.textContent === "Verified"'), 'moderation did not update the account');
  await run('document.querySelector("#close-dialog").click(); document.querySelector(".header-actions [data-account]").click()');
  await eventually(() => run('!!document.querySelector("#dialog-body [data-change-admin-credentials]")'), 'local admin account did not offer credential changes');
  assert.equal(await run('document.querySelector("#dialog-body .profile-summary .dialog-meta").textContent.includes("admin")'), true);
  await run('document.querySelector("[data-change-admin-credentials]").click()');
  assert.equal(await run('document.querySelector("#dialog-title").textContent'), 'Change admin credentials');
  assert.equal(await run('document.querySelector(".dialog-form [name=username]").value'), 'admin');
  await run('document.querySelector("[data-back-account]").click()');
  assert.equal(await run('document.querySelector("#dialog-title").textContent'), 'My account');
  await run('document.querySelector("[data-change-admin-credentials]").click()');

  const changedLogin = { username: 'Local-Moderator', password: 'Changed-Admin-test-719' };
  const fillCredentialForm = fields => run('Object.entries(' + JSON.stringify(fields) + ').forEach(([name, value]) => { document.querySelector(".dialog-form").elements.namedItem(name).value = value; })');
  const submitCredentialForm = () => run('document.querySelector(".dialog-form").requestSubmit()');
  await fillCredentialForm({
    username: changedLogin.username, currentPassword: 'admin123',
    newPassword: changedLogin.password, confirmPassword: 'Different-test-583'
  });
  await submitCredentialForm();
  await eventually(() => run('document.querySelector("#dialog-form-message")?.textContent === "The new passwords do not match."'),
    'mismatched password confirmation was accepted');
  await fillCredentialForm({ currentPassword: 'Incorrect-test-461', confirmPassword: changedLogin.password });
  await submitCredentialForm();
  await eventually(() => run('document.querySelector("#dialog-form-message")?.textContent.toLowerCase().includes("current password")'),
    'wrong current admin password did not get a useful error');
  assert.equal(await run('document.querySelector(".dialog-form [name=username]").value'), changedLogin.username);
  assert.equal(await run('document.querySelector(".dialog-form [type=submit]").disabled'), false);

  await fillCredentialForm({ currentPassword: 'admin123' });
  await submitCredentialForm();
  await eventually(() => run('document.querySelector("#dialog-title")?.textContent === "Admin login" && document.querySelector("#account-actions [data-login]") && document.querySelector(".dialog-form").textContent.includes("Credentials updated. Log in again.")'),
    'changing admin credentials did not end the session and return to Admin login');
  assert.equal(await run('fetch("/api/me").then(response => response.json()).then(({user}) => user)'), null);
  await fillCredentialForm({ username: 'admin', password: 'admin123' });
  await submitCredentialForm();
  await eventually(() => run('document.querySelector("#dialog-form-message")?.textContent.includes("Username or password is incorrect")'),
    'the previous admin credentials could still be used after the change');
  await fillCredentialForm(changedLogin);
  await submitCredentialForm();
  await eventually(() => run('document.querySelector("#account-actions [data-task]")?.textContent.trim() === "Review IDs" && !document.querySelector("dialog").open'), 'local admin could not sign in with the changed credentials');
  await run('document.querySelector("#account-actions [data-task]").click()');
  await eventually(() => run('document.querySelector("#dialog-body [data-account] .dialog-badge")?.textContent === "Verified"'),
    'the local admin lost access to the ID review queue after changing credentials');
  await run('document.querySelector("#close-dialog").click(); document.querySelector(".header-actions [data-account]").click()');
  await eventually(() => run('!!document.querySelector("[data-logout]")'), 'moderator account did not finish loading');
  assert.equal(await run('document.querySelector("#dialog-body .profile-summary .dialog-meta").textContent.includes("local-moderator")'), true);
  await run('document.querySelector("[data-logout]").click()');
  await eventually(() => run('!!document.querySelector("[data-login]") && !document.querySelector("dialog").open'), 'could not log out from moderator account');
  console.log('PASS browser: local administrator can sign in, rotate credentials, and still review IDs');
  await login('employer@local.test', 'Employer-test-927');
  await run('document.querySelector(".mobile-post").click()');
  assert.equal(await run('document.querySelector("[name=location]").readOnly && document.querySelector("[name=location]").value === "City of Mati"'), true);
  await run('document.querySelector("[data-place-search]").click()');
  assert.ok(await run('document.querySelector("[data-place-status]").textContent.includes("at least 2")'));
  await eventually(() => run('document.querySelector("[name=placeBarangay]").options.length === 27'), 'Mati barangay choices did not load');
  const chooseBarangay = value => run(`(() => {
    const barangay = document.querySelector("[name=placeBarangay]");
    barangay.value = ${JSON.stringify(value)};
    barangay.dispatchEvent(new Event("change"));
  })()`);
  await chooseBarangay('Dahican');
  await eventually(() => run('document.querySelector("[data-place-status]").textContent.includes("Approximate barangay")'),
    'choosing a barangay did not automatically preview its approximate area');
  await chooseBarangay('');
  assert.ok(await run('!document.querySelector("[data-place-preview] .map-pin-label")'));
  const searchPlace = async query => run(`(() => {
    const queryField = document.querySelector("[name=placeQuery]");
    queryField.value = ${JSON.stringify(query)};
    queryField.dispatchEvent(new Event("input"));
    queryField.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
  })()`);
  await searchPlace('Purok 3, Brgy. Dahican');
  await eventually(() => run('document.querySelector("[name=placePurok]").value === "Purok 3" && !!document.querySelector("[data-place-preview] .map-barangay-active")'),
    'a barangay search did not preview its approximate purok area');
  assert.equal(await run('!!document.querySelector("[data-place-preview] .map-place-pin")'), false);
  await checkMapPinLabel('[data-place-preview]', ['Dahican', 'Purok 3']);
  await run('document.querySelector(".job-place-manual").open = true');
  await checkMapPinLabel('.job-place-picker', ['Dahican', 'Purok 3']);
  await run('document.querySelector(".job-place-manual").open = false');
  await run('(' + function failPlaceSearch() {
    const original = window.fetch;
    window.fetch = (url, options) => {
      if (String(url).startsWith('/api/places?q=')) {
        window.fetch = original;
        return Promise.reject(new TypeError('Simulated place search outage'));
      }
      return original(url, options);
    };
  }.toString() + ')()');
  await searchPlace('Unavailable facility');
  await eventually(() => run('document.querySelector("[data-place-status]").textContent.includes("Could not search places")'),
    'a failed place lookup did not show its recovery message');
  assert.equal(await run('document.querySelector("[name=placePurok]").value'), '');
  await searchPlace('Don');
  await eventually(() => run('!document.querySelector("[data-place-results]").hidden && document.querySelector("[data-place-results]").children.length > 1'),
    'place search did not return multiple matching barangays');
  await run('document.querySelector("[data-place-results] button").click()');
  await searchPlace('Synthetic unmapped workplace');
  await eventually(() => run('document.querySelector("[data-place-status]").textContent.includes("No matching place")'), 'missing workplace did not show manual pin fallback');
  await run(`
    document.querySelector(".job-place-manual").open = true;
    document.querySelector("[data-place-reset]").click();
    const map = document.querySelector("[data-place-picker]");
    const screen = new DOMPoint(155, 168).matrixTransform(map.getScreenCTM());
    map.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: screen.x, clientY: screen.y }));
  `);
  assert.ok(await run('Number.isFinite(document.querySelector("[name=placeLatitude]").valueAsNumber) && !!document.querySelector("[data-place-preview] .map-place-pin")'));
  const pickerLabels = await run('[...document.querySelectorAll(".job-place-picker .map-context-label")].map(label => label.textContent.trim())');
  assert.ok(pickerLabels.includes('Pujada Bay') && pickerLabels.includes('Dahican'), 'the pin picker is missing its geographic labels');
  await checkMapPinLabel('[data-place-preview]', ['Synthetic unmapped workplace']);
  await run('document.querySelector("[name=placePurok]").value = ""; document.querySelector(".job-place-manual").open = false');
  await searchPlace('Pujada Bay');
  await eventually(() => run('document.querySelector("[name=placeQuery]").value.includes("Baywalk") && !!document.querySelector("[data-place-preview] .map-place-pin")'),
    'the single Pujada Bay result did not automatically preview the pin');
  await checkMapPinLabel('[data-place-preview]', ['Pujada Bay', 'Mati Park and Baywalk', 'Central']);
  const selectedCoordinates = await run('["placeLatitude", "placeLongitude"].map(name => document.querySelector("[name=" + name + "]").valueAsNumber)');
  await eventually(() => run('document.querySelector("[data-place-exact]")?.getClientRects().length'), 'A landmark could not be set as the exact meeting point');
  await run('document.querySelector("[data-place-exact]").click()');
  assert.match(await run('document.querySelector("[data-place-status]").textContent'), /^Manual pin\b/);
  assert.deepEqual(await run('["placeLatitude", "placeLongitude"].map(name => document.querySelector("[name=" + name + "]").valueAsNumber)'), selectedCoordinates);
  await checkMapPinLabel('[data-place-preview]', ['Pujada Bay', 'Mati Park and Baywalk', 'Central']);
  await searchPlace('Pujada Bay');
  await eventually(() => run('document.querySelector("[data-place-status]").textContent.includes("Nearby landmark selected")'),
    'searching again did not restore the landmark reference');
  const posting = {
    title: 'Browser Test Local Job', category: 'Retail', payType: 'daily', pay: '900',
    workersNeeded: '2',
    schedule: 'Saturday, 8 AM to 2 PM', description: 'Organize the shelves at a store near Mati Park and Baywalk.'
  };
  for (const [name, value] of Object.entries(posting)) {
    await run('document.querySelector(".dialog-form").elements.namedItem(' + JSON.stringify(name) + ').value = ' + JSON.stringify(value));
  }
  await run('(' + function losePublishResponse() {
    const original = window.fetch;
    window.fetch = async (url, options) => {
      if (url === '/api/jobs' && options?.method === 'POST') {
        window.fetch = original;
        const committed = await original(url, options);
        window.firstPublication = await committed.json();
        throw new TypeError('Simulated lost publish response');
      }
      return original(url, options);
    };
  }.toString() + ')()');
  await run('document.querySelector(".dialog-form").requestSubmit()');
  await eventually(() => run('window.firstPublication?.job && document.querySelector("#dialog-form-message")?.textContent.includes("Could not connect")'),
    'server commit did not exercise the lost publish response');
  await run('document.querySelector(".dialog-form").requestSubmit()');
  await eventually(() => run('document.querySelector(".job-card-link")?.textContent === "Browser Test Local Job"'), 'job was not published through the posting form');
  const replayedJobs = await run('fetch("/api/jobs?q=Browser+Test+Local+Job").then(r => r.json()).then(r => r.jobs.map(job => job.id))');
  assert.deepEqual(replayedJobs, [await run('window.firstPublication.job.id')]);
  await run('document.querySelector(".job-card-link").click()');
  await eventually(() => run('!!document.querySelector(".map-directions")'), 'posted workplace directions did not show');
  const destination = await run('new URL(document.querySelector(".map-directions").href).searchParams.get("destination")');
  assert.equal(destination, await run('`${window.firstPublication.job.place.latitude},${window.firstPublication.job.place.longitude}`'));
  assert.match(await run('document.querySelector(".detail-description").textContent'), /near Mati Park and Baywalk/);
  assert.match(await run('document.querySelector(".map-directions").textContent.trim()'), /^Directions to landmark\b/);
  await checkMapPinLabel('.job-map', ['Pujada Bay', 'Mati Park and Baywalk', 'Central']);
  console.log('PASS browser: map labels at phone width, barangay-only areas, nearby landmarks, and exact workplace directions');
  await navigate(origin + '/?testFail=/api/jobs');
  await eventually(() => run('document.querySelector(".empty-state h3")?.textContent === "Could not load jobs"'), 'listing error did not display');
  await run('document.querySelector("#map-toggle").click()');
  assert.equal(await run('!!document.querySelector("#area-map .map-graphic") && !document.querySelector("#area-map .map-count")'), true);
  await run('document.querySelector("#retry-jobs").click()');
  await eventually(() => run('document.querySelectorAll(".job-card").length === 10'), 'listings retry did not recover');
  await navigate(origin + '/?testFail=/api/meta');
  await eventually(() => run('!!document.querySelector("#retry-categories") && document.querySelectorAll(".job-card").length === 10'), 'job listings did not survive partial failure');
  await run('document.querySelector("#retry-categories").click()');
  await eventually(() => run('document.querySelectorAll(".category-card").length === 8'), 'categories retry did not recover');
  await runEmploymentFlows({ run, eventually, send, origin, login });
  await navigate(origin + '/?errorChecks=1');
  await runBrowserErrors({ run, eventually, send, origin, navigate, captureCoverage });
  await runSessionRegressions({ run, eventually, send, origin, navigate });
  assert.deepEqual(browserErrors, []);
  await captureCoverage();
  await send('Profiler.stopPreciseCoverage');
  const browserReport = path.join(nodeCoverage, 'browser-v8.json');
  fs.writeFileSync(browserReport, JSON.stringify({ result: visitedScripts }));
  console.log(JSON.stringify(record, null, 2));
  console.log('Passed responsive layouts, keyboard navigation, matching search and map counts, error and retry states, map and profile links, startup form recovery, sign-in, ID registration, moderation, and Mati-only job posting.');
  console.log(JSON.stringify({ browserReport, nodeCoverage, scriptsCaptured: visitedScripts.length }));
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  socket?.close();
  browser.kill();
  if (server.exitCode === null && server.connected) {
    const exited = once(server, 'exit');
    server.send('collect-v8-coverage');
    const [code] = await exited;
    if (code !== 0) process.exitCode = 1;
  }
});
