import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bearerToken, hasApiToken } from '@server/api-tokens'

const TOKEN = 'a'.repeat(64)
const OTHER = 'b'.repeat(64)

function request(headers: Record<string, string> = {}): Request {
	return new Request('https://seo.test/api/audit', { method: 'POST', headers })
}

beforeEach(() => {
	process.env.OPENSEO_API_TOKENS = `${TOKEN}, ${OTHER}`
})

afterEach(() => {
	delete process.env.OPENSEO_API_TOKENS
})

describe('bearerToken', () => {
	it('reads the token from a Bearer header, in any case', () => {
		expect(bearerToken(new Headers({ authorization: `Bearer ${TOKEN}` }))).toBe(TOKEN)
		expect(bearerToken(new Headers({ authorization: `bearer ${TOKEN}` }))).toBe(TOKEN)
	})

	it('ignores other schemes and empty values', () => {
		expect(bearerToken(new Headers({ authorization: `Basic ${TOKEN}` }))).toBeNull()
		expect(bearerToken(new Headers({ authorization: 'Bearer   ' }))).toBeNull()
		expect(bearerToken(new Headers())).toBeNull()
	})
})

describe('hasApiToken', () => {
	it('accepts any configured token, including ones after the first', () => {
		expect(hasApiToken(request({ authorization: `Bearer ${TOKEN}` }))).toBe(true)
		expect(hasApiToken(request({ authorization: `Bearer ${OTHER}` }))).toBe(true)
	})

	it('refuses a wrong token, a prefix and a longer value', () => {
		expect(hasApiToken(request({ authorization: 'Bearer wrong' }))).toBe(false)
		expect(hasApiToken(request({ authorization: `Bearer ${TOKEN.slice(0, 32)}` }))).toBe(false)
		expect(hasApiToken(request({ authorization: `Bearer ${TOKEN}extra` }))).toBe(false)
	})

	it('refuses everything when no tokens are configured', () => {
		delete process.env.OPENSEO_API_TOKENS

		expect(hasApiToken(request({ authorization: `Bearer ${TOKEN}` }))).toBe(false)
	})

	it('refuses an anonymous request', () => {
		expect(hasApiToken(request())).toBe(false)
	})

	it('does not read tokens from the cookie', () => {
		expect(hasApiToken(request({ cookie: `pl_token=${TOKEN}` }))).toBe(false)
	})
})
