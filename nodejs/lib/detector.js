/**
 * @file detector.js
 * Encoding detection wrapper using chardet.
 */

import { open, stat } from 'fs/promises';
import chardet from 'chardet';

/** Number of bytes sampled per file (64 KB). */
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
 * @typedef {Object} DetectionResult
 * @property {string}      path        - Absolute path to the file.
 * @property {string|null} encoding    - Detected encoding (e.g. 'UTF-8'), or null on error.
 * @property {number|null} confidence  - Confidence score 0.0–1.0, or null if unavailable.
 * @property {number}      sizeBytes   - File size in bytes.
 * @property {string|null} error       - Error message if unreadable, else null.
 */

/**
 * Detect the character encoding of a single file.
 * Never throws — errors are captured in the result's `error` field.
 *
 * @param {string} filePath - Absolute path to the file.
 * @returns {Promise<DetectionResult>}
 */
export async function detectFile(filePath) {
  let sizeBytes = 0;

  // Get file size
  try {
    const info = await stat(filePath);
    sizeBytes = info.size;
  } catch (err) {
    return { path: filePath, encoding: null, confidence: null, sizeBytes: 0, error: err.message };
  }

  // Empty file
  if (sizeBytes === 0) {
    return { path: filePath, encoding: 'EMPTY', confidence: null, sizeBytes: 0, error: null };
  }

  // Read sample bytes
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

  // Run chardet
  const results = chardet.analyse(buffer);

  if (!results || results.length === 0) {
    return { path: filePath, encoding: 'UNKNOWN', confidence: null, sizeBytes, error: null };
  }

  const top = results[0];
  const encoding = top.name ? top.name.toUpperCase() : 'UNKNOWN';
  const confidence = typeof top.confidence === 'number' ? top.confidence / 100 : null;

  return { path: filePath, encoding, confidence, sizeBytes, error: null };
}
