'use strict';

const VALID_VIEWS = ['ringkasan', 'verifikasi', 'pesanan', 'stok', 'roblox', 'sistem'];

const VIEW_META = {
  ringkasan: {
    title: 'Ringkasan Kasir',
    subtitle: 'Pantau omzet nyata, status toko, dan stok kode langsung dari SQLite.',
  },
  verifikasi: {
    title: 'Verifikasi Pembayaran',
    subtitle: 'Periksa foto bukti transfer pembeli lalu setujui atau tolak langsung dari browser.',
  },
  pesanan: {
    title: 'Buku Pesanan',
    subtitle: 'Cari transaksi, periksa riwayat status, dan ekspor pembukuan ke CSV.',
  },
  stok: {
    title: 'Stok & Produk',
    subtitle: 'Kelola produk, ubah harga, dan unggah batch kode baru dengan deteksi duplikat.',
  },
  roblox: {
    title: 'Grup Roblox Payout',
    subtitle: 'Kelola daftar grup terdaftar dan syarat minimal hari untuk channel cek eligible.',
  },
  sistem: {
    title: 'Sistem & Backup',
    subtitle: 'Status kesehatan SQLite, koneksi Discord, channel aktif, dan cadangan database.',
  },
};

const STATUS_DISPLAY = {
  CREATED: { label: 'Dibuat', tone: 'neutral' },
  AWAITING_PAYMENT: { label: 'Menunggu Bayar', tone: 'warn' },
  PAYMENT_SUBMITTED: { label: 'Bukti Terkirim', tone: 'warn' },
  PAID: { label: 'Lunas', tone: 'ok' },
  PAID_NEEDS_STOCK: { label: 'Butuh Stok', tone: 'danger' },
  PROCESSING: { label: 'Diproses', tone: 'warn' },
  DELIVERED: { label: 'Terkirim', tone: 'ok' },
  COMPLETED: { label: 'Selesai', tone: 'ok' },
  CANCELLED: { label: 'Dibatalkan', tone: 'neutral' },
  EXPIRED: { label: 'Kedaluwarsa', tone: 'neutral' },
  REFUND_REQUESTED: { label: 'Minta Refund', tone: 'danger' },
  REFUNDED: { label: 'Direfund', tone: 'danger' },
};

const state = {
  view: 'ringkasan',
  range: '30d',
  storeIsOpen: true,
  pendingReviewCount: 0,
  stockItemsCache: [],
  proofObjectUrls: [],
  token: sessionStorage.getItem('toko_acil_dashboard_token') || '',
  lastFocusedBeforeModal: null,
  lastFocusedBeforeProductModal: null,
  lastFocusedBeforeDrawer: null,
  searchDebounceTimer: null,
};

const idrFmt = new Intl.NumberFormat('id-ID', {
  maximumFractionDigits: 0,
  minimumFractionDigits: 0,
});

const wibFmt = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function formatIdr(amount) {
  const n = Number(amount) || 0;
  return n < 0 ? `-Rp${idrFmt.format(Math.abs(n))}` : `Rp${idrFmt.format(n)}`;
}

function formatWib(iso) {
  if (!iso) return 'Belum tercatat';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Waktu tidak valid';
  return `${wibFmt.format(d)} WIB`;
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function formatUptime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const parts = [];
  if (d > 0) parts.push(`${d} hari`);
  if (h > 0) parts.push(`${h} jam`);
  parts.push(`${m} menit`);
  return parts.join(' ');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderStatusTag(status) {
  const info = STATUS_DISPLAY[status] || { label: status, tone: 'neutral' };
  return `<span class="status-tag status-${info.tone}">${escapeHtml(info.label)}</span>`;
}

function showToast(message, tone) {
  const el = document.getElementById('global-toast');
  if (!el) return;
  el.textContent = message;
  el.className = `toast ${tone === 'error' ? 'is-error' : 'is-ok'}`;
  el.hidden = false;
  window.clearTimeout(el._hideTimer);
  el._hideTimer = window.setTimeout(() => {
    el.hidden = true;
  }, 5000);
}

function setStateBanner(id, config) {
  const el = document.getElementById(id);
  if (!el) return;
  if (!config) {
    el.hidden = true;
    el.innerHTML = '';
    el.className = 'state-banner';
    return;
  }
  el.className = `state-banner${config.error ? ' is-error' : ''}`;
  el.innerHTML = '';
  const msg = document.createElement('span');
  msg.textContent = config.message;
  el.appendChild(msg);

  if (config.onRetry) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-quiet btn-sm';
    btn.textContent = 'Coba Muat Ulang';
    btn.addEventListener('click', config.onRetry);
    el.appendChild(btn);
  }
  el.hidden = false;
}

async function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.token) {
    headers.set('x-dashboard-token', state.token);
  }
  if (options.body && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  const response = await fetch(url, { ...options, headers });
  if (response.status === 401) {
    showAuthGate('Token akses diperlukan atau sudah tidak valid.');
    throw new Error('Unauthorized');
  }
  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json') ? await response.json() : null;
  if (!response.ok) {
    throw new Error((payload && payload.error) || `Permintaan gagal (HTTP ${response.status})`);
  }
  return payload;
}

/* Theme management (both light & dark verified) */
function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('toko_acil_theme', next);
  const btn = document.getElementById('theme-toggle-btn');
  const label = document.getElementById('theme-toggle-label');
  if (btn) btn.setAttribute('aria-pressed', String(next === 'dark'));
  if (label) label.textContent = next === 'dark' ? 'Mode Terang' : 'Mode Gelap';
}

/* Sidebar collapse & mobile drawer */
function setMobileDrawer(open) {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('drawer-backdrop');
  const trigger = document.getElementById('mobile-menu-btn');
  if (!sidebar || !backdrop || !trigger) return;

  if (open) {
    state.lastFocusedBeforeDrawer = document.activeElement;
    sidebar.classList.add('is-open');
    backdrop.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    const closeBtn = document.getElementById('drawer-close-btn');
    if (closeBtn) closeBtn.focus();
  } else {
    sidebar.classList.remove('is-open');
    backdrop.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    if (
      state.lastFocusedBeforeDrawer &&
      typeof state.lastFocusedBeforeDrawer.focus === 'function'
    ) {
      state.lastFocusedBeforeDrawer.focus();
      state.lastFocusedBeforeDrawer = null;
    }
  }
}

/* Auth gate */
function showAuthGate(errorMessage) {
  const gate = document.getElementById('auth-gate');
  const shell = document.getElementById('app-shell');
  const errEl = document.getElementById('auth-error');
  if (gate) gate.hidden = false;
  if (shell) shell.hidden = true;
  if (errEl) {
    if (errorMessage) {
      errEl.textContent = errorMessage;
      errEl.hidden = false;
    } else {
      errEl.hidden = true;
    }
  }
}

function hideAuthGate() {
  const gate = document.getElementById('auth-gate');
  const shell = document.getElementById('app-shell');
  if (gate) gate.hidden = true;
  if (shell) shell.hidden = false;
}

/* Navigation & view routing */
function resolveHashView() {
  const raw = window.location.hash.replace(/^#/, '').trim().toLowerCase();
  return VALID_VIEWS.includes(raw) ? raw : 'ringkasan';
}

function switchView(viewName, options = {}) {
  const target = VALID_VIEWS.includes(viewName) ? viewName : 'ringkasan';
  state.view = target;

  if (window.location.hash !== `#${target}`) {
    window.history.replaceState(null, '', `#${target}`);
  }

  for (const section of document.querySelectorAll('.view-section')) {
    section.hidden = section.getAttribute('data-view') !== target;
  }

  for (const link of document.querySelectorAll('.nav-link')) {
    const isCurrent = link.getAttribute('data-nav') === target;
    link.classList.toggle('is-active', isCurrent);
    if (isCurrent) {
      link.setAttribute('aria-current', 'page');
    } else {
      link.removeAttribute('aria-current');
    }
  }

  const meta = VIEW_META[target];
  const titleEl = document.getElementById('page-title');
  const subEl = document.getElementById('page-subtitle');
  if (titleEl) titleEl.textContent = meta.title;
  if (subEl) subEl.textContent = meta.subtitle;

  setMobileDrawer(false);
  void loadCurrentView(options);
}

async function loadCurrentView(options = {}) {
  if (state.view === 'ringkasan') {
    await loadOverview();
  } else if (state.view === 'verifikasi') {
    await loadPendingPayments();
  } else if (state.view === 'pesanan') {
    await loadOrders();
  } else if (state.view === 'stok') {
    await loadStock(options.selectProductId);
  } else if (state.view === 'roblox') {
    await loadRoblox();
  } else if (state.view === 'sistem') {
    await loadSystem();
  }
}

function revokeProofObjectUrls() {
  for (const url of state.proofObjectUrls) {
    URL.revokeObjectURL(url);
  }
  state.proofObjectUrls = [];
}

async function mountProofPreview(container, submission) {
  if (!submission) {
    container.innerHTML =
      '<p class="panel-sub">Tidak ada lampiran bukti transfer pada pesanan ini.</p>';
    return;
  }

  container.innerHTML = '<p class="panel-sub">Memuat pratinjau bukti transfer...</p>';
  try {
    const headers = new Headers();
    if (state.token) headers.set('x-dashboard-token', state.token);
    const response = await fetch(submission.proofProxyUrl, { headers });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const contentType = response.headers.get('content-type') || '';
    const blob = await response.blob();
    const blobUrl = URL.createObjectURL(blob);
    state.proofObjectUrls.push(blobUrl);

    if (contentType.startsWith('image/')) {
      container.innerHTML = '';
      const img = document.createElement('img');
      img.src = blobUrl;
      img.alt = `Bukti transfer #${submission.id}`;
      img.width = 480;
      img.height = 360;
      img.className = 'proof-img';
      container.appendChild(img);

      const link = document.createElement('a');
      link.href = blobUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'text-link';
      link.textContent = 'Buka gambar ukuran penuh';
      container.appendChild(link);
    } else {
      container.innerHTML = '';
      const info = document.createElement('p');
      info.className = 'panel-sub';
      info.textContent = `Lampiran berformat ${contentType || 'dokumen'}.`;
      container.appendChild(info);

      const link = document.createElement('a');
      link.href = blobUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'btn btn-quiet btn-sm';
      link.textContent = 'Buka File Lampiran';
      container.appendChild(link);
    }
  } catch {
    container.innerHTML = `
      <p class="panel-sub">Pratinjau gambar tidak dapat dimuat (tautan Discord CDN mungkin sudah kedaluwarsa).</p>
      <a href="${escapeHtml(submission.attachmentUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-quiet btn-sm">
        Coba Buka Tautan Asli
      </a>
    `;
  }
}

/* VIEW: VERIFIKASI PEMBAYARAN */
async function loadPendingPayments() {
  revokeProofObjectUrls();
  setStateBanner('verify-state', { message: 'Memuat antrean bukti transfer dari SQLite...' });
  const listEl = document.getElementById('verify-list');

  try {
    const data = await apiFetch('/api/payments/pending');
    setStateBanner('verify-state', null);

    const items = data.items || [];
    state.pendingReviewCount = items.length;
    const pendingBadge = document.getElementById('nav-pending-count');
    if (pendingBadge) {
      pendingBadge.textContent = String(items.length);
      pendingBadge.hidden = items.length === 0;
    }

    if (!listEl) return;

    if (items.length === 0) {
      listEl.innerHTML = `
        <article class="panel">
          <div class="empty-box">
            <h2 class="panel-title">Tidak ada bukti transfer yang menunggu verifikasi</h2>
            <p>Semua bukti pembayaran sudah ditangani. Pesanan baru yang mengirim bukti transfer di Discord akan tampil otomatis di halaman ini.</p>
            <a href="#pesanan" class="btn btn-quiet">Lihat Buku Pesanan</a>
          </div>
        </article>
      `;
      return;
    }

    listEl.innerHTML = '';

    for (const entry of items) {
      const o = entry.order;
      const sub = entry.submission;
      const card = document.createElement('article');
      card.className = 'verify-card';

      const proofCol = document.createElement('div');
      proofCol.className = 'stack-md';
      const proofFrame = document.createElement('div');
      proofFrame.className = 'proof-frame';
      proofCol.appendChild(proofFrame);

      if (sub) {
        const subMeta = document.createElement('p');
        subMeta.className = 'item-meta';
        subMeta.textContent = `Dikirim ${formatWib(sub.createdAt)}${sub.note ? ` | Catatan pembeli: ${sub.note}` : ''}`;
        proofCol.appendChild(subMeta);
      }

      const detailCol = document.createElement('div');
      detailCol.className = 'verify-details';
      detailCol.innerHTML = `
        <div class="stack-md">
          <div>
            <p class="ledger-kicker">Kode Order ${escapeHtml(o.orderCode)}</p>
            <p class="verify-amount">${formatIdr(o.totalPrice)}</p>
            <p class="panel-sub">${escapeHtml(o.productName)} &times; ${o.quantity} (${escapeHtml(o.deliveryMode)})</p>
          </div>
          <dl class="kv-list">
            <div class="kv-row"><dt>Discord Pembeli</dt><dd><code>${escapeHtml(o.customerDiscordId)}</code></dd></div>
            <div class="kv-row"><dt>Waktu Order</dt><dd>${escapeHtml(formatWib(o.createdAt))}</dd></div>
            ${sub && sub.amountClaimed ? `<div class="kv-row"><dt>Nominal Diklaim</dt><dd>${formatIdr(sub.amountClaimed)}</dd></div>` : ''}
          </dl>
        </div>
        <div class="stack-md">
          <div class="verify-actions">
            <button type="button" class="btn btn-primary" data-approve-order="${o.id}">
              Setujui &amp; Kirim
            </button>
            <button type="button" class="btn btn-danger-outline" data-toggle-reject="${o.id}" aria-expanded="false">
              Tolak Pembayaran
            </button>
          </div>
          <form class="reject-box" data-reject-form="${o.id}" hidden novalidate>
            <div class="field">
              <label for="reject-reason-${o.id}">Alasan Penolakan (dikirim ke pembeli di tiket)</label>
              <input
                id="reject-reason-${o.id}"
                name="reason"
                type="text"
                maxlength="300"
                placeholder="Contoh: Nominal transfer kurang atau foto bukti kurang jelas"
                required
              />
            </div>
            <p class="form-feedback is-error" data-reject-error="${o.id}" role="alert" hidden></p>
            <div class="verify-actions">
              <button type="submit" class="btn btn-danger-outline">Kirim Penolakan</button>
              <button type="button" class="btn btn-quiet" data-cancel-reject="${o.id}">Batal</button>
            </div>
          </form>
        </div>
      `;

      card.appendChild(proofCol);
      card.appendChild(detailCol);
      listEl.appendChild(card);

      void mountProofPreview(proofFrame, sub);

      const approveBtn = detailCol.querySelector(`[data-approve-order="${o.id}"]`);
      const toggleRejectBtn = detailCol.querySelector(`[data-toggle-reject="${o.id}"]`);
      const rejectForm = detailCol.querySelector(`[data-reject-form="${o.id}"]`);
      const cancelRejectBtn = detailCol.querySelector(`[data-cancel-reject="${o.id}"]`);
      const rejectError = detailCol.querySelector(`[data-reject-error="${o.id}"]`);

      approveBtn?.addEventListener('click', async () => {
        approveBtn.disabled = true;
        if (toggleRejectBtn) toggleRejectBtn.disabled = true;
        approveBtn.textContent = 'Memproses...';
        try {
          const res = await apiFetch(`/api/payments/${o.id}/approve`, { method: 'POST' });
          const suffix =
            res.deliveryKind === 'AUTO_DELIVERED'
              ? 'Kode digital otomatis dialokasikan dan dikirim.'
              : res.deliveryKind === 'AUTO_NEEDS_STOCK'
                ? 'Stok AUTO kosong, status diubah ke Butuh Stok.'
                : 'Status diubah ke Diproses untuk pengiriman manual.';
          showToast(`Pembayaran ${res.orderCode} disetujui. ${suffix}`, 'ok');
          await loadPendingPayments();
        } catch (error) {
          approveBtn.disabled = false;
          if (toggleRejectBtn) toggleRejectBtn.disabled = false;
          approveBtn.textContent = 'Setujui & Kirim';
          showToast(error.message, 'error');
        }
      });

      toggleRejectBtn?.addEventListener('click', () => {
        const opening = rejectForm.hidden;
        rejectForm.hidden = !opening;
        toggleRejectBtn.setAttribute('aria-expanded', String(opening));
        if (opening) {
          document.getElementById(`reject-reason-${o.id}`)?.focus();
        }
      });

      cancelRejectBtn?.addEventListener('click', () => {
        rejectForm.hidden = true;
        toggleRejectBtn?.setAttribute('aria-expanded', 'false');
        if (rejectError) rejectError.hidden = true;
      });

      rejectForm?.addEventListener('submit', async (event) => {
        event.preventDefault();
        const reasonInput = document.getElementById(`reject-reason-${o.id}`);
        const reason = reasonInput?.value.trim() || '';
        if (!reason) {
          if (rejectError) {
            rejectError.textContent =
              'Isi alasan penolakan terlebih dahulu agar pembeli tahu yang perlu diperbaiki.';
            rejectError.hidden = false;
          }
          return;
        }
        const submitBtn = rejectForm.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.disabled = true;
        if (rejectError) rejectError.hidden = true;
        try {
          const res = await apiFetch(`/api/payments/${o.id}/reject`, {
            method: 'POST',
            body: JSON.stringify({ reason }),
          });
          showToast(
            `Pembayaran ${res.orderCode} ditolak dan pembeli sudah diberi tahu di tiket.`,
            'ok',
          );
          await loadPendingPayments();
        } catch (error) {
          if (submitBtn) submitBtn.disabled = false;
          if (rejectError) {
            rejectError.textContent = error.message;
            rejectError.hidden = false;
          }
        }
      });
    }
  } catch (error) {
    if (error.message === 'Unauthorized') return;
    setStateBanner('verify-state', {
      error: true,
      message: `Gagal memuat antrean verifikasi pembayaran: ${error.message}`,
      onRetry: () => void loadPendingPayments(),
    });
  }
}

/* VIEW 1: RINGKASAN */
async function loadOverview() {
  setStateBanner('overview-state', { message: 'Memuat ringkasan kasir dari SQLite...' });
  try {
    const data = await apiFetch(`/api/overview?range=${encodeURIComponent(state.range)}`);
    setStateBanner('overview-state', null);

    state.storeIsOpen = Boolean(data.store.isOpen);

    document.getElementById('metric-revenue').textContent = formatIdr(
      data.summary.grossPaidRevenueIdr,
    );
    const rangeLabels = {
      today: 'hari ini (WIB)',
      '7d': '7 hari terakhir',
      '30d': '30 hari terakhir',
      all: 'sepanjang waktu',
    };
    const rangeText = rangeLabels[data.range] || 'periode terpilih';
    document.getElementById('metric-revenue-note').textContent =
      `${data.summary.paidOrdersCount} order lunas dari total ${data.summary.totalOrders} order (${rangeText}).`;

    const statusPill = document.getElementById('store-status-pill');
    const toggleBtn = document.getElementById('toggle-store-btn');
    statusPill.textContent = state.storeIsOpen ? 'BUKA (OPEN)' : 'TUTUP (CLOSED)';
    statusPill.className = `status-tag ${state.storeIsOpen ? 'status-ok' : 'status-danger'}`;
    toggleBtn.textContent = state.storeIsOpen ? 'Tutup Toko' : 'Buka Toko';
    document.getElementById('store-hours-text').textContent =
      `Jam operasional: ${data.store.operationalHours}`;

    const actionable = Number(data.summary.actionableCount) || 0;
    const pendingReview = Number(data.summary.pendingReviewCount) || 0;
    state.pendingReviewCount = pendingReview;
    document.getElementById('metric-actionable').textContent = `${actionable} order`;
    document.getElementById('metric-actionable-breakdown').textContent =
      `${pendingReview} bukti transfer, ${data.summary.needsStockCount} butuh stok, ${data.summary.processingCount} diproses.`;

    const pendingBadge = document.getElementById('nav-pending-count');
    if (pendingBadge) {
      pendingBadge.textContent = String(pendingReview);
      pendingBadge.hidden = pendingReview === 0;
    }

    const navBadge = document.getElementById('nav-action-count');
    if (navBadge) {
      navBadge.textContent = String(actionable);
      navBadge.hidden = actionable === 0;
    }

    renderDailyChart(data.dailySeries || []);
    renderOverviewStockList(data.stockItems || []);
    renderRecentOrdersTable(data.recentOrders || []);
  } catch (error) {
    if (error.message === 'Unauthorized') return;
    setStateBanner('overview-state', {
      error: true,
      message: `Gagal memuat ringkasan kasir: ${error.message}`,
      onRetry: () => void loadOverview(),
    });
  }
}

function renderDailyChart(series) {
  const container = document.getElementById('daily-chart-container');
  const readout = document.getElementById('chart-hover-readout');
  if (!container) return;

  const maxRev = series.reduce((acc, item) => Math.max(acc, Number(item.revenueIdr) || 0), 0);
  if (series.length === 0) {
    container.innerHTML = '<div class="empty-box"><p>Belum ada data harian tersedia.</p></div>';
    return;
  }

  const width = 680;
  const height = 220;
  const padTop = 18;
  const padBottom = 34;
  const padLeft = 10;
  const padRight = 10;
  const plotHeight = height - padTop - padBottom;
  const plotWidth = width - padLeft - padRight;
  const step = plotWidth / series.length;
  const barWidth = Math.max(14, Math.floor(step * 0.58));

  const gridLines = [0, 0.5, 1]
    .map((ratio) => {
      const y = Math.round(padTop + plotHeight * ratio) + 0.5;
      return `<line x1="${padLeft}" y1="${y}" x2="${width - padRight}" y2="${y}" class="chart-grid-line" />`;
    })
    .join('');

  const bars = series
    .map((point, idx) => {
      const rev = Number(point.revenueIdr) || 0;
      const barH = maxRev > 0 && rev > 0 ? Math.max(6, Math.round((rev / maxRev) * plotHeight)) : 3;
      const x = Math.round(padLeft + idx * step + (step - barWidth) / 2);
      const y = Math.round(padTop + plotHeight - barH);
      const labelX = Math.round(padLeft + idx * step + step / 2);
      const showTick = idx % 2 === 0 || idx === series.length - 1;
      const cls = rev > 0 ? 'chart-bar-rect' : 'chart-bar-zero';
      const aria = `${point.label}: ${formatIdr(rev)} (${point.paidCount} order lunas)`;

      return `
        <g class="chart-bar-btn" tabindex="0" role="img" aria-label="${escapeHtml(aria)}" data-label="${escapeHtml(point.label)}" data-rev="${rev}" data-count="${point.paidCount}">
          <rect x="${x}" y="${y}" width="${barWidth}" height="${barH}" rx="2" class="${cls}" />
          ${showTick ? `<text x="${labelX}" y="${height - 10}" text-anchor="middle" class="chart-axis-text">${escapeHtml(point.label)}</text>` : ''}
        </g>
      `;
    })
    .join('');

  container.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" class="bar-chart-svg" role="group" aria-label="Grafik batang omzet lunas 14 hari terakhir">
      ${gridLines}
      ${bars}
    </svg>
    ${maxRev === 0 ? '<p class="field-hint">Belum ada transaksi lunas dalam 14 hari terakhir. Batang akan muncul otomatis saat order disetujui.</p>' : ''}
  `;

  for (const group of container.querySelectorAll('.chart-bar-btn')) {
    const update = () => {
      if (!readout) return;
      const label = group.getAttribute('data-label');
      const rev = Number(group.getAttribute('data-rev')) || 0;
      const count = Number(group.getAttribute('data-count')) || 0;
      readout.textContent = `${label}: ${formatIdr(rev)} dari ${count} order lunas.`;
    };
    group.addEventListener('mouseenter', update);
    group.addEventListener('focus', update);
    group.addEventListener('click', update);
  }
}

function renderOverviewStockList(items) {
  const container = document.getElementById('overview-stock-list');
  if (!container) return;

  const autoItems = items
    .filter((item) => item.deliveryMode === 'AUTO' && item.active)
    .sort((a, b) => (a.effectiveAvailable ?? 0) - (b.effectiveAvailable ?? 0));

  if (autoItems.length === 0) {
    container.innerHTML = `
      <div class="empty-box">
        <p>Belum ada produk tipe kode otomatis (AUTO) yang aktif.</p>
        <p>Tambahkan produk kode lewat perintah <code>/produk tambah</code> di Discord.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = autoItems
    .slice(0, 6)
    .map((item) => {
      const avail = item.effectiveAvailable ?? 0;
      const tagClass = avail === 0 ? 'status-danger' : avail <= 5 ? 'status-warn' : 'status-ok';
      const tagText = avail === 0 ? 'Habis' : `${avail} tersedia`;
      return `
        <div class="ledger-list-item">
          <div class="item-main">
            <span class="item-title">${escapeHtml(item.name)}</span>
            <span class="item-meta">${formatIdr(item.price)} | Terjual ${item.delivered}</span>
          </div>
          <div class="item-actions">
            <span class="status-tag ${tagClass}">${tagText}</span>
            <button type="button" class="btn btn-quiet btn-sm" data-fill-stock="${item.id}">
              Isi Stok
            </button>
          </div>
        </div>
      `;
    })
    .join('');

  for (const btn of container.querySelectorAll('[data-fill-stock]')) {
    btn.addEventListener('click', () => {
      const productId = Number(btn.getAttribute('data-fill-stock'));
      switchView('stok', { selectProductId: productId });
    });
  }
}

function renderRecentOrdersTable(orders) {
  const tbody = document.getElementById('recent-orders-body');
  if (!tbody) return;

  if (orders.length === 0) {
    tbody.innerHTML =
      '<tr><td colspan="6" class="empty-cell">Belum ada pesanan tercatat. Pesanan baru dari panel Discord akan muncul di sini.</td></tr>';
    return;
  }

  tbody.innerHTML = orders
    .map(
      (order) => `
      <tr>
        <td class="code-cell">${escapeHtml(order.orderCode)}</td>
        <td>${escapeHtml(order.productName)} &times; ${order.quantity}</td>
        <td class="num-col">${formatIdr(order.totalPrice)}</td>
        <td>${renderStatusTag(order.status)}</td>
        <td>${escapeHtml(formatWib(order.createdAt))}</td>
        <td class="num-col">
          <button type="button" class="btn btn-quiet btn-sm" data-open-order="${order.id}">
            Detail
          </button>
        </td>
      </tr>
    `,
    )
    .join('');

  bindOrderDetailButtons(tbody);
}

/* VIEW 2: PESANAN */
async function loadOrders() {
  const status = document.getElementById('order-status-select')?.value || 'ALL';
  const q = document.getElementById('order-search-input')?.value.trim() || '';
  setStateBanner('orders-state', { message: 'Memuat daftar pesanan dari SQLite...' });

  try {
    const qs = new URLSearchParams();
    if (status && status !== 'ALL') qs.set('status', status);
    if (q) qs.set('q', q);
    const data = await apiFetch(`/api/orders?${qs.toString()}`);
    setStateBanner('orders-state', null);

    const orders = data.orders || [];
    const countEl = document.getElementById('orders-count-note');
    if (countEl) {
      countEl.textContent = `Menampilkan ${orders.length} pesanan sesuai filter saat ini.`;
    }

    const tbody = document.getElementById('orders-table-body');
    if (!tbody) return;

    if (orders.length === 0) {
      tbody.innerHTML =
        '<tr><td colspan="7" class="empty-cell">Tidak ada pesanan yang cocok dengan pencarian atau filter status ini. Coba pilih "Semua Status" atau kosongkan kata kunci.</td></tr>';
      return;
    }

    tbody.innerHTML = orders
      .map(
        (order) => `
        <tr>
          <td class="code-cell">${escapeHtml(order.orderCode)}</td>
          <td>${escapeHtml(order.productName)} &times; ${order.quantity}</td>
          <td class="code-cell">${escapeHtml(order.customerDiscordId)}</td>
          <td class="num-col">${formatIdr(order.totalPrice)}</td>
          <td>${renderStatusTag(order.status)}</td>
          <td>${escapeHtml(formatWib(order.createdAt))}</td>
          <td class="num-col">
            <button type="button" class="btn btn-quiet btn-sm" data-open-order="${order.id}">
              Detail
            </button>
          </td>
        </tr>
      `,
      )
      .join('');

    bindOrderDetailButtons(tbody);
  } catch (error) {
    if (error.message === 'Unauthorized') return;
    setStateBanner('orders-state', {
      error: true,
      message: `Gagal memuat daftar pesanan: ${error.message}`,
      onRetry: () => void loadOrders(),
    });
  }
}

function bindOrderDetailButtons(root) {
  for (const btn of root.querySelectorAll('[data-open-order]')) {
    btn.addEventListener('click', () => {
      const orderId = Number(btn.getAttribute('data-open-order'));
      void openOrderModal(orderId, btn);
    });
  }
}

async function openOrderModal(orderId, triggerEl) {
  const backdrop = document.getElementById('order-modal-backdrop');
  const titleEl = document.getElementById('order-modal-title');
  const subEl = document.getElementById('order-modal-sub');
  const bodyEl = document.getElementById('order-modal-body');
  if (!backdrop || !titleEl || !subEl || !bodyEl) return;

  state.lastFocusedBeforeModal = triggerEl || document.activeElement;
  titleEl.textContent = `Detail Pesanan #${orderId}`;
  subEl.textContent = 'Memuat riwayat status dan bukti pembayaran...';
  bodyEl.innerHTML = '<p class="panel-sub">Sedang mengambil data dari SQLite...</p>';
  backdrop.hidden = false;
  document.getElementById('order-modal-close')?.focus();

  try {
    const data = await apiFetch(`/api/orders/${orderId}`);
    const o = data.order;
    titleEl.textContent = `Pesanan ${o.orderCode}`;
    subEl.textContent = `Dibuat ${formatWib(o.createdAt)}`;

    const historyItems =
      (data.history || []).length > 0
        ? data.history
            .map(
              (h) => `
              <div class="ledger-list-item">
                <div class="item-main">
                  <span class="item-title">${escapeHtml(h.fromStatus || 'BARU')} ke ${escapeHtml(h.toStatus)}</span>
                  <span class="item-meta">${escapeHtml(h.reason || 'Tanpa catatan')}</span>
                </div>
                <span class="item-meta">${escapeHtml(formatWib(h.createdAt))}</span>
              </div>
            `,
            )
            .join('')
        : '<p class="panel-sub">Belum ada riwayat perubahan status.</p>';

    const submissionItems =
      (data.submissions || []).length > 0
        ? data.submissions
            .map(
              (s) => `
              <div class="ledger-list-item">
                <div class="item-main">
                  <span class="item-title">Bukti #${s.id} (${escapeHtml(s.status)})</span>
                  <span class="item-meta">${escapeHtml(s.note || 'Tanpa catatan pembeli')}${s.rejectionReason ? ` | Alasan tolak: ${escapeHtml(s.rejectionReason)}` : ''}</span>
                </div>
                <span class="item-meta">${escapeHtml(formatWib(s.createdAt))}</span>
              </div>
            `,
            )
            .join('')
        : '<p class="panel-sub">Belum ada bukti transfer yang dikirim untuk pesanan ini.</p>';

    bodyEl.innerHTML = `
      <dl class="kv-list">
        <div class="kv-row"><dt>Produk</dt><dd>${escapeHtml(o.productSnapshot)} &times; ${o.quantity}</dd></div>
        <div class="kv-row"><dt>Total Harga</dt><dd>${formatIdr(o.totalPrice)}</dd></div>
        <div class="kv-row"><dt>Status Saat Ini</dt><dd>${renderStatusTag(o.status)}</dd></div>
        <div class="kv-row"><dt>Mode Pengiriman</dt><dd>${escapeHtml(o.deliveryMode)}</dd></div>
        <div class="kv-row"><dt>Discord Pembeli</dt><dd><code>${escapeHtml(o.customerDiscordId)}</code></dd></div>
        <div class="kv-row"><dt>Status Tiket</dt><dd>${escapeHtml(o.ticketStatus)}</dd></div>
      </dl>
      <div>
        <h3 class="modal-section-title">Bukti Pembayaran</h3>
        <div class="ledger-list">${submissionItems}</div>
      </div>
      <div>
        <h3 class="modal-section-title">Riwayat Status</h3>
        <div class="ledger-list">${historyItems}</div>
      </div>
    `;
  } catch (error) {
    if (error.message === 'Unauthorized') {
      closeOrderModal();
      return;
    }
    bodyEl.innerHTML = `<p class="form-feedback is-error">Gagal memuat detail pesanan: ${escapeHtml(error.message)}</p>`;
  }
}

function closeOrderModal() {
  const backdrop = document.getElementById('order-modal-backdrop');
  if (!backdrop || backdrop.hidden) return;
  backdrop.hidden = true;
  if (state.lastFocusedBeforeModal && typeof state.lastFocusedBeforeModal.focus === 'function') {
    state.lastFocusedBeforeModal.focus();
    state.lastFocusedBeforeModal = null;
  }
}

/* VIEW 3: STOK & PRODUK */
async function loadStock(preselectProductId) {
  setStateBanner('stock-state', { message: 'Memuat katalog produk dan sisa stok...' });
  try {
    const data = await apiFetch('/api/stock');
    setStateBanner('stock-state', null);

    const items = data.items || [];
    const categories = data.categories || [];
    state.stockItemsCache = items;

    const datalist = document.getElementById('product-categories-datalist');
    if (datalist) {
      datalist.innerHTML = categories
        .map((c) => `<option value="${escapeHtml(c.name)}"></option>`)
        .join('');
    }

    const tbody = document.getElementById('stock-table-body');
    const select = document.getElementById('stock-product-select');

    if (tbody) {
      if (items.length === 0) {
        tbody.innerHTML =
          '<tr><td colspan="6" class="empty-cell">Belum ada produk terdaftar. Klik tombol "Tambah Produk" di atas untuk membuat produk pertama.</td></tr>';
      } else {
        tbody.innerHTML = items
          .map((item) => {
            const availCell =
              item.deliveryMode === 'AUTO'
                ? `<span class="status-tag ${
                    (item.effectiveAvailable ?? 0) === 0
                      ? 'status-danger'
                      : (item.effectiveAvailable ?? 0) <= 5
                        ? 'status-warn'
                        : 'status-ok'
                  }">${item.effectiveAvailable ?? 0}</span>`
                : '<span class="status-tag status-neutral">Manual</span>';
            const pickBtn =
              item.deliveryMode === 'AUTO'
                ? `<button type="button" class="btn btn-quiet btn-sm" data-pick-product="${item.id}">Isi Stok</button>`
                : '';
            const editBtn = `<button type="button" class="btn btn-quiet btn-sm" data-edit-product="${item.id}">Edit</button>`;
            return `
              <tr>
                <td>
                  <strong>${escapeHtml(item.name)}</strong>${item.active ? '' : ' <span class="status-tag status-neutral">Nonaktif</span>'}
                  <div class="item-meta">${escapeHtml(item.categoryName || 'Umum')}</div>
                </td>
                <td>${escapeHtml(item.deliveryMode)}</td>
                <td class="num-col">${formatIdr(item.price)}</td>
                <td class="num-col">${availCell}</td>
                <td class="num-col">${item.delivered}</td>
                <td class="num-col"><div class="row-actions">${editBtn}${pickBtn}</div></td>
              </tr>
            `;
          })
          .join('');

        for (const btn of tbody.querySelectorAll('[data-pick-product]')) {
          btn.addEventListener('click', () => {
            const id = btn.getAttribute('data-pick-product');
            if (select && id) {
              select.value = id;
              document.getElementById('stock-codes-textarea')?.focus();
            }
          });
        }

        for (const btn of tbody.querySelectorAll('[data-edit-product]')) {
          btn.addEventListener('click', () => {
            const id = Number(btn.getAttribute('data-edit-product'));
            const found = state.stockItemsCache.find((item) => item.id === id);
            if (found) {
              openProductModal(found, btn);
            }
          });
        }
      }
    }

    if (select) {
      const autoProducts = items.filter((item) => item.deliveryMode === 'AUTO');
      if (autoProducts.length === 0) {
        select.innerHTML = '<option value="">Belum ada produk tipe AUTO</option>';
        select.disabled = true;
        document.getElementById('stock-submit-btn').disabled = true;
      } else {
        const previousVal = preselectProductId ? String(preselectProductId) : select.value;
        select.disabled = false;
        document.getElementById('stock-submit-btn').disabled = false;
        select.innerHTML = autoProducts
          .map(
            (p) =>
              `<option value="${p.id}">${escapeHtml(p.name)} (Tersedia: ${p.effectiveAvailable ?? 0})</option>`,
          )
          .join('');
        if (previousVal && autoProducts.some((p) => String(p.id) === previousVal)) {
          select.value = previousVal;
        }
      }
    }
  } catch (error) {
    if (error.message === 'Unauthorized') return;
    setStateBanner('stock-state', {
      error: true,
      message: `Gagal memuat data stok: ${error.message}`,
      onRetry: () => void loadStock(preselectProductId),
    });
  }
}

function openProductModal(product, triggerEl) {
  const backdrop = document.getElementById('product-modal-backdrop');
  const titleEl = document.getElementById('product-modal-title');
  const editIdEl = document.getElementById('product-edit-id');
  const nameEl = document.getElementById('product-name-input');
  const priceEl = document.getElementById('product-price-input');
  const modeEl = document.getElementById('product-mode-select');
  const catField = document.getElementById('product-category-field');
  const catEl = document.getElementById('product-category-input');
  const descEl = document.getElementById('product-desc-input');
  const activeField = document.getElementById('product-active-field');
  const activeBox = document.getElementById('product-active-checkbox');
  const feedback = document.getElementById('product-form-feedback');
  if (!backdrop || !titleEl || !editIdEl || !nameEl || !priceEl || !modeEl) return;

  state.lastFocusedBeforeProductModal = triggerEl || document.activeElement;
  if (feedback) feedback.hidden = true;

  if (product) {
    titleEl.textContent = `Edit Produk: ${product.name}`;
    editIdEl.value = String(product.id);
    nameEl.value = product.name || '';
    priceEl.value = String(product.price ?? 0);
    modeEl.value = product.deliveryMode || 'AUTO';
    if (catField) catField.hidden = true;
    if (descEl) descEl.value = product.description || '';
    if (activeField) activeField.hidden = false;
    if (activeBox) activeBox.checked = Boolean(product.active);
  } else {
    titleEl.textContent = 'Tambah Produk Baru';
    editIdEl.value = '';
    nameEl.value = '';
    priceEl.value = '';
    modeEl.value = 'AUTO';
    if (catField) catField.hidden = false;
    if (catEl) catEl.value = '';
    if (descEl) descEl.value = '';
    if (activeField) activeField.hidden = true;
    if (activeBox) activeBox.checked = true;
  }

  backdrop.hidden = false;
  nameEl.focus();
}

function closeProductModal() {
  const backdrop = document.getElementById('product-modal-backdrop');
  if (!backdrop || backdrop.hidden) return;
  backdrop.hidden = true;
  if (
    state.lastFocusedBeforeProductModal &&
    typeof state.lastFocusedBeforeProductModal.focus === 'function'
  ) {
    state.lastFocusedBeforeProductModal.focus();
    state.lastFocusedBeforeProductModal = null;
  }
}

/* VIEW 4: GRUP ROBLOX */
async function loadRoblox() {
  setStateBanner('roblox-state', { message: 'Memuat daftar grup Roblox...' });
  try {
    const data = await apiFetch('/api/roblox');
    setStateBanner('roblox-state', null);

    const metaEl = document.getElementById('roblox-meta-note');
    if (metaEl) {
      const keyLabel = data.hasOpenCloudApiKey
        ? 'Open Cloud API Key aktif (tanggal join 14 hari terbaca).'
        : 'Open Cloud API Key belum diatur (mode cek dasar).';
      metaEl.textContent = `${keyLabel} Syarat minimal saat ini: ${data.minimumDays} hari.`;
    }

    const daysInput = document.getElementById('roblox-min-days-input');
    if (daysInput) daysInput.value = String(data.minimumDays ?? 14);

    const listEl = document.getElementById('roblox-groups-list');
    if (!listEl) return;

    const groups = data.groups || [];
    if (groups.length === 0) {
      listEl.innerHTML = `
        <div class="empty-box">
          <p>Belum ada grup Roblox yang didaftarkan.</p>
          <p>Gunakan formulir di samping untuk mendaftarkan Group ID atau link grup Roblox tokomu.</p>
        </div>
      `;
      return;
    }

    listEl.innerHTML = groups
      .map(
        (g) => `
        <div class="ledger-list-item">
          <div class="item-main">
            <span class="item-title">${escapeHtml(g.nameSnapshot)}</span>
            <span class="item-meta">Group ID: <code>${escapeHtml(g.robloxGroupId)}</code></span>
          </div>
          <div class="item-actions">
            <a
              href="https://www.roblox.com/communities/${encodeURIComponent(g.robloxGroupId)}"
              target="_blank"
              rel="noopener noreferrer"
              class="btn btn-quiet btn-sm"
            >
              Buka Grup
            </a>
            <button
              type="button"
              class="btn btn-danger-outline btn-sm"
              data-remove-group="${escapeHtml(g.robloxGroupId)}"
            >
              Hapus
            </button>
          </div>
        </div>
      `,
      )
      .join('');

    for (const btn of listEl.querySelectorAll('[data-remove-group]')) {
      btn.addEventListener('click', async () => {
        const groupId = btn.getAttribute('data-remove-group');
        if (!groupId) return;
        btn.disabled = true;
        try {
          await apiFetch(`/api/roblox/groups/${encodeURIComponent(groupId)}`, {
            method: 'DELETE',
          });
          showToast(`Grup Roblox ${groupId} berhasil dihapus.`, 'ok');
          await loadRoblox();
        } catch (error) {
          btn.disabled = false;
          showToast(error.message, 'error');
        }
      });
    }
  } catch (error) {
    if (error.message === 'Unauthorized') return;
    setStateBanner('roblox-state', {
      error: true,
      message: `Gagal memuat grup Roblox: ${error.message}`,
      onRetry: () => void loadRoblox(),
    });
  }
}

/* VIEW 5: SISTEM & BACKUP */
async function loadSystem() {
  setStateBanner('system-state', { message: 'Memuat status sistem dan daftar backup...' });
  try {
    const data = await apiFetch('/api/system');
    setStateBanner('system-state', null);

    const healthEl = document.getElementById('system-health-list');
    if (healthEl) {
      const rows = [
        [
          'Integritas SQLite',
          data.databaseOk
            ? '<span class="status-tag status-ok">Sehat (OK)</span>'
            : '<span class="status-tag status-danger">Perlu Cek</span>',
        ],
        [
          'Koneksi Bot Discord',
          data.discordConnected
            ? `<span class="status-tag status-ok">Terhubung (${data.wsPingMs ?? '-'} ms)</span>`
            : '<span class="status-tag status-warn">Belum Terhubung</span>',
        ],
        ['Waktu Aktif (Uptime)', escapeHtml(formatUptime(data.uptimeSeconds))],
        [
          'Channel Panel Order',
          data.channels.orderPanel
            ? `<code>${escapeHtml(data.channels.orderPanel)}</code>`
            : 'Belum diatur',
        ],
        [
          'Channel Cek Payout Roblox',
          data.channels.payoutCheck
            ? `<code>${escapeHtml(data.channels.payoutCheck)}</code>`
            : 'Belum diatur',
        ],
        [
          'Channel Welcome Member',
          data.channels.welcome
            ? `<code>${escapeHtml(data.channels.welcome)}</code>`
            : 'Belum diatur',
        ],
      ];
      healthEl.innerHTML = rows
        .map(([k, v]) => `<div class="kv-row"><dt>${k}</dt><dd>${v}</dd></div>`)
        .join('');
    }

    const backupsEl = document.getElementById('backup-files-list');
    if (backupsEl) {
      const backups = data.backups || [];
      if (backups.length === 0) {
        backupsEl.innerHTML =
          '<div class="empty-box"><p>Belum ada file cadangan di folder backups/. Klik "Buat Backup Sekarang" untuk membuat salinan pertama.</p></div>';
      } else {
        backupsEl.innerHTML = backups
          .map(
            (b) => `
            <div class="ledger-list-item">
              <div class="item-main">
                <span class="item-title"><code>${escapeHtml(b.name)}</code></span>
                <span class="item-meta">${escapeHtml(formatWib(b.modifiedAt))}</span>
              </div>
              <span class="item-meta">${escapeHtml(formatBytes(b.sizeBytes))}</span>
            </div>
          `,
          )
          .join('');
      }
    }
  } catch (error) {
    if (error.message === 'Unauthorized') return;
    setStateBanner('system-state', {
      error: true,
      message: `Gagal memuat status sistem: ${error.message}`,
      onRetry: () => void loadSystem(),
    });
  }
}

/* Wire up all event listeners */
function initInteractions() {
  const savedTheme = localStorage.getItem('toko_acil_theme') || 'light';
  applyTheme(savedTheme);

  document.getElementById('theme-toggle-btn')?.addEventListener('click', () => {
    const current = document.documentElement.getAttribute('data-theme');
    applyTheme(current === 'dark' ? 'light' : 'dark');
  });

  const collapseBtn = document.getElementById('sidebar-collapse-btn');
  const shell = document.getElementById('app-shell');
  collapseBtn?.addEventListener('click', () => {
    const collapsed = shell.classList.toggle('is-collapsed');
    collapseBtn.setAttribute('aria-expanded', String(!collapsed));
    collapseBtn.setAttribute(
      'aria-label',
      collapsed ? 'Perluas bilah navigasi' : 'Ringkas bilah navigasi',
    );
  });

  document.getElementById('mobile-menu-btn')?.addEventListener('click', () => {
    setMobileDrawer(true);
  });
  document.getElementById('drawer-close-btn')?.addEventListener('click', () => {
    setMobileDrawer(false);
  });
  document.getElementById('drawer-backdrop')?.addEventListener('click', () => {
    setMobileDrawer(false);
  });

  for (const link of document.querySelectorAll('.nav-link')) {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      const target = link.getAttribute('data-nav');
      if (target) switchView(target);
    });
  }

  window.addEventListener('hashchange', () => {
    switchView(resolveHashView());
  });

  document.getElementById('refresh-all-btn')?.addEventListener('click', () => {
    void loadCurrentView();
  });

  // Range switcher
  for (const btn of document.querySelectorAll('.seg-btn')) {
    btn.addEventListener('click', () => {
      const nextRange = btn.getAttribute('data-range') || '30d';
      state.range = nextRange;
      for (const other of document.querySelectorAll('.seg-btn')) {
        other.classList.toggle('is-active', other === btn);
      }
      void loadOverview();
    });
  }

  // Store open/closed toggle
  document.getElementById('toggle-store-btn')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      const nextOpen = !state.storeIsOpen;
      await apiFetch('/api/store/status', {
        method: 'POST',
        body: JSON.stringify({ isOpen: nextOpen }),
      });
      showToast(
        nextOpen
          ? 'Status toko diubah ke BUKA (OPEN) dan panel Discord sedang disegarkan.'
          : 'Status toko diubah ke TUTUP (CLOSED) dan panel Discord sedang disegarkan.',
        'ok',
      );
      await loadOverview();
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // Jump to actionable queue (prioritize pending payment verification if any)
  document.getElementById('jump-actionable-btn')?.addEventListener('click', () => {
    if (state.pendingReviewCount > 0) {
      switchView('verifikasi');
      return;
    }
    const statusSelect = document.getElementById('order-status-select');
    if (statusSelect) statusSelect.value = 'ACTIONABLE';
    switchView('pesanan');
  });

  // Product Create / Edit modal
  document.getElementById('open-create-product-btn')?.addEventListener('click', (event) => {
    openProductModal(null, event.currentTarget);
  });
  document.getElementById('product-modal-close')?.addEventListener('click', closeProductModal);
  document.getElementById('product-cancel-btn')?.addEventListener('click', closeProductModal);
  document.getElementById('product-modal-backdrop')?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closeProductModal();
  });

  document.getElementById('product-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const editId = document.getElementById('product-edit-id')?.value.trim() || '';
    const name = document.getElementById('product-name-input')?.value.trim() || '';
    const priceRaw = document.getElementById('product-price-input')?.value.trim() || '';
    const deliveryMode = document.getElementById('product-mode-select')?.value || 'AUTO';
    const categoryName = document.getElementById('product-category-input')?.value.trim() || 'Umum';
    const description = document.getElementById('product-desc-input')?.value.trim() || '';
    const active = Boolean(document.getElementById('product-active-checkbox')?.checked);
    const feedback = document.getElementById('product-form-feedback');
    const saveBtn = document.getElementById('product-save-btn');

    const price = Number(priceRaw);
    if (!name || priceRaw === '' || !Number.isInteger(price) || price < 0) {
      feedback.textContent = 'Nama produk dan harga bulat Rupiah (minimal 0) wajib diisi.';
      feedback.className = 'form-feedback is-error';
      feedback.hidden = false;
      return;
    }

    saveBtn.disabled = true;
    feedback.hidden = true;
    try {
      if (editId) {
        await apiFetch(`/api/products/${encodeURIComponent(editId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ name, price, deliveryMode, description, active }),
        });
        closeProductModal();
        showToast(`Produk "${name}" berhasil diperbarui (${formatIdr(price)}).`, 'ok');
        await loadStock(Number(editId));
      } else {
        const res = await apiFetch('/api/products', {
          method: 'POST',
          body: JSON.stringify({ name, price, deliveryMode, categoryName, description }),
        });
        closeProductModal();
        showToast(`Produk baru "${res.product.name}" berhasil ditambahkan.`, 'ok');
        await loadStock(res.product.id);
      }
    } catch (error) {
      feedback.textContent = error.message;
      feedback.className = 'form-feedback is-error';
      feedback.hidden = false;
    } finally {
      saveBtn.disabled = false;
    }
  });

  // Orders search & filter
  document.getElementById('order-status-select')?.addEventListener('change', () => {
    void loadOrders();
  });
  document.getElementById('order-search-input')?.addEventListener('input', () => {
    window.clearTimeout(state.searchDebounceTimer);
    state.searchDebounceTimer = window.setTimeout(() => {
      void loadOrders();
    }, 250);
  });

  // Export CSV
  document.getElementById('export-csv-btn')?.addEventListener('click', async () => {
    const status = document.getElementById('order-status-select')?.value || 'ALL';
    const q = document.getElementById('order-search-input')?.value.trim() || '';
    const qs = new URLSearchParams();
    if (status && status !== 'ALL') qs.set('status', status);
    if (q) qs.set('q', q);

    try {
      const headers = new Headers();
      if (state.token) headers.set('x-dashboard-token', state.token);
      const res = await fetch(`/api/orders/export.csv?${qs.toString()}`, { headers });
      if (!res.ok) throw new Error(`Gagal ekspor CSV (HTTP ${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `toko-acil-orders.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('File CSV pesanan berhasil diunduh.', 'ok');
    } catch (error) {
      showToast(error.message, 'error');
    }
  });

  // Stock line counter + .txt file loader
  const textarea = document.getElementById('stock-codes-textarea');
  const lineCounter = document.getElementById('stock-line-counter');
  const updateLineCount = () => {
    if (!textarea || !lineCounter) return;
    const count = textarea.value
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean).length;
    lineCounter.textContent = `${count} baris kode siap diunggah.`;
  };
  textarea?.addEventListener('input', updateLineCount);

  document.getElementById('stock-file-input')?.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file || !textarea) return;
    const text = await file.text();
    textarea.value = textarea.value.trim()
      ? `${textarea.value.trim()}\n${text.trim()}`
      : text.trim();
    updateLineCount();
  });

  // Stock upload form
  document.getElementById('stock-upload-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const feedback = document.getElementById('stock-form-feedback');
    const submitBtn = document.getElementById('stock-submit-btn');
    const productId = Number(document.getElementById('stock-product-select')?.value);
    const rawCodes = textarea?.value || '';

    if (!productId || !rawCodes.trim()) {
      feedback.textContent = 'Pilih produk kode dan isi minimal satu baris kode terlebih dahulu.';
      feedback.className = 'form-feedback is-error';
      feedback.hidden = false;
      return;
    }

    submitBtn.disabled = true;
    feedback.hidden = true;
    try {
      const result = await apiFetch('/api/stock/add', {
        method: 'POST',
        body: JSON.stringify({ productId, rawCodes }),
      });
      textarea.value = '';
      document.getElementById('stock-file-input').value = '';
      updateLineCount();
      const dupText =
        result.skippedDuplicateCount > 0
          ? ` (${result.skippedDuplicateCount} kode duplikat dilewati otomatis).`
          : '.';
      feedback.textContent = `Berhasil menambahkan ${result.addedCount} stok kode baru${dupText} Sisa tersedia sekarang: ${result.effectiveAvailable}.`;
      feedback.className = 'form-feedback is-ok';
      feedback.hidden = false;
      await loadStock(productId);
    } catch (error) {
      feedback.textContent = error.message;
      feedback.className = 'form-feedback is-error';
      feedback.hidden = false;
    } finally {
      submitBtn.disabled = false;
    }
  });

  // Roblox add group form
  document.getElementById('roblox-add-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const feedback = document.getElementById('roblox-add-feedback');
    const btn = document.getElementById('roblox-add-btn');
    const groupInput = document.getElementById('roblox-group-input');
    const nameInput = document.getElementById('roblox-name-input');
    const groupIdOrUrl = groupInput?.value.trim() || '';

    if (!groupIdOrUrl) {
      feedback.textContent = 'Masukkan ID grup angka atau link grup Roblox terlebih dahulu.';
      feedback.className = 'form-feedback is-error';
      feedback.hidden = false;
      return;
    }

    btn.disabled = true;
    feedback.hidden = true;
    try {
      const res = await apiFetch('/api/roblox/groups', {
        method: 'POST',
        body: JSON.stringify({
          groupIdOrUrl,
          customName: nameInput?.value.trim() || undefined,
        }),
      });
      groupInput.value = '';
      nameInput.value = '';
      feedback.textContent = `Grup "${res.group.nameSnapshot}" (${res.group.robloxGroupId}) berhasil didaftarkan.`;
      feedback.className = 'form-feedback is-ok';
      feedback.hidden = false;
      await loadRoblox();
    } catch (error) {
      feedback.textContent = error.message;
      feedback.className = 'form-feedback is-error';
      feedback.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  // Roblox minimum days form
  document.getElementById('roblox-rule-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const feedback = document.getElementById('roblox-rule-feedback');
    const btn = document.getElementById('roblox-rule-btn');
    const minimumDays = Number(document.getElementById('roblox-min-days-input')?.value);

    btn.disabled = true;
    feedback.hidden = true;
    try {
      const res = await apiFetch('/api/roblox/rule', {
        method: 'POST',
        body: JSON.stringify({ minimumDays }),
      });
      feedback.textContent = `Syarat minimal keanggotaan diperbarui menjadi ${res.minimumDays} hari.`;
      feedback.className = 'form-feedback is-ok';
      feedback.hidden = false;
      await loadRoblox();
    } catch (error) {
      feedback.textContent = error.message;
      feedback.className = 'form-feedback is-error';
      feedback.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  // Run backup button
  document.getElementById('run-backup-btn')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    const feedback = document.getElementById('backup-feedback');
    btn.disabled = true;
    feedback.hidden = true;
    try {
      const res = await apiFetch('/api/system/backup', { method: 'POST' });
      feedback.textContent = `Backup berhasil dibuat: ${res.name} (${formatBytes(res.sizeBytes)}).`;
      feedback.className = 'form-feedback is-ok';
      feedback.hidden = false;
      await loadSystem();
    } catch (error) {
      feedback.textContent = error.message;
      feedback.className = 'form-feedback is-error';
      feedback.hidden = false;
    } finally {
      btn.disabled = false;
    }
  });

  // Modal close handlers + Escape key
  document.getElementById('order-modal-close')?.addEventListener('click', closeOrderModal);
  document.getElementById('order-modal-backdrop')?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closeOrderModal();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeOrderModal();
      closeProductModal();
      setMobileDrawer(false);
    }
  });

  // Auth form
  document.getElementById('auth-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = document.getElementById('auth-token-input');
    const token = input?.value.trim() || '';
    if (!token) {
      showAuthGate('Token akses tidak boleh kosong.');
      return;
    }
    state.token = token;
    sessionStorage.setItem('toko_acil_dashboard_token', token);
    try {
      const auth = await fetch('/api/auth/status', {
        headers: { 'x-dashboard-token': token },
      }).then((r) => r.json());
      if (!auth.authorized) {
        state.token = '';
        sessionStorage.removeItem('toko_acil_dashboard_token');
        showAuthGate('Token tidak cocok dengan DASHBOARD_TOKEN di .env.');
        return;
      }
      hideAuthGate();
      switchView(resolveHashView());
    } catch {
      showAuthGate('Gagal memverifikasi token ke server lokal.');
    }
  });
}

async function bootstrap() {
  initInteractions();
  try {
    const headers = new Headers();
    if (state.token) headers.set('x-dashboard-token', state.token);
    const auth = await fetch('/api/auth/status', { headers }).then((r) => r.json());
    if (auth.authRequired && !auth.authorized) {
      showAuthGate('');
      return;
    }
    hideAuthGate();
    switchView(resolveHashView());
  } catch {
    hideAuthGate();
    setStateBanner('overview-state', {
      error: true,
      message: 'Tidak dapat terhubung ke server dashboard lokal. Pastikan bot sedang berjalan.',
      onRetry: () => void bootstrap(),
    });
  }
}

void bootstrap();
