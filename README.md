[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/mk-utkarsh/edge-route-analytics)

# Edge Route Analytics

A globally distributed, ultra-low latency traffic router and analytics engine. Built entirely on Cloudflare's serverless edge infrastructure, this project delivers sub-10ms redirects by pushing compute and caching to the physical network node closest to the user.

## Why it's supafast

Traditional URL shorteners suffer from database-write bottlenecks and centralized server latency. This system solves those constraints using three edge-native paradigms:

1. **Global Edge Compute:** Logic executes on Cloudflare V8 isolates physically located in the user's city, bypassing cross-oceanic fiber transit times.
2. **The Cache-Aside Pattern:** Reads are served from **Cloudflare KV** (in-memory cache) with a latency of ~5ms. The **D1 SQLite** database is only queried on a cache miss.
3. **Asynchronous Telemetry:** Database analytics (logging IP location, device type) and cache warming are offloaded to background threads using `ctx.waitUntil()`. The user receives their `302 Redirect` instantly, before the database even knows they were there.

```mermaid
sequenceDiagram
    participant U as User
    participant E as Cloudflare Edge (Worker)
    participant K as KV Cache (Memory)
    participant D as D1 Database (Serverless)
    
    U->>E: GET /short-code
    E->>K: Read Cache
    
    alt Cache Hit
        K-->>E: Return long_url (~5ms)
    else Cache Miss
        K-->>E: null
        E->>D: SELECT long_url FROM urls
        D-->>E: Return long_url (~50ms)
        Note over E,K: Async Cache Warming
        E-)K: put(short_code, long_url) [ctx.waitUntil]
    end
    
    E-->>U: 302 Redirect (Instant)
    
    Note over E,D: Asynchronous Analytics Telemetry
    E-)D: INSERT analytics (country, city) [ctx.waitUntil]

```

---

## 🚀 Quick Start (Self-Hosted)

Because this architecture relies on Cloudflare's managed edge, you do not run a traditional server locally. The fastest way to get your own instance running globally is the 1-Click Deploy.

### Option A: The 1-Click Deploy (Recommended)

Click the "Deploy to Cloudflare Workers" button at the top of this README. Cloudflare will automatically fork this repository, bundle the TypeScript, and deploy it to your global edge network.

### Option B: Local CLI Provisioning

If you prefer to provision the infrastructure manually via your terminal:

1. **Clone the repo and install dependencies:**
`git clone https://github.com/mk-utkarsh/edge-route-analytics.git`
`npm install`
2. **Provision the Database and Cache:**
`npx wrangler d1 create router-db`
`npx wrangler kv:namespace create "LINKS_CACHE"`
3. **Link your Infrastructure:**
Copy the output IDs from the commands above and paste them into your `wrangler.jsonc` file under the respective bindings.
4. **Deploy to the Edge:**
`npx wrangler deploy`
5. **Secure your API:**
`npx wrangler secret put API_SECRET`

---

## Developer API Reference

Once deployed, you can programmatically generate links by interacting with your live Edge Worker URL. All requests must be authenticated via a Bearer token matching your `API_SECRET`.

### Create a Short Link

* **Endpoint:** `POST /api/v1/links`
* **Headers:**
* `Authorization: Bearer <your_api_secret>`
* `Content-Type: application/json`



**Request Payload:**

```json
{
  "long_url": "https://github.com/cloudflare/workers-sdk",
  "custom_code": "workers-repo" 
}

```

*(Note: `custom_code` is optional. If omitted, the engine generates a random 6-character string).*

**Response Payload (`201 Created`):**

```json
{
  "success": true,
  "short_url": "https://router.yourdomain.workers.dev/workers-repo",
  "long_url": "https://github.com/cloudflare/workers-sdk"
}

```

### Analytics Tracking Telemetry

When a user requests a redirection, the router extracts network edge headers seamlessly. The following data contract dictates what is stored asynchronously:

| Parameter | Source Header | Example Value | Description |
| --- | --- | --- | --- |
| `country` | `cf-ipcountry` | `IN` | ISO-3166-1 Alpha-2 country code |
| `city` | `cf-ipcity` | `Lucknow` | City name resolved at edge node |
| `device_type` | `user-agent` | `Mozilla/5.0...` | Complete client device string |


### HTTP Error States

* `400 Bad Request`: Missing `long_url` payload.
* `401 Unauthorized`: Missing or invalid Bearer token.
* `409 Conflict`: The requested `custom_code` already exists in the D1 database.