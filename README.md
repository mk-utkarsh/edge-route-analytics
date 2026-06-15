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