-- Milestone 4: Hedera topics, anchoring batches and Merkle proofs (SPEC section 7.2).

-- CreateEnum
CREATE TYPE "anchor_batch_status" AS ENUM ('pending', 'submitted', 'confirmed', 'failed');

-- CreateTable
CREATE TABLE "anchor_topic" (
    "id" UUID NOT NULL,
    "network" TEXT NOT NULL,
    "organisation_id" UUID,
    "topic_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "anchor_topic_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "anchor_batch" (
    "id" UUID NOT NULL,
    "anchor_topic_id" UUID NOT NULL,
    "merkle_root" CHAR(64) NOT NULL,
    "event_count" INTEGER NOT NULL,
    "first_event_at" TIMESTAMPTZ(3) NOT NULL,
    "last_event_at" TIMESTAMPTZ(3) NOT NULL,
    "message" TEXT NOT NULL,
    "status" "anchor_batch_status" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "hedera_tx_id" TEXT,
    "sequence_number" BIGINT,
    "consensus_timestamp" TEXT,
    "submitted_at" TIMESTAMPTZ(3),
    "confirmed_at" TIMESTAMPTZ(3),
    "alerted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "anchor_batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event_proof" (
    "event_id" UUID NOT NULL,
    "anchor_batch_id" UUID NOT NULL,
    "leaf_index" INTEGER NOT NULL,
    "proof" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "event_proof_pkey" PRIMARY KEY ("event_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "anchor_topic_network_topic_id_key" ON "anchor_topic"("network", "topic_id");

-- CreateIndex
CREATE INDEX "anchor_batch_status_next_attempt_at_idx" ON "anchor_batch"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "anchor_batch_anchor_topic_id_idx" ON "anchor_batch"("anchor_topic_id");

-- CreateIndex
CREATE UNIQUE INDEX "event_proof_anchor_batch_id_leaf_index_key" ON "event_proof"("anchor_batch_id", "leaf_index");

-- CreateIndex
CREATE INDEX "event_anchor_batch_id_idx" ON "event"("anchor_batch_id");

-- AddForeignKey
ALTER TABLE "event" ADD CONSTRAINT "event_anchor_batch_id_fkey" FOREIGN KEY ("anchor_batch_id") REFERENCES "anchor_batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "anchor_topic" ADD CONSTRAINT "anchor_topic_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "anchor_batch" ADD CONSTRAINT "anchor_batch_anchor_topic_id_fkey" FOREIGN KEY ("anchor_topic_id") REFERENCES "anchor_topic"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_proof" ADD CONSTRAINT "event_proof_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "event"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "event_proof" ADD CONSTRAINT "event_proof_anchor_batch_id_fkey" FOREIGN KEY ("anchor_batch_id") REFERENCES "anchor_batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- --- Rules Prisma can't describe ---------------------------------------------------------------

ALTER TABLE "anchor_topic"
  ADD CONSTRAINT "anchor_topic_network_check" CHECK ("network" IN ('testnet', 'mainnet')),
  ADD CONSTRAINT "anchor_topic_topic_id_check" CHECK ("topic_id" ~ '^[0-9]+\.[0-9]+\.[0-9]+$');

-- One topic per organisation and network, and one platform topic per network.
CREATE UNIQUE INDEX "anchor_topic_one_per_organisation" ON "anchor_topic" ("network", "organisation_id")
  WHERE "organisation_id" IS NOT NULL;
CREATE UNIQUE INDEX "anchor_topic_one_for_platform" ON "anchor_topic" ("network")
  WHERE "organisation_id" IS NULL;

-- Batches refer to topics, so a topic never changes and is never deleted.
CREATE TRIGGER "anchor_topic_append_only" BEFORE UPDATE OR DELETE ON "anchor_topic"
  FOR EACH ROW EXECUTE FUNCTION "reject_change"();
CREATE TRIGGER "anchor_topic_no_truncate" BEFORE TRUNCATE ON "anchor_topic"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_change"();

ALTER TABLE "anchor_batch"
  ADD CONSTRAINT "anchor_batch_merkle_root_check" CHECK ("merkle_root" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "anchor_batch_event_count_check" CHECK ("event_count" > 0),
  ADD CONSTRAINT "anchor_batch_times_check" CHECK ("last_event_at" >= "first_event_at"),
  -- The spec asks for messages under 1,024 bytes, which is also Hedera's single-chunk limit.
  ADD CONSTRAINT "anchor_batch_message_check" CHECK (octet_length("message") < 1024),
  ADD CONSTRAINT "anchor_batch_attempts_check" CHECK ("attempts" >= 0),
  ADD CONSTRAINT "anchor_batch_sequence_number_check"
    CHECK ("sequence_number" IS NULL OR "sequence_number" > 0),
  ADD CONSTRAINT "anchor_batch_consensus_timestamp_check"
    CHECK ("consensus_timestamp" IS NULL OR "consensus_timestamp" ~ '^[0-9]+\.[0-9]{9}$'),
  -- Hedera's answer is kept in full: a submitted or confirmed batch has its transaction and
  -- sequence number, and only a confirmed batch has a consensus time.
  ADD CONSTRAINT "anchor_batch_status_check" CHECK (
    ("status" NOT IN ('submitted', 'confirmed')
      OR ("hedera_tx_id" IS NOT NULL AND "sequence_number" IS NOT NULL AND "submitted_at" IS NOT NULL))
    AND (("status" = 'confirmed') = ("consensus_timestamp" IS NOT NULL AND "confirmed_at" IS NOT NULL))
  );

-- A batch's contents never change, and once it's confirmed nothing about it changes.
CREATE FUNCTION "anchor_batch_rules"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'anchor batches are never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD."status" = 'confirmed' THEN
    RAISE EXCEPTION 'a confirmed anchor batch cannot change' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW."anchor_topic_id", NEW."merkle_root", NEW."event_count", NEW."first_event_at",
      NEW."last_event_at", NEW."message", NEW."created_at")
    IS DISTINCT FROM
     (OLD."anchor_topic_id", OLD."merkle_root", OLD."event_count", OLD."first_event_at",
      OLD."last_event_at", OLD."message", OLD."created_at")
  THEN
    RAISE EXCEPTION 'an anchor batch''s contents cannot change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "anchor_batch_rules" BEFORE UPDATE OR DELETE ON "anchor_batch"
  FOR EACH ROW EXECUTE FUNCTION "anchor_batch_rules"();
CREATE TRIGGER "anchor_batch_no_truncate" BEFORE TRUNCATE ON "anchor_batch"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_change"();

-- When the transaction that creates a batch commits, the batch must hold exactly event_count
-- events, each with a proof.
CREATE FUNCTION "anchor_batch_complete"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM "event" WHERE "anchor_batch_id" = NEW."id") <> NEW."event_count"
    OR (SELECT count(*) FROM "event_proof" WHERE "anchor_batch_id" = NEW."id") <> NEW."event_count"
  THEN
    RAISE EXCEPTION 'anchor batch % does not have exactly % events with proofs', NEW."id", NEW."event_count"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "anchor_batch_complete" AFTER INSERT ON "anchor_batch"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "anchor_batch_complete"();

-- An event can only join a batch posted to its own organisation's topic (or the platform topic,
-- for platform events).
CREATE FUNCTION "event_batch_matches_organisation"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."anchor_batch_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM "anchor_batch" AS "batch"
    JOIN "anchor_topic" AS "topic" ON "topic"."id" = "batch"."anchor_topic_id"
    WHERE "batch"."id" = NEW."anchor_batch_id"
      AND "topic"."organisation_id" IS NOT DISTINCT FROM NEW."organisation_id"
  ) THEN
    RAISE EXCEPTION 'the event belongs to another organisation''s topic'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "event_batch_matches_organisation" BEFORE UPDATE OF "anchor_batch_id" ON "event"
  FOR EACH ROW EXECUTE FUNCTION "event_batch_matches_organisation"();

-- The anchoring job looks for events that aren't in a batch yet, oldest first.
CREATE INDEX "event_unanchored" ON "event" ("organisation_id", "created_at", "id")
  WHERE "anchor_batch_id" IS NULL;

ALTER TABLE "event_proof"
  ADD CONSTRAINT "event_proof_leaf_index_check" CHECK ("leaf_index" >= 0),
  ADD CONSTRAINT "event_proof_proof_check" CHECK (jsonb_typeof("proof") = 'array');

-- A proof is only for an event in the same batch, at a position inside it.
CREATE FUNCTION "event_proof_matches_batch"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "event"
    WHERE "id" = NEW."event_id" AND "anchor_batch_id" = NEW."anchor_batch_id"
  ) THEN
    RAISE EXCEPTION 'the event is not in this anchor batch' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."leaf_index" >= (SELECT "event_count" FROM "anchor_batch" WHERE "id" = NEW."anchor_batch_id")
  THEN
    RAISE EXCEPTION 'the leaf index is outside the batch' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "event_proof_matches_batch" BEFORE INSERT ON "event_proof"
  FOR EACH ROW EXECUTE FUNCTION "event_proof_matches_batch"();
CREATE TRIGGER "event_proof_append_only" BEFORE UPDATE OR DELETE ON "event_proof"
  FOR EACH ROW EXECUTE FUNCTION "reject_change"();
CREATE TRIGGER "event_proof_no_truncate" BEFORE TRUNCATE ON "event_proof"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_change"();
