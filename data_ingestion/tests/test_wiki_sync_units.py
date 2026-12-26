"""Parse wiki-sync systemd units and test the host wrapper."""

from __future__ import annotations

import json
import os
import signal
import stat
import subprocess
import sys
import time
from pathlib import Path

import pytest

from data_ingestion.crawler.bin.sync_notion_wiki import WIKI_SITE, run_sync
from data_ingestion.notion.client import (
    MISSING_WIKI_API_KEY_MESSAGE,
    require_wiki_api_key,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
VM_DIR = REPO_ROOT / "data_ingestion" / "crawler" / "deploy" / "vm"
SERVICE = VM_DIR / "ananda-wiki-sync.service"  # pragma: allowlist secret
TIMER = VM_DIR / "ananda-wiki-sync.timer"  # pragma: allowlist secret
WRAPPER = VM_DIR / "ananda-wiki-sync.sh"  # pragma: allowlist secret
ENV_PATH = "/srv/ananda-crawler/env/.env.ananda"  # pragma: allowlist secret
LOCK_PATH = "/srv/ananda-crawler/wiki-sync.lock"  # pragma: allowlist secret


def _run_wrapper(env: dict[str, str], **kwargs) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(WRAPPER)],
        env={**os.environ, **env},
        capture_output=True,
        text=True,
        check=False,
        **kwargs,
    )


def _write_env(path: Path, body: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(body, encoding="utf-8")


def _fake_docker(tmp_path: Path, exit_code: int = 0) -> Path:
    docker = tmp_path / "fake-docker"
    log = tmp_path / "docker-args.txt"
    docker.write_text(
        f"#!/bin/bash\nprintf '%s\\0' \"$@\" > '{log}'\nexit {exit_code}\n",
        encoding="utf-8",
    )
    docker.chmod(docker.stat().st_mode | stat.S_IEXEC)
    return docker


def _status_path(tmp_path: Path) -> Path:
    return tmp_path / "wiki-sync-status.json"


def _read_status(tmp_path: Path) -> dict:
    return json.loads(_status_path(tmp_path).read_text(encoding="utf-8"))


def _assert_status_has_no_secret(tmp_path: Path) -> dict:
    raw = _status_path(tmp_path).read_text(encoding="utf-8")
    assert "test-token" not in raw
    payload = json.loads(raw)
    assert set(payload) == {
        "last_success_at",
        "recent_failures",
        "last_run_status",
        "key_missing",
    }
    return payload


def test_timer_is_persistent_every_3_hours_at_30_pacific() -> None:
    text = TIMER.read_text(encoding="utf-8")
    assert "OnCalendar=*-*-* 00/3:30:00" in text
    assert "Timezone=America/Los_Angeles" in text
    assert "Persistent=true" in text
    assert "every 3 hours" in text.lower()
    assert TIMER.stem == SERVICE.stem
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("Unit="):
            assert stripped == f"Unit={SERVICE.name}"


def test_service_runs_wrapper_with_env_file_path() -> None:
    text = SERVICE.read_text(encoding="utf-8")
    script = "/usr/local/bin/ananda-wiki-sync.sh"  # pragma: allowlist secret
    assert f"ExecStart={script}" in text
    assert ENV_PATH in text
    assert "NOTION_WIKI_API_KEY" in text
    assert LOCK_PATH in text
    assert "flock" in text
    assert "TimeoutStartSec=5400" in text
    wrapper = WRAPPER.read_text(encoding="utf-8")
    container = None
    for line in wrapper.splitlines():
        if line.startswith("CONTAINER_NAME="):
            container = line.split("=", 1)[1].split("#")[0].strip().strip('"')
            break
    assert container
    assert container.endswith("wiki-sync-run")
    stop_post = [
        line.strip()
        for line in text.splitlines()
        if line.strip().startswith("ExecStopPost=")
    ]
    assert len(stop_post) == 1
    assert stop_post[0].startswith("ExecStopPost=-/bin/bash -c")
    assert "SERVICE_RESULT" in stop_post[0]
    assert '"timeout"' in stop_post[0]
    assert "docker rm -f" in stop_post[0]
    assert container in stop_post[0]
    assert "--name" in wrapper
    assert '--name "${CONTAINER_NAME}"' in wrapper or f"--name {container}" in wrapper
    assert "cleanup_own_container" in wrapper
    assert "CONTAINER_STARTED=1" in wrapper
    assert "trap cleanup_own_container TERM INT" in wrapper
    assert 'wait "${docker_pid}"' in wrapper


def test_wrapper_holds_lock_and_points_at_env_file() -> None:
    text = WRAPPER.read_text(encoding="utf-8")
    assert "flock -n 9" in text
    assert ENV_PATH in text or ".env.${SITE}" in text
    assert "NOTION_WIKI_API_KEY" in text
    assert MISSING_WIKI_API_KEY_MESSAGE in text
    assert "sync_notion_wiki.py" in text
    assert '--site "${SITE}"' in text
    assert "wiki-sync.lock" in text
    assert "wiki-sync-status.json" in text


def test_require_wiki_api_key_rejects_missing_and_blank(monkeypatch) -> None:
    monkeypatch.delenv("NOTION_WIKI_API_KEY", raising=False)
    with pytest.raises(SystemExit, match="Sync did not start"):
        require_wiki_api_key()
    with pytest.raises(SystemExit, match="Sync did not start"):
        require_wiki_api_key("   ")
    with pytest.raises(SystemExit, match="Sync did not start"):
        require_wiki_api_key("")
    assert require_wiki_api_key(" token ") == "token"


def test_run_sync_checks_key_before_bucket(monkeypatch) -> None:
    monkeypatch.delenv("NOTION_WIKI_API_KEY", raising=False)
    called: list[str] = []
    monkeypatch.setattr(
        "data_ingestion.crawler.bin.sync_notion_wiki.get_bucket_name",
        lambda: called.append("bucket") or "bucket",
    )
    with pytest.raises(SystemExit, match=MISSING_WIKI_API_KEY_MESSAGE):
        run_sync(WIKI_SITE)
    assert called == []


def test_wrapper_missing_env_file_fails_before_docker(tmp_path: Path) -> None:
    docker = _fake_docker(tmp_path)
    result = _run_wrapper(
        {
            "DATA_ROOT": str(tmp_path / "data"),
            "ENV_FILE": str(tmp_path / "missing.env"),
            "LOCK_FILE": str(tmp_path / "wiki-sync.lock"),
            "DOCKER": str(docker),
        }
    )
    assert result.returncode == 1
    assert MISSING_WIKI_API_KEY_MESSAGE in result.stderr
    assert not (tmp_path / "docker-args.txt").exists()
    payload = _assert_status_has_no_secret(tmp_path)
    assert payload["last_run_status"] == "key_missing"
    assert payload["key_missing"] is True
    assert payload["last_success_at"] is None
    assert len(payload["recent_failures"]) == 1


@pytest.mark.parametrize(
    "body",
    [
        "",
        "OPENAI_API_KEY=x\n",
        "NOTION_WIKI_API_KEY=\n",
        "NOTION_WIKI_API_KEY=   \n",
        'NOTION_WIKI_API_KEY=""\n',
        "NOTION_WIKI_API_KEY=''\n",
        "# NOTION_WIKI_API_KEY=secret\nOPENAI_API_KEY=x\n",
    ],
)
def test_wrapper_empty_key_fails_before_docker(tmp_path: Path, body: str) -> None:
    env_file = tmp_path / "env" / ".env.ananda"  # pragma: allowlist secret
    _write_env(env_file, body)
    docker = _fake_docker(tmp_path)
    result = _run_wrapper(
        {
            "ENV_FILE": str(env_file),
            "LOCK_FILE": str(tmp_path / "wiki-sync.lock"),
            "DOCKER": str(docker),
        }
    )
    assert result.returncode == 1
    assert MISSING_WIKI_API_KEY_MESSAGE in result.stderr
    assert "test-token" not in result.stdout
    assert "test-token" not in result.stderr
    assert not (tmp_path / "docker-args.txt").exists()
    payload = _assert_status_has_no_secret(tmp_path)
    assert payload["last_run_status"] == "key_missing"
    assert payload["key_missing"] is True
    assert "secret" not in _status_path(tmp_path).read_text(encoding="utf-8")


def test_wrapper_runs_docker_when_key_is_set(tmp_path: Path) -> None:
    env_file = tmp_path / "env" / ".env.ananda"  # pragma: allowlist secret
    _write_env(env_file, "NOTION_WIKI_API_KEY=test-token\n")
    docker = _fake_docker(tmp_path)
    log = tmp_path / "docker-args.txt"
    result = _run_wrapper(
        {
            "ENV_FILE": str(env_file),
            "LOCK_FILE": str(tmp_path / "wiki-sync.lock"),
            "DOCKER": str(docker),
            "CRAWLER_IMAGE": "ananda-crawler:latest",  # pragma: allowlist secret
            "SITE": "ananda",  # pragma: allowlist secret
        }
    )
    assert result.returncode == 0, result.stderr
    assert MISSING_WIKI_API_KEY_MESSAGE not in result.stderr
    assert "test-token" not in result.stdout
    assert "test-token" not in result.stderr
    args = log.read_bytes().split(b"\0")
    joined = b" ".join(args).decode()
    assert "--env-file" in joined
    assert str(env_file) in joined
    assert "ananda-crawler:latest" in joined  # pragma: allowlist secret
    assert "/app/crawler/bin/sync_notion_wiki.py" in joined
    assert "--site" in joined
    assert "ananda" in joined  # pragma: allowlist secret
    assert "--name" in joined
    assert "ananda-wiki-sync-run" in joined  # pragma: allowlist secret
    payload = _assert_status_has_no_secret(tmp_path)
    assert payload["last_run_status"] == "success"
    assert payload["key_missing"] is False
    assert payload["last_success_at"]
    assert payload["recent_failures"] == []


def test_wrapper_lock_blocks_a_second_run(tmp_path: Path) -> None:
    env_file = tmp_path / "env" / ".env.ananda"  # pragma: allowlist secret
    _write_env(env_file, "NOTION_WIKI_API_KEY=test-token\n")
    lock_file = tmp_path / "wiki-sync.lock"
    holder = subprocess.Popen(
        [
            "bash",
            "-c",
            f"exec 9>'{lock_file}'; flock -n 9; sleep 30",
        ]
    )
    try:
        deadline = time.time() + 2
        while time.time() < deadline:
            if lock_file.exists() and lock_file.stat().st_size >= 0:
                # flock is held once the holder opens the fd
                check = subprocess.run(
                    ["flock", "-n", str(lock_file), "true"],
                    check=False,
                )
                if check.returncode != 0:
                    break
            time.sleep(0.05)
        docker = _fake_docker(tmp_path)
        result = _run_wrapper(
            {
                "ENV_FILE": str(env_file),
                "LOCK_FILE": str(lock_file),
                "DOCKER": str(docker),
            }
        )
        assert result.returncode == 1
        assert "already holds the lock" in result.stderr
        assert not (tmp_path / "docker-args.txt").exists()
        assert not _status_path(tmp_path).exists()
    finally:
        holder.terminate()
        holder.wait(timeout=5)


def test_wrapper_quoted_key_does_not_print_secret(tmp_path: Path) -> None:
    env_file = tmp_path / "env" / ".env.ananda"  # pragma: allowlist secret
    _write_env(env_file, 'export NOTION_WIKI_API_KEY="test-token"\n')
    docker = _fake_docker(tmp_path)
    result = _run_wrapper(
        {
            "ENV_FILE": str(env_file),
            "LOCK_FILE": str(tmp_path / "wiki-sync.lock"),
            "DOCKER": str(docker),
        }
    )
    assert result.returncode == 0, result.stderr
    assert "test-token" not in result.stdout
    assert "test-token" not in result.stderr
    assert (tmp_path / "docker-args.txt").exists()
    payload = _assert_status_has_no_secret(tmp_path)
    assert payload["last_run_status"] == "success"
    assert payload["key_missing"] is False


def test_wrapper_writes_failure_status_and_keeps_last_success(tmp_path: Path) -> None:
    env_file = tmp_path / "env" / ".env.ananda"  # pragma: allowlist secret
    _write_env(env_file, "NOTION_WIKI_API_KEY=test-token\n")
    prior = {
        "last_success_at": "2026-12-17T12:00:00Z",
        "recent_failures": [],
        "last_run_status": "success",
        "key_missing": False,
    }
    _status_path(tmp_path).write_text(json.dumps(prior), encoding="utf-8")
    docker = _fake_docker(tmp_path, exit_code=1)
    result = _run_wrapper(
        {
            "ENV_FILE": str(env_file),
            "LOCK_FILE": str(tmp_path / "wiki-sync.lock"),
            "DOCKER": str(docker),
        }
    )
    assert result.returncode == 1
    payload = _assert_status_has_no_secret(tmp_path)
    assert payload["last_run_status"] == "failure"
    assert payload["key_missing"] is False
    assert payload["last_success_at"] == "2026-12-17T12:00:00Z"
    assert len(payload["recent_failures"]) == 1


def test_sync_script_is_importable() -> None:
    assert WIKI_SITE == "ananda"  # pragma: allowlist secret
    assert Path(
        sys.modules["data_ingestion.crawler.bin.sync_notion_wiki"].__file__
    ).name == ("sync_notion_wiki.py")


def _container_name() -> str:
    for line in WRAPPER.read_text(encoding="utf-8").splitlines():
        if line.startswith("CONTAINER_NAME="):
            return line.split("=", 1)[1].split("#")[0].strip().strip('"')
    raise AssertionError("CONTAINER_NAME is missing")


def _exec_stop_post_script() -> str:
    for line in SERVICE.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if not stripped.startswith("ExecStopPost="):
            continue
        payload = stripped.split("=", 1)[1]
        if payload.startswith("-"):
            payload = payload[1:]
        prefix = "/bin/bash -c "
        assert payload.startswith(prefix), payload
        rest = payload[len(prefix) :].split("  #", 1)[0].strip()
        assert rest.startswith("'") and rest.endswith("'"), rest
        return rest[1:-1]
    raise AssertionError("ExecStopPost is missing")


def _run_exec_stop_post(tmp_path: Path, service_result: str) -> Path:
    docker = tmp_path / "stop-post-docker"
    log = tmp_path / "stop-post-docker-args.txt"
    docker.write_text(
        f"#!/bin/bash\nprintf '%s\\0' \"$@\" > '{log}'\nexit 0\n",
        encoding="utf-8",
    )
    docker.chmod(docker.stat().st_mode | stat.S_IEXEC)
    script = _exec_stop_post_script().replace("/usr/bin/docker", str(docker))
    result = subprocess.run(
        ["bash", "-c", script],
        env={**os.environ, "SERVICE_RESULT": service_result},
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr + result.stdout
    return log


def test_busy_lock_exec_stop_post_does_not_remove_container(tmp_path: Path) -> None:
    env_file = tmp_path / "env" / ".env.busy"
    _write_env(env_file, "NOTION_WIKI_API_KEY=test-token\n")
    lock_file = tmp_path / "wiki-sync.lock"
    holder = subprocess.Popen(
        ["bash", "-c", f"exec 9>'{lock_file}'; flock -n 9; sleep 30"]
    )
    try:
        held = False
        deadline = time.time() + 2
        while time.time() < deadline:
            if lock_file.exists() and lock_file.stat().st_size >= 0:
                check = subprocess.run(
                    ["flock", "-n", str(lock_file), "true"],
                    check=False,
                )
                if check.returncode != 0:
                    held = True
                    break
            time.sleep(0.05)
        assert held, "lock holder did not acquire the flock"
        docker = _fake_docker(tmp_path)
        result = _run_wrapper(
            {
                "ENV_FILE": str(env_file),
                "LOCK_FILE": str(lock_file),
                "DOCKER": str(docker),
            }
        )
        assert result.returncode == 1
        assert "already holds the lock" in result.stderr
        assert not (tmp_path / "docker-args.txt").exists()
        log = _run_exec_stop_post(tmp_path, "exit-code")
        assert not log.exists()
    finally:
        holder.terminate()
        holder.wait(timeout=5)


def test_exec_stop_post_timeout_removes_container(tmp_path: Path) -> None:
    log = _run_exec_stop_post(tmp_path, "timeout")
    joined = b" ".join(log.read_bytes().split(b"\0")).decode()
    assert "rm" in joined
    assert "-f" in joined
    assert _container_name() in joined


def test_exec_stop_post_exit_code_does_not_remove_container(tmp_path: Path) -> None:
    log = _run_exec_stop_post(tmp_path, "exit-code")
    assert not log.exists()


def test_wrapper_sigterm_removes_only_its_container(tmp_path: Path) -> None:
    env_file = tmp_path / "env" / ".env.term"
    _write_env(env_file, "NOTION_WIKI_API_KEY=test-token\n")
    flag = tmp_path / "stop-flag"
    log = tmp_path / "docker-args.txt"
    docker = tmp_path / "fake-docker"
    docker.write_text(
        "#!/bin/bash\n"
        f"printf '%s\\0' \"$@\" >> '{log}'\n"
        f"printf '\\n' >> '{log}'\n"
        'if [[ "$1" == "run" ]]; then\n'
        f"  while [[ ! -f '{flag}' ]]; do sleep 0.05; done\n"
        "  exit 137\n"
        "fi\n"
        'if [[ "$1" == "rm" ]]; then\n'
        f"  touch '{flag}'\n"
        "  exit 0\n"
        "fi\n"
        "exit 0\n",
        encoding="utf-8",
    )
    docker.chmod(docker.stat().st_mode | stat.S_IEXEC)
    proc = subprocess.Popen(
        ["bash", str(WRAPPER)],
        env={
            **os.environ,
            "ENV_FILE": str(env_file),
            "LOCK_FILE": str(tmp_path / "wiki-sync.lock"),
            "DOCKER": str(docker),
            "DATA_ROOT": str(tmp_path / "data"),
        },
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    try:
        deadline = time.time() + 5
        while time.time() < deadline:
            if log.exists() and b"run" in log.read_bytes():
                break
            time.sleep(0.05)
        else:
            raise AssertionError("docker run never started")
        os.kill(proc.pid, signal.SIGTERM)
        proc.wait(timeout=5)
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait(timeout=5)
    raw = log.read_bytes()
    assert b"rm" in raw
    assert b"-f" in raw
    assert _container_name().encode() in raw
