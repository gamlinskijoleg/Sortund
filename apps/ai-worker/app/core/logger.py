import io
import logging
import sys

_FORMAT = "%(asctime)s [%(levelname)s] %(message)s (%(filename)s:%(lineno)d)"


class _BelowError(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        return record.levelno < logging.ERROR


def setup_logging() -> None:
    """Logs INFO/WARNING to stdout and ERROR/CRITICAL to stderr.

    In Docker with the journald log driver stderr lines get the "err" priority, so
    `journalctl -p err` and the Telegram alerts see the worker's errors.
    """
    logger = logging.getLogger("sortund-ai-pipeline")
    logger.setLevel(logging.INFO)

    if not logger.handlers:
        # Captured/replaced streams (pytest, IDEs) are not TextIOWrapper and are left as they are.
        for stream in (sys.stdout, sys.stderr):
            if isinstance(stream, io.TextIOWrapper):
                stream.reconfigure(encoding="utf-8")
        formatter = logging.Formatter(_FORMAT)

        info_handler = logging.StreamHandler(sys.stdout)
        info_handler.addFilter(_BelowError())
        info_handler.setFormatter(formatter)

        error_handler = logging.StreamHandler(sys.stderr)
        error_handler.setLevel(logging.ERROR)
        error_handler.setFormatter(formatter)

        logger.addHandler(info_handler)
        logger.addHandler(error_handler)
