# Changelog

All notable changes to this project will be documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).
This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

---

## [1.1.0] - 2026-12-23

### Added
- Electron: a Cancel button stops a running scan and keeps the results so far

### Changed
- Electron: exports contain only the rows shown, in the same order, when filters are on. Clear the filters to export everything
- Node.js, Electron: UTF-8 files that start with a byte order mark are reported as `UTF-8-BOM`, like in PowerShell, not as `UTF-8`

### Fixed
- Electron: closing the window during a scan stops the scan

---

## [1.0.4] - 2026-12-23

### Changed
- Python, PowerShell: detection is several times faster on larger files

### Fixed
- All variants: "Include hidden" now includes everything skipped by default, such as `node_modules` and `*.pyc`, as the specification says
- PowerShell: `-Hidden` includes files and folders with the Windows hidden attribute
- PowerShell: a missing folder exits with code 2 and a failed export with code 3, not 1
- Electron: a scan that finds no files says so, instead of asking for a folder
- Electron: the results table fills tall windows
- Electron: all fields have labels, and the results are marked up as a table, for screen readers
- Docs: the install steps use the real repository address, and no longer mention an unpublished `npx` package

---

## [1.0.3] - 2026-12-23

### Added
- Releases: a new version number on `main` now creates its tag and release automatically; pushing a tag by hand still works

### Changed
- Electron: upgraded from 40 to 45 for security fixes. The app now needs macOS 13 or later, and building it needs Node.js 22.12 or later
- Python: content whose encoding cannot be determined is reported as `UNKNOWN`, like the other variants, not as an empty value

### Fixed
- Python, Node.js, Electron: binary files containing NUL bytes are reported as `UNKNOWN`, not as a guessed text encoding
- Node.js, Electron: UTF-16 without a BOM is detected
- Node.js, Electron: plain ASCII files are no longer reported as `ISO-8859-1`
- Python: file names that the output encoding cannot represent no longer stop the scan

---

## [1.0.2] - 2026-12-23

### Added
- Electron: separate macOS installers for Apple Silicon and Intel

### Changed
- Python: `chardet` is pinned to `>=5.2.0,<6`, because results for the same file differ between major versions

### Fixed
- All variants: UTF-8 files over 64 KB are no longer misdetected when the sample limit splits a character
- PowerShell: files directly inside excluded folders such as `node_modules` are now skipped
- PowerShell: excluded folder names above the scanned folder no longer hide its files
- PowerShell: recursive scans no longer fail when the folder path ends with a slash
- PowerShell: UTF-16 without a BOM and Western single-byte text are now detected, and content with NUL bytes is no longer reported as ASCII
- PowerShell: a single result is exported to JSON as an array
- Node.js: invalid `--concurrency`, `--min-size` and `--max-size` values are rejected with exit code 1
- Node.js + Electron: only the sampled part of each file is read, not the whole file
- Releases: pushing a version tag now builds and attaches the Windows, macOS and Linux installers, and publishes only if all three succeed
- Electron: scanning a missing or unreadable folder shows an error
- Electron: reopening the window on macOS no longer registers IPC handlers twice

---

## [1.0.0] - 2026-03-04

### Added
- 🐍 **Python** implementation — CLI with `chardet`, recursive scan, CSV/JSON export
- ⚡ **PowerShell** implementation — no-install CLI with BOM + .NET + heuristic detection
- 🟩 **Node.js** implementation — CLI with `chardet`, concurrent processing, `npx` support
- 🖥️ **Electron** implementation — desktop GUI with folder picker, filters, sortable table, confidence bars, CSV/JSON export
- Shared functional spec (`docs/SPEC.md`)
- Implementation guidelines (`docs/IMPLEMENTATION.md`)
- Contributing guide (`docs/CONTRIBUTING.md`)
- Release guide (`RELEASE.md`)
- GitHub Actions CI for all four variants
- Automated release pipeline triggered on GitHub Release creation
- README badges — CI status, latest release, download count, runtime versions

### Fixed
- PowerShell: `$results` wrapped in `@()` to fix PS 5.1 array coercion bug
- PowerShell: replaced Unicode characters (`…`, `→`, `—`) with ASCII equivalents for PS 5.1 terminal compatibility
- Node.js: removed `fast-glob` dependency, replaced with Node.js built-in `fs/promises`
- Node.js: replaced `jest` with `vitest`, eliminating legacy transitive dependencies
- Node.js + Electron: fixed double dot in auto-generated export filenames
- Electron: patched 9 npm vulnerabilities by upgrading `electron`, `electron-builder`, `electron-vite`, and `vite`
- Electron: added missing `tailwind.config.js` and `postcss.config.js` to fix Tailwind CSS not loading
- Python: fixed `UnicodeEncodeError` in ISO-8859-1 test caused by em dash character

---

<!-- next release will be added above this line -->