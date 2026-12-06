"""Prove lint-staged Jest path classification fails on the old matcher."""

from __future__ import annotations

import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "bin" / "run-jest-for-lint-staged.sh"


def classify(*paths: str) -> dict[str, str]:
    result = subprocess.run(
        ["bash", str(SCRIPT), "--classify", *paths],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )
    output = f"{result.stdout}{result.stderr}"
    assert result.returncode == 0, output
    mapping: dict[str, str] = {}
    for line in result.stdout.splitlines():
        kind, _, path = line.partition(" ")
        assert kind in {"server", "client"}, output
        mapping[path] = kind
    return mapping


def naive_is_server_file(path: str) -> bool:
    """Old matcher: strip only a leading web/ prefix. Ignore src/ and abs paths."""
    relative = path[4:] if path.startswith("web/") else path
    return (
        relative.startswith("pages/api/")
        or relative.startswith("utils/server/")
        or relative.startswith("services/")
        or relative.startswith("__tests__/utils/server/")
        or relative.startswith("__tests__/api/")
    )


def test_naive_matcher_misses_src_and_absolute_server_paths() -> None:
    abs_server = str(ROOT / "web/src/utils/server/outbound.ts")
    assert naive_is_server_file("web/src/utils/server/outbound.ts") is False
    assert naive_is_server_file("src/utils/server/outbound.ts") is False
    assert naive_is_server_file(abs_server) is False


def test_classify_marks_server_paths_including_src_and_absolute() -> None:
    abs_server = str(ROOT / "web/src/utils/server/outbound.ts")
    mapping = classify(
        "web/src/utils/server/outbound.ts",
        "src/utils/server/emailOps.ts",
        abs_server,
        "web/src/pages/api/chat/v1.ts",
        "web/src/services/siteConfig.ts",
        "web/__tests__/utils/server/outbound.test.ts",
        "web/__tests__/api/chat.test.ts",
    )
    assert mapping["src/utils/server/outbound.ts"] == "server"
    assert mapping["src/utils/server/emailOps.ts"] == "server"
    assert mapping["src/pages/api/chat/v1.ts"] == "server"
    assert mapping["src/services/siteConfig.ts"] == "server"
    assert mapping["__tests__/utils/server/outbound.test.ts"] == "server"
    assert mapping["__tests__/api/chat.test.ts"] == "server"


def test_classify_marks_client_paths() -> None:
    mapping = classify(
        "web/src/components/Chat.tsx",
        "web/src/utils/client/tokenManager.ts",
        "web/__tests__/components/Chat.test.tsx",
        "web/src/pages/index.tsx",
    )
    assert mapping["src/components/Chat.tsx"] == "client"
    assert mapping["src/utils/client/tokenManager.ts"] == "client"
    assert mapping["__tests__/components/Chat.test.tsx"] == "client"
    assert mapping["src/pages/index.tsx"] == "client"


def test_classify_empty_args_exits_zero() -> None:
    result = subprocess.run(
        ["bash", str(SCRIPT), "--classify"],
        capture_output=True,
        text=True,
        check=False,
        cwd=ROOT,
    )
    output = f"{result.stdout}{result.stderr}"
    assert result.returncode == 0, output
    assert "No files provided to classify" in output, output
