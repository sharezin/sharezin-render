import Fastify, { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { receiptsRoutes } from './receipts.js';
import { prisma } from '../lib/prisma.js';
import { checkReceiptAccess } from '../services/receiptPermissionService.js';
import { fetchReceipt, getReceiptParticipantsWithUserId } from '../services/receiptService.js';
import {
  canAddParticipant,
  canCreateReceipt,
  getUserPlanLimits,
} from '../services/planService.js';
import { createNotifications } from '../services/notificationService.js';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    receipt: { findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), delete: vi.fn(), count: vi.fn() },
    receiptParticipant: { findMany: vi.fn(), count: vi.fn() },
    pendingParticipant: { findMany: vi.fn() },
    group: { findFirst: vi.fn() },
    participant: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

vi.mock('../lib/auth.js', () => ({
  authenticate: vi.fn(async (request: { authUser?: unknown }) => {
    request.authUser = { id: 'user-1', name: 'Ana', email: 'ana@x.com' };
  }),
}));

vi.mock('../services/receiptPermissionService.js', () => ({
  checkReceiptAccess: vi.fn(),
}));

vi.mock('../services/receiptService.js', () => ({
  receiptInclude: {},
  fetchReceipt: vi.fn(),
  getReceiptParticipantsWithUserId: vi.fn(),
  syncParticipants: vi.fn(),
  syncPending: vi.fn(),
  syncDeletionRequests: vi.fn(),
  syncDeletionRequestsAsParticipant: vi.fn(),
  syncItems: vi.fn(async () => []),
  syncItemsAsParticipant: vi.fn(async () => []),
}));

vi.mock('../services/planService.js', () => ({
  canAddParticipant: vi.fn(async () => ({ allowed: true })),
  canCreateReceipt: vi.fn(async () => ({ allowed: true })),
  countReceiptsThisMonth: vi.fn(async () => 0),
  getUserPlanLimits: vi.fn(async () => ({
    max_participants_per_receipt: 5,
    max_receipts_per_month: 3,
    max_history_receipts: 10,
  })),
}));

vi.mock('../services/notificationService.js', () => ({
  createNotifications: vi.fn(),
}));

const db = prisma as unknown as {
  receipt: Record<'findMany' | 'findUnique' | 'update' | 'delete' | 'count', ReturnType<typeof vi.fn>>;
  receiptParticipant: Record<'findMany' | 'count', ReturnType<typeof vi.fn>>;
  pendingParticipant: Record<'findMany', ReturnType<typeof vi.fn>>;
  group: Record<'findFirst', ReturnType<typeof vi.fn>>;
  participant: Record<'findMany', ReturnType<typeof vi.fn>>;
  $transaction: ReturnType<typeof vi.fn>;
};

function fixtureReceipt(overrides: Record<string, unknown> = {}) {
  return {
    id: 'r-1',
    title: 'Jantar',
    date: new Date('2026-12-01T00:00:00.000Z'),
    creatorId: 'user-1',
    inviteCode: 'ABC123',
    serviceChargePercent: 10,
    cover: 0,
    total: 0,
    isClosed: false,
    createdAt: null,
    updatedAt: null,
    items: [],
    pendingParticipants: [],
    deletionRequests: [],
    receiptParticipants: [],
    ...overrides,
  };
}

function fakeTx() {
  return {
    receipt: {
      create: vi.fn(async () => ({ id: 'r-new', title: 'Jantar' })),
      update: vi.fn(async () => ({ title: 'Jantar' })),
    },
    participant: {
      findFirst: vi.fn(async () => ({ id: 'p-creator', isClosed: false })),
      create: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn(async () => []),
    },
    receiptParticipant: {
      create: vi.fn(),
      createMany: vi.fn(),
    },
    receiptItem: {
      findMany: vi.fn(async () => []),
    },
  };
}

let app: FastifyInstance;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(canCreateReceipt).mockResolvedValue({ allowed: true });
  vi.mocked(canAddParticipant).mockResolvedValue({ allowed: true });
  db.receipt.count.mockResolvedValue(1);
  app = Fastify();
  await app.register(receiptsRoutes, { prefix: '/receipts' });
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

describe('GET /receipts', () => {
  it('lista recibos abertos por padrão em snake_case', async () => {
    db.receiptParticipant.findMany.mockResolvedValue([{ receiptId: 'r-2' }]);
    db.receipt.findMany.mockResolvedValue([fixtureReceipt()]);
    db.receipt.count.mockResolvedValue(1);

    const res = await app.inject({ method: 'GET', url: '/receipts' });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(1);
    expect(body.receipts[0]).toMatchObject({
      id: 'r-1',
      creator_id: 'user-1',
      invite_code: 'ABC123',
      service_charge_percent: 10,
      is_closed: false,
      items: [],
      participants: [],
      pending_participants: [],
      deletion_requests: [],
    });
    expect(db.receipt.findMany.mock.calls[0][0].where.isClosed).toBe(false);
  });

  it('total reflete a contagem real do banco, não o tamanho da página', async () => {
    db.receiptParticipant.findMany.mockResolvedValue([]);
    db.receipt.findMany.mockResolvedValue([fixtureReceipt()]);
    db.receipt.count.mockResolvedValue(42);

    const res = await app.inject({ method: 'GET', url: '/receipts?limit=1' });

    expect(res.statusCode).toBe(200);
    expect(res.json().receipts).toHaveLength(1);
    expect(res.json().total).toBe(42);
  });

  it('com only_closed limita pelo max_history_receipts do plano', async () => {
    vi.mocked(getUserPlanLimits).mockResolvedValueOnce({
      max_participants_per_receipt: 5,
      max_receipts_per_month: 3,
      max_history_receipts: 2,
    });
    db.receiptParticipant.findMany.mockResolvedValue([]);
    db.receipt.findMany.mockResolvedValue([]);
    db.receipt.count.mockResolvedValue(0);

    await app.inject({ method: 'GET', url: '/receipts?only_closed=true&limit=50' });

    const args = db.receipt.findMany.mock.calls[0][0];
    expect(args.where.isClosed).toBe(true);
    expect(args.take).toBe(2);
  });
});

describe('POST /receipts', () => {
  it('retorna 400 quando title está ausente', async () => {
    const res = await app.inject({ method: 'POST', url: '/receipts', payload: {} });

    expect(res.statusCode).toBe(400);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('retorna 403 quando o limite mensal do plano foi atingido', async () => {
    vi.mocked(canCreateReceipt).mockResolvedValueOnce({
      allowed: false,
      reason: 'Limite de 3 recibos por mês atingido.',
    });

    const res = await app.inject({
      method: 'POST',
      url: '/receipts',
      payload: { title: 'Jantar' },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('Plan Limit');
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('retorna 404 quando group_id não pertence ao usuário (evita IDOR)', async () => {
    db.group.findFirst.mockResolvedValue(null);

    const res = await app.inject({
      method: 'POST',
      url: '/receipts',
      payload: { title: 'Jantar', group_id: 'grupo-de-outro' },
    });

    expect(res.statusCode).toBe(404);
    expect(db.group.findFirst).toHaveBeenCalledWith({
      where: { id: 'grupo-de-outro', userId: 'user-1' },
      select: { id: true },
    });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('retorna 403 quando group_id ultrapassa o limite de participantes do plano', async () => {
    db.group.findFirst.mockResolvedValue({ id: 'g-1' });
    db.participant.findMany.mockResolvedValue([{ id: 'p-1' }, { id: 'p-2' }, { id: 'p-3' }, { id: 'p-4' }, { id: 'p-5' }]);
    vi.mocked(canAddParticipant).mockResolvedValueOnce({
      allowed: false,
      reason: 'Limite de 5 participantes atingido.',
    });

    const res = await app.inject({
      method: 'POST',
      url: '/receipts',
      payload: { title: 'Jantar', group_id: 'g-1' },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('Plan Limit');
    expect(canAddParticipant).toHaveBeenCalledWith('user-1', 1, 5);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('cria recibo e vincula o criador dentro de transação', async () => {
    const tx = fakeTx();
    db.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt() as never);

    const res = await app.inject({
      method: 'POST',
      url: '/receipts',
      payload: { title: 'Jantar', service_charge_percent: 10 },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().receipt.creator_id).toBe('user-1');
    expect(tx.receipt.create.mock.calls[0][0].data).toMatchObject({
      title: 'Jantar',
      creatorId: 'user-1',
      serviceChargePercent: 10,
    });
    expect(tx.receiptParticipant.create).toHaveBeenCalledWith({
      data: { receiptId: 'r-new', participantId: 'p-creator' },
    });
  });
});

describe('GET /receipts/:id', () => {
  it('retorna 404 quando o recibo não existe', async () => {
    vi.mocked(fetchReceipt).mockResolvedValue(null as never);

    const res = await app.inject({ method: 'GET', url: '/receipts/nao-existe' });

    expect(res.statusCode).toBe(404);
  });

  it('retorna 403 quando o usuário não tem acesso', async () => {
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt({ creatorId: 'outro' }) as never);
    vi.mocked(checkReceiptAccess).mockResolvedValue({
      hasAccess: false,
      isCreator: false,
      isParticipant: false,
    });

    const res = await app.inject({ method: 'GET', url: '/receipts/r-1' });

    expect(res.statusCode).toBe(403);
  });

  it('retorna o recibo quando o usuário tem acesso', async () => {
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt() as never);
    vi.mocked(checkReceiptAccess).mockResolvedValue({
      hasAccess: true,
      isCreator: true,
      isParticipant: false,
    });

    const res = await app.inject({ method: 'GET', url: '/receipts/r-1' });

    expect(res.statusCode).toBe(200);
    expect(res.json().receipt.id).toBe('r-1');
  });
});

describe('PUT /receipts/:id', () => {
  it('retorna 400 na validação de schema com dados inválidos', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/receipts/r-1',
      payload: { title: '', cover: -5 },
    });

    expect(res.statusCode).toBe(400);
    expect(db.receipt.findUnique).not.toHaveBeenCalled();
  });

  it('retorna 403 para participante em recibo fechado', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'outro', isClosed: true, serviceChargePercent: 0, cover: 0 });
    vi.mocked(checkReceiptAccess).mockResolvedValue({
      hasAccess: true,
      isCreator: false,
      isParticipant: true,
    });

    const res = await app.inject({
      method: 'PUT',
      url: '/receipts/r-1',
      payload: { items: [] },
    });

    expect(res.statusCode).toBe(403);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('participante adiciona itens mesmo com participants/pending no body (campos ignorados)', async () => {
    const tx = fakeTx();
    tx.receiptItem.findMany.mockResolvedValue([{ quantity: 1, price: 40 }]);
    db.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'outro', isClosed: false, serviceChargePercent: 0, cover: 0 });
    vi.mocked(checkReceiptAccess).mockResolvedValue({
      hasAccess: true,
      isCreator: false,
      isParticipant: true,
    });
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt() as never);
    const {
      syncItems,
      syncItemsAsParticipant,
      syncParticipants,
      syncPending,
    } = await import('../services/receiptService.js');
    vi.mocked(syncItemsAsParticipant).mockResolvedValueOnce([
      { id: 'i-1', name: 'Pizza', quantity: 1, price: 40, participant_id: 'p-1' },
    ]);

    const res = await app.inject({
      method: 'PUT',
      url: '/receipts/r-1',
      payload: {
        participants: [{ id: 'p-1', name: 'Hack' }],
        pending_participants: [],
        items: [{ id: 'i-1', name: 'Pizza', quantity: 1, price: 40, participant_id: 'p-1' }],
      },
    });

    expect(res.statusCode).toBe(200);
    expect(syncItemsAsParticipant).toHaveBeenCalled();
    expect(syncItems).not.toHaveBeenCalled();
    expect(syncParticipants).not.toHaveBeenCalled();
    expect(syncPending).not.toHaveBeenCalled();
  });

  it('participante synca deletion_requests via helper restrito (não o do criador)', async () => {
    const tx = fakeTx();
    db.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'outro', isClosed: false, serviceChargePercent: 0, cover: 0 });
    vi.mocked(checkReceiptAccess).mockResolvedValue({
      hasAccess: true,
      isCreator: false,
      isParticipant: true,
    });
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt() as never);
    const { syncDeletionRequests, syncDeletionRequestsAsParticipant } = await import(
      '../services/receiptService.js'
    );

    const res = await app.inject({
      method: 'PUT',
      url: '/receipts/r-1',
      payload: {
        deletion_requests: [{ id: 'd-1', item_id: 'i-1', participant_id: 'p-1' }],
      },
    });

    expect(res.statusCode).toBe(200);
    expect(syncDeletionRequestsAsParticipant).toHaveBeenCalled();
    expect(syncDeletionRequests).not.toHaveBeenCalled();
  });

  it('criador synca deletion_requests e pode apagar itens (aceitar exclusão)', async () => {
    const tx = fakeTx();
    tx.receiptItem.findMany.mockResolvedValue([]);
    db.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false, serviceChargePercent: 0, cover: 0 });
    vi.mocked(checkReceiptAccess).mockResolvedValue({
      hasAccess: true,
      isCreator: true,
      isParticipant: false,
    });
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt() as never);
    const { syncDeletionRequests, syncDeletionRequestsAsParticipant, syncItems, syncItemsAsParticipant } =
      await import('../services/receiptService.js');

    const res = await app.inject({
      method: 'PUT',
      url: '/receipts/r-1',
      payload: {
        deletion_requests: [],
        items: [],
      },
    });

    expect(res.statusCode).toBe(200);
    expect(syncDeletionRequests).toHaveBeenCalled();
    expect(syncDeletionRequestsAsParticipant).not.toHaveBeenCalled();
    expect(syncItems).toHaveBeenCalled();
    expect(syncItemsAsParticipant).not.toHaveBeenCalled();
  });

  it('participante não altera título e total é recalculado no servidor (ignora cliente)', async () => {
    const tx = fakeTx();
    tx.receiptItem.findMany.mockResolvedValue([{ quantity: 2, price: 25 }]);
    db.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
    db.receipt.findUnique.mockResolvedValue({
      creatorId: 'outro',
      isClosed: false,
      serviceChargePercent: 10,
      cover: 5,
    });
    vi.mocked(checkReceiptAccess).mockResolvedValue({
      hasAccess: true,
      isCreator: false,
      isParticipant: true,
    });
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt() as never);

    await app.inject({
      method: 'PUT',
      url: '/receipts/r-1',
      payload: {
        title: 'Hackeado',
        total: 9999,
        items: [{ id: 'i-1', name: 'Pizza', quantity: 2, price: 25, participant_id: 'p-1' }],
      },
    });

    const updateData = tx.receipt.update.mock.calls[0][0].data;
    expect(updateData.title).toBeUndefined();
    // 2 * 25 = 50; + 10% (5) + cover (5) = 60
    expect(updateData.total).toBe(60);
  });

  it('bloqueia aceite de pendentes acima do limite do plano antes de escrever', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false, serviceChargePercent: 0, cover: 0 });
    vi.mocked(checkReceiptAccess).mockResolvedValue({
      hasAccess: true,
      isCreator: true,
      isParticipant: false,
    });
    db.pendingParticipant.findMany.mockResolvedValue([{ id: 'pp-1' }]);
    db.receiptParticipant.count.mockResolvedValue(5);
    vi.mocked(canAddParticipant).mockResolvedValueOnce({
      allowed: false,
      reason: 'Limite de 5 participantes atingido.',
    });

    const res = await app.inject({
      method: 'PUT',
      url: '/receipts/r-1',
      payload: { pending_participants: [] },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('Plan Limit');
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('envia 1 notificação agregada por destinatário (via createMany) quando há itens novos', async () => {
    const tx = fakeTx();
    db.$transaction.mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx));
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false, serviceChargePercent: 0, cover: 0 });
    vi.mocked(checkReceiptAccess).mockResolvedValue({
      hasAccess: true,
      isCreator: true,
      isParticipant: false,
    });
    const { syncItems } = await import('../services/receiptService.js');
    vi.mocked(syncItems).mockResolvedValueOnce([
      { id: 'i-1', name: 'Pizza', quantity: 1, price: 40, participant_id: 'p-1' },
      { id: 'i-2', name: 'Suco', quantity: 1, price: 10, participant_id: 'p-1' },
    ]);
    vi.mocked(getReceiptParticipantsWithUserId).mockResolvedValue(['user-1', 'user-2', 'user-3']);
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt() as never);

    await app.inject({
      method: 'PUT',
      url: '/receipts/r-1',
      payload: {
        items: [
          { id: 'i-1', name: 'Pizza', quantity: 1, price: 40, participant_id: 'p-1' },
          { id: 'i-2', name: 'Suco', quantity: 1, price: 10, participant_id: 'p-1' },
        ],
      },
    });

    expect(createNotifications).toHaveBeenCalledTimes(1);
    const batch = vi.mocked(createNotifications).mock.calls[0][0];
    expect(batch).toHaveLength(2);
    expect(batch.map((n) => n.userId)).toEqual(['user-2', 'user-3']);
    expect(batch[0].message).toContain('2 novos itens');
  });
});

describe('DELETE /receipts/:id', () => {
  it('retorna 404 quando o recibo não existe', async () => {
    db.receipt.findUnique.mockResolvedValue(null);

    const res = await app.inject({ method: 'DELETE', url: '/receipts/nao-existe' });

    expect(res.statusCode).toBe(404);
    expect(db.receipt.delete).not.toHaveBeenCalled();
  });

  it('retorna 403 quando quem pede não é o criador', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'outro' });

    const res = await app.inject({ method: 'DELETE', url: '/receipts/r-1' });

    expect(res.statusCode).toBe(403);
    expect(db.receipt.delete).not.toHaveBeenCalled();
  });

  it('o criador exclui o recibo e recebe 204', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1' });
    db.receipt.delete.mockResolvedValue({});

    const res = await app.inject({ method: 'DELETE', url: '/receipts/r-1' });

    expect(res.statusCode).toBe(204);
    expect(db.receipt.delete).toHaveBeenCalledWith({ where: { id: 'r-1' } });
  });
});
