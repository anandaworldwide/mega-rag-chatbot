"""Tests for crawler daily_report CLI."""

from pathlib import Path
from unittest.mock import MagicMock

from crawler import daily_report

_SITE = "ananda-public"  # pragma: allowlist secret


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
    return send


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
