-- Placeholder settings, so the plot checks have something to run with. None of these numbers came
-- from a partner or a published source. Every row has confirmed_by_partner = false.

INSERT INTO "config" ("key", "value", "description", "confirmed_by_partner", "updated_at") VALUES
  -- TODO(confirm-with-partner): the smallest realistic plot.
  ('plot.min_area_ha', '0.01',
   'PLACEHOLDER. Polygons smaller than this many hectares are flagged.', false, now()),
  -- TODO(confirm-with-partner): the largest realistic plot for one farmer.
  ('plot.max_area_ha', '20',
   'PLACEHOLDER. Polygons larger than this many hectares are flagged.', false, now()),
  -- TODO(confirm-with-partner): how much overlap is normal between neighbouring plots.
  ('plot.max_overlap_pct', '10',
   'PLACEHOLDER. A polygon is flagged if its overlap with another farmer''s plot is more than this percentage of the smaller plot.',
   false, now()),
  -- TODO(confirm-with-partner): the GPS accuracy that field phones can achieve.
  ('gps.max_accuracy_m', '20',
   'PLACEHOLDER. Captures with a GPS accuracy worse than this many metres are flagged.',
   false, now());

-- TODO(confirm-with-partner): add final English and Swahili wording as new versions once the
-- partner and a data protection adviser have approved it. This draft can't be edited or deleted.
INSERT INTO "consent_text" ("version", "language", "body", "updated_at") VALUES
  ('draft-0-en', 'en',
   'PLACEHOLDER. This is not approved consent wording. Do not use it with real farmers.', now());
