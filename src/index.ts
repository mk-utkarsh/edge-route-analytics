import { Env, UrlRecord } from './types';

// Helper to generate code
const generateShortCode = () => Math.random().toString(36).substring(2, 8);

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);

		if (request.method === 'POST' && url.pathname === '/api/v1/links') { //POST
			const authHeader = request.headers.get('Authorization');
			if (authHeader !== `Bearer ${env.API_SECRET}`) {
				return new Response(JSON.stringify({ error: 'Unauthorized' }), { 
					status: 401, 
					headers: { 'Content-Type': 'application/json' } 
				});
			}

			try {
				const body: { long_url?: string; custom_code?: string } = await request.json();
				if (!body.long_url) {
					return new Response(JSON.stringify({ error: 'Missing long_url' }), { 
						status: 400, 
						headers: { 'Content-Type': 'application/json' } 
					});
				}

				const shortCode = body.custom_code || generateShortCode();
				const stmt = env.DB.prepare('INSERT INTO urls (short_code, long_url) VALUES (?, ?)').bind(shortCode, body.long_url);
				await stmt.run();

				return new Response(JSON.stringify({
					success: true,
					short_url: `${url.origin}/${shortCode}`,
					long_url: body.long_url
				}), { 
					status: 201, 
					headers: { 'Content-Type': 'application/json' } 
				});

			} catch (error: any) {
		
				if (error.message.includes('UNIQUE constraint failed')) { //if custom code alr exists
					return new Response(JSON.stringify({ error: 'Custom code already in use' }), { 
						status: 409, 
						headers: { 'Content-Type': 'application/json' } 
					});
				}
				return new Response(JSON.stringify({ error: 'Bad Request' }), { 
					status: 400, 
					headers: { 'Content-Type': 'application/json' } 
				});
			}
		}

		//GET
		//Implemented KV cache
		if (request.method === 'GET') {
			const shortCode = url.pathname.replace('/', '');

			if (!shortCode || shortCode === 'favicon.ico') {
				return new Response('Edge Router Active.', { status: 200 });
			}

			// CACHE HIT
			let targetUrl = await env.LINKS_CACHE.get(shortCode);

			// MISS
			if (!targetUrl) {
				const stmt = env.DB.prepare('SELECT long_url FROM urls WHERE short_code = ?').bind(shortCode);
				const record = await stmt.first<UrlRecord>();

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

			return Response.redirect(targetUrl, 302);
		}
		// Unsupported methods
		return new Response('Method Not Allowed', { status: 405 });
	},
};