#!/usr/bin/env python3
"""
Daily crawler operations report.

Generates a daily report of crawler health including:
- Queue status (pending, processing, completed, failed)
- URLs processed in last 24 hours
- Last successful crawl time
- Optional CloudWatch log errors (last 24 hours) when AWS credentials and log group are available

Usage:
    python -m crawler.daily_report --site ananda-public
"""

import argparse
import json
import logging
import os
import re
import sqlite3
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

# Import from crawler submodules (support both module and direct execution)
try:
    from .config import crawler_log_format
except ImportError:
    from config import crawler_log_format  # type: ignore[import-not-found]

# Import email utilities
sys.path.append(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from pyutil.email_ops import get_site_shortname, send_ops_alert_sync

# Optional AWS imports
try:
    import boto3
    from botocore.exceptions import BotoCoreError, ClientError

    AWS_AVAILABLE = True
except ImportError:
    AWS_AVAILABLE = False
    boto3 = None  # type: ignore[assignment]
    BotoCoreError = Exception  # type: ignore[assignment, misc]
    ClientError = Exception  # type: ignore[assignment, misc]

logger = logging.getLogger(__name__)

# Pacific timezone for report display
PACIFIC_TZ = ZoneInfo("America/Los_Angeles")

WIKI_SYNC_STATUS_FILENAME = "wiki-sync-status.json"
# 8 hours: a 3-hour cadence plus a ~70 minute run stays healthy.
# Two missed cycles (about 6 hours plus run time) still alert.
WIKI_SYNC_STALE_HOURS = 8
WIKI_SYNC_FAILURE_WINDOW_HOURS = 24
WIKI_SYNC_DEFAULT_HOST_DIR = Path("/srv/ananda-crawler")  # pragma: allowlist secret

SQLITE_NORMALIZED_NEXT_CRAWL = "datetime(replace(substr(next_crawl,1,19),'T',' '))"
SQLITE_NORMALIZED_RETRY_AFTER = "datetime(replace(substr(retry_after,1,19),'T',' '))"


def format_timestamp_pacific(timestamp_str: str | None) -> str:
    """Convert a timestamp string to Pacific time format.

    Args:
        timestamp_str: Timestamp string in ISO format or SQLite format (YYYY-MM-DD HH:MM:SS)

    Returns:
        Formatted timestamp string in Pacific time, or original if parsing fails
    """
    if not timestamp_str:
        return "Never (or database error)"

    try:
        # Parse the timestamp - handle both ISO format and SQLite format
        if "T" in timestamp_str:
            # ISO format: 2026-01-20T00:22:25.883577
            dt = datetime.fromisoformat(timestamp_str.replace("Z", "+00:00"))
        else:
            # SQLite format: 2026-01-20 00:22:25
            dt = datetime.strptime(timestamp_str, "%Y-%m-%d %H:%M:%S")

        # If naive datetime, assume UTC
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=ZoneInfo("UTC"))

        # Convert to Pacific time
        pacific_dt = dt.astimezone(PACIFIC_TZ)

        month_name = pacific_dt.strftime("%B")
        day = pacific_dt.day
        hour_12 = pacific_dt.hour % 12 or 12
        minute = pacific_dt.strftime("%M")
        am_pm = pacific_dt.strftime("%p")
        tz_abbr = pacific_dt.strftime("%Z")

        return f"{month_name} {day}, {hour_12}:{minute} {am_pm} {tz_abbr}."
    except (ValueError, TypeError) as e:
        logger.warning(f"Could not parse timestamp '{timestamp_str}': {e}")
        return timestamp_str


def wiki_sync_status_path() -> Path:
    """Resolve the wiki-sync status JSON path.

    The daily report container mounts the crawler data root at DATA_DIR=/app/data.
    """
    explicit = os.getenv("WIKI_SYNC_STATUS_FILE")
    if explicit:
        return Path(explicit)
    data_dir = os.getenv("DATA_DIR")
    if data_dir:
        return Path(data_dir) / WIKI_SYNC_STATUS_FILENAME
    return WIKI_SYNC_DEFAULT_HOST_DIR / WIKI_SYNC_STATUS_FILENAME


def _parse_iso_utc(value: str) -> datetime | None:
    """Parse an ISO-8601 timestamp. Naive values are UTC."""
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed


def _empty_wiki_health(*, installed: bool = False) -> dict[str, Any]:
    return {
        "installed": installed,
        "last_success_at": None,
        "last_success_pacific": None,
        "failures_24h": 0,
        "key_missing": False,
        "unhealthy": False,
        "reason": None,
    }


def _count_recent_failures(failures: object, cutoff: datetime) -> int:
    if not isinstance(failures, list):
        return 0
    count = 0
    for item in failures:
        if not isinstance(item, str):
            continue
        parsed = _parse_iso_utc(item)
        if parsed is not None and parsed >= cutoff:
            count += 1
    return count


def _stale_reason(last_success_at: str | None, current: datetime) -> str | None:
    if not last_success_at:
        return "wiki sync stale"
    success_dt = _parse_iso_utc(last_success_at)
    if success_dt is None:
        return "wiki sync stale"
    age = current - success_dt
    if age > timedelta(hours=WIKI_SYNC_STALE_HOURS):
        hours = int(age.total_seconds() // 3600)
        return f"wiki sync stale {hours}h"
    return None


def load_wiki_sync_health(
    path: Path | None = None,
    *,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Read wiki-sync status JSON. A missing file means the timer is not installed."""
    current = now or datetime.now(UTC)
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    status_path = path or wiki_sync_status_path()
    if not status_path.exists():
        return _empty_wiki_health(installed=False)

    health = _empty_wiki_health(installed=True)
    try:
        loaded = json.loads(status_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, TypeError):
        health["unhealthy"] = True
        health["reason"] = "wiki sync stale"
        return health
    if not isinstance(loaded, dict):
        health["unhealthy"] = True
        health["reason"] = "wiki sync stale"
        return health

    key_missing = bool(loaded.get("key_missing"))
    health["key_missing"] = key_missing
    last_success = loaded.get("last_success_at")
    if isinstance(last_success, str) and last_success.strip():
        health["last_success_at"] = last_success
        health["last_success_pacific"] = format_timestamp_pacific(last_success)
    cutoff = current - timedelta(hours=WIKI_SYNC_FAILURE_WINDOW_HOURS)
    health["failures_24h"] = _count_recent_failures(
        loaded.get("recent_failures"), cutoff
    )
    if key_missing:
        health["unhealthy"] = True
        health["reason"] = "wiki sync key missing"
        return health
    stale = _stale_reason(health["last_success_at"], current)
    if stale:
        health["unhealthy"] = True
        health["reason"] = stale
    return health


def get_database_path(site_id: str) -> Path:
    """Get the path to the crawler database for the given site."""
    # Support DATA_DIR environment variable for EFS mounts (cloud deployment)
    data_dir = os.getenv("DATA_DIR")
    if data_dir:
        db_dir = Path(data_dir) / "db"
    else:
        # Local development
        script_dir = Path(__file__).resolve().parent
        db_dir = script_dir / "db"

    db_path = db_dir / f"crawler_queue_{site_id}.db"
    return db_path


def query_queue_stats(db_path: Path) -> dict[str, Any]:
    """Query SQLite database for queue statistics."""
    stats = {
        "pending": 0,
        "processing": 0,
        "visited": 0,
        "failed": 0,
        "deleted": 0,
        "total": 0,
        "ready_to_process": 0,  # URLs ready to crawl right now
    }

    if not db_path.exists():
        logger.warning(f"Database file not found: {db_path}")
        return stats

    try:
        conn = sqlite3.connect(str(db_path))
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        # Get counts by status
        cursor.execute(
            """
            SELECT status, COUNT(*) as count 
            FROM crawl_queue 
            GROUP BY status
            """
        )
        for row in cursor.fetchall():
            status = row["status"]
            count = row["count"]
            if status in stats:
                stats[status] = count
            stats["total"] += count

        # Count URLs ready to process right now:
        # - pending URLs with no retry delay (or retry delay expired)
        # - visited URLs that are due for re-crawl
        cursor.execute(
            f"""
            SELECT COUNT(*) as count
            FROM crawl_queue 
            WHERE (
                (status = 'pending' AND (retry_after IS NULL OR {SQLITE_NORMALIZED_RETRY_AFTER} <= datetime('now'))) 
                OR 
                (status = 'visited' AND {SQLITE_NORMALIZED_NEXT_CRAWL} <= datetime('now'))
            )
            """
        )
        result = cursor.fetchone()
        if result:
            stats["ready_to_process"] = result["count"]

        conn.close()
    except Exception as e:
        logger.error(f"Error querying database: {e}")
        return stats

    return stats


def query_recent_activity(db_path: Path, hours: int = 24) -> dict[str, Any]:
    """Query database for URLs processed in the last N hours."""
    activity = {
        "urls_processed": 0,
        "last_crawl_time": None,
    }

    if not db_path.exists():
        return activity

    try:
        conn = sqlite3.connect(str(db_path))
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()

        # Calculate cutoff time
        cutoff_time = datetime.now() - timedelta(hours=hours)
        cutoff_str = cutoff_time.strftime("%Y-%m-%d %H:%M:%S")

        # Count URLs processed (visited) in last 24 hours
        cursor.execute(
            """
            SELECT COUNT(*) as count
            FROM crawl_queue
            WHERE status = 'visited'
            AND last_crawl >= ?
            """,
            (cutoff_str,),
        )
        result = cursor.fetchone()
        if result:
            activity["urls_processed"] = result["count"]

        # Get most recent successful crawl time
        cursor.execute(
            """
            SELECT MAX(last_crawl) as last_crawl
            FROM crawl_queue
            WHERE status = 'visited'
            AND last_crawl IS NOT NULL
            """
        )
        result = cursor.fetchone()
        if result and result["last_crawl"]:
            activity["last_crawl_time"] = result["last_crawl"]

        conn.close()
    except Exception as e:
        logger.error(f"Error querying recent activity: {e}")

    return activity


# Regex pattern to match "404" as a whole word (compiled once at module level)
_404_PATTERN = re.compile(r"\b404\b")


def _process_cloudwatch_events(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Extract and filter error events from CloudWatch log events."""
    errors = []
    for event in events:
        timestamp_ms = event.get("timestamp", 0)
        # CloudWatch timestamps are in UTC
        timestamp_dt = datetime.fromtimestamp(timestamp_ms / 1000, tz=ZoneInfo("UTC"))
        # Convert to Pacific time for display
        pacific_dt = timestamp_dt.astimezone(PACIFIC_TZ)
        message = event.get("message", "").strip()

        # Skip 404 errors - they're expected in crawlers and not consequential
        # Check for "404" as a whole word using word boundaries
        if message and not _404_PATTERN.search(message):
            errors.append(
                {
                    "timestamp": pacific_dt.strftime("%Y-%m-%d %I:%M:%S %p %Z"),
                    "message": message,
                }
            )
    return errors


def _handle_cloudwatch_exception(e: Exception) -> bool:
    """Handle CloudWatch-specific exceptions. Returns True if handled."""
    if not AWS_AVAILABLE:
        return False

    try:
        from botocore.exceptions import (  # type: ignore[import-not-found]
            BotoCoreError,
            ClientError,
        )

        # Use modern union syntax for isinstance (Python 3.10+)
        if isinstance(e, BotoCoreError | ClientError):
            logger.error(f"AWS CloudWatch error: {e}")
            return True
    except ImportError:
        pass

    return False


def query_cloudwatch_errors(log_group: str, hours: int = 24) -> list[dict[str, Any]]:
    """Query CloudWatch Logs for ERROR level entries from last N hours."""
    errors = []

    if not AWS_AVAILABLE or boto3 is None:
        logger.warning("boto3 not available - cannot query CloudWatch")
        return errors

    try:
        assert boto3 is not None  # Type guard for linter
        logs_client = boto3.client(
            "logs",
            region_name=os.getenv("AWS_REGION", "us-west-1"),
            aws_access_key_id=os.getenv("AWS_ACCESS_KEY_ID"),
            aws_secret_access_key=os.getenv("AWS_SECRET_ACCESS_KEY"),
        )

        # Calculate start time (N hours ago)
        start_time = int((datetime.now() - timedelta(hours=hours)).timestamp() * 1000)
        end_time = int(datetime.now().timestamp() * 1000)

        # Query for ERROR level log entries
        # Filter pattern matches log lines containing "ERROR" (case-sensitive)
        # Our logs are formatted as "ERROR - message" so this will match ERROR level logs
        response = logs_client.filter_log_events(
            logGroupName=log_group,
            startTime=start_time,
            endTime=end_time,
            filterPattern="ERROR",  # Matches any log line containing "ERROR"
        )

        # Process initial batch of events
        errors.extend(_process_cloudwatch_events(response.get("events", [])))

        # Handle pagination if there are more results
        next_token = response.get("nextToken")
        while next_token:
            response = logs_client.filter_log_events(
                logGroupName=log_group,
                startTime=start_time,
                endTime=end_time,
                filterPattern="ERROR",
                nextToken=next_token,
            )
            errors.extend(_process_cloudwatch_events(response.get("events", [])))
            next_token = response.get("nextToken")

    except Exception as e:
        if not _handle_cloudwatch_exception(e):
            logger.error(f"Error querying CloudWatch: {e}")

    return errors


def determine_health_status(
    queue_stats: dict[str, Any],
    activity: dict[str, Any],
    wiki_health: dict[str, Any] | None = None,
) -> str:
    """Determine overall crawler health status from queue stats and activity.

    Returns one of: "HEALTHY", "NEEDS ATTENTION", "UNKNOWN", "UNHEALTHY".
    - UNHEALTHY if wiki sync is stale (>8h) or the last run lacked NOTION_WIKI_API_KEY.
    - HEALTHY if URLs were processed or nothing was ready to process.
    - NEEDS ATTENTION if URLs were ready but none were processed (crawler may be stuck).
    - UNKNOWN otherwise (e.g., DB missing/unreadable).
    """
    if wiki_health and wiki_health.get("unhealthy"):
        return "UNHEALTHY"

    processed_count = activity.get("urls_processed", 0)
    ready_to_process = queue_stats.get("ready_to_process", 0)

    if processed_count > 0 or ready_to_process == 0:
        return "HEALTHY"
    if processed_count == 0 and ready_to_process > 0:
        return "NEEDS ATTENTION"
    return "UNKNOWN"


def _wiki_alert_block(reason: str) -> list[str]:
    return [
        "========================================",
        f"UNHEALTHY: {reason}",
        "========================================",
        "",
    ]


def _format_wiki_sync_section(wiki_health: dict[str, Any]) -> list[str]:
    lines = ["=== Wiki sync ==="]
    if not wiki_health.get("installed"):
        lines.append("Wiki sync: not installed")
        lines.append("")
        return lines
    last_success = wiki_health.get("last_success_pacific") or "Never"
    key_missing = "yes" if wiki_health.get("key_missing") else "no"
    lines.append(f"- Last successful run: {last_success}")
    lines.append(f"- Failed runs (last 24h): {wiki_health.get('failures_24h', 0)}")
    lines.append(f"- NOTION_WIKI_API_KEY missing on last run: {key_missing}")
    lines.append("")
    return lines


def format_report(
    site_id: str,
    queue_stats: dict[str, Any],
    activity: dict[str, Any],
    wiki_health: dict[str, Any] | None = None,
) -> str:
    """Format the daily report email body."""
    if wiki_health is None:
        wiki_health = load_wiki_sync_health()

    report_lines = []
    reason = wiki_health.get("reason")
    if wiki_health.get("unhealthy") and reason:
        report_lines.extend(_wiki_alert_block(str(reason)))

    report_lines.append("=== Crawler Health Summary ===")
    processed_count = activity.get("urls_processed", 0)

    status = determine_health_status(queue_stats, activity, wiki_health)
    report_lines.append(f"Status: {status}")

    # Convert last crawl time to Pacific
    last_crawl = activity.get("last_crawl_time")
    last_crawl_formatted = format_timestamp_pacific(last_crawl)
    report_lines.append(f"Last successful crawl: {last_crawl_formatted}")

    report_lines.append("")

    # Activity
    report_lines.append("=== Activity (Last 24h) ===")
    report_lines.append(f"- URLs processed: {processed_count}")
    report_lines.append("")

    # Queue status
    report_lines.append("=== Queue Status ===")
    report_lines.append(f"- Ready to process: {queue_stats.get('ready_to_process', 0)}")
    report_lines.append(f"- Pending: {queue_stats.get('pending', 0)}")
    report_lines.append(f"- Processing: {queue_stats.get('processing', 0)}")
    report_lines.append(f"- Completed: {queue_stats.get('visited', 0)}")
    report_lines.append(f"- Failed: {queue_stats.get('failed', 0)}")
    report_lines.append(f"- Deleted: {queue_stats.get('deleted', 0)}")
    report_lines.append("")
    report_lines.extend(_format_wiki_sync_section(wiki_health))

    return "\n".join(report_lines)


def generate_subject_line(
    site_id: str,
    ready: int,
    processed: int,
    status: str = "HEALTHY",
    wiki_reason: str | None = None,
) -> str:
    """Generate email subject line with key metrics.

    When status is not HEALTHY, a prefix is inserted after the site tag so the
    condition surfaces in inbox previews, e.g.:
        "[Vivek] NEEDS ATTENTION - Crawler Report: 1398 ready | 0 processed"
        "[Vivek] UNHEALTHY: wiki sync stale 9h - Crawler Report: 0 ready | 5 processed"
    """
    site_shortname = get_site_shortname(site_id)
    if status == "HEALTHY":
        status_prefix = ""
    elif status == "UNKNOWN":
        status_prefix = "UNKNOWN STATUS - "
    elif status == "UNHEALTHY" and wiki_reason:
        status_prefix = f"UNHEALTHY: {wiki_reason} - "
    else:
        status_prefix = f"{status} - "
    # email_ops.py skips adding dev/prod prefix since subject starts with '['
    subject = (
        f"[{site_shortname}] {status_prefix}Crawler Report: "
        f"{ready} ready | {processed} processed"
    )
    return subject



def should_send_report(*, status: str, force: bool = False, now: datetime | None = None) -> bool:
    """Decide whether to send the ops email.

    Keep the daily job run; gate the send:
    - Always send when --force
    - Always send Monday and Thursday (America/Los_Angeles)
    - Other days: send only for NEEDS ATTENTION, UNKNOWN, or UNHEALTHY
    """
    if force:
        return True
    if status in ("NEEDS ATTENTION", "UNKNOWN", "UNHEALTHY"):
        return True
    current = now or datetime.now(ZoneInfo("America/Los_Angeles"))
    # Monday=0 ... Sunday=6
    return current.weekday() in (0, 3)


def main():
    """Main entry point for daily report generation."""
    parser = argparse.ArgumentParser(
        description="Generate daily crawler operations report"
    )
    parser.add_argument(
        "--site",
        required=True,
        help="Site ID (e.g., ananda-public) - determines which database to check",
    )
    parser.add_argument(
        "--debug",
        action="store_true",
        help="Enable debug logging",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Always send the report, ignoring the Mon/Thu gate",
    )
    args = parser.parse_args()

    # Configure logging
    log_level = logging.DEBUG if args.debug else logging.INFO
    logging.basicConfig(
        level=log_level,
        format=crawler_log_format(),
        force=True,
    )

    site_id = args.site
    logger.info(f"Generating daily report for site: {site_id}")

    # Set SITE_ID environment variable for email formatting
    os.environ["SITE_ID"] = site_id

    # Get database path
    db_path = get_database_path(site_id)
    logger.info(f"Database path: {db_path}")

    # Query database for queue stats
    queue_stats = query_queue_stats(db_path)
    logger.info(f"Queue stats: {queue_stats}")

    # Query database for recent activity
    activity = query_recent_activity(db_path, hours=24)
    logger.info(f"Recent activity: {activity}")

    wiki_health = load_wiki_sync_health()
    logger.info(
        "Wiki sync health: installed=%s unhealthy=%s reason=%s",
        wiki_health.get("installed"),
        wiki_health.get("unhealthy"),
        wiki_health.get("reason"),
    )

    # Format report
    report_body = format_report(site_id, queue_stats, activity, wiki_health)

    # Generate subject line with key metrics
    # Use "ready_to_process" count instead of all pending
    ready_count = queue_stats.get("ready_to_process", 0)
    processed_count = activity.get("urls_processed", 0)
    status = determine_health_status(queue_stats, activity, wiki_health)
    subject = generate_subject_line(
        site_id,
        ready_count,
        processed_count,
        status,
        wiki_reason=wiki_health.get("reason"),
    )

    if not should_send_report(status=status, force=args.force):
        logger.info(
            "Skipping crawler report email (status=%s; scheduled digests are Mon/Thu PT)",
            status,
        )
        return 0

    # Send email
    logger.info(f"Sending crawler report email with subject: {subject}")

    success = send_ops_alert_sync(
        subject=subject,
        message=report_body,
        error_details=None,
    )

    if success:
        logger.info("Crawler report sent successfully")
        return 0
    else:
        logger.error("Failed to send crawler report")
        return 1


if __name__ == "__main__":
    sys.exit(main())
