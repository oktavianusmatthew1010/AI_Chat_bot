-- Backfill agent_missed_log.reassigned_to (086) for misses logged before it:
-- the next agent whose agent_chat_log row started within 2 s of the miss (the
-- sweep reassigns in the same pass). Later starts = picked from the queue → NULL.
UPDATE agent_missed_log l SET reassigned_to = (
  SELECT c.agent_id FROM agent_chat_log c
   WHERE c.conversation_id = l.conversation_id AND c.agent_id <> l.agent_id
     AND c.start_at >= l.at - INTERVAL '2 seconds' AND c.start_at <= l.at + INTERVAL '2 seconds'
   ORDER BY c.start_at LIMIT 1)
 WHERE l.reassigned_to IS NULL AND l.conversation_id IS NOT NULL;
