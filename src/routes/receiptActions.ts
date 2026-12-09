import type { FastifyPluginAsync } from 'fastify';
import { prisma } from '../lib/prisma.js';
import { authenticate } from '../lib/auth.js';
import { serializeReceipt } from '../serializers/receipt.js';
import { checkReceiptAccess } from '../services/receiptPermissionService.js';
import {
  fetchReceipt,
  getReceiptParticipantsWithUserId,
  removeParticipantFromReceipt,
} from '../services/receiptService.js';
import { createNotification, createNotifications } from '../services/notificationService.js';

const forbidden = (message: string) => ({ error: 'Forbidden', message });
const badRequest = (message: string) => ({ error: 'Bad Request', message });
const notFound = (message: string) => ({ error: 'Not Found', message });

const DUPLICATE_REQUEST_MSG =
  'Você já solicitou entrada neste recibo. Aguarde a aprovação do criador.';
const INVALID_TRANSFER_PARTICIPANT_MSG =
  'O novo criador deve ser um participante válido do recibo';

function isUniqueConstraintError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002';
}

export const receiptActionsRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('onRequest', authenticate);

  // Retorna prévia mínima do recibo sem expor itens, participantes ou solicitações pendentes
  app.get<{ Params: { inviteCode: string } }>('/invite/:inviteCode', async (request, reply) => {
    const receipt = await prisma.receipt.findFirst({
      where: { inviteCode: request.params.inviteCode.toUpperCase() },
      select: {
        id: true,
        title: true,
        date: true,
        isClosed: true,
        creator: { select: { name: true } },
        _count: { select: { receiptParticipants: true } },
      },
    });
    if (!receipt) {
      return reply.status(404).send(notFound('Código de convite inválido'));
    }
    return {
      receipt: {
        id: receipt.id,
        title: receipt.title,
        date: receipt.date,
        is_closed: receipt.isClosed ?? false,
        creator_name: receipt.creator.name,
        participants_count: receipt._count.receiptParticipants,
      },
    };
  });

  app.post<{ Params: { id: string }; Body?: { name?: string } }>(
    '/:id/request-join',
    async (request, reply) => {
      const user = request.authUser!;
      const receiptId = request.params.id;
      const customName = request.body?.name;

      if (
        customName !== undefined &&
        (typeof customName !== 'string' || customName.trim().length === 0 || customName.length > 100)
      ) {
        return reply.status(400).send(badRequest('Nome inválido'));
      }

      const receipt = await prisma.receipt.findUnique({
        where: { id: receiptId },
        select: { creatorId: true, isClosed: true, title: true },
      });
      if (!receipt) {
        return reply.status(404).send(notFound('Recibo não encontrado'));
      }
      if (receipt.isClosed) {
        return reply.status(400).send(badRequest('Não é possível solicitar entrada em um recibo fechado'));
      }
      if (receipt.creatorId === user.id) {
        return reply
          .status(400)
          .send(badRequest('Você é o responsável por este recibo. Não é necessário solicitar entrada.'));
      }

      const permission = await checkReceiptAccess(receiptId, user.id);
      if (permission.isParticipant) {
        return reply.status(400).send(badRequest('Você já é participante deste recibo'));
      }

      const existing = await prisma.pendingParticipant.findFirst({
        where: { receiptId, userId: user.id },
        select: { id: true },
      });
      if (existing) {
        return reply.status(400).send(badRequest(DUPLICATE_REQUEST_MSG));
      }

      let pending;
      try {
        pending = await prisma.pendingParticipant.create({
          data: {
            receiptId,
            userId: user.id,
            name: customName ?? user.name,
            requestedAt: new Date(),
          },
        });
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          return reply.status(400).send(badRequest(DUPLICATE_REQUEST_MSG));
        }
        throw err;
      }

      try {
        await createNotification({
          userId: receipt.creatorId,
          type: 'participant_request',
          title: 'Nova solicitação de participação',
          message: `${user.name} solicitou participar do recibo ${receipt.title}`,
          receiptId,
          relatedUserId: user.id,
        });
      } catch (err) {
        request.log.warn({ err }, 'Falha ao notificar criador sobre solicitação');
      }

      return reply.status(201).send({
        message: 'Solicitação de entrada enviada com sucesso',
        pending_participant: {
          id: pending.id,
          receipt_id: pending.receiptId,
          user_id: pending.userId,
          name: pending.name,
          requested_at: pending.requestedAt,
        },
      });
    },
  );

  app.post<{ Params: { id: string } }>('/:id/close', async (request, reply) => {
    const user = request.authUser!;
    const receiptId = request.params.id;

    const receipt = await prisma.receipt.findUnique({
      where: { id: receiptId },
      select: { creatorId: true, isClosed: true, title: true },
    });
    if (!receipt) {
      return reply.status(404).send(notFound('Recibo não encontrado'));
    }
    if (receipt.creatorId !== user.id) {
      return reply.status(403).send(forbidden('Apenas o criador pode fechar o recibo'));
    }

    // Idempotente: recibo já fechado não renotifica
    if (receipt.isClosed) {
      const full = await fetchReceipt(receiptId);
      return { receipt: serializeReceipt(full!) };
    }

    await prisma.receipt.update({
      where: { id: receiptId },
      data: { isClosed: true, updatedAt: new Date() },
    });

    try {
      const recipients = (await getReceiptParticipantsWithUserId(receiptId)).filter((id) => id !== user.id);
      if (recipients.length > 0) {
        await createNotifications(
          recipients.map((userId) => ({
            userId,
            type: 'receipt_closed',
            title: 'Recibo fechado',
            message: `O recibo ${receipt.title} foi fechado`,
            receiptId,
            relatedUserId: user.id,
          })),
        );
      }
    } catch (err) {
      request.log.warn({ err }, 'Falha ao notificar fechamento do recibo');
    }

    const full = await fetchReceipt(receiptId);
    return { receipt: serializeReceipt(full!) };
  });

  // Fecha participação neste recibo:
  // - participante: só a própria
  // - criador: a de outro (própria → transferir criador antes)
  app.post<{ Params: { id: string; participantId: string } }>(
    '/:id/participants/:participantId/close',
    async (request, reply) => {
      const user = request.authUser!;
      const { id: receiptId, participantId } = request.params;

      const receipt = await prisma.receipt.findUnique({
        where: { id: receiptId },
        select: { creatorId: true, isClosed: true },
      });
      if (!receipt) {
        return reply.status(404).send(notFound('Recibo não encontrado'));
      }
      if (receipt.isClosed) {
        return reply.status(400).send(badRequest('Não é possível fechar participações em um recibo fechado'));
      }

      const link = await prisma.receiptParticipant.findFirst({
        where: { receiptId, participantId },
        select: { id: true, isClosed: true, participant: { select: { userId: true } } },
      });
      if (!link) {
        return reply.status(404).send(notFound('Participante não encontrado neste recibo'));
      }

      const isSelf = link.participant.userId === user.id;
      const isCreator = receipt.creatorId === user.id;

      if (isSelf && isCreator) {
        return reply.status(403).send(
          forbidden('Transfira a responsabilidade do recibo antes de fechar sua participação'),
        );
      }
      if (!isSelf && !isCreator) {
        return reply.status(403).send(forbidden('Apenas o criador pode fechar a participação de outros'));
      }
      if (link.isClosed) {
        const full = await fetchReceipt(receiptId);
        return { receipt: serializeReceipt(full!) };
      }

      await prisma.receiptParticipant.update({
        where: { id: link.id },
        data: { isClosed: true },
      });

      const full = await fetchReceipt(receiptId);
      return { receipt: serializeReceipt(full!) };
    },
  );

  // Criador remove participante (e seus produtos) do recibo
  app.delete<{ Params: { id: string; participantId: string } }>(
    '/:id/participants/:participantId',
    async (request, reply) => {
      const user = request.authUser!;
      const { id: receiptId, participantId } = request.params;

      const receipt = await prisma.receipt.findUnique({
        where: { id: receiptId },
        select: { creatorId: true },
      });
      if (!receipt) {
        return reply.status(404).send(notFound('Recibo não encontrado'));
      }
      if (receipt.creatorId !== user.id) {
        return reply.status(403).send(forbidden('Apenas o criador pode remover participantes'));
      }

      const link = await prisma.receiptParticipant.findFirst({
        where: { receiptId, participantId },
        select: { participant: { select: { userId: true } } },
      });
      if (!link) {
        return reply.status(404).send(notFound('Participante não encontrado neste recibo'));
      }
      if (link.participant.userId === user.id) {
        return reply
          .status(403)
          .send(forbidden('Não é possível remover a própria participação como criador'));
      }

      await removeParticipantFromReceipt(receiptId, participantId);

      const full = await fetchReceipt(receiptId);
      return { receipt: serializeReceipt(full!) };
    },
  );

  // Só quem tem acesso ao recibo pode ver os user_ids dos participantes
  app.get<{ Params: { id: string } }>(
    '/:id/participants/user-ids',
    async (request, reply) => {
      const receiptId = request.params.id;
      const receipt = await prisma.receipt.findUnique({
        where: { id: receiptId },
        select: { id: true },
      });
      if (!receipt) {
        return reply.status(404).send(notFound('Recibo não encontrado'));
      }

      const permission = await checkReceiptAccess(receiptId, request.authUser!.id);
      if (!permission.hasAccess) {
        return reply.status(403).send(forbidden('Sem permissão para acessar este recibo'));
      }

      const userIds = await getReceiptParticipantsWithUserId(receiptId);
      return { user_ids: userIds };
    },
  );

  app.put<{ Params: { id: string }; Body: { new_creator_participant_id: string } }>(
    '/:id/transfer-creator',
    {
      schema: {
        body: {
          type: 'object',
          required: ['new_creator_participant_id'],
          properties: {
            new_creator_participant_id: { type: 'string', minLength: 1 },
          },
        },
      },
    },
    async (request, reply) => {
      const user = request.authUser!;
      const receiptId = request.params.id;
      const newParticipantId = request.body.new_creator_participant_id;

      const receipt = await prisma.receipt.findUnique({
        where: { id: receiptId },
        select: { creatorId: true, isClosed: true, title: true },
      });
      if (!receipt) {
        return reply.status(404).send(notFound('Recibo não encontrado'));
      }
      if (receipt.creatorId !== user.id) {
        return reply
          .status(403)
          .send(forbidden('Apenas o criador atual pode transferir a responsabilidade'));
      }
      if (receipt.isClosed) {
        return reply
          .status(400)
          .send(badRequest('Não é possível transferir criador de um recibo fechado'));
      }

      const newCreator = await prisma.participant.findUnique({
        where: { id: newParticipantId },
        select: { id: true, name: true, userId: true },
      });
      if (!newCreator || !newCreator.userId) {
        return reply.status(400).send(badRequest(INVALID_TRANSFER_PARTICIPANT_MSG));
      }
      if (newCreator.userId === user.id) {
        return reply.status(400).send(badRequest('Não é possível transferir para si mesmo'));
      }

      const link = await prisma.receiptParticipant.findFirst({
        where: { receiptId, participantId: newParticipantId },
        select: { id: true, isClosed: true },
      });
      if (!link) {
        return reply.status(400).send(badRequest(INVALID_TRANSFER_PARTICIPANT_MSG));
      }
      if (link.isClosed) {
        return reply
          .status(400)
          .send(badRequest('Não é possível transferir para um participante que fechou sua participação'));
      }

      await prisma.receipt.update({
        where: { id: receiptId },
        data: { creatorId: newCreator.userId, updatedAt: new Date() },
      });

      try {
        await createNotifications([
          {
            userId: newCreator.userId,
            type: 'creator_transferred',
            title: 'Você agora é o responsável',
            message: `Você agora é o responsável pelo recibo ${receipt.title}`,
            receiptId,
            relatedUserId: user.id,
          },
          {
            userId: user.id,
            type: 'creator_transferred_from',
            title: 'Responsabilidade transferida',
            message: `Você transferiu a responsabilidade do recibo ${receipt.title} para ${newCreator.name}`,
            receiptId,
            relatedUserId: newCreator.userId,
          },
        ]);
      } catch (err) {
        request.log.warn({ err }, 'Falha ao notificar transferência de criador');
      }

      const full = await fetchReceipt(receiptId);
      return { receipt: serializeReceipt(full!) };
    },
  );
};
