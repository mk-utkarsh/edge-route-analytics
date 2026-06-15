export interface Env {
	DB: D1Database;
    LINKS_CACHE: KVNamespace;
    API_SECRET: string;
}

export interface UrlRecord {
	long_url: string;
}