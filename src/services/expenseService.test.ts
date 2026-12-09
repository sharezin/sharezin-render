import { describe, expect, it, vi } from 'vitest';
import { computeParticipantShare } from './expenseService.js';

vi.mock('../lib/prisma.js', () => ({ prisma: {} }));

const base = {
  date: new Date('2026-06-10T00:00:00.000Z'),
};

describe('computeParticipantShare', () => {
  it('divide a taxa proporcionalmente ao consumo e o cover igualmente', () => {
    const receipt = {
      ...base,
      cover: 20,
      serviceChargePercent: 10,
      items: [
        { participantId: 'a', quantity: 1, price: 30 },
        { participantId: 'b', quantity: 1, price: 70 },
      ],
      participantIds: ['a', 'b'],
    };

    // consumo 30 + taxa 3 (30% de 10) + cover 10
    expect(computeParticipantShare(receipt, 'a')).toBeCloseTo(43, 2);
    // consumo 70 + taxa 7 + cover 10
    expect(computeParticipantShare(receipt, 'b')).toBeCloseTo(87, 2);
  });

  it('multiplica quantidade por preço', () => {
    const receipt = {
      ...base,
      cover: null,
      serviceChargePercent: 0,
      items: [{ participantId: 'a', quantity: 3, price: 12.5 }],
      participantIds: ['a'],
    };

    expect(computeParticipantShare(receipt, 'a')).toBeCloseTo(37.5, 2);
  });

  it('cover conta participantes sem itens também', () => {
    const receipt = {
      ...base,
      cover: 30,
      serviceChargePercent: 0,
      items: [{ participantId: 'a', quantity: 1, price: 10 }],
      participantIds: ['a', 'b', 'c'],
    };

    // consumo 10 + cover 30/3 = 10
    expect(computeParticipantShare(receipt, 'a')).toBeCloseTo(20, 2);
  });

  it('retorna 0 quando não há itens (taxa e cover só valem com consumo, como no frontend)', () => {
    const receipt = {
      ...base,
      cover: 50,
      serviceChargePercent: 10,
      items: [],
      participantIds: ['a'],
    };

    expect(computeParticipantShare(receipt, 'a')).toBe(0);
  });

  it('retorna 0 para participante sem vínculo com o recibo', () => {
    const receipt = {
      ...base,
      cover: 0,
      serviceChargePercent: 0,
      items: [{ participantId: 'a', quantity: 1, price: 10 }],
      participantIds: [],
    };

    expect(computeParticipantShare(receipt, 'a')).toBe(0);
  });
});
