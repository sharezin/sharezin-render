import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canNotifyUserInReceipt, canViewParticipantUser } from './receiptPermissionService.js';
import { prisma } from '../lib/prisma.js';

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    receipt: { findUnique: vi.fn() },
    receiptParticipant: { findFirst: vi.fn() },
    pendingParticipant: { findFirst: vi.fn() },
  },
}));

const db = prisma as unknown as {
  receipt: { findUnique: ReturnType<typeof vi.fn> };
  receiptParticipant: { findFirst: ReturnType<typeof vi.fn> };
  pendingParticipant: { findFirst: ReturnType<typeof vi.fn> };
};

const CREATOR = 'creator-1';
const PARTICIPANT = 'participant-1';
const OUTSIDER = 'outsider-1';
const PENDING = 'pending-1';

beforeEach(() => {
  vi.clearAllMocks();
  db.receipt.findUnique.mockResolvedValue({ creatorId: CREATOR });
  db.receiptParticipant.findFirst.mockResolvedValue(null);
  db.pendingParticipant.findFirst.mockResolvedValue(null);
});

describe('canNotifyUserInReceipt', () => {
  it('nega quando o recibo não existe', async () => {
    db.receipt.findUnique.mockResolvedValue(null);

    expect(await canNotifyUserInReceipt('r-x', CREATOR, PARTICIPANT)).toBe(false);
  });

  it('participante pode notificar o criador', async () => {
    // remetente é participante do recibo
    db.receiptParticipant.findFirst.mockResolvedValue({ id: 'rp-1' });

    expect(await canNotifyUserInReceipt('r-1', PARTICIPANT, CREATOR)).toBe(true);
  });

  it('participante não pode notificar outro participante', async () => {
    db.receiptParticipant.findFirst.mockResolvedValue({ id: 'rp-1' });

    expect(await canNotifyUserInReceipt('r-1', PARTICIPANT, OUTSIDER)).toBe(false);
  });

  it('quem não faz parte do recibo não pode notificar ninguém', async () => {
    db.receiptParticipant.findFirst.mockResolvedValue(null);

    expect(await canNotifyUserInReceipt('r-1', OUTSIDER, CREATOR)).toBe(false);
  });

  it('criador pode notificar participante atual', async () => {
    db.receiptParticipant.findFirst.mockResolvedValue({ id: 'rp-2' }); // membro atual

    expect(await canNotifyUserInReceipt('r-1', CREATOR, PARTICIPANT)).toBe(true);
  });

  it('criador pode notificar solicitante pendente', async () => {
    db.pendingParticipant.findFirst.mockResolvedValue({ id: 'pp-1' });

    expect(await canNotifyUserInReceipt('r-1', CREATOR, PENDING)).toBe(true);
  });

  it('criador não pode notificar usuário que não está no recibo', async () => {
    expect(await canNotifyUserInReceipt('r-1', CREATOR, OUTSIDER)).toBe(false);
  });

  it('criador sempre pode notificar a si mesmo dentro do recibo', async () => {
    expect(await canNotifyUserInReceipt('r-1', CREATOR, CREATOR)).toBe(true);
  });
});

describe('canViewParticipantUser', () => {
  it('permite quando existe recibo compartilhado (criador ou participante)', async () => {
    db.receiptParticipant.findFirst.mockResolvedValue({ id: 'rp-1' });

    expect(await canViewParticipantUser('pp-1', 'viewer-1')).toBe(true);
    expect(db.receiptParticipant.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          participantId: 'pp-1',
          receipt: {
            OR: [
              { creatorId: 'viewer-1' },
              { receiptParticipants: { some: { participant: { userId: 'viewer-1' } } } },
            ],
          },
        },
      }),
    );
  });

  it('nega quando não há recibo compartilhado', async () => {
    db.receiptParticipant.findFirst.mockResolvedValue(null);

    expect(await canViewParticipantUser('pp-1', 'viewer-1')).toBe(false);
  });
});
