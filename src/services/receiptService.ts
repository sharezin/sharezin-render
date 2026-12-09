import { prisma } from '../lib/prisma.js';
import type { Prisma } from '../generated/prisma/client.js';

export type Tx = Prisma.TransactionClient;

// Include único: substitui os 5 selects por recibo do código antigo (N+1)
export const receiptInclude = {
  items: true,
  pendingParticipants: true,
  deletionRequests: true,
  receiptParticipants: { include: { participant: true } },
} satisfies Prisma.ReceiptInclude;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ParticipantInput {
  id: string;
  name: string;
  is_closed?: boolean;
}

export interface PendingInput {
  id: string;
  name: string;
  user_id: string;
  requested_at?: string;
}

export interface DeletionInput {
  id: string;
  item_id: string;
  participant_id: string;
  requested_at?: string;
}

export interface ItemInput {
  id: string;
  name: string;
  quantity: number;
  price: number;
  participant_id: string;
  added_at?: string;
}

export function fetchReceipt(receiptId: string) {
  return prisma.receipt.findUnique({ where: { id: receiptId }, include: receiptInclude });
}

// Remove vínculo do participante, seus produtos e as solicitações ligadas a eles
export async function removeParticipantFromReceipt(receiptId: string, participantId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const items = await tx.receiptItem.findMany({
      where: { receiptId, participantId },
      select: { id: true },
    });
    const itemIds = items.map((i) => i.id);

    if (itemIds.length > 0) {
      await tx.deletionRequest.deleteMany({ where: { receiptId, itemId: { in: itemIds } } });
      await tx.receiptItem.deleteMany({ where: { id: { in: itemIds } } });
    }

    await tx.receiptParticipant.deleteMany({ where: { receiptId, participantId } });
  });
}

export async function getReceiptParticipantsWithUserId(receiptId: string): Promise<string[]> {
  const links = await prisma.receiptParticipant.findMany({
    where: { receiptId, participant: { userId: { not: null } } },
    select: { participant: { select: { userId: true } } },
  });
  return links.map((l) => l.participant.userId).filter((id): id is string => id !== null);
}

export async function syncParticipants(tx: Tx, receiptId: string, participants: ParticipantInput[]) {
  for (const p of participants) {
    const isClosed = p.is_closed ?? false;
    const existing = await tx.participant.findUnique({
      where: { id: p.id },
      select: { id: true },
    });

    if (existing) {
      // Participante já existe: preserva userId (evita sobrescrever com p.id quando id !== userId)
      await tx.participant.update({
        where: { id: p.id },
        data: { name: p.name },
      });
    } else {
      // Novo participante: só vincula userId se p.id for um usuário real (ex: pendente aprovado)
      const user =
        p.id !== 'default-user' && UUID_RE.test(p.id)
          ? await tx.sharezinUser.findUnique({ where: { id: p.id }, select: { id: true } })
          : null;
      await tx.participant.create({
        data: { id: p.id, name: p.name, userId: user?.id ?? null },
      });
    }

    await tx.receiptParticipant.upsert({
      where: { receiptId_participantId: { receiptId, participantId: p.id } },
      create: { receiptId, participantId: p.id, isClosed },
      update: { isClosed },
    });
  }

  // Remove só o vínculo com o recibo; o participante continua existindo
  await tx.receiptParticipant.deleteMany({
    where: { receiptId, participantId: { notIn: participants.map((p) => p.id) } },
  });
}

export async function syncPending(tx: Tx, receiptId: string, pending: PendingInput[]) {
  await tx.pendingParticipant.deleteMany({
    where: { receiptId, id: { notIn: pending.map((p) => p.id) } },
  });

  for (const p of pending) {
    const requestedAt = p.requested_at ? new Date(p.requested_at) : undefined;
    await tx.pendingParticipant.upsert({
      where: { id: p.id },
      create: { id: p.id, receiptId, name: p.name, userId: p.user_id, requestedAt },
      update: { name: p.name, userId: p.user_id, requestedAt },
    });
  }
}

export async function getUserParticipantIdsOnReceipt(
  tx: Tx,
  receiptId: string,
  userId: string,
): Promise<string[]> {
  const links = await tx.receiptParticipant.findMany({
    where: { receiptId, participant: { userId } },
    select: { participantId: true },
  });
  return links.map((l) => l.participantId);
}

export async function syncDeletionRequests(tx: Tx, receiptId: string, requests: DeletionInput[]) {
  await tx.deletionRequest.deleteMany({
    where: { receiptId, id: { notIn: requests.map((r) => r.id) } },
  });

  for (const r of requests) {
    const requestedAt = r.requested_at ? new Date(r.requested_at) : undefined;
    const existing = await tx.deletionRequest.findUnique({ where: { id: r.id }, select: { id: true } });

    if (existing) {
      await tx.deletionRequest.update({
        where: { id: r.id },
        data: { itemId: r.item_id, participantId: r.participant_id, requestedAt },
      });
      continue;
    }

    // Só cria solicitação se o item existe neste recibo
    const itemExists = await tx.receiptItem.findFirst({
      where: { id: r.item_id, receiptId },
      select: { id: true },
    });
    if (itemExists) {
      await tx.deletionRequest.create({
        data: {
          id: r.id,
          receiptId,
          itemId: r.item_id,
          participantId: r.participant_id,
          requestedAt,
        },
      });
    }
  }
}

/**
 * Participante: só pede/cancela exclusão dos próprios itens.
 * Não remove requests de outros (rejeitar/aceitar = só criador).
 */
export async function syncDeletionRequestsAsParticipant(
  tx: Tx,
  receiptId: string,
  userId: string,
  requests: DeletionInput[],
): Promise<void> {
  const myIds = new Set(await getUserParticipantIdsOnReceipt(tx, receiptId, userId));
  if (myIds.size === 0) return;

  const mineIncoming = requests.filter((r) => myIds.has(r.participant_id));
  const incomingIds = mineIncoming.map((r) => r.id);

  await tx.deletionRequest.deleteMany({
    where: {
      receiptId,
      participantId: { in: [...myIds] },
      id: { notIn: incomingIds },
    },
  });

  for (const r of mineIncoming) {
    const item = await tx.receiptItem.findFirst({
      where: { id: r.item_id, receiptId },
      select: { id: true, participantId: true },
    });
    // Só item do próprio participante
    if (!item || !myIds.has(item.participantId)) continue;

    const requestedAt = r.requested_at ? new Date(r.requested_at) : undefined;
    const existing = await tx.deletionRequest.findUnique({ where: { id: r.id }, select: { id: true } });

    if (existing) {
      await tx.deletionRequest.update({
        where: { id: r.id },
        data: { itemId: r.item_id, participantId: r.participant_id, requestedAt },
      });
      continue;
    }

    await tx.deletionRequest.create({
      data: {
        id: r.id,
        receiptId,
        itemId: r.item_id,
        participantId: r.participant_id,
        requestedAt,
      },
    });
  }
}

// Retorna itens novos (para disparar notificações). Remove itens ausentes e suas solicitações.
export async function syncItems(tx: Tx, receiptId: string, items: ItemInput[]): Promise<ItemInput[]> {
  const existing = await tx.receiptItem.findMany({ where: { receiptId }, select: { id: true } });
  const existingIds = new Set(existing.map((i) => i.id));
  const incomingIds = new Set(items.map((i) => i.id));

  const newItems = items.filter((i) => !existingIds.has(i.id));
  const toDelete = [...existingIds].filter((id) => !incomingIds.has(id));

  if (toDelete.length > 0) {
    await tx.deletionRequest.deleteMany({ where: { receiptId, itemId: { in: toDelete } } });
    await tx.receiptItem.deleteMany({ where: { id: { in: toDelete } } });
  }

  for (const item of items) {
    const addedAt = item.added_at ? new Date(item.added_at) : undefined;
    const data = {
      name: item.name,
      quantity: item.quantity,
      price: item.price,
      participantId: item.participant_id,
      addedAt,
    };
    await tx.receiptItem.upsert({
      where: { id: item.id },
      create: { id: item.id, receiptId, ...data },
      update: data,
    });
  }

  return newItems;
}

/**
 * Participante: só adiciona itens próprios.
 * Editar e apagar = só criador (edição/aceite de exclusão).
 */
export async function syncItemsAsParticipant(
  tx: Tx,
  receiptId: string,
  userId: string,
  items: ItemInput[],
): Promise<ItemInput[]> {
  const myIds = new Set(await getUserParticipantIdsOnReceipt(tx, receiptId, userId));
  if (myIds.size === 0) return [];

  const existing = await tx.receiptItem.findMany({
    where: { receiptId },
    select: { id: true },
  });
  const existingIds = new Set(existing.map((i) => i.id));

  // Ignora updates: item já existente não muda via participante
  const toCreate = items.filter(
    (item) => !existingIds.has(item.id) && myIds.has(item.participant_id),
  );

  const newItems: ItemInput[] = [];
  for (const item of toCreate) {
    const addedAt = item.added_at ? new Date(item.added_at) : undefined;
    await tx.receiptItem.create({
      data: {
        id: item.id,
        receiptId,
        name: item.name,
        quantity: item.quantity,
        price: item.price,
        participantId: item.participant_id,
        addedAt,
      },
    });
    newItems.push(item);
  }

  return newItems;
}
