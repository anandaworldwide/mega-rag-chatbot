#!/usr/bin/env python3
"""Run the Ananda family wiki sync inside the crawler Docker image.  # pragma: allowlist secret

Same work as: ingest_cli.py notion --site ananda  # pragma: allowlist secret

This file does not import ingest_cli.py. That CLI loads audio, YouTube,
library, and Crystal modules at import time. Those modules are not in this
image.
"""

from __future__ import annotations

import argparse
import logging
import os
import sys
import traceback

from data_ingestion.notion.client import (
    NotionWikiClient,
    NotionWikiError,
    require_wiki_api_key,
)
from data_ingestion.notion.sync import (
    DEFAULT_ROOTS_PATH,
    continue_reminder,
    default_embeddings,
    default_splitter,
    run_notion_wiki,
)
from data_ingestion.utils.credential_errors import abort_on_credential_error
from data_ingestion.utils.pinecone_utils import get_pinecone_client
from data_ingestion.utils.s3_utils import get_bucket_name, get_s3_client

WIKI_SITE = "ananda"  # pragma: allowlist secret
logger = logging.getLogger(__name__)


def announce_pinecone_index() -> None:
    """Log the ingest index before a long run starts."""
    index_name = os.environ.get("PINECONE_INGEST_INDEX_NAME") or "(not set)"
    logger.info("Target pinecone collection: %s", index_name)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Ingest named Ananda family wiki roots"  # pragma: allowlist secret
    )
    parser.add_argument("--site", required=True)
    parser.add_argument(
        "--allow-large-delete",
        action="store_true",
        help=(
            "Apply Pinecone deletes when the planned count exceeds the 5% cap "
            "(floor 25). Default keeps those deletes off for the run."
        ),
    )
    return parser


def run_sync(site: str, *, allow_large_delete: bool = False) -> None:
    """Fail on a missing key before Pinecone, S3, or Notion work."""
    if site != WIKI_SITE:
        raise SystemExit(f"The notion command requires --site {WIKI_SITE}")
    token = require_wiki_api_key()
    announce_pinecone_index()
    bucket = get_bucket_name()
    if not bucket:
        raise SystemExit("S3_BUCKET_NAME is not set")
    index_name = os.environ.get("PINECONE_INGEST_INDEX_NAME")
    if not index_name:
        raise SystemExit("PINECONE_INGEST_INDEX_NAME is not set")
    try:
        index = get_pinecone_client().Index(index_name)
    except Exception as error:
        abort_on_credential_error(error)
        raise
    try:
        run_notion_wiki(
            site=site,
            dry_run=False,
            continue_run=False,
            rechunk=False,
            roots_path=DEFAULT_ROOTS_PATH,
            notion=NotionWikiClient(token),
            index=index,
            s3_client=get_s3_client(),
            bucket=bucket,
            splitter=default_splitter(),
            embeddings=default_embeddings(),
            allow_large_delete=allow_large_delete,
        )
    except NotionWikiError as error:
        print(continue_reminder(), file=sys.stderr)
        raise SystemExit(str(error)) from error
    except SystemExit:
        print(continue_reminder(), file=sys.stderr)
        raise
    except KeyboardInterrupt:
        print(continue_reminder(), file=sys.stderr)
        raise
    except Exception:
        traceback.print_exc()
        print(continue_reminder(), file=sys.stderr)
        raise SystemExit(1) from None


def main(argv: list[str] | None = None) -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s - %(levelname)s - %(message)s",
        force=True,
    )
    args = build_parser().parse_args(argv)
    run_sync(args.site, allow_large_delete=args.allow_large_delete)


if __name__ == "__main__":
    main()
