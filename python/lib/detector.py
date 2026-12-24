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


# Byte order marks of the encodings whose text can contain NUL bytes
_WIDE_BOMS = (b"\xff\xfe", b"\xfe\xff", b"\x00\x00\xfe\xff")


def _is_text(text: str) -> bool:
    """Return True if `text` has no control characters other than whitespace."""
    return not any(ch < " " and ch not in "\t\n\f\r" for ch in text)


def _detect_nul_content(raw: bytes) -> tuple[str, float | None]:
    """Classify content with NUL bytes and no BOM as UTF-16, UTF-32, or UNKNOWN.

    Only UTF-16 and UTF-32 text contains NUL bytes, so anything else is binary.
    Mostly-Latin UTF-16 text has a NUL in every other byte: at the odd offsets
    for little endian, at the even offsets for big endian.
    """
    pairs = max(1, len(raw) // 2)
    even = raw[0::2].count(0) / pairs
    odd = raw[1::2].count(0) / pairs

    for name, high, low in (("UTF-16LE", odd, even), ("UTF-16BE", even, odd)):
        if high >= 0.5 and low <= 0.05 and _is_text(raw[: pairs * 2].decode(name, "replace")):
            return name, 0.80

    whole_units = raw[: len(raw) // 4 * 4]
    for name in ("UTF-32LE", "UTF-32BE"):
        try:
            text = whole_units.decode(name)
        except UnicodeDecodeError:
            continue
        if text and _is_text(text):
            return name, 0.80
    return "UNKNOWN", None


@dataclass
class DetectionResult:
    """Result of encoding detection for a single file.

    Attributes:
        path: Absolute path to the file.
        encoding: Detected encoding name, "UNKNOWN" for binary or unrecognised
            content, or None if the file could not be read.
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

    if b"\x00" in raw and not raw.startswith(_WIDE_BOMS):
        encoding, confidence = _detect_nul_content(raw)
        return DetectionResult(path=path, encoding=encoding, confidence=confidence, size_bytes=size_bytes)

    # Non-ASCII text that decodes strictly as UTF-8 is almost never anything else,
    # but chardet can prefer a legacy encoding when there are few such characters.
    has_bom = raw.startswith(b"\xef\xbb\xbf")
    if not has_bom and not raw.isascii() and _is_utf8(raw):
        return DetectionResult(path=path, encoding="UTF-8", confidence=0.99, size_bytes=size_bytes)

    detected = chardet.detect(raw)
    encoding = detected.get("encoding")
    confidence = detected.get("confidence")

    # Normalise encoding name to uppercase for consistency
    if encoding:
        encoding = encoding.upper()
    else:
        encoding, confidence = "UNKNOWN", None

    return DetectionResult(
        path=path,
        encoding=encoding,
        confidence=confidence,
        size_bytes=size_bytes,
        error=None,
    )
