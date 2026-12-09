import { prisma } from '../lib/prisma.js';

export interface ReceiptPermission {
  hasAccess: boolean;
  isCreator: boolean;
  isParticipant: boolean;
}

// Criador ou participante (via participants.user_id) tem acesso
export async function checkReceiptAccess(receiptId: string, userId: string): Promise<ReceiptPermission> {
  const receipt = await prisma.receipt.findUnique({
    where: { id: receiptId },
    select: { creatorId: true },
  });

  if (!receipt) {
    return { hasAccess: false, isCreator: false, isParticipant: false };
  }

  if (receipt.creatorId === userId) {
    return { hasAccess: true, isCreator: true, isParticipant: false };
  }

  const link = await prisma.receiptParticipant.findFirst({
    where: { receiptId, participant: { userId } },
    select: { id: true },
  });

  const isParticipant = link !== null;
  return { hasAccess: isParticipant, isCreator: false, isParticipant };
}

// Remetente pode notificar um usuário apenas dentro de um recibo que compartilha com ele:
// - Participante: só pode notificar o criador (ex: solicitação de exclusão de item)
// - Criador: pode notificar membros atuais ou solicitantes pendentes
export async function canNotifyUserInReceipt(
  receiptId: string,
  senderId: string,
  targetUserId: string,
): Promise<boolean> {
  const receipt = await prisma.receipt.findUnique({
    where: { id: receiptId },
    select: { creatorId: true },
  });
  if (!receipt) return false;

  if (receipt.creatorId !== senderId) {
    const { isParticipant } = await checkReceiptAccess(receiptId, senderId);
    return isParticipant && targetUserId === receipt.creatorId;
  }

  if (targetUserId === receipt.creatorId) return true;

  const member = await prisma.receiptParticipant.findFirst({
    where: { receiptId, participant: { userId: targetUserId } },
    select: { id: true },
  });
  if (member) return true;

  const pending = await prisma.pendingParticipant.findFirst({
    where: { receiptId, userId: targetUserId },
    select: { id: true },
  });
  return pending !== null;
}

// Participante só pode ser resolvido para user_id por quem compartilha ao menos um recibo com ele
export async function canViewParticipantUser(participantId: string, viewerId: string): Promise<boolean> {
  const shared = await prisma.receiptParticipant.findFirst({
    where: {
      participantId,
      receipt: {
        OR: [
          { creatorId: viewerId },
          { receiptParticipants: { some: { participant: { userId: viewerId } } } },
        ],
      },
    },
    select: { id: true },
  });
  return shared !== null;
}
