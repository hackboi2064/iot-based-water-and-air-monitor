/**
 * script.js — IoT Air & Water Quality Monitoring System
 * =======================================================
 * Handles:
 *  1. CSV loading via PapaParse
 *  2. Live simulation (1-second tick, sequential rows)
 *  3. Real-time Chart.js updates (rolling 20-point window)
 *  4. Dynamic status indicators (threshold logic)
 *  5. Live activity table (newest-on-top, max 20 rows)
 *  6. Dashboard stats (records processed, health score)
 *  7. Login / logout page routing
 *  8. Live clock + session uptime
 * =======================================================
 */

'use strict';

/* ──────────────────────────────────────────────────────────
   CONFIGURATION
────────────────────────────────────────────────────────── */

const CONFIG = {
  CSV_PATH:       'sensor_data.csv',  // path to the CSV file
  TICK_INTERVAL:  1000,               // ms between data updates
  CHART_WINDOW:   20,                 // number of points shown in charts
  TABLE_MAX_ROWS: 20,                 // max rows in activity table

  /** Thresholds for each sensor — determines badge + colour */
  thresholds: {
    temperature: [
      { max: 30,  status: 'normal',   label: 'Normal'   },
      { max: 35,  status: 'warning',  label: 'Warning'  },
      { max: Infinity, status: 'critical', label: 'Critical' },
    ],
    humidity: [
      { max: 70,  status: 'normal',   label: 'Normal'   },
      { max: 85,  status: 'warning',  label: 'Warning'  },
      { max: Infinity, status: 'critical', label: 'Critical' },
    ],
    aqi: [
      { max: 50,  status: 'good',     label: 'Good'     },
      { max: 100, status: 'moderate', label: 'Moderate' },
      { max: 200, status: 'poor',     label: 'Poor'     },
      { max: Infinity, status: 'dangerous', label: 'Danger'  },
    ],
    co2: [
      { max: 999,  status: 'normal',   label: 'Normal'   },
      { max: 1800, status: 'warning',  label: 'Warning'  },
      { max: Infinity, status: 'critical', label: 'Critical' },
    ],
    pm25: [
      { max: 35,  status: 'good',     label: 'Good'     },
      { max: 75,  status: 'moderate', label: 'Moderate' },
      { max: 150, status: 'poor',     label: 'Poor'     },
      { max: Infinity, status: 'dangerous', label: 'Danger'  },
    ],
    ph: [
      { min: 6.5, max: 8.5, status: 'normal',  label: 'Normal'  },  // custom range check
      { max: Infinity,      status: 'warning', label: 'Warning' },
    ],
    turbidity: [
      { max: 10,  status: 'normal',   label: 'Clear'    },
      { max: 25,  status: 'warning',  label: 'Cloudy'   },
      { max: Infinity, status: 'critical', label: 'Turbid'   },
    ],
    tds: [
      { max: 500, status: 'normal',   label: 'Good'     },
      { max: 900, status: 'warning',  label: 'Warning'  },
      { max: Infinity, status: 'critical', label: 'High TDS' },
    ],
    dissolved_oxygen: [
      { min: 6,   status: 'normal',   label: 'Normal'   },  // custom: high is good
      { min: 4,   status: 'warning',  label: 'Low'      },
      { status: 'critical', label: 'Critical' },
    ],
    water_level: [
      { max: 30,  status: 'critical', label: 'Low'      },
      { max: 70,  status: 'normal',   label: 'Normal'   },
      { max: 90,  status: 'warning',  label: 'High'     },
      { max: Infinity, status: 'critical', label: 'Overflow' },
    ],
  },

  /** Chart dataset colours (10 sensors, 5 air + 5 water) */
  airColors: {
    temperature:  { border: '#38BDF8', bg: 'rgba(56,189,248,0.1)' },
    humidity:     { border: '#14B8A6', bg: 'rgba(20,184,166,0.1)' },
    aqi:          { border: '#F59E0B', bg: 'rgba(245,158,11,0.08)' },
    co2:          { border: '#A78BFA', bg: 'rgba(167,139,250,0.08)' },
    pm25:         { border: '#F97316', bg: 'rgba(249,115,22,0.08)' },
  },
  waterColors: {
    ph:               { border: '#22C55E', bg: 'rgba(34,197,94,0.08)' },
    turbidity:        { border: '#F59E0B', bg: 'rgba(245,158,11,0.08)' },
    tds:              { border: '#38BDF8', bg: 'rgba(56,189,248,0.08)' },
    dissolved_oxygen: { border: '#14B8A6', bg: 'rgba(20,184,166,0.1)' },
    water_level:      { border: '#A78BFA', bg: 'rgba(167,139,250,0.08)' },
  },
};


/* ──────────────────────────────────────────────────────────
   APPLICATION STATE
────────────────────────────────────────────────────────── */

const State = {
  csvData:        [],    // parsed CSV rows (objects)
  rowIndex:       0,     // current position in CSV
  tickTimer:      null,  // setInterval handle
  clockTimer:     null,
  uptimeTimer:    null,
  sessionStart:   null,
  recordsProcessed: 0,
  airChart:       null,
  waterChart:     null,
};


/* ──────────────────────────────────────────────────────────
   UTILITY HELPERS
────────────────────────────────────────────────────────── */

/** Determine status for a sensor reading using CONFIG.thresholds */
function getStatus(sensorKey, value) {
  const rules = CONFIG.thresholds[sensorKey];
  if (!rules) return { status: 'normal', label: 'Normal' };

  const v = parseFloat(value);

  // Special handling for dissolved_oxygen (higher = better)
  if (sensorKey === 'dissolved_oxygen') {
    if (v >= 6) return { status: 'normal',   label: 'Normal'   };
    if (v >= 4) return { status: 'warning',  label: 'Low'      };
    return             { status: 'critical', label: 'Critical' };
  }

  // Special handling for pH (range-based)
  if (sensorKey === 'ph') {
    if (v >= 6.5 && v <= 8.5) return { status: 'normal',  label: 'Normal'  };
    if (v >= 5.5 && v <= 9.0) return { status: 'warning', label: 'Warning' };
    return                            { status: 'critical', label: 'Critical' };
  }

  // Standard: check each rule's max threshold in order
  for (const rule of rules) {
    if (v <= rule.max) return { status: rule.status, label: rule.label };
  }

  return { status: 'normal', label: 'Normal' };
}

/** Map status string to badge CSS class */
function statusClass(status) {
  const map = {
    normal: 'normal', good: 'good', moderate: 'moderate',
    warning: 'warning', poor: 'poor', critical: 'critical', dangerous: 'dangerous',
  };
  return map[status] || 'normal';
}

/** Map status string to reading CSS class */
function readingClass(status) {
  if (['critical','dangerous','poor'].includes(status)) return 'reading-critical';
  if (['warning','moderate'].includes(status))           return 'reading-warning';
  return 'reading-normal';
}

/** Format a float to N decimal places */
function fmt(v, dec = 1) {
  return parseFloat(v).toFixed(dec);
}

/** Get the last N items of an array */
function last(arr, n) { return arr.slice(-n); }

/** Pad a string with zeros */
function pad(n) { return String(n).padStart(2, '0'); }


/* ──────────────────────────────────────────────────────────
   STATUS LOGIC — compute health score (0–100)
────────────────────────────────────────────────────────── */

/**
 * Calculate an overall system health score from 0–100
 * based on how many sensors are in normal/good status.
 */
function computeHealthScore(row) {
  const sensors = [
    { key: 'temperature',      val: row.temperature      },
    { key: 'humidity',         val: row.humidity         },
    { key: 'aqi',              val: row.aqi              },
    { key: 'co2',              val: row.co2              },
    { key: 'pm25',             val: row.pm25             },
    { key: 'ph',               val: row.ph               },
    { key: 'turbidity',        val: row.turbidity        },
    { key: 'tds',              val: row.tds              },
    { key: 'dissolved_oxygen', val: row.dissolved_oxygen },
    { key: 'water_level',      val: row.water_level      },
  ];

  const weights = { normal: 10, good: 10, moderate: 6, warning: 4, poor: 2, critical: 0, dangerous: 0 };
  const maxScore = sensors.length * 10;
  let score = 0;

  for (const s of sensors) {
    const { status } = getStatus(s.key, s.val);
    score += (weights[status] ?? 0);
  }

  return Math.round((score / maxScore) * 100);
}


/* ──────────────────────────────────────────────────────────
   CSV LOADING (PapaParse)
────────────────────────────────────────────────────────── */

/**
 * HOW THE CSV IS LOADED:
 * We use PapaParse's `Papa.parse()` with `download: true` to
 * fetch the local CSV file via an HTTP request (requires a
 * local server or file:// — works with `python -m http.server`).
 * PapaParse returns an array of objects where keys = column headers.
 * After loading, we call `startSimulation()`.
 */
function loadCSV() {
  updateStreamStatus('loading');

  Papa.parse(CONFIG.CSV_PATH, {
    download: true,     // fetch the file (not a string)
    header:   true,     // use first row as object keys
    dynamicTyping: true,// auto-convert numbers
    skipEmptyLines: true,
    complete: function(results) {
      if (!results.data || results.data.length === 0) {
        console.error('CSV loaded but empty.');
        updateStreamStatus('error');
        return;
      }
      State.csvData = results.data;
      console.log(`CSV loaded: ${State.csvData.length} records.`);
      updateStreamStatus('live');
      startSimulation();
    },
    error: function(err) {
      console.error('CSV load error:', err);
      updateStreamStatus('error');
      // Show a helpful message in the UI
      const el = document.getElementById('stream-label');
      if (el) el.textContent = 'CSV Error — serve via local server';
    }
  });
}


/* ──────────────────────────────────────────────────────────
   LIVE SIMULATION
────────────────────────────────────────────────────────── */

/**
 * HOW THE LIVE SIMULATION WORKS:
 * setInterval() fires every CONFIG.TICK_INTERVAL ms (1 second).
 * Each tick:
 *   1. Gets current row from State.csvData[State.rowIndex]
 *   2. Updates all sensor card readings + badges
 *   3. Pushes new data points onto both charts
 *   4. Prepends a new row to the activity table
 *   5. Increments rowIndex; wraps back to 0 after row 999
 */
function startSimulation() {
  if (State.tickTimer) clearInterval(State.tickTimer);
  State.rowIndex = 0;

  // Immediately show first row, then tick every second
  tick();
  State.tickTimer = setInterval(tick, CONFIG.TICK_INTERVAL);
}

function stopSimulation() {
  if (State.tickTimer) { clearInterval(State.tickTimer); State.tickTimer = null; }
}

function tick() {
  if (State.csvData.length === 0) return;

  const row = State.csvData[State.rowIndex];
  State.rowIndex = (State.rowIndex + 1) % State.csvData.length; // loop
  State.recordsProcessed++;

  // Update everything
  updateSensorCards(row);
  updateCharts(row);
  addTableRow(row);
  updateStats(row);
}


/* ──────────────────────────────────────────────────────────
   SENSOR CARD UPDATES
────────────────────────────────────────────────────────── */

/**
 * Sensor display config: maps card element IDs to CSV keys
 */
const SENSOR_MAP = [
  // Air sensors
  { id: 'card-temp',   key: 'temperature',      unit: '°C',     dec: 1 },
  { id: 'card-hum',    key: 'humidity',          unit: '%',      dec: 1 },
  { id: 'card-aqi',    key: 'aqi',               unit: 'AQI',    dec: 0 },
  { id: 'card-co2',    key: 'co2',               unit: 'ppm',    dec: 0 },
  { id: 'card-pm25',   key: 'pm25',              unit: 'µg/m³',  dec: 1 },
  // Water sensors
  { id: 'card-ph',     key: 'ph',                unit: 'pH',     dec: 2 },
  { id: 'card-turb',   key: 'turbidity',         unit: 'NTU',    dec: 1 },
  { id: 'card-tds',    key: 'tds',               unit: 'ppm',    dec: 0 },
  { id: 'card-do',     key: 'dissolved_oxygen',  unit: 'mg/L',   dec: 2 },
  { id: 'card-wl',     key: 'water_level',       unit: '%',      dec: 1 },
];

function updateSensorCards(row) {
  for (const s of SENSOR_MAP) {
    const card = document.getElementById(s.id);
    if (!card) continue;

    const raw  = row[s.key];
    const disp = fmt(raw, s.dec);
    const { status, label } = getStatus(s.key, raw);

    // Update reading number
    const readingEl = card.querySelector('.sensor-reading');
    if (readingEl) {
      readingEl.childNodes[0].textContent = disp;
      readingEl.className = `sensor-reading ${readingClass(status)}`;
    }

    // Update status badge
    const badgeEl = card.querySelector('.status-badge');
    if (badgeEl) {
      badgeEl.textContent = label;
      badgeEl.className = `status-badge ${statusClass(status)}`;
    }
  }
}


/* ──────────────────────────────────────────────────────────
   CHART UPDATES
────────────────────────────────────────────────────────── */

/**
 * HOW CHARTS ARE UPDATED:
 * Each tick pushes the new value onto each dataset's `data` array
 * and also pushes the timestamp onto `labels`.
 * The oldest entry is shifted off the front to maintain a
 * rolling window of CONFIG.CHART_WINDOW (20) points.
 * `chart.update()` re-renders with smooth animation.
 */
function updateCharts(row) {
  const timeLabel = row.timestamp
    ? String(row.timestamp).slice(11, 16)  // HH:MM from "YYYY-MM-DD HH:MM:SS"
    : '--:--';

  if (State.airChart) {
    const c = State.airChart;
    pushChartPoint(c, timeLabel, [
      row.temperature, row.humidity, row.aqi, row.co2, row.pm25,
    ]);
  }

  if (State.waterChart) {
    const c = State.waterChart;
    pushChartPoint(c, timeLabel, [
      row.ph, row.turbidity, row.tds, row.dissolved_oxygen, row.water_level,
    ]);
  }
}

/** Push one tick of data into a chart, maintaining rolling window */
function pushChartPoint(chart, label, values) {
  const W = CONFIG.CHART_WINDOW;

  // Shift labels
  chart.data.labels.push(label);
  if (chart.data.labels.length > W) chart.data.labels.shift();

  // Shift each dataset
  chart.data.datasets.forEach((ds, i) => {
    ds.data.push(values[i] !== undefined ? values[i] : null);
    if (ds.data.length > W) ds.data.shift();
  });

  chart.update('none'); // 'none' = no animation delay = smooth rolling
}


/* ──────────────────────────────────────────────────────────
   ACTIVITY TABLE
────────────────────────────────────────────────────────── */

/**
 * The 10 sensor rows that appear in the activity log.
 * Each tick adds ONE row (round-robin through this list).
 */
const TABLE_SENSORS = [
  { key: 'temperature',      name: 'Temperature Sensor',   type: 'air',   unit: '°C',    dec: 1 },
  { key: 'humidity',         name: 'Humidity Sensor',       type: 'air',   unit: '%',     dec: 1 },
  { key: 'aqi',              name: 'Air Quality Index',     type: 'air',   unit: 'AQI',   dec: 0 },
  { key: 'co2',              name: 'CO₂ Sensor (MQ-135)',   type: 'air',   unit: 'ppm',   dec: 0 },
  { key: 'pm25',             name: 'Dust / PM2.5',          type: 'air',   unit: 'µg/m³', dec: 1 },
  { key: 'ph',               name: 'pH Sensor',             type: 'water', unit: 'pH',    dec: 2 },
  { key: 'turbidity',        name: 'Turbidity Sensor',      type: 'water', unit: 'NTU',   dec: 1 },
  { key: 'tds',              name: 'TDS Sensor',            type: 'water', unit: 'ppm',   dec: 0 },
  { key: 'dissolved_oxygen', name: 'Dissolved Oxygen',      type: 'water', unit: 'mg/L',  dec: 2 },
  { key: 'water_level',      name: 'Water Level Sensor',    type: 'water', unit: '%',     dec: 1 },
];

let _tableSensorIdx = 0; // cycle through sensors each tick

function addTableRow(row) {
  const tbody = document.getElementById('activity-table-body');
  if (!tbody) return;

  const sensor = TABLE_SENSORS[_tableSensorIdx % TABLE_SENSORS.length];
  _tableSensorIdx++;

  const raw  = row[sensor.key];
  const disp = `${fmt(raw, sensor.dec)} ${sensor.unit}`;
  const { status, label } = getStatus(sensor.key, raw);
  const ts = row.timestamp ? String(row.timestamp).slice(11) : '--';

  const tr = document.createElement('tr');
  tr.className = 'row-new';
  tr.innerHTML = `
    <td class="td-ts">${ts}</td>
    <td>
      <span class="sensor-dot ${sensor.type}"></span>${sensor.name}
    </td>
    <td class="td-reading">${disp}</td>
    <td><span class="status-badge ${statusClass(status)}">${label}</span></td>
  `;

  // Prepend newest row to top
  tbody.insertBefore(tr, tbody.firstChild);

  // Remove oldest rows beyond the max
  while (tbody.rows.length > CONFIG.TABLE_MAX_ROWS) {
    tbody.removeChild(tbody.lastChild);
  }
}


/* ──────────────────────────────────────────────────────────
   DASHBOARD STATS
────────────────────────────────────────────────────────── */

function updateStats(row) {
  // Total records processed
  const recEl = document.getElementById('stat-records');
  if (recEl) recEl.textContent = State.recordsProcessed.toLocaleString();

  // Last updated timestamp
  const luEl = document.getElementById('stat-lastupdated');
  if (luEl) luEl.textContent = row.timestamp ? String(row.timestamp).slice(11) : '--';

  // Health score
  const score = computeHealthScore(row);
  const scoreEl = document.getElementById('stat-health');
  if (scoreEl) scoreEl.textContent = `${score}%`;

  const gradient = score >= 80
    ? 'linear-gradient(90deg, #0d9488, #22c55e)'
    : score >= 50
    ? 'linear-gradient(90deg, #f59e0b, #0d9488)'
    : 'linear-gradient(90deg, #ef4444, #f59e0b)';

  const barEl = document.getElementById('health-bar');
  if (barEl) { barEl.style.width = `${score}%`; barEl.style.background = gradient; }

  // Sync side panel health score + bar
  const barSideEl = document.getElementById('health-bar-side');
  if (barSideEl) { barSideEl.style.width = `${score}%`; barSideEl.style.background = gradient; }
  const scoreSideEl = document.getElementById('health-score-side');
  if (scoreSideEl) scoreSideEl.textContent = `${score}%`;

  // Sync side panel uptime
  const uptimeSideEl = document.getElementById('uptime-side');
  const uptimeMainEl = document.getElementById('uptime-display');
  if (uptimeSideEl && uptimeMainEl) uptimeSideEl.textContent = uptimeMainEl.textContent;

  // Row progress indicator
  const progEl = document.getElementById('stat-rowprog');
  if (progEl) {
    progEl.textContent = `Row ${State.rowIndex} / ${State.csvData.length}`;
  }
}

function updateStreamStatus(state) {
  const el = document.getElementById('stream-label');
  if (!el) return;

  if (state === 'live')    { el.textContent = 'Live';    el.style.color = ''; }
  if (state === 'loading') { el.textContent = 'Loading'; el.style.color = '#f59e0b'; }
  if (state === 'error')   { el.textContent = 'Error';   el.style.color = '#ef4444'; }
}


/* ──────────────────────────────────────────────────────────
   CHART INITIALISATION
────────────────────────────────────────────────────────── */

/**
 * Shared Chart.js options factory (dark themed, live-updating)
 */
function chartOptions(placeholderText) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 0 },   // instant updates for live data
    plugins: {
      legend: {
        position: 'top',
        labels: {
          color: '#8ba3c1',
          font: { family: 'Inter', size: 10 },
          boxWidth: 10,
          padding: 12,
        },
      },
      title: {
        display: false,
      },
      tooltip: {
        backgroundColor: '#162d4e',
        titleColor: '#e2f0ff',
        bodyColor:  '#8ba3c1',
        borderColor: 'rgba(56,189,248,0.2)',
        borderWidth: 1,
        padding: 10,
      },
    },
    scales: {
      x: {
        ticks: {
          color: '#4a6080',
          font: { size: 9, family: 'JetBrains Mono, monospace' },
          maxRotation: 0,
          maxTicksLimit: 8,
        },
        grid: { color: 'rgba(56,189,248,0.05)' },
      },
      y: {
        ticks: { color: '#4a6080', font: { size: 9 } },
        grid:  { color: 'rgba(56,189,248,0.05)' },
      },
    },
    interaction: { mode: 'index', intersect: false },
  };
}

function buildDataset(label, color, fill = false) {
  return {
    label,
    data: [],
    borderColor:     color.border,
    backgroundColor: color.bg,
    borderWidth: 1.8,
    pointRadius: 2,
    pointHoverRadius: 4,
    tension: 0.4,
    fill,
  };
}

function initCharts() {
  // Destroy old instances on re-login
  if (State.airChart)   { State.airChart.destroy();   State.airChart   = null; }
  if (State.waterChart) { State.waterChart.destroy(); State.waterChart = null; }

  // Air chart
  const airCtx = document.getElementById('chart-air');
  if (airCtx) {
    State.airChart = new Chart(airCtx.getContext('2d'), {
      type: 'line',
      data: {
        labels: [],
        datasets: [
          buildDataset('Temperature (°C)', CONFIG.airColors.temperature, true),
          buildDataset('Humidity (%)',      CONFIG.airColors.humidity),
          buildDataset('AQI',               CONFIG.airColors.aqi),
          buildDataset('CO₂ (ppm)',         CONFIG.airColors.co2),
          buildDataset('PM2.5 (µg/m³)',     CONFIG.airColors.pm25),
        ],
      },
      options: chartOptions(),
    });
  }

  // Water chart
  const waterCtx = document.getElementById('chart-water');
  if (waterCtx) {
    State.waterChart = new Chart(waterCtx.getContext('2d'), {
      type: 'line',
      data: {
        labels: [],
        datasets: [
          buildDataset('pH Level',              CONFIG.waterColors.ph, true),
          buildDataset('Turbidity (NTU)',        CONFIG.waterColors.turbidity),
          buildDataset('TDS (ppm)',              CONFIG.waterColors.tds),
          buildDataset('Dissolved O₂ (mg/L)',   CONFIG.waterColors.dissolved_oxygen),
          buildDataset('Water Level (%)',        CONFIG.waterColors.water_level),
        ],
      },
      options: chartOptions(),
    });
  }
}


/* ──────────────────────────────────────────────────────────
   CLOCK & UPTIME
────────────────────────────────────────────────────────── */

function startClock() {
  stopClock();
  State.sessionStart = Date.now();

  function tickClock() {
    const now = new Date();
    const timeEl = document.getElementById('live-time');
    const dateEl = document.getElementById('live-date');
    if (timeEl) timeEl.textContent = now.toLocaleTimeString('en-IN', { hour12: false });
    if (dateEl) dateEl.textContent = now.toLocaleDateString('en-IN', {
      weekday: 'short', year: 'numeric', month: 'short', day: 'numeric',
    });
  }

  function tickUptime() {
    const el = document.getElementById('uptime-display');
    if (!el) return;
    const s = Math.floor((Date.now() - State.sessionStart) / 1000);
    el.textContent = `${pad(Math.floor(s/3600))}:${pad(Math.floor((s%3600)/60))}:${pad(s%60)}`;
  }

  tickClock();
  tickUptime();
  State.clockTimer  = setInterval(tickClock,  1000);
  State.uptimeTimer = setInterval(tickUptime, 1000);
}

function stopClock() {
  clearInterval(State.clockTimer);
  clearInterval(State.uptimeTimer);
}


/* ──────────────────────────────────────────────────────────
   PAGE ROUTING (Login / Dashboard)
────────────────────────────────────────────────────────── */

function showPage(id) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('page--active'));
  document.getElementById(id).classList.add('page--active');
}

function doLogin() {
  const user = document.getElementById('input-username').value.trim();
  const pass = document.getElementById('input-password').value.trim();

  // Clear previous error
  const errEl = document.getElementById('login-error');
  if (errEl) errEl.textContent = '';

  if (!user || !pass) {
    if (errEl) errEl.textContent = 'Please enter username and password.';
    return;
  }

  // Set avatar initials
  const av = document.getElementById('user-avatar');
  if (av) av.textContent = user.substring(0, 2).toUpperCase();

  // Switch to dashboard
  showPage('page-dashboard');

  // Boot everything
  initCharts();
  startClock();
  loadCSV();
}

function doLogout() {
  stopSimulation();
  stopClock();
  State.recordsProcessed = 0;
  State.rowIndex = 0;
  State.csvData  = [];
  _tableSensorIdx = 0;

  // Clear table
  const tbody = document.getElementById('activity-table-body');
  if (tbody) tbody.innerHTML = '';

  // Reset form
  document.getElementById('input-username').value = '';
  document.getElementById('input-password').value = '';

  showPage('page-login');
}


/* ──────────────────────────────────────────────────────────
   BOOT — wire up after DOM ready
────────────────────────────────────────────────────────── */

document.addEventListener('DOMContentLoaded', () => {
  // Bind login button + Enter key
  document.getElementById('btn-login').addEventListener('click', doLogin);
  document.getElementById('input-password').addEventListener('keydown', e => {
    if (e.key === 'Enter') doLogin();
  });

  // Bind logout
  document.getElementById('btn-logout').addEventListener('click', doLogout);

  // Show login page initially
  showPage('page-login');
});
