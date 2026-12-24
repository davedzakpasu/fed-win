/**
 * ExportButton.jsx
 * Export the rows shown in the table to CSV or JSON via native save dialog.
 */

import { useState } from 'react';

/**
 * @param {Object}  props
 * @param {Array}   props.results   - Rows to export: filtered, in table order.
 * @param {number}  props.total     - Number of rows without filters.
 */
export default function ExportButton({ results, total }) {
  const disabled = results.length === 0;
  const [status, setStatus] = useState(null); // null | 'success' | 'error'
  const [message, setMessage] = useState('');

  const handleExport = async (format) => {
    const ext = format === 'csv' ? 'csv' : 'json';
    const filters = format === 'csv'
      ? [{ name: 'CSV files', extensions: ['csv'] }]
      : [{ name: 'JSON files', extensions: ['json'] }];

    const now = new Date();
    const timestamp = now.getFullYear().toString() + String(now.getMonth()+1).padStart(2,'0') + String(now.getDate()).padStart(2,'0') + '_' + String(now.getHours()).padStart(2,'0') + String(now.getMinutes()).padStart(2,'0') + String(now.getSeconds()).padStart(2,'0');
    const defaultName = `encoding_results_${timestamp}.${ext}`;

    const filePath = await window.api.saveFileDialog(defaultName, filters);
    if (!filePath) return; // user cancelled

    const fn = format === 'csv' ? window.api.exportCsv : window.api.exportJson;
    const result = await fn(results, filePath);

    if (result.success) {
      setStatus('success');
      setMessage(`Saved ${results.length} row(s) to ${filePath}`);
    } else {
      setStatus('error');
      setMessage(`Export failed: ${result.error}`);
    }

    setTimeout(() => setStatus(null), 4000);
  };

  return (
    <div className="flex items-center gap-3">
      <span className="text-xs text-gray-500">
        {results.length === total ? 'Export:' : `Export filtered (${results.length}):`}
      </span>

      <button
        onClick={() => handleExport('csv')}
        disabled={disabled}
        className="px-3 py-1.5 bg-gray-700 hover:bg-gray-600 disabled:opacity-40 disabled:cursor-not-allowed border border-gray-600 rounded text-xs text-gray-200 transition-colors"
      >
        CSV
      </button>

      <button
        onClick={() => handleExport('json')}
        disabled={disabled}
        className="px-3 py-1.5 bg-gray-700 hover:bg-gray-600 disabled:opacity-40 disabled:cursor-not-allowed border border-gray-600 rounded text-xs text-gray-200 transition-colors"
      >
        JSON
      </button>

      {status === 'success' && (
        <span className="text-xs text-green-400 truncate max-w-xs" title={message}>
          ✓ {message}
        </span>
      )}
      {status === 'error' && (
        <span className="text-xs text-red-400 truncate max-w-xs" title={message}>
          ✗ {message}
        </span>
      )}
    </div>
  );
}