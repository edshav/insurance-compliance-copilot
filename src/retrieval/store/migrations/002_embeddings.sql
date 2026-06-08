-- vector(1024) is provisionally sized to @cf/baai/bge-m3 (1024-dim), the Phase A
-- default embedder. The embedding model — and therefore this dimension — is NOT
-- locked: it is chosen by the D5 error-analysis bake-off (see DECISIONS.md D11).
-- pgvector fixes the column dimension at INSERT time, so a different-dim winner
-- needs a new 003_*_redim migration + a full re-embed. The `dim` column records
-- each row's actual embedder dimension as a cross-check.
CREATE TABLE IF NOT EXISTS embeddings (
  chunk_id   text NOT NULL REFERENCES chunks(chunk_id) ON DELETE CASCADE,
  embedder   text NOT NULL,
  dim        int  NOT NULL,
  vec        vector(1024) NOT NULL,
  indexed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chunk_id, embedder)
);

CREATE INDEX IF NOT EXISTS embeddings_hnsw_idx
  ON embeddings USING hnsw (vec vector_cosine_ops);
