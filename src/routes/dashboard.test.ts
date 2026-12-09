import Fastify, { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dashboardRoutes } from './dashboard.js';
import { prisma } from '../lib/prisma.js';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    receiptParticipant: { findMany: vi.fn() },
  },
}));

vi.mock('../lib/auth.js', () => ({
  authenticate: vi.fn(async (request: { authUser?: unknown }) => {
    request.authUser = { id: 'user-1', name: 'Ana', email: 'ana@x.com' };
  }),
}));

const db = prisma as unknown as {
  receiptParticipant: { findMany: ReturnType<typeof vi.fn> };
};

// Usuário 1 é o participante pp-1 em todos os recibos
function link(overrides: {
  id: string;
  title: string;
  date: string;
  cover: number | null;
  serviceChargePercent: number | null;
  items: Array<{ participantId: string; quantity: number; price: number }>;
  participantIds: string[];
}) {
  return {
    participantId: 'pp-1',
    receipt: {
      id: overrides.id,
      title: overrides.title,
      date: new Date(overrides.date),
      cover: overrides.cover,
      serviceChargePercent: overrides.serviceChargePercent,
      items: overrides.items,
      receiptParticipants: overrides.participantIds.map((participantId) => ({ participantId })),
    },
  };
}

let app: FastifyInstance;

beforeEach(async () => {
  vi.clearAllMocks();
  app = Fastify();
  await app.register(dashboardRoutes, { prefix: '/api/receipts' });
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

describe('GET /api/receipts/dashboard-stats', () => {
  it('consulta apenas recibos fechados em que o usuário é participante', async () => {
    db.receiptParticipant.findMany.mockResolvedValue([]);

    await app.inject({ method: 'GET', url: '/api/receipts/dashboard-stats?year=2026' });

    expect(db.receiptParticipant.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { participant: { userId: 'user-1' }, receipt: { isClosed: true } },
    }));
  });

  it('calcula a parte do usuário e agrega por mês, dia e recibo em snake_case', async () => {
    db.receiptParticipant.findMany.mockResolvedValue([
      // pp-1 consumiu 50 de 100; taxa 10% => 5 proporcional; cover 0 => total 55
      link({
        id: 'r-1', title: 'Jantar', date: '2026-06-10T00:00:00.000Z',
        cover: 0, serviceChargePercent: 10,
        items: [
          { participantId: 'pp-1', quantity: 1, price: 50 },
          { participantId: 'pp-2', quantity: 1, price: 50 },
        ],
        participantIds: ['pp-1', 'pp-2'],
      }),
      // pp-1 consumiu 10; cover 20 dividido entre 2 => 10; total 20
      link({
        id: 'r-2', title: 'Almoço', date: '2026-06-01T00:00:00.000Z',
        cover: 20, serviceChargePercent: 0,
        items: [{ participantId: 'pp-1', quantity: 1, price: 10 }],
        participantIds: ['pp-1', 'pp-2'],
      }),
      // Outro ano: entra em período mensal e na distribuição, mas não no diário de 2026
      link({
        id: 'r-3', title: 'Réveillon', date: '2025-12-31T00:00:00.000Z',
        cover: null, serviceChargePercent: null,
        items: [{ participantId: 'pp-1', quantity: 1, price: 10 }],
        participantIds: ['pp-1'],
      }),
    ]);

    const res = await app.inject({ method: 'GET', url: '/api/receipts/dashboard-stats?year=2026' });
    const body = res.json();

    expect(res.statusCode).toBe(200);
    expect(body.expenses_by_period).toEqual([
      { period: '2025-12', total: 10, receipt_count: 1 },
      { period: '2026-06', total: 75, receipt_count: 2 },
    ]);
    expect(body.expenses_by_day).toEqual([
      { day: '2026-06-01', total: 20, receipt_count: 1 },
      { day: '2026-06-10', total: 55, receipt_count: 1 },
    ]);
    expect(body.expense_distribution).toEqual([
      expect.objectContaining({ receipt_id: 'r-1', receipt_title: 'Jantar', total_spent: 55, is_closed: true }),
      expect.objectContaining({ receipt_id: 'r-2', receipt_title: 'Almoço', total_spent: 20 }),
      expect.objectContaining({ receipt_id: 'r-3', receipt_title: 'Réveillon', total_spent: 10 }),
    ]);
  });

  it('ignora períodos vazios', async () => {
    db.receiptParticipant.findMany.mockResolvedValue([]);

    const res = await app.inject({ method: 'GET', url: '/api/receipts/dashboard-stats?year=2026' });

    expect(res.json()).toEqual({
      expenses_by_period: [],
      expenses_by_day: [],
      expense_distribution: [],
    });
  });

  it('usa cache privado, nunca público (dados são por usuário)', async () => {
    db.receiptParticipant.findMany.mockResolvedValue([]);

    const res = await app.inject({ method: 'GET', url: '/api/receipts/dashboard-stats' });

    expect(res.headers['cache-control']).toBe('private, max-age=300');
  });
});
