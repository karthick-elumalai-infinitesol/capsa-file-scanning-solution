# Dashboard Nav Rework & Inventory Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the dashboard sidebar (`Dashboard` / `Quarantine` / `Partners` / `Inventory`) a real client-side router with four full-width pages, and add an Inventory page with full per-file and per-run scan detail.

**Architecture:** Single Jinja template (`dashboard_ui/templates/index.html`) with four `<section class="view">` containers toggled by a `showView(name)` JS router in `dashboard_ui/static/dashboard.js`. One reusable modal component renders "entire details" for any row (quarantine file, inventory file-scan, inventory performance-run, partner) via a generic `openDetail(title, fields)` function. One new backend endpoint (`GET /api/aws/file-scans`) merges the clean and quarantine buckets' full HIPAA tag set for the Inventory page; everything else reuses existing endpoints (`/api/aws/quarantine-files`, `/api/sftp/users`, `/api/scan-runs`).

**Tech Stack:** FastAPI + Jinja2 (backend/templates), vanilla JS + hand-rolled CSS (frontend, no build step), pytest + FastAPI TestClient (backend tests), manual browser verification via chrome-devtools MCP (no JS test harness exists in this project — do not introduce one).

## Global Constraints

- Spec: `docs/superpowers/specs/2026-07-24-dashboard-nav-rework-design.md` — read it before starting if anything below is ambiguous.
- No new server routes. Everything stays under the single `/dashboard` template; navigation is client-side only.
- `FastAPI TestClient` requires `httpx`, which is **not currently installed**. Task 1 adds it.
- New/changed JS must build table rows via `document.createElement` + `.onclick = () => fn(index)`, never by interpolating untrusted strings (S3 keys, filenames, threat names) into an `onclick="..."` HTML attribute string — those values can contain quotes and would break the attribute or, worse, allow injection. Store the fetched row objects in a module-level array and pass the array **index** to the handler.
- Reuse existing CSS classes wherever the visual need matches: `.panel` / `.panel-header` / `.table-wrap` / `table` for page layout, `.tab-btn` / `.tab-panel` / `.tab-header` / `.tab-buttons` for the Inventory sub-tabs, `.badge.CLEAN` / `.badge.INFECTED` (already defined in `style.css`) for scan status. Only add new CSS for things that don't exist yet: the `.view` toggle and the modal.
- Each view polls its own data every 10s **only while it is the active view** — clear the previous view's interval in `showView()` before starting the new one.
- This project has no JS test framework. JS tasks are verified with `node --check <file>` (syntax) plus a concrete browser check via chrome-devtools MCP (behavior) — not pytest.

---

### Task 1: Backend — `/api/aws/file-scans` endpoint

**Files:**
- Modify: `dashboard_ui/app.py` (insert new endpoint after `quarantine_files()`, i.e. after line 244, before the `/api/aws/detection-summary` route at line 247)
- Modify: `requirements.txt` (repo root) — add `httpx` under the `# Testing` section
- Create: `tests/test_dashboard_app.py`

**Interfaces:**
- Produces: `GET /api/aws/file-scans?max_items=100` → `{"files": [{"key": str, "bucket": "clean"|"quarantine", "size": int, "last_modified": str, "tags": {str: str}}], "total": int}`, or `{"files": [], "total": 0, "error": str}` on failure. Tasks 6/7 (frontend) call this endpoint.

- [ ] **Step 1: Install `httpx` and pin it in `requirements.txt`**

Run: `../venv/Scripts/python.exe -m pip install "httpx>=0.24,<0.26"` (run from `dashboard_ui/`, or adjust the path to the repo-root `venv` if your shell is already at repo root)

Then add this line to `requirements.txt` under the `# Testing` section (after `pytest-cov==4.1.0`):

```
httpx==0.25.2
```

- [ ] **Step 2: Write the failing tests**

Create `tests/test_dashboard_app.py`:

```python
from datetime import datetime, timezone
from unittest.mock import MagicMock

import pytest
from fastapi.testclient import TestClient

import dashboard_ui.app as dashboard_app
from dashboard_ui.app import app


def _paginator_for(pages_by_bucket):
    def get_paginator(operation_name):
        assert operation_name == "list_objects_v2"
        paginator = MagicMock()
        paginator.paginate.side_effect = lambda Bucket, PaginationConfig=None: pages_by_bucket.get(Bucket, [])
        return paginator
    return get_paginator


def test_file_scans_merges_clean_and_quarantine_buckets(monkeypatch):
    monkeypatch.setattr(dashboard_app, "CLEAN_BUCKET", "test-clean-bucket")
    monkeypatch.setattr(dashboard_app, "QUARANTINE_BUCKET", "test-quarantine-bucket")

    pages = {
        "test-clean-bucket": [{"Contents": [
            {"Key": "clean/acme/report.pdf", "Size": 2048,
             "LastModified": datetime(2026, 7, 24, tzinfo=timezone.utc)},
        ]}],
        "test-quarantine-bucket": [{"Contents": [
            {"Key": "quarantine/zeta/payload.exe", "Size": 512,
             "LastModified": datetime(2026, 7, 23, tzinfo=timezone.utc)},
        ]}],
    }

    mock_s3 = MagicMock()
    mock_s3.get_paginator.side_effect = _paginator_for(pages)

    def get_object_tagging(Bucket, Key):
        if Key.endswith("report.pdf"):
            return {"TagSet": [
                {"Key": "scan:status", "Value": "CLEAN"},
                {"Key": "scan:threat-name", "Value": "NONE"},
                {"Key": "source:company", "Value": "acme"},
            ]}
        return {"TagSet": [
            {"Key": "scan:status", "Value": "INFECTED"},
            {"Key": "scan:threat-name", "Value": "Eicar-Test-Signature"},
            {"Key": "source:company", "Value": "zeta"},
        ]}

    mock_s3.get_object_tagging.side_effect = get_object_tagging
    monkeypatch.setattr(dashboard_app, "s3_client", mock_s3)

    client = TestClient(app)
    resp = client.get("/api/aws/file-scans")

    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 2
    keys = {f["key"] for f in body["files"]}
    assert keys == {"clean/acme/report.pdf", "quarantine/zeta/payload.exe"}

    clean_file = next(f for f in body["files"] if f["key"] == "clean/acme/report.pdf")
    assert clean_file["bucket"] == "clean"
    assert clean_file["tags"]["scan:status"] == "CLEAN"

    infected_file = next(f for f in body["files"] if f["key"] == "quarantine/zeta/payload.exe")
    assert infected_file["bucket"] == "quarantine"
    assert infected_file["tags"]["scan:threat-name"] == "Eicar-Test-Signature"


def test_file_scans_returns_empty_when_buckets_unconfigured(monkeypatch):
    monkeypatch.setattr(dashboard_app, "CLEAN_BUCKET", "")
    monkeypatch.setattr(dashboard_app, "QUARANTINE_BUCKET", "")

    client = TestClient(app)
    resp = client.get("/api/aws/file-scans")

    assert resp.status_code == 200
    assert resp.json() == {"files": [], "total": 0}


def test_file_scans_reports_error_on_s3_failure(monkeypatch):
    monkeypatch.setattr(dashboard_app, "CLEAN_BUCKET", "test-clean-bucket")
    monkeypatch.setattr(dashboard_app, "QUARANTINE_BUCKET", "test-quarantine-bucket")

    mock_s3 = MagicMock()
    mock_s3.get_paginator.side_effect = RuntimeError("boto3 boom")
    monkeypatch.setattr(dashboard_app, "s3_client", mock_s3)

    client = TestClient(app)
    resp = client.get("/api/aws/file-scans")

    assert resp.status_code == 200
    body = resp.json()
    assert body["files"] == []
    assert body["total"] == 0
    assert "boto3 boom" in body["error"]
```

- [ ] **Step 3: Run the tests to verify they fail**

Run (from repo root): `venv/Scripts/python.exe -m pytest tests/test_dashboard_app.py -v`
Expected: all 3 tests FAIL with `AttributeError` or 404, because `/api/aws/file-scans` doesn't exist yet.

- [ ] **Step 4: Implement the endpoint**

In `dashboard_ui/app.py`, insert this new function between `quarantine_files()` (ends line 244) and the `@app.get("/api/aws/detection-summary")` route (line 247):

```python
@app.get("/api/aws/file-scans")
def file_scans(max_items: int = 100):
    try:
        files = []
        for zone, bucket_name in [("clean", CLEAN_BUCKET), ("quarantine", QUARANTINE_BUCKET)]:
            if not bucket_name:
                continue
            paginator = s3_client.get_paginator("list_objects_v2")
            for page in paginator.paginate(Bucket=bucket_name, PaginationConfig={"MaxItems": max_items}):
                for obj in page.get("Contents", []):
                    tags_resp = s3_client.get_object_tagging(Bucket=bucket_name, Key=obj["Key"])
                    tags = {t["Key"]: t["Value"] for t in tags_resp.get("TagSet", [])}
                    files.append({
                        "key": obj["Key"],
                        "bucket": zone,
                        "size": obj["Size"],
                        "last_modified": str(obj["LastModified"]),
                        "tags": tags,
                    })
        files.sort(key=lambda f: f["last_modified"], reverse=True)
        return JSONResponse({"files": files[:max_items], "total": len(files)})
    except Exception as exc:
        return JSONResponse({"files": [], "total": 0, "error": str(exc)})
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `venv/Scripts/python.exe -m pytest tests/test_dashboard_app.py -v`
Expected: PASS (3 passed)

- [ ] **Step 6: Commit**

```bash
git add dashboard_ui/app.py requirements.txt tests/test_dashboard_app.py
git commit -m "feat: add /api/aws/file-scans endpoint merging clean+quarantine bucket tags"
```

---

### Task 2: Page skeleton — sidebar nav, 4 view sections, modal, inventory sub-tabs

**Files:**
- Modify: `dashboard_ui/templates/index.html` (full rewrite of `<body>` content)
- Modify: `dashboard_ui/static/style.css` (append new rules)
- Modify: `tests/test_dashboard_app.py` (add markup test)

**Interfaces:**
- Produces: DOM ids consumed by Task 3 onward — `nav-dashboard`, `nav-quarantine`, `nav-partners`, `nav-inventory`; `view-dashboard`, `view-quarantine`, `view-partners`, `view-inventory`; `inv-panel-filescans`, `inv-panel-runs`; `quarantineTable`, `sftpUsersTable`, `fileScansTable`, `scanRunsTable` (all `<tbody>`); `detailModal`, `detailTitle`, `detailFields`.
- Consumes: nothing new (calls to `showView(...)` and `switchInventoryTab(...)` won't resolve until Task 3/6 — expected, not a regression, since the old `switchTab`/tab-panel machinery this replaces is being removed in this same task).

- [ ] **Step 1: Write the failing markup test**

Add to `tests/test_dashboard_app.py`:

```python
def test_dashboard_page_has_nav_and_view_markup():
    client = TestClient(app)
    resp = client.get("/dashboard")
    assert resp.status_code == 200
    html = resp.text

    for expected_id in [
        "nav-dashboard", "nav-quarantine", "nav-partners", "nav-inventory",
        "view-dashboard", "view-quarantine", "view-partners", "view-inventory",
        "inv-panel-filescans", "inv-panel-runs",
        "quarantineTable", "sftpUsersTable", "fileScansTable", "scanRunsTable",
        "detailModal", "detailTitle", "detailFields",
    ]:
        assert f'id="{expected_id}"' in html, f"missing id={expected_id}"
```

- [ ] **Step 2: Run test to verify it fails**

Run: `venv/Scripts/python.exe -m pytest tests/test_dashboard_app.py::test_dashboard_page_has_nav_and_view_markup -v`
Expected: FAIL (most of the ids don't exist in the current template)

- [ ] **Step 3: Replace `dashboard_ui/templates/index.html`**

Write the full file:

```html
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>CAPSA - File Scan Operations Dashboard</title>
  <link rel="stylesheet" href="/static/style.css" />
  <script src="https://cdn.jsdelivr.net/npm/chart.js"></script>
</head>
<body>
  <div class="app-shell">
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-icon">C</div>
        <div>
          <h2>CAPSA</h2>
          <p>File Security</p>
        </div>
      </div>
      <nav>
        <a id="nav-dashboard" class="active" onclick="showView('dashboard')">Dashboard</a>
        <a id="nav-quarantine" onclick="showView('quarantine')">Quarantine</a>
        <a id="nav-partners" onclick="showView('partners')">Partners</a>
        <a id="nav-inventory" onclick="showView('inventory')">Inventory</a>
      </nav>
      <div class="sidebar-footer">
        <p>{{ aws_account_id }}</p>
        <span>{{ aws_region }}</span>
      </div>
    </aside>

    <main class="main">
      <section id="view-dashboard" class="view active">
        <section class="hero">
          <div>
            <p class="eyebrow">Live Pipeline Status</p>
            <h1>Enterprise File Scan Operations</h1>
            <p class="hero-copy">
              Automated file scanning pipeline: SFTP upload &rarr; ClamAV scan &rarr; Smart routing to clean or quarantine.
              Files flow through real-time at <span id="throughputRate">-</span>.
            </p>
          </div>
          <div class="hero-actions">
            <button class="secondary" onclick="refreshDashboard()">Refresh Now</button>
          </div>
        </section>

        <section class="cards big-cards">
          <div class="card card-staging">
            <div class="card-icon staging-icon">S</div>
            <div>
              <span>Staging (Incoming)</span>
              <strong id="stagingCount">-</strong>
              <p id="stagingSize">-</p>
            </div>
          </div>
          <div class="card card-clean">
            <div class="card-icon clean-icon">C</div>
            <div>
              <span>Clean Bucket</span>
              <strong id="cleanCount">-</strong>
              <p id="cleanSize">-</p>
            </div>
          </div>
          <div class="card card-quarantine">
            <div class="card-icon quarantine-icon">Q</div>
            <div>
              <span>Quarantine</span>
              <strong id="quarantineCount">-</strong>
              <p id="quarantineSize">-</p>
            </div>
          </div>
          <div class="card card-sftp-big">
            <div class="card-icon sftp-icon">S</div>
            <div>
              <span>SFTP Server</span>
              <strong id="sftpStatusText">-</strong>
              <p id="sftpVersion">-</p>
            </div>
          </div>
        </section>

        <section class="cards stats-row">
          <div class="stat-box">
            <span>Active Partners</span>
            <strong id="activePartners">0</strong>
          </div>
          <div class="stat-box">
            <span>Files Processed</span>
            <strong id="totalProcessed">-</strong>
          </div>
          <div class="stat-box">
            <span>Threats Detected</span>
            <strong id="totalThreats" class="threat-number">-</strong>
          </div>
          <div class="stat-box">
            <span>Pipeline Status</span>
            <strong id="pipelineStatus" style="color:#16a34a">Operational</strong>
          </div>
        </section>

        <section class="flow-section">
          <h2>Scan Pipeline</h2>
          <div class="flow-grid">
            <div class="flow-node">
              <div class="node-icon upload">1</div>
              <h3>SFTP Upload</h3>
              <p>Partners upload files via SFTPGo (port 2022) to S3 staging.</p>
              <span class="flow-tag">s3://capsa-staging</span>
            </div>
            <div class="connector"></div>
            <div class="flow-node">
              <div class="node-icon scanner">2</div>
              <h3>ClamAV Scan</h3>
              <p>S3 event triggers Lambda &rarr; Redis queue &rarr; ECS worker runs ClamAV.</p>
              <span class="flow-tag">clamd stream</span>
            </div>
            <div class="connector"></div>
            <div class="flow-node">
              <div class="node-icon route">3</div>
              <h3>Routing Engine</h3>
              <p>Clean files &rarr; clean bucket. Infected &rarr; quarantine with Object Lock.</p>
              <span class="flow-tag">HIPAA Compliant</span>
            </div>
            <div class="connector"></div>
            <div class="flow-node">
              <div class="node-icon report">4</div>
              <h3>Alerts &amp; Reports</h3>
              <p>SNS email alerts for threats, daily CSV reports to operations.</p>
              <span class="flow-tag">Audit-Ready</span>
            </div>
          </div>
        </section>

        <section class="scan-flow compact-flow">
          <h2>System Health</h2>
          <div class="flow-grid health-grid">
            <div class="health-item">
              <span class="health-label">SFTPGo API</span>
              <span class="health-dot online"></span>
              <span class="health-status" id="healthSftp">Checking...</span>
            </div>
            <div class="health-item">
              <span class="health-label">S3 Staging</span>
              <span class="health-dot online"></span>
              <span class="health-status" id="healthStaging">Online</span>
            </div>
            <div class="health-item">
              <span class="health-label">ClamAV</span>
              <span class="health-dot online"></span>
              <span class="health-status" id="healthClamav">Active</span>
            </div>
            <div class="health-item">
              <span class="health-label">SNS Alerts</span>
              <span class="health-dot online"></span>
              <span class="health-status" id="healthSns">Active</span>
            </div>
          </div>
        </section>
      </section>

      <section id="view-quarantine" class="view">
        <section class="panel">
          <div class="panel-header">
            <h2>Quarantined Files</h2>
            <p>Files flagged as threats by ClamAV, awaiting review.</p>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>File</th>
                  <th>Size</th>
                  <th>Threat</th>
                  <th>Partner</th>
                  <th>Batch</th>
                  <th>Status</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody id="quarantineTable"></tbody>
            </table>
          </div>
        </section>
      </section>

      <section id="view-partners" class="view">
        <section class="panel">
          <div class="panel-header">
            <h2>Connected Partners</h2>
            <p>M&amp;A companies with active SFTP access for file migration.</p>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Username</th>
                  <th>Company</th>
                  <th>Home Dir</th>
                  <th>S3 Prefix</th>
                  <th>Auth</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody id="sftpUsersTable"></tbody>
            </table>
          </div>
        </section>
      </section>

      <section id="view-inventory" class="view">
        <section class="panel">
          <div class="tab-header">
            <div>
              <h2>Scan Inventory</h2>
              <p>Full detail on every file scan and every performance run.</p>
            </div>
            <div class="tab-buttons">
              <button class="tab-btn active" onclick="switchInventoryTab('filescans')">File Scans</button>
              <button class="tab-btn" onclick="switchInventoryTab('runs')">Performance Runs</button>
            </div>
          </div>

          <div class="tab-panel active" id="inv-panel-filescans">
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>File</th>
                    <th>Bucket</th>
                    <th>Size</th>
                    <th>Status</th>
                    <th>Threat</th>
                    <th>Partner</th>
                    <th>Batch</th>
                    <th>Scanned At</th>
                  </tr>
                </thead>
                <tbody id="fileScansTable"></tbody>
              </table>
            </div>
          </div>

          <div class="tab-panel" id="inv-panel-runs">
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Run ID</th>
                    <th>Status</th>
                    <th>Files</th>
                    <th>Total Size</th>
                    <th>Duration</th>
                    <th>Started</th>
                    <th>Completed</th>
                  </tr>
                </thead>
                <tbody id="scanRunsTable"></tbody>
              </table>
            </div>
          </div>
        </section>
      </section>
    </main>
  </div>

  <div class="modal-overlay hidden" id="detailModal" onclick="if (event.target === this) closeDetail()">
    <div class="modal">
      <button class="modal-close" onclick="closeDetail()">&times;</button>
      <h3 id="detailTitle">Details</h3>
      <dl class="detail-fields" id="detailFields"></dl>
    </div>
  </div>

  <script src="/static/dashboard.js"></script>
</body>
</html>
```

- [ ] **Step 4: Append new CSS rules to `dashboard_ui/static/style.css`**

Add at the end of the file:

```css

.view { display: none; }
.view.active { display: block; }

.tab-header p { margin: 4px 0 0; color: #64748b; font-size: 13px; }

.modal-overlay { position: fixed; inset: 0; background: rgba(10, 22, 40, 0.55); display: flex; align-items: center; justify-content: center; z-index: 100; }
.modal-overlay.hidden { display: none; }
.modal { background: white; border-radius: 16px; padding: 24px; width: 560px; max-width: 90vw; max-height: 80vh; overflow-y: auto; position: relative; box-shadow: 0 20px 60px rgba(0,0,0,0.3); }
.modal-close { position: absolute; top: 16px; right: 16px; background: #f1f5f9; color: #475569; width: 28px; height: 28px; border-radius: 50%; padding: 0; font-size: 16px; line-height: 1; }
.modal h3 { margin: 0 0 16px; font-size: 17px; color: #0f172a; }
.detail-fields { display: grid; grid-template-columns: 140px 1fr; gap: 10px 14px; margin: 0; }
.detail-fields dt { color: #64748b; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.3px; }
.detail-fields dd { margin: 0; color: #1e293b; font-size: 13px; word-break: break-word; }
.detail-fields pre { margin: 0; white-space: pre-wrap; word-break: break-word; font-family: 'SFMono-Regular', Consolas, monospace; font-size: 12px; background: #f8fafc; border-radius: 8px; padding: 10px; max-height: 220px; overflow-y: auto; border: 1px solid #eef2f6; }
```

- [ ] **Step 5: Run test to verify it passes**

Run: `venv/Scripts/python.exe -m pytest tests/test_dashboard_app.py::test_dashboard_page_has_nav_and_view_markup -v`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add dashboard_ui/templates/index.html dashboard_ui/static/style.css tests/test_dashboard_app.py
git commit -m "feat: restructure dashboard into 4 nav-driven views with a shared detail modal"
```

---

### Task 3: JS core — router, modal primitives, trimmed dashboard refresh

**Files:**
- Modify: `dashboard_ui/static/dashboard.js`

**Interfaces:**
- Consumes: DOM ids from Task 2 (`nav-*`, `view-*`, `detailModal`, `detailTitle`, `detailFields`).
- Produces: `showView(name: "dashboard"|"quarantine"|"partners"|"inventory")`, `openDetail(title: string, fields: [string, any][])`, `closeDetail()` — used by Tasks 4-7.

- [ ] **Step 1: Remove the old tab/init code and add the router + modal primitives**

In `dashboard_ui/static/dashboard.js`, delete the `switchTab` function (lines 8-13) and the two bootstrap lines at the end of the file (`refreshDashboard(); setInterval(refreshDashboard, 10000);`).

Add this block after `bytesLabel` and before `refreshDashboard`:

```js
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
```

- [ ] **Step 2: Trim `refreshDashboard` to only touch Dashboard-view elements**

Replace the body of `refreshDashboard` (it currently fetches `/api/aws/quarantine-files` and calls `renderQuarantineTable` + `refreshSftpUsers`, both of which now belong to other views) with:

```js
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
```

(`renderQuarantineTable`, `refreshSftpUsers` stay in the file for now — Tasks 4-5 will rework and call them from the new views. `refreshSftpStatus` is unchanged and still runs here since it populates Dashboard-only elements: `sftpStatusText`, `sftpVersion`, `activePartners`, `healthSftp`.)

- [ ] **Step 3: Add the bootstrap call**

At the end of the file (where the old `refreshDashboard(); setInterval(...)` lines were), add:

```js
showView("dashboard");
```

- [ ] **Step 4: Syntax-check the file**

Run: `node --check dashboard_ui/static/dashboard.js`
Expected: no output, exit code 0

- [ ] **Step 5: Browser smoke check**

Start the app if it isn't already running: `venv/Scripts/python.exe -m uvicorn dashboard_ui.app:app --host 127.0.0.1 --port 8001` (from repo root), then use the chrome-devtools MCP tools (`new_page`, `navigate_page`, `take_snapshot`, `click`) to:
1. Navigate to `http://127.0.0.1:8001/dashboard` — confirm it renders exactly as before (cards populate, hero shows).
2. Click the `Quarantine` nav link — confirm the visible section changes to the Quarantine page (table will be empty/unstyled since `loadQuarantineView` doesn't exist yet — that's expected, fixed in Task 4).
3. Confirm no JS console errors from `showView` itself (a `loadQuarantineView is not defined` error at this point is expected and fine; a `showView is not defined` error would mean this task is broken).

- [ ] **Step 6: Commit**

```bash
git add dashboard_ui/static/dashboard.js
git commit -m "feat: add showView router and shared detail modal primitives"
```

---

### Task 4: Quarantine view — data loading + row detail

**Files:**
- Modify: `dashboard_ui/static/dashboard.js`

**Interfaces:**
- Consumes: `openDetail(title, fields)` from Task 3; `GET /api/aws/quarantine-files?max_items=50` (existing endpoint).
- Produces: `loadQuarantineView()` — called by `showView("quarantine")` from Task 3.

- [ ] **Step 1: Replace `renderQuarantineTable` and add the loader + detail handler**

In `dashboard_ui/static/dashboard.js`, replace the existing `renderQuarantineTable` function with:

```js
let quarantineRows = [];

async function loadQuarantineView() {
  try {
    const data = await fetch("/api/aws/quarantine-files?max_items=50").then(r => r.json());
    quarantineRows = data.files || [];
    renderQuarantineTable(quarantineRows);
  } catch (e) {
    const table = document.getElementById("quarantineTable");
    if (table) table.innerHTML = `<tr><td colspan="7">Error loading quarantine files.</td></tr>`;
  }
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
  const file = quarantineRows[index];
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
```

- [ ] **Step 2: Syntax-check**

Run: `node --check dashboard_ui/static/dashboard.js`
Expected: no output, exit code 0

- [ ] **Step 3: Browser smoke check**

Using chrome-devtools MCP against the running dev server: click `Quarantine` in the sidebar. Confirm the table shows either real quarantined files or the "No threats detected" row (not an error row — check via `list_console_messages` that there's no fetch/JS error). If there is at least one row, click it and confirm the modal opens showing all 13 fields with the row's data (`take_snapshot` or `take_screenshot` to verify).

- [ ] **Step 4: Commit**

```bash
git add dashboard_ui/static/dashboard.js
git commit -m "feat: wire Quarantine view to its own loader and add row detail modal"
```

---

### Task 5: Partners view — data loading + row detail

**Files:**
- Modify: `dashboard_ui/static/dashboard.js`

**Interfaces:**
- Consumes: `openDetail(title, fields)` from Task 3; `GET /api/sftp/users` (existing endpoint).
- Produces: `loadPartnersView()` — called by `showView("partners")` from Task 3.

- [ ] **Step 1: Replace `refreshSftpUsers` with a view loader + detail handler**

Replace the existing `refreshSftpUsers` function in `dashboard_ui/static/dashboard.js` with:

```js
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
```

- [ ] **Step 2: Syntax-check**

Run: `node --check dashboard_ui/static/dashboard.js`
Expected: no output, exit code 0

- [ ] **Step 3: Browser smoke check**

Click `Partners` in the sidebar. Confirm the table populates (or shows "No partners provisioned"). Click a row if present, confirm the modal shows username/home dir/S3 config/raw JSON with no console errors.

- [ ] **Step 4: Commit**

```bash
git add dashboard_ui/static/dashboard.js
git commit -m "feat: wire Partners view to its own loader and add row detail modal"
```

---

### Task 6: Inventory view — File Scans sub-tab

**Files:**
- Modify: `dashboard_ui/static/dashboard.js`

**Interfaces:**
- Consumes: `openDetail(title, fields)` from Task 3; `GET /api/aws/file-scans?max_items=100` from Task 1.
- Produces: `switchInventoryTab(name: "filescans"|"runs")`, `loadInventoryFileScans()`, `refreshInventoryActiveTab()` (stub that only handles `filescans` for now — Task 7 completes it for `runs`).

- [ ] **Step 1: Add the sub-tab switcher and File Scans loader**

Append to `dashboard_ui/static/dashboard.js`:

```js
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

async function loadInventoryFileScans() {
  try {
    const data = await fetch("/api/aws/file-scans?max_items=100").then(r => r.json());
    fileScanRows = data.files || [];
    renderFileScansTable(fileScanRows);
  } catch (e) {
    const table = document.getElementById("fileScansTable");
    if (table) table.innerHTML = `<tr><td colspan="8">Error loading file scans.</td></tr>`;
  }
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
  const file = fileScanRows[index];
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
```

- [ ] **Step 2: Syntax-check**

Run: `node --check dashboard_ui/static/dashboard.js`
Expected: no output, exit code 0

- [ ] **Step 3: Browser smoke check**

Click `Inventory` in the sidebar. Confirm the `File Scans` sub-tab is active and its table populates (clean + quarantine files merged) or shows "No scanned files found". Click a row, confirm the modal shows all 14 fields. Click the `Performance Runs` sub-tab button — it will call `loadInventoryRuns` which doesn't exist yet; confirm this fails silently (the `typeof loadInventoryRuns === "function"` guard prevents a hard crash) and the runs table stays empty — expected, completed in Task 7.

- [ ] **Step 4: Commit**

```bash
git add dashboard_ui/static/dashboard.js
git commit -m "feat: add Inventory File Scans sub-tab with row detail"
```

---

### Task 7: Inventory view — Performance Runs sub-tab, cleanup, full walkthrough

**Files:**
- Modify: `dashboard_ui/static/dashboard.js`

**Interfaces:**
- Consumes: `openDetail(title, fields)` from Task 3; `GET /api/scan-runs` (existing endpoint).
- Produces: `loadInventoryRuns()` — completes the guard added in Task 6's `refreshInventoryActiveTab`.

- [ ] **Step 1: Add the Performance Runs loader**

Append to `dashboard_ui/static/dashboard.js`:

```js
let scanRunRows = [];

async function loadInventoryRuns() {
  try {
    const data = await fetch("/api/scan-runs").then(r => r.json());
    scanRunRows = data.runs || [];
    renderScanRunsTable(scanRunRows);
  } catch (e) {
    const table = document.getElementById("scanRunsTable");
    if (table) table.innerHTML = `<tr><td colspan="7">Error loading performance runs.</td></tr>`;
  }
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
  const run = scanRunRows[index];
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
```

- [ ] **Step 2: Syntax-check**

Run: `node --check dashboard_ui/static/dashboard.js`
Expected: no output, exit code 0

- [ ] **Step 3: Remove dead references and confirm no leftovers**

Run: `grep -n "switchTab\|panel-quarantine\|panel-partners" dashboard_ui/static/dashboard.js dashboard_ui/templates/index.html`
Expected: no output (these were all removed in Tasks 2-3; this is a regression check, not new work).

- [ ] **Step 4: Full manual walkthrough (the spec's testing checklist)**

Using chrome-devtools MCP against the running dev server (`venv/Scripts/python.exe -m uvicorn dashboard_ui.app:app --host 127.0.0.1 --port 8001` from repo root if not already running):

1. Load `/dashboard` — confirm cards populate and it looks unchanged from before this plan.
2. Click `Quarantine` — table loads; click a row — modal shows all tag fields.
3. Click `Partners` — table loads; click a row — modal shows full SFTPGo user detail including raw JSON.
4. Click `Inventory` — `File Scans` sub-tab shows clean+quarantine files with correct `CLEAN`/`INFECTED` badges; switch to `Performance Runs` — shows run history; click a run — modal shows `stdout`/`stderr` in a scrollable `<pre>`.
5. Use `list_network_requests` to confirm that after navigating from `Inventory` back to `Dashboard`, no further requests to `/api/aws/file-scans` or `/api/scan-runs` occur (polling stopped) while `/api/aws/buckets` and `/api/sftp/status` continue every ~10s.

Also run the full backend test suite once more: `venv/Scripts/python.exe -m pytest tests/test_dashboard_app.py -v` — expect 4 passed (3 file-scans tests from Task 1 + 1 markup test from Task 2).

- [ ] **Step 5: Commit**

```bash
git add dashboard_ui/static/dashboard.js
git commit -m "feat: add Inventory Performance Runs sub-tab, complete dashboard nav rework"
```
