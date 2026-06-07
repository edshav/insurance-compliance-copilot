/** Order-insensitive structural compare (Zod reorders object keys on parse). */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(obj)
        .sort()
        .map((k) => [k, sortKeys(obj[k])]),
    )
  }
  return value
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value))
}
