import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import puppeteer from 'puppeteer-core'
import { withSlot } from './limits'
import { processWide } from './process-wide'
import { DATA_DIR } from './store'

/**
 * Printing an audit report to PDF.
 *
 * There is no second layout to keep in sync: headless Chromium opens the public report page
 * (the same one a person sees), the page loads the report from the public JSON endpoint, and
 * Chromium prints it with the page's print stylesheet. Reports never change after they are
 * saved, so the PDF is cached on disk per report and locale.
 */

export const PDF_LOCALES = ['en', 'ru', 'hy'] as const
export type PdfLocale = (typeof PDF_LOCALES)[number]

/** The report path on the public site. English has no locale prefix. */
const REPORT_PATH = '/seo/audit'

/** How long a whole render may take before it is treated as failed (milliseconds). */
const RENDER_TIMEOUT = Number(process.env.OPENSEO_PDF_TIMEOUT) || 30_000

/** The locale from `?locale=`, defaulting to English for anything unknown. */
export function pdfLocale(value: string | null | undefined): PdfLocale {
	const locale = (value ?? '').trim().toLowerCase()

	return PDF_LOCALES.includes(locale as PdfLocale) ? (locale as PdfLocale) : 'en'
}

/** Where the report page lives for this locale: `/ru/...`, `/hy/...`, or no prefix for English. */
export function reportUrl(id: string, locale: PdfLocale): string {
	const origin = (process.env.OPENSEO_PUBLIC_ORIGIN || 'https://proleadly.com').replace(
		/\/+$/,
		''
	)
	const prefix = locale === 'en' ? '' : `/${locale}`

	return `${origin}${prefix}${REPORT_PATH}?report=${encodeURIComponent(id)}`
}

/** The cached PDF for one report and locale. */
export function pdfCachePath(id: string, locale: PdfLocale): string {
	return join(DATA_DIR, 'pdf', `${id}-${locale}.pdf`)
}

/** The PDF already on disk, or null. Cache hits never spend a render slot or a rate limit. */
export async function readPdfCache(id: string, locale: PdfLocale): Promise<Buffer | null> {
	try {
		return await readFile(pdfCachePath(id, locale))
	} catch {
		return null
	}
}

/** Renders running now, so two visitors asking for the same report wait for one Chromium. */
const running = processWide('pdf-renders', () => new Map<string, Promise<Buffer>>())

/**
 * Prints the report page to PDF and caches it. `withSlot` keeps Chromium from crowding out
 * audits, and the whole render is capped at `OPENSEO_PDF_TIMEOUT` (30 s by default). A failed
 * render throws, so the caller answers 502 instead of serving a half-empty file.
 */
export async function renderPdf(id: string, locale: PdfLocale): Promise<Buffer> {
	const path = pdfCachePath(id, locale)
	const inFlight = running.get(path)
	if (inFlight) return inFlight

	const work = withSlot(() => print(id, locale, path)).finally(() => running.delete(path))
	running.set(path, work)

	return work
}

async function print(id: string, locale: PdfLocale, path: string): Promise<Buffer> {
	const executablePath = process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/chromium'
	const deadline = Date.now() + RENDER_TIMEOUT
	const remaining = (): number => Math.max(1_000, deadline - Date.now())

	const browser = await puppeteer.launch({
		executablePath,
		headless: true,
		args: [
			'--no-sandbox',
			'--disable-setuid-sandbox',
			'--disable-dev-shm-usage',
			'--disable-gpu',
			'--no-first-run',
			'--no-default-browser-check'
		]
	})

	try {
		const page = await browser.newPage()
		await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 })
		await page.goto(reportUrl(id, locale), { waitUntil: 'networkidle0', timeout: remaining() })
		// The page fetches the report after mount; print only once the report itself is there.
		await page.waitForSelector('.report-page', { timeout: remaining() })
		await page.waitForFunction(() => !document.querySelector('.audit-loader'), {
			timeout: remaining()
		})

		const body = Buffer.from(
			await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true })
		)

		// Write next to the target and rename, so a reader never opens a half-written PDF.
		await mkdir(dirname(path), { recursive: true })
		const temporary = `${path}.${randomUUID()}.tmp`
		await writeFile(temporary, body)
		await rename(temporary, path)

		return body
	} finally {
		await browser.close().catch(() => {})
	}
}
