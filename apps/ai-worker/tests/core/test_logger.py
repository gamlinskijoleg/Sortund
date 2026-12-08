import io
import logging
from unittest.mock import patch

from app.core.logger import setup_logging


def test_setup_logging_success():
    # Reset logger handlers for testing
    logger = logging.getLogger("sortund-ai-pipeline")
    logger.handlers = []

    setup_logging()

    # Assert handlers were added
    assert len(logger.handlers) > 0
    assert logger.level == logging.INFO


def test_setup_logging_reconfigures_real_stdout_to_utf8():
    logger = logging.getLogger("sortund-ai-pipeline")
    logger.handlers = []
    stdout = io.TextIOWrapper(io.BytesIO(), encoding="cp1252")

    with patch("sys.stdout", stdout):
        setup_logging()

    assert stdout.encoding == "utf-8"
    assert len(logger.handlers) == 1
    logger.handlers = []
