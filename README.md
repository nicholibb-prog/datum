# Datum

A news desk that runs on your own computer. Datum reads 118 public news feeds, puts the
world news on a list and on a 3D globe, and marks the headlines that matter most as
**Must see**. It keeps the title, the link and the time, and always links to the source.

You do not need an account, a key or a model to use it. If you add a Claude key, Claude
also puts a small label on headlines, such as "Claude: Major".

- [Install on Windows](#install-on-windows)
- [Use it every day](#use-it-every-day)
- [Turn on Claude](#turn-on-claude-optional)
- [Settings](#settings)
- [When something goes wrong](#when-something-goes-wrong)
- [Datum and the Jev Command Center](#datum-and-the-jev-command-center)
- [Privacy](#privacy)
- [For developers](#for-developers)

## Install on Windows

You do this once. It takes about ten minutes, most of it waiting.

1. **Install Node.js.** Go to <https://nodejs.org>, download the **LTS** version, run it and
   keep pressing Next. Datum needs version 22.6 or newer.
2. **Get Datum.** On the GitHub page press the green **Code** button, then **Download ZIP**.
   Right-click the downloaded file, choose **Extract All**, and pick a place you will find
   again, such as Documents.
3. **Open a terminal in the folder.** Open the extracted folder until you see `package.json`.
   Right-click an empty spot and choose **Open in Terminal**.
4. **Type these two lines.** Press Enter after each and wait until it finishes.

   ```
   npm install
   npm run build
   ```

A few yellow lines with "warn" are normal. If you see red "error" lines, look at
[When something goes wrong](#when-something-goes-wrong).

## Use it every day

1. Open a terminal in the Datum folder, as in step 3 above, and type:

   ```
   npm start
   ```

2. Open <http://127.0.0.1:43123> in your browser. The first headlines arrive within about two
   minutes. That address works only on this computer.
3. To stop Datum, click the terminal and press **Ctrl+C**, or close its window.

What you see:

- **The list** holds up to 100 world news headlines from the last 24 hours. **Must see**
  headlines stay for 36 hours. They come first, and fixed rules pick them, never a model.
- **The globe** turns when you drag it. Click a country to see its headlines.
- **Click a headline** to open its page, with the source links and the reason it is there.
  **Escape** goes one step back.
- **The line at the top** says how old the news is, and says so in words when something is wrong.

Leave the terminal open while you use Datum. To update to a newer version, stop Datum,
download the ZIP again, copy your `.env.local` file into the new folder, and repeat step 4.

## Turn on Claude (optional)

Claude sorts headlines the fixed rules cannot place, and labels the ones you see: Major,
Important, Routine, Unclear, Repeat story or Not world news. A label never hides a headline
and never makes it Must see.

1. Make a key at <https://platform.claude.com> under **API keys**. This is billed separately
   from a Claude subscription, and needs a little credit under **Billing**.
2. In the terminal, in the Datum folder, type these two lines:

   ```
   copy .env.example .env.local
   notepad .env.local
   ```

3. In Notepad, find `ANTHROPIC_API_KEY=` and paste the key straight after the `=`. Save and
   close.
4. Stop Datum and start it again with `npm start`.

**Never put the key anywhere else.** `.env.local` stays on your computer and is never uploaded
to GitHub.

### What it costs

Datum uses Claude Haiku 5.5, which costs $0.10 per million tokens read and $0.50 per million
written. A call sorts 25 headlines for about a twentieth of a cent, so 1,000 headlines cost
about 2 cents.

There is a hard limit of **$0.10 a day**. Datum works out the most each call could cost before
making it, and makes no call that would go over. When the limit is reached, headlines keep
arriving with their rule labels, and sorting goes on the next day. When there is nothing new,
nothing is sent.

### Pause, resume, check

Open a second terminal in the Datum folder:

| Type this | What happens |
| --- | --- |
| `npm run triage -- status` | Says if sorting works, why not, and what today has cost |
| `npm run triage -- pause` | Stops all sorting by a model. Headlines still arrive |
| `npm run triage -- resume` | Starts it again |
| `npm run triage -- local` | Lets the free local model do the work instead of Claude |
| `npm run triage -- cloud` | Gives the work back to Claude |
| `npm run watch` | Checks every minute and prints a line when something breaks or recovers |

### The free local model (also optional)

If you install [Ollama](https://ollama.com) and download a small model (for example
`ollama pull qwen3:4b`), Datum uses it when Claude is off, out of credit or over the daily
limit. It runs on your own graphics card and rests between rounds. The **Summarize on this
machine** button on a headline's page always uses Ollama. For that button, put the name of your
model after `OLLAMA_MODEL=` in `.env.local`.

## Settings

All settings are optional. They go in the file `.env.local` in the Datum folder, one per line,
like `PORT=43200`. Restart Datum after a change.

| Setting | Default | What it does |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | none | Your Claude key. Without one Claude is off |
| `CLAUDE_DAILY_BUDGET_USD` | `0.10` | The most Claude may cost per day, 0 to 5. A day starts at midnight US Mountain Time |
| `TRIAGE_CLOUD_LANE` | `on` | `off` turns Claude off without removing the key |
| `TRIAGE_PRIMARY_LANE` | `claude` | `okkin` gives the sorting to the local model |
| `TRIAGE_OKKIN_FALLBACK` | `on` | `off` stops the local model from stepping in for Claude |
| `DATUM_TRIAGE_INTERVAL_MS` | `7200000` | The longest a headline waits to be sorted, in milliseconds (2 hours, at most 3). A full batch goes sooner, at most every 5 minutes |
| `OLLAMA_MODEL` | `okkin-gpu:latest` | The local model for the Summarize button |
| `OLLAMA_HOST` | `127.0.0.1:11434` | Where Ollama runs. Only this computer is accepted |
| `PORT` | `43123` | The number in Datum's address |
| `DASH_TOKEN` | none | A password for the page. Set it if other people use this computer. Without it, anyone on this computer can open Datum |
| `BIND_HOST` | `127.0.0.1` | Leave this alone. Another address is accepted only with `DASH_TOKEN`, and the unlock page works only on this computer |

<details>
<summary>Fine tuning and test settings (you will not need these)</summary>

| Setting | Default | What it does |
| --- | --- | --- |
| `CLAUDE_TRIAGE_MODEL` | `claude-haiku-5-5` | The Claude model. Change both prices with it |
| `CLAUDE_INPUT_USD_PER_M` | `0.10` | Price per million tokens read, for the daily limit |
| `CLAUDE_OUTPUT_USD_PER_M` | `0.50` | Price per million tokens written |
| `CLAUDE_BATCH_SIZE` | `25` | Headlines per call, 1 to 50 |
| `DATUM_TRIAGE_MAX_ROWS` | `300` | Most headlines one round offers a model |
| `DATUM_TRIAGE_PASS_BUDGET_MS` | `90000` | No new Claude call starts this long into a round |
| `DATUM_TRIAGE_OKKIN_BUDGET_MS` | `60000` | Longest burst on the graphics card per round |
| `TRIAGE_PASS_INTERVAL_MS` | none | Older name of `DATUM_TRIAGE_INTERVAL_MS` |
| `TRIAGE_RETRY_MAX` | `3` | Tries for a headline whose own answer was unusable |
| `TRIAGE_LEDGER_MAX_DAYS` | `30` | How long Datum remembers what was sorted |
| `TRIAGE_LEDGER_MAX_ENTRIES` | `20000` | The most sorted headlines it remembers |
| `TRIAGE_LEDGER_FILE` | `data/triage-ledger.jsonl` | Where it remembers them |
| `TRIAGE_BUDGET_FILE` | `data/triage-budget.jsonl` | Where today's cost is kept |
| `OKKIN_LANE_MODEL` | smallest installed | The local model for sorting |
| `OKKIN_BATCH_SIZE` | `24` | Headlines per local call |
| `OKKIN_COOLDOWN_MS` | `2000` | Rest between local calls |
| `OKKIN_RAM_LIMIT_PCT` | `70` | The local model waits while more memory than this is in use |
| `OKKIN_KEEP_ALIVE` | `20s` | How long Ollama keeps the model loaded |
| `OKKIN_NUM_CTX` | `2048` | Context size of the local model |
| `OKKIN_NUM_PREDICT` | `512` | Longest local answer |
| `OKKIN_TIMEOUT_BASE_MS` | `30000` | Time a local call always gets |
| `OKKIN_TIMEOUT_PER_ROW_MS` | `4000` | Extra time per headline |
| `DATUM_DIR` | the Datum folder | Where the `data` folder lives |
| `SESSION_SECRET` | made for you | Signs the unlock cookie |
| `XDG_STATE_HOME` | your home folder | Where that signing key is kept |
| `DATUM_JOURNAL_FILE` | `data/datum-journal.jsonl` | One line per sorting round |
| `DATUM_SEED` | none | `1` shows made-up headlines and reads no feed |
| `DATUM_DIST_DIR` | `.next` | Where the build goes |
| `DATUM_METRICS`, `DATUM_TIMING`, `DATUM_TRACE` | none | `1` prints extra lines for finding slow spots |
| `DATUM_BASE`, `DATUM_CHROMIUM`, `DATUM_E2E_ARTIFACTS`, `DATUM_E2E_PORT`, `SR_FLOW` | none | Used by the browser checks, see [docs/E2E.md](docs/E2E.md) |
| `DEEPSEEK_DAILY_BUDGET_USD`, `DEEPSEEK_BATCH_SIZE`, `CREW_MODEL`, `ENSEMBLE_TRIAGE` | none | Old names. They still count in this version and go away in the next |

</details>

## When something goes wrong

| You see | Do this |
| --- | --- |
| `npm` is not recognized | Node.js is missing, or the terminal was open while you installed it. Close the terminal and open a new one |
| `npm.ps1 cannot be loaded because running scripts is disabled` | Type `npm.cmd` instead of `npm`, for example `npm.cmd start` |
| `Node 22.6.0+ required` | Install the LTS version from <https://nodejs.org>, then open a new terminal |
| `Could not read package.json` | The terminal is in the wrong folder. Open it in the folder that holds `package.json` |
| `Could not find a production build` | Type `npm run build`, then `npm start` |
| `EADDRINUSE` or "address already in use" | Datum is already running in another window. Close that one, or set another `PORT` |
| The browser says it can't connect | Datum is not running. Type `npm start` and leave the terminal open |
| "No API key is set" | That is fine. Claude is off until you add a key |
| "Claude is out of credit" | Add credit at <https://platform.claude.com> under Billing. Headlines keep arriving, and sorting starts again by itself within half an hour |
| "Claude refused the API key" | The key is wrong or was deleted. Make a new one and put it in `.env.local` |
| No globe, only a list of countries | The browser cannot draw 3D here. Turn on "graphics acceleration" in its settings, or use the list |
| A few sources are named as failing | Normal. Some sites are down every day. Their last headlines stay |

For one plain answer, open <http://127.0.0.1:43123/api/status>. It says green, amber or red, and why.

## Datum and the Jev Command Center

They are two separate programs. Datum reads the news. The Jev Command Center shows many things,
and one of them is Datum. Datum works without it.

- Start both. The Command Center looks for Datum at `http://127.0.0.1:43123`, so there is
  nothing to set. If you change `PORT` here, change the Datum link there too.
- It only reads: the headlines, how fresh they are, which sources fail and whether sorting works.
  When you press Summarize there, Datum asks your local Ollama.
- Datum opens in its own tab. It does not allow itself to be shown inside another page.
- If the Command Center says **Datum is locked**, you have set `DASH_TOKEN`. The Command Center
  does not know that password, so leave `DASH_TOKEN` empty to use the two together.
- `/api/status` gives one light and one sentence. Green: working. Amber: something is missing,
  such as many sources or the model. Red: the headlines on the page are not current.

## Privacy

- Datum answers only on your own computer unless you change `BIND_HOST` and set `DASH_TOKEN`.
- Without a Claude key, nothing leaves your computer except the requests for the news feeds.
- With a key, headline titles and the names of their outlets go to Anthropic. Headlines that hold
  a phone number, an e-mail address, a home address or a private person's details are held back.
  Your key, your clicks and your searches are never sent.
- There is no tracking, and the usage reports of Next.js are switched off.

## For developers

Next.js 16, React 19, TypeScript, `react-globe.gl`. State lives in memory, plus small files in `data/`.

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs with live reload |
| `npm run typecheck`, `npm run lint` | Checks types and style |
| `npm test`, `npm run coverage` | Unit tests. Coverage fails below the floors in `vitest.config.mts` |
| `npm run build`, then `npm run test:e2e:all` | Browser, keyboard, screen reader and accessibility checks on sample headlines |
| `npm run test:e2e` | The main browser check against a desk that is already running |
| `npm run test:budget` | Speed and download size |
| `npm run scan:bundle` | Fails if a key ended up in the built files |
| `npm run okkin -- health` | Says if Ollama is running. Also `start`, `stop` and `summarize "headline"` |

CI runs all of these on every push, and installs and builds on Windows.

- [SPEC.md](SPEC.md): what Datum promises
- [docs/MODULES.md](docs/MODULES.md): which file owns what
- [docs/HEALTH.md](docs/HEALTH.md): the health route
- [docs/SECURITY.md](docs/SECURITY.md): the lock, the headers and their tests
- [docs/E2E.md](docs/E2E.md): the browser checks
