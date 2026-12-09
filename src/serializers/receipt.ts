import type { Prisma } from '../generated/prisma/client.js';
import type { receiptInclude } from '../services/receiptService.js';

export type ReceiptWithRelations = Prisma.ReceiptGetPayload<{ include: typeof receiptInclude }>;

export function serializeParticipant(
  p: {
    id: string;
    name: string;
    userId: string | null;
    groupId: string | null;
    createdAt: Date | null;
    updatedAt: Date | null;
  },
  isClosed = false,
) {
  return {
    id: p.id,
    name: p.name,
    user_id: p.userId,
    group_id: p.groupId,
    is_closed: isClosed,
    created_at: p.createdAt,
    updated_at: p.updatedAt,
  };
}

export function serializeReceipt(r: ReceiptWithRelations) {
  return {
    id: r.id,
    title: r.title,
    date: r.date,
    creator_id: r.creatorId,
    invite_code: r.inviteCode,
    service_charge_percent: r.serviceChargePercent,
    cover: r.cover,
    total: r.total,
    is_closed: r.isClosed ?? false,
    created_at: r.createdAt,
    updated_at: r.updatedAt,
    items: r.items.map((i) => ({
      id: i.id,
      receipt_id: i.receiptId,
      participant_id: i.participantId,
      name: i.name,
      quantity: i.quantity,
      price: i.price,
      added_at: i.addedAt,
    })),
    participants: r.receiptParticipants.map((rp) => serializeParticipant(rp.participant, rp.isClosed)),
    pending_participants: r.pendingParticipants.map((pp) => ({
      id: pp.id,
      receipt_id: pp.receiptId,
      user_id: pp.userId,
      name: pp.name,
      requested_at: pp.requestedAt,
    })),
    deletion_requests: r.deletionRequests.map((dr) => ({
      id: dr.id,
      receipt_id: dr.receiptId,
      item_id: dr.itemId,
      participant_id: dr.participantId,
      requested_at: dr.requestedAt,
    })),
  };
}
