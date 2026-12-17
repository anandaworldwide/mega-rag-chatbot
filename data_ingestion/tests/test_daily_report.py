"""Tests for crawler daily_report CLI."""

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import MagicMock
from zoneinfo import ZoneInfo

from crawler import daily_report

_SITE = "ananda-public"  # pragma: allowlist secret
_SECRET = "super-secret-wiki-token"

_HEALTHY_QUEUE = {
    "pending": 0,
    "processing": 0,
    "visited": 10,
    "failed": 0,
    "deleted": 0,
    "total": 10,
    "ready_to_process": 0,
}
_HEALTHY_ACTIVITY = {
    "urls_processed": 5,
    "last_crawl_time": "2026-12-17T08:00:00Z",
}

_FIXED_NOW = datetime(2026, 12, 17, 16, 0, tzinfo=UTC)
_FRIDAY_PT = datetime(2026, 12, 18, 8, 0, tzinfo=ZoneInfo("America/Los_Angeles"))


def _stub_report_io(monkeypatch) -> MagicMock:
    """Mock DB, email, and logging so main() makes no network or file calls."""
    send = MagicMock(return_value=True)
    monkeypatch.setattr(
        daily_report, "get_database_path", lambda _site: Path("/tmp/fake.db")
    )
    # ready_to_process > 0 and urls_processed == 0 => NEEDS ATTENTION, so the
    # send-gate always allows the email even without --force.
    monkeypatch.setattr(
        daily_report,
        "query_queue_stats",
        lambda _path: {
            "pending": 1,
            "processing": 0,
            "visited": 0,
            "failed": 0,
            "deleted": 0,
            "total": 1,
            "ready_to_process": 5,
        },
    )
    monkeypatch.setattr(
        daily_report,
        "query_recent_activity",
        lambda _path, hours=24: {"urls_processed": 0, "last_crawl_time": None},
    )
    monkeypatch.setattr(daily_report, "send_ops_alert_sync", send)
    monkeypatch.setattr(daily_report.logging, "basicConfig", lambda **_kwargs: None)
    monkeypatch.setenv(
        "WIKI_SYNC_STATUS_FILE", "/tmp/wiki-sync-status-absent-for-tests.json"
    )
    return send


def _write_wiki_status(path: Path, **fields) -> Path:
    payload = {
        "last_success_at": (_FIXED_NOW - timedelta(minutes=30)).strftime(
            "%Y-%m-%dT%H:%M:%SZ"
        ),
        "recent_failures": [],
        "last_run_status": "success",
        "key_missing": False,
    }
    payload.update(fields)
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def _load(path: Path, **fields) -> dict:
    _write_wiki_status(path, **fields)
    return daily_report.load_wiki_sync_health(path, now=_FIXED_NOW)


def test_main_without_force_passes_send_gate(monkeypatch):
    """main() with --site and no --force reads args.force with no AttributeError."""
    send = _stub_report_io(monkeypatch)
    monkeypatch.setattr("sys.argv", ["daily_report.py", "--site", _SITE])

    result = daily_report.main()

    assert result == 0
    send.assert_called_once()


def test_force_flag_sets_args_force_true(monkeypatch):
    """--force sets args.force to True."""
    _stub_report_io(monkeypatch)
    captured = {}

    def capture_should_send(*, status, force=False, now=None):
        captured["force"] = force
        return False

    monkeypatch.setattr("sys.argv", ["daily_report.py", "--site", _SITE, "--force"])
    monkeypatch.setattr(daily_report, "should_send_report", capture_should_send)

    result = daily_report.main()

    assert result == 0
    assert captured["force"] is True


def test_wiki_sync_healthy_section(tmp_path: Path) -> None:
    health = _load(tmp_path / "wiki-sync-status.json")
    assert health["installed"] is True
    assert health["unhealthy"] is False
    assert health["reason"] is None
    assert health["failures_24h"] == 0
    assert health["key_missing"] is False

    body = daily_report.format_report(_SITE, _HEALTHY_QUEUE, _HEALTHY_ACTIVITY, health)
    assert "Wiki sync: not installed" not in body
    assert "Last successful run:" in body
    assert "Failed runs (last 24h): 0" in body
    assert "NOTION_WIKI_API_KEY missing on last run: no" in body
    assert "UNHEALTHY: wiki sync" not in body
    assert body.startswith("=== Crawler Health Summary ===")
    assert "Status: HEALTHY" in body


def test_wiki_sync_stale_threshold_is_eight_hours() -> None:
    assert daily_report.WIKI_SYNC_STALE_HOURS == 8


def test_wiki_sync_within_eight_hours_stays_healthy(tmp_path: Path) -> None:
    last = (_FIXED_NOW - timedelta(hours=7, minutes=30)).strftime("%Y-%m-%dT%H:%M:%SZ")
    health = _load(
        tmp_path / "wiki-sync-status.json",
        last_success_at=last,
        last_run_status="success",
        recent_failures=[],
    )
    assert health["unhealthy"] is False
    assert health["reason"] is None
    assert (
        daily_report.determine_health_status(_HEALTHY_QUEUE, _HEALTHY_ACTIVITY, health)
        == "HEALTHY"
    )


def test_wiki_sync_stale_marks_unhealthy(tmp_path: Path) -> None:
    last = (_FIXED_NOW - timedelta(hours=9)).strftime("%Y-%m-%dT%H:%M:%SZ")
    health = _load(
        tmp_path / "wiki-sync-status.json",
        last_success_at=last,
        last_run_status="success",
        recent_failures=[],
    )
    assert health["unhealthy"] is True
    assert health["reason"] == "wiki sync stale 9h"
    assert (
        daily_report.determine_health_status(_HEALTHY_QUEUE, _HEALTHY_ACTIVITY, health)
        == "UNHEALTHY"
    )

    body = daily_report.format_report(_SITE, _HEALTHY_QUEUE, _HEALTHY_ACTIVITY, health)
    assert body.startswith(
        "========================================\nUNHEALTHY: wiki sync stale 9h\n"
        "========================================\n"
    )
    assert "Status: UNHEALTHY" in body
    subject = daily_report.generate_subject_line(
        _SITE, 0, 5, "UNHEALTHY", wiki_reason=health["reason"]
    )
    assert subject.startswith("[Vivek] UNHEALTHY: wiki sync stale 9h - Crawler Report:")


def test_wiki_sync_no_success_while_file_exists_is_unhealthy(tmp_path: Path) -> None:
    health = _load(
        tmp_path / "wiki-sync-status.json",
        last_success_at=None,
        last_run_status="failure",
        recent_failures=[_FIXED_NOW.strftime("%Y-%m-%dT%H:%M:%SZ")],
        key_missing=False,
    )
    assert health["unhealthy"] is True
    assert health["reason"] == "wiki sync stale"


def test_wiki_sync_key_missing_marks_unhealthy(tmp_path: Path) -> None:
    last = (_FIXED_NOW - timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%SZ")
    health = _load(
        tmp_path / "wiki-sync-status.json",
        last_success_at=last,
        last_run_status="key_missing",
        key_missing=True,
    )
    assert health["unhealthy"] is True
    assert health["reason"] == "wiki sync key missing"
    assert (
        daily_report.determine_health_status(_HEALTHY_QUEUE, _HEALTHY_ACTIVITY, health)
        == "UNHEALTHY"
    )

    body = daily_report.format_report(_SITE, _HEALTHY_QUEUE, _HEALTHY_ACTIVITY, health)
    assert body.startswith(
        "========================================\nUNHEALTHY: wiki sync key missing\n"
        "========================================\n"
    )
    assert "NOTION_WIKI_API_KEY missing on last run: yes" in body
    subject = daily_report.generate_subject_line(
        _SITE, 0, 5, "UNHEALTHY", wiki_reason=health["reason"]
    )
    assert subject.startswith(
        "[Vivek] UNHEALTHY: wiki sync key missing - Crawler Report:"
    )


def test_wiki_sync_not_installed_is_not_unhealthy(tmp_path: Path) -> None:
    missing = tmp_path / "absent.json"
    health = daily_report.load_wiki_sync_health(missing, now=_FIXED_NOW)
    assert health["installed"] is False
    assert health["unhealthy"] is False
    assert health["reason"] is None
    assert (
        daily_report.determine_health_status(_HEALTHY_QUEUE, _HEALTHY_ACTIVITY, health)
        == "HEALTHY"
    )

    body = daily_report.format_report(_SITE, _HEALTHY_QUEUE, _HEALTHY_ACTIVITY, health)
    assert "Wiki sync: not installed" in body
    assert "UNHEALTHY: wiki sync" not in body
    assert body.startswith("=== Crawler Health Summary ===")
    subject = daily_report.generate_subject_line(_SITE, 0, 5, "HEALTHY")
    assert "UNHEALTHY" not in subject
    assert "wiki sync" not in subject


def test_wiki_alert_block_absent_when_healthy_or_not_installed(tmp_path: Path) -> None:
    healthy = _load(tmp_path / "ok.json")
    missing = daily_report.load_wiki_sync_health(tmp_path / "nope.json", now=_FIXED_NOW)
    for health in (healthy, missing):
        body = daily_report.format_report(
            _SITE, _HEALTHY_QUEUE, _HEALTHY_ACTIVITY, health
        )
        assert not body.startswith("========================================")
        assert "UNHEALTHY: wiki sync" not in body


def test_should_send_report_unhealthy_on_any_day() -> None:
    assert _FRIDAY_PT.weekday() == 4
    assert daily_report.should_send_report(status="UNHEALTHY", now=_FRIDAY_PT) is True
    assert daily_report.should_send_report(status="HEALTHY", now=_FRIDAY_PT) is False


def test_wiki_report_does_not_include_secret(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("NOTION_WIKI_API_KEY", _SECRET)
    status_path = tmp_path / "wiki-sync-status.json"
    health = _load(status_path, key_missing=True, last_run_status="key_missing")
    body = daily_report.format_report(_SITE, _HEALTHY_QUEUE, _HEALTHY_ACTIVITY, health)
    subject = daily_report.generate_subject_line(
        _SITE, 0, 5, "UNHEALTHY", wiki_reason=health["reason"]
    )
    raw = status_path.read_text(encoding="utf-8")
    assert _SECRET not in raw
    assert _SECRET not in body
    assert _SECRET not in subject
    parsed = json.loads(raw)
    assert set(parsed) <= {
        "last_success_at",
        "recent_failures",
        "last_run_status",
        "key_missing",
    }


def test_daily_report_service_exposes_status_via_data_mount() -> None:
    repo = Path(__file__).resolve().parents[2]
    unit = (
        repo
        / "data_ingestion"
        / "crawler"
        / "deploy"
        / "vm"
        / "ananda-crawler-daily-report.service"  # pragma: allowlist secret
    )
    text = unit.read_text(encoding="utf-8")
    assert "-v /srv/ananda-crawler:/app/data" in text  # pragma: allowlist secret
    assert "-e DATA_DIR=/app/data" in text
    assert "wiki-sync-status.json" in text


def test_main_unhealthy_wiki_sends_subject_and_alert(
    monkeypatch, tmp_path: Path
) -> None:
    send = _stub_report_io(monkeypatch)
    monkeypatch.setattr(
        daily_report,
        "query_queue_stats",
        lambda _path: _HEALTHY_QUEUE,
    )
    monkeypatch.setattr(
        daily_report,
        "query_recent_activity",
        lambda _path, hours=24: _HEALTHY_ACTIVITY,
    )
    last = (datetime.now(UTC) - timedelta(hours=9, minutes=10)).strftime(
        "%Y-%m-%dT%H:%M:%SZ"
    )
    status_path = tmp_path / "wiki-sync-status.json"
    _write_wiki_status(status_path, last_success_at=last)
    monkeypatch.setenv("WIKI_SYNC_STATUS_FILE", str(status_path))
    monkeypatch.setattr("sys.argv", ["daily_report.py", "--site", _SITE])

    result = daily_report.main()

    assert result == 0
    send.assert_called_once()
    kwargs = send.call_args.kwargs
    assert "UNHEALTHY: wiki sync stale 9h" in kwargs["subject"]
    assert kwargs["message"].startswith(
        "========================================\nUNHEALTHY: wiki sync stale 9h\n"
    )
