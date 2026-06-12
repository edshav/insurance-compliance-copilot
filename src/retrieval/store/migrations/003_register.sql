-- The compliance register (M2 HITL-diff slice — the first write). The bundled
-- fixture is the seed (`pnpm run seed:register`, ON CONFLICT DO NOTHING — a
-- re-seed never clobbers an accepted edit); accept/reject mutates register_rows
-- via a before-state-conditioned UPDATE (optimistic concurrency). The slice-4
-- audit table will live beside these and reference (artifact_id, row_id).
CREATE TABLE IF NOT EXISTS register_artifacts (
  artifact_id     text PRIMARY KEY,
  title           text NOT NULL,
  jurisdiction    text NOT NULL,
  version         text NOT NULL,
  synthetic       boolean NOT NULL,
  provenance_note text NOT NULL
);

CREATE TABLE IF NOT EXISTS register_rows (
  artifact_id           text NOT NULL REFERENCES register_artifacts(artifact_id) ON DELETE CASCADE,
  row_id                text NOT NULL,
  position              int  NOT NULL, -- preserves the fixture's display order
  clause_ref            text NOT NULL,
  clause_text           text NOT NULL,
  controlling_citations jsonb NOT NULL, -- CitationPath[]; zod-validated on every load
  status                text NOT NULL CHECK (status IN ('conforms', 'conflict', 'not_assessed')),
  notes                 text,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (artifact_id, row_id)
);
