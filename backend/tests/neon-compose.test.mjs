import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
function config(neonPort) {
  const env = {
    ...process.env, POSTGRES_PORT: '15432', POSTGRES_HOST: 'example.test',
    POSTGRES_DB: 'test', POSTGRES_USER: 'test', POSTGRES_PASSWORD: 'placeholder',
  };
  delete env.NEON_POSTGRES_PORT;
  if (neonPort) env.NEON_POSTGRES_PORT = neonPort;
  const result = spawnSync('docker', [
    'compose', '--env-file', 'backend/.env.example',
    '-f', 'compose.yaml', '-f', 'compose.app.yaml', '-f', 'compose.demo.yaml',
    '-f', 'compose.neon.yaml', 'config', '--format', 'json',
  ], { cwd: root, env, encoding: 'utf8', shell: false });
  if (result.status !== 0) throw new Error('Docker Compose configuration could not be resolved');
  return JSON.parse(result.stdout);
}
test('Neon port is independent of the local PostgreSQL host mapping', () => {
  for (const [override, expected] of [[undefined, '5432'], ['5433', '5433']]) {
    const cfg = config(override);
    for (const service of ['migrate', 'api', 'publisher', 'email-worker', 'report-worker', 'webhook-worker']) {
      assert.equal(String(cfg.services[service].environment.POSTGRES_PORT), expected);
    }
    assert.equal(String(cfg.services.postgres.ports[0].published), '15432');
  }
});
