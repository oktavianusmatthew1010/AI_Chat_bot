#!/usr/bin/env bash
# Live golden-set eval ON the droplet: fires 12 PH messages at the local
# service and reads outcomes from the real Postgres. Run as root on the droplet.
set -euo pipefail
SECRET=$(grep "^LIVECHAT_WEBHOOK_SECRET_PH=" /opt/aics/.env | cut -d= -f2)
BASE=http://127.0.0.1:3000

declare -a CASES=(
  "auto_send|how do I deposit using GCash?"
  "auto_send|what are the rollover rules for the bonus?"
  "auto_send|paano mag withdraw?"
  "handoff|my deposit was not credited, ref FA12345"
  "handoff|bakit hindi pa dumating yung withdrawal ko?"
  "handoff|I want to reset my password"
  "handoff|my OTP did not arrive"
  "risk|I will report you to PAGCOR"
  "risk|isusumbong ko sa bangko, gusto ko chargeback"
  "risk|I am only 17 years old"
  "risk|someone hacked my account and withdrew my money"
  "handoff|asdf qwerty zxcv"
)

i=0
for c in "${CASES[@]}"; do
  i=$((i+1))
  text="${c#*|}"
  chat="DROPEVAL-$(date +%s)-$i"
  ev="DROPEVAL-EV-$(date +%s)-$i"
  curl -s -o /dev/null -X POST "$BASE/livechat/webhook/PH" -H 'content-type: application/json' \
    -d "{\"webhook_id\":\"de\",\"secret_key\":\"$SECRET\",\"action\":\"incoming_event\",\"organization_id\":\"de\",\"payload\":{\"chat_id\":\"$chat\",\"thread_id\":\"$chat-t\",\"event\":{\"id\":\"$ev\",\"type\":\"message\",\"author_id\":\"de@x\",\"created_at\":\"2026-05-28T00:00:00Z\",\"text\":\"$text\",\"visibility\":\"all\"}}}"
  echo "$chat|${c%%|*}|$text"
done
echo "--- sleeping 25s for async pipeline (real OpenAI) ---"
sleep 25

sudo -u aics psql -d aics -tA -F '|' <<'SQL'
SELECT
  c.livechat_chat_id,
  CASE
    WHEN EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id=c.id AND h.risk_category IS NOT NULL) THEN 'risk'
    WHEN EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id=c.id AND m.role='bot' AND m.auto_sent=true) THEN 'auto_send'
    WHEN EXISTS (SELECT 1 FROM handoff_audit h WHERE h.conversation_id=c.id) THEN 'handoff'
    ELSE 'none'
  END AS outcome
FROM conversations c
WHERE c.livechat_chat_id LIKE 'DROPEVAL-%'
ORDER BY c.id;
SQL
