#!/usr/bin/env bash
# Measure redirect latency of a deployed (or local) Edge Router link.
#
# Usage:  scripts/measure-latency.sh <short-link-url> [requests]
# Example: scripts/measure-latency.sh https://edge-router.<you>.workers.dev/docs 20
#
# For each request it prints:
#   cache    X-Cache header (MISS on the first request in a region, then HIT)
#   server   time the Worker spent, from its Server-Timing "total" (ms)
#   ttfb     time to first byte seen by curl, including the network trip (ms)
# and a median for the HIT requests at the end. The first request is a warm-up.
set -euo pipefail

url="${1:?usage: $0 <short-link-url> [requests]}"
n="${2:-20}"

curl -s -o /dev/null "$url" # warm-up: fills the edge cache if it was a miss

printf '%-4s %-6s %10s %10s\n' '#' 'cache' 'server_ms' 'ttfb_ms'
for i in $(seq 1 "$n"); do
	out=$(curl -s -o /dev/null -D - -w 'TTFB:%{time_starttransfer}\n' "$url")
	cache=$(printf '%s' "$out" | awk -F': ' 'tolower($1)=="x-cache"{gsub(/\r/,"",$2); print $2}')
	server=$(printf '%s' "$out" | tr ',' '\n' | awk -F'dur=' '/total;dur=/{gsub(/\r/,"",$2); print $2}')
	ttfb=$(printf '%s' "$out" | awk -F: '/^TTFB:/{printf "%.1f", $2*1000}')
	printf '%-4s %-6s %10s %10s\n' "$i" "${cache:--}" "${server:--}" "$ttfb"
done | tee /dev/stderr | awk '
	$2=="HIT" { s[++k]=$3; t[k]=$4 }
	END {
		if (k==0) { print "no HIT responses"; exit }
		n=asort_(s); asort_(t)
		printf "\nmedian over %d HIT requests: server %.1f ms, ttfb %.1f ms\n", k, s[int((k+1)/2)], t[int((k+1)/2)]
	}
	function asort_(a,   i,j,x,m) { m=0; for (i in a) m++
		for (i=2;i<=m;i++) { x=a[i]; for (j=i-1;j>=1 && a[j]>x;j--) a[j+1]=a[j]; a[j+1]=x } return m }
' 2>/dev/null | tail -1
