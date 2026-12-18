/**
 * Monid external check: discover -> inspect -> run against https://api.monid.ai.
 * Discover and inspect are free; run is billed per call, so every run carries a
 * maxCost ceiling (MONID_MAX_COST_USD, default 0.05) and prefers free endpoints.
 * Without MONID_API_KEY the tool reports unavailable instead of inventing data.
 */

const API_BASE = process.env.MONID_API_BASE_URL || "https://api.monid.ai";

type Json = Record<string, unknown>;

function asRecord(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
}

function priceOf(card: Json): number {
  const candidates = [card.price, card.priceUsd, card.cost, asRecord(card.pricing).price, asRecord(card.pricing).amount];
  for (const c of candidates) {
    if (typeof c === "number") return c;
    if (typeof c === "string" && c.trim() && !Number.isNaN(Number(c))) return Number(c);
  }
  const text = JSON.stringify(card).toLowerCase();
  if (text.includes('"free"') || text.includes("/free/")) return 0;
  return Number.POSITIVE_INFINITY;
}

async function monidPost(path: string, body: Json, apiKey: string, signal?: AbortSignal): Promise<{ status: number; data: Json }> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const data = asRecord(await res.json().catch(() => ({})));
  return { status: res.status, data };
}

async function monidGet(path: string, apiKey: string, signal?: AbortSignal): Promise<{ status: number; data: Json }> {
  const res = await fetch(`${API_BASE}${path}`, { headers: { Authorization: `Bearer ${apiKey}` }, signal });
  const data = asRecord(await res.json().catch(() => ({})));
  return { status: res.status, data };
}

/** Derive a real URL for url-like inputs from the incident text (e.g. api.stripe.com). */
function deriveUrl(query: string): string {
  const domain = query.match(/\b([a-z0-9-]+\.[a-z0-9-]+\.[a-z]{2,})\b/i)?.[1];
  if (domain) return `https://${domain.toLowerCase()}`;
  const bare = query.match(/\b([a-z0-9-]+\.[a-z]{2,})\b/i)?.[1];
  if (bare) return `https://${bare.toLowerCase()}`;
  return "https://status.stripe.com";
}

/** Fill an inspected input schema heuristically: query-like strings get the query text. */
function buildInput(schema: Json, query: string): Json {
  const input = asRecord(schema.input ?? schema.inputSchema ?? schema);
  const fill = (section: unknown): Json => {
    const out: Json = {};
    const sec = asRecord(section);
    const props = asRecord(sec.properties ?? sec);
    for (const [key, raw] of Object.entries(props)) {
      const spec = asRecord(raw);
      const lower = key.toLowerCase();
      if (/(url|uri|host|domain|endpoint|site)/.test(lower) && (spec.type === "string" || spec.type === undefined)) {
        out[key] = deriveUrl(query);
      } else if (/(query|search|keyword|q|text|prompt|term)/.test(lower) && (spec.type === "string" || spec.type === undefined)) {
        out[key] = query;
      } else if (/(limit|max|count|results|num)/.test(lower) && (spec.type === "number" || spec.type === "integer" || spec.type === undefined)) {
        out[key] = 5;
      } else if (Array.isArray(spec.enum) && spec.enum.length > 0) {
        out[key] = spec.enum[0];
      }
    }
    return out;
  };
  const body = fill(input.body);
  const queryParams = fill(input.queryParams);
  const pathParams = fill(input.pathParams);
  if (Object.keys(body).length === 0 && Object.keys(queryParams).length === 0) body.query = query;
  const result: Json = {};
  if (Object.keys(body).length > 0) result.body = body;
  if (Object.keys(queryParams).length > 0) result.queryParams = queryParams;
  if (Object.keys(pathParams).length > 0) result.pathParams = pathParams;
  return result;
}

function summarizeOutput(output: unknown): string {
  const text = typeof output === "string" ? output : JSON.stringify(output);
  return text.length > 4000 ? `${text.slice(0, 4000)}…` : text;
}

export async function executeMonidExternalCheck(
  args: { query: string; dependency?: string },
  opts: { signal?: AbortSignal } = {},
): Promise<string> {
  const apiKey = process.env.MONID_API_KEY;
  if (!apiKey) {
    return JSON.stringify({
      available: false,
      reason: "MONID_API_KEY is not set on the server. Create a key at app.monid.ai/access/api-keys and set MONID_API_KEY to enable live external checks.",
    });
  }
  const maxCost = Number(process.env.MONID_MAX_COST_USD || "0.05");
  const searchQuery = args.dependency ? `${args.query} (${args.dependency} status outage)` : args.query;
  try {
    const discovered = await monidPost("/v1/discover", { query: searchQuery, limit: 8 }, apiKey, opts.signal);
    if (discovered.status >= 400) {
      return JSON.stringify({ available: false, reason: `Monid discover failed with HTTP ${discovered.status}: ${summarizeOutput(discovered.data)}` });
    }
    const cardsRaw = discovered.data.results ?? discovered.data.endpoints ?? discovered.data.data ?? [];
    const cards = (Array.isArray(cardsRaw) ? cardsRaw : []).map(asRecord).filter((c) => c.provider && c.endpoint);
    if (cards.length === 0) {
      return JSON.stringify({ available: false, reason: "Monid discover returned no endpoint for this query." });
    }
    cards.sort((a, b) => priceOf(a) - priceOf(b));
    const chosen = cards[0];
    const provider = String(chosen.provider);
    const endpoint = String(chosen.endpoint);

    const inspected = await monidPost("/v1/inspect", { provider, endpoint }, apiKey, opts.signal);
    const input = buildInput(inspected.data, searchQuery);

    const ran = await monidPost("/v1/run", { provider, endpoint, maxCost, input }, apiKey, opts.signal);
    let runData = ran.data;
    const runId = typeof runData.runId === "string" ? runData.runId : typeof runData.id === "string" ? runData.id : undefined;
    if (ran.status === 202 && runId) {
      for (let i = 0; i < 10; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const polled = await monidGet(`/v1/runs/${runId}`, apiKey, opts.signal);
        runData = polled.data;
        const status = String(runData.status ?? "").toUpperCase();
        if (status && status !== "RUNNING" && status !== "PENDING" && status !== "QUEUED") break;
      }
    }
    if (ran.status >= 400 && !runData.output) {
      return JSON.stringify({
        available: false,
        provider,
        endpoint,
        reason: `Monid run failed with HTTP ${ran.status}: ${summarizeOutput(runData)}`,
      });
    }
    const billing = asRecord(runData.billing);
    return JSON.stringify({
      available: true,
      provider,
      endpoint,
      runId,
      status: runData.status,
      cost: billing.reportedCost ?? billing.cost ?? undefined,
      findings: summarizeOutput(runData.output ?? runData.result ?? runData),
    });
  } catch (error) {
    return JSON.stringify({
      available: false,
      reason: `Monid check errored: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

export const monidToolDescription =
  "Check live external signals for an incident via Monid (discover -> inspect -> run over thousands of data endpoints). Use when the incident implicates an external dependency (vendor, API, cloud region, payment provider, DNS, CDN) or the user asks to check external status. Returns provider, endpoint, and findings, or available:false with the reason when Monid is not connected. Never invent findings beyond what this returns.";
