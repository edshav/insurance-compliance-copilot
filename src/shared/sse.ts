// src/shared/sse.ts
// Dumb, generic Server-Sent-Events framing. Single-sourced so the server
// serializer and the client decoder can never disagree on the byte format (the
// same rationale as text-match.ts). Generic over the event name + an opaque JSON
// payload — it knows nothing about StreamEvent (that lives a layer up in
// #/workbench; #/shared must stay dependency-free and downhill of it).

/** Encode one SSE frame: `event: <name>\ndata: <json>\n\n`. */
export function encodeSseFrame(name: string, data: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
}

/** A streaming decoder. Call the returned function with each text chunk; it
 *  buffers partial frames across chunk boundaries and returns the complete
 *  `{ event, data }` frames parsed so far (`data` is the raw JSON string — the
 *  caller JSON.parses + interprets it, and may ignore unknown event names). */
export function createSseDecoder(): (
  chunk: string,
) => Array<{ event: string; data: string }> {
  let buffer = ''
  return (chunk: string) => {
    buffer += chunk
    const frames: Array<{ event: string; data: string }> = []
    let sep = buffer.indexOf('\n\n')
    while (sep !== -1) {
      const block = buffer.slice(0, sep)
      buffer = buffer.slice(sep + 2)
      let event = 'message'
      let data = ''
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) data = line.slice(5).trim()
      }
      if (data !== '') frames.push({ event, data })
      sep = buffer.indexOf('\n\n')
    }
    return frames
  }
}
