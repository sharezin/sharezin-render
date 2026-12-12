import Fastify, { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { healthRoutes } from './health.js';
import { lifecycle } from '../lib/lifecycle.js';
import { prisma } from '../lib/prisma.js';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    $queryRaw: vi.fn(),
  },
}));

const db = prisma as unknown as {
  $queryRaw: ReturnType<typeof vi.fn>;
};

let app: FastifyInstance;

beforeEach(async () => {
  vi.clearAllMocks();
  lifecycle.shuttingDown = false;
  app = Fastify();
  await app.register(healthRoutes);
  await app.ready();
});

afterEach(async () => {
  lifecycle.shuttingDown = false;
  await app.close();
});

describe('GET /health', () => {
  it('responde ok sem consultar o banco', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
});

describe('GET /health/ready', () => {
  it('responde ready quando Postgres responde', async () => {
    db.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);

    const res = await app.inject({ method: 'GET', url: '/health/ready' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ready' });
    expect(db.$queryRaw).toHaveBeenCalled();
  });

  it('responde 503 sem detalhe interno quando banco falha', async () => {
    db.$queryRaw.mockRejectedValue(new Error('connection refused'));

    const res = await app.inject({ method: 'GET', url: '/health/ready' });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'not_ready' });
  });

  it('responde 503 durante shutdown sem consultar o banco', async () => {
    lifecycle.shuttingDown = true;

    const res = await app.inject({ method: 'GET', url: '/health/ready' });

    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'not_ready' });
    expect(db.$queryRaw).not.toHaveBeenCalled();
  });
});
