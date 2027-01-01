# dsh-bench

Benchmark agent wrapper for [deepseek-harness](https://github.com/deepseek-ai/deepseek-harness), plus a classical cipher dataset and solver.

## Layout

- `bench-agent/` — Node SEA wrapper (`dsh-bench.mjs`), Cordis plugins (`plugin/`), and self-tests (`test/`).
  - Implements the platform contract: `--baseurl <gateway> --key <token> prompt "<question>"`, prints a single `<hb_result>` JSON on stdout.
  - Routes `web_search` to Tavily and `web_fetch` to Firecrawl with local HTTP / Tavily extract fallback and per-host circuit breaker.
  - `bench-agent/.env.example` lists all optional settings; copy it to `.env` and fill in your keys.
- `cipher-data/` — 160 synthetic classical cipher problems (11 cipher types) with generator, verifier, and `solve_cipher.py`.

## Requirements

- Windows, Node.js 24+, Python 3 (use `py`)
- A local clone of `deepseek-harness` next to this repository layout (see `bench-agent/README.md` for paths and build steps)

## Build

```powershell
node .\bench-agent\build-exe.mjs
```

See `bench-agent/README.md` for full usage.
