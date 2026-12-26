# Evidence cutter

A single-page tool for cutting debate evidence cards (policy, LD, PF). Everything is in `index.html`; there is no build step.

- **Live page:** https://anlei1627.github.io/evidence-cutter/
- **Claude version, with AI cutting:** https://claude.ai/artifact/PZq4sdCt3AQ5WAPBH2DcfQ

## What works where

| Feature | GitHub Pages | Claude artifact |
|---|---|---|
| Mark cards by hand (highlight, underline, emphasis) | Yes | Yes |
| Extract tags and highlighted text | Yes | Yes |
| Copy to Word, Your case, pins, settings | Yes | Yes |
| Generate card, Improve, Find citation, Article finder | No | Yes |
| Download .docx | No | Yes |

The AI features call Claude through `window.claude`, which only exists when the page runs as a Claude artifact.

## Notes

- Claude returns only marks. The page matches each one against the pasted article word for word, so a card's text is never rewritten.
- Cards, drafts and settings are stored in the browser's `localStorage`. Nothing is sent to a server from the GitHub Pages version.
- The Batch, Recut and Library sections are switched off. HTML comments in `index.html` say how to turn each one back on.
- Check every card against its source, and check author qualifications, before reading it in a round.
