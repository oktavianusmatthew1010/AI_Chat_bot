# Agent Console — Change Log & Revert Guide

**Date:** 2026-09-24 · **Branch:** `SPINHQ` · **Live:** v1.44.173 (admin v1.31.23), deployed and verified 2026-09-24 ~12:00 UTC.
**Why:** fixes the root causes found in the agent team's feedback. The strategy is in `docs/agent-console-improvement-plan.md`, which lives only on the server because `docs/` is git-ignored.
**Owner decisions (2026-09-24):** console is the agent workspace, agents may see chats before handover, PDFs allowed → Phase 2 below.

Each fix is its own commit and version tag, so any one of them can be reverted alone.

---

## How to revert any fix

```bash
cd /opt/aics
git revert <commit>              # one fix; for a pair, list both (newest first)
# bump package.json version (and admin/package.json if admin files changed), commit, tag, push
(cd admin && npx next build) && chown -R aics admin/.next   # only if admin/ files changed
npm run build
su - aics -c 'cd /opt/aics && pm2 delete ai-cs-platform && pm2 start ecosystem.config.cjs --only ai-cs-platform && pm2 restart aics-admin && pm2 save'
su - aics -c "pm2 list"          # confirm the version column changed
```

Never use `pm2 restart --update-env` from root. It copies root's stale `OPENAI_API_KEY` into the process and takes the bot down (see CLAUDE.md).

To roll **everything** in this change set back at once, revert newest-first using the version tags:
`git revert --no-edit v1.44.173 v1.44.172 v1.44.171 v1.44.170 v1.44.169 v1.44.168 v1.44.167 v1.44.166 v1.44.165 v1.44.164 v1.44.163 v1.44.162 v1.44.161 v1.44.160 v1.44.159`
(then run the fix 6 SQL below).

No database migrations were added, so reverting never needs a schema rollback. The data-related caveats are listed per fix below.

---

## The fixes

### 1. Multi-line reply box — `v1.44.159` · `73a91e4` · admin only
- **Complaint:** the text box is too limited for long messages.
- **Root cause:** both agent reply boxes (chat window and dock) were single-line `<input>` fields. Enter always sent, and canned responses got squashed onto one line.
- **Change:** a shared `ReplyComposer` in `admin/components/views.tsx`. It's an auto-growing textarea: Enter sends, Shift+Enter adds a new line, it's safe with IME input, it shows a character count, and canned responses are inserted on a new line.
- **Revert:** `git revert 73a91e4`, then an admin build. Fixes 2, 7 and 9 edit the same component. If you revert only this one and git reports a conflict, revert 9 → 7 → 2 first, or re-apply by hand.

### 2. Live updates — `v1.44.160` · `2ab2952`
- **Complaint:** message delays.
- **Root causes:**
  1. The open chat window never refreshed, so a new customer message only appeared after reopening the chat.
  2. Sending gave no instant feedback.
  3. The "assigned to you" push fired only when a chat came out of the queue, not on an immediate assignment.
  4. nginx could buffer the push stream.
- **Change:**
  - The chat window refreshes every 3 s while the tab is visible. It only auto-scrolls when you're already at the bottom.
  - The dock refreshes every 3 s while open (15 s when minimized).
  - A "Sending…" bubble appears instantly.
  - `publish()` now runs on immediate assignment too (`src/pipeline/index.ts` transferToHumans).
  - The push stream sends the `X-Accel-Buffering: no` header (`src/admin/api.ts`).
- **Load:** one conversation fetch every 3 s per open chat window. Revert this fix if the dashboard server struggles.
- **Revert:** `git revert 2ab2952`, then an admin and backend build.

### 3. Timestamps — `v1.44.161` · `f0ed7c4`
- **Complaint:** no timestamps in the Sandbox.
- **Root cause:** the Test console stored times but never showed them, and the dock had none. The widget stamped agent replies with the browser's arrival time. The chat window printed the full date and time on every bubble.
- **Change:**
  - A short time (`2:33 PM` today, `Sep 23, 2:33 PM` otherwise, full time on hover) in the Test console, dock and chat window.
  - `/chatbot/agent-replies` now returns `createdAt`, and the widget uses it.
- **Revert:** `git revert f0ed7c4`, then an admin and backend build.

### 4. AI handoff summary in the console — `v1.44.162` · `8d4aa01`
- **Complaint:** agents can't see the AI ↔ member context before handover.
- **Root cause:** the AI's handoff summary (reason, next step, pending issues, draft) went **only** to LiveChat, as an agents-only note. Telegram handoffs got nothing.
- **Change:**
  - That context is now also saved in `handoff_audit.payload` (keys `nextStep`, `openIssues`, `draft`, `identityStatus`).
  - `conversationDetail` returns it, and it's pinned at the top of the chat (in the side panel on wide screens).
  - AI and human-agent bubbles now look different: 🤖 white vs 👤 indigo.
  - The Traffic view's agent redaction is **unchanged**.
- **Tests:** also adds the `queue.test.ts` check for fix 2's immediate-assignment push. That check had been missed in fix 2's own commit.
- **Revert:** `git revert 8d4aa01`, then an admin and backend build. The extra payload keys in rows already written are harmless and ignored by the old code.

### 5. End Chat really ends the chat — `v1.44.163` · `a2cc4d0`
- **Complaint:** two platforms out of sync.
- **Root cause:** "End Chat" / "Mark as Closed" only set `state='closed'` in our database. The chat stayed open in LiveChat.
- **Change:** `closeConversation` (`src/admin/reports.ts`) also calls LiveChat `deactivate_chat`. It's best-effort and skips Telegram and sandbox chats. The confirmation text was updated.
- **Revert:** `git revert a2cc4d0`, then a backend build (the confirm text is in admin).

### 6. Viewing attachments + Telegram token leak — `v1.44.164` · `821a53b`, plus follow-up `v1.44.168` · `6ca2622`
- **Complaint:** difficulty viewing attachments.
- **Root causes:**
  - **Security:** Telegram photos were saved as `api.telegram.org/file/bot<TOKEN>/…` links. The **bot token** sat in the database and was sent to the agent's browser. The links also expire after about 1 h (confirmed 404 live).
  - Customer files that weren't images (PDFs) were dropped.
  - The dock showed no attachments.
  - The AI's own screenshots weren't recorded anywhere.
- **Change:**
  - Telegram photos are now downloaded when they arrive and stored as a `data:` image (10 MB cap).
  - The console never passes a Telegram link to the browser.
  - A new authenticated route serves embedded images and the AI's screenshots: `GET /admin/api/markets/:m/conversation/:id/attachment/:messageId/:index`. It uses the same access rule as the conversation view. Non-image files download instead of rendering, with `nosniff` set.
  - PDFs and other files are stored for the agent and never passed to the AI's image reader. A file-only message is stored with no AI reply.
  - The AI's screenshots are recorded on the bot reply they came with, as `kb-media:<id>` references.
  - The dock shows attachments.
  - `6ca2622` restores plain `http://` links, which the first version wrongly hid.
- **One-time data change (not revertible, nothing lost):** the token was removed from the 4 stored rows (message ids 6500, 7397, 7419, 7449). It was replaced with `bot[redacted]`. Those links were already expired.
- **Revert:** `git revert 6ca2622 821a53b` (both, newest first), then an admin and backend build. After reverting, run this so the old UI doesn't show broken images for AI screenshots:
  ```sql
  UPDATE messages SET attachment_meta = (
    SELECT jsonb_agg(a) FROM jsonb_array_elements(attachment_meta) a WHERE a->>'url' NOT LIKE 'kb-media:%')
   WHERE attachment_meta::text LIKE '%kb-media:%';
  ```
  ⚠️ Reverting brings back the token-in-database behaviour for new Telegram photos.
- **Recommended regardless:** the Telegram bot token was exposed in the database and in agents' browsers, so **rotate it** in BotFather and update the brand config.

### 7. Agents can send images — `v1.44.165` · `7f99396`
- **Complaint:** agents can't send attachments.
- **Change:**
  - The reply box gets a 📎 button, drag-and-drop, and paste-a-screenshot.
  - A new route, `POST …/conversation/:id/reply-attachment`, with the same permissions as a text reply.
  - It sends through LiveChat's upload + file event, or Telegram's `sendPhoto`.
  - It's stored on the agent message and pauses the AI like a text reply.
  - **Guard:** images only (PNG/JPG/GIF/WEBP), max 10 MB, and filenames are cleaned. A PDF or a larger file gets a clear error message.
  - The LiveChat test mock (`scripts/simulate-livechat-server.ts`) now accepts `upload_file`.
- **Revert:** `git revert 7f99396`, then an admin and backend build.

### 8. LiveChat-typed agent messages — `v1.44.166` · `2868830`, plus hardening `v1.44.169` · `b1a6a9b`
- **Complaint:** two platforms out of sync, and a confusing transcript.
- **Root cause:** RTM only skipped the bot's own messages. Anything a human agent typed in LiveChat's own UI was stored as **customer**, and could even get an AI reply.
- **Change:**
  - An RTM message whose author is an email address is stored as role `agent`, `sent_via='livechat-ui'`, and the AI is paused on that chat.
  - Internal agents-only notes are skipped.
  - The rule was verified on live data: in recent chats every customer ID is a UUID and every agent ID is an email.
  - `v1.44.169` only pauses the AI when the message is new. An echo of the bot's own message can never pause the AI.
- **Instant off-switch, no deploy:** add `LIVECHAT_AGENT_AUTHOR_DETECT=false` to `.env`, then re-create the process with the clean-shell command above. Agent messages go back to being stored as customer.
- **Revert:** `git revert v1.44.169 v1.44.166`, then a backend build.
- **Watch for:** `grep "agent-authored message" logs/out.log`. Every match should be a real human agent, never the bot.

### 9. Bigger chat window — `v1.44.167` · `9cc7795` · admin only
- **Complaint:** the chat interface is small.
- **Change:**
  - The chat window goes from ~670 px / 85 % height to ~1150 px / 90 %.
  - On wide screens, a side panel shows channel, identity, status, message count, start time and the AI summary.
  - The dock goes from 300×420 to 360×540 (capped to the screen), with 13 px text and a ⤢ button that opens the full view.
- **Revert:** `git revert 9cc7795`, then an admin build.

---

## Phase 2 (owner decisions 2026-09-24: console is the agent workspace; agents see chats before handover; PDFs allowed)
Live as v1.44.173 / admin v1.31.23.

### 10. Agents see chat content — `v1.44.170` · `1036141`
- **Change:** removes the v1.44.145 agent redaction in Traffic (`src/admin/api.ts` traffic route and `admin/app/page.tsx`). Agents now see message text and can open the full conversation, including the live AI chat.
- **Scope unchanged:** an agent sees only their own chats plus their team's unassigned chats.
- **Revert:** `git revert v1.44.170`, then an admin and backend build. Or, quicker, set `hideContent` back to `role === 'agent'` / `s.role === 'agent'` in those two places.

### 11. Team waiting chats + "Take this chat" — `v1.44.171` · `fddac27`
- **Change:**
  - An agent's Conversations list now also shows their team's open, unassigned handed-off chats. They're listed first with a "Waiting — take it" badge.
  - New `POST …/conversation/:id/claim` ("Take this chat" button, shown when the response's `canClaim` flag is true). It assigns the chat and pauses the AI.
  - If two agents press at once, only one wins. The other gets an error.
- **Revert:** `git revert v1.44.171`, then an admin and backend build.

### 12. One routing system (optional) — `v1.44.172` · `638ae07`
- **Change:**
  - New Settings toggle **"Agents work in this console"** (`console_agent_routing`), **off by default**.
  - When on, a handoff is **not** transferred to a LiveChat human group. The console queue/assignment is the only route, and the bot stays in the LiveChat chat.
  - **Guards:**
    - If nobody on the brand's team is *accepting*, the chat still goes to LiveChat.
    - If a chat hasn't been taken after `console_queue_fallback_minutes` (default 5, 0 = never), it's transferred to LiveChat once. The sweep runs every minute and logs `console queue fallback`, metric `pipeline.console_fallback`.
  - `handoff_audit.payload.routedTo` records `console` or `livechat`.
- **Instant off-switch:** turn the toggle off in Settings. No deploy needed.
- **Revert code:** `git revert v1.44.172`, then an admin and backend build.
- **Status:** left **off**. There have been no real LiveChat handoffs since 2026-08-20, so "no transfer" hasn't been seen on live LiveChat yet. Turn it on, do one real test chat, then keep it on (see below).

### 13. Agents can send PDFs — `v1.44.173` · `4e3b8e2`
- **Change:**
  - `application/pdf` is added to the allowed agent attachments (max 10 MB). The file must start with `%PDF-`.
  - LiveChat uses the same upload path as images. Telegram uses the new `sendDocument`.
- **Revert:** `git revert v1.44.173`, then an admin and backend build.

### Test before keeping "Agents work in this console" on
1. Log in as an agent (e.g. Agent1) and set yourself to *accepting*.
2. Turn the toggle on (Settings → Abilities & safety).
3. Open the brand's LiveChat widget as a customer and type "talk to a human agent".
4. Check that:
   - the chat appears in the agent's Conversations list
   - the chat is **not** offered to agents inside LiveChat
   - a customer message sent after the handoff shows up in the console
   - the agent's reply reaches the customer
5. If any of these fails, turn the toggle off (instant).

## Verification done (2026-09-24)
- **Tests:** 10 new or extended tests cover every fix. The full suite: 274 pass. The 7 failures are the same 7 that also fail without these changes (OTP, bo-kyc, knowledge ×4, receipt-confirm, transport).
- **Live processes:** `ai-cs-platform` 1.44.169 is online with 0 restarts. RTM is connected and `aics-admin` answers 200.
- **Production data:** the Telegram conversation's API output has no Telegram link. Embedded images come back as endpoint links, and the endpoint returns the real bytes (11,597-byte PNG). LiveChat CDN links still pass through. The attachment route without a login returns 401.
- **Bot identity:** the configured `LIVECHAT_AGENT_ID` is the only agent in recent chats, so fix 8 can't mistake the bot for a human. No false `livechat-ui` rows appeared after deploy.

## Not yet verified live (needs a real agent session)
- Sending an image from the console to a real LiveChat and Telegram customer. It's covered by tests with the mock only.
- The "assigned to you" push arriving instantly through nginx.
- The new layout on the agents' actual screens.
