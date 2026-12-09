import { prisma } from '../lib/prisma.js';

export interface ExpenseReceiptInput {
  date: Date;
  cover: number | null;
  serviceChargePercent: number | null;
  items: Array<{ participantId: string; quantity: number; price: number }>;
  participantIds: string[];
}

export interface ClosedExpenseRow {
  receipt_id: string;
  receipt_title: string;
  receipt_date: Date;
  period_month: string;
  period_day: string;
  total_spent: number;
  is_closed: true;
}

/**
 * Quanto um participante deve pagar num recibo.
 * Espelha calculateParticipantTotals (lib/calculations.ts):
 * consumo próprio + taxa proporcional ao consumo + cover dividido igualmente.
 * Taxa e cover só entram quando há itens, como no frontend.
 */
export function computeParticipantShare(receipt: ExpenseReceiptInput, participantId: string): number {
  const itemsTotal = receipt.items.reduce((sum, i) => sum + i.quantity * i.price, 0);
  if (itemsTotal <= 0 || receipt.participantIds.length === 0) {
    return 0;
  }

  const ownItemsTotal = receipt.items
    .filter((i) => i.participantId === participantId)
    .reduce((sum, i) => sum + i.quantity * i.price, 0);

  const serviceCharge = itemsTotal * ((receipt.serviceChargePercent ?? 0) / 100);
  const ownServiceCharge = (ownItemsTotal / itemsTotal) * serviceCharge;
  const ownCover = (receipt.cover ?? 0) / receipt.participantIds.length;

  return ownItemsTotal + ownServiceCharge + ownCover;
}

/**
 * Gastos do usuário em recibos fechados, um registro por vínculo de participante.
 * Substitui a tabela user_receipt_expenses: calculado na leitura, sem risco de dado desatualizado.
 */
export async function listClosedExpensesForUser(userId: string): Promise<ClosedExpenseRow[]> {
  const links = await prisma.receiptParticipant.findMany({
    where: { participant: { userId }, receipt: { isClosed: true } },
    select: {
      participantId: true,
      receipt: {
        select: {
          id: true,
          title: true,
          date: true,
          cover: true,
          serviceChargePercent: true,
          items: { select: { participantId: true, quantity: true, price: true } },
          receiptParticipants: { select: { participantId: true } },
        },
      },
    },
  });

  return links.map(({ participantId, receipt }) => {
    const iso = receipt.date.toISOString();
    return {
      receipt_id: receipt.id,
      receipt_title: receipt.title,
      receipt_date: receipt.date,
      period_month: iso.slice(0, 7),
      period_day: iso.slice(0, 10),
      total_spent: computeParticipantShare(
        {
          date: receipt.date,
          cover: receipt.cover,
          serviceChargePercent: receipt.serviceChargePercent,
          items: receipt.items,
          participantIds: receipt.receiptParticipants.map((rp) => rp.participantId),
        },
        participantId,
      ),
      is_closed: true,
    };
  });
}
