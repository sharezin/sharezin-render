import { FastifyInstance } from 'fastify';
import { authRoutes } from './auth';
import { userRoutes } from './users';
import { realtimeRoutes } from './realtime';
import { receiptRoutes } from './receipts';
import { notificationRoutes } from './notifications';
import { planRoutes } from './plans';
import { subscriptionRoutes } from './subscriptions';
import { participantRoutes } from './participants';

export async function registerRoutes(fastify: FastifyInstance) {
  // Rotas de autenticação
  await fastify.register(authRoutes, { prefix: '/api/auth' });

  // Rotas de usuários
  await fastify.register(userRoutes, { prefix: '/api/users' });

  // Rotas de realtime
  await fastify.register(realtimeRoutes, { prefix: '/api/realtime' });

  // Rotas de recibos
  await fastify.register(receiptRoutes, { prefix: '/api/receipts' });

  await fastify.register(notificationRoutes, { prefix: '/api/notifications' });
  await fastify.register(planRoutes, { prefix: '/api/plans' });
  await fastify.register(subscriptionRoutes, { prefix: '/api/subscriptions' });
  await fastify.register(participantRoutes, { prefix: '/api/participants' });

  const healthPayload = () => ({
    status: 'ok' as const,
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });

  // Health check (raiz — Render, probes)
  fastify.get('/health', async (_request, reply) => reply.send(healthPayload()));

  // Mesmo contrato sob /api (clientes que usam base URL .../api como no Next)
  fastify.get('/api/health', async (_request, reply) => reply.send(healthPayload()));
}
