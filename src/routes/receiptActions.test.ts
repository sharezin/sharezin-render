import Fastify, { FastifyInstance, type FastifyError } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { receiptActionsRoutes } from './receiptActions.js';
import { prisma } from '../lib/prisma.js';
import { checkReceiptAccess } from '../services/receiptPermissionService.js';
import {
  fetchReceipt,
  getReceiptParticipantsWithUserId,
  removeParticipantFromReceipt,
} from '../services/receiptService.js';
import { createNotification, createNotifications } from '../services/notificationService.js';

const authState = { authenticated: true };

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    receipt: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    receiptParticipant: { findFirst: vi.fn(), update: vi.fn() },
    pendingParticipant: { findFirst: vi.fn(), create: vi.fn() },
    participant: { findUnique: vi.fn() },
  },
}));

vi.mock('../lib/auth.js', () => ({
  authenticate: vi.fn(
    async (
      request: { authUser?: unknown },
      reply: { status: (code: number) => { send: (body: unknown) => unknown } },
    ) => {
      if (!authState.authenticated) {
        return reply.status(401).send({ error: 'Unauthorized', message: 'Não autenticado' });
      }
      request.authUser = { id: 'user-1', name: 'Ana', email: 'ana@x.com' };
    },
  ),
}));

vi.mock('../services/receiptPermissionService.js', () => ({
  checkReceiptAccess: vi.fn(),
}));

vi.mock('../services/receiptService.js', () => ({
  fetchReceipt: vi.fn(),
  getReceiptParticipantsWithUserId: vi.fn(),
  removeParticipantFromReceipt: vi.fn(),
}));

vi.mock('../services/notificationService.js', () => ({
  createNotification: vi.fn(),
  createNotifications: vi.fn(),
}));

const db = prisma as unknown as {
  receipt: Record<'findUnique' | 'findFirst' | 'update', ReturnType<typeof vi.fn>>;
  receiptParticipant: Record<'findFirst' | 'update', ReturnType<typeof vi.fn>>;
  pendingParticipant: Record<'findFirst' | 'create', ReturnType<typeof vi.fn>>;
  participant: Record<'findUnique', ReturnType<typeof vi.fn>>;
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

let app: FastifyInstance;

beforeEach(async () => {
  vi.clearAllMocks();
  authState.authenticated = true;
  app = Fastify();
  app.setErrorHandler((err: FastifyError, _request, reply) => {
    if (err.validation) {
      return reply.status(400).send({ error: 'Bad Request', message: 'Dados inválidos' });
    }
    const status = err.statusCode ?? 500;
    if (status >= 500) {
      return reply.status(500).send({ error: 'Internal Server Error', message: 'Erro ao processar requisição' });
    }
    return reply.status(status).send({ error: err.name, message: err.message });
  });
  await app.register(receiptActionsRoutes, { prefix: '/api/receipts' });
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

describe('Autenticação (401 sem token)', () => {
  it.each([
    { method: 'GET' as const, url: '/api/receipts/invite/ABC123' },
    { method: 'POST' as const, url: '/api/receipts/r-1/request-join' },
    { method: 'POST' as const, url: '/api/receipts/r-1/close' },
    { method: 'POST' as const, url: '/api/receipts/r-1/participants/pp-2/close' },
    { method: 'DELETE' as const, url: '/api/receipts/r-1/participants/pp-2' },
    { method: 'GET' as const, url: '/api/receipts/r-1/participants/user-ids' },
    { method: 'PUT' as const, url: '/api/receipts/r-1/transfer-creator' },
  ])('retorna 401 em $method $url sem autenticação', async ({ method, url }) => {
    authState.authenticated = false;

    const res = await app.inject({ method, url });

    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'Unauthorized', message: 'Não autenticado' });
  });
});

describe('GET /api/receipts/invite/:inviteCode', () => {
  it('retorna 404 para código inexistente', async () => {
    db.receipt.findFirst.mockResolvedValue(null);

    const res = await app.inject({ method: 'GET', url: '/api/receipts/invite/abc123' });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'Not Found', message: 'Código de convite inválido' });
    expect(db.receipt.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { inviteCode: 'ABC123' },
    }));
  });

  it('retorna apenas prévia mínima em snake_case sem expor itens ou participantes', async () => {
    db.receipt.findFirst.mockResolvedValue({
      id: 'r-1',
      title: 'Jantar',
      date: new Date('2026-12-01T00:00:00.000Z'),
      isClosed: null,
      creator: { name: 'Ana' },
      _count: { receiptParticipants: 3 },
    });

    const res = await app.inject({ method: 'GET', url: '/api/receipts/invite/ABC123' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      receipt: {
        id: 'r-1',
        title: 'Jantar',
        date: '2026-12-01T00:00:00.000Z',
        is_closed: false,
        creator_name: 'Ana',
        participants_count: 3,
      },
    });
  });

  it('retorna 500 genérico sem vazar erro do banco', async () => {
    db.receipt.findFirst.mockRejectedValue(new Error('pg password leaked'));

    const res = await app.inject({ method: 'GET', url: '/api/receipts/invite/ABC123' });

    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'Internal Server Error', message: 'Erro ao processar requisição' });
  });
});

describe('POST /api/receipts/:id/request-join', () => {
  it('rejeita nome inválido', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/receipts/r-1/request-join',
      payload: { name: '   ' },
    });

    expect(res.statusCode).toBe(400);
    expect(db.receipt.findUnique).not.toHaveBeenCalled();
  });

  it('retorna 404 quando o recibo não existe', async () => {
    db.receipt.findUnique.mockResolvedValue(null);

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/request-join', payload: {} });

    expect(res.statusCode).toBe(404);
  });

  it('bloqueia recibo fechado', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-2', isClosed: true, title: 'Jantar' });

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/request-join', payload: {} });

    expect(res.statusCode).toBe(400);
    expect(db.pendingParticipant.create).not.toHaveBeenCalled();
  });

  it('bloqueia o próprio criador', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false, title: 'Jantar' });

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/request-join', payload: {} });

    expect(res.statusCode).toBe(400);
  });

  it('bloqueia quem já é participante', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-2', isClosed: false, title: 'Jantar' });
    vi.mocked(checkReceiptAccess).mockResolvedValue({ hasAccess: true, isCreator: false, isParticipant: true });

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/request-join', payload: {} });

    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe('Você já é participante deste recibo');
  });

  it('bloqueia solicitação pendente duplicada', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-2', isClosed: false, title: 'Jantar' });
    vi.mocked(checkReceiptAccess).mockResolvedValue({ hasAccess: false, isCreator: false, isParticipant: false });
    db.pendingParticipant.findFirst.mockResolvedValue({ id: 'p-1' });

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/request-join', payload: {} });

    expect(res.statusCode).toBe(400);
    expect(db.pendingParticipant.create).not.toHaveBeenCalled();
  });

  it('trata corrida de solicitação duplicada (P2002) como 400', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-2', isClosed: false, title: 'Jantar' });
    vi.mocked(checkReceiptAccess).mockResolvedValue({ hasAccess: false, isCreator: false, isParticipant: false });
    db.pendingParticipant.findFirst.mockResolvedValue(null);
    db.pendingParticipant.create.mockRejectedValue(Object.assign(new Error('Unique'), { code: 'P2002' }));

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/request-join', payload: {} });

    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain('já solicitou entrada');
  });

  it('propaga erro de banco não-P2002 como 500 genérico', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-2', isClosed: false, title: 'Jantar' });
    vi.mocked(checkReceiptAccess).mockResolvedValue({ hasAccess: false, isCreator: false, isParticipant: false });
    db.pendingParticipant.findFirst.mockResolvedValue(null);
    db.pendingParticipant.create.mockRejectedValue(new Error('connection reset'));

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/request-join', payload: {} });

    expect(res.statusCode).toBe(500);
    expect(res.json().message).toBe('Erro ao processar requisição');
  });

  it('sem body cria solicitação usando user.name', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-2', isClosed: false, title: 'Jantar' });
    vi.mocked(checkReceiptAccess).mockResolvedValue({ hasAccess: false, isCreator: false, isParticipant: false });
    db.pendingParticipant.findFirst.mockResolvedValue(null);
    db.pendingParticipant.create.mockResolvedValue({
      id: 'p-1', receiptId: 'r-1', userId: 'user-1', name: 'Ana', requestedAt: new Date(),
    });

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/request-join' });

    expect(res.statusCode).toBe(201);
    expect(db.pendingParticipant.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: 'Ana' }),
    });
  });

  it('com name omitido no payload usa user.name e não falha quando notificação quebra', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-2', isClosed: false, title: 'Jantar' });
    vi.mocked(checkReceiptAccess).mockResolvedValue({ hasAccess: false, isCreator: false, isParticipant: false });
    db.pendingParticipant.findFirst.mockResolvedValue(null);
    db.pendingParticipant.create.mockResolvedValue({
      id: 'p-1', receiptId: 'r-1', userId: 'user-1', name: 'Ana', requestedAt: new Date(),
    });
    vi.mocked(createNotification).mockRejectedValueOnce(new Error('notificação fora do ar'));

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/request-join', payload: {} });

    expect(res.statusCode).toBe(201);
    expect(db.pendingParticipant.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ name: 'Ana' }),
    });
  });

  it('cria a solicitação com nome customizado e notifica o criador', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-2', isClosed: false, title: 'Jantar' });
    vi.mocked(checkReceiptAccess).mockResolvedValue({ hasAccess: false, isCreator: false, isParticipant: false });
    db.pendingParticipant.findFirst.mockResolvedValue(null);
    db.pendingParticipant.create.mockResolvedValue({
      id: 'p-1', receiptId: 'r-1', userId: 'user-1', name: 'Ana Silva', requestedAt: new Date(),
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/receipts/r-1/request-join',
      payload: { name: 'Ana Silva' },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().pending_participant).toMatchObject({ receipt_id: 'r-1', user_id: 'user-1', name: 'Ana Silva' });
    expect(createNotification).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-2',
      type: 'participant_request',
      relatedUserId: 'user-1',
    }));
  });
});

describe('POST /api/receipts/:id/close', () => {
  it('retorna 404 quando o recibo não existe', async () => {
    db.receipt.findUnique.mockResolvedValue(null);

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/close' });

    expect(res.statusCode).toBe(404);
    expect(db.receipt.update).not.toHaveBeenCalled();
  });

  it('retorna 403 quando não é o criador', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-2', isClosed: false, title: 'Jantar' });

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/close' });

    expect(res.statusCode).toBe(403);
    expect(db.receipt.update).not.toHaveBeenCalled();
  });

  it('é idempotente em recibo já fechado e não renotifica', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: true, title: 'Jantar' });
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt({ isClosed: true }) as never);

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/close' });

    expect(res.statusCode).toBe(200);
    expect(res.json().receipt.is_closed).toBe(true);
    expect(db.receipt.update).not.toHaveBeenCalled();
    expect(createNotifications).not.toHaveBeenCalled();
  });

  it('não chama createNotifications quando não há outros destinatários', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false, title: 'Jantar' });
    vi.mocked(getReceiptParticipantsWithUserId).mockResolvedValue(['user-1']);
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt({ isClosed: true }) as never);

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/close' });

    expect(res.statusCode).toBe(200);
    expect(createNotifications).not.toHaveBeenCalled();
  });

  it('fecha o recibo e notifica apenas os demais participantes em lote', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false, title: 'Jantar' });
    vi.mocked(getReceiptParticipantsWithUserId).mockResolvedValue(['user-1', 'user-2', 'user-3']);
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt({ isClosed: true }) as never);

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/close' });

    expect(res.statusCode).toBe(200);
    expect(res.json().receipt.is_closed).toBe(true);
    expect(db.receipt.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ isClosed: true }),
    }));
    expect(createNotifications).toHaveBeenCalledTimes(1);
    const sent = vi.mocked(createNotifications).mock.calls[0][0];
    expect(sent.map((n) => n.userId)).toEqual(['user-2', 'user-3']);
    expect(sent.every((n) => n.type === 'receipt_closed')).toBe(true);
  });

  it('não falha quando a notificação quebra', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false, title: 'Jantar' });
    vi.mocked(getReceiptParticipantsWithUserId).mockResolvedValue(['user-1', 'user-2']);
    vi.mocked(createNotifications).mockRejectedValueOnce(new Error('push fora do ar'));
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt({ isClosed: true }) as never);

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/close' });

    expect(res.statusCode).toBe(200);
  });
});

describe('POST /api/receipts/:id/participants/:participantId/close', () => {
  it('retorna 404 quando o recibo não existe', async () => {
    db.receipt.findUnique.mockResolvedValue(null);

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/participants/pp-2/close' });

    expect(res.statusCode).toBe(404);
    expect(db.receiptParticipant.update).not.toHaveBeenCalled();
  });

  it('retorna 403 quando participante tenta fechar outro', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-2', isClosed: false });
    db.receiptParticipant.findFirst.mockResolvedValue({
      id: 'rp-2',
      isClosed: false,
      participant: { userId: 'user-3' },
    });

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/participants/pp-2/close' });

    expect(res.statusCode).toBe(403);
    expect(db.receiptParticipant.update).not.toHaveBeenCalled();
  });

  it('permite participante fechar a própria participação', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-2', isClosed: false });
    db.receiptParticipant.findFirst.mockResolvedValue({
      id: 'rp-1',
      isClosed: false,
      participant: { userId: 'user-1' },
    });
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt() as never);

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/participants/pp-1/close' });

    expect(res.statusCode).toBe(200);
    expect(db.receiptParticipant.update).toHaveBeenCalledWith({
      where: { id: 'rp-1' },
      data: { isClosed: true },
    });
  });

  it('retorna 400 quando o recibo está fechado', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: true });

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/participants/pp-2/close' });

    expect(res.statusCode).toBe(400);
    expect(db.receiptParticipant.update).not.toHaveBeenCalled();
  });

  it('retorna 404 quando o participante não está no recibo', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false });
    db.receiptParticipant.findFirst.mockResolvedValue(null);

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/participants/pp-2/close' });

    expect(res.statusCode).toBe(404);
  });

  it('impede o criador de fechar a própria participação sem transferir', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false });
    db.receiptParticipant.findFirst.mockResolvedValue({
      id: 'rp-1',
      isClosed: false,
      participant: { userId: 'user-1' },
    });

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/participants/pp-1/close' });

    expect(res.statusCode).toBe(403);
    expect(db.receiptParticipant.update).not.toHaveBeenCalled();
  });

  it('marca apenas o vínculo ReceiptParticipant como fechado (não global)', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false });
    db.receiptParticipant.findFirst.mockResolvedValue({
      id: 'rp-2',
      isClosed: false,
      participant: { userId: 'user-2' },
    });
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt() as never);

    const res = await app.inject({ method: 'POST', url: '/api/receipts/r-1/participants/pp-2/close' });

    expect(res.statusCode).toBe(200);
    expect(db.receiptParticipant.update).toHaveBeenCalledWith({
      where: { id: 'rp-2' },
      data: { isClosed: true },
    });
  });
});

describe('DELETE /api/receipts/:id/participants/:participantId', () => {
  it('retorna 404 quando o recibo não existe', async () => {
    db.receipt.findUnique.mockResolvedValue(null);

    const res = await app.inject({ method: 'DELETE', url: '/api/receipts/r-1/participants/pp-2' });

    expect(res.statusCode).toBe(404);
    expect(removeParticipantFromReceipt).not.toHaveBeenCalled();
  });

  it('retorna 403 quando não é o criador', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-2' });

    const res = await app.inject({ method: 'DELETE', url: '/api/receipts/r-1/participants/pp-2' });

    expect(res.statusCode).toBe(403);
    expect(removeParticipantFromReceipt).not.toHaveBeenCalled();
  });

  it('retorna 404 quando o participante não está no recibo', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1' });
    db.receiptParticipant.findFirst.mockResolvedValue(null);

    const res = await app.inject({ method: 'DELETE', url: '/api/receipts/r-1/participants/pp-2' });

    expect(res.statusCode).toBe(404);
  });

  it('impede o criador de remover a própria participação', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1' });
    db.receiptParticipant.findFirst.mockResolvedValue({ participant: { userId: 'user-1' } });

    const res = await app.inject({ method: 'DELETE', url: '/api/receipts/r-1/participants/pp-1' });

    expect(res.statusCode).toBe(403);
    expect(removeParticipantFromReceipt).not.toHaveBeenCalled();
  });

  it('remove o participante e devolve o recibo atualizado', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1' });
    db.receiptParticipant.findFirst.mockResolvedValue({ participant: { userId: 'user-2' } });
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt() as never);

    const res = await app.inject({ method: 'DELETE', url: '/api/receipts/r-1/participants/pp-2' });

    expect(res.statusCode).toBe(200);
    expect(removeParticipantFromReceipt).toHaveBeenCalledWith('r-1', 'pp-2');
  });
});

describe('GET /api/receipts/:id/participants/user-ids', () => {
  it('retorna 404 quando o recibo não existe', async () => {
    db.receipt.findUnique.mockResolvedValue(null);

    const res = await app.inject({ method: 'GET', url: '/api/receipts/r-1/participants/user-ids' });

    expect(res.statusCode).toBe(404);
    expect(checkReceiptAccess).not.toHaveBeenCalled();
  });

  it('retorna 403 para quem não tem acesso ao recibo', async () => {
    db.receipt.findUnique.mockResolvedValue({ id: 'r-1' });
    vi.mocked(checkReceiptAccess).mockResolvedValue({ hasAccess: false, isCreator: false, isParticipant: false });

    const res = await app.inject({ method: 'GET', url: '/api/receipts/r-1/participants/user-ids' });

    expect(res.statusCode).toBe(403);
    expect(getReceiptParticipantsWithUserId).not.toHaveBeenCalled();
  });

  it('retorna os user_ids para participante', async () => {
    db.receipt.findUnique.mockResolvedValue({ id: 'r-1' });
    vi.mocked(checkReceiptAccess).mockResolvedValue({ hasAccess: true, isCreator: false, isParticipant: true });
    vi.mocked(getReceiptParticipantsWithUserId).mockResolvedValue(['user-1', 'user-2']);

    const res = await app.inject({ method: 'GET', url: '/api/receipts/r-1/participants/user-ids' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ user_ids: ['user-1', 'user-2'] });
  });
});

describe('PUT /api/receipts/:id/transfer-creator', () => {
  it('valida o corpo', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/receipts/r-1/transfer-creator',
      payload: {},
    });

    expect(res.statusCode).toBe(400);
  });

  it('retorna 404 quando o recibo não existe', async () => {
    db.receipt.findUnique.mockResolvedValue(null);

    const res = await app.inject({
      method: 'PUT',
      url: '/api/receipts/r-1/transfer-creator',
      payload: { new_creator_participant_id: 'pp-2' },
    });

    expect(res.statusCode).toBe(404);
    expect(db.receipt.update).not.toHaveBeenCalled();
  });

  it('retorna 403 quando não é o criador', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-2', isClosed: false, title: 'Jantar' });

    const res = await app.inject({
      method: 'PUT',
      url: '/api/receipts/r-1/transfer-creator',
      payload: { new_creator_participant_id: 'pp-2' },
    });

    expect(res.statusCode).toBe(403);
    expect(db.receipt.update).not.toHaveBeenCalled();
  });

  it('bloqueia transferência de recibo fechado', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: true, title: 'Jantar' });

    const res = await app.inject({
      method: 'PUT',
      url: '/api/receipts/r-1/transfer-creator',
      payload: { new_creator_participant_id: 'pp-2' },
    });

    expect(res.statusCode).toBe(400);
  });

  it('com participante inexistente retorna 400 sem consultar vínculo', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false, title: 'Jantar' });
    db.participant.findUnique.mockResolvedValue(null);

    const res = await app.inject({
      method: 'PUT',
      url: '/api/receipts/r-1/transfer-creator',
      payload: { new_creator_participant_id: 'nao-existe' },
    });

    expect(res.statusCode).toBe(400);
    expect(db.receiptParticipant.findFirst).not.toHaveBeenCalled();
  });

  it('usa mensagem unificada para participante sem usuário e participante fora do recibo (evita enumeração)', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false, title: 'Jantar' });
    db.participant.findUnique.mockResolvedValueOnce({ id: 'pp-2', name: 'Bia', userId: null });

    const resNoUser = await app.inject({
      method: 'PUT',
      url: '/api/receipts/r-1/transfer-creator',
      payload: { new_creator_participant_id: 'pp-2' },
    });

    db.participant.findUnique.mockResolvedValueOnce({ id: 'pp-3', name: 'Caio', userId: 'user-3' });
    db.receiptParticipant.findFirst.mockResolvedValueOnce(null);

    const resNotInReceipt = await app.inject({
      method: 'PUT',
      url: '/api/receipts/r-1/transfer-creator',
      payload: { new_creator_participant_id: 'pp-3' },
    });

    expect(resNoUser.statusCode).toBe(400);
    expect(resNotInReceipt.statusCode).toBe(400);
    expect(resNoUser.json().message).toBe(resNotInReceipt.json().message);
    expect(db.receipt.update).not.toHaveBeenCalled();
  });

  it('bloqueia transferir para si mesmo', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false, title: 'Jantar' });
    db.participant.findUnique.mockResolvedValue({ id: 'pp-1', name: 'Ana', userId: 'user-1' });

    const res = await app.inject({
      method: 'PUT',
      url: '/api/receipts/r-1/transfer-creator',
      payload: { new_creator_participant_id: 'pp-1' },
    });

    expect(res.statusCode).toBe(400);
    expect(db.receipt.update).not.toHaveBeenCalled();
  });

  it('bloqueia novo criador que já fechou a participação neste recibo', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false, title: 'Jantar' });
    db.participant.findUnique.mockResolvedValue({ id: 'pp-2', name: 'Bia', userId: 'user-2' });
    db.receiptParticipant.findFirst.mockResolvedValue({ id: 'rp-2', isClosed: true });

    const res = await app.inject({
      method: 'PUT',
      url: '/api/receipts/r-1/transfer-creator',
      payload: { new_creator_participant_id: 'pp-2' },
    });

    expect(res.statusCode).toBe(400);
    expect(db.receipt.update).not.toHaveBeenCalled();
  });

  it('transfere o criador e notifica os dois usuários', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false, title: 'Jantar' });
    db.participant.findUnique.mockResolvedValue({ id: 'pp-2', name: 'Bia', userId: 'user-2' });
    db.receiptParticipant.findFirst.mockResolvedValue({ id: 'rp-2', isClosed: false });
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt({ creatorId: 'user-2' }) as never);

    const res = await app.inject({
      method: 'PUT',
      url: '/api/receipts/r-1/transfer-creator',
      payload: { new_creator_participant_id: 'pp-2' },
    });

    expect(res.statusCode).toBe(200);
    expect(db.receipt.update).toHaveBeenCalledWith({
      where: { id: 'r-1' },
      data: expect.objectContaining({ creatorId: 'user-2' }),
    });
    const sent = vi.mocked(createNotifications).mock.calls[0][0];
    expect(sent.map((n) => n.type)).toEqual(['creator_transferred', 'creator_transferred_from']);
  });

  it('não falha quando a notificação de transferência quebra', async () => {
    db.receipt.findUnique.mockResolvedValue({ creatorId: 'user-1', isClosed: false, title: 'Jantar' });
    db.participant.findUnique.mockResolvedValue({ id: 'pp-2', name: 'Bia', userId: 'user-2' });
    db.receiptParticipant.findFirst.mockResolvedValue({ id: 'rp-2', isClosed: false });
    vi.mocked(createNotifications).mockRejectedValueOnce(new Error('erro de rede'));
    vi.mocked(fetchReceipt).mockResolvedValue(fixtureReceipt({ creatorId: 'user-2' }) as never);

    const res = await app.inject({
      method: 'PUT',
      url: '/api/receipts/r-1/transfer-creator',
      payload: { new_creator_participant_id: 'pp-2' },
    });

    expect(res.statusCode).toBe(200);
  });
});
