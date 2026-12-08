import io
import logging
from unittest.mock import patch

from app.core.logger import setup_logging


def _fresh_logger() -> logging.Logger:
    logger = logging.getLogger("sortund-ai-pipeline")
    logger.handlers = []
    return logger


def test_setup_logging_success():
    logger = _fresh_logger()

    setup_logging()

    assert len(logger.handlers) == 2
    assert logger.level == logging.INFO
    logger.handlers = []


def test_errors_go_to_stderr_and_the_rest_to_stdout():
    logger = _fresh_logger()
    stdout, stderr = io.StringIO(), io.StringIO()

    with patch("sys.stdout", stdout), patch("sys.stderr", stderr):
        setup_logging()
        logger.info("all good")
        logger.warning("lookup failed")
        logger.error("pipeline broke")

    assert "all good" in stdout.getvalue()
    assert "lookup failed" in stdout.getvalue()
    assert "pipeline broke" not in stdout.getvalue()
    assert "pipeline broke" in stderr.getvalue()
    assert "all good" not in stderr.getvalue()
    logger.handlers = []


def test_setup_logging_reconfigures_real_streams_to_utf8():
    logger = _fresh_logger()
    stdout = io.TextIOWrapper(io.BytesIO(), encoding="cp1252")
    stderr = io.TextIOWrapper(io.BytesIO(), encoding="cp1252")

    with patch("sys.stdout", stdout), patch("sys.stderr", stderr):
        setup_logging()

    assert stdout.encoding == "utf-8"
    assert stderr.encoding == "utf-8"
    logger.handlers = []
