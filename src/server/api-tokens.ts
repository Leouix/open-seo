import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * Service tokens for trusted callers, such as the ProLeadly bot that checks sites every day.
 *
 * They live in `OPENSEO_API_TOKENS` (comma-separated, server-side only) and travel as
 * `Authorization: Bearer <token>`. A request with a valid token is not counted against the
 * per-IP limits; anonymous visitors keep exactly the same limits as before.
 */

function digest(value: string): Buffer {
	return createHash('sha256').update(value).digest()
}

/** The configured tokens, hashed once per call so a stored token never reaches a log. */
function configured(): Buffer[] {
	return (process.env.OPENSEO_API_TOKENS ?? '')
		.split(',')
		.map((value) => value.trim())
		.filter(Boolean)
		.map(digest)
}

/** The bearer token of the request, if it sends one. */
export function bearerToken(headers: Headers): string | null {
	const authorization = headers.get('authorization') ?? ''
	if (!authorization.toLowerCase().startsWith('bearer ')) return null
	const token = authorization.slice('Bearer '.length).trim()

	return token || null
}

/**
 * Whether the request carries one of `OPENSEO_API_TOKENS`.
 *
 * Both sides are hashed to 32 bytes and compared with `timingSafeEqual`, so neither the token
 * value nor its length can be read from how long a comparison takes. Every configured token is
 * compared, too, so the position of a match does not show up in timing either.
 */
export function hasApiToken(request: Request): boolean {
	const token = bearerToken(request.headers)
	if (!token) return false

	const given = digest(token)
	let match = false
	for (const candidate of configured()) {
		if (timingSafeEqual(given, candidate)) match = true
	}

	return match
}
