const state = {
  token: localStorage.getItem('eventease_token') || null,
  user: null,
  events: [],
  holds: [],
  bookings: [],
  // Store one stable idempotency key per hold in this browser session
  idempotencyKeys: new Map(),
};

const $ = (sel) => document.querySelector(sel);
const authSection = $('#auth-section');
const appSection = $('#app-section');
const userBar = $('#user-bar');
const userGreeting = $('#user-greeting');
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

function setAuth(token, user) {
  state.token = token;
  state.user = user;
  if (token) {
    localStorage.setItem('eventease_token', token);
    authSection.classList.add('hidden');
    appSection.classList.remove('hidden');
    userBar.classList.remove('hidden');
    userGreeting.textContent = `Signed in as ${user.name} (${user.email})`;
    loadAllData();
  } else {
    localStorage.removeItem('eventease_token');
    authSection.classList.remove('hidden');
    appSection.classList.add('hidden');
    userBar.classList.add('hidden');
  }
}

async function loadEvents() {
  const data = await api('/api/events');
  state.events = data.events;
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

function renderEvents() {
  const container = $('#events-list');
  if (state.events.length === 0) {
    container.innerHTML = `<div class="card"><p class="muted">No events yet. Switch to "Create Event" to add one!</p></div>`;
    return;
  }

  container.innerHTML = state.events
    .map((ev) => {
      const pct = Math.max(0, Math.min(100, (ev.remaining_seats / ev.capacity) * 100));
      const soldOut = ev.remaining_seats === 0;
      return `
      <div class="card event-card">
        <div>
          <h2>${escapeHtml(ev.name)}</h2>
          <p class="event-meta">Organised by ${escapeHtml(ev.organizer_name)}</p>
          ${ev.description ? `<p class="muted">${escapeHtml(ev.description)}</p>` : ''}
          <div class="progress-bar" style="margin: 10px 0;">
            <div class="progress-fill" style="width: ${pct}%;"></div>
          </div>
          <div class="stats-row">
            <span class="stat-pill">Available: <strong>${ev.remaining_seats}</strong> / ${ev.capacity}</span>
            <span class="stat-pill">Active Holds: ${ev.active_holds}</span>
            <span class="stat-pill">Confirmed: ${ev.confirmed_bookings}</span>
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
          <button type="submit" class="btn btn-primary" ${soldOut ? 'disabled' : ''}>
            ${soldOut ? 'Sold Out' : 'Hold Seats'}
          </button>
        </form>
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
  return `${mins}:${String(secs).padStart(2, '0')} remaining`;
}

function renderHoldsAndBookings() {
  const holdsEl = $('#holds-list');
  const bookingsEl = $('#bookings-list');

  if (state.holds.length === 0) {
    holdsEl.innerHTML = `<div class="card"><p class="muted">You have no holds yet.</p></div>`;
  } else {
    holdsEl.innerHTML = state.holds
      .map((h) => {
        const badgeClass = `badge-${h.status.toLowerCase()}`;
        const isActive = h.status === 'ACTIVE' && new Date(h.expires_at).getTime() > Date.now();
        return `
        <div class="card item-card">
          <div>
            <strong>${escapeHtml(h.event_name)}</strong>
            <span class="badge ${badgeClass}">${h.status}</span>
            <div class="event-meta" style="margin-top: 4px;">
              ${h.seats} seat(s) &bull;
              ${h.status === 'ACTIVE' ? `<span class="ttl-countdown" data-expires="${h.expires_at}">${formatRemaining(h.expires_at)}</span>` : `Created ${new Date(h.created_at).toLocaleTimeString()}`}
            </div>
          </div>
          ${
            isActive
              ? `<div class="item-actions">
                  <button class="btn btn-success btn-sm confirm-hold-btn" data-hold-id="${h.id}">Confirm Booking</button>
                  <button class="btn btn-danger btn-sm cancel-hold-btn" data-hold-id="${h.id}">Cancel Hold</button>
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
        <div class="card item-card">
          <div>
            <strong>${escapeHtml(b.event_name)}</strong>
            <span class="badge ${badgeClass}">${b.status}</span>
            <div class="event-meta" style="margin-top: 4px;">
              ${b.seats} seat(s) &bull; Key: <code>${escapeHtml(b.idempotency_key.slice(0, 8))}...</code>
            </div>
          </div>
          ${
            b.status === 'CONFIRMED'
              ? `<div class="item-actions">
                  <button class="btn btn-danger btn-sm cancel-booking-btn" data-booking-id="${b.id}">Cancel Booking</button>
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

// Event Listeners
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

document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.add('hidden'));
    btn.classList.add('active');
    $(`#tab-${btn.dataset.tab}`).classList.remove('hidden');
  });
});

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
    $('#event-capacity').value = '20';
    showToast('Event created!');
    await loadEvents();
    document.querySelector('.tab[data-tab="events"]').click();
  } catch (err) {
    showToast(err.message, 'error');
  }
});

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
    showToast(`Held ${seats} seat(s)! Confirm in "My Holds & Bookings".`);
    await loadAllData();
    document.querySelector('.tab[data-tab="bookings"]').click();
  } catch (err) {
    showToast(err.message, 'error');
    await loadEvents();
  }
});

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

$('#refresh-events-btn').addEventListener('click', loadAllData);
$('#refresh-bookings-btn').addEventListener('click', loadAllData);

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
