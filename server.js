const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes, scryptSync, timingSafeEqual } = require('node:crypto');
const { createDatabase } = require('./db');
const { categories, locations, education, seedDatabase, saveJobPlace } = require('./seed');
const { barangayAt, barangays, findPlace, searchPlaces } = require('./places');

const publicDirectory = path.join(__dirname, 'public');
// Vercel sets VERCEL=1. Treat every Vercel deployment as production.
const production = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
const localAdminEmail = 'admin-login@local.bountybai.invalid';
const localAdminPassword = process.env.JOB_FINDER_LOCAL_ADMIN_PASSWORD;
const host = process.env.HOST || '127.0.0.1';
const localAdmin = Boolean(localAdminPassword) && !production && host === '127.0.0.1';
let db;

// Local SQLite fallback schema. Wampserver uses wamp/bountybai.sql instead.
function sqliteFilename() {
  const directory = path.resolve(process.env.JOB_FINDER_DATA_DIR || path.join(__dirname, '.data'));
  const publicPath = path.relative(publicDirectory, directory);
  if (publicPath === '' || (!publicPath.startsWith(`..${path.sep}`) && publicPath !== '..' && !path.isAbsolute(publicPath))) {
    throw new Error('JOB_FINDER_DATA_DIR must be outside the public folder.');
  }
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const filename = path.join(directory, 'jobs.sqlite');
  fs.closeSync(fs.openSync(filename, 'a', 0o600));
  return filename;
}

const sqliteApplications = `
  CREATE TABLE IF NOT EXISTS applications (
    id INTEGER PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    employee_id INTEGER NOT NULL REFERENCES users(id),
    message TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'completed', 'withdrawn', 'fired')),
    created_at TEXT NOT NULL,
    UNIQUE (job_id, employee_id)
  );
`;

const sqliteSchema = `
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  PRAGMA secure_delete = ON;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password TEXT,
    role TEXT NOT NULL CHECK (role IN ('employee', 'employer', 'admin')),
    education TEXT NOT NULL,
    location TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS verification_ids (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    content BLOB NOT NULL,
    submission_id TEXT
  );

  CREATE TABLE IF NOT EXISTS admin_logins (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    username TEXT NOT NULL UNIQUE
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS login_attempts (
    email TEXT PRIMARY KEY,
    failures INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY,
    employer_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    location TEXT NOT NULL,
    pay_type TEXT NOT NULL CHECK (pay_type IN ('daily', 'package')),
    pay REAL NOT NULL CHECK (pay > 0),
    description TEXT NOT NULL,
    schedule TEXT NOT NULL,
    created_at TEXT NOT NULL,
    publish_key TEXT
  );

  CREATE TABLE IF NOT EXISTS job_places (
    job_id INTEGER PRIMARY KEY REFERENCES jobs(id),
    place_name TEXT NOT NULL,
    barangay TEXT NOT NULL,
    purok TEXT NOT NULL,
    latitude REAL NOT NULL CHECK (latitude BETWEEN -90 AND 90),
    longitude REAL NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    pin_type TEXT NOT NULL CHECK (pin_type IN ('landmark', 'barangay', 'pin'))
  );

  ${sqliteApplications}

  CREATE TABLE IF NOT EXISTS application_messages (
    id INTEGER PRIMARY KEY,
    application_id INTEGER NOT NULL REFERENCES applications(id),
    sender_id INTEGER NOT NULL REFERENCES users(id),
    body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
    message_key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (application_id, sender_id, message_key)
  );

  CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY,
    application_id INTEGER NOT NULL REFERENCES applications(id),
    author_id INTEGER NOT NULL REFERENCES users(id),
    recipient_id INTEGER NOT NULL REFERENCES users(id),
    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment TEXT NOT NULL,
    job_rating INTEGER CHECK (job_rating BETWEEN 1 AND 5),
    job_comment TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (application_id, author_id)
  );

  CREATE TABLE IF NOT EXISTS password_resets (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    code_hash TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY,
    reporter_id INTEGER NOT NULL REFERENCES users(id),
    target_type TEXT NOT NULL CHECK (target_type IN ('job', 'user', 'message')),
    target_id INTEGER NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'resolved')),
    created_at TEXT NOT NULL,
    UNIQUE (reporter_id, target_type, target_id)
  );

  CREATE TABLE IF NOT EXISTS blocks (
    blocker_id INTEGER NOT NULL REFERENCES users(id),
    blocked_id INTEGER NOT NULL REFERENCES users(id),
    PRIMARY KEY (blocker_id, blocked_id)
  );

  CREATE INDEX IF NOT EXISTS reviews_recipient ON reviews(recipient_id);
  CREATE INDEX IF NOT EXISTS applications_employee ON applications(employee_id);
  CREATE INDEX IF NOT EXISTS application_messages_history ON application_messages(application_id, id);
  CREATE INDEX IF NOT EXISTS jobs_employer ON jobs(employer_id);
`;

const lockMilliseconds = 10 * 60 * 1000;
const resetMilliseconds = 30 * 60 * 1000;
const sessionSeconds = 7 * 24 * 60 * 60;
const maxIdBytes = 3 * 1024 * 1024;
const maxBodyBytes = 4 * 1024 * 1024 + 8192;
const locationParameters = locations.map(() => '?').join(', ');

// Shared query fields for accounts, job listings, applications, chats, and reviews.
const userFields = `id, name, email, role, education, location, status, created_at AS "createdAt"`;
const sessionUserFields = `${userFields}, bio, skills, phone, (SELECT username FROM admin_logins WHERE user_id = users.id) AS "adminUsername"`;
const publicUserFields = `id, name, role, education, location, status, bio, skills, created_at AS "createdAt"`;
const occupiedJobSlots = `(SELECT COUNT(*) FROM applications
  WHERE job_id = jobs.id AND status = 'accepted')`;
const publicJobFilter = 'jobs.removed = 0 AND users.suspended = 0';
const openJobFilter = `jobs.status = 'open' AND (jobs.deadline IS NULL OR jobs.deadline >= ?)
  AND ${occupiedJobSlots} < jobs.workers_needed`;
// ISO-formatted dates keep a listing open through the deadline in Mati City.
const matiDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Manila', dateStyle: 'short' });
const selectJobs = `
  SELECT jobs.id, jobs.employer_id AS "employerId", users.name AS "employerName",
    title, category, jobs.location, pay_type AS "payType", pay, description, schedule, jobs.created_at AS "createdAt",
    jobs.status, workers_needed AS "workersNeeded", start_date AS "startDate", deadline,
    ${occupiedJobSlots} AS "workersAccepted",
    (users.password IS NULL) AS "isSample",
    job_places.place_name AS "placeName", job_places.barangay, job_places.purok,
    job_places.latitude, job_places.longitude, job_places.pin_type AS "pinType",
    (SELECT ROUND(AVG(rating), 1) FROM reviews WHERE recipient_id = jobs.employer_id) AS "employerRating",
    (SELECT COUNT(*) FROM reviews WHERE recipient_id = jobs.employer_id) AS "employerReviewCount"
  FROM jobs JOIN users ON users.id = jobs.employer_id
  LEFT JOIN job_places ON job_places.job_id = jobs.id
`;
const selectApplications = `
  SELECT applications.id, job_id AS "jobId", jobs.title AS "jobTitle",
    jobs.employer_id AS "employerId", employer.name AS "employerName",
    employee_id AS "employeeId", employee.name AS "employeeName", message, applications.status,
    EXISTS(SELECT 1 FROM reviews WHERE application_id = applications.id AND author_id = ?) AS reviewed,
    applications.created_at AS "createdAt"
  FROM applications
  JOIN jobs ON jobs.id = applications.job_id
  JOIN users AS employer ON employer.id = jobs.employer_id
  JOIN users AS employee ON employee.id = applications.employee_id
`;
const selectChatMessages = `
  SELECT application_messages.id, sender_id AS "senderId", users.name AS "senderName",
    body AS message, application_messages.created_at AS "createdAt"
  FROM application_messages JOIN users ON users.id = application_messages.sender_id
`;
const selectReviews = `
  SELECT reviews.id, author_id AS "authorId", users.name AS "authorName", rating, comment,
    job_rating AS "jobRating", job_comment AS "jobComment", jobs.id AS "jobId", jobs.title AS "jobTitle",
    (jobs.removed = 1 OR job_employer.suspended = 1) AS "jobRemoved",
    reviews.created_at AS "createdAt"
  FROM reviews
  JOIN users ON users.id = reviews.author_id
  JOIN applications ON applications.id = reviews.application_id
  JOIN jobs ON jobs.id = applications.job_id
  JOIN users AS job_employer ON job_employer.id = jobs.employer_id
`;

const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2'
};
const idTypes = {
  'image/jpeg': { signature: 'ffd8ff', extension: 'jpg' },
  'image/png': { signature: '89504e470d0a1a0a', extension: 'png' },
  'application/pdf': { signature: '255044462d', extension: 'pdf' }
};

function fail(status, message, details = {}) {
  throw Object.assign(new Error(message), { status, details });
}

// Input validators return a clean value or throw a handled HTTP error.
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function searchText(value) {
  return value.normalize('NFC').toLowerCase();
}

function field(value, label, min, max) {
  const clean = text(value);
  if (clean.length < min || clean.length > max) {
    const range = min ? `${min} to ${max}` : `at most ${max}`;
    fail(400, `${label} must contain ${range} characters.`);
  }
  return clean;
}

function choice(value, label, options) {
  const clean = text(value);
  if (!options.includes(clean)) fail(400, `Choose a valid ${label}.`);
  return clean;
}

function emailAddress(value) {
  const email = text(value).toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    fail(400, 'Enter a valid email address.');
  }
  return email;
}

function validPassword(value) {
  return typeof value === 'string' && value.length >= 8 && value.length <= 128;
}

function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}

function matchPassword(password, stored) {
  // Run the same password check for an unknown account.
  const [salt, hash] = (stored || `${'0'.repeat(32)}:${'0'.repeat(128)}`).split(':');
  const result = scryptSync(validPassword(password) ? password : '', salt, 64);
  return timingSafeEqual(result, Buffer.from(hash, 'hex')) && Boolean(stored) && validPassword(password);
}

// Startup migrations and initial admin accounts.
async function migrateSqlite() {
  await db.exec(sqliteSchema);
  const columns = [
    ['verification_ids', 'submission_id', 'TEXT'], ['jobs', 'publish_key', 'TEXT'],
    ['jobs', 'status', "TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed'))"],
    ['jobs', 'workers_needed', 'INTEGER NOT NULL DEFAULT 50 CHECK (workers_needed BETWEEN 1 AND 50)'],
    ['jobs', 'start_date', 'TEXT'], ['jobs', 'deadline', 'TEXT'],
    ['jobs', 'removed', 'INTEGER NOT NULL DEFAULT 0'],
    ['users', 'bio', "TEXT NOT NULL DEFAULT ''"], ['users', 'skills', "TEXT NOT NULL DEFAULT ''"],
    ['users', 'phone', "TEXT NOT NULL DEFAULT ''"], ['users', 'suspended', 'INTEGER NOT NULL DEFAULT 0']
  ];
  // Keep references from message and review records while replacing the old status check.
  await db.exec('PRAGMA foreign_keys = OFF');
  try {
    await db.transaction(async tx => {
      for (const [table, name, definition] of columns) {
        if (!await tx.get('SELECT name FROM pragma_table_info(?) WHERE name = ?', table, name)) {
          await tx.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
        }
      }
      const { sql } = await tx.get("SELECT sql FROM sqlite_schema WHERE name = 'applications'");
      if (!sql.includes("'fired'")) {
        await tx.exec(`
          ${sqliteApplications.replace('EXISTS applications', 'EXISTS applications_new')}
          INSERT INTO applications_new (id, job_id, employee_id, message, status, created_at)
            SELECT id, job_id, employee_id, message, status, created_at FROM applications;
          DROP TABLE applications;
          ALTER TABLE applications_new RENAME TO applications;
          CREATE INDEX applications_employee ON applications(employee_id);
        `);
        if (await tx.get('PRAGMA foreign_key_check')) throw new Error('Application migration found invalid references.');
      }
      await tx.exec(`
        UPDATE verification_ids SET submission_id = lower(hex(randomblob(16))) WHERE submission_id IS NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS jobs_publish_key ON jobs(employer_id, publish_key);
      `);
    });
  } finally {
    await db.exec('PRAGMA foreign_keys = ON');
  }
}

async function setupAdmin(email, password, username) {
  if (!email && !password) return;
  if (!email || !validPassword(password)) {
    throw new Error('Set a moderator email and a password with 8 to 128 characters.');
  }
  const address = emailAddress(email);
  await db.transaction(async tx => {
    await tx.lock(`user:${address}`);
    const existing = await tx.get('SELECT id, role FROM users WHERE email = ?', address);
    if (existing && existing.role !== 'admin') throw new Error('The moderator email belongs to an existing account.');
    const userId = existing?.id ?? await tx.insert(`
      INSERT INTO users (name, email, password, role, education, location, status, created_at)
      VALUES ('Moderator', ?, ?, 'admin', '', '', 'approved', ?)
    `, [address, hashPassword(password), new Date().toISOString()]);
    if (username && !await tx.get('SELECT username FROM admin_logins WHERE user_id = ?', userId)) {
      await tx.run('INSERT INTO admin_logins (user_id, username) VALUES (?, ?)', userId, username);
    }
  });
}

// HTTP responses, bounded JSON parsing, and verification ID files.
function sendJson(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

function sendPageError(response, status) {
  const heading = {
    400: 'This page link is invalid.',
    404: 'This page could not be found.',
    405: 'This page cannot open that way.'
  }[status] || 'BountyBai could not open this page.';
  response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${heading} | BountyBai</title><link rel="stylesheet" href="/styles.css"></head>
    <body><main style="max-width: 38rem; margin: 4rem auto; padding: 1rem">
    <h1>${heading}</h1><p><a href="/#jobs">Browse jobs in Mati City</a></p></main></body></html>`);
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    fail(415, 'Send the form as JSON.');
  }
  if (Number(request.headers['content-length']) > maxBodyBytes) {
    request.resume();
    fail(413, 'The ID file may be up to 3 MB.');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBodyBytes) {
      request.resume();
      fail(413, 'The ID file may be up to 3 MB.');
    }
    chunks.push(chunk);
  }
  let form;
  try {
    form = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    fail(400, 'The form could not be read.');
  }
  if (!form || typeof form !== 'object' || Array.isArray(form)) fail(400, 'The form could not be read.');
  return form;
}

function verificationId(form) {
  const name = field(text(form.idName).split(/[\\/]/).pop(), 'File name', 1, 120);
  const parts = /^data:(image\/jpeg|image\/png|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(text(form.idData));
  if (!parts) fail(400, 'Upload an ID as a JPG, PNG, or PDF file.');
  const content = Buffer.from(parts[2], 'base64');
  const signature = Buffer.from(idTypes[parts[1]].signature, 'hex');
  if (content.length <= signature.length || !content.subarray(0, signature.length).equals(signature)) {
    fail(400, 'The ID file does not match its file type.');
  }
  if (content.length > maxIdBytes) fail(413, 'The ID file may be up to 3 MB.');
  return { name, mime: parts[1], content };
}

function saveVerificationId(tx, userId, file) {
  return tx.run(`
    INSERT INTO verification_ids (user_id, name, mime, content, submission_id)
    VALUES (?, ?, ?, ?, ?)
  `, userId, file.name, file.mime, file.content, randomBytes(16).toString('hex'));
}

function requireCurrentSubmission(expectedId, submissionId) {
  if (expectedId !== submissionId) {
    fail(409, 'This ID submission changed. Open the current ID before deciding.', { reason: 'stale-submission' });
  }
}

// Session cookies hold random tokens. Database lookups use only their hashes.
function sessionToken(request) {
  const value = /(?:^|;\s*)job_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.cookie || '')?.[1];
  return value ? createHash('sha256').update(value).digest('hex') : '';
}

function sessionCookie(request, value, seconds) {
  const secure = request.socket.encrypted || production || process.env.JOB_FINDER_SECURE_COOKIE === '1' ? '; Secure' : '';
  return `job_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure}`;
}

async function createSession(tx, request, userId) {
  const token = randomBytes(32).toString('hex');
  await tx.run('DELETE FROM sessions WHERE expires_at <= ? OR token = ?', Date.now(), sessionToken(request));
  await tx.run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)',
    createHash('sha256').update(token).digest('hex'), userId, Date.now() + sessionSeconds * 1000
  );
  return token;
}

async function startSession(request, response, userId) {
  const token = await db.transaction(tx => createSession(tx, request, userId));
  response.setHeader('Set-Cookie', sessionCookie(request, token, sessionSeconds));
}

async function signedInUser(request) {
  const token = sessionToken(request);
  if (!token) return null;
  return (await db.get(`
    SELECT ${sessionUserFields} FROM users
    WHERE id = (SELECT user_id FROM sessions WHERE token = ? AND expires_at > ?)
      AND suspended = 0
      AND (email <> ? OR ? = 1)
  `, token, Date.now(), localAdminEmail, Number(localAdmin))) || null;
}

function requireUser(user, role, verified = false) {
  if (!user) fail(401, 'Sign in to continue.');
  if (role && user.role !== role) fail(403, 'Your account cannot perform this action.');
  if (verified && user.status !== 'approved') fail(403, 'A moderator must approve your ID first.');
}

// Account registration, sign-in, and credential changes.
async function register(form, request, response) {
  const name = field(form.name, 'Full name', 2, 80);
  const email = emailAddress(form.email);
  if (email === localAdminEmail) fail(400, 'Use your own email to register.');
  const role = choice(form.role, 'account type', ['employee', 'employer']);
  const school = choice(form.education, 'education level', education);
  const location = choice(form.location, 'location', locations);
  if (!validPassword(form.password)) fail(400, 'Use a password with 8 to 128 characters.');
  const phone = field(form.phone, 'Phone number', 7, 32);
  if (!/^\+?[0-9(). -]+$/.test(phone) || !/^\d{7,15}$/.test(phone.replace(/\D/g, ''))) {
    fail(400, 'Enter a phone number with 7 to 15 digits.');
  }
  const id = verificationId(form);

  const userId = await db.transaction(async tx => {
    await tx.lock(`user:${email}`);
    if (await tx.get('SELECT id FROM users WHERE email = ?', email)) {
      fail(409, 'An account already uses this email.');
    }
    const userId = await tx.insert(`
      INSERT INTO users (name, email, password, role, education, location, phone, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)
    `, [name, email, hashPassword(form.password), role, school, location, phone, new Date().toISOString()]);
    await saveVerificationId(tx, userId, id);
    return userId;
  });
  await startSession(request, response, userId);
  return db.get(`SELECT ${sessionUserFields} FROM users WHERE id = ?`, userId);
}

async function checkPassword(tx, email, password, storedPassword) {
  const now = Date.now();
  const attempt = await tx.get('SELECT failures, expires_at FROM login_attempts WHERE email = ?', email);
  if (attempt?.failures >= 3 && attempt.expires_at > now) {
    return { retryAfter: Math.ceil((attempt.expires_at - now) / 1000) };
  }
  if (matchPassword(password, storedPassword)) {
    await tx.run('DELETE FROM login_attempts WHERE email = ?', email);
    return { valid: true };
  }

  const failures = attempt?.expires_at > now ? attempt.failures + 1 : 1;
  const expiresAt = Date.now() + lockMilliseconds;
  const upsert = db.dialect === 'mysql' ? 'ON DUPLICATE KEY UPDATE' : 'ON CONFLICT(email) DO UPDATE SET';
  await tx.run(`INSERT INTO login_attempts (email, failures, expires_at) VALUES (?, ?, ?)
    ${upsert} failures = ?, expires_at = ?`, email, failures, expiresAt, failures, expiresAt);
  return failures === 3 ? { retryAfter: 600 } : { attemptsRemaining: 3 - failures };
}

function requireCorrectPassword(result, message) {
  if (result.retryAfter) {
    fail(429, 'Too many incorrect attempts. Try again after the lock expires.', { retryAfter: result.retryAfter });
  }
  if (!result.valid) fail(401, message, result);
}

const usernamePattern = /^[a-z0-9_-]{3,32}$/;

async function login(form, request, response) {
  const adminLogin = Object.hasOwn(form, 'username');
  const username = text(form.username).toLowerCase();
  const incorrect = adminLogin ? 'Username or password is incorrect.' : 'Email or password is incorrect.';
  if (adminLogin && (!localAdmin || !usernamePattern.test(username))) fail(401, incorrect);
  const email = adminLogin ? localAdminEmail : emailAddress(form.email);
  if (!adminLogin && email === localAdminEmail) fail(401, incorrect);
  await db.run('DELETE FROM login_attempts WHERE expires_at <= ?', Date.now());
  const result = await db.transaction(async tx => {
    // Serialize sign-in attempts and credential changes for the same email.
    await tx.lock(`login:${email}`);
    const account = await tx.get(`SELECT ${sessionUserFields}, password, suspended FROM users WHERE email = ?`, email);
    if (adminLogin && account?.adminUsername !== username) return {};
    const check = await checkPassword(tx, email, form.password, account?.password);
    if (!check.valid) return check;
    if (account.suspended) fail(403, 'This account has been suspended. Contact a moderator for help.');
    delete account.password;
    delete account.suspended;
    return { ...check, account, token: await createSession(tx, request, account.id) };
  });
  requireCorrectPassword(result, incorrect);
  response.setHeader('Set-Cookie', sessionCookie(request, result.token, sessionSeconds));
  return result.account;
}

async function changeAdminCredentials(form, user, request, response) {
  requireUser(user, 'admin');
  if (user.email !== localAdminEmail || !user.adminUsername) {
    fail(403, 'Only the local admin can change credentials here.');
  }
  const username = text(form.username).toLowerCase();
  if (!usernamePattern.test(username)) fail(400, 'Use 3 to 32 letters, numbers, underscores, or hyphens for the username.');
  const { currentPassword, newPassword = '' } = form;
  if (newPassword !== '' && !validPassword(newPassword)) fail(400, 'Use a new password with 8 to 128 characters.');

  const result = await db.transaction(async tx => {
    await tx.lock(`login:${localAdminEmail}`);
    const session = await tx.get('SELECT token FROM sessions WHERE token = ? AND user_id = ? AND expires_at > ?',
      sessionToken(request), user.id, Date.now());
    if (!session) fail(401, 'Sign in to continue.');
    const account = await tx.get(`SELECT ${sessionUserFields}, password FROM users WHERE id = ?`, user.id);
    const check = await checkPassword(tx, localAdminEmail, currentPassword, account.password);
    if (!check.valid) return check;

    const passwordChanged = newPassword !== '' && newPassword !== currentPassword;
    if (username === account.adminUsername && !passwordChanged) fail(400, 'Enter a different username or a new password.');
    await tx.run('UPDATE admin_logins SET username = ? WHERE user_id = ?', username, user.id);
    if (passwordChanged) await tx.run('UPDATE users SET password = ? WHERE id = ?', hashPassword(newPassword), user.id);
    await tx.run('DELETE FROM sessions WHERE user_id = ?', user.id);
    return check;
  });

  requireCorrectPassword(result, 'Current password is incorrect.');
  response.setHeader('Set-Cookie', sessionCookie(request, '', 0));
  return sendJson(response, 200, { user: null });
}

// One-time password resets and the signed-in user's editable profile.
function resetCodeHash(code) {
  return createHash('sha256').update(code).digest('hex');
}

async function generatePasswordReset(form, user) {
  requireUser(user, 'admin');
  const email = emailAddress(form.email);
  const code = randomBytes(12).toString('hex');
  return db.transaction(async tx => {
    await tx.lock(`login:${email}`);
    const account = await tx.get(`SELECT id FROM users
      WHERE email = ? AND role <> 'admin' AND password IS NOT NULL AND suspended = 0`, email);
    if (!account) fail(404, 'No active user account was found for that email.');
    const expiresAt = Date.now() + resetMilliseconds;
    await tx.run('DELETE FROM password_resets WHERE user_id = ?', account.id);
    await tx.run('INSERT INTO password_resets (user_id, code_hash, expires_at) VALUES (?, ?, ?)', account.id, resetCodeHash(code), expiresAt);
    return { code, expiresAt };
  });
}

async function resetPassword(form) {
  const email = emailAddress(form.email);
  const code = text(form.code).toLowerCase();
  const invalid = 'That reset code is invalid or expired.';
  if (!validPassword(form.password)) fail(400, 'Use a password with 8 to 128 characters.');
  if (!/^[a-f0-9]{24}$/.test(code)) fail(400, invalid);
  return db.transaction(async tx => {
    await tx.lock(`login:${email}`);
    const account = await tx.get(`SELECT id FROM users
      WHERE email = ? AND role <> 'admin' AND password IS NOT NULL AND suspended = 0`, email);
    // Only a matching, unexpired code can be consumed. Roll back if the password update fails.
    const used = await tx.run('DELETE FROM password_resets WHERE user_id = ? AND code_hash = ? AND expires_at > ?',
      account?.id ?? 0, resetCodeHash(code), Date.now());
    if (!used.changes) fail(400, invalid);
    await tx.run('UPDATE users SET password = ? WHERE id = ?', hashPassword(form.password), account.id);
    await tx.run('DELETE FROM sessions WHERE user_id = ?', account.id);
    await tx.run('DELETE FROM login_attempts WHERE email = ?', email);
    return { reset: true };
  });
}

async function editProfile(form, user) {
  requireUser(user);
  if (user.role === 'admin') fail(403, 'Moderators do not have a public profile.');
  if (form.accountId !== undefined && form.accountId !== user.id) fail(409, 'Your account changed. Reopen your profile.');
  const fields = [['bio', 500], ['skills', 300], ['phone', 32]];
  return db.transaction(async tx => {
    await tx.lock(`profile:${user.id}`);
    const account = await tx.get(`SELECT ${sessionUserFields} FROM users WHERE id = ? AND suspended = 0`, user.id);
    if (!account) fail(401, 'Sign in to continue.');
    for (const [key, maximum] of fields) {
      if (!Object.hasOwn(form, key)) continue;
      if (typeof form[key] !== 'string') fail(400, `Enter ${key} as text.`);
      account[key] = field(form[key], key, 0, maximum);
    }
    const phone = account.phone;
    if (Object.hasOwn(form, 'phone') && !phone) fail(400, 'Phone number is required.');
    if (phone && (!/^\+?[0-9(). -]+$/.test(phone) || !/^\d{7,15}$/.test(phone.replace(/\D/g, '')))) {
      fail(400, 'Enter a phone number with 7 to 15 digits.');
    }
    await tx.run('UPDATE users SET bio = ?, skills = ?, phone = ? WHERE id = ?', account.bio, account.skills, phone, user.id);
    return account;
  });
}

// Public job search, employer job edits, and map-pin validation.
async function listJobs(searchParams, user) {
  if (searchParams.get('mine') === '1') {
    requireUser(user, 'employer', true);
    return (await db.all(`${selectJobs}
      WHERE jobs.employer_id = ? AND ${publicJobFilter} ORDER BY jobs.created_at DESC, jobs.id DESC
    `, user.id)).map(jobResult);
  }
  const query = searchText(text(searchParams.get('q'))).slice(0, 120);
  const category = searchParams.get('category') || '';
  const location = searchParams.get('location') || '';
  const payType = searchParams.get('payType') || '';
  const columns = "CONCAT_WS(' ', title, description, users.name, category, job_places.place_name, job_places.barangay, job_places.purok)";
  const searchable = db.dialect === 'mysql' ? columns : db.dialect === 'postgres' ? `lower(${columns})`
    : "search_text(title || ' ' || description || ' ' || users.name || ' ' || category || ' ' || COALESCE(job_places.place_name, '') || ' ' || COALESCE(job_places.barangay, '') || ' ' || COALESCE(job_places.purok, ''))";
  return (await db.all(`${selectJobs}
    WHERE jobs.location IN (${locationParameters})
      AND ${publicJobFilter} AND ${openJobFilter}
      AND (? = '' OR ${db.dialect === 'postgres' ? 'strpos' : 'instr'}(${searchable}, ?) > 0)
      AND (? = '' OR category = ?) AND (? = '' OR jobs.location = ?) AND (? = '' OR pay_type = ?)
    ORDER BY jobs.created_at DESC, jobs.id DESC
  `, ...locations, matiDate.format(), query, query, category, category, location, location, payType, payType)).map(jobResult);
}

function jobResult(row) {
  const { placeName, barangay, purok, latitude, longitude, pinType, ...job } = row;
  const place = placeName ? { name: placeName, barangay, purok, latitude, longitude, precision: pinType } : null;
  const isAvailable = job.status === 'open' && job.workersAccepted < job.workersNeeded &&
    (job.deadline === null || job.deadline >= matiDate.format());
  return { ...job, isAvailable, isSample: Boolean(job.isSample), place };
}

async function findJob(id, tx = db) {
  const job = await tx.get(`${selectJobs} WHERE jobs.id = ? AND ${publicJobFilter}`, id);
  if (!job) fail(404, 'This job could not be found.');
  const resolved = jobResult(job);
  const { place } = resolved;
  if (place?.precision === 'pin') {
    const mappedBarangay = barangayAt(place.latitude, place.longitude);
    if (!mappedBarangay || (place.barangay && place.barangay !== mappedBarangay)) place.conflict = true;
  }
  return resolved;
}

function readJobPlace(value) {
  if (value == null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) fail(400, 'Choose a place or set a pin for this job.');
  const name = field(value.name, 'Workplace name', 2, 120);
  const barangay = text(value.barangay);
  if (barangay && !barangays.includes(barangay)) fail(400, 'Choose a barangay in Mati City.');
  const purok = field(value.purok, 'Purok', 0, 80);
  const precision = choice(value.precision, 'map pin type', ['landmark', 'barangay', 'pin']);
  if (!Number.isFinite(value.latitude) || !Number.isFinite(value.longitude)) fail(400, 'Enter a valid latitude and longitude.');
  const latitude = Number(value.latitude.toFixed(6));
  const longitude = Number(value.longitude.toFixed(6));
  if (precision !== 'pin') {
    const place = findPlace(name);
    if (!place || place.precision !== precision || place.latitude !== latitude || place.longitude !== longitude ||
      (barangay && place.barangay !== barangay)) fail(400, 'Select the location again or place a pin on the map.');
    return { ...place, purok };
  }
  const mappedBarangay = barangayAt(latitude, longitude);
  if (!mappedBarangay) fail(400, 'Place the pin within Mati City.');
  if (barangay && barangay !== mappedBarangay) {
    fail(400, `The pin falls in Barangay ${mappedBarangay}. Move the pin or choose that barangay.`);
  }
  return { name, barangay: mappedBarangay, purok, latitude, longitude, precision };
}

function jobDate(value, label) {
  if (value == null || value === '') return null;
  const date = text(value);
  const parsed = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date.startsWith('0000') ||
    !Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) {
    fail(400, `Enter a valid ${label}.`);
  }
  return date;
}

function workerCount(value) {
  const count = typeof value === 'number' ? value : Number(text(value));
  if (!Number.isInteger(count) || count < 1 || count > 50) fail(400, 'Enter 1 to 50 workers needed.');
  return count;
}

function jobPay(value) {
  const payText = typeof value === 'number' ? String(value) : text(value);
  const pay = Number(payText);
  if (!/^\d+(\.\d{1,2})?$/.test(payText) || pay <= 0 || pay > 1000000) {
    fail(400, 'Enter pay between ₱0.01 and ₱1,000,000.');
  }
  return pay;
}

function readJobFields(form, existing) {
  function read(name, parse, fallback) {
    if (Object.hasOwn(form, name)) return parse(form[name]);
    return existing ? existing[name] : parse(fallback);
  }
  return {
    title: read('title', value => field(value, 'Job title', 3, 80)),
    category: read('category', value => choice(value, 'job category', categories)),
    location: read('location', value => choice(value, 'location', locations)),
    payType: read('payType', value => choice(value, 'pay type', ['daily', 'package'])),
    pay: read('pay', jobPay),
    description: read('description', value => field(value, 'Description', 10, 2000)),
    schedule: read('schedule', value => field(value, 'Schedule', 1, 100)),
    workersNeeded: read('workersNeeded', workerCount, 50), // Older clients did not send a worker limit.
    startDate: read('startDate', value => jobDate(value, 'start date')),
    deadline: read('deadline', value => jobDate(value, 'application deadline'))
  };
}

async function createJob(form, user) {
  const { employerId } = form;
  const publishKey = text(form.publishKey);
  if (!Number.isSafeInteger(employerId) || employerId < 1 || !/^[A-Za-z0-9_-]{16,64}$/.test(publishKey)) {
    fail(400, 'Reopen the posting form before publishing.');
  }
  if (employerId !== user.id) {
    fail(409, 'Your signed-in account changed. Reopen the posting form to continue.', { reason: 'account-changed' });
  }
  const draft = readJobFields(form);
  const { title, category, location, payType, pay, description, schedule, workersNeeded, startDate, deadline } = draft;
  const place = readJobPlace(form.place);
  return db.transaction(async tx => {
    // A retry with the same publish key returns the original listing and avoids a duplicate.
    const insertedId = await tx.insert(`
      INSERT INTO jobs (employer_id, title, category, location, pay_type, pay, description, schedule, created_at, publish_key,
        workers_needed, start_date, deadline)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [user.id, title, category, location, payType, pay, description, schedule, new Date().toISOString(), publishKey,
      workersNeeded, startDate, deadline],
    ['employer_id', 'publish_key']);
    if (insertedId && place) await saveJobPlace(tx, insertedId, place);
    const original = jobResult(await tx.get(`${selectJobs} WHERE jobs.employer_id = ? AND jobs.publish_key = ?`, user.id, publishKey));
    if (!insertedId && (Object.entries(draft).some(([key, value]) => original[key] !== value) ||
      JSON.stringify(original.place) !== JSON.stringify(place))) {
      fail(409, 'This draft already published a different listing. Open a new form to post again.', { reason: 'publish-conflict' });
    }
    return original;
  });
}

async function editJob(id, form, user) {
  return db.transaction(async tx => {
    await tx.lock(`job:${id}`);
    const job = await findJob(id, tx);
    if (job.employerId !== user.id) fail(404, 'This job could not be found.');
    const { title, category, location, payType, pay, description, schedule, workersNeeded, startDate, deadline } =
      readJobFields(form, job);
    const updateStatus = Object.hasOwn(form, 'status');
    let status = updateStatus ? choice(form.status, 'job status', ['open', 'closed']) : job.status;
    if (workersNeeded < job.workersAccepted) fail(409, 'Keep enough places for the workers already accepted.');
    if (updateStatus && status === 'open' && (workersNeeded === job.workersAccepted || (deadline && deadline < matiDate.format()))) {
      fail(409, 'Add a spot or update the deadline before reopening this job.');
    }
    if (workersNeeded === job.workersAccepted) status = 'closed';
    await tx.run(`UPDATE jobs SET title = ?, category = ?, location = ?, pay_type = ?, pay = ?, description = ?, schedule = ?,
      workers_needed = ?, start_date = ?, deadline = ?, status = ? WHERE id = ?`,
    title, category, location, payType, pay, description, schedule, workersNeeded, startDate, deadline, status, id);
    if (Object.hasOwn(form, 'place')) {
      const place = readJobPlace(form.place);
      await tx.run('DELETE FROM job_places WHERE job_id = ?', id);
      if (place) await saveJobPlace(tx, id, place);
    }
    return findJob(id, tx);
  });
}

// Application queries used by employee and employer dashboards.
function applicationResult(row) {
  return row ? { ...row, reviewed: Boolean(row.reviewed) } : null;
}

async function applicationById(id, userId, tx = db) {
  return applicationResult(await tx.get(`${selectApplications} WHERE applications.id = ?`, userId, id));
}

async function ownApplication(jobId, user) {
  if (user?.role !== 'employee') return null;
  return applicationResult(await db.get(`${selectApplications}
    WHERE job_id = ? AND employee_id = ?
  `, user.id, jobId, user.id));
}

async function listApplications(user) {
  if (user.role === 'admin') return [];
  const field = user.role === 'employee' ? 'employee_id' : 'jobs.employer_id';
  return (await db.all(`${selectApplications}
    WHERE ${field} = ? ORDER BY applications.created_at DESC, applications.id DESC
  `, user.id, user.id)).map(applicationResult);
}

// Private chats and blocking. Only the two application participants can open a chat.
async function requireApplicationChat(id, user) {
  requireUser(user, null, true);
  if (user.role === 'admin') fail(403, 'Application chats are private to the employer and employee.');
  const application = await applicationById(id, user.id);
  const participant = user.role === 'employer' ? application?.employerId : application?.employeeId;
  if (participant !== user.id) fail(404, 'This chat could not be found.');
  return user.role === 'employer' ? application.employeeId : application.employerId;
}

function blockLock(userId, otherId) {
  // The same pair key works for both directions and is shared with job applications.
  return `block:${Math.min(userId, otherId)}:${Math.max(userId, otherId)}`;
}

async function blockState(tx, userId, otherId) {
  const result = await tx.get(`SELECT suspended,
    EXISTS(SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?) AS blocked,
    EXISTS(SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?) AS blocked_by_other
    FROM users WHERE id = ?`, userId, otherId, otherId, userId, otherId);
  return { blocked: Boolean(result.blocked), chatRestricted: Boolean(result.suspended || result.blocked || result.blocked_by_other) };
}

async function requireNotBlocked(tx, userId, otherId) {
  if ((await blockState(tx, userId, otherId)).chatRestricted) {
    fail(403, 'Contact between these accounts is unavailable.', { reason: 'contact-restricted' });
  }
}

async function updateBlock(id, form, user) {
  const otherId = await requireApplicationChat(id, user);
  if (form.blockerId !== undefined && form.blockerId !== user.id) {
    fail(409, 'Your account changed. Reopen this chat.', { reason: 'account-changed' });
  }
  if (typeof form.blocked !== 'boolean') fail(400, 'Choose whether to block this account.');
  return db.transaction(async tx => {
    await tx.lock(blockLock(user.id, otherId));
    const state = await blockState(tx, user.id, otherId);
    if (form.blocked && !state.blocked) await tx.run('INSERT INTO blocks (blocker_id, blocked_id) VALUES (?, ?)', user.id, otherId);
    if (!form.blocked && state.blocked) await tx.run('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?', user.id, otherId);
    return blockState(tx, user.id, otherId);
  });
}

async function listChatMessages(id, user, searchParams) {
  const otherId = await requireApplicationChat(id, user);
  const before = searchParams.get('before');
  const after = searchParams.get('after');
  const messageIdPattern = /^[1-9]\d{0,14}$/;
  if ((before !== null && after !== null) ||
    [before, after].some(value => value !== null && !messageIdPattern.test(value))) {
    fail(400, 'Invalid chat history position.');
  }
  const state = await blockState(db, user.id, otherId);
  if (after !== null) {
    const messages = await db.all(`${selectChatMessages}
      WHERE application_id = ? AND application_messages.id > ?
      ORDER BY application_messages.id LIMIT 50
    `, id, Number(after));
    return { viewerId: user.id, messages, hasOlder: false, ...state };
  }
  const messages = await db.all(`${selectChatMessages}
    WHERE application_id = ? AND application_messages.id < ?
    ORDER BY application_messages.id DESC LIMIT 51
  `, id, before === null ? Number.MAX_SAFE_INTEGER : Number(before));
  return { viewerId: user.id, messages: messages.slice(0, 50).reverse(), hasOlder: messages.length > 50, ...state };
}

async function sendChatMessage(id, form, user) {
  const otherId = await requireApplicationChat(id, user);
  if (form.senderId !== user.id) {
    fail(409, 'Your signed-in account changed. Reopen the chat to send a message.', { reason: 'account-changed' });
  }
  const message = field(form.message, 'Message', 1, 1000);
  const messageKey = text(form.messageKey);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(messageKey)) fail(400, 'Reopen the chat and try sending again.');
  return db.transaction(async tx => {
    await tx.lock(blockLock(user.id, otherId));
    // Commit this chat's messages in ID order so polling cannot skip a concurrent send.
    await tx.lock(`chat:${id}`);
    await requireNotBlocked(tx, user.id, otherId);
    const inserted = await tx.insert(`
      INSERT INTO application_messages (application_id, sender_id, body, message_key, created_at)
      VALUES (?, ?, ?, ?, ?)
    `, [id, user.id, message, messageKey, new Date().toISOString()], ['application_id', 'sender_id', 'message_key']);
    const stored = await tx.get(`${selectChatMessages} WHERE application_id = ? AND sender_id = ? AND message_key = ?`,
      id, user.id, messageKey);
    if (!inserted && stored.message !== message) fail(409, 'That message draft has already been sent.');
    return stored;
  });
}

// An unresolved report or a report submitted within the last seven days blocks applying.
async function hasReportRestriction(jobId, user, tx = db) {
  if (user?.role !== 'employee') return false;
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  return Boolean(await tx.get(`SELECT id FROM reports WHERE reporter_id = ? AND target_type = 'job'
    AND target_id = ? AND (status = 'pending' OR created_at >= ?)`, user.id, jobId, cutoff));
}

// Application submissions, status changes, and job reviews.
async function applyForJob(id, form, user) {
  const owner = await db.get('SELECT employer_id FROM jobs WHERE id = ?', id);
  if (!owner) fail(404, 'This job could not be found.');
  return db.transaction(async tx => {
    // Recheck availability under the same lock used for editing jobs and accepting applicants.
    await tx.lock(`job:${id}`);
    await tx.lock(blockLock(user.id, owner.employer_id));
    const job = await findJob(id, tx);
    if (job.isSample) fail(409, 'This sample listing is for browsing. Choose a live listing to apply.');
    if (await hasReportRestriction(id, user, tx)) fail(409, 'You cannot apply to a job you recently reported or whose report is unresolved.');
    if (!job.isAvailable) fail(409, 'This job is no longer accepting applications.');
    await requireNotBlocked(tx, user.id, job.employerId);
    const message = field(form.message, 'Message', 0, 500);
    const applicationId = await tx.insert(`
      INSERT INTO applications (job_id, employee_id, message, status, created_at)
      VALUES (?, ?, ?, 'pending', ?)
    `, [id, user.id, message, new Date().toISOString()], ['job_id', 'employee_id']);
    if (!applicationId) fail(409, 'You already applied for this job.');
    return applicationById(applicationId, user.id, tx);
  });
}

async function updateApplication(id, form, user) {
  const employee = user.role === 'employee';
  const status = choice(form.status, 'application status', employee ? ['withdrawn'] : ['accepted', 'declined', 'completed', 'fired']);
  const application = await applicationById(id, user.id);
  const participantId = employee ? application?.employeeId : application?.employerId;
  if (participantId !== user.id) fail(404, 'This application could not be found.');
  return db.transaction(async tx => {
    await tx.lock(`job:${application.jobId}`);
    const requiredStatus = ['completed', 'fired'].includes(status) ? 'accepted' : 'pending';
    const otherStatus = status === 'withdrawn' ? 'accepted' : requiredStatus;
    const result = await tx.run('UPDATE applications SET status = ? WHERE id = ? AND status IN (?, ?)',
      status, id, requiredStatus, otherStatus);
    if (!result.changes) fail(409, 'This application has already moved to another status.');
    if (status === 'accepted') {
      const job = await findJob(application.jobId, tx);
      if (job.workersAccepted > job.workersNeeded) fail(409, 'This job already has enough workers.');
      if (job.workersAccepted === job.workersNeeded) {
        await tx.run("UPDATE jobs SET status = 'closed' WHERE id = ?", job.id);
      }
    }
    return applicationById(id, user.id, tx);
  });
}

function ratingValue(value, label) {
  if (!/^[1-5]$/.test(typeof value === 'number' ? String(value) : text(value))) {
    fail(400, `Give ${label} a rating from 1 to 5.`);
  }
  return Number(value);
}

async function reviewApplication(id, form, user) {
  const application = await applicationById(id, user.id);
  if (!application || (application.employeeId !== user.id && application.employerId !== user.id)) {
    fail(404, 'This application could not be found.');
  }
  if (application.status !== 'completed') fail(409, 'You can leave a review once the work is marked complete.');

  const employeeIsAuthor = user.role === 'employee';
  const recipientId = employeeIsAuthor ? application.employerId : application.employeeId;
  const rating = ratingValue(form.rating, employeeIsAuthor ? 'the employer' : 'the employee');
  const comment = field(form.comment, 'Feedback', 0, 500);
  const jobRating = employeeIsAuthor ? ratingValue(form.jobRating, 'the job') : null;
  const jobComment = employeeIsAuthor ? field(form.jobComment, 'Job feedback', 0, 500) : '';
  const reviewId = await db.insert(`
    INSERT INTO reviews (application_id, author_id, recipient_id, rating, comment, job_rating, job_comment, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `, [id, user.id, recipientId, rating, comment, jobRating, jobComment, new Date().toISOString()], ['application_id', 'author_id']);
  if (!reviewId) fail(409, 'You already reviewed this job experience.');
  return db.get(`${selectReviews} WHERE reviews.id = ?`, reviewId);
}

// Reports and their moderation actions.
const selectReports = `
  SELECT reports.id, reporter_id AS "reporterId", reporter.name AS "reporterName", target_type AS "targetType",
    target_id AS "targetId", reason, reports.status, reports.created_at AS "createdAt",
    COALESCE(job.title, account.name, chat.body) AS "targetLabel",
    COALESCE(job.employer_id, account.id, chat.sender_id) AS "targetOwnerId"
  FROM reports JOIN users AS reporter ON reporter.id = reports.reporter_id
  LEFT JOIN jobs AS job ON target_type = 'job' AND job.id = target_id
  LEFT JOIN users AS account ON target_type = 'user' AND account.id = target_id
  LEFT JOIN application_messages AS chat ON target_type = 'message' AND chat.id = target_id`;

async function reportTarget(type, id, reporterId) {
  if (type === 'job') return db.get('SELECT employer_id AS owner FROM jobs WHERE id = ? AND removed = 0', id);
  if (type === 'user') return db.get("SELECT id AS owner FROM users WHERE id = ? AND role <> 'admin' AND suspended = 0 AND status = 'approved'", id);
  return db.get(`SELECT sender_id AS owner FROM application_messages
    JOIN applications ON applications.id = application_messages.application_id
    JOIN jobs ON jobs.id = applications.job_id
    WHERE application_messages.id = ? AND (applications.employee_id = ? OR jobs.employer_id = ?)
  `, id, reporterId, reporterId);
}

async function createReport(form, user) {
  requireUser(user, null, true);
  if (user.role === 'admin') fail(403, 'Use the moderation queue to handle reports.');
  const type = choice(form.targetType, 'report target', ['job', 'user', 'message']);
  const { targetId } = form;
  if (!Number.isSafeInteger(targetId) || targetId < 1) fail(400, 'Choose a valid report target.');
  const reason = field(form.reason, 'Reason', 1, 500);
  const target = await reportTarget(type, targetId, user.id);
  if (!target || target.owner === user.id) fail(404, 'This item could not be reported.');
  const reportId = await db.transaction(async tx => {
    if (type === 'job') await tx.lock(`job:${targetId}`);
    return tx.insert(`INSERT INTO reports (reporter_id, target_type, target_id, reason, created_at)
      VALUES (?, ?, ?, ?, ?)`, [user.id, type, targetId, reason, new Date().toISOString()], ['reporter_id', 'target_type', 'target_id']);
  });
  if (!reportId) fail(409, 'You already reported this item.');
  return { reportId };
}

async function moderateReport(id, form) {
  const action = choice(form.action, 'report action', ['resolve', 'remove_job', 'suspend_user']);
  return db.transaction(async tx => {
    await tx.lock(`report:${id}`);
    const report = await tx.get(`${selectReports} WHERE reports.id = ?`, id);
    if (!report) fail(404, 'This report could not be found.');
    if (report.status !== 'pending') fail(409, 'This report has already been resolved.');
    if (action === 'remove_job') {
      if (report.targetType !== 'job') fail(400, 'Choose a report about a job to remove it.');
      await tx.lock(`job:${report.targetId}`);
      await tx.run("UPDATE jobs SET removed = 1, status = 'closed' WHERE id = ?", report.targetId);
    }
    if (action === 'suspend_user') {
      const account = await tx.get("SELECT id, email FROM users WHERE id = ? AND role <> 'admin'", report.targetOwnerId);
      if (!account) fail(404, 'This account could not be found.');
      await tx.lock(`login:${account.email}`);
      await tx.run('UPDATE users SET suspended = 1 WHERE id = ?', account.id);
      await tx.run('DELETE FROM sessions WHERE user_id = ?', account.id);
      await tx.run('DELETE FROM password_resets WHERE user_id = ?', account.id);
    }
    await tx.run("UPDATE reports SET status = 'resolved' WHERE id = ?", id);
    return { ...report, status: 'resolved' };
  });
}

// Public profiles and the moderator's ID verification queue.
async function publicProfile(id, viewer) {
  const user = await db.get(`SELECT ${publicUserFields} FROM users
    WHERE id = ? AND role IN ('employee', 'employer') AND status = 'approved' AND suspended = 0
  `, id);
  if (!user) fail(404, 'This profile could not be found.');
  if (viewer) {
    // Phone numbers are visible to the owner or an unblocked counterpart on an accepted job.
    const contact = await db.get(`SELECT phone FROM users WHERE id = ? AND (id = ? OR EXISTS (
      SELECT 1 FROM applications JOIN jobs ON jobs.id = applications.job_id
      WHERE applications.status = 'accepted' AND jobs.removed = 0 AND (
        (jobs.employer_id = ? AND applications.employee_id = ?) OR
        (jobs.employer_id = ? AND applications.employee_id = ?)
      ) AND NOT EXISTS (
        SELECT 1 FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)
      )
    ))`, id, viewer.id, id, viewer.id, viewer.id, id, id, viewer.id, viewer.id, id);
    if (contact?.phone) user.phone = contact.phone;
  }
  const reviews = await db.all(`${selectReviews}
    WHERE recipient_id = ? ORDER BY reviews.created_at DESC, reviews.id DESC
  `, id);
  const jobs = (await db.all(`${selectJobs} WHERE jobs.employer_id = ? AND ${publicJobFilter} AND ${openJobFilter}
    ORDER BY jobs.created_at DESC, jobs.id DESC`, id, matiDate.format())).map(jobResult);
  return { user, reviews, jobs, viewerId: viewer?.id ?? null };
}

function listVerificationUsers() {
  return db.all(`
    SELECT ${userFields},
      (SELECT name FROM verification_ids WHERE user_id = users.id) AS "idName",
      (SELECT submission_id FROM verification_ids WHERE user_id = users.id) AS "submissionId"
    FROM users
    WHERE users.role IN ('employee', 'employer') AND users.password IS NOT NULL
    ORDER BY (users.status = 'pending') DESC, users.created_at DESC, users.id DESC
  `);
}

async function sendVerificationId(id, response, expectedId) {
  const file = await db.get('SELECT mime, content, submission_id FROM verification_ids WHERE user_id = ?', id);
  if (!file) fail(404, 'This verification file is no longer available.');
  if (expectedId !== null) requireCurrentSubmission(expectedId, file.submission_id);
  const type = idTypes[file.mime];
  const disposition = type.extension === 'pdf' ? 'attachment' : 'inline';
  response.writeHead(200, {
    'Content-Type': file.mime,
    'Content-Length': file.content.length,
    'Content-Disposition': `${disposition}; filename="verification-id.${type.extension}"`,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': 'sandbox; default-src \'none\''
  });
  response.end(file.content);
}

function moderate(id, form) {
  const status = choice(form.status, 'moderation decision', ['approved', 'rejected']);
  return db.transaction(async tx => {
    await tx.lock(`verification:${id}`);
    const account = await tx.get(`SELECT ${userFields} FROM users WHERE id = ? AND role != 'admin'`, id);
    if (!account) fail(404, 'This account could not be found.');
    if (account.status !== 'pending') fail(409, 'This account has already been reviewed.');
    const file = await tx.get('SELECT submission_id FROM verification_ids WHERE user_id = ?', id);
    requireCurrentSubmission(text(form.submissionId), file?.submission_id);
    await tx.run('UPDATE users SET status = ? WHERE id = ?', status, id);
    await tx.run('DELETE FROM verification_ids WHERE user_id = ?', id);
    return { ...account, status };
  });
}

function resubmitId(form, user) {
  if (user.status !== 'rejected') fail(409, 'You can submit a new ID after a moderator rejects the previous one.');
  const id = verificationId(form);
  return db.transaction(async tx => {
    await tx.lock(`verification:${user.id}`);
    const result = await tx.run(`UPDATE users SET status = 'pending' WHERE id = ? AND status = 'rejected'`, user.id);
    if (!result.changes) fail(409, 'Your verification status has already changed.');
    await saveVerificationId(tx, user.id, id);
    return { ...user, status: 'pending' };
  });
}

// API routes. Start here to trace a request by its HTTP method and URL.
async function handleApi(request, response, url) {
  const method = request.method;
  const route = url.pathname;
  if (method === 'POST' || method === 'PATCH') {
    const origin = request.headers.origin;
    if (request.headers['sec-fetch-site'] === 'cross-site' || (origin && URL.parse(origin)?.host !== request.headers.host)) {
      fail(403, 'Send this request from the job finder.');
    }
  }

  if (method === 'GET' && route === '/api/meta') return sendJson(response, 200, { categories, locations, education, localAdmin });
  if (method === 'GET' && route === '/api/places') {
    return sendJson(response, 200, { places: searchPlaces(text(url.searchParams.get('q')).slice(0, 120)), barangays });
  }
  if (method === 'POST' && route === '/api/register') {
    return sendJson(response, 201, { user: await register(await readJson(request), request, response) });
  }
  if (method === 'POST' && route === '/api/login') {
    return sendJson(response, 200, { user: await login(await readJson(request), request, response) });
  }
  if (method === 'POST' && route === '/api/password-reset') {
    return sendJson(response, 200, await resetPassword(await readJson(request)));
  }
  if (method === 'POST' && route === '/api/logout') {
    await db.run('DELETE FROM sessions WHERE token = ?', sessionToken(request));
    response.setHeader('Set-Cookie', sessionCookie(request, '', 0));
    return sendJson(response, 200, { user: null });
  }

  const form = method === 'POST' || method === 'PATCH' ? await readJson(request) : null;
  const user = await signedInUser(request);
  if (method === 'GET' && route === '/api/me') return sendJson(response, 200, { user });
  if (method === 'PATCH' && route === '/api/me/profile') return sendJson(response, 200, { user: await editProfile(form, user) });
  if (method === 'POST' && route === '/api/admin/password-resets') return sendJson(response, 201, await generatePasswordReset(form, user));
  if (method === 'POST' && route === '/api/reports') return sendJson(response, 201, await createReport(form, user));
  if (method === 'GET' && route === '/api/admin/reports') {
    requireUser(user, 'admin');
    return sendJson(response, 200, { reports: await db.all(`${selectReports} ORDER BY (reports.status = 'pending') DESC, reports.id DESC`) });
  }
  if (method === 'PATCH' && route === '/api/admin/credentials') return changeAdminCredentials(form, user, request, response);
  if (method === 'POST' && route === '/api/verification') {
    requireUser(user);
    return sendJson(response, 200, { user: await resubmitId(form, user) });
  }
  if (method === 'GET' && route === '/api/jobs') return sendJson(response, 200, { jobs: await listJobs(url.searchParams, user) });
  if (method === 'POST' && route === '/api/jobs') {
    requireUser(user, 'employer', true);
    return sendJson(response, 201, { job: await createJob(form, user) });
  }
  if (method === 'GET' && route === '/api/applications') {
    requireUser(user);
    return sendJson(response, 200, { applications: await listApplications(user) });
  }
  if (method === 'GET' && route === '/api/admin/users') {
    requireUser(user, 'admin');
    return sendJson(response, 200, { users: await listVerificationUsers() });
  }

  const match = /^\/api\/(jobs|profiles|applications|admin\/users|admin\/reports)\/([1-9]\d{0,14})(?:\/(apply|review|id|messages|block))?$/.exec(route);
  if (!match) fail(404, 'This action could not be found.');
  const [, resource, identifier, action] = match;
  const id = Number(identifier);

  if (resource === 'jobs' && method === 'GET' && !action) {
    const job = await findJob(id);
    const reviews = await db.all(`${selectReviews} WHERE jobs.id = ? AND job_rating IS NOT NULL
      ORDER BY reviews.created_at DESC, reviews.id DESC`, id);
    return sendJson(response, 200, { job, reviews, application: await ownApplication(id, user), reportRestricted: await hasReportRestriction(id, user) });
  }
  if (resource === 'jobs' && method === 'PATCH' && !action) {
    requireUser(user, 'employer', true);
    return sendJson(response, 200, { job: await editJob(id, form, user) });
  }
  if (resource === 'jobs' && method === 'POST' && action === 'apply') {
    requireUser(user, 'employee', true);
    return sendJson(response, 201, { application: await applyForJob(id, form, user) });
  }
  if (resource === 'profiles' && method === 'GET' && !action) return sendJson(response, 200, await publicProfile(id, user));
  if (resource === 'applications' && method === 'PATCH' && !action) {
    requireUser(user, user?.role === 'employee' ? 'employee' : 'employer', true);
    return sendJson(response, 200, { application: await updateApplication(id, form, user) });
  }
  if (resource === 'applications' && method === 'POST' && action === 'review') {
    requireUser(user, null, true);
    return sendJson(response, 201, { review: await reviewApplication(id, form, user) });
  }
  if (resource === 'applications' && action === 'messages') {
    if (method === 'GET') return sendJson(response, 200, await listChatMessages(id, user, url.searchParams));
    if (method === 'POST') return sendJson(response, 201, { message: await sendChatMessage(id, form, user) });
  }
  if (resource === 'applications' && method === 'PATCH' && action === 'block') {
    return sendJson(response, 200, await updateBlock(id, form, user));
  }
  if (resource === 'admin/reports' && method === 'PATCH' && !action) {
    requireUser(user, 'admin');
    return sendJson(response, 200, { report: await moderateReport(id, form) });
  }
  if (resource === 'admin/users') {
    requireUser(user, 'admin');
    if (method === 'GET' && action === 'id') return sendVerificationId(id, response, url.searchParams.get('submissionId'));
    if (method === 'PATCH' && !action) return sendJson(response, 200, { user: await moderate(id, form) });
  }
  fail(404, 'This action could not be found.');
}

// Static files and the top-level HTTP error handler.
async function sendFile(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') fail(405, 'This method is unavailable.');
  let relativePath;
  try {
    relativePath = pathname === '/' ? '/index.html' : decodeURIComponent(pathname);
  } catch {
    fail(400, 'This page link is invalid.');
  }
  if (relativePath.includes('\0')) fail(400, 'This page link is invalid.');
  const file = path.resolve(publicDirectory, `.${relativePath}`);
  const mime = mimeTypes[path.extname(file).toLowerCase()];
  if (!file.startsWith(`${publicDirectory}${path.sep}`) || !mime) fail(404, 'This page could not be found.');
  let content;
  try {
    content = await fs.promises.readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR' || error.code === 'ENOTDIR') {
      fail(404, 'This page could not be found.');
    }
    throw error;
  }
  response.writeHead(200, { 'Content-Type': mime, 'Content-Length': content.length });
  response.end(request.method === 'GET' ? content : undefined);
}

// Reports why the database setup fails, without printing any setting values.
async function sendHealth(response) {
  try {
    await ready();
    await db.get('SELECT 1 AS ok');
    sendJson(response, 200, { ok: true, database: db.dialect });
  } catch (error) {
    console.error(error);
    const settings = Object.fromEntries(['DATABASE_URL', 'POSTGRES_URL', 'DATABASE_CA']
      .map(name => [name, Boolean(process.env[name]?.trim())]));
    // Driver errors can name the host or user, so only their code is shown.
    sendJson(response, 500, {
      ok: false, problem: error.code || error.message, cause: error.cause?.code, settings
    });
  }
}

async function handleRequest(request, response) {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'same-origin');
  const url = URL.parse(request.url, 'http://localhost');
  try {
    if (!url) fail(400, 'This page link is invalid.');
    if (url.pathname === '/api/health') return await sendHealth(response);
    // Form options and place search are built into the code, so they work without the database.
    if (url.pathname !== '/api/meta' && url.pathname !== '/api/places') await ready();
    if (url.pathname.startsWith('/api/')) await handleApi(request, response, url);
    else await sendFile(request, response, url.pathname);
  } catch (error) {
    if (error.details?.retryAfter) response.setHeader('Retry-After', error.details.retryAfter);
    if (!error.status) console.error(error);
    const status = error.status || 500;
    if (!url?.pathname.startsWith('/api/') && request.headers.accept?.includes('text/html')) {
      return sendPageError(response, status);
    }
    sendJson(response, status, {
      error: error.status ? error.message : 'Something went wrong. Please try again.', ...error.details
    });
  }
}

// Connect to the selected database and load sample jobs before handling requests.
async function initialize() {
  const mysqlHost = process.env.MYSQL_HOST?.trim();
  // DATABASE_URL (or Vercel's POSTGRES_URL) selects Supabase.
  const postgres = (process.env.DATABASE_URL || process.env.POSTGRES_URL)?.trim();
  if (production && !mysqlHost && !postgres) {
    throw new Error('Set DATABASE_URL for Supabase. Without it, Set MYSQL_HOST before running BountyBai in production.');
  }
  // Reject invalid database configuration before loading the driver or opening a pool.
  const mysqlPort = process.env.MYSQL_PORT?.trim() || '3306';
  if (mysqlHost && (!/^\d+$/.test(mysqlPort) || Number(mysqlPort) < 1 || Number(mysqlPort) > 65535)) {
    throw new Error('MYSQL_PORT must be a whole number between 1 and 65535.');
  }
  const mysql = mysqlHost && {
    host: mysqlHost,
    port: Number(mysqlPort),
    user: process.env.MYSQL_USER || 'root',
    password: process.env.MYSQL_PASSWORD || '',
    database: process.env.MYSQL_DATABASE || 'bountybai'
  };
  db = await createDatabase({ filename: mysql || postgres ? undefined : sqliteFilename(), mysql, postgres, searchText });
  if (db.dialect === 'sqlite') await migrateSqlite();
  await seedDatabase(db);
  const { JOB_FINDER_ADMIN_EMAIL: adminEmail, JOB_FINDER_ADMIN_PASSWORD: adminPassword } = process.env;
  if (text(adminEmail).toLowerCase() === localAdminEmail) throw new Error('Choose a different email for your moderator account.');
  await setupAdmin(adminEmail, adminPassword);
  if (localAdmin) await setupAdmin(localAdminEmail, localAdminPassword, 'admin');
}

// Run setup once per process. A failed attempt is retried on the next request.
let starting;
function ready() {
  starting ??= initialize().catch(async error => {
    starting = undefined;
    await db?.close();
    db = undefined;
    throw error;
  });
  return starting;
}

// Local use: node server.js opens a port. Vercel imports the handler instead.
async function start() {
  await ready();
  const server = http.createServer(handleRequest);
  const port = Number(process.env.PORT || 3000);
  server.listen(port, host, () => {
    console.log(`Job finder running at http://${host}:${server.address().port}`);
  });
}

if (require.main === module) {
  start().catch(error => {
    console.error(`Could not start BountyBai. ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = handleRequest;
