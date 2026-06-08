CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS chunks (
  chunk_id        text PRIMARY KEY,
  corpus          text NOT NULL,
  instrument      text NOT NULL,
  section         text NOT NULL,
  subsection_path text[] NOT NULL,
  citation        text NOT NULL,
  heading         text,
  context_prefix  text NOT NULL,
  body            text NOT NULL,
  embedding_input text NOT NULL,
  char_count      int  NOT NULL,
  source          jsonb NOT NULL,
  fts             tsvector GENERATED ALWAYS AS
                    (to_tsvector('english', embedding_input)) STORED
);

CREATE INDEX IF NOT EXISTS chunks_fts_idx ON chunks USING gin (fts);
