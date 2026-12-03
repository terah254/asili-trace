-- Milestone 3: lots, processing, dispatches, SMS receipts and the USSD menu.

-- CreateEnum
CREATE TYPE "language" AS ENUM ('en', 'sw');

-- CreateEnum
CREATE TYPE "product_form" AS ENUM ('cherry', 'parchment', 'green', 'nuts_in_shell', 'kernel');

-- CreateEnum
CREATE TYPE "lot_status" AS ENUM ('open', 'closed', 'dispatched', 'received');

-- CreateEnum
CREATE TYPE "process" AS ENUM ('pulping', 'drying', 'milling', 'cracking', 'sorting');

-- CreateEnum
CREATE TYPE "sms_status" AS ENUM ('queued', 'sending', 'sent', 'delivered', 'failed', 'cancelled');

-- AlterEnum
ALTER TYPE "receipt_sms_status" ADD VALUE 'delivered';

-- AlterTable
-- Added empty first, so existing deliveries can be given codes before it becomes required. Codes
-- are 8 digits, because farmers type them on a basic phone's USSD keypad. Existing deliveries get
-- codes derived from their IDs; new ones are random.
ALTER TABLE "delivery" ADD COLUMN "receipt_code" TEXT;
UPDATE "delivery"
SET "receipt_code" = lpad(((('x' || substr(md5("id"::text), 1, 8))::bit(32)::bigint) % 100000000)::text, 8, '0')
WHERE "receipt_code" IS NULL;
ALTER TABLE "delivery" ALTER COLUMN "receipt_code" SET NOT NULL;

-- AlterTable
ALTER TABLE "farmer" ADD COLUMN     "preferred_language" "language" NOT NULL DEFAULT 'sw';

-- CreateTable
CREATE TABLE "lot" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "organisation_id" UUID NOT NULL,
    "holder_organisation_id" UUID NOT NULL,
    "crop" "crop" NOT NULL,
    "product_form" "product_form" NOT NULL,
    "status" "lot_status" NOT NULL DEFAULT 'open',
    "closed_at" TIMESTAMPTZ(3),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lot_input" (
    "id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "source_delivery_id" UUID,
    "source_lot_id" UUID,
    "weight_kg" DECIMAL(12,3) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "lot_input_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transformation" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "crop" "crop" NOT NULL,
    "process" "process" NOT NULL,
    "performed_at" TIMESTAMPTZ(3) NOT NULL,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "transformation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transformation_input" (
    "id" UUID NOT NULL,
    "transformation_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "weight_kg" DECIMAL(12,3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "transformation_input_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transformation_output" (
    "id" UUID NOT NULL,
    "transformation_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "weight_kg" DECIMAL(12,3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "transformation_output_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispatch" (
    "id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "from_organisation_id" UUID NOT NULL,
    "to_organisation_id" UUID NOT NULL,
    "dispatched_weight_kg" DECIMAL(12,3) NOT NULL,
    "dispatched_at" TIMESTAMPTZ(3) NOT NULL,
    "sent_by" UUID NOT NULL,
    "received_at" TIMESTAMPTZ(3),
    "received_weight_kg" DECIMAL(12,3),
    "received_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "dispatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sms_message" (
    "id" UUID NOT NULL,
    "farmer_id" UUID NOT NULL,
    "delivery_id" UUID,
    "purpose" TEXT NOT NULL,
    "language" "language" NOT NULL,
    "body" TEXT NOT NULL,
    "status" "sms_status" NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "provider_message_id" TEXT,
    "provider_status" TEXT,
    "failure_reason" TEXT,
    "sent_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sms_message_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "lot_code_key" ON "lot"("code");

-- CreateIndex
CREATE INDEX "lot_holder_organisation_id_status_idx" ON "lot"("holder_organisation_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "lot_input_source_delivery_id_key" ON "lot_input"("source_delivery_id");

-- CreateIndex
CREATE INDEX "lot_input_lot_id_idx" ON "lot_input"("lot_id");

-- CreateIndex
CREATE INDEX "lot_input_source_lot_id_idx" ON "lot_input"("source_lot_id");

-- CreateIndex
CREATE INDEX "transformation_input_lot_id_idx" ON "transformation_input"("lot_id");

-- CreateIndex
CREATE INDEX "transformation_input_transformation_id_idx" ON "transformation_input"("transformation_id");

-- CreateIndex
CREATE UNIQUE INDEX "transformation_output_lot_id_key" ON "transformation_output"("lot_id");

-- CreateIndex
CREATE INDEX "transformation_output_transformation_id_idx" ON "transformation_output"("transformation_id");

-- CreateIndex
CREATE INDEX "dispatch_lot_id_idx" ON "dispatch"("lot_id");

-- CreateIndex
CREATE INDEX "dispatch_to_organisation_id_idx" ON "dispatch"("to_organisation_id");

-- CreateIndex
CREATE UNIQUE INDEX "sms_message_provider_message_id_key" ON "sms_message"("provider_message_id");

-- CreateIndex
CREATE INDEX "sms_message_status_next_attempt_at_idx" ON "sms_message"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "sms_message_farmer_id_idx" ON "sms_message"("farmer_id");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_receipt_code_key" ON "delivery"("receipt_code");

-- AddForeignKey
ALTER TABLE "lot" ADD CONSTRAINT "lot_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot" ADD CONSTRAINT "lot_holder_organisation_id_fkey" FOREIGN KEY ("holder_organisation_id") REFERENCES "organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot" ADD CONSTRAINT "lot_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_input" ADD CONSTRAINT "lot_input_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_input" ADD CONSTRAINT "lot_input_source_delivery_id_fkey" FOREIGN KEY ("source_delivery_id") REFERENCES "delivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_input" ADD CONSTRAINT "lot_input_source_lot_id_fkey" FOREIGN KEY ("source_lot_id") REFERENCES "lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lot_input" ADD CONSTRAINT "lot_input_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transformation" ADD CONSTRAINT "transformation_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transformation" ADD CONSTRAINT "transformation_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transformation_input" ADD CONSTRAINT "transformation_input_transformation_id_fkey" FOREIGN KEY ("transformation_id") REFERENCES "transformation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transformation_input" ADD CONSTRAINT "transformation_input_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transformation_output" ADD CONSTRAINT "transformation_output_transformation_id_fkey" FOREIGN KEY ("transformation_id") REFERENCES "transformation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transformation_output" ADD CONSTRAINT "transformation_output_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch" ADD CONSTRAINT "dispatch_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch" ADD CONSTRAINT "dispatch_from_organisation_id_fkey" FOREIGN KEY ("from_organisation_id") REFERENCES "organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch" ADD CONSTRAINT "dispatch_to_organisation_id_fkey" FOREIGN KEY ("to_organisation_id") REFERENCES "organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch" ADD CONSTRAINT "dispatch_sent_by_fkey" FOREIGN KEY ("sent_by") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatch" ADD CONSTRAINT "dispatch_received_by_fkey" FOREIGN KEY ("received_by") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sms_message" ADD CONSTRAINT "sms_message_farmer_id_fkey" FOREIGN KEY ("farmer_id") REFERENCES "farmer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sms_message" ADD CONSTRAINT "sms_message_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "delivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- --- Rules Prisma can't describe ---------------------------------------------------------------

ALTER TABLE "delivery"
  ADD CONSTRAINT "delivery_receipt_code_check" CHECK ("receipt_code" ~ '^[0-9]{8}$');

ALTER TABLE "lot_input"
  ADD CONSTRAINT "lot_input_one_source_check"
    CHECK (("source_delivery_id" IS NULL) <> ("source_lot_id" IS NULL)),
  ADD CONSTRAINT "lot_input_not_itself_check" CHECK ("source_lot_id" IS DISTINCT FROM "lot_id"),
  ADD CONSTRAINT "lot_input_weight_check" CHECK ("weight_kg" > 0);

ALTER TABLE "transformation_input"
  ADD CONSTRAINT "transformation_input_weight_check" CHECK ("weight_kg" > 0);
ALTER TABLE "transformation_output"
  ADD CONSTRAINT "transformation_output_weight_check" CHECK ("weight_kg" > 0);

ALTER TABLE "dispatch"
  ADD CONSTRAINT "dispatch_weight_check" CHECK ("dispatched_weight_kg" > 0),
  ADD CONSTRAINT "dispatch_organisations_check" CHECK ("from_organisation_id" <> "to_organisation_id"),
  -- A dispatch is either waiting, or received with all three details.
  ADD CONSTRAINT "dispatch_received_check" CHECK (
    ("received_at" IS NULL) = ("received_weight_kg" IS NULL)
    AND ("received_at" IS NULL) = ("received_by" IS NULL)
  ),
  ADD CONSTRAINT "dispatch_received_weight_check" CHECK ("received_weight_kg" IS NULL OR "received_weight_kg" >= 0);

-- Only one dispatch of a lot can be waiting to be received at a time.
CREATE UNIQUE INDEX "dispatch_one_open_per_lot" ON "dispatch" ("lot_id") WHERE "received_at" IS NULL;

ALTER TABLE "sms_message"
  ADD CONSTRAINT "sms_message_attempts_check" CHECK ("attempts" >= 0);

-- --- Placeholder settings ----------------------------------------------------------------------
-- None of these numbers came from a partner or a published source. Every row has
-- confirmed_by_partner = false. An admin can change them with PUT /config/:key.

INSERT INTO "config" ("key", "value", "description", "confirmed_by_partner", "updated_at") VALUES
  -- TODO(confirm-with-partner): the most output each process can give from 1 kg of input.
  ('mass_balance.max_ratio',
   '{"coffee": {"pulping": 0.6, "drying": 0.6, "milling": 0.85, "sorting": 1}, "macadamia": {"drying": 0.9, "cracking": 0.4, "sorting": 1}}',
   'PLACEHOLDER. Highest output weight per kg of input, for each crop and process. A process missing here can''t be recorded for that crop.',
   false, now()),
  -- TODO(confirm-with-partner): how much weighing error to allow.
  ('mass_balance.tolerance', '0.02',
   'PLACEHOLDER. Extra output allowed before a mass-balance flag, as a fraction (0.02 is 2%).',
   false, now()),
  -- TODO(confirm-with-partner): weighing difference allowed between dispatch and receipt.
  ('dispatch.received_tolerance', '0.005',
   'PLACEHOLDER. How much more than the dispatched weight can be received, as a fraction.',
   false, now()),
  -- TODO(confirm-with-partner): realistic maximum yields, by crop and county.
  ('yield.max_kg_per_ha',
   '{"coffee": {"default": 8000}, "macadamia": {"default": 5000}}',
   'PLACEHOLDER. Most kilograms a farmer can deliver per hectare in a season, by crop, with optional values by county ("default" applies elsewhere).',
   false, now()),
  -- TODO(confirm-with-partner): when each crop's season starts (month-day).
  ('season.start', '{"coffee": "10-01", "macadamia": "02-01"}',
   'PLACEHOLDER. The month and day each crop''s season starts, for the yield limit.',
   false, now()),
  -- TODO(confirm-with-partner): the admin types in each window from the official notice.
  ('macadamia.closure_windows', '[]',
   'PLACEHOLDER. Empty until an admin adds the official windows. Dates when macadamia harvesting is closed. Each window has a start date, an end date and the reference of the notice that set it. Deliveries dated inside a window are flagged.',
   false, now());
