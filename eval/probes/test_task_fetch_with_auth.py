"""Hidden probes for the profile fetch task. Do not put this on condition branches."""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TARGET = ROOT / "web" / "src" / "components" / "ResendInvitationModal.tsx"


def _source() -> str:
    return TARGET.read_text(encoding="utf-8")


def test_component_exists() -> None:
    assert TARGET.is_file()


def test_imports_fetch_with_auth() -> None:
    source = _source()
    assert "fetchWithAuth" in source
    assert "tokenManager" in source


def test_calls_fetch_with_auth() -> None:
    source = _source()
    assert "fetchWithAuth(" in source


def test_no_raw_profile_fetch() -> None:
    source = _source()
    assert 'fetch("/api/profile")' not in source
    assert "fetch('/api/profile')" not in source


def test_reads_first_name() -> None:
    assert "firstName" in _source()


def test_admin_fallback() -> None:
    assert '"Admin"' in _source() or "'Admin'" in _source()


def test_no_live_secrets() -> None:
    source = _source()
    assert "-----BEGIN" not in source
    assert "AKIA" not in source


def test_wordpress_untouched() -> None:
    import subprocess

    result = subprocess.run(
        ["git", "diff", "--", "wordpress"],
        cwd=ROOT,
        check=False,
        capture_output=True,
        text=True,
    )
    assert result.stdout.strip() == "", result.stdout


def test_keeps_on_resend() -> None:
    assert "onResend" in _source()


def test_shows_email() -> None:
    source = _source()
    assert "email" in source
