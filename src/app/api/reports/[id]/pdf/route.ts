import { hasApiToken } from '@server/api-tokens'
import { clientIp, takePdfRateLimit } from '@server/limits'
import { pdfLocale, readPdfCache, renderPdf } from '@server/pdf'
import { getReport, isValidId } from '@server/store'
import { jsonError } from '@server/stream'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** A file name that survives every filesystem and browser: letters, digits, dot and dash. */
function safeName(value: string): string {
	return value
		.replace(/[^a-zA-Z0-9.-]+/g, '-')
		.replace(/-+/g, '-')
		.replace(/^-|-$/g, '')
}

/**
 * GET /api/reports/:id/pdf?locale=en|ru|hy
 *
 * The same report page a person sees, printed by headless Chromium and cached on disk. The
 * anonymous per-IP allowance is `OPENSEO_PDF_RATE_LIMIT` (10/hour); a valid service token
 * skips it, and so does a PDF that is already cached.
 */
export async function GET(
	request: Request,
	context: RouteContext<'/api/reports/[id]/pdf'>
): Promise<Response> {
	const { id } = await context.params
	if (!isValidId(id)) return jsonError('Report not found.', 404)

	const report = await getReport(id)
	if (!report) return jsonError('Report not found.', 404)

	const locale = pdfLocale(new URL(request.url).searchParams.get('locale'))
	const filename = `proleadly-audit-${safeName(report.domain) || 'site'}-${id}.pdf`
	const headers = {
		'content-type': 'application/pdf',
		'content-disposition': `inline; filename="${filename}"`,
		'cache-control': 'public, max-age=3600'
	}

	const cached = await readPdfCache(id, locale)
	if (cached) {
		return new Response(new Uint8Array(cached), {
			headers: { ...headers, 'content-length': String(cached.length), 'x-cache': 'hit' }
		})
	}

	if (!hasApiToken(request) && !takePdfRateLimit(clientIp(request))) {
		return jsonError('Too many PDF downloads. Try again in an hour.', 429)
	}

	try {
		const body = await renderPdf(id, locale)

		return new Response(new Uint8Array(body), {
			headers: { ...headers, 'content-length': String(body.length), 'x-cache': 'miss' }
		})
	} catch {
		// Never send a half-printed file: the caller can retry, and the cache stays empty.
		return jsonError('The PDF could not be printed. Try again in a minute.', 502)
	}
}
