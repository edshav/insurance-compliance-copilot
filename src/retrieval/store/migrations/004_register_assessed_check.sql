-- Enforce the assessed ⇒ cited invariant at the DB layer so an accept that
-- would leave status = 'conforms'/'conflict' with zero controlling_citations
-- fails atomically via the UPDATE itself, never committing then throwing on
-- the app-layer Zod parse (see applyAcceptedDiff in register-store.ts).
ALTER TABLE register_rows
  ADD CONSTRAINT register_rows_assessed_requires_citation
  CHECK (status = 'not_assessed' OR jsonb_array_length(controlling_citations) >= 1);
