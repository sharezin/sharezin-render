import type { FastifyPluginAsync } from 'fastify';
import { prisma } from '../lib/prisma.js';
import { authenticate } from '../lib/auth.js';
import { NOTIFICATION_TYPES, type NotificationType } from '../services/notificationService.js';
import { canNotifyUserInReceipt } from '../services/receiptPermissionService.js';

function serializeNotification(n: {
  id: string;
  userId: string;
  type: string;
  title: string;
  message: string;
  receiptId: string | null;
  relatedUserId: string | null;
  isRead: boolean | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}) {
  return {
    id: n.id,
    user_id: n.userId,
    type: n.type,
    title: n.title,
    message: n.message,
    receipt_id: n.receiptId,
    related_user_id: n.relatedUserId,
    is_read: n.isRead ?? false,
    created_at: n.createdAt,
    updated_at: n.updatedAt,
  };
}

export const notificationsRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Querystring: { unreadOnly?: string; unread_only?: string; page?: string } }>(
    '/',
    { preHandler: authenticate },
    async (request) => {
      const userId = request.authUser!.id;
      const unreadOnly =
        request.query.unread_only === 'true';
      const page = Math.max(1, parseInt(request.query.page ?? '1', 10) || 1);
      const limit = 25;
      const skip = (page - 1) * limit;

      const where = unreadOnly ? { userId, isRead: false } : { userId };

      const [notifications, total] = await Promise.all([
        prisma.notification.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take: limit,
        }),
        prisma.notification.count({ where }),
      ]);

      const totalPages = Math.ceil(total / limit);

      return {
        notifications: notifications.map(serializeNotification),
        pagination: {
          page,
          limit,
          total,
          total_pages: totalPages,
          has_more: page < totalPages,
        },
      };
    },
  );

  app.post<{
    Body: {
      user_id?: string;
      type?: string;
      title?: string;
      message?: string;
      receipt_id?: string;
    };
  }>('/', { preHandler: authenticate }, async (request, reply) => {
    const senderId = request.authUser!.id;
    const body = request.body ?? {};
    const { user_id: userId, type, title, message, receipt_id: receiptId } = body;

    if (!userId || !type || !title || !message || !receiptId) {
      return reply.status(400).send({
        error: 'Bad Request',
        message: 'Campos obrigatórios: user_id, type, title, message, receipt_id',
      });
    }

    if (!NOTIFICATION_TYPES.includes(type as NotificationType)) {
      return reply.status(400).send({ error: 'Bad Request', message: 'Tipo de notificação inválido' });
    }

    // Só notifica dentro de um recibo compartilhado entre remetente e destinatário.
    // Resposta única para "sem acesso ao recibo" e "destinatário fora do recibo" (evita enumeração).
    const allowed = await canNotifyUserInReceipt(receiptId, senderId, userId);
    if (!allowed) {
      return reply.status(403).send({ error: 'Forbidden', message: 'Não autorizado a enviar esta notificação' });
    }

    await prisma.notification.create({
      data: {
        userId,
        type,
        title,
        message,
        receiptId,
        // Sempre o próprio remetente: impede se passar por outro usuário
        relatedUserId: senderId,
        isRead: false,
      },
    });

    return reply.status(201).send({ success: true });
  });

  app.put<{
    Body: {
      mark_all_as_read?: boolean;
      notification_ids?: string[];
    };
  }>('/', { preHandler: authenticate }, async (request, reply) => {
    const userId = request.authUser!.id;
    const body = request.body ?? {};
    const markAll = body.mark_all_as_read;
    const ids = body.notification_ids;

    if (markAll) {
      await prisma.notification.updateMany({
        where: { userId, isRead: false },
        data: { isRead: true, updatedAt: new Date() },
      });
      return { success: true };
    }

    if (Array.isArray(ids)) {
      await prisma.notification.updateMany({
        where: { userId, id: { in: ids } },
        data: { isRead: true, updatedAt: new Date() },
      });
      return { success: true };
    }

    return reply.status(400).send({ error: 'Bad Request', message: 'Parâmetros inválidos' });
  });

  app.put<{ Params: { id: string } }>(
    '/:id',
    { preHandler: authenticate },
    async (request, reply) => {
      const userId = request.authUser!.id;
      const { id } = request.params;

      const result = await prisma.notification.updateMany({
        where: { id, userId },
        data: { isRead: true, updatedAt: new Date() },
      });

      if (result.count === 0) {
        return reply.status(404).send({
          error: 'Not Found',
          message: 'Notificação não encontrada',
        });
      }

      return { success: true };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/:id',
    { preHandler: authenticate },
    async (request, reply) => {
      const userId = request.authUser!.id;
      const { id } = request.params;

      const result = await prisma.notification.deleteMany({
        where: { id, userId },
      });

      if (result.count === 0) {
        return reply.status(404).send({
          error: 'Not Found',
          message: 'Notificação não encontrada',
        });
      }

      return { success: true };
    },
  );
};
