const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { brokenAsset } = require('./backend-faults.cjs');

const root = path.resolve(__dirname, '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bountybai-mati-api-'));
const coverageDir = process.env.BOUNTYBAI_COVERAGE_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'bountybai-backend-coverage-'));
fs.mkdirSync(coverageDir, { recursive: true });
const databaseFile = path.join(dataDir, 'jobs.sqlite');
const place = 'City of Mati';
const legacyLocation = 'Lupon';
const password = 'Synthetic_mati_test_93';
const moderatorEmail = 'moderator@fixture.invalid';
const employerEmail = 'employer@fixture.invalid';
const employeeEmail = 'employee@fixture.invalid';
const otherEmployerEmail = 'second-employer@fixture.invalid';
const legacyApplicantEmail = 'legacy-applicant@fixture.invalid';
const testPhoto = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/er0v0AAAAAASUVORK5CYII=';
let origin;
let server;
let passed = 0;
let attempted = 0;

function serverEnvironment(overrides = {}) {
  return {
    ...process.env, NODE_ENV: 'test', MYSQL_HOST: '', PORT: '0', HOST: '127.0.0.1',
    JOB_FINDER_DATA_DIR: dataDir, JOB_FINDER_ADMIN_EMAIL: moderatorEmail,
    JOB_FINDER_ADMIN_PASSWORD: password, JOB_FINDER_SECURE_COOKIE: '0',
    JOB_FINDER_LOCAL_ADMIN_PASSWORD: '',
    NODE_V8_COVERAGE: coverageDir,
    ...overrides
  };
}

function start(overrides = {}) {
  return new Promise((resolve, reject) => {
    server = spawn(process.execPath, [
      '--require', path.join(__dirname, 'coverage-preload.cjs'),
      '--require', path.join(__dirname, 'backend-faults.cjs'), 'server.js'
    ], { cwd: root, env: serverEnvironment(overrides), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let output = '';
    let stderr = '';
    const timer = setTimeout(() => reject(new Error('Server did not start: ' + stderr)), 10000);
    server.stderr.on('data', chunk => { stderr += chunk; });
    server.on('error', err => { clearTimeout(timer); reject(err); });
    server.on('exit', () => { clearTimeout(timer); reject(new Error('Server exited before listen: ' + stderr)); });
    server.stdout.on('data', chunk => {
      output += chunk;
      const ready = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (ready) {
        clearTimeout(timer);
        origin = ready[0];
        resolve();
      }
    });
  });
}

function shutdown() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.once('exit', code => {
      if (code === 0) resolve();
      else reject(new Error('Could not collect backend coverage. Server exit code: ' + code));
    });
    server.send('collect-v8-coverage');
  });
}

function expectStartupFailure(overrides, message) {
  const result = spawnSync(process.execPath, ['server.js'], {
    cwd: root, env: serverEnvironment(overrides), timeout: 10000, encoding: 'utf8', windowsHide: true
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, message);
}

function session() {
  return { cookie: '' };
}

async function request(url, { method = 'GET', body, rawBody, contentType, requestHeaders, as, status = 200, binary = false } = {}) {
  const headers = { ...requestHeaders };
  if (as?.cookie) headers.Cookie = as.cookie;
  if (contentType || body !== undefined) headers['Content-Type'] = contentType || 'application/json';
  const payload = rawBody ?? (body === undefined ? undefined : JSON.stringify(body));
  const response = await fetch(origin + url, { method, headers, body: payload, duplex: 'half' });
  const raw = binary ? Buffer.from(await response.arrayBuffer()) : await response.text();
  assert.equal(response.status, status, method + ' ' + url + ' returned ' + response.status + ' with ' + raw.slice(0, 500));
  const cookie = response.headers.get('set-cookie');
  if (cookie && as) as.cookie = cookie.split(';')[0];
  const value = response.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(raw) : raw;
  return { value, headers: response.headers };
}

async function test(name, check) {
  attempted += 1;
  await check();
  passed += 1;
  console.log('PASS ' + name);
}

function registration(role, email, location = place) {
  return { name: role === 'employer' ? 'Fixture Employer' : 'Fixture Employee', email, role, education: 'College',
    location, password, phone: '09171234567', idName: 'Synthetic fixture.png', idData: testPhoto };
}
const moderator = session();
const employer = session();
const employee = session();
const otherEmployer = session();
const fixtureJob = { title: 'Fixture Photo Assistant CAFÉ', category: 'Events', location: place, payType: 'package',
  pay: 1700, description: 'Help set up lights and signs for a synthetic test event.', schedule: 'Saturday at 9 AM',
  place: { name: 'Fixture Dahican Workshop', barangay: 'Dahican', purok: 'Purok 7', latitude: 6.942272,
    longitude: 126.274528, precision: 'pin' },
  publishKey: 'fixture-photo-assistant-key' };

async function pendingSubmission(id) {
  const { value: queue } = await request('/api/admin/users', { as: moderator });
  const account = queue.users.find(user => user.id === id);
  assert.ok(account);
  assert.equal(account.status, 'pending');
  assert.equal(typeof account.submissionId, 'string');
  assert.ok(account.submissionId);
  return account;
}

function decision(id, status, submissionId, expectedStatus = 200) {
  return request('/api/admin/users/' + id, {
    method: 'PATCH', body: { status, submissionId }, as: moderator, status: expectedStatus
  });
}

function verificationFile(id, submissionId) {
  const endpoint = '/api/admin/users/' + id + '/id';
  return submissionId ? endpoint + '?' + new URLSearchParams({ submissionId }) : endpoint;
}

function snapshots(db, jobId, employerId, employeeId, applicationId) {
  return {
    users: db.prepare('SELECT * FROM users WHERE id IN (?, ?) ORDER BY id').all(employerId, employeeId),
    job: db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId),
    application: db.prepare('SELECT * FROM applications WHERE id = ?').get(applicationId),
    messages: db.prepare('SELECT * FROM application_messages WHERE application_id = ? ORDER BY id').all(applicationId),
    reviews: db.prepare('SELECT * FROM reviews WHERE application_id = ? ORDER BY id').all(applicationId)
  };
}

async function main() {
  let sampleIds;
  let employerId;
  let employeeId;
  let otherEmployerId;
  let legacyApplicantId;
  let jobId;
  let applicationId;
  let cappedApplication;
  let privateChat;
  let legacySnapshot;
  let resetCode;
  let moderationReports;
  const newEmployerPassword = 'Synthetic_reset_test_79';
  const localAdministrator = session();
  const renamedAdmin = 'mati_admin';
  const rotatedPassword = 'new-fixture-admin-password';

  await start({ JOB_FINDER_LOCAL_ADMIN_PASSWORD: 'admin123' });
  await test('Fresh setup exposes Mati City and nine Mati samples', async () => {
    const { value: meta } = await request('/api/meta');
    assert.deepEqual(meta.locations, [place]);
    assert.ok(meta.categories.length >= 8);
    const { value: result } = await request('/api/jobs');
    assert.equal(result.jobs.length, 9);
    assert.ok(result.jobs.every(job => job.location === place && job.isSample));
    sampleIds = result.jobs.map(job => job.id).sort((a, b) => a - b);
    assert.equal(new Set(sampleIds).size, 9);
  });
  await test('Keyword, category, payment and location filters compose', async () => {
    const { value: combined } = await request('/api/jobs?' + new URLSearchParams({ q: 'barista', category: 'Food & Service', payType: 'daily', location: place }));
    assert.deepEqual(combined.jobs.map(job => job.title), ['Part-time Barista']);
    const { value: otherPay } = await request('/api/jobs?' + new URLSearchParams({ q: 'barista', payType: 'package' }));
    assert.deepEqual(otherPay.jobs, []);
    const { value: outside } = await request('/api/jobs?location=Lupon');
    assert.deepEqual(outside.jobs, []);
  });
  await test('Place lookup covers all Mati barangays, a Pujada Bay meeting point and purok labels', async () => {
    const { value: directory } = await request('/api/places');
    assert.equal(directory.barangays.length, 26);
    assert.deepEqual(directory.places, []);
    const lookup = async q => (await request('/api/places?' + new URLSearchParams({ q }))).value.places;
    const [bay] = await lookup('Pujada Bay');
    assert.match(bay.name, /Baywalk/);
    assert.equal(bay.precision, 'landmark');
    assert.equal(bay.barangay, 'Central');
    const [area] = await lookup('Purok 3, Brgy. Dahican, Mati City');
    assert.equal(area.barangay, 'Dahican');
    assert.equal(area.purok, 'Purok 3');
    assert.equal(area.precision, 'barangay');
    assert.ok((await lookup('Don ')).length > 1);
    assert.deepEqual(await lookup('Unknown precise address'), []);
    const { value } = await request('/api/jobs?q=Pujada+Bay');
    assert.ok(value.jobs.some(job => job.place?.name === bay.name && job.place.longitude === bay.longitude));
  });
  await test('Local admin username signs in with moderator access and rejects other usernames', async () => {
    const { value: meta } = await request('/api/meta');
    assert.equal(meta.localAdmin, true);
    const login = (credentials, status, as) => request('/api/login', { method: 'POST', body: credentials, status, as });
    await login({ username: 'administrator', password: 'admin123' }, 401);
    const wrong = await login({ username: 'admin', password: 'wrong-password' }, 401);
    assert.equal(wrong.value.attemptsRemaining, 2);
    const signedIn = await login({ username: ' ADMIN ', password: 'admin123' }, 200, localAdministrator);
    assert.equal(signedIn.value.user.role, 'admin');
    await request('/api/admin/users', { as: localAdministrator });
    await login({ email: signedIn.value.user.email, password: 'admin123' }, 401);
    await request('/api/register', {
      method: 'POST', body: registration('employee', signedIn.value.user.email), status: 400
    });
  });
  await test('Local admin can change username and password, and saved changes revoke other sessions', async () => {
    const patch = (body, status, as) => request('/api/admin/credentials', { method: 'PATCH', body, as, status });
    const login = (username, password, status, as) => request('/api/login', {
      method: 'POST', body: { username, password }, status, as
    });
    const credentials = { username: renamedAdmin, currentPassword: 'admin123' };
    await patch(credentials, 401);
    const emailModerator = session();
    await request('/api/login', { method: 'POST', body: { email: moderatorEmail, password }, as: emailModerator });
    await patch(credentials, 403, emailModerator);
    await patch({ ...credentials, username: 'invalid admin' }, 400, localAdministrator);
    await patch({ ...credentials, newPassword: 'short' }, 400, localAdministrator);
    await patch({ ...credentials, username: 'admin' }, 400, localAdministrator);
    const wrong = await patch({ ...credentials, currentPassword: 'wrong-password' }, 401, localAdministrator);
    assert.match(wrong.value.error, /Current password/);

    const secondSession = session();
    await login('admin', 'admin123', 200, secondSession);
    const changed = await patch({ ...credentials, username: ' MATI_ADMIN ' }, 200, localAdministrator);
    assert.equal(changed.value.user, null);
    assert.match(changed.headers.get('set-cookie'), /Max-Age=0/);
    assert.equal((await request('/api/me', { as: secondSession })).value.user, null);
    await login('admin', 'admin123', 401);

    const signedIn = await login(renamedAdmin, 'admin123', 200, localAdministrator);
    assert.equal(signedIn.value.user.adminUsername, renamedAdmin);
    await patch({ ...credentials, newPassword: rotatedPassword }, 200, localAdministrator);
    await login(renamedAdmin, 'admin123', 401);
    await login(renamedAdmin, rotatedPassword, 200, localAdministrator);
    assert.equal((await request('/api/me', { as: localAdministrator })).value.user.adminUsername, renamedAdmin);
  });
  await test('Malformed forms and over-limit bodies return controlled errors', async () => {
    const login = (rawBody, status, contentType = 'application/json') =>
      request('/api/login', { method: 'POST', rawBody, contentType, status });
    const wrongType = await login('{}', 415, 'text/plain');
    assert.match(wrongType.value.error, /as JSON/);
    const malformed = await login('{', 400);
    assert.match(malformed.value.error, /could not be read/);
    const invalidEmail = await request('/api/login', { method: 'POST', body: { email: 'invalid', password }, status: 400 });
    assert.match(invalidEmail.value.error, /valid email address/);

    const oversized = Buffer.alloc(4 * 1024 * 1024 + 8193, 32);
    const declared = await login(oversized, 413);
    assert.match(declared.value.error, /3 MB/);
    const streamed = new ReadableStream({
      start(controller) {
        controller.enqueue(oversized);
        controller.close();
      }
    });
    assert.equal((await login(streamed, 413)).value.error, declared.value.error);
  });
  await test('The server delivers the homepage and handles missing or unreadable assets', async () => {
    const homepage = await request('/');
    assert.match(homepage.headers.get('content-type'), /^text\/html/);
    assert.match(homepage.value, /BountyBai/);
    const missing = await request('/__test_missing_asset__.css', { status: 404 });
    assert.match(missing.value.error, /page could not be found/);
    const invalid = await request('/malformed-%zz.html', { status: 400 });
    assert.equal(invalid.value.error, 'This page link is invalid.');
    const invalidPage = await request('/malformed-%00.html', { status: 400, requestHeaders: { Accept: 'text/html' } });
    assert.match(invalidPage.value, /page link is invalid/);
    const missingPage = await request('/missing-page', { status: 404, requestHeaders: { Accept: 'text/html' } });
    assert.match(missingPage.headers.get('content-type'), /^text\/html/);
    assert.match(missingPage.value, /page could not be found/);
    assert.match(missingPage.value, /href="\/#jobs"/);
    const unavailable = await request('/' + brokenAsset, { status: 500 });
    assert.deepEqual(unavailable.value, { error: 'Something went wrong. Please try again.' });
    const unsupported = await request('/api/jobs/' + sampleIds[0] + '/id', { status: 404, requestHeaders: { Accept: 'text/html' } });
    assert.match(unsupported.value.error, /could not be found/);
    assert.equal((await request('/api/meta')).value.locations[0], place);
  });
  await test('The API rejects writes from outside the job finder', async () => {
    for (const requestHeaders of [{ Origin: 'http://outside-fixture.invalid' }, { 'Sec-Fetch-Site': 'cross-site' }]) {
      const { value } = await request('/api/register', {
        method: 'POST', body: registration('employee', employeeEmail), requestHeaders, status: 403
      });
      assert.equal(value.error, 'Send this request from the job finder.');
    }
  });

  await test('Registration rejects an out-of-area location', async () => {
    const { value } = await request('/api/register', { method: 'POST', body: registration('employer', 'other@fixture.invalid', legacyLocation), status: 400 });
    assert.match(value.error, /location/i);
  });
  await test('Registration validates name length and uploaded file bytes', async () => {
    const profile = registration('employee', 'validation@fixture.invalid');
    const attempt = body => request('/api/register', { method: 'POST', body, status: 400 });
    assert.match((await attempt({ ...profile, phone: undefined })).value.error, /phone number/i);
    assert.match((await attempt({ ...profile, phone: 'abc1234567' })).value.error, /phone number/i);
    assert.match((await attempt({ ...profile, name: 'A' })).value.error, /2 to 80 characters/);
    assert.match((await attempt({ ...profile, idData: 'data:image/png;base64,JVBERi0xLjQ=' })).value.error, /does not match its file type/);
  });
  await test('Both roles register in Mati and require moderator verification', async () => {
    const { value: enrolledEmployer } = await request('/api/register', { method: 'POST', body: registration('employer', employerEmail), as: employer, status: 201 });
    const { value: enrolledEmployee } = await request('/api/register', { method: 'POST', body: registration('employee', employeeEmail), as: employee, status: 201 });
    assert.equal(enrolledEmployer.user.status, 'pending');
    assert.equal(enrolledEmployee.user.status, 'pending');
    assert.equal(enrolledEmployee.user.location, place);
    assert.equal(enrolledEmployee.user.phone, '09171234567');
    assert.equal((await request('/api/me', { as: employee })).value.user.phone, '09171234567');
    employerId = enrolledEmployer.user.id;
    employeeId = enrolledEmployee.user.id;
    const secondEmployer = await request('/api/register', { method: 'POST', body: registration('employer', otherEmployerEmail), as: otherEmployer, status: 201 });
    otherEmployerId = secondEmployer.value.user.id;
    await request('/api/jobs', { method: 'POST', body: { ...fixtureJob, employerId }, as: employer, status: 403 });
    await request('/api/admin/users', { as: employer, status: 403 });
  });
  await test('Duplicate registration rolls back and the existing account remains usable', async () => {
    const duplicate = await request('/api/register', { method: 'POST', body: registration('employer', employerEmail), status: 409 });
    assert.match(duplicate.value.error, /already uses this email/);
    assert.equal((await request('/api/me', { as: employer })).value.user.id, employerId);
  });
  await test('Only moderators can read IDs and declined applicants can replace a removed ID', async () => {
    await request('/api/login', { method: 'POST', body: { email: moderatorEmail, password }, as: moderator });
    const queue = await request('/api/admin/users', { as: moderator });
    assert.ok(queue.value.users.every(user => !Object.hasOwn(user, 'password')));
    const original = await pendingSubmission(employeeId);
    assert.equal(original.idName, 'Synthetic fixture.png');
    const oldFile = verificationFile(employeeId, original.submissionId);
    await request(oldFile, { as: employee, status: 403 });
    const photo = await request(oldFile, { as: moderator, binary: true });
    assert.equal(photo.headers.get('content-type'), 'image/png');
    assert.match(photo.headers.get('content-disposition'), /^inline;/);
    assert.deepEqual(photo.value, Buffer.from(testPhoto.split(',')[1], 'base64'));

    const upload = (body, status) => request('/api/verification', { method: 'POST', body, as: employee, status });
    await upload({ idName: 'Still pending.png', idData: testPhoto }, 409);
    await decision(employeeId, 'rejected', original.submissionId);
    await request(oldFile, { as: moderator, status: 404 });

    const pdf = Buffer.from('%PDF-1.4\nSynthetic verification test document.');
    const replacement = await upload({ idName: 'Replacement.pdf', idData: 'data:application/pdf;base64,' + pdf.toString('base64') }, 200);
    assert.equal(replacement.value.user.status, 'pending');
    const current = await pendingSubmission(employeeId);
    assert.notEqual(current.submissionId, original.submissionId);
    assert.equal(current.idName, 'Replacement.pdf');
    await request(oldFile, { as: moderator, status: 409 });
    assert.equal((await decision(employeeId, 'approved', original.submissionId, 409)).value.reason, 'stale-submission');
    assert.equal((await decision(employeeId, 'approved', undefined, 409)).value.reason, 'stale-submission');
    assert.equal((await request('/api/me', { as: employee })).value.user.status, 'pending');
    const document = await request(verificationFile(employeeId, current.submissionId), { as: moderator, binary: true });
    assert.match(document.headers.get('content-disposition'), /^attachment; filename="verification-id\.pdf"$/);
    assert.match(document.headers.get('content-security-policy'), /sandbox/);
    assert.equal(document.headers.get('cache-control'), 'no-store');
    assert.deepEqual(document.value, pdf);
    assert.deepEqual((await request(verificationFile(employeeId), { as: moderator, binary: true })).value, pdf);
  });
  await test('Moderator approves Mati accounts', async () => {
    const { value } = await request('/api/login', { method: 'POST', body: { email: moderatorEmail, password }, as: moderator });
    assert.equal(value.user.role, 'admin');
    for (const id of [employerId, employeeId, otherEmployerId]) {
      const { submissionId } = await pendingSubmission(id);
      const result = await decision(id, 'approved', submissionId);
      assert.equal(result.value.user.status, 'approved');
      await decision(id, 'rejected', submissionId, 409);
    }
  });
  await test('Posting requires an approved employer and a Mati location', async () => {
    const draft = { ...fixtureJob, employerId };
    await request('/api/jobs', { method: 'POST', body: draft, as: employee, status: 403 });
    const { value: invalid } = await request('/api/jobs', { method: 'POST', body: { ...draft, location: legacyLocation }, as: employer, status: 400 });
    assert.match(invalid.error, /location/i);
    const invalidPay = await request('/api/jobs', { method: 'POST', body: { ...draft, pay: -1 }, as: employer, status: 400 });
    assert.match(invalidPay.value.error, /Enter pay between/);
  });
  await test('A draft opened as one employer cannot publish after the session changes', async () => {
    const draft = { ...fixtureJob, employerId };
    const switched = await request('/api/jobs', { method: 'POST', body: draft, as: otherEmployer, status: 409 });
    assert.equal(switched.value.reason, 'account-changed');
    await request('/api/jobs', { method: 'POST', body: { ...draft, employerId: undefined }, as: employer, status: 400 });
    for (const publishKey of [undefined, 'short']) {
      await request('/api/jobs', { method: 'POST', body: { ...draft, publishKey }, as: employer, status: 400 });
    }
    const { value } = await request('/api/jobs?q=fixture+photo');
    assert.deepEqual(value.jobs, []);
  });
  await test('Concurrent retries publish one listing and accented search finds it', async () => {
    const draft = { ...fixtureJob, employerId };
    const submit = (place, status) => request('/api/jobs', {
      method: 'POST', body: { ...draft, place }, as: employer, status
    });
    for (const invalid of [true, { ...draft.place, name: 'x' }, { ...draft.place, barangay: 'Lupon' },
      { ...draft.place, latitude: '6.94' }, { ...draft.place, latitude: 14.5995 },
      { ...draft.place, precision: 'landmark' }]) {
      await submit(invalid, 400);
    }
    const mismatch = await submit({ ...draft.place, barangay: 'Central' }, 400);
    assert.match(mismatch.value.error, /pin falls in Barangay Dahican/);
    const omittedBarangay = { ...draft.place };
    delete omittedBarangay.barangay;
    const [{ value }, retry] = await Promise.all([submit(omittedBarangay, 201), submit(draft.place, 201)]);
    jobId = value.job.id;
    assert.equal(retry.value.job.id, jobId);
    assert.equal(value.job.employerId, employerId);
    assert.equal(value.job.location, place);
    assert.equal(value.job.isSample, false);
    assert.deepEqual(value.job.place, fixtureJob.place);
    assert.deepEqual(retry.value.job.place, fixtureJob.place);
    await submit({ ...draft.place, purok: 'Purok 8' }, 409);
    for (const q of ['fixture photo', 'fixture photo assistant café', 'CAFE\u0301', 'Purok 7']) {
      const { value: matching } = await request('/api/jobs?' + new URLSearchParams({ q, category: draft.category }));
      assert.deepEqual(matching.jobs.map(job => job.id), [jobId]);
    }
  });
  await test('Employee applies to a live listing and sample listings stay informational', async () => {
    await request('/api/jobs/' + sampleIds[0] + '/apply', { method: 'POST', body: { message: 'Fixture' }, as: employee, status: 409 });
    const { value } = await request('/api/jobs/' + jobId + '/apply', { method: 'POST', body: { message: 'Available on Saturday.' }, as: employee, status: 201 });
    assert.equal(value.application.status, 'pending');
    applicationId = value.application.id;
    await request('/api/jobs/' + jobId + '/apply', { method: 'POST', body: { message: 'Duplicate fixture.' }, as: employee, status: 409 });
  });
  await test('The job owner can edit, close and reopen a listing until its last spot is filled', async () => {
    const { value: created } = await request('/api/jobs', { method: 'POST', as: employer, status: 201,
      body: { ...fixtureJob, title: 'Short contract near Baywalk', employerId, publishKey: 'fixture-capped-job-key', workersNeeded: 1 } });
    const endpoint = '/api/jobs/' + created.job.id;
    const patch = (body, status = 200, as = employer) => request(endpoint, { method: 'PATCH', body, status, as });
    const apply = status => request(endpoint + '/apply', { method: 'POST', body: {}, status, as: employee });
    const publiclyListed = async () => (await request('/api/jobs?q=Short+contract+near+Baywalk')).value.jobs.length > 0;
    await patch({ status: 'closed' }, 404, otherEmployer);
    await patch({ status: 'closed' }, 403, employee);
    await patch({ workersNeeded: 51 }, 400);
    await patch({ deadline: '2099-02-31' }, 400);
    const workplace = { ...fixtureJob.place, purok: 'Purok 8' };
    const { value: closed } = await patch({ status: 'closed', startDate: '2099-03-02', place: workplace });
    assert.equal(closed.job.startDate, '2099-03-02');
    assert.deepEqual(closed.job.place, workplace);
    assert.equal(closed.job.isAvailable, false);
    assert.equal(await publiclyListed(), false);
    const ownJobs = (await request('/api/jobs?mine=1', { as: employer })).value.jobs;
    assert.equal(ownJobs.find(job => job.id === created.job.id).status, 'closed');
    await apply(409);
    await patch({ status: 'open' });
    const { value: expired } = await patch({ deadline: '2000-01-01' });
    assert.equal(expired.job.status, 'open');
    assert.equal(await publiclyListed(), false);
    await apply(409);
    await patch({ status: 'open' }, 409);
    await patch({ deadline: '2099-03-01' });
    assert.equal(await publiclyListed(), true);
    ({ value: { application: cappedApplication } } = await apply(201));
    await request('/api/applications/' + cappedApplication.id, { method: 'PATCH', body: { status: 'accepted' }, as: employer });
    const { value: filled } = await request(endpoint);
    assert.equal(filled.job.status, 'closed');
    assert.equal(filled.job.workersAccepted, 1);
    assert.equal(await publiclyListed(), false);
    await patch({ status: 'open' }, 409);
    await apply(409);
  });
  await test('A pending application has a private chat for its verified employer and employee', async () => {
    privateChat = '/api/applications/' + applicationId + '/messages';
    const empty = await request(privateChat, { as: employee });
    assert.deepEqual(empty.value, { viewerId: employeeId, messages: [], hasOlder: false, blocked: false, chatRestricted: false });
    assert.equal(empty.headers.get('cache-control'), 'no-store');
    await request(privateChat, { status: 401 });
    await request(privateChat, { as: moderator, status: 403 });
    await request(privateChat, { as: otherEmployer, status: 404 });
    await request('/api/applications/999999/messages', { as: employee, status: 404 });
    await request(privateChat + '?before=invalid', { as: employer, status: 400 });
    await request(privateChat, { method: 'PATCH', body: {}, as: employee, status: 404 });

    const note = { senderId: employeeId, message: 'Where should I meet you in Dahican?', messageKey: 'fixture-chat-question' };
    const send = (body, as = employee, status = 201, requestHeaders) => request(privateChat, {
      method: 'POST', as, body, status, requestHeaders
    });
    await send(note, otherEmployer, 404);
    await send(note, moderator, 403);
    const switched = await send(note, employer, 409);
    assert.equal(switched.value.reason, 'account-changed');
    await send(note, employee, 403, { Origin: 'http://outside-fixture.invalid' });
    for (const message of ['  ', 'a'.repeat(1001)]) await send({ ...note, message }, employee, 400);
    await send({ ...note, messageKey: 'short' }, employee, 400);
    const [question, replay] = await Promise.all([send(note), send(note)]);
    assert.deepEqual(question.value.message, replay.value.message);
    assert.equal(question.value.message.senderId, employeeId);
    await send({ ...note, message: 'A different draft.' }, employee, 409);

    const reply = await send({
      senderId: employerId, message: 'Meet at the test café entrance.\nLook for the blue sign.', messageKey: 'fixture-chat-answer'
    }, employer);
    assert.equal(reply.value.message.senderId, employerId);
    assert.match(reply.value.message.createdAt, /Z$/);
    const participant = await request(privateChat, { as: employee });
    assert.deepEqual(participant.value.messages, [question.value.message, reply.value.message]);
    assert.equal((await request('/api/jobs/' + jobId)).value.application, null);
  });
  await test('Chat history pages through earlier messages in order', async () => {
    for (let index = 0; index < 50; index += 1) {
      await request(privateChat, {
        method: 'POST', as: employee, status: 201,
        body: { senderId: employeeId, message: 'Test follow-up ' + index, messageKey: 'fixture-history-' + index }
      });
    }
    const { value: latest } = await request(privateChat, { as: employer });
    assert.equal(latest.viewerId, employerId);
    assert.equal(latest.hasOlder, true);
    assert.equal(latest.messages.length, 50);
    assert.equal(latest.messages[49].message, 'Test follow-up 49');
    const { value: earlier } = await request(privateChat + '?before=' + latest.messages[0].id, { as: employer });
    assert.equal(earlier.hasOlder, false);
    assert.equal(earlier.messages.length, 2);
    assert.equal(earlier.messages[0].message, 'Where should I meet you in Dahican?');
    assert.ok(earlier.messages[1].id < latest.messages[0].id);
    const start = earlier.messages[0].id;
    const { value: newer } = await request(privateChat + '?after=' + start, { as: employee });
    assert.equal(newer.messages.length, 50);
    assert.equal(newer.messages[0].id, earlier.messages[1].id);
    const { value: remaining } = await request(privateChat + '?after=' + newer.messages.at(-1).id, { as: employee });
    assert.deepEqual(remaining.messages, [latest.messages.at(-1)]);
    await request(privateChat + `?after=${start}&before=${latest.messages.at(-1).id}`, { as: employee, status: 400 });
  });
  await test('Employer completes the job and both roles publish reviews', async () => {
    const endpoint = '/api/applications/' + applicationId;
    await request('/api/applications/987654/review', { method: 'POST', body: { rating: 5 }, as: employee, status: 404 });
    await request(endpoint + '/review', { method: 'POST', body: { rating: 5 }, as: employee, status: 409 });
    await request(endpoint, { method: 'PATCH', body: { status: 'accepted' }, as: employer });
    const { value: completed } = await request(endpoint, { method: 'PATCH', body: { status: 'completed' }, as: employer });
    assert.equal(completed.application.status, 'completed');
    assert.equal((await request('/api/jobs/' + jobId)).value.job.workersAccepted, 0);
    const invalidRating = await request(endpoint + '/review', { method: 'POST', body: { rating: 6 }, as: employee, status: 400 });
    assert.match(invalidRating.value.error, /rating from 1 to 5/);
    const { value: employeeReview } = await request(endpoint + '/review', { method: 'POST', body: { rating: 5, comment: 'Test employer feedback', jobRating: 4, jobComment: 'Test job feedback' }, as: employee, status: 201 });
    assert.equal(employeeReview.review.jobRating, 4);
    const { value: employerReview } = await request(endpoint + '/review', { method: 'POST', body: { rating: 5, comment: 'Test employee feedback' }, as: employer, status: 201 });
    assert.equal(employerReview.review.rating, 5);
    const { value: profile } = await request('/api/profiles/' + employerId);
    assert.equal(profile.reviews[0].comment, 'Test employer feedback');
  });

  await test('Profile edits publish bio and skills while phone stays private to an accepted counterpart', async () => {
    const edit = (body, as = employee, status = 200) => request('/api/me/profile', { method: 'PATCH', body, as, status });
    await edit({}, moderator, 403);
    await edit({ accountId: employerId }, employee, 409);
    await edit({ bio: 12 }, employee, 400);
    await edit({ phone: 'call me' }, employee, 400);
    const fields = { bio: 'Mati events assistant', skills: 'Lighting, setup', phone: '+63 917 123 4567' };
    assert.equal((await edit(fields)).value.user.phone, fields.phone);
    await edit({ bio: fields.bio });
    const endpoint = '/api/profiles/' + employeeId;
    const anonymous = (await request(endpoint)).value.user;
    assert.equal(anonymous.bio, fields.bio);
    assert.equal(anonymous.skills, fields.skills);
    assert.equal(anonymous.phone, undefined);
    assert.equal((await request(endpoint, { as: otherEmployer })).value.user.phone, undefined);
    assert.equal((await request(endpoint, { as: employer })).value.user.phone, fields.phone);
  });

  await test('A moderator issues a hashed code that expires in 30 minutes', async () => {
    const issue = (as, email, status) => request('/api/admin/password-resets', { method: 'POST', as, body: { email }, status });
    await issue(employee, otherEmployerEmail, 403);
    await issue(moderator, moderatorEmail, 404);
    const { value } = await issue(moderator, otherEmployerEmail, 201);
    assert.match(value.code, /^[a-f0-9]{24}$/);
    assert.ok(Math.abs(value.expiresAt - Date.now() - 30 * 60 * 1000) < 5000);
    const fixture = new DatabaseSync(databaseFile);
    try {
      const { code_hash: hash } = fixture.prepare('SELECT code_hash FROM password_resets WHERE user_id = ?').get(otherEmployerId);
      assert.match(hash, /^[a-f0-9]{64}$/);
      assert.notEqual(hash, value.code);
      fixture.prepare('UPDATE password_resets SET expires_at = 0 WHERE user_id = ?').run(otherEmployerId);
    } finally {
      fixture.close();
    }
    resetCode = value.code;
  });

  await test('A password reset rejects expired and reused codes and revokes the previous session', async () => {
    const reset = (code, status, password = newEmployerPassword) => request('/api/password-reset', {
      method: 'POST', body: { email: otherEmployerEmail, code, password }, status
    });
    await reset(resetCode, 400);
    await reset('invalid', 400);
    const { value: { code } } = await request('/api/admin/password-resets', {
      method: 'POST', as: moderator, body: { email: otherEmployerEmail }, status: 201
    });
    await reset(code, 400, 'short');
    assert.equal((await reset(code.toUpperCase(), 200)).value.reset, true);
    await reset(code, 400);
    assert.equal((await request('/api/me', { as: otherEmployer })).value.user, null);
    await request('/api/login', { method: 'POST', body: { email: otherEmployerEmail, password: newEmployerPassword }, as: otherEmployer });
  });

  await test('An employee can withdraw their accepted application while completed work keeps its status', async () => {
    const withdraw = (id, status) => request('/api/applications/' + id, {
      method: 'PATCH', body: { status: 'withdrawn' }, as: employee, status
    });
    await withdraw(applicationId, 409);
    const { value } = await withdraw(cappedApplication.id, 200);
    assert.equal(value.application.status, 'withdrawn');
    assert.equal((await request('/api/jobs/' + cappedApplication.jobId)).value.job.workersAccepted, 0);
    assert.equal((await request('/api/profiles/' + employeeId, { as: employer })).value.user.phone, undefined);
  });

  await test('A chat block prevents messages and future applications until the blocker removes it', async () => {
    const endpoint = `/api/applications/${applicationId}/block`;
    const change = (body, as = employer, status = 200) => request(endpoint, { method: 'PATCH', body, as, status });
    await change({ blocked: true }, otherEmployer, 404);
    await change({ blocked: true, blockerId: employeeId }, employer, 409);
    await change({ blocked: 'yes' }, employer, 400);
    assert.deepEqual((await change({ blocked: true, blockerId: employerId })).value, { blocked: true, chatRestricted: true });
    assert.equal((await change({ blocked: false }, employee)).value.chatRestricted, true);
    const { value: history } = await request(privateChat, { as: employee });
    assert.ok(history.chatRestricted && history.messages.length);
    assert.equal(history.blocked, false);
    await request(privateChat, { method: 'POST', as: employee, status: 403,
      body: { senderId: employeeId, message: 'Blocked message', messageKey: 'fixture-blocked-message' } });
    const job = '/api/jobs/' + cappedApplication.jobId;
    await request(job, { method: 'PATCH', as: employer, body: { status: 'open' } });
    await request(job + '/apply', { method: 'POST', as: employee, body: {}, status: 403 });
    assert.deepEqual((await change({ blocked: false })).value, { blocked: false, chatRestricted: false });
  });

  await test('An account can report a job, a public profile, and a message in its own chat', async () => {
    const create = (targetType, targetId, as, status) => request('/api/reports', {
      method: 'POST', body: { targetType, targetId, reason: 'Needs moderator review' }, as, status
    });
    const { value: { messages } } = await request(privateChat, { as: employer });
    const messageId = messages.at(-1).id;
    await create('message', messageId, otherEmployer, 404);
    await create('message', messageId, employee, 404);
    await create('job', 0, employee, 400);
    await create('job', cappedApplication.jobId, moderator, 403);
    moderationReports = [
      (await create('job', cappedApplication.jobId, employee, 201)).value.reportId,
      (await create('user', otherEmployerId, employee, 201)).value.reportId,
      (await create('message', messageId, employer, 201)).value.reportId
    ];
    await create('job', cappedApplication.jobId, employee, 409);
  });

  await test('Only moderators can list reports and see the reported message', async () => {
    await request('/api/admin/reports', { as: employee, status: 403 });
    const { value: { reports } } = await request('/api/admin/reports', { as: moderator });
    assert.deepEqual(reports.map(report => report.id), [...moderationReports].reverse());
    assert.equal(reports[0].targetLabel, 'Test follow-up 49');
    assert.equal(reports[0].status, 'pending');
  });

  await test('Firing and completion free single-worker slots and permit reopening', async () => {
    for (const finalStatus of ['fired', 'completed']) {
      const { value: { job } } = await request('/api/jobs', { method: 'POST', body: { ...fixtureJob, title: 'Lifecycle fixture', publishKey: 'fixture-lifecycle-job-key-' + finalStatus, employerId, workersNeeded: 1 }, as: employer, status: 201 });
      const endpoint = '/api/jobs/' + job.id;
      const { value: { application } } = await request(endpoint + '/apply', { method: 'POST', body: {}, as: employee, status: 201 });
      const patch = (status, as = employer, expected = 200) => request('/api/applications/' + application.id, { method: 'PATCH', body: { status }, as, status: expected });
      await patch('fired', employer, 409);
      await patch('accepted');
      await patch('fired', employee, 400);
      await patch('fired', otherEmployer, 404);
      assert.equal((await request(endpoint)).value.job.workersAccepted, 1);
      assert.equal((await patch(finalStatus)).value.application.status, finalStatus);
      assert.equal((await request(endpoint)).value.job.workersAccepted, 0);
      const reopened = (await request(endpoint, { method: 'PATCH', body: { status: 'open' }, as: employer })).value.job;
      assert.equal(reopened.isAvailable, true);
      assert.equal(reopened.workersAccepted, 0);
      await patch('accepted', employer, 409);
      await request(endpoint, { method: 'PATCH', body: { status: 'closed' }, as: employer });
    }
  });
  await test('Moderation actions resolve reports, remove a listing, and suspend an account', async () => {
    const [jobReport, userReport, messageReport] = moderationReports;
    const moderate = (id, action, status = 200) => request(`/api/admin/reports/${id}`, {
      method: 'PATCH', body: { action }, as: moderator, status
    });
    await moderate(999999, 'resolve', 404);
    await moderate(messageReport, 'remove_job', 400);
    await moderate(messageReport, 'resolve');
    await moderate(messageReport, 'resolve', 409);
    await moderate(jobReport, 'remove_job');
    await request('/api/jobs/' + cappedApplication.jobId, { status: 404 });
    await moderate(userReport, 'suspend_user');
    assert.equal((await request('/api/me', { as: otherEmployer })).value.user, null);
    await request('/api/profiles/' + otherEmployerId, { status: 404 });
    await request('/api/login', { method: 'POST', body: { email: otherEmployerEmail, password: newEmployerPassword }, status: 403 });
  });
  await test('Repeated failed sign-in returns the existing lockout', async () => {
    for (const status of [401, 401, 429]) {
      const { value, headers } = await request('/api/login', { method: 'POST', body: { email: 'lockout@fixture.invalid', password: 'wrongpassword' }, status });
      if (status === 429) {
        assert.equal(value.retryAfter, 600);
        assert.equal(headers.get('retry-after'), '600');
      }
    }
    const blocked = await request('/api/login', { method: 'POST', body: { email: 'lockout@fixture.invalid', password }, status: 429 });
    assert.ok(blocked.value.retryAfter > 0 && blocked.value.retryAfter <= 600);
  });
  await test('Signing out clears the cookie and invalidates the previous session', async () => {
    const login = session();
    await request('/api/login', { method: 'POST', body: { email: employeeEmail, password }, as: login });
    const oldSession = { ...login };
    const signOut = await request('/api/logout', { method: 'POST', as: login });
    assert.equal(signOut.value.user, null);
    assert.match(signOut.headers.get('set-cookie'), /Max-Age=0/);
    assert.equal((await request('/api/me', { as: oldSession })).value.user, null);
  });

  await test('Recent or unresolved job reports prevent applying only for the reporter', async () => {
    const { value: { job } } = await request('/api/jobs', { method: 'POST', body: { ...fixtureJob, title: 'Report restriction fixture', publishKey: 'fixture-report-restriction-key', employerId }, as: employer, status: 201 });
    const endpoint = '/api/jobs/' + job.id;
    const report = await request('/api/reports', { method: 'POST', body: { targetType: 'job', targetId: job.id, reason: 'Test restriction' }, as: employee, status: 201 });
    assert.equal((await request(endpoint, { as: employee })).value.reportRestricted, true);
    assert.equal((await request(endpoint)).value.reportRestricted, false);
    const apply = status => request(endpoint + '/apply', { method: 'POST', body: {}, as: employee, status });
    assert.match((await apply(409)).value.error, /recently reported/);
    await request('/api/admin/reports/' + report.value.reportId, { method: 'PATCH', body: { action: 'resolve' }, as: moderator });
    await apply(409);
    const fixture = new DatabaseSync(databaseFile);
    fixture.prepare('UPDATE reports SET created_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', report.value.reportId);
    fixture.close();
    assert.equal((await request(endpoint, { as: employee })).value.reportRestricted, false);
    await apply(201);
    await request(endpoint, { method: 'PATCH', body: { status: 'closed' }, as: employer });
  });

  const legacyEnrollment = await request('/api/register', { method: 'POST', body: registration('employee', legacyApplicantEmail), status: 201 });
  legacyApplicantId = legacyEnrollment.value.user.id;
  await request(privateChat, { as: { cookie: legacyEnrollment.headers.get('set-cookie').split(';')[0] }, status: 403 });
  await shutdown();
  await start();
  await test('Private chat history survives restarting the server', async () => {
    const { value } = await request(privateChat, { as: employer });
    assert.equal(value.messages.at(-1).message, 'Test follow-up 49');
    assert.equal(value.hasOlder, true);
  });
  await test('Disabling local admin closes its sign-in option and its existing sessions', async () => {
    assert.equal((await request('/api/meta')).value.localAdmin, false);
    await request('/api/login', { method: 'POST', body: { username: renamedAdmin, password: rotatedPassword }, status: 401 });
    assert.equal((await request('/api/me', { as: localAdministrator })).value.user, null);
  });
  await test('A publish retry after a restart returns the same listing and rejects edited content', async () => {
    const draft = { ...fixtureJob, employerId };
    const retry = await request('/api/jobs', { method: 'POST', body: draft, as: employer, status: 201 });
    assert.equal(retry.value.job.id, jobId);
    const edited = await request('/api/jobs', { method: 'POST', body: { ...draft, description: 'A different listing description.' }, as: employer, status: 409 });
    assert.equal(edited.value.reason, 'publish-conflict');
    const { value } = await request('/api/jobs?q=fixture+photo');
    assert.deepEqual(value.jobs.map(job => job.id), [jobId]);
    assert.equal(value.jobs[0].description, draft.description);
    assert.deepEqual(value.jobs[0].place, draft.place);
  });

  await test('Saved pins with a location conflict are flagged without rewriting their data', async () => {
    const fixture = new DatabaseSync(databaseFile);
    const original = fixtureJob.place;
    const update = fixture.prepare('UPDATE job_places SET barangay = ?, latitude = ? WHERE job_id = ?');
    const get = fixture.prepare('SELECT barangay, latitude FROM job_places WHERE job_id = ?');
    try {
      for (const [barangay, latitude, conflict] of [
        ['Central', original.latitude, true], [original.barangay, 14.5995, true], ['', original.latitude, undefined]
      ]) {
        update.run(barangay, latitude, jobId);
        const { value } = await request('/api/jobs/' + jobId);
        assert.equal(value.job.place.conflict, conflict);
        assert.deepEqual({ ...get.get(jobId) }, { barangay, latitude });
      }
    } finally {
      update.run(original.barangay, original.latitude, jobId);
      fixture.close();
    }
  });

  await shutdown();
  const fixture = new DatabaseSync(databaseFile);
  fixture.exec(`PRAGMA foreign_keys = OFF;
    BEGIN;
    CREATE TABLE applications_v4 (
      id INTEGER PRIMARY KEY,
      job_id INTEGER NOT NULL REFERENCES jobs(id),
      employee_id INTEGER NOT NULL REFERENCES users(id),
      message TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'completed')),
      created_at TEXT NOT NULL,
      UNIQUE (job_id, employee_id)
    );
    INSERT INTO applications_v4
      SELECT id, job_id, employee_id, message,
        CASE WHEN status IN ('withdrawn', 'fired') THEN 'pending' ELSE status END, created_at FROM applications;
    DROP TABLE applications;
    ALTER TABLE applications_v4 RENAME TO applications;
    CREATE INDEX applications_employee ON applications(employee_id);
    ALTER TABLE verification_ids DROP COLUMN submission_id;
    DROP INDEX jobs_publish_key;
    ALTER TABLE jobs DROP COLUMN publish_key;
    COMMIT;
    PRAGMA foreign_keys = ON;`);
  assert.deepEqual(fixture.prepare('PRAGMA foreign_key_check').all(), []);
  fixture.prepare('UPDATE jobs SET location = ? WHERE id = ?').run(legacyLocation, jobId);
  fixture.prepare('DELETE FROM job_places WHERE job_id = ?').run(jobId);
  fixture.prepare('UPDATE users SET location = ? WHERE id = ?').run(legacyLocation, employerId);
  fixture.prepare('UPDATE jobs SET location = ?, description = ? WHERE id = ?').run('Baganga', 'Old provincial sample fixture', sampleIds[0]);
  legacySnapshot = snapshots(fixture, jobId, employerId, employeeId, applicationId);
  legacySnapshot.job.publish_key = null;
  fixture.close();
  await start({ JOB_FINDER_LOCAL_ADMIN_PASSWORD: 'admin123' });

  await test('Restart keeps the updated local admin credentials', async () => {
    const adminAfterRestart = session();
    const login = (username, password, status) => request('/api/login', {
      method: 'POST', body: { username, password }, status, as: adminAfterRestart
    });
    await login('admin', 'admin123', 401);
    const { value } = await login(renamedAdmin, rotatedPassword, 200);
    assert.equal(value.user.adminUsername, renamedAdmin);
    await request('/api/admin/users', { as: adminAfterRestart });
  });

  let migratedSubmissionId;
  await test('A pending ID from the legacy schema receives a review token with the original bytes', async () => {
    const record = await pendingSubmission(legacyApplicantId);
    migratedSubmissionId = record.submissionId;
    assert.equal(record.idName, 'Synthetic fixture.png');
    const photo = await request(verificationFile(legacyApplicantId, migratedSubmissionId), { as: moderator, binary: true });
    assert.deepEqual(photo.value, Buffer.from(testPhoto.split(',')[1], 'base64'));
  });

  await test('Restart refreshes old sample locations in place and excludes the legacy live job from browsing', async () => {
    const { value } = await request('/api/jobs');
    assert.equal(value.jobs.length, 9);
    assert.deepEqual(value.jobs.map(job => job.id).sort((a, b) => a - b), sampleIds);
    assert.ok(value.jobs.every(job => job.isSample && job.location === place));
    assert.ok(value.jobs.every(job => job.description !== 'Old provincial sample fixture'));
  });
  await test('Legacy detail route, accounts, application and reviews remain readable', async () => {
    const { value: detail } = await request('/api/jobs/' + jobId, { as: employee });
    assert.equal(detail.job.location, legacyLocation);
    assert.equal(detail.job.isSample, false);
    assert.equal(detail.application.status, 'completed');
    assert.equal(detail.reviews[0].jobComment, 'Test job feedback');
    const { value: profile } = await request('/api/profiles/' + employerId);
    assert.equal(profile.user.location, legacyLocation);
    assert.equal(profile.jobs[0].id, jobId);
    const { value: history } = await request('/api/applications', { as: employer });
    assert.ok(history.applications.some(application => application.id === applicationId && application.reviewed));
  });
  await shutdown();
  await start();
  await test('Second startup is idempotent and original live records are byte-for-byte equivalent by column', async () => {
    const { value } = await request('/api/jobs');
    assert.equal(value.jobs.length, 9);
    assert.deepEqual(value.jobs.map(job => job.id).sort((a, b) => a - b), sampleIds);
    assert.equal((await pendingSubmission(legacyApplicantId)).submissionId, migratedSubmissionId);
    const finalDb = new DatabaseSync(databaseFile, { readOnly: true });
    try {
      assert.deepEqual(snapshots(finalDb, jobId, employerId, employeeId, applicationId), legacySnapshot);
      assert.deepEqual(finalDb.prepare('PRAGMA foreign_key_check').all(), []);
      assert.equal(finalDb.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally {
      finalDb.close();
    }
  });

  await shutdown();
  await test('Unsafe storage paths and invalid moderator setup fail on startup', () => {
    expectStartupFailure({ JOB_FINDER_DATA_DIR: path.join(root, 'public') }, /must be outside the public folder/);
    expectStartupFailure({ JOB_FINDER_ADMIN_PASSWORD: 'short' }, /password with 8 to 128 characters/);
    expectStartupFailure({ JOB_FINDER_ADMIN_EMAIL: employerEmail }, /belongs to an existing account/);
    expectStartupFailure({ JOB_FINDER_ADMIN_EMAIL: 'admin-login@local.bountybai.invalid' }, /Choose a different email/);
  });
  await test('Deployment requires Wampserver settings and rejects an invalid database port', () => {
    expectStartupFailure({ NODE_ENV: 'production' }, /Set MYSQL_HOST/);
    for (const port of ['invalid', '0', '65536', '3306.5', '-1', '1e3']) {
      expectStartupFailure({ MYSQL_HOST: '127.0.0.1', MYSQL_PORT: port }, /MYSQL_PORT/);
    }
  });
  await test('A failed sample refresh rolls back every preceding sample change', () => {
    const fixture = new DatabaseSync(databaseFile);
    try {
      fixture.prepare('UPDATE jobs SET location = ? WHERE id = ?').run(legacyLocation, sampleIds[0]);
      fixture.exec(`CREATE TRIGGER fail_sample_refresh BEFORE UPDATE ON jobs
        WHEN OLD.id = ${sampleIds[1]} BEGIN SELECT RAISE(ABORT, 'fixture rejects sample refresh'); END;`);
      expectStartupFailure({}, /fixture rejects sample refresh/);
      assert.equal(fixture.prepare('SELECT location FROM jobs WHERE id = ?').get(sampleIds[0]).location, legacyLocation);
      assert.equal(fixture.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally {
      fixture.close();
    }
  });
}

main().catch(error => {
  console.error('FAIL ' + error.stack);
  process.exitCode = 1;
}).finally(async () => {
  await shutdown();
  const resolved = path.resolve(dataDir);
  if (path.dirname(resolved) === path.resolve(os.tmpdir()) && path.basename(resolved).startsWith('bountybai-mati-api-')) {
    fs.rmSync(resolved, { recursive: true, force: true });
  }
  console.log('Checks: ' + passed + '/' + attempted + ' passed');
  console.log('Backend coverage: ' + coverageDir);
});
