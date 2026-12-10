#!/usr/bin/env python3

from __future__ import annotations

import logging
import re
import sys
from datetime import datetime
from logging.handlers import RotatingFileHandler

MAX_BYTES = 10 * 1024 * 1024
BACKUP_COUNT = 5
TIMESTAMP_PREFIX = re.compile(r"^\d{4}-\d{2}-\d{2} ")


def main() -> None:
    handler = RotatingFileHandler(
        sys.argv[1],
        maxBytes=MAX_BYTES,
        backupCount=BACKUP_COUNT,
        encoding="utf-8",
    )
    handler.setFormatter(logging.Formatter("%(message)s"))
    logger = logging.getLogger("holmes_ui.log_writer")
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)

    for raw_line in sys.stdin.buffer:
        line = raw_line.decode("utf-8", errors="replace").rstrip("\r\n")
        if not TIMESTAMP_PREFIX.match(line):
            line = f"{datetime.now():%Y-%m-%d %H:%M:%S} {line}"
        logger.info("%s", line)


if __name__ == "__main__":
    main()