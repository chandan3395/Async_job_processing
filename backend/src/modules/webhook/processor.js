import { postJson } from '../../shared/provider-http.js';
export const webhook = (payload, { key, signal, env }) => postJson(payload.url, payload.body, { key, signal, env, webhook: true });
