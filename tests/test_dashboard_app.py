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
