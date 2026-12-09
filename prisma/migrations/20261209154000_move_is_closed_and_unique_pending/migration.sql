-- AlterTable: add per-receipt is_closed and backfill from participants
ALTER TABLE "receipt_participants" ADD COLUMN "is_closed" BOOLEAN NOT NULL DEFAULT false;

UPDATE "receipt_participants" rp
SET "is_closed" = COALESCE(p."is_closed", false)
FROM "participants" p
WHERE p."id" = rp."participant_id";

-- AlterTable: remove global is_closed from participants
ALTER TABLE "participants" DROP COLUMN "is_closed";

-- CreateIndex
CREATE UNIQUE INDEX "pending_participants_receipt_id_user_id_key" ON "pending_participants"("receipt_id", "user_id");
