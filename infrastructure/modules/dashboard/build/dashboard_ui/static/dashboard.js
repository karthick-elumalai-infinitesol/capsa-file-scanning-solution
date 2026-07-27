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

function populateStatusOptions(selectId, values) {
  const select = document.getElementById(selectId);
  if (!select) return;
  const current = select.value;
  const distinct = [...new Set(values.filter(Boolean))].sort();
  select.innerHTML = `<option value="">All Statuses</option>` +
    distinct.map(v => `<option value="${v}">${v}</option>`).join("");
  if (distinct.includes(current)) select.value = current;
}

function updateSortIndicators(containerSelector, sortKey, sortDir) {
  document.querySelectorAll(`${containerSelector} th[data-sort] .sort-ind`).forEach(s => s.textContent = "↕");
  const active = document.querySelector(`${containerSelector} th[data-sort="${sortKey}"] .sort-ind`);
  if (active) active.textContent = sortDir === "asc" ? "↑" : "↓";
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

async function refreshDashboard() {
  try {
    const bucketResp = await fetch("/api/aws/buckets").then(r => r.json());
    const buckets = bucketResp.buckets;

    if (buckets.staging) {
      document.getElementById("stagingCount").innerText = buckets.staging.object_count;
      document.getElementById("stagingSize").innerText = bytesLabel(buckets.staging.size_bytes);
    }
    if (buckets.clean) {
      document.getElementById("cleanCount").innerText = buckets.clean.object_count;
      document.getElementById("cleanSize").innerText = bytesLabel(buckets.clean.size_bytes);
    }
    if (buckets.quarantine) {
      document.getElementById("quarantineCount").innerText = buckets.quarantine.object_count;
      document.getElementById("quarantineSize").innerText = bytesLabel(buckets.quarantine.size_bytes);
    }

    const staging = buckets.staging?.object_count || 0;
    const clean = buckets.clean?.object_count || 0;
    const q = buckets.quarantine?.object_count || 0;
    document.getElementById("totalProcessed").innerText = clean + q;
    document.getElementById("totalThreats").innerText = q;
    document.getElementById("throughputRate").innerText = `${q + clean} total files processed`;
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
      document.getElementById("sftpStatusText").innerText = "Online";
      document.getElementById("sftpStatusText").style.color = "#16a34a";
      document.getElementById("sftpVersion").innerText = `v${data.version} · ${data.active_connections} active connections`;
      document.getElementById("activePartners").innerText = data.total_users;
      document.getElementById("healthSftp").innerText = `v${data.version} · Online`;
    } else {
      document.getElementById("sftpStatusText").innerText = "Offline";
      document.getElementById("sftpStatusText").style.color = "#dc2626";
      document.getElementById("sftpVersion").innerText = "Unreachable";
    }
  } catch (e) {
    document.getElementById("sftpStatusText").innerText = "Offline";
    document.getElementById("sftpStatusText").style.color = "#dc2626";
    document.getElementById("sftpVersion").innerText = "Connection error";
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
    if (table) table.innerHTML = `<tr><td colspan="6">Error loading partners.</td></tr>`;
  }
}

function renderPartnersTable(users) {
  const table = document.getElementById("sftpUsersTable");
  if (!table) return;
  table.innerHTML = "";
  if (!users || users.length === 0) {
    table.innerHTML = `<tr><td colspan="6">No partners provisioned.</td></tr>`;
    return;
  }
  users.forEach((u, i) => {
    const keyCount = u.public_keys ? u.public_keys.length : 0;
    const s3config = u.filesystem?.s3config || {};
    const company = (u.username || "").replace(/-/g, " ").replace(/\b\w/g, c => c.toUpperCase());
    const row = document.createElement("tr");
    row.style.cursor = "pointer";
    row.onclick = () => openPartnerDetail(i);
    row.innerHTML = `
      <td><code>${u.username}</code></td>
      <td><strong>${company}</strong></td>
      <td>${u.home_dir || "/"}</td>
      <td>s3://${s3config.bucket || "-"}/${s3config.key_prefix || ""}</td>
      <td>${keyCount} SSH key${keyCount !== 1 ? "s" : ""} ${u.has_password ? "+ password" : ""}</td>
      <td><span class="badge ACTIVE">Active</span></td>`;
    table.appendChild(row);
  });
}

function openPartnerDetail(index) {
  const u = partnerRows[index];
  const s3config = u.filesystem?.s3config || {};
  openDetail(`Partner: ${u.username}`, [
    ["Username", u.username],
    ["Home Directory", u.home_dir || "/"],
    ["S3 Bucket", s3config.bucket || "-"],
    ["S3 Key Prefix", s3config.key_prefix || "-"],
    ["S3 Region", s3config.region || "-"],
    ["SSH Keys", `${u.public_keys ? u.public_keys.length : 0} configured`],
    ["Password Auth", u.has_password ? "Enabled" : "Disabled"],
    ["Raw Status Value", u.status !== undefined ? String(u.status) : "-"],
    ["Permissions", JSON.stringify(u.permissions || {}, null, 2)],
    ["Raw User Object", JSON.stringify(u, null, 2)],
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
    if (table) table.innerHTML = `<tr><td colspan="7">Error loading quarantine files.</td></tr>`;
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
    table.innerHTML = `<tr><td colspan="7">No threats detected. All files clean.</td></tr>`;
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
      <td>${date}</td>`;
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

function switchInventoryTab(name) {
  document.querySelectorAll("#view-inventory .tab-btn").forEach(t => t.classList.remove("active"));
  document.querySelectorAll("#view-inventory .tab-panel").forEach(t => t.classList.remove("active"));
  document.querySelector(`#view-inventory .tab-btn[onclick*="${name}"]`).classList.add("active");
  document.getElementById(`inv-panel-${name}`).classList.add("active");
  refreshInventoryActiveTab();
}

function refreshInventoryActiveTab() {
  const runsPanel = document.getElementById("inv-panel-runs");
  if (runsPanel && runsPanel.classList.contains("active")) {
    if (typeof loadInventoryRuns === "function") loadInventoryRuns();
  } else {
    loadInventoryFileScans();
  }
}

let fileScanRows = [];
let fileScanView = [];
let fileScanFilter = { search: "", status: "", sortKey: "last_modified", sortDir: "desc" };

async function loadInventoryFileScans() {
  try {
    const data = await fetch("/api/aws/file-scans?max_items=100").then(r => r.json());
    fileScanRows = data.files || [];
    populateStatusOptions("fileScanStatusFilter", fileScanRows.map(f => (f.tags || {})["scan:status"] || "UNKNOWN"));
    applyFileScanFilter();
  } catch (e) {
    const table = document.getElementById("fileScansTable");
    if (table) table.innerHTML = `<tr><td colspan="8">Error loading file scans.</td></tr>`;
  }
}

function sortFileScanRows(rows) {
  const { sortKey, sortDir } = fileScanFilter;
  return [...rows].sort((a, b) => {
    let av, bv;
    if (sortKey === "size") { av = a.size; bv = b.size; }
    else if (sortKey === "status") { av = (a.tags || {})["scan:status"] || ""; bv = (b.tags || {})["scan:status"] || ""; }
    else { av = a.last_modified || ""; bv = b.last_modified || ""; }
    const cmp = compareForSort(av, bv);
    return sortDir === "asc" ? cmp : -cmp;
  });
}

function applyFileScanFilter() {
  fileScanFilter.search = (document.getElementById("fileScanSearch")?.value || "").toLowerCase();
  fileScanFilter.status = document.getElementById("fileScanStatusFilter")?.value || "";

  const filtered = fileScanRows.filter(file => {
    const tags = file.tags || {};
    const status = tags["scan:status"] || "UNKNOWN";
    const matchesSearch = !fileScanFilter.search ||
      textIncludes(file.key, fileScanFilter.search) ||
      textIncludes(tags["source:company"], fileScanFilter.search) ||
      textIncludes(tags["scan:threat-name"], fileScanFilter.search);
    const matchesStatus = !fileScanFilter.status || status === fileScanFilter.status;
    return matchesSearch && matchesStatus;
  });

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
  fileScanView = sortFileScanRows(fileScanView);
  renderFileScansTable(fileScanView);
}

function renderFileScansTable(files) {
  const table = document.getElementById("fileScansTable");
  if (!table) return;
  table.innerHTML = "";
  if (!files || files.length === 0) {
    table.innerHTML = `<tr><td colspan="8">No scanned files found.</td></tr>`;
    return;
  }
  files.forEach((file, i) => {
    const tags = file.tags || {};
    const status = tags["scan:status"] || "UNKNOWN";
    const threat = tags["scan:threat-name"] || "NONE";
    const company = tags["source:company"] || "UNKNOWN";
    const batch = tags["migration:batch-id"] || "-";
    const date = file.last_modified ? file.last_modified.slice(0, 19).replace("T", " ") : "-";
    const row = document.createElement("tr");
    row.style.cursor = "pointer";
    row.onclick = () => openFileScanDetail(i);
    row.innerHTML = `
      <td title="${file.key}">${file.key.split("/").pop()}</td>
      <td>${file.bucket}</td>
      <td>${bytesLabel(file.size)}</td>
      <td><span class="badge ${status}">${status}</span></td>
      <td>${threat}</td>
      <td>${company}</td>
      <td>${batch}</td>
      <td>${date}</td>`;
    table.appendChild(row);
  });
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

let scanRunRows = [];
let scanRunView = [];
let scanRunFilter = { search: "", status: "", sortKey: "started_at", sortDir: "desc" };

async function loadInventoryRuns() {
  try {
    const data = await fetch("/api/scan-runs").then(r => r.json());
    scanRunRows = data.runs || [];
    applyScanRunFilter();
  } catch (e) {
    const table = document.getElementById("scanRunsTable");
    if (table) table.innerHTML = `<tr><td colspan="7">Error loading performance runs.</td></tr>`;
  }
}

function sortScanRunRows(rows) {
  const { sortKey, sortDir } = scanRunFilter;
  return [...rows].sort((a, b) => {
    const av = a[sortKey] === undefined ? "" : a[sortKey];
    const bv = b[sortKey] === undefined ? "" : b[sortKey];
    const cmp = compareForSort(av, bv);
    return sortDir === "asc" ? cmp : -cmp;
  });
}

function applyScanRunFilter() {
  scanRunFilter.search = (document.getElementById("scanRunSearch")?.value || "").toLowerCase();
  scanRunFilter.status = document.getElementById("scanRunStatusFilter")?.value || "";

  const filtered = scanRunRows.filter(run => {
    const matchesSearch = !scanRunFilter.search || textIncludes(run.run_id, scanRunFilter.search);
    const matchesStatus = !scanRunFilter.status || run.status === scanRunFilter.status;
    return matchesSearch && matchesStatus;
  });

  scanRunView = sortScanRunRows(filtered);
  renderScanRunsTable(scanRunView);
}

function sortScanRunBy(key) {
  if (scanRunFilter.sortKey === key) {
    scanRunFilter.sortDir = scanRunFilter.sortDir === "asc" ? "desc" : "asc";
  } else {
    scanRunFilter.sortKey = key;
    scanRunFilter.sortDir = "asc";
  }
  updateSortIndicators("#inv-panel-runs", scanRunFilter.sortKey, scanRunFilter.sortDir);
  scanRunView = sortScanRunRows(scanRunView);
  renderScanRunsTable(scanRunView);
}

function renderScanRunsTable(runs) {
  const table = document.getElementById("scanRunsTable");
  if (!table) return;
  table.innerHTML = "";
  if (!runs || runs.length === 0) {
    table.innerHTML = `<tr><td colspan="7">No performance runs recorded yet.</td></tr>`;
    return;
  }
  runs.forEach((run, i) => {
    const row = document.createElement("tr");
    row.style.cursor = "pointer";
    row.onclick = () => openScanRunDetail(i);
    row.innerHTML = `
      <td><code>${run.run_id}</code></td>
      <td><span class="badge ${run.status}">${run.status}</span></td>
      <td>${run.file_count}</td>
      <td>${run.total_size_mb} MB</td>
      <td>${run.duration_seconds}s</td>
      <td>${run.started_at}</td>
      <td>${run.completed_at}</td>`;
    table.appendChild(row);
  });
}

function openScanRunDetail(index) {
  const run = scanRunView[index];
  openDetail(`Scan Run: ${run.run_id}`, [
    ["Run ID", run.run_id],
    ["Status", run.status],
    ["File Count", run.file_count],
    ["File Size (each)", `${run.file_size_mb} MB`],
    ["Total Size", `${run.total_size_mb} MB`],
    ["Wait Timeout", `${run.wait_timeout_seconds}s`],
    ["Poll Interval", `${run.poll_seconds}s`],
    ["Created At", run.created_at],
    ["Started At", run.started_at],
    ["Completed At", run.completed_at],
    ["Duration", `${run.duration_seconds}s`],
    ["Return Code", run.return_code],
    ["Command", `FILE_COUNT=${run.file_count} FILE_SIZE_MB=${run.file_size_mb} WAIT_TIMEOUT_SECONDS=${run.wait_timeout_seconds} POLL_SECONDS=${run.poll_seconds} ./scripts/performance_large_scan_aws.sh`],
    ["stdout", run.stdout || ""],
    ["stderr", run.stderr || ""],
  ]);
}

showView("dashboard");
