import { integer } from '../shared/config.js';
import { email } from './email/processor.js';
import { report } from './report/processor.js';
import { webhook } from './webhook/processor.js';
export { ProcessingError, postJson, publicAddress } from '../shared/provider-http.js';

export function createAdapter(type, env = process.env) {
  const processor = { email, report, webhook }[type];
  if (!processor) throw new Error('Unsupported workload');
  const mode = type === 'email' ? env.EMAIL_MODE || 'local' : type === 'webhook' ? 'http' : 'local';
  if (!(type === 'email' ? ['local', 'http', 'resend'] : ['local', 'http']).includes(mode)) throw new Error('EMAIL_MODE must be local, http or resend');
  return { provider: `${type}-${mode}`, timeoutMs: integer(env, 'PROVIDER_TIMEOUT_MS', 10000),
    execute(payload, { key, signal }) {
      if (signal.aborted) throw new Error('Operation aborted');
      return processor(payload, { key, signal, env });
    } };
}
