import Fastify, { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { plansRoutes, serializePlan } from './plans.js';
import { prisma } from '../lib/prisma.js';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    plan: {
      findMany: vi.fn(),
    },
  },
}));

const db = prisma.plan as unknown as {
  findMany: ReturnType<typeof vi.fn>;
};

let app: FastifyInstance;

beforeEach(async () => {
  vi.clearAllMocks();
  app = Fastify();
  await app.register(plansRoutes, { prefix: '/plans' });
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

describe('GET /plans', () => {
  it('retorna planos ativos ordenados por preço em snake_case', async () => {
    db.findMany.mockResolvedValue([
      {
        id: 'plan-free',
        name: 'free',
        displayName: 'Gratuito',
        description: 'Plano gratuito',
        priceMonthly: 0,
        maxParticipantsPerReceipt: 5,
        maxReceiptsPerMonth: 3,
        maxHistoryReceipts: 10,
        features: { exportPdf: false },
        isActive: true,
        createdAt: null,
        updatedAt: null,
      },
    ]);

    const res = await app.inject({ method: 'GET', url: '/plans' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      plans: [
        {
          id: 'plan-free',
          name: 'free',
          display_name: 'Gratuito',
          description: 'Plano gratuito',
          price_monthly: 0,
          max_participants_per_receipt: 5,
          max_receipts_per_month: 3,
          max_history_receipts: 10,
          features: { exportPdf: false },
          is_active: true,
          created_at: null,
          updated_at: null,
        },
      ],
    });
    expect(db.findMany).toHaveBeenCalledWith({
      where: { isActive: true },
      orderBy: { priceMonthly: 'asc' },
    });
  });
});

describe('serializePlan', () => {
  it('aplica defaults quando campos vêm null', () => {
    const result = serializePlan({
      id: 'p1',
      name: 'x',
      displayName: 'X',
      description: null,
      priceMonthly: null,
      maxParticipantsPerReceipt: null,
      maxReceiptsPerMonth: null,
      maxHistoryReceipts: null,
      features: null,
      isActive: null,
    });

    expect(result.price_monthly).toBe(0);
    expect(result.is_active).toBe(true);
    expect(result.features).toEqual({});
    expect(result.description).toBeNull();
  });

  it('serializa datas', () => {
    const d = new Date('2026-01-01T00:00:00Z');
    const result = serializePlan({
      id: 'p1',
      name: 'x',
      displayName: 'X',
      description: null,
      priceMonthly: 10,
      maxParticipantsPerReceipt: 5,
      maxReceiptsPerMonth: 5,
      maxHistoryReceipts: 5,
      features: {},
      isActive: true,
      createdAt: d,
      updatedAt: d,
    });

    expect(result.created_at).toBe(d);
    expect(result.updated_at).toBe(d);
  });
});
