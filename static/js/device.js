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
const seenDevices = new Set();

function formatCsvTimestamp(t) {
  if (!t) return '';
  const str = String(t).trim();

  // Case 1: already "HH:mm" or "HH:mm:ss" (like "10:53")
  const timeOnly = str.match(/^(\d{2}:\d{2})(?::\d{2})?$/);
  if (timeOnly) {
    const refDate = lastData?.last_update
      ? formatCsvTimestamp(lastData.last_update).split(' ')[0]
      : '23/11/2026';
    return `${refDate} ${timeOnly[1]}`;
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
        if (k && !['device_id', 'device_name', 'id', 'channels_count', 'device_type', 'reporting', 'high_count', 'missing_count', 'last_update'].includes(k)) {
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
  const deviceList = Array.from(seenDevices).filter(Boolean);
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

  const list = Array.from(map.values());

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
const live = !waiting && isRecent(d.last_update);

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



const currentDevObj = (Array.isArray(d.company_devices) ? d.company_devices : [])
  .find(item => item.device_id === d.device_id) || {
    device_id: d.device_id,
    device_type: d.device_type,
    channels_count: d.channels_count,
    reporting: reporting,
    high_count: high,
    missing_count: missing,
    last_update: d.last_update
  };

const allDevs = [currentDevObj];

if (el('scope-count')) {
  el('scope-count').textContent = `Showing data for ${d.device_id} · click card to inspect all channels`;
}


  

  el('panel-card').innerHTML = allDevs.map(dev => {
    const devId = dev.device_id || dev.device_name || d.device_id || 'Unknown';
    const chCount = Number(dev.channels_count || dev.device_type || 4);
    const reporting = Number(dev.reporting ?? 0);
    const highCnt = Number(dev.high_count ?? 0);
    const missingCnt = Number(dev.missing_count ?? 0);

    const devOverall = highCnt ? 'high' : (missingCnt ? 'missing' : 'normal');
    const devOverallText = highCnt ? 'Temperature above limit' : (missingCnt ? 'No recent reading' : 'Within limits');
    const devAction = highCnt ? 'Needs inspection' : (missingCnt ? 'Check connection' : 'No active alerts');
    const devAccent = devOverall === 'high' ? 'var(--red)' : devOverall === 'missing' ? 'var(--amber)' : 'var(--accent)';

    return `<section class="card" data-device="${devId}" style="border-left:3px solid ${devAccent};margin-bottom:14px">
       <div class="panel-summary">
         <small>${d.company_name || 'Electrical panel'} · ${chCount}-channel</small>
         <h3>${devId}</h3>
         <div class="${stateClass(devOverall)}" style="font-weight:600;margin-bottom:4px">${devOverallText}</div>
         <div class="panel-facts-row"><span>${chCount} temperature points</span><span>1 Thermidity unit</span></div>
         <div class="panel-facts-row"><span>${reporting} of ${chCount} readings available</span><span>${devAction}</span></div>
         <a class="text-link" style="display:inline-block;margin-top:13px">View named points →</a>
       </div>
     </section>`;
  }).join('');

  el('panel-card').querySelectorAll('section.card').forEach(card => {
    card.onclick = async () => {
      const targetDev = card.dataset.device;
      const sel = el('device-select');
      if (targetDev && sel && sel.value !== targetDev) {
        if (![...sel.options].some(o => o.value === targetDev)) {
          sel.innerHTML += `<option value="${targetDev}">${targetDev}</option>`;
        }
        sel.value = targetDev;
        await load();
      }
      openDialog();
    };
  });

  // Device tab: row for each device (WTSF0C011 & WTSF0C012)
  el('device-rows').innerHTML = allDevs.map(dev => {
    const devRecent = isRecent(dev.last_update);
    const chLabel = `${dev.channels_count}-channel`;
    return `<tr>
      <td><strong>${dev.device_id}</strong><small>${dev.device_type || dev.channels_count}P · ${chLabel}</small></td>
      <td class="${devRecent ? 'good' : 'warning'}">${devRecent ? 'Receiving' : 'No recent data'}</td>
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
  if (dialogOpen && !editingChannel) buildDialog(d);   // keep an open dialog live on refresh
  icons();
  renderSidebarDevices(d, allDevs);
}

let dialogOpen = false;
function openDialog() { if (!lastData) return; dialogOpen = true; el('point-dialog').hidden = false; buildDialog(lastData); }
function closeDialog() { dialogOpen = false; editingChannel = null; el('point-dialog').hidden = true; envCharts.forEach(c => c.destroy()); envCharts = []; if (chart) { chart.destroy(); chart = null; } }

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

function showDialogHistory(d) { el('dialog-history').hidden = false; drawChart(d); el('dialog-history').scrollIntoView({ behavior: 'smooth' }); }

function buildDialog(d) {
  const readTime = d.last_update ? d.last_update.slice(11, 16) : '—';
  el('dialog-title').textContent = `Live device / ${d.device_id}`;
  const conn = `<div class="conn-head"><h4>Panel connections</h4><a class="text-link" data-goto="device">Unit details →</a></div>` +
    d.channels.map(c => pointTile(c, d, readTime)).join('');
  el('dialog-body').innerHTML =
    `<p class="dialog-intro">${d.channels_count} configured points · 1 Thermidity unit. </p>` +
    `<div class="dialog-section">${conn}</div>` +
    `<div class="dialog-section" id="dialog-history" hidden><div class="env-head"><div><h3>Temperature history</h3><p>Last 24 hours · 5-minute trend</p></div></div><div class="chart-wrap" style="height:260px"><canvas id="history-chart"></canvas></div></div>` +
    `<div class="dialog-section">${envSectionHtml(d.environment || { fitted: false })}</div>` +
    `<div class="dialog-footer"><a class="text-link" id="env-trends">View environmental trends →</a><a class="text-link" id="dl-report">Download this panel's Excel report ↓</a></div>`;
  el('dialog-body').querySelector('[data-goto="device"]').onclick = () => { closeDialog(); switchView('device'); };
  el('dialog-body').querySelectorAll('.view-history').forEach(a => a.onclick = () => showDialogHistory(d));
  el('dialog-body').querySelectorAll('.ch-edit-btn').forEach(btn => {
    btn.onclick = () => {
      const c = d.channels.find(x => x.key === btn.dataset.key);
      if (c) startChannelEdit(d, c, btn.closest('.point-row'));
    };
  });
  el('env-trends').onclick = () => showDialogHistory(d);
  el('dl-report').onclick = downloadExcel;

  const env = d.environment || { fitted: false };
  if (env.fitted) {
    drawEnvDetailChart(env, activeEnvMetric);
    el('dialog-body').querySelectorAll('#env-metric-tabs .env-tab').forEach(btn => {
      btn.onclick = () => drawEnvDetailChart(env, btn.dataset.metric);
    });
  }

  icons();
}
let envDetailChart = null;
let activeEnvMetric = 'temp';

function calcMagnusDewPoint(tempC, rhPct) {
  const t = Number(tempC);
  const rh = Number(rhPct);
  if (!Number.isFinite(t) || !Number.isFinite(rh) || rh <= 0 || rh > 100) return null;
  const gamma = Math.log(rh / 100) + (17.625 * t) / (243.04 + t);
  const td = (243.04 * gamma) / (17.625 - gamma);
  return Number.isFinite(td) ? Number(td.toFixed(1)) : null;
}

function envSectionHtml(env) {
  const f = v => (v == null || v === '' || !Number.isFinite(Number(v))) ? '—' : Number(v).toFixed(1);
  const fitted = !!(env && env.fitted);

  const tiles = fitted ? [
    ['Air temperature', f(env.temperature), '°C', `24h low ${f(env.temp_min)} · high ${f(env.temp_max)} °C`],
    ['Humidity', f(env.humidity), '% RH', `24h low ${f(env.rh_min)} · high ${f(env.rh_max)} % RH`],
    ['Dew point · calculated', f(env.dew_point), '°C', `24h low ${f(env.dew_min)} · high ${f(env.dew_max)} °C`],
  ] : [
    ['Air temperature', '—', '°C', '24h low — · high —'],
    ['Humidity', '—', '% RH', '24h low — · high —'],
    ['Dew point · calculated', '—', '°C', '24h low — · high —'],
  ];

  const note = fitted
    ? 'Outside-air dew point is not an internal-panel condensation warning. Separate tabs avoid mixing % RH with °C.'
    : 'No external probe fitted on this device yet. Values appear here when an AM2305B starts reporting.';

  const tabsHtml = fitted ? `
    <div id="env-metric-tabs" style="display:inline-flex;gap:4px;padding:4px;border:1px solid var(--border);border-radius:10px;margin:16px 0 12px;background:var(--surface-2,rgba(128,128,128,.06))">
      <button type="button" class="env-tab" data-metric="temp" style="padding:6px 12px;border:none;border-radius:7px;cursor:pointer;font-size:13px;font-weight:600">Temperature °C</button>
      <button type="button" class="env-tab" data-metric="rh" style="padding:6px 12px;border:none;border-radius:7px;cursor:pointer;font-size:13px;font-weight:600">Humidity % RH</button>
      <button type="button" class="env-tab" data-metric="dew" style="padding:6px 12px;border:none;border-radius:7px;cursor:pointer;font-size:13px;font-weight:600">Dew point °C</button>
    </div>
    <div style="height:220px;margin-bottom:8px"><canvas id="env-detail-chart"></canvas></div>
  ` : '';

  return `<div class="env-head"><div><h3>Air around this panel</h3><p>External AM2305B · paired temperature and humidity; dew point derived</p></div></div>` +
    `<div class="panel-grid">${tiles.map(([l, v, u, s]) =>
      `<div class="point-tile"><small>${l}</small><strong>${v} <span>${u}</span></strong><small class="fleet-note" style="display:block;margin-top:10px">${s}</small></div>`).join('')}</div>` +
    tabsHtml +
    `<p class="fleet-note" style="margin-top:10px">${note}</p>`;
}
function drawEnvDetailChart(env, metric = 'temp') {
  const canvas = el('env-detail-chart');
  if (!canvas || typeof Chart === 'undefined') return;
  if (envDetailChart) {
    envDetailChart.destroy();
    envDetailChart = null;
  }

  activeEnvMetric = metric;
  const dark = document.documentElement.classList.contains('dark');

  document.querySelectorAll('#env-metric-tabs .env-tab').forEach(btn => {
    const active = btn.dataset.metric === metric;
    btn.style.background = active ? 'var(--accent, #7e22ce)' : 'transparent';
    btn.style.color = active ? '#fff' : (dark ? '#cbd5e1' : '#475569');
  });

  const hist = Array.isArray(env && env.history) ? env.history : [];
  const meta = {
    temp: { label: 'Air temperature · °C', unit: '°C', color: '#7e22ce', fill: 'rgba(126, 34, 206, 0.08)', pick: h => h.temp ?? h.temperature ?? null },
    rh:   { label: 'Humidity · % RH',       unit: '% RH', color: '#475569', fill: 'rgba(71, 85, 105, 0.08)', pick: h => h.rh ?? h.humidity ?? null },
    dew:  {
      label: 'Dew point · °C',
      unit: '°C',
      color: '#b45309',
      fill: 'rgba(180, 83, 9, 0.08)',
      pick: h => h.dew ?? h.dew_point ?? calcMagnusDewPoint(h.temp ?? h.temperature, h.rh ?? h.humidity),
    },
  }[metric] || { label: 'Air temperature · °C', unit: '°C', color: '#7e22ce', fill: 'rgba(126, 34, 206, 0.08)', pick: h => h.temp ?? null };

  const bucketMap = new Map();
  hist.forEach(h => {
    const mins = parseMinutesSinceMidnight(h.t);
    const rawVal = meta.pick(h);
    const val = (rawVal !== null && rawVal !== undefined && rawVal !== '' && Number.isFinite(Number(rawVal)))
      ? Number(rawVal)
      : null;
    if (mins === null || val === null) return;
    const bucketKey = Math.floor(mins / 5) * 5;
    const prev = bucketMap.get(bucketKey) || { sum: 0, count: 0, x: bucketKey };
    prev.sum += val;
    prev.count += 1;
    bucketMap.set(bucketKey, prev);
  });

  const points = Array.from(bucketMap.values())
    .sort((a, b) => a.x - b.x)
    .map(b => ({ x: b.x, y: Number((b.sum / b.count).toFixed(1)) }));

  const validVals = points.map(p => p.y);
  const vmin = validVals.length ? Math.min(...validVals) : 0;
  const vmax = validVals.length ? Math.max(...validVals) : 100;
  const span = Math.max(vmax - vmin, metric === 'rh' ? 10 : 1);
  const pad = span * 0.15;

  envDetailChart = new Chart(canvas, {
    type: 'line',
    data: {
      datasets: [{
        label: meta.label,
        data: points,
        borderColor: meta.color,
        backgroundColor: meta.fill,
        borderWidth: 1.8,
        pointRadius: points.length <= 3 ? 4 : 0,
        pointHoverRadius: 5,
        spanGaps: false,
        tension: 0.3,
        fill: true,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'nearest', axis: 'x', intersect: false },
      plugins: {
        legend: {
          labels: {
            color: dark ? '#e2efed' : '#302d37',
            font: { size: 12 },
          },
        },
        tooltip: {
          padding: 8,
          callbacks: {
            title: items => {
              if (!items.length) return '';
              return formatMinutesAsHm(items[0].parsed.x);
            },
            label: ctx => `${ctx.dataset.label}: ${ctx.parsed.y == null ? 'No reading' : `${Number(ctx.parsed.y).toFixed(1)} ${meta.unit}`}`,
          },
        },
      },
      scales: {
        x: {
          type: 'linear',
          min: 0,
          max: 1439,
          afterBuildTicks: buildHourTicks,
          ticks: {
            autoSkip: false,
            maxRotation: 0,
            color: dark ? '#a8bdc1' : '#71848b',
            callback: formatHourTick,
          },
          grid: { display: false },
        },
        y: {
          min: Number((vmin - pad).toFixed(1)),
          max: Number((vmax + pad).toFixed(1)),
          ticks: { maxTicksLimit: 6, color: dark ? '#a8bdc1' : '#71848b' },
          grid: { color: dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)' },
        },
      },
    },
  });
}

function drawEmptyEnvCharts() {
  envCharts.forEach(c => c.destroy());
  envCharts = [];
  if (typeof Chart === 'undefined') return;
  const dark = document.documentElement.classList.contains('dark');
  const muted = dark ? 'rgba(168,189,193,.35)' : 'rgba(113,132,139,.35)';
  const labels = Array.from({ length: 24 }, (_, i) => i);
  document.querySelectorAll('.env-spark').forEach(cv => {
    envCharts.push(new Chart(cv, {
      type: 'line',
      data: { labels, datasets: [{ data: labels.map(() => 0.5), borderColor: muted, borderWidth: 1.5, borderDash: [4, 4], pointRadius: 0 }] },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: { x: { display: false }, y: { display: false, min: 0, max: 1 } },
      },
    }));
  });
}

function drawEnvCharts(env) {
  envCharts.forEach(c => c.destroy());
  envCharts = [];
  if (typeof Chart === 'undefined' || !env.history || !env.history.length) return;
  const dark = document.documentElement.classList.contains('dark');
  const spec = { temp: '#c0398f', rh: dark ? '#9fb0bd' : '#7a8894', dew: '#c9a23f' };
  const labels = env.history.map(h => h.t);
  document.querySelectorAll('.env-spark').forEach(cv => {
    const m = cv.dataset.metric;
    envCharts.push(new Chart(cv, {
      type: 'line',
      data: { labels, datasets: [{ data: env.history.map(h => h[m]), borderColor: spec[m], borderWidth: 2, pointRadius: 0, tension: .3, spanGaps: true }] },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        plugins: { legend: { display: false }, tooltip: { enabled: false } },
        scales: {
          x: { display: false },
          y: { ticks: { maxTicksLimit: 3, color: dark ? '#a8bdc1' : '#71848b', font: { size: 10 } }, grid: { display: false } },
        },
      },
    }));
  });
}

function isRecent(ts) {
  if (!ts) return false;
  const t = new Date(ts.replace(' ', 'T')).getTime();
  return !isNaN(t) && (Date.now() - t) < 10 * 60 * 1000;   // within 10 min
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
              return `${context.dataset.label}: ${
                value == null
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
el('theme-button').onclick = () => {
    const dk = document.documentElement.classList.toggle('dark');

    el('theme-button').innerHTML = icon(dk ? 'sun' : 'moon');

    updateCompanyLogo();

    icons();
    load();
};el('mobile-menu').onclick = () => el('sidebar').classList.toggle('open');
if (el('device-select')) el('device-select').onchange = () => load();   // switch device
load();
setInterval(load, 60000);   // refresh every 60s to match the device cadence
