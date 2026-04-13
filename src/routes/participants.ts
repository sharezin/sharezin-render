import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from '../config/database';
import { authenticate } from '../middleware/auth';

/**
 * Verifica se o usuário autenticado pode ver o `userId` de um participante:
 * mesmo recibo (como criador ou como outro participante com conta).
 */
async function canViewParticipantUserId(
  viewerUserId: string,
  participantId: string
): Promise<boolean> {
  const receiptLinks = await prisma.receiptParticipant.findMany({
    where: { participantId },
    select: { receiptId: true },
  });
  if (receiptLinks.length === 0) {
    return false;
  }
  const receiptIds = receiptLinks.map((l) => l.receiptId);

  const access = await prisma.receipt.findFirst({
    where: {
      id: { in: receiptIds },
      OR: [
        { creatorId: viewerUserId },
        {
          receiptParticipants: {
            some: {
              participant: { userId: viewerUserId },
            },
          },
        },
      ],
    },
    select: { id: true },
  });

  return !!access;
}

export async function participantRoutes(fastify: FastifyInstance) {
  fastify.get<{ Params: { id: string } }>(
    '/:id/user-id',
    { preHandler: [authenticate] },
    async (request: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
      try {
        const viewerUserId = request.userPayload!.id;
        const { id } = request.params;

        const participant = await prisma.participant.findUnique({
          where: { id },
          select: { id: true, userId: true },
        });

        if (!participant) {
          return reply.status(404).send({
            error: { message: 'Participante não encontrado', statusCode: 404 },
          });
        }

        const allowed = await canViewParticipantUserId(viewerUserId, id);
        if (!allowed) {
          return reply.status(403).send({
            error: { message: 'Sem permissão', statusCode: 403 },
          });
        }

        return reply.send({
          userId: participant.userId,
        });
      } catch (error) {
        console.error('Error fetching participant user-id:', error);
        return reply.status(500).send({
          error: { message: 'Erro ao buscar participante', statusCode: 500 },
        });
      }
    }
  );
}
