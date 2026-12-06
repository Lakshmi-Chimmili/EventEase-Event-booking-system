const state = {
  token: localStorage.getItem('eventease_token') || null,
  user: null,
  events: [],
  holds: [],
  bookings: [],
  searchQuery: '',
  bookingSearchQuery: '',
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

const RENDER_API_URL = 'https://eventease-event-booking-system-8.onrender.com';
const API_BASE_URL =
  window.location.hostname === 'localhost' ||
  window.location.hostname === '127.0.0.1' ||
  window.location.hostname.endsWith('.onrender.com')
    ? ''
    : RENDER_API_URL;

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  const res = await fetch(`${API_BASE_URL}${path}`, { ...options, headers });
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
  document.querySelectorAll('.mobile-nav-btn').forEach((n) => n.classList.remove('active'));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.add('hidden'));
  const navBtn = document.querySelector(`.nav-item[data-tab="${tabName}"]`);
  if (navBtn) navBtn.classList.add('active');
  const mobBtn = document.querySelector(`.mobile-nav-btn[data-tab="${tabName}"]`);
  if (mobBtn) mobBtn.classList.add('active');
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

const CATEGORY_IMAGES = {
  Music: '/images/music.jpg',
  Sports: '/images/sports.svg',
  'Food & Culinary': '/images/food.jpg',
  'Art & Design': '/images/art.jpg',
  Fashion: '/images/fashion.jpg',
  Technology: '/images/tech.jpg',
  Wellness: '/images/wellness.svg',
  General: '/images/general.svg',
};

function getEventImage(ev) {
  const cat = getEventCategory(ev);
  return CATEGORY_IMAGES[cat] || '/images/general.svg';
}

function eventCardHtml(ev) {
  const pct = Math.max(0, Math.min(100, (ev.remaining_seats / ev.capacity) * 100));
  const soldOut = ev.remaining_seats === 0;
  const cat = getEventCategory(ev);
  const imgSrc = getEventImage(ev);
  return `
    <div class="card event-card">
      <div class="event-banner">
        <img class="event-banner-img" src="${imgSrc}" alt="${escapeHtml(ev.name)}" loading="lazy" />
        <span class="banner-tag">${escapeHtml(cat)}</span>
        <span class="banner-tag">${soldOut ? 'Sold Out' : `${ev.remaining_seats} / ${ev.capacity} left`}</span>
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
        <button type="button" class="btn btn-secondary btn-sm open-seat-map-btn" data-event-id="${ev.id}" ${soldOut ? 'disabled' : ''}>
          &#128186; Choose Seats on Map
        </button>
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

  const forYouEl = $('#events-for-you-list');
  if (forYouEl) {
    forYouEl.innerHTML = filtered.length
      ? filtered
          .map((ev) => {
            const soldOut = ev.remaining_seats === 0;
            return `
            <div class="for-you-card">
              <img class="for-you-thumb" src="${getEventImage(ev)}" alt="${escapeHtml(ev.name)}" />
              <div class="for-you-info">
                <h4>${escapeHtml(ev.name)}</h4>
                <p>${escapeHtml(ev.description || ev.organizer_name)}</p>
                <p><strong>${ev.remaining_seats}</strong> / ${ev.capacity} seats available</p>
              </div>
              <button type="button" class="btn-join-outline quick-join-btn" data-event-id="${ev.id}" ${soldOut ? 'disabled' : ''}>
                ${soldOut ? 'Full' : 'Join'}
              </button>
            </div>
          `;
          })
          .join('')
      : emptyHtml;
  }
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
  const imgSrc = getEventImage(featured);
  box.innerHTML = `
    <div style="border-radius: 12px; overflow: hidden; border: 1px solid var(--border); margin-bottom: 10px;">
      <div class="event-banner" style="height: 120px;">
        <img class="event-banner-img" src="${imgSrc}" alt="${escapeHtml(featured.name)}" />
        <span class="banner-tag">${escapeHtml(getEventCategory(featured))}</span>
      </div>
      <div style="padding: 12px;">
        <h4 style="margin: 0 0 4px; font-size: 15px;">${escapeHtml(featured.name)}</h4>
        <p class="muted">${escapeHtml(featured.description || featured.organizer_name)}</p>
      </div>
    </div>
    <div style="display: flex; justify-content: space-between; align-items: center; font-size: 13px;">
      <span><strong>${featured.remaining_seats}</strong> / ${featured.capacity} seats left</span>
      <button class="btn btn-primary btn-sm" id="featured-go-btn">Book Now</button>
    </div>
  `;
  $('#featured-go-btn')?.addEventListener('click', () => switchTab('events'));

  if ($('#sidebar-live-title')) {
    $('#sidebar-live-title').textContent = featured.name;
    $('#sidebar-live-seats').textContent = `${featured.remaining_seats} / ${featured.capacity} seats available`;
  }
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

function getEventImageById(eventId, eventName) {
  const found = state.events.find((e) => e.id === eventId || e.name === eventName);
  return found ? getEventImage(found) : '/images/general.svg';
}

function renderHoldsAndBookings() {
  const holdsEl = $('#holds-list');
  const bookingsEl = $('#bookings-list');
  const badgeEl = $('#active-holds-badge');
  const fullTableBody = $('#bookings-full-table-body');

  const activeHolds = state.holds.filter(
    (h) => h.status === 'ACTIVE' && new Date(h.expires_at).getTime() > Date.now()
  );
  const activeCount = activeHolds.length;
  badgeEl.textContent = activeCount;
  badgeEl.classList.toggle('hidden', activeCount === 0);

  // Voom Bookings KPIs
  const totalRecords = state.holds.length + state.bookings.length;
  const confirmedSeats = state.bookings
    .filter((b) => b.status === 'CONFIRMED')
    .reduce((s, b) => s + Number(b.seats || 0), 0);
  const activeHoldSeats = activeHolds.reduce((s, h) => s + Number(h.seats || 0), 0);

  if ($('#bk-kpi-total')) $('#bk-kpi-total').textContent = totalRecords;
  if ($('#bk-kpi-confirmed')) $('#bk-kpi-confirmed').textContent = confirmedSeats;
  if ($('#bk-kpi-active')) $('#bk-kpi-active').textContent = activeHoldSeats;

  // Bookings by Category bars
  const catBarsEl = $('#bookings-category-bars');
  if (catBarsEl) {
    const catTotals = new Map();
    for (const item of [...state.holds, ...state.bookings]) {
      const ev = state.events.find((e) => e.id === item.event_id || e.name === item.event_name);
      const cat = ev ? getEventCategory(ev) : 'General';
      catTotals.set(cat, (catTotals.get(cat) || 0) + Number(item.seats || 0));
    }
    const entries = [...catTotals.entries()].sort((a, b) => b[1] - a[1]);
    const maxSeats = entries.length ? entries[0][1] : 1;
    catBarsEl.innerHTML = entries.length
      ? entries
          .slice(0, 4)
          .map(([cat, seats]) => {
            const pct = Math.round((seats / maxSeats) * 100);
            return `
            <div>
              <div class="bar-item-head">
                <span>${escapeHtml(cat)}</span>
                <strong>${seats} seat(s)</strong>
              </div>
              <div class="bar-track">
                <div class="bar-fill" style="width: ${pct}%;"></div>
              </div>
            </div>
          `;
          })
          .join('')
      : `<p class="muted">No seat activity yet.</p>`;
  }

  const bq = state.bookingSearchQuery.trim().toLowerCase();
  const matchesSearch = (item) =>
    !bq ||
    item.event_name.toLowerCase().includes(bq) ||
    item.id.toLowerCase().includes(bq);

  const filteredHolds = (
    state.bookingStatusFilter === 'ALL'
      ? state.holds
      : state.holds.filter((h) => h.status === state.bookingStatusFilter)
  ).filter(matchesSearch);

  const filteredBookings = (
    state.bookingStatusFilter === 'ALL'
      ? state.bookings
      : state.bookings.filter((b) => b.status === state.bookingStatusFilter)
  ).filter(matchesSearch);

  // Full Voom-style Bookings & Holds Table
  if (fullTableBody) {
    const combined = [
      ...filteredHolds.map((h) => ({
        kind: 'HOLD',
        id: h.id,
        event_name: h.event_name,
        seats: h.seats,
        status: h.status,
        expires_at: h.expires_at,
        created_at: new Date(h.created_at),
      })),
      ...filteredBookings.map((b) => ({
        kind: 'BOOKING',
        id: b.id,
        event_name: b.event_name,
        seats: b.seats,
        status: b.status,
        idempotency_key: b.idempotency_key,
        created_at: new Date(b.created_at),
      })),
    ].sort((a, b) => b.created_at - a.created_at);

    fullTableBody.innerHTML = combined.length
      ? combined
          .map((r) => {
            const badgeClass = `badge-${r.status.toLowerCase()}`;
            const isActiveHold = r.kind === 'HOLD' && r.status === 'ACTIVE' && new Date(r.expires_at).getTime() > Date.now();
            const metaCol = isActiveHold
              ? `<span class="ttl-countdown" data-expires="${r.expires_at}">${formatRemaining(r.expires_at)}</span>`
              : r.idempotency_key
              ? `<code>${escapeHtml(r.idempotency_key.slice(0, 8))}...</code>`
              : `<span class="muted">—</span>`;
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
              <td>${r.created_at.toLocaleDateString()}</td>
              <td><strong>${escapeHtml(r.event_name)}</strong></td>
              <td>${r.kind}</td>
              <td>${r.seats}</td>
              <td>${metaCol}</td>
              <td><span class="badge ${badgeClass}">${r.status}</span></td>
              <td style="white-space: nowrap;">${actionHtml}</td>
            </tr>
          `;
          })
          .join('')
      : `<tr><td colspan="8" class="muted">No holds or bookings match this filter.</td></tr>`;
  }

  if (filteredHolds.length === 0) {
    holdsEl.innerHTML = `<div class="card"><p class="muted">No holds match this filter.</p></div>`;
  } else {
    holdsEl.innerHTML = filteredHolds
      .map((h) => {
        const badgeClass = `badge-${h.status.toLowerCase()}`;
        const isActive = h.status === 'ACTIVE' && new Date(h.expires_at).getTime() > Date.now();
        const thumb = getEventImageById(h.event_id, h.event_name);
        return `
        <div class="card booking-card">
          <div class="booking-card-top">
            <div>
              <h4>${escapeHtml(h.event_name)}</h4>
              <p class="muted">Hold #${escapeHtml(h.id.slice(0, 8))}...</p>
            </div>
            <span class="badge ${badgeClass}">${h.status}</span>
          </div>
          <div class="booking-card-body">
            <img class="booking-thumb" src="${thumb}" alt="${escapeHtml(h.event_name)}" />
            <div class="booking-meta-list">
              <span>&#128101; Seats: <strong>${h.seats}</strong></span>
              <span>&#9201; ${
                h.status === 'ACTIVE'
                  ? `<strong class="ttl-countdown" data-expires="${h.expires_at}">${formatRemaining(h.expires_at)}</strong>`
                  : `Created: ${new Date(h.created_at).toLocaleTimeString()}`
              }</span>
              <span>&#128197; Date: ${new Date(h.created_at).toLocaleDateString()}</span>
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

  if (filteredBookings.length === 0) {
    bookingsEl.innerHTML = `<div class="card"><p class="muted">No bookings match this filter.</p></div>`;
  } else {
    bookingsEl.innerHTML = filteredBookings
      .map((b) => {
        const badgeClass = `badge-${b.status.toLowerCase()}`;
        const thumb = getEventImageById(b.event_id, b.event_name);
        return `
        <div class="card booking-card">
          <div class="booking-card-top">
            <div>
              <h4>${escapeHtml(b.event_name)}</h4>
              <p class="muted">Booking #${escapeHtml(b.id.slice(0, 8))}...</p>
            </div>
            <span class="badge ${badgeClass}">${b.status}</span>
          </div>
          <div class="booking-card-body">
            <img class="booking-thumb" src="${thumb}" alt="${escapeHtml(b.event_name)}" />
            <div class="booking-meta-list">
              <span>&#128101; Seats: <strong>${b.seats}</strong></span>
              <span>&#128273; Key: <code>${escapeHtml(b.idempotency_key.slice(0, 8))}...</code></span>
              <span>&#128197; Booked on: ${new Date(b.created_at).toLocaleDateString()}</span>
            </div>
          </div>
          ${
            b.status === 'CONFIRMED'
              ? `<div class="booking-actions">
                  <button class="btn btn-primary btn-sm get-ticket-btn" data-booking-id="${b.id}">Get tickets</button>
                  <button class="btn btn-danger btn-sm cancel-booking-btn" data-booking-id="${b.id}">&#10005; Cancel booking</button>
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

// Auth Screen Switching (Sign Up <-> Login)
function showAuthPane(pane) {
  $('#auth-login-pane').classList.toggle('hidden', pane !== 'login');
  $('#auth-signup-pane').classList.toggle('hidden', pane !== 'signup');
}

$('#go-signup-link')?.addEventListener('click', () => showAuthPane('signup'));
$('#go-login-link')?.addEventListener('click', () => showAuthPane('login'));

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
document.querySelectorAll('.nav-item, .mobile-nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});
$('#quick-create-btn').addEventListener('click', () => switchTab('create'));
$('#sidebar-live-btn')?.addEventListener('click', () => switchTab('events'));
$('#events-tab-create-btn').addEventListener('click', () => switchTab('create'));
$('#view-all-events-btn').addEventListener('click', () => switchTab('events'));
$('#view-all-bookings-btn').addEventListener('click', () => switchTab('bookings'));
$('#refresh-all-btn').addEventListener('click', loadAllData);
$('#event-search').addEventListener('input', (e) => {
  state.searchQuery = e.target.value;
  renderEvents();
});

$('#booking-search')?.addEventListener('input', (e) => {
  state.bookingSearchQuery = e.target.value;
  renderHoldsAndBookings();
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

// 3-Step Create Event Wizard
let wizardStep = 1;
let selectedWizardCategory = 'Music';

function setWizardStep(step) {
  wizardStep = step;
  [1, 2, 3].forEach((s) => {
    $(`#wizard-step-${s}`)?.classList.toggle('hidden', s !== step);
    document.querySelector(`.wizard-step-tab[data-step="${s}"]`)?.classList.toggle('active', s === step);
  });
  const titles = { 1: 'Event Details', 2: 'Select Theme', 3: 'Review & Publish' };
  $('#wizard-step-title').textContent = titles[step];
  $('#wizard-step-counter').innerHTML = `Step-0${step}<small>/03</small>`;

  if (step === 2) renderThemePicker();
  if (step === 3) renderWizardReview();
}

function renderThemePicker() {
  const grid = $('#theme-picker-grid');
  if (!grid) return;
  grid.innerHTML = Object.entries(CATEGORY_IMAGES)
    .map(
      ([cat, img]) => `
      <button type="button" class="theme-option ${selectedWizardCategory === cat ? 'selected' : ''}" data-theme-cat="${escapeHtml(cat)}">
        <img src="${img}" alt="${escapeHtml(cat)}" />
        <span>${escapeHtml(cat)}</span>
      </button>
    `
    )
    .join('');
}

function renderWizardReview() {
  const name = $('#event-name').value.trim() || 'Untitled Event';
  const venue = $('#event-venue').value.trim();
  const date = $('#event-date').value;
  const cap = Number($('#event-capacity').value) || 25;
  const img = CATEGORY_IMAGES[selectedWizardCategory] || '/images/general.svg';
  $('#wizard-review-box').innerHTML = `
    <img src="${img}" alt="${escapeHtml(name)}" />
    <div>
      <h3 style="margin: 0 0 4px;">${escapeHtml(name)}</h3>
      <p class="muted">${escapeHtml(selectedWizardCategory)}${venue ? ` • ${escapeHtml(venue)}` : ''}${date ? ` • ${escapeHtml(date)}` : ''}</p>
      <p style="margin: 6px 0 0; font-size: 13px;">Fixed Capacity: <strong>${cap} seats</strong></p>
    </div>
  `;
}

$('#event-category')?.addEventListener('change', (e) => {
  selectedWizardCategory = e.target.value;
});

$('#theme-picker-grid')?.addEventListener('click', (e) => {
  const opt = e.target.closest('.theme-option');
  if (!opt) return;
  selectedWizardCategory = opt.dataset.themeCat;
  $('#event-category').value = selectedWizardCategory;
  renderThemePicker();
});

document.querySelectorAll('.wizard-step-tab').forEach((tab) => {
  tab.addEventListener('click', () => setWizardStep(Number(tab.dataset.step)));
});

$('#wizard-next-1')?.addEventListener('click', () => {
  if (!$('#event-name').value.trim()) {
    showToast('Please enter an Event Name first.', 'error');
    $('#event-name').focus();
    return;
  }
  selectedWizardCategory = $('#event-category').value;
  setWizardStep(2);
});
$('#wizard-back-2')?.addEventListener('click', () => setWizardStep(1));
$('#wizard-next-2')?.addEventListener('click', () => setWizardStep(3));
$('#wizard-back-3')?.addEventListener('click', () => setWizardStep(2));

// Create Event Submit
$('#create-event-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const parts = [selectedWizardCategory];
  const venue = $('#event-venue').value.trim();
  const date = $('#event-date').value;
  const sponsor = $('#event-sponsor').value.trim();
  if (venue) parts.push(venue);
  if (date) parts.push(date);
  if (sponsor) parts.push(`Hosted by ${sponsor}`);

  try {
    await api('/api/events', {
      method: 'POST',
      body: JSON.stringify({
        name: $('#event-name').value,
        description: parts.join(' • '),
        capacity: Number($('#event-capacity').value),
      }),
    });
    $('#create-event-form').reset();
    $('#event-capacity').value = '25';
    selectedWizardCategory = 'Music';
    setWizardStep(1);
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

let pendingCancelAction = null;

function openCancelModal({ kind, id, eventName }) {
  pendingCancelAction = { kind, id };
  $('#cancel-modal-title').textContent = kind === 'hold' ? 'Cancel seat hold' : 'Cancel booking';
  $('#cancel-modal-msg').textContent = `Are you sure you want to cancel your ${kind} for "${eventName}"? Those seats will be returned to inventory. This action cannot be undone.`;
  $('#keep-booking-btn').textContent = kind === 'hold' ? 'Keep hold' : 'Keep booking';
  $('#confirm-cancel-btn').textContent = kind === 'hold' ? 'Cancel hold' : 'Cancel booking';
  $('#cancel-confirm-modal').classList.remove('hidden');
}

$('#keep-booking-btn')?.addEventListener('click', () => {
  pendingCancelAction = null;
  $('#cancel-confirm-modal').classList.add('hidden');
});

$('#confirm-cancel-btn')?.addEventListener('click', async () => {
  if (!pendingCancelAction) return;
  const { kind, id } = pendingCancelAction;
  pendingCancelAction = null;
  $('#cancel-confirm-modal').classList.add('hidden');
  try {
    if (kind === 'hold') {
      await api(`/api/holds/${id}/cancel`, { method: 'POST' });
      showToast('Hold cancelled and seats released.');
    } else {
      await api(`/api/bookings/${id}/cancel`, { method: 'POST' });
      showToast('Booking cancelled and seats returned to inventory.');
    }
    await loadAllData();
  } catch (err) {
    showToast(err.message, 'error');
    await loadAllData();
  }
});

$('#ticket-close-btn')?.addEventListener('click', () => {
  $('#ticket-modal').classList.add('hidden');
});

// Interactive Seat Map State & Handlers
let seatMapEvent = null;
let selectedSeatLabels = [];

function openSeatMapModal(eventId) {
  const ev = state.events.find((e) => e.id === eventId);
  if (!ev) return;
  seatMapEvent = ev;
  selectedSeatLabels = [];
  $('#seat-map-title').textContent = `${ev.name} — Choose a seat to book`;
  $('#seat-map-sub').textContent = `${ev.remaining_seats} of ${ev.capacity} seats available`;
  renderSeatMapGrid();
  renderSeatCart();
  $('#seat-map-modal').classList.remove('hidden');
}

function renderSeatMapGrid() {
  if (!seatMapEvent) return;
  const total = Math.min(seatMapEvent.capacity, 120);
  const takenCount = seatMapEvent.capacity - seatMapEvent.remaining_seats;
  const grid = $('#seat-map-grid');
  const buttons = [];

  for (let i = 0; i < total; i++) {
    const row = Math.floor(i / 10) + 1;
    const col = (i % 10) + 1;
    const label = `${row}-${col}`;
    const isTaken = i < takenCount;
    const isSelected = selectedSeatLabels.includes(label);
    const tierClass = row <= 3 ? 'avail-tier1' : row <= 6 ? 'avail-tier2' : 'avail-tier3';
    const cls = isTaken ? 'taken-dot' : isSelected ? 'selected-dot' : tierClass;

    buttons.push(
      `<button type="button" class="seat-dot ${cls}" data-seat-label="${label}" ${isTaken ? 'disabled' : ''} title="Seat ${label}">${isSelected ? label : ''}</button>`
    );
  }
  grid.innerHTML = buttons.join('');
}

function renderSeatCart() {
  const listEl = $('#selected-seats-list');
  const countEl = $('#seat-map-count');
  const holdBtn = $('#seat-map-hold-btn');

  countEl.textContent = `${selectedSeatLabels.length} Seat${selectedSeatLabels.length === 1 ? '' : 's'}`;
  holdBtn.disabled = selectedSeatLabels.length === 0;

  if (selectedSeatLabels.length === 0) {
    listEl.innerHTML = `<p class="muted">Click any colored seat on the map to select it.</p>`;
    return;
  }

  listEl.innerHTML = selectedSeatLabels
    .map(
      (lbl) => `
      <div class="selected-seat-item">
        <span><strong>Seat ${escapeHtml(lbl)}</strong></span>
        <button type="button" class="remove-seat-btn" data-remove-seat="${escapeHtml(lbl)}">&times;</button>
      </div>
    `
    )
    .join('');
}

$('#seat-map-close-btn')?.addEventListener('click', () => {
  $('#seat-map-modal').classList.add('hidden');
});

$('#seat-map-grid')?.addEventListener('click', (e) => {
  const dot = e.target.closest('.seat-dot[data-seat-label]');
  if (!dot || dot.disabled || !seatMapEvent) return;
  const lbl = dot.dataset.seatLabel;
  if (selectedSeatLabels.includes(lbl)) {
    selectedSeatLabels = selectedSeatLabels.filter((s) => s !== lbl);
  } else {
    if (selectedSeatLabels.length >= seatMapEvent.remaining_seats) {
      showToast('No more available seats to select.', 'error');
      return;
    }
    selectedSeatLabels.push(lbl);
  }
  renderSeatMapGrid();
  renderSeatCart();
});

$('#selected-seats-list')?.addEventListener('click', (e) => {
  const rm = e.target.closest('.remove-seat-btn');
  if (!rm) return;
  selectedSeatLabels = selectedSeatLabels.filter((s) => s !== rm.dataset.removeSeat);
  renderSeatMapGrid();
  renderSeatCart();
});

$('#seat-map-hold-btn')?.addEventListener('click', async () => {
  if (!seatMapEvent || selectedSeatLabels.length === 0) return;
  const btn = $('#seat-map-hold-btn');
  btn.disabled = true;
  try {
    await api(`/api/events/${seatMapEvent.id}/holds`, {
      method: 'POST',
      body: JSON.stringify({
        seats: selectedSeatLabels.length,
        ttlSeconds: Number($('#seat-map-ttl').value),
      }),
    });
    $('#seat-map-modal').classList.add('hidden');
    showToast(`Held ${selectedSeatLabels.length} seat(s)! Confirm in My Bookings.`);
    await loadAllData();
    switchTab('bookings');
  } catch (err) {
    showToast(err.message, 'error');
    await loadEvents();
    openSeatMapModal(seatMapEvent.id);
  } finally {
    btn.disabled = false;
  }
});

// Delegated Confirm / Cancel Hold / Cancel Booking / Get Tickets
document.addEventListener('click', async (e) => {
  const confirmBtn = e.target.closest('.confirm-hold-btn');
  const cancelHoldBtn = e.target.closest('.cancel-hold-btn');
  const cancelBookingBtn = e.target.closest('.cancel-booking-btn');
  const getTicketBtn = e.target.closest('.get-ticket-btn');
  const seatMapBtn = e.target.closest('.open-seat-map-btn');

  if (seatMapBtn) {
    openSeatMapModal(seatMapBtn.dataset.eventId);
  }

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
    const hold = state.holds.find((h) => h.id === holdId);
    openCancelModal({ kind: 'hold', id: holdId, eventName: hold?.event_name || 'this event' });
  }

  if (cancelBookingBtn) {
    const bookingId = cancelBookingBtn.dataset.bookingId;
    const booking = state.bookings.find((b) => b.id === bookingId);
    openCancelModal({ kind: 'booking', id: bookingId, eventName: booking?.event_name || 'this event' });
  }

  if (getTicketBtn) {
    const bookingId = getTicketBtn.dataset.bookingId;
    const b = state.bookings.find((item) => item.id === bookingId);
    if (!b) return;
    $('#ticket-modal-body').innerHTML = `
      <div style="border: 1px dashed #cbd5e1; border-radius: 12px; padding: 16px; background: #f8fafc;">
        <span class="badge badge-confirmed">CONFIRMED</span>
        <h4 style="margin: 10px 0 4px; font-size: 17px;">${escapeHtml(b.event_name)}</h4>
        <p class="muted">Booking #${escapeHtml(b.id)}</p>
        <div style="margin-top: 12px; font-size: 13px; display: flex; flex-direction: column; gap: 6px;">
          <span>&#128101; Seats: <strong>${b.seats}</strong></span>
          <span>&#128197; Booked on: ${new Date(b.created_at).toLocaleString()}</span>
          <span>&#128273; Idempotency Key: <code>${escapeHtml(b.idempotency_key)}</code></span>
        </div>
      </div>
    `;
    $('#ticket-modal').classList.remove('hidden');
  }

  const quickJoinBtn = e.target.closest('.quick-join-btn');
  if (quickJoinBtn) {
    const eventId = quickJoinBtn.dataset.eventId;
    quickJoinBtn.disabled = true;
    try {
      await api(`/api/events/${eventId}/holds`, {
        method: 'POST',
        body: JSON.stringify({ seats: 1, ttlSeconds: 120 }),
      });
      showToast('Held 1 seat! Confirm in My Bookings before 2m TTL expires.');
      await loadAllData();
    } catch (err) {
      showToast(err.message, 'error');
      await loadEvents();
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
