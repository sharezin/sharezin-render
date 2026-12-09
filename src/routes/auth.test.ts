import Fastify, { FastifyInstance } from 'fastify';
import bcrypt from 'bcryptjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authRoutes, PASSWORD_MAX } from './auth.js';
import { prisma } from '../lib/prisma.js';
import { authenticate, signToken } from '../lib/auth.js';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    sharezinUser: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
  },
}));

vi.mock('../lib/auth.js', () => ({
  signToken: vi.fn(() => 'fake-token'),
  authenticate: vi.fn(async (request: { authUser?: { id: string; email: string } }) => {
    request.authUser = { id: 'user-1', email: 'ana@x.com' };
  }),
}));

const db = prisma.sharezinUser as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
};

const PLAIN_PASSWORD = 'senha123';
let app: FastifyInstance;
let storedHash: string;

beforeEach(async () => {
  vi.clearAllMocks();
  storedHash = await bcrypt.hash(PLAIN_PASSWORD, 10);

  app = Fastify();
  await app.register(authRoutes, { prefix: '/auth' });
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

describe('POST /auth/register', () => {
  it('cria usuário, hasheia a senha e retorna 201 com token', async () => {
    db.findUnique.mockResolvedValue(null);
    db.create.mockResolvedValue({ id: 'user-1', name: 'Ana', email: 'ana@x.com', tokenVersion: 0 });

    const res = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { name: 'Ana', email: 'ana@x.com', password: PLAIN_PASSWORD },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({
      token: 'fake-token',
      user: { id: 'user-1', name: 'Ana', email: 'ana@x.com' },
    });

    const createArgs = db.create.mock.calls[0][0];
    expect(createArgs.data.passwordHash).not.toBe(PLAIN_PASSWORD);
    expect(await bcrypt.compare(PLAIN_PASSWORD, createArgs.data.passwordHash)).toBe(true);
    expect(createArgs.data.email).toBe('ana@x.com');
    expect(signToken).toHaveBeenCalledWith('user-1', 'ana@x.com', 0);
  });

  it('normaliza o email para minúsculas antes de buscar e criar', async () => {
    db.findUnique.mockResolvedValue(null);
    db.create.mockResolvedValue({ id: 'user-1', name: 'Ana', email: 'ana@x.com' });

    await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { name: 'Ana', email: 'ANA@X.COM', password: PLAIN_PASSWORD },
    });

    expect(db.findUnique).toHaveBeenCalledWith({
      where: { email: 'ana@x.com' },
      select: { id: true },
    });
    expect(db.create.mock.calls[0][0].data.email).toBe('ana@x.com');
  });

  it('retorna 400 quando o email já está cadastrado', async () => {
    db.findUnique.mockResolvedValue({ id: 'user-1' });

    const res = await app.inject({
      method: 'POST',
      url: '/auth/register',
      payload: { name: 'Ana', email: 'ana@x.com', password: PLAIN_PASSWORD },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe('Email já cadastrado');
    expect(db.create).not.toHaveBeenCalled();
  });

  it.each([
    ['nome ausente', { email: 'ana@x.com', password: PLAIN_PASSWORD }],
    ['nome vazio', { name: '', email: 'ana@x.com', password: PLAIN_PASSWORD }],
    ['nome longo demais', { name: 'a'.repeat(101), email: 'ana@x.com', password: PLAIN_PASSWORD }],
    ['email inválido', { name: 'Ana', email: 'nao-e-email', password: PLAIN_PASSWORD }],
    ['senha curta', { name: 'Ana', email: 'ana@x.com', password: '12345' }],
    ['senha longa demais', { name: 'Ana', email: 'ana@x.com', password: 'a'.repeat(PASSWORD_MAX + 1) }],
  ])('retorna 400 na validação: %s', async (_label, payload) => {
    const res = await app.inject({ method: 'POST', url: '/auth/register', payload });

    expect(res.statusCode).toBe(400);
    expect(db.create).not.toHaveBeenCalled();
  });
});

describe('POST /auth/login', () => {
  it('retorna 200 com token e dados do usuário quando as credenciais são válidas', async () => {
    db.findUnique.mockResolvedValue({
      id: 'user-1',
      name: 'Ana',
      email: 'ana@x.com',
      passwordHash: storedHash,
    });

    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'ana@x.com', password: PLAIN_PASSWORD },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      token: 'fake-token',
      user: { id: 'user-1', name: 'Ana', email: 'ana@x.com' },
    });
  });

  it('não expõe passwordHash na resposta', async () => {
    db.findUnique.mockResolvedValue({
      id: 'user-1',
      name: 'Ana',
      email: 'ana@x.com',
      passwordHash: storedHash,
    });

    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'ana@x.com', password: PLAIN_PASSWORD },
    });

    expect(res.body).not.toContain('passwordHash');
    expect(res.body).not.toContain(storedHash);
  });

  it('normaliza o email para minúsculas', async () => {
    db.findUnique.mockResolvedValue(null);

    await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'ANA@X.COM', password: PLAIN_PASSWORD },
    });

    expect(db.findUnique).toHaveBeenCalledWith({ where: { email: 'ana@x.com' } });
  });

  it('retorna 401 para senha incorreta', async () => {
    db.findUnique.mockResolvedValue({
      id: 'user-1',
      name: 'Ana',
      email: 'ana@x.com',
      passwordHash: storedHash,
    });

    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'ana@x.com', password: 'errada' },
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().message).toBe('Credenciais inválidas');
    expect(res.json().token).toBeUndefined();
  });

  it('retorna 401 para email inexistente, com a mesma mensagem', async () => {
    db.findUnique.mockResolvedValue(null);

    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'ninguem@x.com', password: PLAIN_PASSWORD },
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().message).toBe('Credenciais inválidas');
  });

  it('retorna 400 quando a senha está ausente', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email: 'ana@x.com' },
    });

    expect(res.statusCode).toBe(400);
    expect(db.findUnique).not.toHaveBeenCalled();
  });
});

describe('GET /auth/me', () => {
  it('retorna o usuário autenticado', async () => {
    const res = await app.inject({ method: 'GET', url: '/auth/me' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ user: { id: 'user-1', email: 'ana@x.com' } });
    expect(authenticate).toHaveBeenCalled();
  });

  it('propaga o erro quando a autenticação falha', async () => {
    vi.mocked(authenticate).mockRejectedValueOnce(
      Object.assign(new Error('Unauthorized'), { statusCode: 401 }),
    );

    const res = await app.inject({ method: 'GET', url: '/auth/me' });

    expect(res.statusCode).toBe(401);
  });
});

describe('POST /auth/logout', () => {
  it('incrementa tokenVersion para invalidar a sessão e retorna 200', async () => {
    db.update.mockResolvedValue({});

    const res = await app.inject({ method: 'POST', url: '/auth/logout' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true, message: 'Logout realizado com sucesso' });
    expect(authenticate).toHaveBeenCalled();
    expect(db.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { tokenVersion: { increment: 1 } },
    });
  });

  it('propaga o erro quando a autenticação falha', async () => {
    vi.mocked(authenticate).mockRejectedValueOnce(
      Object.assign(new Error('Unauthorized'), { statusCode: 401 }),
    );

    const res = await app.inject({ method: 'POST', url: '/auth/logout' });

    expect(res.statusCode).toBe(401);
    expect(db.update).not.toHaveBeenCalled();
  });
});

describe('POST /auth/change-password', () => {
  it('altera a senha quando a atual está correta', async () => {
    db.findUnique.mockResolvedValue({ id: 'user-1', passwordHash: storedHash });
    db.update.mockResolvedValue({});

    const res = await app.inject({
      method: 'POST',
      url: '/auth/change-password',
      payload: { current_password: PLAIN_PASSWORD, new_password: 'nova-senha' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true, message: 'Senha alterada com sucesso' });

    const updateArgs = db.update.mock.calls[0][0];
    expect(updateArgs.where).toEqual({ id: 'user-1' });
    expect(await bcrypt.compare('nova-senha', updateArgs.data.passwordHash)).toBe(true);
    expect(updateArgs.data.updatedAt).toBeInstanceOf(Date);
  });

  it('retorna 401 quando a senha atual está incorreta', async () => {
    db.findUnique.mockResolvedValue({ id: 'user-1', passwordHash: storedHash });

    const res = await app.inject({
      method: 'POST',
      url: '/auth/change-password',
      payload: { current_password: 'errada', new_password: 'nova-senha' },
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().message).toBe('Senha atual incorreta');
    expect(db.update).not.toHaveBeenCalled();
  });

  it('retorna 400 quando a nova senha é igual à atual', async () => {
    db.findUnique.mockResolvedValue({ id: 'user-1', passwordHash: storedHash });

    const res = await app.inject({
      method: 'POST',
      url: '/auth/change-password',
      payload: { current_password: PLAIN_PASSWORD, new_password: PLAIN_PASSWORD },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().message).toBe('A nova senha deve ser diferente da senha atual');
    expect(db.update).not.toHaveBeenCalled();
  });

  it('retorna 404 quando o usuário não existe', async () => {
    db.findUnique.mockResolvedValue(null);

    const res = await app.inject({
      method: 'POST',
      url: '/auth/change-password',
      payload: { current_password: PLAIN_PASSWORD, new_password: 'nova-senha' },
    });

    expect(res.statusCode).toBe(404);
    expect(db.update).not.toHaveBeenCalled();
  });

  it.each([
    ['current_password ausente', { new_password: 'nova-senha' }],
    ['current_password vazia', { current_password: '', new_password: 'nova-senha' }],
    ['new_password curta', { current_password: PLAIN_PASSWORD, new_password: '12345' }],
    ['new_password longa demais', { current_password: PLAIN_PASSWORD, new_password: 'a'.repeat(PASSWORD_MAX + 1) }],
  ])('retorna 400 na validação: %s', async (_label, payload) => {
    const res = await app.inject({
      method: 'POST',
      url: '/auth/change-password',
      payload,
    });

    expect(res.statusCode).toBe(400);
    expect(db.findUnique).not.toHaveBeenCalled();
  });
});
