const state = {
  token: localStorage.getItem('eventease_token') || null,
  user: null,
  events: [],
  holds: [],
  bookings: [],
  searchQuery: '',
  idempotencyKeys: new Map(),
};

const BANNER_GRADIENTS = [
  'linear-gradient(135deg, #f97316 0%, #ec4899 100%)',
  'linear-gradient(135deg, #6366f1 0%, #06b6d4 100%)',
  'linear-gradient(135deg, #10b981 0%, #3b82f6 100%)',
  'linear-gradient(135deg, #8b5cf6 0%, #f43f5e 100%)',
  'linear-gradient(135deg, #0ea5e9 0%, #22c55e 100%)',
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
    events: ['Dashboard', 'Live seat inventory & concurrency-safe holds'],
    bookings: ['My Bookings', 'Manage your active seat holds and confirmed bookings'],
    create: ['Create Event', 'Launch a new limited-capacity event'],
  };
  const [title, subtitle] = titles[tabName] || titles.events;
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
  renderDashboardKPIs();
  renderEvents();
}

async function loadMyBookings() {
  const data = await api('/api/me/bookings');
  state.holds = data.holds;
  state.bookings = data.bookings;
  renderHoldsAndBookings();
}

async function loadAllData() {
  try {
    await Promise.all([loadEvents(), loadMyBookings()]);
  } catch (err) {
    showToast(err.message, 'error');
  }
}

function renderDashboardKPIs() {
  const totalEvents = state.events.length;
  const totalAvailable = state.events.reduce((sum, e) => sum + Number(e.remaining_seats || 0), 0);
  const totalHolds = state.events.reduce((sum, e) => sum + Number(e.active_holds || 0), 0);
  const totalConfirmed = state.events.reduce((sum, e) => sum + Number(e.confirmed_bookings || 0), 0);

  $('#kpi-events').textContent = totalEvents;
  $('#kpi-available').textContent = totalAvailable;
  $('#kpi-holds').textContent = totalHolds;
  $('#kpi-confirmed').textContent = totalConfirmed;
}

function renderEvents() {
  const container = $('#events-list');
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.events.filter(
    (ev) =>
      ev.name.toLowerCase().includes(q) ||
      (ev.description || '').toLowerCase().includes(q) ||
      ev.organizer_name.toLowerCase().includes(q)
  );

  if (filtered.length === 0) {
    container.innerHTML = `<div class="card"><p class="muted">${
      state.events.length === 0
        ? 'No events yet. Click "+ Create Event" to publish your first event!'
        : 'No events match your search.'
    }</p></div>`;
    return;
  }

  container.innerHTML = filtered
    .map((ev, idx) => {
      const pct = Math.max(0, Math.min(100, (ev.remaining_seats / ev.capacity) * 100));
      const soldOut = ev.remaining_seats === 0;
      const gradient = BANNER_GRADIENTS[idx % BANNER_GRADIENTS.length];
      return `
      <div class="card event-card">
        <div class="event-banner" style="background: ${gradient};">
          <span class="banner-tag">${soldOut ? 'Sold Out' : 'Live'}</span>
          <span class="banner-tag">${ev.remaining_seats} / ${ev.capacity} left</span>
        </div>
        <div class="event-body">
          <div>
            <h3 class="event-title">${escapeHtml(ev.name)}</h3>
            <p class="muted">By ${escapeHtml(ev.organizer_name)}</p>
            ${ev.description ? `<p class="muted" style="margin-top: 6px;">${escapeHtml(ev.description)}</p>` : ''}
            <div class="progress-bar" style="margin: 12px 0 8px;">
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

  if (state.holds.length === 0) {
    holdsEl.innerHTML = `<div class="card"><p class="muted">You have no seat holds yet.</p></div>`;
  } else {
    holdsEl.innerHTML = state.holds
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

  if (state.bookings.length === 0) {
    bookingsEl.innerHTML = `<div class="card"><p class="muted">You have no confirmed bookings yet.</p></div>`;
  } else {
    bookingsEl.innerHTML = state.bookings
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

// Auth Toggle
$('#show-login-btn').addEventListener('click', () => {
  $('#show-login-btn').classList.add('active');
  $('#show-signup-btn').classList.remove('active');
  $('#login-form').classList.remove('hidden');
  $('#signup-form').classList.add('hidden');
  $('#auth-title').textContent = 'Welcome Back';
  $('#auth-subtitle').textContent = 'Sign in to browse live events and manage your seat holds.';
});

$('#show-signup-btn').addEventListener('click', () => {
  $('#show-signup-btn').classList.add('active');
  $('#show-login-btn').classList.remove('active');
  $('#signup-form').classList.remove('hidden');
  $('#login-form').classList.add('hidden');
  $('#auth-title').textContent = 'Celebrate With Us';
  $('#auth-subtitle').textContent = 'Create an account to hold seats and book events.';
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
$('#refresh-all-btn').addEventListener('click', loadAllData);
$('#event-search').addEventListener('input', (e) => {
  state.searchQuery = e.target.value;
  renderEvents();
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
    switchTab('events');
  } catch (err) {
    showToast(err.message, 'error');
  }
});

// Hold Seats
$('#events-list').addEventListener('submit', async (e) => {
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
    showToast(`Held ${seats} seat(s)! Confirm in My Bookings.`);
    await loadAllData();
    switchTab('bookings');
  } catch (err) {
    showToast(err.message, 'error');
    await loadEvents();
  }
});

// Confirm / Cancel Hold
$('#holds-list').addEventListener('click', async (e) => {
  const confirmBtn = e.target.closest('.confirm-hold-btn');
  const cancelBtn = e.target.closest('.cancel-hold-btn');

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

  if (cancelBtn) {
    const holdId = cancelBtn.dataset.holdId;
    cancelBtn.disabled = true;
    try {
      await api(`/api/holds/${holdId}/cancel`, { method: 'POST' });
      showToast('Hold cancelled and seats released.');
      await loadAllData();
    } catch (err) {
      showToast(err.message, 'error');
      await loadAllData();
    }
  }
});

// Cancel Booking
$('#bookings-list').addEventListener('click', async (e) => {
  const cancelBtn = e.target.closest('.cancel-booking-btn');
  if (!cancelBtn) return;
  const bookingId = cancelBtn.dataset.bookingId;
  cancelBtn.disabled = true;
  try {
    await api(`/api/bookings/${bookingId}/cancel`, { method: 'POST' });
    showToast('Booking cancelled and seats returned to inventory.');
    await loadAllData();
  } catch (err) {
    showToast(err.message, 'error');
    await loadAllData();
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
