# Incident Screen Copilot

Paste an error log or incident note; OpenUI streams a live incident screen with severity, timeline, likely root cause, fix diff preview, and a runbook checklist.

Built for **Burn The Chat** (Application track) with [OpenUI](https://www.openui.com) by Thesys.

## The problem

During an incident, the raw material is a wall of log text. On-call engineers burn the first minutes reformatting it in their heads: What broke first? How bad is it? What do I do next? Incident Screen Copilot turns the paste into an actionable screen in seconds.

## What the screen contains

1. **Header** — failing system + one-line summary.
2. **Severity row** — SEV level, blast radius, user impact, confidence, and the analysis source.
3. **Timeline** — timestamped events extracted from the log.
4. **Suspected root cause** — ranked hypotheses with confidence and verbatim evidence.
5. **Fix preview** — a diff showing the smallest plausible change, clearly marked as a preview, plus rollback guidance.
6. **Runbook checklist** — interactive steps with progress; the first step is always the safest containment action.
7. **External signals** — a live [Monid](https://monid.ai) check (discover → inspect → run) when the incident implicates a vendor or external dependency. Without a Monid key the card says so plainly instead of inventing status data.
8. **Follow-ups** — draft a status update, generate a postmortem outline, or re-check external status.

Secrets spotted in a pasted log are redacted in evidence quotes and flagged with a "rotate it" badge.

## Architecture

```
paste log ──▶ /api/chat ──▶ OpenUI Gateway (Thesys) ──▶ OpenUI Lang stream ──▶ renderer
                  │                    │
                  │                    └── monid_external_check tool ──▶ Monid API
                  └── demo mode (no key): local analyzer ──▶ OpenUI Lang stream
                              └── optional Nebius Token Factory analysis
```

- **OpenUI Gateway mode** (`THESYS_API_KEY` set): the model streams OpenUI Lang against the incident component library in `src/lib/library.ts`; the `monid_external_check` tool in `src/lib/tools/monid.ts` gives it live external data. Threads persist in OpenUI Cloud.
- **Demo mode** (no key): a deterministic analyzer in `src/lib/local-incident.ts` grounds every claim in the pasted text and streams the same screen shape. Set `NEBIUS_API_KEY` to run the analysis on Nebius Token Factory instead. Threads stay in the browser.

Three starter incidents ship with the app: checkout 502s after a deploy, payments failing with a suspected vendor outage, and Kubernetes pods CrashLoopBackOff.

## Quick start

```bash
npm install
cp .env.example .env   # optional: add keys for Gateway / Monid / Nebius modes
npm run dev
```

Open http://localhost:3000 and click a starter, or paste your own log.

### Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `THESYS_API_KEY` | No | OpenUI Gateway key. Get one with `npx @openuidev/cli@latest generate-api-key`. Without it the app runs in demo mode. |
| `MONID_API_KEY` | No | Enables live external checks via Monid. |
| `MONID_MAX_COST_USD` | No | Per-run cost ceiling for Monid calls (default `0.05`). |
| `NEBIUS_API_KEY` | No | Runs demo-mode analysis on Nebius Token Factory. |
| `NEBIUS_MODEL` | No | Token Factory model id; auto-picked from `/v1/models` when unset. |
| `DEMO_USER_ID`, `APP_ID` | No | OpenUI Cloud thread scoping for Gateway mode. |

### Smoke test

```bash
npm run build && npm run start   # terminal 1
npm run smoke                    # terminal 2: posts the three starter incidents and checks the screens
```

## Demo

Video: see the Burn The Chat submission (link added after upload).

## License

MIT
