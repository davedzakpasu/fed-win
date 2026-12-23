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
