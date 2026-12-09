import type { FastifyPluginAsync } from 'fastify';
import { prisma } from '../lib/prisma.js';
import { authenticate } from '../lib/auth.js';
import { generateInviteCode } from '../lib/utils.js';
import { serializeReceipt } from '../serializers/receipt.js';
import { checkReceiptAccess } from '../services/receiptPermissionService.js';
import {
  fetchReceipt,
  getReceiptParticipantsWithUserId,
  receiptInclude,
  syncDeletionRequests,
  syncDeletionRequestsAsParticipant,
  syncItems,
  syncItemsAsParticipant,
  syncParticipants,
  syncPending,
  type DeletionInput,
  type ItemInput,
  type ParticipantInput,
  type PendingInput,
} from '../services/receiptService.js';
import {
  canAddParticipant,
  canCreateReceipt,
  countReceiptsThisMonth,
  getUserPlanLimits,
} from '../services/planService.js';
import { createNotifications } from '../services/notificationService.js';

interface ReceiptListQuery {
  include_closed?: string;
  only_closed?: string;
  limit?: string;
  offset?: string;
}

interface CreateReceiptBody {
  title: string;
  service_charge_percent: number;
  cover: number;
  group_id?: string;
}

interface UpdateReceiptBody {
  title?: string;
  service_charge_percent?: number;
  cover?: number;
  is_closed?: boolean;
  total?: number;
  participants?: ParticipantInput[];
  pending_participants?: PendingInput[];
  deletion_requests?: DeletionInput[];
  items?: ItemInput[];
}

const updateReceiptBodySchema = {
  type: 'object',
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 255 },
    service_charge_percent: { type: 'number', minimum: 0 },
    cover: { type: 'number', minimum: 0 },
    is_closed: { type: 'boolean' },
    total: { type: 'number', minimum: 0 },
    participants: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'name'],
        properties: {
          id: { type: 'string', minLength: 1 },
          name: { type: 'string', minLength: 1 },
          is_closed: { type: 'boolean' },
        },
      },
    },
    pending_participants: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'name', 'user_id'],
        properties: {
          id: { type: 'string', minLength: 1 },
          name: { type: 'string', minLength: 1 },
          user_id: { type: 'string', minLength: 1 },
          requested_at: { type: 'string' },
        },
      },
    },
    deletion_requests: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'item_id', 'participant_id'],
        properties: {
          id: { type: 'string', minLength: 1 },
          item_id: { type: 'string', minLength: 1 },
          participant_id: { type: 'string', minLength: 1 },
          requested_at: { type: 'string' },
        },
      },
    },
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'name', 'quantity', 'price', 'participant_id'],
        properties: {
          id: { type: 'string', minLength: 1 },
          name: { type: 'string', minLength: 1 },
          quantity: { type: 'number', minimum: 1 },
          price: { type: 'number', minimum: 0 },
          participant_id: { type: 'string', minLength: 1 },
          added_at: { type: 'string' },
        },
      },
    },
  },
} as const;

function calculateReceiptTotal(
  items: Array<{ quantity: number; price: number }>,
  serviceChargePercent: number | null,
  cover: number | null,
): number {
  const itemsTotal = items.reduce((sum, i) => sum + i.quantity * i.price, 0);
  const serviceCharge = itemsTotal * ((serviceChargePercent ?? 0) / 100);
  return Math.round((itemsTotal + serviceCharge + (cover ?? 0)) * 100) / 100;
}

export const receiptsRoutes: FastifyPluginAsync = async (app) => {
  app.addHook('preHandler', authenticate);

  // Lista recibos onde o usuário é criador ou participante
  app.get<{ Querystring: ReceiptListQuery }>('/', async (request) => {
    const userId = request.authUser!.id;
    const includeClosed = request.query.include_closed === 'true';
    const onlyClosed = request.query.only_closed === 'true';
    const limit = Math.min(Math.max(parseInt(request.query.limit ?? '100', 10) || 100, 1), 100);
    const offset = Math.max(parseInt(request.query.offset ?? '0', 10) || 0, 0);

    const links = await prisma.receiptParticipant.findMany({
      where: { participant: { userId } },
      select: { receiptId: true },
    });
    const participantReceiptIds = links.map((l) => l.receiptId);

    const where: {
      OR: Array<{ creatorId: string } | { id: { in: string[] } }>;
      isClosed?: boolean;
    } = {
      OR: [{ creatorId: userId }, { id: { in: participantReceiptIds } }],
    };

    let take = limit;
    if (onlyClosed) {
      where.isClosed = true;
      const { max_history_receipts } = await getUserPlanLimits(userId);
      if (max_history_receipts !== null) {
        take = Math.min(take, max_history_receipts);
      }
    } else if (!includeClosed) {
      where.isClosed = false;
    }

    const [receipts, total] = await Promise.all([
      prisma.receipt.findMany({
        where,
        include: receiptInclude,
        orderBy: { updatedAt: 'desc' },
        skip: offset,
        take,
      }),
      prisma.receipt.count({ where }),
    ]);

    return { receipts: receipts.map(serializeReceipt), total };
  });

  // Cria recibo; criador entra como participante automaticamente
  app.post<{ Body: CreateReceiptBody }>(
    '/',
    {
      schema: {
        body: {
          type: 'object',
          required: ['title'],
          properties: {
            title: { type: 'string', minLength: 1, maxLength: 255 },
            service_charge_percent: { type: 'number', minimum: 0, default: 0 },
            cover: { type: 'number', minimum: 0, default: 0 },
            group_id: { type: 'string' },
          },
        },
      },
    },
    async (request, reply) => {
      const user = request.authUser!;
      const { title, service_charge_percent, cover, group_id } = request.body;

      const receiptsThisMonth = await countReceiptsThisMonth(user.id);
      const canCreate = await canCreateReceipt(user.id, receiptsThisMonth);
      if (!canCreate.allowed) {
        return reply.status(403).send({ error: 'Plan Limit', message: canCreate.reason });
      }

      // Valida dono do grupo e limite de participantes ANTES de escrever
      let groupMemberIds: string[] = [];
      if (group_id) {
        const group = await prisma.group.findFirst({
          where: { id: group_id, userId: user.id },
          select: { id: true },
        });
        if (!group) {
          return reply.status(404).send({ error: 'Not Found', message: 'Grupo não encontrado' });
        }

        const members = await prisma.participant.findMany({
          where: { groupId: group_id, NOT: { userId: user.id } },
          select: { id: true },
        });
        groupMemberIds = members.map((m) => m.id);

        if (groupMemberIds.length > 0) {
          const canAdd = await canAddParticipant(user.id, 1, groupMemberIds.length);
          if (!canAdd.allowed) {
            return reply.status(403).send({ error: 'Plan Limit', message: canAdd.reason });
          }
        }
      }

      const receiptId = await prisma.$transaction(async (tx) => {
        const receipt = await tx.receipt.create({
          data: {
            title,
            creatorId: user.id,
            inviteCode: generateInviteCode(),
            serviceChargePercent: service_charge_percent,
            cover,
            date: new Date(),
          },
        });

        let creator = await tx.participant.findFirst({ where: { userId: user.id } });
        if (!creator) {
          creator = await tx.participant.create({
            data: { name: user.name, userId: user.id },
          });
        }

        await tx.receiptParticipant.create({
          data: { receiptId: receipt.id, participantId: creator.id },
        });

        if (groupMemberIds.length > 0) {
          await tx.receiptParticipant.createMany({
            data: groupMemberIds.map((id) => ({ receiptId: receipt.id, participantId: id })),
          });
        }

        return receipt.id;
      });

      const full = await fetchReceipt(receiptId);
      return reply.status(201).send({ receipt: serializeReceipt(full!) });
    },
  );

  app.get<{ Params: { id: string } }>('/:id', async (request, reply) => {
    const receipt = await fetchReceipt(request.params.id);
    if (!receipt) {
      return reply.status(404).send({ error: 'Not Found', message: 'Recibo não encontrado' });
    }

    const permission = await checkReceiptAccess(receipt.id, request.authUser!.id);
    if (!permission.hasAccess) {
      return reply.status(403).send({ error: 'Forbidden', message: 'Sem permissão para acessar este recibo' });
    }

    return { receipt: serializeReceipt(receipt) };
  });

  app.put<{ Params: { id: string }; Body: UpdateReceiptBody }>(
    '/:id',
    { schema: { body: updateReceiptBodySchema } },
    async (request, reply) => {
      const user = request.authUser!;
      const receiptId = request.params.id;
      const body = request.body ?? {};

      const current = await prisma.receipt.findUnique({
        where: { id: receiptId },
        select: { creatorId: true, isClosed: true, serviceChargePercent: true, cover: true },
      });
      if (!current) {
        return reply.status(404).send({ error: 'Not Found', message: 'Recibo não encontrado' });
      }

      const permission = await checkReceiptAccess(receiptId, user.id);
      if (!permission.hasAccess) {
        return reply.status(403).send({ error: 'Forbidden', message: 'Sem permissão para atualizar este recibo' });
      }

      if (current.isClosed && !permission.isCreator) {
        return reply.status(403).send({
          error: 'Forbidden',
          message: 'Não é possível adicionar produtos a um recibo fechado',
        });
      }

      // Participante: itens próprios + pedido/cancelamento de exclusão dos próprios.
      // Só criador remove item (aceita) ou limpa request alheia (rejeita).
      // participants / pending_participants no body são ignorados se não for criador.

      // ponytail: checagem de limite fora do $transaction é aceitável para MVP; mover para serializable tx se houver concorrência alta
      if (permission.isCreator && Array.isArray(body.pending_participants)) {
        const [currentPending, currentCount] = await Promise.all([
          prisma.pendingParticipant.findMany({ where: { receiptId }, select: { id: true } }),
          prisma.receiptParticipant.count({ where: { receiptId } }),
        ]);
        const incomingIds = new Set(body.pending_participants.map((p) => p.id));
        const accepted = currentPending.filter((p) => !incomingIds.has(p.id));

        if (accepted.length > 0) {
          const check = await canAddParticipant(user.id, currentCount, accepted.length);
          if (!check.allowed) {
            return reply.status(403).send({ error: 'Plan Limit', message: check.reason });
          }
        }
      }

      const data: {
        updatedAt: Date;
        title?: string;
        serviceChargePercent?: number;
        cover?: number;
        isClosed?: boolean;
        total?: number;
      } = { updatedAt: new Date() };

      if (permission.isCreator) {
        if (body.title !== undefined) data.title = body.title;
        if (body.service_charge_percent !== undefined) data.serviceChargePercent = body.service_charge_percent;
        if (body.cover !== undefined) data.cover = body.cover;
        if (body.is_closed !== undefined) data.isClosed = body.is_closed;
      }

      const newItems = await prisma.$transaction(async (tx) => {
        if (permission.isCreator && Array.isArray(body.participants)) {
          await syncParticipants(tx, receiptId, body.participants);
        }
        if (permission.isCreator && Array.isArray(body.pending_participants)) {
          await syncPending(tx, receiptId, body.pending_participants);
        }

        if (Array.isArray(body.deletion_requests)) {
          if (permission.isCreator) {
            await syncDeletionRequests(tx, receiptId, body.deletion_requests);
          } else {
            await syncDeletionRequestsAsParticipant(tx, receiptId, user.id, body.deletion_requests);
          }
        }

        let items: ItemInput[] = [];
        if (Array.isArray(body.items)) {
          items = permission.isCreator
            ? await syncItems(tx, receiptId, body.items)
            : await syncItemsAsParticipant(tx, receiptId, user.id, body.items);
        }

        // Recalcula total no servidor quando itens, taxa ou cover mudam (nunca confia no cliente)
        if (
          Array.isArray(body.items) ||
          data.serviceChargePercent !== undefined ||
          data.cover !== undefined
        ) {
          const currentItems = await tx.receiptItem.findMany({
            where: { receiptId },
            select: { quantity: true, price: true },
          });
          data.total = calculateReceiptTotal(
            currentItems,
            data.serviceChargePercent ?? current.serviceChargePercent,
            data.cover ?? current.cover,
          );
        }

        const updated = await tx.receipt.update({ where: { id: receiptId }, data });
        return { items, title: updated.title };
      });

      // 1 notificação agregada por destinatário via createMany (sem spam / N queries)
      if (newItems.items.length > 0) {
        try {
          const recipients = (await getReceiptParticipantsWithUserId(receiptId)).filter((id) => id !== user.id);
          const itemSummary =
            newItems.items.length === 1
              ? newItems.items[0].name
              : `${newItems.items.length} novos itens`;
          await createNotifications(
            recipients.map((recipientId) => ({
              userId: recipientId,
              type: 'item_added',
              title: 'Novo item adicionado',
              message: `${user.name} adicionou ${itemSummary} ao recibo ${newItems.title}`,
              receiptId,
              relatedUserId: user.id,
            })),
          );
        } catch (err) {
          request.log.warn({ err }, 'Falha ao criar notificações de item');
        }
      }

      const full = await fetchReceipt(receiptId);
      return { receipt: serializeReceipt(full!) };
    },
  );

  app.delete<{ Params: { id: string } }>('/:id', async (request, reply) => {
    const receiptId = request.params.id;
    const receipt = await prisma.receipt.findUnique({
      where: { id: receiptId },
      select: { creatorId: true },
    });

    if (!receipt) {
      return reply.status(404).send({
        error: 'Not Found',
        message: 'Recibo não encontrado',
      });
    }

    if (receipt.creatorId !== request.authUser!.id) {
      return reply.status(403).send({
        error: 'Forbidden',
        message: 'Apenas o criador pode excluir o recibo',
      });
    }

    await prisma.receipt.delete({ where: { id: receiptId } });
    return reply.status(204).send();
  });
};
