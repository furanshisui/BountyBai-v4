const assert = require('node:assert/strict');

const originalEmployer = { email: 'employer@local.test', password: 'Employer-test-927' };
const employee = { email: 'employee@local.test', password: 'Employee-test-927' };
const moderator = { email: 'moderator@local.test', password: 'Moderator-test-927' };
const identity = {
  idName: 'session-test.png',
  idData: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf1cAAAAASUVORK5CYII='
};

function installSessionTiming(initialPause) {
  const fetchFromServer = window.fetch.bind(window);
  let pauseNext = initialPause;
  const held = new Map();
  window.sessionTest = {
    pause(key) { pauseNext = key; },
    waiting(key) { return held.has(key); },
    release(key) {
      const resume = held.get(key);
      held.delete(key);
      resume();
    }
  };
  window.fetch = async (url, options) => {
    if (new URL(url, location.href).pathname !== '/api/me' || !pauseNext) return fetchFromServer(url, options);
    const key = pauseNext;
    pauseNext = null;
    const response = await fetchFromServer(url, options);
    await new Promise(resolve => held.set(key, resolve));
    return response;
  };
}

module.exports = async function checkSessionRegressions({ run, eventually, send, origin, navigate }) {
  const evaluate = (action, ...args) => run(`(${action.toString()})(${args.map(value => JSON.stringify(value)).join(',')})`);
  const wait = (expression, message) => eventually(() => run(expression), message);
  const click = selector => evaluate(selector => document.querySelector(selector).click(), selector);
  const close = () => click('#close-dialog');
  const submit = () => evaluate(() => document.querySelector('.dialog-form').requestSubmit());
  const fill = values => evaluate(values => {
    const form = document.querySelector('.dialog-form');
    for (const [name, value] of Object.entries(values)) form.elements.namedItem(name).value = value;
  }, values);
  const waitText = (selector, phrase) => eventually(() => evaluate(
    (selector, phrase) => document.querySelector(selector)?.textContent.includes(phrase), selector, phrase
  ), `${selector} did not show ${phrase}`);
  const waitHeld = key => eventually(() => evaluate(key => sessionTest.waiting(key), key), `${key} session response was not held`);
  const release = key => evaluate(async key => {
    sessionTest.release(key);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, key);

  async function browserPost(route, data) {
    return evaluate((route, data) => fetch(route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
    }).then(response => response.status), route, data);
  }

  async function request(route, data, { method = data === undefined ? 'GET' : 'POST', cookie, status = 200 } = {}) {
    const headers = data === undefined ? {} : { 'Content-Type': 'application/json' };
    if (cookie) headers.cookie = cookie;
    const response = await fetch(origin + route, { method, headers, body: JSON.stringify(data) });
    const value = await response.json();
    assert.equal(response.status, status, `${method} ${route} returned ${JSON.stringify(value)}`);
    return { value, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }

  async function newAccount(name, role, key) {
    const credentials = { name, role, email: `${key}@session.fixture.invalid`, password: 'Session-test-927' };
    const { value } = await request('/api/register', {
      ...credentials, ...identity, phone: '09171234567', education: 'College', location: 'City of Mati'
    }, { status: 201 });
    return { email: credentials.email, password: credentials.password, ...value.user };
  }

  async function openPage(name, pauseKey = null, hash = '') {
    const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(${installSessionTiming.toString()})(${JSON.stringify(pauseKey)})`
    });
    try {
      const result = await navigate(`${origin}/?sessionTest=${name}${hash}`);
      assert.equal(result.errorText, undefined);
      await wait(`new URLSearchParams(location.search).get('sessionTest') === ${JSON.stringify(name)} &&
        !!window.sessionTest && !!document.querySelector('#account-actions button')`, `Browser did not open ${name}`);
    } finally {
      await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    }
  }

  async function browserLogin(credentials, open = true) {
    if (open) await click('#account-actions [data-login]');
    await wait('!!document.querySelector(".dialog-form [name=email]")', 'Login form did not open');
    await fill({ email: credentials.email, password: credentials.password });
    await submit();
    await wait('!!document.querySelector("#account-actions [data-account]")', 'Browser did not sign in');
  }

  async function signOut() {
    await click('#account-actions [data-account]');
    await wait('!!document.querySelector("#dialog-body [data-logout]")', 'Account did not load Log out');
    await click('#dialog-body [data-logout]');
    await wait('!!document.querySelector("#account-actions [data-login]")', 'Browser did not sign out');
  }

  const replacementEmployer = await newAccount('Browser Session Employer', 'employer', 'employer');
  const pendingApplicant = await newAccount('Browser Session Applicant', 'employee', 'applicant');
  const { cookie } = await request('/api/login', moderator);
  async function decide(account, status) {
    const { value } = await request('/api/admin/users', undefined, { cookie });
    const item = value.users.find(user => user.id === account.id);
    assert.ok(item?.submissionId);
    await request(`/api/admin/users/${account.id}`, { status, submissionId: item.submissionId }, { method: 'PATCH', cookie });
  }
  await decide(replacementEmployer, 'approved');
  const { value: { jobs } } = await request('/api/jobs');
  const appliedJob = jobs.find(job => job.title === 'Browser Test Local Job');
  assert.ok(appliedJob);

  assert.equal(await browserPost('/api/logout', {}), 200);
  await openPage('startup', 'old-guest');
  await waitHeld('old-guest');
  await browserLogin(originalEmployer);
  await release('old-guest');
  await waitText('#account-actions [data-task]', 'Post a job');
  assert.equal(await evaluate(() => !!document.querySelector('#account-actions [data-login]')), false);
  console.log('PASS browser session: stale startup response preserves the signed-in header');

  const draft = { title: 'Browser account switch draft', category: 'Retail', payType: 'daily', pay: '725',
    schedule: 'Weekends', description: 'Help prepare and unpack stock in Mati City.' };
  async function openPost(values) {
    await click('#account-actions [data-task]');
    await wait('!!document.querySelector(".dialog-form [name=title]")', 'Job form did not open');
    await fill(values);
  }
  await openPost(draft);
  await evaluate(() => { window.stalePostTask = document.querySelector('#account-actions [data-task]'); });
  // Changing the shared browser cookie leaves the currently rendered draft untouched, as in another tab.
  assert.equal(await browserPost('/api/login', { email: replacementEmployer.email, password: replacementEmployer.password }), 200);
  await submit();
  await waitText('.form-message', 'Your signed-in account changed');
  await wait('document.querySelector(".dialog-form [type=submit]").disabled && !window.stalePostTask.isConnected', 'The stale draft was not locked and refreshed');
  assert.equal((await request('/api/jobs?q=' + encodeURIComponent(draft.title))).value.jobs.length, 0);
  await close();
  await openPost(draft);
  await submit();
  await waitText('#toast', 'Your job is now listed.');
  const newJob = (await request('/api/jobs?q=' + encodeURIComponent(draft.title))).value.jobs[0];
  assert.equal(newJob.employerId, replacementEmployer.id);
  console.log('PASS browser session: stale employer draft is blocked until reopened under the new account');

  await openPage('employer-job-link', 'employer-startup', `#job/${appliedJob.id}`);
  await waitHeld('employer-startup');
  assert.equal(await evaluate(() => !!document.querySelector('#apply-job')), false);
  await release('employer-startup');
  await waitText('#dialog-title', appliedJob.title);
  assert.equal(await evaluate(() => !!document.querySelector('#apply-job')), false);
  await close();
  await openPost({ ...draft, title: 'Browser expired session draft' });
  assert.equal(await browserPost('/api/logout', {}), 200);
  await submit();
  await waitText('.form-message', 'Sign in to continue.');
  await wait('document.querySelector(".dialog-form [type=submit]").disabled && !!document.querySelector("#account-actions [data-login]")', 'The expired draft was not locked and refreshed');
  await close();
  console.log('PASS browser session: a job deep link respects employer role and an expired draft is locked');

  await browserLogin(pendingApplicant);
  await click('#account-actions [data-account]');
  await wait('!!document.querySelector("#dialog-body [data-refresh]")', 'Pending verification controls did not load');
  await evaluate(() => sessionTest.pause('old-verification'));
  await click('#dialog-body [data-refresh]');
  await waitHeld('old-verification');
  await click('#dialog-body [data-logout]');
  await wait('!!document.querySelector("#account-actions [data-login]")', 'Logout in pending account did not finish');
  await release('old-verification');
  assert.equal(await evaluate(() => !!document.querySelector('#account-actions [data-account]')), false);
  console.log('PASS browser session: a late verification read cannot undo logout');

  await decide(pendingApplicant, 'rejected');
  await browserLogin(pendingApplicant);
  await click('#account-actions [data-account]');
  await wait('!!document.querySelector("#dialog-body [data-resubmit]")', 'Rejection controls did not load');
  await close();
  assert.equal(await browserPost('/api/verification', identity), 200);
  await click('#account-actions [data-account]');
  await wait('!!document.querySelector("#dialog-body [data-refresh]")', 'Opening Account did not refresh the resubmission state');
  assert.equal(await evaluate(() => !!document.querySelector('#dialog-body [data-resubmit]')), false);
  await close();
  await signOut();
  console.log('PASS browser session: Account reflects ID resubmission in another tab');

  await openPage('applied-job', null, `#job/${appliedJob.id}`);
  await wait('!!document.querySelector("#apply-job")', 'The guest could not open Apply');
  await click('#apply-job');
  await browserLogin(employee, false);
  await wait('!!document.querySelector("#view-applications")', 'Signing in from Apply did not show the existing application');
  assert.equal(await evaluate(() => !!document.querySelector('.dialog-form')), false);
  await close();
  await openPage('concurrent-application', null, `#job/${newJob.id}`);
  await wait('!!document.querySelector("#apply-job")', 'The employee could not open Apply');
  await click('#apply-job');
  assert.equal(await browserPost(`/api/jobs/${newJob.id}/apply`, { message: 'Sent from the other tab' }), 201);
  await submit();
  await wait('!!document.querySelector("#view-applications")', 'Duplicate application did not refresh the existing status');
  await waitText('#dialog-notice', 'already applied');
  await close();
  console.log('PASS browser session: existing and concurrently submitted applications do not reopen Apply');
};
