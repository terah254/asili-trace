-- Milestone 7: payments and metrics (SPEC sections 5, 7.9 and 7.11).

-- CreateEnum
CREATE TYPE "payment_source" AS ENUM ('manual', 'statement_import');

-- CreateEnum
CREATE TYPE "payment_match_method" AS ENUM ('chosen', 'receipt_codes', 'up_to_payment_date', 'none');

-- CreateEnum
CREATE TYPE "payment_verification_status" AS ENUM ('unverified', 'pending', 'verified', 'failed');

-- AlterTable
ALTER TABLE "sms_message" ADD COLUMN     "payment_id" UUID;

-- CreateTable
CREATE TABLE "payment" (
    "id" UUID NOT NULL,
    "cooperative_id" UUID NOT NULL,
    "farmer_id" UUID NOT NULL,
    "amount_kes_cents" INTEGER NOT NULL,
    "mpesa_receipt_code" TEXT NOT NULL,
    "paid_at" TIMESTAMPTZ(3) NOT NULL,
    "source" "payment_source" NOT NULL,
    "match_method" "payment_match_method" NOT NULL,
    "verification_status" "payment_verification_status" NOT NULL DEFAULT 'unverified',
    "verification_attempts" INTEGER NOT NULL DEFAULT 0,
    "verification_requested_at" TIMESTAMPTZ(3),
    "daraja_originator_conversation_id" TEXT,
    "daraja_conversation_id" TEXT,
    "verification_result" JSONB,
    "verified_at" TIMESTAMPTZ(3),
    "recorded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_delivery" (
    "payment_id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "payment_delivery_pkey" PRIMARY KEY ("payment_id","delivery_id")
);

-- CreateTable
CREATE TABLE "page_view_count" (
    "day" DATE NOT NULL,
    "page" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "page_view_count_pkey" PRIMARY KEY ("day","page")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_mpesa_receipt_code_key" ON "payment"("mpesa_receipt_code");

-- CreateIndex
CREATE UNIQUE INDEX "payment_daraja_originator_conversation_id_key" ON "payment"("daraja_originator_conversation_id");

-- CreateIndex
CREATE INDEX "payment_cooperative_id_paid_at_idx" ON "payment"("cooperative_id", "paid_at");

-- CreateIndex
CREATE INDEX "payment_farmer_id_paid_at_idx" ON "payment"("farmer_id", "paid_at");

-- CreateIndex
CREATE INDEX "payment_verification_status_idx" ON "payment"("verification_status");

-- CreateIndex
CREATE UNIQUE INDEX "payment_delivery_delivery_id_key" ON "payment_delivery"("delivery_id");

-- AddForeignKey
ALTER TABLE "sms_message" ADD CONSTRAINT "sms_message_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_cooperative_id_fkey" FOREIGN KEY ("cooperative_id") REFERENCES "organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_farmer_id_fkey" FOREIGN KEY ("farmer_id") REFERENCES "farmer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment" ADD CONSTRAINT "payment_recorded_by_fkey" FOREIGN KEY ("recorded_by") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_delivery" ADD CONSTRAINT "payment_delivery_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_delivery" ADD CONSTRAINT "payment_delivery_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "delivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- --- Rules Prisma can't describe ---------------------------------------------------------------

ALTER TABLE "payment"
  ADD CONSTRAINT "payment_amount_check" CHECK ("amount_kes_cents" > 0),
  -- M-Pesa receipt codes are 10 capital letters and digits, such as NEF61H8J60.
  ADD CONSTRAINT "payment_receipt_check" CHECK ("mpesa_receipt_code" ~ '^[A-Z0-9]{10}$'),
  ADD CONSTRAINT "payment_attempts_check" CHECK ("verification_attempts" >= 0),
  ADD CONSTRAINT "payment_result_check"
    CHECK ("verification_result" IS NULL OR jsonb_typeof("verification_result") = 'object');

ALTER TABLE "page_view_count"
  ADD CONSTRAINT "page_view_count_count_check" CHECK ("count" >= 0),
  ADD CONSTRAINT "page_view_count_page_check" CHECK ("page" IN ('verify_event', 'verify_lot', 'origin'));

-- A payment is a record of money paid, so only its verification can change. A mistake is
-- corrected by an explanation on a flag, not by editing the payment.
CREATE FUNCTION "payment_protect"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE'
    OR NEW."id" IS DISTINCT FROM OLD."id"
    OR NEW."cooperative_id" IS DISTINCT FROM OLD."cooperative_id"
    OR NEW."farmer_id" IS DISTINCT FROM OLD."farmer_id"
    OR NEW."amount_kes_cents" IS DISTINCT FROM OLD."amount_kes_cents"
    OR NEW."mpesa_receipt_code" IS DISTINCT FROM OLD."mpesa_receipt_code"
    OR NEW."paid_at" IS DISTINCT FROM OLD."paid_at"
    OR NEW."source" IS DISTINCT FROM OLD."source"
    OR NEW."match_method" IS DISTINCT FROM OLD."match_method"
    OR NEW."recorded_by" IS DISTINCT FROM OLD."recorded_by"
    OR NEW."created_at" IS DISTINCT FROM OLD."created_at" THEN
    RAISE EXCEPTION 'payment can only change its verification: % is not allowed', TG_OP
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "payment_protect" BEFORE UPDATE OR DELETE ON "payment"
  FOR EACH ROW EXECUTE FUNCTION "payment_protect"();
CREATE TRIGGER "payment_no_truncate" BEFORE TRUNCATE ON "payment"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_change"();

CREATE TRIGGER "payment_delivery_append_only" BEFORE UPDATE OR DELETE ON "payment_delivery"
  FOR EACH ROW EXECUTE FUNCTION "reject_change"();
CREATE TRIGGER "payment_delivery_no_truncate" BEFORE TRUNCATE ON "payment_delivery"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_change"();
