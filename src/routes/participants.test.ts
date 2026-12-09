import Fastify, { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { participantsRoutes } from './participants.js';
import { prisma } from '../lib/prisma.js';
import { canViewParticipantUser } from '../services/receiptPermissionService.js';

const authState = { authenticated: true };

vi.mock('../lib/prisma.js', () => ({
  prisma: {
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
  canViewParticipantUser: vi.fn(),
}));

const db = prisma as unknown as {
  participant: { findUnique: ReturnType<typeof vi.fn> };
};
const canView = vi.mocked(canViewParticipantUser);

const NOT_FOUND_BODY = { error: 'Not Found', message: 'Participante não encontrado' };

let app: FastifyInstance;

beforeEach(async () => {
  vi.clearAllMocks();
  authState.authenticated = true;
  canView.mockResolvedValue(true);
  app = Fastify();
  await app.register(participantsRoutes, { prefix: '/api/participants' });
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

describe('GET /api/participants/:id/user-id', () => {
  it('retorna 401 sem autenticação', async () => {
    authState.authenticated = false;

    const res = await app.inject({ method: 'GET', url: '/api/participants/pp-1/user-id' });

    expect(res.statusCode).toBe(401);
    expect(canView).not.toHaveBeenCalled();
    expect(db.participant.findUnique).not.toHaveBeenCalled();
  });

  it('retorna 404 quando o viewer não compartilha recibo com o participante', async () => {
    canView.mockResolvedValue(false);
    db.participant.findUnique.mockResolvedValue({ userId: 'user-2' });

    const res = await app.inject({ method: 'GET', url: '/api/participants/pp-1/user-id' });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual(NOT_FOUND_BODY);
    expect(canView).toHaveBeenCalledWith('pp-1', 'user-1');
    // Não consulta o participante quando não há acesso
    expect(db.participant.findUnique).not.toHaveBeenCalled();
  });

  it('retorna 404 quando o participante não existe', async () => {
    db.participant.findUnique.mockResolvedValue(null);

    const res = await app.inject({ method: 'GET', url: '/api/participants/pp-1/user-id' });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual(NOT_FOUND_BODY);
  });

  it('retorna 404 quando o participante não tem usuário vinculado', async () => {
    db.participant.findUnique.mockResolvedValue({ userId: null });

    const res = await app.inject({ method: 'GET', url: '/api/participants/pp-1/user-id' });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual(NOT_FOUND_BODY);
  });

  it('retorna o user_id em snake_case quando compartilha recibo', async () => {
    db.participant.findUnique.mockResolvedValue({ userId: 'user-2' });

    const res = await app.inject({ method: 'GET', url: '/api/participants/pp-1/user-id' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ user_id: 'user-2' });
  });
});
