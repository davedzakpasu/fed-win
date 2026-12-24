"""Tests for the Python implementation of File Encoding Detector.

Run with:
    pytest tests/ -v
"""

from __future__ import annotations

import json
import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest

# Ensure lib is importable when running tests from python/
sys.path.insert(0, str(Path(__file__).parent.parent))

from lib.detector import SAMPLE_SIZE, detect_file, DetectionResult
from lib.scanner import iter_files
from lib.exporter import export_csv, export_json


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

@pytest.fixture()
def tmp_folder(tmp_path: Path) -> Path:
    """Provide a clean temp folder for each test."""
    return tmp_path


# ---------------------------------------------------------------------------
# detector.py tests
# ---------------------------------------------------------------------------

class TestDetectFile:
    def test_utf8_file(self, tmp_folder: Path) -> None:
        f = tmp_folder / "utf8.txt"
        f.write_text("Hello, world! こんにちは", encoding="utf-8")
        result = detect_file(f)
        assert result.error is None
        assert result.encoding is not None
        assert "UTF" in result.encoding
        assert result.size_bytes > 0

    def test_ascii_file(self, tmp_folder: Path) -> None:
        f = tmp_folder / "ascii.txt"
        f.write_bytes(b"Hello world, plain ASCII text only.")
        result = detect_file(f)
        assert result.error is None
        assert result.encoding is not None

    def test_empty_file(self, tmp_folder: Path) -> None:
        f = tmp_folder / "empty.txt"
        f.write_bytes(b"")
        result = detect_file(f)
        assert result.error is None
        assert result.encoding == "empty"
        assert result.size_bytes == 0

    def test_nonexistent_file(self, tmp_folder: Path) -> None:
        f = tmp_folder / "does_not_exist.txt"
        result = detect_file(f)
        assert result.error is not None
        assert result.encoding is None

    @pytest.mark.skipif(sys.platform == "win32", reason="chmod not reliable on Windows")
    def test_unreadable_file(self, tmp_folder: Path) -> None:
        f = tmp_folder / "locked.txt"
        f.write_text("secret", encoding="utf-8")
        f.chmod(0o000)
        try:
            result = detect_file(f)
            assert result.error is not None
            assert result.encoding is None
        finally:
            f.chmod(stat.S_IRUSR | stat.S_IWUSR)

    def test_latin1_file(self, tmp_folder: Path) -> None:
        f = tmp_folder / "latin1.txt"
        # Write bytes that are valid ISO-8859-1 but not valid UTF-8
        f.write_bytes("Le café est très bon, déjà vu, élève à Noël".encode("iso-8859-1"))
        result = detect_file(f)
        assert result.error is None
        assert result.encoding == "ISO-8859-1"

    @pytest.mark.parametrize("char", ["é", "€", "😀"])
    def test_utf8_character_split_at_sample_limit(self, tmp_folder: Path, char: str) -> None:
        encoded = char.encode("utf-8")
        for bytes_inside in range(1, len(encoded)):
            f = tmp_folder / f"split_{bytes_inside}.txt"
            f.write_bytes(b"a" * (SAMPLE_SIZE - bytes_inside) + encoded + b" tail")
            assert detect_file(f).encoding == "UTF-8"

    @pytest.mark.parametrize("encoding", ["utf-16-le", "utf-16-be", "utf-32-le", "utf-32-be"])
    @pytest.mark.parametrize(
        "text",
        ["Hi", "Déjà vu, line one\r\n\tline two", "x" * 70_000],
        ids=["short", "accents", "over-sample-size"],
    )
    def test_wide_encodings_without_bom(self, tmp_folder: Path, encoding: str, text: str) -> None:
        f = tmp_folder / "wide.txt"
        f.write_bytes(text.encode(encoding))
        assert detect_file(f).encoding == encoding.upper().replace("6-", "6").replace("2-", "2")

    @pytest.mark.parametrize("encoding, expected", [("utf-16", "UTF-16"), ("utf-32", "UTF-32")])
    def test_wide_encodings_with_bom(self, tmp_folder: Path, encoding: str, expected: str) -> None:
        f = tmp_folder / "bom.txt"
        f.write_bytes("Hello world".encode(encoding))
        assert detect_file(f).encoding == expected

    @pytest.mark.parametrize(
        "data",
        [
            bytes(range(256)) * 8,
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x01\x00",
            bytes(b for n in range(1, 200) for b in (n % 32, 0)),  # small 16-bit integers
            b"\x00" * 100,
        ],
        ids=["all-bytes", "png", "int16", "zeros"],
    )
    def test_binary_is_unknown(self, tmp_folder: Path, data: bytes) -> None:
        f = tmp_folder / "data.bin"
        f.write_bytes(data)
        result = detect_file(f)
        assert (result.encoding, result.confidence, result.error) == ("UNKNOWN", None, None)

    def test_windows_bytes_late_in_a_large_file(self, tmp_folder: Path) -> None:
        # chardet only gets the start of large files, before these smart quotes
        text = "Le café est très bon, déjà vu, élève à Noël\n" * 1000 + "“fin”"
        f = tmp_folder / "late.txt"
        f.write_bytes(text.encode("cp1252"))
        assert detect_file(f).encoding == "WINDOWS-1252"

    def test_accents_after_a_long_ascii_start(self, tmp_folder: Path) -> None:
        f = tmp_folder / "late.txt"
        f.write_bytes(b"plain ASCII line\n" * 2000 + ("Привет, как дела сегодня? " * 40).encode("cp1251"))
        assert detect_file(f).encoding == "WINDOWS-1251"

    def test_utf8_bom_is_still_reported(self, tmp_folder: Path) -> None:
        f = tmp_folder / "bom.txt"
        f.write_bytes("café".encode("utf-8-sig"))
        assert detect_file(f).encoding == "UTF-8-SIG"


# ---------------------------------------------------------------------------
# scanner.py tests
# ---------------------------------------------------------------------------

class TestIterFiles:
    def test_flat_scan(self, tmp_folder: Path) -> None:
        (tmp_folder / "a.txt").write_text("a")
        (tmp_folder / "b.txt").write_text("b")
        sub = tmp_folder / "sub"
        sub.mkdir()
        (sub / "c.txt").write_text("c")

        files = list(iter_files(tmp_folder, recursive=False))
        names = {f.name for f in files}
        assert "a.txt" in names
        assert "b.txt" in names
        assert "c.txt" not in names  # sub not included

    def test_recursive_scan(self, tmp_folder: Path) -> None:
        (tmp_folder / "a.txt").write_text("a")
        sub = tmp_folder / "sub"
        sub.mkdir()
        (sub / "b.txt").write_text("b")

        files = list(iter_files(tmp_folder, recursive=True))
        names = {f.name for f in files}
        assert "a.txt" in names
        assert "b.txt" in names

    def test_hidden_files_excluded_by_default(self, tmp_folder: Path) -> None:
        (tmp_folder / ".hidden").write_text("x")
        (tmp_folder / "visible.txt").write_text("y")

        files = list(iter_files(tmp_folder))
        names = {f.name for f in files}
        assert ".hidden" not in names
        assert "visible.txt" in names

    def test_hidden_files_included_when_flag_set(self, tmp_folder: Path) -> None:
        (tmp_folder / ".hidden").write_text("x")
        files = list(iter_files(tmp_folder, include_hidden=True))
        names = {f.name for f in files}
        assert ".hidden" in names

    def test_extension_filter(self, tmp_folder: Path) -> None:
        (tmp_folder / "a.txt").write_text("a")
        (tmp_folder / "b.csv").write_text("b")
        (tmp_folder / "c.py").write_text("c")

        files = list(iter_files(tmp_folder, extensions=[".txt", ".csv"]))
        names = {f.name for f in files}
        assert "a.txt" in names
        assert "b.csv" in names
        assert "c.py" not in names

    def test_min_size_filter(self, tmp_folder: Path) -> None:
        small = tmp_folder / "small.txt"
        small.write_bytes(b"hi")
        large = tmp_folder / "large.txt"
        large.write_bytes(b"x" * 100)

        files = list(iter_files(tmp_folder, min_size=50))
        names = {f.name for f in files}
        assert "small.txt" not in names
        assert "large.txt" in names

    def test_node_modules_excluded(self, tmp_folder: Path) -> None:
        nm = tmp_folder / "node_modules"
        nm.mkdir()
        (nm / "pkg.js").write_text("module")
        (tmp_folder / "app.js").write_text("app")

        files = list(iter_files(tmp_folder, recursive=True))
        names = {f.name for f in files}
        assert "pkg.js" not in names
        assert "app.js" in names

    def test_include_hidden_includes_default_exclusions(self, tmp_folder: Path) -> None:
        for name in ("node_modules/pkg.js", ".git/config", "mod.pyc", "Thumbs.db"):
            f = tmp_folder / name
            f.parent.mkdir(exist_ok=True)
            f.write_text("x")

        assert list(iter_files(tmp_folder, recursive=True)) == []
        files = iter_files(tmp_folder, recursive=True, include_hidden=True)
        assert {f.name for f in files} == {"pkg.js", "config", "mod.pyc", "Thumbs.db"}


# ---------------------------------------------------------------------------
# exporter.py tests
# ---------------------------------------------------------------------------

class TestCli:
    def test_file_name_outside_output_encoding(self, tmp_folder: Path) -> None:
        (tmp_folder / "こんにちは.txt").write_text("x")
        script = Path(__file__).parent.parent / "detect.py"
        env = {**os.environ, "PYTHONIOENCODING": "cp1252", "PYTHONUTF8": "0"}
        run = subprocess.run([sys.executable, str(script), str(tmp_folder)], capture_output=True, env=env)
        assert run.returncode == 0, run.stderr
        assert b"\\u3053" in run.stdout
        assert b"1 file(s) scanned" in run.stdout


class TestExporters:
    def test_undecodable_file_name(self, tmp_folder: Path) -> None:
        # Linux represents bytes that are not valid UTF-8 in a name as lone surrogates
        results = [DetectionResult(path=tmp_folder / "bad\udcff.txt", encoding="ASCII", confidence=1.0, size_bytes=1)]
        export_csv(results, tmp_folder / "out.csv", root=tmp_folder)
        export_json(results, tmp_folder / "out.json", root=tmp_folder)
        data = json.loads((tmp_folder / "out.json").read_text(encoding="utf-8"))
        assert data[0]["path"] == "bad\udcff.txt"

    def _make_results(self, tmp_folder: Path) -> list[DetectionResult]:
        f1 = tmp_folder / "a.txt"
        f1.write_text("hello", encoding="utf-8")
        f2 = tmp_folder / "b.txt"
        f2.write_text("world", encoding="utf-8")
        return [
            DetectionResult(path=f1, encoding="UTF-8", confidence=0.99, size_bytes=5),
            DetectionResult(path=f2, encoding="ISO-8859-1", confidence=0.87, size_bytes=5),
            DetectionResult(path=tmp_folder / "err.bin", encoding=None, confidence=None, size_bytes=0, error="Permission denied"),
        ]

    def test_csv_export(self, tmp_folder: Path) -> None:
        results = self._make_results(tmp_folder)
        out = tmp_folder / "out.csv"
        export_csv(results, out, root=tmp_folder)
        assert out.exists()
        text = out.read_text(encoding="utf-8")
        assert "UTF-8" in text
        assert "ISO-8859-1" in text
        assert "Permission denied" in text

    def test_json_export(self, tmp_folder: Path) -> None:
        results = self._make_results(tmp_folder)
        out = tmp_folder / "out.json"
        export_json(results, out, root=tmp_folder)
        assert out.exists()
        data = json.loads(out.read_text(encoding="utf-8"))
        assert isinstance(data, list)
        assert len(data) == 3
        assert data[0]["encoding"] == "UTF-8"
        assert data[2]["error"] == "Permission denied"