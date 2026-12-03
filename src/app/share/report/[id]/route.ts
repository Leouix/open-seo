import { getReport, isValidId } from '@server/store'
import type { AuditReport } from '@shared/types'

export const dynamic = 'force-dynamic'

/**
 * GET /share/report/:id?locale=en|ru|hy — shareable bridge for the audit report.
 *
 * Social crawlers (WhatsApp, Telegram, Facebook) don't run JavaScript, so the SPA's
 * client-side meta tags never reach them. This route answers with a server-rendered
 * HTML stub carrying the report's Open Graph tags and immediately redirects people
 * to the SPA page (/seo/audit?report=<id>). It only reads the JSON store: no outbound
 * fetches, no rate-limit involvement.
 *
 * `?locale=` wins over `Accept-Language`, so a link shared as /ru/seo/audit/r/<id>
 * always shows Russian meta tags, even when the crawler asks in English.
 */

type ShareLocale = 'en' | 'ru' | 'hy'

const LOCALES: ShareLocale[] = ['en', 'ru', 'hy']

function escapeHtml(value: string): string {
	return value.replace(/[&<>"']/g, (char) => {
		switch (char) {
			case '&':
				return '&amp;'
			case '<':
				return '&lt;'
			case '>':
				return '&gt;'
			case '"':
				return '&quot;'
			default:
				return '&#39;'
		}
	})
}

/** The locale from the query, or from Accept-Language when the query has none. */
function shareLocale(request: Request): ShareLocale {
	const explicit = new URL(request.url).searchParams.get('locale')?.trim().toLowerCase()
	if (LOCALES.includes(explicit as ShareLocale)) return explicit as ShareLocale

	const first =
		(request.headers.get('accept-language') ?? '').split(',')[0]?.trim().toLowerCase() ?? ''
	if (first.startsWith('ru')) return 'ru'
	if (first.startsWith('hy')) return 'hy'

	return 'en'
}

/** The SPA locale prefix for the person following the link: ru → /ru, hy → /hy, en → none. */
function localePrefix(locale: ShareLocale): string {
	return locale === 'en' ? '' : `/${locale}`
}

/** The public origin, even when the app sits behind a proxy. */
function originOf(request: Request): string {
	const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host')
	if (!host) return new URL(request.url).origin
	const local = host.startsWith('localhost') || host.startsWith('127.')
	const proto = request.headers.get('x-forwarded-proto') ?? (local ? 'http' : 'https')

	return `${proto}://${host}`
}

function dayStamp(iso: string, locale: ShareLocale): string {
	const date = new Date(iso)
	const day = String(date.getUTCDate()).padStart(2, '0')
	const month = String(date.getUTCMonth() + 1).padStart(2, '0')

	return locale === 'en'
		? `${date.getUTCFullYear()}-${month}-${day}`
		: `${day}.${month}.${date.getUTCFullYear()}`
}

/** Title and description on the report's language. */
function ogTexts(report: AuditReport, locale: ShareLocale): { title: string; description: string } {
	const issues = report.checks.filter(
		(check) => check.status === 'fail' || check.status === 'warn'
	).length
	const date = dayStamp(report.createdAt, locale)

	if (locale === 'ru') {
		return {
			title: `SEO-отчёт: ${report.domain} — оценка ${report.grade} (${report.score}/100)`,
			description: `Проверка ${date}. Проблем к исправлению: ${issues}. Бесплатный SEO-аудит сайта от ProLeadly.`
		}
	}
	if (locale === 'hy') {
		return {
			title: `SEO հաշվետվություն՝ ${report.domain} — գնահատական ${report.grade} (${report.score}/100)`,
			description: `Ստուգվել է ${date}։ Ուղղման կարիք ունի ${issues} խնդիր։ Անվճար SEO աուդիտ ProLeadly-ից։`
		}
	}

	return {
		title: `SEO report: ${report.domain} — grade ${report.grade} (${report.score}/100)`,
		description: `Checked ${date}. ${issues} ${issues === 1 ? 'issue' : 'issues'} to fix. Free website SEO audit by ProLeadly.`
	}
}

export async function GET(
	request: Request,
	context: RouteContext<'/share/report/[id]'>
): Promise<Response> {
	const { id } = await context.params
	if (!isValidId(id)) return new Response('Report not found.', { status: 404 })
	const report = await getReport(id)
	if (!report) return new Response('Report not found.', { status: 404 })

	const locale = shareLocale(request)
	const origin = originOf(request)
	const prefix = localePrefix(locale)
	const target = `${origin}${prefix}/seo/audit?report=${encodeURIComponent(id)}`
	const shareUrl = `${origin}${prefix}/seo/audit/r/${encodeURIComponent(id)}`
	const { title, description } = ogTexts(report, locale)
	const ogImage = `${origin}/og-image.png`
	const esc = escapeHtml

	const html = `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta property="og:type" content="website">
<meta property="og:site_name" content="ProLeadly">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(shareUrl)}">
<meta property="og:image" content="${esc(ogImage)}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="0; url=${esc(target)}">
</head>
<body>
<script>location.replace(${JSON.stringify(target)})</script>
<p>Opening the SEO report… <a href="${esc(target)}">Open it here</a>.</p>
</body>
</html>`

	return new Response(html, {
		headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }
	})
}
