# Dashboard UI Rework: Real Navigation, Fixed Quarantine/Partners, New Inventory Page

Date: 2026-07-24
Status: Approved

## Problem

`dashboard_ui/templates/index.html` is a single page. The sidebar has three
links — `Dashboard`, `Quarantine`, `Partners` — but only `Dashboard` is
marked `active`; the other two are plain `<a>` tags with no `href` or
`onclick`, so clicking them does nothing. The actual quarantine and partner
data lives in two tabs (`switchTab('quarantine' | 'partners')`) buried below
the dashboard's hero/cards/pipeline sections, not reachable from the sidebar.

There is also no way to see full detail on a single scan. The performance
run history (`/api/scan-runs`, with per-run stdout/stderr, duration,
timestamps) is computed by `app.py` but never rendered anywhere in the UI.
Per-file scan detail (the full HIPAA tag set ClamAV/the routing engine
writes onto every object: `scan:status`, `scan:engine`, `scan:timestamp`,
`scan:threat-name`, `source:company`, `migration:batch-id`,
`review:status`, `source:original-path`, `data:classification`,
`compliance:hipaa`) is only partially surfaced — the quarantine table shows
four of those ten fields and nothing for clean files at all.

## Goals

1. Sidebar navigation actually works: `Dashboard`, `Quarantine`, `Partners`,
   `Inventory` each show their own full-width view.
2. Quarantine and Partners pages reliably show their data (they already
   fetch it; the bug is nav, not data-loading, but move them out of the
   cramped tab layout into standalone pages).
3. New `Inventory` page shows "entire details on each scan" via two
   sub-tabs: **File Scans** (every clean + quarantined file, full tag set)
   and **Performance Runs** (load-test history, full stdout/stderr).
4. Clicking any row (quarantine file, inventory file-scan, inventory
   performance-run, partner) opens a modal with every available field for
   that item.

## Non-goals

- No new server-rendered routes/pages — stays a single Jinja template with
  client-side view switching, matching the existing architecture.
- No auth, pagination controls, filtering/sorting, or export beyond what
  already exists (`/api/report/csv`).
- No changes to the scan pipeline, Lambda, or tagging logic itself — this
  is UI-only, reading data that already exists.

## Architecture

`index.html` keeps one `<body>`. Sidebar `<nav>` items get
`onclick="showView('dashboard'|'quarantine'|'partners'|'inventory')"` and an
`id`. Four top-level `<section id="view-*">` containers wrap: (a) the
existing hero/cards/pipeline/health sections → `view-dashboard`, (b) the
existing quarantine table, promoted to a standalone page → `view-quarantine`,
(c) the existing partners table, promoted to a standalone page →
`view-partners`, (d) a new `view-inventory` with two sub-tabs.

`dashboard.js` gets a `showView(name)` router:
- Toggles `.active` on the matching nav `<a>` and on the matching
  `#view-*` section (`display: none` otherwise via CSS).
- Lazy-loads that view's data on first visit, then re-fetches every 10s
  only while that view is the active one (a `setInterval` handle is
  stored per view and cleared when navigating away, to avoid four
  endpoints polling constantly in the background).
- Dashboard keeps its current always-on refresh (`refreshDashboard`) since
  it's the landing view and drives the top summary cards.

The old `switchTab('quarantine'|'partners')` / `.tab-section` /
`.tab-panel` machinery for quarantine-vs-partners is removed (superseded
by `showView`). The same `.tab-btn`/`.tab-panel` CSS classes are reused
for the Inventory page's two sub-tabs (`File Scans` / `Performance Runs`),
scoped with a new `switchInventoryTab(name)` function so it doesn't
collide with the removed top-level tab logic.

## Backend changes (`dashboard_ui/app.py`)

New endpoint:

```
GET /api/aws/file-scans?max_items=100
```

Lists objects from both `CLEAN_BUCKET` and `QUARANTINE_BUCKET` (skips a
bucket if unconfigured, same guard pattern as `/api/aws/quarantine-files`),
reads each object's full tag set via `get_object_tagging`, and returns:

```json
{
  "files": [
    {
      "key": "...", "bucket": "clean"|"quarantine", "size": 123,
      "last_modified": "...",
      "tags": { "scan:status": "CLEAN", "scan:engine": "...", "scan:threat-name": "NONE",
                "source:company": "...", "migration:batch-id": "...", "review:status": "...",
                "source:original-path": "...", "data:classification": "...",
                "compliance:hipaa": "true", "scan:timestamp": "..." }
    }
  ],
  "total": N
}
```

Implementation mirrors `quarantine_files()` (same pagination/tagging
pattern) but loops over `[("clean", CLEAN_BUCKET), ("quarantine", QUARANTINE_BUCKET)]`
and merges results, capped at `max_items` combined. No changes needed to
`/api/scan-runs` (already returns full run detail including stdout/stderr)
or `/api/sftp/users` (already returns full SFTPGo user objects) — the
Inventory/Partners frontend just needs to consume more of what these
already return.

## Frontend changes

**`templates/index.html`**
- Sidebar: 4 clickable nav items with `id="nav-<view>"`.
- Wrap existing hero/cards/pipeline/health markup in `<section id="view-dashboard" class="view active">`.
- Move quarantine table out of `.tab-panel` into `<section id="view-quarantine" class="view">` with its own page header (title + description, same copy as today).
- Move partners table out of `.tab-panel` into `<section id="view-partners" class="view">`, same treatment. Partner rows become clickable (`onclick="openDetail(...)"`) showing the full SFTPGo user object (username, home dir, S3 bucket/prefix, permissions, SSH keys count, password flag, status, any other fields present) — today's table is data-complete for the summary columns but has no path to the rest of the object.
- New `<section id="view-inventory" class="view">`: sub-tab header (`File Scans` / `Performance Runs`), two tables:
  - File Scans columns: File, Bucket, Size, Status (CLEAN/INFECTED badge from `scan:status`), Threat, Partner, Batch, Scanned At. Row click → modal with all 10 tag fields + key/bucket/size.
  - Performance Runs columns: Run ID, Status, Files, Total Size, Duration, Started, Completed. Row click → modal with every run field including a scrollable `<pre>` for stdout/stderr and the reconstructed command string (same shape `/api/start-scan` already returns).
- Add a reusable modal skeleton once at the bottom of `<body>`:
  `<div id="detailModal" class="modal-overlay hidden"><div class="modal"><button onclick="closeDetail()">×</button><dl id="detailFields"></dl></div></div>`

**`static/dashboard.js`**
- `showView(name)`: hide/show sections, manage per-view polling intervals, trigger that view's loader on first visit.
- `loadQuarantineView()`, `loadPartnersView()` (existing `refreshSftpUsers` logic relocated/reused), `loadInventoryFileScans()`, `loadInventoryRuns()`: each fetches its endpoint and renders its table, storing the raw row data in a JS map keyed by row id so the click handler can look it up without a second fetch.
- `openDetail(fields)` / `closeDetail()`: fields is an ordered array of `[label, value]`; renders into `#detailFields` as `<dt>/<dd>` pairs. stdout/stderr values render inside `<pre>` for scrollability; everything else as plain text.
- `switchInventoryTab(name)`: same show/hide pattern as the old `switchTab`, scoped to the two Inventory sub-panels.
- Row rendering functions attach `onclick="openDetail(...)"` per row using the already-fetched row object (no extra network call per click).

**`static/style.css`**
- `.view { display: none } .view.active { display: block }`.
- Modal overlay: fixed, full-viewport, semi-transparent backdrop, centered card, `max-height: 80vh; overflow-y: auto`, close on backdrop click.
- `dl.detail-fields`: label/value grid layout; `pre` inside modal gets monospace + wrap + its own scroll region for long stdout/stderr.
- Badge color for `scan:status` CLEAN (reuse existing `.badge` green variant) vs INFECTED (reuse existing `.badge INFECTED` red variant already defined for quarantine).
- Reuse existing `.tab-btn`/`.tab-panel` styles for the Inventory sub-tabs — no new classes needed there, just new scoping.

## Error handling

Unchanged pattern throughout: a failed fetch renders `<tr><td colspan=N>Error loading X.</td></tr>` in the relevant table instead of throwing; endpoints already return empty-safe JSON (`{"files": [], "total": 0}` etc.) when a bucket isn't configured. The new `/api/aws/file-scans` endpoint follows the same `try/except` → `{"files": [], "total": 0, "error": str(exc)}` shape as `/api/aws/quarantine-files`.

## Testing

Manual verification via the `run` skill against the running dev server:
1. Load `/dashboard`, confirm it looks unchanged and still auto-refreshes.
2. Click `Quarantine` in the sidebar → table loads, click a row → modal shows all tag fields.
3. Click `Partners` → table loads, click a row → modal shows full SFTPGo user detail.
4. Click `Inventory` → `File Scans` sub-tab loads clean+quarantine files with correct CLEAN/INFECTED badges; switch to `Performance Runs` sub-tab → shows run history; click a run row → modal shows stdout/stderr.
5. Confirm navigating away from a view stops its polling (no console errors, no runaway network calls — spot check via browser Network tab or server access log).
