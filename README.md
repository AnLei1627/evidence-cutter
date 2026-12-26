# Evidence cutter

A single-page tool for cutting debate evidence cards (policy, LD, PF). Everything is in `index.html`; there is no build step.

- **Live page:** https://anlei1627.github.io/evidence-cutter/
- **Claude version, with AI cutting:** https://claude.ai/artifact/PZq4sdCt3AQ5WAPBH2DcfQ

## Parts

- `index.html`: the whole page. The same file runs on GitHub Pages and as a Claude artifact.
- `worker/`: a Cloudflare Worker for the GitHub Pages version. It checks Google sign-in against an allowlist, calls Claude with a key that never reaches the browser, limits daily use, and stores feedback. Test it with `cd worker && npm install && npm test`.
- `docs/setup.md`: how to turn sign-in and AI on.
- `scripts/feedback`: pulls open feedback for the next round of changes.

Marking by hand, Extract, copying and .docx download work without signing in. Cutting cards, Improve, Find citation and Article finder need an approved Google account, or the Claude version.

## Notes

- Claude returns only marks. The page matches each one against the pasted article word for word, so a card's text is never rewritten.
- Cards, drafts and settings are stored in the browser's `localStorage`. On the GitHub Pages version, article text is sent to the Worker and to Claude only when a signed-in person uses an AI feature. Feedback, with its optional screenshot, is stored in the Worker.
- Never commit keys or anyone's email. This repo is public.
- The Batch, Recut and Library sections are switched off. HTML comments in `index.html` say how to turn each one back on.
- Check every card against its source, and check author qualifications, before reading it in a round.
