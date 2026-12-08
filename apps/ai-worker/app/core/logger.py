import io
import logging
import sys


def setup_logging() -> None:
    """Configures logging with UTF-8 output to prevent UnicodeEncodeError on Windows consoles."""
    logger = logging.getLogger("sortund-ai-pipeline")
    logger.setLevel(logging.INFO)

    if not logger.handlers:
        # Captured/replaced streams (pytest, IDEs) are not TextIOWrapper and are left as they are.
        if isinstance(sys.stdout, io.TextIOWrapper):
            sys.stdout.reconfigure(encoding="utf-8")
        stream_handler = logging.StreamHandler(sys.stdout)
        stream_handler.setFormatter(
            logging.Formatter("%(asctime)s [%(levelname)s] %(message)s (%(filename)s:%(lineno)d)")
        )
        logger.addHandler(stream_handler)
