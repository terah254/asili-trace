-- Rules that Prisma's schema language can't describe. The API enforces the same rules and returns
-- clear errors. These are the backstop if a bug gets past it.

-- --- Users --------------------------------------------------------------------------------------

ALTER TABLE "user"
  ADD CONSTRAINT "user_organisation_check"
    CHECK ("role" = 'admin' OR "organisation_id" IS NOT NULL),
  -- Clerks sign in with a PIN on a registered device. Everyone else uses email and password.
  ADD CONSTRAINT "user_credentials_check"
    CHECK (
      CASE
        WHEN "role" = 'clerk'
          THEN "pin_hash" IS NOT NULL AND "password_hash" IS NULL AND "email" IS NULL
        ELSE "pin_hash" IS NULL AND "password_hash" IS NOT NULL AND "email" IS NOT NULL
      END
    ),
  ADD CONSTRAINT "user_email_lowercase_check" CHECK ("email" = lower("email"));

-- --- Consent ------------------------------------------------------------------------------------

CREATE UNIQUE INDEX "consent_one_active_per_farmer" ON "consent" ("farmer_id")
  WHERE "withdrawn_at" IS NULL;

ALTER TABLE "consent"
  ADD CONSTRAINT "consent_withdrawal_check"
    CHECK (("withdrawn_at" IS NULL) = ("withdrawal_channel" IS NULL)),
  ADD CONSTRAINT "consent_dates_check"
    CHECK ("withdrawn_at" IS NULL OR "withdrawn_at" >= "given_at");

-- Refuses new plots and deliveries for a farmer without active consent. FOR SHARE waits for a
-- withdrawal that's already in progress. PostgreSQL then checks the row again, so a farmer who has
-- just withdrawn no longer matches. Without it, both could succeed at the same moment.
CREATE FUNCTION "require_active_consent"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "consent"
    WHERE "farmer_id" = NEW."farmer_id" AND "withdrawn_at" IS NULL
    FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'farmer % has no active consent', NEW."farmer_id"
      USING ERRCODE = 'check_violation', CONSTRAINT = 'require_active_consent';
  END IF;
  RETURN NEW;
END;
$$;

-- "farmer_id" is included so a record can't be moved to a farmer who hasn't given consent.
CREATE TRIGGER "plot_require_consent" BEFORE INSERT OR UPDATE OF "farmer_id" ON "plot"
  FOR EACH ROW EXECUTE FUNCTION "require_active_consent"();
CREATE TRIGGER "delivery_require_consent" BEFORE INSERT OR UPDATE OF "farmer_id" ON "delivery"
  FOR EACH ROW EXECUTE FUNCTION "require_active_consent"();

-- --- Plots and deliveries -----------------------------------------------------------------------

ALTER TABLE "plot"
  ADD CONSTRAINT "plot_geometry_valid_check"
    CHECK (ST_IsValid("geometry") AND NOT ST_IsEmpty("geometry")),
  -- The value comes first on purpose. PostGIS reads "geometrytype(column) = 'X'" in a constraint as
  -- the type of the whole column, so GIS tools would treat every plot as a point.
  ADD CONSTRAINT "plot_geometry_type_check"
    CHECK (
      CASE
        WHEN "capture_method" = 'point'
          THEN 'ST_Point' = ST_GeometryType("geometry") AND "area_ha" IS NULL
        ELSE 'ST_Polygon' = ST_GeometryType("geometry") AND "area_ha" IS NOT NULL
      END
    ),
  -- A spoofed location must never count as a usable plot.
  ADD CONSTRAINT "plot_mocked_location_check"
    CHECK (NOT "mocked_location" OR "status" = 'rejected');

ALTER TABLE "delivery"
  ADD CONSTRAINT "delivery_weight_check" CHECK ("weight_kg" > 0);

-- --- Append-only tables -------------------------------------------------------------------------

CREATE FUNCTION "reject_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "audit_log_append_only" BEFORE UPDATE OR DELETE ON "audit_log"
  FOR EACH ROW EXECUTE FUNCTION "reject_change"();
CREATE TRIGGER "audit_log_no_truncate" BEFORE TRUNCATE ON "audit_log"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_change"();

-- Consent records point to the exact wording, so it must never change.
CREATE TRIGGER "consent_text_append_only" BEFORE UPDATE OR DELETE ON "consent_text"
  FOR EACH ROW EXECUTE FUNCTION "reject_change"();
CREATE TRIGGER "consent_text_no_truncate" BEFORE TRUNCATE ON "consent_text"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_change"();

CREATE TRIGGER "event_no_delete" BEFORE DELETE ON "event"
  FOR EACH ROW EXECUTE FUNCTION "reject_change"();
CREATE TRIGGER "event_no_truncate" BEFORE TRUNCATE ON "event"
  FOR EACH STATEMENT EXECUTE FUNCTION "reject_change"();

-- Milestone 4 adds events to anchoring batches. The batch can be set once, and nothing else can
-- change except updated_at.
CREATE FUNCTION "allow_only_anchoring"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."anchor_batch_id" IS NULL
    AND NEW."anchor_batch_id" IS NOT NULL
    AND to_jsonb(NEW) - 'anchor_batch_id' - 'updated_at'
      = to_jsonb(OLD) - 'anchor_batch_id' - 'updated_at'
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'event is append-only: only anchor_batch_id can be set, and only once'
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "event_append_only" BEFORE UPDATE ON "event"
  FOR EACH ROW EXECUTE FUNCTION "allow_only_anchoring"();

ALTER TABLE "event"
  ADD CONSTRAINT "event_hash_format_check" CHECK ("event_hash" ~ '^[0-9a-f]{64}$');
