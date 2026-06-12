-- Append-only audit trail of HITL diff decisions (D6, killer-action step 6).
-- The decided ClauseDiff is stored whole as jsonb (zod-validated on read).
-- FK'd only to register_artifacts: a row mutation/removal must never rewrite or
-- cascade away history (row_id is a plain column, no composite FK to
-- register_rows). App code never UPDATEs or DELETEs a row here.
CREATE TABLE IF NOT EXISTS audit_records (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artifact_id text NOT NULL REFERENCES register_artifacts(artifact_id) ON DELETE CASCADE,
  row_id      text NOT NULL,
  decision    text NOT NULL CHECK (decision IN ('accept', 'reject')),
  applied     boolean NOT NULL,            -- true iff the register was mutated
  actor       text,                        -- reserved auth hook (M3); inserted NULL, unprojected
  diff        jsonb NOT NULL,              -- the full ClauseDiff; zod-validated on read
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Covers the only read: one row's trail, newest first (created_at DESC is the
-- sole ordering contract).
CREATE INDEX IF NOT EXISTS audit_records_row_idx
  ON audit_records (artifact_id, row_id, created_at DESC);
