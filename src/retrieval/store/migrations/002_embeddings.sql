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
