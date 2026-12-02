-- Milestone 2: safe retries for the field app, and the walking-speed check.

-- CreateTable
CREATE TABLE "idempotency_key" (
    "user_id" UUID NOT NULL,
    "key" UUID NOT NULL,
    "operation" TEXT NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "entity_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "idempotency_key_pkey" PRIMARY KEY ("user_id","key")
);

-- CreateIndex
CREATE INDEX "idempotency_key_created_at_idx" ON "idempotency_key"("created_at");

-- AddForeignKey
ALTER TABLE "idempotency_key" ADD CONSTRAINT "idempotency_key_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- TODO(confirm-with-partner): the fastest believable walking speed while mapping a boundary.
-- GPS accuracy is subtracted from each distance before the speed is calculated.
INSERT INTO "config" ("key", "value", "description", "confirmed_by_partner", "updated_at") VALUES
  ('gps.max_walking_speed_mps', '3',
   'PLACEHOLDER. A walked boundary is flagged if any part needed a speed above this many metres per second.',
   false, now());
