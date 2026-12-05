-- Milestone 5: quality tests and anomaly scores (SPEC sections 5, 7.4 and 7.5).

-- CreateEnum
CREATE TYPE "quality_test_type" AS ENUM ('moisture', 'maturity_float', 'kernel_recovery', 'cup_score', 'other');

-- CreateTable
CREATE TABLE "quality_test" (
    "id" UUID NOT NULL,
    "organisation_id" UUID NOT NULL,
    "delivery_id" UUID,
    "lot_id" UUID,
    "type" "quality_test_type" NOT NULL,
    "value" DECIMAL(12,3) NOT NULL,
    "unit" TEXT NOT NULL,
    "passed" BOOLEAN NOT NULL,
    "pass_mark" JSONB,
    "tested_at" TIMESTAMPTZ(3) NOT NULL,
    "tester_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "quality_test_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "anomaly_score" (
    "id" UUID NOT NULL,
    "delivery_id" UUID NOT NULL,
    "score" DECIMAL(5,4) NOT NULL,
    "model_version" TEXT NOT NULL,
    "reasons" JSONB NOT NULL,
    "features" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "anomaly_score_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "quality_test_delivery_id_idx" ON "quality_test"("delivery_id");

-- CreateIndex
CREATE INDEX "quality_test_lot_id_idx" ON "quality_test"("lot_id");

-- CreateIndex
CREATE UNIQUE INDEX "anomaly_score_delivery_id_key" ON "anomaly_score"("delivery_id");

-- CreateIndex
CREATE INDEX "delivery_clerk_id_delivered_at_idx" ON "delivery"("clerk_id", "delivered_at");

-- AddForeignKey
ALTER TABLE "quality_test" ADD CONSTRAINT "quality_test_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_test" ADD CONSTRAINT "quality_test_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "delivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_test" ADD CONSTRAINT "quality_test_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quality_test" ADD CONSTRAINT "quality_test_tester_id_fkey" FOREIGN KEY ("tester_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "anomaly_score" ADD CONSTRAINT "anomaly_score_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "delivery"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- --- Rules Prisma can't describe ---------------------------------------------------------------

ALTER TABLE "quality_test"
  ADD CONSTRAINT "quality_test_one_target_check"
    CHECK (("delivery_id" IS NULL) <> ("lot_id" IS NULL)),
  ADD CONSTRAINT "quality_test_value_check" CHECK ("value" >= 0),
  ADD CONSTRAINT "quality_test_unit_check" CHECK (length(trim("unit")) > 0),
  ADD CONSTRAINT "quality_test_pass_mark_check"
    CHECK ("pass_mark" IS NULL OR jsonb_typeof("pass_mark") = 'object');

-- A test is a record of what was measured, so it never changes. A correction is a new test.
CREATE TRIGGER "quality_test_append_only" BEFORE UPDATE OR DELETE ON "quality_test"
  FOR EACH ROW EXECUTE FUNCTION "reject_change"();
CREATE TRIGGER "quality_test_no_truncate" BEFORE TRUNCATE ON "quality_test"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_change"();

ALTER TABLE "anomaly_score"
  ADD CONSTRAINT "anomaly_score_score_check" CHECK ("score" >= 0 AND "score" <= 1),
  ADD CONSTRAINT "anomaly_score_model_version_check" CHECK (length("model_version") > 0),
  ADD CONSTRAINT "anomaly_score_reasons_check" CHECK (jsonb_typeof("reasons") = 'array'),
  ADD CONSTRAINT "anomaly_score_features_check" CHECK (jsonb_typeof("features") = 'object');

-- A score says what a model said at the time, so it never changes.
CREATE TRIGGER "anomaly_score_append_only" BEFORE UPDATE OR DELETE ON "anomaly_score"
  FOR EACH ROW EXECUTE FUNCTION "reject_change"();
CREATE TRIGGER "anomaly_score_no_truncate" BEFORE TRUNCATE ON "anomaly_score"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_change"();

-- --- Placeholder settings ----------------------------------------------------------------------
-- None of these numbers came from a partner or a published source. Every row has
-- confirmed_by_partner = false. An admin can change them with PUT /config/:key.

INSERT INTO "config" ("key", "value", "description", "confirmed_by_partner", "updated_at") VALUES
  -- TODO(confirm-with-partner): check against pilot data. 0.55 is from the synthetic data.
  ('anomaly.flag_threshold', '0.55',
   'PLACEHOLDER. Deliveries whose anomaly score is at or above this get a medium "unusual delivery" flag. On the synthetic test data, 0.55 gave precision 0.73 and recall 0.85 (docs/anomaly-model.md).',
   false, now()),
  -- TODO(confirm-with-partner): every pass mark, and how maturity is tested.
  ('quality.pass_marks',
   '{"coffee": {"moisture": {"unit": "%", "max": 12}, "cup_score": {"unit": "points", "min": 80}}, "macadamia": {"moisture": {"unit": "%", "max": 10}, "maturity_float": {"unit": "%", "min": 75}, "kernel_recovery": {"unit": "%", "min": 28}}}',
   'PLACEHOLDER. Pass marks for quality tests, by crop and test: a minimum, a maximum or both, in the given unit. maturity_float is the share of a sample of kernels that floats in water. A failed macadamia maturity test flags the delivery or lot, which then can''t go into a kernel lot until a manager explains or resolves the flag.',
   false, now());
