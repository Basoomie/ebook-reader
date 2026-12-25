---
paths:
  - 'apps/storage-server/src/cards/**'
  - 'apps/storage-server/tests/cards-*'
---

# Anki cards from a book (test-only so far)

- **Read `docs/design/anki-cards-user-words.md` in full first** (git-ignored; the main checkout's copy is at `C:\Data\Projects\local-ttsu\ebook-reader\docs\design\`). It holds the user's own words, decisions and every card mark. Never work from a summary or a memory of it. This repository is public: never put the user's words, marks or notes in it.
- A new message or card mark about the cards goes into that file in the same turn, word for word: `.tmp-e2e/ankicards/words/` (`top.md` = the rules and decisions, `marks-*.json` = the page's marks, `said-in-chat.json` = card notes written in the chat), then `node build.cjs` there, which writes both copies and checks every quote against its source.
- Every run gets all marks of all sets (`--remarks`). A card the user kept is never rewritten, merged or dropped; only the user's own note changes it.
- Before the user sees a set: each card is read against sections 1 and 2 of that file, each earlier note is done or listed as not possible, and the report says first what is missing.
- The instructions in `specs.ts` never name content of a test book (its words, people or findings): examples come from other subjects, the reader's taste from `--remarks`.
- Order after the ideas (`engine.ts`): worth check with mending (`worth.ts`: a fault that can be mended is written again, checked against the book and judged again; a card worth keeping stays when mending fails), then the follow-ups (`follow-up.ts`: central facts no card rests on; the questions the cards raise, looked for in the whole book; actions last, checked on their own), which only add and never change a finished card, then terms (`terms.ts`: explained when fewer than `explainBelow` of 100 readers would know them or the reader asked, only on cards that use the word; dictionary first, then Wikipedia, then the book), then evidence lines.
- A rehearsal without a paid model: `cards test-run --by-hand <folder>` (`by-hand.ts`) writes each question to a file and waits for its answer in a file, on a `DB_DIR` of its own. It is no measurement of the app's models.
- Before calling a chapter "unseen", look up its earlier runs (`--chapters` in the design file and the run folders): every content chapter of Breath has been used.
- Design, measurements and results: `docs/design/anki-cards.md`; the plan: `docs/design/anki-cards-plan.md`.
