/** Build the `/llms.txt` body — a machine-readable guide for AI systems, per the
 *  llmstxt.org convention (an H1 title, a one-line blockquote summary, then
 *  link sections). It points LLMs at the live app, the MCP endpoint, and the
 *  canonical docs so they can accurately understand and cite the project.
 *
 *  Pure string builder; the `/llms.txt` route wraps it in a `text/plain`
 *  `Response`. */
export interface LlmsTxtInput {
  /** Product name (the H1). */
  title: string
  /** One-line summary (the blockquote). */
  description: string
  /** Absolute origin of the live deployment (no trailing slash). */
  siteUrl: string
  /** Public source repository base URL (no trailing slash). */
  repoUrl: string
}

export function llmsTxt({
  title,
  description,
  siteUrl,
  repoUrl,
}: LlmsTxtInput): string {
  const doc = `${repoUrl}/blob/main`
  return `# ${title}

> ${description}

A portfolio project: a citation-grounded RAG + evals backend over public-domain California insurance claims-handling law (Insurance Code §790.03 and 10 CCR §2695), plus an agent-native human-in-the-loop review workbench. Every answer is grounded in cited statute/regulation passages, and the system refuses when retrieval does not support one. This is a demonstration, not legal advice.

## Application
- [Workbench](${siteUrl}): the live answer-card and human-in-the-loop diff workbench.
- [MCP endpoint](${siteUrl}/api/mcp): four read/propose tools (ask_compliance_question, get_compliance_register, propose_clause_fix, get_audit_trail) over Streamable HTTP — it reads and proposes, but never writes.

## Documentation
- [README](${doc}/README.md): overview, the core workflow, and roadmap.
- [Architecture](${doc}/docs/architecture.md): the four layers — retrieval, evals, agent/copilot UI, observability.
- [Decisions](${doc}/DECISIONS.md): the architecture and framework decision log.
- [Evals](${doc}/docs/evals.md): golden-set, faithfulness, and citation-accuracy methodology.
- [Demo](${doc}/docs/demo.md): the core loop running on the live deployment.

## Notes
- Corpus: California claims-handling law, public domain under the edicts-of-government doctrine.
- Not legal advice.
`
}
