import type { FastifyPluginAsync } from 'fastify';
import { prisma } from '../lib/prisma.js';

export function serializePlan(plan: {
  id: string;
  name: string;
  displayName: string;
  description: string | null;
  priceMonthly: number | null;
  maxParticipantsPerReceipt: number | null;
  maxReceiptsPerMonth: number | null;
  maxHistoryReceipts: number | null;
  features: unknown;
  isActive: boolean | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}) {
  return {
    id: plan.id,
    name: plan.name,
    display_name: plan.displayName,
    description: plan.description,
    price_monthly: plan.priceMonthly ?? 0,
    max_participants_per_receipt: plan.maxParticipantsPerReceipt,
    max_receipts_per_month: plan.maxReceiptsPerMonth,
    max_history_receipts: plan.maxHistoryReceipts,
    features: plan.features ?? {},
    is_active: plan.isActive ?? true,
    created_at: plan.createdAt ?? null,
    updated_at: plan.updatedAt ?? null,
  };
}

export const plansRoutes: FastifyPluginAsync = async (app) => {
  app.get('/', async () => {
    const plans = await prisma.plan.findMany({
      where: { isActive: true },
      orderBy: { priceMonthly: 'asc' },
    });

    return { plans: plans.map(serializePlan) };
  });
};
