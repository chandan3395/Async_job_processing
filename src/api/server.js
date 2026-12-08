import app from './app.js';
import { closeInfrastructure } from '../shared/shutdown.js';

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535');
}

const server = app.listen(port, () => {
  console.log(`API listening on port ${port}`);
});
server.on('error', (error) => {
  console.error(`API startup failed: ${error.message}`);
  process.exitCode = 1;
});
let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const deadline = setTimeout(() => {
      console.error('API shutdown deadline reached.');
      process.exit(1);
    }, 30000);
    server.close(async () => {
      try {
        await closeInfrastructure();
      } catch {
        console.error('Failed to close infrastructure connections during shutdown.');
        process.exitCode = 1;
      } finally {
        clearTimeout(deadline);
      }
    });
  });
}
