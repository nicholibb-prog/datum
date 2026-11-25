#!/usr/bin/env bash
# geo-t2560: the p95 run, measured from the one place the desk measures it.
#
#   p95 = /api/freshness last24h.p95Ms, i.e. the nearest-rank 95th of
#   (our fetch time − when the source made the row available) for rows shown
#   in the last day. A feed's publish stamp is not that moment: the first page
#   we see is a census and counts as backlog, and a story that was already
#   hours old when it appeared on a later poll is measured from the previous
#   poll (or from the stamp, if the stamp is newer than that poll).
#   "Under 5 minutes" = p95Ms < 300000. The slow lane polls every 2 min, so a
#   full cycle of the 127 feeds stays inside that bound.
#
#   usage: ops/datum-p95.sh [seconds] [samples]   default 3600 60
#   out:   ops/p95.log (one TSV line per sample) and a summary on stdout.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=ops/datum-env.sh
. "$HERE/datum-env.sh"
UP="${1:-3600}"
STEP="${2:-60}"
OUT="$HERE/p95.log"
GOAL_MS=300000
[ -f "$OUT" ] || printf 'at\tjson\n' > "$OUT"
end=$(( $(date +%s) + UP ))
while [ "$(date +%s)" -lt "$end" ]; do
  body="$(curl -s -m 5 "http://127.0.0.1:${PORT}/api/freshness")"
  if [ -z "$body" ]; then
    printf '%s\tno-answer\n' "$(date -u +%FT%TZ)" >> "$OUT"
  else
    printf '%s\t%s\n' "$(date -u +%FT%TZ)" "$body" >> "$OUT"
  fi
  sleep "$STEP"
done
node -e '
const fs=require("fs");
const lines=fs.readFileSync(process.argv[1],"utf8").trim().split("\n").slice(1);
const rows=[];
for(const l of lines){const tab=l.indexOf("\t");if(tab<0)continue;const iso=l.slice(0,tab);const rest=l.slice(tab+1);if(rest==="no-answer"){rows.push({iso,bad:true});continue;}try{const j=JSON.parse(rest);const w=j.last24h||j.last30m;rows.push({iso,n:w.n,p95:w.p95Ms,median:w.medianMs,max:w.maxMs});}catch{rows.push({iso,bad:true});}}
const good=rows.filter(r=>!r.bad&&typeof r.p95==="number").map(r=>r.p95).sort((a,b)=>a-b);
const goal=+(process.argv[2]||300000);
const n=good.length;const p=(q)=>n?good[Math.min(n-1,Math.ceil(q*n)-1)]:null;
console.log(JSON.stringify({samples:rows.length,bad:rows.length-n,goalMs:goal,minMs:good[0]??null,medianMs:p(0.5),p95OfP95Ms:p(0.95),maxMs:good[n-1]??null,shareUnderGoal:n?Math.round((good.filter(v=>v<goal).length/n)*1000)/1000:null},null,0));
' "$OUT" "$GOAL_MS"
