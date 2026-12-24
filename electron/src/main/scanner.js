/**
 * @file scanner.js
 * File scanning and encoding detection — runs in the main process.
 * Direct fs access is intentional here (no renderer-side fs).
 */

import { open, stat, readdir } from 'fs/promises';
import { join, relative } from 'path';
import chardet from 'chardet';

const SAMPLE_SIZE = 65_536;

/** A UTF-8 character has at most 3 continuation bytes after its lead byte. */
const MAX_UTF8_CONTINUATION = 3;

/**
 * @param {Buffer} data
 * @returns {boolean} True if data decodes strictly as UTF-8.
 */
function isUtf8(data) {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}

/**
 * Read up to SAMPLE_SIZE bytes without loading the whole file.
 * If the limit falls inside a UTF-8 character, the sample is extended to
 * include the rest of it. Other content is cut at exactly SAMPLE_SIZE.
 *
 * @param {string} filePath
 * @returns {Promise<Buffer>}
 */
async function readSample(filePath) {
  const buffer = Buffer.alloc(SAMPLE_SIZE + MAX_UTF8_CONTINUATION);
  let length = 0;

  const handle = await open(filePath, 'r');
  try {
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
  } finally {
    await handle.close();
  }

  let end = Math.min(SAMPLE_SIZE, length);
  while (end < length && (buffer[end] & 0xc0) === 0x80) end++;
  if (end > SAMPLE_SIZE && isUtf8(buffer.subarray(0, end))) return buffer.subarray(0, end);
  return buffer.subarray(0, Math.min(SAMPLE_SIZE, length));
}

const EXCLUDED_DIRS  = new Set(['.git', '.hg', '.svn', 'node_modules', '__pycache__', '.mypy_cache', '.venv', 'venv']);
const EXCLUDED_FILES = new Set(['Thumbs.db', 'desktop.ini', '.DS_Store']);
const EXCLUDED_EXTS  = new Set(['.pyc', '.pyo']);

/**
 * @typedef {Object} ScanOptions
 * @property {boolean}       [recursive=false]
 * @property {boolean}       [includeHidden=false]
 * @property {string[]|null} [extensions=null]
 * @property {number}        [minSize=0]
 * @property {number|null}   [maxSize=null]
 */

/**
 * @typedef {Object} FileResult
 * @property {string}      path
 * @property {string|null} encoding
 * @property {number|null} confidence
 * @property {number}      sizeBytes
 * @property {string|null} error
 */

/**
 * Collect all matching files under rootDir.
 *
 * @param {string}      rootDir
 * @param {ScanOptions} opts
 * @param {AbortSignal} [signal] - Stops collecting when aborted.
 * @returns {Promise<string[]>}
 */
async function collectFiles(rootDir, opts = {}, signal) {
  const { recursive = false, includeHidden = false, extensions = null, minSize = 0, maxSize = null } = opts;

  const extSet = extensions
    ? new Set(extensions.map(e => (e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`)))
    : null;

  const results = [];

  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (signal?.aborted) return;
      const fullPath = join(dir, entry.name);

      if (entry.isSymbolicLink()) continue;

      if (entry.isDirectory()) {
        if (!recursive) continue;
        if (!includeHidden && (entry.name.startsWith('.') || EXCLUDED_DIRS.has(entry.name))) continue;
        await walk(fullPath);
        continue;
      }

      if (!entry.isFile()) continue;

      const dotIdx = entry.name.lastIndexOf('.');
      const ext = dotIdx >= 0 ? entry.name.slice(dotIdx).toLowerCase() : '';

      // Hidden and excluded files
      if (!includeHidden &&
          (entry.name.startsWith('.') || EXCLUDED_FILES.has(entry.name) || EXCLUDED_EXTS.has(ext))) continue;

      if (extSet && !extSet.has(ext)) continue;

      // Size filter
      if (minSize > 0 || maxSize !== null) {
        try {
          const info = await stat(fullPath);
          if (info.size < minSize) continue;
          if (maxSize !== null && info.size > maxSize) continue;
        } catch {
          // include anyway, detectFile will handle error
        }
      }

      results.push(fullPath);
    }
  }

  await walk(rootDir);
  return results.sort();
}

/**
 * chardet can prefer ISO-8859-1 for plain ASCII, so that is decided here.
 * ESC starts the 7-bit ISO-2022 encodings, which are left to chardet.
 *
 * @param {Buffer} buffer
 * @returns {boolean} True if the buffer is plain ASCII.
 */
function isAscii(buffer) {
  return buffer.every((byte) => byte < 0x80 && byte !== 0x1b);
}

/**
 * @param {string} text
 * @returns {boolean} True if text has no control characters other than whitespace.
 */
function isText(text) {
  return !/[\x00-\x08\x0b\x0e-\x1f]/.test(text);
}

/**
 * @param {Buffer} buffer
 * @returns {boolean} True if the buffer is UTF-8 text that starts with a byte order mark.
 */
function isUtf8WithBom(buffer) {
  return buffer.toString('hex', 0, 3) === 'efbbbf' && isUtf8(buffer);
}

/**
 * @param {Buffer} buffer
 * @returns {boolean} True if the buffer starts with a UTF-16 or UTF-32 byte order mark.
 */
function hasWideBom(buffer) {
  const start = buffer.toString('hex', 0, 4);
  return start.startsWith('fffe') || start.startsWith('feff') || start === '0000feff';
}

/**
 * @param {Buffer} buffer
 * @param {'readUInt32LE'|'readUInt32BE'} read
 * @returns {boolean} True if every whole 4-byte unit is a printable character or whitespace.
 */
function isUtf32Text(buffer, read) {
  if (buffer.length < 4) return false;
  for (let i = 0; i + 4 <= buffer.length; i += 4) {
    const code = buffer[read](i);
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return false;
    if (code < 0x20 && ![0x09, 0x0a, 0x0c, 0x0d].includes(code)) return false;
  }
  return true;
}

/**
 * Classify content with NUL bytes and no BOM as UTF-16, UTF-32, or UNKNOWN.
 * Only UTF-16 and UTF-32 text contains NUL bytes, so anything else is binary.
 * Mostly-Latin UTF-16 text has a NUL in every other byte: at the odd offsets
 * for little endian, at the even offsets for big endian.
 *
 * @param {Buffer} buffer
 * @returns {{ encoding: string, confidence: number|null }}
 */
function detectNulContent(buffer) {
  const pairs = Math.max(1, Math.floor(buffer.length / 2));
  const nuls = [0, 0];
  for (let i = 0; i < buffer.length; i++) {
    if (buffer[i] === 0) nuls[i % 2]++;
  }
  const [even, odd] = nuls.map((n) => n / pairs);

  for (const [name, high, low] of [['UTF-16LE', odd, even], ['UTF-16BE', even, odd]]) {
    if (high >= 0.5 && low <= 0.05) {
      const text = new TextDecoder(name).decode(buffer.subarray(0, pairs * 2));
      if (isText(text)) return { encoding: name, confidence: 0.8 };
    }
  }

  if (isUtf32Text(buffer, 'readUInt32LE')) return { encoding: 'UTF-32LE', confidence: 0.8 };
  if (isUtf32Text(buffer, 'readUInt32BE')) return { encoding: 'UTF-32BE', confidence: 0.8 };
  return { encoding: 'UNKNOWN', confidence: null };
}

/**
 * Detect the encoding of a single file.
 *
 * @param {string} filePath
 * @returns {Promise<FileResult>}
 */
async function detectFile(filePath) {
  let sizeBytes = 0;
  try {
    const info = await stat(filePath);
    sizeBytes = info.size;
  } catch (err) {
    return { path: filePath, encoding: null, confidence: null, sizeBytes: 0, error: err.message };
  }

  if (sizeBytes === 0) {
    return { path: filePath, encoding: 'EMPTY', confidence: null, sizeBytes: 0, error: null };
  }

  let buffer;
  try {
    buffer = await readSample(filePath);
  } catch (err) {
    return { path: filePath, encoding: null, confidence: null, sizeBytes, error: err.message };
  }

  if (buffer.includes(0) && !hasWideBom(buffer)) {
    return { path: filePath, ...detectNulContent(buffer), sizeBytes, error: null };
  }

  if (isUtf8WithBom(buffer)) {
    return { path: filePath, encoding: 'UTF-8-BOM', confidence: 1, sizeBytes, error: null };
  }

  if (isAscii(buffer)) {
    return { path: filePath, encoding: 'ASCII', confidence: 1, sizeBytes, error: null };
  }

  const detected = chardet.analyse(buffer);
  if (!detected || detected.length === 0) {
    return { path: filePath, encoding: 'UNKNOWN', confidence: null, sizeBytes, error: null };
  }

  const top = detected[0];
  return {
    path:       filePath,
    encoding:   top.name ? top.name.toUpperCase() : 'UNKNOWN',
    confidence: typeof top.confidence === 'number' ? top.confidence / 100 : null,
    sizeBytes,
    error:      null,
  };
}

/**
 * Throw a user-readable error if rootDir is not a readable directory.
 *
 * @param {string} rootDir
 */
async function assertReadableFolder(rootDir) {
  let info;
  try {
    info = await stat(rootDir);
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error(`Folder not found: ${rootDir}`);
    throw new Error(`Cannot access folder: ${rootDir} (${err.message})`);
  }
  if (!info.isDirectory()) throw new Error(`Path is not a directory: ${rootDir}`);

  try {
    await readdir(rootDir);
  } catch (err) {
    throw new Error(`Cannot read folder: ${rootDir} (${err.message})`);
  }
}

/**
 * Scan a folder and stream results via a progress callback.
 * Aborting the signal stops after the current file and keeps the results so far.
 *
 * @param {string}                      rootDir
 * @param {ScanOptions}                 opts
 * @param {(progress: object) => void}  onProgress  - Called per file.
 * @param {AbortSignal}                 [signal]
 * @returns {Promise<{ results: FileResult[], duration: number, total: number, cancelled: boolean }>}
 */
export async function scanFolder(rootDir, opts, onProgress, signal) {
  const start = Date.now();
  await assertReadableFolder(rootDir);
  const files = await collectFiles(rootDir, opts, signal);
  const total = files.length;
  const results = [];

  for (let i = 0; i < files.length && !signal?.aborted; i++) {
    const result = await detectFile(files[i]);
    // Make path relative for display
    result.path = relative(rootDir, result.path);
    results.push(result);
    onProgress({ file: result.path, result, done: i + 1, total });
  }

  return { results, duration: Date.now() - start, total, cancelled: signal?.aborted ?? false };
}
