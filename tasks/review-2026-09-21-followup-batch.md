# Review: second feedback batch (2026-09-21)

Status: **DRAFT — nothing implemented yet.** This is a review document only,
written for you to approve/adjust before any code changes. Not committed to
git. Each section: what you reported, what I found in the live DB + code,
what I'd propose, and how big/risky the change is.

A bonus finding turned up while investigating item 1 — flagged first since
it's the most severe.

---

## 0. BONUS FINDING: raw JSON is leaking into customer-facing replies

Not something you reported, but I hit it while pulling transcripts for item
1. Two live examples, verbatim:

```
[bot] :: {"question":"Could you please confirm the email address linked to the account you want to delete?"}
```
```
[bot] :: {"translation":"Hi po! Aling exact promotion/prize announcement po ito—pwede po ba ninyong i-share ang promo name o yung Facebook post/link kung saan ninyo nakita ang "SUR PRIZE" para maibigay ko po ang tamang claim steps?"}
```

Somewhere a code path is sending a raw `JSON.stringify(...)` object straight
to the customer instead of extracting the actual text field first. I haven't
traced the exact call site yet (didn't want to scope-creep this review doc)
but this should probably be fixed **first and separately**, since it's a
correctness bug that ships broken-looking text to real customers regardless
of any of the 7 items below. Flagging it here so you can tell me whether to
fix it now or fold it into this batch.

---

## 1. Follow-up handling: don't re-ask for info already given

**What you reported:** if a member already gave their username and is still
preparing the receipt/screenshot, the AI should wait or ask only for what's
outstanding — not restart the whole ask.

**What I found (live, conversation 5551):**
```
[customer] i want to retrieve my withdrawal amount
[bot] In order to check the status of your transaction, may I kindly request your username and a screenshot of your transaction receipt/slip for verification? 😊
[customer] i already give my username
[bot] In order to check the status of your transaction, may I kindly request your username and a screenshot of your transaction receipt/slip for verification? 😊   ← identical, ignores "i already give my username"
[customer] shammy
[bot] To review your account, can I request your Username for verification?    ← asks AGAIN, immediately after receiving it
[customer] shamy
[bot] Thanks for reaching out! Let me connect you with a teammate who can help. 🙏
```
Same pattern in conversations 6348 and 9606.

**Root cause (confirmed in code, not just guessed):** the "send username +
screenshot" ask (`runAccountUsernameHandoff` in `src/pipeline/index.ts`) only
tracks the username half, via the existing `identity_status`/`awaiting_id`
state machine. The moment *any* username-shaped text arrives, it immediately
sets `identity_status='awaiting_human'` and hands off — it never checks
whether a screenshot was actually sent, and there is no "partial fulfillment"
concept for the dual ask at all. The screenshot-tracking states that DO exist
(`pending_receipt`, `pending_image_clarify`, both added this week) are a
completely separate mechanism and never talk to `identity_status`.

Separately — and this is what actually produces the *literal* re-ask you
saw above — the double-template wording ("may I kindly request your
username and a screenshot..." then, on the very next turn, "can I request
your Username for verification?") suggests the reply for this ask isn't
reliably reading conversation history before drafting; needs to be traced
further (see "open question" below).

**Proposed fix:**
- Extend the dual ask to actually require BOTH pieces before handing off:
  if a username claim lands but no image has been received yet, acknowledge
  it ("Got it, thanks!") and ask **only** for the screenshot — don't hand
  off yet, and don't repeat the username ask.
- Once the screenshot arrives (as a genuine receipt, or just an image on a
  later turn while this state is active), hand off with both pieces attached.
- **Open question I can't resolve from code alone:** I need to find why the
  SAME already-answered ask gets re-sent verbatim in some cases (conv
  5551's "i already give my username" example above) — that smells like a
  reply-generation path not consulting history for this specific ask, similar
  in spirit to the fix already shipped in v1.44.138 for a different ask. I'd
  trace this as step 1 of implementation, not guess at it here.

**Size:** medium — one new/extended pending-state (or extending
`identity_status` itself with an "awaiting_receipt" sub-state), touching
`runAccountUsernameHandoff` and friends. Needs new e2e tests mirroring
conv 5551's exact sequence.

---

## 2 & 3. Promotion type identification, and handoff for retention/non-FE promos

**What you reported:** the AI struggles to distinguish normal FE promotions
from retention promotions, Birthday Bonus, Lucky Bowling, referral bonuses,
etc.; Codary's promo content should be strengthened; and for retention/non-FE
promos specifically, the AI should hand off rather than guess.

**What I found (live, conversation 9787):**
```
[customer] Meron Poba kayong bonus para sa mga member namay birthday?   ("Do you have a bonus for members with a birthday?")
[bot] [generic 5-item promo list: Daily Free, Cashback, Refer & Earn, Free Balls, Free Spin]
      Maaari ko bang malaman kung aling promosyon ang nais ninyong malaman pa?
[customer] [asks again, verbatim]
[bot] Nasa itaas po yung mga detalye 😊   ("It's above" — deflects again)
```
No birthday bonus was ever acknowledged as existing or not existing — the
AI just recites the standard list both times. Similarly, conversation 5551
shows a customer trying to claim something they call "SUR PRIZE" from a
Facebook event; the AI insists three times it must be "Lucky Drop" (the one
promo it has content for) even after the customer says "this is not lucky
drop" — it has no way to say "I don't recognize that one, let me get you a
human" and instead keeps steering back to its nearest KB match.

**Root cause (confirmed in code):**
- `gate.ts`'s promo-routing keyword lists (`SPECIFIC_PROMO`,
  `NAMED_LINK_FEATURE_RE`) have **zero** mention of "Birthday" (grep: no
  hits anywhere in the file) and **zero** mention of "Bowling" — despite
  "bowling" showing up as a live customer topic (conversations 9939, 9801:
  "wala pa po ba yung prize sa bowling?"). `referral`/`refer` IS recognized.
- There is **no concept anywhere in the schema or pipeline** of "retention /
  targeted promo" vs. "normal FE promo." `sop_chunks` (the Codary-ingested
  table) has no visibility/audience column — nothing distinguishes a promo
  that's on the public promotions page from one that's only ever sent to
  specific players. Grepping "retention" across the codebase finds nothing
  promo-related at all.
- When retrieval can't find the exact named promo, there's nothing stopping
  the LLM from confidently answering from whatever's topically closest
  (`decide.ts`'s auto-send threshold only checks the model's own
  self-reported confidence/grounded flags — nothing checks "is this
  actually the promo they named"). This is exactly the "inaccurate response"
  risk you flagged in item 3.

**Proposed fix — two parts, genuinely different kinds of work:**
- **Content (not code, this is Codary's job, not mine to do from here):**
  add dedicated KB entries for Birthday Bonus and Lucky Bowling if they're
  real, currently-offered promos; and tag every promo chunk with whether
  it's on the public FE promo page or a targeted/retention offer. I can't
  write Codary content — that's your team's system — but the code fix below
  depends on that tag existing.
- **Code:**
  1. Add "birthday" and "bowling" (and any other named promos you confirm
     are real) to the recognized-promo keyword list in `gate.ts`, so they
     get routed to a specific-promo lookup instead of the generic list.
  2. Add a **new deterministic guard**: if the customer names a SPECIFIC
     promo (by name or a keyword above) and retrieval's top hit for it is
     below a real confidence bar, OR the matched content is tagged
     "retention/targeted" (once that tag exists), don't let the AI answer
     — hand off instead of guessing. This directly implements item 3's ask
     and reuses the exact "ask/re-ask/handoff" pattern already shipped
     twice this week (v1.44.140's `pending_image_clarify`) rather than
     inventing a new one.

**Size:** medium-large, and part of it isn't mine to do (Codary content).
I'd want to scope the code half tightly (the keyword list + the new
confidence/tag guard) and treat "which promos actually exist and are they
retention or FE" as information only you/your team can give me — I'd need
a short list from you of the real promo names and which are public vs.
targeted before I can wire the guard correctly.

---

## 4. Unclear "code" should ask, not assume

**What you reported:** a bare message like "code" should get a clarifying
question, not an assumption.

**What I found:** genuinely mixed — in the one live case I could find where
"code" appeared mid-conversation, the AI DID ask a good clarifying question
("Are you asking about a bonus code or referral code?"). So this isn't
broken in general. The gap is narrower and confirmed in code
(`src/pipeline/stages/contextualize.ts:51`): the one mechanism that can ask
a clarifying question, `contextualizeQuery`, explicitly **skips itself
entirely when there's no prior conversation history** —
`if (!history.trim()) return passthrough;`. So a bare "code" as the very
FIRST message of a chat (no history to lean on) has no clarification path
at all and goes straight into intent classification, which (per
`intent.ts`'s system prompt) is primed toward the Secret Code promo
specifically — it could easily guess wrong on an opening message with zero
context (referral code? bonus code? a promo code from a friend? a
verification/OTP code?).

**Proposed fix:** add a narrow, deterministic check before intent
classification: if the customer's message is ONE ambiguous word/phrase from
a short curated list (starting with "code") AND there's no prior history to
disambiguate it, ask a short clarifying question directly (mirroring the
one that already works mid-conversation) instead of handing it to the
classifier cold. Small, low-risk, single-file change.

**Size:** small.

---

## 5. RTP / winning-rate / sarcasm-about-losing intent

**What you reported:** the AI couldn't reliably recognize RTP/winning-rate
questions or sarcastic "I keep losing" complaints.

**What I found (live):** actually working well in the clean cases I pulled —
conversations 7790 and 7798 both got warm, on-topic, correct RTP/luck
explanations, including one that opened with real venting ("Sobrang lugi ko
na naman, parang scam itong site na ito..." — "I'm losing so much again,
this site seems like a scam..."), which got acknowledged with empathy before
the RTP explanation. So the existing handling (`gate.ts`'s `HOW_TO_WIN_RE`/
`WIN_RATE_CONTENT_RE` regex rescue + `generate.ts`'s explicit "don't hand
off, reassure with empathy" instruction) does fire correctly for messages
that explicitly say "RTP"/"win rate"/"how to win."

**Root cause (confirmed in code) — the actual gap:** none of that machinery
has any bucket for **pure sarcasm with no RTP/win keyword at all** — e.g. "I
keep losing, must be rigged" with no follow-up question. There's no intent
in `KNOWN_INTENTS` for this topic at all (it's handled entirely by regex +
prose instructions, not classification), and the one continuation-catcher
that exists (`winFollowUpContinues`) only works if the customer's message
follows the AI's OWN prior loss-reassurance reply — a fresh sarcastic remark
with nothing to continue from isn't caught by anything.

**Proposed fix:** widen the existing regex rescue (`gate.ts`) to also catch
bare sarcasm/frustration-about-losing phrasing even without the words
"RTP"/"win rate" explicitly present (e.g. "rigged", "scam", "sobrang lugi",
"wala talaga akong mapanalunan") — routing it to the SAME honest
luck/RNG-explanation path that already works well, rather than adding a new
path. Low risk since the destination logic is already proven; this is
mostly widening the trigger.

**Size:** small-medium.

---

## 6. Complaint handling: stronger fallback, no silent non-replies

**What you reported:** one complaint scenario got no captured reply at all;
complaints should consistently get the approved Codary complaint templates.

**What I could NOT confirm from the DB alone:** I looked for a live example
of a complaint that produced zero bot reply while the AI was still actively
driving the conversation (not already paused/handed off) and didn't find a
clean match — every "no reply" case I found was AFTER a handoff had already
happened (`ai_paused=true`), which is expected behavior once a human owns
the chat, not a pipeline bug.

**What I did confirm in code:** there is **no dedicated `complaint` intent**
at all in `intent.ts` — dissatisfaction is only used as a retrieval-anchoring
signal (`isEscalation` in `index.ts`), never as a classification outcome, so
there's no guaranteed terminal path for "this is a complaint" the way there
is for e.g. risk categories. And `generateGeneralReply`'s JSON parse failure
mode falls back to an **empty reply** (`generate.ts`) rather than a safe
default — so a complaint that reaches that path and gets a malformed model
response could plausibly produce exactly a "silently nothing" outcome. This
would also explain the raw-JSON-leak bonus finding in section 0 — it's the
same class of "the model's raw/malformed output reaches the customer instead
of being caught."

**I need from you:** if you have the conversation ID, chat ID, or
approximate date/time of the specific "no captured reply" complaint, I can
confirm the exact failure point instead of guessing. Without it, my
proposed fix is necessarily more general:
- Add a real `complaint`/`dissatisfaction` intent bucket instead of leaving
  it as an anchoring-only signal, so it has a guaranteed template/handoff
  path the way risk categories do.
- Fix `generateGeneralReply`'s empty-reply fallback to never send/record
  nothing — fall back to a safe default handoff instead (same "never let a
  parse failure produce silence" principle as the vision/screenshot fix
  from v1.44.140).

**Size:** medium, and would benefit a lot from the specific incident if you
can find it.

---

## 7. Delete/close/unregister/deactivate account intent

**What you reported:** the AI doesn't recognize delete/close/unregister/
deactivate-account wording.

**What I found (live, conversation 6348 — very clean repro):**
```
[customer] I want to delete this account
[bot] In order to check the status of your transaction, may I kindly request your username and a screenshot of your transaction receipt/slip for verification? 😊
[customer] jona1111
[bot] I'm sorry to hear you'd like to leave us. However, to review your account, can I request your Username for verification?   ← re-asks despite already having it, AND despite already having acknowledged "sorry to hear you'd like to leave us"
[customer] thats my username jona11
[bot] Thanks for reaching out! Let me connect you with a teammate who can help. 🙏
```
Also reproduced in Tagalog in the same conversation ("pakidelete ng account
ko") and again in conversation 5551 ("just delete my account",
"pakidelete nalang ng account ko") — always the SAME generic
transaction-receipt-check phrasing, never anything about account deletion
specifically.

**Root cause (confirmed in code):** zero presence anywhere. Not in
`KNOWN_INTENTS` (`intent.ts`), not in `gate.ts`'s keyword lists, not in the
mock classifier. The only hit anywhere in the codebase for "close my
account"-type phrasing is in the mock EMOTION classifier (flags it as
emotionally "critical," alongside "lawyer"/"sue me"), not as an intent. With
no dedicated intent, it's falling into the generic "account-specific, needs
verification" bucket that happens to render transaction-receipt-check
wording (the same bucket item 1's bug lives in) — a double failure: wrong
intent AND the re-ask bug from item 1 on top of it.

**Proposed fix:**
- Add a dedicated `account_deletion` intent (delete/close/unregister/
  deactivate + Tagalog equivalents: "pakidelete", "i-close", "unregister",
  "i-deactivate").
- Route it to a correct templated explanation (what the actual account-
  deletion policy/process is — I'd need the approved wording/steps from
  Codary, since I don't want to invent policy language) instead of the
  transaction-receipt template.
- If deletion genuinely requires human handling (likely, for
  security/compliance), that's fine — but the ACKNOWLEDGMENT and the ask
  should be about account deletion, not "your transaction receipt."

**Size:** small-medium (mostly needs the approved account-deletion
explanation text from you/Codary; the intent + routing is a contained change).

---

## 8. Handoff logic, strengthened generally

**What you reported:** handoff to CS when the AI can't confidently interpret
a screenshot, identify a special/retention promotion, resolve an
account-security case, or handle something needing backend/manual checking.

This is mostly the sum of the items above, not a separate mechanism:
- Screenshots → **already shipped** in v1.44.140 (`pending_image_clarify`,
  ask/re-ask/handoff after 2 unclear images).
- Retention/unidentified promotions → covered by item 2/3's proposed new
  guard above (not yet built).
- Account-security cases → the existing `identity_status`/KYC handoff
  already does this when a match fails; item 1's fix extends it to actually
  wait for BOTH pieces of info first.
- "Needs backend/manual checking" → largely already the existing pattern
  (risk gate, KYC mismatch, receipt-confirmed all hand off already); if you
  have a specific case that fell through, I'd want that example the same
  way I asked for one in item 6.

No new standalone work here beyond finishing items 1-3 and 6 — flagging
that so it isn't accidentally treated as an 8th separate task.

---

## Suggested order, if you approve

1. **Section 0** (raw JSON leak) — separate, fast, no ambiguity, do first.
2. **Item 7** (delete account) — small, high-confidence fix once I have the
   approved policy text.
3. **Item 1** (already-provided info) — medium, needs the history-lookup
   trace first.
4. **Item 4** (bare "code") — small.
5. **Item 5** (RTP/sarcasm) — small-medium.
6. **Items 2/3** (promo identification/retention) — needs your input on
   real promo names + FE-vs-retention tagging before I can build the guard.
7. **Item 6** (complaint fallback) — needs the specific incident if you can
   find it, otherwise I'll do the general hardening only.

Let me know which items to proceed on (all of them, a subset, or a
different order), and answer the two open questions (item 6's incident,
item 2/3's real promo list) where you can — I'll skip straight to
implementation on whatever's unblocked.
