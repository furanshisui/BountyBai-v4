import { escapeHtml, icon } from './ui.js';
import { coordinatesAtPoint, renderPlacePicker, renderPlacePreview } from './maps.js';

const roles = { employee: 'Employee', employer: 'Employer', admin: 'Moderator' };
const statuses = {
  approved: 'Verified',
  pending: 'Pending',
  resolved: 'Resolved',
  rejected: 'ID declined',
  accepted: 'Accepted',
  declined: 'Declined',
  completed: 'Completed',
  withdrawn: 'Withdrawn',
  fired: 'Fired',
  open: 'Open',
  closed: 'Closed'
};
const dateFormat = new Intl.DateTimeFormat('en-PH', {
  dateStyle: 'medium',
  timeZone: 'Asia/Manila'
});
const chatTimeFormat = new Intl.DateTimeFormat('en-PH', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila'
});
const pesoFormat = new Intl.NumberFormat('en-PH', {
  style: 'currency', currency: 'PHP', minimumFractionDigits: 0
});

function optionList(values, placeholder) {
  return `<option value="" disabled selected>${placeholder}</option>` +
    values.map((value) => `<option>${escapeHtml(value)}</option>`).join('');
}

function badge(status) {
  return `<span class="dialog-badge" data-status="${escapeHtml(status)}">${escapeHtml(statuses[status] || status)}</span>`;
}

export function dateLabel(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? dateFormat.format(date) : '';
}

function starRating(value) {
  const filled = Math.max(0, Math.min(5, Math.round(Number(value) || 0)));
  return `<span class="dialog-rating" role="img" aria-label="${escapeHtml(value)} out of 5 stars"><span aria-hidden="true">${'★'.repeat(filled)}${'☆'.repeat(5 - filled)}</span> <strong aria-hidden="true">${escapeHtml(value)}/5</strong></span>`;
}

function idField() {
  return `<label class="form-field">
    <span>Valid ID</span>
    <input name="identity" type="file" accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf" required aria-describedby="id-help">
    <small id="id-help">Upload a clear JPG, PNG or PDF up to 3 MB. Only moderators can view it while reviewing your account.</small>
  </label>`;
}

function workplaceFields() {
  return `<fieldset class="dialog-list job-place-fields">
    <legend>Workplace map</legend>
    <label class="form-field"><span>Workplace or landmark (optional)</span>
      <input name="placeQuery" type="search" maxlength="120" placeholder="e.g. Pujada Bay or Dahican"
        aria-describedby="workplace-help">
      <small id="workplace-help">Use the same meeting point as the job description. Search a nearby landmark or barangay, or place an exact workplace pin.</small>
    </label>
    <div class="form-actions">
      <button type="button" class="btn btn-outline" data-place-search>Search places</button>
      <button type="button" class="text-button" data-place-exact hidden>Use landmark as exact meeting point</button>
    </div>
    <p class="dialog-meta" role="status" data-place-status></p>
    <div class="form-actions job-place-results" data-place-results hidden></div>
    <div class="form-row">
      <label class="form-field"><span>Barangay (optional)</span>
        <select name="placeBarangay"><option value="">Choose a barangay</option></select>
      </label>
      <label class="form-field"><span>Purok (optional)</span>
        <input name="placePurok" maxlength="80" placeholder="e.g. Purok 3">
      </label>
    </div>
    <details class="job-place-manual">
      <summary>Set pin manually</summary>
      <p class="dialog-meta">Click the map or enter coordinates for an exact workplace, address, or purok.</p>
      <div class="form-actions">
        <button class="text-button" type="button" data-place-reset>Show all Mati</button>
        <a class="text-button" data-place-lookup href="https://www.google.com/maps/search/?api=1&amp;query=Mati+City"
          target="_blank" rel="noopener noreferrer">Look up address in Google Maps</a>
      </div>
      <div class="job-place-picker">${renderPlacePicker()}</div>
      <div class="form-row">
        <label class="form-field"><span>Latitude</span>
          <input name="placeLatitude" type="number" inputmode="decimal" min="-90" max="90" step="any">
        </label>
        <label class="form-field"><span>Longitude</span>
          <input name="placeLongitude" type="number" inputmode="decimal" min="-180" max="180" step="any">
        </label>
      </div>
    </details>
    <div data-place-preview></div>
  </fieldset>`;
}

async function readId(file) {
  if (!file || !file.size) throw new Error('Please choose a valid ID file.');
  if (!['image/jpeg', 'image/png', 'application/pdf'].includes(file.type)) {
    throw new Error('Choose a JPG, PNG or PDF file.');
  }
  if (file.size > 3 * 1024 * 1024) throw new Error('Choose a file up to 3 MB.');

  const idData = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result));
    reader.addEventListener('error', () => reject(new Error('Could not read the ID file. Choose it again.')));
    reader.readAsDataURL(file);
  });
  return { idName: file.name, idData };
}

export function createAccounts({
  api, openDialog, closeDialog, openSubview, backDialog, openProfilePage, navigateProfile, showJob, notify, ensureMetadata, getUser, refreshSession,
  onSessionChange, onJobsChange, invalidateProfile, categories, locations, education
}) {
  const loginLocks = new Map();

  function makeRequestKey() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  }

  function active(element) {
    const dialog = element.closest('dialog');
    return element.isConnected && !element.closest('[hidden]') && (!dialog || dialog.open);
  }

  function finishDialog(form) {
    if (active(form)) closeDialog();
  }

  function formDialog(title, fields, label, submit, footer = '') {
    const content = openDialog(title, `<form class="dialog-form">
      ${fields}
      <p class="form-message" id="dialog-form-message" role="alert" aria-atomic="true"></p>
      <div class="form-actions"><button class="btn btn-primary" type="submit">${label}</button></div>
      ${footer}
    </form>`);
    const form = content.querySelector('form');
    const button = form.querySelector('[type="submit"]');
    const message = form.querySelector('.form-message');

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (button.disabled) return;
      form.dataset.submitting = 'true';
      button.disabled = true;
      message.textContent = '';
      try {
        await submit(new FormData(form), form);
      } catch (error) {
        message.textContent = error.message;
      } finally {
        delete form.dataset.submitting;
        button.disabled = form.dataset.locked === 'true';
      }
    });
    return content;
  }

  async function loadView(open, title, load, render) {
    const content = open(title, '<p class="dialog-meta" role="status" data-loading>Loading…</p>');
    const loading = content.querySelector('[data-loading]');
    try {
      const data = await load(() => active(loading));
      if (active(loading)) render(data);
    } catch (error) {
      if (!active(loading)) return;
      const retry = [401, 403, 404].includes(error.status) ? '' :
        '<button class="btn btn-outline" type="button" data-retry-view>Try again</button>';
      const errorContent = open(title, `<p class="dialog-empty" role="alert">${escapeHtml(error.message)}</p>${retry}`);
      errorContent.querySelector('[data-retry-view]')?.addEventListener('click', () => loadView(open, title, load, render));
    }
  }

  function showLogin({ intro = '', role, afterLogin, admin = false, email = '' } = {}) {
    const identifier = admin ? 'username' : 'email';
    const footer = admin
      ? '<p class="dialog-meta"><button class="text-button" type="button" data-email-login>Email login</button></p>'
      : `<p class="dialog-meta"><button class="text-button" type="button" data-reset-password>Reset password</button></p>
        <p class="dialog-meta">New here? <button class="text-button" type="button" data-register>Create an account</button></p>
        ${role ? '' : '<p class="dialog-meta" data-admin-option hidden><button class="text-button" type="button" data-admin-login>Admin login</button></p>'}`;
    const content = formDialog(admin ? 'Admin login' : 'Log in', `
      ${intro ? `<p class="dialog-meta">${escapeHtml(intro)}</p>` : ''}
      <label class="form-field"><span>${admin ? 'Username' : 'Email'}</span>
        <input name="${identifier}" type="${admin ? 'text' : 'email'}" autocomplete="username" autocapitalize="none" maxlength="254" aria-describedby="dialog-form-message" required>
      </label>
      <label class="form-field"><span>Password</span>
        <input name="password" type="password" autocomplete="current-password" maxlength="128" aria-describedby="dialog-form-message" required>
      </label>
      <label class="form-check"><input type="checkbox" name="showPassword"> Show password</label>
      <p class="dialog-meta" data-lock role="status"></p>
    `, 'Log in', async (data, form) => {
      const login = String(data.get(identifier)).trim().toLowerCase();
      let user;
      try {
        ({ user } = await api('/api/login', { method: 'POST', body: { [identifier]: login, password: data.get('password') } }));
      } catch (error) {
        if (error.retryAfter) {
          loginLocks.set(login, Date.now() + error.retryAfter * 1000);
          updateLock();
          return;
        }
        if (error.attemptsRemaining) {
          const attempts = error.attemptsRemaining === 1 ? '1 attempt' : `${error.attemptsRemaining} attempts`;
          throw new Error(`${error.message} ${attempts} remaining.`);
        }
        throw error;
      }
      loginLocks.delete(login);
      onSessionChange(user);
      if (!active(form)) return;
      if (!afterLogin) closeDialog();
      notify(`Welcome, ${user.name}.`);
      if (afterLogin) afterLogin();
    }, footer);

    const form = content.querySelector('form');
    const loginField = form.elements.namedItem(identifier);
    if (!admin) loginField.value = email;
    const password = form.elements.namedItem('password');
    const showPassword = form.elements.namedItem('showPassword');
    const lockMessage = form.querySelector('[data-lock]');
    const submitButton = form.querySelector('[type="submit"]');
    let timer;

    function updateLock() {
      clearTimeout(timer);
      if (!active(form)) return;
      const key = loginField.value.trim().toLowerCase();
      const until = loginLocks.get(key);
      const remaining = until ? until - Date.now() : 0;
      if (remaining <= 0 && until) loginLocks.delete(key);
      form.dataset.locked = String(remaining > 0);
      submitButton.disabled = remaining > 0 || form.dataset.submitting === 'true';
      lockMessage.textContent = remaining > 0
        ? `Too many attempts. Try again in ${Math.ceil(remaining / 60000)} min.` : '';
      lockMessage.hidden = remaining <= 0;
      if (remaining > 0) timer = setTimeout(updateLock, Math.min(remaining, 60000));
    }

    loginField.addEventListener('input', updateLock);
    showPassword.addEventListener('change', () => {
      password.type = showPassword.checked ? 'text' : 'password';
    });
    form.querySelector('[data-register]')?.addEventListener('click', () => openSubview(
      () => showRegister(role), () => showLogin({ intro, role, afterLogin, email: loginField.value })));
    form.querySelector('[data-reset-password]')?.addEventListener('click', () => openSubview(
      () => showPasswordReset(loginField.value), (message, updatedEmail) => showLogin({
        intro: message ?? intro, role, afterLogin, email: updatedEmail ?? loginField.value
      })));
    form.querySelector('[data-admin-login], [data-email-login]')?.addEventListener('click',
      () => showLogin({ intro, role, afterLogin, admin: !admin }));
    const adminOption = form.querySelector('[data-admin-option]');
    if (adminOption) ensureMetadata().then(localAdmin => { adminOption.hidden = !localAdmin; }).catch(() => {});
    updateLock();
  }

  function showPasswordReset(email) {
    const content = formDialog('Reset password', `
      <p class="dialog-meta">Ask a moderator for a one-time code, then enter it within 30 minutes.</p>
      <label class="form-field"><span>Email</span>
        <input name="email" type="email" autocomplete="username" maxlength="254" value="${escapeHtml(email)}" required>
      </label>
      <label class="form-field"><span>Reset code</span>
        <input name="code" type="text" autocomplete="one-time-code" spellcheck="false" pattern="[0-9a-fA-F]{24}" maxlength="24" required>
      </label>
      <label class="form-field"><span>New password</span>
        <input name="password" type="password" autocomplete="new-password" minlength="8" maxlength="128" required>
      </label>
    `, 'Set new password', async (data, form) => {
      const body = Object.fromEntries(data);
      await api('/api/password-reset', { method: 'POST', body });
      loginLocks.delete(body.email.trim().toLowerCase());
      if (!active(form)) return;
      backDialog('Password updated. Log in with your new password.', body.email);
    }, '<button class="text-button" type="button" data-back-to-login>Back to login</button>');
    content.querySelector('[data-back-to-login]').addEventListener('click', () => backDialog());
  }

  function showRegister(role) {
    if (!education.length || !locations.length) {
      return loadView(openDialog, 'Create an account', ensureMetadata, () => showRegister(role));
    }
    const content = formDialog('Create an account', `
      <label class="form-field"><span>I'm here to</span>
        <select name="role" required>
          <option value="employee"${role === 'employer' ? '' : ' selected'}>Find work</option>
          <option value="employer"${role === 'employer' ? ' selected' : ''}>Hire someone</option>
        </select>
      </label>
      <label class="form-field"><span>Full name</span>
        <input name="name" autocomplete="name" minlength="2" maxlength="80" required>
      </label>
      <label class="form-field"><span>Email</span>
        <input name="email" type="email" autocomplete="username" maxlength="254" required>
      </label>
      <label class="form-field"><span>Phone number</span>
        <input name="phone" type="tel" autocomplete="tel" minlength="7" maxlength="32" required aria-describedby="register-phone-help">
        <small id="register-phone-help">Enter 7 to 15 digits, including country code if applicable.</small>
      </label>
      <label class="form-field"><span>Password</span>
        <input name="password" type="password" autocomplete="new-password" minlength="8" maxlength="128" required aria-describedby="password-help">
        <small id="password-help">Use at least 8 characters.</small>
      </label>
      <div class="form-row">
        <label class="form-field"><span>Highest education completed</span>
          <select name="education" required>${optionList(education, 'Choose a level')}</select>
        </label>
        <label class="form-field"><span>Work area</span>
          <input name="location" value="${escapeHtml(locations[0])}" readonly>
        </label>
      </div>
      ${idField()}
    `, 'Submit registration', async (data, form) => {
      const body = {
        role: data.get('role'),
        name: data.get('name'),
        email: data.get('email'),
        phone: data.get('phone'),
        password: data.get('password'),
        education: data.get('education'),
        location: data.get('location'),
        ...await readId(data.get('identity'))
      };
      const { user } = await api('/api/register', { method: 'POST', body });
      onSessionChange(user);
      if (active(form)) {
        closeDialog();
        showAccount();
      }
      notify('Registration submitted for ID verification.');
    }, '<p class="dialog-meta">Already registered? <button class="text-button" type="button" data-login>Log in</button></p>');

    content.querySelector('[data-login]').addEventListener('click', () => showLogin());
  }

  function showProfile(id) {
    const open = openProfilePage || openDialog;
    return loadView(open, 'Profile', () => api(`/api/profiles/${encodeURIComponent(id)}`), ({ user, reviews, jobs, viewerId }) => {
      const average = reviews.length
        ? (reviews.reduce((total, review) => total + review.rating, 0) / reviews.length).toFixed(1)
        : null;
      const phone = viewerId === getUser()?.id && user.phone;
      const initials = user.name.split(/\s+/).slice(0, 2).map((word) => word[0]).join('').toUpperCase();
      const listing = jobs.length ? `<section class="dialog-list" aria-labelledby="profile-jobs">
        <h2 id="profile-jobs">Job posts</h2>
        ${jobs.map((job) => `<article class="dialog-item">
          <button class="text-button" type="button" data-job="${escapeHtml(job.id)}">${escapeHtml(job.title)}</button>
          <p class="dialog-meta">${escapeHtml(job.category)} · ${escapeHtml(job.location)} · ${pesoFormat.format(job.pay)} ${job.payType === 'daily' ? 'per day' : 'per package'}</p>
        </article>`).join('')}
      </section>` : '';
      const feedback = reviews.length ? reviews.map((review) => `<article class="dialog-item">
        ${starRating(review.rating)}
        <p class="dialog-meta"><strong>${escapeHtml(review.authorName)}</strong> ·
          ${review.jobRemoved ? escapeHtml(review.jobTitle) : `<button class="text-button" type="button" data-job="${escapeHtml(review.jobId)}">${escapeHtml(review.jobTitle)}</button>`} ·
          ${dateLabel(review.createdAt)}</p>
        ${review.comment ? `<p>${escapeHtml(review.comment)}</p>` : ''}
      </article>`).join('') : '<p class="dialog-empty">No feedback yet. Reviews appear after completed jobs.</p>';

      const content = open(user.name, `<div class="profile-summary">
        <span class="profile-avatar" aria-hidden="true">${escapeHtml(initials)}</span>
        <div>
          <p class="dialog-meta">${escapeHtml(roles[user.role])} · ${escapeHtml(user.location)}</p>
          <p class="dialog-meta">Education · ${escapeHtml(user.education)}</p>
          ${badge(user.status)}
        </div>
      </div>
      ${user.bio || user.skills || phone ? `<section class="dialog-list" aria-labelledby="profile-about">
        <h2 id="profile-about">About</h2>
        ${user.bio ? `<p>${escapeHtml(user.bio)}</p>` : ''}
        ${user.skills ? `<p><strong>Skills</strong> ${escapeHtml(user.skills)}</p>` : ''}
        ${phone ? `<p data-private-phone><strong>Phone</strong> ${escapeHtml(phone)}</p>` : ''}
      </section>` : ''}
      ${getUser()?.id !== user.id && getUser()?.role !== 'admin' ?
        '<button class="text-button" type="button" data-report-profile>Report profile</button>' : ''}
      <section class="dialog-list" aria-labelledby="profile-reviews">
        <h2 id="profile-reviews">Ratings and feedback${average ? ` · ${reviews.length}` : ''}</h2>
        ${average ? starRating(average) : ''}
        ${feedback}
      </section>${listing}`);

      for (const job of content.querySelectorAll('[data-job]')) {
        job.addEventListener('click', () => showJob(job.dataset.job));
      }
      content.querySelector('[data-report-profile]')?.addEventListener('click', () => openSubview(
        () => showReport('user', user.id, user.name), () => closeDialog(false)));
    });
  }

  const visitProfile = navigateProfile || showProfile;

  function showAccount({ refresh = false } = {}) {
    if (refresh) return loadView(openDialog, 'My account', canApply => refreshSession({ canApply }), renderAccount);
    return renderAccount(getUser());
  }

  function renderAccount(user) {
    if (!user) return showLogin();
    const actions = user.role === 'admin'
      ? `<button class="btn btn-primary" type="button" data-verification>Review IDs</button>
        <button class="btn btn-outline" type="button" data-admin-reports>Review reports</button>
        <button class="btn btn-outline" type="button" data-issue-password-reset>Generate password reset code</button>
        ${user.adminUsername ? '<button class="btn btn-outline" type="button" data-change-admin-credentials>Change admin credentials</button>' : ''}`
      : `${user.status === 'approved' ? '<button class="btn btn-primary" type="button" data-profile>View my profile</button>' : ''}
        <button class="btn btn-outline" type="button" data-edit-profile>Edit profile</button>
        <button class="btn btn-outline" type="button" data-applications>${user.role === 'employer' ? 'Manage applications' : 'My applications'}</button>
        ${user.role === 'employer' ? '<button class="btn btn-outline" type="button" data-post>Post a job</button>' : ''}
        ${user.role === 'employer' && user.status === 'approved' ? '<button class="btn btn-outline" type="button" data-manage-jobs>Manage jobs</button>' : ''}
        ${user.status === 'pending' ? '<button class="btn btn-outline" type="button" data-refresh>Check verification status</button>' : ''}
        ${user.status === 'rejected' ? '<button class="btn btn-outline" type="button" data-resubmit>Submit a new ID</button>' : ''}`;
    const verification = user.status === 'pending'
      ? `<p class="dialog-meta" role="status" data-verification-message>Your ID is awaiting review. You can ${user.role === 'employer' ? 'post jobs' : 'apply for jobs'} after verification.</p>`
      : user.status === 'rejected' ? '<p class="dialog-meta">Your ID was declined. Upload a new copy to request another review.</p>' : '';
    const content = openDialog('My account', `<div class="profile-summary">
      <div>
        <h3>${escapeHtml(user.name)}</h3>
        <p class="dialog-meta">${escapeHtml(user.adminUsername || user.email)} · ${escapeHtml(roles[user.role])}</p>
      </div>${badge(user.status)}
    </div>
    ${verification}
    <p class="form-message" role="alert" aria-atomic="true"></p>
    <div class="form-actions">${actions}<button class="text-button" type="button" data-logout>Log out</button></div>`);

    const accountSubview = render => () => openSubview(render, showAccount);
    content.querySelector('[data-profile]')?.addEventListener('click', () => visitProfile(user.id, showAccount));
    content.querySelector('[data-edit-profile]')?.addEventListener('click', accountSubview(() => showEditProfile(user)));
    content.querySelector('[data-applications]')?.addEventListener('click', accountSubview(showApplications));
    content.querySelector('[data-post]')?.addEventListener('click', accountSubview(showPostJob));
    content.querySelector('[data-manage-jobs]')?.addEventListener('click', accountSubview(showManageJobs));
    content.querySelector('[data-verification]')?.addEventListener('click', accountSubview(showAdmin));
    content.querySelector('[data-admin-reports]')?.addEventListener('click', accountSubview(showAdminReports));
    content.querySelector('[data-issue-password-reset]')?.addEventListener('click', accountSubview(showIssuePasswordReset));
    content.querySelector('[data-change-admin-credentials]')?.addEventListener('click', accountSubview(() => showAdminCredentials(user)));
    content.querySelector('[data-resubmit]')?.addEventListener('click', accountSubview(showResubmit));
    const refresh = content.querySelector('[data-refresh]');
    const logout = content.querySelector('[data-logout]');
    const errorMessage = content.querySelector('.form-message');
    refresh?.addEventListener('click', async () => {
      refresh.disabled = true;
      errorMessage.textContent = '';
      try {
        const canApply = () => active(refresh) && !logout.disabled;
        const latestUser = await refreshSession({ canApply });
        if (!canApply()) return;
        if (latestUser?.id === user.id && latestUser.status === 'pending') {
          content.querySelector('[data-verification-message]').textContent = 'Your ID is still awaiting review.';
        } else {
          renderAccount(latestUser);
        }
      } catch (error) {
        errorMessage.textContent = error.message;
      } finally {
        refresh.disabled = false;
      }
    });
    logout.addEventListener('click', async () => {
      logout.disabled = true;
      try {
        await api('/api/logout', { method: 'POST' });
        finishDialog(logout);
        onSessionChange(null);
        notify('You are logged out.');
      } catch (error) {
        errorMessage.textContent = error.message;
        logout.disabled = false;
      }
    });
  }

  function showEditProfile(user) {
    formDialog('Edit profile', `
      <label class="form-field"><span>Bio (optional)</span>
        <textarea name="bio" rows="4" maxlength="500">${escapeHtml(user.bio || '')}</textarea>
      </label>
      <label class="form-field"><span>Skills (optional)</span>
        <input name="skills" maxlength="300" placeholder="e.g. Carpentry, painting" value="${escapeHtml(user.skills || '')}">
      </label>
      <label class="form-field"><span>Phone (optional)</span>
        <input name="phone" type="tel" autocomplete="tel" maxlength="32" required value="${escapeHtml(user.phone || '')}" aria-describedby="phone-help">
        <small id="phone-help">Only someone with an accepted application with you can see your phone number.</small>
      </label>
    `, 'Save profile', async (data, form) => {
      const { user: updated } = await api('/api/me/profile', {
        method: 'PATCH', body: { ...Object.fromEntries(data), accountId: user.id }
      });
      if (getUser()?.id !== user.id) return;
      onSessionChange(updated);
      invalidateProfile();
      if (active(form)) backDialog();
      notify('Profile updated.');
    });
  }

  function showReport(targetType, targetId, label) {
    const user = getUser();
    if (!user) return showLogin({
      intro: 'Log in to send a report.',
      afterLogin: () => showReport(targetType, targetId, label)
    });
    if (user.role === 'admin' || (targetType === 'user' && targetId === user.id)) return notify('This account cannot report this item.');
    const titles = { job: 'Report job', user: 'Report profile', message: 'Report message' };
    formDialog(titles[targetType], `
      <p class="dialog-meta">${escapeHtml(label)}</p>
      <label class="form-field"><span>Reason</span>
        <textarea name="reason" rows="3" maxlength="500" required></textarea>
      </label>
    `, 'Send report', async (data, form) => {
      await api('/api/reports', { method: 'POST', body: { targetType, targetId, reason: data.get('reason') } });
      if (active(form)) backDialog();
      notify(targetType === 'job' && user.role === 'employee' ? 'Report sent. You cannot apply to this job while the report is unresolved or within seven days of reporting.' : 'Report sent to the moderators.');
    });
  }

  function showIssuePasswordReset() {
    const moderator = getUser();
    formDialog('Generate password reset code', `
      <label class="form-field"><span>Account email</span>
        <input name="email" type="email" maxlength="254" required>
      </label>
    `, 'Generate code', async (data, form) => {
      const { code, expiresAt } = await api('/api/admin/password-resets', { method: 'POST', body: { email: data.get('email') } });
      if (!active(form) || getUser()?.id !== moderator.id) return;
      const content = openDialog('Password reset code', `
        <p class="dialog-meta">Share this code directly with the account owner. It can be used once and expires at ${chatTimeFormat.format(new Date(expiresAt))} (Mati time).</p>
        <label class="form-field"><span>Reset code</span><input data-issued-reset-code value="${escapeHtml(code)}" readonly></label>
        <button class="text-button" type="button" data-reset-back>Back to account</button>`);
      content.querySelector('[data-reset-back]').addEventListener('click', () => backDialog());
    });
  }

  function showAdminCredentials(user) {
    const content = formDialog('Change admin credentials', `
      <label class="form-field"><span>Username</span>
        <input name="username" value="${escapeHtml(user.adminUsername)}" autocomplete="username" autocapitalize="none"
          minlength="3" maxlength="32" pattern="[A-Za-z0-9_\\-]{3,32}" aria-describedby="admin-username-help" required>
        <small id="admin-username-help">Use 3 to 32 letters, numbers, underscores, or hyphens.</small>
      </label>
      <label class="form-field"><span>Current password</span>
        <input name="currentPassword" type="password" autocomplete="current-password" maxlength="128" required>
      </label>
      <label class="form-field"><span>New password</span>
        <input name="newPassword" type="password" autocomplete="new-password" minlength="8" maxlength="128"
          aria-describedby="admin-password-help">
        <small id="admin-password-help">Use at least 8 characters, or leave blank to keep your password.</small>
      </label>
      <label class="form-field"><span>Confirm new password</span>
        <input name="confirmPassword" type="password" autocomplete="new-password" minlength="8" maxlength="128">
      </label>
    `, 'Save credentials', async (data, form) => {
      const username = data.get('username').trim().toLowerCase();
      const currentPassword = data.get('currentPassword');
      const newPassword = data.get('newPassword');
      if (newPassword !== data.get('confirmPassword')) throw new Error('The new passwords do not match.');
      await api('/api/admin/credentials', { method: 'PATCH', body: { username, currentPassword, newPassword } });
      onSessionChange(null);
      if (active(form)) {
        closeDialog();
        showLogin({ intro: 'Credentials updated. Log in again.', admin: true });
      }
    }, '<button class="text-button" type="button" data-back-account>Back to account</button>');

    content.querySelector('[data-back-account]').addEventListener('click', () => backDialog());
  }

  function showResubmit() {
    formDialog('Submit a new ID', idField(), 'Send for verification', async (data, form) => {
      const body = await readId(data.get('identity'));
      const { user } = await api('/api/verification', { method: 'POST', body });
      onSessionChange(user);
      notify('Your new ID is awaiting moderator review.');
      if (active(form)) backDialog();
    });
  }

  function verifiedUser(role, title, intro, next) {
    const user = getUser();
    if (!user) {
      showLogin({ intro, role, afterLogin: next });
      return null;
    }
    if (user.role !== role) {
      openDialog(title, `<p class="dialog-empty">A verified ${roles[role].toLowerCase()} account is required.</p>`);
      return null;
    }
    if (user.status !== 'approved') {
      showAccount();
      return null;
    }
    return user;
  }

  function showManageJobs() {
    const employer = verifiedUser('employer', 'Manage jobs', 'Log in as an employer to manage jobs.', showManageJobs);
    if (!employer) return;
    const title = 'Manage jobs';
    return loadView(openDialog, title, () => api('/api/jobs?mine=1'), ({ jobs }) => {
      if (getUser()?.id !== employer.id) return showAccount();
      const items = jobs.map((job, index) => `<article class="dialog-item" data-managed-job="${index}">
        <div class="dialog-item-heading"><h3>${escapeHtml(job.title)}</h3>${badge(job.status)}</div>
        <p class="dialog-meta">${escapeHtml(job.workersAccepted)} of ${escapeHtml(job.workersNeeded)} workers hired${job.deadline ? ` · Apply by ${dateLabel(job.deadline)}` : ''}</p>
        <div class="form-actions">
          <button class="btn btn-outline" type="button" data-edit-job>Edit job</button>
          <button class="btn btn-outline" type="button" data-job-status>${job.status === 'open' ? 'Close job' : 'Reopen job'}</button>
        </div>
        <p class="form-message" role="alert"></p>
      </article>`).join('');
      const content = openDialog(title, `<button class="text-button" type="button" data-back-account>Back to account</button>
        <div class="dialog-list">${items || '<p class="dialog-empty">Your job listings will appear here.</p>'}</div>`);
      content.querySelector('[data-back-account]').addEventListener('click', () => backDialog());
      for (const element of content.querySelectorAll('[data-managed-job]')) {
        const job = jobs[Number(element.dataset.managedJob)];
        const edit = element.querySelector('[data-edit-job]');
        const toggle = element.querySelector('[data-job-status]');
        edit.addEventListener('click', () => openSubview(() => showJobForm(job), showManageJobs));
        toggle.addEventListener('click', async () => {
          edit.disabled = toggle.disabled = true;
          const message = element.querySelector('.form-message');
          message.textContent = '';
          const status = job.status === 'open' ? 'closed' : 'open';
          try {
            await api(`/api/jobs/${encodeURIComponent(job.id)}`, { method: 'PATCH', body: { status } });
            onJobsChange();
            notify(status === 'open' ? 'Job reopened.' : 'Job closed.');
            if (active(element)) showManageJobs();
          } catch (error) {
            message.textContent = error.message;
            edit.disabled = toggle.disabled = false;
          }
        });
      }
    });
  }

  function showPostJob() {
    return showJobForm();
  }

  function showJobForm(job) {
    const title = job ? 'Edit job' : 'Post a job';
    const reopen = () => showJobForm(job);
    const employer = verifiedUser('employer', title, 'Log in as an employer to post a job.', reopen);
    if (!employer) return;
    if (!categories.length || !locations.length) {
      return loadView(openDialog, title, ensureMetadata, reopen);
    }

    const publishKey = makeRequestKey();
    const content = formDialog(title, `
      <label class="form-field"><span>Job title</span>
        <input name="title" minlength="3" maxlength="80" placeholder="e.g. Weekend kitchen helper" required>
      </label>
      <div class="form-row">
        <label class="form-field"><span>Category</span>
          <select name="category" required>${optionList(categories, 'Choose a category')}</select>
        </label>
        <label class="form-field"><span>Job location</span>
          <input name="location" value="${escapeHtml(locations[0])}" readonly>
        </label>
      </div>
      <div class="form-row">
        <label class="form-field"><span>Workers needed</span>
          <input name="workersNeeded" type="number" min="1" max="50" step="1" value="1" required>
        </label>
        ${job ? `<label class="form-field"><span>Job status</span>
          <select name="status"><option value="open">Open</option><option value="closed">Closed</option></select>
        </label>` : ''}
      </div>
      <div class="form-row">
        <label class="form-field"><span>Start date (optional)</span><input name="startDate" type="date"></label>
        <label class="form-field"><span>Application deadline (optional)</span><input name="deadline" type="date"></label>
      </div>
      ${workplaceFields()}
      <div class="form-row">
        <label class="form-field"><span>Payment method</span>
          <select name="payType" required>
            <option value="daily">Daily pay</option>
            <option value="package">Package pay</option>
          </select>
        </label>
        <label class="form-field"><span>Amount (₱)</span>
          <input name="pay" type="number" inputmode="decimal" min="0.01" max="1000000" step="0.01" required>
        </label>
      </div>
      <label class="form-field"><span>Work schedule</span>
        <input name="schedule" maxlength="100" placeholder="e.g. Saturday, 8 AM to 2 PM" required>
      </label>
      <label class="form-field"><span>Job description and requirements</span>
        <textarea name="description" rows="4" minlength="10" maxlength="2000" required></textarea>
      </label>
    `, job ? 'Save changes' : 'Publish job', async (data, form) => {
      const place = readPlace();
      for (const field of ['placeQuery', 'placeBarangay', 'placePurok', 'placeLatitude', 'placeLongitude']) data.delete(field);
      const body = { ...Object.fromEntries(data), pay: Number(data.get('pay')), workersNeeded: Number(data.get('workersNeeded')) };
      if (body.status === job?.status) delete body.status;
      if (place ? Object.entries(place).some(([key, value]) => job?.place?.[key] !== value) : job?.place) body.place = place;
      try {
        if (job) {
          await api(`/api/jobs/${encodeURIComponent(job.id)}`, { method: 'PATCH', body });
        } else {
          await api('/api/jobs', { method: 'POST', body: { ...body, employerId: employer.id, publishKey } });
        }
      } catch (error) {
        if (error.reason === 'account-changed' || error.status === 401 || error.status === 403) {
          form.dataset.locked = 'true';
          refreshSession({ canApply: () => active(form) }).catch(() => {});
        }
        throw error;
      }
      onJobsChange();
      if (job) {
        if (active(form)) backDialog();
        notify('Job updated.');
      } else {
        finishDialog(form);
        notify('Your job is now listed.');
      }
    }, job ? '<button class="text-button" type="button" data-back-jobs>Back to jobs</button>' : '');
    const form = content.querySelector('form');
    const readPlace = setUpWorkplace(form, job?.place);
    if (job) {
      for (const name of ['title', 'category', 'status', 'workersNeeded', 'startDate', 'deadline', 'payType', 'pay', 'schedule', 'description']) {
        form.elements[name].value = job[name] ?? '';
      }
      content.querySelector('[data-back-jobs]').addEventListener('click', () => backDialog());
    }
  }

  function setUpWorkplace(form, existingPlace) {
    const { placeQuery: query, placeBarangay: barangay, placePurok: purok,
      placeLatitude: latitude, placeLongitude: longitude } = form.elements;
    const search = form.querySelector('[data-place-search]');
    const results = form.querySelector('[data-place-results]');
    const status = form.querySelector('[data-place-status]');
    const preview = form.querySelector('[data-place-preview]');
    const picker = form.querySelector('.job-place-picker');
    const manual = form.querySelector('.job-place-manual');
    const lookup = form.querySelector('[data-place-lookup]');
    const exact = form.querySelector('[data-place-exact]');
    let selected;
    let request = 0;

    function populateBarangays(names) {
      if (!Array.isArray(names)) return;
      const selection = barangay.value;
      barangay.options.length = 1;
      for (const name of names) barangay.add(new Option(name));
      barangay.value = selection;
    }

    function point() {
      if (!Number.isFinite(latitude.valueAsNumber) || !Number.isFinite(longitude.valueAsNumber)) return null;
      return {
        name: query.value.trim(), barangay: barangay.value, purok: purok.value.trim(),
        latitude: latitude.valueAsNumber, longitude: longitude.valueAsNumber, precision: selected?.precision || 'pin'
      };
    }

    function updatePreview() {
      const place = point();
      exact.hidden = selected?.precision !== 'landmark';
      preview.innerHTML = place?.name ? renderPlacePreview(place) : '';
      const address = [...new Set([query.value.trim(), purok.value.trim(), barangay.value, 'Mati City', 'Davao Oriental'].filter(Boolean))];
      lookup.href = 'https://www.google.com/maps/search/?' + new URLSearchParams({ api: '1', query: address.join(', ') });
      if (selected?.precision === 'barangay' && purok.value.trim()) {
        status.textContent = 'This shows the barangay area. Set a manual pin to show the exact purok.';
      } else if (selected?.precision === 'barangay') {
        status.textContent = 'Approximate barangay area selected.';
      }
    }

    function choose(place) {
      selected = place;
      query.value = place.name;
      barangay.value = place.barangay;
      if (place.purok) purok.value = place.purok;
      latitude.value = place.latitude;
      longitude.value = place.longitude;
      picker.innerHTML = renderPlacePicker(place);
      status.textContent = place.precision === 'pin' ? 'Exact workplace pin selected.' : 'Nearby landmark selected. Set a manual pin if the workplace is elsewhere.';
      updatePreview();
    }

    async function findPlaces() {
      const name = query.value.trim();
      if (name.length < 2) {
        status.textContent = 'Enter at least 2 characters to search.';
        return;
      }
      const current = ++request;
      results.hidden = true;
      status.textContent = 'Searching places in Mati…';
      try {
        const data = await api('/api/places?' + new URLSearchParams({ q: name }));
        if (current !== request || !active(search)) return;
        populateBarangays(data.barangays);
        results.replaceChildren();
        if (data.places.length === 1) return choose(data.places[0]);
        status.textContent = data.places.length
          ? 'Choose the place that matches the workplace.'
          : 'No matching place. Choose the barangay and set a manual pin for this address or purok.';
        if (!data.places.length) manual.open = true;
        for (const place of data.places) {
          const option = document.createElement('button');
          option.className = 'btn btn-outline';
          option.type = 'button';
          option.textContent = place.name;
          option.addEventListener('click', () => {
            if (current !== request || results.hidden) return;
            results.hidden = true;
            choose(place);
          });
          results.append(option);
        }
        results.hidden = !data.places.length;
      } catch {
        if (current !== request || !active(search)) return;
        status.textContent = 'Could not search places. Try again or set a manual pin.';
      }
    }

    function clearSelection() {
      if (!selected) return;
      if (selected.purok && purok.value.trim() === selected.purok) purok.value = '';
      selected = undefined;
      latitude.value = '';
      longitude.value = '';
      picker.innerHTML = renderPlacePicker();
    }

    function manualPoint() {
      // A manual pin supersedes any outstanding lookup and its old suggestions.
      request += 1;
      results.hidden = true;
      selected = undefined;
      status.textContent = 'Manual pin. Check the location before publishing.';
      updatePreview();
    }

    if (existingPlace) {
      if (existingPlace.barangay) barangay.add(new Option(existingPlace.barangay));
      choose(existingPlace);
    }
    api('/api/places').then(data => populateBarangays(data.barangays)).catch(() => {});
    search.addEventListener('click', findPlaces);
    exact.addEventListener('click', () => {
      manualPoint();
      picker.innerHTML = renderPlacePicker(point());
      query.focus({ preventScroll: true });
    });
    query.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      findPlaces();
    });
    query.addEventListener('input', () => {
      request += 1;
      results.hidden = true;
      status.textContent = '';
      clearSelection();
      updatePreview();
    });
    barangay.addEventListener('change', () => {
      request += 1;
      results.hidden = true;
      if (barangay.value && (!query.value.trim() || selected?.precision === 'barangay')) {
        query.value = barangay.value;
        clearSelection();
        findPlaces();
        return;
      }
      clearSelection();
      status.textContent = '';
      updatePreview();
    });
    purok.addEventListener('input', updatePreview);
    latitude.addEventListener('input', manualPoint);
    longitude.addEventListener('input', manualPoint);
    form.querySelector('[data-place-reset]').addEventListener('click', () => {
      picker.innerHTML = renderPlacePicker();
    });
    picker.addEventListener('click', event => {
      const svg = event.target.closest('[data-place-picker]');
      if (!svg) return;
      const coordinates = coordinatesAtPoint(svg, event.clientX, event.clientY);
      if (!coordinates) return;
      latitude.value = coordinates.latitude;
      longitude.value = coordinates.longitude;
      manualPoint();
    });

    return () => {
      if (![query, barangay, purok, latitude, longitude].some(field => field.value.trim())) return null;
      if (query.value.trim().length < 2) throw new Error('Enter a workplace or landmark name for the pin.');
      const place = point();
      if (!place) throw new Error('Choose a search result or set a manual pin for the workplace.');
      return place;
    };
  }

  function apply(job) {
    if (!verifiedUser('employee', 'Apply for this job', 'Log in as an employee to apply.', () => showJob(job.id, { applyAfterLogin: true }))) return;

    formDialog('Apply for this job', `
      <p class="dialog-meta">${escapeHtml(job.title)} · ${escapeHtml(job.employerName)}</p>
      <label class="form-field"><span>Message to the employer (optional)</span>
        <textarea name="message" rows="4" maxlength="500" placeholder="Share your availability or relevant experience"></textarea>
      </label>
    `, 'Send application', async (data, form) => {
      try {
        await api(`/api/jobs/${encodeURIComponent(job.id)}/apply`, { method: 'POST', body: { message: data.get('message') } });
      } catch (error) {
        if (error.status !== 409 || !active(form)) throw error;
        notify(error.message);
        showJob(job.id);
        return;
      }
      onJobsChange();
      notify('Application sent.');
      if (active(form)) showApplications();
    });
  }

  function showApplications() {
    const user = getUser();
    if (!user) return showLogin();
    const employer = user.role === 'employer';
    const title = employer ? 'Manage applications' : 'My applications';
    return loadView(openDialog, title, () => api('/api/applications'), ({ applications }) => {
      const items = applications.map((application, index) => {
        const profileId = employer ? application.employeeId : application.employerId;
        const name = employer ? application.employeeName : application.employerName;
        let actions = '';
        if (employer && application.status === 'pending') {
          actions = `<button type="button" class="btn btn-primary" data-status-action="accepted">Accept</button>
            <button type="button" class="btn btn-outline" data-status-action="declined">Decline</button>`;
        } else if (employer && application.status === 'accepted') {
          actions = `<button type="button" class="btn btn-primary" data-status-action="completed">Mark completed</button>
            <button type="button" class="btn btn-danger" data-status-action="fired">Fire employee</button>`;
        } else if (!employer && ['pending', 'accepted'].includes(application.status)) {
          actions = '<button type="button" class="btn btn-outline" data-status-action="withdrawn">Withdraw application</button>';
        } else if (application.status === 'completed') {
          actions = application.reviewed ? '<p class="dialog-meta">Review posted</p>'
            : '<button type="button" class="btn btn-primary" data-review>Write a review</button>';
        }
        return `<article class="dialog-item" data-application="${index}">
          <div class="dialog-item-heading"><h3>${escapeHtml(application.jobTitle)}</h3>${badge(application.status)}</div>
          <p class="dialog-meta"><button class="text-button" type="button" data-profile="${escapeHtml(profileId)}">${escapeHtml(name)}</button> · ${dateLabel(application.createdAt)}</p>
          ${application.message ? `<p>${escapeHtml(application.message)}</p>` : ''}
          <div class="form-actions">
            ${actions}
            ${user.status === 'approved' ? '<button type="button" class="btn btn-outline" data-chat>Chat</button>' : ''}
            <button type="button" class="text-button" data-job="${escapeHtml(application.jobId)}">View job</button>
          </div>
          <p class="form-message" role="alert" aria-atomic="true"></p>
        </article>`;
      }).join('');
      const message = employer ? 'Applications for your jobs will appear here.' : 'Jobs you apply for will appear here.';
      const content = openDialog(title, `<div class="dialog-list">${items || `<p class="dialog-empty">${message}</p>`}</div>`);

      for (const element of content.querySelectorAll('[data-application]')) {
        const application = applications[Number(element.dataset.application)];
        const profile = element.querySelector('[data-profile]');
        const job = element.querySelector('[data-job]');
        profile.addEventListener('click', () => visitProfile(profile.dataset.profile, showApplications));
        job.addEventListener('click', () => openSubview(() => showJob(job.dataset.job), showApplications));
        element.querySelector('[data-chat]')?.addEventListener('click', () => openSubview(() => showChat(application), showApplications));
        element.querySelector('[data-review]')?.addEventListener('click', () => openSubview(() => showReview(application, employer), showApplications));

        for (const button of element.querySelectorAll('[data-status-action]')) {
          button.addEventListener('click', () => updateApplication(application, element, button.dataset.statusAction));
        }
      }
    });
  }

  function showChat(application, draft = '') {
    const user = getUser();
    if (!user) return showLogin();
    const endpoint = `/api/applications/${encodeURIComponent(application.id)}/messages`;
    const partner = user.role === 'employer' ? application.employeeName : application.employerName;
    const content = openDialog('Application chat', `<div class="application-chat">
      <button type="button" class="text-button chat-back" data-chat-back>${icon('arrow-left', 17)} Back</button>
      <div class="chat-heading">
        <h3>${escapeHtml(application.jobTitle)}</h3>
        <p class="dialog-meta">Chat with ${escapeHtml(partner)}</p>
      </div>
      <button type="button" class="text-button" data-chat-block disabled>Block user</button>
      <button type="button" class="text-button chat-older" data-chat-older hidden>Load earlier messages</button>
      <div class="chat-log" role="log" aria-label="Messages" tabindex="0" data-chat-log>
        <p class="dialog-empty" data-chat-empty hidden>No messages yet. Ask about the meeting point or job details.</p>
      </div>
      <p class="chat-status" role="status" data-chat-status>Loading messages…</p>
      <button type="button" class="text-button" data-chat-retry hidden>Try again</button>
      <form class="dialog-form" data-chat-form>
        <label class="form-field"><span>Message</span>
          <textarea name="message" rows="2" maxlength="1000" required disabled></textarea>
        </label>
        <p class="form-message" role="alert" data-chat-send-error></p>
        <div class="form-actions"><button type="submit" class="btn btn-primary" data-chat-send disabled>Send</button></div>
      </form>
    </div>`);
    const form = content.querySelector('[data-chat-form]');
    const input = form.elements.namedItem('message');
    input.value = draft;
    const send = form.querySelector('[data-chat-send]');
    const log = content.querySelector('[data-chat-log]');
    const empty = log.querySelector('[data-chat-empty]');
    const status = content.querySelector('[data-chat-status]');
    const sendError = content.querySelector('[data-chat-send-error]');
    const retry = content.querySelector('[data-chat-retry]');
    const older = content.querySelector('[data-chat-older]');
    const block = content.querySelector('[data-chat-block]');
    const shown = new Set();
    let ready = false;
    let reading = false;
    let stopped = false;
    let blocked = false;
    let restricted = false;
    let sending = false;
    let changingBlock = false;
    let blockRevision = 0;
    let timer;
    let retryBefore;
    let pending;
    let newestRead;

    function stopChat() {
      stopped = true;
      clearTimeout(timer);
      log.hidden = retry.hidden = older.hidden = form.hidden = block.hidden = true;
      log.replaceChildren();
      input.value = '';
      status.textContent = 'This chat is unavailable for the current account. Return to your applications.';
    }

    function currentChat() {
      if (!active(form) || stopped) return false;
      if (getUser()?.id === user.id) return true;
      stopChat();
      return false;
    }

    function updateChatControls() {
      block.textContent = blocked ? 'Unblock user' : 'Block user';
      block.disabled = !ready || changingBlock;
      input.disabled = !ready || restricted || changingBlock;
      send.disabled = input.disabled || sending;
      status.textContent = restricted ? 'Messaging is unavailable in this chat.' : '';
    }

    function addMessage(record) {
      if (shown.has(record.id)) return;
      const item = document.createElement('article');
      item.className = 'chat-message';
      item.dataset.chatMessage = String(record.id);
      const own = record.senderId === user.id;
      item.classList.toggle('chat-sent', own);
      item.innerHTML = `<p class="chat-message-meta"><strong>${own ? 'You' : escapeHtml(record.senderName)}</strong>
        <time datetime="${escapeHtml(record.createdAt)}">${chatTimeFormat.format(new Date(record.createdAt))}</time></p>
        <p class="chat-text">${escapeHtml(record.message)}</p>
        ${own ? '' : '<button type="button" class="text-button" data-report-message>Report message</button>'}`;
      item.querySelector('[data-report-message]')?.addEventListener('click', () => {
        const draft = input.value;
        openSubview(() => showReport('message', record.id, `Message from ${record.senderName}`), () => showChat(application, draft));
      });
      const next = [...log.querySelectorAll('[data-chat-message]')]
        .find(element => Number(element.dataset.chatMessage) > record.id);
      log.insertBefore(item, next || null);
      shown.add(record.id);
    }

    async function readMessages(before) {
      if (!currentChat() || reading) return;
      clearTimeout(timer);
      reading = older.disabled = retry.disabled = true;
      const revision = blockRevision;
      try {
        const position = before || newestRead;
        const query = position ? new URLSearchParams({ [before ? 'before' : 'after']: position }) : '';
        const page = await api(query ? `${endpoint}?${query}` : endpoint);
        if (!currentChat()) return;
        if (page.viewerId !== user.id) return stopChat();
        const height = log.scrollHeight;
        const nearEnd = height - log.clientHeight - log.scrollTop < 30;
        for (const record of page.messages) addMessage(record);
        if (!before && page.messages.length) newestRead = page.messages.at(-1).id;
        if (before) log.scrollTop += log.scrollHeight - height;
        else if (!ready || nearEnd) log.scrollTop = log.scrollHeight;
        if (before || !position) older.hidden = !page.hasOlder;
        ready = true;
        if (revision === blockRevision && !changingBlock) {
          blocked = Boolean(page.blocked);
          restricted = Boolean(page.chatRestricted);
        }
        empty.hidden = shown.size > 0;
        updateChatControls();
        retry.hidden = true;
      } catch (error) {
        if (!currentChat()) return;
        if ([401, 403, 404].includes(error.status)) return stopChat();
        status.textContent = error.message;
        retryBefore = before;
        retry.hidden = false;
      } finally {
        reading = older.disabled = retry.disabled = false;
        if (currentChat()) timer = setTimeout(readMessages, 4000);
      }
    }

    content.querySelector('[data-chat-back]').addEventListener('click', () => backDialog());
    retry.addEventListener('click', () => readMessages(retryBefore));
    older.addEventListener('click', () => readMessages(log.querySelector('[data-chat-message]')?.dataset.chatMessage));
    block.addEventListener('click', async () => {
      if (!currentChat() || block.disabled) return;
      changingBlock = true;
      blockRevision += 1;
      updateChatControls();
      sendError.textContent = '';
      try {
        const result = await api(`/api/applications/${encodeURIComponent(application.id)}/block`, {
          method: 'PATCH', body: { blocked: !blocked, blockerId: user.id }
        });
        if (!currentChat()) return;
        blocked = result.blocked;
        restricted = result.chatRestricted;
        invalidateProfile();
      } catch (error) {
        if (!currentChat()) return;
        if (error.reason === 'account-changed' || [401, 403, 404].includes(error.status)) return stopChat();
        sendError.textContent = error.message;
      } finally {
        changingBlock = false;
        if (currentChat()) updateChatControls();
      }
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!currentChat() || send.disabled) return;
      const message = input.value.trim();
      if (!message) {
        sendError.textContent = 'Write a message before sending.';
        return;
      }
      if (pending?.message !== message) pending = { message, messageKey: makeRequestKey(), senderId: user.id };
      sending = input.readOnly = send.disabled = true;
      sendError.textContent = '';
      try {
        const result = await api(endpoint, { method: 'POST', body: pending });
        if (!currentChat()) return;
        addMessage(result.message);
        empty.hidden = true;
        pending = undefined;
        input.value = '';
        log.scrollTop = log.scrollHeight;
      } catch (error) {
        if (!currentChat()) return;
        const contactRestricted = error.reason === 'contact-restricted';
        if (error.reason === 'account-changed' || (!contactRestricted && [401, 403, 404].includes(error.status))) return stopChat();
        restricted ||= contactRestricted;
        sendError.textContent = error.message;
      } finally {
        sending = input.readOnly = false;
        if (currentChat()) updateChatControls();
      }
    });
    readMessages();
  }

  async function updateApplication(application, element, status) {
    if (status === 'fired' && !window.confirm('Fire this employee? This will free their job slot and keep their application history.')) return;
    const buttons = element.querySelectorAll('[data-status-action]');
    for (const button of buttons) button.disabled = true;
    try {
      await api(`/api/applications/${encodeURIComponent(application.id)}`, { method: 'PATCH', body: { status } });
      invalidateProfile();
      onJobsChange();
      notify(status === 'completed' ? 'Work completed. Slot freed; reviews are now available.' : status === 'fired' ? 'Employee fired. Their job slot is free.' : `Application ${status}.`);
      if (active(element)) showApplications();
    } catch (error) {
      if (error.status === 409 && active(element)) {
        notify(error.message);
        showApplications();
        return;
      }
      element.querySelector('.form-message').textContent = error.message;
      for (const button of buttons) button.disabled = false;
    }
  }

  function showReview(application, employer) {
    const ratingOptions = optionList(['5', '4', '3', '2', '1'], 'Choose 1 to 5 stars');
    const person = employer ? application.employeeName : application.employerName;
    const jobFields = employer ? '' : `
      <label class="form-field"><span>Job rating</span>
        <select name="jobRating" required>${ratingOptions}</select>
      </label>
      <label class="form-field"><span>Job feedback (optional)</span>
        <textarea name="jobComment" rows="3" maxlength="500"></textarea>
      </label>`;
    formDialog('Write a review', `
      <p class="dialog-meta">${escapeHtml(application.jobTitle)} · ${escapeHtml(person)}</p>
      <p class="dialog-meta">Your review will be published immediately and stays on the profile.</p>
      <label class="form-field"><span>${employer ? 'Employee' : 'Employer'} rating</span>
        <select name="rating" required>${ratingOptions}</select>
      </label>
      <label class="form-field"><span>Profile feedback (optional)</span>
        <textarea name="comment" rows="3" maxlength="500"></textarea>
      </label>
      ${jobFields}
    `, 'Publish review', async (data, form) => {
      const body = { rating: Number(data.get('rating')), comment: data.get('comment') };
      if (!employer) {
        body.jobRating = Number(data.get('jobRating'));
        body.jobComment = data.get('jobComment');
      }
      await api(`/api/applications/${encodeURIComponent(application.id)}/review`, { method: 'POST', body });
      invalidateProfile();
      onJobsChange();
      notify('Your review is published.');
      if (active(form)) backDialog();
    });
  }

  function showAdminReports() {
    const title = 'Reports';
    return loadView(openDialog, title, () => api('/api/admin/reports'), ({ reports }) => {
      const targetNames = { job: 'Job', user: 'Profile', message: 'Chat message' };
      const items = reports.map(report => {
        const actions = report.status === 'resolved' ? '' : `<div class="form-actions">
          ${report.targetType === 'job' ? '<button class="btn btn-outline" type="button" data-report-action="remove_job">Remove job</button>' : ''}
          ${report.targetOwnerId ? '<button class="btn btn-outline" type="button" data-report-action="suspend_user">Suspend user</button>' : ''}
          <button class="btn btn-primary" type="button" data-report-action="resolve">Resolve</button>
        </div>`;
        return `<article class="dialog-item" data-moderation-report="${escapeHtml(report.id)}">
          <div class="dialog-item-heading"><h3>${targetNames[report.targetType]} · ${escapeHtml(report.targetLabel)}</h3>${badge(report.status)}</div>
          <p class="dialog-meta">Reported by ${escapeHtml(report.reporterName)} · ${dateLabel(report.createdAt)}</p>
          <p>${escapeHtml(report.reason)}</p>
          ${actions}<p class="form-message" role="alert" aria-atomic="true"></p>
        </article>`;
      }).join('');
      const content = openDialog(title, `<div class="dialog-list">${items || '<p class="dialog-empty">No reports yet.</p>'}</div>`);
      for (const element of content.querySelectorAll('[data-moderation-report]')) {
        const buttons = element.querySelectorAll('[data-report-action]');
        for (const button of buttons) {
          button.addEventListener('click', async () => {
            const message = element.querySelector('.form-message');
            message.textContent = '';
            for (const item of buttons) item.disabled = true;
            try {
              await api(`/api/admin/reports/${element.dataset.moderationReport}`, {
                method: 'PATCH', body: { action: button.dataset.reportAction }
              });
              onJobsChange();
              if (active(element)) showAdminReports();
              notify('Report updated.');
            } catch (error) {
              message.textContent = error.message;
              for (const item of buttons) item.disabled = false;
            }
          });
        }
      }
    });
  }

  function showAdmin() {
    const user = getUser();
    if (!user) return showLogin({ intro: 'Log in as a moderator to review IDs.', afterLogin: showAdmin });
    const title = 'ID verification';
    return loadView(openDialog, title, () => api('/api/admin/users'), ({ users }) => {
      const items = users.map((account, index) => {
        const actions = account.status === 'pending' && account.submissionId ? `<div class="form-actions">
          <a class="btn btn-outline" href="/api/admin/users/${encodeURIComponent(account.id)}/id?submissionId=${encodeURIComponent(account.submissionId)}" target="_blank" rel="noopener">Open submitted ID<span class="sr-only"> in a new tab</span></a>
          <button class="btn btn-primary" type="button" data-decision="approved">Approve</button>
          <button class="btn btn-outline" type="button" data-decision="rejected">Decline</button>
        </div>` : '';
        return `<article class="dialog-item" data-account="${index}">
          <div class="dialog-item-heading"><h3>${escapeHtml(account.name)}</h3>${badge(account.status)}</div>
          <p class="dialog-meta">${escapeHtml(roles[account.role])} · ${escapeHtml(account.location)} · ${dateLabel(account.createdAt)}</p>
          <p class="dialog-meta">${escapeHtml(account.email)}${account.idName ? ` · ${escapeHtml(account.idName)}` : ''}</p>
          ${actions}<p class="form-message" role="alert" aria-atomic="true"></p>
        </article>`;
      }).join('');
      const content = openDialog(title, `<div class="dialog-list">${items || '<p class="dialog-empty">No accounts to review yet.</p>'}</div>`);

      for (const element of content.querySelectorAll('[data-account]')) {
        const account = users[Number(element.dataset.account)];
        const buttons = element.querySelectorAll('[data-decision]');
        for (const button of buttons) {
          button.addEventListener('click', async () => {
            for (const item of buttons) item.disabled = true;
            const status = button.dataset.decision;
            try {
              await api(`/api/admin/users/${encodeURIComponent(account.id)}`, { method: 'PATCH', body: { status, submissionId: account.submissionId } });
              notify(status === 'approved' ? 'Account verified.' : 'ID declined.');
              if (active(element)) showAdmin();
            } catch (error) {
              if (error.status === 409 && active(element)) {
                notify(error.message);
                showAdmin();
                return;
              }
              element.querySelector('.form-message').textContent = error.message;
              for (const item of buttons) item.disabled = false;
            }
          });
        }
      }
    });
  }

  return { showLogin, showRegister, showProfile, showAccount, showPostJob, showApplications, showChat, showAdmin, showReport, apply };
}
