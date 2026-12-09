import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  syncDeletionRequestsAsParticipant,
  syncItemsAsParticipant,
} from './receiptService.js';

const tx = {
  receiptParticipant: { findMany: vi.fn() },
  receiptItem: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    deleteMany: vi.fn(),
  },
  deletionRequest: {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    deleteMany: vi.fn(),
  },
};

vi.mock('../lib/prisma.js', () => ({ prisma: {} }));

beforeEach(() => {
  vi.clearAllMocks();
  tx.receiptParticipant.findMany.mockResolvedValue([{ participantId: 'p-mine' }]);
});

describe('syncItemsAsParticipant', () => {
  it('cria item próprio e não apaga itens ausentes do payload', async () => {
    tx.receiptItem.findMany.mockResolvedValue([{ id: 'i-other' }, { id: 'i-mine' }]);

    const created = await syncItemsAsParticipant(tx as never, 'r-1', 'user-1', [
      { id: 'i-new', name: 'Suco', quantity: 1, price: 10, participant_id: 'p-mine' },
    ]);

    expect(created).toHaveLength(1);
    expect(tx.receiptItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ id: 'i-new', participantId: 'p-mine' }),
      }),
    );
    expect(tx.receiptItem.deleteMany).not.toHaveBeenCalled();
  });

  it('ignora create com participant_id alheio', async () => {
    tx.receiptItem.findMany.mockResolvedValue([{ id: 'i-other' }]);

    const created = await syncItemsAsParticipant(tx as never, 'r-1', 'user-1', [
      { id: 'i-fake', name: 'Fake', quantity: 1, price: 1, participant_id: 'p-other' },
    ]);

    expect(created).toEqual([]);
    expect(tx.receiptItem.create).not.toHaveBeenCalled();
  });

  it('não edita item existente — só criador altera', async () => {
    tx.receiptItem.findMany.mockResolvedValue([{ id: 'i-mine' }]);

    await syncItemsAsParticipant(tx as never, 'r-1', 'user-1', [
      { id: 'i-mine', name: 'Pizza G', quantity: 2, price: 50, participant_id: 'p-mine' },
    ]);

    expect(tx.receiptItem.update).not.toHaveBeenCalled();
    expect(tx.receiptItem.create).not.toHaveBeenCalled();
  });
});

describe('syncDeletionRequestsAsParticipant', () => {
  it('cria pedido só para item próprio', async () => {
    tx.receiptItem.findFirst.mockResolvedValue({ id: 'i-mine', participantId: 'p-mine' });
    tx.deletionRequest.findUnique.mockResolvedValue(null);

    await syncDeletionRequestsAsParticipant(tx as never, 'r-1', 'user-1', [
      { id: 'd-1', item_id: 'i-mine', participant_id: 'p-mine' },
    ]);

    expect(tx.deletionRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ id: 'd-1', itemId: 'i-mine', participantId: 'p-mine' }),
      }),
    );
  });

  it('não cria pedido para item de outro', async () => {
    tx.receiptItem.findFirst.mockResolvedValue({ id: 'i-other', participantId: 'p-other' });

    await syncDeletionRequestsAsParticipant(tx as never, 'r-1', 'user-1', [
      { id: 'd-1', item_id: 'i-other', participant_id: 'p-mine' },
    ]);

    expect(tx.deletionRequest.create).not.toHaveBeenCalled();
  });

  it('cancela só os próprios pedidos ausentes do payload', async () => {
    await syncDeletionRequestsAsParticipant(tx as never, 'r-1', 'user-1', []);

    expect(tx.deletionRequest.deleteMany).toHaveBeenCalledWith({
      where: {
        receiptId: 'r-1',
        participantId: { in: ['p-mine'] },
        id: { notIn: [] },
      },
    });
  });
});
