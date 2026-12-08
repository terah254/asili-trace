-- Milestone 6: compliance checks (SPEC sections 5 and 7.6).

-- CreateEnum
CREATE TYPE "compliance_source" AS ENUM ('whisp', 'manual');

-- CreateEnum
CREATE TYPE "risk_level" AS ENUM ('low', 'more_info_needed', 'high');

-- CreateTable
CREATE TABLE "compliance_check" (
    "id" UUID NOT NULL,
    "plot_id" UUID NOT NULL,
    "source" "compliance_source" NOT NULL,
    "tool" TEXT NOT NULL,
    "model_or_tool_version" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "risk_level" "risk_level" NOT NULL,
    "checked_at" TIMESTAMPTZ(3) NOT NULL,
    "input_geometry" JSONB NOT NULL,
    "input_geometry_salt" TEXT NOT NULL,
    "input_geometry_hash" TEXT NOT NULL,
    "verdict_hash" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "agent_public_key" TEXT NOT NULL,
    "requested_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "compliance_check_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "compliance_check_plot_id_checked_at_idx" ON "compliance_check"("plot_id", "checked_at");

-- AddForeignKey
ALTER TABLE "compliance_check" ADD CONSTRAINT "compliance_check_plot_id_fkey" FOREIGN KEY ("plot_id") REFERENCES "plot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_check" ADD CONSTRAINT "compliance_check_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- --- Rules Prisma can't describe ---------------------------------------------------------------

ALTER TABLE "compliance_check"
  ADD CONSTRAINT "compliance_check_tool_check"
    CHECK (length("tool") > 0 AND length("model_or_tool_version") > 0),
  ADD CONSTRAINT "compliance_check_result_check" CHECK (jsonb_typeof("result") = 'object'),
  ADD CONSTRAINT "compliance_check_geometry_check"
    CHECK ("input_geometry"->>'type' IN ('Point', 'Polygon')),
  ADD CONSTRAINT "compliance_check_hashes_check"
    CHECK ("input_geometry_salt" ~ '^[0-9a-f]{32}$'
      AND "input_geometry_hash" ~ '^[0-9a-f]{64}$'
      AND "verdict_hash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "compliance_check_signature_check"
    CHECK ("signature" ~ '^[A-Za-z0-9+/]{86}==$' AND "agent_public_key" ~ '^[A-Za-z0-9+/]{43}=$');

-- A check records what a tool said at the time, so it never changes. A new check is a new row.
CREATE TRIGGER "compliance_check_append_only" BEFORE UPDATE OR DELETE ON "compliance_check"
  FOR EACH ROW EXECUTE FUNCTION "reject_change"();
CREATE TRIGGER "compliance_check_no_truncate" BEFORE TRUNCATE ON "compliance_check"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_change"();
