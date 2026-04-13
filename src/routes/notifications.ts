import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../config/database';
import { authenticate } from '../middleware/auth';
import {
  CreateNotificationDto,
  MarkNotificationsReadDto,
  Notification,
  NotificationType,
} from '../types';

const PAGE_LIMIT = 25;

function formatNotification(n: {
  id: string;
  userId: string;
  type: string;
  title: string;
  message: string;
  receiptId: string | null;
  relatedUserId: string | null;
  isRead: boolean;
  createdAt: Date;
  updatedAt: Date;
}): Notification {
  return {
    id: n.id,
    userId: n.userId,
    type: n.type as NotificationType,
    title: n.title,
    message: n.message,
    receiptId: n.receiptId ?? undefined,
    relatedUserId: n.relatedUserId ?? undefined,
    isRead: n.isRead,
    createdAt: n.createdAt.toISOString(),
    updatedAt: n.updatedAt.toISOString(),
  };
}

export async function notificationRoutes(fastify: FastifyInstance) {
  fastify.get<{
    Querystring: { unreadOnly?: string; page?: string };
  }>(
    '/',
    { preHandler: [authenticate] },
    async (request: FastifyRequest, reply: FastifyReply) => {
      try {
        const userId = request.userPayload!.id;
        const q = request.query as { unreadOnly?: string; page?: string };
        const page = Math.max(1, parseInt(q.page || '1', 10) || 1);
        const unreadOnly = q.unreadOnly === 'true';
        const skip = (page - 1) * PAGE_LIMIT;

        const where = {
          userId,
          ...(unreadOnly ? { isRead: false } : {}),
        };

        const [rows, total] = await Promise.all([
          prisma.notification.findMany({
            where,
            orderBy: { createdAt: 'desc' },
            take: PAGE_LIMIT,
            skip,
          }),
          prisma.notification.count({ where }),
        ]);

        const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));

        return reply.send({
          notifications: rows.map(formatNotification),
          pagination: {
            page,
            limit: PAGE_LIMIT,
            total,
            totalPages,
            hasMore: page < totalPages,
          },
        });
      } catch (error) {
        console.error('Error listing notifications:', error);
        return reply.status(500).send({
          error: { message: 'Erro ao listar notificações', statusCode: 500 },
        });
      }
    }
  );

  fastify.post<{ Body: CreateNotificationDto }>(
    '/',
    { preHandler: [authenticate] },
    async (request: FastifyRequest<{ Body: CreateNotificationDto }>, reply: FastifyReply) => {
      try {
        const uid = request.userPayload!.id;
        const body = request.body;
        if (!body?.type || !body?.title || !body?.message) {
          return reply.status(400).send({
            error: { message: 'type, title e message são obrigatórios', statusCode: 400 },
          });
        }
        if (body.userId && body.userId !== uid) {
          return reply.status(403).send({
            error: {
              message: 'Só é permitido criar notificação para o próprio usuário',
              statusCode: 403,
            },
          });
        }

        await prisma.notification.create({
          data: {
            userId: uid,
            type: body.type,
            title: body.title,
            message: body.message,
            receiptId: body.receiptId ?? null,
            relatedUserId: body.relatedUserId ?? null,
            isRead: false,
          },
        });

        return reply.status(201).send({ success: true });
      } catch (error) {
        console.error('Error creating notification:', error);
        return reply.status(500).send({
          error: { message: 'Erro ao criar notificação', statusCode: 500 },
        });
      }
    }
  );

  fastify.put<{ Body: MarkNotificationsReadDto }>(
    '/',
    { preHandler: [authenticate] },
    async (request: FastifyRequest<{ Body: MarkNotificationsReadDto }>, reply: FastifyReply) => {
      try {
        const userId = request.userPayload!.id;
        const body = request.body || {};

        if (body.markAllAsRead) {
          await prisma.notification.updateMany({
            where: { userId, isRead: false },
            data: { isRead: true },
          });
          return reply.send({ success: true });
        }

        if (body.notificationIds?.length) {
          await prisma.notification.updateMany({
            where: {
              userId,
              id: { in: body.notificationIds },
            },
            data: { isRead: true },
          });
          return reply.send({ success: true });
        }

        return reply.status(400).send({
          error: {
            message: 'Informe markAllAsRead: true ou notificationIds',
            statusCode: 400,
          },
        });
      } catch (error) {
        console.error('Error updating notifications:', error);
        return reply.status(500).send({
          error: { message: 'Erro ao atualizar notificações', statusCode: 500 },
        });
      }
    }
  );

  fastify.put<{ Params: { id: string } }>(
    '/:id',
    { preHandler: [authenticate] },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      try {
        const userId = request.userPayload!.id;
        const { id } = request.params;

        const res = await prisma.notification.updateMany({
          where: { id, userId },
          data: { isRead: true },
        });

        if (res.count === 0) {
          return reply.status(404).send({
            error: { message: 'Notificação não encontrada', statusCode: 404 },
          });
        }

        return reply.send({ success: true });
      } catch (error) {
        console.error('Error marking notification read:', error);
        return reply.status(500).send({
          error: { message: 'Erro ao atualizar notificação', statusCode: 500 },
        });
      }
    }
  );

  fastify.delete<{ Params: { id: string } }>(
    '/:id',
    { preHandler: [authenticate] },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      try {
        const userId = request.userPayload!.id;
        const { id } = request.params;

        const res = await prisma.notification.deleteMany({
          where: { id, userId },
        });

        if (res.count === 0) {
          return reply.status(404).send({
            error: { message: 'Notificação não encontrada', statusCode: 404 },
          });
        }

        return reply.send({ success: true });
      } catch (error) {
        console.error('Error deleting notification:', error);
        return reply.status(500).send({
          error: { message: 'Erro ao remover notificação', statusCode: 500 },
        });
      }
    }
  );
}
