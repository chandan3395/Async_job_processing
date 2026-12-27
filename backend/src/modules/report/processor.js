import { resolve } from 'node:path';
import { artifact } from '../../shared/artifacts.js';

export async function report(payload, { key, env }) {
  const columns = [...new Set(payload.rows.flatMap(Object.keys))].sort();
  const cell = (value) => {
    let valueText = value == null ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(valueText)) valueText = `'${valueText}`;
    return `"${valueText.replaceAll('"', '""')}"`;
  };
  const csv = [columns.map(cell).join(','), ...payload.rows.map((row) => columns.map((c) => cell(Object.hasOwn(row, c) ? row[c] : null)).join(','))].join('\r\n');
  return artifact(resolve(env.ARTIFACT_DIRECTORY || 'var/artifacts'), `${key}.csv`, csv);
}
