"""Encoding detection wrapper using chardet."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import chardet

# Number of bytes read for detection (64 KB is sufficient for most files)
SAMPLE_SIZE = 65_536

# A UTF-8 character has at most 3 continuation bytes after its lead byte
_MAX_UTF8_CONTINUATION = 3


def _is_utf8(data: bytes) -> bool:
    """Return True if `data` decodes strictly as UTF-8."""
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return False
    return True


def _read_sample(path: Path) -> bytes:
    """Read up to SAMPLE_SIZE bytes without splitting a trailing UTF-8 character.

    If the sample limit falls inside a UTF-8 character, the sample is extended
    to include the rest of it. Other content is cut at exactly SAMPLE_SIZE.
    """
    with path.open("rb") as f:
        raw = f.read(SAMPLE_SIZE + _MAX_UTF8_CONTINUATION)

    end = min(SAMPLE_SIZE, len(raw))
    while end < len(raw) and raw[end] & 0xC0 == 0x80:
        end += 1
    if end > SAMPLE_SIZE and _is_utf8(raw[:end]):
        return raw[:end]
    return raw[:SAMPLE_SIZE]


@dataclass
class DetectionResult:
    """Result of encoding detection for a single file.

    Attributes:
        path: Absolute path to the file.
        encoding: Detected encoding name, or None if detection failed.
        confidence: Confidence score between 0.0 and 1.0, or None if unavailable.
        size_bytes: File size in bytes.
        error: Error message if the file could not be read, else None.
    """

    path: Path
    encoding: str | None
    confidence: float | None
    size_bytes: int
    error: str | None = None


def detect_file(path: Path) -> DetectionResult:
    """Detect the character encoding of a single file.

    Reads up to SAMPLE_SIZE bytes and runs chardet detection.
    Never raises — errors are captured in the result's `error` field.

    Args:
        path: Path to the file to analyse.

    Returns:
        A DetectionResult with encoding, confidence, size, and any error.
    """
    try:
        size_bytes = path.stat().st_size
    except OSError as e:
        return DetectionResult(path=path, encoding=None, confidence=None, size_bytes=0, error=str(e))

    try:
        raw = _read_sample(path)
    except (OSError, PermissionError) as e:
        return DetectionResult(path=path, encoding=None, confidence=None, size_bytes=size_bytes, error=str(e))

    if not raw:
        return DetectionResult(
            path=path,
            encoding="empty",
            confidence=None,
            size_bytes=size_bytes,
            error=None,
        )

    # Non-ASCII text that decodes strictly as UTF-8 is almost never anything else,
    # but chardet can prefer a legacy encoding when there are few such characters.
    has_bom = raw.startswith(b"\xef\xbb\xbf")
    if not has_bom and not raw.isascii() and b"\x00" not in raw and _is_utf8(raw):
        return DetectionResult(path=path, encoding="UTF-8", confidence=0.99, size_bytes=size_bytes)

    detected = chardet.detect(raw)
    encoding = detected.get("encoding")
    confidence = detected.get("confidence")

    # Normalise encoding name to uppercase for consistency
    if encoding:
        encoding = encoding.upper()

    return DetectionResult(
        path=path,
        encoding=encoding,
        confidence=confidence,
        size_bytes=size_bytes,
        error=None,
    )
