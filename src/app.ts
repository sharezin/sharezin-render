import Fastify, { LogController, type FastifyError } from 'fastify';
import cors from '@fastify/cors';
import { config } from './config.js';
import { isHealthProbePath } from './lib/healthPath.js';
import { healthRoutes } from './routes/health.js';
import { authRoutes } from './routes/auth.js';
import { notificationsRoutes } from './routes/notifications.js';
import { receiptsRoutes } from './routes/receipts.js';
import { receiptActionsRoutes } from './routes/receiptActions.js';
import { dashboardRoutes } from './routes/dashboard.js';
import { participantsRoutes } from './routes/participants.js';

export async function buildApp() {
  const app = Fastify({
    logger: true,
    // Uptime Kuma pinga /health* a cada 60s; request log desses probes só polui stdout.
    logController: new LogController({
      disableRequestLogging: (req) => isHealthProbePath(req.url),
    }),
    // Keep-alive ocioso não segura o close no deploy.
    forceCloseConnections: 'idle',
  });

  // POST/DELETE sem body + Content-Type: application/json (client legado) → {} em vez de 400
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    const raw = typeof body === 'string' ? body : Buffer.isBuffer(body) ? body.toString('utf8') : '';
    if (!raw) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(raw));
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  await app.register(cors, {
    origin: config.corsOrigins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  // Mesmo formato de erro do frontend: { error, message }
  app.setErrorHandler((err: FastifyError, _request, reply) => {
    if (err.validation) {
      return reply.status(400).send({ error: 'Bad Request', message: 'Dados inválidos' });
    }
    const status = err.statusCode ?? 500;
    if (status >= 500) {
      app.log.error(err);
      return reply.status(500).send({ error: 'Internal Server Error', message: 'Erro ao processar requisição' });
    }
    return reply.status(status).send({ error: err.name, message: err.message });
  });

  await app.register(healthRoutes);

  await app.register(authRoutes, { prefix: '/api/auth' });
  await app.register(notificationsRoutes, { prefix: '/api/notifications' });
  await app.register(receiptsRoutes, { prefix: '/api/receipts' });
  await app.register(receiptActionsRoutes, { prefix: '/api/receipts' });
  await app.register(dashboardRoutes, { prefix: '/api/receipts' });
  await app.register(participantsRoutes, { prefix: '/api/participants' });

  return app;
}
