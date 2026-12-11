const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { randomBytes, scryptSync } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const mysql = require('mysql2/promise');
const { connectMysql } = require('../db/mysql');

const root = path.resolve(__dirname, '..');
const bin = process.argv[2];
const host = '127.0.0.1';
const password = 'Wamp_fixture_706';
const adminEmail = 'wamp-admin@fixture.invalid';
const localAdminEmail = 'admin-login@local.bountybai.invalid';
const legacyLocalPassword = 'Wamp_legacy_admin_706';
const changedUsername = 'wamp-local-admin';
const changedPassword = 'Wamp_changed_admin_804';
const location = 'City of Mati';
const photo = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/er0v0AAAAAASUVORK5CYII=';
let origin;
let app;
let database;
let mysqlProcess;
let workDir;
let passed = 0;

async function check(name, work) {
  await work();
  passed += 1;
  console.log(`PASS ${name}`);
}

async function localPort() {
  const socket = net.createServer().listen(0, host);
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}

async function startMariaDb() {
  const data = path.join(workDir, 'db');
  const config = {
    host, port: await localPort(), user: 'root', password: randomBytes(24).toString('hex'), connectTimeout: 1000
  };
  const init = spawnSync(path.join(bin, 'mariadb-install-db.exe'), [
    `--datadir=${data}`, `--password=${config.password}`, `--port=${config.port}`
  ], { windowsHide: true, encoding: 'utf8', timeout: 20000 });
  assert.ifError(init.error);
  assert.equal(init.status, 0, `Could not initialize temporary MariaDB. ${init.stderr}`);

  const log = path.join(workDir, 'mariadb.log');
  mysqlProcess = spawn(path.join(bin, 'mariadbd.exe'), [
    '--no-defaults', `--datadir=${data}`, `--port=${config.port}`, `--bind-address=${host}`, `--log-error=${log}`
  ], { windowsHide: true, stdio: 'ignore' });
  let startupError;
  mysqlProcess.on('error', error => { startupError = error; });
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (startupError) throw startupError;
    if (mysqlProcess.exitCode !== null) throw new Error(fs.readFileSync(log, 'utf8'));
    try {
      database = await mysql.createConnection({ ...config, multipleStatements: true });
      return config;
    } catch (error) {
      if (error.code !== 'ECONNREFUSED') throw error;
      await delay(250);
    }
  }
  throw new Error('Temporary MariaDB did not start.');
}

async function startApp(config) {
  app = spawn(process.execPath, ['--require', path.join(__dirname, 'coverage-preload.cjs'), 'server.js'], {
    cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: {
      ...process.env, HOST: host, PORT: '0', NODE_ENV: 'test',
      MYSQL_HOST: host, MYSQL_PORT: String(config.port), MYSQL_USER: config.user, MYSQL_PASSWORD: config.password,
      MYSQL_DATABASE: 'bountybai', JOB_FINDER_ADMIN_EMAIL: adminEmail, JOB_FINDER_ADMIN_PASSWORD: password,
      JOB_FINDER_LOCAL_ADMIN_PASSWORD: password,
      JOB_FINDER_SECURE_COOKIE: '0', NODE_V8_COVERAGE: process.env.BOUNTYBAI_COVERAGE_DIR || ''
    }
  });

  let errors = '';
  app.stderr.on('data', data => { errors += data; });
  let output = '';
  for await (const data of app.stdout) {
    output += data;
    const address = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    if (address) {
      origin = address;
      return;
    }
  }
  throw new Error(`BountyBai failed to start on temporary MariaDB. ${errors}`);
}

async function stopApp() {
  if (!app || app.exitCode !== null || app.signalCode !== null) return;
  const done = once(app, 'exit');
  app.send('collect-v8-coverage');
  assert.equal((await done)[0], 0);
}

async function request(url, status, { method = 'GET', body, as, binary = false } = {}) {
  const headers = {};
  if (as?.cookie) headers.Cookie = as.cookie;
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(origin + url, {
    method, headers, body: body && JSON.stringify(body), signal: AbortSignal.timeout(5000)
  });
  const result = binary ? Buffer.from(await response.arrayBuffer()) : await response.json();
  assert.equal(response.status, status, `${method} ${url} ${JSON.stringify(result).slice(0, 400)}`);
  const cookie = response.headers.get('set-cookie');
  if (as && cookie) as.cookie = cookie.split(';')[0];
  return result;
}

function login(email, as, status = 200, suppliedPassword = password) {
  return request('/api/login', status, { method: 'POST', body: { email, password: suppliedPassword }, as });
}

function loginLocal(username, password, as, status = 200) {
  return request('/api/login', status, { method: 'POST', body: { username, password }, as });
}

function register({ email, role, session }, status = 201) {
  return request('/api/register', status, {
    method: 'POST', as: session, body: {
      name: `WAMP ${role}`, role, email, password, phone: '09171234567', location, education: 'College',
      idName: 'Temporary fixture.png', idData: `data:image/png;base64,${photo}`
    }
  });
}

async function main() {
  assert.ok(bin, 'Pass the bin folder from a portable MariaDB Windows archive to tests/wamp.cjs.');
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bountybai-wamp-test-'));
  const config = await startMariaDb();
  const connection = { ...config, database: 'bountybai' };
  const sql = fs.readFileSync(path.join(root, 'wamp', 'bountybai.sql'), 'utf8');
  await check('Uninitialized and denied WAMP connections report setup errors', async () => {
    await assert.rejects(connectMysql(connection), /Paste wamp\/bountybai.sql/);
    await assert.rejects(connectMysql({ ...connection, password: 'incorrect' }), /WAMP denied database access/);
  });
  await check('Pasting the WAMP migration twice creates a fresh schema with all fourteen tables', async () => {
    const freshSchema = sql.replaceAll(/\bbountybai\b/g, 'bountybai_fresh_fixture');
    await database.query(freshSchema);
    const [results] = await database.query(freshSchema);
    assert.deepEqual(results.at(-1), [{ database_name: 'bountybai_fresh_fixture', schema_version: 6 }]);
    const [versions] = await database.query('SELECT version FROM bountybai_fresh_fixture.schema_version');
    const [tables] = await database.query('SHOW TABLES FROM bountybai_fresh_fixture');
    assert.deepEqual(versions.map(row => row.version), [6]);
    assert.equal(tables.length, 14);
  });
  await check('The WAMP migration upgrades version 3 while preserving accounts, jobs, and applications', async () => {
    const legacyBoundary = sql.indexOf('CREATE TABLE IF NOT EXISTS application_messages');
    assert.ok(legacyBoundary > 0);
    await database.query(sql.slice(0, legacyBoundary));
    await database.query(`
      CREATE TABLE schema_version (version INT NOT NULL PRIMARY KEY);
      INSERT INTO schema_version VALUES (3);
    `);
    const salt = randomBytes(16).toString('hex');
    const legacyHash = `${salt}:${scryptSync(legacyLocalPassword, salt, 64).toString('hex')}`;
    const createdAt = new Date().toISOString();
    const [added] = await database.query(`
      INSERT INTO users (name, email, password, role, education, location, status, created_at)
      VALUES ('Moderator', ?, ?, 'admin', '', '', 'approved', ?)
    `, [localAdminEmail, legacyHash, createdAt]);
    await database.query(`
      INSERT INTO users (name, email, role, education, location, status, created_at) VALUES
        ('Legacy employer', 'legacy-employer@fixture.invalid', 'employer', 'College', ?, 'approved', ?),
        ('Legacy employee', 'legacy-employee@fixture.invalid', 'employee', 'College', ?, 'approved', ?);
      INSERT INTO jobs (employer_id, title, category, location, pay_type, pay, description, schedule, created_at)
        SELECT id, 'Legacy fixture job', 'Events', 'Unlisted migration fixture', 'daily', 600, 'Original description', 'Monday', ?
        FROM users WHERE email = 'legacy-employer@fixture.invalid';
      INSERT INTO applications (job_id, employee_id, message, status, created_at)
        SELECT jobs.id, users.id, 'Original application', 'accepted', ?
        FROM jobs CROSS JOIN users WHERE jobs.title = 'Legacy fixture job' AND users.email = 'legacy-employee@fixture.invalid';
    `, [location, createdAt, location, createdAt, createdAt, createdAt]);
    await assert.rejects(connectMysql(connection), /Paste wamp\/bountybai.sql/);
    await database.query(sql);
    await database.query(sql);
    const [versions] = await database.query('SELECT version FROM schema_version ORDER BY version');
    const [rows] = await database.query('SELECT id, password, bio, skills, phone, suspended FROM users WHERE email = ?', [localAdminEmail]);
    const [jobs] = await database.query(`SELECT description, jobs.status, workers_needed, start_date, deadline,
      applications.status AS application_status, message
      FROM jobs JOIN applications ON applications.job_id = jobs.id WHERE jobs.title = 'Legacy fixture job'`);
    assert.deepEqual(versions.map(row => row.version), [3, 6]);
    assert.deepEqual(rows, [{ id: added.insertId, password: legacyHash, bio: '', skills: '', phone: '', suspended: 0 }]);
    assert.deepEqual(jobs, [{ description: 'Original description', status: 'open', workers_needed: 50,
      start_date: null, deadline: null, application_status: 'accepted', message: 'Original application' }]);
  });
  await check('WAMP transactions roll back writes and release named locks', async () => {
    const db = await connectMysql(connection);
    const email = 'rollback@fixture.invalid';
    try {
      await assert.rejects(db.transaction(async tx => {
        await tx.lock(email);
        await tx.lock(email);
        await tx.run('INSERT INTO login_attempts VALUES (?, 1, 1)', email);
        throw new Error('rollback fixture');
      }), /rollback fixture/);
      assert.equal(await db.get('SELECT * FROM login_attempts WHERE email = ?', email), undefined);
      const key = await db.transaction(async tx => {
        await tx.lock(email);
        return (await tx.get('SELECT 1 AS acquired')).acquired;
      });
      assert.equal(key, 1);
    } finally {
      await db.close();
    }
  });

  await startApp(config);
  const admin = {};
  const employer = { email: 'wamp-employer@fixture.invalid', role: 'employer', session: {} };
  const employee = { email: 'wamp-employee@fixture.invalid', role: 'employee', session: {} };
  const draft = {
    title: 'WAMP Café Assistant', category: 'Events', location, payType: 'package', pay: 1700.35,
    description: 'Synthetic café assistance role for the WAMP test.', schedule: 'Saturday', publishKey: 'WAMP-publication-fixture'
  };
  const publish = () => request('/api/jobs', 201, { method: 'POST', body: draft, as: employer.session });
  let jobId;
  let chatPath;
  let chatHistory;
  await check('The migrated local admin can change credentials and revoke its other sessions', async () => {
    const local = {};
    const otherSession = {};
    assert.equal((await loginLocal('admin', legacyLocalPassword, local)).user.adminUsername, 'admin');
    await loginLocal('admin', legacyLocalPassword, otherSession);
    const result = await request('/api/admin/credentials', 200, {
      method: 'PATCH', as: local,
      body: { username: changedUsername, currentPassword: legacyLocalPassword, newPassword: changedPassword }
    });
    assert.equal(result.user, null);
    assert.equal((await request('/api/me', 200, { as: otherSession })).user, null);
    await loginLocal('admin', legacyLocalPassword, {}, 401);
    assert.equal((await loginLocal(changedUsername, changedPassword, {})).user.adminUsername, changedUsername);
  });
  await check('Seeded Mati jobs, account registration, ID downloads and approvals', async () => {
    assert.equal((await request('/api/jobs', 200)).jobs.length, 9);
    assert.equal((await login(adminEmail, admin)).user.role, 'admin');
    for (const account of [employer, employee]) {
      const { user } = await register(account);
      account.id = user.id;
      assert.equal(user.status, 'pending');
      assert.ok(Number.isSafeInteger(user.id));
      await register({ ...account, email: account.email.toUpperCase(), session: {} }, 409);
      const { users } = await request('/api/admin/users', 200, { as: admin });
      const submissionId = users.find(entry => entry.id === user.id).submissionId;
      const endpoint = `/api/admin/users/${user.id}`;
      const document = await request(`${endpoint}/id?submissionId=${submissionId}`, 200, { as: admin, binary: true });
      assert.deepEqual(document, Buffer.from(photo, 'base64'));
      const approved = await request(endpoint, 200, { method: 'PATCH', body: { status: 'approved', submissionId }, as: admin });
      assert.equal(approved.user.status, 'approved');
    }
  });
  await check('Concurrent posting retries preserve the listing, Mati job pin, decimal pay and accented search', async () => {
    draft.employerId = employer.id;
    draft.place = (await request('/api/places?q=Pujada+Bay', 200)).places[0];
    assert.match(draft.place.name, /Pujada Bay/);
    const posted = await Promise.all([publish(), publish()]);
    jobId = posted[0].job.id;
    assert.equal(posted[1].job.id, jobId);
    assert.equal(posted[0].job.pay, 1700.35);
    assert.deepEqual(posted[0].job.place, draft.place);
    assert.deepEqual(posted[1].job.place, draft.place);
    const query = new URLSearchParams({ q: 'CAFE\u0301 assistant', payType: 'package', category: 'Events' });
    assert.deepEqual((await request(`/api/jobs?${query}`, 200)).jobs.map(job => job.id), [jobId]);
  });
  await check('Application, completion and two-sided feedback enforce duplicate protection', async () => {
    const apply = status => request(`/api/jobs/${jobId}/apply`, status, {
      method: 'POST', as: employee.session, body: { message: 'Available Saturday.' }
    });
    const { application } = await apply(201);
    await apply(409);
    const endpoint = `/api/applications/${application.id}`;
    chatPath = `${endpoint}/messages`;
    for (const status of ['accepted', 'completed']) {
      await request(endpoint, 200, { method: 'PATCH', as: employer.session, body: { status } });
    }
    const review = (account, body, status) => request(`${endpoint}/review`, status, {
      method: 'POST', as: account.session, body
    });
    const feedback = { rating: 5, comment: 'Employer feedback', jobRating: 4, jobComment: 'Job feedback' };
    await review(employee, feedback, 201);
    await review(employee, feedback, 409);
    await review(employer, { rating: 4, comment: 'Employee feedback' }, 201);
    assert.equal((await request(`/api/profiles/${employer.id}`, 200)).reviews[0].comment, feedback.comment);
  });
  await check('The employer and employee can exchange private messages on their application', async () => {
    const history = account => request(chatPath, 200, { as: account.session });
    const openChat = { hasOlder: false, blocked: false, chatRestricted: false };
    const send = (account, message, messageKey) => request(chatPath, 201, {
      method: 'POST', as: account.session, body: { senderId: account.id, message, messageKey }
    });
    assert.deepEqual(await history(employee), { viewerId: employee.id, messages: [], ...openChat });
    const question = await send(employee, 'Asa ta magkita? 🗺️', 'wamp-chat-question-key');
    assert.deepEqual(await send(employee, 'Asa ta magkita? 🗺️', 'wamp-chat-question-key'), question);
    const answer = await send(employer, 'Please meet at the Baywalk\nnear the main entrance.', 'wamp-chat-answer-key');
    assert.equal(question.message.senderId, employee.id);
    assert.equal(question.message.senderName, 'WAMP employee');
    assert.equal(answer.message.senderId, employer.id);
    assert.equal(answer.message.senderName, 'WAMP employer');
    chatHistory = [question.message, answer.message];
    assert.ok(chatHistory.every(item => Number.isSafeInteger(item.id) && new Date(item.createdAt).toISOString() === item.createdAt));
    assert.deepEqual(await history(employer), { viewerId: employer.id, messages: chatHistory, ...openChat });
    assert.deepEqual(await history(employee), { viewerId: employee.id, messages: chatHistory, ...openChat });
    await request(chatPath, 401);
    await request(chatPath, 403, { as: admin });
    assert.deepEqual(await request(`${chatPath}?before=${answer.message.id}`, 200, { as: employee.session }),
      { viewerId: employee.id, messages: [question.message], ...openChat });
    assert.deepEqual(await request(`${chatPath}?after=${question.message.id}`, 200, { as: employee.session }),
      { viewerId: employee.id, messages: [answer.message], ...openChat });
  });
  await check('Concurrent sign-in failures share one lockout across email casing', async () => {
    const responses = await Promise.all([employee.email, employee.email.toUpperCase(), employee.email].map(email =>
      fetch(origin + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'wrong_password' }), signal: AbortSignal.timeout(5000) })
    ));
    assert.deepEqual(responses.map(value => value.status).sort(), [401, 401, 429]);
    await Promise.all(responses.map(value => value.text()));
    await login(employee.email, {}, 429);
  });
  await check('A restart preserves sessions, listings, chats and ratings without duplicating samples', async () => {
    await stopApp();
    await startApp(config);
    await loginLocal('admin', legacyLocalPassword, {}, 401);
    assert.equal((await loginLocal(changedUsername, changedPassword, {})).user.adminUsername, changedUsername);
    assert.equal((await request('/api/me', 200, { as: employer.session })).user.id, employer.id);
    assert.equal((await publish()).job.id, jobId);
    assert.deepEqual((await request(`/api/jobs/${jobId}`, 200)).job.place, draft.place);
    assert.equal((await request('/api/jobs', 200)).jobs.length, 10);
    assert.deepEqual((await request(chatPath, 200, { as: employer.session })).messages, chatHistory);
    assert.equal((await request(`/api/profiles/${employee.id}`, 200)).reviews[0].comment, 'Employee feedback');
  });
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  try {
    await stopApp();
  } finally {
    if (database) {
      try {
        await database.query('SHUTDOWN');
        await database.end();
      } catch {
        database.destroy();
      }
    }
    if (mysqlProcess?.exitCode === null && mysqlProcess.signalCode === null) {
      const done = once(mysqlProcess, 'exit');
      mysqlProcess.kill();
      await done;
    }
    if (workDir && path.dirname(workDir) === path.resolve(os.tmpdir()) && path.basename(workDir).startsWith('bountybai-wamp-test-')) {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
    console.log(`WAMP checks passed: ${passed}`);
  }
});
