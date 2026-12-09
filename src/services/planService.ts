import { prisma } from '../lib/prisma.js';

export interface PlanLimits {
  max_participants_per_receipt: number | null;
  max_receipts_per_month: number | null;
  max_history_receipts: number | null;
}

export async function getUserPlanLimits(userId: string): Promise<PlanLimits> {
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

  if (subscription?.plan) {
    return {
      max_participants_per_receipt: subscription.plan.maxParticipantsPerReceipt,
      max_receipts_per_month: subscription.plan.maxReceiptsPerMonth,
      max_history_receipts: subscription.plan.maxHistoryReceipts,
    };
  }

  const freePlan = await prisma.plan.findUnique({ where: { name: 'free' } });
  if (freePlan) {
    return {
      max_participants_per_receipt: freePlan.maxParticipantsPerReceipt,
      max_receipts_per_month: freePlan.maxReceiptsPerMonth,
      max_history_receipts: freePlan.maxHistoryReceipts,
    };
  }

  return {
    max_participants_per_receipt: 5,
    max_receipts_per_month: 3,
    max_history_receipts: 10,
  };
}

export async function canAddParticipant(
  userId: string,
  currentParticipantCount: number,
  adding = 1,
): Promise<{ allowed: boolean; reason?: string }> {
  const limits = await getUserPlanLimits(userId);
  if (limits.max_participants_per_receipt === null) {
    return { allowed: true };
  }
  if (currentParticipantCount + adding > limits.max_participants_per_receipt) {
    return {
      allowed: false,
      reason: `Limite de ${limits.max_participants_per_receipt} participantes atingido. Faça upgrade para o plano Premium para participantes ilimitados.`,
    };
  }
  return { allowed: true };
}

export async function canCreateReceipt(
  userId: string,
  receiptsThisMonth: number,
): Promise<{ allowed: boolean; reason?: string }> {
  const limits = await getUserPlanLimits(userId);
  if (limits.max_receipts_per_month === null) {
    return { allowed: true };
  }
  if (receiptsThisMonth >= limits.max_receipts_per_month) {
    return {
      allowed: false,
      reason: `Limite de ${limits.max_receipts_per_month} recibos por mês atingido. Faça upgrade para o plano Premium para recibos ilimitados.`,
    };
  }
  return { allowed: true };
}

export async function countReceiptsThisMonth(userId: string): Promise<number> {
  const now = new Date();
  const firstDayOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  return prisma.receipt.count({
    where: {
      creatorId: userId,
      createdAt: { gte: firstDayOfMonth },
    },
  });
}
