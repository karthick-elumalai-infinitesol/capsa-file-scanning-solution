import base64
import csv
import io
import json
import os
import re
import subprocess
import urllib.error
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import boto3
from dotenv import load_dotenv
from fastapi import BackgroundTasks, FastAPI, Form, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from starlette.middleware.sessions import SessionMiddleware


APP_ROOT = Path(__file__).resolve().parents[1]
RESULTS_DIR = Path(os.getenv("DASHBOARD_RESULTS_DIR", str(APP_ROOT / "scan_results")))
RESULTS_FILE = RESULTS_DIR / "performance_runs.json"
SNAPSHOTS_FILE = RESULTS_DIR / "daily_snapshots.json"
SCRIPT_PATH = APP_ROOT / "scripts" / "performance_large_scan_aws.sh"
MAX_SNAPSHOTS = 30

load_dotenv(APP_ROOT / ".env")

AWS_REGION = os.getenv("AWS_REGION", "us-east-2")
AWS_ACCOUNT_ID = os.getenv("AWS_ACCOUNT_ID", "")
STAGING_BUCKET = os.getenv("AWS_STAGING_BUCKET", "")
CLEAN_BUCKET = os.getenv("AWS_CLEAN_BUCKET", "")
QUARANTINE_BUCKET = os.getenv("AWS_QUARANTINE_BUCKET", "")

SFTPGO_URL = os.getenv("SFTPGO_URL", "http://localhost:8090")
SFTPGO_ADMIN_USER = os.getenv("SFTPGO_ADMIN_USER", "admin")
SFTPGO_ADMIN_PASSWORD = os.getenv("SFTPGO_ADMIN_PASSWORD", "")

DASHBOARD_USERNAME = os.getenv("DASHBOARD_USERNAME", "")
DASHBOARD_PASSWORD = os.getenv("DASHBOARD_PASSWORD", "")
SESSION_SECRET_KEY = os.getenv("SESSION_SECRET_KEY", "")


def _sftpgo_token() -> str:
    auth = base64.b64encode(f"{SFTPGO_ADMIN_USER}:{SFTPGO_ADMIN_PASSWORD}".encode()).decode()
    req = urllib.request.Request(
        f"{SFTPGO_URL}/api/v2/token",
        headers={"Authorization": f"Basic {auth}"},
    )
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read().decode())["access_token"]


def _sftpgo_get(path: str) -> dict:
    token = _sftpgo_token()
    req = urllib.request.Request(
        f"{SFTPGO_URL}{path}",
        headers={"Authorization": f"Bearer {token}"},
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read().decode())


def _sftpgo_post(path: str, body: dict) -> dict:
    token = _sftpgo_token()
    req = urllib.request.Request(
        f"{SFTPGO_URL}{path}",
        data=json.dumps(body).encode(),
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read().decode())

RESULTS_DIR.mkdir(exist_ok=True)

app = FastAPI(title="OpenSecOps Analyzer - File Scan Dashboard")
app.add_middleware(SessionMiddleware, secret_key=SESSION_SECRET_KEY)
app.mount("/static", StaticFiles(directory=str(APP_ROOT / "dashboard_ui" / "static")), name="static")
templates = Jinja2Templates(directory=str(APP_ROOT / "dashboard_ui" / "templates"))


@app.middleware("http")
async def no_cache_static(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/static/"):
        # The Lambda deployment zip gives every file a fixed mtime, so
        # StaticFiles' Last-Modified/ETag validators never change between
        # deploys and browsers wrongly keep serving a stale cached copy
        # forever. Force a full fetch every time instead.
        response.headers["Cache-Control"] = "no-store"
    return response

s3_client = boto3.client("s3", region_name=AWS_REGION) if AWS_REGION else None


def now_utc() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")


def load_runs() -> List[Dict[str, Any]]:
    if not RESULTS_FILE.exists():
        return []
    try:
        return json.loads(RESULTS_FILE.read_text())
    except Exception:
        return []


def save_runs(runs: List[Dict[str, Any]]) -> None:
    RESULTS_FILE.write_text(json.dumps(runs, indent=2, default=str))


def load_snapshots() -> List[Dict[str, Any]]:
    if not SNAPSHOTS_FILE.exists():
        return []
    try:
        return json.loads(SNAPSHOTS_FILE.read_text())
    except Exception:
        return []


def save_snapshots(snapshots: List[Dict[str, Any]]) -> None:
    snapshots = sorted(snapshots, key=lambda s: s["date"])[-MAX_SNAPSHOTS:]
    SNAPSHOTS_FILE.write_text(json.dumps(snapshots, indent=2, default=str))


def record_daily_snapshot(counts: Dict[str, Any]) -> List[Dict[str, Any]]:
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    snapshots = load_snapshots()
    entry = next((s for s in snapshots if s["date"] == today), None)
    if entry is None:
        entry = {"date": today}
        snapshots.append(entry)
    entry.update(counts)
    entry["recorded_at"] = now_utc()
    save_snapshots(snapshots)
    return snapshots


def previous_snapshot(snapshots: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    prior = [s for s in snapshots if s["date"] < today]
    return max(prior, key=lambda s: s["date"]) if prior else None


def pct_trend(today_value: float, prior_value: Optional[float]) -> Optional[float]:
    if prior_value is None or prior_value == 0:
        return None
    return round(((today_value - prior_value) / prior_value) * 100, 1)


def fetch_tags_parallel(bucket_name: str, keys: List[str], max_workers: int = 20) -> Dict[str, Dict[str, str]]:
    def _fetch(key: str) -> tuple:
        tags_resp = s3_client.get_object_tagging(Bucket=bucket_name, Key=key)
        return key, {t["Key"]: t["Value"] for t in tags_resp.get("TagSet", [])}

    results: Dict[str, Dict[str, str]] = {}
    if not keys:
        return results
    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        for key, tags in pool.map(_fetch, keys):
            results[key] = tags
    return results


def bucket_stats() -> Dict[str, Dict[str, Any]]:
    buckets = {}
    for zone, bucket_name in [("staging", STAGING_BUCKET), ("clean", CLEAN_BUCKET), ("quarantine", QUARANTINE_BUCKET)]:
        if not bucket_name:
            buckets[zone] = {"bucket": "", "object_count": 0, "size_bytes": 0}
            continue
        try:
            total_size = 0
            count = 0
            paginator = s3_client.get_paginator("list_objects_v2")
            for page in paginator.paginate(Bucket=bucket_name):
                count += len(page.get("Contents", []))
                total_size += sum(obj.get("Size", 0) for obj in page.get("Contents", []))
            buckets[zone] = {"bucket": bucket_name, "object_count": count, "size_bytes": total_size}
        except Exception as exc:
            buckets[zone] = {"bucket": bucket_name, "object_count": 0, "size_bytes": 0, "error": str(exc)}
    return buckets


def calculate_metrics(runs: List[Dict[str, Any]]) -> Dict[str, Any]:
    if not runs:
        return {
            "total_runs": 0,
            "total_files": 0,
            "total_size_mb": 0,
            "completed_runs": 0,
            "failed_runs": 0,
            "running_runs": 0,
            "avg_duration_seconds": 0,
            "throughput_mb_per_min": 0,
            "latest_status": "No Runs",
        }

    total_files = sum(int(r.get("file_count", 0)) * 2 for r in runs)
    total_size_mb = sum(int(r.get("file_count", 0)) * 2 * int(r.get("file_size_mb", 0)) for r in runs)
    completed = [r for r in runs if r.get("status") == "COMPLETED"]
    failed = [r for r in runs if r.get("status") in {"FAILED", "TIMEOUT"}]
    running = [r for r in runs if r.get("status") in {"RUNNING", "QUEUED"}]
    durations = [float(r.get("duration_seconds", 0)) for r in completed if float(r.get("duration_seconds", 0)) > 0]
    avg_duration = round(sum(durations) / len(durations), 2) if durations else 0
    completed_size = sum(int(r.get("file_count", 0)) * 2 * int(r.get("file_size_mb", 0)) for r in completed)
    completed_duration = sum(float(r.get("duration_seconds", 0)) for r in completed)
    throughput = round((completed_size / completed_duration) * 60, 2) if completed_duration > 0 else 0

    return {
        "total_runs": len(runs),
        "total_files": total_files,
        "total_size_mb": total_size_mb,
        "completed_runs": len(completed),
        "failed_runs": len(failed),
        "running_runs": len(running),
        "avg_duration_seconds": avg_duration,
        "throughput_mb_per_min": throughput,
        "latest_status": runs[-1].get("status", "UNKNOWN"),
    }


def run_perf_script(run_id: str, file_count: int, file_size_mb: int, wait_timeout: int, poll_seconds: int) -> None:
    runs = load_runs()
    run = next((item for item in runs if item["run_id"] == run_id), None)
    if not run:
        return

    env = os.environ.copy()
    env.update({
        "FILE_COUNT": str(file_count),
        "FILE_SIZE_MB": str(file_size_mb),
        "WAIT_TIMEOUT_SECONDS": str(wait_timeout),
        "POLL_SECONDS": str(poll_seconds),
        "AWS_REGION": AWS_REGION,
    })

    start = datetime.now(timezone.utc)
    run["status"] = "RUNNING"
    run["started_at"] = now_utc()
    save_runs(runs)

    try:
        completed = subprocess.run(
            ["bash", str(SCRIPT_PATH)],
            cwd=str(APP_ROOT),
            env=env,
            text=True,
            capture_output=True,
            timeout=wait_timeout + 180,
        )
        duration = round((datetime.now(timezone.utc) - start).total_seconds(), 2)
        run.update({
            "completed_at": now_utc(),
            "duration_seconds": duration,
            "stdout": completed.stdout[-12000:],
            "stderr": completed.stderr[-12000:],
            "return_code": completed.returncode,
            "status": "COMPLETED" if completed.returncode == 0 else "FAILED",
        })
    except subprocess.TimeoutExpired as exc:
        duration = round((datetime.now(timezone.utc) - start).total_seconds(), 2)
        run.update({
            "completed_at": now_utc(),
            "duration_seconds": duration,
            "stdout": str(exc.stdout or "")[-12000:],
            "stderr": str(exc.stderr or "")[-12000:],
            "return_code": 124,
            "status": "TIMEOUT",
        })
    except Exception as exc:
        duration = round((datetime.now(timezone.utc) - start).total_seconds(), 2)
        run.update({
            "completed_at": now_utc(),
            "duration_seconds": duration,
            "stdout": "",
            "stderr": str(exc),
            "return_code": 1,
            "status": "FAILED",
        })

    save_runs(runs)


@app.get("/login", response_class=HTMLResponse)
def login_form(request: Request):
    if request.session.get("user"):
        return RedirectResponse("/dashboard", status_code=303)
    return templates.TemplateResponse("login.html", {"request": request, "error": None})


@app.post("/login", response_class=HTMLResponse)
def login_submit(request: Request, username: str = Form(...), password: str = Form(...)):
    if username == DASHBOARD_USERNAME and password == DASHBOARD_PASSWORD:
        request.session["user"] = username
        return RedirectResponse("/dashboard", status_code=303)
    return templates.TemplateResponse(
        "login.html",
        {"request": request, "error": "Invalid username or password."},
        status_code=401,
    )


@app.get("/logout")
def logout(request: Request):
    request.session.clear()
    return RedirectResponse("/login", status_code=303)


@app.get("/", response_class=HTMLResponse)
@app.get("/dashboard", response_class=HTMLResponse)
def dashboard(request: Request):
    if not request.session.get("user"):
        return RedirectResponse("/login", status_code=303)
    return templates.TemplateResponse(
        "index.html",
        {"request": request, "aws_region": AWS_REGION, "aws_account_id": AWS_ACCOUNT_ID},
    )


@app.get("/api/scan-runs")
def scan_runs():
    runs = load_runs()
    return JSONResponse({
        "generated_at": now_utc(),
        "aws_region": AWS_REGION,
        "aws_account_id": AWS_ACCOUNT_ID,
        "metrics": calculate_metrics(runs),
        "runs": list(reversed(runs[-25:])),
    })


@app.get("/api/aws/buckets")
def aws_buckets():
    return JSONResponse({"buckets": bucket_stats()})


@app.get("/api/aws/quarantine-files")
def quarantine_files(max_items: int = 50):
    if not QUARANTINE_BUCKET:
        return JSONResponse({"files": [], "total": 0})
    try:
        files = []
        paginator = s3_client.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=QUARANTINE_BUCKET, PaginationConfig={"MaxItems": max_items}):
            for obj in page.get("Contents", []):
                tags_resp = s3_client.get_object_tagging(Bucket=QUARANTINE_BUCKET, Key=obj["Key"])
                tags = {t["Key"]: t["Value"] for t in tags_resp.get("TagSet", [])}
                files.append({
                    "key": obj["Key"],
                    "size": obj["Size"],
                    "last_modified": str(obj["LastModified"]),
                    "tags": tags,
                })
        return JSONResponse({"files": files, "total": len(files)})
    except Exception as exc:
        return JSONResponse({"files": [], "total": 0, "error": str(exc)})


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


@app.get("/api/aws/download-url")
def download_url(zone: str, key: str):
    bucket_map = {"staging": STAGING_BUCKET, "clean": CLEAN_BUCKET, "quarantine": QUARANTINE_BUCKET}
    bucket_name = bucket_map.get(zone)
    if not bucket_name:
        return JSONResponse({"error": "Invalid bucket zone"}, status_code=400)
    try:
        filename = key.split("/")[-1]
        url = s3_client.generate_presigned_url(
            "get_object",
            Params={
                "Bucket": bucket_name,
                "Key": key,
                "ResponseContentDisposition": f'attachment; filename="{filename}"',
            },
            ExpiresIn=300,
        )
        return JSONResponse({"url": url})
    except Exception as exc:
        return JSONResponse({"error": str(exc)}, status_code=500)


@app.get("/api/aws/detection-summary")
def detection_summary():
    if not QUARANTINE_BUCKET:
        return JSONResponse({"by_threat": {}, "by_company": {}, "total_quarantined": 0})
    try:
        by_threat = {}
        by_company = {}
        total = 0
        paginator = s3_client.get_paginator("list_objects_v2")
        for page in paginator.paginate(Bucket=QUARANTINE_BUCKET):
            for obj in page.get("Contents", []):
                total += 1
                tags_resp = s3_client.get_object_tagging(Bucket=QUARANTINE_BUCKET, Key=obj["Key"])
                tags = {t["Key"]: t["Value"] for t in tags_resp.get("TagSet", [])}
                threat = tags.get("scan:threat-name", "UNKNOWN")
                company = tags.get("source:company", "UNKNOWN")
                by_threat[threat] = by_threat.get(threat, 0) + 1
                by_company[company] = by_company.get(company, 0) + 1
        return JSONResponse({"by_threat": by_threat, "by_company": by_company, "total_quarantined": total})
    except Exception as exc:
        return JSONResponse({"by_threat": {}, "by_company": {}, "total_quarantined": 0, "error": str(exc)})


@app.get("/api/dashboard/overview")
def dashboard_overview():
    buckets = bucket_stats()
    staging = buckets["staging"]
    clean = buckets["clean"]
    quarantine = buckets["quarantine"]
    storage_gb = round((staging["size_bytes"] + clean["size_bytes"] + quarantine["size_bytes"]) / (1024 ** 3), 2)

    active_partners = None
    try:
        users_data = _sftpgo_get("/api/v2/users?limit=100")
        users = users_data if isinstance(users_data, list) else users_data.get("data", [])
        active_partners = len(users)
    except Exception:
        active_partners = None

    snapshots = record_daily_snapshot({
        "staging_count": staging["object_count"],
        "clean_count": clean["object_count"],
        "quarantine_count": quarantine["object_count"],
        "storage_gb": storage_gb,
        **({"active_partners": active_partners} if active_partners is not None else {}),
    })
    prior = previous_snapshot(snapshots)

    stats = {
        "staging": {"value": staging["object_count"], "size_bytes": staging["size_bytes"],
                    "trend_pct": pct_trend(staging["object_count"], prior.get("staging_count") if prior else None)},
        "clean": {"value": clean["object_count"], "size_bytes": clean["size_bytes"],
                  "trend_pct": pct_trend(clean["object_count"], prior.get("clean_count") if prior else None)},
        "quarantine": {"value": quarantine["object_count"], "size_bytes": quarantine["size_bytes"],
                       "trend_pct": pct_trend(quarantine["object_count"], prior.get("quarantine_count") if prior else None)},
        "storage_gb": {"value": storage_gb,
                       "trend_pct": pct_trend(storage_gb, prior.get("storage_gb") if prior else None)},
        "active_partners": {"value": active_partners,
                             "trend_pct": pct_trend(active_partners, prior.get("active_partners") if prior and active_partners is not None else None)
                             if active_partners is not None else None},
        "pipeline_status": "Degraded" if (staging.get("error") or clean.get("error") or quarantine.get("error")) else "Operational",
    }

    history = [
        {
            "date": s["date"],
            "staging": s.get("staging_count", 0),
            "clean": s.get("clean_count", 0),
            "quarantine": s.get("quarantine_count", 0),
        }
        for s in sorted(snapshots, key=lambda s: s["date"])[-7:]
    ]

    top_threats: List[Dict[str, Any]] = []
    recent_activity: List[Dict[str, Any]] = []
    try:
        threat_counts: Dict[str, int] = {}
        scan_events = []
        for zone, bucket_name in [("clean", CLEAN_BUCKET), ("quarantine", QUARANTINE_BUCKET)]:
            if not bucket_name:
                continue
            paginator = s3_client.get_paginator("list_objects_v2")
            for page in paginator.paginate(Bucket=bucket_name, PaginationConfig={"MaxItems": 60}):
                for obj in page.get("Contents", []):
                    tags_resp = s3_client.get_object_tagging(Bucket=bucket_name, Key=obj["Key"])
                    tags = {t["Key"]: t["Value"] for t in tags_resp.get("TagSet", [])}
                    threat = tags.get("scan:threat-name", "")
                    if zone == "quarantine" and threat and threat.upper() not in {"NONE", "UNKNOWN", ""}:
                        threat_counts[threat] = threat_counts.get(threat, 0) + 1
                    scan_events.append({
                        "file": obj["Key"].split("/")[-1],
                        "status": tags.get("scan:status", "UNKNOWN"),
                        "company": tags.get("source:company", ""),
                        "timestamp": str(obj["LastModified"]),
                    })
        top_threats = sorted(
            [{"name": name, "count": count} for name, count in threat_counts.items()],
            key=lambda t: t["count"], reverse=True,
        )[:5]

        scan_events.sort(key=lambda e: e["timestamp"], reverse=True)
        for event in scan_events[:8]:
            if event["status"] == "INFECTED":
                recent_activity.append({
                    "type": "threat", "title": f"Threat detected: {event['file']}",
                    "detail": "Quarantined", "timestamp": event["timestamp"],
                })
            else:
                recent_activity.append({
                    "type": "clean", "title": f"File scanned and cleaned: {event['file']}",
                    "detail": "Clean bucket", "timestamp": event["timestamp"],
                })
    except Exception:
        pass

    files_by_status = {
        "clean": clean["object_count"],
        "quarantine": quarantine["object_count"],
        "in_progress": staging["object_count"],
        "total": clean["object_count"] + quarantine["object_count"] + staging["object_count"],
    }

    return JSONResponse({
        "generated_at": now_utc(),
        "stats": stats,
        "history": history,
        "files_by_status": files_by_status,
        "top_threats": top_threats,
        "recent_activity": recent_activity,
    })


@app.get("/api/sftp/status")
def sftp_status():
    try:
        status = _sftpgo_get("/api/v2/status")
        version_info = _sftpgo_get("/api/v2/version")
        connections = _sftpgo_get("/api/v2/connections")
        users_data = _sftpgo_get("/api/v2/users?limit=100")
        users = users_data if isinstance(users_data, list) else users_data.get("data", [])
        return JSONResponse({
            "status": "online",
            "version": version_info.get("version", "unknown"),
            "build_date": version_info.get("build_date", ""),
            "features": version_info.get("features", []),
            "commit_hash": version_info.get("commit_hash", ""),
            "uptime": status.get("uptime", 0),
            "active_connections": len(connections) if isinstance(connections, list) else 0,
            "total_users": len(users),
            "providers": {
                "s3_bucket": os.getenv("AWS_STAGING_BUCKET", ""),
                "s3_region": os.getenv("AWS_REGION", ""),
            },
        })
    except Exception as exc:
        return JSONResponse({"status": "offline", "error": str(exc)})


@app.get("/api/sftp/users")
def sftp_users():
    try:
        users_data = _sftpgo_get("/api/v2/users?limit=100")
        users = users_data if isinstance(users_data, list) else users_data.get("data", [])
        return JSONResponse({"users": users})
    except Exception as exc:
        return JSONResponse({"users": [], "error": str(exc)})


_SAFE_PATH_SEGMENT = re.compile(r"^[A-Za-z0-9_-]{1,63}$")


@app.post("/api/sftp/users")
def create_sftp_user(payload: Dict[str, Any]):
    username = payload.get("username")
    password = payload.get("password")
    company = payload.get("company")
    if not username or not password or not company:
        return JSONResponse({"error": "username, password and company are required"}, status_code=400)
    if not _SAFE_PATH_SEGMENT.match(username) or not _SAFE_PATH_SEGMENT.match(company):
        return JSONResponse(
            {"error": "username and company must be 1-63 characters of letters, digits, '_' or '-'"},
            status_code=400,
        )
    home_dir = f"/srv/sftpgo/data/{company}/{username}"
    body = {
        "username": username,
        "password": password,
        "status": 1,
        "home_dir": home_dir,
        "permissions": {"/": ["*"]},
    }
    try:
        user = _sftpgo_post("/api/v2/users", body)
        return JSONResponse({"created": True, "username": user.get("username"), "company": company, "home_dir": home_dir})
    except urllib.error.HTTPError as exc:
        return JSONResponse({"created": False, "error": exc.read().decode()}, status_code=exc.code)
    except Exception as exc:
        return JSONResponse({"created": False, "error": str(exc)}, status_code=500)


@app.get("/api/report/csv")
def download_csv():
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["run_id", "status", "file_count", "file_size_mb", "total_size_mb",
                     "duration_seconds", "started_at", "completed_at", "return_code"])
    for run in load_runs():
        writer.writerow([
            run.get("run_id"), run.get("status"), run.get("file_count"),
            run.get("file_size_mb"), run.get("total_size_mb"),
            run.get("duration_seconds"), run.get("started_at"),
            run.get("completed_at"), run.get("return_code"),
        ])
    return JSONResponse({"csv": output.getvalue()})


@app.get("/api/report/summary")
def report_summary(company: str = ""):
    company = company.strip()
    counts = {"staging": 0, "clean": 0, "quarantine": 0}
    sizes = {"staging": 0, "clean": 0, "quarantine": 0}
    errors: Dict[str, str] = {}

    if STAGING_BUCKET:
        try:
            paginator = s3_client.get_paginator("list_objects_v2")
            prefix = f"{company}/" if company else ""
            for page in paginator.paginate(Bucket=STAGING_BUCKET, Prefix=prefix):
                for obj in page.get("Contents", []):
                    counts["staging"] += 1
                    sizes["staging"] += obj.get("Size", 0)
        except Exception as exc:
            errors["staging"] = str(exc)

    for zone, bucket_name in [("clean", CLEAN_BUCKET), ("quarantine", QUARANTINE_BUCKET)]:
        if not bucket_name:
            continue
        try:
            paginator = s3_client.get_paginator("list_objects_v2")
            objects = []
            for page in paginator.paginate(Bucket=bucket_name):
                objects.extend(page.get("Contents", []))

            if company:
                tags_by_key = fetch_tags_parallel(bucket_name, [obj["Key"] for obj in objects])
                objects = [obj for obj in objects if tags_by_key.get(obj["Key"], {}).get("source:company", "") == company]

            counts[zone] = len(objects)
            sizes[zone] = sum(obj.get("Size", 0) for obj in objects)
        except Exception as exc:
            errors[zone] = str(exc)

    total = counts["staging"] + counts["clean"] + counts["quarantine"]

    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["CAPSA File Scan Summary Report"])
    writer.writerow(["Generated At", now_utc()])
    writer.writerow(["Partner Filter", company or "All Partners"])
    writer.writerow([])
    writer.writerow(["Metric", "File Count", "Total Size (bytes)"])
    writer.writerow(["Incoming (Staging)", counts["staging"], sizes["staging"]])
    writer.writerow(["Clean", counts["clean"], sizes["clean"]])
    writer.writerow(["Quarantined", counts["quarantine"], sizes["quarantine"]])
    writer.writerow(["Total", total, sizes["staging"] + sizes["clean"] + sizes["quarantine"]])
    if errors:
        writer.writerow([])
        writer.writerow(["Warnings"])
        for zone, msg in errors.items():
            writer.writerow([zone, msg])

    return JSONResponse({
        "generated_at": now_utc(),
        "company": company or None,
        "counts": counts,
        "sizes": sizes,
        "total": total,
        "errors": errors,
        "csv": output.getvalue(),
    })


@app.get("/api/report/file-scans")
def report_file_scans():
    try:
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow([
            "key", "bucket", "size_bytes", "last_modified",
            "scan_status", "scan_engine", "scan_timestamp", "threat_name",
            "company", "batch_id", "review_status", "original_path",
            "data_classification", "hipaa_compliance",
        ])
        for zone, bucket_name in [("clean", CLEAN_BUCKET), ("quarantine", QUARANTINE_BUCKET)]:
            if not bucket_name:
                continue
            paginator = s3_client.get_paginator("list_objects_v2")
            for page in paginator.paginate(Bucket=bucket_name):
                for obj in page.get("Contents", []):
                    tags_resp = s3_client.get_object_tagging(Bucket=bucket_name, Key=obj["Key"])
                    tags = {t["Key"]: t["Value"] for t in tags_resp.get("TagSet", [])}
                    writer.writerow([
                        obj["Key"], zone, obj["Size"], str(obj["LastModified"]),
                        tags.get("scan:status", ""), tags.get("scan:engine", ""),
                        tags.get("scan:timestamp", ""), tags.get("scan:threat-name", ""),
                        tags.get("source:company", ""), tags.get("migration:batch-id", ""),
                        tags.get("review:status", ""), tags.get("source:original-path", ""),
                        tags.get("data:classification", ""), tags.get("compliance:hipaa", ""),
                    ])
        return JSONResponse({"csv": output.getvalue()})
    except Exception as exc:
        return JSONResponse({"csv": "", "error": str(exc)})


@app.post("/api/aws/file-scans/delete")
def delete_file_scans(payload: Dict[str, Any]):
    files = payload.get("files", [])
    if not files:
        return JSONResponse({"deleted": 0, "errors": [], "error": "No files provided"}, status_code=400)
    bucket_map = {"clean": CLEAN_BUCKET, "quarantine": QUARANTINE_BUCKET}
    deleted = 0
    errors = []
    for entry in files:
        key = entry.get("key")
        zone = entry.get("bucket")
        bucket_name = bucket_map.get(zone)
        if not key or not bucket_name:
            errors.append({"key": key, "error": "Invalid key or bucket zone"})
            continue
        try:
            s3_client.delete_object(Bucket=bucket_name, Key=key)
            deleted += 1
        except Exception as exc:
            errors.append({"key": key, "error": str(exc)})
    return JSONResponse({"deleted": deleted, "errors": errors})


@app.post("/api/start-scan")
def start_scan(background_tasks: BackgroundTasks, payload: Dict[str, Any]):
    file_count = int(payload.get("file_count", 5))
    file_size_mb = int(payload.get("file_size_mb", 100))
    wait_timeout = int(payload.get("wait_timeout_seconds", 1800))
    poll_seconds = int(payload.get("poll_seconds", 10))
    run_id = str(uuid.uuid4())[:8]

    runs = load_runs()
    runs.append({
        "run_id": run_id,
        "status": "QUEUED",
        "file_count": file_count,
        "file_size_mb": file_size_mb,
        "total_size_mb": file_count * 2 * file_size_mb,
        "wait_timeout_seconds": wait_timeout,
        "poll_seconds": poll_seconds,
        "created_at": now_utc(),
        "started_at": "-",
        "completed_at": "-",
        "duration_seconds": 0,
        "stdout": "",
        "stderr": "",
        "return_code": None,
    })
    save_runs(runs)
    background_tasks.add_task(run_perf_script, run_id, file_count, file_size_mb, wait_timeout, poll_seconds)
    return JSONResponse({
        "message": "Scan started",
        "run_id": run_id,
        "command": f"FILE_COUNT={file_count} FILE_SIZE_MB={file_size_mb} WAIT_TIMEOUT_SECONDS={wait_timeout} POLL_SECONDS={poll_seconds} ./scripts/performance_large_scan_aws.sh",
    })
