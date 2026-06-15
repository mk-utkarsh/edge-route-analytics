[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/mk-utkarsh/edge-route-analytics)


# Edge Route Analytics Engine

A globally distributed, ultra-low latency traffic router and analytics engine built on Cloudflare Workers and Serverless SQLite (D1). 

By executing logic at the edge node closest to the user and leveraging asynchronous database writes, this architecture achieves < 50ms redirect latency globally.

## Architecture

Traditional URL shorteners suffer from database-write bottlenecks. This system solves that by decoupling the user routing path from the database write operations using `ctx.waitUntil()`.

```mermaid
sequenceDiagram
    participant U as User
    participant E as Edge Node (Worker)
    participant D as D1 Database (Serverless)
    
    U->>E: GET /short-link (e.g., from Tokyo)
    E->>D: SELECT long_url FROM urls
    D-->>E: Return long_url
    E-->>U: 302 Redirect (Instant)
    
    Note over E,D: Asynchronous Background Task
    E-)D: INSERT analytics (ctx.waitUntil)
```

## 🚀 Quick Start (Self-Hosted)

### Prerequisites
* A free Cloudflare account
* Node.js & npm installed

### Local Development
1. Clone the repo: `git clone https://github.com/...`
2. Install dependencies: `npm install`
3. Provision the local DB: `npm run build:db` *(You will map this in your package.json)*
4. Start the edge simulator: `npm run dev`



## 🔌 Developer API Reference

The Edge Router supports programmatic link creation via standard HTTP methods. All requests must be authenticated via a Bearer token in the authorization header.

### 1. Create a Short Link

* **Endpoint:** `POST /api/v1/links`
* **Headers:** * `Authorization: Bearer <your_api_key>`
  * `Content-Type: application/json`

#### Request Payload
```json
{
  "long_url": "[https://github.com/cloudflare/workers-sdk](https://github.com/cloudflare/workers-sdk)",
  "custom_code": "workers-repo" 
}

```

*Note: `custom_code` is optional. If omitted, the engine automatically generates a random 6-character alphanumeric string.*

#### Response Payload (`201 Created`)

```json
{
  "success": true,
  "short_url": "[https://yourdomain.com/workers-repo](https://yourdomain.com/workers-repo)",
  "long_url": "[https://github.com/cloudflare/workers-sdk](https://github.com/cloudflare/workers-sdk)",
  "created_at": "2026-06-15T23:26:45Z"
}

```

### 2. Analytics Tracking Telemetry

When a user requests a redirection, the router extracts network edge headers seamlessly. The following data contract dictates what is stored asynchronously:

| Parameter | Source Header | Example Value | Description |
| --- | --- | --- | --- |
| `country` | `cf-ipcountry` | `IN` | ISO-3166-1 Alpha-2 country code |
| `city` | `cf-ipcity` | `Mumbai` | City name resolved at edge node |
| `device_type` | `user-agent` | `Mozilla/5.0...` | Complete client device string |

#### Error States

* **`400 Bad Request`**: Missing required `long_url` parameter or invalid URL formatting.
* **`401 Unauthorized`**: Missing or invalid token inside the `Authorization` header.
* **`409 Conflict`**: The requested `custom_code` is already taken in the D1 database.