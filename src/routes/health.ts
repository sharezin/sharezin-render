import type { FastifyPluginAsync } from 'fastify';
import { lifecycle } from '../lib/lifecycle.js';
import { prisma } from '../lib/prisma.js';

const READY_TIMEOUT_MS = 3_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export const healthRoutes: FastifyPluginAsync = async (app) => {
  // Liveness: processo no ar. Sem dependência externa.
  app.get('/health', async () => ({ status: 'ok' }));

  // Readiness: API pronta pra tráfego. 503 se Postgres não responde.
  app.get('/health/ready', async (request, reply) => {
    if (lifecycle.shuttingDown) {
      return reply.status(503).send({ status: 'not_ready' });
    }
    try {
      await withTimeout(prisma.$queryRaw`SELECT 1`, READY_TIMEOUT_MS);
      return { status: 'ready' };
    } catch (err) {
      request.log.error(err, 'readiness check failed');
      return reply.status(503).send({ status: 'not_ready' });
    }
  });
};
