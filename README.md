# Datum

A news desk that runs on your own computer. Datum reads 118 public news feeds, puts the
world news on a list and on a 3D globe, and marks the headlines that matter most as
**Must see**. It keeps the title, the link and the time, and always links to the source.

You do not need an account, a key or a model to use it. If the Jev Command Center is running,
DeepSeek also puts a small label on headlines, such as "DeepSeek: Major".

- [Install on Windows](#install-on-windows)
- [Use it every day](#use-it-every-day)
- [Labels by DeepSeek](#labels-by-deepseek)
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
  **Wires side by side** there shows which of nine big news agencies and broadcasters carry the
  story, each in its own words, and says **Disputed** when one of them carries a denial.
  **Escape** goes one step back.
- **The line at the top** says how old the news is, and says so in words when something is wrong.

Leave the terminal open while you use Datum. To update to a newer version, stop Datum,
download the ZIP again, copy your `.env.local` file into the new folder, and repeat step 4.

## Labels by DeepSeek

DeepSeek sorts headlines the fixed rules cannot place, and labels the ones you see: Major,
Important, Routine, Unclear, Repeat story or Not world news. A label never hides a headline
and never makes it Must see.

Datum asks DeepSeek through the **Jev Command Center**, on this computer. You need two things:

1. The Command Center holds a DeepInfra key with credit. The key stays there; Datum never sees it.
2. The Command Center is running, started with its own `scripts\start.ps1`. That script makes the
   access token Datum uses to talk to it, and Datum finds the token by itself.

There is nothing to set in Datum. When something is missing, the page says what, and
headlines keep arriving with their rule labels. Sorting starts again by itself.

### What it costs

DeepSeek V4.1 Flash costs $0.098 per million tokens read and $0.294 per million written, so
1,000 headlines cost 1 to 2 cents, from the credit on your DeepInfra account.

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
| `npm run triage -- local` | Lets the free local model do the work instead of DeepSeek |
| `npm run triage -- cloud` | Gives the work back to DeepSeek |

### The free local model (also optional)

If you install [Ollama](https://ollama.com) and download a small model (for example
`ollama pull qwen3:4b`), Datum uses it when DeepSeek is out of credit, out of reach or over the
daily limit. It runs on your own graphics card and rests between rounds. The **Summarize on this
machine** button on a headline's page always uses Ollama. For that button, put the name of your
model after `OLLAMA_MODEL=` in `.env.local`.

## Settings

All settings are optional. They go in the file `.env.local` in the Datum folder, one per line,
like `PORT=43200`. Restart Datum after a change.

| Setting | Default | What it does |
| --- | --- | --- |
| `DEEPSEEK_DAILY_BUDGET_USD` | `0.10` | The most DeepSeek may cost per day, 0 to 5. A day starts at midnight US Mountain Time |
| `ENSEMBLE_TRIAGE` | `on` | `off` means DeepSeek is never asked |
| `TRIAGE_PRIMARY_LANE` | `deepseek` | `okkin` gives the sorting to the local model |
| `TRIAGE_OKKIN_FALLBACK` | `on` | `off` stops the local model from stepping in for DeepSeek |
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
| `CREW_BASE_URL` | `http://127.0.0.1:4320/v1` | Where the Jev Command Center answers. Only this computer is accepted |
| `CREW_BRIDGE_TOKEN` | found by itself | Jev's access token. Needed only where there is no Windows Credential Manager |
| `CREW_MODEL` | `deepseek-ai/DeepSeek-V4.1-Flash-1017` | The model asked for. Jev's own setting wins |
| `DEEPSEEK_INPUT_USD_PER_M` | `0.098` | Price per million tokens read, for the daily limit |
| `DEEPSEEK_OUTPUT_USD_PER_M` | `0.294` | Price per million tokens written |
| `DEEPSEEK_BATCH_SIZE` | `25` | Headlines per call, 1 to 50 |
| `DEEPSEEK_LANE_CONCURRENCY` | `1` | Calls at the same time, 1 to 4 |
| `DATUM_TRIAGE_MAX_ROWS` | `300` | Most headlines one round offers a model |
| `DATUM_TRIAGE_PASS_BUDGET_MS` | `90000` | No new DeepSeek call starts this long into a round |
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
| "Jev isn't running" | Start the Command Center with its `scripts\start.ps1`. Without it Datum works, but nothing new is labelled by DeepSeek |
| "Jev did not accept Datum's access token" | Stop the Command Center and start it with its `scripts\start.ps1` |
| "DeepSeek is out of credit" | Add credit at <https://deepinfra.com>. Headlines keep arriving, and sorting starts again by itself within half an hour |
| "Jev has no DeepInfra key" or "DeepSeek refused the API key" | Give the Command Center a working DeepInfra key, then restart it |
| No globe, only a list of countries | The browser cannot draw 3D here. Turn on "graphics acceleration" in its settings, or use the list |
| A few sources are named as failing | Normal. Some sites are down every day. Their last headlines stay |

## Datum and the Jev Command Center

They are two separate programs. Datum reads the news. The Jev Command Center shows many things,
and one of them is Datum. Datum also asks DeepSeek through it. The news itself works without it.

- Start both. The Command Center looks for Datum at `http://127.0.0.1:43123`, so there is
  nothing to set. If you change `PORT` here, change the Datum link there too.
- It only reads: the headlines, how fresh they are, which sources fail and whether sorting works.
  When you press Summarize there, Datum asks your local Ollama.
- Datum opens in its own tab. It does not allow itself to be shown inside another page.
- If the Command Center says **Datum is locked**, you have set `DASH_TOKEN`. The Command Center
  does not know that password, so leave `DASH_TOKEN` empty to use the two together.

## Privacy

- Datum answers only on your own computer unless you change `BIND_HOST` and set `DASH_TOKEN`.
- Without the Jev Command Center, nothing leaves your computer except the requests for the news feeds.
- With it, headline titles and the names of their outlets go to DeepInfra, which runs DeepSeek. Headlines that hold
  a phone number, an e-mail address, a home address or a private person's details are held back.
  Your clicks and your searches are never sent.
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
| `node scripts/datum-alert.mjs` | One check. Run by a scheduled task every minute, it prints a line when the sources, the desk or the sorting breaks or recovers |
| `npm run okkin -- health` | Says if Ollama is running. Also `start`, `stop` and `summarize "headline"` |

CI runs all of these on every push, and installs and builds on Windows.

- [SPEC.md](SPEC.md): what Datum promises
- [docs/MODULES.md](docs/MODULES.md): which file owns what
- [docs/HEALTH.md](docs/HEALTH.md): the health route
- [docs/SECURITY.md](docs/SECURITY.md): the lock, the headers and their tests
- [docs/E2E.md](docs/E2E.md): the browser checks
