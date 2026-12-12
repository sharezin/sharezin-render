import { config } from './config.js';
import { buildApp } from './app.js';
import { lifecycle } from './lib/lifecycle.js';
import { prisma } from './lib/prisma.js';

const SHUTDOWN_TIMEOUT_MS = 10_000;

const app = await buildApp();

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  // Probe de readiness passa a 503 antes de drenar requests em voo.
  lifecycle.shuttingDown = true;
  app.log.info({ signal }, 'sinal de encerramento recebido');

  const forceExit = setTimeout(() => {
    app.log.error('timeout no shutdown, saindo');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExit.unref();

  try {
    await app.close();
    await prisma.$disconnect();
    process.exit(0);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    void shutdown(signal);
  });
}

try {
  await app.listen({ port: config.port, host: config.host });
} catch (err) {
  app.log.error(err);
  try {
    await prisma.$disconnect();
  } catch {
    // pool já pode estar fechado
  }
  process.exit(1);
}
