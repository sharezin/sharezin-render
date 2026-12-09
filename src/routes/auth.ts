import type { FastifyPluginAsync } from 'fastify';
import bcrypt from 'bcryptjs';
import { prisma } from '../lib/prisma.js';
import { authenticate, signToken } from '../lib/auth.js';

// bcrypt ignora bytes após 72, limite explícito evita senha "truncada" silenciosamente
export const PASSWORD_MAX = 72;

const registerBody = {
  type: 'object',
  required: ['name', 'email', 'password'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 100 },
    email: { type: 'string', format: 'email', maxLength: 255 },
    password: { type: 'string', minLength: 6, maxLength: PASSWORD_MAX },
  },
} as const;

const loginBody = {
  type: 'object',
  required: ['email', 'password'],
  properties: {
    email: { type: 'string', maxLength: 255 },
    password: { type: 'string', minLength: 1, maxLength: PASSWORD_MAX },
  },
} as const;

const changePasswordBody = {
  type: 'object',
  required: ['current_password', 'new_password'],
  properties: {
    current_password: { type: 'string', minLength: 1, maxLength: PASSWORD_MAX },
    new_password: { type: 'string', minLength: 6, maxLength: PASSWORD_MAX },
  },
} as const;

export const authRoutes: FastifyPluginAsync = async (app) => {
  app.post<{ Body: { name: string; email: string; password: string } }>(
    '/register',
    { schema: { body: registerBody } },
    async (request, reply) => {
      const { name, password } = request.body;
      const email = request.body.email.toLowerCase();

      const exists = await prisma.sharezinUser.findUnique({ where: { email }, select: { id: true } });
      if (exists) {
        return reply.status(400).send({ error: 'Bad Request', message: 'Email já cadastrado' });
      }

      const passwordHash = await bcrypt.hash(password, 10);
      const user = await prisma.sharezinUser.create({
        data: { name, email, passwordHash },
        select: { id: true, name: true, email: true, tokenVersion: true },
      });

      const token = signToken(user.id, user.email, user.tokenVersion);
      return reply.status(201).send({
        token,
        user: { id: user.id, name: user.name, email: user.email },
      });
    },
  );

  app.post<{ Body: { email: string; password: string } }>(
    '/login',
    { schema: { body: loginBody } },
    async (request, reply) => {
      const email = request.body.email.toLowerCase();
      const user = await prisma.sharezinUser.findUnique({ where: { email } });

      const valid = user ? await bcrypt.compare(request.body.password, user.passwordHash) : false;
      if (!user || !valid) {
        return reply.status(401).send({ error: 'Unauthorized', message: 'Credenciais inválidas' });
      }

      const token = signToken(user.id, user.email, user.tokenVersion);
      return {
        token,
        user: { id: user.id, name: user.name, email: user.email },
      };
    },
  );

  app.get('/me', { preHandler: authenticate }, async (request) => {
    return { user: request.authUser };
  });

  app.post('/logout', { preHandler: authenticate }, async (request) => {
    await prisma.sharezinUser.update({
      where: { id: request.authUser!.id },
      data: { tokenVersion: { increment: 1 } },
    });

    return { success: true, message: 'Logout realizado com sucesso' };
  });

  app.post<{ Body: { current_password: string; new_password: string } }>(
    '/change-password',
    { preHandler: authenticate, schema: { body: changePasswordBody } },
    async (request, reply) => {
      const { current_password: currentPassword, new_password: newPassword } = request.body;
      const userId = request.authUser!.id;

      const user = await prisma.sharezinUser.findUnique({ where: { id: userId } });
      if (!user) {
        return reply.status(404).send({ error: 'Not Found', message: 'Usuário não encontrado' });
      }

      const valid = await bcrypt.compare(currentPassword, user.passwordHash);
      if (!valid) {
        return reply.status(401).send({ error: 'Unauthorized', message: 'Senha atual incorreta' });
      }

      if (await bcrypt.compare(newPassword, user.passwordHash)) {
        return reply.status(400).send({
          error: 'Bad Request',
          message: 'A nova senha deve ser diferente da senha atual',
        });
      }

      const passwordHash = await bcrypt.hash(newPassword, 10);
      await prisma.sharezinUser.update({
        where: { id: userId },
        data: { passwordHash, updatedAt: new Date() },
      });

      return { success: true, message: 'Senha alterada com sucesso' };
    },
  );
};
