import { readFileSync } from 'node:fs';

// Keep certificate verification enabled; custom CAs extend deployment support
// without an insecure rejectUnauthorized=false escape hatch.
export function tlsOptions(prefix, env = process.env) {
  const enabled = env[`${prefix}_TLS`];
  if (enabled && !['true', 'false'].includes(enabled)) throw new Error(`${prefix}_TLS must be true or false`);
  const file = env[`${prefix}_TLS_CA_FILE`];
  if (enabled !== 'true') {
    if (file) throw new Error(`${prefix}_TLS_CA_FILE requires TLS`);
    return undefined;
  }
  let ca;
  if (file) {
    try { ca = readFileSync(file, 'utf8'); if (!ca.trim()) throw new Error(); }
    catch { throw new Error(`${prefix}_TLS_CA_FILE could not be read`); }
  }
  return { rejectUnauthorized: true, minVersion: 'TLSv1.2', ...(ca ? { ca } : {}) };
}
