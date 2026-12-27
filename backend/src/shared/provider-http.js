import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

export class ProcessingError extends Error {
  constructor(message, { permanent = false, code = 'PROVIDER_ERROR', retryAfterMs = 0 } = {}) {
    super(message); Object.assign(this, { permanent, code, retryAfterMs });
  }
}
const blocked = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['192.0.0.0', 24], ['192.0.2.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(address, prefix);
const globalV6 = new BlockList(); globalV6.addSubnet('2000::', 3, 'ipv6');
const blockedV6 = new BlockList();
blockedV6.addSubnet('2001::', 23, 'ipv6');
blockedV6.addSubnet('2001:db8::', 32, 'ipv6');
blockedV6.addSubnet('2002::', 16, 'ipv6');
blockedV6.addSubnet('3fff::', 20, 'ipv6');
export function publicAddress(address) {
  return isIP(address) === 4 ? !blocked.check(address) : isIP(address) === 6 && globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
}

export async function postJson(urlString, body, { key, signal, env = process.env, webhook = false, authorization, responseFormat } = {}) {
  const url = new URL(urlString);
  if (url.username || url.password || !['https:', 'http:'].includes(url.protocol)) throw new ProcessingError('Invalid provider URL', { permanent: true });
  const allowPrivate = env.ALLOW_PRIVATE_PROVIDER_URLS === 'true' && env.NODE_ENV !== 'production';
  if (url.protocol !== 'https:' && !allowPrivate) throw new ProcessingError('Provider requires HTTPS', { permanent: true });
  if (webhook && !(env.WEBHOOK_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).includes(url.origin)) throw new ProcessingError('Webhook origin is not allowed', { permanent: true, code: 'DESTINATION_NOT_ALLOWED' });
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  signal?.throwIfAborted();
  let abort;
  let addresses;
  try {
    addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await Promise.race([
      lookup(hostname, { all: true }),
      new Promise((_, reject) => {
        abort = () => reject(new Error('Provider DNS lookup aborted'));
        signal?.addEventListener('abort', abort, { once: true });
      }),
    ]);
  } finally { if (abort) signal?.removeEventListener('abort', abort); }
  signal?.throwIfAborted();
  if (!addresses.length || (!allowPrivate && addresses.some((a) => !publicAddress(a.address)))) throw new ProcessingError('Provider address is not allowed', { permanent: true, code: 'DESTINATION_NOT_ALLOWED' });
  const pinned = addresses[0];
  const payload = JSON.stringify(body);
  const response = await new Promise((resolveResponse, reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      method: 'POST', signal, agent: false,
      // Pin the validated address to prevent DNS rebinding. Never follow redirects.
      lookup: (_host, options, callback) => options.all ? callback(null, [pinned]) : callback(null, pinned.address, pinned.family),
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload), 'Idempotency-Key': key,
        ...(!webhook && (authorization || env.EMAIL_HTTP_TOKEN) ? { Authorization: `Bearer ${authorization || env.EMAIL_HTTP_TOKEN}` } : {}) },
    }, (res) => {
      let bytes = 0;
      const chunks = [];
      res.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > 65536) res.destroy(new Error('Provider response too large'));
        else if (responseFormat === 'resend') chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        let data;
        if (responseFormat === 'resend') {
          try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* Invalid response handled below. */ }
        }
        resolveResponse({ status: res.statusCode, retryAfter: res.headers['retry-after'], data });
      });
    });
    request.on('error', reject); request.end(payload);
  });
  if (response.status >= 200 && response.status < 300) {
    if (responseFormat === 'resend' && (typeof response.data?.id !== 'string' || !response.data.id.trim())) {
      throw new ProcessingError('Invalid Resend response', { code: 'INVALID_PROVIDER_RESPONSE' });
    }
    return { reference: responseFormat === 'resend' ? response.data.id : key, metadata: { httpStatus: response.status } };
  }
  const retryAfterMs = response.retryAfter ? Math.min(3600000, Math.max(0, /^\d+$/.test(response.retryAfter) ? Number(response.retryAfter) * 1000 : Date.parse(response.retryAfter) - Date.now()) || 0) : 0;
  const name = responseFormat === 'resend' ? response.data?.name : undefined;
  if (name === 'concurrent_idempotent_requests' || name === 'invalid_idempotent_request') {
    throw new ProcessingError('Resend idempotency conflict', { permanent: name === 'invalid_idempotent_request', code: name, retryAfterMs });
  }
  throw new ProcessingError(`Provider returned HTTP ${response.status}`, { permanent: response.status < 500 && ![408, 425, 429].includes(response.status), code: `HTTP_${response.status}`, retryAfterMs });
}


