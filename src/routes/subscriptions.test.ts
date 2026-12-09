import Fastify, { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addOneMonth, subscriptionsRoutes } from './subscriptions.js';
import { prisma } from '../lib/prisma.js';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    userSubscription: {
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      create: vi.fn(),
    },
    plan: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock('../lib/auth.js', () => ({
  authenticate: vi.fn(async (request: { authUser?: { id: string; email: string } }) => {
    request.authUser = { id: 'user-1', email: 'ana@x.com' };
  }),
}));

const subDb = prisma.userSubscription as unknown as {
  findFirst: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
  updateMany: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
};

const planDb = prisma.plan as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
  findFirst: ReturnType<typeof vi.fn>;
};

const txMock = prisma.$transaction as unknown as ReturnType<typeof vi.fn>;

const FREE_PLAN = {
  id: 'plan-free',
  name: 'free',
  displayName: 'Gratuito',
  description: 'Grátis',
  priceMonthly: 0,
  maxParticipantsPerReceipt: 5,
  maxReceiptsPerMonth: 3,
  maxHistoryReceipts: 10,
  features: {},
  isActive: true,
  createdAt: null,
  updatedAt: null,
};

const PREMIUM_PLAN = {
  ...FREE_PLAN,
  id: 'plan-premium',
  name: 'premium',
  displayName: 'Premium',
  priceMonthly: 19.9,
  maxParticipantsPerReceipt: null,
  maxReceiptsPerMonth: null,
  maxHistoryReceipts: null,
};

let app: FastifyInstance;

beforeEach(async () => {
  vi.clearAllMocks();
  app = Fastify();
  await app.register(subscriptionsRoutes, { prefix: '/subscriptions' });
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

describe('GET /subscriptions', () => {
  it('retorna plano gratuito quando não há assinatura ativa', async () => {
    subDb.findFirst.mockResolvedValue(null);
    planDb.findUnique.mockResolvedValue(FREE_PLAN);

    const res = await app.inject({ method: 'GET', url: '/subscriptions' });

    expect(res.statusCode).toBe(200);
    expect(res.json().subscription).toBeNull();
    expect(res.json().plan.name).toBe('free');
    expect(res.json().expires_at).toBeNull();
  });

  it('retorna assinatura ativa em snake_case', async () => {
    const started = new Date('2026-12-01T00:00:00.000Z');
    const expires = new Date('2027-01-01T00:00:00.000Z');
    subDb.findFirst.mockResolvedValue({
      id: 'sub-1',
      userId: 'user-1',
      planId: 'plan-premium',
      status: 'active',
      startedAt: started,
      expiresAt: expires,
      cancelledAt: null,
      createdAt: started,
      updatedAt: started,
      plan: PREMIUM_PLAN,
    });

    const res = await app.inject({ method: 'GET', url: '/subscriptions' });

    expect(res.statusCode).toBe(200);
    expect(res.json().subscription.plan_id).toBe('plan-premium');
    expect(res.json().plan.display_name).toBe('Premium');
    expect(res.json().expires_at).toBe(expires.toISOString());
  });
});

describe('POST /subscriptions', () => {
  it('retorna 400 quando plan_id está ausente', async () => {
    const res = await app.inject({ method: 'POST', url: '/subscriptions', payload: {} });

    expect(res.statusCode).toBe(400);
    expect(planDb.findFirst).not.toHaveBeenCalled();
  });

  it('retorna 404 quando plano não existe', async () => {
    planDb.findFirst.mockResolvedValue(null);

    const res = await app.inject({
      method: 'POST',
      url: '/subscriptions',
      payload: { plan_id: 'inexistente' },
    });

    expect(res.statusCode).toBe(404);
  });

  it('cancela assinatura anterior e cria nova dentro de transação', async () => {
    planDb.findFirst.mockResolvedValue(PREMIUM_PLAN);
    const created = {
      id: 'sub-2',
      userId: 'user-1',
      planId: 'plan-premium',
      status: 'active',
      startedAt: new Date('2026-12-09T00:00:00.000Z'),
      expiresAt: new Date('2027-01-09T00:00:00.000Z'),
      cancelledAt: null,
      createdAt: new Date('2026-12-09T00:00:00.000Z'),
      updatedAt: new Date('2026-12-09T00:00:00.000Z'),
      plan: PREMIUM_PLAN,
    };
    subDb.updateMany.mockResolvedValue({ count: 1 });
    subDb.create.mockResolvedValue(created);
    txMock.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma));

    const res = await app.inject({
      method: 'POST',
      url: '/subscriptions',
      payload: { plan_id: 'plan-premium' },
    });

    expect(res.statusCode).toBe(200);
    expect(subDb.updateMany).toHaveBeenCalled();
    expect(subDb.create).toHaveBeenCalled();
    expect(res.json().subscription.id).toBe('sub-2');
    expect(res.json().expires_at).toBe(created.expiresAt.toISOString());
  });
});

describe('POST /subscriptions/cancel e PUT /subscriptions', () => {
  it('retorna 404 quando não há assinatura ativa para cancelar', async () => {
    subDb.findFirst.mockResolvedValue(null);

    const res = await app.inject({ method: 'POST', url: '/subscriptions/cancel' });

    expect(res.statusCode).toBe(404);
  });

  it('cancela assinatura ativa via POST /subscriptions/cancel', async () => {
    subDb.findFirst.mockResolvedValue({ id: 'sub-1' });
    subDb.update.mockResolvedValue({});

    const res = await app.inject({ method: 'POST', url: '/subscriptions/cancel' });

    expect(res.statusCode).toBe(200);
    expect(res.json().subscription.status).toBe('cancelled');
    expect(subDb.update).toHaveBeenCalled();
  });

  it('retorna 400 em PUT /subscriptions com action inválida', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/subscriptions',
      payload: { action: 'outra' },
    });

    expect(res.statusCode).toBe(400);
  });
});

describe('GET /subscriptions: regras de expiração', () => {
  it('calcula expires_at a partir de startedAt quando expiresAt é null', async () => {
    subDb.findFirst.mockResolvedValue({
      id: 'sub-1',
      userId: 'user-1',
      planId: 'plan-premium',
      status: 'active',
      startedAt: new Date('2027-01-31T12:00:00.000Z'),
      expiresAt: null,
      cancelledAt: null,
      createdAt: null,
      updatedAt: null,
      plan: PREMIUM_PLAN,
    });

    const res = await app.inject({ method: 'GET', url: '/subscriptions' });

    expect(res.json().expires_at).toBe('2027-02-28T12:00:00.000Z');
  });

  it('busca só assinaturas ativas e não expiradas', async () => {
    subDb.findFirst.mockResolvedValue(null);
    planDb.findUnique.mockResolvedValue(FREE_PLAN);

    await app.inject({ method: 'GET', url: '/subscriptions' });

    const args = subDb.findFirst.mock.calls[0][0];
    expect(args.where.userId).toBe('user-1');
    expect(args.where.status).toBe('active');
    expect(args.where.OR).toEqual([
      { expiresAt: null },
      { expiresAt: { gt: expect.any(Date) } },
    ]);
  });

  it('retorna 500 quando o plano free não existe', async () => {
    subDb.findFirst.mockResolvedValue(null);
    planDb.findUnique.mockResolvedValue(null);

    const res = await app.inject({ method: 'GET', url: '/subscriptions' });

    expect(res.statusCode).toBe(500);
    expect(res.json().message).toBe('Plano gratuito não encontrado');
  });
});

describe('POST /subscriptions: persistência', () => {
  it('cancela a anterior com os argumentos corretos e cria a nova', async () => {
    planDb.findFirst.mockResolvedValue(PREMIUM_PLAN);
    subDb.updateMany.mockResolvedValue({ count: 1 });
    subDb.create.mockResolvedValue({
      id: 'sub-2',
      userId: 'user-1',
      planId: 'plan-premium',
      status: 'active',
      startedAt: new Date(),
      expiresAt: new Date(),
      cancelledAt: null,
      createdAt: null,
      updatedAt: null,
      plan: PREMIUM_PLAN,
    });
    txMock.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma));

    await app.inject({ method: 'POST', url: '/subscriptions', payload: { plan_id: 'plan-premium' } });

    expect(subDb.updateMany).toHaveBeenCalledWith({
      where: { userId: 'user-1', status: 'active' },
      data: { status: 'cancelled', cancelledAt: expect.any(Date) },
    });
    expect(subDb.create.mock.calls[0][0].data).toMatchObject({
      userId: 'user-1',
      planId: 'plan-premium',
      status: 'active',
    });
  });

  it('expira 1 mês após startedAt, mesmo em fim de mês', async () => {
    planDb.findFirst.mockResolvedValue(PREMIUM_PLAN);
    subDb.updateMany.mockResolvedValue({ count: 0 });
    subDb.create.mockImplementation(async ({ data }) => ({
      id: 'sub-2',
      ...data,
      cancelledAt: null,
      createdAt: null,
      updatedAt: null,
      plan: PREMIUM_PLAN,
    }));
    txMock.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma));

    const res = await app.inject({
      method: 'POST',
      url: '/subscriptions',
      payload: { plan_id: 'plan-premium' },
    });

    expect(res.json().expires_at).toBe(
      addOneMonth(new Date(res.json().subscription.started_at)).toISOString(),
    );
  });

  it('não vaza detalhe do erro quando a transação falha', async () => {
    planDb.findFirst.mockResolvedValue(PREMIUM_PLAN);
    txMock.mockRejectedValue(new Error('conexão perdida: senha=xyz'));

    const res = await app.inject({
      method: 'POST',
      url: '/subscriptions',
      payload: { plan_id: 'plan-premium' },
    });

    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('senha=xyz');
  });
});

describe('cancelamento: argumentos', () => {
  it('marca status cancelled e cancelledAt', async () => {
    subDb.findFirst.mockResolvedValue({ id: 'sub-1' });
    subDb.update.mockResolvedValue({});

    await app.inject({ method: 'POST', url: '/subscriptions/cancel' });

    expect(subDb.update).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: { status: 'cancelled', cancelledAt: expect.any(Date) },
    });
  });

  it('PUT com action cancel cancela e retorna 200', async () => {
    subDb.findFirst.mockResolvedValue({ id: 'sub-1' });
    subDb.update.mockResolvedValue({});

    const res = await app.inject({
      method: 'PUT',
      url: '/subscriptions',
      payload: { action: 'cancel' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().subscription.status).toBe('cancelled');
  });

  it('PUT sem action retorna 400', async () => {
    const res = await app.inject({ method: 'PUT', url: '/subscriptions', payload: {} });

    expect(res.statusCode).toBe(400);
  });
});
