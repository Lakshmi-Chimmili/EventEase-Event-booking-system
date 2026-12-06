const state = {
  token: localStorage.getItem('eventease_token') || null,
  user: null,
  events: [],
  holds: [],
  bookings: [],
  searchQuery: '',
  selectedCategory: 'All',
  bookingStatusFilter: 'ALL',
  idempotencyKeys: new Map(),
};

const BANNER_GRADIENTS = [
  'linear-gradient(135deg, #1b4332 0%, #2d6a4f 100%)',
  'linear-gradient(135deg, #d97706 0%, #f59e0b 100%)',
  'linear-gradient(135deg, #0f766e 0%, #14b8a6 100%)',
  'linear-gradient(135deg, #312e81 0%, #6366f1 100%)',
  'linear-gradient(135deg, #9d174d 0%, #ec4899 100%)',
];

const $ = (sel) => document.querySelector(sel);
const authSection = $('#auth-section');
const appSection = $('#app-section');
const toastEl = $('#toast');

let toastTimer = null;
function showToast(msg, type = 'success') {
  toastEl.textContent = msg;
  toastEl.className = `toast ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 4000);
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getIdempotencyKey(holdId) {
  if (!state.idempotencyKeys.has(holdId)) {
    state.idempotencyKeys.set(holdId, crypto.randomUUID());
  }
  return state.idempotencyKeys.get(holdId);
}

function switchTab(tabName) {
  document.querySelectorAll('.nav-item').forEach((n) => n.classList.remove('active'));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.add('hidden'));
  const navBtn = document.querySelector(`.nav-item[data-tab="${tabName}"]`);
  if (navBtn) navBtn.classList.add('active');
  $(`#tab-${tabName}`).classList.remove('hidden');

  const titles = {
    dashboard: ['Dashboard', `Hello ${state.user?.name || ''}, here is your live booking overview.`],
    events: ['All Events', 'Browse limited-capacity events and place live seat holds'],
    calendar: ['Calendar', 'Monthly schedule of limited-capacity events'],
    bookings: ['My Bookings', 'Confirm active holds before TTL expires or cancel to release seats'],
    create: ['Create Event', 'Launch a new limited-capacity event'],
  };
  const [title, subtitle] = titles[tabName] || titles.dashboard;
  $('#page-title').textContent = title;
  $('#page-subtitle').textContent = subtitle;
}

function setAuth(token, user) {
  state.token = token;
  state.user = user;
  if (token) {
    localStorage.setItem('eventease_token', token);
    authSection.classList.add('hidden');
    appSection.classList.remove('hidden');
    $('#user-name-display').textContent = user.name;
    $('#user-email-display').textContent = user.email;
    $('#user-avatar').textContent = (user.name || 'U').charAt(0).toUpperCase();
    renderCalendar();
    switchTab('dashboard');
    loadAllData();
  } else {
    localStorage.removeItem('eventease_token');
    authSection.classList.remove('hidden');
    appSection.classList.add('hidden');
  }
}

async function loadEvents() {
  const data = await api('/api/events');
  state.events = data.events;
  renderDashboardAnalytics();
  renderCategoryPills();
  renderEvents();
  renderFeaturedEvent();
  renderFullCalendar();
}

async function loadMyBookings() {
  const data = await api('/api/me/bookings');
  state.holds = data.holds;
  state.bookings = data.bookings;
  renderHoldsAndBookings();
  renderRecentTable();
  renderActivityFeed();
}

async function loadAllData() {
  try {
    await Promise.all([loadEvents(), loadMyBookings()]);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderDashboardAnalytics() {
  const totalEvents = state.events.length;
  const totalCap = state.events.reduce((s, e) => s + Number(e.capacity || 0), 0);
  const totalAvail = state.events.reduce((s, e) => s + Number(e.remaining_seats || 0), 0);
  const totalHolds = state.events.reduce((s, e) => s + Number(e.active_holds || 0), 0);
  const totalConfirmed = state.events.reduce((s, e) => s + Number(e.confirmed_bookings || 0), 0);

  $('#kpi-events').textContent = totalEvents;
  $('#kpi-confirmed').textContent = totalConfirmed;
  $('#kpi-available').textContent = totalAvail;

  $('#donut-total').textContent = totalCap;
  $('#legend-confirmed').textContent = totalConfirmed;
  $('#legend-holds').textContent = totalHolds;
  $('#legend-available').textContent = totalAvail;

  const donut = $('#seat-donut');
  if (totalCap > 0) {
    const pConf = (totalConfirmed / totalCap) * 100;
    const pHolds = (totalHolds / totalCap) * 100;
    donut.style.background = `conic-gradient(var(--forest) 0% ${pConf}%, var(--amber) ${pConf}% ${pConf + pHolds}%, #d8e3dd ${pConf + pHolds}% 100%)`;
  } else {
    donut.style.background = '#e5e7eb';
  }

  const barsEl = $('#popular-bars');
  if (state.events.length === 0) {
    barsEl.innerHTML = `<p class="muted">No events yet.</p>`;
  } else {
    barsEl.innerHTML = state.events
      .slice(0, 4)
      .map((ev) => {
        const claimed = ev.capacity - ev.remaining_seats;
        const pct = Math.round((claimed / ev.capacity) * 100);
        return `
        <div>
          <div class="bar-item-head">
            <span>${escapeHtml(ev.name)}</span>
            <strong>${claimed}/${ev.capacity} (${pct}%)</strong>
          </div>
          <div class="bar-track">
            <div class="bar-fill" style="width: ${pct}%;"></div>
          </div>
        </div>
      `;
      })
      .join('');
  }
}

function eventCardHtml(ev, idx) {
  const pct = Math.max(0, Math.min(100, (ev.remaining_seats / ev.capacity) * 100));
  const soldOut = ev.remaining_seats === 0;
  const gradient = BANNER_GRADIENTS[idx % BANNER_GRADIENTS.length];
  return `
    <div class="card event-card">
      <div class="event-banner" style="background: ${gradient};">
        <span class="banner-tag">${soldOut ? 'Sold Out' : 'Available'}</span>
        <span class="banner-tag">${ev.remaining_seats} / ${ev.capacity} seats</span>
      </div>
      <div class="event-body">
        <div>
          <h3 class="event-title">${escapeHtml(ev.name)}</h3>
          <p class="muted">By ${escapeHtml(ev.organizer_name)}</p>
          ${ev.description ? `<p class="muted" style="margin-top: 4px;">${escapeHtml(ev.description)}</p>` : ''}
          <div class="progress-bar" style="margin: 10px 0 8px;">
            <div class="progress-fill" style="width: ${pct}%;"></div>
          </div>
          <div class="stats-row">
            <span class="stat-pill">Avail: ${ev.remaining_seats}</span>
            <span class="stat-pill">Holds: ${ev.active_holds}</span>
            <span class="stat-pill">Booked: ${ev.confirmed_bookings}</span>
          </div>
        </div>

        <form class="hold-form" data-event-id="${ev.id}">
          <label>
            <span>Seats</span>
            <input type="number" name="seats" min="1" max="${Math.max(1, ev.remaining_seats)}" value="1" ${soldOut ? 'disabled' : ''} />
          </label>
          <label>
            <span>Hold TTL</span>
            <select name="ttlSeconds" ${soldOut ? 'disabled' : ''}>
              <option value="120" selected>2 min</option>
              <option value="30">30 sec</option>
              <option value="15">15 sec</option>
            </select>
          </label>
          <button type="submit" class="btn btn-primary btn-sm" ${soldOut ? 'disabled' : ''}>
            ${soldOut ? 'Full' : 'Hold'}
          </button>
        </form>
      </div>
    </div>
  `;
}

function getEventCategory(ev) {
  const desc = String(ev.description || '');
  const parts = desc.split('•');
  if (parts.length > 1 && parts[0].trim()) {
    return parts[0].trim();
  }
  return 'General';
}

function renderCategoryPills() {
  const categories = ['All', ...new Set(state.events.map(getEventCategory))];
  const html = categories
    .map(
      (cat) =>
        `<button class="filter-pill ${state.selectedCategory === cat ? 'active' : ''}" data-category="${escapeHtml(cat)}">${escapeHtml(cat)}</button>`
    )
    .join('');

  $('#dashboard-category-pills').innerHTML = html;
  $('#events-category-pills').innerHTML = html;
}

function renderEvents() {
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.events.filter((ev) => {
    const matchesSearch =
      ev.name.toLowerCase().includes(q) ||
      (ev.description || '').toLowerCase().includes(q) ||
      ev.organizer_name.toLowerCase().includes(q);
    const matchesCategory =
      state.selectedCategory === 'All' || getEventCategory(ev) === state.selectedCategory;
    return matchesSearch && matchesCategory;
  });

  const emptyHtml = `<div class="card"><p class="muted">${
    state.events.length === 0
      ? 'No events yet. Click "+ Add Event" to publish your first event!'
      : 'No events match your current filter.'
  }</p></div>`;

  const cardsHtml = filtered.length
    ? filtered.map((ev, i) => eventCardHtml(ev, i)).join('')
    : emptyHtml;

  $('#events-list').innerHTML = cardsHtml;
  $('#dashboard-events-list').innerHTML = cardsHtml;
}

function renderFullCalendar() {
  const grid = $('#full-calendar-grid');
  if (!grid) return;
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const today = now.getDate();
  $('#full-calendar-title').textContent = `${now.toLocaleString('en-US', { month: 'long', year: 'numeric' })} — Event Schedule`;

  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const dows = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  let html = dows.map((d) => `<div class="full-cal-dow">${d}</div>`).join('');
  for (let i = 0; i < firstDay; i++) html += `<div></div>`;

  for (let d = 1; d <= daysInMonth; d++) {
    const dayEvents = state.events.filter((_, idx) => ((idx * 3 + 3) % daysInMonth) + 1 === d);
    html += `
      <div class="full-cal-cell ${d === today ? 'today' : ''}">
        <span class="full-cal-date">${d}</span>
        ${dayEvents
          .map((ev) => `<div class="full-cal-chip" title="${escapeHtml(ev.name)}">${escapeHtml(ev.name)}</div>`)
          .join('')}
      </div>
    `;
  }
  grid.innerHTML = html;
}

function renderFeaturedEvent() {
  const box = $('#featured-event-box');
  const featured = state.events.find((e) => e.remaining_seats > 0) || state.events[0];
  if (!featured) {
    box.innerHTML = `<p class="muted">Create an event to see it featured here.</p>`;
    return;
  }
  box.innerHTML = `
    <div style="border-radius: 12px; padding: 14px; background: linear-gradient(135deg, #1b4332, #2d6a4f); color: #fff; margin-bottom: 10px;">
      <span class="banner-tag">Spotlight</span>
      <h4 style="margin: 10px 0 4px; font-size: 16px;">${escapeHtml(featured.name)}</h4>
      <p style="margin: 0; font-size: 12px; opacity: 0.85;">${escapeHtml(featured.description || featured.organizer_name)}</p>
    </div>
    <div style="display: flex; justify-content: space-between; align-items: center; font-size: 13px;">
      <span><strong>${featured.remaining_seats}</strong> / ${featured.capacity} seats left</span>
      <button class="btn btn-primary btn-sm" id="featured-go-btn">Book Now</button>
    </div>
  `;
  $('#featured-go-btn')?.addEventListener('click', () => switchTab('events'));
}

function renderCalendar() {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const today = now.getDate();
  $('#calendar-month-label').textContent = now.toLocaleString('en-US', { month: 'long', year: 'numeric' });

  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const dows = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

  let html = dows.map((d) => `<div class="cal-dow">${d}</div>`).join('');
  for (let i = 0; i < firstDay; i++) html += `<div></div>`;
  for (let d = 1; d <= daysInMonth; d++) {
    html += `<div class="cal-day ${d === today ? 'today' : ''}">${d}</div>`;
  }
  $('#mini-calendar').innerHTML = html;
}

function renderActivityFeed() {
  const el = $('#recent-activity-list');
  const items = [
    ...state.bookings.map((b) => ({
      time: new Date(b.updated_at || b.created_at),
      text: `${b.status === 'CONFIRMED' ? 'Confirmed' : 'Cancelled'} ${b.seats} seat(s) for ${b.event_name}`,
    })),
    ...state.holds.map((h) => ({
      time: new Date(h.updated_at || h.created_at),
      text: `Hold (${h.status}) for ${h.seats} seat(s) on ${h.event_name}`,
    })),
  ]
    .sort((a, b) => b.time - a.time)
    .slice(0, 5);

  if (items.length === 0) {
    el.innerHTML = `<p class="muted">No activity yet. Place a hold on any event!</p>`;
    return;
  }

  el.innerHTML = items
    .map(
      (it) => `
      <div class="activity-item">
        <span class="activity-dot"></span>
        <div>
          <div>${escapeHtml(it.text)}</div>
          <small class="muted">${it.time.toLocaleTimeString()}</small>
        </div>
      </div>
    `
    )
    .join('');
}

function renderRecentTable() {
  const tbody = $('#recent-table-body');
  const rows = [
    ...state.holds.map((h) => ({
      kind: 'HOLD',
      id: h.id,
      event_name: h.event_name,
      seats: h.seats,
      status: h.status,
      expires_at: h.expires_at,
      created_at: new Date(h.created_at),
    })),
    ...state.bookings.map((b) => ({
      kind: 'BOOKING',
      id: b.id,
      event_name: b.event_name,
      seats: b.seats,
      status: b.status,
      created_at: new Date(b.created_at),
    })),
  ]
    .sort((a, b) => b.created_at - a.created_at)
    .slice(0, 6);

  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="muted">No holds or bookings yet.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map((r) => {
      const badgeClass = `badge-${r.status.toLowerCase()}`;
      const isActiveHold = r.kind === 'HOLD' && r.status === 'ACTIVE' && new Date(r.expires_at).getTime() > Date.now();
      let actionHtml = '<span class="muted">—</span>';
      if (isActiveHold) {
        actionHtml = `
          <button class="btn btn-success btn-sm confirm-hold-btn" data-hold-id="${r.id}">Confirm</button>
          <button class="btn btn-danger btn-sm cancel-hold-btn" data-hold-id="${r.id}">Cancel</button>
        `;
      } else if (r.kind === 'BOOKING' && r.status === 'CONFIRMED') {
        actionHtml = `<button class="btn btn-danger btn-sm cancel-booking-btn" data-booking-id="${r.id}">Cancel</button>`;
      }

      return `
      <tr>
        <td><code>#${escapeHtml(r.id.slice(0, 6))}</code></td>
        <td>${r.kind}</td>
        <td><strong>${escapeHtml(r.event_name)}</strong></td>
        <td>${r.seats}</td>
        <td>
          <span class="badge ${badgeClass}">${r.status}</span>
          ${isActiveHold ? `<div class="ttl-countdown muted" data-expires="${r.expires_at}">${formatRemaining(r.expires_at)}</div>` : ''}
        </td>
        <td style="white-space: nowrap;">${actionHtml}</td>
      </tr>
    `;
    })
    .join('');
}

function formatRemaining(expiresAt) {
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return 'Expired (releasing...)';
  const totalSec = Math.ceil(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')} left`;
}

function renderHoldsAndBookings() {
  const holdsEl = $('#holds-list');
  const bookingsEl = $('#bookings-list');
  const badgeEl = $('#active-holds-badge');

  const activeCount = state.holds.filter(
    (h) => h.status === 'ACTIVE' && new Date(h.expires_at).getTime() > Date.now()
  ).length;
  badgeEl.textContent = activeCount;
  badgeEl.classList.toggle('hidden', activeCount === 0);

  const filteredHolds =
    state.bookingStatusFilter === 'ALL'
      ? state.holds
      : state.holds.filter((h) => h.status === state.bookingStatusFilter);

  if (filteredHolds.length === 0) {
    holdsEl.innerHTML = `<div class="card"><p class="muted">No holds match this filter.</p></div>`;
  } else {
    holdsEl.innerHTML = filteredHolds
      .map((h) => {
        const badgeClass = `badge-${h.status.toLowerCase()}`;
        const isActive = h.status === 'ACTIVE' && new Date(h.expires_at).getTime() > Date.now();
        return `
        <div class="card booking-card">
          <div>
            <div class="booking-card-top">
              <div>
                <h4>${escapeHtml(h.event_name)}</h4>
                <p class="muted">Hold #${escapeHtml(h.id.slice(0, 8))}</p>
              </div>
              <span class="badge ${badgeClass}">${h.status}</span>
            </div>
            <div class="booking-meta-list" style="margin-top: 12px;">
              <span>&#128101; Seats: <strong>${h.seats}</strong></span>
              <span>&#9201; ${
                h.status === 'ACTIVE'
                  ? `<strong class="ttl-countdown" data-expires="${h.expires_at}">${formatRemaining(h.expires_at)}</strong>`
                  : `Created ${new Date(h.created_at).toLocaleTimeString()}`
              }</span>
            </div>
          </div>
          ${
            isActive
              ? `<div class="booking-actions">
                  <button class="btn btn-success btn-sm confirm-hold-btn" data-hold-id="${h.id}">&#10003; Confirm</button>
                  <button class="btn btn-danger btn-sm cancel-hold-btn" data-hold-id="${h.id}">&#10005; Cancel</button>
                </div>`
              : ''
          }
        </div>
      `;
      })
      .join('');
  }

  const filteredBookings =
    state.bookingStatusFilter === 'ALL'
      ? state.bookings
      : state.bookings.filter((b) => b.status === state.bookingStatusFilter);

  if (filteredBookings.length === 0) {
    bookingsEl.innerHTML = `<div class="card"><p class="muted">No bookings match this filter.</p></div>`;
  } else {
    bookingsEl.innerHTML = filteredBookings
      .map((b) => {
        const badgeClass = `badge-${b.status.toLowerCase()}`;
        return `
        <div class="card booking-card">
          <div>
            <div class="booking-card-top">
              <div>
                <h4>${escapeHtml(b.event_name)}</h4>
                <p class="muted">Booking #${escapeHtml(b.id.slice(0, 8))}</p>
              </div>
              <span class="badge ${badgeClass}">${b.status}</span>
            </div>
            <div class="booking-meta-list" style="margin-top: 12px;">
              <span>&#128101; Seats: <strong>${b.seats}</strong></span>
              <span>&#128273; Key: <code>${escapeHtml(b.idempotency_key.slice(0, 8))}...</code></span>
              <span>&#128197; Booked: ${new Date(b.created_at).toLocaleDateString()}</span>
            </div>
          </div>
          ${
            b.status === 'CONFIRMED'
              ? `<div class="booking-actions">
                  <button class="btn btn-danger btn-sm cancel-booking-btn" data-booking-id="${b.id}">&#10005; Cancel Booking</button>
                </div>`
              : ''
          }
        </div>
      `;
      })
      .join('');
  }
}

// Live TTL countdown every second
setInterval(() => {
  if (!state.token) return;
  let needsRefresh = false;
  document.querySelectorAll('.ttl-countdown').forEach((el) => {
    const exp = el.getAttribute('data-expires');
    el.textContent = formatRemaining(exp);
    if (new Date(exp).getTime() <= Date.now()) {
      needsRefresh = true;
    }
  });
  if (needsRefresh) {
    loadAllData();
  }
}, 1000);

// Auth Screen Switching (Login <-> Sign Up) + Top Navbar Actions
function showAuthPane(pane) {
  $('#auth-login-pane').classList.toggle('hidden', pane !== 'login');
  $('#auth-signup-pane').classList.toggle('hidden', pane !== 'signup');
}

$('#go-signup-link').addEventListener('click', () => showAuthPane('signup'));
$('#go-login-link').addEventListener('click', () => showAuthPane('login'));
$('#home-signin-nav-btn').addEventListener('click', () => {
  showAuthPane('login');
  $('#login-email').focus();
});

document.querySelectorAll('.home-nav-link').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.home-nav-link').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    if (btn.dataset.homeAction !== 'home') {
      showToast('Please sign in or create an account to access events and bookings.', 'success');
      $('#login-email').focus();
    }
  });
});

$('#home-search-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    state.searchQuery = e.target.value;
    showToast('Sign in to search and book live events!', 'success');
    $('#login-email').focus();
  }
});

$('#forgot-password-btn')?.addEventListener('click', () => {
  showToast('Please sign up for a new account or contact your organizer to reset your password.', 'success');
});

const GOOGLE_LOGO_SVG = `
  <svg viewBox="0 0 24 24" width="22" height="22">
    <path fill="#EA4335" d="M12 10.2v3.9h5.5c-.2 1.3-1.5 3.9-5.5 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.5 14.6 2.6 12 2.6 6.8 2.6 2.6 6.8 2.6 12s4.2 9.4 9.4 9.4c5.4 0 9-3.8 9-9.1 0-.6-.1-1.1-.2-1.6H12z"/>
  </svg>
  <span>Sign in with Google</span>
`;

const FACEBOOK_LOGO_SVG = `
  <svg viewBox="0 0 24 24" width="22" height="22">
    <path fill="#1877F2" d="M15.1 13.5l.5-3.3h-3.1V8.1c0-.9.4-1.8 1.9-1.8h1.4V3.5s-1.3-.2-2.5-.2c-2.6 0-4.3 1.6-4.3 4.4v2.5H6.1v3.3H9v8h3.5v-8h2.6z"/>
  </svg>
  <span>Continue with Facebook</span>
`;

function getSavedOAuthAccounts(provider) {
  try {
    const all = JSON.parse(localStorage.getItem('eventease_oauth_accounts') || '[]');
    return all.filter((a) => a.provider === provider);
  } catch {
    return [];
  }
}

function saveOAuthAccount(provider, name, email) {
  try {
    const all = JSON.parse(localStorage.getItem('eventease_oauth_accounts') || '[]');
    const filtered = all.filter((a) => !(a.provider === provider && a.email === email));
    filtered.unshift({ provider, name, email });
    localStorage.setItem('eventease_oauth_accounts', JSON.stringify(filtered.slice(0, 5)));
  } catch {
    // Ignore storage errors
  }
}

async function performOAuthLogin(provider, name, email) {
  const data = await api('/api/auth/oauth', {
    method: 'POST',
    body: JSON.stringify({ provider, name, email }),
  });
  saveOAuthAccount(provider, data.user.name, data.user.email);
  $('#oauth-modal').classList.add('hidden');
  setAuth(data.token, data.user);
  showToast(`Signed in with ${provider === 'google' ? 'Google' : 'Facebook'} as ${data.user.name}!`);
}

function openOAuthChooser(provider) {
  const prov = provider.toLowerCase();
  $('#oauth-provider').value = prov;
  $('#oauth-brand-logo').innerHTML = prov === 'google' ? GOOGLE_LOGO_SVG : FACEBOOK_LOGO_SVG;
  $('#oauth-modal-title').textContent = 'Choose an account';

  const saved = getSavedOAuthAccounts(prov);
  const listEl = $('#oauth-accounts-list');

  if (saved.length > 0) {
    listEl.innerHTML = saved
      .map(
        (acc) => `
        <button type="button" class="oauth-account-row oauth-pick-btn" data-name="${escapeHtml(acc.name)}" data-email="${escapeHtml(acc.email)}">
          <span class="oauth-avatar" style="background: ${prov === 'google' ? '#1a73e8' : '#1877F2'};">${escapeHtml(acc.name.charAt(0).toUpperCase())}</span>
          <span class="oauth-account-info">
            <strong>${escapeHtml(acc.name)}</strong>
            <small>${escapeHtml(acc.email)}</small>
          </span>
        </button>
      `
      )
      .join('');
    $('#oauth-form').classList.add('hidden');
  } else {
    listEl.innerHTML = '';
    $('#oauth-form').classList.remove('hidden');
    $('#oauth-name').value = '';
    $('#oauth-email').value = '';
  }

  $('#oauth-modal').classList.remove('hidden');
  if (saved.length === 0) $('#oauth-name').focus();
}

document.querySelectorAll('.social-btn').forEach((btn) => {
  btn.addEventListener('click', () => openOAuthChooser(btn.dataset.provider));
});

$('#oauth-accounts-list')?.addEventListener('click', async (e) => {
  const pickBtn = e.target.closest('.oauth-pick-btn');
  if (!pickBtn) return;
  try {
    await performOAuthLogin($('#oauth-provider').value, pickBtn.dataset.name, pickBtn.dataset.email);
  } catch (err) {
    showToast(err.message, 'error');
  }
});

$('#oauth-use-other-btn')?.addEventListener('click', () => {
  $('#oauth-form').classList.remove('hidden');
  $('#oauth-name').value = '';
  $('#oauth-email').value = '';
  $('#oauth-name').focus();
});

$('#oauth-close-btn')?.addEventListener('click', () => {
  $('#oauth-modal').classList.add('hidden');
});

$('#oauth-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await performOAuthLogin(
      $('#oauth-provider').value,
      $('#oauth-name').value,
      $('#oauth-email').value
    );
  } catch (err) {
    showToast(err.message, 'error');
  }
});

// Auth Submits
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const data = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: $('#login-email').value,
        password: $('#login-password').value,
      }),
    });
    setAuth(data.token, data.user);
    showToast(`Welcome back, ${data.user.name}!`);
  } catch (err) {
    showToast(err.message, 'error');
  }
});

$('#signup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const data = await api('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({
        name: $('#signup-name').value,
        email: $('#signup-email').value,
        password: $('#signup-password').value,
      }),
    });
    setAuth(data.token, data.user);
    showToast(`Account created! Welcome, ${data.user.name}!`);
  } catch (err) {
    showToast(err.message, 'error');
  }
});

$('#logout-btn').addEventListener('click', () => {
  setAuth(null, null);
  showToast('Signed out');
});

// Navigation
document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});
$('#quick-create-btn').addEventListener('click', () => switchTab('create'));
$('#events-tab-create-btn').addEventListener('click', () => switchTab('create'));
$('#view-all-events-btn').addEventListener('click', () => switchTab('events'));
$('#view-all-bookings-btn').addEventListener('click', () => switchTab('bookings'));
$('#refresh-all-btn').addEventListener('click', loadAllData);
$('#event-search').addEventListener('input', (e) => {
  state.searchQuery = e.target.value;
  renderEvents();
});

document.addEventListener('click', (e) => {
  const catBtn = e.target.closest('.filter-pill[data-category]');
  if (catBtn) {
    state.selectedCategory = catBtn.dataset.category;
    renderCategoryPills();
    renderEvents();
  }
  const statusBtn = e.target.closest('.filter-pill[data-status]');
  if (statusBtn) {
    state.bookingStatusFilter = statusBtn.dataset.status;
    document.querySelectorAll('.filter-pill[data-status]').forEach((b) => b.classList.remove('active'));
    statusBtn.classList.add('active');
    renderHoldsAndBookings();
  }
});

// Create Event
$('#create-event-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/events', {
      method: 'POST',
      body: JSON.stringify({
        name: $('#event-name').value,
        description: $('#event-desc').value,
        capacity: Number($('#event-capacity').value),
      }),
    });
    $('#create-event-form').reset();
    $('#event-capacity').value = '25';
    showToast('Event published!');
    await loadEvents();
    switchTab('dashboard');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

// Delegated Hold Submit (works from both Dashboard and All Events tab)
document.addEventListener('submit', async (e) => {
  const form = e.target.closest('.hold-form');
  if (!form) return;
  e.preventDefault();
  const eventId = form.dataset.eventId;
  const seats = Number(form.elements.seats.value);
  const ttlSeconds = Number(form.elements.ttlSeconds.value);
  try {
    await api(`/api/events/${eventId}/holds`, {
      method: 'POST',
      body: JSON.stringify({ seats, ttlSeconds }),
    });
    showToast(`Held ${seats} seat(s)! Confirm before TTL expires.`);
    await loadAllData();
  } catch (err) {
    showToast(err.message, 'error');
    await loadEvents();
  }
});

// Delegated Confirm / Cancel Hold / Cancel Booking (works from both Dashboard table and My Bookings tab)
document.addEventListener('click', async (e) => {
  const confirmBtn = e.target.closest('.confirm-hold-btn');
  const cancelHoldBtn = e.target.closest('.cancel-hold-btn');
  const cancelBookingBtn = e.target.closest('.cancel-booking-btn');

  if (confirmBtn) {
    const holdId = confirmBtn.dataset.holdId;
    const idempotencyKey = getIdempotencyKey(holdId);
    confirmBtn.disabled = true;
    try {
      const res = await api(`/api/holds/${holdId}/confirm`, {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
      });
      showToast(res.idempotentReplay ? 'Booking already confirmed (idempotent replay)!' : 'Booking confirmed!');
      await loadAllData();
    } catch (err) {
      showToast(err.message, 'error');
      await loadAllData();
    }
  }

  if (cancelHoldBtn) {
    const holdId = cancelHoldBtn.dataset.holdId;
    cancelHoldBtn.disabled = true;
    try {
      await api(`/api/holds/${holdId}/cancel`, { method: 'POST' });
      showToast('Hold cancelled and seats released.');
      await loadAllData();
    } catch (err) {
      showToast(err.message, 'error');
      await loadAllData();
    }
  }

  if (cancelBookingBtn) {
    const bookingId = cancelBookingBtn.dataset.bookingId;
    cancelBookingBtn.disabled = true;
    try {
      await api(`/api/bookings/${bookingId}/cancel`, { method: 'POST' });
      showToast('Booking cancelled and seats returned to inventory.');
      await loadAllData();
    } catch (err) {
      showToast(err.message, 'error');
      await loadAllData();
    }
  }
});

// Auto-restore session
(async function init() {
  if (!state.token) return;
  try {
    const data = await api('/api/auth/me');
    setAuth(state.token, data.user);
  } catch {
    setAuth(null, null);
  }
})();
