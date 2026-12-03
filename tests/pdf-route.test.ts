import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

vi.hoisted(() => {
	process.env.OPENSEO_DATA_DIR = 'openseo-pdf-route-test-data'
})

vi.mock('@server/pdf', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@server/pdf')>()

	return {
		...actual,
		readPdfCache: vi.fn(async () => null),
		renderPdf: vi.fn(async () => Buffer.from('%PDF-1.7 test'))
	}
})

import { GET } from '../src/app/api/reports/[id]/pdf/route'
import { readPdfCache, renderPdf } from '@server/pdf'
import type { AuditReport } from '@shared/types'

const dataDir = process.env.OPENSEO_DATA_DIR as string
const SERVICE_TOKEN = 'd'.repeat(64)

function report(id: string, domain = 'fernhill.coffee'): AuditReport {
	return {
		id,
		version: 1,
		url: `https://${domain}/`,
		finalUrl: `https://${domain}/`,
		domain,
		createdAt: '2026-12-03T10:00:00.000Z',
		durationMs: 1,
		score: 70,
		grade: 'C',
		categories: [],
		checks: [],
		overview: {},
		source: 'api'
	} as unknown as AuditReport
}

async function writeReport(value: AuditReport): Promise<void> {
	await mkdir(join(dataDir, 'reports'), { recursive: true })
	await writeFile(join(dataDir, 'reports', `${value.id}.json`), JSON.stringify(value))
}

let testIp = '203.0.113.10'
let ipSequence = 10

function request(id: string, query = '', headers: Record<string, string> = {}): Request {
	return new Request(`https://proleadly.com/api/reports/${id}/pdf${query}`, {
		headers: { 'x-forwarded-for': testIp, ...headers }
	})
}

const context = (id: string) => ({ params: Promise.resolve({ id }) }) as never

beforeEach(async () => {
	await rm(dataDir, { recursive: true, force: true })
	// Each test starts from a fresh visitor, because the per-IP counters live for the process.
	testIp = `203.0.113.${++ipSequence}`
	process.env.OPENSEO_PDF_RATE_LIMIT = '1'
	process.env.OPENSEO_API_TOKENS = SERVICE_TOKEN
	vi.mocked(readPdfCache).mockResolvedValue(null)
	vi.mocked(renderPdf).mockClear()
	await writeReport(report('pdf-route-test'))
})

afterEach(async () => {
	await rm(dataDir, { recursive: true, force: true })
	delete process.env.OPENSEO_PDF_RATE_LIMIT
	delete process.env.OPENSEO_API_TOKENS
})

describe('GET /api/reports/:id/pdf', () => {
	it('answers 404 for a missing or invalid report', async () => {
		const missing = await GET(request('missing-id-1'), context('missing-id-1'))
		const invalid = await GET(request('bad!id'), context('bad!id'))

		expect(missing.status).toBe(404)
		expect(invalid.status).toBe(404)
	})

	it('prints the report and marks a fresh render as a miss', async () => {
		const response = await GET(request('pdf-route-test'), context('pdf-route-test'))
		const body = await response.text()

		expect(response.status).toBe(200)
		expect(response.headers.get('content-type')).toBe('application/pdf')
		expect(response.headers.get('content-disposition')).toBe(
			'inline; filename="proleadly-audit-fernhill.coffee-pdf-route-test.pdf"'
		)
		expect(response.headers.get('x-cache')).toBe('miss')
		expect(body).toContain('%PDF-1.7')
		expect(vi.mocked(renderPdf)).toHaveBeenCalledWith('pdf-route-test', 'en')
	})

	it('passes a known locale through and falls back to English', async () => {
		process.env.OPENSEO_PDF_RATE_LIMIT = '5'

		await GET(request('pdf-route-test', '?locale=ru'), context('pdf-route-test'))
		await GET(request('pdf-route-test', '?locale=hy'), context('pdf-route-test'))
		await GET(request('pdf-route-test', '?locale=xx'), context('pdf-route-test'))

		expect(vi.mocked(renderPdf).mock.calls).toEqual([
			['pdf-route-test', 'ru'],
			['pdf-route-test', 'hy'],
			['pdf-route-test', 'en']
		])
	})

	it('serves a cached PDF without rendering or spending the limit', async () => {
		vi.mocked(readPdfCache).mockResolvedValueOnce(Buffer.from('%PDF-1.7 cached'))

		const first = await GET(request('pdf-route-test'), context('pdf-route-test'))

		expect(first.headers.get('x-cache')).toBe('hit')
		expect(await first.text()).toContain('cached')
		expect(vi.mocked(renderPdf)).not.toHaveBeenCalled()

		// The cached answer did not use the single hourly download, so the next one still renders.
		const second = await GET(request('pdf-route-test'), context('pdf-route-test'))

		expect(second.status).toBe(200)
		expect(second.headers.get('x-cache')).toBe('miss')
	})

	it('limits anonymous downloads to OPENSEO_PDF_RATE_LIMIT per hour', async () => {
		expect((await GET(request('pdf-route-test'), context('pdf-route-test'))).status).toBe(200)
		expect((await GET(request('pdf-route-test'), context('pdf-route-test'))).status).toBe(429)
	})

	it('lets a valid service token download beyond the limit', async () => {
		const token = { authorization: `Bearer ${SERVICE_TOKEN}` }

		expect(
			(await GET(request('pdf-route-test', '', token), context('pdf-route-test'))).status
		).toBe(200)
		expect(
			(await GET(request('pdf-route-test', '', token), context('pdf-route-test'))).status
		).toBe(200)
	})

	it('answers 502 instead of a half-printed PDF when the render fails', async () => {
		vi.mocked(renderPdf).mockRejectedValueOnce(new Error('chromium crashed'))

		const response = await GET(request('pdf-route-test'), context('pdf-route-test'))

		expect(response.status).toBe(502)
		expect((await response.json()).error).toMatch(/PDF/)
	})
})
