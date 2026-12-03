import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rm } from 'node:fs/promises'

vi.hoisted(() => {
	process.env.OPENSEO_DATA_DIR = 'openseo-audit-route-test-data'
})

const SERVICE_TOKEN = 'c'.repeat(64)

const report = {
	id: 'audit-route-test',
	version: 1 as const,
	url: 'https://example.com/',
	finalUrl: 'https://example.com/',
	domain: 'example.com',
	title: 'Example',
	createdAt: '2026-12-03T10:00:00.000Z',
	durationMs: 120,
	score: 80,
	grade: 'B',
	categories: [],
	checks: [],
	overview: { pages: 1, issues: 0 },
	source: 'api' as const
}

vi.mock('@server/audit', () => ({
	AuditError: class AuditError extends Error {},
	runAudit: vi.fn(async () => report)
}))

vi.mock('@server/admin', () => ({
	isAdminRequest: vi.fn(async (request: Request) => {
		return request.headers.get('authorization') === 'Bearer site-admin'
	})
}))

import { POST } from '../src/app/api/audit/route'
import { isAdminRequest } from '@server/admin'
import { runAudit } from '@server/audit'

const dataDir = process.env.OPENSEO_DATA_DIR as string

function request(ip: string, headers: Record<string, string> = {}): Request {
	return new Request('https://seo.test/api/audit', {
		method: 'POST',
		headers: { 'content-type': 'application/json', 'x-forwarded-for': ip, ...headers },
		body: JSON.stringify({ url: 'https://example.com', stream: false })
	})
}

beforeEach(async () => {
	await rm(dataDir, { recursive: true, force: true })
	process.env.OPENSEO_RATE_LIMIT = '1'
	process.env.OPENSEO_API_TOKENS = SERVICE_TOKEN
	vi.mocked(isAdminRequest).mockClear()
	vi.mocked(runAudit).mockClear()
})

afterEach(async () => {
	await rm(dataDir, { recursive: true, force: true })
	delete process.env.OPENSEO_RATE_LIMIT
	delete process.env.OPENSEO_API_TOKENS
})

describe('POST /api/audit and the anonymous limit', () => {
	it('keeps the hourly limit for a visitor without a token', async () => {
		expect((await POST(request('198.51.100.1'))).status).toBe(200)
		expect((await POST(request('198.51.100.1'))).status).toBe(429)
	})

	it('keeps the limit for a wrong token', async () => {
		const wrong = { authorization: 'Bearer not-a-service-token' }

		expect((await POST(request('198.51.100.2', wrong))).status).toBe(200)
		expect((await POST(request('198.51.100.2', wrong))).status).toBe(429)
	})

	it('does not count a valid service token against the limit', async () => {
		const token = { authorization: `Bearer ${SERVICE_TOKEN}` }

		for (let i = 0; i < 3; i++) {
			expect((await POST(request('198.51.100.3', token))).status).toBe(200)
		}
		expect(vi.mocked(runAudit)).toHaveBeenCalledTimes(3)
		expect(vi.mocked(isAdminRequest)).not.toHaveBeenCalled()
	})

	it('still lets a signed-in admin skip the limit', async () => {
		const admin = { authorization: 'Bearer site-admin' }

		expect((await POST(request('198.51.100.4', admin))).status).toBe(200)
		expect((await POST(request('198.51.100.4', admin))).status).toBe(200)
	})

	it('keeps the limit for a signed-in visitor who is not an admin', async () => {
		const visitor = { authorization: 'Bearer regular-user' }

		expect((await POST(request('198.51.100.5', visitor))).status).toBe(200)
		expect((await POST(request('198.51.100.5', visitor))).status).toBe(429)
	})
})
