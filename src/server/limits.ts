import { processWide } from './process-wide'

const HOUR = 60 * 60 * 1000

const hits = processWide('rate-limits', () => new Map<string, number[]>())
const pdfHits = processWide('pdf-rate-limits', () => new Map<string, number[]>())

/** Audits allowed per visitor per hour on public endpoints. 0 turns the limit off. */
function perHour(): number {
	const value = Number(process.env.OPENSEO_RATE_LIMIT ?? 60)

	return Number.isFinite(value) && value >= 0 ? value : 60
}

/** PDF downloads allowed per visitor per hour. 0 turns the limit off. */
function pdfPerHour(): number {
	const value = Number(process.env.OPENSEO_PDF_RATE_LIMIT ?? 10)

	return Number.isFinite(value) && value >= 0 ? value : 10
}

/** The visitor's IP as reported by the proxy in front of OpenSEO, or "local". */
export function ipFromHeaders(headers: Headers): string {
	const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim()

	return forwarded || headers.get('x-real-ip') || 'local'
}

export function clientIp(request: Request): string {
	return ipFromHeaders(request.headers)
}

function take(hits: Map<string, number[]>, limit: number, key: string): boolean {
	if (!limit) return true
	const now = Date.now()
	const recent = (hits.get(key) ?? []).filter((t) => now - t < HOUR)
	if (recent.length >= limit) {
		hits.set(key, recent)

		return false
	}
	recent.push(now)
	hits.set(key, recent)

	return true
}

/** Counts a request against the visitor's hourly allowance. Returns false once it's used up. */
export function takeRateLimit(key: string): boolean {
	return take(hits, perHour(), key)
}

/** Same for PDF downloads: their own allowance (`OPENSEO_PDF_RATE_LIMIT`, 10/hour by default). */
export function takePdfRateLimit(key: string): boolean {
	return take(pdfHits, pdfPerHour(), key)
}

/** Heavy work running now, and the work waiting for a turn. */
const slots = processWide('work-slots', () => ({ running: 0, waiting: [] as (() => void)[] }))

function maxConcurrent(): number {
	const value = Number(process.env.OPENSEO_MAX_CONCURRENT ?? 4)

	return Number.isFinite(value) && value > 0 ? value : 4
}

/** Runs heavy work (audits, crawls) a few at a time; the rest wait their turn. */
export async function withSlot<T>(work: () => Promise<T>): Promise<T> {
	if (slots.running >= maxConcurrent()) {
		await new Promise<void>((resolve) => slots.waiting.push(resolve))
	}
	slots.running++
	try {
		return await work()
	} finally {
		slots.running--
		slots.waiting.shift()?.()
	}
}
