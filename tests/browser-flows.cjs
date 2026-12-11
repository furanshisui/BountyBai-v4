const assert = require('node:assert/strict');

const employee = { name: 'Browser Test Employee', email: 'employee@local.test', password: 'Employee-test-927' };
const employer = { name: 'Browser Test Employer', email: 'employer@local.test', password: 'Employer-test-927' };
const moderator = { email: 'moderator@local.test', password: 'Moderator-test-927' };
const retailJob = 'Browser Test Local Job';
const eventJob = 'Browser Test Photo Job';
const withdrawalJob = 'Browser Test One-Worker Job';
const testId = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf1cAAAAASUVORK5CYII=';
const employeeQuestion = 'Where exactly should we meet? <img src="sample-address.png">';
const employerMeetingPoint = 'Meet at the Baywalk entrance next to the information booth.';
const employerFollowUp = 'I will meet you there at 8 AM on Saturday.';

module.exports = async function runEmploymentFlows({ run, eventually, send, origin, login }) {
  const quote = JSON.stringify;
  const selector = css => 'document.querySelector(' + quote(css) + ')';
  const click = css => run(selector(css) + '.click()');
  const waitFor = (expression, label) => eventually(() => run(expression), label);
  const textIs = (css, value) => selector(css) + '?.textContent.trim() === ' + quote(value);
  const includes = (css, value) => selector(css) + '?.textContent.includes(' + quote(value) + ')';
  const byHeading = (css, title) => 'Array.from(document.querySelectorAll(' + quote(css) + ')).find(element => element.querySelector("h3")?.textContent.trim() === ' + quote(title) + ')';
  const row = title => byHeading('[data-application]', title);
  const moderatorRow = title => byHeading('#dialog-body [data-account]', title);
  const managedJob = title => byHeading('[data-managed-job]', title);

  async function clickIn(expression, css) {
    await run(expression + '.querySelector(' + quote(css) + ').click()');
  }

  async function fill(values) {
    await run('Object.entries(' + quote(values) + ').forEach(([name, value]) => { document.querySelector(".dialog-form").elements.namedItem(name).value = value; });');
  }

  async function pickId(valid) {
    await run('(' + function setId(image, validType) {
      const data = validType ? Uint8Array.from(atob(image), character => character.charCodeAt(0)) : 'text fixture';
      const file = new File([data], validType ? 'fixture-id.png' : 'fixture.txt', { type: validType ? 'image/png' : 'text/plain' });
      const transfer = new DataTransfer();
      transfer.items.add(file);
      document.querySelector('.dialog-form [name="identity"]').files = transfer.files;
    }.toString() + ')(' + quote(testId) + ', ' + valid + ')');
  }

  async function logout(accountOpen = false) {
    if (!accountOpen) await click('#account-actions [data-account]');
    await waitFor('!!document.querySelector("#dialog-body [data-logout]")', 'account did not load Logout');
    await click('#dialog-body [data-logout]');
    await waitFor('!!document.querySelector("#account-actions [data-login]") && !document.querySelector("dialog").open', 'logout did not end the browser session');
  }

  async function openJob(title) {
    await waitFor('!!' + byHeading('.job-card', title), 'listing did not render for ' + title);
    await clickIn(byHeading('.job-card', title), '.job-card-link');
    await waitFor(textIs('#dialog-title', title) + ' && !!document.querySelector(".detail-description")', 'job detail did not load for ' + title);
  }

  async function applications(isEmployer) {
    if (isEmployer) {
      await click('#account-actions [data-account]');
      await waitFor('!!document.querySelector("#dialog-body [data-applications]")', 'employer account did not load applications');
      await click('#dialog-body [data-applications]');
    } else {
      await click('#account-actions [data-task]');
    }
    const title = isEmployer ? 'Manage applications' : 'My applications';
    await waitFor(textIs('#dialog-title', title) + ' && !document.querySelector("#dialog-body [data-loading]")', title + ' did not load');
  }

  async function manageJobs() {
    await click('#account-actions [data-account]');
    await waitFor('!!document.querySelector("[data-manage-jobs]")', 'employer account did not load job controls');
    await click('[data-manage-jobs]');
    await waitFor(textIs('#dialog-title', 'Manage jobs') + ' && !document.querySelector("#dialog-body [data-loading]")', 'employer jobs did not load');
  }

  async function submit() {
    await run('document.querySelector(".dialog-form").requestSubmit()');
  }

  async function verifyStatus(title, value) {
    await waitFor(row(title) + '?.querySelector(".dialog-badge").textContent === ' + quote(value), 'application did not become ' + value);
  }

  async function openChat(title) {
    await clickIn(row(title), '[data-chat]');
    await waitFor(textIs('#dialog-title', 'Application chat') + ' && !!document.querySelector("[data-chat-log]")',
      'application chat did not open for ' + title);
  }

  async function sendChatMessage(message) {
    await waitFor('!document.querySelector("[data-chat-send]").disabled', 'chat composer did not become available');
    await run('document.querySelector("[data-chat-form] [name=message]").value = ' + quote(message) +
      '; document.querySelector("[data-chat-form] [name=message]").dispatchEvent(new Event("input"));');
    await run('document.querySelector("[data-chat-form]").requestSubmit()');
  }

  async function reportFrom(button, title, reason) {
    await click(button);
    await waitFor(textIs('#dialog-title', title), title + ' did not open');
    await fill({ reason });
    await submit();
    await waitFor(`(!document.querySelector("dialog").open || !(${textIs('#dialog-title', title)})) &&
      (${includes('#dialog-notice', 'Report sent')} || ${includes('#toast', 'Report sent')})`,
      title + ' did not reach the moderators');
  }

  async function failNextPatch(fragment) {
    await run('(' + function failPatch(routeFragment) {
      const original = window.fetch;
      window.fetch = (url, options) => {
        if (!url.includes(routeFragment) || options?.method !== 'PATCH') return original(url, options);
        window.fetch = original;
        return Promise.resolve(Response.json({ error: 'Try the action again.' }, { status: 409 }));
      };
    }.toString() + ')(' + quote(fragment) + ')');
  }

  async function checkLocationChat() {
    await run('(' + function holdInitialChatRequest() {
      const original = window.fetch;
      window.fetch = (request, options) => {
        if (typeof request !== 'string' || !request.endsWith('/messages') || options.method !== 'GET') {
          return original(request, options);
        }
        window.fetch = original;
        return new Promise((resolve, reject) => {
          window.failInitialChat = () => reject(new TypeError('Simulated initial chat failure'));
        });
      };
    }.toString() + ')()');
    await openChat(retailJob);
    assert.equal(await run('document.querySelector("[data-chat-send]").disabled'), true);
    await waitFor('typeof window.failInitialChat === "function"', 'chat did not request the conversation');
    await run('window.failInitialChat()');
    await waitFor('!!document.querySelector("[data-chat-retry]")?.getClientRects().length', 'initial chat failure did not offer retry');
    await click('[data-chat-retry]');
    await waitFor('!document.querySelector("[data-chat-send]").disabled', 'chat retry did not load the empty conversation');
    assert.equal(await run('document.querySelectorAll("[data-chat-log] [data-chat-message]").length'), 0);
    await sendChatMessage('   ');
    assert.equal(await run(textIs('[data-chat-send-error]', 'Write a message before sending.')), true);

    await run('(' + function loseFirstSendResponse() {
      const original = window.fetch;
      window.chatSendKeys = [];
      window.fetch = async (request, options) => {
        if (typeof request !== 'string' || !request.endsWith('/messages') || options.method !== 'POST') {
          return original(request, options);
        }
        window.chatSendKeys.push(JSON.parse(options.body).messageKey);
        const response = await original(request, options);
        if (window.chatSendKeys.length > 1) {
          window.fetch = original;
          return response;
        }
        window.chatFirstStatus = response.status;
        await response.json();
        throw new TypeError('Simulated message sent without a response');
      };
    }.toString() + ')()');
    await sendChatMessage(employeeQuestion);
    await waitFor('window.chatFirstStatus === 201 && !!document.querySelector("[data-chat-send-error]")?.textContent.trim()',
      'lost chat response did not show an error after the message was stored');
    assert.equal(await run('document.querySelector("[data-chat-form] [name=message]").value'), employeeQuestion);
    await click('[data-chat-send]');
    await waitFor(includes('[data-chat-log]', employeeQuestion) + ' && !document.querySelector("[data-chat-form] [name=message]").value',
      'retry did not restore the sent message without losing the draft');
    const [initialKey, retryKey] = await run('window.chatSendKeys');
    assert.ok(initialKey);
    assert.equal(initialKey, retryKey);
    assert.equal(await run('document.querySelectorAll("[data-chat-log] [data-chat-message]").length'), 1);
    assert.equal(await run('!!document.querySelector("[data-chat-log] img")'), false);

    const applicationId = await run('fetch("/api/applications").then(response => response.json()).then(({ applications }) => ' +
      'applications.find(application => application.jobTitle === ' + quote(retailJob) + ').id)');
    const otherLogin = await fetch(origin + '/api/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(employer)
    });
    assert.equal(otherLogin.status, 200);
    const otherCookie = otherLogin.headers.getSetCookie()[0].split(';')[0];
    const verifiedEmployer = (await otherLogin.json()).user;
    const reply = await fetch(origin + '/api/applications/' + applicationId + '/messages', {
      method: 'POST', headers: { cookie: otherCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ senderId: verifiedEmployer.id, message: employerMeetingPoint, messageKey: 'chat-fixture-employer-poll' })
    });
    assert.equal(reply.status, 201);
    await waitFor(includes('[data-chat-log]', employerMeetingPoint), 'employee did not receive the employer reply with the chat open');
    assert.equal(await run(includes('[data-chat-log]', employer.name)), true);
    await click('[data-chat-back]');
    await verifyStatus(retailJob, 'Pending');
    await openChat(retailJob);
    await waitFor(includes('[data-chat-log]', employerMeetingPoint), 'conversation history did not survive reopening');
    await click('#close-dialog');
    await click('#account-actions [data-account]');
    await waitFor('!!document.querySelector("#dialog-body [data-logout]")', 'account did not load Logout');
    await run('(' + function holdChatLogoutRequest() {
      const original = window.fetch;
      window.fetch = (request, options) => {
        if (request !== '/api/logout') return original(request, options);
        window.fetch = original;
        return new Promise((resolve, reject) => {
          window.releaseChatLogout = () => original(request, options).then(resolve, reject);
        });
      };
    }.toString() + ')()');
    await click('#dialog-body [data-logout]');
    await waitFor('typeof window.releaseChatLogout === "function"', 'logout request was not held');
    await click('#close-dialog');
    await applications(false);
    await openChat(retailJob);
    await waitFor(includes('[data-chat-log]', employerMeetingPoint), 'chat history did not load before logout');
    await fill({ message: 'An unsent meeting-point draft' });
    await run('(' + function holdChatPollResponse() {
      const original = window.fetch;
      window.fetch = async (request, options) => {
        if (typeof request !== 'string' || !request.split('?')[0].endsWith('/messages') || options.method !== 'GET') {
          return original(request, options);
        }
        window.fetch = original;
        const response = await original(request, options);
        window.heldChatStatus = response.status;
        return new Promise(resolve => { window.releaseChatPoll = () => resolve(response); });
      };
    }.toString() + ')()');
    await waitFor('typeof window.releaseChatPoll === "function"', 'chat poll response was not held');
    assert.equal(await run('window.heldChatStatus'), 200);
    await run('window.releaseChatLogout()');
    await waitFor('!!document.querySelector("#account-actions [data-login]")', 'logout did not update the browser session');
    await run('window.releaseChatPoll()');
    await waitFor(includes('[data-chat-status]', 'unavailable for the current account'), 'a late chat poll did not clear the old account view');
    assert.equal(await run('document.querySelector("[data-chat-log]").hidden && !document.querySelector("[data-chat-log]").children.length'), true);
    assert.equal(await run('document.querySelector("[data-chat-form]").hidden && !document.querySelector("[data-chat-form] [name=message]").value'), true);
    await click('#close-dialog');
    await login(employee.email, employee.password);
    await applications(false);
    await verifyStatus(retailJob, 'Pending');
  }

  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await applications(true);
  assert.equal(await run(textIs('#dialog-body .dialog-empty', 'Applications for your jobs will appear here.')), true);
  await click('#close-dialog');
  await click('#account-actions [data-task]');
  await fill({
    title: eventJob, category: 'Events', payType: 'package', pay: '1700',
    schedule: 'Sunday, 8 AM to noon', description: 'Take and organize photos from a weekend market in Mati.'
  });
  await submit();
  await waitFor('!!' + byHeading('.job-card', eventJob), 'second posting did not publish');
  const closedJobPath = await run(byHeading('.job-card', eventJob) + '.querySelector("a").hash');
  await manageJobs();
  await clickIn(managedJob(eventJob), '[data-job-status]');
  await waitFor(managedJob(eventJob) + '?.querySelector(".dialog-badge").textContent === "Closed"', 'closed job stayed open');
  await waitFor('!' + byHeading('.job-card', eventJob), 'closed job stayed in public results');
  await run('location.hash = ' + quote(closedJobPath));
  await waitFor(includes('#job-actions', 'no longer accepting applications'), 'closed job did not explain why applications were unavailable');
  await manageJobs();
  await clickIn(managedJob(retailJob), '[data-edit-job]');
  assert.equal(await run('!!document.querySelector("[data-place-preview] .map-place-pin")'), true);
  await click('[data-back-jobs]');
  await waitFor('!!' + managedJob(eventJob), 'back button did not reopen job management');
  await clickIn(managedJob(eventJob), '[data-edit-job]');
  await fill({ workersNeeded: '3', startDate: '2099-03-01', deadline: '2099-02-28' });
  await submit();
  await waitFor(managedJob(eventJob) + '?.textContent.includes("0 of 3 workers hired")', 'job changes were not saved');
  await clickIn(managedJob(eventJob), '[data-job-status]');
  await waitFor('!!' + byHeading('.job-card', eventJob), 'reopened job did not return to public results');
  await waitFor('!!document.querySelector("[data-back-account]")', 'job management did not show Back to account');
  await click('[data-back-account]');
  await click('#dialog-body [data-post]');
  await fill({ title: withdrawalJob, category: 'Events', payType: 'daily', pay: '800',
    schedule: 'Friday morning', description: 'Set up a check-in table for a weekend market in Mati.' });
  await submit();
  await waitFor('!!' + byHeading('.job-card', withdrawalJob), 'one-worker job did not publish');
  await logout();

  await click('#account-actions [data-login]');
  await fill({ email: 'locked@local.test', password: 'Incorrect-test-value' });
  await submit();
  await waitFor(includes('#dialog-form-message', '2 attempts remaining'), 'first failed login did not show remaining attempts');
  await submit();
  await waitFor(includes('#dialog-form-message', '1 attempt remaining'), 'second failed login did not show remaining attempt');
  await submit();
  await waitFor(includes('[data-lock]', 'Too many attempts') + ' && document.querySelector(".dialog-form [type=submit]").disabled', 'third failed login did not lock the form');
  await run('const email = document.querySelector(".dialog-form [name=email]"); email.value = ' + quote(employee.email) + '; email.dispatchEvent(new Event("input"));');
  assert.equal(await run('document.querySelector(".dialog-form [type=submit]").disabled'), false);
  await click('#close-dialog');

  await openJob(retailJob);
  await click('#apply-job');
  assert.equal(await run(textIs('#dialog-title', 'Log in')), true);
  await click('#dialog-body [data-register]');
  await fill({ role: 'employee', name: employee.name, email: employee.email, password: employee.password, phone: '09171234567', education: 'College' });
  await pickId(true);
  await submit();
  await waitFor(textIs('#dialog-body .profile-summary h3', employee.name), 'employee registration did not complete');
  await click('[data-refresh]');
  await waitFor(includes('[data-verification-message]', 'still awaiting review'), 'pending verification status did not refresh');
  await click('#close-dialog');
  await openJob(retailJob);
  await click('#apply-job');
  assert.equal(await run(includes('[data-verification-message]', 'after verification')), true);
  await logout(true);

  await login(moderator.email, moderator.password);
  await click('#account-actions [data-account]');
  await waitFor('!!document.querySelector("#dialog-body [data-verification]")', 'moderator account did not load Review IDs');
  assert.equal(await run('!!document.querySelector("#dialog-body [data-change-admin-credentials]")'), false);
  await click('#dialog-body [data-verification]');
  await waitFor('!!' + moderatorRow(employee.name) + '?.querySelector("[data-decision=rejected]")', 'moderator did not see the employee ID');
  const submittedId = await run('(async () => { const response = await fetch(' + moderatorRow(employee.name) + '.querySelector("a").href); return { status: response.status, type: response.headers.get("content-type") }; })()');
  assert.deepEqual(submittedId, { status: 200, type: 'image/png' });
  await clickIn(moderatorRow(employee.name), '[data-decision=rejected]');
  await waitFor(moderatorRow(employee.name) + '?.querySelector(".dialog-badge").textContent === "ID declined"', 'moderator did not decline the first upload');
  await click('#close-dialog');
  await logout();

  await login(employee.email, employee.password);
  await click('#account-actions [data-account]');
  await waitFor('!!document.querySelector("#dialog-body [data-resubmit]")', 'employee account did not load resubmission');
  assert.equal(await run(includes('#dialog-body', 'Your ID was declined')), true);
  await click('#dialog-body [data-resubmit]');
  await pickId(false);
  await submit();
  await waitFor(textIs('#dialog-form-message', 'Choose a JPG, PNG or PDF file.'), 'resubmission did not reject the text fixture');
  await pickId(true);
  await submit();
  await waitFor(includes('#dialog-notice', 'Your new ID is awaiting moderator review') + ' && !!document.querySelector("[data-refresh]")', 'replacement ID did not reach the moderator queue');

  // A second authenticated session can approve the ID while the employee keeps their account dialog open.
  const signIn = await fetch(origin + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(moderator)
  });
  assert.equal(signIn.status, 200);
  const cookie = signIn.headers.getSetCookie()[0].split(';')[0];
  const accounts = await fetch(origin + '/api/admin/users', { headers: { cookie } });
  assert.equal(accounts.status, 200);
  const awaitingReview = (await accounts.json()).users.find(account => account.email === employee.email);
  assert.equal(awaitingReview.status, 'pending');
  const approval = await fetch(origin + '/api/admin/users/' + awaitingReview.id, {
    method: 'PATCH',
    headers: { cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: 'approved', submissionId: awaitingReview.submissionId })
  });
  assert.equal(approval.status, 200);
  await click('[data-refresh]');
  await waitFor(textIs('#dialog-body .profile-summary .dialog-badge', 'Verified'), 'employee did not see the approval after refreshing');
  await click('[data-applications]');
  await waitFor(textIs('#dialog-title', 'My applications'), 'applications did not open from Account');
  await click('#back-dialog');
  await waitFor(textIs('#dialog-title', 'My account'), 'Back from applications did not return to Account');
  await click('[data-edit-profile]');
  await fill({ bio: 'I can help with local events.', skills: 'Event setup', phone: '+639171234567' });
  await submit();
  await waitFor(includes('#dialog-notice', 'Profile updated'), 'profile changes did not save');
  await click('#dialog-body [data-profile]');
  await waitFor(textIs('#profile-page h1', employee.name), 'employee could not open their profile');
  assert.equal(await run(includes('#profile-page', 'I can help with local events.') + ' && ' +
    includes('#profile-page', 'Event setup') + ' && ' + includes('#profile-page', '+639171234567')), true);
  await click('[data-profile-back]');
  await waitFor(textIs('#dialog-title', 'My account'), 'Back from the profile did not restore Account');
  await click('#dialog-body [data-profile]');
  await waitFor(textIs('#profile-page h1', employee.name), 'the profile did not reopen after using Back');
  await click('#account-actions [data-account]');
  await waitFor('!!document.querySelector("#dialog-body [data-profile]")', 'employee account did not load its profile link');
  await click('#dialog-body [data-profile]');
  assert.equal(await run('document.querySelector("#app-dialog").open'), false);
  await click('#browse-link');
  await waitFor('!document.querySelector("#browse-page").hidden', 'return from the employee profile did not open job browsing');

  await click('#hero-post');
  assert.equal(await run(includes('#dialog-body .dialog-empty', 'verified employer account')), true);
  await click('#close-dialog');
  await applications(false);
  assert.equal(await run(textIs('#dialog-body .dialog-empty', 'Jobs you apply for will appear here.')), true);
  await click('#close-dialog');
  await logout();

  await openJob(retailJob);
  await click('#apply-job');
  await click('#dialog-body [data-register]');
  await waitFor(textIs('#dialog-title', 'Create an account'), 'register did not open from login');
  await click('#back-dialog');
  await waitFor(textIs('#dialog-title', 'Log in'), 'Back from registration did not restore login');
  await click('#back-dialog');
  await waitFor(textIs('#dialog-title', retailJob) + ' && !!document.querySelector("#apply-job")', 'Back from login did not restore the job');
  await click('#apply-job');
  await fill({ email: employee.email, password: employee.password });
  await submit();
  await waitFor(textIs('#dialog-title', 'Apply for this job'), 'signing in did not resume the job application');
  await click('#back-dialog');
  await waitFor(textIs('#dialog-title', retailJob) + ' && !!document.querySelector("#apply-job")', 'Back from the application form did not restore the job');
  await click('#apply-job');
  await fill({ message: 'I am available to help with the market.' });
  await submit();
  await verifyStatus(retailJob, 'Pending');
  await checkLocationChat();
  await clickIn(row(retailJob), '[data-job]');
  await waitFor('!!document.querySelector("#view-applications")', 'opening a job from applications did not restore job detail');
  await click('#chat-with-employer');
  await waitFor(textIs('#dialog-title', 'Application chat'), 'chat did not open from job details');
  await click('[data-chat-back]');
  await waitFor(textIs('#dialog-title', retailJob) + ' && !!document.querySelector("#view-applications")', 'Back from a job chat did not restore the job');
  await click('#view-applications');
  await verifyStatus(retailJob, 'Pending');
  await clickIn(row(retailJob), '[data-job]');
  await waitFor('!!document.querySelector("#view-applications")', 'reopening the current job route did not restore job detail');
  await click('#close-dialog');
  await openJob(eventJob);
  assert.equal(await run(includes('.detail-meta + .detail-meta', 'Apply by')), true);
  await click('#apply-job');
  await submit();
  await verifyStatus(eventJob, 'Pending');
  await openChat(eventJob);
  await waitFor('!document.querySelector("[data-chat-send]").disabled', 'second application chat did not load');
  assert.equal(await run('document.querySelectorAll("[data-chat-log] [data-chat-message]").length'), 0);
  await click('#close-dialog');
  await openJob(withdrawalJob);
  await click('#apply-job');
  await submit();
  await verifyStatus(withdrawalJob, 'Pending');
  await logout();

  await login(employer.email, employer.password);
  await applications(true);
  await openChat(retailJob);
  await waitFor(includes('[data-chat-log]', employeeQuestion), 'employer did not see the employee’s question while pending');
  await sendChatMessage(employerFollowUp);
  await waitFor(includes('[data-chat-log]', employerFollowUp), 'employer reply did not appear in the conversation');
  await click('[data-chat-back]');
  await verifyStatus(retailJob, 'Pending');
  await clickIn(row(eventJob), '[data-status-action=declined]');
  await verifyStatus(eventJob, 'Declined');
  await clickIn(row(withdrawalJob), '[data-status-action=accepted]');
  await verifyStatus(withdrawalJob, 'Accepted');
  await manageJobs();
  assert.equal(await run(managedJob(withdrawalJob) + '?.querySelector(".dialog-badge").textContent'), 'Closed');
  await clickIn(managedJob(withdrawalJob), '[data-job-status]');
  await waitFor(managedJob(withdrawalJob) + '?.querySelector(".form-message").textContent', 'reopening a full job did not explain the error');
  await applications(true);
  await clickIn(row(retailJob), '[data-status-action=accepted]');
  await verifyStatus(retailJob, 'Accepted');
  await clickIn(row(retailJob), '[data-profile]');
  await waitFor(includes('#profile-page', '+639171234567'), 'an accepted counterpart could not see the phone number');
  await applications(true);
  await clickIn(row(retailJob), '[data-status-action=completed]');
  await verifyStatus(retailJob, 'Completed');
  await clickIn(row(retailJob), '[data-review]');
  assert.equal(await run('!!document.querySelector("[name=jobRating]")'), false);
  await fill({ rating: '5', comment: 'Arrived on time and helped the team.' });
  await submit();
  await waitFor(row(retailJob) + '?.textContent.includes("Review posted")', 'employer review did not publish');
  await clickIn(row(retailJob), '[data-profile]');
  await waitFor(includes('#profile-page', 'Arrived on time and helped the team.'), 'employee profile did not show the review');
  assert.equal(await run(includes('#profile-page', '+639171234567')), true);
  await logout();
  assert.equal(await run(includes('#profile-page', '+639171234567')), false);

  await login(employee.email, employee.password);
  await applications(false);
  await verifyStatus(eventJob, 'Declined');
  await clickIn(row(withdrawalJob), '[data-status-action=withdrawn]');
  await verifyStatus(withdrawalJob, 'Withdrawn');
  await openChat(retailJob);
  await waitFor(includes('[data-chat-log]', employerFollowUp), 'employee did not see the employer’s follow-up');
  await failNextPatch('/block');
  await click('[data-chat-block]');
  await waitFor(textIs('[data-chat-send-error]', 'Try the action again.') + ' && !document.querySelector("[data-chat-block]").disabled',
    'a failed block request did not leave the toggle usable');
  await click('[data-chat-block]');
  await waitFor(textIs('[data-chat-block]', 'Unblock user') + ' && document.querySelector("[data-chat-send]").disabled',
    'blocking did not disable chat');
  await click('[data-chat-block]');
  await waitFor(textIs('[data-chat-block]', 'Block user') + ' && !document.querySelector("[data-chat-send]").disabled',
    'unblocking did not restore chat');
  await fill({ message: 'Unsent directions question' });
  await click('[data-report-message]');
  await click('#back-dialog');
  await waitFor(includes('[data-chat-log]', employerFollowUp), 'Back from report did not restore chat');
  assert.equal(await run('document.querySelector("[data-chat-form] [name=message]").value'), 'Unsent directions question');
  await reportFrom('[data-report-message]', 'Report message', 'Moderator should review the meeting instructions.');
  await waitFor(includes('[data-chat-log]', employerFollowUp), 'reporting a message did not restore chat history');
  await click('[data-chat-back]');
  await verifyStatus(retailJob, 'Completed');
  console.log('Passed private application chat before acceptance, meeting replies, live refresh, safe text rendering, send retry, and separate conversations.');
  await clickIn(row(retailJob), '[data-review]');
  await fill({ rating: '4', comment: 'The employer was helpful.', jobRating: '5', jobComment: 'The work matched the listing.' });
  await submit();
  await waitFor(row(retailJob) + '?.textContent.includes("Review posted")', 'employee review did not publish');
  await clickIn(row(retailJob), '[data-job]');
  await waitFor(includes('.detail-reviews', 'The work matched the listing.'), 'job page did not show the work review');
  assert.equal(await run(includes('#dialog-body a[href^="#profile/"]', '4.0/5')), true);
  await reportFrom('#report-job', 'Report job', 'Moderator should review the work description.');
  await waitFor(includes('.detail-reviews', 'The work matched the listing.'), 'reporting the job did not restore the details');
  await click('#dialog-body a[href^="#profile/"]');
  await waitFor(includes('#profile-page', 'The employer was helpful.'), 'employer profile did not show the review');
  await click('[data-profile-back]');
  await waitFor(textIs('#dialog-title', retailJob) + ' && !!document.querySelector("#job-employer")', 'Back from the employer profile did not restore the job');
  await click('#job-employer');
  await waitFor(includes('#profile-page', 'The employer was helpful.'), 'employer profile did not reopen after using Back');
  await reportFrom('[data-report-profile]', 'Report profile', 'Moderator should review this account.');
  await run('Array.from(document.querySelectorAll("#profile-page [data-job]")).find(job => job.textContent.trim() === ' + quote(retailJob) + ').click()');
  await waitFor(textIs('#dialog-title', retailJob), 'employer profile did not link back to its reviewed job');
  await click('#close-dialog');
  await logout();
  await click('#browse-link');
  await waitFor('!document.querySelector("#browse-page").hidden', 'guest browsing did not return from the profile');
  await openJob(retailJob);
  await click('#report-job');
  await waitFor(textIs('#dialog-title', 'Log in'), 'guest report did not ask for login');
  await fill({ email: employee.email, password: employee.password });
  await submit();
  await waitFor(textIs('#dialog-title', 'Report job'), 'logging in did not restore the report form');
  await click('#close-dialog');
  await logout();
  await login(moderator.email, moderator.password);
  await click('#account-actions [data-account]');
  await waitFor('!!document.querySelector("[data-admin-reports]")', 'moderator account did not show Reports');
  await click('[data-admin-reports]');
  await waitFor('document.querySelectorAll("[data-moderation-report]").length === 3', 'the moderation queue did not show all three reports');
  await failNextPatch('/api/admin/reports/');
  await click('[data-report-action="resolve"]');
  await waitFor(includes('[data-moderation-report] .form-message', 'Try the action again.') +
    ' && !document.querySelector(\'[data-report-action="resolve"]\').disabled', 'a failed report action did not recover');
  await click('[data-report-action="resolve"]');
  await waitFor('!!document.querySelector("[data-moderation-report] [data-status=resolved]")', 'the moderator could not resolve a report');
  await click('#close-dialog');
  await click('#account-actions [data-account]');
  await waitFor('!!document.querySelector("[data-issue-password-reset]")', 'moderator account did not show password reset');
  await click('[data-issue-password-reset]');
  await fill({ email: employee.email });
  await submit();
  await waitFor('!!document.querySelector("[data-issued-reset-code]")', 'moderator did not get a reset code');
  const code = await run('document.querySelector("[data-issued-reset-code]").value');
  await click('[data-reset-back]');
  await logout(true);
  await click('#account-actions [data-login]');
  await click('[data-reset-password]');
  await click('[data-back-to-login]');
  await click('[data-reset-password]');
  await fill({ email: employee.email, code, password: employee.password });
  await submit();
  await waitFor(includes('#dialog-body', 'Password updated'), 'the employee could not exchange their reset code');
  await fill({ email: employee.email, password: employee.password });
  await submit();
  await waitFor('!!document.querySelector("#account-actions [data-account]")', 'the employee could not log in after resetting');
  console.log('Passed Back navigation across Account, job details, forms, profiles, and private chat.');
  console.log('Passed profile editing and phone privacy, chat blocking, job/profile/message reporting, moderator resolution, and password reset.');
  console.log('Passed employee registration and ID resubmission, guest application continuation, login lockout, moderation, application decisions, and mutual reviews.');
};
