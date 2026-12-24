/**
 * @file ipc.js
 * IPC handler registration for the main process.
 * All file system work happens here — never in the renderer.
 *
 * IPC channels (see IMPLEMENTATION.md §Electron IPC API surface):
 *   scan:start      renderer → main  { path, options }
 *   scan:cancel     renderer → main  (no payload; scan:complete follows)
 *   scan:progress   main → renderer  { file, result, done, total }
 *   scan:complete   main → renderer  { results, duration, total, cancelled }
 *   scan:error      main → renderer  { message }
 *   export:csv      renderer → main  { results, filePath }  → { success, error }
 *   export:json     renderer → main  { results, filePath }  → { success, error }
 */

import { BrowserWindow, ipcMain, dialog } from 'electron';
import { writeFile } from 'fs/promises';
import { scanFolder } from './scanner.js';

/**
 * Register all IPC handlers.
 * Must be called exactly once per app run: handlers are global, so each one
 * replies to the window that sent the request rather than to a fixed window.
 */
export function registerIpcHandlers() {
  /** Running scan per window: webContents id → AbortController */
  const scans = new Map();

  // -------------------------------------------------------------------------
  // scan:start — begin folder scan, stream progress events back to renderer
  // -------------------------------------------------------------------------
  ipcMain.on('scan:start', async (event, { path: folderPath, options }) => {
    const { sender } = event;
    const { id } = sender;
    const controller = new AbortController();
    const stop = () => controller.abort();

    // A window runs one scan at a time; closing the window ends its scan
    scans.get(id)?.abort();
    scans.set(id, controller);
    sender.once('destroyed', stop);

    // Fire-and-forget, and only for the window's current scan
    const send = (channel, data) => {
      if (!sender.isDestroyed() && scans.get(id) === controller) sender.send(channel, data);
    };

    try {
      const outcome = await scanFolder(
        folderPath,
        options ?? {},
        (progress) => send('scan:progress', progress),
        controller.signal
      );
      send('scan:complete', outcome);
    } catch (err) {
      send('scan:error', { message: err.message });
    } finally {
      if (!sender.isDestroyed()) sender.removeListener('destroyed', stop);
      if (scans.get(id) === controller) scans.delete(id);
    }
  });

  // -------------------------------------------------------------------------
  // scan:cancel — stop the window's scan; it still completes, with partial results
  // -------------------------------------------------------------------------
  ipcMain.on('scan:cancel', (event) => {
    scans.get(event.sender.id)?.abort();
  });

  // -------------------------------------------------------------------------
  // export:csv
  // -------------------------------------------------------------------------
  ipcMain.handle('export:csv', async (_event, { results, filePath }) => {
    try {
      const header = 'path,encoding,confidence,size_bytes,error';
      const rows = results.map(r => {
        const esc = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
        return [
          esc(r.path),
          esc(r.encoding ?? ''),
          r.confidence !== null ? r.confidence.toFixed(4) : '',
          r.sizeBytes,
          esc(r.error ?? ''),
        ].join(',');
      });
      await writeFile(filePath, [header, ...rows].join('\n'), 'utf-8');
      return { success: true, error: null };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // -------------------------------------------------------------------------
  // export:json
  // -------------------------------------------------------------------------
  ipcMain.handle('export:json', async (_event, { results, filePath }) => {
    try {
      const data = results.map(r => ({
        path:       r.path,
        encoding:   r.encoding,
        confidence: r.confidence !== null ? parseFloat(r.confidence.toFixed(4)) : null,
        size_bytes: r.sizeBytes,
        error:      r.error,
      }));
      await writeFile(filePath, JSON.stringify(data, null, 2), 'utf-8');
      return { success: true, error: null };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // -------------------------------------------------------------------------
  // dialog:openFolder — native folder picker
  // -------------------------------------------------------------------------
  ipcMain.handle('dialog:openFolder', async (event) => {
    const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
      properties: ['openDirectory'],
      title: 'Select a folder to scan',
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  // -------------------------------------------------------------------------
  // dialog:saveFile — native save dialog for exports
  // -------------------------------------------------------------------------
  ipcMain.handle('dialog:saveFile', async (event, { defaultName, filters }) => {
    const result = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
      defaultPath: defaultName,
      filters: filters ?? [{ name: 'All Files', extensions: ['*'] }],
    });
    if (result.canceled) return null;
    return result.filePath;
  });
}
