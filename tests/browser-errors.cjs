const assert = require('node:assert/strict');

function installTransport(initialRequests = []) {
  const originalFetch = window.fetch.bind(window);
  const requests = [...initialRequests];
  const waiting = new Map();

  window.testTransport = {
    enqueue(request) { requests.push(request); },
    isWaiting(key) { return waiting.has(key); },
    release(key) {
      const release = waiting.get(key);
      if (!release) throw new Error('Expected a held request: ' + key);
      waiting.delete(key);
      release();
    }
  };

  window.fetch = async (input, options) => {
    const url = new URL(input, location.href);
    const route = url.pathname + url.search;
    const method = options?.method || 'GET';
    const index = requests.findIndex(request => request.route === route && (request.method || 'GET') === method);
    if (index < 0) return originalFetch(input, options);
    const [request] = requests.splice(index, 1);
    if (request.hold) {
      await new Promise(resolve => waiting.set(request.hold, resolve));
    }
    if (request.offline) throw new TypeError('Fixture network unavailable');
    if (request.raw !== undefined) return new Response(request.raw, { status: request.status });
    if (request.body !== undefined) {
      return new Response(JSON.stringify(request.body), {
        status: request.status || 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return originalFetch(input, options);
  };
}

module.exports = async function checkBrowserErrors({ run, eventually, send, origin, navigate, captureCoverage }) {
  const evaluate = (action, ...args) => run(`(${action.toString()})(${args.map(value => JSON.stringify(value)).join(',')})`);
  const click = selector => evaluate(value => document.querySelector(value).click(), selector);
  const findText = (selector, phrase, label) => eventually(() => evaluate(
    (value, text) => document.querySelector(value)?.textContent.includes(text), selector, phrase
  ), label);
  const enqueue = request => evaluate(value => testTransport.enqueue(value), request);
  const findHeld = key => eventually(() => evaluate(value => testTransport.isWaiting(value), key), 'Browser did not pause ' + key);
  const release = key => evaluate(async value => {
    testTransport.release(value);
    // Initial response handling and DOM reactions settle before checking for stale content.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, key);
  const temporaryError = (route, method = 'GET', error = 'Temporary service error.') => ({
    route, method, status: 503, body: { error }
  });
  const submit = () => evaluate(() => document.querySelector('.dialog-form').requestSubmit());
  const close = () => click('#close-dialog');
  const search = text => evaluate(value => {
    document.querySelector('#search-keyword').value = value;
    document.querySelector('#search-form').requestSubmit();
  }, text);
  const route = hash => evaluate(value => { location.hash = value; }, hash);

  async function openPage(name, requests, hash = '') {
    const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(${installTransport.toString()})(${JSON.stringify(requests)})`
    });
    try {
      const navigation = await navigate(origin + '/?browserEdge=' + name + hash);
      assert.equal(navigation.errorText, undefined);
      await eventually(() => evaluate(value => new URLSearchParams(location.search).get('browserEdge') === value
        && !!window.testTransport && !!document.querySelector('#account-actions button'), name), 'Browser did not load ' + name);
    } finally {
      await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    }
  }

  async function check(name, test) {
    await test();
    console.log('PASS browser edge: ' + name);
  }

  const fixtureAccount = {
    id: 90001, name: 'Browser Fixture Account', email: 'browser-edge@fixture.invalid',
    status: 'approved', role: 'employer', location: 'City of Mati', education: 'College',
    createdAt: '2026-01-01T00:00:00.000Z'
  };

  await check('broken server links open a recovery page', async () => {
    for (const [path, message] of [
      ['/missing-page', 'This page could not be found.'],
      ['/%GG', 'This page link is invalid.']
    ]) {
      await navigate(origin + path);
      await findText('main h1', message, 'The browser did not display a recovery page');
      await click('main a');
      await eventually(() => run('location.hash === "#jobs" && document.querySelectorAll(".job-card").length >= 9'),
        'The recovery link did not return to available jobs');
    }
  });

  await openPage('live-navigation', []);
  await eventually(() => run('document.querySelectorAll(".category-card").length === 8'), 'Category options were unavailable');
  await eventually(() => run('document.querySelectorAll(".job-card").length >= 9'), 'Jobs were unavailable');

  await check('help, map history, and removable search filters', async () => {
    await click('#how-button');
    await findText('#dialog-title', 'How it works', 'Help dialog did not open');
    await findText('#dialog-body', 'Share feedback after the job', 'Help is missing the review explanation');
    await route('#map');
    await eventually(() => run('!document.querySelector("#app-dialog").open && !document.querySelector("#area-map").hidden'),
      'Changing the route did not close the dialog and reveal the map');
    await click('#map-link');
    assert.equal(await run('document.activeElement.id'), 'area-map');
    await click('#map-toggle');
    await eventually(() => run('location.hash === "#jobs" && document.querySelector("#area-map").hidden'),
      'Closing the map did not return to the job list');
    await click('.category-card[data-category="Food & Service"]');
    await findText('#active-filters', 'Food & Service', 'Category filter chip was absent');
    await click('#all-categories');
    assert.equal(await run('document.querySelector("#active-filters").hidden'), true);
    await search('Barista');
    await findText('#active-filters', 'Barista', 'Search filter chip was absent');
    await click('#active-filters [data-filter=q]');
    assert.equal(await run('document.querySelector("#search-keyword").value'), '');
    await eventually(() => run('document.querySelectorAll(".job-card").length >= 9'), 'Removing the search chip did not restore results');
  });

  await check('transport failure, malformed response, and retry', async () => {
    await enqueue({ route: '/api/jobs', offline: true });
    await click('#all-categories');
    await findText('.empty-state', 'Could not connect.', 'Network rejection did not display the connection error');
    await enqueue({ route: '/api/jobs', status: 503, raw: 'Maintenance response in plain text' });
    await click('#retry-jobs');
    await findText('.empty-state', 'Something went wrong.', 'Malformed HTTP error did not display its fallback text');
    for (const raw of ['Maintenance response in plain text', '{}', '[]', '{"error":"Service unavailable."}']) {
      await enqueue({ route: '/api/jobs', status: 200, raw });
      await click('#retry-jobs');
      await findText('.empty-state', 'BountyBai returned an unreadable response.', 'Malformed HTTP success did not display a useful error');
    }
    await click('#retry-jobs');
    await eventually(() => run('document.querySelectorAll(".job-card").length >= 9'), 'Retry did not restore the jobs');
  });

  await check('older searches cannot overwrite newer success', async () => {
    await enqueue({ route: '/api/jobs?q=Barista', hold: 'old-success', body: { jobs: [] } });
    await search('Barista');
    await findHeld('old-success');
    await search('Bakery');
    await findText('.job-card-link', 'Bakery', 'Newer search did not show the bakery listing');
    await release('old-success');
    assert.match(await run('document.querySelector(".job-card-link").textContent'), /Bakery/);
    assert.equal(await run('document.querySelector("#job-results").getAttribute("aria-busy")'), 'false');

    await enqueue({ ...temporaryError('/api/jobs?q=Barista'), hold: 'old-error' });
    await search('Barista');
    await findHeld('old-error');
    await search('Bakery');
    await findText('.job-card-link', 'Bakery', 'Newer search did not restore the bakery listing');
    await eventually(() => run('document.querySelector("#job-results").getAttribute("aria-busy") === "false"'),
      'The active search did not complete');
    await release('old-error');
    assert.equal(await run('document.querySelector(".empty-state")'), null);
    assert.match(await run('document.querySelector(".job-card-link").textContent'), /Bakery/);
    await click('#active-filters [data-filter=q]');
    await eventually(() => run('document.querySelectorAll(".job-card").length >= 9'), 'Removing the query did not restore the job list');
  });

  await check('job lookup errors and cancellation of pending detail', async () => {
    await route('#job/99999999');
    await findText('#dialog-body [role=alert]', 'This job could not be found.', 'Missing job did not display a useful error');
    await click('#return-from-job');
    assert.equal(await run('location.hash'), '#jobs');

    const jobHash = await run('document.querySelector(".job-card-link").hash');
    const jobRoute = '/api/jobs/' + jobHash.slice('#job/'.length);
    for (const request of [
      { route: jobRoute, hold: 'closed-success', body: { job: {}, reviews: [], application: null } },
      { ...temporaryError(jobRoute), hold: 'closed-error' }
    ]) {
      await enqueue(request);
      await route(jobHash);
      await findHeld(request.hold);
      await close();
      await release(request.hold);
      assert.equal(await run('document.querySelector("#app-dialog").open'), false);
      assert.equal(await run('location.hash'), '#jobs');
    }
  });

  await check('an inconsistent saved location shows a warning and suppresses navigation', async () => {
    const jobHash = await run('document.querySelector(".job-card-link").hash');
    const jobRoute = '/api/jobs/' + jobHash.slice('#job/'.length);
    const fixture = await (await fetch(origin + jobRoute)).json();
    const place = { ...fixture.job.place, precision: 'pin', conflict: true };
    await enqueue({ route: jobRoute, body: { ...fixture, job: { ...fixture.job, place } } });
    await route(jobHash);
    await findText('.job-map h3', 'Confirm the workplace location', 'An inconsistent job pin was presented as reliable');
    await findText('.job-map', 'Ask the employer for the correct meeting point.', 'The map did not explain how to confirm the workplace');
    assert.equal(await run('!!document.querySelector(".job-map .map-directions, .job-map .map-graphic, .job-street-map")'), false);
    await findText('.detail-description', fixture.job.description, 'The job description did not remain available');
    await close();
  });

  await check('unknown, malformed, and directly loaded job and profile links', async () => {
    for (const hash of ['#job/', '#job/%GG', '#profile/0', '#unknown']) {
      await route(hash);
      await findText('#profile-page h1', 'Page not found', 'An invalid link opened the job board without an explanation');
      await findText('#profile-page [role=alert]', 'This link is incomplete or out of date.', 'The broken link did not explain how to recover');
      await click('#profile-page a');
      await eventually(() => run('location.hash === "#jobs" && !document.querySelector("#browse-page").hidden'),
        'Browsing from an invalid link did not restore listings');
    }

    const jobHash = await run('document.querySelector(".job-card-link").hash');
    const jobRoute = '/api/jobs/' + jobHash.slice('#job/'.length);
    await route('#map');
    await eventually(() => run('!document.querySelector("#area-map").hidden'), 'Map did not open');
    await enqueue(temporaryError(jobRoute));
    await click('.job-card-link');
    await findText('#dialog-body [role=alert]', 'Temporary service error.', 'Unavailable job was not reported');
    await click('#retry-job');
    await eventually(() => run('!!document.querySelector("#dialog-body .detail-description")'), 'Retry did not restore the job details');
    await close();
    assert.equal(await run('location.hash'), '#map');
    assert.equal(await run('document.querySelector("#map-link").getAttribute("aria-current")'), 'page');

    const account = await run('fetch("/api/me").then(response => response.json()).then(data => data.user)');
    const profileHash = '#profile/' + account.id;
    await enqueue(temporaryError('/api/profiles/' + account.id));
    await route(profileHash);
    await findText('#profile-page [role=alert]', 'Temporary service error.', 'Unavailable profile was not reported');
    await click('#profile-page [data-retry-view]');
    await findText('#profile-page h1', account.name, 'Retry did not restore the profile');
    await captureCoverage();
    await send('Page.reload', { scriptToEvaluateOnLoad: 'window.profileReloaded = true' });
    await eventually(() => run('window.profileReloaded === true'), 'Profile page did not reload');
    await findText('#profile-page h1', account.name, 'Reload did not reopen the profile');
    assert.equal(await run('location.hash'), profileHash);
  });

  await check('missing and repeated profile links', async () => {
    await route('#profile/99999999');
    await findText('#profile-page [role=alert]', 'This profile could not be found.', 'Missing profile did not display a useful error');
    const account = await run('fetch("/api/me").then(response => response.json()).then(data => data.user)');
    assert.equal(account?.role, 'employee');
    await route('#profile/' + account.id);
    await findText('#profile-page h1', account.name, 'The employee profile was unavailable');
    await click('.header-actions [data-account]');
    await eventually(() => run('!!document.querySelector("#dialog-body [data-profile]")'), 'Account did not load its profile link');
    await click('#dialog-body [data-profile]');
    assert.equal(await run('document.querySelector("#app-dialog").open'), false);
    await findText('#profile-page h1', account.name, 'Reopening the active profile removed its content');
    await route('#jobs');
    await eventually(() => run('!document.querySelector("#browse-page").hidden'), 'The board did not return');
    await click('#hero-post');
    await findText('#dialog-body', 'A verified employer account is required.', 'Employees could start an employer posting');
    await close();
  });

  await check('opening the same job through an existing application', async () => {
    const application = await run('fetch("/api/applications").then(response => response.json()).then(data => data.applications[0])');
    assert.ok(application, 'Existing employee application was required');
    await route('#job/' + application.jobId);
    await eventually(() => run('!!document.querySelector("#view-applications")'), 'Job detail did not link to the existing application');
    await click('#view-applications');
    await findText('#dialog-title', 'My applications', 'Application shortcut did not open the application list');
    const selector = `#dialog-body [data-job="${application.jobId}"]`;
    await eventually(() => evaluate(value => !!document.querySelector(value), selector), 'Application did not link to its job');
    await click(selector);
    await findText('#dialog-title', application.jobTitle, 'Reopening the job for the current route did not render it');
    await close();
  });

  await check('draft search and accessible profile navigation', async () => {
    await evaluate(() => { document.querySelector('#search-keyword').value = 'Draft café'; });
    await click('.category-card');
    assert.equal(await run('document.querySelector("#search-keyword").value'), 'Draft café');
    await click('#all-categories');
    await eventually(() => run('document.querySelectorAll(".job-card").length >= 9'), 'Reset did not restore the listings');
    const sample = await run('[...document.querySelectorAll(".job-card")].find(card => card.querySelector(".card-employer").textContent.includes("Sample")).querySelector("a").hash');
    await route(sample);
    const employerLink = '#dialog-body a[href^="#profile/"]';
    await eventually(() => evaluate(selector => !!document.querySelector(selector), employerLink), 'Employer link did not load');
    const profileHash = await evaluate(selector => document.querySelector(selector).hash, employerLink);
    const targetUrl = await evaluate(selector => document.querySelector(selector).href, employerLink);
    const before = new Set((await send('Target.getTargets')).targetInfos.map(target => target.targetId));
    const position = await evaluate(selector => {
      const link = document.querySelector(selector);
      link.scrollIntoView({ block: 'center' });
      const rect = link.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }, employerLink);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, modifiers: 2, ...position });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, modifiers: 2, ...position });
    const otherTab = await eventually(async () => (await send('Target.getTargets')).targetInfos.find(target =>
      !before.has(target.targetId) && target.url === targetUrl), 'Ctrl-click did not open a new profile tab');
    assert.equal(await run('location.hash'), sample);
    await send('Target.closeTarget', { targetId: otherTab.targetId });
    await click(employerLink);
    await eventually(() => run('!!document.querySelector("#profile-page [data-job]")'), 'Employer profile jobs did not load');
    await evaluate(() => {
      const skip = document.querySelector('.skip-link');
      skip.focus();
      skip.click();
    });
    assert.equal(await run('location.hash'), profileHash);
    assert.equal(await run('document.activeElement.id'), 'main');
    const job = await evaluate(() => {
      const button = document.querySelector('#profile-page [data-job]');
      button.focus();
      button.click();
      return button.dataset.job;
    });
    await eventually(() => run('!!document.querySelector("#dialog-body .detail-description")'), 'Profile-linked job did not open');
    await send('Input.dispatchKeyEvent', { type: 'keyDown', windowsVirtualKeyCode: 27, key: 'Escape' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 27, key: 'Escape' });
    await eventually(() => run('!document.querySelector("dialog").open'), 'Escape did not close the job');
    assert.equal(await run('location.hash'), profileHash);
    assert.equal(await run('document.querySelector("#profile-page").hidden'), false);
    assert.equal(await run('document.activeElement.dataset.job'), job);
    await click('#profile-page [data-job]');
    await eventually(() => run('!!document.querySelector("#dialog-body .detail-description")'), 'Profile job did not reopen');
    await run('history.back()');
    await eventually(() => run('!document.querySelector("dialog").open'), 'Back did not return to the profile');
    assert.equal(await run('location.hash'), profileHash);
    assert.equal(await run('document.querySelector("#profile-page").hidden'), false);
  });

  await check('direct job links show public details while the account request is pending', async () => {
    const job = await run('fetch("/api/jobs").then(response => response.json()).then(({ jobs }) => jobs.find(job => !job.isSample))');
    assert.ok(job, 'An ordinary job is required to check account-dependent actions');
    const hash = '#job/' + job.id;
    await openPage('direct-job', [{ route: '/api/me', hold: 'open-session' }], hash);
    await findHeld('open-session');
    await findText('#dialog-title', job.title, 'Public job details were blocked by a pending account request');
    await findText('#job-actions [role=status]', 'Checking your account…', 'Pending job actions did not explain the wait');
    await release('open-session');
    await eventually(() => run('!!document.querySelector("#job-actions button")'), 'Account-dependent job actions did not finish');
    assert.equal(await run('location.hash'), hash);

    await openPage('close-direct-job', [{ route: '/api/me', hold: 'closed-session' }], hash);
    await findHeld('closed-session');
    await findText('#dialog-title', job.title, 'Direct job did not render before closing');
    await close();
    await release('closed-session');
    assert.equal(await run('document.querySelector("#app-dialog").open'), false);
    assert.equal(await run('location.hash'), '#jobs');
  });

  await check('metadata validation and posting before metadata arrives', async () => {
    await openPage('metadata-retry', [{ route: '/api/meta', body: { categories: ['Retail'], locations: [], education: ['College'] } }]);
    await findText('.category-error', 'Could not load job categories', 'Malformed metadata was displayed as valid');
    await click('#retry-categories');
    await eventually(() => run('document.querySelectorAll(".category-card").length === 8'), 'Valid metadata did not replace the invalid response');

    await openPage('post-metadata', [
      { route: '/api/me', body: { user: fixtureAccount } },
      { route: '/api/meta', hold: 'post-options' }
    ]);
    await findHeld('post-options');
    await findText('.header-actions [data-task]', 'Post a job', 'Employer controls did not load');
    await click('.header-actions [data-task]');
    await findText('#dialog-body [data-loading]', 'Loading…', 'Posting did not wait for required form options');
    await release('post-options');
    await eventually(() => run('document.querySelector("#dialog-body [name=category]")?.options.length === 9'),
      'Posting did not recover after metadata arrived');
    assert.equal(await run('document.querySelector("#dialog-body [name=location]").value'), 'City of Mati');
    await close();
  });

  await check('account errors reenable refresh and logout', async () => {
    const pending = { ...fixtureAccount, role: 'employee', status: 'pending' };
    await openPage('pending-refresh', [
      { route: '/api/me', body: { user: pending } },
      { route: '/api/me', body: { user: pending } },
      temporaryError('/api/me', 'GET', 'Could not refresh the fixture account.'),
      { route: '/api/me', body: { status: 'unknown' } },
      temporaryError('/api/logout', 'POST', 'Could not log out the fixture account.')
    ]);
    await findText('.header-actions [data-task]', 'My applications', 'Employee controls did not load');
    await click('.header-actions [data-account]');
    await eventually(() => run('!!document.querySelector("#dialog-body [data-refresh]")'), 'Pending account controls did not load');
    await click('#dialog-body [data-refresh]');
    await findText('#dialog-body .form-message', 'Could not refresh the fixture account.', 'Refresh failure was not reported');
    assert.equal(await run('document.querySelector("#dialog-body [data-refresh]").disabled'), false);
    await click('#dialog-body [data-refresh]');
    await findText('#dialog-body .form-message', 'BountyBai returned an unreadable response.', 'The malformed account response looked like a logout');
    await findText('.header-actions [data-task]', 'My applications', 'The malformed response removed the signed-in controls');
    await click('#dialog-body [data-logout]');
    await findText('#dialog-body .form-message', 'Could not log out the fixture account.', 'Logout failure was not reported');
    assert.equal(await run('document.querySelector("#dialog-body [data-logout]").disabled'), false);
    await close();
  });

  await check('failed application and moderation updates reenable decisions', async () => {
    const application = {
      id: 151, jobId: 152, employeeId: 153, employerId: fixtureAccount.id,
      employeeName: 'Browser Fixture Employee', employerName: fixtureAccount.name,
      jobTitle: 'Browser Fixture Listing', status: 'pending', createdAt: fixtureAccount.createdAt
    };
    await openPage('application-update', [
      { route: '/api/me', body: { user: fixtureAccount } },
      { route: '/api/me', body: { user: fixtureAccount } },
      { route: '/api/applications', body: { applications: [application] } },
      temporaryError('/api/applications/151', 'PATCH')
    ]);
    await findText('.header-actions [data-task]', 'Post a job', 'Employer controls did not load');
    await click('.header-actions [data-account]');
    await eventually(() => run('!!document.querySelector("#dialog-body [data-applications]")'), 'Employer account controls did not load');
    await click('#dialog-body [data-applications]');
    await eventually(() => run('!!document.querySelector("[data-status-action=accepted]")'), 'Application actions did not load');
    await click('[data-status-action=accepted]');
    await findText('#dialog-body .form-message', 'Temporary service error.', 'Application update failure was not reported');
    assert.equal(await run('document.querySelector("[data-status-action=accepted]").disabled'), false);
    assert.equal(await run('document.querySelector("[data-status-action=declined]").disabled'), false);
    await close();

    const moderator = { ...fixtureAccount, role: 'admin' };
    const pending = { ...fixtureAccount, id: 153, status: 'pending', role: 'employee', idName: 'fixture.png', submissionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' };
    await openPage('moderation-update', [
      { route: '/api/me', body: { user: moderator } },
      { route: '/api/admin/users', body: { users: [pending] } },
      temporaryError('/api/admin/users/153', 'PATCH')
    ]);
    await findText('.header-actions [data-task]', 'Review IDs', 'Moderator controls did not load');
    await click('.header-actions [data-task]');
    await eventually(() => run('!!document.querySelector("[data-decision=approved]")'), 'Moderator actions did not load');
    await click('[data-decision=approved]');
    await findText('#dialog-body .form-message', 'Temporary service error.', 'Moderation failure was not reported');
    assert.equal(await run('document.querySelector("[data-decision=approved]").disabled'), false);
    assert.equal(await run('document.querySelector("[data-decision=rejected]").disabled'), false);
    await close();
  });

  await check('stale application and ID decisions reload the latest rows', async () => {
    const application = {
      id: 161, jobId: 162, employeeId: 163, employerId: fixtureAccount.id,
      employeeName: 'Fixture Applicant', employerName: fixtureAccount.name, jobTitle: 'Fixture application',
      status: 'pending', createdAt: fixtureAccount.createdAt
    };
    await openPage('stale-application', [
      { route: '/api/me', body: { user: fixtureAccount } },
      { route: '/api/me', body: { user: fixtureAccount } },
      { route: '/api/applications', body: { applications: [application] } },
      { route: '/api/applications/161', method: 'PATCH', status: 409, body: { error: 'This application has already moved to another status.' } },
      { route: '/api/applications', body: { applications: [{ ...application, status: 'accepted' }] } }
    ]);
    await findText('.header-actions [data-task]', 'Post a job', 'Employer session did not load');
    await click('.header-actions [data-account]');
    await eventually(() => run('!!document.querySelector("#dialog-body [data-applications]")'), 'Employer controls did not load');
    await click('#dialog-body [data-applications]');
    await eventually(() => run('!!document.querySelector("[data-status-action=declined]")'), 'Pending application did not load');
    await click('[data-status-action=declined]');
    await findText('#dialog-body .dialog-badge', 'Accepted', 'Application did not refresh after a conflicting decision');
    assert.equal(await run('!!document.querySelector("[data-status-action=declined]")'), false);
    assert.equal(await run('!!document.querySelector("[data-status-action=completed]")'), true);
    await findText('#dialog-notice', 'already moved', 'Application status change was not announced');
    await close();

    const moderator = { ...fixtureAccount, role: 'admin' };
    const pending = { ...fixtureAccount, id: 163, status: 'pending', role: 'employee', idName: 'original.png', submissionId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' };
    const replacement = { ...pending, idName: 'replacement.png', submissionId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' };
    await openPage('stale-moderation', [
      { route: '/api/me', body: { user: moderator } },
      { route: '/api/admin/users', body: { users: [pending] } },
      { route: '/api/admin/users/163', method: 'PATCH', status: 409, body: { error: 'The ID submission has changed.' } },
      { route: '/api/admin/users', body: { users: [replacement] } }
    ]);
    await findText('.header-actions [data-task]', 'Review IDs', 'Moderator session did not load');
    await click('.header-actions [data-task]');
    await findText('#dialog-body', 'original.png', 'Original review row did not load');
    assert.equal(await run('new URL(document.querySelector("#dialog-body .form-actions a").href).searchParams.get("submissionId")'), pending.submissionId);
    await click('[data-decision=approved]');
    await findText('#dialog-body', 'replacement.png', 'Moderator queue did not refresh after a conflicting decision');
    await findText('#dialog-notice', 'ID submission has changed', 'Moderation conflict was not announced');
    assert.equal(await run('new URL(document.querySelector("#dialog-body .form-actions a").href).searchParams.get("submissionId")'), replacement.submissionId);
    await close();
  });

  await check('ID selection and login errors leave forms usable', async () => {
    const metadata = await (await fetch(origin + '/api/meta')).json();
    await openPage('invalid-ids', [
      { route: '/api/me', body: { user: null } },
      { route: '/api/meta', body: { ...metadata, localAdmin: false } },
      temporaryError('/api/login', 'POST')
    ]);
    await eventually(() => run('document.querySelectorAll(".category-card").length === 8'), 'Form metadata did not load');
    await click('.header-actions [data-register]');
    await evaluate(() => {
      const fields = { name: 'Browser Edge Employee', email: 'browser-edge@fixture.invalid', password: 'Browser-test-fixture', phone: '09171234567', education: 'College' };
      const form = document.querySelector('#dialog-body form');
      for (const [name, value] of Object.entries(fields)) form.elements.namedItem(name).value = value;
    });
    const selectId = (type, size) => evaluate((fileType, fileSize) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(fileSize)], 'test-only-id', { type: fileType }));
      document.querySelector('#dialog-body [name=identity]').files = data.files;
    }, type, size);
    await selectId('text/plain', 4);
    await submit();
    await findText('#dialog-form-message', 'Choose a JPG, PNG or PDF file.', 'Invalid ID format did not get a clear error');
    await selectId('image/png', 3 * 1024 * 1024 + 1);
    await submit();
    await findText('#dialog-form-message', 'Choose a file up to 3 MB.', 'Oversized ID did not get a clear error');
    await selectId('image/png', 4);
    await evaluate(() => {
      const OriginalReader = window.FileReader;
      window.FileReader = class extends EventTarget {
        readAsDataURL() {
          window.FileReader = OriginalReader;
          this.dispatchEvent(new Event('error'));
        }
      };
    });
    await submit();
    await findText('#dialog-form-message', 'Could not read the ID file.', 'File read error did not explain how to retry');
    assert.equal(await run('document.querySelector("#dialog-body [type=submit]").disabled'), false);
    await click('#dialog-body [data-login]');
    assert.equal(await run('!!document.querySelector("[data-admin-login]")?.getClientRects().length'), false);
    await evaluate(() => {
      document.querySelector('#dialog-body [name=email]').value = 'browser-edge@fixture.invalid';
      document.querySelector('#dialog-body [name=password]').value = 'Browser-test-fixture';
    });
    await submit();
    await findText('#dialog-form-message', 'Temporary service error.', 'Login service failure was not reported');
    assert.equal(await run('document.querySelector("#dialog-body [type=submit]").disabled'), false);
    await enqueue({ route: '/api/login', method: 'POST', raw: 'Upstream service response', status: 200 });
    await submit();
    await findText('#dialog-form-message', 'BountyBai returned an unreadable response.', 'Invalid API success closed the login form');
    assert.equal(await run('document.querySelector("#dialog-body [name=email]").value'), 'browser-edge@fixture.invalid');
    await close();
  });

  await check('admin login appears after metadata without clearing the form', async () => {
    await openPage('admin-metadata', [
      { route: '/api/me', body: { user: null } },
      { route: '/api/meta', hold: 'admin-options' }
    ]);
    await findHeld('admin-options');
    await click('#account-actions [data-login]');
    assert.equal(await run('!!document.querySelector("[data-admin-login]")?.getClientRects().length'), false);
    await evaluate(() => { document.querySelector('.dialog-form [name=email]').value = 'started@fixture.invalid'; });
    await release('admin-options');
    await eventually(() => run('document.querySelector("[data-admin-login]")?.getClientRects().length'),
      'Admin login did not appear when the feature became available');
    assert.equal(await run('document.querySelector(".dialog-form [name=email]").value'), 'started@fixture.invalid');
    await close();
  });
};
