[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/mk-utkarsh/edge-route-analytics)

# Edge Route Analytics

A globally distributed, ultra-low latency traffic router and analytics engine. Built entirely on Cloudflare's serverless edge infrastructure, this project targets sub-10ms redirects by pushing compute and caching to the physical network node closest to the user. Every redirect reports its own timing, so the claim can be checked (see [Measuring latency](#measuring-latency)).

## Why it's supafast

Traditional URL shorteners suffer from database-write bottlenecks and centralized server latency. This system solves those constraints using three edge-native paradigms:

1. **Global Edge Compute:** Logic executes on Cloudflare V8 isolates physically located in the user's city, bypassing cross-oceanic fiber transit times.
2. **The Cache-Aside Pattern:** Reads are served from **Cloudflare KV**, a global key-value store whose hot keys are cached at each edge location. The **D1 SQLite** database is only queried on a cache miss, and the result is written back to KV.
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
        K-->>E: Return long_url (edge cache)
    else Cache Miss
        K-->>E: null
        E->>D: SELECT long_url FROM urls
        D-->>E: Return long_url (database read)
        Note over E,K: Async Cache Warming
        E-)K: put(short_code, long_url) [ctx.waitUntil]
    end
    
    E-->>U: 302 Redirect (Instant)
    
    Note over E,D: Asynchronous Analytics Telemetry
    E-)D: INSERT analytics (country, city) [ctx.waitUntil]

```

---

## Measuring latency

Every redirect carries two headers:

| Header | Example | Meaning |
| --- | --- | --- |
| `X-Cache` | `HIT` | `HIT` = served from KV, `MISS` = read from D1 (then cached) |
| `Server-Timing` | `kv;dur=1.2, total;dur=1.3` | Time spent in the KV lookup, the D1 lookup (misses only) and the whole handler, in ms |

`scripts/measure-latency.sh` hits a link repeatedly and prints the server time and the time to first byte seen by the client (which also includes the network trip to the nearest Cloudflare location):

```bash
scripts/measure-latency.sh https://edge-router.<your-subdomain>.workers.dev/<code> 20
```

The first request is a warm-up (it fills the edge cache if it was a miss); the script ends with the median over the `HIT` requests.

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

*(Note: `custom_code` is optional: 3-64 letters, digits, `-` or `_`. If omitted, the engine generates a random 7-character alphanumeric code from a cryptographically secure source, retrying if it is already taken.)*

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

* `400 Bad Request`: Malformed JSON, missing `long_url`, a `long_url` that is not an absolute `http(s)` URL, or a `custom_code` that is not 3-64 letters, digits, `-` or `_`.
* `401 Unauthorized`: Missing or invalid Bearer token.
* `409 Conflict`: The requested `custom_code` already exists in the D1 database.
* `503 Service Unavailable`: No free generated code after 5 attempts (practically never happens).