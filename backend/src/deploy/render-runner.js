import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const backendDirectory = fileURLToPath(new URL('../../', import.meta.url));

const applicationProcesses = Object.freeze([
  ['api', 'src/api/server.js'],
  ['publisher', 'src/publisher/index.js'],
  ['email-worker', 'src/workers/email.js'],
  ['report-worker', 'src/workers/report.js'],
  ['webhook-worker', 'src/workers/webhook.js'],
]);

function shutdownTimeout(env) {
  // Render's default forced-shutdown deadline is 30 seconds; leave a small
  // margin to reap children before the platform terminates the container.
  const value = Number(env.RUNNER_SHUTDOWN_TIMEOUT_MS ?? 28000);
  if (!Number.isSafeInteger(value) || value < 1 || value > 120000) {
    throw new Error('RUNNER_SHUTDOWN_TIMEOUT_MS must be an integer between 1 and 120000');
  }
  return value;
}

function describeExit({ code, signal, error }) {
  if (error) return `could not start: ${error.message}`;
  if (signal) return `closed after ${signal}`;
  return `closed with exit code ${code}`;
}

function forwardOutput(stream, name, method, logger) {
  if (!stream) return;
  let pending = '';
  stream.on('data', (chunk) => {
    pending += chunk.toString();
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? '';
    for (const line of lines) if (line) logger[method](`[${name}] ${line}`);
  });
  stream.on('end', () => {
    if (pending) logger[method](`[${name}] ${pending}`);
  });
}

function launch(name, script, { spawnProcess, env, logger }) {
  logger.log(`[${name}] starting`);
  const child = spawnProcess(process.execPath, [script], {
    cwd: backendDirectory,
    env: { ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
    windowsHide: true,
  });

  let spawnError;
  let exited = false;
  const exitPromise = new Promise((resolveExit) => {
    child.once('error', (error) => { spawnError = error; });
    child.once('close', (code, signal) => {
      exited = true;
      const result = { code, signal, error: spawnError };
      logger.log(`[${name}] ${describeExit(result)}`);
      resolveExit(result);
    });
  });

  forwardOutput(child.stdout, name, 'log', logger);
  forwardOutput(child.stderr, name, 'error', logger);
  return {
    name,
    child,
    exitPromise,
    isExited: () => exited,
  };
}

/** Run the migration once, then supervise the API and all queue processes. */
export async function runRenderRunner({
  spawnProcess = spawn,
  env = process.env,
  parent = process,
  logger = console,
} = {}) {
  const timeoutMs = shutdownTimeout(env);
  const children = [];
  let stopping = false;
  let resolveStop;
  const stopRequested = new Promise((resolveSignal) => { resolveStop = resolveSignal; });
  let shutdownTimer;

  const requestStop = (signal, reason) => {
    if (stopping) return;
    stopping = true;
    logger.log(`[runner] stopping child processes${reason ? `: ${reason}` : ` (${signal})`}`);
    resolveStop(signal);
    for (const entry of children) {
      if (entry.isExited()) continue;
      try {
        entry.child.kill(signal);
      } catch (error) {
        logger.error(`[${entry.name}] could not receive ${signal}: ${error.message}`);
      }
    }
    shutdownTimer = setTimeout(() => {
      for (const entry of children) {
        if (entry.isExited()) continue;
        logger.error(`[${entry.name}] shutdown deadline reached; sending SIGKILL`);
        try { entry.child.kill('SIGKILL'); }
        catch (error) { logger.error(`[${entry.name}] SIGKILL failed: ${error.message}`); }
      }
    }, timeoutMs);
  };

  const onSigterm = () => requestStop('SIGTERM');
  const onSigint = () => requestStop('SIGINT');
  parent.on('SIGTERM', onSigterm);
  parent.on('SIGINT', onSigint);

  let resultCode = 0;
  try {
    let migration;
    try {
      migration = launch('migration', 'src/database/migrate-cli.js', {
        spawnProcess, env, logger,
      });
      children.push(migration);
    } catch (error) {
      logger.error(`[migration] failed to launch: ${error.message}`);
      return 1;
    }

    const migrationResult = await migration.exitPromise;
    if (stopping) return 0;
    if (migrationResult.error || migrationResult.code !== 0) {
      logger.error(`[runner] migration failed (${describeExit(migrationResult)}); application startup cancelled`);
      return 1;
    }
    logger.log('[runner] migrations completed; starting application processes');

    for (const [name, script] of applicationProcesses) {
      if (stopping) break;
      try {
        children.push(launch(name, script, { spawnProcess, env, logger }));
      } catch (error) {
        logger.error(`[${name}] failed to launch: ${error.message}`);
        resultCode = 1;
        requestStop('SIGTERM', `${name} failed to launch`);
        break;
      }
    }

    if (stopping) {
      await Promise.all(children.map((entry) => entry.exitPromise));
      return resultCode;
    }

    let resolveFailure;
    const childFailure = new Promise((resolveFailureSignal) => { resolveFailure = resolveFailureSignal; });
    for (const entry of children.slice(1)) {
      entry.exitPromise.then((exit) => {
        if (stopping) return;
        resultCode = 1;
        const reason = `${entry.name} exited unexpectedly (${describeExit(exit)})`;
        logger.error(`[runner] ${reason}`);
        requestStop('SIGTERM', reason);
        resolveFailure();
      });
    }

    await Promise.race([stopRequested, childFailure]);
    await Promise.all(children.map((entry) => entry.exitPromise));
    return resultCode;
  } finally {
    if (shutdownTimer) clearTimeout(shutdownTimer);
    parent.off('SIGTERM', onSigterm);
    parent.off('SIGINT', onSigint);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runRenderRunner().then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    console.error(`[runner] startup failed: ${error.message}`);
    process.exitCode = 1;
  });
}
