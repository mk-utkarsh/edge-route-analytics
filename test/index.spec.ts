import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";

const BASE = "https://router.test";
const AUTH = { Authorization: "Bearer test-secret" };

// Same tables as db/schema.sql, created fresh for every test (storage is isolated per test).
beforeEach(async () => {
	await env.DB.batch([
		env.DB.prepare(
			"CREATE TABLE IF NOT EXISTS urls (short_code TEXT PRIMARY KEY, long_url TEXT NOT NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP)",
		),
		env.DB.prepare(
			"CREATE TABLE IF NOT EXISTS analytics (id INTEGER PRIMARY KEY AUTOINCREMENT, short_code TEXT NOT NULL, country TEXT, city TEXT, device_type TEXT, clicked_at DATETIME DEFAULT CURRENT_TIMESTAMP)",
		),
	]);
});

// Calls the worker directly and waits for its ctx.waitUntil() work (cache fill, analytics).
async function call(path: string, init?: RequestInit): Promise<Response> {
	const ctx = createExecutionContext();
	const res = await worker.fetch(new Request(BASE + path, init), env, ctx);
	await waitOnExecutionContext(ctx);
	return res;
}

function createLink(body: unknown, headers: Record<string, string> = AUTH) {
	return call("/api/v1/links", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify(body),
	});
}

describe("health check", () => {
	it("GET / answers without touching the database", async () => {
		const res = await call("/");
		expect(res.status).toBe(200);
		expect(await res.text()).toBe("Edge Router Active.");
	});
});

describe("POST /api/v1/links", () => {
	it("rejects a missing or wrong bearer token with 401", async () => {
		expect((await createLink({ long_url: "https://example.com" }, {})).status).toBe(401);
		expect(
			(await createLink({ long_url: "https://example.com" }, { Authorization: "Bearer nope" })).status,
		).toBe(401);
	});

	it("rejects a body without long_url with 400", async () => {
		expect((await createLink({})).status).toBe(400);
	});

	it("creates a link with a custom code (201)", async () => {
		const res = await createLink({ long_url: "https://example.com/docs", custom_code: "docs" });
		expect(res.status).toBe(201);
		const body = await res.json<{ short_url: string; long_url: string }>();
		expect(body.short_url).toBe(`${BASE}/docs`);
		expect(body.long_url).toBe("https://example.com/docs");
	});

	it("creates a link with a generated code when none is given", async () => {
		const res = await createLink({ long_url: "https://example.com/auto" });
		expect(res.status).toBe(201);
		const { short_url } = await res.json<{ short_url: string }>();
		const code = new URL(short_url).pathname.slice(1);
		expect(code.length).toBeGreaterThan(0);
		const row = await env.DB.prepare("SELECT long_url FROM urls WHERE short_code = ?").bind(code).first();
		expect(row).toEqual({ long_url: "https://example.com/auto" });
	});

	it("rejects malformed JSON with 400", async () => {
		const res = await call("/api/v1/links", {
			method: "POST",
			headers: { "Content-Type": "application/json", ...AUTH },
			body: "{not json",
		});
		expect(res.status).toBe(400);
	});

	it("only shortens absolute http(s) URLs", async () => {
		for (const long_url of ["javascript:alert(1)", "data:text/html,hi", "/relative/path", "not a url"]) {
			expect((await createLink({ long_url })).status).toBe(400);
		}
		expect((await createLink({ long_url: "http://example.com" })).status).toBe(201);
	});

	it("rejects custom codes that are too short or contain odd characters", async () => {
		for (const custom_code of ["ab", "has space", "slash/inside", "x".repeat(65)]) {
			expect((await createLink({ long_url: "https://example.com", custom_code })).status).toBe(400);
		}
	});

	it("generates 7-character alphanumeric codes", async () => {
		const codes = new Set<string>();
		for (let i = 0; i < 20; i++) {
			const res = await createLink({ long_url: `https://example.com/${i}` });
			const code = new URL((await res.json<{ short_url: string }>()).short_url).pathname.slice(1);
			expect(code).toMatch(/^[A-Za-z0-9]{7}$/);
			codes.add(code);
		}
		expect(codes.size).toBe(20);
	});

	it("returns 409 when the custom code is already taken", async () => {
		await createLink({ long_url: "https://example.com/a", custom_code: "taken" });
		const res = await createLink({ long_url: "https://example.com/b", custom_code: "taken" });
		expect(res.status).toBe(409);
	});
});

describe("GET /:code", () => {
	it("returns 404 for an unknown code", async () => {
		expect((await call("/does-not-exist")).status).toBe(404);
	});

	it("redirects (302), warms the cache and records a click on a cache miss", async () => {
		await createLink({ long_url: "https://example.com/target", custom_code: "goto" });

		const res = await call("/goto", { redirect: "manual" });
		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toBe("https://example.com/target");

		expect(await env.LINKS_CACHE.get("goto")).toBe("https://example.com/target");
		const clicks = await env.DB.prepare("SELECT country, city FROM analytics WHERE short_code = ?")
			.bind("goto")
			.all();
		expect(clicks.results).toEqual([{ country: "Local", city: "Local" }]);
	});

	it("serves from the KV cache without reading the database", async () => {
		// Only in KV, not in D1: a redirect proves the cache is read first.
		await env.LINKS_CACHE.put("cached", "https://example.com/from-cache");
		const res = await call("/cached", { redirect: "manual" });
		expect(res.status).toBe(302);
		expect(res.headers.get("Location")).toBe("https://example.com/from-cache");
	});
});

describe("latency headers", () => {
	it("reports MISS with kv and db timings, then HIT with kv timing only", async () => {
		await createLink({ long_url: "https://example.com/t", custom_code: "timed" });

		const miss = await call("/timed", { redirect: "manual" });
		expect(miss.headers.get("X-Cache")).toBe("MISS");
		expect(miss.headers.get("Server-Timing")).toMatch(/^kv;dur=[\d.]+, db;dur=[\d.]+, total;dur=[\d.]+$/);

		const hit = await call("/timed", { redirect: "manual" });
		expect(hit.headers.get("X-Cache")).toBe("HIT");
		expect(hit.headers.get("Server-Timing")).toMatch(/^kv;dur=[\d.]+, total;dur=[\d.]+$/);
	});
});

describe("other methods", () => {
	it("answers 405 to unsupported methods", async () => {
		expect((await call("/anything", { method: "PUT" })).status).toBe(405);
	});
});
