import { resolve } from 'node:path';
import { artifact } from '../../shared/artifacts.js';
import { postJson, ProcessingError } from '../../shared/provider-http.js';

export async function email(payload, { key, signal, env }) {
  if ((env.EMAIL_MODE || 'local') === 'local') return artifact(resolve(env.ARTIFACT_DIRECTORY || 'var/artifacts'), `${key}.email.json`, JSON.stringify({ ...payload, simulated: true }, null, 2));
  if (!env.EMAIL_HTTP_URL) throw new ProcessingError('Email provider is not configured', { permanent: true, code: 'PROVIDER_NOT_CONFIGURED' });
  return postJson(env.EMAIL_HTTP_URL, payload, { key, signal, env });
}
