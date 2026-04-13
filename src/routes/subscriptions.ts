import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../config/database';
import { authenticate } from '../middleware/auth';
import { CreateSubscriptionDto, Plan as PlanDto, UserSubscription } from '../types';

function formatPlanFromDb(p: {
  id: string;
  name: string;
  displayName: string;
  description: string | null;
  priceMonthly: unknown;
  maxParticipantsPerReceipt: number | null;
  maxReceiptsPerMonth: number | null;
  maxHistoryReceipts: number | null;
  features: unknown;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}): PlanDto {
  const features = (p.features && typeof p.features === 'object' ? p.features : {}) as Record<
    string,
    unknown
  >;
  return {
    id: p.id,
    name: p.name,
    displayName: p.displayName,
    description: p.description ?? undefined,
    priceMonthly: Number(p.priceMonthly) || 0,
    maxParticipantsPerReceipt: p.maxParticipantsPerReceipt,
    maxReceiptsPerMonth: p.maxReceiptsPerMonth,
    maxHistoryReceipts: p.maxHistoryReceipts,
    features: features as PlanDto['features'],
    isActive: p.isActive,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

function formatSubscriptionRow(s: {
  id: string;
  userId: string;
  planId: string;
  status: string;
  startedAt: Date;
  expiresAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  plan?: Parameters<typeof formatPlanFromDb>[0];
}): UserSubscription & { plan?: PlanDto } {
  return {
    id: s.id,
    userId: s.userId,
    planId: s.planId,
    plan: s.plan ? formatPlanFromDb(s.plan) : undefined,
    status: s.status as UserSubscription['status'],
    startedAt: s.startedAt.toISOString(),
    expiresAt: s.expiresAt?.toISOString(),
    cancelledAt: s.cancelledAt?.toISOString(),
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}

async function getDefaultFreePlan() {
  return prisma.plan.findFirst({
    where: {
      isActive: true,
      OR: [{ name: 'free' }, { priceMonthly: 0 }],
    },
    orderBy: { priceMonthly: 'asc' },
  });
}

export async function subscriptionRoutes(fastify: FastifyInstance) {
  fastify.get(
    '/',
    { preHandler: [authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const userId = request.userPayload!.id;

        const sub = await prisma.userSubscription.findFirst({
          where: {
            userId,
            status: 'active',
            OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
          },
          include: { plan: true },
          orderBy: { startedAt: 'desc' },
        });

        const freePlan = await getDefaultFreePlan();

        if (!sub) {
          return reply.send({
            subscription: null,
            plan: freePlan ? formatPlanFromDb(freePlan) : null,
            expiresAt: null as string | null,
          });
        }

        return reply.send({
          subscription: formatSubscriptionRow(sub),
          plan: sub.plan ? formatPlanFromDb(sub.plan) : freePlan ? formatPlanFromDb(freePlan) : null,
          expiresAt: sub.expiresAt?.toISOString() ?? null,
        });
      } catch (error) {
        console.error('Error fetching subscription:', error);
        return reply.status(500).send({
          error: { message: 'Erro ao buscar assinatura', statusCode: 500 },
        });
      }
    }
  );

  fastify.post<{ Body: CreateSubscriptionDto }>(
    '/',
    { preHandler: [authenticate] },
    async (request: FastifyRequest<{ Body: CreateSubscriptionDto }>, reply: FastifyReply) => {
      try {
        const userId = request.userPayload!.id;
        const { planId } = request.body || {};
        if (!planId) {
          return reply.status(400).send({
            error: { message: 'planId é obrigatório', statusCode: 400 },
          });
        }

        const plan = await prisma.plan.findFirst({
          where: { id: planId, isActive: true },
        });
        if (!plan) {
          return reply.status(404).send({
            error: { message: 'Plano não encontrado', statusCode: 404 },
          });
        }

        await prisma.userSubscription.updateMany({
          where: { userId, status: 'active' },
          data: {
            status: 'cancelled',
            cancelledAt: new Date(),
          },
        });

        const expiresAt = new Date();
        expiresAt.setMonth(expiresAt.getMonth() + 1);

        const created = await prisma.userSubscription.create({
          data: {
            userId,
            planId: plan.id,
            status: 'active',
            startedAt: new Date(),
            expiresAt,
          },
          include: { plan: true },
        });

        return reply.status(201).send({
          subscription: formatSubscriptionRow(created),
          expiresAt: created.expiresAt!.toISOString(),
        });
      } catch (error) {
        console.error('Error creating subscription:', error);
        return reply.status(500).send({
          error: { message: 'Erro ao criar assinatura', statusCode: 500 },
        });
      }
    }
  );

  const cancelSubscription = async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const userId = request.userPayload!.id;

      const active = await prisma.userSubscription.findFirst({
        where: {
          userId,
          status: 'active',
        },
        orderBy: { startedAt: 'desc' },
      });

      if (!active) {
        return reply.status(404).send({
          error: { message: 'Nenhuma assinatura ativa', statusCode: 404 },
        });
      }

      const updated = await prisma.userSubscription.update({
        where: { id: active.id },
        data: {
          status: 'cancelled',
          cancelledAt: new Date(),
        },
      });

        return reply.send({
          message: 'Assinatura cancelada',
          subscription: {
            id: updated.id,
            status: updated.status,
            cancelledAt: updated.cancelledAt?.toISOString(),
          },
        });
    } catch (error) {
      console.error('Error cancelling subscription:', error);
      return reply.status(500).send({
        error: { message: 'Erro ao cancelar assinatura', statusCode: 500 },
      });
    }
  };

  fastify.put<{ Body: { action?: string } }>(
    '/',
    { preHandler: [authenticate] },
    async (request: FastifyRequest<{ Body: { action?: string } }>, reply: FastifyReply) => {
      if (request.body?.action !== 'cancel') {
        return reply.status(400).send({
          error: { message: 'Body deve ser { "action": "cancel" }', statusCode: 400 },
        });
      }
      return cancelSubscription(request, reply);
    }
  );

  fastify.post(
    '/cancel',
    { preHandler: [authenticate] },
    cancelSubscription
  );
}
