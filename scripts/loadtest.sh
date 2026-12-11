#!/usr/bin/env bash
# Fire N concurrent chats at the local service and measure first-response
# latency from the DB (conversation arrival → generate LLM call completion).
# Run ON the droplet. Uses a fresh batch tag each run.
set -euo pipefail
N="${1:-20}"
SEC=$(grep "^LIVECHAT_WEBHOOK_SECRET_PH=" /opt/aics/.env | cut -d= -f2)
BATCH="LT$(date +%s)"

fire() {
  local i=$1
  python3 - "$SEC" "$BATCH" "$i" <<'PY'
import json,sys,urllib.request
sec,batch,i=sys.argv[1],sys.argv[2],sys.argv[3]
texts=["paano mag deposit gamit gcash?","how do i deposit using gcash?","paano mag withdraw?",
       "what are the withdrawal fees?","paano mag verify ng account?","how long ang withdrawal?"]
t=texts[int(i)%len(texts)]
body=json.dumps({"webhook_id":"lt","secret_key":sec,"action":"incoming_event","organization_id":"o",
  "payload":{"chat_id":f"{batch}-{i}","thread_id":"x",
    "event":{"id":f"{batch}-ev-{i}","type":"message","author_id":"a",
      "created_at":"2026-06-01T00:00:00Z","text":t,"visibility":"all"}}}).encode()
try:
  urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:3000/livechat/webhook/PH",
    data=body,headers={"content-type":"application/json"}),timeout=10)
except Exception as e:
  pass
PY
}

echo "Firing $N concurrent chats (batch $BATCH)..."
START=$(date +%s.%N)
for i in $(seq 1 "$N"); do fire "$i" & done
wait
echo "All $N webhooks ACKed. Waiting for pipelines to finish..."

# Poll until all N have a generate call (or 90s).
for _ in $(seq 1 45); do
  DONE=$(sudo -u aics psql -d aics -tA -c "SELECT count(DISTINCT l.conversation_id) FROM llm_calls l JOIN conversations c ON c.id=l.conversation_id WHERE c.livechat_chat_id LIKE '$BATCH-%' AND l.stage='generate'")
  [ "$DONE" -ge "$N" ] && break
  sleep 2
done
WALL=$(echo "$(date +%s.%N) - $START" | bc)

echo ""
echo "=== Results (batch $BATCH, N=$N) ==="
sudo -u aics psql -d aics -tA -F'|' <<SQL
WITH lat AS (
  SELECT c.livechat_chat_id,
         EXTRACT(EPOCH FROM (MAX(g.created_at) - c.created_at)) AS secs
  FROM conversations c
  JOIN llm_calls g ON g.conversation_id=c.id AND g.stage='generate'
  WHERE c.livechat_chat_id LIKE '$BATCH-%'
  GROUP BY c.livechat_chat_id, c.created_at
)
SELECT 'replies_produced='||count(*) FROM lat
UNION ALL SELECT 'p50_sec='||round(percentile_cont(0.5) WITHIN GROUP (ORDER BY secs)::numeric,2) FROM lat
UNION ALL SELECT 'p95_sec='||round(percentile_cont(0.95) WITHIN GROUP (ORDER BY secs)::numeric,2) FROM lat
UNION ALL SELECT 'max_sec='||round(max(secs)::numeric,2) FROM lat
UNION ALL SELECT 'min_sec='||round(min(secs)::numeric,2) FROM lat;
SQL
echo "wall_clock_all_done_sec=$(printf '%.1f' "$WALL")"
