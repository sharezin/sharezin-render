import jwt from 'jsonwebtoken';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { prisma } from './prisma.js';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthUser;
  }
}

export function signToken(userId: string, email: string, tokenVersion = 0): string {
  return jwt.sign({ userId, email, tokenVersion }, config.jwtSecret, {
    expiresIn: '7d',
    algorithm: 'HS256',
  });
}

// Só aceita JWT assinado. Sem fallback base64.
export async function getAuthUser(request: FastifyRequest): Promise<AuthUser | null> {
  const header = request.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return null;
  }

  let payload: string | jwt.JwtPayload;
  try {
    payload = jwt.verify(header.slice(7), config.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    return null;
  }

  if (typeof payload !== 'object' || typeof payload.userId !== 'string') {
    return null;
  }

  const user = await prisma.sharezinUser.findUnique({
    where: { id: payload.userId },
    select: { id: true, name: true, email: true, tokenVersion: true },
  });

  // ponytail: tokenVersion revoga todas as sessões do usuário sem tabela extra; trocar por tabela de sessões se precisar revogar por dispositivo
  if (!user || payload.tokenVersion !== user.tokenVersion) {
    return null;
  }

  return { id: user.id, name: user.name, email: user.email };
}

// preHandler: responde 401 se não autenticado; senão popula request.authUser
export async function authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const user = await getAuthUser(request);
  if (!user) {
    await reply.status(401).send({ error: 'Unauthorized', message: 'Não autenticado' });
    return;
  }
  request.authUser = user;
}
