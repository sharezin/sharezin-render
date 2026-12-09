import type { FastifyPluginAsync } from 'fastify';
import { prisma } from '../lib/prisma.js';
import { authenticate } from '../lib/auth.js';
import { serializePlan } from './plans.js';

export function addOneMonth(date: Date): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const lastDayOfNextMonth = new Date(Date.UTC(year, month + 2, 0)).getUTCDate();
  return new Date(
    Date.UTC(
      year,
      month + 1,
      Math.min(day, lastDayOfNextMonth),
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  );
}

function resolveExpiresAt(startedAt: Date | null, expiresAt: Date | null): Date | null {
  if (expiresAt) return expiresAt;
  if (!startedAt) return null;
  return addOneMonth(startedAt);
}

function serializeSubscription(sub: {
  id: string;
  userId: string;
  planId: string;
  status: string;
  startedAt: Date | null;
  expiresAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date | null;
  updatedAt: Date | null;
  plan: Parameters<typeof serializePlan>[0];
}) {
  const expiresAt = resolveExpiresAt(sub.startedAt, sub.expiresAt);
  return {
    id: sub.id,
    user_id: sub.userId,
    plan_id: sub.planId,
    status: sub.status,
    started_at: sub.startedAt,
    expires_at: expiresAt,
    cancelled_at: sub.cancelledAt,
    created_at: sub.createdAt,
    updated_at: sub.updatedAt,
    plan: serializePlan(sub.plan),
  };
}

async function cancelActiveSubscription(userId: string) {
  const active = await prisma.userSubscription.findFirst({
    where: { userId, status: 'active' },
    orderBy: { startedAt: 'desc' },
  });

  if (!active) return null;

  const cancelledAt = new Date();
  await prisma.userSubscription.update({
    where: { id: active.id },
    data: { status: 'cancelled', cancelledAt },
  });

  return { id: active.id, status: 'cancelled', cancelled_at: cancelledAt };
}

export const subscriptionsRoutes: FastifyPluginAsync = async (app) => {
  app.get('/', { preHandler: authenticate }, async (request, reply) => {
    const userId = request.authUser!.id;
    const now = new Date();

    const subscription = await prisma.userSubscription.findFirst({
      where: {
        userId,
        status: 'active',
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      include: { plan: true },
      orderBy: { startedAt: 'desc' },
    });

    if (!subscription) {
      const freePlan = await prisma.plan.findUnique({ where: { name: 'free' } });
      if (!freePlan) {
        return reply.status(500).send({
          error: 'Internal Server Error',
          message: 'Plano gratuito não encontrado',
        });
      }
      return {
        subscription: null,
        plan: serializePlan(freePlan),
        expires_at: null,
      };
    }

    const serialized = serializeSubscription(subscription);
    return {
      subscription: serialized,
      plan: serialized.plan,
      expires_at: serialized.expires_at,
    };
  });

  // ponytail: sem verificação de pagamento ainda; validar webhook/checkout antes de produção
  app.post<{ Body: { plan_id?: string; planId?: string } }>(
    '/',
    { preHandler: authenticate },
    async (request, reply) => {
      const planId = request.body?.plan_id ?? request.body?.planId;
      if (!planId) {
        return reply.status(400).send({ error: 'Bad Request', message: 'ID do plano é obrigatório' });
      }

      const plan = await prisma.plan.findFirst({
        where: { id: planId, isActive: true },
      });
      if (!plan) {
        return reply.status(404).send({ error: 'Not Found', message: 'Plano não encontrado' });
      }

      const userId = request.authUser!.id;
      const startedAt = new Date();
      const expiresAt = addOneMonth(startedAt);

      try {
        const subscription = await prisma.$transaction(async (tx) => {
          await tx.userSubscription.updateMany({
            where: { userId, status: 'active' },
            data: { status: 'cancelled', cancelledAt: startedAt },
          });

          return tx.userSubscription.create({
            data: {
              userId,
              planId,
              status: 'active',
              startedAt,
              expiresAt,
            },
            include: { plan: true },
          });
        });

        const serialized = serializeSubscription(subscription);
        return {
          subscription: serialized,
          expires_at: serialized.expires_at,
        };
      } catch {
        return reply.status(500).send({
          error: 'Internal Server Error',
          message: 'Erro ao criar assinatura',
        });
      }
    },
  );

  app.put<{ Body: { action?: string } }>(
    '/',
    { preHandler: authenticate },
    async (request, reply) => {
      if (request.body?.action !== 'cancel') {
        return reply.status(400).send({ error: 'Bad Request', message: 'Ação inválida' });
      }

      const cancelled = await cancelActiveSubscription(request.authUser!.id);
      if (!cancelled) {
        return reply.status(404).send({
          error: 'Not Found',
          message: 'Nenhuma assinatura ativa encontrada',
        });
      }

      return {
        message: 'Assinatura cancelada com sucesso',
        subscription: cancelled,
      };
    },
  );

  app.post('/cancel', { preHandler: authenticate }, async (request, reply) => {
    const cancelled = await cancelActiveSubscription(request.authUser!.id);
    if (!cancelled) {
      return reply.status(404).send({
        error: 'Not Found',
        message: 'Nenhuma assinatura ativa encontrada',
      });
    }

    return {
      message: 'Assinatura cancelada com sucesso',
      subscription: cancelled,
    };
  });
};
