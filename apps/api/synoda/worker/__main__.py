from __future__ import annotations

import argparse
import asyncio
import logging
import sys

from synoda.core.config import get_settings
from synoda.worker.runner import scheduler_main, worker_main


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="SYNODA background worker / scheduler")
    parser.add_argument("role", choices=["worker", "scheduler"], nargs="?", default="worker")
    args = parser.parse_args(argv)
    settings = get_settings()
    logging.basicConfig(
        level=getattr(logging, settings.log_level.upper(), logging.INFO),
        format='{"time":"%(asctime)s","level":"%(levelname)s","logger":"%(name)s","message":"%(message)s"}',
    )
    try:
        if args.role == "scheduler":
            asyncio.run(scheduler_main())
        else:
            asyncio.run(worker_main())
    except KeyboardInterrupt:
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
