# Okkin runbook

Okkin summarizes one headline on this machine. It talks only to Ollama at `http://127.0.0.1:11434`. It is not on the Datum refresh path. It does not call a hosted model.

Okkin uses no API keys. Do not set `OPENAI_API_KEY`, an Ollama cloud token, or any other credential. If `OLLAMA_HOST` is anything other than `127.0.0.1`, Okkin exits and does not send the request. `localhost`, `0.0.0.0`, and public hosts are refused.

## Start

Bind Ollama to loopback and leave it in the foreground:

```bash
OLLAMA_HOST=127.0.0.1:11434 ollama serve
```

Or ask Okkin to start that process and record its pid under `data/` (gitignored):

```bash
npm run okkin -- start
```

The child is started with `OLLAMA_HOST=127.0.0.1:11434`. No key is read or written.

## Stop

If Okkin started the process:

```bash
npm run okkin -- stop
```

That sends `SIGTERM` only when `/proc/<pid>/cmdline` contains `ollama`. If you started `ollama serve` in a terminal, stop it there with Ctrl-C.

## Health

```bash
npm run okkin -- health
```

This is `GET http://127.0.0.1:11434/api/version` with an `accept` header and no `Authorization` header. Exit status 0 means Ollama answered. Anything else is printed as `down` and a status code.

## Summarize

Pull a model once, on this machine, with no account (`ollama pull abliterant/qwen3.5-rana:9b-q4_K_M`). Then:

```bash
npm run okkin -- summarize "Ukraine and Russia discuss a ceasefire"
```

That is `POST http://127.0.0.1:11434/api/generate`. Redirects are refused. The model name is `OLLAMA_MODEL` when set, otherwise `abliterant/qwen3.5-rana:9b-q4_K_M`; the body sends `think: false` and `keep_alive: "1m"` so it unloads when idle, and a 404 from Ollama is reported as `no model "<id>"`.

Datum itself still does not call a model while it polls feeds.

## From the desk

Open a headline, then the record shell, then **Summarize on this machine**. That is `POST /api/summarize`, which calls `summarizeLocal` and therefore only `http://127.0.0.1:11434`. If Ollama is down, the shell says so. The button does not run during feed refresh.
