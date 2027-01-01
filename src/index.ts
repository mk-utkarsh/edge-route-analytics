import { Env, UrlRecord } from './types';

const CODE_ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const CODE_LENGTH = 7; // 62^7 ≈ 3.5 trillion possible codes
const MAX_CODE_ATTEMPTS = 5;
const CUSTOM_CODE_PATTERN = /^[A-Za-z0-9_-]{3,64}$/;

// Random short code from a cryptographically secure source (Math.random is guessable).
// Rejection sampling: bytes >= 248 are skipped so every character is equally likely.
const generateShortCode = (): string => {
	let code = '';
	while (code.length < CODE_LENGTH) {
		for (const byte of crypto.getRandomValues(new Uint8Array(CODE_LENGTH * 2))) {
			if (byte < 248 && code.length < CODE_LENGTH) code += CODE_ALPHABET[byte % 62];
		}
	}
	return code;
};

// Only absolute http(s) URLs may be shortened (no javascript:, data:, etc.).
const isHttpUrl = (value: string): boolean => {
	try {
		const { protocol } = new URL(value);
		return protocol === 'http:' || protocol === 'https:';
	} catch {
		return false;
	}
};

const isUniqueViolation = (error: unknown): boolean =>
	error instanceof Error && error.message.includes('UNIQUE constraint failed');

const json = (body: unknown, status: number): Response =>
	new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);

		if (request.method === 'POST' && url.pathname === '/api/v1/links') { //POST
			const authHeader = request.headers.get('Authorization');
			if (authHeader !== `Bearer ${env.API_SECRET}`) {
				return json({ error: 'Unauthorized' }, 401);
			}

			let body: { long_url?: unknown; custom_code?: unknown };
			try {
				body = await request.json();
			} catch {
				return json({ error: 'Bad Request' }, 400);
			}

			if (typeof body.long_url !== 'string' || !body.long_url) {
				return json({ error: 'Missing long_url' }, 400);
			}
			if (!isHttpUrl(body.long_url)) {
				return json({ error: 'long_url must be an absolute http(s) URL' }, 400);
			}
			const longUrl = body.long_url;

			// Custom code: insert once; a clash is the caller's problem (409).
			if (body.custom_code !== undefined) {
				if (typeof body.custom_code !== 'string' || !CUSTOM_CODE_PATTERN.test(body.custom_code)) {
					return json({ error: 'custom_code must be 3-64 characters: letters, digits, - or _' }, 400);
				}
				try {
					await env.DB.prepare('INSERT INTO urls (short_code, long_url) VALUES (?, ?)').bind(body.custom_code, longUrl).run();
				} catch (error) {
					if (isUniqueViolation(error)) return json({ error: 'Custom code already in use' }, 409);
					throw error;
				}
				return json({ success: true, short_url: `${url.origin}/${body.custom_code}`, long_url: longUrl }, 201);
			}

			// Generated code: a clash is astronomically rare, but retry instead of failing.
			for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt++) {
				const shortCode = generateShortCode();
				try {
					await env.DB.prepare('INSERT INTO urls (short_code, long_url) VALUES (?, ?)').bind(shortCode, longUrl).run();
					return json({ success: true, short_url: `${url.origin}/${shortCode}`, long_url: longUrl }, 201);
				} catch (error) {
					if (!isUniqueViolation(error)) throw error;
				}
			}
			return json({ error: 'Could not allocate a short code, try again' }, 503);
		}

		//GET
		//Implemented KV cache
		if (request.method === 'GET') {
			const shortCode = url.pathname.replace('/', '');

			if (!shortCode || shortCode === 'favicon.ico') {
				return new Response('Edge Router Active.', { status: 200 });
			}

			// Time each storage lookup so every redirect reports where its time went
			// (Server-Timing header). Workers' clock advances across I/O, so these
			// measure real KV / D1 latency.
			const started = performance.now();

			// CACHE HIT
			let targetUrl = await env.LINKS_CACHE.get(shortCode);
			const kvMs = performance.now() - started;
			let dbMs: number | null = null;

			// MISS
			if (!targetUrl) {
				const dbStarted = performance.now();
				const stmt = env.DB.prepare('SELECT long_url FROM urls WHERE short_code = ?').bind(shortCode);
				const record = await stmt.first<UrlRecord>();
				dbMs = performance.now() - dbStarted;

				if (!record) {
					return new Response('URL Not Found', { status: 404 });
				}
				
				targetUrl = record.long_url;

				// Async write
				ctx.waitUntil(env.LINKS_CACHE.put(shortCode, targetUrl, { expirationTtl: 86400 })); //TTL
			}

			const country = request.headers.get('cf-ipcountry') || 'Local';
			const city = request.headers.get('cf-ipcity') || 'Local';
			const userAgent = request.headers.get('user-agent') || 'Unknown';

			const analyticsStmt = env.DB.prepare(
				'INSERT INTO analytics (short_code, country, city, device_type) VALUES (?, ?, ?, ?)'
			).bind(shortCode, country, city, userAgent);
			
			ctx.waitUntil(analyticsStmt.run());

			const timing = [`kv;dur=${kvMs.toFixed(1)}`];
			if (dbMs !== null) timing.push(`db;dur=${dbMs.toFixed(1)}`);
			timing.push(`total;dur=${(performance.now() - started).toFixed(1)}`);

			return new Response(null, {
				status: 302,
				headers: {
					Location: targetUrl,
					'X-Cache': dbMs === null ? 'HIT' : 'MISS',
					'Server-Timing': timing.join(', '),
				},
			});
		}
		// Unsupported methods
		return new Response('Method Not Allowed', { status: 405 });
	},
};