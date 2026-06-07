/**
 * The single documented, symmetric normalization applied to BOTH sides of the
 * round-trip fidelity check: normalize line endings, strip trailing whitespace
 * per line, and drop trailing blank lines.
 */
export function normalizeForCompare(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n+$/, '')
}
