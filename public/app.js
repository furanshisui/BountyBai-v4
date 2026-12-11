import { createAccounts, dateLabel } from './accounts.js';
import { escapeHtml, icon } from './ui.js';
import { jobLocationLabel, renderAreaMap, renderJobMap, showStreetMap } from './maps.js';

const categoryStyles = {
  'Food & Service': ['food', 'coffee'],
  Retail: ['retail', 'bag'],
  Delivery: ['delivery', 'truck'],
  'Home Services': ['home', 'home'],
  'Admin & Office': ['office', 'briefcase'],
  Events: ['events', 'party'],
  'Skilled Trades': ['trade', 'tool'],
  Other: ['other', 'grid']
};
const payNames = { daily: 'Daily pay', package: 'Package pay' };
const pesos = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', minimumFractionDigits: 0, maximumFractionDigits: 2 });
const filters = { q: '', category: '', payType: '' };
const categories = [];
const locations = [];
const education = [];
const unreadableResponse = 'BountyBai returned an unreadable response. Please try again.';
const byId = id => document.getElementById(id);
const results = byId('job-results');
const count = byId('result-count');
const keyword = byId('search-keyword');
const resultsKeyword = byId('jobs-search-keyword');
const paySelect = byId('pay-filter');
const dialog = byId('app-dialog');
const dialogBody = byId('dialog-body');
const browsePage = byId('browse-page');
const profilePage = byId('profile-page');
const areaMap = byId('area-map');
const desktopMap = window.matchMedia('(min-width: 1050px)');
let user = null;
let sessionRevision = 0;
let sessionKnown = false;
let displayedJobs = null;
let jobsRequest = 0;
let detailRequest = 0;
let dialogOpener;
let dialogBack;
let profileRoute;
let profileBack;
let metadataRequest;
let toastTimer;
let dialogNoticeTimer;

async function api(path, { method = 'GET', body } = {}) {
  const options = { method };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error('Could not connect. Check your connection and try again.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw Object.assign(new Error(data?.error || 'Something went wrong. Please try again.'), {
      status: response.status,
      reason: data?.reason,
      retryAfter: data?.retryAfter,
      attemptsRemaining: data?.attemptsRemaining
    });
  }
  if (Object.prototype.toString.call(data) !== '[object Object]' || !Object.keys(data).length || Object.hasOwn(data, 'error')) {
    throw new Error(unreadableResponse);
  }
  return data;
}

function notify(message) {
  if (dialog.open) {
    const notice = byId('dialog-notice');
    notice.hidden = false;
    notice.textContent = message;
    clearTimeout(dialogNoticeTimer);
    dialogNoticeTimer = setTimeout(() => { notice.hidden = true; }, 5500);
    return;
  }
  const toast = byId('toast');
  toast.hidden = false;
  toast.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4200);
}

function openDialog(title, html) {
  byId('dialog-title').textContent = title;
  dialogBody.innerHTML = html;
  const ownBack = dialogBody.querySelector('[data-back-account], [data-back-jobs], [data-chat-back], [data-reset-back], [data-back-to-login], #return-from-job');
  byId('back-dialog').hidden = Boolean(ownBack) || (!dialogBack && !window.location.hash.startsWith('#job/'));
  if (!dialog.open) {
    dialogOpener = document.activeElement;
    dialog.showModal();
  }
  dialog.scrollTop = 0;
  const focus = dialogBody.querySelector('form input, form select, form textarea') || byId('close-dialog');
  focus.focus({ preventScroll: true });
  return dialogBody;
}

function rememberView(render) {
  const url = window.location.href;
  const state = history.state;
  const previousBack = dialogBack;
  const previousProfileBack = profileBack;
  return (...args) => {
    detailRequest += 1;
    if (window.location.href !== url) {
      history.replaceState(state, '', url);
      const hash = window.location.hash;
      showPage(hash.startsWith('#job/') ? state?.returnTo || '#jobs' : hash);
    }
    dialogBack = previousBack;
    profileBack = previousProfileBack;
    render(...args);
  };
}

function openSubview(render, goBack) {
  dialogBack = rememberView(goBack);
  return render();
}

function backDialog(...args) {
  if (dialogBack) return dialogBack(...args);
  closeDialog();
}

function closeDialog(resetJob = true) {
  detailRequest += 1;
  dialogBack = undefined;
  const wasOpen = dialog.open;
  if (wasOpen) dialog.close();
  const opener = dialogOpener;
  dialogOpener = null;
  dialogBody.replaceChildren();
  byId('dialog-notice').hidden = true;
  if (resetJob && window.location.hash.startsWith('#job/')) {
    const returnTo = history.state?.returnTo || '#jobs';
    history.replaceState(null, '', returnTo);
    if (returnTo.startsWith('#profile/') && profilePage.hidden) handleLocation();
  }
  if (wasOpen) {
    const fallback = !profilePage.hidden ? profilePage.querySelector('h1') : headerAccountControl();
    const target = opener?.getClientRects().length && !opener.disabled && opener !== document.body ? opener : fallback;
    target?.focus({ preventScroll: true });
  }
}

function openProfilePage(title, html) {
  if (dialog.open) closeDialog(false);
  profileRoute = window.location.hash;
  browsePage.hidden = true;
  profilePage.hidden = false;
  const back = profileBack?.route === profileRoute && profileBack.render;
  profilePage.innerHTML = `<nav class="profile-navigation" aria-label="Profile navigation">
    ${back ? `<button class="text-button" type="button" data-profile-back>${icon('arrow-left', 17)} Back</button>` : ''}
    <a class="text-button" href="#jobs">${back ? '' : icon('arrow-left', 17)} Browse jobs</a>
    </nav>
    <h1 tabindex="-1">${escapeHtml(title)}</h1><div data-profile-content>${html}</div>`;
  profilePage.querySelector('[data-profile-back]')?.addEventListener('click', () => {
    profileBack = undefined;
    back();
  });
  profilePage.querySelector('h1').focus({ preventScroll: true });
  return profilePage.querySelector('[data-profile-content]');
}

function navigateProfile(id, goBack) {
  const route = `#profile/${encodeURIComponent(id)}`;
  profileBack = goBack ? { route, render: rememberView(goBack) } : undefined;
  if (window.location.hash !== route) history.pushState(null, '', route);
  if (dialog.open) closeDialog(false);
  handleLocation({ refreshProfile: true });
}

function showJob(id, options) {
  const route = `#job/${encodeURIComponent(id)}`;
  const currentRoute = window.location.hash;
  if (currentRoute !== route) {
    const returnTo = currentRoute.startsWith('#profile/') || currentRoute === '#map' ? currentRoute : '#jobs';
    history.pushState({ returnTo }, '', route);
  }
  handleLocation(options);
}

function invalidateProfile() {
  profileRoute = '';
  profilePage.querySelector('[data-private-phone]')?.remove();
}

function onSessionChange(account) {
  sessionRevision += 1;
  sessionKnown = true;
  const changed = account?.id !== user?.id || account?.role !== user?.role;
  user = account;
  if (changed) {
    invalidateProfile();
    renderHeader();
  }
}

async function refreshSession({ canApply = () => true } = {}) {
  const request = ++sessionRevision;
  const { user: account } = await api('/api/me');
  if (account !== null && (!account?.id || !account.role)) throw new Error(unreadableResponse);
  if (request === sessionRevision && canApply()) onSessionChange(account);
  return user;
}

function headerAccountControl() {
  return byId('account-actions').querySelector('[data-account], [data-login]');
}

function renderHeader() {
  const container = byId('account-actions');
  const nav = document.querySelector('.header-nav');
  const restoreFocus = container.contains(document.activeElement) || document.activeElement.matches('.mobile-post');
  nav.querySelector('.header-post')?.remove();
  if (!user) {
    container.innerHTML = `<button class="btn btn-quiet" type="button" data-login>Log in</button>
      <button class="btn btn-outline" type="button" data-register>Sign up</button>
      <button class="btn btn-dark header-post" type="button" data-post>${icon('plus', 17)} Post a job</button>`;
    container.querySelector('[data-login]').addEventListener('click', () => accounts.showLogin());
    container.querySelector('[data-register]').addEventListener('click', () => accounts.showRegister());
  } else {
    const task = user.role === 'admin' ? 'Review IDs' : user.role === 'employee' ? 'My applications' : 'Post a job';
    container.innerHTML = `<button class="btn btn-outline" type="button" data-account>${icon('user', 17)} Account</button>
      <button class="btn btn-dark${user.role === 'employer' ? ' header-post' : ''}" type="button" data-task>${escapeHtml(task)}</button>`;
    container.querySelector('[data-account]').addEventListener('click', () => accounts.showAccount({ refresh: true }));
    container.querySelector('[data-task]').addEventListener('click', () => {
      if (user.role === 'admin') accounts.showAdmin();
      if (user.role === 'employee') accounts.showApplications();
      if (user.role === 'employer') accounts.showPostJob();
    });
  }
  container.querySelector('[data-post]')?.addEventListener('click', accounts.showPostJob);
  if (!user || user.role === 'employer') {
    nav.insertAdjacentHTML('beforeend', '<button class="nav-link header-post mobile-post" type="button">Post a job</button>');
    nav.querySelector('.mobile-post').addEventListener('click', accounts.showPostJob);
  }
  if (restoreFocus) headerAccountControl()?.focus({ preventScroll: true });
}

function categoryIcon(category) {
  const [color, symbol] = categoryStyles[category] || categoryStyles.Other;
  return `<span class="category-icon category-${color}">${icon(symbol, 21)}</span>`;
}

function renderCategories() {
  byId('categories').innerHTML = categories.map(category => `<button class="category-card" type="button" data-category="${escapeHtml(category)}" aria-pressed="${filters.category === category}">
    ${categoryIcon(category)} <span>${escapeHtml(category)}</span>
  </button>`).join('');
}

function renderFilters() {
  for (const button of byId('categories').querySelectorAll('[data-category]')) {
    button.setAttribute('aria-pressed', String(button.dataset.category === filters.category));
  }
  const chips = byId('active-filters');
  chips.innerHTML = Object.entries(filters).filter(([, value]) => value).map(([key, value]) => {
    const label = key === 'payType' ? payNames[value] : value;
    return `<button class="filter-chip" type="button" data-filter="${key}" aria-label="Remove filter: ${escapeHtml(label)}">${escapeHtml(label)} ${icon('close', 13)}</button>`;
  }).join('');
  chips.hidden = !chips.childElementCount;
  paySelect.value = filters.payType;
}

function payLabel(job) {
  return `${pesos.format(job.pay)} <small>/ ${job.payType === 'daily' ? 'day' : 'package'}</small>`;
}

function updateMap() {
  if (!areaMap.hidden) byId('map-content').innerHTML = renderAreaMap(displayedJobs);
}

function setMapOpen(open) {
  areaMap.hidden = !open;
  byId('jobs-layout').classList.toggle('has-map', open);
  byId('map-toggle').setAttribute('aria-expanded', String(open));
  byId('map-toggle-label').textContent = open ? 'Hide map' : 'Show map';
  updateMap();
}

function visitMap() {
  setMapOpen(true);
  areaMap.tabIndex = -1;
  areaMap.focus({ preventScroll: true });
  byId('jobs').scrollIntoView({ block: 'start' });
}

function jobCard(job) {
  return `<article class="job-card">
    <div class="card-top">${categoryIcon(job.category)}<span class="job-tag">${escapeHtml(job.category)}</span></div>
    <h3><a class="job-card-link" href="#job/${encodeURIComponent(job.id)}">${escapeHtml(job.title)}</a></h3>
    <p class="card-employer">${escapeHtml(job.employerName)}${job.isSample ? ' · Sample' : ''}</p>
    <div class="job-card-footer">
      <span class="card-location">${icon('pin', 15)} ${escapeHtml(job.location)}</span>
      <span class="card-pay">${payLabel(job)}</span>
    </div>
  </article>`;
}

async function loadJobs() {
  const request = ++jobsRequest;
  const params = new URLSearchParams(Object.entries(filters).filter(([, value]) => value));
  count.textContent = 'Loading local jobs…';
  results.setAttribute('aria-busy', 'true');
  try {
    const { jobs } = await api(`/api/jobs?${params}`);
    if (request !== jobsRequest) return;
    displayedJobs = jobs;
    count.textContent = `${jobs.length} ${jobs.length === 1 ? 'job' : 'jobs'} found`;
    results.innerHTML = jobs.length ? jobs.map(jobCard).join('') : `<div class="empty-state">
      <h3>No matching jobs</h3><p>Try a different keyword, category, or payment type.</p>
      <button class="btn btn-outline" id="clear-filters" type="button">Clear filters</button>
    </div>`;
    byId('clear-filters')?.addEventListener('click', clearFilters);
    updateMap();
  } catch (error) {
    if (request !== jobsRequest) return;
    count.textContent = 'Job listings unavailable';
    displayedJobs = null;
    updateMap();
    results.innerHTML = `<div class="empty-state"><h3>Could not load jobs</h3><p>${escapeHtml(error.message)}</p>
      <button class="btn btn-outline" id="retry-jobs" type="button">Try again</button></div>`;
    byId('retry-jobs').addEventListener('click', loadJobs);
  } finally {
    if (request === jobsRequest) results.setAttribute('aria-busy', 'false');
  }
}

function clearFilters() {
  for (const key of Object.keys(filters)) filters[key] = '';
  keyword.value = resultsKeyword.value = '';
  renderFilters();
  loadJobs();
  visitResults();
}

function visitResults() {
  byId('jobs-title').setAttribute('tabindex', '-1');
  byId('jobs-title').focus({ preventScroll: true });
  byId('jobs').scrollIntoView({ block: 'start' });
}

async function showJobDetails(id, applyAfterLogin) {
  const request = ++detailRequest;
  openDialog('Job details', '<p class="dialog-meta" role="status">Loading job details…</p>');
  try {
    const { job, reviews, application, reportRestricted } = await api(`/api/jobs/${encodeURIComponent(id)}`);
    if (request !== detailRequest || !dialog.open) return;
    const available = job.isAvailable !== false;
    const employerRating = job.employerReviewCount ? ` · ${job.employerRating.toFixed(1)}/5` : '';
    const feedback = reviews.length ? reviews.map(review => `<article class="dialog-item">
      <strong class="dialog-rating">${icon('star', 16)} ${escapeHtml(review.jobRating)}/5</strong>
      <p class="dialog-meta">${escapeHtml(review.authorName)}</p>
      ${review.jobComment ? `<p>${escapeHtml(review.jobComment)}</p>` : ''}
    </article>`).join('') : '<p class="dialog-empty">No job reviews yet.</p>';

    openDialog(job.title, `<div class="card-top">${categoryIcon(job.category)}<span class="job-tag">${job.isSample ? 'Sample listing · ' : ''}${escapeHtml(job.category)}</span></div>
      <a class="text-button" id="job-employer" href="#profile/${encodeURIComponent(job.employerId)}">${escapeHtml(job.employerName)}${employerRating} ${icon('arrow-up-right', 15)}</a>
      <div class="detail-meta"><span>${icon('pin', 16)} ${escapeHtml(jobLocationLabel(job))}</span><span>${icon('calendar', 16)} ${escapeHtml(job.schedule)}</span></div>
      ${!job.isSample && job.workersNeeded ? `<div class="detail-meta">
        <span class="dialog-badge">${available ? 'Open for applications' : 'Applications closed'}</span>
        <span>${escapeHtml(job.workersAccepted)} of ${escapeHtml(job.workersNeeded)} workers hired</span>
        ${job.startDate ? `<span>Starts ${dateLabel(job.startDate)}</span>` : ''}
        ${job.deadline ? `<span>Apply by ${dateLabel(job.deadline)}</span>` : ''}
      </div>` : ''}
      <p class="card-pay">${payLabel(job)}</p>
      <p class="detail-description">${escapeHtml(job.description)}</p>
      <div id="job-actions"></div>
      ${renderJobMap(job.location, job.place)}
      <section class="detail-reviews"><h3>Job reviews</h3>${feedback}</section>`);
    const returnToJob = () => showJob(job.id);
    byId('job-employer').addEventListener('click', event => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigateProfile(job.employerId, returnToJob);
    });
    const actions = byId('job-actions');
    if (!job.isSample && !sessionKnown) {
      actions.innerHTML = '<p class="dialog-meta" role="status">Checking your account…</p>';
      await initialSession;
      if (request !== detailRequest || !dialog.open) return;
    }
    if (applyAfterLogin && !job.isSample && !application && !reportRestricted && available) return accounts.apply(job);
    actions.innerHTML = job.isSample
      ? '<p class="dialog-meta">This sample listing shows how jobs look on BountyBai.</p>'
      : application
      ? `<div class="form-actions">
        <button class="btn btn-primary" id="chat-with-employer" type="button">Chat with employer</button>
        <button class="btn btn-outline" id="view-applications" type="button">View my application</button>
      </div>`
      : reportRestricted ? '<p class="dialog-meta" role="status">You cannot apply to this job while your report is unresolved or within seven days of reporting.</p>'
      : !available ? '<p class="dialog-meta">This job is no longer accepting applications.</p>'
      : user && user.role !== 'employee' ? '' : '<button class="btn btn-primary" id="apply-job" type="button">Apply for this job</button>';
    byId('apply-job')?.addEventListener('click', () => openSubview(() => accounts.apply(job), returnToJob));
    byId('view-applications')?.addEventListener('click', () => openSubview(accounts.showApplications, returnToJob));
    byId('chat-with-employer')?.addEventListener('click', () => openSubview(() => accounts.showChat(application), returnToJob));
    if (!job.isSample && user?.role !== 'admin' && user?.id !== job.employerId) {
      actions.insertAdjacentHTML('beforeend', '<button class="text-button" type="button" id="report-job">Report job</button>');
      byId('report-job').addEventListener('click', () => openSubview(() => accounts.showReport('job', job.id, job.title), returnToJob));
    }
  } catch (error) {
    if (request !== detailRequest || !dialog.open) return;
    const action = error.status === 404
      ? '<button class="btn btn-outline" type="button" id="return-from-job">Go back</button>'
      : '<button class="btn btn-outline" type="button" id="retry-job">Try again</button>';
    openDialog('Job details', `<p class="dialog-empty" role="alert">${escapeHtml(error.message)}</p>${action}`);
    byId('return-from-job')?.addEventListener('click', () => backDialog());
    byId('retry-job')?.addEventListener('click', () => showJobDetails(id, applyAfterLogin));
  }
}

function showPage(page, unknown = false) {
  for (const [name, active] of [['browse-link', !unknown && !page.startsWith('#profile/') && page !== '#map'], ['map-link', page === '#map']]) {
    const link = byId(name);
    link.classList.toggle('nav-current', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (!profilePage.hidden && page !== profileRoute) {
    profilePage.hidden = true;
    profilePage.replaceChildren();
    browsePage.hidden = false;
  }
}

function handleLocation({ applyAfterLogin, refreshProfile } = {}) {
  const hash = window.location.hash;
  const match = /^#(job|profile)\/([1-9]\d{0,14})$/.exec(hash);
  const unknown = !match && hash && !['#jobs', '#map', '#main'].includes(hash);
  const page = match?.[1] === 'job' ? history.state?.returnTo || '#jobs' : hash;
  showPage(page, unknown);
  if (unknown) {
    openProfilePage('Page not found', '<p class="dialog-empty" role="alert">This link is incomplete or out of date. Browse jobs to continue.</p>');
    window.scrollTo({ top: 0 });
    return;
  }
  if (match?.[1] === 'profile') {
    if (!refreshProfile && profileRoute === hash && !profilePage.hidden) {
      if (dialog.open) closeDialog(false);
      return;
    }
    accounts.showProfile(match[2]);
    window.scrollTo({ top: 0 });
    return;
  }
  if (match?.[1] === 'job') {
    showJobDetails(match[2], applyAfterLogin);
  } else {
    if (dialog.open) closeDialog(false);
    if (hash === '#jobs') visitResults();
    if (hash === '#map') visitMap();
    if (!hash) window.scrollTo({ top: 0 });
  }
}

function showHow() {
  openDialog('How it works', `<div class="how-steps">
    <div class="how-step"><span class="category-icon">${icon('shield')}</span><div><h3>Get verified</h3><p>Create an employee or employer account and send a valid ID for moderator review.</p></div></div>
    <div class="how-step"><span class="category-icon">${icon('briefcase')}</span><div><h3>Find work or hire locally</h3><p>Employees apply for jobs nearby. Employers post a schedule, pay, and job description, then manage applications from their accounts.</p></div></div>
    <div class="how-step"><span class="category-icon">${icon('star')}</span><div><h3>Share feedback after the job</h3><p>Both sides can review once the employer marks the work completed. Reviews appear on profiles as soon as they’re posted.</p></div></div>
  </div>`);
}

async function loadMetadata() {
  try {
    const data = await api('/api/meta');
    if ([data.categories, data.locations, data.education].some(options => !Array.isArray(options) || !options.length)) {
      throw new Error('Form options are unavailable.');
    }
    categories.push(...data.categories);
    locations.push(...data.locations);
    education.push(...data.education);
    renderCategories();
    return data.localAdmin === true;
  } catch {
    byId('categories').innerHTML = `<div class="category-error"><p class="dialog-empty">Could not load job categories.</p>
      <button id="retry-categories" class="text-button" type="button">Try again</button></div>`;
    byId('retry-categories').addEventListener('click', () => ensureMetadata().catch(() => {}), { once: true });
    throw new Error('Could not load the form options. Please try again.');
  }
}

function ensureMetadata() {
  metadataRequest ??= loadMetadata().catch(error => {
    metadataRequest = null;
    throw error;
  });
  return metadataRequest;
}

dialogBody.addEventListener('toggle', event => {
  if (event.target.matches('.job-street-map')) showStreetMap(event.target);
}, true);

const accounts = createAccounts({
  api, openDialog, closeDialog, openSubview, backDialog, openProfilePage, navigateProfile, showJob, notify, ensureMetadata,
  getUser: () => user, onSessionChange, refreshSession, invalidateProfile,
  onJobsChange: loadJobs, categories, locations, education
});

for (const placeholder of document.querySelectorAll('[data-icon]')) {
  placeholder.innerHTML = icon(placeholder.dataset.icon, placeholder.dataset.icon === 'brand' ? 23 : 20);
}

for (const input of [keyword, resultsKeyword]) {
  input.form.addEventListener('submit', event => {
    event.preventDefault();
    filters.q = input.value.trim();
    keyword.value = resultsKeyword.value = filters.q;
    renderFilters();
    loadJobs();
    visitResults();
  });
}
function setHeroMode(hire) {
  byId('find-mode').setAttribute('aria-pressed', String(!hire));
  byId('hire-mode').setAttribute('aria-pressed', String(hire));
  byId('find-panel').hidden = hire;
  byId('hire-panel').hidden = !hire;
}
byId('find-mode').addEventListener('click', () => setHeroMode(false));
byId('hire-mode').addEventListener('click', () => setHeroMode(true));
byId('hero-post').addEventListener('click', accounts.showPostJob);
byId('map-toggle').addEventListener('click', () => {
  setMapOpen(areaMap.hidden);
  if (areaMap.hidden && window.location.hash === '#map') window.location.hash = '#jobs';
});
byId('map-link').addEventListener('click', () => {
  if (window.location.hash === '#map') visitMap();
});
byId('categories').addEventListener('click', event => {
  const category = event.target.closest('[data-category]')?.dataset.category;
  if (!category) return;
  filters.category = filters.category === category ? '' : category;
  renderFilters();
  loadJobs();
  visitResults();
});
byId('all-categories').addEventListener('click', () => {
  filters.category = '';
  renderFilters();
  loadJobs();
  visitResults();
});
results.addEventListener('click', event => {
  const link = event.target.closest('.job-card-link');
  if (!link || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  showJob(link.hash.split('/')[1]);
});
byId('active-filters').addEventListener('click', event => {
  const key = event.target.closest('[data-filter]')?.dataset.filter;
  if (!key) return;
  filters[key] = '';
  if (key === 'q') keyword.value = resultsKeyword.value = '';
  renderFilters();
  loadJobs();
  visitResults();
});
paySelect.addEventListener('change', () => {
  filters.payType = paySelect.value;
  renderFilters();
  loadJobs();
});
byId('how-button').addEventListener('click', showHow);
document.querySelector('.skip-link').addEventListener('click', event => {
  event.preventDefault();
  byId('main').focus();
  byId('main').scrollIntoView({ block: 'start' });
});
byId('close-dialog').addEventListener('click', () => closeDialog());
byId('back-dialog').addEventListener('click', () => backDialog());
dialog.addEventListener('cancel', event => {
  event.preventDefault();
  closeDialog();
});
window.addEventListener('hashchange', () => {
  dialogBack = undefined;
  if (profileBack?.route !== window.location.hash) profileBack = undefined;
  handleLocation();
});

renderHeader();
setMapOpen(desktopMap.matches);
ensureMetadata().catch(() => {});
loadJobs();
const initialSession = refreshSession().catch(() => {});
handleLocation();
