function bytesLabel(bytes) {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}

function textIncludes(value, term) {
  return (value || "").toString().toLowerCase().includes(term);
}

function compareForSort(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function populateStatusOptions(selectId, values, allLabel = "All Statuses") {
  const select = document.getElementById(selectId);
  if (!select) return;
  const current = select.value;
  const distinct = [...new Set(values.filter(Boolean))].sort();
  select.innerHTML = `<option value="">${allLabel}</option>` +
    distinct.map(v => `<option value="${v}">${v}</option>`).join("");
  if (distinct.includes(current)) select.value = current;
}

function updateSortIndicators(containerSelector, sortKey, sortDir) {
  document.querySelectorAll(`${containerSelector} th[data-sort] .sort-ind`).forEach(s => s.textContent = "↕");
  const active = document.querySelector(`${containerSelector} th[data-sort="${sortKey}"] .sort-ind`);
  if (active) active.textContent = sortDir === "asc" ? "↑" : "↓";
}

function numberLabel(n) {
  if (n === null || n === undefined) return "–";
  return Number(n).toLocaleString();
}

function trendLabel(pct) {
  if (pct === null || pct === undefined) {
    return { text: "No baseline yet", cls: "trend-muted" };
  }
  if (pct === 0) return { text: "No change vs yesterday", cls: "trend-muted" };
  const arrow = pct > 0 ? "↑" : "↓";
  const cls = pct > 0 ? "trend-up" : "trend-down";
  return { text: `${arrow} ${Math.abs(pct)}% vs yesterday`, cls };
}

function setTrend(elId, pct) {
  const el = document.getElementById(elId);
  if (!el) return;
  const { text, cls } = trendLabel(pct);
  el.textContent = text;
  el.className = `stat-trend ${cls}`;
}

function timeAgoLabel(isoTimestamp) {
  const then = new Date(isoTimestamp.replace(" ", "T").replace(/\+00:00$/, "Z"));
  if (isNaN(then.getTime())) return "-";
  const diffMs = Date.now() - then.getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

const viewIntervals = {};

function showView(name) {
  document.querySelectorAll("nav a").forEach(a => a.classList.remove("active"));
  document.getElementById(`nav-${name}`).classList.add("active");

  document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
  document.getElementById(`view-${name}`).classList.add("active");

  Object.values(viewIntervals).forEach(clearInterval);
  for (const key in viewIntervals) delete viewIntervals[key];

  if (name === "dashboard") {
    refreshDashboard();
    viewIntervals.dashboard = setInterval(refreshDashboard, 10000);
  } else if (name === "quarantine") {
    loadQuarantineView();
    viewIntervals.quarantine = setInterval(loadQuarantineView, 10000);
  } else if (name === "partners") {
    loadPartnersView();
    viewIntervals.partners = setInterval(loadPartnersView, 10000);
  } else if (name === "inventory") {
    refreshInventoryActiveTab();
    viewIntervals.inventory = setInterval(refreshInventoryActiveTab, 10000);
  }
}

function openDetail(title, fields) {
  document.getElementById("detailTitle").innerText = title;
  const dl = document.getElementById("detailFields");
  dl.innerHTML = "";
  for (const [label, value] of fields) {
    const dt = document.createElement("dt");
    dt.innerText = label;
    const dd = document.createElement("dd");
    if (typeof value === "string" && value.includes("\n")) {
      const pre = document.createElement("pre");
      pre.innerText = value || "(empty)";
      dd.appendChild(pre);
    } else {
      dd.innerText = (value === null || value === undefined || value === "") ? "-" : value;
    }
    dl.appendChild(dt);
    dl.appendChild(dd);
  }
  document.getElementById("detailModal").classList.remove("hidden");
}

function closeDetail() {
  document.getElementById("detailModal").classList.add("hidden");
}

let scanOverviewChart = null;
let filesByStatusChart = null;

function renderScanOverviewChart(history) {
  const canvas = document.getElementById("scanOverviewChart");
  if (!canvas || typeof Chart === "undefined") return;
  const labels = history.map(h => h.date.slice(5));
  const data = {
    labels,
    datasets: [
      { label: "Uploaded", data: history.map(h => h.staging), borderColor: "#3b82f6", backgroundColor: "rgba(59,130,246,0.08)", tension: 0.35, fill: true, pointRadius: 3 },
      { label: "Clean", data: history.map(h => h.clean), borderColor: "#16a34a", backgroundColor: "rgba(22,163,74,0.06)", tension: 0.35, fill: true, pointRadius: 3 },
      { label: "Quarantined", data: history.map(h => h.quarantine), borderColor: "#dc2626", backgroundColor: "rgba(220,38,38,0.06)", tension: 0.35, fill: true, pointRadius: 3 },
    ],
  };
  const options = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: "index", intersect: false },
    plugins: { legend: { position: "bottom", labels: { usePointStyle: true, boxWidth: 8, padding: 16, font: { size: 12 } } } },
    scales: {
      y: { beginAtZero: true, grid: { color: "#eef2f6" }, ticks: { font: { size: 11 } } },
      x: { grid: { display: false }, ticks: { font: { size: 11 } } },
    },
  };
  if (scanOverviewChart) {
    scanOverviewChart.data = data;
    scanOverviewChart.update();
  } else {
    scanOverviewChart = new Chart(canvas.getContext("2d"), { type: "line", data, options });
  }
}

function renderFilesByStatusChart(status) {
  const canvas = document.getElementById("filesByStatusChart");
  const legend = document.getElementById("filesByStatusLegend");
  if (!canvas || typeof Chart === "undefined") return;
  const total = status.total || 0;
  const segments = [
    { label: "Clean", value: status.clean, color: "#3b82f6" },
    { label: "Quarantined", value: status.quarantine, color: "#dc2626" },
    { label: "In Progress", value: status.in_progress, color: "#94a3b8" },
  ];
  const data = {
    labels: segments.map(s => s.label),
    datasets: [{ data: segments.map(s => s.value), backgroundColor: segments.map(s => s.color), borderWidth: 0 }],
  };
  const options = {
    responsive: true,
    maintainAspectRatio: false,
    cutout: "72%",
    plugins: { legend: { display: false }, tooltip: { enabled: true } },
  };
  if (filesByStatusChart) {
    filesByStatusChart.data = data;
    filesByStatusChart.update();
  } else {
    filesByStatusChart = new Chart(canvas.getContext("2d"), { type: "doughnut", data, options });
  }
  if (legend) {
    legend.innerHTML = `
      <div class="donut-center-label"><strong>${numberLabel(total)}</strong><span>Total Files</span></div>
      ${segments.map(s => `
        <div class="donut-legend-row">
          <span class="donut-dot" style="background:${s.color}"></span>
          <span class="donut-legend-label">${s.label}</span>
          <span class="donut-legend-value">${numberLabel(s.value)} (${total ? ((s.value / total) * 100).toFixed(1) : "0.0"}%)</span>
        </div>`).join("")}
    `;
  }
}

function renderTopThreats(threats) {
  const el = document.getElementById("topThreatsList");
  if (!el) return;
  if (!threats || threats.length === 0) {
    el.innerHTML = `<p class="empty-hint">No threats detected.</p>`;
    return;
  }
  el.innerHTML = threats.map(t => `
    <div class="threat-row">
      <span class="threat-icon">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
      </span>
      <span class="threat-name">${t.name}</span>
      <span class="threat-count">${t.count}</span>
    </div>`).join("");
}

function renderRecentActivity(activity) {
  const el = document.getElementById("recentActivityList");
  if (!el) return;
  if (!activity || activity.length === 0) {
    el.innerHTML = `<p class="empty-hint">No recent activity.</p>`;
    return;
  }
  el.innerHTML = activity.map(a => `
    <div class="activity-row">
      <span class="activity-icon activity-icon-${a.type}">
        ${a.type === "threat"
          ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>'
          : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5z"/><polyline points="9 12 11 14 15 10"/></svg>'}
      </span>
      <div class="activity-body">
        <span class="activity-title">${a.title}</span>
        <span class="activity-detail">${a.detail}</span>
      </div>
      <span class="activity-time">${timeAgoLabel(a.timestamp)}</span>
    </div>`).join("");
}

async function refreshDashboard() {
  try {
    const overview = await fetch("/api/dashboard/overview").then(r => r.json());
    const stats = overview.stats;

    document.getElementById("stagingCount").innerText = numberLabel(stats.staging.value);
    setTrend("trendStaging", stats.staging.trend_pct);
    document.getElementById("cleanCount").innerText = numberLabel(stats.clean.value);
    setTrend("trendClean", stats.clean.trend_pct);
    document.getElementById("quarantineCount").innerText = numberLabel(stats.quarantine.value);
    setTrend("trendQuarantine", stats.quarantine.trend_pct);
    document.getElementById("storageGb").innerText = numberLabel(stats.storage_gb.value);
    setTrend("trendStorage", stats.storage_gb.trend_pct);
    document.getElementById("activePartners").innerText = numberLabel(stats.active_partners.value);
    setTrend("trendPartners", stats.active_partners.trend_pct);

    const pipelineEl = document.getElementById("pipelineStatus");
    pipelineEl.innerText = stats.pipeline_status;
    pipelineEl.className = stats.pipeline_status === "Operational" ? "text-success" : "text-danger";

    const staging = stats.staging.value || 0;
    const clean = stats.clean.value || 0;
    const q = stats.quarantine.value || 0;
    document.getElementById("flowStatUpload").innerText = `${numberLabel(staging)} files in staging`;
    document.getElementById("flowStatScan").innerText = `${numberLabel(clean + q)} scanned`;
    document.getElementById("flowStatRoute").innerText = `${numberLabel(clean)} clean | ${numberLabel(q)} quarantined`;
    document.getElementById("throughputRate").innerText = `${numberLabel(overview.files_by_status.total)} total files processed`;

    renderScanOverviewChart(overview.history);
    renderFilesByStatusChart(overview.files_by_status);
    renderTopThreats(overview.top_threats);
    renderRecentActivity(overview.recent_activity);
  } catch (e) {
    console.error("Refresh failed:", e);
  }

  refreshSftpStatus();
}

async function refreshSftpStatus() {
  try {
    const r = await fetch("/api/sftp/status");
    const data = await r.json();
    if (data.status === "online") {
      document.getElementById("healthSftpDot").className = "health-dot online";
      document.getElementById("healthSftp").innerText = `v${data.version} · Online`;
      document.getElementById("activePartners").innerText = numberLabel(data.total_users);
    } else {
      document.getElementById("healthSftpDot").className = "health-dot offline";
      document.getElementById("healthSftp").innerText = "Offline";
    }
  } catch (e) {
    document.getElementById("healthSftpDot").className = "health-dot offline";
    document.getElementById("healthSftp").innerText = "Offline";
  }
}

let partnerRows = [];

async function loadPartnersView() {
  try {
    const data = await fetch("/api/sftp/users").then(r => r.json());
    partnerRows = data.users || [];
    renderPartnersTable(partnerRows);
  } catch (e) {
    const table = document.getElementById("sftpUsersTable");
    if (table) table.innerHTML = `<tr><td colspan="7">Error loading partners.</td></tr>`;
  }
}

function companyFromHomeDir(homeDir) {
  // SFTP accounts are provisioned with home_dir = /srv/sftpgo/data/<company>/<username>
  // (see dashboard_ui/app.py create_sftp_user). Older accounts predating that
  // scheme have no company segment (/srv/sftpgo/data/<username>).
  const parts = (homeDir || "").split("/").filter(Boolean);
  const dataIdx = parts.indexOf("data");
  if (dataIdx >= 0 && parts.length > dataIdx + 2) {
    return parts[dataIdx + 1];
  }
  return "UNKNOWN";
}

function renderPartnersTable(users) {
  const table = document.getElementById("sftpUsersTable");
  if (!table) return;
  table.innerHTML = "";
  if (!users || users.length === 0) {
    table.innerHTML = `<tr><td colspan="7">No partners provisioned.</td></tr>`;
    return;
  }
  users.forEach((u, i) => {
    const keyCount = u.public_keys ? u.public_keys.length : 0;
    const s3config = u.filesystem?.s3config || {};
    const company = companyFromHomeDir(u.home_dir);
    const row = document.createElement("tr");
    row.style.cursor = "pointer";
    row.title = "Click to view this partner's files in Inventory";
    row.onclick = () => viewPartnerFiles(company);
    row.innerHTML = `
      <td><code>${u.username}</code></td>
      <td><strong>${company}</strong></td>
      <td>${u.home_dir || "/"}</td>
      <td>s3://${s3config.bucket || "-"}/${s3config.key_prefix || ""}</td>
      <td>${keyCount} SSH key${keyCount !== 1 ? "s" : ""} ${u.has_password ? "+ password" : ""}</td>
      <td><span class="badge ACTIVE">Active</span></td>
      <td class="actions-cell">
        <button class="row-action-btn config-btn" onclick="event.stopPropagation(); openPartnerDetail(${i})" title="View partner configuration">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        </button>
      </td>`;
    table.appendChild(row);
  });
}

function viewPartnerFiles(company) {
  pendingPartnerFilter = company;
  showView("inventory");
}

function openPartnerDetail(index) {
  const u = partnerRows[index];
  const s3config = u.filesystem?.s3config || {};
  openDetail(`Partner: ${u.username}`, [
    ["Username", u.username],
    ["Company", companyFromHomeDir(u.home_dir)],
    ["Home Directory", u.home_dir || "/"],
    ["S3 Bucket", s3config.bucket || "-"],
    ["S3 Key Prefix", s3config.key_prefix || "-"],
    ["S3 Region", s3config.region || "-"],
    ["SSH Keys", `${u.public_keys ? u.public_keys.length : 0} configured`],
    ["Password Auth", u.has_password ? "Enabled" : "Disabled"],
    ["Raw Status Value", u.status !== undefined ? String(u.status) : "-"],
    ["Permissions", JSON.stringify(u.permissions || {}, null, 2)],
  ]);
}

let quarantineRows = [];
let quarantineView = [];
let quarantineFilter = { search: "", status: "", sortKey: "last_modified", sortDir: "desc" };

async function loadQuarantineView() {
  try {
    const data = await fetch("/api/aws/quarantine-files?max_items=50").then(r => r.json());
    quarantineRows = data.files || [];
    populateStatusOptions("quarantineStatusFilter", quarantineRows.map(f => (f.tags || {})["review:status"] || "PENDING"));
    applyQuarantineFilter();
  } catch (e) {
    const table = document.getElementById("quarantineTable");
    if (table) table.innerHTML = `<tr><td colspan="8">Error loading quarantine files.</td></tr>`;
  }
}

function sortQuarantineRows(rows) {
  const { sortKey, sortDir } = quarantineFilter;
  return [...rows].sort((a, b) => {
    const av = sortKey === "size" ? a.size : (a.last_modified || "");
    const bv = sortKey === "size" ? b.size : (b.last_modified || "");
    const cmp = compareForSort(av, bv);
    return sortDir === "asc" ? cmp : -cmp;
  });
}

function applyQuarantineFilter() {
  quarantineFilter.search = (document.getElementById("quarantineSearch")?.value || "").toLowerCase();
  quarantineFilter.status = document.getElementById("quarantineStatusFilter")?.value || "";

  const filtered = quarantineRows.filter(file => {
    const tags = file.tags || {};
    const review = tags["review:status"] || "PENDING";
    const matchesSearch = !quarantineFilter.search ||
      textIncludes(file.key, quarantineFilter.search) ||
      textIncludes(tags["source:company"], quarantineFilter.search) ||
      textIncludes(tags["scan:threat-name"], quarantineFilter.search);
    const matchesStatus = !quarantineFilter.status || review === quarantineFilter.status;
    return matchesSearch && matchesStatus;
  });

  quarantineView = sortQuarantineRows(filtered);
  renderQuarantineTable(quarantineView);
}

function sortQuarantineBy(key) {
  if (quarantineFilter.sortKey === key) {
    quarantineFilter.sortDir = quarantineFilter.sortDir === "asc" ? "desc" : "asc";
  } else {
    quarantineFilter.sortKey = key;
    quarantineFilter.sortDir = "asc";
  }
  updateSortIndicators("#view-quarantine", quarantineFilter.sortKey, quarantineFilter.sortDir);
  quarantineView = sortQuarantineRows(quarantineView);
  renderQuarantineTable(quarantineView);
}

function renderQuarantineTable(files) {
  const table = document.getElementById("quarantineTable");
  if (!table) return;
  table.innerHTML = "";
  if (!files || files.length === 0) {
    table.innerHTML = `<tr><td colspan="8">No threats detected. All files clean.</td></tr>`;
    return;
  }
  files.forEach((file, i) => {
    const tags = file.tags || {};
    const threat = tags["scan:threat-name"] || "UNKNOWN";
    const company = tags["source:company"] || "UNKNOWN";
    const batch = tags["migration:batch-id"] || "-";
    const review = tags["review:status"] || "PENDING";
    const date = file.last_modified ? file.last_modified.slice(0, 19).replace("T", " ") : "-";
    const row = document.createElement("tr");
    row.style.cursor = "pointer";
    row.onclick = () => openQuarantineDetail(i);
    row.innerHTML = `
      <td title="${file.key}">${file.key.split("/").pop()}</td>
      <td>${bytesLabel(file.size)}</td>
      <td><span class="badge INFECTED">${threat}</span></td>
      <td>${company}</td>
      <td>${batch}</td>
      <td><span class="badge ${review}">${review}</span></td>
      <td>${date}</td>
      <td class="actions-cell">
        <button class="row-action-btn download-btn" onclick="event.stopPropagation(); downloadQuarantineFile(${i})" title="Download this file">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        </button>
      </td>`;
    table.appendChild(row);
  });
}

function openQuarantineDetail(index) {
  const file = quarantineView[index];
  const tags = file.tags || {};
  openDetail("Quarantined File", [
    ["Key", file.key],
    ["Size", bytesLabel(file.size)],
    ["Last Modified", file.last_modified],
    ["Threat", tags["scan:threat-name"] || "-"],
    ["Scan Status", tags["scan:status"] || "-"],
    ["Scan Engine", tags["scan:engine"] || "-"],
    ["Scan Timestamp", tags["scan:timestamp"] || "-"],
    ["Partner", tags["source:company"] || "-"],
    ["Batch", tags["migration:batch-id"] || "-"],
    ["Review Status", tags["review:status"] || "-"],
    ["Original Path", tags["source:original-path"] || "-"],
    ["Data Classification", tags["data:classification"] || "-"],
    ["HIPAA Compliance", tags["compliance:hipaa"] || "-"],
  ]);
}

function refreshInventoryActiveTab() {
  loadInventoryFileScans();
}

let fileScanRows = [];
let fileScanView = [];
let fileScanFilter = { search: "", status: "", partner: "", sortKey: "last_modified", sortDir: "desc" };
let fileScanSelected = new Set();
let pendingPartnerFilter = null;

async function loadInventoryFileScans() {
  try {
    const data = await fetch("/api/aws/file-scans?max_items=100").then(r => r.json());
    fileScanRows = data.files || [];
    fileScanSelected.clear();
    populateStatusOptions("fileScanStatusFilter", fileScanRows.map(f => (f.tags || {})["scan:status"] || "UNKNOWN"));
    populateStatusOptions("fileScanPartnerFilter", fileScanRows.map(f => (f.tags || {})["source:company"] || "UNKNOWN"), "All Partners");
    if (pendingPartnerFilter !== null) {
      const select = document.getElementById("fileScanPartnerFilter");
      if (select) select.value = pendingPartnerFilter;
      pendingPartnerFilter = null;
    }
    applyFileScanFilter();
  } catch (e) {
    const table = document.getElementById("fileScansTable");
    if (table) table.innerHTML = `<tr><td colspan="10">Error loading file scans.</td></tr>`;
  }
}

function sortFileScanRows(rows) {
  const { sortKey, sortDir } = fileScanFilter;
  return [...rows].sort((a, b) => {
    let av, bv;
    if (sortKey === "size") { av = a.size; bv = b.size; }
    else if (sortKey === "status") { av = (a.tags || {})["scan:status"] || ""; bv = (b.tags || {})["scan:status"] || ""; }
    else if (sortKey === "company") { av = (a.tags || {})["source:company"] || ""; bv = (b.tags || {})["source:company"] || ""; }
    else { av = a.last_modified || ""; bv = b.last_modified || ""; }
    const cmp = compareForSort(av, bv);
    return sortDir === "asc" ? cmp : -cmp;
  });
}

function applyFileScanFilter() {
  fileScanFilter.search = (document.getElementById("fileScanSearch")?.value || "").toLowerCase();
  fileScanFilter.status = document.getElementById("fileScanStatusFilter")?.value || "";
  fileScanFilter.partner = document.getElementById("fileScanPartnerFilter")?.value || "";

  const filtered = fileScanRows.filter(file => {
    const tags = file.tags || {};
    const status = tags["scan:status"] || "UNKNOWN";
    const company = tags["source:company"] || "UNKNOWN";
    const matchesSearch = !fileScanFilter.search ||
      textIncludes(file.key, fileScanFilter.search) ||
      textIncludes(company, fileScanFilter.search) ||
      textIncludes(tags["scan:threat-name"], fileScanFilter.search);
    const matchesStatus = !fileScanFilter.status || status === fileScanFilter.status;
    const matchesPartner = !fileScanFilter.partner || company === fileScanFilter.partner;
    return matchesSearch && matchesStatus && matchesPartner;
  });

  fileScanSelected.clear();
  fileScanView = sortFileScanRows(filtered);
  renderFileScansTable(fileScanView);
}

function sortFileScanBy(key) {
  if (fileScanFilter.sortKey === key) {
    fileScanFilter.sortDir = fileScanFilter.sortDir === "asc" ? "desc" : "asc";
  } else {
    fileScanFilter.sortKey = key;
    fileScanFilter.sortDir = "asc";
  }
  updateSortIndicators("#inv-panel-filescans", fileScanFilter.sortKey, fileScanFilter.sortDir);
  fileScanSelected.clear();
  fileScanView = sortFileScanRows(fileScanView);
  renderFileScansTable(fileScanView);
}

function syncFileScanActionButtons() {
  const disabled = fileScanSelected.size === 0;
  document.getElementById("deleteFileScansBtn").disabled = disabled;
  document.getElementById("downloadFileScansBtn").disabled = disabled;
}

function toggleFileScanSelection(index) {
  if (fileScanSelected.has(index)) fileScanSelected.delete(index);
  else fileScanSelected.add(index);
  syncFileScanActionButtons();
  updateSelectAllCheckbox();
}

function toggleSelectAll() {
  if (isAllSelected()) fileScanSelected.clear();
  else fileScanView.forEach((_, i) => fileScanSelected.add(i));
  renderFileScansTable(fileScanView);
  syncFileScanActionButtons();
}

function isAllSelected() {
  return fileScanView.length > 0 && fileScanSelected.size === fileScanView.length;
}

function updateSelectAllCheckbox() {
  const cb = document.getElementById("selectAllFileScans");
  if (cb) cb.checked = isAllSelected();
}

async function downloadFileByZoneKey(zone, key) {
  try {
    const resp = await fetch(`/api/aws/download-url?zone=${encodeURIComponent(zone)}&key=${encodeURIComponent(key)}`);
    const data = await resp.json();
    if (!resp.ok || data.error) throw new Error(data.error || "Failed to get download link");
    const a = document.createElement("a");
    a.href = data.url;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } catch (e) {
    alert("Failed to download file: " + e.message);
  }
}

function downloadFileScan(index) {
  const file = fileScanView[index];
  downloadFileByZoneKey(file.bucket, file.key);
}

function downloadQuarantineFile(index) {
  const file = quarantineView[index];
  downloadFileByZoneKey("quarantine", file.key);
}

function generateSingleFileReport(index) {
  const file = fileScanView[index];
  const tags = file.tags || {};
  const headers = [
    "key", "bucket", "size_bytes", "last_modified",
    "scan_status", "scan_engine", "scan_timestamp", "threat_name",
    "company", "batch_id", "review_status", "original_path",
    "data_classification", "hipaa_compliance",
  ];
  const values = [
    file.key, file.bucket, file.size, file.last_modified,
    tags["scan:status"] || "", tags["scan:engine"] || "",
    tags["scan:timestamp"] || "", tags["scan:threat-name"] || "",
    tags["source:company"] || "", tags["migration:batch-id"] || "",
    tags["review:status"] || "", tags["source:original-path"] || "",
    tags["data:classification"] || "", tags["compliance:hipaa"] || "",
  ];
  const csv = [headers.join(","), values.map(v => `"${v}"`).join(",")].join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `file-scan-${file.key.split("/").pop()}-report.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function deleteSingleFileScan(index) {
  const file = fileScanView[index];
  if (!confirm(`Delete "${file.key.split("/").pop()}" from S3 ${file.bucket} bucket? This cannot be undone.`)) return;
  try {
    const resp = await fetch("/api/aws/file-scans/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ files: [{ key: file.key, bucket: file.bucket }] }),
    });
    const result = await resp.json();
    if (!resp.ok) throw new Error(result.error || "Delete failed");
    fileScanSelected.clear();
    await loadInventoryFileScans();
  } catch (e) {
    alert("Failed to delete: " + e.message);
  }
}

function renderFileScansTable(files) {
  const table = document.getElementById("fileScansTable");
  if (!table) return;
  table.innerHTML = "";
  if (!files || files.length === 0) {
    table.innerHTML = `<tr><td colspan="10">No scanned files found.</td></tr>`;
    updateSelectAllCheckbox();
    syncFileScanActionButtons();
    return;
  }
  fileScanSelected = new Set([...fileScanSelected].filter(i => i < files.length));
  files.forEach((file, i) => {
    const tags = file.tags || {};
    const status = tags["scan:status"] || "UNKNOWN";
    const threat = tags["scan:threat-name"] || "NONE";
    const company = tags["source:company"] || "UNKNOWN";
    const batch = tags["migration:batch-id"] || "-";
    const date = file.last_modified ? file.last_modified.slice(0, 19).replace("T", " ") : "-";
    const row = document.createElement("tr");
    row.innerHTML = `
      <td><input type="checkbox" class="file-scan-check" data-index="${i}" ${fileScanSelected.has(i) ? "checked" : ""} onclick="event.stopPropagation(); toggleFileScanSelection(${i})" /></td>
      <td title="${file.key}" style="cursor:pointer" onclick="openFileScanDetail(${i})">${file.key.split("/").pop()}</td>
      <td style="cursor:pointer" onclick="openFileScanDetail(${i})">${file.bucket}</td>
      <td style="cursor:pointer" onclick="openFileScanDetail(${i})">${bytesLabel(file.size)}</td>
      <td style="cursor:pointer" onclick="openFileScanDetail(${i})"><span class="badge ${status}">${status}</span></td>
      <td style="cursor:pointer" onclick="openFileScanDetail(${i})">${threat}</td>
      <td style="cursor:pointer" onclick="openFileScanDetail(${i})">${company}</td>
      <td style="cursor:pointer" onclick="openFileScanDetail(${i})">${batch}</td>
      <td style="cursor:pointer" onclick="openFileScanDetail(${i})">${date}</td>
      <td class="actions-cell">
        <button class="row-action-btn download-btn" onclick="event.stopPropagation(); downloadFileScan(${i})" title="Download this file">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
        </button>
        <button class="row-action-btn report-btn" onclick="event.stopPropagation(); generateSingleFileReport(${i})" title="Download report for this file">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="9" y1="15" x2="15" y2="15"/><line x1="9" y1="11" x2="12" y2="11"/></svg>
        </button>
        <button class="row-action-btn delete-btn" onclick="event.stopPropagation(); deleteSingleFileScan(${i})" title="Delete this file">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
        </button>
      </td>`;
    table.appendChild(row);
  });
  syncFileScanActionButtons();
  updateSelectAllCheckbox();
}

function openFileScanDetail(index) {
  const file = fileScanView[index];
  const tags = file.tags || {};
  openDetail("File Scan Detail", [
    ["Key", file.key],
    ["Bucket Zone", file.bucket],
    ["Size", bytesLabel(file.size)],
    ["Last Modified", file.last_modified],
    ["Scan Status", tags["scan:status"] || "-"],
    ["Scan Engine", tags["scan:engine"] || "-"],
    ["Scan Timestamp", tags["scan:timestamp"] || "-"],
    ["Threat Name", tags["scan:threat-name"] || "-"],
    ["Partner", tags["source:company"] || "-"],
    ["Batch ID", tags["migration:batch-id"] || "-"],
    ["Review Status", tags["review:status"] || "-"],
    ["Original Path", tags["source:original-path"] || "-"],
    ["Data Classification", tags["data:classification"] || "-"],
    ["HIPAA Compliance", tags["compliance:hipaa"] || "-"],
  ]);
}

async function generateSummaryReport() {
  const btn = document.getElementById("summaryReportBtn");
  const label = document.getElementById("summaryReportBtnLabel");
  const partner = document.getElementById("fileScanPartnerFilter")?.value || "";
  btn.disabled = true;
  label.textContent = "Generating...";
  try {
    const resp = await fetch(`/api/report/summary?company=${encodeURIComponent(partner)}`);
    const data = await resp.json();
    if (!data.csv && data.error) throw new Error(data.error);
    const blob = new Blob([data.csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const now = new Date().toISOString().slice(0, 19).replace(/[:]/g, "-");
    const suffix = partner ? `-${partner.replace(/[^a-z0-9]+/gi, "_")}` : "";
    a.download = `scan-summary-report${suffix}-${now}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch (e) {
    alert("Failed to generate summary report: " + e.message);
  }
  btn.disabled = false;
  label.textContent = "Summary Report";
}

async function deleteSelectedFileScans() {
  if (fileScanSelected.size === 0) return;
  const count = fileScanSelected.size;
  if (!confirm(`Delete ${count} selected file scan record${count > 1 ? "s" : ""} from S3? This cannot be undone.`)) return;
  const files = [...fileScanSelected].map(i => ({
    key: fileScanView[i].key,
    bucket: fileScanView[i].bucket,
  }));
  const btn = document.getElementById("deleteFileScansBtn");
  btn.disabled = true;
  btn.textContent = "Deleting...";
  try {
    const resp = await fetch("/api/aws/file-scans/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ files }),
    });
    const result = await resp.json();
    if (!resp.ok) throw new Error(result.error || "Delete failed");
    fileScanSelected.clear();
    await loadInventoryFileScans();
    alert(`Deleted ${result.deleted} file scan record${result.deleted !== 1 ? "s" : ""}.`);
    if (result.errors && result.errors.length > 0) {
      console.warn("Delete errors:", result.errors);
    }
  } catch (e) {
    alert("Failed to delete: " + e.message);
  }
  btn.disabled = fileScanSelected.size === 0;
  btn.textContent = "Delete Selected";
}

async function downloadSelectedFileScans() {
  if (fileScanSelected.size === 0) return;
  const files = [...fileScanSelected].map(i => fileScanView[i]);
  const btn = document.getElementById("downloadFileScansBtn");
  btn.disabled = true;
  const originalLabel = btn.innerHTML;
  for (let n = 0; n < files.length; n++) {
    btn.innerHTML = `Downloading ${n + 1}/${files.length}...`;
    await downloadFileByZoneKey(files[n].bucket, files[n].key);
    if (n < files.length - 1) await new Promise(r => setTimeout(r, 400));
  }
  btn.innerHTML = originalLabel;
  btn.disabled = fileScanSelected.size === 0;
}

showView("dashboard");
