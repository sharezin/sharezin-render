import type { FastifyPluginAsync } from 'fastify';
import { prisma } from '../lib/prisma.js';
import { authenticate } from '../lib/auth.js';
import { canViewParticipantUser } from '../services/receiptPermissionService.js';

const NOT_FOUND = { error: 'Not Found', message: 'Participante não encontrado' };

export const participantsRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: { id: string } }>('/:id/user-id', { preHandler: authenticate }, async (request, reply) => {
    const viewerId = request.authUser!.id;
    const { id } = request.params;

    // Só quem compartilha recibo com o participante pode resolver o user_id.
    // Mesma resposta para "não existe" e "sem acesso" (evita enumeração).
    if (!(await canViewParticipantUser(id, viewerId))) {
      return reply.status(404).send(NOT_FOUND);
    }

    const participant = await prisma.participant.findUnique({
      where: { id },
      select: { userId: true },
    });
    if (!participant?.userId) {
      return reply.status(404).send(NOT_FOUND);
    }
    return { user_id: participant.userId };
  });
};
