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
- Design, measurements and results: `docs/design/anki-cards.md`; the plan: `docs/design/anki-cards-plan.md`.
