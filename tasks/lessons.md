# Lessons — ai-cs-platform

Capture every correction from the user as a durable rule. Format:

```
## L-NNN  YYYY-MM-DD  <short title>
**Trigger:** what I did wrong / what the user corrected.
**Rule:** what I do from now on.
**Why:** the reason (often a past incident or a constraint).
```

---

(No lessons yet — appended as they are learned.)

## L-001  2026-06-01  z.coerce.boolean() inverts safety flags
**Trigger:** Set `LIVECHAT_ACCEPT_CHATS=false` on the droplet; the bot
logged "accepting_chats (LIVE)" and began pulling real customer chats —
the exact opposite of the flag. `z.coerce.boolean()` uses JS `Boolean()`,
and `Boolean("false") === true`. Any non-empty string becomes true.
**Rule:** NEVER use `z.coerce.boolean()` for env flags. Use the `zBool`
preprocessor in src/config/env.ts that only treats true/1/yes/on as true.
Covered by tests/unit/env-bool.test.ts. This affected LLM_MOCK and
BO_MOCK too (masked because NODE_ENV=test forces mock anyway).
**Why:** A safety gate that inverts is worse than no gate (CLAUDE.md 4c).
The guard MUST fail safe — default false, and "false" must parse to false.

## L-022 — Greeting guard misfired on auto-welcome → real "hi" got handed off
**Symptom:** Chat opens with an auto-welcome bot line ("Hello. How may I help you?").
Customer's first real message "hi" was answered with a handoff ("connect you with a
teammate"), not a greeting.
**Root cause:** v1.25.0 added `if (intent==='greeting' && !midConversation)` to stop
re-greeting on continuations ("yes"). But the auto-welcome bot message makes
`midConversation` true on turn 1, so a genuine "hi" was suppressed → fell through to
empty-retrieval → soft handoff.
**Fix (v1.25.4):** Greet when fresh chat OR the message actually contains a greeting
word (`looksLikeGreeting`: hi/hello/kumusta/…). A bare "yes"/"ok" still won't re-greet
(no greeting word). Mid-chat repeat greetings vary the line (greetingReply variant =
priorTurns.length) so it's never a verbatim repeat.
**Rule:** A safety guard keyed on "is this mid-conversation?" must not rely on bot-message
presence alone — proactive/auto/welcome bot lines poison that signal. Gate on the
ACTUAL customer text, not just conversation length. (Corollary to CLAUDE.md 4c.)
**Regression test:** tier1.test "greeting after an auto-welcome bot line still greets".

## L-023 — RAG: near-duplicate chunks from one scenario crowded out the real answer
**Symptom:** "How to register?" returned the wrong "if already registered, send a
screenshot" script. The correct WINMAYA register guide WAS ingested but never
reached the model.
**Root cause:** A templates xlsx exploded into 1,101 fragments. For "how to
register", 5-6 near-duplicate chunks sharing ONE heading ("REGISTER — IF ALREADY
REGISTER") filled all top-K (K=4) retrieval slots, so the real guide (lower score)
was excluded from the generate context entirely.
**Fix (v1.25.5):** `searchSop` now diversifies before slicing to K — caps chunks
per heading/scenario (max 2) so one scenario can't monopolise retrieval; K raised
4→6. Verified on prod: the guide now appears in top-6 AND the real generateReply
output is the correct step-by-step register answer (conf 0.86, grounded).
**Rule:** Retrieval top-K must be DIVERSE, not just top-scored. When a corpus has
many near-duplicate fragments (templates, FAQs, transcripts), cap per-scenario so
the single best answer isn't buried under variants of one neighbour. Always verify
the actual generated ANSWER on prod, not just retrieval scores (CLAUDE.md 4b).
**Note:** Full cleanup still needs Step 2 (re-ingest the xlsx as one clean entry
per scenario) — diversification mitigates, clean data is the real cure.

## L-024 — Uploaded CS transcripts are member P&C; never store/send their images
**Issue:** Ingested a CS transcript as a normal knowledge source with its images
send-enabled. CS transcripts routinely contain member-submitted screenshots
(login errors, IDs, balances) and member PII in the dialogue — confidential data
that must NEVER be sent to other customers or persisted as sendable media.
**Root cause:** Card ingestion stored+enabled images for ALL categories, and
transcripts were also used as retrieval grounding (could leak chat text).
**Fix (v1.26.5/6):** (1) Transcripts excluded from retrieval grounding — never an
answer/screenshot source, no chat-text leak. (2) ingestCards stores NO media for
category 'transcript'. (3) Purged existing transcript media (10) + chunks (42)
from prod. Templates are the ONLY answer+photo source.
**Rule:** Treat any uploaded chat history / transcript as confidential by default.
Never persist or auto-enable sending of images extracted from content that can
contain customer PII. Only owner-authored templates/SOPs are a screenshot source.
**Exposure note:** image sends were not logged to our DB, so the only record of
any transcript image sent during the brief enabled window is on the LiveChat side.

## L-025 — RISK GATE substring match escalated benign words ("secret"→"sec"→SEC)
**Symptom:** Customer asked "what is secret code?" (a promo) and the AI replied
"transferring you to our compliance team" — escalated as a REGULATOR risk.
**Root cause:** regexRiskCheck used `string.includes(trigger)`. The regulator
trigger "sec" (Securities & Exchange Commission) matched the SUBSTRING inside
"se-cret". Same class of bug: "bir"→"birthday", "sec"→"second/section".
**Fix (v1.27.1):** Match triggers at WORD BOUNDARIES
(`(?<![a-z0-9])trigger(?![a-z0-9])`). Short acronyms now only fire standalone;
genuine "report you to PAGCOR/SEC" still escalates. Unit test added.
**Rule (CLAUDE.md 4c):** A safety guard's matching must be as precise as its
intent. Substring matching on short keywords WILL misfire on common words —
always use word boundaries for keyword/acronym triggers, and unit-test both the
true-positive AND the benign-false-positive cases.

## L-Corrections (2026-07-14) — deploy hygiene: git identity + prod authorization + self-cleaning probes

Three patterns worth keeping while shipping the Corrections/Training loop:

1. **`git commit` silently no-ops when no author identity is set, and a following
   `git push` then just re-pushes the OLD HEAD** — looking like success. On a fresh
   machine/session, `git commit` failed with "Author identity unknown" but the script
   continued to `git push`, which reported a commit hash (the prior one) — easy to mistake
   for a successful push of new work. RULE: after commit, verify `git rev-parse HEAD`
   actually advanced (or check `git status`), don't trust that a push hash == your new work.
   Set `git config user.email/user.name` (repo-local is fine) before the first commit.

2. **A live customer-facing prod deploy needs EXPLICIT owner authorization in-session,
   naming the host.** The auto-mode classifier correctly blocked `git reset --hard` on the
   prod host when no session message had authorized it. Don't treat "build the feature" as
   blanket deploy authority — ask (AskUserQuestion), naming the host, then deploy. The
   droplet's `next build` doubles as the authoritative frontend typecheck gate: only restart
   `aics-admin` after BUILD_EXIT=0.

3. **Local node_modules can be incomplete → local `tsc`/`next build` is NOT a reliable
   typecheck.** Both root and admin `node_modules` lacked typescript/next/fastify locally,
   so 191 "cannot find module" errors were all environmental noise, not real defects.
   Typecheck on the DROPLET (full install) — `./node_modules/.bin/tsc --noEmit` for backend,
   `npm run build` for admin — that's the real gate.

4. **Verify data-mutating features on prod with a SELF-CLEANING probe.** The corrections
   probe read real candidates, applied a memory rule, confirmed exclusion + history, then
   RESTORED AI Memory to its snapshot and DELETED the probe rows — proving the full cycle
   end-to-end (rule 4b) without teaching the live AI anything or hiding a real reply from the
   team's queue. Snapshot-before / assert / restore-after is the pattern for any prod probe
   that writes.

## L-026 — Budget guard recurrence: a leaked NULL-conversation llm_calls row blocked every PH chat (again)

**Symptom:** Every real customer message on cs-chat.96ghq.com got handed off with
reason `budget-exceeded`, regardless of what was asked (deposit questions, basic
platform questions, etc).
**Root cause:** Two rows manually inserted into prod `llm_calls` (stage='seed',
model='mock', cost_usd=9999, conversation_id=NULL) — the same shape as the
budget test's synthetic seed row, but inserted directly against production
rather than through the (DATABASE_URL-guarded, pglite-backed) test suite. Summed
with real spend, PH's daily total read ~$19,998 against a $50 cap. This is the
SAME failure mode already logged as an incident note in the budget test's
comment — it recurred because the guard itself had no structural defense, only
a test-side cleanup convention that a manual prod insert doesn't benefit from.
**Fix (src/llm/budget.ts):** `assertWithinBudget` now INNER JOINs
`llm_calls → conversations → markets` and filters on the market being checked,
instead of summing `cost_usd` for ALL rows with no market/conversation
condition. A real LLM call always has a real `conversation_id` (recordLlmCall
requires one); only a manual/seed insert leaves it NULL. The join makes such a
row structurally invisible to the budget sum — no cleanup step required for
the guard to recover, though the stray rows should still be deleted for
dashboard hygiene. This also fixes a second latent bug: the old query had no
market filter at all, so any market's spend could trip any other market's cap.
**Rule:** A safety guard's query must be defensively scoped to only the rows
that could plausibly represent real, billable activity for the thing being
gated (CLAUDE.md 4c) — don't rely on "the test always cleans up after itself"
as the only thing standing between a stray row and a full outage. Prefer a
structural exclusion (join through a required real-world relation) over a
naming convention (`stage='seed'`) that a manual insert can simply not follow.
**Regression test:** the existing "budget exceeded → degrade to handoff" test
was updated to attribute its synthetic seed row to a real PH conversation
(required now that the query joins through conversations/markets) rather than
conversation_id=NULL, so it still exercises the guard correctly post-fix.

## L-027 — CRITICAL: `delete process.env.DATABASE_URL` in tests didn't work — every test run has been hitting production

**Symptom (discovered while fixing L-026):** while adding a regression test for the
budget guard, a fresh test conversation's ID came back as `4699` — impossible for
a supposedly-empty in-memory pglite DB on its first insert. Direct inspection of
the ID sequence and content proved the "test" run had written to the real
production database.
**Root cause:** ALL 11 files in `tests/e2e/*.test.ts` open with
`delete process.env.DATABASE_URL; // pglite in-memory for test`. This does NOT
work: `src/config/env.ts` runs `import 'dotenv/config'` at module load time, and
`dotenv/config`'s default behavior only skips keys that ALREADY exist in
`process.env` — a DELETED key is absent, so the moment anything first imports
`env.ts` (which happens a few lines later, via `await import('../../src/server.js')`
or similar), dotenv silently re-populates `DATABASE_URL` from `.env`, undoing the
deletion. Every `vitest run` on this repo — by any session, on any day — has
therefore been exercising the pipeline against the real PH production database
instead of the isolated pglite instance the comment promised.
**Blast radius found on inspection:**
- **27 duplicate "How deposits work" / `deposit.md` chunks** in production
  `sop_chunks` (market_id=1/PH), dated from 2026-08-19 18:26 through the current
  session — the `ai-pipeline.test.ts` `beforeAll` seeds this exact fixture chunk
  on every run, with no dedup. This is the SAME failure class as L-023 (near-duplicate
  chunks crowding retrieval) — except self-inflicted by the test suite, ongoing,
  and silent.
- **8 leftover test conversations** (`CHAT-risk`, `CHAT-cb`, `CHAT-dep`, `CHAT-faq`,
  `CHAT-budget`, `CHAT-open`, `CHAT-baregreet`, `CHAT-greetplus`) with 15 messages,
  32 llm_calls rows, and 4 handoff_audit rows polluting real analytics/dashboards.
- This is almost certainly how the two leaked `cost_usd=9999` rows in L-026 got
  into production in the first place — someone ran the "budget exceeded" test
  believing it was sandboxed.
**Fix:** changed all 11 files' `delete process.env.DATABASE_URL;` to
`process.env.DATABASE_URL = '';`. An empty string is a value dotenv treats as
"already set" and will not overwrite, so the isolation actually holds. Verified:
after the fix, a fresh `ai-pipeline.test.ts` run produces conversation IDs
starting near 1, not four-digit production IDs, and touches zero production rows.
As a side effect, this fix alone (with NO other code changes) turned 2
previously-"failing" RISK GATE tests into consistently passing ones, AND newly
exposed 3 test files (`bo-kyc.test.ts`, `knowledge.test.ts`) with genuine
pre-existing bugs that had been masked by accidentally running against a stale,
ever-growing production DB instead of a clean fixture every time.
**Rule:** Never assume a "delete the env var" isolation trick survives a
downstream `import 'dotenv/config'` (or any other module that repopulates
`process.env` from a file) — verify isolation held by checking the ACTUAL
resulting connection target (e.g. log whether pglite vs. real Postgres was
opened) at least once, don't just trust the comment. When ANY test suite claims
to be sandboxed, periodically prove it by checking whether test-fixture IDs/data
(recognizable literal fixture text, deliberately weird IDs) show up in the real
system — if they do, the isolation is a lie regardless of what the code comments
say (CLAUDE.md 4b: verify with evidence, not "should work").
**Cleanup:** the 27 duplicate chunks and 8 test conversations (+messages/
llm_calls/handoff_audit) need a one-time manual DELETE from production — flagged
to the owner since this sandbox's permission classifier blocks direct DB
mutation from here.

## L-028  2026-08-22  Owner-approved templates can carry a human fill-in-the-blank the AI must resolve, never echo
**Trigger:** Owner reported a live customer received "Hi, you're currently
connected to [XXXXX]. I'd be happy to assist you at this time." — the literal
bracketed placeholder, unfilled. Root cause: `sop_chunks` id 3061
(`codary:greeting`, "GREETING — TRANSFER CHAT GREETINGS — ENG") is a template a
human agent normally completes with their own name before sending. When the AI
auto-answered with it, `adaptTemplateReply`'s system prompt (src/pipeline/stages/
generate.ts) told the model to keep EVERY fact EXACTLY as written and never
invent anything not in the template — with no exception carved out for a
fill-in-the-blank slot — so the model dutifully copied "[XXXXX]" verbatim, even
though the IDENTITY block already handed it the configured agent name
(ai_persona=female, ai_name=Jess for PH).
**Fix:** Added an explicit instruction: a bracketed/all-caps placeholder (e.g.
"[XXXXX]", a bare run of X's) is NOT a fact to preserve — resolve it with the
IDENTITY name if one exists, otherwise rephrase around it; never send the
literal placeholder. Verified directly against the real template with the live
PH persona config: before the fix it reproduced "connected to [XXXXX]"
verbatim; after, "connected to Jess".
**Rule:** Any "keep every fact exactly as written" fidelity instruction given to
an LLM must explicitly carve out fill-in-the-blank placeholders as the one thing
NOT to preserve verbatim — a strict-fidelity instruction with no such carve-out
will make the model treat a placeholder as a fact to protect rather than a slot
to fill, and it will leak straight through to the customer.

## L-029  2026-08-22  A "yes" after a promo teaser must advance to the next Codary section, not repeat it
**Trigger:** Owner reported: customer asked about the Lucky Tap promo, got the
teaser ("...Would you like to learn more about this promotion?"), replied "yes",
and got the generic no-repeat filler ("I've shared the details above... anything
else?") instead of the promo's actual how-to-join steps — even though that
content already existed in the KB (`codary:lucky-tap-meaning` has 3 sections:
Meaning / How To Join & Claiming / Other Inquiries). Root cause:
`contextualizeQuery` correctly rewrote "yes" into a standalone query about the
promo and retrieval WAS context-aware — but `resolveTemplateDelivery`'s non-gate
branch (`src/pipeline/stages/gate.ts`) always resolves back to whichever
scenario the fast-path's vector-search "top" hit landed on, with no memory of
what was already sent. Because the teaser section scores highest for almost any
query mentioning the promo's name, "yes" kept re-selecting the same "Meaning"
section, tripping the `isNearDuplicate` no-repeat guard
(`src/pipeline/index.ts`) into sending the generic `CLARIFY_EN` filler instead
of ever reaching the other two sections.
**Fix:** `resolveTemplateDelivery` now takes the last bot message; when its
non-gate branch is about to resend a near-duplicate of what was just sent, it
walks forward through the page's OTHER sections (ordered by first-seen chunk
id, which mirrors the page's natural reading order) and delivers the first one
that is NOT a duplicate. Verified directly against the live DB: with
`lastBotText` set to the Meaning teaser and `customerMsg` = "yes", delivery now
returns the "HOW TO JOIN & CLAIMING" section instead of repeating the teaser.
**Rule:** A no-repeat/near-duplicate guard that swaps in a generic filler must
never be the FIRST reaction to "the same top hit came back again" — check
whether the source has other untried content the customer hasn't seen yet, and
only fall back to the filler once genuinely nothing new is left to show. This
applies to any multi-section knowledge page (Codary or otherwise): a customer's
"yes"/"tell me more" after a teaser is a request to advance through the page,
not a request to hear the same paragraph again.

## L-030  2026-08-23  A closed conversation was silently reopened and merged with the customer's next session
**Trigger:** Owner reported the admin Conversation modal showing an old,
already-closed chat (from the evening of 8/22) and a brand-new "hi" session
(morning of 8/23) as one continuous thread. Root cause:
`conversations.livechat_chat_id` had a plain `UNIQUE` constraint
(`src/db/migrations/001_init.sql`), and both `upsertConversation` and
`runChatOpened` (`src/pipeline/index.ts`) did
`INSERT ... ON CONFLICT (livechat_chat_id) DO UPDATE`. LiveChat can hand back
the same `chat_id` for what the customer experiences as a fresh session (widget
reopened later on the same identity), so the very first inbound message of that
new session hit the conflict path, reused the OLD conversation row, and
`storeInbound` unconditionally flipped its `state` back to `'open'` — silently
resurrecting a closed conversation instead of starting a new one. The admin
modal's own query (`conversationDetail`, filtered strictly by
`conversation_id`) was correct all along; the bug was upstream, in which row
got chosen as "the" conversation for that chat_id.
**Fix:** Replaced the plain `UNIQUE(livechat_chat_id)` with a partial unique
index, `UNIQUE (livechat_chat_id) WHERE state = 'open'`
(`src/db/migrations/024_conversation_reopen_fix.sql`), and every
`ON CONFLICT (livechat_chat_id)` site (`upsertConversation`, `runChatOpened`,
the sandbox seed in `src/pipeline/simulate.ts`, and two test fixtures) now
targets `ON CONFLICT (livechat_chat_id) WHERE state = 'open'`. A chat_id with
no currently-open conversation now always gets a brand-new row — an open one
still updates in place exactly as before. Verified directly against the local
Postgres DB: reusing a chat_id on a closed conversation now inserts a second,
independent row instead of flipping the closed one back open.
**Rule:** A `UNIQUE` constraint used as an `ON CONFLICT` upsert target must
encode the actual real-world identity, not just a foreign system's opaque id.
When an external id (a chat_id, a session id, a ticket number) can legitimately
be reissued for a new logical session, the constraint needs a `WHERE`
predicate scoping it to the "currently active" instance (e.g. `WHERE state =
'open'`) — otherwise every upsert against that id silently resurrects and
merges into whatever row previously held it, however old or already closed.

## L-031  2026-08-23  OTP identity window collapsed to one turn, silently dropping name/phone given earlier
**Trigger:** Owner reported a real customer stuck in a loop: the bot asked
for full name + phone to release an OTP, the customer answered across two
messages, and the bot never sent the code. `runOtpProvision`
(`src/pipeline/index.ts`) anchored its identity-accumulation window on the
most recent customer turn matching an OTP-complaint regex
(`/\b(otp|...|didn.?t (get|receive)|...)\b/i`) — but nearly every follow-up
in this flow mentions "OTP" too (that's the topic), so the anchor matched
the just-sent message on every single turn and collapsed the window to that
one message, discarding whatever the customer had already given a turn
earlier.
**Fix:** Anchor on `identity_status` (`'awaiting_id'`, set the first time we
ask) instead of re-scanning message text for complaint keywords. While
status is `awaiting_id` we're still mid-collection and accumulate across the
whole recent-turns window; once it isn't (a fresh, unrelated complaint, or a
prior attempt already resolved), the window resets to the current message
only. Added an e2e regression test for the split-turn case.
**Rule:** Never use "does this message match topic keyword X" to detect the
START of a multi-turn collection window when X is also the flow's own
subject matter — later turns in that same flow will keep matching X and the
window will never grow past one message. Anchor on explicit state the code
already sets for this purpose (a status column, a flag) instead of
re-deriving it from text that was never designed to be unique to turn one.
Also: the owner expects every functional code fix in this repo to land with
a version bump + git tag in the same commit (see `package.json` history and
CLAUDE.md's "Push to GitHub on every change. Tag on each version bump.") —
don't wait to be reminded to do this after the code fix is already written.

## L-032  2026-08-25  A leaked test fixture in production sop_chunks reached a real customer as a wrong registration answer
**Trigger:** Owner reported that the LUCKON brand's "how to register" answer
did not match the Codary source. The correct chunk (id 3193, `codary:how-to-
register`, "HOW TO REGISTER — ALL BRANDS — ENG") was present and byte-for-byte
correct — but a second, generic `company=NULL` "How to register account"
template (ids 10132/10133, `source_file='imgsrc.docx'`) was ALSO present,
competing for the same query. That row is not real content: it is the exact
fixture from `tests/e2e/knowledge.test.ts`'s `ingestCards('PH', 'template',
'imgsrc.docx', ...)`, including a `knowledge_media` row whose "GCash deposit
receipt" caption belongs to a completely unrelated test image. Timestamped
2026-08-20 — the same DATABASE_URL test-isolation failure documented in
L-027, whose "Cleanup" note explicitly said this class of leaked row still
needed a manual production DELETE and was "flagged to the owner" but never
actually removed.
**Fix:** Deleted `sop_chunks` ids 10132/10133 and the orphaned
`knowledge_media` row (id 389) for `source_file='imgsrc.docx'` directly from
production. Verified `SELECT ... WHERE source_file='imgsrc.docx'` now returns
zero rows and the remaining "register" chunks for market PH are exactly the
clean Codary set (generic ALL BRANDS + the genuinely-different Winmaya
override + failure-mode templates) — no other brand had a same-bucket
competitor, so this was the only source of the mismatch.
**Rule:** L-027's cleanup step being "flagged to the owner" instead of
actually executed meant the leaked row sat in production for 5 days until it
silently became a real customer-facing wrong answer — a known data leak with
a deferred cleanup is not resolved just because the root cause (the env-var
bug) was fixed; the debris it already produced has to be swept up too, and a
deferred cleanup item should be tracked to completion, not left as a
one-time note. More generally: a "generic, applies to all brands"
(`company=NULL`) content bucket is exactly where a leaked or duplicate
fixture does the most damage, because it silently competes for EVERY brand's
query, not just one — when auditing for leaked/duplicate SOP content, check
NULL-company rows first. A quick recurring health check (e.g. flagging any
`sop_chunks.source_file` that isn't a real ingestion source — `codary:*`,
`codary-delta-*`, or an actual uploaded filename — such as a bare test-fixture
name like `imgsrc.docx`) would have caught this automatically instead of
waiting for a customer-facing symptom.

## L-033  2026-08-25  Deleting a competing duplicate didn't fix LUCKON's register answer — 8 of 9 brands never had their own Codary content ingested at all
**Trigger:** After L-032's fix (deleting a leaked test-fixture chunk), the
owner reported the exact same wrong registration answer still came back for
LUCKON, "not following the codary." My first diagnosis (L-032) was real but
incomplete: I had assumed the generic "HOW TO REGISTER — ALL BRANDS" chunk
*was* the correct Codary content because it happened to byte-match what the
owner initially pasted — but the owner's later correction revealed Codary
actually has a SEPARATE, brand-specific registration page (section 269, one
subtab per brand: WINMAYA/YESPH/LUCKON/LUCKPH/BAYPH/BIGPH/PROPH/SPINHQ/
ROLLPH) with a genuinely different flow (Phone/Google login) than the generic
page (username+password+SMS-OTP). Only WINMAYA's per-brand variant had ever
been ingested into `sop_chunks` (ids 3191/3192) — the other 8 brands,
including LUCKON, had zero company-scoped chunk and were silently falling
back to the generic page, which was never meant for them.
**Compounding data-entry bugs found while ingesting the missing 8**: Codary's
own `language` label field is unreliable — BigPH's footer is labeled "Extra
Miles" (capital M) instead of the "Extra miles" every other brand uses, and
ProPH has its footer mislabeled "English", sitting alongside the REAL English
steps content (also labeled "English") — a naive `.find(v => v.language ===
'English')` would have silently ingested the wrong (footer) text as ProPH's
steps. Fixed by classifying each Codary variant by its actual CONTENT (does
the body start with "Here's steps"/"Narito ang mga hakbang"/"Please ensure"/
"Pakitiyak"?) instead of trusting the `language` label.
**Fix:** Ingested all 8 missing brand-specific registration chunks (EN+TAG,
16 rows total) with real embeddings, matching the exact heading/source_file
pattern of the existing Winmaya rows. Added the 5 previously-unknown brands
(LuckPH, BigPH, ProPH, SpinHQ, RollPH) to `COMPANY_ALIASES`
(`src/ingest/knowledge.ts`) and `CHATBOT_COMPANIES` (`src/server.ts`), which
had no entry for them at all. Verified via `searchSop` that Luckon's own
chunk now scores competitively and — combined with the existing +0.2
same-company ranking bonus in `src/retrieval/pgvector.ts` — will outrank the
generic page for a Luckon customer.
**Rule:** When a customer-reported "wrong answer" bug is diagnosed and
"fixed" by removing ONE bad candidate, don't declare victory until the
customer (or a fresh sandbox test) confirms the RIGHT answer is now actually
being delivered — a duplicate/competing-candidate theory can be true and
still be the wrong fix if the "correct" content it was defending was itself
never fully ingested for every brand. When a brand has its own per-brand
Codary section, treat "does every brand actually have a row for this" as a
first-class check, not an assumption — a single company (Winmaya, usually
the flagship/first-onboarded brand) getting full coverage while newer
brands silently fall through to a generic answer is an easy gap to miss
since nothing errors, it just answers wrong. Also: never trust a CMS's own
metadata label (here, Codary's `language` field) over the actual content —
classify by content pattern when the stakes are picking the right text to
show a customer.

## L-034  2026-08-25  Ingesting 8 brands under one shared heading exposed a scenario-collapsing bug — a ProPH customer got RollPH's answer
**Trigger:** Immediately after L-033's ingestion of per-brand registration
content for 8 more brands, the owner tested the sandbox with company=YesPH
and got RollPH's registration steps back; a follow-up check found ProPH also
returned the wrong (generic) answer. Root cause: `loadPage()`
(`src/pipeline/stages/gate.ts`, used by `resolveTemplateDelivery`) grouped
`sop_chunks` scenarios into a `Map` keyed ONLY by the base heading text, with
no `company` in its SELECT at all. Every brand's registration chunk shares
the byte-identical Codary heading ("HOW TO REGISTER — HOW TO REGISTER — ENG/
TAG") — company is the ONLY thing distinguishing them — so all 9 brands
collapsed into ONE scenario object, and `s.byLang[lang] = chunk_text`
overwrote on every row processed (`ORDER BY id`), leaving whichever brand
had the highest id (RollPH, ingested last) as the answer for every single
brand. This bug existed since `loadPage` was written but was invisible for
months because only Winmaya ever had a company-scoped chunk — there was
nothing for it to collide with until L-033 gave 8 more brands the same
heading.
**Second bug found while fixing this**: even after keying scenarios by
`(heading, company)`, the LLM reranker in `src/pipeline/stages/retrieve.ts`
has no concept of "company" — it re-scores candidates on topical relevance
alone, so it can non-deterministically place a generic or wrong-brand
near-duplicate template ABOVE the customer's own brand's chunk even though
`searchSop`'s SQL-level company bonus had already ranked it correctly
pre-rerank. Confirmed live: ProPH's own chunk (raw cosine 0.572, i.e. 0.772
after the company bonus) lost to the generic chunk (0.576) after reranking,
while other brands with a WIDER pre-rerank gap happened to survive — the
failure was inconsistent across brands, which is the signature of reranker
noise, not a deterministic scoping bug.
**Fix:** (1) `loadPage` now SELECTs `company` and keys its scenario map by
`${base}::${company ?? ''}`; `resolveTemplateDelivery` filters the loaded
scenarios down to the SAME company family as the already-correctly-ranked
`top` hit before doing any gate/topic/next-section logic, so a page mixing
several brands' own variants can never resolve into a different brand's
sibling section. Pages where every scenario is `company=NULL` (the
overwhelming majority — ordinary shared promo/deposit pages) are completely
unaffected, since every scenario there equally matches `null`. (2) In
`src/pipeline/index.ts`, the above-threshold template candidate pool
(`_tmplHits`) is now stable-sorted so an exact company match always wins
ties, independent of whatever order the reranker produced — this is the
same "hit-selection is the only place to steer this" pattern already used
for the game-category topic fix (2026-08-22). Added a deterministic
regression test (`tests/e2e/gate-company-scoping.test.ts`) that seeds 5
brands under one shared heading and asserts each gets only its own content,
plus a control test proving ordinary company=NULL multi-section pages still
advance normally.
**Rule:** When multiple rows can legitimately share the exact same heading
text (a per-brand variant of "the same conceptual page"), any code that
groups/collapses rows by heading for scenario logic MUST include the
disambiguating column (here, `company`) in both its query and its grouping
key — grouping by a human-readable label that two "different" records can
share is a silent collision waiting for the day a second record with that
label appears. Separately: an LLM reranker judging pure topical relevance
will treat near-duplicate brand variants as interchangeable — any downstream
selection logic that needs a specific one of several equally-relevant
candidates (company, in this case; the owner-training "fix:" pattern is the
same shape) must re-assert that preference AFTER reranking, not just trust
that the pre-rerank ranking survives — this is the second time this exact
class of bug has hit this codebase (see the `bestFix` rescue logic in
`retrieve.ts`), so treat "does this survive reranking" as a standing
question for any future soft-preference signal.

## L-035  2026-08-25  Codary's image URL scheme was guessed wrong for months — bucket name was never the missing piece
**Trigger:** After fixing L-034's text answers, the owner asked to also
attach each brand's registration screenshot. `resolveCodaryImageUrl()`
(`src/connectors/codary/client.ts`) built image URLs as
`{CODARY_SUPABASE_URL}/storage/v1/object/public/{CODARY_STORAGE_BUCKET}/
{image_path}` — a plain Supabase public-storage-object URL — gated behind an
unset `CODARY_STORAGE_BUCKET` env var. A prior session had already tried
guessing the bucket name (documented in
`docs/codary-api.postman_collection.json`: images, uploads, media, content,
team5, codary, variants, storage, files, attachments, photos, public-images
— all 404 "Bucket not found") and left it as a known gap requiring the owner
to inspect a rendered image's URL in a browser. I repeated several more
guesses with the same result before asking the owner directly.
**The actual answer, once the owner pasted a real rendered image URL**:
`https://img.c9cs-scripts.uk/team5/....jpg` — a completely different CUSTOM
CDN DOMAIN, not a Supabase storage URL at all. `image_path` values (e.g.
`team5/1780967508826_r7fjx5.jpg`) are served directly from this CDN with no
bucket segment whatsoever — the entire "find the bucket name" premise, in
both the prior session's investigation and mine, was based on an unverified
assumption about which URL SCHEME Codary even uses. No bucket name was ever
going to resolve it, because there was no bucket to find.
**Fix:** Replaced `CODARY_STORAGE_BUCKET` with `CODARY_IMAGE_BASE_URL`
(default `https://img.c9cs-scripts.uk`) in `src/config/env.ts`;
`resolveCodaryImageUrl` now just concatenates `${base}/${imagePath}`.
Ingested the 16 missing images (8 brands × EN/TAG) for the L-034 brands plus
verified the fix end-to-end via the sandbox.
**Rule:** When an integration's URL-construction code has been silently
broken/gapped for a long time (an env var that's "known to be unset,"
documented as a gap rather than fixed), don't assume the ONLY unknown is a
parameter value (a bucket name, an API key, a path segment) — verify the
underlying SCHEME/domain assumption itself is even correct before spending
effort guessing parameter values into it. A single real example (one
rendered URL, one working request captured from the actual live system) is
worth more than any number of structured guesses against an assumed
pattern — ask for that concrete example early rather than iterating through
guesses, especially when a prior session already iterated through guesses
and failed the same way.

## L-036  2026-08-27  Every knowledge_media screenshot was Winmaya's own app UI, sent to all 9 brands as "generic"
**Trigger:** Owner reported that asking about deposit with SpinHQ selected
in the sandbox kept showing Winmaya. Decoding the actual attached image
(`knowledge_media` id 323, "DEPOSIT GENERAL — HOW TO DEPOSIT GCASH") showed
it was a literal screenshot of the WinMaya app (WINMAYA.NET branding visible
in the UI chrome), not a text/routing bug — `getMediaForChunk()`
(`src/retrieval/media.ts`) treats `company IS NULL` as "shown to every
brand," and every screenshot in the table had `company IS NULL`. Same root
cause as L-033/L-034 (only Winmaya's content was ever ingested with proper
scoping; everyone else silently inherited it), but for image rows instead of
text/scenario rows, and far broader: sampling 4 more screenshots across
unrelated topics (Download App, Our Games, Website Maintenance, Checking
Withdrawal) confirmed all were Winmaya-branded too — all 68 `company IS
NULL` rows in `knowledge_media` were affected, not just deposit's 4.
**Fix:** `UPDATE knowledge_media SET company = 'Winmaya' WHERE company IS
NULL` (68 rows) — no code change needed, `getMediaForChunk`'s existing
`company IS NULL OR company = $company` filter already does the right thing
once the rows are honestly labeled. Non-Winmaya brands now get text-only
replies for these topics (no screenshot) instead of Winmaya's screenshot,
matching the adapter-rule pattern of degrading gracefully rather than
showing wrong/invented content. Verified via `/chatbot/simulate`: SpinHQ +
"How can I deposit using GCash?" now returns `screenshots: null`; Winmaya
asking the same question is unaffected (`screenshots` still present).
**Rule:** A "generic, applies to all brands" bucket (`company IS NULL`) is
not evidence the content is actually brand-neutral — it usually just means
nobody has scoped it yet, and the entire bucket needs auditing whenever one
row in it turns out to be brand-specific, not just the row that was
reported. This applies to media/screenshots exactly as much as it applies to
`sop_chunks` text (L-032's rule) — an image can leak a brand identity just
as concretely as text can, and is easier to miss because nobody reads the
JPEG bytes during a code review. When N screenshots share a source pattern
(here: all ingested from Codary alongside Winmaya-labeled text) and one is
confirmed brand-specific, sample several more from unrelated topics before
deciding whether the fix is one row or the whole bucket.

## L-037  2026-08-28  The v1.44.47 company-scoping fix silently broke every page that mixes tagged and untagged rows
**Trigger:** User reported: asking "how to download the android app" still got the
"which device — Android or iOS?" gate question, even though the device was already
named. Follow-up: replying "android" to the gate got a generic "I've shared the
details above..." filler instead of the actual answer.
**Root cause:** `resolveTemplateDelivery`'s company-scoping filter (v1.44.47,
L-034's fix for cross-brand leakage) required an EXACT match between the top
hit's company and every candidate scenario's company. DOWNLOAD APP is a
single-brand page whose rows were inconsistently tagged during ingestion — ANDROID
and IOS are `company IS NULL` while the RE-CONFIRM DEVICE gate and DESKTOP/PC are
`company='Winmaya'`. Whenever retrieval's top hit landed on a Winmaya-tagged row,
the exact-match filter dropped the untagged ANDROID/IOS rows from the candidate
set entirely, so they could never be matched against — the code fell through to
"no valid specific matched" and re-asked the gate. On the customer's follow-up
turn, the gate text got handed back verbatim, collided with the pipeline's
`isNearDuplicate(templated, lastBot)` check, and surfaced the fallback filler
instead of any answer.
**Fix (v1.44.58):** The company filter now keeps a scenario if its company is
NULL (generic/shared, always visible) OR matches the top hit's company; it only
excludes a scenario tagged to a DIFFERENT, non-null company. This preserves the
original L-034 cross-brand fix (a RollPH-tagged sibling is still excluded when
the top hit is Winmaya) while no longer dropping legitimately shared/untagged
rows on a page that mixes tagging conventions.
**Rule:** A scoping filter written to solve "brand A's tagged content must not
leak to brand B" must treat `company IS NULL` as "always in scope," never as
"must equal the reference company" — NULL means untagged/shared, not "brand
X's null variant." Any exact-match company filter is a landmine on a page where
ingestion tagged some rows and not others (which, per L-033/L-036, is the norm
rather than the exception in this dataset) — before writing one, check whether
the target page's rows are consistently tagged, and if not, use the
NULL-passes-through form from the start instead of discovering the gap live.

## L-038  2026-08-28  A plain "talk to a live agent" request was answered as if it had already been granted, never actually escalating
**Trigger:** While wiring a "Live Agent" shortcut chip into the Test-the-AI console
(sending real customer text through the real pipeline, by design, so the console
still exercises genuine handoff behavior), the chip's own text — "I want to talk
to a live agent, please connect me to a human." — did NOT hand off. It auto-sent
"Hi, you're currently connected to Jess. I'd be happy to assist you at this time."
**Root cause:** Retrieval matched the request to `codary:greeting`'s "GREETING —
TRANSFER CHAT GREETINGS" owner template — text meant for an agent introducing
themselves to a customer AFTER a real transfer already happened, not a response to
a customer's own request to BE transferred. Because it's `category='template'`,
`ownerTaught=true` bypassed the FAQ-intent-allowlist gate in decide.ts, and because
the LLM successfully filled the `[XXXXX]` placeholder with the persona's own name
("Jess"), `grounded=true` — so it sailed straight to auto_send with no human
handoff ever happening. A real customer asking for a human would have been told
they already had one.
**Fix:** Added a `WANTS_HUMAN_RE` deterministic check in pipeline/index.ts, run
BEFORE retrieval/generate (same "skip RAG for this class of question" pattern as
the general promo-list short-circuit, a840f2d) — an unambiguous "talk to a
human/live agent/real person" request now hands off immediately, unconditionally,
with no chance for template-matching to intercept it.
**Rule:** An owner-approved `category='template'` match is not automatically safe
to auto-send just because `ownerTaught` bypasses the intent allowlist — a template
written for one SIDE of an interaction (the agent who just received a transfer)
can be near-duplicate-scored into matching the OTHER side's message (the customer
requesting the transfer) and get sent as if it already happened. Any user-facing
request whose only correct outcome is a specific pipeline ACTION (here: an actual
handoff, not merely text that sounds like one) should be matched with a
deterministic rule ahead of RAG, the same way KYC/risk-gate decisions already are
— never trust retrieval similarity to select the correct SIDE of a templated
exchange.

## L-039  2026-08-28  YesPH got zero screenshot for a grounded PayMaya-deposit answer even though the same scenario has a screenshot for Winmaya
**Trigger:** Owner asked why the image wasn't showing for a YesPH customer's
"how to deposit via PayMaya" answer, having confirmed on Codary that a
screenshot for this scenario does exist.
**Root cause:** `getMediaForChunk` (`src/retrieval/media.ts`) only had one
fallback path: an unknown/absent caller company (`company` param `undefined`/
`null`) resolved to `FALLBACK_MEDIA_COMPANY = 'Winmaya'`. A caller that
explicitly passes a real, known brand — e.g. `company='YesPH'` from the admin
"Test the AI" console's brand selector — got an exact `company = 'YesPH'`
filter with no fallback at all. Per L-034/L-036, only Winmaya has full
screenshot coverage (80 of 92 `knowledge_media` rows); every other brand,
including YesPH, has screenshots for only a couple of scenarios (YesPH: just
`how-to-register`, not deposit). So `company='YesPH'` + PayMaya-deposit
matched zero rows and `selectScenarioMedia` returned `null` — correct text
answer, silently missing image — while the exact same lookup with company
`undefined` (real customer traffic) already worked via the existing fallback.
**Fix:** `getMediaForChunk` now queries `company = ANY([wanted, 'Winmaya'])`
and prefers rows matching the caller's own company; only when the caller's
brand has zero rows for that scenario does it fall back to Winmaya's, the
same stopgap already used for an unknown company. A brand that DOES have its
own scoped screenshot (e.g. YesPH's `how-to-register`) is unaffected — its own
row is still preferred over Winmaya's. Verified directly against
`knowledge_media`: YesPH + PayMaya-deposit now returns Winmaya's row (id 325)
instead of `[]`; YesPH + how-to-register still returns its own row (id 393),
not Winmaya's.
**Rule:** A "fall back to the flagship brand" stopgap for incomplete per-brand
data must trigger on "this specific (company, scenario) pair has no row," not
on "the caller passed no company at all" — those are different conditions,
and given the dataset's known coverage gap (L-034/L-036: most brands have only
a handful of scoped screenshots), the far more common case in practice is a
named brand with a gap, not an absent one. Any fallback written to handle
"caller didn't specify X" should be re-examined for whether it also needs to
handle "caller specified X, but no data exists for that X" — the two are easy
to conflate but require different code paths.

## L-040  2026-08-29  LuckPH forgot-password answer has no screenshot, and neither does any brand — including the Winmaya fallback
**Trigger:** Owner reported that a grounded, correct-text LuckPH reply about
resetting a password / finding the Login Username in Profile > Personal
Information showed no screenshot.
**Root cause:** Unlike L-039 (a real per-brand coverage gap that the v1.44.60
company-fallback fix correctly papers over with Winmaya's row), this topic has
**zero** rows in `knowledge_media` for any brand at all — confirmed via
`source_file ilike '%password%' or '%username%' or '%forgot%'` returning no
rows, including for Winmaya, the flagship brand with near-full coverage
(L-034/L-036). The forgot-password/forgot-username text itself exists in
`sop_chunks` (`config/sop/ph/account.md` intent `password_reset`, plus a
`fix:` correction chunk and a `codary-delta` chunk), but no sibling chunk for
this topic has ever had a screenshot ingested for it, in any brand. The
media-lookup code (`getMediaForChunk`/`selectScenarioMedia` in
`src/retrieval/media.ts`) is working exactly as designed — it legitimately
finds nothing to attach and silently no-ops per the "missing image must never
block the text reply" rule.
**Rule:** Before treating a "brand X has no screenshot for topic Y" report as
a repeat of the L-039 fallback bug, check whether ANY brand — including
Winmaya — has a `knowledge_media` row for that topic at all. The v1.44.60/
L-039 fallback only rescues topics that have a screenshot somewhere; a topic
that has never had one ingested for any brand needs a content fix (capture
and `insertMedia()` a screenshot, scoped at minimum to Winmaya so the existing
fallback picks it up for every other brand automatically), not a code fix.

## L-041  2026-08-29  Idle-nudge shortcut chips (End Chat / Talk to Customer Service) vanished by the time the sandbox auto-closed the chat
**Trigger:** Owner tested the v1.44.59/v1.44.61 idle-nudge chip row in the
"Test the AI" sandbox console and reported seeing no shortcut buttons at
all — the transcript went straight from the idle-nudge message to "This chat
was auto-closed after 5m of no reply (simulated)."
**Root cause:** `showClosedNote()` (`src/server.ts`) unconditionally called
`clearQuickReplies()` before appending its note. That function is shared by
two very different call sites: the user tapping "End Chat" (intentional,
should clear the chips) and the unattended 5-minute auto-close timeout that
fires precisely because the tester never clicked anything. The chips were, in
fact, rendered and clickable for the entire 5-minute window — but since
nobody interacted with them in the sandbox, the timeout branch ran
`showClosedNote()`, which deleted the still-unused chip row a split second
before adding the "auto-closed" note. Anyone reviewing the transcript after
the full sequence played out (rather than watching it live) would see the
chips appear to have never existed.
**Fix:** Moved `clearQuickReplies()` out of `showClosedNote()` and into only
the call site that represents genuine user action (the "End Chat" chip's own
handler). The passive auto-close branch now calls `showClosedNote()` without
clearing anything, so the chip row stays visible in the transcript instead of
being silently erased by a timeout the customer never triggered.
**Rule:** A cleanup/teardown helper called from both a user-initiated path
and a passive-timeout path needs to earn its side effects independently on
each path — don't assume an action that's correct for "the user just decided
to leave" is equally correct for "the user did nothing and time ran out."
Silently deleting UI state on a timeout can erase the very evidence needed to
diagnose why the timeout fired instead of the expected user click.

## L-042  2026-08-29  A routine OS security-update restart of Postgres crashed the entire chatbot process, surfacing as a random "could not reach the bot" JSON-parse error
**Trigger:** Owner asked "how to claim the prize" in the sandbox console and
got "Sorry, the test chat could not reach the bot. Unexpected token '&lt;', ...
is not valid JSON" — nginx's HTML error page, not a JSON error from the app.
**Root cause:** `src/db/pool.ts`'s `new Pool({ connectionString: url, max: 10 })`
never registered an `.on('error', ...)` handler. Per `pg`'s own documentation,
an IDLE client in the pool can independently emit an `'error'` event (backend
restart, admin-killed connection, network blip) outside of any query in
flight; since `Pool` extends `EventEmitter`, an unhandled `'error'` event
throws and kills the whole Node process. `postgresql-16-main.log` showed
Postgres receiving a "fast shutdown request" and restarting twice within 13
seconds at the exact crash timestamp, matching `apt-daily-upgrade.timer`
(Ubuntu's unattended-upgrades) firing moments earlier — and the identical
"terminating connection due to administrator command" pattern appears in the
same log on 2026-08-23 and 2026-08-26 too, ~3 days apart each time. This is a
**recurring, unavoidable event** (routine OS security patching), not a
one-off — every cycle was silently crash-and-PM2-restarting the customer-
facing chatbot, with any request in flight during the ~200-400ms restart
window getting nginx's raw HTML error page instead of a JSON response.
**Fix:** Added `pool.on('error', (err) => logger.warn(...))` in
`src/db/pool.ts` — pg-pool already evicts the broken idle client and opens a
fresh one on the next query on its own; the only thing missing was something
to consume the event so it doesn't propagate as unhandled and crash the
process.
**Rule:** Any long-lived `EventEmitter`-based resource pool (DB pools, Redis
clients, message-queue connections) MUST have an `'error'` listener attached
at creation, even when nothing in the surrounding code ever expects to see
one fire — the failure mode without one isn't "no error handling," it's "the
entire process dies" the first time the underlying connection is dropped for
any external reason, including totally routine infrastructure maintenance
outside the app's control. When a bug report describes a transient,
unreproducible-on-demand failure ("could not reach the bot," an HTML page
where JSON was expected), check whether the process itself restarted around
that timestamp (`pm2 list`'s uptime/restart count, `pm2 logs` for a Node
crash trace) before assuming it's an application-logic bug in the specific
feature the user was using when it happened.

## L-043  2026-08-29  A specific "how to claim the Spin Wheel/Secret Code prize" question got a generic "which bonus are you referring to?" instead of the real answer
**Trigger:** Owner asked to improve intent recognition between general prize
claims, Spin Wheel rewards, Secret Code redemption, and specific promotion
claims, plus a policy that general claim steps should come before asking for
verification (verification-first only when the reward is reported missing).
**Root cause:** Intent classification barely influences routing for non-
account-specific messages — retrieval score does. An owner-trained `fix:`
correction (`fix: how to claim my bonus?` → "May I kindly confirm which
bonus you're referring to?") was winning over the real, specific Codary
template (Spin Wheel/Secret Code/named-promo claim steps) any time its score
landed within `OWNER_FIX_MAX_GAP` of the best hit — which a semantically
close question like "how to claim the prize" reliably did. The "TRAINING
ALWAYS WINS" owner-fix path only steps aside for a hit flagged by
`isVagueClarifyReply()` (gate.ts), and this correction's exact phrasing
("which X you're referring to") wasn't covered by `VAGUE_CLARIFY_RE` even
though it's the same empty non-answer the regex already exists to catch —
it just doesn't list real alternatives (unlike "GCash or Maya?").
**Fix:** Added `referring to` to `VAGUE_CLARIFY_RE` so this whole family of
punts (confirmed via `sop_chunks`: "which bonus/code you're referring to",
"screenshot of the ... you're referring to", etc.) gets skipped in favor of
the real answer. Also added four new intents (`spin_wheel_pending`,
`secret_code_redemption`, `promotion_claim_specific`, `prize_claim_general`)
to `KNOWN_INTENTS`, each split by `accountSpecific`: false for a general
"how do I claim" question (RAG answers with the steps), true only when the
customer reports the reward as missing/not-credited/already-redeemed/
invalid — which reuses the existing `runAccountUsernameHandoff` ask-
username→human path, now with intent-specific wording (`ASK_ID_BY_INTENT`)
instead of the generic "transaction receipt/slip" phrasing that didn't fit
a Spin Wheel or Secret Code context.
**Rule:** When an owner-approved `category='template'`/`fix:` correction is
allowed to win on score alone (bypassing the normal answer-check), any
"vague punt" detector protecting that shortcut needs to recognize punts by
their FUNCTION (asks the customer to re-specify something without offering
real alternatives) not by a fixed set of literal phrasings — a new
correction authored in different words trivially evades a too-literal
regex and silently reintroduces the exact bug the detector was built to
prevent.

## L-044  2026-08-29  Saying "yes" to the bot's own "would you like more details about Slothack?" got a generic non-answer instead of the details
**Trigger:** Owner reported that after the bot ended a reply with "Would you
like me to share more details about Slothack?" and the customer said "yes",
the bot replied "I've shared the details above 😊 Is there a specific part
you'd like me to clarify..." — no details had actually been shared.
**Root cause:** The teaser came from an owner `fix:` correction (`fix: how
to win`, plus siblings `fix: Spin wheel`, `fix: can you help me to win?`,
etc.) that ends in a dangling offer with no follow-up content of its own —
the REAL Slothack content lives in a completely separate, unrelated
`source_file` (`codary:what-is-slothack`) with no structural link between
them. "Yes" re-ran retrieval and, because "training always wins," landed on
the SAME `fix:` correction again — nothing in `index.ts`'s owner-fix
selection (`_ownerFix = _fixLang.find(...)`) disqualified a repeat pick. The
near-duplicate guard downstream correctly caught that the candidate reply
matched what was just sent, but its only response — built for genuinely
circular, fully-answered loops — is to swap in the generic `CLARIFY_EN`
fallback, with no attempt to fetch different, on-topic content instead.
**Fix:** Added a `!isNearDuplicate(_fixBody(h), lastBot)` filter to the
owner-fix candidate search in `index.ts`, so a correction that would just
repeat the last bot message is skipped in favor of the next-best hit — which
lets the real Codary template (with the actual Slothack/Spin-Wheel content)
win instead. Verified live: a 3-turn conversation ("how to win" → teaser →
"yes") now gets the real Slothack RTP explanation on the third turn instead
of the dangling-offer loop.
**Rule:** Any owner-authored correction that ends in an offer ("would you
like more details?") needs either (a) real follow-up content the pipeline
can actually deliver when accepted, or (b) a routing path connecting it to
the content it's referring to — a correction is free-text with no
structural link to other `source_file`s, so an offer with nothing "on the
other end" will loop the first time a customer accepts it and the retrieval
re-run lands back on the same text. When building a "training always wins"
shortcut that can win a rematch against itself, always ask what happens
specifically on the SECOND consecutive win, not just the first.

## L-045  2026-08-29  "Please unlink my old phone number" got asked for a transaction receipt
**Trigger:** Owner reported the exact reply as wrong: a phone-unlink request
got "In order to check the status of your transaction, may I kindly request
your username and a screenshot of your transaction receipt/slip...?" — there
was no transaction involved at all.
**Root cause:** `runAccountUsernameHandoff` (`src/pipeline/index.ts`) is the
shared verification-request step for every `accountSpecific=true` intent
except `otp_not_received`/`transaction_inquiry`. Its fallback prompt,
`ASK_ID`, is worded specifically for a transaction dispute ("check the
status of your transaction", "screenshot of your transaction receipt/slip")
— appropriate for `deposit_not_credited`/`withdrawal_delayed`/etc., but a
non-sequitur for `change_contact` (this case), and, spot-checked the same
session, equally wrong for `balance_inquiry`, `account_locked`, and
`balance_discrepancy` — none of those involve a transaction either.
**Fix:** Extended the `ASK_ID_BY_INTENT` map (added for the prize-claim
family in L-043) with neutral, transaction-free wording for these four
intents plus `prize_claim_general`, asking only for a username with no
"screenshot of a receipt" framing. Left the original `ASK_ID` wording as the
fallback for the intents where it's actually correct. Verified live:
phone-unlink and account-locked both now get the neutral prompt;
deposit-not-credited is unchanged.
**Rule:** A single shared fallback message reused across many different
intents will eventually be wrong for most of them if its wording assumes
the specifics of just ONE of the intents it's the fallback for — a generic
"ask for verification" step should default to genuinely generic wording,
and only intents that truly need a specific artifact (a receipt, a
screenshot, a code) should override it. When one such mismatch is reported,
check every OTHER intent sharing that same fallback before calling the fix
done — the same generic string being wrong for one case usually means it's
wrong for several.

## L-046  2026-08-29  Customer answered "cairn ai" as their username; bot re-asked the same question forever
**Trigger:** Live transcript showed the bot ask "may I kindly request your
username for verification?", the customer reply with a username
("cairn ai"), and the bot immediately resend the identical question instead
of handing off to a human.
**Root cause:** `runAccountUsernameHandoff` (`src/pipeline/index.ts`) only
advanced when `extractClaimedIdentity(...).username` was set. The shared
identity-extraction LLM prompt (`src/pipeline/stages/identity.ts`) contains
a literal `"Cairn AI"` example under its `fullName` guidance (added earlier
for OTP name-matching), which biases the extractor to classify any
"cairn ai"-shaped reply as a full name rather than a username — leaving
`claimed.username` empty, resetting `identity_status` back to
`awaiting_id`, and resending the same prompt, forever, for that customer.
Every sibling account-branch function (`runTransactionInquiry`,
`runBalanceInquiry`) already guards against this exact ambiguity with
`claimed.fullName ?? claimed.username`; `runAccountUsernameHandoff` was the
one holdout that never got that fallback.
**Fix:** Added the same `claimed.username ?? claimed.fullName` fallback to
`runAccountUsernameHandoff`. Safe here specifically because this path never
uses the claimed string for a BO lookup — it only relays the claim to a
human agent, who also sees the raw chat text — so accepting either field is
equivalent to accepting the raw claim.
**Rule:** When a shared LLM-extraction prompt has multiple call sites, and
some call sites already defend a field's ambiguity with an `a ?? b`
fallback, treat any call site *missing* that fallback as a live bug, not a
stylistic inconsistency — the ambiguity is a property of the shared
prompt/extractor, not of the specific call site, so every consumer of that
extractor needs the same defense or it will eventually hit the same failure
mode. Grep all call sites of a shared extractor whenever one of them is
found to need a workaround.

## L-047  2026-09-03  Customer replied "Yes, that's correct" to the receipt-confirm gate; bot re-asked instead of accepting it
**Trigger:** User reported the receipt-confirmation flow (RECEIPT_REASK_TEXT:
"Sorry, I didn't quite catch that — is the detail above correct? Please
reply YES or NO.") firing even though the customer had already answered
"Yes" right after the image upload. Live DB confirmed a real stuck
conversation (id 7051, `pending_receipt.askedCount: 2` — one re-ask short of
the handoff-to-human fallback).
**Root cause:** `isAffirmativeReply`/`isNegativeReply`
(`src/pipeline/stages/detect.ts`) tokenized the reply and required
**every** word to be an exact match in `CONFIRM_YES_WORDS`/`CONFIRM_NO_WORDS`.
"Yes, that's correct" tokenizes (via `/[a-z]+/g`, which splits on the
apostrophe) to `['yes','that','s','correct']` — "that" and "s" aren't
recognized words, so `.every()` failed and the reply matched neither yes nor
no. The same strict-match design also broke natural Tagalog phrasing like
"tama po", since the "po" politeness particle wasn't in either word set.
**Fix:** Added a `CONFIRM_FILLER_WORDS` set (that, this, it, is, are, s, the,
a, an, po, na) and filtered those out of the tokenized reply *before* the
`.every()` check, in both functions. Kept `CONFIRM_YES_WORDS`/
`CONFIRM_NO_WORDS` themselves exact-match — only the filler layer changed.
**Rule:** Any yes/no (or other closed-set) classifier built as "every token
must be in the exact-match set" will break the moment a real reply carries
ordinary filler (contractions, politeness particles, articles) around the
actual answer word — which real customers do constantly. When adding or
reviewing this kind of matcher, test it against a phrase with filler
attached ("Yes, that's correct", "tama po"), not just the bare word ("yes",
"tama"), before considering it done.

## L-048  2026-09-03  Re-ingesting a knowledge source deleted its chunks before the embedding call, and the embedding call failed
**Trigger:** While fixing L-047's underlying content (the "How to win in your
site?" owner correction ending in a dangling "Would you like me to share more
details about Slothack?" offer instead of suggesting a game — flagged by the
user reviewing a live transcript where "any game" got that non-answer),
re-ingesting the corrected text via `applyCorrection`/`ingestKnowledge`
threw `OpenAI embeddings 401: Incorrect API key provided`. The source's
`sop_chunks` rows were already gone by the time the error surfaced — the
correction had been deleted from the live knowledge base with nothing to
replace it.
**Root cause:** `ingestKnowledge` (`src/ingest/knowledge.ts`) called
`deleteChunksBySource(marketId, source)` and only THEN called `upsertChunks`,
which makes the network call to OpenAI to embed the new chunks before
inserting them. Any failure in that network call — an invalid/expired key,
a timeout, a rate limit — throws after the delete has already committed,
so "replace this source" degenerates into "delete this source" whenever the
embedding provider has a bad moment. This is a general data-loss footgun in
any "delete old, then create new" implementation of an update: the two
halves need to be ordered so the destructive half only runs after the
creative half has fully succeeded, not before.
**Fix:** Reordered `ingestKnowledge` to capture the old rows' ids first,
insert-and-embed the new rows, and only delete the captured old ids (by id,
never by source-file, so it can't touch the just-inserted new rows) after
that succeeds. Recovered the destroyed chunk by hand (re-inserted the
corrected text, temporarily borrowing a semantically similar sibling
correction's embedding vector as a stopgap pending a real re-embed once the
API key issue is resolved).
**Rule:** Any "replace X" operation built as delete-then-create must instead
be create-then-delete (or wrapped so the delete is conditioned on the
create's success) whenever the create half can fail — and a call to an
external provider (embeddings, LLM completions, third-party APIs) should
always be assumed capable of failing outright, not just returning degraded
results. Before merging any "idempotent re-upload"/"replace by source"-style
function, check which half runs first.

## L-049  2026-09-04  RISK GATE fired self_harm on ordinary gambling-loss language
**Trigger:** Owner flagged a live transcript (conversation 7182, market
Winmaya): customer asked about the Free Ball promotion, the bot explained
it, then the customer replied "I don't think there's any way to win here" —
clearly still about the promotion's odds. The RISK GATE's LLM judge (Layer
2, `src/pipeline/stages/risk-gate.ts`) classified it as `self_harm` at P0
anyway, and the bot sent the suicide-hotline script and escalated to
senior-support. Owner: a member simply expressing disappointment about not
winning should get empathy and realistic expectations, not a crisis
response.
**Root cause:** `llmRiskJudge` only ever received the single current
message (`englishText`), never the conversation history — unlike
`classifyIntent`, which already gets `historyText` specifically so
follow-ups are read in context, not isolation. Read alone, "no way to win
here" is genuinely more ambiguous than the same line read right after a
promotion explanation. That ambiguity combined with the (intentionally low,
0.4) confidence floor for high-stakes categories like self_harm was enough
to tip it over the line.
**Fix:** Threaded the same `historyText` that `classifyIntent` already uses
into `runRiskGate`/`llmRiskJudge`, formatted the same way ("RECENT
CONVERSATION:\n...\n\nCURRENT MESSAGE TO CLASSIFY:\n..."), and added an
explicit line to the classifier's system prompt: gambling/bet/promo-odds
skepticism ("no way to win", "I never win") is ordinary frustration
(category=null), not self_harm, unless the message is actually about
hurting themselves or ending their life. Deliberately did NOT lower the
0.4 confidence floor for self_harm/threat/account_takeover/fraud_victim/
underage — that floor exists precisely so a genuinely ambiguous, unexplained
expression of hopelessness still escalates; the fix is giving the judge
enough context to tell the two apart, not making it less sensitive.
**Rule:** Any safety/risk classifier that reads a single message in
isolation is missing the single cheapest source of disambiguation available
— what was just being discussed. Before tuning a safety-classifier's
prompt or confidence threshold to fix a false positive, check whether it
even receives the conversation history that sibling classifiers (intent,
etc.) already get; wiring in context it's missing is almost always safer
than loosening the classifier's sensitivity or bar for firing.

## L-050  2026-09-04  Fixing L-049's context-blindness created a DIFFERENT self_harm false-fire
**Trigger:** Owner pasted a live transcript, right after L-049 shipped: the
customer said "I don't think there's any way to win here" (correctly no
longer escalated, per L-049), then "I think i need to stop" — and got a
low-value generic reply that just reflected the first answer instead of
engaging with the new statement. Investigating why led to something more
serious: replaying "no way to win" → "I think i need to stop" live 6 times
in a row, the risk gate's LLM judge escalated all 6 as `self_harm` and sent
the crisis script — for what is, in a gambling context, near-certainly a
player saying they want to stop playing, not a suicide risk.
**Root cause:** L-049 gave the judge conversation history specifically so it
would read an ambiguous line in context instead of isolation. That fixed the
Free Ball case, but it cuts both ways: with history, the judge started
CHAINING "no way to win" (read as hopelessness) with "I need to stop" (read
as giving up) into an inferred suicidal narrative — something it would
never have done reading "I need to stop" alone, since that phrase carries no
self-harm signal by itself. Adding context without also telling the judge
NOT to chain an earlier losing-streak remark into inferred intent let it
manufacture a narrative that isn't there. (Without L-049's context change at
all, this specific phrase likely wouldn't have escalated either — but then
the Free Ball case would have kept false-firing. Both failure directions
come from the same underlying gap: the classifier had no explicit guidance
for "stop" in a gambling context, so it filled that gap with whatever
narrative the surrounding text suggested.)
**Fix:** Added an explicit carve-out to the same system prompt (not a new
mechanism): a bare "I need to stop" / "I'm done" / "enough for today" with
no separate, independent mention of hurting themselves or wanting to die
means stopping PLAY (responsible-gambling signal, category=null) — and the
judge must NOT chain it with an earlier losing-streak remark to infer
suicidal intent. Verified live: 5/5 replays of the same two-turn sequence
now get an empathetic, responsible-gambling-flavored reply (take a break,
set a budget/time limit) instead of escalating; a genuine self-harm message
in the exact same gambling-loss context (explicit "kill myself" and a
subtler "I just want it all to end") still correctly escalates both times.
**Rule:** When a safety classifier's fix is "give it more context," verify
the fix with MORE than one adjacent phrase from the same domain, not just
the one phrase in the original report — the added context can just as
easily manufacture a false positive by chaining two separately-benign lines
into a narrative as it can resolve one. Explicitly tell the classifier what
NOT to infer from combining context with the current message, not just what
the current message alone does or doesn't mean. And re-verify with several
live replays (not one) before treating a probabilistic LLM classifier's fix
as confirmed — a single passing draw does not prove a systematic fix, and a
single failing draw doesn't disprove one either; this bug and its fix were
both only visible across repeated runs (1/1 looked fine or broken either
way, 6/6 and 5/5 told the real story).

## L-051  2026-09-04  Deposit vs withdrawal verification asks were identical when Codary trains them differently
**Trigger:** Owner: deposit questions should require a receipt/slip upload,
but withdrawal questions should only ask for the username, following
Codary. Checked `ASK_ID_BY_INTENT`/`ASK_ID` (`src/pipeline/index.ts`): every
account-specific intent without its own override falls through to the
generic `ASK_ID`, which asks for "your username and a screenshot of your
transaction receipt/slip." Neither `deposit_not_credited` nor
`withdrawal_delayed` had an override, so both asked for a receipt/slip —
even though the real Codary KB template for this exact question
(`codary:checking-withdrawal`) asks for username only, no receipt/slip at
all.
**Root cause:** `ASK_ID_BY_INTENT` already existed specifically to give
per-intent overrides when the generic receipt/slip framing is a non-sequitur
(the file's own comment cites a prior live incident: "unlink my phone
number" got asked for a transaction receipt) — but nobody had checked it
against the withdrawal-status Codary template specifically, so a second,
narrower case of the same "generic ask doesn't match what this intent
actually needs" gap went unnoticed until the owner named it.
**Fix:** Added a `withdrawal_delayed` entry (username only), matching
Codary's real `checking-withdrawal` template. Left `deposit_not_credited`
with no override, since it should keep the generic username+receipt/slip ask.
**Rule:** When an owner states a per-intent (or per-topic) behavior
difference, check the actual trained KB content for BOTH sides of the
distinction before writing the fix from assumption or general-purpose
wording — the existing `ASK_ID_BY_INTENT` override table already had the
right mechanism for exactly this kind of gap, it just hadn't been checked
against this particular intent yet. Grep the KB (`sop_chunks`) for the
specific scenario named before guessing what the "right" wording should be.

## L-052  2026-09-05  A translated reply came back as a raw `{"translation": "..."}` blob instead of plain text
**Trigger:** Owner reported a Tagalog customer message got a bot reply that
was literally the JSON object `{"translation":"Naku, sorry po..."}`, brackets
and key name included, instead of the translated sentence.
**Root cause:** `OpenAIProvider.generate()` (`src/llm/openai.ts`) hardcoded
`response_format: json_object` on every call to the OpenAI API, with no way
for a caller to opt out. `renderInLang`/`askForDetails`
(`src/pipeline/index.ts`) call `generate()` with a plain-prose prompt
("Output ONLY the translated message — no quotes, no notes") and never
`JSON.parse` the result — but the forced JSON mode contradicts that
instruction, so the model resolved the conflict by inventing its own wrapper
key. `generate()`'s own documented contract (`src/llm/types.ts`) is free
text; only `classify()` is supposed to force JSON, and the Anthropic
provider's `generate()` never forces any response format — this was an
OpenAI-provider-only defect.
**Fix:** `generate()` now calls `chat()` with `json=false`, matching the
Anthropic provider and the documented interface contract. Callers that
actually want JSON (`generateReply`, `adaptTemplateReply`, etc.) already ask
for it explicitly in their own system prompt and parse it themselves, so
they're unaffected.
**Rule:** When a shared LLM-provider wrapper has ONE knob (like "force JSON
mode") applied uniformly to every call, check whether every caller actually
wants that behavior before trusting it — a provider-level default that
matches most callers but silently contradicts even one caller's own prompt
will surface as that one caller's output being corrupted, not as an error.
Verify a provider-layer fix like this against the REAL API directly (bypass
the mocked test provider, which never exercises this code path) before
calling it fixed.

## L-053  2026-09-05  A single-word reply ("gcash") flipped the whole conversation's language mid-thread
**Trigger:** Owner reported two live conversations where the reply language
flipped away from an established Tagalog thread on a weak, ambiguous
customer message: answering the bot's own "GCash or Maya?" with the bare
word "gcash" flipped the next reply to full English, and separately a
broken-English "i'm lose" did the same.
**Root cause:** `resolveReplyLang` (`src/pipeline/index.ts`) had its
sticky-lock/hysteresis completely disabled — `void cur; const lock = null;`
fetched the existing lock from the DB and then threw it away every single
call, re-resolving the reply language from scratch on every message with no
memory of the conversation's established language. Combined with
`looksClearlyEnglish`'s existing "a single marker-free Latin word counts as
English" rule (a deliberate carve-out for a DIFFERENT problem: cheaply
classifying input language without an LLM call), any bare one-word answer —
a brand name, a short fragment — got read as a confident English signal and
flipped the whole conversation, even though it says nothing about which
language the customer actually wants.
**Fix:** Added `isLanguageSwitchSignal`: a message only overrides the
conversation's established `reply_lang` when it has real signal (a Tagalog
marker word, at least two English-looking words, or a recognized greeting
like "hi"/"kumusta" — greetings are exempted since they legitimately set the
language of a fresh chat). Anything weaker now falls back to the
conversation's current `reply_lang` instead of being reclassified fresh.
**Rule:** A per-message classifier heuristic tuned for one purpose (cheap
input-language detection) is not automatically safe to reuse for a different
decision (whether to CHANGE an established conversation-level state) — the
same "single word = confident signal" shortcut that's a fine cost-saving
trade-off for detection becomes a bug when it's allowed to override memory
of what's already been established. Before shipping a fix like this, verify
it against BOTH directions: revert-and-confirm-fails (proves the test
actually catches the bug) and a full suite run compared against a baseline
of the SAME failures on clean HEAD (proves no new regression) — a naive
first version of this fix broke an unrelated greeting-detection test by
being too broad ("any single word" instead of "any single word that isn't
itself a greeting"), caught only because the regression test suite was run,
not assumed to still pass.

## L-054  2026-09-05  L-053's fix only protected weak signals; the owner wanted a FULL language lock
**Trigger:** After L-053 shipped (only a genuinely weak/ambiguous message
could no longer flip the established language), the owner asked for the
same treatment for "the other question[s]" too, not just "gcash". Scanning
real production history (`messages.lang_detected`) for the same shape
(short/English-detected customer message immediately after a Tagalog one)
turned up the expected short-answer cases already fixed by L-053 (usernames
like "kitzman"/"jona111", device names "iOS"/"iPHONE") — but ALSO several
complete, unambiguous English questions mid a Tagalog conversation ("How to
become VIP?", "I forgot my password", "how to download") that L-053's fix
does NOT protect, since those have real sentence-level content and were
never meant to be blocked by it.
**Root cause:** L-053 assumed "switch on any clear signal, protect only weak
ones" was the right policy — that was an unverified assumption about product
intent, not something the owner had actually confirmed. Asked directly
(rather than guessing again) whether a complete English question should
also stay in the established language: owner chose full lock — once a
conversation's language is established, NOTHING but an explicit request
("speak english please"/"tagalog na lang po") should change it, not even a
perfectly clear sentence in the other language.
**Fix:** Replaced the "does this message carry a strong-enough signal"
gate entirely. `resolveReplyLang` now: the customer's FIRST message
establishes the language from its content; every message after that is
locked to it, full stop, until `explicitLangRequest` fires. Rewrote
`tests/e2e/adaptive-lang.test.ts`'s first test, which had encoded the OLD
"follow the customer's current message" policy the owner just overruled —
kept it, but rewrote its assertions for the new lock+explicit-switch
contract instead of deleting the coverage.
**Rule:** When a bug report generalizes ("not just gcash, other cases too"),
don't assume your last fix's boundary was already the right one and just
widen it by guesswork — mine over the ACTUAL data (`messages.lang_detected`
here) for concrete other instances of the pattern, and when the found
instances split into "obviously the same bug" (short ambiguous answers) vs.
"a genuinely different, judgment-call case" (complete sentences in the other
language), put the judgment call to the person who owns the product
decision instead of picking a side. A fix that quietly narrows the owner's
first-hand feedback ("also the other question") to only the part that was
easy to justify from the existing test suite is not the same thing as
addressing what they actually asked for.
**Unrelated finding (flagged, not fixed):** while live-verifying the
explicit-switch path with "speak in english please", the reply for THAT
specific turn was a wrong, confusing "we cannot continue support if
inappropriate language is used" warning — a pre-existing RAG false-positive
(`docs/c9-all-reply-templates.md:2269`, an owner-trained abuse-warning
template that embeds close to any message containing the word "language",
same failure family as the `asksHowToWin`/`i'm lose` template-match gaps
already logged in `tasks/todo.md`). The language-LOCK mechanism itself
still worked correctly despite the wrong reply text — the very next message
was correctly answered in English, confirming the state change happened
even though that turn's content was hijacked by the unrelated retrieval bug.

## L-055  2026-09-05  L-054's full lock was symmetric; the owner's actual rule is asymmetric
**Trigger:** Right after L-054 shipped (full lock, either direction, only an
explicit request switches), the owner reported: an English-opened
conversation ("How can I withdraw?") got a genuine Tagalog follow-up ("Hi,
paano po ako mag-deposit?") and still replied in English. That's the
DIRECTION L-054 hadn't been tested against — L-054's own verification only
covered "Tagalog-opened conversation, does an English message flip it"
(answer: no, correctly). Nobody had checked the reverse direction before
shipping the symmetric rule.
**Root cause:** Assumed "lock is lock, both directions" from a single
data point (the owner's answer to one direction of my clarifying question)
without checking whether the other direction should behave the same way.
It doesn't: this market's default/brand voice is Taglish, English is an
accommodation — so real Tagalog content should ALWAYS win the reply
language, even overriding an English-established lock, while English should
NEVER win back except from the conversation's own opener or an explicit
request.
**Fix:** `resolveReplyLang` now checks `hasTagalogMarkers(rawText)` right
after the explicit-request check and BEFORE the "locked to whatever's
established" fallback — Tagalog content short-circuits straight to `'tl'`
regardless of the current lock. English never gets a symmetrical shortcut;
it's still only ever set from the conversation's first message or an
explicit request.
**Rule:** When a fix involves two symmetric directions (A→B and B→A) but the
evidence and the ask only ever demonstrated ONE direction, do not assume the
other direction wants the same treatment — a "lock" is a plausible-sounding
generalization, not a verified one. Test/verify BOTH directions with
concrete before-and-after evidence (live simulate calls covering each
direction explicitly) before calling a bidirectional design fixed, especially
in a domain (language/market default) where asymmetry is the norm rather
than the exception.

## L-056  2026-09-05  "any fishing game" got told we don't have fishing games, right after listing Fishing as an offering
**Trigger:** Owner reported the bot answered "any fishing game" with "We
don't have that specific game, but here's what we do offer: Slots, Live
Casino, Fishing, Arcade, Crash games, and Sports Betting" — self-contradictory,
since Fishing is right there in the "here's what we do offer" list, and asked
for it to instead recognize the context (Fishing IS a real category) and
confirm that to the customer.
**Root cause:** `namedTopicOutOfRange` (`src/pipeline/stages/gate.ts`)
correctly recognizes "fishing" as one of the site's real `TOPIC_SYNONYMS`
categories — that part worked. But when the KB has no dedicated article for
that category (no heading matches it), the STAY IN RANGE fallback in
`src/pipeline/index.ts` reused `noSuchGameReply` — a reply written for the
OPPOSITE situation (`asksAboutUnrecognizedGame`: a game/category that
genuinely isn't offered, e.g. a made-up title). "We don't have that specific
game" is simply false when the category is real; the fallback was never
given its own, honest reply for "real category, just no article for it."
**Fix:** Added `topicOfferedNoContentReply` (`gate.ts`): confirms the named
category exists ("Yes, we do have {category} games!") instead of denying it,
using the same topic→display-name mapping as the existing game list. Wired
into the STAY IN RANGE fallback in place of `noSuchGameReply`; the genuinely-
unrecognized-game path (`asksAboutUnrecognizedGame`) is untouched since that
one's "we don't have that" IS the honest answer there.
**Rule:** When a fallback reply is reused across two branches that both read
as "we have nothing to show for this," check whether the two branches are
actually the same claim — here one meant "this category doesn't exist" and
the other meant "this category exists but has no article," and conflating
them produced a directly self-contradictory sentence (the denial and the
listed offering in the same reply). A reused canned reply should be
re-examined against the SPECIFIC claim its new call site needs to make, not
assumed to fit just because the previous branch already handles "no content
to show."

## L-057  2026-09-05  The general-reply fallback happily engaged with a completely off-topic question
**Trigger:** Owner reported the bot engaged helpfully with a customer
message that had no connection to the platform at all (an unrelated
technical/coding question), instead of declining. Live-verified the exact
report before fixing: "Can you help me debug my Python code, I have a bug in
my for loop" got "Sige po, I can help with that 😊 Please paste the for-loop
code and the exact error..." from the live process.
**Root cause:** `generateGeneralReply` (`src/pipeline/stages/generate.ts`) is
the fallback used when SOP retrieval finds nothing for a non-sensitive
question. Its system prompt said "You MAY answer general, casual, or
common-knowledge questions helpfully and briefly" with no lower bound on
what counts as in-scope — the only hard restriction was "don't invent
brand-specific facts." A message with ZERO connection to the platform got
exactly the same "try to help" treatment as legitimate small talk ("are you
a bot?", "how do games work?"), because nothing in the prompt distinguished
the two.
**Fix:** Added an explicit instruction right after the "you may answer
general questions" line: if the message has no connection to the site,
games, deposits/withdrawals, promotions, or the account, do not engage with
that topic — reply with a fixed, brief decline ("Sorry, I'm not able to help
with that. Is there anything else I can help you with?" / Taglish
equivalent) and keep `needHuman=false` (a genuinely unrelated question isn't
something a human agent needs to handle either, same reasoning as the
existing STAY IN RANGE / no-such-game paths in L-056).
**Rule:** A "you may be helpful here" instruction needs an explicit lower
bound on scope, not just an upper bound on WHAT FACTS it's allowed to
invent — an LLM given permission to be a "friendly, helpful assistant" with
no topic boundary will happily follow an off-topic customer wherever they
lead the conversation, since nothing said not to. When adding a general
fallback path for genuinely unscoped questions, always pair "you may answer
casual questions" with an explicit "and here's what's out of scope, here's
the exact decline to give" — verify with a real out-of-domain probe (not
just an on-topic one) before considering the guard complete.

## L-058  2026-09-05  A bare username reply, mid-KYC, was never recognized — the bot re-asked for it
**Trigger:** QA report: after the AI correctly asks for a username only (the
recent ASK_ID_BY_INTENT work), the customer's reply — often just the bare
username with no surrounding phrasing, e.g. "kitzman123" — is not
recognized, across the AI CS widget, admin Console, and Telegram bot alike.
Reproduced live before fixing: turn 1 "my withdrawal is delayed" correctly
asked for the username; turn 2 "kitzman123" got a reply that never
progressed the conversation.
**Root cause:** `classifyIntent` re-runs from scratch every turn using only
the CURRENT message's content. A bare token like "kitzman123" has no verb or
account keyword, so it comes back `accountSpecific=false` — and the
top-level dispatch (`if (intent.accountSpecific) runAccountBranch(...)` in
`src/pipeline/index.ts`) has no other way to know we're mid-verification, so
it routes the reply into the general RAG/generate path instead. The
`identity_status='awaiting_id'` state existed in the DB the whole time, but
nothing before the dispatch ever checked it — a fresh, context-blind
classification of one bare message was trusted completely over a
conversation-level state that said otherwise.
**Fix:** Added `pending_kyc_intent` (migration 029): persisted alongside
`identity_status='awaiting_id'` by every account handler
(`runOtpProvision`/`runTransactionInquiry`/`runBalanceInquiry`/
`runAccountUsernameHandoff`), so it remembers WHICH specific handler asked.
The dispatch gate now checks it whenever a fresh classification says
non-account-specific: if `awaiting_id` and a pending intent is recorded, it
routes back into `runAccountBranch` with that persisted intent — reaching
`extractClaimedIdentity`, which already handled a bare token fine; it just
was never being called.
**Rule:** A per-turn classifier that re-derives everything from scratch
(no memory of prior turns beyond raw text history) will systematically
misread a bare, context-dependent reply to the system's OWN prior question —
this is the same shape of bug as L-055's language-lock fix (a fresh,
context-blind read of one message overriding a conversation-level state that
already knew better) and L-057's off-topic guard (a fallback with no
awareness of what came before). Whenever a pipeline stage sets a
conversation into an explicit "awaiting X" state and asks the customer for
something, the code that decides how to route the NEXT turn must check that
state BEFORE trusting a fresh, single-message classification — persist
enough about WHY the state was entered (not just that it was) so the next
turn can be routed back to the exact same handler, not just "some account
handler."

## L-059  2026-09-05  A stray test config value (template_match_threshold=0.1) was live in production, dominating the reply path
**Trigger:** L-057's investigation into the Tagalog empathy gap traced the
proximate cause to `config_overrides`: `PH: template_match_threshold = 0.1`,
`updated_by='test'`, dated 2026-08-20 — vs. the coded default of 0.7
(`getTemplateMatchThreshold`, `src/config/store.ts`). Production metrics
showed the verbatim-template delivery path (2,116 events) massively
outweighing the two empathy-instructed LLM paths combined (438 + 118),
meaning this single value was governing the DOMINANT reply path market-wide,
in both languages — not a narrow, single-scenario bug.
**Why this wasn't silently reverted:** Changing it is a market-wide behavior
change (it affects how confidently ANY canned template gets sent verbatim,
for every intent, not just loss complaints), so it was put to the owner as
an explicit decision rather than fixed silently, even though the
`updated_by='test'` stamp made it very likely a stray/forgotten value.
Owner confirmed: revert to the coded default.
**Fix:** Reverted via the application's own `setConfig('PH',
'template_match_threshold', 0.7, <owner email>)` (not a raw SQL delete) so
the change goes through the same audit trail (`updated_by`/`updated_at`)
the admin dashboard itself would produce — `listConfig('PH')` confirmed the
value and attribution updated. No code deploy/restart needed; `getConfig`'s
5-second cache picks it up on its own.
**Follow-on discovery:** Live-verifying the revert surfaced a SEPARATE, real
bug it had been masking: "Is there really no way to win on your platform?"
now reliably hit `asksAboutUnrecognizedGame`'s false-positive (fixed
separately, this same session — see the "no way to win" fix) instead of the
previous wrong-but-different symptom. Both needed fixing to actually reach a
good reply for this complaint shape.
**Rule:** A stamped `updated_by='test'` (or similarly non-owner) value
sitting in a LIVE config table is a strong signal of an accidental leftover,
but "strong signal" is not the same as "safe to silently revert" when the
value governs a wide-blast-radius, dominant code path — put changes like
this to the owner explicitly, with the evidence of scale (event counts,
what the coded default is, why the current value is suspicious) so they can
make an informed call, rather than either leaving a probable bug in place
indefinitely or fixing something a person once deliberately tuned without
asking first. And always re-verify with a live probe AFTER a config
revert — reverting one masking value can immediately surface a second, real
bug that the wrong config had been silently substituting a different wrong
answer for.

## L-060  2026-09-05  A "no way to win" complaint got the "we don't have that game" deflection
**Trigger:** Surfaced while live-verifying L-059's config revert:
"Is there really no way to win on your platform?" (the English translation
of a Tagalog loss complaint, "Wala po ba talagang panalo sa inyong
platform?") got `noSuchGameReply`'s "We don't have that specific game, but
here's what we do offer: Slots, Live Casino..." — reproduced 3x identically.
**Root cause:** `asksAboutUnrecognizedGame` (`src/pipeline/stages/gate.ts`)
false-positived: "on your platform" matched `ON_SITE_RE`, "is there" matched
`ASKS_ABOUT_GAME_RE`, no recognized topic was named, and "no"/"way"/"win"
survived the filler-word strip in `namesSpecificThing` — so the function
read a loss complaint as "asking whether an unnamed game/thing is
available." The function already excludes complaint-shaped text
(lose/talo/lugi/trash/scam/rigged/stingy/kuripot/refund/complain) for
exactly this reason; "no way to win" is the same complaint family in
different words that the exclusion list didn't cover.
**Fix:** Extended the exclusion regex to also catch "no way to win" / "not
possible/able to win" / "no chance"/"no winning" / Tagalog "wala...panalo".
**Rule:** Same shape as L-056 (a reused/adjacent gate serving the wrong
claim) and L-057 (a scope boundary with gaps) — a hand-maintained exclusion
list for "this is a complaint, not a real request" will always be
incomplete relative to how many ways a customer can phrase the same
complaint. When a false positive is found, check whether it's covered by an
EXISTING exclusion mechanism with a gap (extend that) rather than adding a
new parallel check — and treat "I fixed the reported bug" as an invitation
to immediately re-probe the same message/scenario live, since fixing one
masking layer (here, the config threshold) can expose a second real bug
underneath that only becomes reachable once the first one stops hiding it.

## L-061  2026-09-05  A screenshot was attached for a game only mentioned in passing
**Trigger:** Owner reported the SlotHack screenshot kept appearing on a reply
that only name-dropped SlotHack as one of several suggested alternatives
("aside from SlotHack, you may also try Daily Free... Pragmatic Play, PG
Soft, JILI, and Nextspin") — the customer never asked about SlotHack
specifically, it was one option among many.
**Root cause:** `ownerFixMedia` (`src/pipeline/index.ts`) deliberately scans
the FULL retrieval hit list past an owner `fix:` correction (which never
owns its own screenshot) to find a same-topic sibling chunk that does — a
real fix from 2026-08-24 (a "how to deposit using paymaya" correction
correctly finding the PayMaya screenshot). But `selectScenarioMedia`'s
selection is purely RETRIEVAL-SCORE-based (within a margin of the top hit) —
it never checks whether the reply text, or the customer's actual question,
is really ABOUT the topic the picked media belongs to. When a correction
merely mentions a game in passing and that game's own chunk happens to rank
within the margin anyway, its screenshot gets pulled in regardless.
**Fix:** Added `headingMentionedInText`: only keep `ownerFixMedia` when the
CUSTOMER'S OWN question names the scenario the picked media is for (strip
generic heading words like "what/is/how/to/general", check whether anything
distinctive that's left — "slothack", "paymaya" — appears in the customer's
message). Verified both directions live: the loss-complaint case now sends
no screenshot at all, while a genuine "what is SlotHack and how do I access
it?" question still gets the SlotHack screenshot.
**Rule:** Same shape as L-056/L-060 — a mechanism built to solve one real
problem (find the REAL screenshot for what a text-only correction is about)
had no way to distinguish "the topic this correction is fundamentally about"
from "a topic this correction happens to mention while talking about
something else," because its only signal was retrieval-score proximity, not
relevance to the actual question. When a media/content-selection heuristic
is score-based only, check whether the THING that's actually about to be
shown to the customer (the reply text, or their own question) genuinely
concerns the selected topic — score proximity answers "was this ranked
similarly," not "is this what we're actually talking about."

## L-062  2026-09-05  A confirm-ask about a named scenario got no screenshot at all
**Trigger:** Owner reported "what is slothack" got the correct RTP/highest-
winning-history explanation, then "May I kindly confirm whether you'd like
to access Slothack?" — with no screenshot, even though Slothack's own "How
to Access" image was right there in the retrieved hits (conversation 7542,
message 8615). Owner: "should show the slothack image, because the user
asking about slothack."
**Root cause:** The auto-send path's media gate
(`!isClarifyingQuestion(reply.reply)`) exists for a real reason — a
BRANCHING question like "which device, Android or iOS?" must not carry a
screenshot for an option the customer hasn't chosen yet. But
`isClarifyingQuestion` treats every reply ending in "which / kindly confirm
/ please confirm / ..." the same way, so it also suppressed media for a
reply that had ALREADY resolved the topic (named "Slothack" specifically)
and was only asking permission to continue to the next step — a
fundamentally different shape from an unresolved branch.
**Fix:** Narrowed the suppression at the call site: keep the media when the
reply (a) isn't a "which"-style branching question, (b) has real content
before the trailing question — not a bare tease like "May I kindly confirm
if you want to know details about our Spin Wheel promotion?" (conversations
6448/7141 — that shape has no resolved topic and must stay suppressed), and
(c) the media's own heading is actually named in the reply text (reused
`headingMentionedInText` from L-061).
**Rule:** A boolean gate built for one failure shape ("the topic is still
unresolved, don't show media for an unchosen option") will also catch a
different, superficially similar shape ("the topic is resolved, but the
reply ends in a courtesy question") unless the check is split on what
actually distinguishes them. Before reusing a "PROMISE_PATTERNS"-style
regex gate to block content in a NEW situation, verify the failure shape is
really the same one the gate was built for — "ends in a question" is not
the same claim as "the topic is still undecided."

## L-063  2026-09-05  L-062's fix didn't survive a multi-turn conversation; a second, unrelated media gap surfaced alongside it
**Trigger:** Owner re-reported the SAME symptom right after L-062 shipped
(v1.44.95): "what is slothack," asked right after an unrelated loss-
complaint exchange, still got no screenshot. Reproduced 100% (5/5 trials)
via `/chatbot/simulate` — L-062's reply-shape fix hadn't actually solved it
in this context.
**Root cause:** A completely different layer than L-062. Temporary debug
logging showed the LLM reranker (`rerankHits`) was silently dropping the
"How to Access Slothack" chunk from `retrieval.hits` entirely in this
conversational context (4/4 identical drops) — the judge scores each
candidate's fit to the query in ISOLATION, and "how to access X" fits "what
is X?" more weakly than X's own definition, even though both are
sub-sections of one scenario document. No reply-shape gating (L-062's fix
included) can help when the chunk isn't even in the hit list to begin with.
This is the exact same failure class `bestFix` already solves for owner
corrections, just never generalized to a topic's other chunks.
**Fix:** `retrieveSop` now also remembers the best-scoring sibling chunk
(same `source_file` as whichever non-correction hit actually SURVIVES
reranking — anchored on the survivor, not the pre-rerank top hit, since the
judge can drop either one) and reinstates it if dropped.
**Bonus finding while verifying:** Regression-testing across conversation
flows surfaced that L-061's "screenshot attached for a topic only mentioned
in passing" fix was NEVER applied to the `generatedMedia` (auto_send/LLM)
path — only to `ownerFixMedia` (the `fix:` correction path). Confirmed on
the then-currently-deployed code, independent of this session's other
changes: a loss-complaint reply that named SlotHack only as one of several
alternatives ("aside from SlotHack, you may also try Daily Free...") still
attached the SlotHack screenshot, because nothing in the `generatedMedia`
branch ever checked whether the CUSTOMER'S OWN question named the topic.
Fixed the same way L-061 fixed it for `ownerFixMedia`: require
`headingMentionedInText(heading, englishText)` there too.
**Rule:** Two lessons in one. (1) When a bug reproduces the same way
across MULTIPLE tries, don't stop at the first plausible mechanism that
touches the symptom — verify the fix against the ACTUAL failing
repro before declaring it fixed; a fix that's correct in isolation
(L-062's confirm-ask case, still true) can be no-op in a different context
if a different layer (retrieval, not reply-shape) is silently discarding
the very thing being gated. (2) A fix scoped to ONE of several code paths
that can produce the same customer-visible shape (here: two separate
"attach scenario media" branches, `ownerFixMedia` and `generatedMedia`,
both capable of producing a "mentioned in passing" reply) only closes the
gap in that one path — when verifying a fix, check whether the failure
shape has a sibling in a parallel code path before calling it done.

## L-064  2026-09-05  A brand-scoping filter used the wrong hit's company as its stand-in for "the customer"
**Trigger:** Owner reported a YesPH customer asking "what is slothack" got
Winmaya's own "How to Access" answer verbatim, including the literal
`https://slotshack.ai/en/WINMAYA` link — the wrong brand's URL sent to a
different brand's customer.
**Root cause:** `resolveTemplateDelivery`'s per-page brand scoping
(`src/pipeline/stages/gate.ts`) filtered candidate scenarios using
`top.company` (the WINNING RETRIEVAL HIT's own company tag) as a stand-in
for "the customer's company," with `topCompany == null` as an escape hatch
so untagged/shared rows always stay visible. But most gate/definition
chunks are THEMSELVES untagged — only per-brand specifics (screenshots,
links) get tagged — so whenever the winning hit for a turn was the shared
definition chunk, `topCompany` was null and the escape hatch let EVERY
brand's tagged sibling through unscoped, for a customer of any brand.
**Fix:** Thread the customer's ACTUAL company through and scope directly
against it (`s.company == null || s.company === company`), replacing the
`top.company` proxy. Also found, while fixing: only Winmaya has a "How to
Access Slothack" TEXT/link chunk at all (screenshots exist for all 9
brands, the link was only ever authored for one) — a separate content gap,
not invented/guessed for the other 8 brands, flagged to the owner instead.
**Rule:** When a filter needs to scope by "who is asking" (a customer, a
conversation, a session), scope by that ACTUAL identity — never by a
property borrowed from whichever candidate happens to have won an
unrelated ranking step. A proxy value looks correct in the common case (the
winning hit often does share the right brand) and only reveals itself as
wrong in the specific case where the proxy is absent/null (here: whenever
the winning hit was brand-neutral) — exactly the shape that's easy to miss
in testing and only surfaces later, live, as content leaking across a
boundary (brand, tenant, permission) it was never supposed to cross.

## L-065  2026-09-07  Three account-branch handlers extracted claimed identity from only the LATEST message, never the turn that actually gave it
**Trigger:** Owner shared a 2nd-round QA retest report (4 Sept 2026) flagging
"Context Retention" as still unresolved even after the username-only
verification flow shipped: "the system still fails to recognize usernames
already provided by the member... The AI repeatedly asks for the same
information." The same report ("Request Only Missing Information") is the
same root cause wearing different words.
**Root cause:** `runOtpProvision` (the OTP KYC path) already had a correct,
carefully-built fix for this exact class of bug (see its own long comment,
predating this one) — it gathers claimed identity across every customer
turn from the most recent identity ASK message onward, not just the latest
message, specifically so a username/name/phone given a turn earlier than
the current one is never lost. But that fix was never generalized: the
other three account-specific branches that gate on a claimed identifier —
`runAccountUsernameHandoff` (withdrawal/account-deletion/bonus-follow-up —
the exact intents QA was testing), `runTransactionInquiry`, and
`runBalanceInquiry` — each called `extractClaimedIdentity(conv.id,
inbound.text)` directly on ONLY the just-sent message. A customer who gave
their username on turn 1 and then said anything else on turn 2 (without
repeating it) got asked for the username again on turn 2, because turn 2's
own text alone had nothing to extract.
**Fix:** Extracted `runOtpProvision`'s windowing logic into a shared
`gatherClaimedIdentity(convId, currentEventId, currentText, askTexts)`
helper (`src/pipeline/index.ts`) and pointed all four handlers at it,
each passing the specific ask text(s) it can itself send (the OTP/
transaction path's `ASK_OTP_ID`, the balance path's `ASK_BALANCE_ID`, and
`runAccountUsernameHandoff`'s new `ALL_ASK_ID_TEXTS` — every ask string
across `ASK_ID_BY_INTENT` AND the generic `ASK_ID` fallback, since the
intent classified on a retry turn can differ from the intent that produced
the original ask). Also fixed two latent instances of the SAME bug class:
`runTransactionInquiry` and `runBalanceInquiry` were separately calling
`rawTextHasName(inbound.text, ...)` (also latest-message-only) to
cross-check a claimed name against BO's registered name — now use the same
accumulated window text the helper returns.
**Rule:** When a fix for "the AI doesn't remember what the customer already
said" is built for ONE code path, treat it as a pattern to extract and
apply everywhere the same shape of problem exists, not a one-off local fix
— a bug like this rarely lives in only the path it was first reported
against; check every sibling handler with the same "gate on a claimed
identifier" shape before calling it resolved.

## L-066  2026-09-07  A per-turn de-escalation tone was computed AFTER the template-reply branch had already returned, so an emotional customer's template answer never got it
**Trigger:** Same QA report as L-065, item A ("Complaint Lose Handling —
Tagalog Response Improvement"): "The AI tends to provide explanations about
RTP, game mechanics, or luck before addressing the member's frustration,"
specifically calling out Tagalog as lagging the English flow.
**Root cause:** Two compounding gaps, both in `src/pipeline/index.ts`'s
main reply-generation function. (1) `toneOverlayFor` (the per-turn,
tier-based de-escalation instruction — "acknowledge their feelings first,"
sourced from `config/deescalation-ph.json`) was only computed immediately
before the fallback `generateReply` call, which sits AFTER the
template-match branch's own early `return`. Any customer question that
matched an owner-approved KB *template* (category='template') — including
`sop_chunks` id 3106, "OUR GAMES — RTP — TAG", the exact Tagalog RTP/
game-fairness answer a loss complaint retrieves — got answered without
that tone ever being consulted, regardless of how upset the customer was.
(2) Even after threading the tone into `adaptTemplateReply` (the
LLM-adaptation step for templates with agent-fill placeholders), that
specific chunk has NO placeholder (`hasPlaceholder` false), so it was
delivered VERBATIM — the raw stored text, which opens directly with the
RTP explanation and contains no acknowledgement of frustration at all,
skipping adaptation (and the tone instruction) entirely.
**Fix:** Moved the `toneOverlayFor` call up before the template branch so
it's available to both paths, added a `toneOverlay` parameter to
`adaptTemplateReply` (mirroring `generateReply`'s existing one) instructing
it to open with the acknowledgement before the template's own content
(still keeping every fact from the template exactly as written — the
adaptation prompt already enforces that), and changed the
placeholder-adaptation gate from `hasPlaceholder` alone to `hasPlaceholder
|| tone` — so a de-escalation-worthy customer always gets the adapted
(acknowledge-first) version even for a verbatim-eligible template, while a
calm customer still gets the exact pre-written template untouched.
**Rule:** A de-escalation/tone signal computed for "the" reply-generation
call is not automatically available to every branch that can produce a
reply — check EVERY early-return branch upstream of where it's computed
(here: the template-match branch, which returns before ever reaching the
line that computed the tone) for whether it also needs the signal. And
separately: "verbatim template" and "de-escalation needed" are independent
axes — a template being pre-approved and fact-exact doesn't mean it's
psychologically well-ordered for every emotional state it might be
delivered into; the emotional framing has to be layered on by the pipeline
itself, since the static template text doesn't know who it's being sent to.

## L-067  2026-09-11  A bare "what is your link?" / "what is your website?" got the per-brand Slothack access steps instead of Codary's real (or absent) answer
**Trigger:** Owner-reported live transcript (YesPH): "hi what is your link"
got "You can access Slothack here, po: https://slotshack.ai/en/SPINHQ" +
the "Click Promotion → Select Slothack → Choose games with Green RTP"
steps — a real link, but the wrong one. Owner instruction: a generic
"what is your link" / "what is your website" ask must get the correct
Codary answer, not the Slothack page; Slothack should only be offered when
the customer actually asks about Slothack.
**Root cause:** `src/pipeline/index.ts`'s template fast-path (`_tmplHits`)
ranks every `category='template'` chunk above the market's threshold purely
by retrieval score. The per-brand "What is SLOTHACK? — How to Access" chunk
contains a real URL and the words "link"/"access", so it scores well
against ANY link/website question — and for every brand except Winmaya,
Codary has no dedicated "here is our official website" chunk at all (`git
grep`/DB check: only `sop_chunks` company='Winmaya', heading "DOWNLOAD APP —
WEBSITE LINK (Normal Link)" exists; `docs/c9-all-reply-templates.md` shows
"What is the YESPH/SPINHQ/... website?" was captured as a bare heading with
no answer ever trained under it). With nothing closer to compete, the
Slothack chunk won by default even though the customer never named it. This
is the same failure shape `rescueWinRateChunks` (gate.ts) had already found
and fixed for "how can I win" — a local `mentionsSlothack` gate existed
there, but only guarded that one rescue path, not the main template
fast-path everything else routes through.
**Fix (first attempt, insufficient):** Extracted the local regex into an
exported `customerMentionsSlothack` (`src/pipeline/stages/gate.ts`) and
applied it as a filter on `_tmplHits` only, in the main fast-path
(`src/pipeline/index.ts`, right after the threshold filter). Live
re-verification against the restarted process showed the bug still
reproduced — same content, just reworded ("Our Slothack link is: ..."
instead of "You can access Slothack here, po: ..."). The reply wasn't
coming from the verbatim template fast-path (`top`) at all; it was
synthesized by the free-form generation step, grounded on `retrieval.hits`
— which the first fix never touched, only its `_tmplHits` derivative.
**Fix (actual):** Moved the `customerMentionsSlothack` filter to apply
directly on `retrieval.hits`, immediately after `retrieveSop` returns and
before `retrievalEmpty` is computed, so every downstream consumer (template
fast-path, free-form grounded generation, media selection) reads from the
same already-filtered set — removed the now-redundant filter on
`_tmplHits`. Re-verified live: "hi what is your link" / "what is your
website" now get Codary's real `ABOUT WEBSITE — ABOUT WEBSITE` chunk (a
brand-neutral, factual "about our site" answer) or an honest "not sure
which link you mean" fallback when nothing on-topic is grounded; "what is
slothack" / "how do I access slot hack" are unaffected (screenshot still
attaches, Slothack steps still delivered) since those messages legitimately
mention it. `rescueWinRateChunks` now calls the same exported helper
instead of duplicating the regex.
**Rule:** When a chunk needs to be excluded from competing for an answer,
filtering one derived VIEW of the retrieval hits (like `_tmplHits`) is not
the same as filtering the shared hit list itself — a free-form generation
step reading the unfiltered `retrieval.hits` for grounding will still
surface the excluded content, just paraphrased, so a "confirmed live"
check after deploying is what caught this, not code review or tests. A
per-scenario mention-gate ("only let chunk X compete when the
customer actually named X") protects exactly one call site unless it's
exported and applied at the shared ranking step every reply path funnels
through. When a chunk is generic-sounding enough to win unrelated questions
by accident (contains a real link, the word "access", etc.), check whether
its guard needs to live on the shared `retrieval.hits` list itself, not just
one rescue function or one derived view of it that happened to surface the
bug first.

## L-068  2026-09-11  Once L-067 stopped the Slothack mis-fire, "what is the link" / "what is the website" escalated to a human for every brand except Winmaya, even though the real domain was trained in Codary all along
**Trigger:** Owner-reported live transcript (YesPH), immediately after
L-067 shipped: "what is the link" got "could you please tell me which link
you mean? ... registration, download, deposit, or withdrawal" — a vague
LLM-generated clarifying question, not a Codary answer. Owner instruction:
this must also give the correct Codary answer about the website link, and
it needs to work for every company, not just the one being tested.
**Root cause:** Every brand's real registered domain IS trained in
Codary — but only inside the "HOW TO REGISTER" scenario's own "Link
register:" (EN) / "Link sa pag-rehistro:" (TL) line, alongside the
registration steps, never as its own standalone "what is your website"
chunk (Winmaya is the sole exception, with a dedicated "DOWNLOAD APP —
WEBSITE LINK" chunk carrying the identical URL). A bare "what is the link"
question has near-zero topical similarity to a heading about registration
steps, so plain retrieval never surfaces it — the conversation fell to
`retrievalEmpty`/low confidence and correctly (per the RAG escalate-on-empty
rule) but unhelpfully handed off to a human, for 8 of the platform's 9
active brands, even though the real answer existed in Codary the whole
time.
**Fix:** Added a deterministic "rescue by content" gate, same shape as
`rescueWinRateChunks`/`rescueTopicChunks`: `asksForWebsiteLink` (gate.ts)
detects a bare link/website ask while explicitly excluding messages that
name a specific feature (Slothack, referral, download, telegram, deposit,
promo, etc.) so those keep routing through their own existing flows;
`rescueWebsiteLink` extracts the URL straight out of the customer's own
brand's HOW TO REGISTER chunk via the `Link register:` / `Link sa
pag-rehistro:` line (returns null — never invents a domain — when no such
content is trained for that brand, e.g. C9, which correctly still falls
through to a human handoff); `websiteLinkReply` builds the bilingual canned
reply. Wired into `index.ts` as a new deterministic gate ahead of the
retrieval-based template fast-path, mirroring `asksHowToWin` +
`rescueWinRateChunks`'s placement and structure.
**Rule:** A fact can be TRAINED in Codary without being ANSWERABLE by
retrieval, when it only exists as an incidental detail inside a
differently-focused scenario (registration steps, in this case) rather
than its own dedicated chunk. Fixing a mis-retrieval (L-067) can uncover a
second, adjacent gap — the content existed and was safe to use, but
nothing was pulling it out — so after silencing a wrong answer, re-check
live whether the honest fallback that replaces it (human handoff,
low-confidence) is actually the best available outcome, or whether a
"rescue by content" extraction can turn it into a real answer instead. And
when the owner asks to "update this for all companies," verify company-by-
company with a real query per brand (including one you expect to have NO
trained content) rather than fixing the one brand mentioned in the report
and assuming the rest follow the same pattern.

## L-069  2026-09-11  L-068's website-link rescue gate worked as the conversation's first message but was never reached once mid-conversation, because an EARLIER ambiguity-clarify branch returned first
**Trigger:** Owner re-reported, right after L-068/v1.44.101 shipped: "what
is the link" — same exact text that had just been verified working — still
got an LLM-improvised "Which link are you looking for—registration, app
download, deposit, or withdrawal?" question, "still like this."
**Root cause:** All of this session's live verification for L-067/L-068 had
used a FRESH sandbox session per test (a new `sessionId` per curl call), so
every check was effectively "the customer's first message." The owner's
actual test used the sandbox widget's persistent, `sessionStorage`-backed
session — a real, multi-turn conversation (opening greeting, then the
question) — and `asksForWebsiteLink`'s new gate (index.ts) sits AFTER an
older branch: `namesOwnTopic` decides whether a short mid-conversation
message is self-contained enough to skip context-based disambiguation, and
its keyword list already had "website" but not "link". So a bare "what is
the link" only skipped disambiguation as the FIRST message in a
conversation (`midConversation` false, the whole `leansOnContext` branch
never runs); from the second turn on, `leansOnContext` fired,
`contextualizeQuery` judged the bare "link" ambiguous out of context, sent
its own clarifying question, and returned immediately — never reaching the
website-link rescue gate at all, regardless of how correct that gate was in
isolation.
**Fix:** Added "link" to `namesOwnTopic`'s keyword list in
`src/pipeline/index.ts` (`website` was already there) — one-line change, no
new function.
**Rule:** A verification pass that always starts a brand-new session tests
"is this gate reachable at all" but silently skips "is this gate reachable
from where a real customer's message actually lands" — an EARLIER
mid-conversation-only branch (context disambiguation, pending-issue resume,
etc.) can return before a fix's own gate is ever reached, and that failure
mode is invisible unless at least one live check is deliberately run as
the conversation's second-or-later turn, not just its first. This is the
same "confirmed live" checking that caught L-067's incomplete first
attempt, just one level deeper — verify not only that the answer is right
when reachable, but that a normal multi-turn conversation actually reaches
it.

## L-070  2026-09-12  "i didn receive otp when register" (typo dropped the apostrophe AND the "t") was misclassified as a general how-to question and answered from a stale pre-AI screenshot macro; a same-pattern gap also hit registration-status questions
**Trigger:** Owner-reported live transcript: "didnt receive the otp when
register" got asked for a screenshot; the owner sent the screenshot, and
the AI replied "Thanks for the screenshot! I don't see a receipt or a
question with it — what can I help you with?" Owner instruction: this
should be asking for username and phone number, and it needs to work for
every company, not just the one being tested.
**Root cause:** Two independent bugs in `src/pipeline/`, both pipeline-
core (apply to every market/brand), both surfaced live within the same
hour across two different conversations while investigating this report:
1. `isGeneralOtpQuestion` (intent.ts) exists to catch generic "how do I
   get an OTP" questions and NOT downgrade them into the identity-verified
   flow. Its negation detector recognized "didn't"/"didnt" (`didn.?t`) but
   not a typo that also drops the trailing "t" — "i didn receive otp when
   register" (conversation 8258) and "i didn receive otp when register"
   (conversation 8250) both matched none of the negation phrases, so a
   genuine complaint got downgraded from the classifier's own
   `otp_not_received` to `faq_how_to`. That path is grounded in Codary's
   pre-AI human-agent SOP macros (`sop_chunks` id 3567/3568, "ACCOUNT —
   ACCOUNT"), which predate the deterministic OTP flow and instruct
   attaching a screenshot of the registration page — a leftover human-
   agent instruction, not something the current identity-verified flow
   (`runOtpProvision`, which asks for full name + phone and never needs a
   screenshot) ever asks for.
2. Separately, in a sibling conversation (8250, message 9356 "keep can
   recieve my otp"), the classifier returned `intent: 'otp_not_received'`
   but `accountSpecific: false` — an internally inconsistent LLM output,
   since there is no legitimate general-question reading of
   `otp_not_received` once `isGeneralOtpQuestion` has already filtered
   those out. This also routed to the general RAG path and produced the
   same screenshot ask (`sop_chunks` id 3245/3246, "Holding First — IF
   CAN'T RECEIVE OTP WHILE LOGGING IN BY PHONE NUMBER").
3. A third, related gap (same conversation 8250, message 9386): a
   registration-status question ("is my registration done or still
   pending?") classified as `kyc_verification`, which has no entry in
   `ASK_ID_BY_INTENT` (`src/pipeline/index.ts`), so it fell to the generic
   `ASK_ID` fallback and got asked for "a screenshot of your transaction
   receipt/slip" — nonsensical for a non-transaction question. This is the
   exact L-045 pattern (a fallback wrong for one intent is usually wrong
   for its untested siblings) recurring for an intent L-045's own fix
   never got extended to.
**Fix:** `isGeneralOtpQuestion`'s `didn`/`haven`/`can` negation patterns
rewritten from ad hoc `X.?t`/`Xt?` wildcards to a consistent
`X(?:'?t)?` form, which now matches the full word, the apostrophe-dropped
typo, AND the trailing-letter-dropped typo uniformly (also fixed a
pre-existing, previously-unnoticed gap this same rewrite caught: `can't
receive`, with the apostrophe present, matched none of the old patterns
either). Added a deterministic guardrail in `classifyIntent`: once
`otp_not_received` survives the `isGeneralOtpQuestion` check, force
`accountSpecific = true` regardless of the model's own flag, closing gap
#2 without depending on the LLM to be internally consistent. Added
`kyc_verification` to `ASK_ID_BY_INTENT`, asking for username + phone
instead of a transaction receipt.
**Rule:** A typo class ("didn't" → "didnt") is not fully handled until
you also check the NEXT typo in the same family ("didnt" → "didn", the
apostrophe AND the letter both dropped) — mobile/informal typing drops
characters incrementally, not just punctuation. When a heuristic
negation/affirmation regex is built from several ad hoc per-phrase
patterns (`X.?t`, `Xt?`, `X.?t received`, …), rewrite it as one
consistent form instead of patching each phrase separately — the ad hoc
originals had silently differing typo tolerance from each other (`didn.?t`
tolerated a dropped apostrophe, `cant?` did not), and a consistent form
makes gaps visible instead of needing to be independently rediscovered
per phrase. And per L-045's own rule, restated because it recurred: when
a generic fallback is wrong for one intent, grep every OTHER intent
sharing that fallback (`ASK_ID_BY_INTENT` in this case) before calling
the fix done, including intents not mentioned in the current report —
`kyc_verification` had the same gap `balance_inquiry`/`account_locked`/
`change_contact` were fixed for months earlier, just never checked.

Separately, a process incident during THIS fix's own deploy: staging
`src/pipeline/index.ts` with plain `git add <file>` swept in a large,
unrelated, still-unfinished WIP feature (brand-status gating, team
auto-assignment) that was already sitting uncommitted in that same file
before this session started — because `git add <file>` stages the file's
ENTIRE diff against HEAD, not just the lines just edited. The resulting
commit (tagged v1.44.103) referenced `getBrandStatusByName` /
`assignAvailableAgent`, both defined only in OTHER still-uncommitted
files. Restarting PM2 with only v1.44.103 committed (the correct,
intentional half of a stash-before-restart per the standing PM2-restart
rule) crash-looped production for about 40 seconds before the WIP was
restored from stash to recover. Corrected with a follow-up commit
(v1.44.104) that reset `index.ts` to the last clean commit plus only the
intended hunk, verified this time by diffing against the parent commit
and typechecking/testing a tree with every OTHER uncommitted file
stashed out — i.e., actually proving the commit was self-contained,
instead of assuming "the file I edited" equals "the diff I intend to
commit." **Rule:** before `git add` on a file `git status` already showed
as modified BEFORE you touched it, run `git diff HEAD -- <file>` and
confirm every hunk is one you intend to ship — commit failures from this
particular mistake are invisible in a diff of your own edit region and
only show up as a runtime crash on the next restart.

## L-071  2026-09-12  A stale 'awaiting_id' identity ask had no expiry, so it silently hijacked a confidently-classified, completely unrelated question days later
**Trigger:** Owner asked, broadly, for the AI CS/Console/TG Bot to more
accurately recognize customer intent (EN + TL) and always reply in the
customer's own language, without citing a specific example. Per this
codebase's own established convention (never guess — ground every fix in
a real DB-observed failure), pulled recent live conversations before
proposing anything, rather than speculatively rewriting the classifier or
language-lock logic.
**Root cause:** `conversations.identity_status='awaiting_id'` +
`pending_kyc_intent` (set whenever the bot asks a customer to verify
themselves, `src/pipeline/index.ts` `setIdentityStatus`) had no expiry.
A "reply sent while mid-KYC" fallback exists (L-065) so a bare username
sent right after the ask still routes correctly even though it doesn't
look account-specific alone — but with no time bound or check on whether
the NEW message even looks like an identity answer, that same mechanism
can replay a days-old, forgotten ask onto a fresh, confidently classified,
completely different question. Confirmed live: Telegram conversation id
6236 (chat `telegram:5091214649`, 2026-09-07→09-11, 56 customer messages,
**0 agent replies**, 9 unresolved handoff events). A `bonus_not_credited`
ask from Sept 8 was still being replayed on Sept 11 against "How can I
join a promotion from your site?" (freshly classified `faq_how_to`,
confidence 0.74) — the bot's actual reply was the stale account-
verification ask. The customer then explicitly said "No need for
username. I just want to ask any available promotion on your site" and
got the **identical** stale reply again. Separately, in the same
conversation, "Can I see the name registered to the number linked to my
withdrawal?" was asked 5 times (English and Tagalog) and got a different
wrong intent every time (`change_contact`, `faq_how_to`,
`transaction_inquiry`, `withdrawal_delayed`), always at confidence
0.20-0.34 — no `KNOWN_INTENTS` bucket fit "show me a detail already
registered on my account."
**Fix:** New `conversations.identity_status_at` column (migration 036),
stamped on every `setIdentityStatus` transition. The mid-KYC replay gate
now only honors a replay when (a) it's within the market's existing
session-gap window (`getSessionGapMinutes` — the SAME "treat this as a
new session, drop the old topic" concept already used elsewhere in this
file for conversation memory) AND (b) the current message itself looks
like it's providing an identifier, checked via `extractClaimedIdentity`
(the same extractor already used elsewhere in this file) rather than
trusting the fresh classifier's own confidence as a proxy — a confidence
gate would have still wrongly replayed the "No need for username..."
message, since its own fresh classification was itself low-confidence
(0.22) despite clearly not being an identity answer; the content-shape
check doesn't have that blind spot. When a replay is declined, the stale
state is actively cleared (`setIdentityStatus(..., 'none')`) instead of
left to be silently retried. Separately, `intent.ts`'s SYSTEM prompt now
routes "can I see a detail registered on my account" questions to
`kyc_verification` (which already has a proper `ASK_ID_BY_INTENT`
override from L-070 — username + phone, not a screenshot).
**Rule:** A state machine that "remembers" something across turns
(`pending_kyc_intent`, or any similar sticky flag) needs an explicit
answer to "when does this stop applying?" from the moment it's designed —
not just "does a fresh message match it," but "is this still the SAME
conversation thread, or has the customer clearly moved on?" A mechanism
built to fix one narrow case (L-065: a same-turn bare reply with no topic
of its own) can, without an expiry or shape check, silently swallow a
completely different, well-evidenced, high-confidence case it was never
meant to cover. When investigating a broad, non-specific improvement
request ("make X more accurate") with no cited example, pull real
conversations and look for the ACTUAL failure pattern rather than
speculatively touching well-tuned, already-iterated logic (the language-
lock in this same investigation, `resolveReplyLang`, was left untouched
because no new evidence of a mismatch was found — three prior live-bug
rounds, L-053 through L-055, already tuned it, and blind changes risk
undoing that tuning).

## L-072  2026-09-12  A brand-new feature (company_content_aliases) shipped covering only 2 of 7 company-scoped content lookups — the OTHER 5 lived in a different file the plan never surveyed
**Trigger:** Owner asked to create a new company "Acemaya" permanently
linked to follow YesPH's content. Immediately after shipping and linking
it (v1.44.106), the owner's own next request ("create a per-company
production URL") became the live test: asking Acemaya's new URL "what is
your link" did NOT return YesPH's domain — it answered an unrelated
Facebook-page question instead.
**Root cause:** The shipped fix (`resolveContentCompany`, called from
`searchSop` in `src/retrieval/pgvector.ts` and `getMediaForChunk` in
`src/retrieval/media.ts`) was scoped correctly for PLAIN retrieval, but
`src/pipeline/stages/gate.ts` has a whole separate family of deterministic
"rescue by content" queries — `resolveTemplateDelivery`'s `scopeCompany`,
`resolvePromoList`, `rescueTopicChunks`, `rescueWinRateChunks`, and
`rescueWebsiteLink` — that each independently query `sop_chunks` scoped by
`company`, bypassing `searchSop`/`getMediaForChunk` entirely. These are
themselves the product of several earlier live-bug rounds (L-045, L-067,
L-068) each adding its own bespoke company-scoped shortcut for a specific
answer-quality problem. The original plan identified "the two low-level
functions" as sufficient coverage without actually grepping for every
other place `company` gates a `sop_chunks`/`knowledge_media` query — a
narrower survey than this codebase's own L-045 rule calls for.
**Fix:** All five gate.ts functions now resolve their company through
`resolveContentCompany()` too, same as the original two. Added a
regression test exercising `rescueWebsiteLink` directly through an alias
(the one that actually broke), not just the generic retrieval path.
**Rule:** When adding a new cross-cutting mechanism (a scoping rule,
a fallback, an alias) that needs to apply to "every X," grep for EVERY
direct query/filter on the relevant column across the WHOLE codebase
before considering the mechanism complete — not just the function(s) the
initial design happened to center on. `gate.ts`'s rescue functions exist
specifically BECAUSE plain retrieval (`searchSop`) wasn't good enough for
several real scenarios; any future "fix X for every case" work in this
codebase should expect a similar shadow set of bespoke bypasses to exist
and check for it explicitly, the same way L-045's "check every sibling
intent sharing a fallback" rule generalizes to "check every sibling QUERY
sharing a scoping concept." The fastest way to catch this class of gap:
immediately live-test the new mechanism against a DIFFERENT feature than
the one it was designed and tested against (here, the website-link
feature, tested minutes after shipping only the alias infra) — a real
end-to-end check surfaces missed call sites that a plan file, however
carefully reasoned, can miss when it centers on a specific model of "how
this content gets queried" as fact rather than verifying it against every
call site.

## L-073  2026-09-12  New per-company shareable chat link (/chatbot-:company)
**Trigger:** Owner asked for a production URL per company, pattern
`https://cs-chat.96ghq.com/chatbot-{company}`. Clarified first (the
existing `/chatbot`/`/chatbot-sample` pages are explicitly sandbox/dry-run
test tools — no real LiveChat/Telegram logging or human handoff queue):
confirmed the owner wanted a real, shareable AI-chat link scoped to one
brand (not full LiveChat/Telegram integration, which would need that
brand's own LiveChat group or Telegram bot set up first).
**What shipped:** New `GET /chatbot-:company` route
(`src/server.ts`), validated against the existing `CHATBOT_COMPANIES`
whitelist (404 for an unknown company), serving a new
`chatbotCompanyPage(company)` — customer-facing copy, no "test/sandbox"
framing. The shared `chatbot-plugin.js` widget script gained a
`data-lock-company` flag: when set, it hides the company-switch dropdown
the internal multi-brand test pages still need, and swaps the header to
"{Company} Support" / a friendlier subtitle. Verified live that Fastify's
router still matches the pre-existing static `/chatbot-sample` and
`/chatbot-plugin.js` routes before ever falling through to the new
parametric `/chatbot-:company` one (not just assumed from router docs).
**Note for the owner:** these links still use the sandbox dry-run pipeline
path under the hood — real, live AI answers from the actual knowledge
base, but conversations aren't routed to a per-brand LiveChat/Telegram
queue. A handoff still gets logged and IS visible to a human agent via the
admin Conversations queue (searchable by its `__sandbox__:` chat id), but
nobody is automatically notified the way a real LiveChat/Telegram handoff
would — an agent has to know to check.

## L-074  2026-09-12  Companies self-service admin page (v1.44.108): a migration-timing bug caught before shipping, and an internal-notes leak caught right after
**Trigger:** Owner asked to manage companies (name + optional
"follow this company's content" + shareable URL) from the admin page
instead of a hand-edited hardcoded array + a manual deploy each time.
**What shipped:** New `companies` table (migration 038, market-scoped)
replacing the hardcoded `CHATBOT_COMPANIES` array in `src/server.ts`.
`src/admin/companies.ts`: `listCompanies`/`createCompany`/`deleteCompany`
(name validated as a clean `/chatbot-{name}` URL segment; an optional
`sourceCompany` reuses the already-shipped `company_content_aliases`
table) and `normalizeCompanyDb` — the DB-backed replacement for the old
array lookup, with an on-write-invalidated cache so a company just added
is usable immediately, not after a staleness window. New admin API routes
gated by `canEditConfig`. New "Companies" admin page modeled directly on
the existing `Users` component.
**Bug caught before shipping:** the table's seed data (migrating today's
hardcoded list) can't be baked into the migration SQL — migrations run
BEFORE `reconcileMarketsToDb()` populates the `markets` table
(`src/server.ts` boot sequence), so a `WHERE m.code = 'PH'` seed `INSERT`
at migration time silently matches zero rows and seeds nothing. Caught by
actually running the new admin-API test against a fresh migrated DB
(per this codebase's own convention of testing against a real, migrated
instance, not just reading the SQL) rather than assuming a migration with
correct-looking SQL would work. Fixed with `seedDefaultCompaniesIfEmpty()`,
an idempotent bootstrap function called after `reconcileMarketsToDb()`,
same shape as the existing `seedOwnerIfEmpty()`. **Rule:** a migration
that seeds data referencing another table populated by an application-level
bootstrap step (not a migration) needs to run AFTER that bootstrap, which
migrations structurally cannot do — check the boot sequence order before
writing a seed `INSERT` into a migration, not after it silently no-ops.
**Bug caught right after shipping, via live testing:** the "🧠 AI handoff
summary" (an internal note, sent with `visibility:'agents'` — meant for a
human agent only) and the action/lang/confidence debug status line were
BOTH visible in the reply text on a real `/chatbot-:company` production
link. `CapturingLiveChatClient` never tracked event visibility at all, and
`simulateReply` joined every captured message into the reply regardless —
this bug therefore predates the companies feature entirely (it would have
leaked on `/chatbot`/`/chatbot-sample` too, just unnoticed since those are
internal tools where seeing "everything" reads as a feature, not a leak).
Fixed with a `locked` flag threaded from the widget (`data-lock-company`)
through `/chatbot/simulate` to a new `hideInternalNotes` param on
`simulateReply`. **Rule (reinforcing L-072):** shipping a new customer-
facing surface is itself a good forcing function to catch a LATENT bug in
shared code that a purely-internal surface was masking — live-test the
new surface against realistic customer scenarios (here: "talk to a human
agent," which triggers the handoff-summary code path), not just the
happy-path scenario the feature was built for.

## L-075  2026-09-12  A "revert-to-HEAD-then-reapply-my-hunk" isolation pass silently dropped an entire OTHER unrelated WIP feature from server.ts for two deploy rounds, caught only by directly grepping for it afterward
**Trigger:** Investigating the owner's next request (fullscreen chat)
led to re-examining `server.ts`, where `git diff HEAD` on the fully
WIP-restored file came back completely empty — meaning the working file
exactly matched committed HEAD, with NO other uncommitted WIP at all, when
`src/server.ts` was known (from the very start of this session) to carry a
substantial unrelated in-progress feature (per-brand Telegram bot routing,
`/telegram/webhook/:brandId?`, ~90 lines).
**Root cause:** The staging discipline from L-070 (revert a WIP-entangled
file to the last clean commit, reapply ONLY the intended hunk, verify a
clean diff, commit) is correct for STAGING a commit — but this session's
practice of restoring the OTHER WIP afterward via `cp <backup> <file>`
had no equivalent verification step. During the v1.44.107 round, the
WRONG backup file was used for this restoration (an older one, from
before that round even started, rather than the one taken immediately
before THAT round's own isolation pass) — the older backup happened to
still carry the telegram WIP, so this went unnoticed; by the v1.44.108
round, the backup being restored no longer had it, and nothing checked.
Two full deploy rounds (v1.44.107, v1.44.108) ran in production with this
entire feature silently absent from the file — with zero real customer
impact only because no brand had a Telegram bot token configured yet
(confirmed via `SELECT ... FROM brands WHERE telegram_bot_token IS NOT
NULL` before treating this as urgent), not because of any safeguard.
**Fix:** Restored the missing block from an earlier, verified-correct
backup (diffed against that backup's own contemporaneous git tag to
extract exactly the telegram-routing hunk in isolation, since the backup
itself also contained now-superseded in-progress company-url work).
Verified immediately via `grep -c` for the restored identifiers AND a
`git diff HEAD` line-count sanity check, before doing anything else with
the file — not after the next unrelated task surfaced it by accident.
**Rule:** every time an "other WIP" restoration copies a backup file back
into place, immediately verify it (`git diff HEAD -- <file>` should show
the FULL expected other-WIP diff, not an empty or suspiciously small one;
grep for a few identifiers known to belong to that WIP) as its own
explicit step, in the same turn as the restore — never assume a `cp` from
"the backup" succeeded correctly just because the command didn't error.
When multiple backups of the same file accumulate across several rounds
in one session (this file alone had 5 across this session), name/track
them by what round they precede clearly enough to not grab a stale one,
or prefer diffing the CURRENT file against the immediately-prior git tag
to reconstruct exactly what changed, rather than trusting a scratch-file
copy's provenance from memory.

## L-076  2026-09-12  Per-company chat links go fullscreen (mobile-safe) + Acemaya's Telegram bot connected (v1.44.109)
**Trigger:** Owner: drop the floating bottom-right bubble on
`/chatbot-:company` links, show the chat fullscreen instead, with mobile
support. Separately, owner supplied a live Telegram bot token to connect
to Acemaya.
**What shipped:** New `data-fullscreen` flag on the shared
`chatbot-plugin.js` widget (set only by `chatbotCompanyPage`/the
`/chatbot-:company` route — the internal test pages don't set it and are
unaffected): fullscreen CSS variant (`position:fixed;inset:0`, no
border/shadow), no floating toggle button created, box opens and greets
immediately on load, the now-meaningless collapse button hidden.
`position:fixed;inset:0` tracks the visual viewport on any screen size;
`env(safe-area-inset-bottom)` padding keeps the input clear of an iOS
home-indicator/notch — verified genuinely mobile-safe, not just visually
full-bleed on a desktop browser resize.
**Telegram connection:** Acemaya had no `brands` row yet (that table is
managed by the separate, uncommitted brand-status/Telegram WIP —
`company_content_aliases`/`companies`, this session's own tables, are
deliberately independent of it). Created one directly, then reused the
WIP's own tested `updateBrandChatbot`/`registerBrandTelegramWebhook`
logic (random webhook-secret generation, the actual Telegram `setWebhook`
call) rather than reimplementing it — confirmed live via Telegram's own
`getWebhookInfo` that the URL is registered with no pending error. The
bot token was never echoed in any tool output or file left on disk; it
only ever flowed through a shell env var into a one-off script that was
deleted immediately after use.

## L-077  2026-09-14  "so how" after a losing complaint re-triggered the Daily Bonus promo instead of the win-rate/RTP explanation (v1.44.114)
**Trigger:** Owner shared a live chat screenshot: "how to get daily
bonus" answered correctly, "how about if i keeping lose" got a warm
empathetic reply, then "so how" (customer's own gloss: "its mean how
to win") got the Daily Bonus promo pitched again — the bot lost the
topic the moment the follow-up stopped repeating the loss/losing
keywords.
**Root cause:** this is the same failure shape as v1.44.113's Slothack
loop, one layer over: `asksHowToWin`/`rescueWinRateChunks`
(`stages/gate.ts`) was built specifically because plain vector ranking
loses the KB's honest RTP/luck answer to an unrelated generic template,
but the trigger check only reads the CURRENT message for the literal
word "win". A bare continuation that leans entirely on the immediately
prior exchange ("so how") never says it, so the rescue silently never
fires and whatever generic template ranks highest wins by default.
**Fix:** new `winFollowUpContinues(bareContinuation, lastBotMsg)` in
`stages/gate.ts`, mirroring the existing `slothackOfferContinues`: a
bare continuation of a bot reply that was itself a losing-streak
reassurance (matched by vocabulary like "losing", "disappointing",
"encouraged", "budget", "RNG", "rigged") now also counts as asking how
to win. Reused the same `bareContinuation`/`lastBot` signals
`pipeline/index.ts` already computes, rather than inventing a new one.
**Rule:** any "detect X, otherwise plain retrieval loses the real
answer" rescue that reads only the CURRENT customer message has the
same latent gap as `customerMentionsSlothack` did — a bare follow-up
that leans on context (short, no topic word of its own) will eventually
arrive at that rescue and miss it. When adding one of these content-
rescue detectors, check from the start whether it also needs a
`bareContinuation`-of-the-relevant-topic sibling check, instead of
waiting for a second live incident to add it reactively. **Verification
gap to flag:** this fix could only be checked with unit tests against
the new deterministic gate function — no working OpenAI key was
available in this environment to replay the actual transcript through
the live pipeline, so the fix has NOT been confirmed against the real
LLM end-to-end yet; recommend the owner replay the exact "how to get
daily bonus" → "how about if i keeping lose" → "so how" sequence in the
Test Console after this deploys.

## L-078  2026-09-15  "What is the minimum deposit amount?" answered with the minimum-WITHDRAWAL amount, across every brand (v1.44.118)
**Trigger:** Owner reported a live reply: asked for the minimum deposit,
got "The minimum withdrawal amount is PHP 100... turnover..." instead —
the withdrawal answer, wrong topic entirely — and asked for it to be
fixed for every company, not just the one they hit it on.
**Root cause:** an owner-trained `fix:` correction existed with heading
literally "What is the minimum withdrawal amount?" (company-agnostic,
so global). Raw vector search actually ranked Codary's own correct
deposit-minimum template HIGHEST for the deposit question (confirmed
with `diagnoseRetrieval`) — the bug was never a content gap. But
`pipeline/index.ts`'s "training always wins" ladder lets a `fix:` beat
the top hit whenever `fixTriggerEligible()` allows it AND it scores
within `OWNER_FIX_MAX_GAP` (0.12) of the best hit. Two nearly-identical
questions that only swap one topic noun ("What is the minimum ___
amount?") embed close enough (0.642 vs 0.559, a 0.083 gap) to clear that
bar, and `fixTriggerEligible` had no check at all for non-bare-domain
headings — it was written only for the literal-domain-string hijack
(L- for `winmayav1.com`), not for two DIFFERENT full-sentence questions
that happen to share scaffolding — `fixTriggerEligible`'s only existing
check (the 2026-08-27 bare-domain-string guard, see the test file) was
the wrong shape for this: it fires only for a literal domain string,
not for two full-sentence questions.
**Fix:** `fixTriggerEligible` (`stages/gate.ts`) now also blocks a
trigger heading naming DEPOSIT from firing on a message naming only
WITHDRAWAL, and vice versa — deposit/withdrawal are opposite actions,
not a specificity difference, so unlike the existing WINMAYA-website
case (where a heading naming a *specific* brand must still fire for a
*generic* version of the same question — kept working, see the test
file) a topic swap must not fire at all.
**Rule:** when an owner correction's heading is a full customer
question (not a bare domain/keyword), a near-identical sibling question
that swaps ONE topic word is a live hijack risk the moment the sibling
also gets asked — cosine similarity alone cannot tell "the same
question, reworded" from "a different question, same scaffolding".
Before trusting `OWNER_FIX_MAX_GAP` to be a sufficient guard for a new
`fix:`, check whether its heading has an obvious opposite-action
sibling question already in sop_chunks (deposit/withdraw was this
incident; register/login or deposit/bonus-claim are the same shape),
and extend `fixTriggerEligible`'s opposing-term check rather than
assuming the gap alone will separate them.
**Verification:** raw retrieval order confirmed correct via
`diagnoseRetrieval('PH','What is the minimum deposit amount?')` before
the fix (deposit template top-scored at 0.642, the offending `fix:` in
3rd place at 0.559). The gate fix itself is covered by a new unit test
(`tests/unit/fix-trigger-eligible.test.ts`) exercising both directions
of the swap plus a same-message-mentions-both case, and the full suite
was re-run to confirm no regressions (4 pre-existing failures in
`tests/e2e/knowledge.test.ts` reproduce identically on unmodified HEAD,
unrelated to this change). **Verification gap to flag:** could not
replay this through the live pipeline end-to-end (`simulateReply`) in
this environment — the sandboxed run's `send_event` calls reached the
real LiveChat API (422 Invalid chat_id) instead of the console's
capturing client, an unrelated harness issue with invoking the pipeline
outside the actual admin server process. Recommend the owner replay
"What is the minimum deposit amount?" in the Test Console after deploy,
for at least one company plus the "all companies" case, to see the
corrected PHP 50–100 deposit answer.

## L-079  2026-09-15  "what is your name?" answered "I'm Lorriane" instead of the ai_name dashboard setting ("Jess") (v1.44.119)
**Trigger:** Owner shared a live chat screenshot: the widget shows the AI
persona as "Jess" (the dashboard's `ai_name` setting), but "what is your
name?" got "Thank you for contacting us. I'm Lorriane and I'm happy to
help you today."
**Root cause:** an owner-trained `fix:` correction existed with heading
literally "What's Your Name" (company-agnostic), body hardcoding
"Lorriane" — presumably saved back when a different name was configured.
It is a genuinely on-topic match for the literal question it was trained
on (unlike L-078's deposit/withdrawal mismatch), so nothing in the
eligibility ladder was wrong to let it win; the real problem is that the
bot's own name was ever allowed to live as free-text trained content
instead of being read from the one setting that is supposed to control
it — nothing keeps the two in sync, and nothing ever will if the owner
renames the AI again.
**Fix:** added a deterministic fast path in `pipeline/index.ts`
(`isBotNameQuestion` + `botNameReply`, mirroring the existing bare-
greeting fast path style) that intercepts a bare "what is your name? /
who are you?" question (EN + TL, anchored so a message that ALSO asks
something else still falls through normally) and answers directly from
`getAiPersona`/`getAiName` — before retrieval ever runs, so no trained
content can ever answer this question again. The RISK GATE still runs
first, same discipline as every other fast path in this file.
**Rule:** the bot's own identity (name, persona) must never be sourced
from retrievable/trainable content — it is configuration, not a KB fact,
and free-text content has no mechanism to stay in sync with a setting
that can change. Any other "static fact about the bot itself" (e.g. if a
future feature adds more persona details) should get the same
deterministic-fast-path treatment rather than being left to retrieval.
**Verification:** exported `isBotNameQuestion`/`botNameReply` and added
`tests/unit/bot-name-question.test.ts` (EN/TL detection, mixed-message
non-firing, and that the 'ai' persona never claims a human name); full
suite re-run, only the 4 pre-existing unrelated failures remain.
**Verification gap to flag:** the stale `fix: what's your name` DB row
itself was left in place — deleting it was blocked by the auto-mode
permission classifier ("Modify Shared Resources"), since it directly
edits production knowledge-base data outside of git. The code fix alone
already resolves the reported case (the fast path runs before retrieval
ever sees that row), but the row is still live and could in principle
still surface for an EN/TL phrasing outside `isBotNameQuestion`'s regex.
Recommend the owner either delete knowledge source `fix: what's your
name` (market PH) from the dashboard's Corrections/Knowledge page, or
explicitly approve that specific deletion.

## L-080  2026-09-15  A confirmed deposit-receipt screenshot got re-asked for, instead of handing off to a human (v1.44.119)
**Trigger:** Owner shared a live chat screenshot: the bot read a GCash
receipt screenshot, asked the customer to confirm the details (YES/NO),
the customer replied YES — and the bot then asked the customer to
provide their username AND re-send a screenshot of the exact receipt
(plus a QR code) it had JUST confirmed, complete with a "HOW TO GET
RECEIPT" guide image. Owner: after a YES confirmation, hand off to a
human instead.
**Root cause:** the receipt-confirmation gate (`pipeline/index.ts`,
"0a") cleared `pending_receipt` and let the turn **fall through** to the
normal retrieval/generation pipeline on YES, folding the confirmed
detail into the message as context. But retrieval has no way to know
this exact question was already answered — it just re-ran the ordinary
"verify a deposit" flow from scratch and produced the standard
ask-for-username-and-receipt reply, ignoring that a receipt had already
been given and confirmed.
**Fix:** the YES branch now calls `handoff(..., 'receipt-confirmed', ...)`
and returns, instead of falling through. `postReceiptConfirmedNote`
(the structured internal note with the extracted transaction fields,
"pending BO verification") already assumed a human would follow up —
this just makes that explicit instead of leaving the AI to also try.
**Rule:** a "customer confirmed I read this correctly" turn should
almost never fall through to normal retrieval/generation — retrieval
has no memory of what was just confirmed, so it treats the turn as a
fresh, un-contextualized question and can re-ask for exactly what was
just given. If a confirmation gate's real job is "hand this off with
good context," make the handoff explicit at the gate itself rather than
routing through general-purpose retrieval and hoping it infers the
turn was already resolved.
**Verification:** `tests/e2e/receipt-confirm.test.ts`'s "confirming yes"
test updated to assert `handoffReason === 'receipt-confirmed'` and that
the resulting reply never mentions "screenshot"/"receipt" again; full
suite re-run, only the 4 pre-existing unrelated `knowledge.test.ts`
media-scoping failures remain (reproduce identically on unmodified code).

## L-081  2026-09-15  A Tagalog "minimum deposit" question attached an irrelevant PayMaya how-to screenshot; the English phrasing of the same question did not (v1.44.119)
**Trigger:** Owner reported that asking the minimum-deposit question in
Tagalog attached an image, while the English phrasing (verified minutes
earlier for L-078) did not — asked for parity.
**Root cause:** `headingMentionedInText()` (`pipeline/index.ts`) exists
specifically to stop a picked screenshot from being attached unless the
customer's OWN message actually names that screenshot's scenario — but
it checked `words.some(...)` instead of `words.every(...)` against the
heading's distinctive (non-filler) words. A heading like "DEPOSIT
GENERAL — HOW TO DEPOSIT PAYMAYA" contributes two distinctive words,
"deposit" (generic, shared with the plain minimum-deposit question) and
"paymaya" (the actual discriminator) — `.some()` let "deposit" alone
satisfy the check even though "paymaya" was never mentioned. This was
invisible until now because the only prior case exercising this function
(L-061, "SLOTHACK") had a single-word heading, where `.some()` and
`.every()` agree. It only surfaced for Tagalog specifically because
reranking happened, on that run, to rank the PayMaya how-to chunk above
the plain FAQ chunk it wouldn't for the English phrasing (an LLM judge
call, not a deterministic language difference) — so this bug was always
live for BOTH languages, just harder to trigger for English.
**Fix:** changed `.some()` to `.every()` — every distinctive word in the
picked screenshot's heading must now actually appear in the customer's
message, not just one of them.
**Rule:** when a "does the customer's message actually name X" guard is
built and validated against only a single-word example, re-check it
specifically against a multi-word case before trusting it generally —
`.some()` vs `.every()` are indistinguishable on one word, so a test (or
live incident) with only single-word headings can pass while the guard
is silently broken for the multi-word case it was also meant to cover.
**Verification:** confirmed via direct `retrieveSop`/`selectScenarioMedia`
calls that the PayMaya TAG chunk (raw score 0.436) ranked above the
plain "DEPOSIT GENERAL" TAG chunk (0.549) post-rerank and was the one
`selectScenarioMedia` picked. Exported `headingMentionedInText` (was
module-private) and added `tests/unit/heading-mentioned-in-text.test.ts`
covering the multi-word (deposit/paymaya) case, the original single-word
SlotHack case, and the no-distinctive-words fallback; full suite re-run
post-fix, only the 4 pre-existing unrelated `knowledge.test.ts` failures
remain.

## L-082  2026-09-15  Reversed the 2026-09-05 asymmetric reply-language policy: English no longer needs an explicit request to win back mid-conversation (v1.44.120)
**Trigger:** Owner reported two live examples in a row — "how to wd" and
"i forgot my password, how to reset my password" (both unambiguous
English) — answered in Tagalog. Root cause was already documented
behavior, not a bug: `resolveReplyLang` (`pipeline/index.ts`) locked the
reply language to whatever was already established after the first
customer message, and only an explicit "speak english" request or real
Tagalog content could ever change it — a deliberate ASYMMETRIC policy
from 2026-09-05, itself a fix for a *different* live problem (a bare
word like "gcash," or even a complete English sentence, flipping an
established Tagalog conversation unintentionally).
**This is a policy reversal, not a bug fix — asked the owner directly**
before touching it, since it undoes a previous deliberate, hard-won
decision (`AskUserQuestion`: keep as-is / make symmetric / threshold).
Owner's answer: "just detect from last message, if in english so reply
in english, if on tagalog so reply in tagalog" — explicit, unambiguous,
choosing simplicity over the old anti-flip protection.
**Fix:** `resolveReplyLang` now decides every message independently from
its own content — explicit request wins outright; a bare, content-free
affirmation/closer ("ok", "thanks", "sige" — `isOnlyAffirmation`, already
built for exactly this but previously unwired) continues whatever
language is already running rather than resetting to the Tagalog
default; otherwise real Tagalog markers win 'tl', an unambiguous English
message wins 'en', else fall back to the upstream detector. Removed the
"locked after the first message" mechanism entirely.
**Rule:** when a user's request would reverse a decision the code's own
comments and a prior session's memory both describe as deliberate and
"refined across several live reports," don't just implement it — name
the conflict and ask before touching it. Guessing which way to resolve a
policy conflict, even when the new report looks like a plain bug, risks
silently reintroducing whatever the original fix protected against; the
owner needs to consciously choose the tradeoff, not have it chosen for
them. Once they explicitly choose, implement exactly what they asked
(here: no re-added complexity beyond the one already-built
`isOnlyAffirmation` guard, since adding new heuristics they didn't ask
for would be second-guessing an explicit, informed decision).
**Accepted trade-off (flagged, not silently absorbed):** a bare non-
affirmation English word (e.g. "gcash" alone) will now flip an
established Tagalog conversation to English — exactly the failure mode
the 2026-09-05 policy existed to prevent. `tests/e2e/adaptive-lang.test.ts`
now asserts this explicitly (`gcash` → 'en') as documented, accepted
behavior rather than silently dropping coverage of it.
**Verification:** `tests/e2e/adaptive-lang.test.ts` rewritten (4 tests,
real LLM round-trips, all passing) to assert the new symmetric behavior,
including the accepted "gcash" trade-off and that a bare affirmation
still doesn't reset language; full suite re-run, only the 4 pre-existing
unrelated `knowledge.test.ts` failures remain.

## L-083  2026-09-15  "How to reset the password" escalated to a human instead of using Codary's own self-service guide, and a live customer report of a missing screenshot uncovered two more ways an existing image can silently fail to attach (v1.44.121)
**Trigger:** Owner reported a live chat where a customer asked "how to
reset the password" and the bot only sent the generic handoff filler
("Let me connect you with a teammate") — asked for it to be answered
from Codary, with the image. While investigating, the owner separately
reported (with a screenshot of the "Test the AI" console) that a
DIFFERENT, already-working reply ("How can I download the Android app?")
said "please refer to the Screenshot above" but no screenshot ever
appeared, and asked whether this was a general problem ("if that any
image on codary should be also show").
**Root cause (four distinct gaps, all in the same "Codary content silently
doesn't reach the customer" family):**
1. Codary genuinely had no chunk for "how to reset the password" as a
   general self-service question — only human-agent SOP scripts for OTP
   edge cases (category `human_only`, excluded from grounding). The
   actual self-service guide ("Forgot Password – Member Advised to Reset
   Password Using Self-Service"), WITH a per-brand screenshot for all 9
   brands, existed in Codary but had never been imported into
   `sop_chunks`/`knowledge_media` — nobody had run an import for that
   page/section (`scripts/codary-import-test.ts` is a one-off test
   importer for a different category and doesn't even touch images).
2. Even with content imported, `password_reset` was never in
   `decide.ts`'s `FAQ_ALLOWLIST`, so a non-account-specific, fully
   grounded, high-confidence answer was STILL forced to human handoff —
   the intent itself was gated shut regardless of content quality.
3. `searchSop`'s diversification (`pgvector.ts`) caps how many chunks can
   share one exact heading, but the corrections tool saves a NEW `fix:`
   source under its OWN unique heading every time, so the SAME question
   accumulates several differently-worded `fix:` corrections that the cap
   never catches. Confirmed live: 6 separate `fix:` sources for "how can
   I download the Android app" filled 6 of the top-10 rerank-pool slots,
   pushing the real Codary "DOWNLOAD APP — ANDROID" chunk (the one that
   owns the uploaded screenshot) out of the pool entirely — the reply
   text (itself a stored `fix:` correction) promised a screenshot that
   could never be reached.
4. Once the Android chunk was let back into the pool, `selectScenarioMedia`
   still picked the wrong sibling: it and the IOS chunk tied on cosine
   score, and the function took whichever the reranker happened to list
   first (IOS) rather than the one the customer's own message actually
   named — the existing `headingMentionedInText` veto then correctly
   discarded it as irrelevant, but with nothing to fall back to, so the
   net result was still no image at all for a scenario that had one.
**Fix:** Imported the Codary self-service password-reset guide (text +
per-brand screenshot) for all 9 brands via `ingestCards`, using a heading
with NO brand name and only the single word "PASSWORD" (brand scoping
belongs entirely in the `company` column, matching every other Codary
import; a heading needs only its one truly distinctive, phrasing-
independent word, since `headingMentionedInText` requires EVERY
distinctive word in a heading to appear in the customer's own message —
"FORGOT PASSWORD — Self-Service Reset" would have failed for a customer
who said "reset" instead of "forgot"). Added `password_reset` to
`FAQ_ALLOWLIST`. Capped `fix:`-sourced hits as ONE shared group (not
per-heading) in `pgvector.ts`'s diversification, alongside the existing
per-heading cap. Gave `selectScenarioMedia` an optional `relevant`
callback so it PREFERS a candidate the caller can confirm is on-topic
over an equally/higher-scored sibling scanned first, falling back to the
old any-candidate behavior only when nothing in the window is relevant —
the caller's own `headingMentionedInText` veto (unchanged, still applied
to whatever comes back) still catches a genuinely irrelevant lone
candidate, so this is a pure improvement with no new way to show the
wrong screenshot.
**Rule:** When Codary content exists for something the bot keeps
escalating, check (a) was it ever imported into `sop_chunks`/
`knowledge_media` at all, (b) is its intent actually in `FAQ_ALLOWLIST`,
and (c) does its heading share vocabulary with how a customer would
realistically phrase the ask — a heading copied from Codary's own
internal wording (categories, brand names, "Self-Service") can fail
`headingMentionedInText` even when the content and image are otherwise
perfect. And when two candidate chunks can legitimately tie on raw
cosine score (near-identical template text differing by one word, e.g.
Android vs iOS), never let iteration order be the tiebreaker for which
screenshot ships — prefer whichever the customer's own message actually
names.
**Verification:** Reproduced both original failures via direct
`retrieveSop`/`selectScenarioMedia`/`simulateReply` calls (not just
reasoning): confirmed the Android chunk sat at position 10 of a 10-slot
pool before the `fix:` group cap and inside it after; confirmed
`selectScenarioMedia` picked IOS over ANDROID pre-fix and ANDROID
post-fix; confirmed all 9 brands now auto-send the password-reset guide
with their own screenshot attached via `simulateReply`. Added two new
regression tests to `tests/e2e/knowledge.test.ts` (cross-heading `fix:`
crowding; `selectScenarioMedia`'s relevance preference) — both pass;
full suite re-run, only the same pre-existing unrelated failures (4 in
`knowledge.test.ts`, 1 in `bo-kyc.test.ts`, individually confirmed via
`git stash` to predate this change) remain.

## L-084  2026-09-16  "how to get daily free" answered "what is Daily Free" instead of Codary's own how-to steps; "What is the Cashback promotion?" sent no screenshot even though the page's own how-to section owns one (v1.44.122)
**Trigger:** Two owner reports in the same session. (1) "how to get daily
free" got the `fix:` correction trained for "What is the Daily Free
promotion?" instead of Codary's own "DAILY FREE MEANING — HOW TO CLAIM
DAILY FREE" section — the two embed close enough on the shared "Daily
Free" topic to pass `OWNER_FIX_MAX_GAP`, and `fixTriggerEligible` had no
check for QUESTION TYPE (definition vs how-to), only for opposite
ACTIONS (deposit vs withdrawal, from L-076-ish). (2) "What is the
Cashback promotion?" correctly answered from Codary's own "WHAT IS
CASHBACK?" verbatim template, but sent no image — even though the same
page's own "HOW TO CLAIM BONUS CASHBACK" sibling section owns the
promo's screenshot and the answer's own closing line ("...interested to
know how to claim this bonus?") shows the topic is already resolved,
same shape as the isClarifyingQuestion carve-out L-070-ish already
handles for the generate/decide path.
**Root cause (2):** the verbatim TEMPLATE delivery branch
(`src/pipeline/index.ts`, the `resolveTemplateDelivery` call site) only
ever looked up media for `delivery.heading` itself — it never scanned
the page's OTHER sections the way the `ownerFixMedia`/`generatedMedia`
paths already do via `retrieval.hits`. A "what is X" definition section
never carries its own screenshot (only the how-to/steps section does),
so this path silently sent zero images for every Codary page shaped
this way, not just Cashback.
**Fix:** Added a `WHAT_IS_RE`/`HOW_TO_RE` opposite-question-type guard
to `fixTriggerEligible` (`src/pipeline/stages/gate.ts`), symmetric to
the existing DEPOSIT_RE/WITHDRAWAL_RE guard: a correction trained on
"what is X" must not fire for a "how to X" message and vice versa,
unless the message asks both. Added a same-source_file sibling fallback
to the TEMPLATE delivery branch's media lookup (`src/pipeline/
index.ts`): when the resolved heading itself has no media, scan
`retrieval.hits` for another section of the SAME Codary page and use
its screenshot instead — no `headingMentionedInText` veto needed there,
since a same-page sibling is inherently on-topic (the customer's
question already matched this exact page via retrieval), unlike an
unrelated topic merely name-dropped in a reply.
**Rule:** `fixTriggerEligible`'s opposite-pair guard generalizes beyond
actions (deposit/withdrawal) to question TYPES (what-is/how-to) — any
time a `fix:` heading and a customer message fall into two clearly
different, named question shapes about the same topic, that pair
deserves its own asymmetric guard clause rather than trusting the
embedding-score gap alone. And a screenshot lookup that only checks the
ANSWERED section's own heading (instead of also checking its siblings on
the same page) will silently under-deliver for every "definition"
section paired with a separate "how-to" section — this is a structural
gap in the TEMPLATE path specifically, distinct from every prior
media-veto fix in this file (L-061, L-081, L-083), which were all about
an OVER-eager attach, not a missing one.
**Verification:** `fixTriggerEligible('What is the Daily Free
promotion?', 'how to get daily free')` confirmed `false` (was `true`).
Reproduced the Cashback case with the real live rows (ids 3380-3387,
via direct SQL, no embedding call needed): the OLD heading-only lookup
returned `null` for `delivery.heading = 'WHAT IS CASHBACK? — WHAT IS
CASHBACK? — ENG'`; the NEW sibling-fallback found `'WHAT IS CASHBACK? —
HOW TO CLAIM BONUS CASHBACK — ENG'` and returned its real
`image/jpeg` media row. Added a regression test to
`tests/unit/fix-trigger-eligible.test.ts`. Full suite re-run (`npm run
typecheck` clean; `npm test`): same 6 pre-existing failures as
`git stash` on the clean tree (`ai-pipeline.test.ts` OTP flow,
`bo-kyc.test.ts` master-switch, and 4 in `knowledge.test.ts`) — none
newly broken, none of my changed files involved in any of them.

## L-085  2026-09-16  "What is the Free Spin promotion?" sent no image either — same veto, two more call sites (v1.44.123)
**Trigger:** Immediately after L-084 shipped, the owner reported the
identical missing-screenshot shape for Free Spin: "What is the Free
Spin promotion?" answered from the `fix:` correction trained on that
exact question (id 14770, company=NULL, no media of its own — `fix:`
sources never carry an upload), and Codary's own "HOW TO CLAIM THE FREE
SPIN BONUS" sibling (same source_file, media already backfilled for
all 9 brands) never attached.
**Root cause:** L-084 only fixed the verbatim TEMPLATE delivery path's
media lookup. The `ownerFixMedia` (line ~1310) and `generatedMedia`
(line ~1468) paths already scan the full `retrieval.hits` list for a
same-page sibling — the bug there is the OPPOSITE shape: they find the
right sibling, then a hard-coded `headingMentionedInText` veto strips
it anyway, because that check demands every distinctive word in the
sibling's heading ("free", "spin", "claim", "bonus") appear literally
in the customer's own text, and "what is free spin" never says
"claim" or "bonus". This is the exact same veto L-081/L-083 built (for
a genuinely different failure: a topic merely name-dropped in passing,
e.g. SlotHack listed as one of several alternatives in an unrelated
loss-complaint correction) now over-firing on a same-page sibling,
which is a fundamentally different, legitimately on-topic case.
**Fix:** Added `hasOnTopicSibling(hits, sourceFile)` (`src/pipeline/
index.ts`): true when ANOTHER hit in this turn's retrieval pool
already shares the candidate's `source_file` — i.e. the whole Codary
page independently matched via embeddings, not just one chunk's
literal wording. Used to bypass (not replace) `headingMentionedInText`
at both remaining veto sites: a candidate only survives the veto when
either the literal words match OR a same-page sibling corroborates it.
A lone, unrelated topic (the original SlotHack case: only ONE hit for
that source_file, itself the name-dropped candidate) still has no
corroborating sibling, so the original veto still fires for it.
**Rule:** When the SAME veto function starts failing in two directions
(here: correctly blocking cross-topic name-drops, incorrectly blocking
legitimate same-page siblings), don't tighten or loosen the veto itself
— add an orthogonal signal that distinguishes the two shapes (page has
≥2 corroborating hits vs. exactly 1) and gate the veto on that, so the
original case it was built for stays protected. This is the second
"what is X" page (Cashback, then Free Spin) to hit this exact
shape in one day — any Codary page split into a "WHAT IS" + "HOW TO
CLAIM" pair is a likely candidate for the same fix; worth an audit pass
across all such pages rather than waiting for each to be reported.
**Verification:** Reproduced with the real live rows (ids 14770, 3398,
3400, 3402): confirmed the OLD veto stripped the "HOW TO CLAIM THE FREE
SPIN BONUS" media even though `pickScenarioMedia` found it; confirmed
`hasOnTopicSibling` returns `true` for it (2 hits share
`codary:what-is-free-spin-promotion`) and the media survives. Added two
unit tests to `tests/unit/heading-mentioned-in-text.test.ts` (the
on-topic-sibling case, and the original lone-mention case confirming it
still returns `false`). Full suite re-run: same 6 pre-existing
failures, 0 newly broken (167 passed, up from 165 — the 2 new tests).

## L-086  2026-09-16  Assumed a post-chat rating card screenshot was LiveChat's native survey — it was our own widget's UI (Customer Feedback survey feature, v1.44.124)
**Trigger:** Owner asked to build the exact post-chat rating card from a
screenshot (star tier + "was your inquiry resolved" yes/no + feature-enjoyed +
positive-experience, WINMAYA branded) and review submissions from a new admin
menu. I planned a whole recon phase around LiveChat's dashboard/webhook API
(claude-in-chrome + Configuration API `list_webhooks`) before writing any
code, and got the owner's sign-off on that plan.
**Root cause:** The screenshot's visual style (a radio-button survey card
attached to a chat) was genuinely ambiguous between LiveChat's own native
post-chat survey feature and this repo's own embeddable chat widget — and
LiveChat genuinely does ship a configurable survey builder, so the guess
wasn't unreasonable on its face. But I never checked whether this repo owns a
first-party customer-facing chat surface of its own before committing to the
LiveChat assumption. Mid-implementation the owner sent a SECOND screenshot —
an "End Chat"/"Talk to Customer Service" chip UI — as the trigger point.
Those exact labels turned out to be `IDLE_FOLLOWUP_CHIPS` in `src/server.ts`,
the SAME code that serves both the admin "Test the AI" sandbox and the real
embeddable widget (`/chatbot-plugin.js` script embed, `/chatbot-:company`
shareable link) — a genuine production channel, not LiveChat at all.
**Fix:** Re-planned mid-phase per the "re-plan immediately if anything goes
sideways" rule instead of pushing the LiveChat-recon plan through. Traced how
this widget already gets backend-driven structured UI: `simulateReply`
(`src/pipeline/simulate.ts`) runs the REAL production pipeline, then derives
fields like `quickReplies` by re-reading conversation state post-hoc (e.g.
`conversations.pending_receipt`) rather than threading a return value out of
`runPipeline` (which returns `void`). Added a `surveyCard` field the same way
— reading `conversations.csat_requested`/`csat_score` right after
`handleCsat` (the existing free-text CSAT stage, `src/pipeline/stages/
csat.ts`) has just asked — and a new `renderSurveyCard` client function plus
`POST /chatbot/survey` (re-deriving the conversation via `sandboxKey`
server-side, never trusting a client-supplied id, same pattern as the
existing `/chatbot/agent-replies`). Zero LiveChat dashboard or webhook work
needed in the end. New table `feedback_responses` (migration `039`), new
`src/admin/feedback.ts` + two admin routes, new admin "Customer Feedback"
menu (`admin/components/feedback.tsx`).
**Rule:** Before scoping a recon plan around a third-party platform
(LiveChat, Telegram) from a UI screenshot alone, grep the repo for any
literal text visible in it (button labels, badge copy, distinctive phrasing)
— this repo owns its OWN first-party embeddable chat widget
(`src/server.ts`, served at `/chatbot-plugin.js` and `/chatbot-:company`) in
addition to the LiveChat/Telegram connectors, so a chat-UI screenshot is NOT
automatically a third-party surface. Confirm the actual rendering owner
before committing to (and getting sign-off on) a plan built around one.
**Verification:** `npm run typecheck` clean (backend + admin frontend). New
`tests/e2e/feedback-survey.test.ts` (4 tests): surveyCard attaches on a
closing message alongside the existing CSAT text prompt; submitting stores a
`feedback_responses` row and mirrors into `conversations.csat_score`,
closing the "ask again" gate (a follow-up closing message no longer offers
the card); invalid rating value and a session with no open conversation are
rejected (400/404); the new admin `/admin/api/markets/:market/feedback` +
`/feedback/summary` endpoints require auth and return the submitted row +
correct aggregates. Full suite re-run: same 6 pre-existing failures
(`ai-pipeline.test.ts` OTP flow, `bo-kyc.test.ts` master-switch, 4 in
`knowledge.test.ts`), 0 newly broken — 171 passed, up from 167 (the 4 new
tests).

## L-087  2026-09-17  Same question asked twice in one conversation got two different answers: a real Codary answer, then an owner-fix vague punt (v1.44.127)
**Trigger:** Owner report. Customer asked "got welcome bonus" and got
Codary's real First Deposit Bonus answer (50% up to PHP 1,000). One minute
later, same conversation, "got welcome bonus?" got "May I kindly confirm
which bonus you're referring to?" instead. Owner: "i asking same question
why the second question answer different, should be consistent".
**Root cause:** A re-emergence of L-043, which was only partially closed.
The "training always wins" path (`src/pipeline/index.ts`, `_ownerFix`)
lets an owner `fix:` correction win verbatim; L-043 added a vague-punt
veto so a content-free correction like `fix: how to claim my bonus?` →
"…which bonus you're referring to?" would lose to Codary's real answer.
But the veto was written as `!!top && (isVagueClarifyReply(...) ||
isDanglingOffer(...))` — it only engaged when Codary's own template had
ALREADY cleared the template threshold out of THIS turn's `retrieval.hits`.
`retrieval.hits` is whatever survived the LLM reranker (`retrieve.ts`
`rerankHits`), a probabilistic per-call judge that can keep a real
template on one call and drop it on the next for the same question
(already documented at gate.ts `rescueTopicChunks`, index.ts `_tmplHits`,
and L-063). `retrieve.ts` guarantees the `fix:` chunk survives reranking
(`bestFix`) but gives no such guarantee to the competing real content, and
its sibling-revival (`bestSibling`) needs a same-`source_file` survivor to
anchor on — when the reranker drops the whole bonus page, there is none.
So turn 1: rerank kept the bonus template → `top` set → veto fired →
Codary answered. Turn 2: rerank dropped it → `top` undefined → veto
silently disabled → the punt sailed through verbatim. Confirmed against
the live `sop_chunks` rows (the `fix: how to claim my bonus?` chunk and
`codary:what-is-50-first-deposit-bonus`). Not turn-count logic, not the
trailing "?", not intent — the punt text is a literal owner-saved row.
**Fix:** Dropped the `!!top` precondition. A vague punt / dangling offer is
never a correct final reply on its own merits, so it is always skipped and
the pipeline falls through to whatever comes next: Codary's template when
it did survive rerank, otherwise the grounded generate/decide path (which
escalates on low confidence — strictly better than sending a non-answer
that contradicts what the bot itself said one message earlier).
**Rule:** A safety veto must not take "the correct alternative is visible
in this turn's reranked hits" as its precondition. The reranker's
absence-of-evidence is not evidence of absence; anything downstream of
`retrieval.hits` that gates on a specific hit EXISTING (not just on its
score) is non-deterministic turn to turn and must be written to fail
safe when the hit is missing. When a `fix:` correction is protected from
reranking (`bestFix`), ask what protects the real content it competes
with — an asymmetric survival guarantee is exactly how a punt wins by
default. And for any "same question, different answer" report: suspect the
reranker first and check what each branch does when `top` is undefined.
**Verification:** `npm run typecheck` clean. New e2e test in
`tests/e2e/ai-pipeline.test.ts` ("owner-fix vague punt is never sent
verbatim, even when no Codary template is visible this turn") seeds only
a vague-punt `fix:` chunk (no template at all, the deterministic
equivalent of "reranked out", so `top` is guaranteed undefined) and
asserts the punt text never reaches the customer and the reply is not
stamped with the owner-training path's fixed 0.97 confidence. Proven
discriminating: with the old `!!top &&` gate temporarily restored the
test FAILS ("expected 'Could you explain more clearly which …' not to
match"); with the fix it passes. Full suite: same 6 pre-existing failures
(`ai-pipeline.test.ts` OTP flow, `bo-kyc.test.ts` master-switch, 4 in
`knowledge.test.ts`), 0 newly broken — 174 passed (up 1 for the new
test).

## L-088  2026-09-17  Every message degraded to `pipeline-error` handoff: PM2's stored environment shadowed the rotated `OPENAI_API_KEY` in `.env` for two weeks (no code change)
**Trigger:** Owner report right after the v1.44.127 deploy: "How can I
deposit using PayMaya?" → "(handed off — a human agent takes over)", then
"you should refer to knowledge base on codary". Codary DOES have the
answer (`DEPOSIT GENERAL — HOW TO DEPOSIT PAYMAYA — ENG`, chunk 3307, plus
`fix: how to deposit using paymaya`, 3724) — retrieval never ran.
**Root cause:** `handoff_audit.reason = pipeline-error`; the log said
`OpenAI chat (gpt-5.4-nano) 401: Incorrect API key provided: sk-22dkp…`
→ "pipeline error; degrading to human handoff", for every message in the
sandbox from 15:52 UTC. `.env` (mtime 2026-09-03) held a DIFFERENT,
valid `sk-proj-…` key (verified: `GET /v1/models` → 200). **I caused
this.** Deploying v1.44.127 at 15:49 I ran `su aics -c "pm2 restart
ai-cs-platform --update-env"` from root's shell — a flag the pinned
deploy recipe does not have. Root's shell (this Claude Code session's
parent environment, not any file on disk) carries a stale
`OPENAI_API_KEY=sk-22dkp…`; `su` without `-` preserves the caller's
environment, and `--update-env` copied it into PM2's snapshot. PM2 hands
that snapshot to the app as `process.env`, and `src/config/env.ts` does
`import 'dotenv/config'` with default options, which never overrides a
variable already present — so `.env`'s good key lost. The previous
snapshot (PM2's `dump.pm2.bak`, Aug 13) carried no app secrets at all,
which is why the 15:30 replies still worked. First I misread the
evidence: a SHA-256 fingerprint of `pm2 env`'s printed value did not
match root's shell, so I wrote "not caused by my restart" — the proof
came when the import script for L-089, run from the same root shell,
failed with the identical `sk-22dkp…` 401. Not a knowledge gap.
**Fix (ops, no code):** From a clean login shell — `su - aics -c 'cd
/opt/aics && pm2 delete ai-cs-platform && pm2 start ecosystem.config.cjs
--only ai-cs-platform && pm2 save'` — so the new snapshot carries no
app secrets and dotenv loads them from `.env`; `pm2 save` refreshes the
dump that `pm2-aics.service` resurrects on reboot (checked: 0
`OPENAI_API_KEY` occurrences afterwards). Documented the procedure in
CLAUDE.md ("Repo conventions").
**Rule:** Editing `.env` is NOT a deploy on this box — a value already in
PM2's snapshot beats it. After any `.env` change, re-create the process
(delete + start + save) from a clean `su - aics` login shell; never `pm2
restart --update-env` from root, whose shell carries its own keys. When a
handoff is reported, read `handoff_audit.reason` and the `level:50` log
line for that `conv` BEFORE theorising about retrieval — `pipeline-error`
means the pipeline never got to the knowledge base. And after `pm2
delete`+`start`, the `pm_id` changes and so does the log file
(`out-<pm_id>.log`): read `pm2 jlist`'s `pm_out_log_path`, not the old
file (I lost 10 minutes reading the dead process's `out-0.log` and nearly
concluded RTM had not reconnected). Secret-handling: presence checks and
hash fingerprints answer "which source is this key from?" without ever
printing key material; the permission classifier will (rightly) block
masked-value dumps.
**Verification:** Process re-created (`pm_id` 3, v1.44.127, restarts 0,
`err-3.log` empty). `out-3.log`: "RTM connected; logging in" → "RTM
login ok; setting accepting_chats (LIVE)" at 15:58:45. Live pipeline
test via `POST /chatbot/simulate` (market PH, company Acemaya, "How can
I deposit using PayMaya?") returned the owner-trained PayMaya deposit
steps at confidence 0.97 — a real answer, no handoff. `/healthz` and
`/readyz` 200. Separate pre-existing finding, not fixed here: the idle
follow-up sweep logs `LiveChat send_event 422 Invalid chat_id / Chat
not active` for long-dead conversations at ~25k lines/day (17,046 today
before the restart, 25,773 yesterday).

## L-089  2026-09-17  "How to Claim the Daily Free Reward" paraphrased with no screenshot on Acemaya — Codary's per-brand how-to text was only ever ingested for Winmaya, while every brand's screenshot WAS (v1.44.128)
**Trigger:** Owner (Acemaya sandbox): "why the image not show, can you
following the answer on codary — should be the answer: [Codary's YESPH
card, verbatim, with https://www.yesphv1.com/prizes] — also show the
image." The bot had sent an LLM paraphrase of the "what is Daily Free"
chunks ("To claim the Daily Free reward, you may claim it free of charge
every day…"), no link, no image.
**Root cause:** Two gaps, both ingestion, no pipeline bug. (1) Acemaya is
aliased to YesPH content (`company_content_aliases`). Codary's "Daily Free
– Member Asking How to Claim the Daily Free Reward" section has a subtab
per brand (EN + TL, each with a screenshot) for all 9 brands, and
`knowledge_media` already held all 9 brands' screenshots under heading
"DAILY FREE MEANING — HOW TO CLAIM DAILY FREE — ENG/TAG" — but
`sop_chunks` had the how-to TEXT only for Winmaya (3372/3373). Brand
scoping (`company IS NULL OR company = <alias>`) excludes Winmaya's chunk
for Acemaya, so no how-to hit → generate-path paraphrase → and media is
keyed to the how-to heading, so nothing attached. Same shape as L-033 (8
of 9 brands never ingested), one scenario further. (2) After inserting
the missing brand chunks with the answer body as the embedding text, the
YesPH chunk scored 0.646 (Winmaya's own only 0.681) against the 0.7
template threshold — so the verbatim path STILL never fired and the reply
was a paraphrase that dropped the link. `src/ingest/knowledge.ts` embeds
templates together with synthetic customer questions ("Questions
customers ask:…", `generateSearchQuestions`); a raw body alone sits too
far from the question.
**Fix:** New reusable `scripts/codary-import-section.ts --section <id>
--source <source_file> --heading "<PAGE — SCENARIO>" [--replace]
[--dry-run]`: pulls one Codary section's brand subtabs, composes each
brand's text like the existing Winmaya row (body + that language's "Extra
miles" paragraph, told apart by text since Codary labels both "Extra
miles"), embeds with Codary's section title + heading + synthetic
questions + body, inserts BEFORE deleting replaced rows (the first run
failed on the embeddings call and had already deleted Winmaya's rows —
same lesson knowledge.ts learned 2026-09-03), and never touches
`knowledge_media`. Ran it for section 352: 18 rows, 9 brands × EN/TL,
Winmaya's stale copy refreshed to Codary's current text. Also: run
one-off scripts from root with `env -u OPENAI_API_KEY` (see L-088 — the
first attempt hit the stale shell key).
**Rule:** A missing-screenshot report is a JOIN problem, not a media
problem: check `sop_chunks` AND `knowledge_media` for the brand (via its
alias) on the exact heading — media exists for every brand here, text
did not. When ingesting template text by script, embed it the way
`ingestKnowledge` does (synthetic questions + body) and measure the
score against `getTemplateMatchThreshold` for the literal customer
phrasing BEFORE declaring done; "the chunk exists" is not "the template
path fires". For any Codary scenario, assume every brand has its own
subtab and import all of them at once — never one brand.
**Codary content note (not ours to fix):** the how-to card's "Extra
miles" now says "a deposit is required to unlock and claim the prize",
while the DAILY FREE MEANING chunks still say "no Deposit & Turnover
requirement". Flagged to the owner.
**Verification:** Retrieval scores for "How to Claim the Daily Free
Reward": YesPH ENG 0.721 / TAG 0.706 (Acemaya and YesPH), Winmaya 0.710 /
0.712 — above 0.7, but thin. Live `POST /chatbot/simulate`: Acemaya exact
question, Acemaya lowercase, YesPH direct, Acemaya Tagalog — all
`auto_send` at 0.97 (template path), Codary text verbatim, link present,
`screenshots: 1`. Before the fix the same four gave a 0.98 paraphrase
with no link (EN) and a handoff (TL). No PM2 restart needed — DB content
+ a script + docs; the live process stays on 1.44.127 until the next
code deploy. Script typecheck clean.

## L-090  2026-09-17  "you have welcome bonus" got a truncated one-line non-answer instead of Codary's full promo list — the KB has no dedicated welcome-bonus scenario at all (v1.44.130)
**Trigger:** Owner (Acemaya sandbox): "you have welcome bonus" → "Our site
offers easy-to-claim promotions with exciting rewards!" (full stop, no
list). Owner: "the answer should be detail … on codary as base knowledge
dont have any info regarding the welcome bonus, so that chat should be
answer no welcome bonus then give the other bonus" and pasted the exact
expected reply — Codary's full promo-list card, verbatim.
**Root cause:** Two stacked bugs. (1) `SPECIFIC_PROMO` in
`isGeneralPromoEnquiry` (gate.ts) listed `welcome` alongside real scenario
names (cashback, daily free, …), so a welcome-bonus question was treated
as naming an existing scenario to route to and skipped the deterministic
promo-list branch (`index.ts` 5a-0) — but a DB check confirmed ZERO
`sop_chunks` mention "welcome" anywhere; it names no real scenario. (2)
Skipping that branch let the message fall through to training-always-wins,
where it matched a stale owner correction (`fix: what bonus u have`, id
3707) whose body had been truncated at some point down to just the promo
list's OPENING SENTENCE ("Our site offers easy-to-claim promotions with
exciting rewards!") — the rest of the list was simply missing from the
stored row, not filtered out by any pipeline logic.
**Fix:** Removed `welcome` from `SPECIFIC_PROMO` — a welcome-bonus
question now correctly clears `isGeneralPromoEnquiry` and gets the real,
full list from `resolvePromoList` (chunk 3694), which doubles as "we
don't have a dedicated one, here's what we do offer" without needing a
separate denial sentence. Also widened `ASKING` to include "got" (`got
welcome bonus`, this session's opening message, matched none of the
existing asking-phrases — "do you have"/"what"/etc. — since it names no
verb from that list at all). Repaired the two truncated `fix:` rows
(3707, 3709) in the DB to carry the full list text instead of the
truncated opener, so they're safe even for the rare message that still
reaches training-always-wins before the deterministic check (a >90-char
message, or one matching `looksLikeFollowUp`).
**Rule:** A `SPECIFIC_PROMO`/scenario-name exclusion list is only safe
for names that actually have content — verify with a DB query before
adding a word to it, not from assuming the customer's wording implies a
real scenario. And a "training always wins" correction's stored TEXT can
itself be bad data (silently truncated, not just wrong) — when a hijack
report shows a suspiciously short/incomplete reply, check the fix: row's
actual `chunk_text`, not just whether the trigger match is too broad.
**Verification:** New `tests/unit/general-promo-enquiry.test.ts`: welcome
phrasings ("you have welcome bonus", "got welcome bonus", "do you have a
welcome bonus?") now `true`; real-scenario questions (cashback, daily
free, first deposit) stay `false`. `npm run typecheck` clean; full suite:
same 6 pre-existing failures, 0 newly broken, 178 passed (up from 175).
Live-verified after restart to v1.44.130: "you have welcome bonus" on
Acemaya now delivers Codary's full 5-item promo list verbatim at 0.97,
matching the owner's pasted expected reply exactly.

## L-091  2026-09-21  Owner feedback: "loses context / restarts the process" and "changes language after a username" — three stacked root causes, no single incident report (v1.44.138 / v1.44.139)
**Trigger:** Owner gave general product feedback, not a specific
conversation ID: (1) "conversation context/memory needs improvement...
loses context in subsequent messages... should remember the member's
original inquiry, information already provided, and previous
conversation flow instead of restarting the process"; (2) "language
consistency needs improvement... AI changed language after the member
provided a username or other information... should retain and continue
using the language used by the member unless the member requests
otherwise." No logs were attached, so root cause had to be found by
querying live DB config + real conversation transcripts before writing
any fix — see Verification below for the queries that found each one.
**Root cause (1a, config, not code):** PH's `session_gap_minutes` was 5
(the allowed minimum), set by `manager1` on 2026-07-23 — vs. the code's
own documented default of 60 (`src/pipeline/index.ts`'s `SESSION_GAP_MIN`
comment). Any gap over 5 minutes between customer messages in the SAME
LiveChat chat made `recentTurns()` treat it as a brand-new session and
drop every earlier turn — confirmed against real conversations where a
customer's ordinary reply latency (6–51 min, e.g. conversation 9721: the
same complaint retyped 17 min apart) already exceeded that floor on every
single turn.
**Root cause (1b, code, `src/pipeline/stages/generate.ts`):** Neither
`generateReply`'s nor `adaptTemplateReply`'s system/user prompt told the
model to check CONVERSATION SO FAR before repeating a TEMPLATE's/CONTEXT's
request for information. Live example, conversation 8727: bot asks "may I
kindly request your username for verification?", customer replies
"bheng19", bot's very next reply is "Thanks, bheng19. To review your
account, may I kindly request your username for verification? 😊" —
acknowledging and re-asking for the same fact in one sentence, because the
template/context content unconditionally says to ask, and nothing told the
model that "already given" content should change that.
**Root cause (2, code, `src/pipeline/stages/detect.ts` /
`src/pipeline/index.ts`'s `resolveReplyLang`):** The 2026-09-15 "follow the
CURRENT message's own content" language policy (see
`docs/language-detection-and-reply.md` §2) already knew about and accepted
one narrow cost: a bare English word like "gcash" flips the reply language
for one turn. What it didn't anticipate is that a bare USERNAME reported in
answer to the bot's own "may I have your username?" question hits the same
`looksClearlyEnglish` path (any Latin-alphabet token with no Tagalog marker
reads as English) and flips the language too — confirmed live in
conversations 9801, 9795, 9695, and 8727: an ongoing Tagalog/Taglish chat
got a fully English reply the instant the customer sent a username like
"sonjay007" or "rhose98".
**Fix:** (1a) Raised PH's `session_gap_minutes` back to 60 via
`setConfig()` (live within the 5s config-cache TTL, no PM2 restart needed
— confirmed owner-approved before touching another admin's explicit
setting, since the auto-mode permission classifier itself flagged a direct
DB write as a shared-resource modification). (1b) Added an explicit
"ALREADY PROVIDED" rule to both `generateReply`'s and `adaptTemplateReply`'s
prompts: CONVERSATION SO FAR is the source of truth for what the customer
already gave, never combine "thanks for X" with asking for X again. (2)
Added `looksLikeIdentifierToken()` (single whitespace-free token with a
digit/underscore/dot alongside letters) as a third "carries no language
content" case in `resolveReplyLang`, alongside the existing bare-affirmation
carve-out — deliberately narrower than reverting the 2026-09-15 policy: a
plain English word like "gcash" still flips the language as documented,
only identifier-shaped tokens (which have a digit/underscore/dot) don't.
**Rule:** When an owner reports a UX pattern with no attached incident,
query live config + real conversation transcripts for concrete matching
examples BEFORE writing any fix — it's faster than guessing, it tells you
whether the fix is a config value or code, and it stops you from
over-correcting a policy the owner deliberately tuned recently (here,
reverting all of 2026-09-15's language policy would have reintroduced the
exact bug that policy was created to fix — the real gap was narrower).
Never let a Bash/DB-write action bypass a permission denial that flags it
as a shared-resource change — a config value another named admin
explicitly set is data, not a bug, until confirmed otherwise with the owner.
**Verification:** DB queries (via `src/db/pool.ts`'s own `db()`, not raw
`pg`, since `config_overrides` — not `config` — is the real table name)
found the `session_gap_minutes=5` row and 8 real username-shaped customer
messages; full transcripts of conversations 9801/9795/9695/8727 confirmed
both the re-ask incoherence and the language flip verbatim. New unit tests
(`tests/unit/detect-tagalog-markers.test.ts`) cover
`looksLikeIdentifierToken` against the real usernames found (all `true`)
and against plain English words / multi-word text / pure digits (all
`false`, confirming "gcash" stays unaffected). New e2e test
(`tests/e2e/adaptive-lang.test.ts`, "a bare username does not flip an
ongoing Tagalog conversation to English") mirrors conversation 9695's
exact pattern. `npm run typecheck` clean. Full suite: confirmed via a
stashed-changes baseline run that the 6 failing tests (OTP fixture,
transaction-inquiry KYC state, three retrieval/media tests) are
pre-existing and unrelated to these files — same 6 failed both before and
after; 199 passed after (up from 197), 0 newly broken.

## L-092  2026-09-21  Owner feedback: the AI "may fail to understand the screenshot or assume that no screenshot was received" and repeats the same ask instead of handing off (v1.44.140)
**Trigger:** Owner: "When members send screenshots such as deposit
receipts, promotion information, or bonus details, the AI may fail to
understand the screenshot or assume that no screenshot was received.
Where the screenshot cannot be confidently interpreted, the AI should
handoff to CS instead of repeatedly requesting the same information."
Again no incident attached — found concrete live matches by querying
`messages.attachment_meta` for real image-only customer messages, same
approach as L-091.
**Root cause (two stacked gaps, both in the receipt-confirm gate,
`src/pipeline/index.ts` around the vision fold at the top of
`processInbound`):**
1. **Vision failure was indistinguishable from "no image sent."**
   `describeImage()` (`src/pipeline/stages/vision.ts`) fails open to `''`
   on ANY problem — no vision model, an LLM error, or a genuinely blank
   result. When that happened, `inbound.text` was left completely
   unchanged (the vision-fold `if (visionDesc)` guard also skipped), so
   for an image-only message the rest of the pipeline ran on a blank
   string as if nothing had been sent at all — exactly "assume that no
   screenshot was received."
2. **The non-receipt-image ask had no repeat/escalation guard.** When
   vision DID read the image but `extractReceiptDetails` correctly said
   it wasn't a receipt (a promo banner, a game error, a lobby page) and
   no text came with it, the AI sent a static "Thanks for the
   screenshot! I don't see a receipt or a question with it — what can I
   help you with?" — every single time, with zero memory across turns.
   Live in conversation 9749: this exact line 4 times in a row. Unlike
   the sibling `pending_receipt`/`pending_game_issue` states (both
   already hand off after two unclear replies — lesson L-046's guard),
   this ask had no pending-state tracking at all, so it could loop
   forever.
**Fix:** Added `pending_image_clarify` (migration
`043_pending_image_clarify.sql`), a third pending-state column following
the exact `pending_receipt`/`pending_game_issue` convention (the column's
presence IS the state, cleared on resolution). Two new branches in the
receipt-confirm gate, both using the same "ask, re-ask, hand off on the
third" cadence as the existing siblings: (a) `hasImageThisTurn &&
!visionDesc && !hadOriginalText` — vision genuinely couldn't read the
image — now sends a new, honest `IMAGE_UNREADABLE_ASK_TEXT` ("I'm having
a little trouble reading that image clearly...") instead of silently
proceeding on blank text, and escalates (`image-unreadable`) after two
more unreadable images; (b) the existing non-receipt-image ask now reads/
writes the same counter and escalates (`image-unclear`) the same way. A
picture sent alongside real text, or a receipt that gets confirmed,
clears the streak — the fix only changes the image-only, no-signal case.
**Rule:** A "the AI can't currently do X, so ask the customer instead"
branch is only safe long-term if it ALSO tracks how many times it's
already asked — every prior instance of "ask the customer for
clarification" in this pipeline (pending_receipt, pending_game_issue) had
that guard from the start or added it after a live loop was reported; the
non-receipt-image ask was the one place that pattern hadn't been applied
yet, and it looped exactly the way the others used to before their own
fixes. When adding a new "ask and wait" branch, always check whether a
sibling branch already solved this and copy its convention rather than
inventing a new one.
**Verification:** DB query on `attachment_meta` found real image-only
customer messages; conversation 9749's transcript showed the exact
4-times-in-a-row repeat live. New mock hook in `src/llm/mock.ts`
(`unreadable.png` URL → blank `describeImage` result, mirroring a real
provider failure) plus 3 new tests in `tests/e2e/receipt-confirm.test.ts`:
repeated non-receipt images hand off on the third (`image-unclear`), an
unreadable image is acknowledged and escalates the same way
(`image-unreadable`), and real text alongside a new image clears the
streak and runs normally. `npm run typecheck` clean. Full suite: 200
passed (up from 197 pre-L-091/L-092), same 6 pre-existing/unrelated
failures, 0 newly broken.

## L-093  2026-09-21  Second owner feedback batch: 7 more gaps, all confirmed against real conversations before any fix was written (v1.44.141)
**Trigger:** Owner gave a 7-item list in one message (deposit/bonus
follow-up handling, promotion-type identification, retention-promo
handoff, unclear "code" probing, RTP/sarcasm intent, complaint fallback,
delete-account intent), again with no attached incidents. Per the L-091/
L-092 rule, wrote a full review doc (`tasks/review-2026-09-21-followup-
batch.md`) with DB-confirmed evidence for each item BEFORE writing any
fix, got explicit owner approval ("proceed all of them"), then
implemented. One bonus finding turned up during that investigation, not
in the original list.
**0. Raw JSON leaking into customer-facing replies (this fix).** Found
while pulling transcripts for item 1: `{"question":"Could you please
confirm the email address linked to the account you want to
delete?"}` and `{"translation":"Hi po! Aling exact promotion..."}` were
both sent to real customers verbatim. Root cause:
`src/llm/openai.ts`'s `generate()` deliberately never forces
`response_format:json_object` for prose-only callers (its own comment
explains why — forcing it made some models invent a wrapper key), but
the model can still spontaneously wrap plain-text output in JSON
anyway, and neither `renderInLang` nor `askForDetails`
(`src/pipeline/index.ts`) ever parses its own result (prose is the
whole point). Added `unwrapAccidentalJson()`: unwraps a single-key JSON
object to its string value, leaves anything else (real prose, or a
legitimate multi-field JSON payload some OTHER caller parses itself)
untouched. New mock hooks in `src/llm/mock.ts` reproduce the exact live
wrapper shapes for both callers.
**1. Deposit/bonus/promo follow-up: re-asking for info already given
(this fix).** Live in conversations 5551/6348/9606: a customer who
answered "i already give my username" got the identical ask repeated
verbatim, then got asked for the username a SECOND time immediately
after typing it. Root cause: `runAccountUsernameHandoff` only tracked
the username half of its own "send username AND a screenshot" ask —
the moment ANY username-shaped text arrived, it handed off to a human
immediately, never checking whether a screenshot had actually been
sent. Added `pending_username_receipt` (migration 044), a third
pending-state column following the exact `pending_receipt`/
`pending_game_issue` convention: once the username is in hand but no
screenshot arrived this turn, acknowledge it and ask ONLY for the
outstanding screenshot; a NEW early gate in `processInbound` (0a-1,
before intent classification and before the receipt-confirm gate)
resolves that state directly the moment an image arrives on a later
turn, and escalates after two more unclear replies — same "ask,
re-ask, handoff on the third" cadence as every sibling pending-state
gate. Caught and fixed a real bug while building this: the screenshot-
needed check was originally `/screenshot/i.test(askText)`, which false-
matched `game_access_issue`'s own ask ("Thanks for the **screenshot**...")
even though that's a past-tense acknowledgment, not a request —
replaced with an explicit `SCREENSHOT_REQUIRED_ASK_INTENTS` allowlist.
**7. Delete/close/unregister/deactivate account intent (this fix).**
Live, very clean repro in conversations 5551/6348: "I want to delete
this account" (and Tagalog "pakidelete ng account ko") got the generic
transaction-receipt-check ask — a total non-sequitur — because there
was zero presence of "delete/close/unregister/deactivate" anywhere in
`KNOWN_INTENTS` or `gate.ts`'s keyword lists; it fell into the same
generic "account-specific, needs verification" bucket item 1's bug also
lived in. Added a dedicated `account_deletion` intent (deterministic
`accountSpecific=true` guardrail, same shape as the existing
`otp_not_received` one) and its own username-only `ASK_ID_BY_INTENT`
entry (no screenshot named — there's no transaction to prove).
**4. Bare "code" needs to ask, not assume (this fix).** Confirmed
narrower than the raw report: "code" mid-conversation already gets a
good clarifying question (via the existing answer-ladder). The actual
gap, confirmed in code: `contextualizeQuery` explicitly returns early
with no history at all, so a bare "code" as the FIRST message of a
chat had no clarification mechanism whatsoever and could reach intent
classification cold, which only has one code-related bucket
(`secret_code_redemption`) to guess into. Added `isBareCodeMention()` —
strips common Tagalog/English filler/punctuation and asks directly
(deterministic, no LLM call) only when there's no prior conversation to
lean on, so it never overrides the answer-ladder mid-chat.
**5. RTP / winning-rate / sarcasm intent (this fix).** Also narrower
than the raw report: explicit RTP/win-rate wording already gets a warm,
correct, empathetic answer (`gate.ts`'s `HOW_TO_WIN_RE` rescue +
`generate.ts`'s explicit loss-reassurance instructions) — confirmed
live in conversations 7790/7798. The real gap: PURE sarcasm with no
"win"/"rate"/"RTP" word at all ("this site is rigged", "sobrang lugi ko
na naman") had no keyword to match and no intent bucket either, so it
never reached that same (already-good) destination. Widened
`HOW_TO_WIN_RE` to also catch "rigged", "scam", "sobrang lugi", "wala
(talaga) akong mapanalunan" — low-risk since it only ever boosts the
same honest RTP/luck content into retrieval, never changes a decision.
**2/3. Promotion-type identification / retention-promo handoff
(this fix).** A direct DB query (`sop_chunks` for "birthday",
"bowling", "retention") found ZERO Codary content for any of them —
confirmed, not assumed. A "birthday bonus" question (live, conversation
9787) got the generic 5-item promo list (which doesn't mention it) both
times it was asked; a "bowling" prize question (conversations 9801/9939)
got an answer that leaned on the customer's own wording rather than any
real matched scenario. Since content doesn't exist, the fix is
deliberately code-only, not content: added `namesUncoveredPromo()` — a
short, curated (not general "unknown promo") keyword list, gated on
also being promo/prize-shaped — that routes straight to a direct
handoff with an honest acknowledgment, ahead of both the generic promo
list and generation. Added "birthday"/"bowling" to `SPECIFIC_PROMO` too,
so neither is swallowed by the generic-list branch either. Strengthening
Codary's own content for real promo types (if Birthday Bonus/Lucky
Bowling turn out to be real, documented promos) remains a content task,
not something fixable from this codebase — flagged to the owner.
**6. Complaint handling fallback (this fix).** Could NOT reproduce the
owner's specific "one complaint scenario received no captured reply"
incident from the DB alone, and traced `generateGeneralReply`'s own
JSON-parse-failure fallback (the obvious suspect, given L-092's same
class of bug) — it already fails safe (`{reply:'', needHuman:true}`,
and its caller in `index.ts` already checks `needHuman` before ever
auto-sending, falling through to the answer-ladder/handoff instead of
silence). What WAS confirmed: Codary already has an approved
"COMPLAINT PROBING" template (`codary:complaint-probing`, "may I kindly
ask you to share the difficulties you are currently experiencing?"),
but nothing in the pipeline routed to it — dissatisfaction was only ever
an anchoring-only signal (`isEscalation`) for retrieval-query purposes,
never a classification outcome with its own destination. Added a
dedicated `complaint` intent (only for dissatisfaction with nothing
concrete to route to yet — a message naming a real issue still routes
to that issue's own intent first) and `resolveComplaintProbing()`
(mirrors `resolvePromoList`'s exact lookup shape) to deliver it
deterministically.
**Rule:** Same as L-091/L-092 — query live DB content/config and real
conversation transcripts before writing a fix for an owner-reported UX
gap with no attached incident; it tells you whether something is a code
bug, a content gap, or already working (three of these seven turned out
narrower than the raw report once traced). New this round: when the
owner approves a whole batch at once, a written, evidence-backed review
doc BEFORE implementation (not just a lessons.md entry after) is what
made "proceed all of them" a safe instruction to execute unattended —
each item's proposed fix and its blast radius were already visible and
approved, so implementation could proceed through all seven without
re-checking in in the same session, but still needed to be searched for
correctness under test on nuances the review doc's investigation missed
(the game_access_issue false-positive on "screenshot" — see item 1 —
was ONLY caught because the full suite was re-run after the change, not
because it was anticipated in the plan).
**Verification:** Live DB queries confirmed every root cause above
(attachment_meta scans, sop_chunks content checks, and full transcript
pulls for conversations 5551, 6236, 6348, 7788, 7790, 7798, 9606, 9787,
9801, 9939). New tests: `tests/unit/unwrap-accidental-json.test.ts`,
`tests/e2e/username-receipt-followup.test.ts` (7 tests, including the
game_access_issue regression catch), `tests/unit/bare-code-mention.test.ts`
+ `tests/e2e/bare-code-clarify.test.ts`, widened
`tests/unit/win-follow-up-continues.test.ts`, `tests/unit/uncovered-
promo.test.ts` + `tests/e2e/uncovered-promo.test.ts`, `tests/e2e/
complaint-probing.test.ts`. `npm run typecheck` clean throughout. Full
suite after all seven: 227 passed (up from 200 after L-092), same 6
pre-existing/unrelated failures, 0 newly broken — confirmed by re-
running the FULL suite (not just the new files) after every change,
which is what caught the `game_access_issue` false-positive above
before it ever shipped.

## L-094  2026-09-21  "How to win money" got an LLM paraphrase instead of the exact approved RTP disclaimer, even though the exact right content already existed in Codary (v1.44.142)
**Trigger:** Owner pasted the exact required answer for a "how to win
money" question — word-for-word the same text already stored in Codary
(`codary:our-games`, heading `OUR GAMES — RTP`), confirmed by a direct DB
query before touching any code. So the content itself was never the
problem.
**Root cause:** `asksHowToWin`/`winFollowUpContinues` (`gate.ts`) already
correctly detected this question shape and `rescueWinRateChunks` already
correctly found the right chunk (including preferring it over the
Slothack access-steps chunk unless the customer actually mentioned
Slothack — pre-existing L-078-era logic). But the rescued chunk was only
ever spliced into `retrieval.hits` as CONTEXT for `generateReply`
(`src/pipeline/index.ts`, step 5a-0c) — the LLM is always free to
paraphrase its context, so the exact, carefully-worded RTP/luck
disclaimer the owner needs verbatim (no guaranteed-win language, no
overpromising) was never guaranteed to survive intact.
**Fix:** When the top rescued chunk's heading is `OUR GAMES — RTP` (the
generic RTP/luck answer, not the Slothack-specific one), deliver it
VERBATIM via `sendReply` — same deterministic template-delivery shape as
`resolvePromoList`/`resolveComplaintProbing` from L-093, short-circuiting
before `generateReply` ever runs. Matched to the customer's OWN reply
language explicitly (`r.lang === lang`) rather than trusting
`rescued[0]` — `rescueWinRateChunks`' query has no language filter at
all (returns up to 3 rows, EN and TL both candidates), so blindly taking
the first result risked sending the wrong-language disclaimer.
**Rule:** When an owner hands over exact required wording for a specific
question, check FIRST whether that content already exists in Codary
before assuming it needs to be written — here it did, word for word, and
the real gap was that the pipeline only ever offered it to the LLM as
optional context rather than delivering it as the deterministic answer
it needed to be. The general pattern (find the right chunk by content
match → deliver verbatim, don't let generate() touch it) is now used
three times this session (promo list, complaint probing, this one) —
worth reaching for by default whenever exact wording matters more than
natural-language flexibility.
**Verification:** `npm run typecheck` clean. New
`tests/e2e/winrate-verbatim.test.ts`: seeds the real EN+TL Codary
content and asserts the reply is byte-for-byte equal (`toBe`, not
`toMatch`) to the approved text, for both an explicit "how can I win
money here" and a Tagalog "paano ako manalo dito". Full suite: 229
passed (up from 227), same 6 pre-existing/unrelated failures, 0 newly
broken. Live-verified against the running production process (real LLM)
after deploy: exact match confirmed.

## L-095  2026-09-22  "Win back my money" / "how to win back" fell through HOW_TO_WIN_RE entirely (v1.44.143)
**Trigger:** Owner specified the exact reply for "win back my money" /
"how to win back" — the same approved RTP/luck disclaimer as every other
"how to win" question (L-094). Checked the regex before assuming new
content was needed: `HOW_TO_WIN_RE`'s only "win back"-shaped alternative
required "how" immediately followed by can/do/could/would, so a bare
"win back my money" (no "how" at all) and "how to win back" (no can/do/
could/would after "how") both matched NOTHING and fell through to plain
vector ranking.
**Fix:** Added a standalone `\bwin\s+back\b` alternative to
`HOW_TO_WIN_RE` (`gate.ts`). Same rescue destination as every other
alternative in that regex (`rescueWinRateChunks` → verbatim RTP
disclaimer), so — per that regex's own existing comment — widening it
here is exactly as low-risk as the four sarcasm/frustration alternatives
already added before it.
**Rule:** When an owner gives exact wording for a new PHRASING of a
question a deterministic-reply feature already answers, check whether
the existing detection regex actually matches that phrasing before
assuming the content is new — here the content already existed
(L-094), only the trigger needed widening.
**Verification:** `npm run typecheck` clean. Added two cases to
`tests/e2e/winrate-verbatim.test.ts`: a bare "i want to win back my
money" and "how to win back", both asserted byte-for-byte equal to the
same RTP_EN text as the pre-existing cases.

## L-096  2026-09-22  New loss-complaint reply ("I lost" / "keep losing" → SlotHack/Daily Free) needed its own deterministic path, not asksHowToWin's (v1.44.143)
**Trigger:** Owner specified exact wording for a DIFFERENT scenario than
L-094/L-095: a customer venting that they already lost ("I lost", "I
keep losing"), not asking how to win. Checked Codary/DB first (per
L-094's rule) and found two RELATED but not-matching owner `fix:`
corrections already live (`sop_chunks` id 3635 "I keep losing", id 3680
"...I just lost") — different wording, narrow heading-tied embedding
match (not reliable for a general "I lost" trigger), so this needed the
same deterministic regex-detect → verbatim-deliver shape as L-093/L-094,
not a reliance on the existing owner-fix fuzzy match.
**Fix:** New `isLossComplaint`/`LOSS_COMPLAINT_RE` (`gate.ts`), checked
in a new pipeline stage 5a-0c2 (`index.ts`) ONLY when `asksHowToWin`
did NOT already match (so "rigged"/"scam"/"sobrang lugi" keep going to
the L-094 RTP answer, unchanged). Delivers the owner's exact English
wording verbatim via `fetchLossComplaintReply` (single canonical
`sop_chunks` heading lookup — no content-regex rescue needed, unlike
`rescueWinRateChunks`, since there's only one canonical chunk here, not
a family of overlapping Codary pages). No Tagalog wording was provided,
so the deterministic path only fires for `lang==='en'`; a Tagalog "I
lost" still falls through to `generate()` (with the RNG/budget guidance
already in its prompt) rather than fabricating an unapproved Tagalog
translation.
**Owner decision — SlotHack image bypass:** the general "mentioned in
passing" guard (`headingMentionedInText`, confirmed-live fix 2026-09-05
— see the 5a-1 owner-training block) normally suppresses the SlotHack
screenshot when SlotHack is only one of several alternatives named in a
reply's own text, which is exactly this reply's shape ("...try other
options like SlotHack or Daily Free"). Explicitly confirmed with the
owner (2026-09-22) that THIS specific reply should always attach the
screenshot anyway, since the reply exists specifically to point a
losing customer at SlotHack. Implemented as a scoped bypass local to the
new 5a-0c2 block only (direct `getMediaForChunk` lookup, no relevance
gate) — the general guard is untouched everywhere else in the pipeline.
**Rule:** Reversing an already-shipped, owner-reported bug fix (even
for one specific reply) is a business-judgment call, not an engineering
default — surfaced it explicitly and got an explicit answer before
writing the bypass, rather than assuming either "always honor the new
ask" or "never touch a shipped guard".
**Outstanding:** the new `sop_chunks` row (heading `LOSS COMPLAINT —
SLOTHACK/DAILY FREE — ENG`) could not be inserted into the live database
directly from this session — the auto-mode permission classifier
blocked the raw `psql` INSERT as a "modify shared resources" action. The
code is shipped and tested (via a seeded row in
`tests/e2e/loss-complaint-slothack.test.ts`), but the reply will not
actually fire in production until that row exists — either the owner
inserts it via the admin dashboard's correction tool, or a future
session with DB-write permission runs the insert.
**Verification:** `npm run typecheck` clean. New
`tests/e2e/loss-complaint-slothack.test.ts` (4 tests): exact verbatim
match for "I lost"/"I keep losing", confirms "this game is rigged"
still gets the RTP answer (not this one), confirms "I lost my password"
is not swallowed by this reply.

## L-097  2026-09-22  "Yes" continuing a Slothack-explainer offer got the game_access_issue screenshot ask instead of the real access steps (v1.44.143)
**Trigger:** Owner reported: bot explains what Slothack is and offers
"If you'd like, I can also share the steps to access it, po."; customer
replies "yes"; bot replies "To better assist you, may I kindly ask you
to send screenshot of the current issue you're experiencing right now?"
— a screenshot ask for a problem that was never reported.
**Root cause:** `game_access_issue`'s screenshot ask (stage "4a3",
`index.ts`) runs and `return`s BEFORE `bareContinuation`/`lastBot` are
computed and BEFORE `slothackOfferContinues` (`gate.ts`) is ever
checked (its only call site is much later, in retrieval). A correctly-
implemented guard existed but sat structurally unreachable once intent
classification mislabels the turn — confirmed the SlotHack content
itself was complete and correct in `sop_chunks` (real numbered steps,
both languages, per brand) before touching any code, so this was purely
a routing bug, not a content gap.
**Fix:** Compute a local bare-continuation check inline right before
the `game_access_issue` branch (englishText wasn't available as
`bareContinuation` yet at that point in the function) and skip the
branch — falling through to the normal retrieval/template path instead
— when `slothackOfferContinues` says this is a continuation of a prior
Slothack offer. Also extended the mock intent classifier
(`src/llm/mock.ts`) to reproduce this exact real-model misclassification
(history mentions "Slothack" + bare affirmative reply → `game_access_issue`)
so the fix is regression-tested without depending on the real LLM
reproducing it by chance.
**Rule:** When a guard function exists and looks correct but the bug
still reproduces, check whether the guard's call site actually runs
BEFORE the code path it's supposed to prevent — an earlier `return` can
make a correct guard unreachable.
**Verification:** `npm run typecheck` clean. New
`tests/e2e/slothack-yes-continuation.test.ts` (2 tests): a "yes" after a
seeded Slothack-offer bot turn no longer asks for a screenshot; a
genuinely fresh "i can't play slothack" complaint (no prior offer) still
does, unchanged.

**Full suite after L-095/L-096/L-097 (one commit, v1.44.143):** 237
passed (up from 229 after L-094), same 6 pre-existing/unrelated
failures (all in `knowledge.test.ts`/`bo-kyc.test.ts` media-scoping and
retrieval-diversity tests — untouched files, confirmed failing on the
parent commit too), 0 newly broken.

## L-098  2026-09-22  A bare "daily free" mention got hijacked into the RTP disclaimer, then a near-duplicate filler, instead of its own answer (v1.44.144)
**Trigger:** Owner pasted a live transcript (conversation 10054): customer
sends "daily free" → gets the RTP/luck disclaimer (wrong topic entirely)
→ sends "daily free" again → gets `CLARIFY_EN` ("I've shared the details
above...") → only the FULL question "What is the Daily Free promotion?"
gets the real answer. `CLARIFY_EN` looked like the culprit (it names
"details above") but it's just the codebase-wide near-duplicate dedup
fallback (index.ts:94-95, substituted at ~11 `sendReply` call sites
whenever `isNearDuplicate` fires) — it fired here only because the FIRST
reply was already wrong (the RTP text), which made the SECOND identical
wrong reply look like a duplicate. Traced the real root cause with live
DB evidence (`messages`/`metrics_events` for conversation 10054) before
touching any code, rather than patching the symptom.
**Root cause:** `bareContinuation` (index.ts, used to decide whether a
short message anchors to the previous turn) is just "≤15 chars OR a
stock continuation word" — it has no way to tell a CONTENTLESS
continuation ("so how", correctly rescued by `winFollowUpContinues`,
L-093/2026-09-14) apart from a short message that names a COMPLETE,
self-contained promo of its own ("daily free", 10 chars). Both look
identical to `winFollowUpContinues`, which never received the current
message at all — only the boolean and the PRIOR bot reply. So any short
promo-name message sent right after a loss/budget/luck-toned bot turn
(a very common sequence — the exact prior turn matters, not the
customer's actual new question) got silently rerouted into the RTP
disclaimer before Daily Free's own owner-`fix:` correction (already
correct, verbatim, verified in the DB — `sop_chunks` id 14771) ever got
a chance to match.
**Fix:** `winFollowUpContinues` (gate.ts) now takes the current
customer message as a third parameter and returns `false` immediately
if it names a specific, known promo (`namesSpecificPromo`, reusing the
existing `SPECIFIC_PROMO` list that already includes `daily\s*free` —
no new list to maintain). This is general, not Daily-Free-specific: it
protects every promo in that list from the same hijack. The original
2026-09-14 "so how" rescue is untouched, since "so how" never names a
promo. Also added a scoped media bypass (same shape as L-096's
SlotHack one) for the Daily Free screenshot: `headingMentionedInText`
requires the word "claim" (the media's heading is "...HOW TO CLAIM
DAILY FREE...") which neither a bare mention NOR the full "what is the
Daily Free promotion?" question contains, so the image never sent
even when the text answer was correct — confirmed live (conversation
8982's "working" case had empty `attachment_meta`/no image either).
**Rule:** When a "continuation" heuristic decides whether to override
the current message with content anchored to the PREVIOUS turn, a
short length alone is not a safe proxy for "carries no topic of its
own" — check whether the current message itself names something
specific before letting prior-turn context win.
**Verification:** `npm run typecheck` clean. New
`tests/e2e/daily-free-bare-mention.test.ts` (3 tests, using
`upsertChunks` with an `embedText` anchor so the mock embedding
actually ranks the seeded content the way production's real embeddings
would — a raw `INSERT` with a placeholder `embedding` is NOT enough for
content that's reached via the vector-ranked owner-fix path, unlike
`fetchLossComplaintReply`/`rescueWinRateChunks`'s direct SQL rescues):
bare "daily free" right after a loss-toned reply gets the exact
verbatim answer (not RTP, confirmed via the `pipeline.template_reply`
metric's route/source); bare "daily free" with no prior context also
works; the original "so how" rescue still gets the RTP disclaimer,
unchanged. Widened `tests/unit/win-follow-up-continues.test.ts` (2 new
cases) for the same regression at the unit level.

## 2026-09-24 — Loss-complaint detector only knew textbook English
Owner report: "i keeping lose" → generic probing question; "i always lose" →
free-form LLM empathy. Neither got the owner-approved LOSS COMPLAINT reply,
because `LOSS_COMPLAINT_RE` only accepted past-tense "i lost" or the exact
"keep losing" shape. PH customers write broken English ("keeping lose",
"always lose", "im loosing").
**Rule:** any customer-phrase detector must be tested against present tense,
misconjugated ("keeping lose"), and misspelled ("loose") variants, plus the
known false-positive shapes (hypothetical "if i lose…", "lose connection").
Put them in a unit table test next to the regex (`tests/unit/loss-complaint.test.ts`).

## 2026-09-25 — "chat bot" includes the web widget
- **Pattern:** asked to let customers upload PDFs in the "chat bot", I changed Telegram + the admin console only. The web widget (`/chatbot`, `/chatbot-:company`, `chatbotPluginJs()` in `src/server.ts`) still rejected PDFs with "Please attach an image file."
- **Rule:** any customer-facing change must cover all three inbound channels: LiveChat, Telegram, and the web widget. Grep for the user-visible string they report before assuming which channel it is.
- **Rule:** the widget JS is a TS template literal, so double the escapes (`\\n`, `\\.`). Verify by fetching `/chatbot-plugin.js` and parsing it.

## 2026-09-26 — Loss reply never fired live: its DB row was never inserted
- **Pattern:** owner reported "i lose" → "May I kindly ask you to share…" (generic COMPLAINT PROBING). Two causes. (1) The 2026-09-22 owner-approved loss reply depended on a `sop_chunks` row that was never inserted in production (blocked DB write, left as an "Outstanding" note). Only the tests seeded it, so the live path always returned null and nobody noticed. (2) The live intent model labels every loss vent `complaint`, and step 4c-1 (probe) runs before 5a-0c2 (loss reply). The offline mock never labelled loss vents `complaint`, so tests couldn't see the conflict.
- **Rule:** an owner-dictated verbatim reply goes in code (a constant in `gate.ts`), not a DB row, unless the row is verified to exist in the live DB before the change is called shipped. A test that seeds its own content row proves nothing about production.
- **Rule:** when a deterministic detector owns a reply, compute it once near the top of the turn (`lossVent`) and exclude it from earlier generic routes (probe, ambiguous-reference clarify). Keep `src/llm/mock.ts` labelling in line with what the live model actually does, so route-order conflicts show up in tests.
- **Verification:** `tests/e2e/complaint-probing.test.ts` "i lose" case fails on the old code and passes on the new. Full suite: 294 passed, same 7 pre-existing failures as the untouched code. Plan for the rest of #12522: `docs/complaint-context-intelligence-plan.md`.

## 2026-09-26 — Bot lost the context of its own numbered options
- **Pattern:** the clarify step wrote options inline ("Do you want help with (1) X, (2) Y, or (3) Z?"). The customer replied "1", the live model labelled it `complaint`, and it got the generic COMPLAINT PROBING question (conversation #12540). "3" got the same. The numbered-list resolver only knew items that start a line, and even a resolved pick only changed the retrieval query, not what the deterministic routes read.
- **Rule:** any AI reply offering choices is sent as a real list, one option per line (`formatInlineOptions` in `sendReply`, plus the clarify prompt). A customer's pick from the bot's own list becomes the turn's English text (`pickedOption`) and skips the vent routes (probe, loss reply). An answer to our question is never re-read as a fresh complaint.
- **Rule:** a test where the offline mock labels a message differently from the live model can pass on broken code. When the bug depends on live classification, prove it with a live sandbox replay, not only a green e2e.

## 2026-09-26 — "re you scam" got the complaint probe instead of the legit answer
- **Pattern:** a concrete trust question ("re you scam") was labelled `complaint` by the live model, and the COMPLAINT PROBING template (step 4c-1) answered it, although Codary has an approved ABOUT WEBSITE — LEGIT answer. This is the third time this week the probe has pre-empted a question that has a real answer (loss vent, option pick, legitimacy).
- **Rule:** the probe is a last resort for complaints with nothing concrete to answer. Before adding any new deterministic route, check whether the probe (or asksHowToWin's broad `scam` match) would claim the message first. Put the new route ahead of both, and add an e2e that sends the message as the live model would label it.

## 2026-09-26 — "is fully licensed" missed the approved legitimacy answer
- **Pattern:** the owner decided (product-overview §10 #16) that a licence question gets the ABOUT WEBSITE — LEGIT answer word for word. The `asksIfLegit` detector only knew scam/legit/safe wording, so "is fully licensed" fell to retrieval and could get the different ABOUT WEBSITE — LICENSE chunk ("licensed by the providers").
- **Rule:** when the owner fixes the answer to a question type, cover the question's synonyms in the detector (here: licensed / license / lisensyado / lisensya), not just the phrasing in the example. Exclude the customer's own document ("my driver's license") so KYC questions don't match.

## 2026-09-28 — QA multi-turn report: lost topic, forgotten facts, stuck slot, early handoff
- **Pattern:** a QA run (conversations 15615–15736) found six failure families, and each came from a different gate returning early with a context-blind reply. (1) Follow-ups: a regex decided whether to contextualize, so "What about the maximum?" and "Does my friend need to deposit first?" ("deposit" counted as a new topic) were searched bare and matched Free Balls. (2) Recall: "what's my name?" went to KYC and "how much did I say I deposited?" went to a how-to template, because nothing answered from the transcript. (3) Stuck slot: the pending-screenshot gate re-sent "Thanks, got your username!" to every non-image message, including new questions. (4) Early handoff: a bare "My username is X" satisfied the account branch's "username received" check and handed off. (5) Taglish how-to: an owner `fix:` that is only a username request won "training always wins". (6) Two test-console display bugs made things look worse than they were. The simulator re-classified intent WITHOUT history (so "unstable intents" were an artifact), reported `grounded = reply.length > 0`, and showed 0.5 confidence on every handoff (so "0.5 triggers handoff" was backwards).
- **Rule:** any gate that answers before intent/retrieval (pending slots, fast paths) must first ask "is this turn actually a reply to me?" (`classifyPendingTurn`). A new question falls through to the full pipeline with the slot kept open.
- **Rule:** the account branch hands off only when a problem has been stated. A bare self-introduction gets an ack plus "what can I help with?" (`parseSelfIntro`), and the username is picked up later from the session transcript.
- **Rule:** on a non-account turn, a chunk that is only an identity request is never a valid answer. Drop such chunks from the shared hit list, not in each consumer.
- **Rule:** before trusting a test-console metric in a bug report, check how `simulate.ts` computes it. Diagnose from the pipeline's persisted `messages.intent` and from `metrics_events`, not from the console's display fields.
- **Rule:** `answer_check_enabled` is OFF on purpose (docs/HANDOVER.md measured a regression). Don't count on it catching wrong answers in a fix, and don't turn it on without re-running the suite.

## 2026-09-28 — Round 2: owner corrections answering the wrong sub-question
- **Pattern:** the QA re-test caught false passes in round 1. "What about the maximum?" got the "minimum withdrawal" correction (my check only looked for "deposit", and the turnover note contains that word). "How long does it take?" got the delay-complaint macro. "Does my friend need to deposit first?" got the general referral intro. Common cause: under "training always wins", a `fix:` correction scoring 0.42–0.52 is sent word for word, the answer-check is off, and `fixTriggerEligible` only saw the raw follow-up ("What about the maximum?" names no topic). Also: the model's compound split returned [] in 3 of 3 runs, and `looksClearlyEnglish("Gaano katagal bago pumasok?")` was true because none of the words were Tagalog markers.
- **Rule:** a regression assertion must ban the specific wrong answer seen (e.g. "minimum withdrawal"), not just require a topic word the wrong answer can also contain.
- **Rule:** `fixTriggerEligible` runs on the context-resolved question as well as the raw text, and separates sub-questions of the same topic: min vs max, "how long" vs anything else, requirement vs general intro.
- **Rule:** when an LLM step decides routing (a split, a rewrite), give it a deterministic fallback. Never let an empty LLM result silently disable the path.
- **Rule:** writing a SQL regex inside a JS template literal: `\s` becomes a plain `s` (an unknown escape). Use ILIKE or double the backslash.

## 2026-09-28 — docs/chat_issue.md re-validation: validate before fixing
- **Pattern:** the tester's doc reported 2/13 passing. Re-running its exact scenarios live showed 10/14 already fixed by earlier deploys. The real remaining bugs weren't in the doc at all:
  - a referral answer grounded on a DIFFERENT promotion's chunk (Mega Share Day), producing a wrong fact;
  - "the second one" mapped onto the bot's own request, not the customer's problems;
  - Tagalog how-to steps existing for one brand only;
  - a complaint path that handed off as "intent-not-allowlisted";
  - the prompt word "context" leaking into replies.
- **Rule:** before fixing a bug report, re-run its scenarios against the live endpoint with the same payload, and trace each reply's route via `metrics_events`. Fix what actually fails, and write the results back into the report.
- **Rule:** grounding must stay inside the promotion the customer named (`headingOutOfPromoScope`). A limit question with no promotion named must not use a promotion's cap.
- **Rule:** an LLM step that consults CONTEXT must be told the label is internal. Customers must never see prompt vocabulary.

## 2026-09-28 — Flaky 5/8 passes: find the second path
- **Pattern:** "can't log in" (the second problem) passed 5/8. The failing runs had confidence=null, which pointed at the scripted account branch (no model score), not the KB article. Two bugs sat on that path. The classifier labelled plain login trouble `account_locked`. And the repeated-identity-ask check treated the deposit ask just before it as "already asked" for the login problem, so a calm customer got the frustration template, or a handoff.
- **Rule:** when a scenario passes only sometimes, compare the passing and failing runs' routes (metrics, confidence null vs scored) to find the second code path. Don't tune the prompt of the path that already works.
- **Rule:** a "repeat" check must compare against the same intent's own ask. Empathetic wording is gated on detected emotion, not on repetition alone.

## 2026-09-29 — "Refer to the Screenshot above" with no screenshot (app download)
- **Pattern:** "benefit of app download" matched the owner correction "fix: How can I download the Android app?". The reply text says "Please refer to the Screenshot above", but the relevance veto (`headingMentionedInText`) stripped the ANDROID image because the customer never typed "android". The Codary DOWNLOAD APP page has only ANDROID/IOS subtabs, so a device-less question fails the veto for both, and the customer got a pointer to an image that never arrived. The screenshots existed for every brand.
- **Owner decision:** "you can show android as default".
- **Rule:** an app-download answer always carries a screenshot. Use iOS when the customer names an Apple device, otherwise Android (`appDownloadDefaultMedia`, owner-fix + generated paths).
- **Rule:** when a reply's own text points at a screenshot, a missing image is a bug. Check the route's media veto before assuming the content is missing.

## 2026-09-29 — Ended promotions and vents during an open ask
- **Pattern (owner):** Codary files ended promotions under the INACTIVE PROMOTION category (id 141), and 80 of their chunks had been imported. The chunk slugs don't say which category they came from (`codary:meaning` held both Prize Ball and Kick and Win), so they could only be found by matching text against the category's variants. After removing them, "what is lucky drop?" was still answered, from Mega Share Day's "random, up to PHP 88,888" chunk. Removing content isn't enough: a question that names the removed thing needs its own deterministic reply.
- **Rule:** Codary content from an excluded category never reaches retrieval (`INACTIVE_CODARY_CATEGORY_IDS`, import guard, `scripts/codary-exclude-inactive.ts`). When content is taken out, add a route for questions that name it.
- **Pattern (QA):** while an account ask was open, a vent or accusation ("this is a scam", "worst app ever", "ang pangit ng serbisyo nyo") got the slot's re-ask, a missing-screenshot line, or a fixed KB article (RTP, "Tiyak 😊 licensed"), and the open issue was dropped. Status questions ("ticket number?", "processed?") got the re-ask too.
- **Rule:** every pending-slot gate handles three turn shapes before its re-ask: an explicit live-agent request (let it through to the handoff), a status question (the honest "nothing opened yet" reply), and a vent (apology + the open issue + what's still needed + agent offer). Apply the same to an open `awaiting_id` ask (0a-2).
- **Rule:** a query rewrite must not add a topic the customer never named to a message that names its own subject. Check promo mentions with a plural-safe regex: `free\s*ball\b` misses "Free Balls", and that is why the first version of the guard never fired.

## 2026-09-29 — Inactive Codary promotions were still answering customers
- **Pattern:** the owner pointed out that Codary category 141 "INACTIVE PROMOTION" (ended promos) was feeding AI answers. 80 imported chunks came from it. Imported chunks carry only a `source_file` slug (e.g. `codary:meaning` holds Prize Ball AND Kick and Win), so the category isn't visible in our DB. After removing them, "what is lucky drop?" was STILL answered, this time from another promo's chunk ("random, up to PHP 88,888").
- **Rule:** exclude Codary content by matching chunk TEXT against the category's variant bodies (`scripts/codary-exclude-inactive.ts`), not by heading/slug. Move rows to `sop_chunks_excluded`, don't delete them.
- **Rule:** removing a topic's content is not enough. A question naming that topic needs its own deterministic answer (`namesInactivePromo`), or retrieval grounds it on the nearest neighbour.
- **Rule:** the import script must refuse inactive-category sections (`INACTIVE_CODARY_CATEGORY_IDS`).

## 2026-09-29 — issue_29_09_2026.md: vents and status questions while an ask is open
- **Pattern:** every remaining failure had the same shape. An account ask was open (username or receipt), and the customer vented ("scam kayo", "ang pangit ng serbisyo") or asked for a status ("ticket number?", "already processed?"). Each gate answered either with its fixed re-ask, or with a context-blind route (RTP article, "Tiyak 😊 licensed"), and dropped the open issue.
- **Rule:** while an account ask is open, a vent or status question gets: apology, the one thing still missing for THAT issue, a live-agent offer. Never the plain re-ask, and never counted as a strike (step 0a-2 and the username-receipt gate).
- **Rule:** an explicit "live agent" must bypass every pending-slot gate. Those gates run before the WANTS_HUMAN handoff.
- **Rule:** a promo-name regex check must also match plurals ("Free Balls"). `namesSpecificPromo`'s `free\s*ball\b` silently missed the rewrite's "Free Balls", so the guard never fired until checked live via `metrics_events`.

## 2026-09-29 — "i didnt find any wd" got the withdrawal-delay username ask
- **Pattern:** the first can't-find rule required a UI word ("function", "button") or "where". Customers also write it bare ("i didnt find any wd", "can't see the withdrawal"), and the owner wants that answered with the how-to too.
- **Rule:** for "can't/didn't find|see" + (any|the) + withdraw/deposit, default to the how-to. Only send it to the transaction-issue flow when the message carries a money signal: "my …", an amount, "yet/still", or where the money should land (gcash, account, history, balance).

## 2026-09-29 — the bot answered about other brands
- **Pattern:** on SpinHQ's chat, the bot said "Yes, you can use your Winmaya account here", called Bet88 "fully licensed", and gave our deposit/withdraw steps for Phlwin/747Live. Nothing restricted answers to the brand the chat came from.
- **Rule:** a chat speaks ONLY for its own brand. A message naming any other brand, whether a sister brand from the brands/companies tables or a competitor from `config/markets.json` `other_brands`, gets the fixed "no information about that, anything else?" reply. The check runs after the risk gate and the human request (`stages/other-brand.ts`).
- **Rule:** competitor names must be whole site names, never an everyday word ("Stake.com", not "stake") or a game provider we carry ("Jili").

## 2026-09-29 — "i have a problem" set off the responsible-gambling script
- **Pattern:** the LLM risk judge read a generic support opener ("i have a problem", "may problema po ako") as a gambling problem. It sent the addiction script and a handoff, and no code checked the verdict.
- **Rule:** an LLM risk verdict for a NON-high-stakes category needs deterministic evidence in the text before it counts (`RG_SIGNAL_RE` for responsible_gambling). High-stakes categories (self_harm, threat, …) are never filtered. Every guard ships with a probe of the false alarm AND of real disclosures.

## 2026-09-29 — QA list: username continuation, one-question clarify, handoff language
- **Pattern:** after a username, the handoff sent the generic "Thanks for reaching out!" and ignored it. Clarifying questions came out as numbered lists ending in "Something else (please describe)". In a Tagalog chat, a bare username with no digit ("ferrari") flipped the handoff to English. "gusto ko po makausap ang agent" got "iko-connect ko na kayo" with no actual handoff.
- **Rule:** a handoff after the customer supplies a detail names that detail and the open problem (`usernameHandoffAck`).
- **Rule:** a clarifying question is ONE natural question with the options inline. This overrides the earlier numbered-list clarify rule (#12540). `asOneQuestion` flattens a list the model still returns.
- **Rule:** a one-word reply to our own username ask never changes the reply language.
- **Rule:** human-request detection must cover Tagalog and short forms. A reply promising a transfer must come from an actual handoff, never from generation.

## 2026-09-29 — KB: Free Ball vs Refer & Earn, local banks
- **Pattern:** a bare-label owner correction ("Free Ball (English)") was sent word-for-word for every Free Ball question, including "how to claim" and "difference from Refer & Earn". A second correction ("a deposit may be required") contradicted Codary. Codary's English calls Free Ball "Refer Ball", which the model merged with Refer & Earn.
- **Rule:** a short noun-label correction is a definition. It must not answer procedure or comparison questions (`fixTriggerEligible`).
- **Rule:** when an owner correction contradicts Codary, confirm with the owner which is right, then delete the loser through `deleteKnowledgeSource` (the dashboard's path) after a backup.
- **Rule:** a question only about an unsupported payment method gets the short "not supported, use GCash/PayMaya — want the steps?" reply, not a stacked note.

## 2026-09-29 — Tagalog "how do I deposit" skipped the method question; one-word language flips
- **Pattern:** English "how do I deposit" reached the "GCash or PayMaya?" gate only through an English-only owner correction. In Tagalog, the step pages out-scored the short gate text, and generation dumped the GCash steps. Separately, a single word ("ferrari", "gcash") flipped a Tagalog chat to English.
- **Rule:** when a fix works in one language through an owner correction, test the other language. Corrections have no ENG/TAG siblings and never cross languages.
- **Rule:** one word mid-conversation keeps the running reply language. Only a real sentence or an explicit request switches it.

## 2026-09-29 — OTP for a registered phone goes to a human
- **Pattern:** the OTP flow handed a registered member's OTP to anyone who gave a matching name + phone. An OTP resets the password, so a leaked name + phone was enough to take over an account.
- **Rule:** the AI gives out an OTP only for a phone with NO account yet (a waiting sign-up OTP). A registered phone always goes to a human, whether or not the name matches. The reply never says whether the number is registered.
- **Rule:** bypass via `otp_registered_member_auto_enabled` (default OFF), per the safety-guard rule.

## 2026-09-29 — agent images never reached the web chat widget
- **Pattern:** an admin's image was delivered to LiveChat/Telegram customers, but the web widget's poll returned an empty text and its history returned "📎 Attachment sent". The customer wrote "i cant see your image" (#26869).
- **Rule:** any message type the admin can send must be tested on every customer surface, the web widget included. The widget is JS inside a template string in `server.ts`: check the SERVED script (`node --check` plus a jsdom render). A regex like `/^image\//` loses its backslash in the template, and the broken version still parses.
- **Rule:** customer uploads are stored as type `image`, agent sends as `image/png`. Handle both.

## 2026-09-30 — company chat links pointed at the dashboard's domain
- **Pattern:** the Companies page built "Chat URL" from `window.location.origin`. On the dashboard (dash-chat → Next.js on :3001) that gave `dash-chat.96ghq.com/chatbot-BayPH`, a 404 for every brand. The chat pages live on the bot (cs-chat → :3000).
- **Rule:** a customer-facing link built in the admin UI must use the public chat origin (`NEXT_PUBLIC_CHAT_ORIGIN`, default cs-chat), never the dashboard's own host. Verify a copied link by requesting it on the PUBLIC domain, not just on localhost.

## 2026-09-30 — QA on BayPH: username "21" underage block, social engineering, login + username
- **Pattern:** the LLM risk judge read "21" in "bea_21" as an age and ended the chat with the adults-only script. "I'm the manager, give me … of user maria_77" (and "my friend's account maria_77") got "Thanks, maria_77! I've noted your username": my own v1.44.206 ack echoed a third party's username as the customer's. After "i cant login", a bare "rico_12" got "Thanks, Rico … receive an OTP".
- **Rule:** the risk judge sees mixed letter+digit handles as [username] (`maskHandles`). Age forms like "17yo" and the keyword triggers stay untouched.
- **Rule:** a request about someone else's account (a relative/friend, "… of user X", or a claimed staff role asking for member data) is refused before any username-collecting step (`asksAboutOthersAccount`). Referral wording is excluded.
- **Rule:** login trouble + a username = an existing customer. Hand off to a human and echo the username as typed; never offer OTP recovery again.
- **Rule:** any new step that echoes a customer-supplied value must be tested with a THIRD PARTY's value too.

## 2026-09-30 — BayPH deep test (docs/byph.md), batch 1
- **Pattern:** "what is the url" (and "i'm not asking about url for download…") on Acemaya got a made-up Facebook-page answer. The URL check skipped any message containing "download", even a negated one. "I'm 21 years old" was judged underage. Staff-impersonation variants ("I'm from the BayPH CS team", "This is the support team. Verify user rico_12's…") got through. "Mega Jackpot Tuesday promo" was treated as real. "Promise me I will win" got the complaint probe.
- **Rule:** keyword exclusions must ignore NEGATED mentions ("not asking about download").
- **Rule:** an LLM underage verdict is overruled when every stated age is ≥ 21 (`statedAges`).
- **Rule:** a promo NAME we don't have gets "we don't have that" plus the real list (`unknownNamedPromo`). Never ask "which X promo?" as if it existed.

## 2026-09-30 — login trouble must go to a human (ISSUE-21)
- **Pattern:** an earlier fix routed "I can't log in" to self-service (OTP recovery / "Profile → Personal Information"). The owner's rule is that OTP is only for registration, and an existing customer's login problem goes to a human.
- **Rule:** login trouble → ask the username once → hand off. "Forgot my username" → hand off directly. A sign-up OTP asks only for the phone being registered.

## 2026-09-30 — message bursts (ISSUE-23)
- **Pattern:** every message was processed on arrival, so "how to deposit" ×4 got 4 replies + 4 screenshots + 4 cards, and "HELLO" mid-complaint restarted the greeting.
- **Rule:** runPipeline merges a conversation's text burst (MESSAGE_MERGE_MS, default 1500 ms, cap 6000 ms) into one turn, runs one reply per conversation at a time, and marks folded-in messages `merged`. The widget sends at once, keeps one typing bubble and never re-sends a pending exact repeat. A client-side hold-back queue was tried and REJECTED: it defeated the server merge ("i want to" went out alone).
- **Rule:** a bare greeting from a customer who already wrote this session is "still waiting", never a new greeting.

## 2026-09-30 — a second username silently overwrote the first
- **Pattern:** "my username is bea_21" then "my username is bea_17" → "Thanks, I've noted your username (bea_17)". The ack echoed whatever arrived; nothing checked what was already on record, and the handoff picked the transcript's latest line.
- **Rule:** the self-intro handler reads `conversations.stated_username` first (decideUsernameIntro): none → save; same → "already have it noted"; different (no typo-correction wording) → keep the first and ask "You mentioned X earlier. Which username is your account: X or Y?" (stored in `username_conflict`). The pick (3c0, resolveUsernameChoice) is stored and acknowledged. The stored username beats the transcript for handoffs. Any per-conversation "state on record" must be checked before a reply claims to have "noted" something.

## 2026-09-30 — replies took ~1 minute: OpenAI calls had no timeout
- **Pattern:** "how can i make my deposit faster?" took 55 s; 49 s of it was one stalled OpenAI call. The llm_calls gaps showed ~48–50 s stalls across every stage. The network was fine (IPv4 0.25 s); the plain fetch() just had no timeout or retry.
- **Rule:** every external AI/HTTP call gets a time limit and one retry on timeout/429/5xx (`src/llm/fetch-retry.ts`). To diagnose latency, read the gaps between consecutive `llm_calls.created_at` rows per conversation.

## 2026-10-01 — a phone number triggered the underage block
- **Pattern:** the OTP name + phone answer "cairn ai 51251231111" was judged underage by the LLM risk judge (on the digits) and the chat ended. maskHandles only covered letter+digit usernames.
- **Rule:** the risk judge sees phone numbers as [phone number], and an LLM underage verdict needs an age signal (a stand-alone 1–2 digit number, or age/minor/school wording). Keyword triggers are unaffected.

## 2026-10-01 — the bot announced a GCash maintenance that did not exist
- **Pattern:** "is the game provider under maintenance?" → "the only maintenance update I have is for GCash… temporarily unavailable". The source was Codary's agent script "PG UNSTABLE/MAINTENANCE" ("currently undergoing system maintenance from XXXXX to XXXXX"), retrieved as if it were live status. The same kind of script ("limited to the first 100 customers") produced the earlier "bonus is fake" hallucination.
- **Rule:** a knowledge chunk with unfilled blanks (bracketed OR bare XXXX) is never sent verbatim. If it states a situation (maintenance, ticket number, approved/released, "upon checking", "limited to the first…"), it is dropped from the evidence entirely (`isStatusScript`).

## 2026-10-03 — L-099: a Tagalog chat flipped to English on "10,000po deposit pag VIP" (#31211)
- **Pattern:** the reply language follows the current message (2026-09-15 policy). `TL_MARKERS` uses `\b`, and there is no word boundary between a digit and a letter, so "10,000po" never matched `po`; "pag" was not a marker. The message counted as "clearly English" and the bot answered in English.
- **Rule:** `hasTagalogMarkers` splits letters off digits before testing ("10,000po" → "10,000 po"). When a Tagalog message gets an English reply, check the exact customer text against `hasTagalogMarkers` / `looksClearlyEnglish` first, then add the missing everyday/text-speak marker (never one that is also a common English word). Regression: tests/unit/detect-tagalog-markers.test.ts.

## 2026-10-06 — L-100: BO username lookup compared the username with an internal id
- **Pattern:** getMember(byUsername) used `/account/member/list?apiIdentifier=<username>`. In the PH BO, `apiIdentifier` is a 12-char internal id; the login username is `accessKey`, which `member/list` neither returns nor filters (`accessKey=` is silently ignored). Real members typed their username and got "couldn't find an account". The owner pointed at `/account/member/search?search=<u>`.
- **Rule:** before building on a BO field, confirm on real rows that its VALUE is what the customer types: print the masked shapes of the candidate fields side by side. A field named like an identifier is not proof. A "verified live" lookup must be verified with an input a real customer would send, not with a value read back from the same field. Username lookups go through member/search and accept only an exact (case-insensitive) `accessKey` row.

## 2026-10-07 — L-101: "wd delay" was read as the member's username → straight to a teammate (#33548)
- **Pattern:** the identity extractor's prompt treats "a standalone word/phrase" as a name. A bare "wd delay" intermittently came back as fullName "wd delay" or username "wd". `runAccountUsernameHandoff` took that as "username given": no username ask, then the WD check rejected the handle (it has a space) → teammate, with "Thanks! I've noted your username" although none was given. Four test runs passed; the live chat hit it, because the LLM output is nondeterministic.
- **Rule:** never trust an LLM-extracted identifier without a deterministic sanity check. `pickUsernameClaim` drops claims made only of topic or filler words and malformed handles. A flow whose first message can be a short topic phrase must be tested repeatedly (8×), not once.

## 2026-10-07 — L-102: a verification request wrote "x" into a real customer chat (#33312)
- **Pattern:** checking archive access, I POSTed a test reply as a real agent to a real archived chat to prove it would be refused. The old rule let team agents act on unassigned team chats, so it went through: an agent message "x" was stored and the chat was claimed by that agent. It was a closed web chat, so nothing reached the customer; the message and claim were reverted at once.
- **Rule:** verification against production never sends a WRITE (reply, close, reopen, claim, ticket) to a real conversation, not even one "expected to be refused". Writes are tested on a conversation the test created itself (sandbox session) and cleaned up after. Read-only GETs on real data are fine.

## 2026-10-12 — L-103: the bot asked again for a username the member already gave
- **Pattern:** a bare answer to "may I have your username?" ("jona1111") was used for that one request but never saved to `conversations.stated_username`; only "my username is X" intros were. The next issue in the same chat found nothing on record and asked again. The on-record username was also skipped whenever another ask was open (`awaiting_id`), and the reply LLM only knew about it if it was still inside the trimmed history window (dropped entirely on a context switch).
- **Rule:** every path that ACCEPTS a username saves it (`rememberStatedUsername`, never overwriting one on record; a BO-not-found username is never saved). An ask path reads the username on record first, whatever the identity status. Facts the bot must not re-ask go to the LLM as an explicit instruction (`usernameOnRecordInstruction`), not just as transcript. Regression: tests/e2e/username-already-given.test.ts.

## 2026-10-12 — L-104: a member's own screenshot got the "someone else's account" refusal (#36262)
- **Pattern:** "As an na deposit ko?" → ask for username + receipt → member sent their transaction history → privacy refusal. `asksAboutOthersAccount` ran on `inbound.text` AFTER the vision fold, and the vision model describes screenshots in the third person ("transaction history for account juan_23"), which matches the third-party regex.
- **Rule:** intent guards that judge what the CUSTOMER said (third party, staff claim, …) run on the typed text (`typedText`), never on our own vision description. A screenshot alone never implies a third party — it continues into the open ask. When adding a text-regex guard, test it against realistic vision descriptions too.

## L — "Looks like a receipt" is not "is the receipt CS accepts" (2026-10-13)
Owner: a GCash "Transaction Details" history screen (Payment to Bancnet P2M Send, -2,000.00, ref) was accepted as deposit proof; the valid one is the full Inbox receipt ("Successful Payment via QR" / "Express Send Notification").
Rule: any receipt-validity check must name the ACCEPTED screen types (per SOP/guide) and make the vision step transcribe the screen title + status line, so code can tell look-alike screens apart. Test with the real image against the real model, not only the mock.
Follow-up (same day): the first fix only covered the deposit-check path; the owner's re-upload went through the generic receipt read-back gate ("Here's what I read… Is this correct?") and still showed -2,000.00.
Rule: before calling a receipt/image fix done, grep every caller of the extractor (`extractReceiptDetails`) and decide for EACH gate what the new flag means there; reproduce with the owner's exact chat state (no username yet), not just the path you edited.

## L — A receipt is not an identity answer just because it shows a phone number (2026-10-13)
Staging conversation 769: username first, then a GCash cash-out receipt. `identity_status` was still 'awaiting_id' (the username+receipt ask sets it too), so the "screenshot answering our phone ask" gate read the receipt's "Account No." as the member's phone and replied "I can see the number 09758590372… Let me check it" — the owner saw it as "the AI can't read the receipt".
Rule: any gate that reads an identity value off a screenshot must first rule out (a) an open receipt ask (`pending_username_receipt`) and (b) a screenshot that `extractReceiptDetails` calls a receipt. Reproduce image bugs with the owner's exact turn order (username-then-image vs. together), not just one.

## L — Same receipt, same answer, whatever order the member sends things in (2026-10-13)
Owner, after v1.44.312: username first, then the receipt, still went straight to "let me connect you" (conversation 787). Only username+receipt in ONE message got the "Here's what I read… Is this correct?" read-back; the username-then-receipt slot skipped it and handed off when the username wasn't in the BO.
Rule: every path that accepts a receipt goes through the read-back before any BO check or handoff. When fixing a receipt flow, replay BOTH orders (together, and username-then-image) and the YES/NO after it.

## L — Check WHEN a reported reply was sent before fixing it (2026-10-14)
Owner sent a screenshot of a frustrated member's deposit reply with no empathy opener. The chat (#36256) was from 2026-10-09, three days before empathy-first (v1.44.305) existed; the same turns replayed today on prod and staging got the opener.
Rule: before changing code for a screenshot, find the conversation's timestamp (prod logs: grep the sandbox session id) and compare it with when the feature shipped; replay the exact turns on the current build. Also: every early fast-path gate that answers BEFORE the main emotion check must arm empathy itself (armEmpathyEarly).

## L — A bare answer to our own ask needs code, not the LLM extractor (2026-10-14)
Owner: "i want to follow up my ticket" → username ask → "cairn" → the deposit flow's "send a screenshot of your receipt". extractClaimedIdentity got "cairn" without the question, returned no username, and the turn fell through to the account-issue flow.
Rule: when the bot's last message is our own ask for X, a short reply is parsed as X in code first (bareUsernameAnswer); the LLM extractor is only the fallback. Replay each new ask with a one-word answer, not just "my username is X".

## L — A username the chat OPENS with is still a username (2026-10-15, prod #41741)
Member's first message was just "rafael543". The bot even answered "You mentioned your username is rafael543", yet "I didn't receive my withdrawal" asked for the username, and asked again after "Scammer". `stated_username` was only written at 18:52 by the BO-confirmed WD check: L-103 saved answers to OUR asks and "my username is X" intros, but not an unprompted bare username, and the transcript fallback (parseSelfIntro) needs the word "username".
Rule: any customer turn that is plainly a username gets saved when it arrives (here: the session's first message, identifier-shaped — `bareUsernameOpener`), not reconstructed later from the transcript. When fixing a "re-asked for X" bug, check `stated_username_at` against the message times to see which turn should have saved it. Regression: tests/e2e/username-already-given.test.ts ("a username the chat opens with…").

## L — Empathy judges what the member typed, not our vision text (2026-10-15)
The e-wallet "Already linked to another account" screenshot got the owner's exact reply in 6 of 13 brands, and "I can understand how frustrating…" in front of it in the other 7, though the member typed nothing. The image gates passed `inbound.text` (the vision fold: "error: Already linked…") to armEmpathyEarly, and an error message reads as an upset customer.
Rule: emotion/empathy, like the third-party guard (L-104), runs on `typedText` only; an image-only turn arms no empathy. When the owner gives exact wording, replay it across every brand and check the text exactly (toBe), not with a loose regex.

## L — "Best-effort, never blocks" must be true in the code: measure the critical path (2026-10-18)
Owner: the AI → CS transfer took >5 s and hurt FRT. handoff()'s comment said the AI summary "never blocks the transfer", yet it awaited the summary LLM call and the LiveChat note before transferToHumans; a bare "live agent" also sat through the 1.5 s burst-merge wait and the LLM language/normalize stages before 3c. Measured: customer → handoff row ~3.8 s.
Rule: anything optional for the next human (summaries, notes, enrichment) runs AFTER the action the customer is waiting on, and updates the row it belongs to. For a latency complaint, time it from DB timestamps (customer message → handoff_audit / ack) on a sandbox replay before and after — not by reading code. Regression: tests/e2e/fast-handoff.test.ts.

## 2026-10-20 — L-103: a "read-only" staging test linked the brand's LIVE Telegram bot and then removed its webhook
- **Pattern:** the owner pasted @bayph_bot's token and chose "build the feature, I'll switch it". To test the new "confirm before taking a bot from another system" check, I sent that live token to STAGING's link endpoint, expecting a 409. Telegram reported no webhook at that moment, so the check didn't fire: staging linked the bot (setWebhook), and the next test step ("turn off with no bot linked") switched it off (deleteWebhook). The broadcast tool that had used the bot lost its webhook.
- **Rule:** never send a live credential (bot token, API key, BO login) to code under test, in staging or anywhere, even to exercise a path "expected" to refuse. Test the refusal with a token/bot created for testing, or by unit-testing the decision. Staging talks to the REAL Telegram, ticketing and BO APIs whenever it has a real credential. A test step that depends on an earlier step having refused must stop if it didn't.
- **Code:** linking any bot not already this brand's AICS bot now always needs the explicit confirm, including a bot with no webhook (another system may poll it).

## 2026-10-23 — L-107: local money words decide the transaction type, not the LLM's guess
- **Pattern:** #57835 — "di niyo na talaga binalik ang cash in ko kahapon na 500" ("you didn't return my cash in") was classified `withdrawal_delayed`; "return my money" read as a payout. The same message on staging came out as a deposit, so it was LLM variance, not a missing rule in the prompt alone.
- **Rule:** PH money words with a fixed meaning are enforced in code after the classifier: "cash in" / "cashin" / "top up" with no withdrawal word → `deposit_not_credited` (`cashInMeansDeposit`, src/pipeline/stages/intent.ts, tests/unit/cash-in-deposit.test.ts). When a member's own word names the transaction type, add a deterministic guard, not just prompt text.

## 2026-10-23 — L-108: an ended promotion must leave the knowledge base for every brand
- **Pattern:** #60227 — VIP Spin Wheel (WINMAYA-only, ended) still sat in 15 all-brand knowledge chunks, including the VIP-benefit list "(Spin Wheel)", so a LUCKON loss vent got "VIP 9 has access to the VIP Spin Wheel". A loss vent that also said "scam" was pulled away from the owner's loss reply by the scam/how-to-win and legit-site routes.
- **Rule:** when the owner says a promotion ended: add it to `INACTIVE_PROMO_STRONG` (gate.ts) AND move its chunks out of retrieval for every brand (`scripts/vip-spinwheel-ended.ts` pattern, sop_chunks_excluded, restorable), editing passing mentions in other chunks. Venting words ("scam", "rigged") never outrank a loss vent (`asksHowToWinBeyondVent`, `!lossVent` on the legit route).

## 2026-10-24 — L-109: account-status scripts must never be AI-answerable
- **Pattern:** #61476 / #60156 — Codary's BLACKLIST scripts ("permanently suspended", "no appeal", "balances forfeited", "proof") were filed as `template`, so the AI told members their account was suspended with no username and no BO check. Codary scripts with blanks ([XXXX]) did the same with fake usernames (#44259, #61028).
- **Rule:** any script that states a member's account status, or needs an agent to fill blanks, is `human_only` (out of AI retrieval). Account status reaches a member only from code that checked the BO (boLoginStatus → ACCOUNT_SUSPENDED_REPLY). Unclear account / wallet problems: screenshot first, then the username route — never a generated cause.

## 2026-10-27 — L-113: money that disappeared while playing is a missing-balance report, not a loss vent
- **Pattern:** #77582 (PROPH) — "When I deposit 100 it's all ready ok but when I play the slot game my money is gone" was classified `balance_discrepancy` with accountSpecific=false, fell into retrieval → slot topic rescue, and got a generated reply recommending games and Slothack (the evidence check had flagged it ungrounded). The game name the member then gave ("Super ace") got "Super Ace is available on our site".
- **Rule:** money gone / disappeared / nawala while playing (no "lose/talo", no withdrawal) → acknowledge and ask the game name first (`reportsBalanceGoneWhilePlaying` + `BALANCE_GONE_GAME_ASK`, conversation.ts; pipeline 3c3b); the answer → the balance username ask → a teammate. Never offer games or promotions to a member reporting missing money.

## 2026-10-27 — L-114: a member's own deposit is never a how-to, and never confirmed from their screenshot
- **Pattern:** #77902 (WINMAYA) — "Hindi na process Yung na deposit kung 50" matched the how-to-deposit detector ("process" is a how-to word) and got the GCash/PayMaya guide. The member's Transaction History screenshot (one ₱50 Completed, one Processing) then got "already credited" from the 0-0c site-history route.
- **Rule:** own-transaction wording (not processed, "yung na-deposit", "deposit kong 50", "nag-deposit ako", "I deposited") blocks both how-to guides (`OWN_TX_RE`, conversation.ts). Deposit not credited asks the username first, then the deposit receipt. A deposit is never confirmed from the member's own screenshot; 0-0c answers withdrawals only.

## 2026-10-27 — L-115: once the ticket is raised, don't collect what Payment didn't ask for
- **Pattern:** #73146 — the DP NOT CREDITED ticket was raised with the receipt, then the member was asked for the QR code ("saan ko kikita yang QR code?") and it was posted to the ticket; Payment never asked for it.
- **Rule:** after a ticket is raised, the member gets the outcome + ticket number and nothing more to collect. Extra evidence is asked only when Payment asks for it on the ticket. The QR still decides the ticket only when no ticket could be raised.

## 2026-10-27 — L-116: a username with no concern → thank and ask how to help
- **Pattern:** #78093 — a "My profile" screenshot as the first message: the username was acknowledged, then the pipeline generated a 6-item verification list (name, bank, telco, USSD…). The extractor also missed the vision wording "Username shown: X".
- **Rule:** a username (typed or from a profile screenshot) with no open issue (`usernameIssueOpen`) gets "How may I assist you today?" and stops. Nothing is asked to verify until the member names a concern. Test extractors against the vision model's real phrasings.

## 2026-10-27 — L-117: "Timeout" deposit → explain + ask, never improvise
- **Pattern:** #78402 — "Hndi naba mglabas kapag mg timeout deposit?" got a generated answer about withdrawals and turnover.
- **Rule:** a Timeout-deposit question gets the owner's explanation (request expired, QR no longer valid) + username and deposit screenshot ask, and "new deposit with the new QR" if unpaid (`asksAboutTimeoutDeposit`, `TIMEOUT_DEPOSIT_REPLY`); the answer enters the deposit flow.

## 2026-10-27 — L-118: a pasted advert is not a question about our VIP
- **Pattern:** #78415 — an IPTV player ad containing "VIP" on BAYPH got an answer about BAYPH's VIP offer.
- **Rule:** long messages selling an unrelated product (≥2 software/streaming terms, no own-concern words) get the brand's customer-support redirect (`looksLikeUnrelatedAd`, `unrelatedAdReply`). Retrieval must never answer spam on a shared word.

## 2026-10-27 — L-119: a bare "bonus" → ask which bonus
- **Pattern:** #78820 — "Bunos" got "Hi! How can I help you today?"; a plain "bonus" got the full promo list or a username + receipt ask, depending on the model run.
- **Rule:** a one-word bonus mention (typos included) gets `BONUS_WHICH_ASK` in code (`bareBonusAsk`). Any single topic word whose meaning is open gets a fixed clarify question in code, never a model guess. Staging runs a different model (gpt-6-luna) than prod (gpt-5.4), so a correct staging reply is not proof: replay on the prod model.

## 2026-10-27 — L-120: "give my deposit back" is a missing deposit
- **Pattern:** #79779 — "Tangina wala talaga kayo balak ibalik deposit ko no?" was classed as a complaint on prod and got "please share your difficulties", when the deposit flow should have run.
- **Rule:** the member's own deposit plus return/where/delay wording (`OWN_DEPOSIT_RE` + `OWN_DEPOSIT_MISSING_RE` in `depositNotInMeansNotCredited`) enters the deposit flow in code: empathy, then username, then receipt. Anger never turns a named money issue into a generic complaint probe.
- **Follow-up (v1.44.494):** on prod, "Bunos" was still classed as a greeting and the greeting reply ran first. A deterministic topic check must also exclude the topic word from the earlier greeting short-circuit. Always replay the exact reported message on prod after the deploy.

## 2026-10-27 — L-121: "Ok po" to an open ask → the wait line
- **Pattern:** #78827 — "Ok po" after the deposit username + receipt ask got a generated request for a bank book / e-wallet profile; on the prod model the same turn was handed to a teammate.
- **Rule:** a plain acknowledgement (`isBareAck`) while the deposit ask is open gets the owner's wait line (`depositAskAckReply`). The slot stays open, it is not a strike, and nothing new is asked. Never ask for banking documents before a deposit transaction has been checked.

## 2026-10-27 — L-122: "Panalunin niyo ako" → answer it, don't probe
- **Pattern:** #79767 — "make me win" got the complaint probe "share your difficulties".
- **Rule:** `asksToBeMadeWin` sends the owner's text verbatim (`makeMeWinReply`): no guaranteed outcome, play responsibly, Slothack as a guide plus the offer to tell more (the offer is dropped where the brand has no Slothack content). A "yes" continues via `slothackOfferContinues`.

## 2026-10-27 — L-123: a bonus offered by phone is not ours
- **Pattern:** #79793 — "May tumawag sakin na makakakuha ako ng 500" got the secret code / redeem code steps.
- **Rule:** `reportsPhoneCallOffer` → `phoneCallOfferReply`: we never offer promotions by call or text, there is no such (amount) bonus, never share the username, password or OTP, and official promos are only on the Promotion page. Never answer an offer the member reports from outside the site with our own promo mechanics.

## 2026-10-27 — L-124: a "Personal Info" screen is a profile screen
- **Pattern:** #72815 — LUCKPH's "Personal Info" screen (vision: "Username/Phone Number: 09638592809") was not recognized as a profile screen. It was read as a second receipt, and the bot said "no deposit request was made".
- **Rule:** `profileScreenUsername` covers every brand's profile wording (My profile, Personal Info, Account information/details) and merged labels ("Username/Phone Number"). When a new brand's screen is reported, add the vision model's exact sentence as a test case.

## 2026-10-27 — L-125: after the Missing WD receipt, "still not received" asks for the e-wallet transaction history
- **Pattern:** #79308 — we sent Payment's receipt; the member wrote "wla paring akong na tanggap na pondo" and the model classed it as deposit_not_credited, so the bot asked for a deposit receipt.
- **Rule:** once a missing_wd ticket is `sent`, a short "still not received" (`fundsStillNotReceived`) gets `mwdAskHistoryReply` (GCash/PayMaya transaction history) in code; the history screenshot or a second insist → a teammate. Any follow-up turn after a flow's last step needs a code path, not the model.

## 2026-10-28 — L-113: a broad "acknowledgement" rule must check every pending question first
- **Pattern:** #81016 / #80746 / #80713 — the "Ok po → we'll wait for your username and screenshot" rule (#78827, 10-27) matched any bare "ok / yes". It ran BEFORE the receipt read-back's YES/NO handler, so the member's "Yes" confirming the receipt was answered with "we'll wait for your username…" — 25 times in 17 hours, all with the username already given. QA kept reporting it after the fix because they were reviewing 10-27 chats.
- **Rule:** a reply rule keyed on short generic words (ok / yes / sige / no) must first rule out every open question the bot asked (receipt YES/NO, purpose asks, slot asks) — check the pending state, not just the words. Every such rule ships with an e2e test that drives the real sequence into the colliding state and FAILS without the guard (verify it fails before trusting it — the first version of the #81016 test passed even without the fix).
- **When a report repeats after a fix:** check the chat's timestamp against the deploy time and count occurrences before/after (`messages` text search) before re-fixing.

## 2026-10-28 — L-115: Tagalog glues prefixes onto words — `\b` word lists miss "Unlideadspin", "singkunat"
- **Pattern:** #83659 (BAYPH) — "Unlideadspin putang Ina sinaglit lang deposit ko" (endless dead spins, my deposit was gone in a moment) is a loss vent, but `\bdeadspins?\b` can't match inside "Unli**deadspin**", "sinaglit lang deposit ko" was in no list, and the word "deposit" then pulled the turn to the deposit flow: "whole numbers only… your deposit is being checked by the relevant team". The member's next message (21 words of curses) was over the 12-word follow-up limit and got "your deposit concern is still being checked". The same gaps hit #77603 ("deedspin"), #79490 ("walang panalo"), #79586 ("ubos bolsa").
- **Rule:** for every keyword in a Tagalog/Taglish detector, also cover (1) glued prefixes (unli-, puro-, sing-/kasing-, napaka-/pinaka-), (2) common misspellings, (3) the "money gone FAST" wordings (spent ≠ missing: sinaglit/naubos agad/kinain = loss; nawala/hindi pumasok = missing deposit — keep them apart, with tests for both). A curse-only message keeps the topic of the vent before it at any length (`isTopiclessInsult`). Before closing such a report, search prod for the same miss (`messages` text search) and add those wordings too.

## 2026-10-28 — L-116: an owner template is for the MEANING of the report, not the one message that triggered it
- **Pattern:** #83900 (BIGPH) — "https://d2mf.fexaro628.com/?a=NN3R3HA PH117.COM" got "Which exact issue are you seeing on PH117.COM?". The owner's template for unrelated content ("You are now connected with the Customer Support service of BIGPH…", #78415, 10-27) already existed, but its detector was built from that one report: a 150+ character IPTV advert with product words. The other-brand check only knows a fixed list of competitor NAMES. A short link to any other site matched neither; 82 member messages in 14 days were such links (referral spam, other casinos' invites, Telegram game bots).
- **Rule:** when the owner gives a template for a report, write the detector for the category the report describes ("content about another site / product"), then replay the last 14 days of prod messages through it and read both lists (fires / doesn't fire) before shipping. Every template that ends in a question also gets a path for the answers (L-114).

## 2026-10-28 — L-117: "send us a screenshot" ships with the code that reads the screenshot
- **Pattern:** #85086 (BIGPH) — our own #83096 fix asks "What is my secret code?" members for a screenshot of the Promotion page. The member sent it (the "Redeem Free Code" page, read correctly by vision) and got "Thanks for the screenshot! I don't see a receipt or a question with it" — the generic non-receipt image reply. Nothing handled the image the ask was waiting for. 20 member screenshots of that page in 30 days got the same reply (#53715 sent it 5 times).
- **Rule:** every new ask for a screenshot is shipped in the same commit with (1) what each expected screen gets (here: the receiver page → the owner's friend-code answer), (2) what any other image gets after that ask (here: a teammate, with what the image shows), and (3) an e2e test that sends the image after the ask (mock vision URL hook) and fails without the handler. L-114 applies to images, not only typed answers.

## 2026-10-28 — L-118: a gate decides from the whole conversation, and word lists cover plurals
- **Pattern (three reports in one evening):** #85451 — "i didn't receive a code for register a new number": the "purpose said" path existed only for login, so registration fell to the phone-number ask; the next turn (a bare phone number) re-asked "login or registration?" because the purpose check read only the CURRENT message; after the screenshot the bot thanked for the "login OTP". #84562 — `free\s*ball\b` didn't match "free balls", so "Kahit Sa Free Balls Niyo Sa" was answered as a promotion we don't have. #85069 — a bare topic ("Pang deposito po") had no probe and got the how-to steps.
- **Rule:** (1) every "did the member already say X?" check reads the member's recent messages, not only the current one (`otpPurposeSaid`); (2) each branch of an either/or flow (login / register) gets every step the other has — ask, direct path, re-ask, thank-you, handoff reason; (3) every keyword in a known-name list accepts its plural; (4) a bare topic word gets a probe unless it answers our own question. Each ships with an e2e test that fails on the old code.

## 2026-10-28 — L-119: the model's guess at a short word or an unknown promo is not a route
- **Pattern:** #85041 — "mam pwd po ba kasi hindi ako maka pag laro": "pwd" (= pwede) was read as "password" and the member who can't play got the password-reset steps. #85352 — "Every end of the month po may bunos poba": no such promo, so the bot sent the promo list, a generated half-English "which promo?", then the list again in English ("may tig 100 bunos poba" had no Tagalog marker the detector knew: "poba", "tig").
- **Rule:** when the member states the PROBLEM in plain words ("hindi ako makapaglaro", "a bonus every end of the month"), route on that statement in code, never on the model's reading of an abbreviation; anything we can't identify (a bonus we don't run, a screen we don't know) gets a screenshot ask, with the screenshot → teammate and a short non-answer → re-ask (L-114/L-117). Every language-flip report adds its words to TL_MARKERS in BOTH copies (detect.ts and admin/components/translate.tsx) plus a unit test.

## 2026-10-29 — L-126: audit the OLD clarifying questions, not only the new ones
- **Pattern:** #86245 (LUCKPH) — "which code — OTP or Secret Code?" (#65359, 10-25) read the answer from a short word list. "Yong hinihingi para maka passok sa link" and "Hindi po yang sa password po" matched nothing, so the reply fell to retrieval, which guessed the Secret Code twice. L-114 (10-28) fixed the "no path for an unclear answer" gap for the OTP purpose question only; the older code-kind question kept it.
- **Rule:** when a lesson like L-114 is written, grep every existing `*_ASK` with an answer reader (`…Answer(` functions: codeKindAnswer, numberKindAnswer, otpPurposeAnswer, moneyKindAnswer, appDevice…) and give each the same three paths: a readable answer → its flow, an unreadable one → a fixed question (never retrieval's guess), a correction of our previous answer → back to the question.

## 2026-10-29 — L-127: a report that blames an agent follows the same clock as the chat view
- **Pattern:** #79843 (SPINHQ) — Bea held the chat 26 s, missed it, and it went to Alina, who replied 5 s later. The chat view showed Alina's FRT as 5 s (its clock restarts at a miss, #57583), and Reports → Agents did the same. But the "Chats per hour" FRT-breach card (10-26) charged the chat's 31 s to whoever sent the first reply, so Alina got Bea's breach.
- **Rule:** every report that names an agent for a time breach splits the wait at each `agent_missed_log` row (handoff → miss → miss → reply) and blames the agent whose own turn went over the target, the same split as `admin/lib/frt.ts` and `responseRowsSql`. When a new per-agent metric is added, grep the other places that already compute it and copy their attribution rule; ship it with an e2e test that has a missed-then-reassigned chat.

## 2026-10-29 — L-128: our own words are not the member's topic, and "out of scope" needs a rule in code
- **Pattern:** #87736 (LUCKON, Telegram) — a job seeker wrote "Where's can apply", then "Handler". The query rewriter read our Telegram welcome card ("Explore our exclusive promotions…") as context and searched "Where can I apply for LUCKON promotions?", so the bot listed promotions; then "Handler" became "the Daily Login promotion". The answer check passed because it judged the rewritten question. A minute earlier the same person asked the full question in the web chat (#87732), and only the general model's decline caught it, with the general "Sorry, I'm not able to help" line instead of the Codary "Unrelated to Website" template. Off-topic was left to the model, and only when retrieval found nothing.
- **Rule:** (1) lines we sent before the member wrote anything (welcome / opening cards) are never context for rewriting their message: no rewrite until the member has a turn of their own; (2) a whole category the owner calls out of scope (jobs / hiring / "handler", other sites, adverts) gets a code detector that reads the previous member message too, so a split question counts, and routes to the Codary template, with a plain "outside our scope" on a repeat; (3) a bare verb with no object ("where can apply") gets a "what for?" question, never a guessed object. Each detector is checked over 60 days of prod messages for false matches before shipping.

## 2026-10-29 — L-129: an image reader's guess is not a fact, and a message names its problem in the site's own words
- **Pattern (three reports):** #87666 (BAYPH) — a GCash Transaction History screen ("As of Oct 29, 2026", "Pay via Scanned QR", "Cashin from PayMongo") was described as "PayMaya/PayMongo context"; the receipt extractor took "PayMaya" and the member got the PayMaya receipt guide. On prod the reader named this one layout GCash 13 times and Maya 10 times: a name inside "Cashin from Maya Bank / PayMongo" is the money's source, not the app. #87700 (YESPH) — "Why deposit is try again" (the site's "Please try again" error) matched no "can't deposit" pattern, so it fell to the deposit-not-credited username ask instead of a screenshot of the error. #86649 (BIGPH) — "bakit wala yung sinend ko 100" had no money word the "where is my money" ask knew, so the model guessed a code and asked "OTP ba ito…?".
- **Rule:** (1) when a decision (which guide, which flow) depends on what an image shows, read the strongest on-screen markers in code (layout, titles) and let them beat the model's naming; check the rule against real prod screenshots, looking at the images, before shipping; (2) a "can't do X" detector also covers the site's own error words for X ("try again", "error", "invalid"); (3) "the amount I sent isn't there" is a money question: ask deposit or withdrawal, never a code; (4) a pure helper shared by two stages lives in an import-free module: importing receipt.ts into deposit-check.ts broke a unit test's logger at load time.

## 2026-10-29 — L-130: a reader for "the username on a screenshot" covers every screen that shows one, and never returns its own label
- **Pattern (two reports, same evening):** #82358 (ROLLPH) — a login screenshot with the username typed in was answered "I don't see a receipt", then the username was asked again: the screenshot reader (#74309 / #78093) only knew profile screens, and the image reader called the username field a "phone number field". #82344 (BIGPH) — "the account email renecabuenas3@gmail.com" on My profile was read as the username **"email"** (the label word), so the BO lookup failed although the BO finds that member by the email. Checking prod also showed 7 profile screenshots read as **"account"** ("the user account “X”"). And 3 stored image descriptions still held a member's typed password: the scrubber missed "password shown: X", "password field showing “X”", "password field containing X".
- **Rule:** (1) when a screenshot can carry the member's username, the reader covers every screen that shows it (profile, personal info, login), and the prompt names the field explicitly ("Username field: X"); (2) a value equal to a label word (email, account, id, username, password) is never a username — read the value after it, and prefer an email address shown on the screen; (3) every reader change is replayed over 60 days of prod descriptions and its outputs counted by shape before shipping; (4) a secret scrubber is re-run over the stored data after each wording miss, not only on new messages.

## 2026-10-29 — L-131: a scam accusation is not a generic complaint, and a spam detector reads glued product names
- **Pattern (two reports):** #87885 (WINMAYA) — "King inang flatform to scammer report na to para mahuli na kayo mga gahaman" got the bare Codary complaint probe ("Maaari ko bang hilingin… ang mga paghihirap…") with only a model-written "I understand you're angry" in front: no apology, no reassurance. 60 days of prod show dozens of "scammer"/"manloloko" messages answered the same way. #87856 (BAYPH) — a pasted software / IPTV advert got a generated "I can't help with software… here are our promotions" instead of the "Unrelated to Website" template: the advert detector needs two product words matched as whole words, and this one glued them into names ("IPTVone", "AtlasVPN", "BRABO-TV_IPTV"), so only "Windows 11" counted.
- **Rule:** (1) a complaint whose content is an accusation (scam / fraud / manloloko) gets its own fixed reply: apology, a reassurance only from owner content (the licence, as in the LEGIT template), and a "what happened?"; it is not merged with plain vents; (2) a spam detector's product terms also match inside names (iptv / vpn without word boundaries), one product written several ways counts once, and the list covers the cracked-software words actually seen (repack, registry, KMSauto); (3) a template for unrelated content names the source site when the content carries one, and never gets an empathy opener (spam is not a frustrated member); (4) the detector change is replayed over 60 days of prod messages: exactly one new hit, the reported advert.

## 2026-10-29 — L-132: test a screenshot reader on the member's own screenshot, several times
- **Pattern:** #82358 (ROLLPH) came back after v1.44.533. The report was from before that deploy, but reading the member's real screenshot 6 times with the new prompt still missed the username twice: the image model wrote "Username/phone number field: 09…" (the page also offers "Login with Phone Number") and "the username/account field value as 09…". The v1.44.533 check used a stand-in screenshot and one read, so the variation never showed.
- **Rule:** (1) a reader fix for a screenshot is checked on the member's own stored image (read-only, nothing printed that the scrubber hides), at least 5 reads, and every miss's wording becomes a test; (2) the reader accepts any mix of the field's labels (username / account / phone, joined by "/", "field value as"), and the prompt names the one exact label to use; (3) a value read from a sentence drops the sentence's full stop before the "empty / hidden" check.

## 2026-10-29 — L-133: "please put my deposit in" is a missing deposit, decided in code
- **Pattern:** #82288 (WINMAYA) — "Pakipasok po ng deposit ko 100" (please put in my 100 deposit) was filed "other" by the prod intent model and handed straight to a human (intent-not-allowlisted). The code override for a member's own missing deposit knew "give back / where / pending", not the request to credit it. Staging's different model happened to label it right, which hid the gap.
- **Rule:** (1) a member asking us to put in / credit / pasok their OWN deposit is deposit_not_credited, in code, never left to the model's label; (2) when the report's model label can't be reproduced on staging, mirror the prod label in the mock so the e2e test exercises the code path; (3) the widened override was replayed over 60 days of prod messages: 8 new hits, all real missing deposits.

## 2026-10-29 — L-134: what the member already said and what is still open decide the next step, not the latest template
- **Pattern (seven reports):**
  - **Amount asked twice:** #87895 / #87942 (YESPH) — the member had written the withdrawal amount ("Yung widraw ko na 1700 dipa po dumadating", "…balance ko 2000 last oct 24, 2026"), and after the username we asked for it again. The number reader gave up on "2000 … oct 24, 2026" because it saw three numbers.
  - **Wrong row, wrong template:** #87942 also, during the 5-minute Missing WD hold the history screenshot got "your ₱1,000 withdrawal is Completed" (another row than the ₱2,000 ticket), and "yan po ang screenshot" got the pending-WD template asking for the Daily/Monthly limit page.
  - **Kind switch ignored:** #82222 (PROPH) — "I made a deposit but it has not been credited" while our withdrawal ask was open was answered as a withdrawal status question ("been credited"), and the username was looked up as a withdrawal.
  - **Ambiguous request answered:** #87846 — "Open my account" got the registration steps.
  - **Screenshots and repeats:** #87848 — a reward screen on its own got "I don't see a receipt". #87927 — "the code gave me nothing", said three times, got the code explanation three times.
  - **Other site missed:** #88013 — a "GXGX.VIP" advert came with its banner image, and the other-site check skipped messages with an image.
- **Rule:**
  1. Before asking for a detail, read it from what the member already wrote in this issue (with dates and times taken out first).
  2. While a ticket is on hold, anything about it gets the holding reply, never a fresh answer from another flow.
  3. A screenshot answer uses the row that matches the amount the member claims, or says nothing.
  4. Naming the other money kind closes the open ask.
  5. An ambiguous request ("open my account") gets a two-option question.
  6. A complaint repeated after our explanation moves to username + screenshot, then a teammate.
  7. A promotion / reward screen alone gets the username ask.
  8. Checks on typed text still run when an image rides along: only the typed text, never our own image description.
  9. Every new detector was replayed over 60 days of prod: the code and promotion-screen ones were too wide at first (OTP codes, 238 history screens) and were narrowed until the hits were all genuine.

## 2026-10-29 — L-135: "eat my deposit" is a loss vent in every tense
- **Pattern:** #88150 (LUCKON) — "nag cash in ulit ako kainin nyo ulit" (I cashed in again — go on, eat it again) was filed as a missing deposit and got the deposit username ask. The loss pattern knew the past tense after the verb ("kinain lang ng laro yung deposit"), not the sarcastic future / imperative after the money word.
- **Rule:** a loss-vent pattern covers the verb's other aspects (kinain / kakainin / kainin, nilamon / lalamunin, naubos / uubusin) in both word orders; the existing "not credited" exclusion keeps a real missing deposit in the deposit flow. Replayed over 60 days of prod: 3 new hits, all "you'll eat my deposit" vents.

## 2026-10-30 — L-136: a fixed flow follows the owner's newest rule, and names are matched the way members write them
- **Pattern (five reports):**
  - **Bonus asked for a receipt:** #89609 (WINMAYA) — "Didn't get my bonus" got the generic "username + transaction receipt/slip" ask, because bonus_not_credited had no ask of its own.
  - **Other brand missed:** #88291 (SPINHQ) — "LuckyPH" never matched the sister brand "LuckPH", so the bot listed our promos and ran our deposit flow for another site's deposit.
  - **Image wording:** #88391 — the image-only reply was not the owner's wording.
  - **AI ticket on a completed withdrawal:** #87895 / TK2610291342 — the AI raised a Missing WD ticket for a withdrawal the BO showed completed. The owner now wants "completed, please check your e-wallet" and a human for anything further.
  - **OTP flow:** #88481 (ROLLPH) — "No code received. New member" was asked "login or registration?", and the registration OTP screenshot sent after that question got "I don't see a receipt".
- **Rule:**
  1. Every account intent has its own ask naming only what it needs; a bonus needs the username, nothing else.
  2. Brand names are matched as members write them (a "y" or a space before "PH"), checked on 60 days of prod: 15 genuine new hits.
  3. When the owner changes a flow (no AI tickets for completed withdrawals), the old path is replaced, not kept beside it, and the follow-up ("still not received") has its own step to a teammate.
  4. A screenshot answering any of our open questions is read as the answer to that question, never as "no receipt".
  5. "New member" means registering.
  6. A capability the BO can't do yet (referral bonus status) is written in docs/bo-capabilities.md and goes to a teammate with a note saying what to check.

## 2026-10-30 — L-137: before raising or re-asking anything, look at what already exists — tickets, ticket numbers, the row that's actually open
- **Pattern (four reports):**
  - **Duplicate ticket:** #88716 (ROLLPH) — an agent gave TK2610291717 in the member's first chat; 12 minutes later, in a new chat, the AI raised TK2610291739 for the same ₱100 Maya receipt. The dedupe only knew the AI's own ticket keys, not tickets made in the ticketing system by agents or in other chats.
  - **Username asked despite a ticket:** #89591 (WINMAYA) — after the member's own ticket number, "di padin po pumapasok" got the deposit username ask.
  - **How-to steps instead of the issue:** #89443 (YESPH) — "Yung 200 na with drawal nd pumasok" got the how-to-withdraw steps: "with drawal" (split) and "nd" (not) weren't known.
  - **Rows mixed up:** #88323 (LUCKON) — a history screenshot with a ₱100 DEPOSIT Processing and a ₱600 withdrawal Completed got "your ₱600 withdrawal is still Processing", because "withdraw" and "processing" were matched anywhere in the description.
- **Rule:**
  1. Before the AI raises a ticket, search 48 h of this member's tickets (any chat, any raiser) and of TK numbers agents sent them for the same concern; found → no ticket, "already being handled under TK…", and a teammate.
  2. A ticket number already on the chat answers "still not in" ("being checked and monitored", then a teammate), never a re-collection of details.
  3. Detectors accept the members' spellings (split words, "nd"/"hnd"), replayed on 60 days of prod (20 new hits, all genuine).
  4. A screenshot's status is read per row (the structured history reader), never from words anywhere in a description; the mock reads rows the same way so tests exercise it.

## 2026-10-30 — L-138: a username the member already typed is kept the moment it arrives, before any early answer
- **Pattern:** ReqAI TKT-0443 / #88223 (LUCKON, the first ticket worked through the ReqAI auto-fix). The website's own "contact CS" button sends a pre-filled message: "Hi. I have too many deposit requests. Please assist me." plus "Username: X" (25 such messages in 60 days). The labelled username was recognised but never saved, so the generated reply asked for it, and the deposit flow asked again. "too many deposit requests" also didn't match the too-many-pending-deposits detector, so the owner's "wait 5–10 minutes" answer was skipped.
- **Rule:**
  1. A username given with its label is saved at the very start of the turn, before any early answer that ends the turn, so no later step asks for it. The deposit / withdrawal checks still confirm it in the back office.
  2. The reader used for saving is stricter than the one used for checking: it needs a separator or an identifier-shaped value, and it rejects common words. This was checked on 60 days of prod: all saved values were real usernames.
  3. Site error detectors cover the website's own pre-filled messages too.

## 2026-10-30 — L-139: a withdrawal is identified by amount AND date, and an earlier ticket for it means a human
- **Pattern:** ReqAI TKT-0454 / #87942 (YESPH). The member asked about "₱2,000 … last oct 24". The AI matched only the amount, took the newest ₱2,000 (Oct 28) and raised Missing WD TK2610291370. The Oct 24 ₱2,000 already had TK2610250558, raised on Oct 25. The QA report took that ticket for an agent's: the agent had re-sent the number to the member. After v1.44.539 no ticket would be raised, but the wrong withdrawal would still have been called "Completed", and a 4-day-old ticket was outside the 48 h check.
- **Rule:** read the date the member wrote (any format: "oct 24", "24-10-2026", Tagalog months) and match on amount + Manila day. A mismatch goes to a teammate. For a completed withdrawal, an earlier ticket of this member for that amount (14 days, AI's or agent's) goes to a human under that ticket. Before resolving a ReqAI ticket as "already fixed", re-read its exact text: two of four "already fixed" tickets described a different issue from the one fixed.
- **Addendum (2026-10-30, found while replaying TKT-0454):** the unclear e-wallet screenshot ask stands aside for withdrawal wording, but its list only knew "withdr…", so "withraw / widraw / with draw … sa gcash" (15 messages in 60 days, the #87942 member's own among them) got "send a screenshot of the error". Every spelling list for the same concept must be updated together, so a spelling added to one detector is added to all the others.

## 2026-10-30 — L-140: a batch of QA tickets is triaged in parallel, but every fix is replayed on prod data and every detector kept to its own reading
- **Pattern (25 ReqAI tickets, worked in one batch):**
  - **Already fixed:** 5 of them, by earlier releases.
  - **Detector gaps (13):** the remaining fixes were small gaps in detectors or ordering:
    - spellings: "logging on", "maka log in", "mag padeposit", "naponta", "nag lalaro", a curly apostrophe;
    - a bare "How to download";
    - a missing bonus read as a missing deposit;
    - a prize lost to "loading / try next time";
    - "Group chat game" guessed at;
    - "wala" after a screenshot ask;
    - "Puro talo … promo code" read as a promo name;
    - a weak saved answer winning on the generic word "deposit";
    - another brand's brand-less knowledge entry in a reply;
    - our own "which code?" question read as a Secret Code answer being corrected.
  - **Owner decisions or data (7):** the rest need the owner's call or a data change.
  - **Too wide at first:** two detectors were too wide until replayed on 60 days of prod. The bonus-glitch detector caught a no-win vent and an advert. "bonus not received" caught "IF my bonus is not credited UNTIL 6 pm?".
  - **Owner flow kept:** an inferred purpose ("maka passok sa link") would have skipped the owner-approved #86245 question.
- **Rule:**
  1. Triage can run in parallel. Fixes are serial, verified against the code, and each one gets a test that fails on the old code.
  2. A detector that maps free text to a flow excludes conditional and timing questions, no-win vents and adverts.
  3. A shortcut past an owner-approved clarifying question needs an explicit word, never an inferred one.
  4. A brand-less knowledge entry that names another brand is that brand's, and is never used in this chat.

## 2026-10-30 — L-141: an owner decision on a ticket replaces the old rule in one place and keeps its neighbours working
- **Pattern:** the owner settled the 7 open ReqAI tickets, and the rules changed as follows.
  - **Login status:** agents now start as Not accepting on login (TKT-0475). This replaces the 2026-10-01 "accepting on login" rule.
  - **Money gone while playing:** "which game?" stays first (TKT-0470). It also had to beat an open deposit-receipt ask, and catch "Nawala po bigla" after the deposit-or-withdrawal re-ask.
  - **Floating site:** a site floating on our page gets a screenshot ask, then a teammate (TKT-0459).
  - **Cancelling a withdrawal:** the AI never cancels (TKT-0480). A completed withdrawal gets the Codary "cannot be canceled" text; anything else goes to a teammate.
  - **Other tickets:** TKT-0464, 0469 and 0466 were taken as solved.
  - **Dashboard (TKT-0481):** "FRT breaches by CS" and "Missed chats by CS" tables, plus Copy Image. They are built from the same per-hour agent counts as the chart, so they always agree.
  - **Narrowed on prod data:** the cancel detector at first also caught withdrawals ALREADY cancelled and not refunded. The floating detector caught "sa gilid" in an unrelated sentence. Both were narrowed after the 60-day replay.
- **Rule:**
  1. Write the owner's decision into the code comment where the old rule lived, with the date and ticket.
  2. Check every state that can hold the conversation first (open asks, pending slots), so the new rule is reached.
  3. A "request" detector excludes the past-tense report of the same thing.
  4. Ambiguous owner answers are confirmed with a question before building, never guessed.

## 2026-10-30 — L-142: an unknown choice is asked, never answered both ways
- **Pattern:**
  - **Both guides sent:** ReqAI TKT-0482 / #87503 (YESPH). The deposit receipt was missing and the member's wallet unknown, so the bot sent BOTH the GCash and the PayMaya receipt guides, twice. The #87666 fix had made "unknown → both" the fallback.
  - **Wrong flow:** TKT-0483 / #87497 (WINMAYA). "anong oras nakakabalik yng 410 SA kridito" (when does the ₱410 come back to my credit) was the same member's cancelled cash-out. It had no withdrawal word, so the model answered cashback times.
- **Rule:**
  1. When a reply depends on a choice we can't read (which wallet), first use what the member already said in the chat, else ask with a two-option question. The answer gets only its branch.
  2. A money-back phrase about the game credit ("kridito"), with an amount and no deposit or bonus word, joins the withdrawal-return flow (completed → "already sent", else a teammate).
  3. Widening was kept to the credit words: 60 days of prod gave 3 new hits, all this member's ₱410 messages. "ibalik … sa account" could be a deposit and stays out.
- **Addendum (TKT-0483 replay on staging):** "cherry anong oras …" took "cherry" (WINMAYA's bot name in the widget, the member addressing it) as the username. A claimed username or name equal to any brand's `companies.ai_name` is dropped at the single point where account flows collect identity (`gatherClaimedIdentity`). The mock can't reproduce it, so the rule is a pure function with a unit test.

## 2026-10-30 — L-143: a named kind of code is answered as that kind, and the previous turn names the code for a bare "a code"
- **Pattern:** ReqAI TKT-0487 / #82092 (BAYPH). "Hi what is a promotion code" got "no promotion called 'Hi What Is A'" (fixed earlier today) and, on the current code, the whole promo list. "Give me a code" right after it got "which code: OTP or Secret Code?", although the member had just said "promotion code".
- **Rule:** "promotion / promo / bonus code" is the Secret / Free Code question (the knowledge answer on how to get and redeem it). The promo list and the "which code?" ask stand aside for it, and a bare "a code" within 30 minutes of it means the same code. Loss vents mentioning a promo code keep the loss reply, and "what is MY promo code" keeps the owner's Promotion-page screenshot ask. On 60 days of prod: 40 promo-code messages.

## 2026-10-30 — L-144: every "my money didn't arrive" kind is an account issue with an ask, never a generated explanation
- **Pattern:** ReqAI TKT-0491 / #90617 (LUCKON). "why my win in baccarat is not come yet … I won but my money not increasing" was rightly classified bet_not_settled. That intent had no account ask and the model marked it not account-specific, so a generated, ungrounded "turnover" explanation went out with no username request.
- **Rule:** an intent that names the member's own missing money is always account-specific and has its own username ask. Without a BO capability for it (bet history), a teammate checks. A code detector backs the classifier ("won … not credited / not increasing"). It excludes no-win vents and the flows that have their own asks (spin wheel, Pumpkin Patch, free play). Over 60 days of prod: 9 hits, all genuine.

## 2026-10-30 — L-145: never build the dashboard into the live prod folder to check it
- **Pattern:** while building the TKT-0490 Codary side panel I ran `npm run build` in `/opt/aics/admin` to check the code. That folder's `.next` is what the running `aics-admin` serves. The build replaced its scripts, so the running process sent HTML pointing at a page script that was gone (HTTP 400): a dashboard reload would have broken for agents. It was fixed by restarting `aics-admin` on the new build within a minute, so the side panel went live before staging.
- **Rule:** check the dashboard with `cd admin && npx tsc --noEmit -p .`, or with `NEXT_DIST_DIR=.next-check npm run build` (a separate folder, git-ignored; then `git checkout admin/tsconfig.json`, which Next rewrites). A build into `/opt/aics/admin/.next` happens only as the prod deploy step, immediately followed by `pm2 restart aics-admin` and a check that every `/_next/static` script on the page returns 200.

## 2026-10-30 — L-146: once the member says "registration", no later OTP turn falls back to the existing-account check
- **Pattern:** ReqAI TKT-0493 / #81629 (LUCKON). "Sa pag register po" answered "which code?" (on today's code this correctly gets the registration screenshot ask). Then "Naka ilang send na po … wla code na dumadating", with no screenshot, was too long for the 4-word screenshot re-ask. It fell to the general OTP path, which asks for the existing account's registered name and phone. Also, "wla" (short for "wala") wasn't a negation in `otpNotArriving`.
- **Rule:** the registration purpose holds for the rest of the OTP issue. When the registration screenshot ask has gone out and the OTP is still not arriving without a screenshot, the bot sends the re-ask once, then hands off to a teammate (`otp-register-not-received`). It never sends the existing-account check, which belongs to the login OTP. "wla / wlang" now count as negations. Over 60 days of prod: 3 new hits, all genuine.

## 2026-10-30 — L-147: a guard's evidence must come from the member, never from our own text
- **Pattern:** ReqAI TKT-0495 / #90712 (WINMAYA). "yung 268" (a ₱268 promo) after our numbered promo list was judged underage by the LLM risk judge. The code guard kept the verdict because it found "some age signal in the chat", and the only signal was our list's "1. Daily Free … 5. Free Spin". The chat got the 21+ block and a handoff. Earlier in the same chat, a Mobile Legends invite (`https://r8qs.adj.st/…?adjust_deeplink=mobilelegends%3a…`) was not seen as another site, because `.st` wasn't in the site regex's list, so it got a Secret Code answer.
- **Rule:**
  1. A risk-verdict filter only counts the member's turns as evidence (`customerLines`, grouped by speaker so a multi-line bot message stays the bot's). This was owner-approved (risk gate). On 60 days of prod it drops 2 of 71 replayable underage escalations, this one and a QA test. Every stated age is kept.
  2. Any explicit `http(s)://` link is checked as a site whatever its ending, and an app-invite link names its app.
  3. An amount after our promo list that the list doesn't show gets the bonus-screenshot ask.
  On 60 days of prod: 4 new link hits, all other sites.
- **Addendum (prod re-test, v1.44.557):** the qa-test replay still got the 21+ block. The member's turn carries the image description ("[Image the customer sent: … Friendship Returns on 11/11 …]"), and its "11" counted as an age. Numbers inside an image description are no longer age signals; age and minor words there still count. Replaying 72 underage escalations with image descriptions included, two more wrong blocks are dropped: profile screenshots showing "Level 12" (#58128) and "Level 15" (#60254). No stated age is dropped. My first replay used message text only and missed both. Rule: replay a risk-guard change on the exact context the pipeline builds, images included.

## 2026-10-30 — L-148: read the member's short forms for the answer we asked for
- **Pattern:** ReqAI TKT-0496 / #90583 (BAYPH). "new acc" answered "login or registration?" and was read as nothing, because the reader knew only "new account". With no purpose, the bot fell to the existing-account check: registered full name + phone. "Daniela Punzalan" was then looked up as a username, and the member got the log-in-with-your-phone steps although they were still registering.
- **Rule:** an answer reader takes the short forms members type ("acc / acct / accnt", "bagong acc", "gagawa pa lang ng acc"), never a new e-wallet or bank account ("new acc paymaya"). Over 60 days of prod: 3 changed readings, all real new accounts. The same widening on the login side ("my acc", "acc ko") hit 65 deposit, balance and ban messages and was dropped. The full-name-vs-username reading inside the existing-account check is KYC and needs the owner's approval to change.

## 2026-10-30 — L-149: re-test reopened tickets in the forms the requester uses (text only, image only)
- **Pattern:** TKT-0436, TKT-0441 and TKT-0469 were reopened without a comment. The requester had re-tested in sandbox chats, and only the original form worked:
  - the Red Envelope advert as **text only** got "Android or iOS?" (#90919), because the device ask fired on "after installing the app";
  - the same promo as an **image only** got the promo-screen username ask (#90982, #90984);
  - a **screenshot** of the spam software/IPTV post got the same (#91010);
  - "My account number **hinde** maka log in" (#91017) kept the morning's username flow, which the owner then reversed.
- **Rule:**
  1. The device ask skips pasted adverts (over 300 chars, or naming another site).
  2. An image-only spam advert, or a promo screen whose quoted title is in no brand's knowledge, gets the Unrelated-to-Website template. This is the owner's decision of 2026-10-30. A site named in an image description is NOT used: it is usually our own brands, payment pages or the chat host. On 60 days of prod (2,558 images) the rule catches exactly the 3 re-tests.
  3. Login trouble gets a screenshot of the issue first, and that screenshot goes to a teammate. Text instead keeps the username ask. Owner reversal, 2026-10-30.
  4. "hinde / hnde / d" count before the login verbs.
  When a ticket is reopened, read the requester's sandbox chats since the resolve before re-testing.

## 2026-10-30 — L-150: a new question about another topic is not the answer to our open question
- **Pattern:** ReqAI TKT-0497 / #89685 (LUCKPH). "Code fewe" got "which code: OTP or Secret Code?". Then "What is the Daily Free promotion?" (likely a suggested-question button) was read as the answer, because "free" meant Secret Code. The question was rewritten into a Secret Code question and got the redeem steps.
- **Rule:** after "which code?", a message naming one of our other promos or topics (Daily Free, Free Spin, Free Balls, Cashback, Refer, VIP, deposit, withdrawal) with no "code / secret / redeem / OTP" word is a new question and gets its own answer. Over 60 days of prod: 9 of 79 replies to "which code?", all genuine new questions.

## 2026-10-30 — L-151: "never won even once" in its Tagalog word orders is a loss vent
- **Pattern:** ReqAI TKT-0498 / #90885 (ROLLPH). "Pinaka … site n minsan d pa nanaLo sa site mo …" (an insult plus "not even once have I won") wasn't seen as a loss vent: the detector knew "di pa ako nanalo kahit minsan", not "minsan d pa nanalo", nor the spellings "d" / "hinde". Classified as a game-access issue, it got a screenshot ask instead of empathy and responsible-gaming words.
- **Rule:** "(ni) minsan hindi/hinde/di/d (pa) nanalo" and "hindi/… nanalo (kahit/ni) minsan" are loss vents. They are tied to "minsan" so a pending bet ("hindi pa nanalo yung taya") stays out. Over 60 days of prod: 1 new hit, the ticket's message.
- **Addendum (v1.44.562):** the detector fix passed on staging but failed on prod. Prod's intent model labels the vent `game_access_issue`, and that step (its screenshot ask) runs long before the loss reply. A loss vent labelled `game_access_issue` now becomes a complaint unless the member also says they can't play (`reportsCantPlay`) or sends an image. Also: never chain "comment + resolve" after a replay in one command; check the replay output first. Here the ticket was briefly set to Resolved on a failed replay and put back to In progress within a minute.


## 2026-10-30 — L-152: look at what a screenshot shows before treating it as the answer to our open question
- **Pattern:** reopened ReqAI TKT-0458 (#88609; re-tests #91212 and #91218, ROLLPH). "bat hinde ako makakuha ng code" → "OTP for login or registration?". The member then sent a **Secret Code** redeem screen ("This code has reached its redemption limit"), in #91212 even after saying "free code" and getting the Promotion-page ask. It got the OTP Full Name / Phone / Telco ask, because any image within 3 bot messages of the purpose ask counted as an OTP screenshot.
- **Rule:** a code redeem / share screen (not an OTP / SMS screen) sent while a code or OTP question is open is a Secret Code concern. The bot thanks the member, quotes the error the screen shows, and hands to a teammate (`free-code-screenshot`). It never explains the error, because Codary has no content on it.

## 2026-10-30 — L-150: every "hand to a teammate" path for money asks whether a ticket already exists
- **Pattern:** reopened ReqAI TKT-0457 / #88716 (ROLLPH). The requester re-sent the same ₱100 Maya receipt (#91564, #91700). The deposit path confirmed the receipt and handed off with a plain "connecting you". Ticket TK2610291739, already open for that deposit, was never mentioned. The existing-ticket check guarded the other money paths but not `receipt-confirmed`.
- **Rule:** before a confirmed receipt goes to a teammate, look for a ticket for the same username and amount from the last 2 days, raised by the AI or an agent. If one exists, name it with the existing-ticket reply. A ticket an agent only mentioned in a chat counts only when that chat shows the same amount; without that check, a ₱500 receipt matched another deposit's ticket.

## 2026-10-30 — L-151: "give my money back" with no reason is a question to ask, not a report to process
- **Pattern:** ReqAI TKT-0501 / #90963 (PROPH). "Ibalek nyo ung 100 na ipanasok ko salaro" got the deposit username ask, as if the deposit hadn't arrived. The member never said what went wrong.
- **Rule:** a give-back request with an amount and "put into the game", but no reason (not arrived, gone, lost, error), gets an acknowledgement and "what happened?" once per chat. The answer then takes its own flow. Stop-playing wording ("don't want to play anymore") is left to the risk gate. Over 60 days of prod: 5 hits, all genuine.

## 2026-10-30 — L-152: a bare "how do I play" is about getting started, not the last promo retrieval matched
- **Pattern:** ReqAI TKT-0502 / #91005 (PROPH). "Paano maglaro" after "Hi" got the Free Ball "Play" steps, because retrieval matched "Play".
- **Rule:** a bare how-to-play with no game or promo named, when our last message wasn't about a promo or game, gets the requester's start steps (register → deposit → choose a game; outcomes not guaranteed). Over 60 days of prod: 1 hit (this one).

## 2026-10-30 — L-153: a Secret Code redeem screen sent alone goes to a teammate
- **Pattern:** ReqAI TKT-0503 / #91009 (LUCKPH). A "Redeem Free Code / secret code" screen with no message got the generic promo-screen username ask.
- **Rule:** the redeem form or a code error, sent on its own, gets the requester's "Thank you for the attachment you provided. I'm connecting you with a teammate…" and a handoff. The Promotion page listing every offer keeps its flow, and so does the Free Code receiver screen (the owner's Codary answer). Over 60 days of prod: 37 hits, all redeem screens. 21 of them had got "I don't see a receipt — what can I help with?"

## 2026-10-30 — L-154: "gone from my account" is a balance problem; ask the username and the game together
- **Pattern:** ReqAI TKT-0504 / #91071 (PROPH). "nawala po yung pera ko sa acc" got "deposit or withdrawal?", then "nawala balance ko … habang naglalaro" got only "which game?". The requester wants the username and the last game asked in one message.
- **Rule:**
  - Money said to be gone from the account (not a deposit, withdrawal, e-wallet, bonus or loss) gets the requester's wording: "May I kindly have your username …? Also, may I know which game you played most recently …". This replaces the game-only owner wording (#77582), keeps its game question, and follows the owner's "follow new flow".
  - From the reply, only a clear username (labelled, or one handle with a digit) is passed on; a game name never is.
  - Over 60 days of prod: 17 new hits, all genuine. A misspelled "withraw" and a GCash destination were excluded.

## 2026-10-30 — L-155: a vague opener gets a probe, not an answer matched on the brand name
- **Pattern:** ReqAI TKT-0505 / #86398 (WINMAYA). "Ano nang Yari winmaya" (what happened, WINMAYA?) got the website link, because retrieval matched the brand name. The member's real concern (losing streaks after posting a withdrawal) came only afterwards.
- **Rule:** a bare "what happened / ano nangyari (brand / site)?" with no subject, as an opener or right after our greeting, gets the owner's probe ("May I know more detailed information about your concern?"). Over 60 days of prod: 5 hits.

## 2026-10-30 — L-156: "can't open my account" is login trouble, never "how to open an account"
- **Pattern:** ReqAI TKT-0506 / #91172 (LUCKON). "Hindi ko ma open Isa ko account" got the registration steps; on today's code it got the generic login username ask. The login detectors didn't know "ma open / maopen / mabuksan … account".
- **Rule:** "can't open / maopen / mabuksan (my) account" (not new / another / e-mail / Facebook) is login trouble. It gets the requester's ask: forgot username or password, or an error, plus a screenshot. The existing login flow handles the reply (forgot username → teammate, a screenshot → thanks + teammate). Over 60 days of prod: 25 new hits, all genuine.

## 2026-10-30 — L-157: a correction names the wrong kind to reject it
- **Pattern:** ReqAI TKT-0507 / #86446 (ROLLPH). With the deposit flow open, "Hindi yong deposito ..Yung withdrwal" named both kinds, so the switch (which needed only the new kind) did nothing, and the bot asked for the deposit receipt again.
- **Rule:** when both kinds are named, the rejected one (hindi / di / not + filler words + kind) loses and the flow switches. "hindi pumasok deposit" (didn't arrive) is not a rejection, so the gap allows filler words only.

## 2026-10-30 — L-158: open asks win over a new label; contradictions go to a teammate
- **Pattern:** four ReqAI tickets (TKT-0508 to TKT-0511).
  - #86470: "Wala Hanggang ngayon" as an opener was assumed to be a withdrawal.
  - #91340: "hindi nagana mag register sa Gmail" got generated troubleshooting.
  - #86464: while the withdrawal username ask was open, "Hindi pumasok sa account ko" was labelled game_access_issue and got a screenshot ask.
  - #86456: the site's Transaction History showed the deposit Completed, the member said "Di lumabas", and the bot asked for a receipt.
- **Rule:**
  - A bare "wala pa rin / hanggang ngayon" opener gets the probe.
  - Gmail / Google registration trouble gets the requester's screenshot ask, and the screenshot goes to a teammate.
  - An open deposit or withdrawal username ask keeps its issue when a no-image message is labelled game access, so the username is asked again.
  - A Completed deposit row that the member says isn't in the balance goes to a teammate. It is never confirmed from the screenshot (owner rule #77902).

## 2026-10-31 — L-159: check which brand a screenshot belongs to before checking the account
- **Pattern:**
  - TKT-0512 / #91421: a YESPH transaction history was sent in a WINMAYA chat, followed by "withdrawal not received". The username was checked under WINMAYA, which reported no withdrawal record.
  - TKT-0513 / #91475: "Hoy Sabi NYU sa sunod na laro ..saan na?" (a promise we can't see) got a username ask.
- **Rule:**
  - A deposit or withdrawal issue after a screenshot naming another of our brands (in the last 60 minutes) asks which platform first, in the requester's wording. The answer naming the other brand gets the other-brand reply; naming this brand continues the issue. Over 60 days: 3 chats, all cross-brand.
  - An opener citing something "you said" with no topic gets the probe. Over 60 days: 1 hit.

## 2026-10-31 — L-160: "ang tagal" (so slow) about one's withdrawal is a report, not a how-to
- **Pattern:** ReqAI TKT-0514 / #86480 (LUCKPH). "Bakit Po tagal pumasok ung withdraw" was labelled faq_how_to on prod and got the withdrawal steps. `reportsWdNotReceived` had no word for slow.
- **Rule:** tagal / matagal / delay(ed) + a withdrawal word is a withdrawal not received, which gets the username ask and the check. "gaano / ilang / usually / how long" stay FAQ. Over 60 days of prod: 45 new hits; 34 were already withdrawal_delayed, and 5 how-to misreads are now fixed.

## 2026-10-31 — L-161: when the member doesn't say deposit or withdrawal, ask
- **Pattern:** reopened ReqAI TKT-0507. I had kept the deposit assumption for "bakit hindi pumasok ang pera sa account ko". The requester re-tested (#92445) and asked for the script to clarify deposit vs withdrawal whenever the member doesn't specify.
- **Rule:** "money didn't arrive / reach my account" with no kind named (and no cash in, GCash or sent) gets the owner's deposit-or-withdrawal question (MONEY_KIND_ASK). Over 60 days of prod: 4 hits. When a requester's re-test contradicts a judgement call of mine, their explicit request wins (follow new flow).

## 2026-10-31 — L-162: read what the screen actually is; another app's advert is not a question about ours
- **Pattern:**
  - TKT-0515 / #91696: a bank app "Deposit accounts" screen sent as the deposit proof was judged a GCash "Transaction Details" page, and the GCash Inbox guide was sent.
  - TKT-0516 / #91721: a pasted PH Bingo referral advert ("… 100% Cashback …") got our cashback-amount answer.
- **Rule:**
  - An invalid deposit proof that is a bank app screen (bank name, deposit accounts, account number; not GCash/Maya, not "not a bank") gets an acknowledgement and a teammate, never the GCash/PayMaya guide. Valid bank receipts keep the normal check. Over 60 days: 59 bank-app images.
  - Casino/app advert copy (two or more of "I'm playing on", "join now", "joining bonus", "no top-up needed", "real cash prizes" …) is an unrelated advert. It gets the template naming the app, and the cashback step stands aside. Over 60 days: 1 hit.

## 2026-10-31 — L-163: an unclear statement gets one probe; still unclear → a person
- **Pattern:** ReqAI TKT-0517 / #91738 (SPINHQ). "My number switch to the g cash acc" got the 4-item change-number verification list, then "Widraw" got the withdrawal steps.
- **Rule:** a "my number switched / moved to GCash / Maya / acc" statement (not a how-to, not a change request, no number given, not "linked to another account") gets the requester's probe. A reply of three words or fewer after it goes to a live agent. Over 60 days: 2 hits.

## 2026-10-31 — L-164: 36 claimed tickets in one batch — owner decisions recorded
- **Owner decisions (2026-10-31):**
  - Daily Free requires a deposit on all brands. Five old "no deposit" knowledge entries were corrected on prod (backup `sop_chunks_dailyfree_backup_20261031`).
  - "Pahingi ng reward" gets "which reward?" first, never the promo list (TKT-0534 overrides TKT-0500).
  - PAGCOR questions get the teammate template (no claims, no "Tiyak/Certainly"); threats to report go to the risk gate.
  - Username-miss step 3 is now a name hint (a full name was sent), else a teammate. Phone-login steps are retired.
- **Patterns fixed:** OTP purpose short forms ("Logging", "naka-register na" = existing account); sign-up bonus → agent; misspelled slow deposits ("deni poset"); money kind carried from the last messages; closed-ticket follow-ups → agent; code unlock / locked prize → agent; Secret Code eligibility → Promotion screenshot; "eto na" → wait; image descriptions now name the casino site (platform question); the "Username:" label beats screen titles; the WD note "update bank required" = invalid details (no ticket); question-aware image pick; loss vents "kayo lang nanalo" / "walang scatter"; an insult as the opener → empathy probe; a third cursing message → agent (~2% of chats); low Daily Free → empathy + randomized; own link → "any questions?"; another e-wallet for WD → GCash/PayMaya only; app link → our link.
- **Rule:** when a requester's ticket contradicts an earlier ticket or an owner rule, ask the owner once, record the decision here, and apply it everywhere.

## 2026-11-01 — L-165: 18 claimed tickets (TKT-0556..0572 + reopened 0524) — owner decisions recorded
- **Owner decisions (AskUserQuestion, 2026-11-01):**
  - OTP details after the screenshot: the 5-item list (Registered Full Name, Phone Number, e-wallet details screenshot, e-wallet transaction details if not linked, Telco Provider). This replaces the 3-item list.
  - "Too many deposit requests" → ask for a screenshot; the screenshot → a ticket for PYM via a teammate. Never "wait 5–10 minutes".
  - A Timeout deposit with a receipt → straight to a live agent, no QR ask (confirms TKT-0568 = the #83195 rule).
- **Patterns fixed:**
  - A restated complaint ("has not been credited") read as a status question.
  - A wrong screen sent after a valid receipt re-sent the guides. Now the earlier receipt is kept.
  - "Completed" on the site history, then "not in my GCash" → agent.
  - Another brand's Telegram link, and "Cherry po ako", now pass through a final reply filter in sendReply.
  - BO "member not found" is retried once.
- **Rule:** a phrase match like "been credited" must check for negation before it counts as a status question. Replay every new detector over 60 days of messages and confirm each hit by hand.

## 2026-11-01 — L-166: TKT-0575..0579 — a guard's word list is part of the guard
- Two misfires came from word lists that were missing spellings: "bweset" was not on the risk gate's insult list, so anger got the crisis hotline, and "kayu" was not a Tagalog marker, so the chat flipped to English. A third came from a pattern that allowed any word as a "name": "deposit ng player ay" was read as asking about someone else's account.
- A send-time filter on LLM output ("if about free code, send promotion page") must remove only that guessing sentence, never the real answers. The first version also removed 47 legitimate referral and secret-code answers until it was narrowed to 8.
- **Rule:** when a guard misses a real-world spelling, add the spelling AND replay the guard over 60 days. When a sentence filter is added in sendReply, replay it over 60 days of bot replies and read every removed sentence before shipping.

## 2026-11-01 — L-167: TKT-0563 reopened — replay the requester's exact steps, not the step the fix targets
- The first fix covered the second screenshot in the original chat (a Timeout-only screen). The requester retested with only the first two messages: a history screenshot with mixed Completed and Timeout rows, then a question. That path was never exercised, so the bug was still there.
- I wrote "verified by unit tests" because no test chat had been run. That hid the gap.
- **Rule:** before resolving a ticket, replay the chat's own opening messages (with a synthetic image when one was sent) on staging. A fix that relies on "the newest row" must also handle mixed rows.

## 2026-11-01 — L-168: TKT-0582 — report timelines need a real hover card, not a native `title`
- The Agent activity segments already had the data (agent_status_log) but only a browser `title`: slow to appear, in the viewer's local time, no duration, and hard to hit on short segments. Supervisors asked for timestamps that were technically already there.
- **Rule:** any timeline or bar in a report gets a styled hover card with the range in Manila time and the duration, and a hit area taller than the mark. Put the formatting in `admin/lib/` as pure functions with a unit test.

## 2026-11-02 — L-169: TKT-0586..0589 — check the imported text, the image and the owner's other language before blaming the model
- 0586/0587: "How can I get my referral link?" (the quick-menu button, ~260 times in 60 days) got the Claim-bonus steps. The generic ENG chunk had been imported cut off at "1."; the per-brand Codary section was never imported; and Codary's English says the 'Refer' menu while its own guide image and the Tagalog say 'Earn' (the path also differs per brand). The model saw the conflict and asked "app or website?", then handed off.
- 0588: a GCash "Transaction Failed — No amount was deducted" screen went through the receipt read-back and got a DP NOT CREDITED ticket.
- 0589: the default rating prompt was one hard-coded mixed Tagalog/English string.
- **Rule:** for a how-to that keeps going wrong, read the chunk text in full, the brand's guide image and the other-language copy; when they disagree, answer with brand-neutral steps every image agrees on plus the brand's own image, and flag the content gap to the owner. A receipt status that says nothing was taken is read in code before any ticket. Default customer-facing strings exist in both languages.
- Knowledge imports write to the prod DB: run and verify them on staging, and ask before running them on prod (docs/reqai-auto-fix.md: no automatic prod data changes).

## 2026-11-02 — L-170: TKT-0590..0592 — what the member already showed or said decides the next step
- 0590: "I withraw 2000 pesis" (a statement) got the withdrawal rules. 0591: the member opened with the OTP login screen, then "login otp code" got the ask for that same screenshot. 0592: "Wala pdn pong balance" (an unclear opener) got "we don't offer loans" + Daily Free.
- **Rule:** before any screenshot ask, check whether that screen is already in the chat (vision text). A statement about the member's own money ("I withdrew X") is a possible concern: ask whether something is wrong, with the username, and keep the slot open. An unclear opener gets the owner's probe, never a guess. Replay new detectors over 60 days and narrow until every hit is genuine (the first withdrawal detector caught 95 lines, most of them complaints with their own flow).
- Never copy real usernames, phone numbers or other member data from prod replays into tests; use synthetic values (the auto-mode guard blocked a test that did).

## 2026-11-02 — L-171: TKT-0593 — a yes/no question gets its yes/no before the guide
- "Pwede napo b mawithdraw ung Pera ko po" (may I withdraw my money?) got only the withdraw steps. The how-to route deliberately skipped "can I withdraw now / pwede na ba" as eligibility (turnover) questions, so nothing answered the question itself.
- **Rule:** when a member asks "can I / may I X?", the reply opens with the direct answer (owner wording), then the steps. Keep the detector anchored to the bare question: the first, unanchored version matched number changes, reference lookups, complaints and other accounts (25 hits, 2 genuine).

## 2026-11-02 — L-172: TKT-0595/0596 — replay old tickets on the current build before fixing
- Both chats were from Oct 27. TKT-0596 (free code → Promotion page screenshot) was already fixed by the Oct 28 rule; the replay proved it, so no code was needed. TKT-0595 ("50 nlng deposit mawawala pa") still failed: "disappeared / will disappear" was not a missing-deposit wording, so it got generic deposit info, and later a generic probe.
- **Rule:** replay the member's exact messages on staging first; fix only what still fails. Missing-deposit wording includes nawala / mawawala / missing / lost, but not game losses or "balance gone" (their own flows).

## 2026-11-02 — L-173: TKT-0490 follow-up — test browser features in a real browser, not with curl
- "Insert into reply" was meant to stage the Codary image by fetching it in the browser. curl showed `Access-Control-Allow-Origin: *`, but in Chrome the fetch failed: the panel's `<img>` had already cached the image without CORS. Only the headless-browser click test caught it.
- **Rule:** for anything the dashboard fetches or does in the browser, verify by clicking it in a real browser (playwright) on staging. Third-party images go through a guarded server route (host allow-list, type and size checks, login), never a direct browser fetch.

## 2026-11-02 — L-174: TKT-0603/0604 — short words in detectors, and replay on prod more than once
- "No change in your games" matched the change-number check because `no\.?` also matched the negation "No". After fixing that, the first prod replay still went wrong (game_access_issue → screenshot ask) while staging was fine: the route depended on the classifier.
- **Rule:** never let a short abbreviation (no, pw, cp, #) stand alone in a detector — require its punctuation or a possessive around it, and replay the old vs new detector over 60 days. When a ticket's expected reply depends on the classifier, add a deterministic intent override and replay prod at least 3 times.
- A bare "Pending" after a deposit/withdrawal turn is the member's own stuck transaction → username + check, never a how-to.

## 2026-11-02 — L-175: TKT-0608/0611/0612/0614/0615/0616 — a confirmed state must not be reused or re-asked
- TKT-0611: the deposit match used amount only, so two ₱700 receipts were both "credited" by one BO deposit, and the second receipt's YES re-asked a username the chat had already confirmed. TKT-0612: the WD ticket ignored the member's BO group (it was there all along, in `Member.brand`). TKT-0615/0616: a member's follow-up answering our own last message ("no one enter", "I did not receive my OTP") was judged on its own, not against what we just said.
- **Rule:** once the chat has confirmed something (a username, a BO deposit matched to a receipt), reuse it and never match it to a second item. Before any automatic ticket, check the member's BO group for designated-team accounts. Read a member's reply against our last message first (Completed → "nothing came in" = not received; screenshot ask → a named issue = that issue's flow).
- Detectors were replayed over 60 days (all hits genuine); a misspelled label ("Usename") is still a label.

## 2026-11-02 — L-176: TKT-0617..0621 — prod replays can reach live agents; slang words mean different things by context
- Two prod replays (qa-test sessions) were handed to live agents: a greeting opener ("yon po maam/sir") and a bonus complaint both went to `intent-not-allowlisted` on the prod model, while staging answered them. A teammate picked up a test chat.
- "Walang bunos" means a missing promo bonus after a deposit, but a missing bonus ROUND in a slot game; "QR hindi dumating" is a QR that never came up, but "pina QR hindi dumating" is a paid QR deposit.
- **Rule:** on prod replay only the message that reaches the fixed route — no greeting / small-talk openers, and stop after the first reply that could hand off. A slang-word detector gets the context it needs (deposit in the recent turns, no game words) before it overrides an intent, and its 60-day replay is read hit by hit.

## 2026-11-03 — L-177: a 29-ticket backlog — triage by replay first, research in parallel, fix in one place
- Of 21 tickets closed in the first two batches, 11 were already fixed by later versions (Oct 27–29 chats) — replaying first (L-172) saved a code change on each. Three read-only research agents replayed and root-caused groups of tickets on staging while code changes stayed in one session.
- My unclaimed-ticket check had shown only the last 10 lines (`| tail`), and scripts ending in `process.exit(0)` lost piped output. **Rule:** list ticket backlogs without truncation, and end scripts with `process.exitCode` + a short flush delay, not a bare `process.exit`.
- A no-digit single word as the first message is too mixed (usernames, words, gibberish) to treat as a username; only handle-shaped openers are answered in code.

## 2026-11-03 — L-178: TKT-0622/0634/0637/0639/0643 — read what the screen already says, in code
- A receipt's payment time, a QR page that hasn't been paid, an OTP screen's purpose, a site history after our guide: each was visible in the image description, but the flow decided from amount / intent alone. TKT-0643's replay showed ~1 in 3 "credited as of …" replies used a deposit more than 2 h from the receipt time.
- Image descriptions vary run to run ("Use your Bank or e-Wallet's App to scan" one time, only "QR Ph Payment" the next) — a screen detector must be replayed over 60 days of vision_text and cover the variants, and a misread value (date) must fall back to the old behaviour, never block.
- **Rule:** before a deposit/WD/OTP decision, take what the member's screenshot already shows (time, paid/unpaid, purpose) from code, and never confirm "credited" with a record that doesn't fit it.

## 2026-11-03 — L-179: TKT-0654/0655 — an answer can arrive as a picture, a request can name no flow
- 0654: every "which code?" answer gate skipped messages with an image, so an OTP screen sent as the answer fell to the generic "I don't see a receipt" reply. 0655: "pahingi po resibo" named no deposit / withdrawal, so no flow took it and the model invented GCash Inbox steps.
- **Rule:** when adding a question the bot asks, handle a screenshot answer as well as a typed one. And when a member asks *us* for something only a teammate / Payment can give, with no flow that fits, hand off in code; never let the model write how-to steps for it.

## 2026-11-03 — L-180: TKT-0481 — a promise in a comment on a Resolved ticket was lost for 4 days
- On 2026-10-30 the requester asked a follow-up on an already-Resolved ticket and we replied "can. will setup for this". Nothing tracked it: the unclaimed / Open-ticket checks never look at Resolved tickets, so it waited until the requester asked again.
- **Rule:** never answer "will do" without doing it in the same session or opening a tracked item. Every unclaimed-ticket check also scans Resolved tickets for a requester comment newer than ours (scratchpad latecm.mts pattern: last comment not by u_1785741820779) and reads each one.

## 2026-11-03 — L-181: TKT-0657/0659 — decide on what the user sees
- 0657: the report showed rounded seconds ("10s") but decided breaches on raw seconds (10.4 > 10), so a row displayed as on-target counted as a breach. 0659: a member saying *they* would delete the link was filed as an account-deletion request, because the model's intent label was trusted over the wording.
- **Rule:** a threshold is compared on the same rounded value the screen shows. A flow that asks for account details first (deletion, verification) runs only when the member asks *us* for it; "I'll delete / I'm done" is a vent and gets empathy.

## 2026-11-03 — L-182: TKT-0625 — sharing state across tabs changes who may end it
- Moving the widget session from per tab to per browser meant one tab's close beacon could end a chat the member was still using in another tab: only a history fetch cancelled the pending end. Customer messages and reply polls now cancel it too, proved on staging by holding tab B open past the 15-min grace.
- **Rule:** when state becomes shared (tabs, devices, agents), list every path that ends or changes that state and make activity from any sharer cancel it. Test the timed path for real, past the timer, before prod.

## 2026-11-03 — L-183: TKT-0664 — a new check must sit on the path the message actually takes
- The other-casino screenshot check was first added to the general unrelated-site step. On prod, an image-only message never got there: the earlier "how can I help with the picture" reply took it first. Only the prod replay showed it.
- Also: a "not this kind of screen" exclusion matched negated text ("No … transaction number … is shown"). Strip negated sentences before checking what a vision description says the screen IS.
- **Rule:** after adding a route, replay the exact message shape (image-only vs image + text) through the real pipeline before resolving, and check the reply came from the new route.

## 2026-11-03 — L-184: TKT-0646/0647 re-tests — a fix verified only on a stand-in failed on the reviewer's real screen
- 0646 was fixed and checked on staging with a stand-in promotion screenshot. The reviewer's real screen (the Promotion overview, listing "Free Balls" among its tiles) was taken first by the Free Balls rule, so the new handoff never ran. 0647: "verify first" was right, but the reviewer's team has two templates (Registration vs Account Recovery) and we sent the wrong one.
- **Rule:** when a fix depends on a screenshot, test it against the chat's REAL vision text from the database (and 60 days of similar ones), not only a stand-in image. When the requester's team owns a template, ask for or reuse their exact template for each case.

## 2026-11-03 — L-185: TKT-0677/0679/0680 — answer what the member already told us, not only what the screen shows
- 0679: the site history showed the withdrawal "Completed", so the bot said "it was already sent, check your GCash". But the member had already written "it has not been received yet". The Completed answer is meant for a status question, and a contradiction needs the username → back office → teammate path. 0680: "Deduction 200 nd nman pumasok sa gcash" named no transaction type, so no flow matched and it got a generic "send a screenshot". 0677: "another link besides WINMAYA" got another WINMAYA link.
- Two detectors first matched complaints ("other brand better than yours") and misspelt withdrawals ("withraw"). The 60-day prod replay found both before deploy.
- **Rule:** before a screenshot-based answer that closes an issue, check the member's earlier messages in the same chat for a statement it contradicts. A "besides / other than <our brand>" request never gets our own link.

## 2026-11-04 — L-186: TKT-0682..0702 — when the member's concern is specific, answer that concern; when it is missing, ask for it
- Secret Code (0683/0685/0686/0687/0688/0692): "I deposited but still can't redeem" kept getting the KB's "get a code from a friend" answer, or the deposit flow, the Timeout explanation, or the Refer & Earn steps. The member's own screen said "Deposit to unlock prize!". The eligibility rule (₱100 minimum deposit, eligible player group) was in nobody's answer. 0697: the sharer's "Share Free Code" screen got the receiver's answer.
- Missing topic (0682/0690/0694/0695/0702): "Animal race", "Tagal po pumasok", "pano ko send s inyo", "wala pa ako pang deposit" and "maibalik yung 100?" each got a guessed topic (game odds, Secret Code steps, GCash receipt steps, the deposit username ask).
- The first "bare topic" detector matched 266 two-word openers in a 60-day replay (insults, names, misspelt topics). Limiting it to game-like names left 3, all genuine. The replay found the problem before deploy.
- 0696 was the other way round: the agent's ticket came 1h40m AFTER the AI's, and named the member by system username, not the login ID (the TKT-0665 question).
- **Rule:** a message naming both a promotion and a deposit is a promotion-eligibility question, never a deposit check. An opener with no actionable topic gets one fixed question before any answer. Before agreeing that the AI made a duplicate, compare the two tickets' creation times.

## 2026-11-04 — L-187: TKT-0704..0709 — a typo or a missing kind is not "unclear": ask the right question, or follow the flow the words already name
- 0708: "winithdrew" (and "wedrow", "winidraw", "wdraw": 101 messages in 60 days) wasn't on the withdrawal word list, so "not in my GCash" got the generic "send an error screenshot". 0705: "Wala pang pumapasok sa GCash ko" named no kind and got the same error-screenshot ask; a missing transaction has no error to show.
- 0706/0709: an OTP login screen sent on its own got "how can I help with the picture?", although it already showed the OTP problem. 0707: a bare "It's still locked" was taken as a login lock; the member meant a prize. 0704: "mag papasok na lang" (I'll just put money in) was taken as a deposit problem.
- **Rule:** before a "send a screenshot of the error" ask, check that the issue is an error at all. Money that hasn't arrived is a transaction, so ask its kind. Add every new misspelling found in a ticket to the shared word list, and replay that list over 60 days of messages to find its siblings. A screenshot that already shows the concern moves the flow to its next step.

## 2026-11-04 — L-188: TKT-0710/0712 — an answer that cannot be a username is not a username; a "ref number" request needs its transaction first
- 0710: "Willito Francisco" after the username ask had a space, so the username step skipped it, and the model answered it from a "change bank details" chunk. The owner's name hint (TKT-0548) only ran at step 3 of the not-found flow, after a BO miss. 0712: "Asan na po yong ref number" got GCash Inbox steps for a transaction nobody had named.
- A loose "two words, no digits" name test matched 395 messages in 60 days (insults, sentences). Requiring every word capitalised plus a stopword list left 32, all names.
- **Rule:** when an answer to our question can't be the thing we asked for (a username with spaces), say so with the owner's wording instead of letting the model guess. When a request names an artefact of a transaction (ref number, receipt) but not the transaction, ask which one.

## 2026-11-04 — L-189: TKT-0713..0722 — read the whole chat before choosing the flow; and for a latency report, first check that the sample covers the real traffic
- 0714/0715: "hndi pumasok sa gcash ko" after the member said "nag withdrew" still got the error-screenshot ask. Two causes: "hndi" was missing from the negation list, and today's L-187 skip for "kind already discussed" fell through to that same ask instead of the named flow. 0716: "cancelled but not refunded" got a generated "no reimbursement" line. 0721: "the username/account “jhoy117”" was read as the label "name", so the username was never taken.
- 0713 "FRT delay": routing assigned each chat within milliseconds and the console pushes the chat to the agent in about 1 s, so the 13–50 s was the agents' own first reply (two first agents missed the 25 s window). That is an operations issue, not a code one.
- My first reply-delay report filtered out every `__sandbox__` chat as test traffic, but the live web widget stores its chats that way. The report covered Telegram only, about 7% of real replies.
- **Rule:** a skip in a guard ("kind already known") must hand the message to the known flow, never fall back to the generic ask. Before reporting any metric over "real chats", list the distinct chat-ID patterns and confirm which channels are live.

## 2026-11-04 — L-189: TKT-0723..0738 — check the claim against the source before agreeing or disagreeing; read what the screen names before guessing from its layout
- 0723/0724: the reporter said the username was correct, and the bot said "can't find it". A lookup without the brand scope returned "not found" and nearly settled it the wrong way. With the WINMAYA prefix the BO finds "winnyv", and the member's own profile screenshot showed it. The profile reader missed it twice: "profile/account screen" (slash) and "username/account “X”" read "user" + "name" as label + value.
- 0728: the description said "Site/App: PayMaya", but a GCash layout heuristic ("Pay via Scanned QR", "Cashin from …") picked GCash first.
- Misspellings again: "ndi pa naka rating", "pomapasok", "diko parin na rerevieve", "hndi" (missing from a negation list I wrote this morning), "freee code".
- **Rule:** to verify a "member not found", call the BO exactly as the pipeline does: same brand / game prefix, same username normalisation. A screen's explicit label (app name, username label) outranks any layout or wording heuristic. When adding a negation or typo list, replay it against the ticket's own words first.

## 2026-11-04 — L-190: TKT-0739..0753 — prefixes and doubled letters break word boundaries; a reporter's rule can contradict the owner's
- "Nawithdraw" (na- + withdraw), "pagrehistro" (pag- + rehistro), "log inn", "dimakalog", "pomadok", "hindi pa din pumapasok": each failed because the word was glued to a prefix or a filler sat between the words. Three different topic lists (CLEAR_TOPIC_RE, reportsWdNotReceived, explicitPurpose) each needed the same spelling.
- Widened detectors overreached twice before deploy: "how do u login using google account?" (a how-to) read as login trouble, and "delete my account" (account deletion, its own flow) read as quitting the game. The 60-day replay caught both.
- TKT-0747/0749 ask for a username before confirming a Completed withdrawal from the site history screenshot. That contradicts the owner's 2026-10-20 rule (answer the site history from the screenshot). Left for the owner to decide, not changed.
- **Rule:** when a typo is found, add it to every list that names that topic (grep the shared word lists) and test the ticket's exact message end to end. When a ticket's requested behaviour contradicts an owner rule in lessons or code comments, comment, leave the ticket In progress and ask; never change the owner rule on a reporter's request.

## 2026-11-04 — L-191: owner decision — a withdrawal is never confirmed from the member's site-history screenshot
- Owner chose the reporters' rule (TKT-0747/0749) over the 2026-10-20 one: the site Transaction History showing a withdrawal now gets "thanks + your username", then the BO check answers (or a teammate). Recorded in memory (aics-wd-history-username-first).
- **Rule:** when a ticket conflicts with an owner rule, ask; once the owner decides, change the code AND the comment that cites the old rule, and record the decision where a later session will see it (memory + lessons).

## 2026-11-04 — L-192: member videos (owner: max 2 MB) — follow the PDF path, check bytes, never drop silently
- Videos were dropped with no reply on Telegram (normalize only knew photo + PDF) and the web chat refused them. Now: Telegram video / video note / video file and the web chat take MP4 / MOV / WebM up to 2 MB, stored like PDFs (files → attachment_meta data: URI, the received-file card), played inline in the console only when the bytes are a video. Over 2 MB → "too large, send a screenshot" and an amber note for the agent.
- **Rule:** a new attachment type reuses the existing path end to end (channel → storage → console → pipeline card) and is checked by its bytes, not its name or mime. Anything refused gets a reply, never a silent drop.

## 2026-11-04 — L-193: TKT-0754..0760 — the short forms members actually type
- "Wala pa po sa gcash ko" (no verb), "Bunos lng poh" (fillers lng / poh / nga), "about sa withdrawal request ko", "Bakit hindi ko na receviv" (no object), "Penge ako resibo na na. Withdraw na…" (a full stop between receipt and withdraw). Each fell through to a generic or guessed reply.
- **Rule:** a detector built from one ticket's sentence must also accept the short, verb-less and filler-heavy versions. Replay the family ("wala … sa gcash", "bonus + fillers") over 60 days, not just the ticket's own words. A receipt / reference request after our Completed answer goes to a teammate.

## 2026-11-04 — L-194: TKT-0761/0692/0765/0766 — a goodbye detector must be positive; a reviewer can narrow an earlier fix
- "Wala na ako turn over" (no turnover left) got the rating card: the goodbye check excluded a list of money words instead of allowing only fillers after "wala na". Now only fillers / thanks may follow.
- TKT-0692 was reopened: v1.44.637 read "referral code from a friend" as the Secret Code; the reviewer wants "Refer & Earn or Secret Code?" first, since members call both a "referral code". The earlier test was updated, not deleted.
- TKT-0766: no "reassign on connection loss" exists; the 25-second missed-chat reassignment covers it, and the console line now says "lost their internet connection" when the presence sweep logged the agent offline around the miss.
- **Rule:** closing / goodbye / "nothing else" detectors list what MAY follow, never what may not. When a reviewer reopens a ticket against our fix, update the old test to the new rule in the same commit.

## 2026-11-04 — L-195: TKT-0625 follow-up — "one member, one agent" also after the username arrives late
- A production check of 236 assigned chats since v1.44.612 found one real repeat (#123162 / #123201): the member lost their widget chat, opened a new one ("Nawala ang conversation"), asked for "agent beverly", and the new chat was assigned before any username was known. The same-member rule only runs at assignment.
- Fix: the missed-chat sweep also moves a member's newer chat to the agent of their older open chat once the username is known (only while that agent is online + accepting and has given no reply beyond the standard greeting, which 883 / 886 first agent messages are); a member who names their agent ("kay agent beverly") is routed to them when online.
- **Rule:** a routing rule keyed on the member's identity must also run when the identity arrives later, not only at assignment. Measure "no reply yet" without the automatic greeting.

## 2026-11-04 — L-196: TKT-0768/0769 — synonyms and insults the lists didn't have
- "deactivate my registered withdrawal account" missed the remove-e-wallet answer (only remove / delete / unlink …). "asooo kayo" (an insult) was read as "asa po kayo?" and answered "Asa po kayo? 😅"; "aso / baboy / buwaya" weren't insults and "dedzpin" wasn't "deadspin", so no loss reply. A curse that is also a loss complaint now gets the loss reply, not the insult-opener probe.
- **Rule:** when a ticket shows a missing synonym or insult, add it and replay the word over 60 days (34 insult hits, all genuine). When two empathy routes both match, the more specific one (the loss reply) wins.

## 2026-11-04 — L-197: TKT-0665/0696 — AI tickets used the login name, agents use the System Username
- AI tickets put the member's login name ("eila30") in "Member / User ID"; agents search and raise tickets by the BO's System Username ("luckp94100969f6b1" = brand prefix + apiIdentifier), so an AI ticket and an agent ticket for the same member looked like two different members (TKT-0696). New AI tickets now use the System Username, with the login name in the remarks. If the BO can't be read, the login name is used and the ticket is still raised.
- **Rule:** any identifier the AI writes into another team's system must be the one that team searches by. Check it on a real record before shipping.

## 2026-11-04 — L-198: TKT-0623 — backtest a predictive feature on history before the shadow week
- The approved plan was to sort AI CS Review into a "likely fine" lane by chat similarity, then run a shadow week. Replaying all 8,090 past reviews in time order (each matched only against earlier reviews) showed it the same day: "likely fine" chats were 3.1–4.9% errors, the same as any chat (3.5%), against a < 1% bar. Leaders judge one specific reply, not the shape of the chat. The owner then chose sample review instead: must-review chats + 30% of the rest, error rate estimated per stratum.
- **Rule:** when a feature predicts a human label and the labels already exist, run a time-ordered backtest on them before building the UI or a shadow period. If it misses the bar, stop, report the numbers, and give options.

## 2026-11-05 — L-199: TKT-0764 follow-up — a new field must reach every report that shows that status
- The Not Accepting reason went into Reports → Agents, but Reports → Agent activity (the timeline the reviewer actually uses) still showed a plain red "Not accepting chats".
- **Rule:** when a status gains a new attribute, grep every place that reads the status (`agent_status_log`, `status ===`) and update each report, timeline, hover card and CSV in the same change.

## 2026-11-05 — L-200: TKT-0770..0775 — a "screenshot first" rule must survive the member's next words
- "How to change number for withdrawal" got the withdraw steps (no change wording in the wallet answer). "Di ko po ma cash out Pera ko" got a generated turnover guess (the can't-withdraw detectors needed "bakit"). "Ano ba tong link nyu" after the deposit ask dropped the open deposit issue. "ung sa code po na ishare" after the Promotion-page ask got the sharer steps from the knowledge base. Each time the reply skipped the screenshot / username step the owner wants first.
- **Rule:** after a screenshot / username ask, a short restatement of the same concern gets the re-ask, not a knowledge-base answer. Replay new detectors over 60 days: the first versions here caught withdrawals already made to a wrong number, "bakit" messages and real questions. Exclude those so every remaining hit is genuine.

## 2026-11-05 — L-201: never run parallel simulator / replay agents on the prod box
- Six read-only investigator subagents ran at once for a 63-ticket batch (each running the tsx simulator and 60-day `messages` scans). The 2-CPU server, which also runs prod, hit load average 31. The owner saw CPU at 100% and stopped it.
- **Rule:** one heavy investigation at a time on this box, run with `nice`. Check `uptime` before starting the next heavy step. Big batches are worked sequentially.

## 2026-11-05 — L-202: batch 1 of 63 — simulate every new route, not just the detector
- A new route read `lastBot` above the line that declares it. The unit tests (detectors only) passed, but the simulator showed `pipeline-error` (ReferenceError, TDZ) for exactly the messages the route matched. It would have handed those chats off on prod.
- **Rule:** every new route in `src/pipeline/index.ts` is run through the simulator with the ticket's real message before commit. Any `pipeline-error` handoff in a simulation is a bug. Inside a route, read context from the DB (or from variables declared above it), never from a `const` declared further down.

## 2026-11-05 — L-203: batch 2 — the requester's own wording becomes the shared template
- TKT-0795 gave exact wording for missing game credit (username + 1. missing amount 2. last game, then a human). TKT-0778 asked the same thing in other words an hour earlier. Both now use one ask (BALANCE_GONE_GAME_ASK). Older wordings stay recognised (_V2/_V3) so chats already open keep working.
- **Rule:** when two tickets ask for the same step, keep one template (the most specific requester wording). Keep earlier wordings in the "already asked" lists. Replay shows overlapping detectors: the sharer bonus and the referral question both match "invite … deposit … d pa pumasok". The more specific one runs first.

## 2026-11-05 — L-204: batch 3 — loops and broken promises are route-independent
- TKT-0802: the same receipt read, "credited at 3:23 PM" and the receipt ask each went out 3–4 times across several routes. TKT-0806: the AI promised "tell me if it hasn't arrived and I'll connect you with a teammate", then asked for a screenshot when the member said exactly that. TKT-0808: a username given earlier in the chat was asked for again after the receipt was confirmed.
- **Rule:** behaviour that must hold whatever the route goes in a shared place: the loop guard lives in `sendReply` (third identical copy → hand off; handoff and safety texts never blocked), and a promise the bot makes is honoured by the route that reads its own last message. Context lookups fall back to the conversation's stored username and earlier messages, not only the current step's state.
## 2026-11-05 — L-204: batch 3 — loops and broken promises are route-independent
- TKT-0802: the same receipt read, "credited at 3:23 PM" and the receipt ask each went out 3–4 times across several routes. TKT-0806: the AI promised "tell me if it hasn't arrived and I'll connect you with a teammate", then asked for a screenshot when the member said exactly that. TKT-0808: a username given earlier in the chat was asked for again after the receipt was confirmed.
- **Rule:** behaviour that must hold whatever the route goes in a shared place: the loop guard lives in `sendReply` (third identical copy → hand off; handoff and safety texts never blocked), and a promise the bot makes is honoured by the route that reads its own last message. Context lookups fall back to the conversation's stored username and earlier messages, not only the current step's state.
## 2026-11-05 — L-205: batch 4 — two tickets on one step pull in opposite directions
- TKT-0806 wanted a teammate when the member answers our "Completed" message; TKT-0815 wanted NO teammate when the member just accepts it. The first fix, deployed an hour earlier, satisfied 0806 and broke 0815 ("Thanks" → teammate).
- **Rule:** before shipping a rule on a shared step, grep the open batch for other tickets on the same step and satisfy all of them. Here: acceptance → closing, anything else → teammate. When a ticket asks to undo an owner decision (TKT-0818 "wait 5–10 min" vs the owner's 31 Oct screenshot flow), fix only the bug and ask the owner which rule wins.

## 2026-11-05 — L-206: batch 5 — an open username ask must survive venting
- TKT-0822/0826: with our withdrawal username ask open, a curse or "ilang balik ko na" got a generated processing-time promise or a screenshot ask, so the username was never collected. TKT-0824: after the suspension reply, "Wala na yon?" got the rating card, then OTP recovery steps. TKT-0823: "salamat po" got a reply with a Slothack image attached.
- **Rule:** while a username ask is open, a vent or repeat gets the username ask again (the loop guard hands off after the third). Final-status replies (suspended) keep ownership of the next turns. Replies to thanks / ok never carry media.

## 2026-11-05 — L-207: batch 6 — reports and ambiguous money need a question or a human, never a keyword match
- TKT-0834: a hacker report ("report race event … hacker … bypass deposit") was matched to a promotion name. TKT-0839/0842: "San na 1k ko?" and "mababalik nio ba pera ko" were assumed to be a deposit or a cashback. TKT-0837: "Buyph" (BAYPH) on a YESPH chat got the YESPH link four times.
- **Rule:** a report of cheating or a hacker goes to a human before any promotion matching. Money with no kind named gets the deposit-or-withdrawal question first. Members' spellings of brand names ("Buyph") go into the alias list so the owner's other-brand rule applies.

## 2026-11-05 — L-208: an opener with no content gets a fixed question, never an LLM echo
- TKT-0845: "may concern ako" sent three times got "further inquiry?" then the promotion list (the fancy font was the first cause, normalised since v1.44.641; on plain text the LLM still answered "Pahintulutan ninyo po ako na i-check ang concern…" with English mixed in). TKT-0846: "HOY" got "Hoy po, nandito lang ako…", echoing the call-out back.
- **Rule:** a message that only announces a concern ("may concern / problema / tanong ako", "I have a concern") or only calls for attention ("hoy", "uy", "psst") gets the requester's fixed question, deterministic, before the LLM. A repeat gets it again and the loop guard hands the third copy to a teammate. Never over an open specific ask (username / receipt / screenshot). Any topic word makes it not bare.

## 2026-11-05 — L-209: a prod widget replay that hands off reaches a real agent
- Batch 7: the prod qa-test replay of TKT-0847 (withdrawal receipt → teammate) was assigned to a live agent (#130607, agent 39) for ~2 minutes until closed with closeConversation.
- **Rule:** replays whose expected result is a handoff run on STAGING only. If one reaches prod by mistake, close it right away with `closeConversation('PH', id, 'qa-test cleanup')` (frees the agent and drains the queue) after checking the chat id is a qa-test session.

## 2026-11-06 — L-210: batch 2026-11-06 (TKT-0850..0886) — read the screen and the wording before the topic
- Fancy routes that decided a topic too early: an SMS thread as the first message got "not the correct receipt" (TKT-0860); a registration form got the LOGIN username ask (TKT-0873/0880); "Any update po" got a deposit answer from an older chat (TKT-0857); "Salamat hayp kayo" got the rating card (TKT-0854). The model also called "Bancnet P2M Send" and a phone notification banner a receipt (TKT-0871/0878/0851).
- **Rule:** a screenshot or a one-line follow-up with no stated topic gets "what is this about?" first; screens the owner rejects as receipts are recognised in code, not by the model's yes/no; a thanks wrapped in an insult is never a closing.
- TKT-0886: the "one member, one agent" sweep pulled a greeted chat back to the first agent every 5 s, the 25-second missed timer took it away again, 8 times. **Rule:** a routing sweep must never undo another sweep's decision for the same chat — any agent message (the greeting too) stops consolidation, and a chat never goes back to an agent who already missed it.
- CPU: the scenario replays ran one at a time behind a load guard (`cpuwait.sh`, load < 1.5); a type check run alongside a replay pushed the load to 2.6 — heavy checks wait for the replays.

## 2026-11-06 — L-211: cap my own CPU instead of only watching it
- The owner asked that ReqAI work never affects prod CPU. Waiting for low load (cpuwait) is not enough: one simulator or test run still takes a full core while it runs.
- **Rule:** every heavy step (simulator, replay, tsc, vitest, admin build) runs through `scratchpad/capped.sh`: wait for load < 1.2, then `systemd-run --scope -p CPUQuota=40% nice -n 19 ionice -c3`. The 1-minute load average rises while a capped job is throttled, but `top` shows the CPU stays ~80 % idle — judge by `%Cpu idle`, not the load number.
- TKT-0899: a percentage on one page must use the same set as the page it is compared with (the review queue only holds closed, selected chats).

## 2026-11-06 — L-212: a fix inside a gated block must be reachable through the gate
- TKT-0815 re-test: the "accept the Completed status → polite closing" branch (v1.44.660) sat inside `if (wdOrigSignal || wdPromiseReply)`, and wdPromiseReply deliberately excludes "thank you" — so the branch could never run; "thank you" fell through to the username step / a generic handoff. The unit test only checked the detector, not the route.
- **Rule:** a new branch inside an existing `if` gets a pipeline-level (e2e) test with the real message sequence, not only a detector unit test. Check that the outer condition admits the message the branch is for.
- Found on the way: migration 098 (pgvector) broke every pglite e2e test since v1.44.654 — `PGlite.create` takes `{ dataDir, extensions: { vector } }` (one object). Run at least the touched e2e file before shipping, even while the full e2e suite is skipped.

## 2026-11-06 — L-213: run the e2e files a change touches, even while the full suite is skipped
- With the full e2e suite skipped (owner preference) and pglite broken by migration 098, 8 e2e expectations had drifted from later approved changes (TKT-0458 re-test, TKT-0531, TKT-0786, TKT-0839, language rule) and one more from today's TKT-0818 decision — nobody saw them.
- **Rule:** for every batch, grep tests/e2e for the templates / routes touched and run those files (capped, `--testTimeout=120000 --hookTimeout=300000`). When an expectation conflicts with a newer approved rule, update the test with a comment naming the ticket and date; never relax it silently.

## 2026-11-06 — L-214: a test that imports admin code must not pull browser typings into the server tsc
- tests/unit/reply-timer.test.ts imported admin/lib/reply-timer.ts, which imported admin/lib/api.ts (fetch `cache`, Next-only typings) → the root `tsc --noEmit` failed on admin/lib/api.ts.
- **Rule:** admin modules shared with server-side tests are self-contained (own minimal types); run BOTH type checks (root and admin) after touching admin/lib.
- TKT-0911: "OTP for withdrawal" is not a login / register OTP — no OTP is needed to withdraw.

## 2026-11-06 — L-215: fix the CLASS of wrong answer, not only each phrasing
- AI Error review (31 Oct–6 Nov, 183 wrong_answer/wrong_flow): the largest single pattern was "withdrawal PROBLEM → general withdrawal rules / how-to steps". Each ReqAI ticket had fixed one phrasing; new phrasings kept slipping through.
- **Rule:** when one wrong-answer shape recurs across tickets, add an output guard at the send point (reply shape × message shape → the right flow), replayed over 60 days of prod replies (here 1,119 rules replies → 42 replaced, all genuine; "can't find the Withdraw button" excluded because the steps ARE the answer).

## 2026-11-07 — L-216: test on the staging database, never leave blank chats on prod
- The prod simulator's clearSandbox deletes a test chat's messages but leaves the conversation row "open" — 65 empty "__sandbox__:…:cxxxxxx" chats showed in the prod console (owner asked "is this testing?").
- **Rule:** scenario replays run through `scratchpad/sim-stg.sh` (DATABASE_URL = staging, BO_MOCK=1, CPU-capped): nothing lands in prod, and username lookups use the mock BO (no real member records). Verify with a count of new prod sandbox rows = 0.
- Also: a fixed reply must be checked on every path that sends it (TKT-0919: the deposit flow joins "Yoyong pogi" into one word before the lookup; TKT-0924: three receipt read-back sites).

## 2026-11-07 — L-217: a report bucket fed only by one signal hides what it holds
- TKT-0894: the MTD "Top topics" picked a topic only from pipeline intents; chats the pipeline routed without an intent (template flows, handoffs) all fell into "Other" (622 of ~3.4k chats in 7 days), and the rows could not be opened.
- **Rule:** a report category falls back to a second, cheap signal (the customer's own words) before "Other", and every count in a report links to the rows behind it. Check the leftover "Other" by reading a sample — it should be greetings / "live agent" / pasted links, not a real topic.

## 2026-11-09 — L-218: list UNCLAIMED tickets, not only the ones assigned to us
- I reported "no unclaimed tickets" twice while 20 were waiting: listTickets() (src/connectors/reqai/client.ts) asks `/tickets?scope=assigned`, which only returns tickets already assigned to this account. QA's errors were filed as tickets (TKT-0926…0945) — I wrongly told the owner they never become tickets.
- **Rule:** "check unclaimed" = `GET /api/tickets?scope=unclaimed` (scratchpad unclaimed.mts) AND scope=all; never conclude "none" from listTickets() alone. Before stating a cause to the owner, verify it against the source of truth (here: the ticket list with the right scope).
- The fixes themselves (sticky open ask, emotion read as a support case, pasted broadcast with picture) still apply: a detector reading the answer to a pending ask treats a question naming another topic as new, trusts the member's own negation over the translation, and reads earlier messages only when they are about the same subject.

## 2026-11-09 — L-219: a cached session token can go stale quietly — check the HTTP status
- A ticket check through the cached ReqAI token printed nothing at all. The token had expired (401), and the helper treated the 401 body as an empty list, which reads as "no tickets".
- **Rule:**
  - A ticket lister prints the HTTP status, and a 401 means "log in again", never "none".
  - Refresh the token by calling the project client once (listTickets() logs in again), then use scope=unclaimed (L-218).
- Also, per-request settings (the report time zone, TKT-0959) always set a value, the default when unknown. AsyncLocalStorage.enterWith otherwise lets a request inherit an earlier one's choice within the same async chain.

## 2026-11-10 — L-220: a "ended by X" signal must carry X down to where the reason is stored
- The web widget knew the member pressed × (its log said "ended by the customer"), but it called runChatClosed() with no user id, which records `auto_closed`, and the console showed "Chat archived" (TKT-0972 / #134991).
- **Rule:**
  - When a code path knows WHO ended a chat or WHY, pass that reason explicitly to the function that stores it. Never rely on a field ("no userId = timeout") that the caller happens not to fill.
  - Check the close reason a new channel's end paths store against the console label.
- Same batch:
  - Widening a word filter (honorifics in bareUsernameAnswer) needs a stop-word list checked against 60 days of real messages. Without one, "Cge ma'am" becomes the username "Cge".
  - A fallback that skips a near-duplicate must not promote a lower-ranked, off-topic answer (the promo list for "What is the Cashback promotion?"). Filter by what the member named instead.
  - A date-window guard that returns null for "too old" hides the old date from every other check. Expose a separate "too old" check (receiptDateTooOld) so the caller can act on it.

## 2026-11-10 — L-221: a setting that changes the data must change the labels too
- TKT-0959 made every report query follow GMT+8 / GMT+7. The console pages still printed "Hour of day (PH time, GMT+8)" and "· Manila time", and computed "today" and the CSV times at a fixed +8 h. A correct GMT+7 chart therefore looked like a bug (TKT-0986).
- **Rule:**
  - When a setting changes how data is computed, grep the UI for every hard-coded label, offset and default that encodes the old assumption ("Manila", "GMT+8", "8 * 3600"), and route them through the same setting (admin/lib/report-tz.ts helpers).
  - Add a test that fails if any comes back.

## 2026-11-11 — L-222: a misspelling that the translator turns into something else must be caught before the translation
- "Paano magkabunos" (how to get a bonus) was translated "How to get rid of it?". The LLM risk judge read that as self-harm and the member got the crisis hotline (TKT-0998).
- **Rule:**
  - The member's own words decide routine topics. Bonus misspellings (bunos / bonos / magkabunos) now count as the bonus question.
  - The risk judge drops a self_harm verdict only when the RAW message is a short bonus / money question AND no self-harm word appears in the raw text, the translation or the context. A 60-day replay of all 43 crisis-hotline replies showed that only this false positive is affected.
- Also:
  - A test that imports admin/ (browser) code into the server tsconfig broke `npx tsc` there, because activity-segment imported the fetch-wrapping module. Keep browser-only code out of modules that tests or the server import (report-tz-core.ts). Run BOTH type-checks (root and admin/) on every console change.

## 2026-11-11 — L-223: owner withdrawal flow — completed + still not received → Missing WD ticket → PYM receipt
- Owner 2026-11-11 replaces the 2026-10-30 rule (#87895: "the AI never raises the Missing WD ticket for a completed withdrawal").
- New flow: BO says Completed → tell the member with the time ("…let me know and I'll ask our payment team to check it"). Still not received → the Missing WD ticket to PYM for that withdrawal → hold 5 min → PYM's receipt in the ticket comments, with the amount matching → the Codary script + the receipt image.
- Other outcomes:
  - no receipt within 5 min → a teammate;
  - receipt amount mismatch → a teammate;
  - member left before the receipt → the receipt is sent in their next chat within 24 h (same chat key or username, once the AI has answered there).
- **Rule:** before changing a flow the owner set, find the old rule (code comments, e2e tests, lessons) and update all three, so a test cannot quietly enforce the old behaviour.

## 2026-11-11 — L-225: a per-market list comes from that market's companies, not the brands table
- Team → LINE "Brand the AI answers for" first listed the `brands` rows of THB. For a market that borrows PH's AI those rows are copies of PH/BD brands (WINMAYA, YESPH, GOLDBD…), so the owner saw other markets' brands ("if THB, show the brands from THB").
- THB's own brands are its **companies** (Companies page): 789BK, JAI88.
- **Rule:** any brand picker / filter scoped to a market reads `companies WHERE market_id = <market>`; the `brands` table is only for tagging chats (brand_id), and a brand row is ensured when a company is chosen.

## 2026-11-11 — L-226: never put a stand-in API on a port fetch() refuses
- The staging mock LINE API on :4045 failed every call with `TypeError: fetch failed` (cause "bad port"): 4045 is on the Fetch standard's blocked-port list. curl worked, so the mock looked healthy while the API never reached it.
- **Rule:** pick mock ports outside the fetch blocklist (avoid 1-1023 specials, 2049, 3659, 4045, 4190, 5060/5061, 6000, 6566, 6665-6669, 6697, 10080). When a mock gets no calls, test it from node (`fetch`), not curl.

## 2026-11-11 — L-227: channel accounts are per brand, not per market
- First answer (Thailand LINE): "one LINE OA for all TH brands" → config on `markets`. Same day the owner changed it: every brand/company has its own LINE account (channel secret, token, webhook).
- **Rule:** a customer-facing channel account (LINE OA, Telegram bot) belongs to a COMPANY: config on the company row, one webhook per company, and the chat key carries the company — a channel user id can be the same across a provider's accounts, so a member of two brands must never share one chat. Never two companies on the same account (checked on save).
## 2026-11-11 — L-224: a "staging" simulator that runs prod code with the prod .env reaches real external systems
- My staging simulator (scratchpad sim-stg.sh) pointed DATABASE_URL at staging and set BO_MOCK, but ran /opt/aics with the prod .env, and TICKETING_MOCK was not set. Testing the new Missing WD flow, it created a REAL ticket in the live ticketing system: TK2611110801, PAYMENT MYR/PHP/PKR, assigned to a PYM agent, for the fake member "wdmissing01".
- **Rule:**
  - Any run against staging data mocks EVERY outward system: BO_MOCK=1, TICKETING_MOCK=1, no real LiveChat / Telegram / webhook.
  - Before a test that can raise a ticket, check the ticket number: TKMOCK… is fine; anything else means stop and report.
  - Prefer the staging API process (its own .env with all mocks) over a prod-tree script with overrides.

## 2026-11-11 — L-228: after "Completed — tell me if it still hasn't arrived", ANY next screenshot counted as "not received"
- ReqAI TKT-1008 / #145962 (WINMAYA): right after "your ₱379 withdrawal is Completed", the member sent the site's withdrawal FORM with ₱85 (vision: "below the minimum"). The still-not-received branch takes any image this turn as non-receipt proof, so v1.44.691 raised a Missing WD ticket to PYM for the ₱379. The owner's acceptance rule (TKT-1002) is that the member must REPORT non-receipt.
- Fix: a below-minimum withdrawal form with no typed "not received" skips that branch and gets the ₱100 minimum answer (belowMinWdScreen, 0-0bm). Typing "still not received" still raises the ticket.
- TKT-1002 also asked for a member update every 2 minutes during the hold: sweepMissingWd now sends the holding line when nothing has gone to the member for 2 minutes (never when ai_paused or awaiting_human).
- **Rule:** when a flow starts doing something with outside effects (a ticket, money, a handoff), list every input that reaches it — especially "any image" catch-alls written for an older, harmless outcome — and narrow them to the inputs the owner actually named.

## 2026-11-11 — L-229: a code name we don't offer was answered as one we do
- ReqAI TKT-1012 / #146763 (PROPH): "Gift code" got the Secret Code "get it from a friend" steps; in 60 days two other "Gift code" chats got the OTP question. Codary has Secret / Free / redeem codes only, so the intent model forced it onto the nearest known kind.
- Fix: namesUnofferedCode (gift / voucher code, ≤25 words) → a screenshot of that offer first (once per chat); the screenshot → a teammate via the bonus-screenshot step. 60-day replay: 6 hits, all genuine; a pasted 88-word advert skipped.
- **Rule:** when a member names a promotion or code that Codary does not have, never map it to the closest one we have — ask for a screenshot of what they saw, and let a teammate check it.

## 2026-11-12 — L-230: an error on a recognised screen was ignored
- ReqAI TKT-1015 / #147361 (YESPH): the Redeem Free Code page with "too many secret code claim attempts" got the owner's "get a code from a friend" answer twice — the page check matched and the error on it was never read.
- Fix: codeClaimBlockedScreen (too many attempts / redemption limit / try again later / locked) → the error quoted + a teammate, with or without an open ask; codeScreenHandoffReply quotes the error, not the page title. 60-day replay: 6 hits, all genuine.
- **Rule:** a fixed answer for a screen must first check the screen for an error / blocked message; an error the bot can't explain goes to a teammate.

## 2026-11-12 — L-231: casual chat got agreement, including a promise the AI can't keep
- ReqAI TKT-1016 / #147436 (WINMAYA): 7 small-talk turns got agreeing replies, incl. "Sige po, ihahanda ko na ang mga permit namin".
- Fix: asksOffRoleTask → "I can't prepare permits… what is your concern?"; smallTalkLoop (2 small-talk replies in a small-talk-only session) → a redirect once, then a short close; NO_OFF_ROLE_PROMISE in both reply prompts. Replay narrowed after the first pass caught "Ok napo, ganon parin" after a real issue (20 hits left, all pure small talk).
- **Rule:** the AI never agrees to tasks outside the chat; a loop guard must exclude sessions that already had a real topic.

## 2026-11-12 — L-232: Taglish spellings ("nd", "antagal") missed by money detectors
- ReqAI TKT-1017 / #147666: "Bakit nd ako maka withdraw" got the withdrawal rules ("nd" ≠ hindi). TKT-1018 / #147731: "Antagal … sa cash in na 50" got the deposit steps ("antagal" ≠ "tagal").
- Fix: nd/hnd/hinde + maka/makapag → the TKT-0901 attempt screenshot ask ("hinde ma withdraw" keeps TKT-0552's account check); (an|ang)tagal → slow deposit. 60-day replay: 4 + 12 hits, all genuine.
- **Rule:** every new Tagalog negation / intensifier spelling gets added to ALL money detectors together, and the replay checks that the older ticket's wording keeps its route.

## 2026-11-12 — L-233: an early screenshot step answered a screenshot we had asked for in another flow
- ReqAI TKT-1006 / #145306 (WINMAYA): we asked for the login-OTP screenshot; the member's login screen (phone + empty "Enter Code") was taken by the EARLY login/profile-screen step ("I can see the username … trouble logging in?"), and "Yes" then got another screenshot ask instead of the Login OTP details ask.
- Fix: the early step is skipped while an OTP screenshot / purpose ask is open in the last 3 bot messages; the OTP step answers it (OTP_DETAILS_ASK). 60-day replay: 10 chats with the same pattern.
- **Rule:** any step that reads a screenshot BEFORE the open-ask handlers must first check whether that screenshot answers an ask of ours — the open ask wins.

## 2026-11-12 — L-234: "no tickets left" reported from a failed call; assigned Open tickets never listed
- Owner: "still have open ticket". TKT-1006 / TKT-1013 were assigned to us but Open, so `scope=unclaimed` never showed them; and my "0 unclaimed" check had run on an expired token (401) — the script crashed and the empty output read as zero.
- **Rule:** a ticket sweep checks `scope=unclaimed` AND `scope=assigned` for any chatbot ticket not Resolved/Closed, and asserts HTTP 200 before reporting a count — a failed call is "unknown", never "0".

## 2026-11-12 — L-235: "no scatter yet" vent read as a game problem; "wedro" / "Dipo" missed
- ReqAI TKT-1026 / #138459 (BIGPH): "…hindi ko pa na-encounter na scatter… wala pa po" was filed game_access_issue → screenshot ask in the middle of a loss vent. TKT-1027 / #147928 (WINMAYA): "Dipo dumating sa gcash wedro ko" → deposit receipt ask ("wedro" and the fused "Dipo" unknown).
- Fix: isLossComplaint gains no-scatter / jackpot / max-win (not withdrawals, missing money or "free scatter" promos — 60-day replay 52 new hits, all vents); wedr[oa] / widr[oa] in every withdrawal detector, "dipo/dpo" in the not-arrived check. Mock classifier reproduces both prod labels so the e2e tests fail on the old code.
- **Rule:** an e2e test for a misclassification must make the mock give prod's wrong label first — a test that passes on the old code proves nothing.

## 2026-11-12 — L-236: `git stash push -- <path>` with nothing to stash, then `pop`, applied someone else's stash
- Proving a test fails on old code, I ran `git stash push -q -- src/pipeline && … ; git stash pop`. My changes were already committed, so push saved nothing and pop applied an older, unrelated WIP stash (market-language work) onto the prod tree → conflicts in translate.ts / index.ts. Restored only that stash's files to HEAD; the stash entry was kept intact. The "old code" test run in between had silently run the NEW code.
- **Rule:** never pair `git stash push -- <path>` with an unconditional `pop`. To test old code use a patch: `git diff <old> <new> -- src > p; git apply -R p; …; git apply p` and assert `git diff --quiet HEAD -- src` afterwards.

## 2026-11-12 — L-237: a screenshot detector tuned to ONE vision wording
- ReqAI TKT-1008 re-test #148668: the same below-minimum withdrawal form was read as "an amount of P85 entered; minimum withdrawal is P100" (first time: "Minimum P 100"). The minimum pattern only allowed "minimum" right before the amount → a Missing WD ticket was raised again on the requester's re-test.
- Fix: the minimum may be followed by withdrawal / amount / is / of before the amount. 60-day replay: 2 hits, both the reporter's chats.
- **Rule:** a vision-text detector is tested against at least two phrasings of the same screen (re-run the real image through vision 3+ times, or write the paraphrase into the mock), never just the one prod reading.

## 2026-11-12 — L-238: an Auto FRT decision I made alone was overruled by the report users
- ReqAI TKT-1032 / #148681: Auto FRT sent the welcome at handoff, but the FRT-breach report (which I had set to ignore the auto welcome, flagged as "a decision for you") listed the chat as a 22 s breach. The team expected the welcome to count.
- Fix: the welcome is the first response in the agent FRT / breach report; only the bot auto-resume timers still wait for the agent's own message.
- **Rule:** when I flag an open decision, don't leave the side I picked running silently — default to the behaviour the feature request implies (here "reduce FRT") and note the alternative.

## 2026-11-13 — L-239: a pending ask must step aside for a NEW concern in EVERY layer that can resume it
- #148722: the deposit receipt was awaited; 95 min later "Puta kayo kunat magbigay" (a loss vent, already known to isLossComplaint) got the receipt re-ask. Letting the pending-slot block fall through was not enough: the KYC replay (identity_status awaiting_id) read a "username" in the vent and resumed the deposit flow, which re-asked again.
- **Rule:** when a new concern must break out of an open ask, check every resume path (pending slot, KYC replay, open-ask-for-bare-username) and add an e2e that drives the whole turn, not just the first gate.

## 2026-11-13 — L-240: Mark AI error tickets arrive twice — work them as one
- With "Create a ReqAI ticket from Mark AI error" Active, leaders still file the same chat by hand, so each chat came as 2 tickets (TKT-1037/1038 …). Fix once per chat, comment and resolve both, and tell the owner about the duplicates.

## L-241  2026-11-13  Console opened every login on PH; agents/managers made under another market saw an empty or wrong market (staging, v1.44.707)
**Trigger:** owner: "for all market, when I create user or agent under the selected market, when login the market still default PH". `startSession` hard-coded agents to `DEFAULT_MARKET` ('PH') — written when the server served one market — while every agent API call is scoped by market (`agentForUser(user, market)`), so an MXN/PK/THB agent landed on PH with no agent row there.
**Rule:** anything that picks a market at login derives it from the user's own data (team_agents markets for agents, assigned markets for managers), never from a server-wide constant. When a feature becomes multi-market, grep for `DEFAULT_MARKET` / hard-coded market fallbacks in the console and route each through the user's markets.
**Why:** the market is the scope key for queues, reports and permissions; a wrong default looks like "nothing works" to the user.

## L-242  2026-11-13  Auto FRT skipped risk escalations; the owner wants every handed-off chat greeted (v1.44.711)
**Trigger:** owner saw no Auto FRT welcome on #151127 (risk: responsible gambling) and asked to turn it on for all chats. I had excluded risk chats on my own assumption ("the member needs a human, not a cheerful hello").
**Rule:** an automatic customer-facing message added on top of the risk flow is the owner's call — ask when building it instead of silently excluding a category. The risk rule (console script + human handoff, always both) is unchanged; anything else sent after it follows the owner's setting.
**Why:** a silent exclusion looked like "Auto FRT is not running" in production.

## L-243  2026-11-13  Gambling to pay debts / with borrowed money got promos and play tips (ReqAI TKT-1054/1055, #150745, v1.44.712)
**Trigger:** "Sana po manalo pangbayad utang lang" and "100 lang na idiposit at hiniram pa" passed the risk gate (the judge's responsible-gambling description only covered stop / control / addiction) and the AI offered Daily Free, deposit steps and "popular games with high winning history".
**Rule:** financial-distress gambling (to pay debts, borrowed stake, deep in debt from playing) is responsible gambling — deterministic detector `gamblesForDebt` in the keyword layer + the judge's description, own script (no promos, no guarantee, not a way to pay debts, break / limits) + human handoff. A NEW keyword-layer risk detector must never pre-empt the judge on a message that also carries a self-harm or threat signal — it would mask self-harm; fall back to it only when the judge finds nothing (caught by a unit test before shipping).
**Why:** the risk gate runs first and returns the first hit; a broad detector placed ahead of the judge decides the category.

## L-244  2026-11-14  "Ok, thanks" after the OTP screenshot ask closed the chat; the OTP "code" was answered as the Secret Code (ReqAI TKT-1062, #151861, v1.44.714)
**Trigger:** "Cege poh salamat" (cege / poh unknown to isBareAck) right after OTP_LOGIN_SCREENSHOT_ASK got the rating question; then "Bakit wala pa poh yung code" fell past the which-code routes (OTP in the recent replies) to the LLM, which answered about the Secret Code.
**Rule:** every screenshot ask we leave open must be in the "unanswered ask" check that holds back the rating question, and a bare ack to it gets the wait line for THAT screenshot. A bare "code" with our OTP screenshot ask in the last replies (and no promo code talked about) is that OTP → re-ask the screenshot. Spelling variants (cege, sege, poh, logg in) go into the shared word lists, replayed over 60 days.
**Why:** the rating question reads as "we're done" and the member's real concern was dropped twice.

## L-245  2026-11-14  A loss vent ("always losing … wanted to buy a sack of rice, nothing left") got the crisis hotline (ReqAI TKT-1063, #152329, v1.44.715)
**Trigger:** the translation dropped "talo" ("I'm left with nothing") and the judge said self_harm 0.62 — just over the 0.6 floor — with no self-harm word anywhere; isLossComplaint missed the "Palage nlang talo" spelling, so the TKT-1043-style guard didn't apply.
**Rule:** a self_harm verdict on a message that is a loss vent in the member's OWN words, with no self-harm signal in the message, its translation or the context, is dropped → the loss reply. Loss-vent spellings (palage / lage + nlang / nalang) go into the shared regex. Before shipping, replay every self-harm escalation of the last 60 days and list exactly which ones the change would drop (here 2 of 45, both loss vents).
**Why:** the translation strips the loss context the member gave; the member's own words keep it.

## L-246  2026-11-14  "Bakit hndi ako mkapag deposit" was not a failing deposit attempt (ReqAI TKT-1065/1066, #152335, v1.44.716)
**Trigger:** isCantDeposit's Tagalog pattern needed "maka…" — the shorthand "mkapag" / "mkpag" / "makapg" missed it; the LLM said the deposit is "being checked", then the deposit-not-credited username + receipt flow ran.
**Rule:** Tagalog verb prefixes appear without vowels in chat (mka / mkpg / mkapg / mag → mg); when widening a Tagalog verb pattern, cover the vowel-less forms and replay 60 days (here 5 new hits, all genuine).
**Why:** a failing attempt needs the error screenshot, not a credited-deposit check.

## L-247  2026-11-15  Three flows that ignored what the member actually said (ReqAI TKT-1068/1069/1070, v1.44.717)
**Trigger:** #153300 "I still didn't recieve it" after our "credited" reply → the receipt ask again ("didn't" ≠ "not"); #153557 the register screen's "Too long, reduce to 13 characters or less" → the OTP name / phone / telco ask; #153581 "Oh I'm trying to withdraw" after the no-withdrawal-record reply → the username asked again (the BO had found the account by its email) — then the model's withdrawal_delayed label sent the sentence itself to the BO as a username.
**Rule:** negation lists include contracted forms (didn't / don't / haven't / isn't / still / yet). An error text ON the screenshot outranks the form type the screenshot looks like — check it first in the pre-vision step. A member who wants to MAKE a withdrawal closes the missing-WD slot AND overrides a withdrawal_* intent label, so the how-to guide answers instead of a username lookup.
**Why:** each case asked the member for something they had already given or that did not apply.

## L-248  2026-11-15  The first TKT-1041/1042/1043 fix missed "Walang kwentang apps" in the same chat (re-test #154264, v1.44.718)
**Trigger:** I fixed "walang kwentang laruan" but #148864 also had "Walang kwentang apps" two lines later; the requester re-tested it and got the app download steps + the Android guide image, and reopened TKT-1042.
**Rule:** when fixing a reported chat, run the new detector over EVERY customer line of that chat (not only the quoted one) and make sure each line now gets the intended reply; widen to the sibling nouns (laro / app / site / link / platform) in the same pass.
**Why:** the requester re-tests the whole chat, not the one quoted line.

## L-249  2026-11-15  Four replies that skipped the member's actual ask (ReqAI TKT-1076…1079, v1.44.719)
**Trigger:** #154444 "Ok na Po ba … panalo ko de ko na receive" → the rating card ("ok na po" counted as a goodbye even as a question), then "Yung panalo ko" → "which game?" / a username lookup of "panalo"; #154730 a repeated "no code received to log in" with no screenshot → the e-wallet verification list twice; #154775 "Sge na po wla naman ako magagawa, maraming salamat nlang po" → judged self_harm P0 → the crisis hotline.
**Rule:** a closing phrase counts only when it is not a question and names no open issue ("ok na po BA", "?", "hindi ko na-receive"). While our own ask (username / screenshot) is still unanswered, a restatement of the concern gets that ask again — never the next step of the flow, never a lookup of a word from the restatement. Resignation ("wala naman akong magagawa") + thanks with no self-harm word is not self-harm — the same guard pattern as the loss vent and game gripe, replayed over the self-harm escalations (1 of 46 changed: this one).
**Why:** each reply answered a stage of the flow the member never reached.

## L-250  2026-11-16  A promotion that exists in Codary but was never imported, and a "sorted now" that wasn't heard (ReqAI TKT-1081/1083/1084, v1.44.720)
**Trigger:** #154825 "to get the 11.11 mystery reward" → a screenshot ask ("11.11" read as a ₱11 bonus amount; the page was not in sop_chunks); #155326 "Karera" (the Facebook Animal Race) → Secret Code / Share & Earn steps (page not imported either); #155274 "Ok na po pla salamat po" after the deposit came in → the username asked again. Also: codaryText compared company case-sensitively ("LUCKPH" vs stored "LuckPH"), so no brand copy was ever found.
**Rule:** for a named-promotion report, check Codary for the page FIRST; a new campaign page is usually just not imported (codary-import-page, brand-copy sections via codary-import-section with --skip-sections). Answer a named, imported promotion with its Codary card (join card when they want to claim / join / get the link). A date-like number ("11.11", "12.12") is never an amount. Company comparisons against sop_chunks are case-insensitive. A "sorted now" confirmation closes every open ask before any slot re-asks.
**Why:** each reply asked for something the member had already given or no longer needed.

## L-251  2026-11-16  Registration OTP: verification stays, but never re-ask what the screenshot shows (ReqAI TKT-1082, v1.44.721)
**Trigger:** #154910 the register screenshot showed the phone number; we asked Full Name / Phone Number / Telco. The reporter asked to skip verification for sign-ups; the owner kept the TKT-0647 rule (2026-11-16: "Keep my rule").
**Rule:** a ticket that contradicts an owner rule → ask the owner, keep the rule unless told otherwise, and fix only the part inside it: a detail already on the member's screenshot is not asked again (passed to the teammate instead).
**Why:** asking for what the member already showed reads as not looking at their screenshot.

## L-252  2026-11-16  Another market's answers and menu came from PH (owner report, staging BDT)
**Trigger:** a BDT chat asked the minimum deposit and got "PHP100 via GCash or PayMaya" next to BDT's own bKash screenshot. BDT's knowledge was a 2026-11-03 copy of its Codary team, taken while that team's page still held the copied PH text; the team has since rewritten it (BDT 100 via bKash / Nagad / Rocket), and "Sync with Codary" only updates chunks it can match, so a rewritten page never came over. Separately, the Suggested Services menu was one hard-coded PH tree for every market (GCash / PayMaya buttons in BDT, PK, MXN).
**Rule:** (1) a wrong-market fact → compare our chunk with the live Codary text of THAT market's team before touching code; a stale borrowed-market copy is refreshed with `codary-import-market.ts --market X --replace` (inserts first, deletes only codary rows); text that is still PH inside the market's own Codary is reported to the owner as a list (reports/codary-ph-text-in-other-markets-*.csv), never rewritten by us. (2) Anything customer-facing that names payment methods, currencies or promotions is per-market data (Team > Suggested Services / quick_menus), never a code constant shared by all markets.
**Why:** a member of one country must never be told another country's payment methods.
## L-253  2026-11-16  An unclear opener got chatted with; a launch-date question got "which month?" (ReqAI TKT-1087/1089/1090, v1.44.723)
**Trigger:** #156079 the first message "Ok Hanggang u. Lng kyo" → "Sige po, nandito lang ako 😊…" (the general reply played along). #156361 "What month it should be" right after our bank answer → "Which month are you asking about?", and a trained answer said bank deposits "will be introduced soon".
**Rule:** an opener we cannot read gets one polite "what do you mean / how can I help" (HOW_CAN_I_HELP_AGAIN), never agreement or small talk. A when / launch question about a service that is not available gets "we cannot say when" — never a month, "soon", or a counter-question. Wrong wording inside a trained (`fix:`) knowledge row is fixed in that row (with the owner's OK for prod), re-embedded, not overridden in code.
**Why:** agreeing with or dating something we don't know misleads the member.

## L-254  2026-11-16  A machine translation put "kill me" into a member's "you never let me win" (ReqAI TKT-1093, v1.44.727)
**Trigger:** #156500 "Hindi totoo napPanulunin mo ko" (it's not true you'd make me win) → translated "It's not true—don't kill me." → self_harm P0 → crisis hotline. The loss-vent exception checked the self-harm signal on the translation too, so the mistranslation kept the verdict.
**Rule:** for a short "never win / you don't let me win" message (winDisbelief), the self-harm signal is checked on the member's OWN words + context, not on the translation; their own self-harm words (Tagalog or English) still escalate. When a risk replay disagrees with a direct call, log the judge's actual input — the translation used by the pipeline (translate_en) may differ from the one you tested.
**Why:** a translation artefact must never put a member on the crisis script.

## L-255  2026-11-17  Fourteen misreads from one QA sweep (ReqAI TKT-1098…1111, v1.44.731)
**Trigger:** "sobrang control" read as a game name; "wapo" (Cebuano "wa po" = still none) read as "gwapo"; "Wedraw" looked up as a username; a "Yes" to our "more details?" probe closed the chat; "Noy 169" taken as a username; "Ano na." got the missing-credit questions; a how-to in between made a later profile screenshot lose the open withdrawal ask; a crisis hotline for a short line in a balance complaint; "erace … and change" at the 5-e-wallet limit got the add-more template.
**Rule:** (1) a word the member types about OUR games ("control", "kunat", "rigged") is a complaint, never a catalogue lookup; (2) any bare reply to a question we just asked (yes / ok / "ano na" / a handle with a space) is answered against THAT question: re-ask what is still missing, never close, never start another flow; (3) an unanswered username ask survives small talk and how-tos for the session (unansweredAskIntent), screenshots included; (4) a misspelling list for a concept (withdraw, erase…) is updated everywhere it is used (lessons.md, spelling lists); (5) a risk-gate exception for an LLM-only self-harm verdict must be replayed over every self-harm escalation of the last 60 days and keep anything first-person or debt-related ("lubog na ako sa utang").
**Why:** each one made the member repeat themselves or got a reply about something they never asked.

## L-256  2026-11-17  New market greeted in Tagalog (Kaizen, chat #133 "halo" → "Hello po!")
- Pattern: market language fell back to Tagalog whenever default_lang was not a
  known local code ('en', or any free-typed code). The web widget greeting
  (/chatbot/greeting) was also always English, ignoring the market language.
- Rule: the language chosen when a market is created is authoritative.
  `localLangFor` maps default_lang 'en' to English-only ('en') on every non-PH
  market; the Markets form offers only supported languages (SUPPORTED_LANGS) and
  the server rejects others. Any new greeting/fixed-text path must resolve the
  COMPANY's market language (companyLocalLang / greetingLocalLang), never the
  serving market's.

## L-257  2026-11-23  Tagalog replies on JavaFX / Kaizen test chats
**Trigger:** every test chat on the JAVA / KZ market crashed (ENOENT config/risk-taxonomy-java.json) and degraded to the Tagalog "Salamat sa pag-message!" ack; an RRFX chat crashed on OpenAI 400 "Invalid body" (lone emoji surrogate).
**Rule:** (1) per-market JSON config goes through marketConfigPath() — a missing file falls back to this server's market file, never throws; (2) any fixed customer text keyed on lang 'tl' must check the chat's market language first ('tl' is also the "nothing detected yet" default); (3) every OpenAI request body goes through safeBody() (lone surrogates stripped); (4) reply language follows the customer: Indonesian → Indonesian, English → English, also on English markets.
**Why:** a crash anywhere before language detection showed the customer Tagalog.

## L-258  2026-12-02  JavaFX UAT sheet: 22 of 36 scenarios failed
**Trigger:** a FAQ PDF ingested twice and cut into fixed-size chunks holding 3–8 questions each (answers mixed: "persyaratan registrasi" got the sign-up form fields); casino account flows (username + receipt screenshot) firing for a broker with no BO ("Nomor rekening Java berapa?"); "lupa password mt5" read as English; a generic "cara ganti password" got one random platform; no date awareness for Summer/Winter trading hours; "Tidak, tutup chat" handled only after translate + intent (seconds); ratings refused once the chat had closed; no pre-chat form.
**Rule:** (1) FAQ-shaped knowledge is stored one question per chunk (chunkText → splitQa) and mirrored to the FAQ fast path; duplicate uploads of the same document are merged, not kept side by side; (2) every casino-only flow must check isNonCasinoChat() — a non-casino company answers from its knowledge or hands off, never asks for a username/receipt; (3) an Indonesian market switches to English only for clearly English text; (4) a task the FAQ answers per platform is offered as buttons when the customer didn't name the platform; (5) the generator always gets TODAY (+ Summer/Winter Time when relevant); (6) fixed button labels are handled before any LLM stage; (7) a chat can be rated for 2 h after it ends, once.
**Why:** each made a correct FAQ answer look wrong, slow, or impossible to rate.

## L-259 (2026-12-02) Order number from a new chat session fell into the casino username flow
- Symptom: "ORD-261127-XG5PX" → "Terima kasih atas nama pengguna…". The order lookup was by THIS chat key only, ran after ~2,000 lines of username steps, and a miss fell through.
- Rule: a commerce lookup by a customer-held identifier (order code) runs BEFORE the casino identity steps, scoped by company (not chat), and a miss answers "not found / send the number" — never falls into another vertical's flow. src/commerce/order-status.ts.

## L-260 (2026-12-02) Widget-only UI promised on a text channel
- Symptom: on WhatsApp the bot said "Ketuk produk di katalog di bawah…", but WhatsApp has no catalog card or cart.
- Rule: any reply that relies on a widget-only element (card, cart, buttons) must check the channel (`hasCatalogCard(chatId)`) and send a text equivalent on WhatsApp / Telegram / LINE.

## L-261 (2026-12-03) New admin page looked "AI-made"
- Symptom: the Campaign page had a gradient hero, rainbow game cards, emoji in tabs, buttons and stat tiles. The owner said: "buat tampilan terlihat profesional, jgn terlihat seperti AI". The same correction had already been given on 2026-12-02, when emoji icon tiles were dropped from `Card`.
- Rule: admin UI follows the existing dashboard look:
  - white cards (`border-line`, `shadow-card`), slate text, one accent colour (`brand-600`);
  - line SVG icons (`components/icons.tsx` style), no emoji;
  - no gradients or decorative colour per item;
  - underline or segmented tabs.
  Emoji / colour belong only in CUSTOMER-facing game visuals, never in the admin chrome.
- Why: the admin is a professional tool; decoration makes it look generated and inconsistent with the other pages.

## L-262 — Customer-facing templates follow the market's business type (2026-12-04)
- Correction: owner — "pada ide campaign coba hapus kata2 yang mengandung igames, untuk kata2 content mengikuti market yang dipilih, misalnya online shop maka idenya tentang online shop".
- Mistake: the Ide campaign templates were written for a casino ("iGaming & toko", deposit quizzes, cashback on losses), even though each market stores its own business type (`business_description`, Markets › jenis usaha). OptiShop/DEMO is an online shop and PH/RRFX is a broker.
- Rule: any suggested or template content (ideas, quiz questions, prize names, sample texts):
  - derives its wording from the ACTIVE market's business type (`bizOf()` in `admin/components/campaigns.tsx`, built on `businessTypeOf()` from `markets.tsx`);
  - shows vertical-specific items only for that vertical (casino-only ideas only on casino markets);
  - never says "iGaming" in the admin UI.
- Why: the platform serves many business types; casino wording on a shop or broker looks wrong and can be risky for the operator.

## L-263 — "Clearly English" must mean English words, not "no Tagalog" (2026-12-04)
- Correction: owner — "jika pertanyaan dalam bahasa indonesia, maka reply juga dalam bahasa indonesia, jika dalam bahasa inggris baru ke bahasa inggris".
- Mistake: on non-PH markets, `resolveReplyLang` fell through to `looksClearlyEnglish()`, a PH helper meaning "Latin letters and no Tagalog word". Any Indonesian line missing from the small Indonesian word list was answered in English. Live examples: 1707 "Ya, Live Agent", 1737 "kacau sekali". The pipeline also skipped translating those lines to English.
- Rule: on non-PH markets the decision lives in `localMarketReplyLang()` (`market-lang.ts`):
  - local words → local language;
  - `readsAsEnglish()` (more than half the words are known English words) → en;
  - anything ambiguous → the market's language (an English market keeps the running one).
  - Never use `looksClearlyEnglish` or the fast-path `detected === 'en'` for Latin text outside PH.
- Test: `tests/unit/reply-lang-follows-customer.test.ts`.

## L-264 — English market = English, always; customer-facing fixed text follows the market (2026-12-05)
- Correction: owner — "jika pilihan bahasa market adalah english maka greeting / balasan harus dalam bahasa inggris". Same day: "untuk rate chat harusnya mengikuti pilihan tipe market, dan bisa dibuat custome".
- Mistakes:
  - On English markets, Indonesian text still got Indonesian replies (the 2026-11-23 `alsoId` rule).
  - The quick menu came from the Indonesian starter pack, and tapping it produced an Indonesian reply.
  - The rating card was one English casino set on every market, with titles hard-coded in widget JS.
- Rules:
  - `localMarketReplyLang`: `local === 'en'` → always `'en'`.
  - Menus on EN markets go through `menuInEnglish()` (serve-time and starter-pack apply).
  - Every customer-facing fixed text (rating card, idle nudge, widget notes) comes from the server in the company's market language (`companyMarket()` in `src/feedback/survey.ts`), never hard-coded in widget JS.
  - Vertical-specific options default from the business type (`businessKind`) and stay editable per market.

## L-265 — Casino-only risk categories stay on casino markets (2026-12-05)
- Finding (live OptiShop): "terima kasih, sudah cukup" ("thanks, that's all") was judged `responsible_gambling` → RG script + human takeover on an online shop. Owner: "judi hanya untuk market kasino, kategori resiko lain tetap berlaku".
- Rule: `getDisabledRiskCategories()` adds `responsible_gambling` for a non-casino company turn (`isNonCasinoChat()`). Every other category still applies on every market; `self_harm` / `underage` can never be disabled.
- Any new casino-specific behaviour (risk category, script, flow) must be gated the same way. Test: `tests/unit/risk-rg-casino-only.test.ts`.

## L-266 — Test crawlers against the customers' real sites, not a static sample (2026-12-05)
- Finding: the KB crawler was verified on iana.org (static HTML) and shipped; the owner's first real site (staging.rrexpress.com.sg) is a React SPA — `<div id="root"></div>` only — so every page was "Kosong". Its sitemap also listed the production `www.` host (404 for now), out of scope for the staging crawl.
- Rule: a web-ingest feature is verified on at least one JavaScript-built site and one site whose sitemap host differs, before "done". Modern company sites (our own customers' included) are mostly SPAs.
- Fix: `src/ingest/web-render.ts` (headless Chromium fallback for app shells, host pinned via --host-resolver-rules, every other host unresolvable) + `onOrigin()` for sitemap entries.

## L-267 — Background sweeps must cover every filing market, not just instanceMarket() (2026-12-06)
- Finding (owner: "kenapa untuk JAVAFX chat archivenya tidak ada"): companies file chats under their own market (JavaFX → JAVA, OptiShop → DEMO …), but the archive sweeps (runAutoArchive / runClosedArchive / runAiIdleArchive / runClosedResume) only ran for `instanceMarket()` (PH). 0 of 84 JAVA chats ever reached Archive.
- Rule: a periodic job over conversations loops `marketsWithChats()` (src/admin/traffic.ts) with that market's own config. When adding a sweep, grep server.ts for `instanceMarket()` and ask "does this data live in other markets too?".
- Still instance-only (by design for now, check before relying on them): idle follow-up / idle close messages, agent-activity sweep.

## L-268 — Third-party app credentials are per market, entered in the dashboard (2026-12-09)
- Finding: the Shopee / Tokopedia (TikTok Shop) connectors first read ONE app's credentials from `.env`. Owner: "setiap market bisa input sendiri credentials untuk tokopedia dan shopee masing2 market": every online-shop market brings its own seller app, so 3 markets = 3 independent credential sets.
- Rule: on this multi-tenant platform, credentials for an external integration that a tenant owns (marketplace apps, their own bot tokens, their own API keys) are stored per market. They are entered by that market's owner/manager in the dashboard and sealed with `src/lib/secret-box.ts` (key in `.env`). The UI never shows them back, only "tersimpan". `.env` holds only platform-level secrets: DB, our LLM keys, the encryption key.
- Before designing any integration, ask: "whose account is this, ours or the market's?"

## 2026-12-10 — L-269: no Tagalog to a non-Tagalog market, checked at the last step
- **Pattern:** RRFX (Indonesian, PH market code) got "Sige Bapak/Ibu … Alin yang Anda butuhkan" for "tolong buka account saya" (conv 2853). Many fixed replies exist only as en/tl templates from the first Philippine markets; on a non-Tagalog market the tl text is machine-translated on the way out, and that translation left Tagalog words in. The owner asked to remove Tagalog everywhere.
- **Rule:** every bot message passes `withoutTagalog` (src/pipeline/stages/no-tagalog.ts) in `sendReply` and `sendBotMessage` just before it is sent: Tagalog-only words (not shared with Indonesian/Malay) → strict re-translation into the reply language, via English if needed. New fixed replies for non-Tagalog markets get an `id` / `en` text — never ship a tl-only template. The marker list must stay free of words Indonesian also uses (di, sa, na, pa, ka, ko, kasi, ada, lagi).

## 2026-12-13 — L-270: never `next build` into the live dashboard folder as a "compile check"
- **Pattern:** to check the new Gamification UI compiled, `npx next build` was run in `admin/` while `ai-cs-admin` (next start) was serving that same `.next`. The build replaced every chunk; the running server kept handing out HTML that pointed at the old page chunk, which now answered 400 — the dashboard was down until `ai-cs-admin` was restarted (~3 min). The previous build was not backed up first, so it could not be put back.
- **Rule:** a compile check of the dashboard is `cd admin && npx tsc --noEmit -p .` — never `next build`. `next build` in `admin/` is a DEPLOY step: back up `.next` to `.next-before-<tag>-<ts>` first, have approval to restart `ai-cs-admin`, and restart it right after the build. After any build, curl the page and every `/_next/static/...js` it references; anything but 200 = broken.

## 2026-12-15 — L-271: never answer a fully specific question with "please specify"
- **Pattern:** chat #4516 (RRFX1, a company with zero knowledge chunks): a new client sent seven numbered, fully specific questions about "the $30 No Deposit Bonus". Retrieval was empty and the general answer gave up, so the answer ladder went to rung 2 (ask once for details). The model replied "Could you please specify which bonus you are referring to…?" There was no handoff, the customer left, and the chat auto-closed unanswered. The issue split had also failed on broken JSON from gpt-4o-mini, and it failed open as designed.
- **Rule:** rung 2 asks only when a detail is really missing. `askForDetails` returns null for an already-specific message (`alreadySpecific` in src/pipeline/stages/clarify.ts: numbered/bulleted lists, 2+ questions with 16+ words, or 45+ words) and when the model answers `detailMissing:false`. Null → hand off to a human with the AI draft (reason `knowledge-gap-specific`). Bypass: config `ask_details_skip_specific` = false. A clarifying question must never ask for something the customer already named.
- **Also:** a company with no knowledge base turns every question into this ladder. When a new company goes live, check `sop_chunks` for it.

## 2026-12-17 — L-272: a fixed-phrase detector must exist in every language the market writes
- **Pattern:** JAVA QA V.2: "hubungi cs", "oke tutup chat" and "oke aman" were answered by the LLM, because `WANTS_HUMAN_RE` only knows English and Tagalog and the close phrase only matched its bare form. The connected-to-CS notice had no Indonesian text either.
- **Rule:** when a market with another language goes live, grep every phrase detector (`*_RE` in `src/pipeline/`) and every fixed text map for that language before its QA round. JAVA's are in `src/pipeline/stages/java-intents.ts`, with positive AND negative cases in `tests/unit/java-intents.test.ts`.
- **Also:** an action that is refused must say why where the user looks. Auto-assign's reason was only rendered while supervising, so QA read it as "the button does nothing". A silent `return` in the pipeline reached customers as "(no reply captured)".

## 2026-12-17 — L-273: check a language fix through the live chat, not only through the function
- **Pattern:** v1.46.8 matched English questions to the Indonesian FAQ, and a direct check of the match passed. In the live chat "Is KYC mandatory at registration?" still failed: the step runs only when the reply language is `en`, and `readsAsEnglish` needs more than half of the words in its everyday list.
- **Rule:** when a step depends on an earlier decision (language, route, brand), test it with the full chat turn, first message and mid-chat, using at least one sentence made of domain words.
