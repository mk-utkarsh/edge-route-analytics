import { Env, UrlRecord } from './types';

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const shortCode = url.pathname.replace('/', '');

		// base route handling
		if (!shortCode || shortCode === 'favicon.ico') {
			return new Response('Edge Router Active.', { status: 200 });
		}

		// db lookup
		const stmt = env.DB.prepare('SELECT long_url FROM urls WHERE short_code = ?').bind(shortCode);
		const record = await stmt.first<UrlRecord>();

		if (!record) {
			return new Response('URL Not Found', { status: 404 });
		}

		// Extract Analytics Data (got from CF)
		const country = request.headers.get('cf-ipcountry') || 'Local';
		const city = request.headers.get('cf-ipcity') || 'Local';
		const userAgent = request.headers.get('user-agent') || 'Unknown';

		const analyticsStmt = env.DB.prepare(
			'INSERT INTO analytics (short_code, country, city, device_type) VALUES (?, ?, ?, ?)'
		).bind(shortCode, country, city, userAgent);
		
		ctx.waitUntil(analyticsStmt.run());

		// redirect
		return Response.redirect(record.long_url, 302);
	},
};