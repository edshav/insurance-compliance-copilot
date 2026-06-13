import { describe, expect, it } from 'vitest'
import { NoopSpanExporter, resolveTelemetryConfig } from './instrument'

describe('resolveTelemetryConfig', () => {
  it('returns the Langfuse OTLP exporter when creds are present', () => {
    const cfg = resolveTelemetryConfig(
      {
        LANGFUSE_PUBLIC_KEY: 'pk-lf-1',
        LANGFUSE_SECRET_KEY: 'sk-lf-2',
        LANGFUSE_BASE_URL: 'https://cloud.langfuse.com',
      },
      'fetch',
    )
    const exp = cfg.exporter as { url: string; headers: Record<string, string> }
    expect(exp.url).toBe('https://cloud.langfuse.com/api/public/otel/v1/traces')
    expect(exp.headers.Authorization).toBe(`Basic ${btoa('pk-lf-1:sk-lf-2')}`)
    expect(exp.headers['x-langfuse-ingestion-version']).toBe('4')
    expect(cfg.service.name).toBe('insurance-compliance-copilot')
  })

  it('defaults the base url when unset', () => {
    const cfg = resolveTelemetryConfig(
      { LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk' },
      'fetch',
    )
    const exp = cfg.exporter as { url: string }
    expect(exp.url).toBe('https://cloud.langfuse.com/api/public/otel/v1/traces')
  })

  it('falls back to a no-op exporter when creds are absent', () => {
    const cfg = resolveTelemetryConfig({}, 'fetch')
    expect(cfg.exporter).toBeInstanceOf(NoopSpanExporter)
  })

  it('NoopSpanExporter reports export success and resolves shutdown', async () => {
    const exp = new NoopSpanExporter()
    let code: number | undefined
    exp.export([], (r) => {
      code = r.code
    })
    expect(code).toBe(0) // ExportResultCode.SUCCESS
    await expect(exp.shutdown()).resolves.toBeUndefined()
    await expect(exp.forceFlush()).resolves.toBeUndefined()
  })
})
