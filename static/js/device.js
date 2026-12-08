/* Live single-device dashboard. Fetches /api/device (real sensor_data) and
   renders KPIs, the 4 channel readings, and the history chart. No dummy data. */
const el = id => document.getElementById(id);
const icon = n => `<i data-lucide="${n}"></i>`;
const icons = () => window.lucide?.createIcons();
const fmt = v => (v === null || v === undefined) ? '—' : Number(v).toFixed(1);
const stateClass = s => s === 'high' ? 'bad' : s === 'missing' ? 'warning' : 'good';
const stateText = s => s === 'high' ? 'Temperature above limit' : s === 'missing' ? 'No recent reading' : 'Within limits';
let chart;
let envCharts = [];
let lastData = null;
let selectedHistoryRange = '1';
let historyStartDate = '';
let historyEndDate = '';
let selectedHistoryData = null;
let historyRequestId = 0;
let historyBusy = false;
let historyDraft = false;
let thresholdBusy = false;

function localDateString(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');

  return `${y}-${m}-${d}`;
}

function getHistoryDates() {

  if (selectedHistoryRange === 'custom') {
    return {
      start: historyStartDate,
      end: historyEndDate
    };
  }

  const end = new Date();
  const start = new Date();

  start.setDate(
    start.getDate() - Number(selectedHistoryRange) + 1
  );

  return {
    start: localDateString(start),
    end: localDateString(end)
  };
}
const seenDevices = new Set();

function formatCsvTimestamp(t) {
  if (!t) return '';
  const str = String(t).trim();

  // Case 1: already "HH:mm" or "HH:mm:ss" (like "10:53")
  const timeOnly = str.match(/^(\d{2}:\d{2})(?::\d{2})?$/);
  if (timeOnly) {
    const refDate = lastData?.last_update
      ? formatCsvTimestamp(lastData.last_update).split(' ')[0]
      : '';
    return refDate ? `${refDate} ${timeOnly[1]}` : timeOnly[1];
  }

  // Case 2: full date + time ("YYYY-MM-DD HH:mm:ss" or ISO)
  const fullMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2})?)?/);
  if (fullMatch) {
    const [, year, month, day, hm] = fullMatch;
    return `${day}/${month}/${year} ${hm || '00:00'}`;
  }

  return str;
}

function downloadCsv() {
  if (!lastData || !lastData.history.length) return;
  const keys = lastData.channels.map(c => c.key);
  const threshold = lastData.threshold ?? '';
  const header = ['timestamp', ...keys, 'threshold'].join(',');
  const lines = lastData.history.map(h =>
    [formatCsvTimestamp(h.t), ...keys.map(k => h[k] ?? ''), h.threshold ?? threshold].join(',')
  );
  const csv = '\ufeff' + [header, ...lines].join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${lastData.device_id}-readings-24h.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}


function updateCompanyLogo() {
  const logo = el('company-logo');
  if (!logo) return;

  const darkMode = document.documentElement.classList.contains('dark');

  logo.src = darkMode
    ? '/static/img/evoluzn_logo_white.png'
    : '/static/img/evoluzn_logo_black.png';
}

async function load() {
  el('status-note').textContent = 'Loading live data…';
  let d;
  try {
    const sel = el('device-select');
    const activeDev = (sel && sel.value) || window.DEVICE_ID || '';
    const q = activeDev ? ('?device=' + encodeURIComponent(activeDev)) : '';
    const r = await fetch('/api/device' + q);
    if (r.status === 401) { window.location.href = '/'; return; }
    d = await r.json();
    if (!r.ok) throw new Error(d.detail || d.error || d.message || 'request failed');
  } catch (e) {
    el('status-note').innerHTML = `<strong class="bad">Could not load data.</strong> ${e.message}. Check that the backend and database are reachable.`;
    return;
  }
  render(d);
}

function closeSettingsMenu() {
  const menu = el('settings-menu');
  const btn = el('settings-btn');
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
}

function closeSettingsCard() {
  const backdrop = document.getElementById('settings-modal-backdrop');
  if (backdrop) {
    backdrop.remove();
  }
}

function openSettingsCard({ title, subtitle = '', bodyHtml, footerHtml = '' }) {
  closeSettingsMenu();
  closeSettingsCard();

  const isDark = document.documentElement.classList.contains('dark');

  const theme = isDark ? {
    overlay: 'rgba(0,0,0,0.68)',
    cardBg: '#1b1a21',
    cardText: '#f3f4f6',
    subText: '#a1a1aa',
    border: 'rgba(255,255,255,0.12)',
    divider: 'rgba(255,255,255,0.09)',
    footerBg: 'rgba(255,255,255,0.03)',
    closeBtn: '#d1d5db',
    shadow: '0 24px 60px rgba(0,0,0,0.55)'
  } : {
    overlay: 'rgba(15,23,42,0.55)',
    cardBg: '#ffffff',
    cardText: '#111827',
    subText: '#6b7280',
    border: '#e5e7eb',
    divider: '#f1f5f9',
    footerBg: '#fafafa',
    closeBtn: '#4b5563',
    shadow: '0 24px 60px rgba(0,0,0,0.28)'
  };

  const backdrop = document.createElement('div');
  backdrop.id = 'settings-modal-backdrop';
  backdrop.setAttribute(
    'style',
    `position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px;background:${theme.overlay};backdrop-filter:blur(3px);`
  );

  backdrop.innerHTML = `
    <div id="settings-card-box" role="dialog" aria-modal="true" style="
      width:100%;max-width:440px;border-radius:16px;
      background:${theme.cardBg};color:${theme.cardText};
      border:1px solid ${theme.border};
      box-shadow:${theme.shadow};
      overflow:hidden;font-family:inherit;">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;padding:18px 20px 14px;border-bottom:1px solid ${theme.divider};">
        <div>
          <h3 style="margin:0;font-size:17px;font-weight:700;color:${theme.cardText};">${title}</h3>
          ${subtitle ? `<small style="display:block;margin-top:4px;color:${theme.subText};font-size:12.5px;">${subtitle}</small>` : ''}
        </div>
        <button type="button" data-close-card="true" aria-label="Close" style="
          background:transparent;border:none;color:${theme.closeBtn};
          font-size:22px;line-height:1;cursor:pointer;padding:2px 6px;border-radius:6px;">
          &times;
        </button>
      </div>
      <div style="padding:8px 20px 18px;">${bodyHtml}</div>
      ${footerHtml ? `<div style="display:flex;justify-content:flex-end;gap:10px;padding:14px 20px;border-top:1px solid ${theme.divider};background:${theme.footerBg};">${footerHtml}</div>` : ''}
    </div>
  `;

  backdrop.addEventListener('click', e => {
    if (e.target === backdrop || e.target.closest('[data-close-card="true"]')) {
      closeSettingsCard();
    }
  });

  document.body.appendChild(backdrop);
}

function recordKnownDevices(d) {
  if (!d) return;
  const add = val => {
    if (!val) return;
    if (Array.isArray(val)) {
      val.forEach(add);
    } else if (typeof val === 'object') {
      const id = val.device_id || val.device_name || val.id;
      if (id) seenDevices.add(String(id).trim());
      Object.keys(val).forEach(k => {
        if (k && !['device_id', 'device_name', 'id', 'channels_count', 'device_type', 'reporting', 'high_count', 'missing_count', 'last_update', 'online', 'device_status', 'age_seconds'].includes(k)) {
          if (typeof val[k] === 'string') seenDevices.add(val[k].trim());
        }
      });
    } else if (typeof val === 'string') {
      val.split(',').map(s => s.trim()).filter(Boolean).forEach(id => seenDevices.add(id));
    }
  };

  add(d.company_devices);
  add(d.devices);
  add(d.registered_devices);
  add(d.all_devices);
  add(d.device_id);

  const sel = el('device-select');
  if (sel) {
    [...sel.options].forEach(o => add(o.value));
  }
  document.querySelectorAll('#device-rows tr td:first-child strong, #sidebar-device-list .sidebar-dev-card').forEach(node => {
    add(node.dataset?.dev || node.textContent);
  });
}

function showProfileModal() {
  const d = lastData || {};
  recordKnownDevices(d);
  const deviceList = d.device_id ? [d.device_id] : [];
  const isDark = document.documentElement.classList.contains('dark');

  const deviceChips = deviceList.length
    ? deviceList.map(id => {
      const isCurrent = id === d.device_id;
      const bg = isCurrent
        ? (isDark ? 'rgba(168,85,247,0.22)' : '#f3e8ff')
        : (isDark ? 'rgba(255,255,255,0.08)' : '#f3f4f6');
      const border = isCurrent
        ? (isDark ? 'rgba(192,132,252,0.55)' : '#d8b4fe')
        : (isDark ? 'rgba(255,255,255,0.14)' : '#e5e7eb');
      const color = isCurrent
        ? (isDark ? '#e9d5ff' : '#6b21a8')
        : (isDark ? '#f3f4f6' : '#1f2937');

      return `<span style="
          display:inline-flex;align-items:center;gap:6px;
          padding:5px 11px;border-radius:999px;font-size:12.5px;font-weight:600;
          background:${bg};border:1px solid ${border};color:${color};">
          ${id}${isCurrent ? ' <span style="font-weight:500;opacity:.85;">· active</span>' : ''}
        </span>`;
    }).join('')
    : `<span style="color:${isDark ? '#a1a1aa' : '#6b7280'};font-size:13px;">—</span>`;

  const labelColor = isDark ? '#a1a1aa' : '#6b7280';
  const valColor = isDark ? '#f9fafb' : '#111827';
  const dividerColor = isDark ? 'rgba(255,255,255,0.09)' : '#f1f5f9';

  const row = (label, valueText) => `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;padding:13px 0;border-bottom:1px solid ${dividerColor};">
      <span style="font-size:13.5px;color:${labelColor};">${label}</span>
      <span style="font-size:13.5px;font-weight:700;color:${valColor};text-align:right;">${valueText}</span>
    </div>`;

  openSettingsCard({
    title: 'Site & Device Profile',
    subtitle: 'Connected company & active telemetry configuration',
    bodyHtml: `
      <div style="display:flex;flex-direction:column;">
        ${row('Company', d.company_name || '—')}
        ${row('Active device', d.device_id || '—')}
        ${row('Channels', d.channels_count ?? '—')}
        ${row('Threshold', d.threshold != null ? `${d.threshold}°C` : 'Not set')}
        <div style="padding-top:14px;">
          <div style="font-size:13.5px;color:${labelColor};margin-bottom:10px;">Registered devices (${deviceList.length})</div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;">${deviceChips}</div>
        </div>
      </div>
    `,
    footerHtml: `
      <button type="button" data-close-card="true" style="
        padding:8px 18px;border-radius:10px;border:none;cursor:pointer;
        font-size:13.5px;font-weight:600;background:#86198f;color:#ffffff;">
        Done
      </button>
    `
  });
}

async function editThresholdModal() {
  const d = lastData || {};
  if (!d.device_id) return;
  const current = d.threshold != null ? String(d.threshold) : '65';
  const isDark = document.documentElement.classList.contains('dark');

  const labelColor = isDark ? '#d1d5db' : '#4b5563';
  const inputBg = isDark ? '#25242d' : '#f9fafb';
  const inputBorder = isDark ? 'rgba(255,255,255,0.18)' : '#d1d5db';
  const inputText = isDark ? '#f9fafb' : '#111827';
  const cancelBg = isDark ? 'transparent' : '#ffffff';
  const cancelText = isDark ? '#e5e7eb' : '#374151';
  const cancelBorder = isDark ? 'rgba(255,255,255,0.2)' : '#d1d5db';

  openSettingsCard({
    title: 'Set Temperature Threshold',
    subtitle: `Upper alert limit for ${d.device_id}`,
    bodyHtml: `
      <div style="padding-top:10px;">
        <label for="threshold-input" style="display:block;font-size:13px;color:${labelColor};margin-bottom:8px;">
          Upper temperature limit (°C)
        </label>
        <input id="threshold-input" type="number" min="1" max="250" step="0.5" value="${current}" style="
          width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;
          border:1px solid ${inputBorder};background:${inputBg};color:${inputText};font-size:14px;outline:none;" />
        <div id="threshold-err" style="color:#f87171;font-size:12px;margin-top:8px;min-height:16px;"></div>
      </div>
    `,
    footerHtml: `
      <button type="button" data-close-card="true" style="
        padding:8px 14px;border-radius:10px;border:1px solid ${cancelBorder};
        background:${cancelBg};color:${cancelText};cursor:pointer;font-size:13px;font-weight:500;">
        Cancel
      </button>
      <button type="button" id="threshold-save" style="
        padding:8px 18px;border-radius:10px;border:none;cursor:pointer;
        font-size:13px;font-weight:600;background:#86198f;color:#ffffff;">
        Save threshold
      </button>
    `
  });

  const input = el('threshold-input');
  const errEl = el('threshold-err');
  if (input) {
    input.focus();
    input.select();
  }

  const saveBtn = el('threshold-save');
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      const val = Number(input?.value);
      if (!Number.isFinite(val) || val <= 0 || val > 250) {
        if (errEl) errEl.textContent = 'Enter a valid temperature between 1°C and 250°C.';
        return;
      }
      if (errEl) errEl.textContent = '';
      try {
        const r = await fetch('/api/threshold', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ device_id: d.device_id, threshold: val })
        });
        const res = await r.json().catch(() => ({}));
        if (!r.ok || res.status !== 'success') {
          if (errEl) errEl.textContent = res.message || 'Failed to update threshold in database.';
          return;
        }
        closeSettingsCard();
        await load();
      } catch (_err) {
        if (errEl) errEl.textContent = 'Network error while saving threshold.';
      }
    });
  }
}

function logoutUser() {
  closeSettingsMenu();
  window.location.href = '/logout';
}

if (el('settings-btn')) {
  el('settings-btn').onclick = e => {
    e.stopPropagation();
    const menu = el('settings-menu');
    const btn = el('settings-btn');
    if (!menu) return;
    const nextHidden = !menu.hidden;
    menu.hidden = nextHidden;
    if (btn) btn.setAttribute('aria-expanded', String(!nextHidden));
  };
}

if (el('menu-profile')) el('menu-profile').onclick = showProfileModal;
if (el('menu-threshold')) el('menu-threshold').onclick = editThresholdModal;
if (el('menu-logout')) el('menu-logout').onclick = logoutUser;

document.addEventListener('click', e => {
  const menu = el('settings-menu');
  const btn = el('settings-btn');
  if (menu && !menu.hidden && !menu.contains(e.target) && !btn?.contains(e.target)) {
    closeSettingsMenu();
  }
});





function renderSidebarDevices(d, allDevs) {
  const wrap = el('sidebar-device-list');
  if (!wrap) return;

  const activeId = d.selected_device || d.device_id;
  const map = new Map();

  const addDev = item => {
    if (!item) return;
    if (typeof item === 'string') {
      if (!map.has(item)) map.set(item, { device_id: item });
      return;
    }
    const id = item.device_id || item.device_name;
    if (!id) return;
    const prev = map.get(id) || {};
    map.set(id, { ...prev, ...item, device_id: id });
  };

  if (Array.isArray(allDevs)) allDevs.forEach(addDev);
  if (Array.isArray(d.company_devices)) d.company_devices.forEach(addDev);
  if (Array.isArray(d.devices)) d.devices.forEach(addDev);

  const sel = el('device-select');
  if (sel) {
    [...sel.options].forEach(o => { if (o.value) addDev(o.value); });
  }
  document.querySelectorAll('#device-rows tr td:first-child strong').forEach(strong => {
    const id = strong.textContent?.trim();
    if (id) addDev(id);
  });

  if (!map.size && d.device_id) {
    addDev({ device_id: d.device_id, channels_count: d.channels_count });
  }

 const list = Array.from(map.values()).filter(
    dev => dev.device_id === d.device_id
);
  wrap.innerHTML = list.map(dev => {
    const devId = dev.device_id;
    const chCount = dev.channels_count || dev.device_type || '';
    const isActive = devId === activeId;
    const subText = chCount ? `${chCount}-channel · live data` : 'live data';
    const bg = isActive ? 'rgba(168, 85, 247, 0.14)' : 'rgba(255, 255, 255, 0.04)';
    const border = isActive ? 'rgba(192, 132, 252, 0.75)' : 'rgba(255, 255, 255, 0.12)';

    return `<button type="button" class="sidebar-dev-card ${isActive ? 'is-active' : ''}" data-dev="${devId}" ` +
      `style="display:block;width:100%;text-align:left;padding:10px 12px;border-radius:10px;cursor:pointer;` +
      `border:1px solid ${border};background:${bg};color:#f3f4f6">` +
      `<div style="font-weight:700;font-size:13px;color:#ffffff">${devId}</div>` +
      `<small style="display:block;color:#a1a1aa;font-size:12px;margin-top:2px">${subText}</small>` +
      `</button>`;
  }).join('');

  wrap.querySelectorAll('.sidebar-dev-card').forEach(btn => {
    wrap.querySelectorAll('.sidebar-dev-card').forEach(btn => {
      btn.onclick = () => {
        const targetDev = btn.dataset.dev;
        el('sidebar')?.classList.remove('open');
        if (targetDev && targetDev !== window.DEVICE_ID) {
          window.location.href = `/device/${encodeURIComponent(targetDev)}`;
        }
      };
    });
  });
}

function syncDeviceHeader(d) {
  // Keep the header text in step with the device actually shown.
  const name = d.device_id || '—';
  if (el('crumb')) el('crumb').textContent = name;
  if (el('device-h1')) el('device-h1').textContent = name;
  document.title = 'Thermidity | ' + name;

  // Optional multi-device selector: only shown when the user has >1 device.
  const sel = el('device-select');
  const wrap = el('device-select-wrap');
  const names = Array.isArray(d.devices) ? d.devices : [];
  if (!sel || !wrap) return;
  if (names.length > 1) {
    const current = d.selected_device || d.device_id;
    if (sel.dataset.sig !== names.join('|')) {   // rebuild options only when they change
      sel.innerHTML = names.map(n => `<option value="${n}">${n}</option>`).join('');
      sel.dataset.sig = names.join('|');
    }
    sel.value = current;
    wrap.classList.remove('hidden');
    wrap.style.display = '';
  } else {
    wrap.classList.add('hidden');
    wrap.style.display = 'none';
  }
}

function render(d) {
  lastData = d;
  recordKnownDevices(d);
  syncDeviceHeader(d);
  // live MQTT→SQLite feed; show a waiting state until the first reading lands
  // Device live status indicator
  const waiting = d.readings.valid === 0;
  const currentDevice = d.company_devices?.find(dev => dev.device_id === d.device_id);
  const live = !waiting && deviceOnline(currentDevice || d, d.generated_at) === true;

  const sourceLabel = el('source-label');

  sourceLabel.innerHTML = live
    ? `<span class="status-dot live-dot"></span> LIVE`
    : `<span class="status-dot waiting-dot"></span> ${waiting ? 'WAITING' : 'OFFLINE'}`;

  sourceLabel.style.color = live ? '#22c55e' : '#f59e0b';


  el('status-note').innerHTML = waiting
    ? `<strong class="warning">Waiting for the first reading</strong> from <strong>${d.device_id}</strong>. The MQTT subscriber is running; readings appear here as the device publishes them.`
    : `Device <strong>${d.device_id}</strong> · ${d.channels_count}-channel · last reading ${d.last_update || 'n/a'}.`;

  // KPI tiles
  const rd = d.readings;
  const high = d.channels.filter(c => c.state === 'high').length;
  const missing = d.channels.filter(c => c.state === 'missing').length;
  const tiles = [
    ['Temperature points', d.channels_count, `${d.channels_count - high - missing} within limit · ${high} high · ${missing} no reading`],
    ['Highest now', fmt(Math.max(...d.channels.map(c => c.value ?? -Infinity))) + '°C', `Upper limit ${d.threshold != null ? d.threshold + '°C' : 'not set'}`],
    ['Last reading', (d.last_update ? d.last_update.slice(11, 16) : '—'), d.last_update ? d.last_update.slice(0, 10) : 'no data yet'],
    ['Readings available', rd.coverage != null ? rd.coverage.toFixed(2) + '%' : '—', `${rd.valid.toLocaleString()} / ${rd.expected.toLocaleString()}`],
  ];
  el('site-kpis').innerHTML = tiles.map(([l, n, t]) =>
    `<article class="kpi"><div class="kpi-top">${l}</div><div class="kpi-value">${n}</div><div class="kpi-foot">${t}</div></article>`).join('');

  // "Needs attention" strip: channels that are high or not reporting
  const affected = d.channels.filter(c => c.state === 'high' || c.state === 'missing');
  el('attention-sub').textContent = affected.length
    ? `${affected.length} of ${d.channels_count} channels need attention`
    : `All ${d.channels_count} channels within limits · reporting normally`;
  el('attention-strip').innerHTML = affected.length
    ? affected.map(c => `<div class="point-tile ${c.state === 'high' ? 'is-critical' : 'is-missing'}"><small>${escHtml(c.label)} · ${c.key}</small><strong>${fmt(c.value)}<span>${c.value == null ? 'no reading' : '°C'}</span></strong><div class="tile-state">${stateText(c.state)}${d.threshold != null ? ' · limit ' + d.threshold + '°C' : ''}</div></div>`).join('')
    : `<div class="point-tile" style="grid-column:1/-1"><div class="tile-state good">${icon('check')} No channels above the limit. Device ${d.device_id} reporting as expected.</div></div>`;

  // device summary card -> click opens the full point dialog
  const overall = high ? 'high' : (missing ? 'missing' : 'normal');
  const overallText = high ? 'Temperature above limit' : (missing ? 'No recent reading' : 'Within limits');
  const action = high ? 'Needs inspection' : (missing ? 'Check connection' : 'No active alerts');
  const reporting = d.channels.filter(c => c.value != null).length;
  const accent = overall === 'high' ? 'var(--red)' : overall === 'missing' ? 'var(--amber)' : 'var(--accent)';
  // Show company name (e.g. AQUARELLE) in place of "4-CHANNEL DEVICE"
  if (el('eyebrow') && d.company_name) {
    el('eyebrow').textContent = String(d.company_name).toUpperCase();
  }




  // ==================================================
  // RESPONSIVE COMPACT DEVICE CARDS
  // ==================================================

  if (!document.getElementById('compact-device-styles')) {
    const style = document.createElement('style');

    style.id = 'compact-device-styles';

    style.textContent = `
        #panel-card {
            display: grid !important;
            grid-template-columns: repeat(
                auto-fill,
                minmax(min(100%, 280px), 320px)
            );
            justify-content: start;
            align-items: stretch;
            gap: 20px;
            width: 100%;
            margin-top: 18px;
        }

        #panel-card .compact-device-card {
            width: 100%;
            min-width: 0;
            min-height: 290px;
            margin: 0 !important;
            padding: 20px;
            box-sizing: border-box;
            display: flex;
            flex-direction: column;
            border: 1px solid #e2e8f0;
            border-radius: 16px;
            background: #ffffff;
            color: #1f2937;
            cursor: pointer;
            overflow: hidden;
            transition: transform .2s ease,
                        box-shadow .2s ease,
                        border-color .2s ease;
        }

        html.dark #panel-card .compact-device-card {
            background: #27242e;
            border-color: #443e4b;
            color: #f3f4f6;
        }

        #panel-card .compact-device-card:hover {
            transform: translateY(-4px);
            border-color: var(--accent, #a855f7);
            box-shadow: 0 10px 25px rgba(0,0,0,.12);
        }

        .compact-device-card:focus-visible {
            outline: 2px solid var(--accent, #a855f7);
            outline-offset: 3px;
        }

        .compact-card-header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            margin-bottom: 18px;
        }

        .compact-device-icon {
            width: 46px;
            height: 46px;
            display: flex;
            align-items: center;
            justify-content: center;
            border-radius: 12px;
            background: #f3e8ff;
            color: #9333ea;
        }

        html.dark .compact-device-icon {
            background: #392d43;
            color: #eda5e5;
        }

        .compact-device-icon svg {
            width: 24px;
            height: 24px;
        }

        .compact-connection {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 6px 9px;
            border-radius: 7px;
            font-size: 11px;
            font-weight: 700;
        }

        .compact-connection.online {
            background: rgba(34,197,94,.12);
            color: #15803d;
        }

        .compact-connection.offline {
            background: rgba(239,68,68,.12);
            color: #dc2626;
        }

        html.dark .compact-connection.online {
            color: #4ade80;
        }

        html.dark .compact-connection.offline {
            color: #f87171;
        }

        .compact-connection svg {
            width: 14px;
            height: 14px;
        }

        .compact-device-title {
            font-size: 18px;
            font-weight: 700;
            margin: 0 0 6px;
            line-height: 1.4;
            color: inherit;
            overflow-wrap: anywhere;
        }

        .compact-device-subtitle {
            font-size: 12px;
            color: #64748b;
            margin-bottom: 15px;
            overflow-wrap: anywhere;
        }

        html.dark .compact-device-subtitle {
            color: #b4adbf;
        }

        .compact-device-status {
            display: flex;
            align-items: center;
            gap: 7px;
            font-size: 12px;
            font-weight: 600;
            margin-bottom: 16px;
        }

        .compact-device-status svg {
            width: 15px;
            height: 15px;
        }

        .compact-device-status.normal {
            color: #15803d;
        }

        .compact-device-status.high {
            color: #dc2626;
        }

        .compact-device-status.missing {
            color: #b45309;
        }

        .compact-device-status.unknown {
            color: #64748b;
        }

        html.dark .compact-device-status.normal {
            color: #4ade80;
        }

        html.dark .compact-device-status.high {
            color: #f87171;
        }

        html.dark .compact-device-status.missing {
            color: #fbbf24;
        }

        html.dark .compact-device-status.unknown {
            color: #b4adbf;
        }

        .compact-device-metrics {
            display: grid;
            grid-template-columns: 1fr 1fr;
            border: 1px solid #e2e8f0;
            border-radius: 11px;
            padding: 15px 8px;
            background: #f8fafc;
            margin-bottom: 18px;
        }

        html.dark .compact-device-metrics {
            background: #1c1a22;
            border-color: #403a47;
        }

        .compact-metric {
            padding: 0 10px;
            min-width: 0;
        }

        .compact-metric + .compact-metric {
            border-left: 1px solid #e2e8f0;
        }

        html.dark .compact-metric + .compact-metric {
            border-color: #403a47;
        }

        .compact-metric-label {
            display: block;
            font-size: 10px;
            font-weight: 600;
            letter-spacing: .4px;
            text-transform: uppercase;
            color: #64748b;
            margin-bottom: 8px;
        }

        html.dark .compact-metric-label {
            color: #b4adbf;
        }

        .compact-metric-value {
            font-size: 23px;
            font-weight: 700;
            color: inherit;
        }

        .compact-card-footer {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            border-top: 1px solid #e2e8f0;
            padding-top: 14px;
            margin-top: auto;
        }

        html.dark .compact-card-footer {
            border-color: #403a47;
        }

        .compact-card-link {
            font-size: 12px;
            font-weight: 700;
            color: var(--accent, #9333ea);
        }

        .compact-card-arrow {
            display: flex;
            align-items: center;
            justify-content: center;
            width: 30px;
            height: 30px;
            border-radius: 8px;
            background: rgba(168,85,247,.12);
            color: var(--accent, #9333ea);
            transition: transform .2s ease;
        }

        .compact-card-arrow svg {
            width: 16px;
            height: 16px;
        }

        .compact-device-card:hover .compact-card-arrow {
            transform: translateX(4px);
        }

        @media (max-width: 600px) {
            #panel-card {
                grid-template-columns: minmax(0, 340px);
                gap: 14px;
            }

            #panel-card .compact-device-card {
                min-height: 270px;
                padding: 16px;
            }
        }

        @media (prefers-reduced-motion: reduce) {
            #panel-card .compact-device-card,
            .compact-card-arrow {
                transition: none;
                transform: none;
            }
        }
    `;

    document.head.appendChild(style);
  }

  // ==================================================
  // COLLECT REGISTERED DEVICES
  // ==================================================

  const companyDevices = Array.isArray(d.company_devices)
    ? d.company_devices
    : [];

  const deviceMap = new Map();

  function addRegisteredDevice(item) {
    if (!item) return;

    const dev = typeof item === 'string'
      ? { device_id: item }
      : item;

    const devId = dev.device_id || dev.device_name;

    if (!devId) return;

    const previous = deviceMap.get(devId) || {};

    deviceMap.set(devId, {
      ...previous,
      ...dev,
      device_id: devId
    });
  }

  if (Array.isArray(d.devices)) {
    d.devices.forEach(addRegisteredDevice);
  }

  companyDevices.forEach(addRegisteredDevice);

  // ==================================================
  // UPDATE CURRENT DEVICE WITH LIVE SENSOR DATA
  // ==================================================

  const configuredChannels = Number(d.channels_count) || 0;

  const currentDevObj = {
    ...(deviceMap.get(d.device_id) || {}),

    device_id: d.device_id,
    device_type: d.device_type,
    channels_count: configuredChannels,

    reporting: Math.min(
      configuredChannels,
      d.channels.filter(c =>
        c.value !== null &&
        c.value !== undefined &&
        c.value !== '' &&
        Number.isFinite(Number(c.value))
      ).length
    ),

    high_count: high,
    missing_count: missing,
    last_update: d.last_update,
    ...(typeof d.online === 'boolean' ? { online: d.online } : {})
  };

  if (d.device_id) {
    deviceMap.set(d.device_id, currentDevObj);
  }

 const allDevs = Array.from(deviceMap.values()).filter(
    dev => dev.device_id === d.device_id
);

  // ==================================================
  // REGISTERED DEVICE COUNT
  // ==================================================

 if (el('scope-count')) {
    el('scope-count').textContent =
        `${d.device_id} · ${d.channels_count}-channel device · ` +
        `Click the card to inspect channels`;
}
  // ==================================================
  // RENDER RESPONSIVE DEVICE CARDS
  // ==================================================

  const panelCard = el('panel-card');

  panelCard.innerHTML = allDevs.map(dev => {

    const devId = dev.device_id;

    const chCount = Math.max(
      0,
      Number(dev.channels_count || dev.device_type) || 0
    );

    const rawReporting = dev.reporting == null
      ? null
      : Number(dev.reporting);

    const available = rawReporting !== null &&
      Number.isFinite(rawReporting)
      ? Math.min(chCount, Math.max(0, rawReporting))
      : null;

    const highCnt = Number(dev.high_count) || 0;
    const missingCnt = Number(dev.missing_count) || 0;

    const connection = deviceOnline(dev, d.generated_at);
    const connectionKnown = connection !== null;
    const online = connection === true;

    const connectionText = !connectionKnown
      ? 'UNKNOWN'
      : online ? 'ONLINE' : 'OFFLINE';

    const connectionIcon = !connectionKnown
      ? 'info'
      : online ? 'wifi' : 'wifi-off';

    const connectionClass = !connectionKnown
      ? ''
      : online ? 'online' : 'offline';

    let statusClass = 'normal';
    let statusText = 'Within limits';
    let statusIcon = 'check-circle';
    let statusColor = '#16a34a';

    if (highCnt > 0) {
      statusClass = 'high';
      statusText = 'Temperature above limit';
      statusIcon = 'alert-triangle';
      statusColor = '#dc2626';

    } else if (connectionKnown && !online) {
      statusClass = 'missing';
      statusText = 'No recent data';
      statusIcon = 'wifi-off';
      statusColor = '#d97706';

    } else if (
      missingCnt > 0 ||
      available === 0 ||
      (available !== null && available < chCount)
    ) {
      statusClass = 'missing';
      statusText = 'Check sensor readings';
      statusIcon = 'alert-circle';
      statusColor = '#d97706';

    } else if (
      !connectionKnown ||
      available === null ||
      dev.high_count == null ||
      dev.missing_count == null
    ) {
      statusClass = 'unknown';
      statusText = 'Sensor status unavailable';
      statusIcon = 'info';
      statusColor = '#64748b';
    }

    return `
        <section
            class="card compact-device-card"
            data-device="${escHtml(devId)}"
            role="button"
            tabindex="0"
            aria-label="Open ${escHtml(devId)}"
            style="border-left:3px solid ${statusColor}"
        >

            <div class="compact-card-header">

                <div class="compact-device-icon">
                    ${icon('server')}
                </div>

                <div class="compact-connection ${connectionClass}">
                    ${icon(connectionIcon)}
                    <span>${connectionText}</span>
                </div>

            </div>

            <h3 class="compact-device-title">
                ${escHtml(devId)}
            </h3>

            <div class="compact-device-subtitle">
                ${escHtml(d.company_name || 'Thermidity')}
                · ${chCount || '—'}-channel panel
            </div>

            <div class="compact-device-status ${statusClass}">
                ${icon(statusIcon)}
                <span>${statusText}</span>
            </div>

            <div class="compact-device-metrics">

                <div class="compact-metric">

                    <span class="compact-metric-label">
                        Temp. points
                    </span>

                    <div class="compact-metric-value">
                        ${chCount || '—'}
                    </div>

                </div>

                <div class="compact-metric">

                    <span class="compact-metric-label">
                        Available
                    </span>

                    <div class="compact-metric-value">
                        ${available ?? '—'}/${chCount || '—'}
                    </div>

                </div>

            </div>

            <div class="compact-card-footer">

                <span class="compact-card-link">
                    View named points
                </span>

                <span class="compact-card-arrow">
                    ${icon('arrow-right')}
                </span>

            </div>

        </section>
    `;

  }).join('');

  // ==================================================
  // DEVICE CARD CLICK AND NAVIGATION
  // ==================================================

  panelCard.querySelectorAll('.compact-device-card')
    .forEach(card => {

      const handleClick = () => {

        const targetDev = card.dataset.device;

        if (!targetDev) return;

        if (targetDev === d.device_id) {
          openDialog();
          return;
        }

        window.location.href =
          `/device/${encodeURIComponent(targetDev)}`;
      };

      card.onclick = handleClick;

      card.onkeydown = event => {
        if (
          event.key === 'Enter' ||
          event.key === ' '
        ) {
          event.preventDefault();
          handleClick();
        }
      };

    });

  // ==================================================
  // END RESPONSIVE DEVICE CARDS
  // ==================================================


  // Device tab: row for each device (WTSF0C011 & WTSF0C012)
  el('device-rows').innerHTML = allDevs.map(dev => {
    const devRecent = deviceOnline(dev, d.generated_at);
    const chLabel = `${dev.channels_count}-channel`;
    return `<tr>
      <td><strong>${dev.device_id}</strong><small>${dev.device_type || dev.channels_count}P · ${chLabel}</small></td>
      <td class="${devRecent ? 'good' : 'warning'}">${devRecent === null ? 'Unknown' : devRecent ? 'Receiving' : 'No recent data'}</td>
      <td>MQTT</td>
      <td>${dev.reporting ?? 0} / ${dev.channels_count} configured</td>
      <td>${dev.last_update ? dev.last_update.slice(11, 16) : '—'}</td>
    </tr>`;
  }).join('');

  // Reports view summary
  el('report-summary').innerHTML =
    `Device <strong>${d.device_id}</strong> · ${d.channels_count} channels · ${rd.valid.toLocaleString()} readings in the last 24h · ` +
    `coverage ${rd.coverage != null ? rd.coverage.toFixed(2) + '%' : '—'} (${rd.valid}/${rd.expected}) · ` +
    `${high} above limit now.`;

  el('generated').textContent = 'Updated ' + (d.generated_at || '').slice(11, 19);
  const historyEditing = document.activeElement?.closest('#dialog-history .history-controls') || el('graph-threshold')?.dataset.dirty === 'true';
  if (dialogOpen && !editingChannel && !historyEditing && !historyDraft && !thresholdBusy && !historyBusy) {
    buildDialog(d);
  }
  icons();
  renderSidebarDevices(d, allDevs);
}

let dialogOpen = false;
function openDialog() { if (!lastData) return; dialogOpen = true; el('point-dialog').hidden = false; buildDialog(lastData); }
function closeDialog() { ++historyRequestId; historyBusy = false; historyDraft = false; selectedHistoryData = null; dialogOpen = false; editingChannel = null; el('point-dialog').hidden = true; envCharts.forEach(c => c.destroy()); envCharts = []; if (chart) { chart.destroy(); chart = null; } }

const escHtml = s => String(s ?? '').replace(/[&<>"']/g, ch =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

let editingChannel = null;   // channel key being renamed; pauses dialog auto-refresh

(function injectChannelEditStyles() {
  if (document.getElementById('ch-edit-styles')) return;
  const s = document.createElement('style');
  s.id = 'ch-edit-styles';
  s.textContent = `
    .ch-name-row{display:flex;align-items:center;justify-content:center;gap:6px;min-height:28px}
    .ch-edit-btn,.ch-save-btn,.ch-cancel-btn{background:none;border:0;padding:4px;border-radius:6px;cursor:pointer;
      color:var(--muted,#6b7280);display:inline-flex;align-items:center;line-height:1}
    .ch-edit-btn:hover,.ch-cancel-btn:hover{background:rgba(127,127,127,.15);color:inherit}
    .ch-save-btn{color:var(--accent,#16a34a)} .ch-save-btn:hover{background:rgba(22,163,74,.12)}
    .ch-edit-btn i,.ch-save-btn i,.ch-cancel-btn i,.ch-edit-btn svg,.ch-save-btn svg,.ch-cancel-btn svg{width:15px;height:15px}
    .ch-input{font:inherit;font-weight:600;padding:4px 8px;border:1px solid var(--line,#d1d5db);border-radius:6px;
      background:transparent;color:inherit;width:150px;max-width:100%}
    .ch-input:focus{outline:2px solid var(--accent,#7e22ce);outline-offset:0}
    .ch-error{color:#dc2626;font-size:12px;text-align:center;min-height:0}`;
  document.head.appendChild(s);
})();

function channelNameHtml(c) {
  return `<div class="ch-name-row"><strong class="ch-name">${escHtml(c.label)}</strong>` +
    `<button type="button" class="ch-edit-btn" data-key="${c.key}" title="Rename" aria-label="Rename ${escHtml(c.label)}">${icon('pencil')}</button></div>`;
}

function startChannelEdit(d, c, tileEl) {
  editingChannel = c.key;
  const pid = tileEl.querySelector('.pid');
  const row = pid.querySelector('.ch-name-row');
  row.innerHTML =
    `<input class="ch-input" maxlength="40" value="${escHtml(c.custom ? c.label : '')}" placeholder="${escHtml(c.default_label || c.label)}" aria-label="Channel name">` +
    `<button type="button" class="ch-save-btn" title="Save" aria-label="Save">${icon('check')}</button>` +
    `<button type="button" class="ch-cancel-btn" title="Cancel" aria-label="Cancel">${icon('x')}</button>`;
  let err = pid.querySelector('.ch-error');
  if (!err) { err = document.createElement('div'); err.className = 'ch-error'; row.after(err); }
  icons();
  const input = row.querySelector('.ch-input');
  input.focus(); input.select();

  const cancel = () => { editingChannel = null; buildDialog(lastData); };
  const save = async () => {
    const name = input.value.trim();
    err.textContent = '';
    try {
      const r = await fetch('/api/channel-name', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: d.device_id, channel_key: c.key, name })
      });
      const res = await r.json().catch(() => ({}));
      if (!r.ok || res.status !== 'success') {
        err.textContent = res.message || 'Could not save the name.';
        return;
      }
      editingChannel = null;
      await load();   // re-fetch so every view shows the saved name
    } catch (_e) {
      err.textContent = 'Network error while saving.';
    }
  };
  row.querySelector('.ch-save-btn').onclick = save;
  row.querySelector('.ch-cancel-btn').onclick = cancel;
  input.onkeydown = e => { if (e.key === 'Enter') save(); else if (e.key === 'Escape') cancel(); };
}

function pointTile(c, d, readTime) {
  return `<div class="point-row" data-key="${c.key}"><div class="pid">${channelNameHtml(c)}` +
    `<small>${d.device_id}/${c.key}</small>` +
    `<small>Upper limit ${d.threshold != null ? d.threshold + '°C' : '—'} · Reading ${readTime}</small></div>` +
    `<div class="pval"><strong class="${stateClass(c.state)}">${fmt(c.value)}°C</strong>` +
    `<small>${stateText(c.state)} · <a class="text-link view-history">view history</a></small></div></div>`;
}

function showDialogHistory(d) {
  const section = el('dialog-history');
  if (!section) return;
  section.hidden = false;
  section.scrollIntoView({ behavior: 'smooth', block: 'start' });
}


function buildDialog(d) {

  const readTime = d.last_update
    ? d.last_update.slice(11, 16)
    : '—';

  const body = el('dialog-body');

  // Preserve scroll position during live refresh
  const scrollPosition = body.scrollTop;

  // Destroy previous temperature chart
  if (chart) {
    chart.destroy();
    chart = null;
  }

  el('dialog-title').textContent =
    `Live device / ${d.device_id}`;

  // Panel connections
  const conn = `
    <div class="conn-head">
      <h4>Panel connections</h4>
      <a class="text-link" data-goto="device">
        Unit details →
      </a>
    </div>
  ` + d.channels.map(c =>
    pointTile(c, d, readTime)
  ).join('');

  // Environmental readings
  const env = d.environment || { fitted: false };

  // Full-screen dashboard content
  body.innerHTML = `
    <p class="dialog-intro">
      ${d.channels_count} configured points ·
      1 Thermidity unit.
    </p>

    <!-- PANEL CONNECTIONS -->
    <div class="dialog-section">
      ${conn}
    </div>

    <!-- ENVIRONMENTAL READINGS -->
    <div class="dialog-section">
      ${envSectionHtml(env)}
    </div>

    <!-- UPDATED TEMPERATURE HISTORY GRAPH -->
    <div class="dialog-section" id="dialog-history">

      <div class="env-head">
        <div>
          <h3>Temperature history</h3>
          <p id="history-description">
            Select date range to view temperature readings
          </p>
        </div>
      </div>

      <!-- DATE RANGE AND THRESHOLD CONTROLS -->
      <div class="history-controls">

        <!-- DATE RANGE -->
        <div class="history-control-group">

          <label for="history-range">
            Select data range
          </label>

          <select id="history-range">

            <option value="1"
              ${selectedHistoryRange === '1'
      ? 'selected' : ''}>
              Today
            </option>

            <option value="7"
              ${selectedHistoryRange === '7'
      ? 'selected' : ''}>
              Last 7 days
            </option>

            <option value="30"
              ${selectedHistoryRange === '30'
      ? 'selected' : ''}>
              Last 30 days
            </option>

            <option value="custom"
              ${selectedHistoryRange === 'custom'
      ? 'selected' : ''}>
              Custom date range
            </option>

          </select>

        </div>

        <!-- SET THRESHOLD -->
        <div class="history-control-group">

          <label for="graph-threshold">
            Temperature threshold (°C)
          </label>

          <div class="history-input-row">

            <input
              type="number"
              id="graph-threshold"
              min="1"
              max="250"
              step="1"
              value="${d.threshold ?? 65}"
            />

            <button
              type="button"
              id="graph-threshold-save"
              class="history-action-btn"
            >
              Set threshold
            </button>

          </div>

        </div>

      </div>

      <!-- CUSTOM DATE RANGE -->
      <div
        id="custom-history-range"
        class="history-controls"
        style="display:${selectedHistoryRange === 'custom'
      ? 'grid'
      : 'none'
    }"
      >

        <div class="history-control-group">

          <label for="history-start">
            From date
          </label>

          <input
            type="date"
            id="history-start"
            value="${historyStartDate ||
    localDateString(new Date())
    }"
            max="${localDateString(new Date())}"
          />

        </div>

        <div class="history-control-group">

          <label for="history-end">
            To date
          </label>

          <input
            type="date"
            id="history-end"
            value="${historyEndDate ||
    localDateString(new Date())
    }"
            max="${localDateString(new Date())}"
          />

        </div>

        <button
          type="button"
          id="apply-history-range"
          class="history-action-btn"
        >
          Apply date range
        </button>

      </div>

      <!-- LOADING AND STATUS MESSAGE -->
      <div
        id="history-message"
        style="font-size:12px;margin:10px 0;"
        role="status"
        aria-live="polite"
      ></div>

      <!-- TEMPERATURE GRAPH -->
      <div class="chart-wrap" style="height:360px">
        <canvas id="history-chart"></canvas>
      </div>

    </div>

    <!-- DOWNLOAD SELECTED RANGE REPORT -->
    <div class="dialog-footer report-download-footer">

  <div class="report-download-info">

    <div class="report-file-icon">
      ${icon('file-spreadsheet')}
    </div>

    <div class="report-download-text">
      <strong>Temperature report</strong>
      <small>
        Export readings for the selected date range
      </small>
      <span>Excel (.xlsx) · All recorded readings</span>
    </div>

  </div>

  <button
    type="button"
    id="dl-report"
    class="report-download-btn"
  >
    ${icon('download')}
    <span>Download Excel Report</span>
  </button>

</div>
  `;

  // Unit details navigation
  body.querySelector('[data-goto="device"]').onclick = () => {
    closeDialog();
    switchView('device');
  };

  // Scroll directly to the visible graph
  body.querySelectorAll('.view-history').forEach(a => {
    a.onclick = () => {
      el('dialog-history').scrollIntoView({
        behavior: 'smooth',
        block: 'start'
      });
    };
  });

  // Channel name editing
  body.querySelectorAll('.ch-edit-btn').forEach(btn => {
    btn.onclick = () => {

      const c = d.channels.find(
        x => x.key === btn.dataset.key
      );

      if (c) {
        startChannelEdit(
          d,
          c,
          btn.closest('.point-row')
        );
      }
    };
  });

  // UPDATED: Download selected date range report
  el('dl-report').onclick = downloadRangeExcel;

  // NEW: Connect date range and threshold controls
  bindHistoryControls(d);

  // NEW: Fetch and render selected history
  loadSelectedHistory(d);


  icons();

  // Restore scroll position
  body.scrollTop = scrollPosition;
}


function envSectionHtml(env) {
  const f = v => (v == null || v === '' || !Number.isFinite(Number(v))) ? '—' : Number(v).toFixed(1);
  const group = (data, title, sensor, cls) => {
    const e = data || {};
    const tiles = [
      ['Temperature', e.temperature, '°C', e.temp_min, e.temp_max],
      ['Humidity', e.humidity, '% RH', e.rh_min, e.rh_max],
      ['Dew point · calculated', e.dew_point, '°C', e.dew_min, e.dew_max]
    ];
    return `<div class="sensor-env ${cls}"><div class="env-head"><div><h3>${title}</h3><p>${sensor}</p></div></div>
      <div class="panel-grid">${tiles.map(([label, value, unit, low, high]) => `<div class="point-tile"><small>${label}</small><strong>${f(value)} <span>${unit}</span></strong><small>Today low ${f(low)} · high ${f(high)}</small></div>`).join('')}</div>
      <p class="fleet-note" style="margin-top:10px">${e.fitted ? 'Latest received sensor readings · dew point calculated by backend' : 'No valid sensor readings available'}</p></div>`;
  };
  return `<div class="env-head"><div><h3>Air around this panel</h3><p>Environmental monitoring · actual received readings</p></div></div>` +
    group(env.internal, 'Internal environment', 'SHTC3 · Inside panel', 'sensor-internal') +
    group(env.external || env, 'External environment', 'AM2305B · Outside panel', 'sensor-external');
}

// Prefer server-calculated telemetry status. Fall back to timestamps
// from the same server clock, not the browser's local timezone.
const DEVICE_OFFLINE_TIMEOUT_MS = 180 * 1000;

function parseServerTimestamp(value) {
  if (!value) return NaN;
  const raw = String(value).trim();
  const dmy = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})(.*)$/);
  const normalized = dmy
    ? `${dmy[3]}-${dmy[2]}-${dmy[1]}${dmy[4]}`
    : raw;
  const iso = normalized.replace(' ', 'T');
  // Treat timezone-less server wall-clock values consistently.
  return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : iso + 'Z');
}

function deviceOnline(dev, generatedAt) {
  if (typeof dev.online === 'boolean') return dev.online;
  if (dev.device_status === 'online') return true;
  if (dev.device_status === 'offline') return false;
  if (dev.age_seconds != null && Number.isFinite(Number(dev.age_seconds))) {
    const age = Number(dev.age_seconds);
    return age >= 0 && age <= DEVICE_OFFLINE_TIMEOUT_MS / 1000;
  }
  if (!Object.prototype.hasOwnProperty.call(dev, 'last_update')) return null;
  if (!dev.last_update) return false;
  const last = parseServerTimestamp(dev.last_update);
  const now = parseServerTimestamp(generatedAt);
  if (!Number.isFinite(last) || !Number.isFinite(now)) return null;
  const age = now - last;
  return age >= 0 && age <= DEVICE_OFFLINE_TIMEOUT_MS;
}

function formatDateDmy(rawTs) {
  if (!rawTs) return '';
  const s = String(rawTs).trim();

  // Already DD/MM/YYYY or DD/MM/YYYY HH:MM:SS
  const dmyMatch = s.match(/^(\d{2}\/\d{2}\/\d{4})(?:\s+(.*))?$/);
  if (dmyMatch) {
    return dmyMatch[2] ? `${dmyMatch[1]} ${dmyMatch[2]}` : dmyMatch[1];
  }

  // ISO / SQL format: YYYY-MM-DD HH:MM:SS
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](.*))?$/);
  if (isoMatch) {
    const dmy = `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;
    return isoMatch[4] ? `${dmy} ${isoMatch[4]}` : dmy;
  }

  // Time-only HH:MM fallback using current date in DD/MM/YYYY
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = now.getFullYear();
  return `${dd}/${mm}/${yyyy} ${s}`;
}

function downloadExcel() {
  if (!lastData || !lastData.history.length || typeof XLSX === 'undefined') { downloadCsv(); return; }
  const keys = lastData.channels.map(c => c.key);
  const rows = lastData.history.map(h => ({
    timestamp: formatDateDmy(h.timestamp || h.t),
    ...Object.fromEntries(keys.map(k => [k, h[k]])),
    threshold: h.threshold ?? lastData.threshold ?? '',
  }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Readings');
  XLSX.writeFile(wb, `${lastData.device_id}-readings-24h.xlsx`);
}

function switchView(view) {
  ['readings', 'device', 'reports'].forEach(v => el('view-' + v).hidden = (v !== view));
  document.querySelectorAll('.tabs [data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === view));
}


function parseMinutesSinceMidnight(tStr) {
  if (!tStr) return null;
  const s = String(tStr).trim();
  const timeMatch = s.match(/(\d{1,2}):(\d{2})/);
  if (!timeMatch) return null;
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    return null;
  }
  return hour * 60 + minute;
}
function formatMinutesAsHm(mins) {
  const m = Math.max(0, Math.min(1439, Math.round(Number(mins))));
  const hh = String(Math.floor(m / 60)).padStart(2, '0');
  const mm = String(m % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}


function build24HourSeries(history, keys, bucketMinutes = 5) {
  const bucketsByKey = keys.map(() => new Map());

  if (Array.isArray(history)) {
    history.forEach(row => {
      if (!row) return;
      const mins = parseMinutesSinceMidnight(row.t);
      if (mins === null) return;

      const bucketKey = bucketMinutes > 1
        ? Math.floor(mins / bucketMinutes) * bucketMinutes
        : mins;

      keys.forEach((key, index) => {
        const value = Number(row[key]);
        if (!Number.isFinite(value)) return;
        const map = bucketsByKey[index];
        const prev = map.get(bucketKey) || { sum: 0, count: 0, x: bucketKey };
        prev.sum += value;
        prev.count += 1;
        map.set(bucketKey, prev);
      });
    });
  }

  const datasets = keys.map((key, index) => {
    const points = Array.from(bucketsByKey[index].values())
      .sort((a, b) => a.x - b.x)
      .map(b => ({ x: b.x, y: Number((b.sum / b.count).toFixed(1)) }));

    return {
      label: key,
      data: points,
      spanGaps: false,
      tension: 0.3,
      pointRadius: points.length <= 3 ? 4 : 0,
      pointHoverRadius: 5
    };
  });

  return { datasets };
}

function evenHourTicks(axis) {
  axis.ticks = Array.from({ length: 12 }, (_, i) => ({ value: i * 120 }));
}

function formatEvenHourTick(val) {
  const mins = Number(val);
  if (!Number.isFinite(mins) || mins % 120 !== 0) return '';
  const hour = mins / 120;
  if (hour < 0 || hour > 22) return '';
  return `${String(hour).padStart(2, '0')}:00`;
}

function buildHourTicks(axis) {
  axis.ticks = Array.from({ length: 24 }, (_, hour) => ({
    value: hour * 60,
    label: `${String(hour).padStart(2, '0')}:00`
  }));
}

function formatHourTick(val) {
  const mins = Number(val);
  if (!Number.isFinite(mins) || mins < 0 || mins > 1439) return '';
  if (mins % 60 !== 0) return '';
  const hour = mins / 60;
  // Show every 2nd hour so labels stay readable without crowding
  if (hour % 2 !== 0) return '';
  return `${String(hour).padStart(2, '0')}:00`;
}



/* Selected date range and threshold controls */
function bindHistoryControls(d) {
  const range = el('history-range');
  const custom = el('custom-history-range');
  const message = el('history-message');
  const input = el('graph-threshold');
  const button = el('graph-threshold-save');
  range.onchange = () => {
    selectedHistoryRange = range.value;
    custom.style.display = range.value === 'custom' ? 'grid' : 'none';
    historyDraft = range.value === 'custom';
    if (historyDraft) {
      ++historyRequestId;
      historyBusy = false;
      selectedHistoryData = null;
      if (chart) { chart.destroy(); chart = null; }
      message.textContent = 'Select dates and click Apply date range.';
    } else loadSelectedHistory(d);
  };
  for (const id of ['history-start', 'history-end']) {
    el(id).oninput = () => { historyDraft = true; };
  }
  el('apply-history-range').onclick = () => {
    const start = el('history-start').value;
    const end = el('history-end').value;
    const days = (Date.parse(end) - Date.parse(start)) / 86400000 + 1;
    if (!start || !end || days < 1 || days > 90 || end > localDateString(new Date())) {
      message.textContent = 'Select a valid date range of 1 to 90 days, ending no later than today.';
      return;
    }
    historyStartDate = start;
    historyEndDate = end;
    historyDraft = false;
    loadSelectedHistory(d);
  };
  input.oninput = () => { input.dataset.dirty = 'true'; };
  input.onblur = () => { if (input.dataset.dirty === 'true') historyDraft = true; };
  button.onclick = async () => {
    const threshold = Number(input.value);
    if (!Number.isInteger(threshold) || threshold < 1 || threshold > 250) {
      message.textContent = 'Enter a whole-number threshold from 1 to 250°C.';
      return;
    }
    thresholdBusy = true;
    button.disabled = true;
    button.textContent = 'Saving...';
    try {
      const response = await fetch('/api/threshold', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: d.device_id, threshold })
      });
      const result = await response.json();
      if (!response.ok || result.status !== 'success') throw new Error(result.message || 'Threshold update failed');
      d.threshold = result.threshold;
      if (lastData?.device_id === d.device_id) lastData.threshold = result.threshold;
      input.dataset.dirty = 'false';
      historyDraft = selectedHistoryRange === 'custom' && (el('history-start')?.value !== historyStartDate || el('history-end')?.value !== historyEndDate);
      if (selectedHistoryData?.device_id === d.device_id && dialogOpen && el('graph-threshold') === input) {
        selectedHistoryData.threshold = result.threshold;
        drawRangeChart(d, selectedHistoryData);
      }
      message.textContent = `Threshold updated to ${result.threshold}°C`;
      await load();
    } catch (error) { message.textContent = error.message; }
    finally { thresholdBusy = false; button.disabled = false; button.textContent = 'Set threshold'; }
  };
}

async function loadSelectedHistory(d) {
  const message = el('history-message');
  if (!message) return;
  const requestId = ++historyRequestId;
  const dates = getHistoryDates();
  selectedHistoryData = null;
  if (chart) { chart.destroy(); chart = null; }
  if (!dates.start || !dates.end) { historyBusy = false; message.textContent = 'Select both dates and click Apply.'; return; }
  historyBusy = true;
  message.textContent = 'Loading temperature history...';
  try {
    const params = new URLSearchParams({ device: d.device_id, ...dates });
    const response = await fetch(`/api/history?${params}`, { cache: 'no-store' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || result.message || 'Unable to load history');
    if (requestId !== historyRequestId || !dialogOpen || lastData?.device_id !== d.device_id) return;
    selectedHistoryData = result;
    const minutes = historyBucketMinutes(result.days);
    el('history-description').textContent = `${result.start} to ${result.end} · ${minutes === 1440 ? 'Daily' : minutes + '-minute'} trend`;
    message.textContent = result.history?.length ? `${result.history.length.toLocaleString()} readings available` : 'No readings available for the selected dates.';
    drawRangeChart(d, result);
  } catch (error) {
    if (requestId === historyRequestId) message.textContent = error.message;
  } finally { if (requestId === historyRequestId) historyBusy = false; }
}

function historyBucketMinutes(days) {
  return days <= 1 ? 5 : days <= 7 ? 30 : days <= 30 ? 60 : 1440;
}

function drawRangeChart(d, result) {
  const canvas = el('history-chart');
  if (!canvas || typeof Chart === 'undefined') return;
  if (chart) { chart.destroy(); chart = null; }
  const dark = document.documentElement.classList.contains('dark');
  const keys = result.keys || [];
  const days = Number(result.days) || 1;
  const step = historyBucketMinutes(days) * 60000;
  // Use UTC only as a neutral representation of server wall-clock timestamps.
  const parse = t => Date.parse(String(t).replace(' ', 'T') + 'Z');
  const start = parse(result.start + ' 00:00:00');
  const end = parse(result.end + ' 23:59:59');
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 90 * 86400000) return;
  const buckets = keys.map(() => new Map());
  for (const row of result.history || []) {
    const time = parse(row.t);
    if (!Number.isFinite(time) || time < start || time > end) continue;
    const bucket = start + Math.floor((time - start) / step) * step;
    keys.forEach((key, i) => {
      if (row[key] == null || row[key] === '') return;
      const v = Number(row[key]);
      if (!Number.isFinite(v)) return;
      const b = buckets[i].get(bucket) || { sum: 0, count: 0 };
      b.sum += v; b.count++; buckets[i].set(bucket, b);
    });
  }
  const palette = ['#b83280', '#64748b', '#b48a1e', '#2563eb', '#dc2626', '#16a34a', '#0891b2', '#9333ea'];
  const datasets = keys.map((key, i) => {
    const data = [];
    for (let x = start; x <= end; x += step) {
      const b = buckets[i].get(x);
      data.push({ x, y: b ? Number((b.sum / b.count).toFixed(2)) : null });
    }
    const color = palette[i] || `hsl(${(i * 137.508) % 360},65%,50%)`;
    return { label: d.channels.find(c => c.key === key)?.label || key, data, borderColor: color, backgroundColor: color, borderWidth: 1.6, pointRadius: buckets[i].size <= 3 ? 3 : 0, pointHoverRadius: 4, tension: .15, spanGaps: false, fill: false };
  });
  const threshold = result.threshold ?? d.threshold;
  if (threshold != null && Number.isFinite(Number(threshold))) datasets.push({ label: 'Upper limit (current)', data: [{ x: start, y: Number(threshold) }, { x: end, y: Number(threshold) }], borderColor: dark ? '#f3a297' : '#be4d40', borderDash: [6, 5], pointRadius: 0, borderWidth: 1.5 });
  const color = dark ? '#b4adbf' : '#64748b';
  const date = v => new Date(Number(v)).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' });
  const time = v => new Date(Number(v)).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  chart = new Chart(canvas, { type: 'line', data: { datasets }, options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'nearest', axis: 'x', intersect: false }, plugins: { legend: { labels: { color, usePointStyle: true } }, tooltip: { callbacks: { title: items => items.length ? `${date(items[0].parsed.x)} ${time(items[0].parsed.x)}` : '', label: c => `${c.dataset.label}: ${c.parsed.y == null ? 'No reading' : c.parsed.y.toFixed(2) + '°C'}` } } }, scales: { x: { type: 'linear', min: start, max: end, ticks: { stepSize: days === 1 ? 7200000 : Math.ceil(days / 7) * 86400000, maxTicksLimit: 12, maxRotation: 0, color, callback: v => days === 1 ? time(v) : date(v) }, title: { display: true, text: days === 1 ? 'Time' : 'Date', color }, grid: { display: false } }, y: { title: { display: true, text: 'Temperature (°C)', color }, ticks: { color, maxTicksLimit: 6 }, grid: { color: dark ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.06)' } } } } });
}

function downloadRangeExcel() {
  const result = selectedHistoryData;
  const dates = getHistoryDates();
  if (!result || result.device_id !== lastData?.device_id || result.start !== dates.start || result.end !== dates.end || !result.history?.length || (selectedHistoryRange === 'custom' && (el('history-start').value !== dates.start || el('history-end').value !== dates.end))) {
    alert('Apply the selected date range and wait for readings before downloading.'); return;
  }
  const keys = result.keys;
  const rows = result.history.map(row => ({ timestamp: row.t, ...Object.fromEntries(keys.map(k => [k, row[k] ?? ''])), threshold: row.threshold ?? '' }));
  const filename = `${result.device_id}_${result.start}_to_${result.end}`;
  if (typeof XLSX !== 'undefined') {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.json_to_sheet(rows);
    ws['!cols'] = [{ wch: 23 }, ...keys.map(() => ({ wch: 14 })), { wch: 14 }];
    XLSX.utils.book_append_sheet(wb, ws, 'Temperature Readings');
    XLSX.writeFile(wb, filename + '.xlsx'); return;
  }
  const headers = ['timestamp', ...keys, 'threshold'];
  const quote = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const csv = '\ufeff' + [headers.join(','), ...rows.map(r => headers.map(k => quote(r[k])).join(','))].join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = filename + '.csv'; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

(function injectHistoryControlStyles() {
  if (el('history-control-styles')) return;
  const style = document.createElement('style'); style.id = 'history-control-styles';
  style.textContent = `
  .history-controls{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:end;gap:16px;margin:18px 0}
  .history-control-group{display:flex;flex-direction:column;gap:8px;min-width:0}
  .history-control-group label{font-size:12px;font-weight:600;color:#64748b}
  .history-control-group input,.history-control-group select{width:100%;min-width:0;height:42px;padding:8px 12px;box-sizing:border-box;border:1px solid #d1d5db;border-radius:8px;background:#fff;color:#1f2937;font:inherit;font-size:13px}
  .history-input-row{display:flex;align-items:center;gap:8px}.history-input-row input{flex:1}
  .history-action-btn{min-height:42px;padding:10px 16px;border:0;border-radius:8px;background:#86198f;color:#fff;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap}
  .history-action-btn:disabled{opacity:.6;cursor:not-allowed}
  html.dark .history-control-group label{color:#b4adbf}
  html.dark .history-control-group input,html.dark .history-control-group select{background:#1c1a22;border-color:#49434f;color:#f3f4f6;color-scheme:dark}
  @media(max-width:650px){.history-controls{grid-template-columns:1fr;gap:12px}}
  `; document.head.appendChild(style);
})();

function drawChart(d) {
  const canvas = el('history-chart');
  if (!canvas || typeof Chart === 'undefined') return;

  if (chart) {
    chart.destroy();
    chart = null;
  }

  const dark = document.documentElement.classList.contains('dark');
  const keys = d.channels.map(c => c.key);
  const chartData = build24HourSeries(d.history, keys, 5);

  const palette = [
    '#b83280',
    '#64748b',
    '#b48a1e',
    '#2563eb',
    '#dc2626'
  ];

  const values = chartData.datasets.flatMap(dataset =>
    dataset.data
      .map(pt => pt.y)
      .filter(value => typeof value === 'number' && Number.isFinite(value))
  );

  const dmin = values.length ? Math.min(...values) : 15;
  const dmax = values.length ? Math.max(...values) : 50;
  const span = Math.max(dmax - dmin, 10);

  let ymin = Math.floor(dmin - span * 0.2);
  let ymax = Math.ceil(dmax + span * 0.2);

  if (d.threshold != null && Number.isFinite(Number(d.threshold))) {
    const threshold = Number(d.threshold);
    ymax = Math.max(ymax, Math.ceil(threshold + 2));
  }

  const datasets = chartData.datasets.map((dataset, index) => ({
    ...dataset,
    label: d.channels[index]?.label || dataset.label,
    borderColor: palette[index % palette.length],
    backgroundColor: palette[index % palette.length],
    borderWidth: 1.6,
    fill: false
  }));

  if (d.threshold != null && Number.isFinite(Number(d.threshold))) {
    const threshold = Number(d.threshold);
    if (threshold >= ymin && threshold <= ymax) {
      datasets.push({
        label: 'Upper limit',
        data: [
          { x: 0, y: threshold },
          { x: 1439, y: threshold }
        ],
        borderColor: dark
          ? 'rgba(243,162,151,0.65)'
          : 'rgba(190,77,64,0.5)',
        borderDash: [5, 5],
        pointRadius: 0,
        borderWidth: 1.2,
        fill: false,
        spanGaps: false
      });
    }
  }

  chart = new Chart(canvas, {
    type: 'line',
    data: { datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: {
        mode: 'nearest',
        axis: 'x',
        intersect: false
      },
      plugins: {
        legend: {
          labels: {
            color: dark ? '#e2efed' : '#302d37',
            font: { size: 12 },
            usePointStyle: true,
            pointStyle: 'circle'
          }
        },
        tooltip: {
          padding: 8,
          callbacks: {
            title: items => {
              if (!items.length) return '';
              return formatMinutesAsHm(items[0].parsed.x);
            },
            label: context => {
              const value = context.parsed.y;
              return `${context.dataset.label}: ${value == null
                ? 'No reading'
                : Number(value).toFixed(1) + '°C'
                }`;
            }
          }
        }
      },
      scales: {
        x: {
          type: 'linear',
          min: 0,
          max: 1439,
          title: {
            display: true,
            text: 'Time (00:00 – 23:00)',
            color: dark ? '#a8bdc1' : '#71848b'
          },
          afterBuildTicks: buildHourTicks,
          ticks: {
            autoSkip: false,
            maxRotation: 0,
            color: dark ? '#a8bdc1' : '#71848b',
            callback: formatHourTick
          },
          grid: {
            display: false
          }
        },
        y: {
          min: ymin,
          max: ymax,
          title: {
            display: true,
            text: 'Temperature (°C)',
            color: dark ? '#a8bdc1' : '#71848b'
          },
          ticks: {
            maxTicksLimit: 6,
            color: dark ? '#a8bdc1' : '#71848b'
          },
          grid: {
            color: dark
              ? 'rgba(255,255,255,0.06)'
              : 'rgba(0,0,0,0.06)'
          }
        }
      }
    }
  });
}

el('dialog-close').onclick = closeDialog;
el('point-dialog').onclick = e => { if (e.target.id === 'point-dialog') closeDialog(); };
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (dialogOpen) closeDialog();
    closeSettingsCard();
  }
});
el('download').onclick = downloadCsv;
el('report-csv').onclick = downloadCsv;
el('report-xlsx').onclick = downloadExcel;
document.querySelectorAll('.tabs [data-view]').forEach(b => b.onclick = () => switchView(b.dataset.view));
// ============================================
// PERSISTENT DARK / LIGHT THEME
// ============================================

function syncThemeUI() {
    const isDark = document.documentElement
        .classList.contains('dark');

    const themeButton = el('theme-button');

    if (themeButton) {
        themeButton.innerHTML = icon(
            isDark ? 'sun' : 'moon'
        );

        themeButton.setAttribute(
            'aria-label',
            isDark
                ? 'Switch to light mode'
                : 'Switch to dark mode'
        );
    }

    updateCompanyLogo();
    icons();
}

// Change and save theme
el('theme-button').onclick = () => {
    toggleTheme();
    syncThemeUI();
    load();
};

// Restore saved theme on page load
applyTheme(getSavedTheme());
syncThemeUI();

// Synchronize theme across browser tabs
window.addEventListener('storage', event => {
    if (event.key === THEME_KEY) {
        applyTheme(getSavedTheme());
        syncThemeUI();
    }
});
el('mobile-menu').onclick = () => el('sidebar').classList.toggle('open');
if (el('device-select')) el('device-select').onchange = () => load();   // switch device
load();
setInterval(load, 60000);   // refresh every 60s to match the device cadence


(function injectReportDownloadStyles() {

  if (document.getElementById('report-download-styles')) {
    return;
  }

  const style = document.createElement('style');

  style.id = 'report-download-styles';

  style.textContent = `

    .report-download-footer {
      display: flex !important;
      flex-direction: column;
      align-items: stretch !important;
      gap: 16px;
      padding: 18px !important;
      margin-top: 20px;
      margin-bottom: 12px;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      background: #f8fafc;
    }

    .report-download-info {
      display: flex;
      align-items: center;
      gap: 14px;
    }

    .report-file-icon {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 48px;
      height: 48px;
      flex-shrink: 0;
      border-radius: 10px;
      background: #dcfce7;
      color: #15803d;
    }

    .report-file-icon svg {
      width: 25px;
      height: 25px;
    }

    .report-download-text {
      display: flex;
      flex-direction: column;
      gap: 5px;
      min-width: 0;
    }

    .report-download-text strong {
      font-size: 14px;
      font-weight: 700;
      color: #1f2937;
    }

    .report-download-text small {
      font-size: 12px;
      color: #64748b;
      line-height: 1.5;
    }

    .report-download-text span {
      font-size: 11px;
      color: #64748b;
    }

    .report-download-btn {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      width: 100%;
      min-height: 46px;
      padding: 12px 20px;
      border: none;
      border-radius: 9px;
      background: #86198f;
      color: #ffffff;
      font-family: inherit;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      transition: background .2s ease,
                  transform .2s ease,
                  box-shadow .2s ease;
    }

    .report-download-btn svg {
      width: 18px;
      height: 18px;
      transition: transform .2s ease;
    }

    .report-download-btn:hover {
      background: #701a75;
      box-shadow: 0 5px 15px rgba(134,25,143,.25);
      transform: translateY(-1px);
    }

    .report-download-btn:hover svg {
      transform: translateY(2px);
    }

    .report-download-btn:active {
      transform: scale(.98);
    }

    .report-download-btn:focus-visible {
      outline: 2px solid #c084fc;
      outline-offset: 3px;
    }

    /* DARK MODE */

    html.dark .report-download-footer {
      background: #1c1a22;
      border-color: #443e4b;
    }

    html.dark .report-file-icon {
      background: rgba(34,197,94,.12);
      color: #4ade80;
    }

    html.dark .report-download-text strong {
      color: #f3f4f6;
    }

    html.dark .report-download-text small,
    html.dark .report-download-text span {
      color: #b4adbf;
    }

    /* MOBILE RESPONSIVE */

    @media (max-width: 600px) {

      .report-download-footer {
        padding: 14px !important;
        gap: 14px;
      }

      .report-download-btn {
        min-height: 48px;
      }

      .report-file-icon {
        width: 42px;
        height: 42px;
      }

      .report-download-text strong {
        font-size: 13px;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .report-download-btn,
      .report-download-btn svg {
        transition: none;
        transform: none !important;
      }
    }

  `;

  document.head.appendChild(style);

})();

// ======================================================
// TEMPERATURE GRAPH - ZOOM IN, ZOOM OUT, PAN AND RESET
// ======================================================

(function () {
    let viewport = null;
    let activeChart = null;
    let activeCanvas = null;
    let fullMin = 0;
    let fullMax = 0;
    let rangeKey = "";
    let dragging = false;

    function initializeGraphZoom() {
        const canvas = document.getElementById("history-chart");

        if (!canvas || typeof Chart === "undefined") {
            return;
        }

        const currentChart = Chart.getChart(canvas);

        if (!currentChart || !currentChart.scales.x) {
            return;
        }

        if (activeChart === currentChart) {
            return;
        }

        activeChart = currentChart;
        activeCanvas = canvas;

        const xScale = currentChart.scales.x;

        fullMin = xScale.min;
        fullMax = xScale.max;

        if (fullMax <= fullMin) {
            return;
        }

        const newKey = [
            window.DEVICE_ID,
            fullMin,
            fullMax
        ].join("|");

        if (rangeKey !== newKey) {
            viewport = null;
            rangeKey = newKey;
        }

        // Allow Chart.js to calculate ticks dynamically.
        delete currentChart.options.scales.x.ticks.stepSize;

        const fullRange = fullMax - fullMin;

        const minimumRange = Math.min(
            fullRange,
            Math.max(60000, fullRange / 100)
        );

        // ==============================================
        // APPLY GRAPH VIEWPORT
        // ==============================================

        function applyZoom(min, max) {
            const range = Math.min(
                fullRange,
                Math.max(minimumRange, max - min)
            );

            min = Math.max(
                fullMin,
                Math.min(fullMax - range, min)
            );

            max = min + range;

            currentChart.options.scales.x.min = min;
            currentChart.options.scales.x.max = max;

            viewport = {
                min: min,
                max: max
            };

            currentChart.update("none");

            updateZoomStatus();
        }

        // ==============================================
        // ZOOM FUNCTION
        // ==============================================

        function zoomGraph(factor, anchor = 0.5) {
            const scale = currentChart.scales.x;

            const oldRange = scale.max - scale.min;

            const newRange = Math.min(
                fullRange,
                Math.max(minimumRange, oldRange * factor)
            );

            const center = scale.min + oldRange * anchor;

            applyZoom(
                center - newRange * anchor,
                center + newRange * (1 - anchor)
            );
        }

        // ==============================================
        // RESET ZOOM
        // ==============================================

        function resetZoom() {
            applyZoom(fullMin, fullMax);
            viewport = null;
        }

        // ==============================================
        // ZOOM STATUS
        // ==============================================

        function updateZoomStatus() {
            const status = document.getElementById(
                "graph-zoom-status"
            );

            const currentRange =
                currentChart.scales.x.max -
                currentChart.scales.x.min;

            const zoomLevel = fullRange / currentRange;

            if (status) {
                status.textContent =
                    zoomLevel.toFixed(1) + "×";
            }

            const zoomIn = document.getElementById(
                "graph-zoom-in"
            );

            const zoomOut = document.getElementById(
                "graph-zoom-out"
            );

            const reset = document.getElementById(
                "graph-zoom-reset"
            );

            if (zoomIn) {
                zoomIn.disabled =
                    currentRange <= minimumRange + 1;
            }

            if (zoomOut) {
                zoomOut.disabled =
                    currentRange >= fullRange - 1;
            }

            if (reset) {
                reset.disabled =
                    currentRange >= fullRange - 1;
            }
        }

        // ==============================================
        // CREATE ZOOM TOOLBAR
        // ==============================================

        let toolbar = document.getElementById(
            "graph-zoom-toolbar"
        );

        if (!toolbar) {
            toolbar = document.createElement("div");

            toolbar.id = "graph-zoom-toolbar";

            toolbar.innerHTML = `
                <div class="graph-zoom-controls">

                    <button
                        type="button"
                        id="graph-zoom-in"
                        title="Zoom In"
                    >
                        <i data-lucide="zoom-in"></i>
                        Zoom In
                    </button>

                    <button
                        type="button"
                        id="graph-zoom-out"
                        title="Zoom Out"
                    >
                        <i data-lucide="zoom-out"></i>
                        Zoom Out
                    </button>

                    <button
                        type="button"
                        id="graph-zoom-reset"
                        title="Reset Zoom"
                    >
                        <i data-lucide="rotate-ccw"></i>
                        Reset
                    </button>

                    <span id="graph-zoom-status">
                        1.0×
                    </span>

                </div>

                <div class="graph-zoom-hint">
                    Ctrl + Scroll to zoom ·
                    Drag to move ·
                    Pinch on mobile
                </div>
            `;

            canvas.parentElement.before(toolbar);
        }

        document.getElementById(
            "graph-zoom-in"
        ).onclick = function () {
            zoomGraph(0.65);
        };

        document.getElementById(
            "graph-zoom-out"
        ).onclick = function () {
            zoomGraph(1 / 0.65);
        };

        document.getElementById(
            "graph-zoom-reset"
        ).onclick = resetZoom;

        // ==============================================
        // MOUSE WHEEL ZOOM
        // ==============================================

        function getAnchor(clientX) {
            const rect = canvas.getBoundingClientRect();

            const area = currentChart.chartArea;

            const position =
                clientX - rect.left - area.left;

            const width = Math.max(
                1,
                area.right - area.left
            );

            return Math.max(
                0,
                Math.min(1, position / width)
            );
        }

        canvas.onwheel = function (event) {
            if (!event.ctrlKey) {
                return;
            }

            event.preventDefault();

            const factor =
                event.deltaY < 0 ? 0.8 : 1.25;

            zoomGraph(
                factor,
                getAnchor(event.clientX)
            );
        };

        // ==============================================
        // DRAG AND MOBILE PINCH ZOOM
        // ==============================================

        const pointers = new Map();

        canvas.style.touchAction = "none";
        canvas.style.cursor = "grab";

        canvas.onpointerdown = function (event) {
            if (
                event.pointerType === "mouse" &&
                event.button !== 0
            ) {
                return;
            }

            pointers.set(event.pointerId, {
                x: event.clientX,
                y: event.clientY
            });

            canvas.setPointerCapture(event.pointerId);

            dragging = true;

            canvas.style.cursor = "grabbing";
        };

        canvas.onpointermove = function (event) {
            if (!pointers.has(event.pointerId)) {
                return;
            }

            const previous = Array.from(
                pointers.values()
            );

            const oldPosition = pointers.get(
                event.pointerId
            );

            pointers.set(event.pointerId, {
                x: event.clientX,
                y: event.clientY
            });

            const current = Array.from(
                pointers.values()
            );

            // Two-finger mobile pinch zoom.
            if (current.length === 2) {
                const oldDistance = Math.hypot(
                    previous[0].x - previous[1].x,
                    previous[0].y - previous[1].y
                );

                const newDistance = Math.hypot(
                    current[0].x - current[1].x,
                    current[0].y - current[1].y
                );

                if (
                    oldDistance > 5 &&
                    newDistance > 5
                ) {
                    const centerX =
                        (current[0].x + current[1].x) / 2;

                    zoomGraph(
                        oldDistance / newDistance,
                        getAnchor(centerX)
                    );
                }

                return;
            }

            // Single-pointer horizontal graph movement.
            if (current.length === 1) {
                const scale = currentChart.scales.x;

                const chartWidth = Math.max(
                    1,
                    currentChart.chartArea.right -
                    currentChart.chartArea.left
                );

                const difference =
                    oldPosition.x - event.clientX;

                const timeDifference =
                    difference *
                    (scale.max - scale.min) /
                    chartWidth;

                applyZoom(
                    scale.min + timeDifference,
                    scale.max + timeDifference
                );
            }
        };

        function stopDragging(event) {
            pointers.delete(event.pointerId);

            dragging = pointers.size > 0;

            if (!dragging) {
                canvas.style.cursor = "grab";
            }
        }

        canvas.onpointerup = stopDragging;
        canvas.onpointercancel = stopDragging;
        canvas.onlostpointercapture = stopDragging;

        // Double-click to reset the graph.
        canvas.ondblclick = resetZoom;

        // Restore zoom after automatic data refresh.
        if (viewport) {
            applyZoom(viewport.min, viewport.max);
        } else {
            updateZoomStatus();
        }

        window.lucide?.createIcons();
    }

    // ==================================================
    // RESPONSIVE ZOOM TOOLBAR STYLING
    // ==================================================

    function addZoomStyles() {
        if (document.getElementById("graph-zoom-styles")) {
            return;
        }

        const style = document.createElement("style");

        style.id = "graph-zoom-styles";

        style.textContent = `
            #graph-zoom-toolbar {
                width: 100%;
                margin: 12px 0;
                box-sizing: border-box;
            }

            .graph-zoom-controls {
                display: flex;
                align-items: center;
                justify-content: flex-end;
                flex-wrap: wrap;
                gap: 8px;
            }

            .graph-zoom-controls button {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
                padding: 8px 12px;
                min-height: 36px;
                border: 1px solid var(--border, #d1d5db);
                border-radius: 8px;
                background: var(--surface, #ffffff);
                color: var(--text, #1f2937);
                font-family: inherit;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
                transition: border-color 0.2s ease;
            }

            .graph-zoom-controls button:hover {
                border-color: var(--accent, #a855f7);
            }

            .graph-zoom-controls button:disabled {
                opacity: 0.45;
                cursor: default;
            }

            .graph-zoom-controls button svg {
                width: 16px;
                height: 16px;
            }

            #graph-zoom-status {
                min-width: 44px;
                text-align: center;
                font-size: 12px;
                font-weight: 600;
                color: var(--muted, #64748b);
            }

            .graph-zoom-hint {
                margin-top: 8px;
                text-align: right;
                font-size: 11px;
                color: var(--muted, #64748b);
            }

            html.dark .graph-zoom-controls button {
                background: #25232c;
                border-color: #443e4b;
                color: #f3f4f6;
            }

            html.dark .graph-zoom-controls button:hover {
                border-color: #dfa1d5;
            }

            @media (max-width: 600px) {
                .graph-zoom-controls {
                    justify-content: center;
                    gap: 6px;
                }

                .graph-zoom-controls button {
                    padding: 7px 9px;
                    font-size: 11px;
                }

                .graph-zoom-hint {
                    text-align: center;
                    line-height: 1.5;
                }
            }
        `;

        document.head.appendChild(style);
    }

    // ==================================================
    // INITIALIZE AND MONITOR GRAPH REFRESH
    // ==================================================

    addZoomStyles();

    initializeGraphZoom();

    setInterval(function () {
        const dialog = document.getElementById(
            "point-dialog"
        );

        if (!dialog || dialog.hidden) {
            viewport = null;
            activeChart = null;
            activeCanvas = null;
            dragging = false;
            return;
        }

        if (
            dragging &&
            activeCanvas &&
            !activeCanvas.isConnected
        ) {
            dragging = false;
        }

        if (!dragging) {
            initializeGraphZoom();
        }
    }, 300);

})();
