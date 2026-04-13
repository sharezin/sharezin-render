import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '../config/database';
import { Plan as PlanDto, PlanFeatures } from '../types';

function formatPlan(p: {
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
  const features = (p.features && typeof p.features === 'object'
    ? p.features
    : {}) as PlanFeatures;

  return {
    id: p.id,
    name: p.name,
    displayName: p.displayName,
    description: p.description ?? undefined,
    priceMonthly: Number(p.priceMonthly) || 0,
    maxParticipantsPerReceipt: p.maxParticipantsPerReceipt,
    maxReceiptsPerMonth: p.maxReceiptsPerMonth,
    maxHistoryReceipts: p.maxHistoryReceipts,
    features,
    isActive: p.isActive,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

export async function planRoutes(fastify: FastifyInstance) {
  fastify.get('/', async (_request: FastifyRequest, reply: FastifyReply) => {
    try {
      const rows = await prisma.plan.findMany({
        where: { isActive: true },
        orderBy: [{ priceMonthly: 'asc' }, { displayName: 'asc' }],
      });

      return reply.send({
        plans: rows.map(formatPlan),
      });
    } catch (error) {
      console.error('Error listing plans:', error);
      return reply.status(500).send({
        error: { message: 'Erro ao listar planos', statusCode: 500 },
      });
    }
  });
}
