-- Widget survey ratings were stored under the widget's instance market (PH)
-- instead of the conversation's own market (JavaFX → JAVA, RR Express → RRE),
-- so those markets' Customer Feedback stayed at 0 (UAT QA-ADM-024, 2026-12-07).
-- Re-file every response under its conversation's market.
UPDATE feedback_responses f
   SET market_id = c.market_id
  FROM conversations c
 WHERE c.id = f.conversation_id AND f.market_id <> c.market_id;
