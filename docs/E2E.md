# Browser checks

One command starts a seeded desk (made-up headlines, no feeds, no model), drives a
real browser through it, and fails if anything is wrong. CI runs the same command.

```bash
npm run build
npm run test:e2e:all              # everything
node e2e/run-all.mjs axe keyboard # only the named checks
npm run test:budget               # speed and download size, on its own server
```

The browser is Playwright's Chromium: `npx playwright install --with-deps chromium`
installs it once. To use another Chrome or Chromium, set `DATUM_CHROMIUM` to its path.

| Check | What it proves |
| --- | --- |
| `nest` | open a row, reload, Back, shared links, filters, the desk without WebGL |
| `keyboard` | every step works from the keyboard, focus is visible and never lost |
| `webgl` | the globe draws, survives losing the graphics context, and keeps the view |
| `visual` | nothing overflows sideways at 360, 375, 768 and 1440 px |
| `contrast` | text and focus rings measured on real pixels, 4.5:1 and 3:1 |
| `sr-order` | what a screen reader is told, once and in order |
| `axe` | WCAG 2.2 AA rules over 9 states at 3 widths, 0 serious issues |
| `budget` | cold `/api/events`, a 100-row rail, first-load JavaScript, phone LCP |

Logs and screenshots land in `e2e/artifacts/` (not committed).

## The one check a machine cannot do

A real screen reader (Narrator or NVDA on Windows), ten minutes:

1. Tab from the top: skip link, masthead, filter box, desks, then the rail rows.
2. Open a row with Enter, close it with Escape. Focus returns to that row.
3. Type a filter that matches nothing. The empty message is read once.
4. Type a wrong unlock token once. The named error is read.
