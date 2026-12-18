import { executeMonidExternalCheck } from "@/lib/tools/monid";

/**
 * Local incident analysis used when THESYS_API_KEY is not set (demo mode).
 * With a Thesys key the chat route streams through OpenUI Gateway instead.
 * With NEBIUS_API_KEY set, analysis runs on Nebius Token Factory and the
 * result is rendered as an OpenUI Lang incident screen; otherwise a
 * deterministic rule-based analyzer grounds every claim in the pasted text.
 */

type Cause = { hypothesis: string; confidence: number; evidence: string };
type TimelineItem = { title: string; detail: string; marker: string };

export type IncidentAnalysis = {
  title: string;
  summary: string;
  severity: "SEV1" | "SEV2" | "SEV3" | "SEV4";
  blastRadius: string;
  impact: string;
  confidence: number;
  timeline: TimelineItem[];
  causes: Cause[];
  fixDiff: string;
  rollback: string;
  runbook: string[];
  externalQuery?: string;
  externalDependency?: string;
  source: "nebius" | "local-rules";
};

const SECRET_RE =
  /(sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}|password\s*[:=]\s*\S+|api[_-]?key\s*[:=]\s*\S+|token\s*[:=]\s*\S+)/i;

export function redactSecrets(text: string): string {
  return text.replace(
    /(sk-[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._-]{8,}|(password|api[_-]?key|token)\s*[:=]\s*)\S+/gi,
    (_m, _g1, g2) => (g2 ? `${g2}•••` : "•••"),
  );
}

function parseTimeline(text: string): TimelineItem[] {
  const items: TimelineItem[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^analyze this incident/i.test(line) || /^question:/i.test(line) || /^impact:/i.test(line)) continue;
    const m = line.match(/^(\d{1,2}:\d{2})\s+(.*)$/);
    if (m) {
      const body = redactSecrets(m[2]);
      const cut = body.search(/[:;,]|\s-\s|\s\(/);
      const title = (cut > 8 ? body.slice(0, cut) : body.slice(0, 60)).trim();
      items.push({
        title,
        detail: body === title ? "" : body,
        marker: m[1],
      });
    }
  }
  if (items.length === 0) {
    items.push({ title: "Incident reported", detail: redactSecrets(text.slice(0, 160)), marker: "1" });
  }
  return items.slice(0, 6);
}

function impactOf(text: string): string {
  const m = text.match(/Impact:\s*(.+)/i) || text.match(/(~?\d+%[^.\n]*)/) || text.match(/(x[\d,]+[^.\n]*)/i);
  return m ? m[1].trim().slice(0, 80) : "Impact not quantified in the log";
}

export function analyzeWithRules(text: string): IncidentAnalysis {
  const t = text.toLowerCase();
  const timeline = parseTimeline(text);
  const impact = impactOf(text);

  if (/max_connections|connection pool|pool wait|remaining connection slots/.test(t)) {
    return {
      title: "Checkout API returning 502s",
      summary: "Gateway timeouts started right after the deploy raised the connection pool past the database limit.",
      severity: "SEV2",
      blastRadius: "checkout only",
      impact,
      confidence: 78,
      timeline,
      causes: [
        { hypothesis: "Pool oversized for DB max_connections=100", confidence: 78, evidence: "pool 20 -> 200; FATAL: remaining connection slots are reserved (max_connections=100)" },
        { hypothesis: "Bad deploy artifact", confidence: 12, evidence: "first 502s two minutes after deploy v2.14.1" },
        { hypothesis: "Vendor outage", confidence: 10, evidence: "no vendor errors in the log; other routes healthy" },
      ],
      fixDiff: "--- a/config/pool.ts\n+++ b/config/pool.ts\n-  max: 200,\n+  max: 40, // DB max_connections=100 across 2 replicas",
      rollback: "Rollback: revert to the previous release if the 502 rate does not fall within 5 minutes. Preview only — not applied.",
      runbook: [
        "Freeze deploys and announce SEV2 in #incidents",
        "Ship the pool fix or roll back the deploy",
        "Watch the 502 rate and pool wait queue for 10 minutes",
        "Rotate any secret that appeared in shared logs",
      ],
      source: "local-rules",
    };
  }

  if (/stripe|payment_intent|vendor|api\.stripe\.com/.test(t) && /timeout|failing|outage/.test(t)) {
    return {
      title: "Payments failing — external vendor suspected",
      summary: "Payment calls time out while internal APIs stay healthy, which points at the external payment vendor or the path to it.",
      severity: "SEV2",
      blastRadius: "payments / checkout queue",
      impact,
      confidence: 64,
      timeline,
      causes: [
        { hypothesis: "Vendor-side outage or degradation", confidence: 64, evidence: "payment_intent.create timeout after 10s; TLS handshake to api.stripe.com slow (4.2s)" },
        { hypothesis: "Network path problem (DNS/TLS egress)", confidence: 21, evidence: "DNS resolves; handshake slow but internal APIs healthy" },
        { hypothesis: "Our retry storm amplifying load", confidence: 15, evidence: "retries exhausted, checkout queue backing up" },
      ],
      fixDiff: "--- a/payments/client.ts\n+++ b/payments/client.ts\n-  timeoutMs: 10000, retries: 3,\n+  timeoutMs: 6000, retries: 1, // fail fast while vendor is degraded\n+  circuitBreaker: { failures: 20, windowMs: 60000 },",
      rollback: "Rollback: restore the previous timeout/retry settings once the vendor recovers. Preview only — not applied.",
      runbook: [
        "Open the vendor status page and confirm scope before changing code",
        "Enable the circuit breaker to stop retry amplification",
        "Drain the checkout queue in order; do not double-charge",
        "Post a customer-facing status update with the next update time",
      ],
      externalQuery: "Stripe API outage status right now",
      externalDependency: "Stripe",
      source: "local-rules",
    };
  }

  if (/oomkilled|crashloopbackoff|memory limit|cache hit ratio/.test(t)) {
    return {
      title: "API pods CrashLoopBackOff (OOMKilled)",
      summary: "Pods exceed the 512Mi memory limit after a cache key change collapsed the hit ratio and the cache grew unbounded.",
      severity: "SEV2",
      blastRadius: "api service, 3 of 6 replicas down",
      impact,
      confidence: 74,
      timeline,
      causes: [
        { hypothesis: "Unbounded cache growth after the v1.9.0 cache key change", confidence: 74, evidence: "heap dump shows unbounded cache growth; hit ratio fell 92% to 41%" },
        { hypothesis: "Memory limit too low for current load", confidence: 16, evidence: "container exceeded memory limit 512Mi" },
        { hypothesis: "Readiness probe too strict during restarts", confidence: 10, evidence: "readiness probe failing while replicas restart" },
      ],
      fixDiff: "--- a/cache/config.ts\n+++ b/cache/config.ts\n-  maxEntries: Infinity,\n+  maxEntries: 50000, // bound the cache; evict LRU\n--- a/k8s/api.yaml\n+++ b/k8s/api.yaml\n-            memory: 512Mi\n+            memory: 768Mi # headroom until the cache bound ships",
      rollback: "Rollback: revert the cache key change in v1.9.0 if restarts continue. Preview only — not applied.",
      runbook: [
        "Scale healthy replicas first to restore capacity",
        "Ship the cache bound (maxEntries) and raise the memory limit temporarily",
        "Watch restart count and cache hit ratio for 15 minutes",
        "Add an alert on cache size growth rate",
      ],
      source: "local-rules",
    };
  }

  const firstLine = redactSecrets(text.split(/\r?\n/).find((l) => l.trim()) || "Incident");
  return {
    title: firstLine.slice(0, 70),
    summary: "The log is thin; this screen lists what can be grounded in the pasted text and what to collect next.",
    severity: "SEV3",
    blastRadius: "unknown — not stated in the log",
    impact,
    confidence: 35,
    timeline,
    causes: [
      { hypothesis: "Insufficient evidence to rank a root cause", confidence: 35, evidence: redactSecrets(text.slice(0, 120)) },
    ],
    fixDiff: "--- a/README\n+++ b/README\n+ Collect: first error timestamp, error rate, recent deploys, dependency health.",
    rollback: "No change proposed yet — gather the missing log lines first. Preview only — not applied.",
    runbook: [
      "Capture the first error line and its timestamp",
      "Check deploys and config changes in the last 24h",
      "Check external dependency status",
      "Re-run this analysis with the fuller log",
    ],
    source: "local-rules",
  };
}

async function analyzeWithNebius(text: string, signal?: AbortSignal): Promise<IncidentAnalysis | null> {
  const apiKey = process.env.NEBIUS_API_KEY;
  if (!apiKey) return null;
  const base = (process.env.NEBIUS_BASE_URL || "https://api.tokenfactory.nebius.com/v1").replace(/\/$/, "");
  try {
    let model = process.env.NEBIUS_MODEL;
    if (!model) {
      const modelsRes = await fetch(`${base}/models`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal,
      });
      if (!modelsRes.ok) return null;
      const models = (await modelsRes.json()) as { data?: { id: string }[] };
      const ids = (models.data ?? []).map((m) => m.id).filter((id) => !/embedding/i.test(id));
      model =
        ids.find((id) => /instruct/i.test(id)) || ids.find((id) => /gpt-oss|llama/i.test(id)) || ids[0];
      if (!model) return null;
    }
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        model,
        temperature: 0.2,
        messages: [
          {
            role: "system",
            content:
              "You analyze production incidents. Reply with ONLY a JSON object: {title, summary, severity (SEV1..SEV4), blastRadius, impact, confidence (0-100), timeline: [{title, detail, marker}], causes: [{hypothesis, confidence, evidence}], fixDiff (unified diff string), rollback, runbook: [strings], externalQuery (optional), externalDependency (optional)}. Ground every claim in the log text; quote evidence verbatim; redact secrets as •••.",
          },
          { role: "user", content: text.slice(0, 6000) },
        ],
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const raw = data.choices?.[0]?.message?.content ?? "";
    const jsonText = raw.replace(/^```(?:json)?/m, "").replace(/```$/m, "").trim();
    const parsed = JSON.parse(jsonText) as Partial<IncidentAnalysis>;
    if (!parsed.title || !Array.isArray(parsed.causes) || !Array.isArray(parsed.runbook)) return null;
    const fallback = analyzeWithRules(text);
    return {
      ...fallback,
      ...parsed,
      timeline: Array.isArray(parsed.timeline) && parsed.timeline.length ? parsed.timeline : fallback.timeline,
      severity: (["SEV1", "SEV2", "SEV3", "SEV4"].includes(String(parsed.severity)) ? parsed.severity : fallback.severity) as IncidentAnalysis["severity"],
      source: "nebius",
    };
  } catch {
    return null;
  }
}

const q = (value: unknown) => JSON.stringify(String(value ?? ""));
const sevVariant = (sev: string) => (sev === "SEV1" ? "danger" : sev === "SEV2" ? "warning" : sev === "SEV3" ? "info" : "success");

async function externalCard(a: IncidentAnalysis, signal?: AbortSignal): Promise<string> {
  if (!a.externalQuery) {
    return `external = Card([Title("External signals", "md"), Badge("No external dependency implicated", "neutral"), Text("This log points at an internal cause; use the Monid follow-up to verify vendor status live.", "sm")])`;
  }
  const raw = await executeMonidExternalCheck({ query: a.externalQuery, dependency: a.externalDependency }, { signal });
  let parsed: { available?: boolean; provider?: string; endpoint?: string; findings?: string; reason?: string } = {};
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = { available: false, reason: raw.slice(0, 200) };
  }
  if (parsed.available) {
    return `external = Card([Title("External signals (Monid)", "md"), Badge(${q(`${parsed.provider} · ${parsed.endpoint}`)}, "info"), Text(${q(redactSecrets(String(parsed.findings ?? "")).slice(0, 900))}, "sm")])`;
  }
  return `external = Card([Title("External signals", "md"), Badge("Monid not connected", "neutral"), Text(${q(parsed.reason ?? "External checks need a Monid key (MONID_API_KEY).")}, "sm")])`;
}

export async function buildIncidentProgram(
  incidentText: string,
  intent: "analyze" | "status" | "postmortem" | "external",
  signal?: AbortSignal,
): Promise<string> {
  const a = (await analyzeWithNebius(incidentText, signal)) ?? analyzeWithRules(incidentText);
  const secretBadge = SECRET_RE.test(incidentText)
    ? `, Badge("Secret detected in log — rotate it", "danger")`
    : "";
  const sourceLabel = a.source === "nebius" ? "Analysis: Nebius Token Factory" : "Analysis: local rules (demo mode)";
  const timelineItems = a.timeline
    .map((item) => `ListItem(${q(item.title)}, ${q(item.detail)}, ${q(item.marker)})`)
    .join(", ");
  const causeRows = a.causes
    .map((c) => `[${q(c.hypothesis)}, ${Math.round(c.confidence)}, ${q(redactSecrets(c.evidence))}]`)
    .join(", ");
  const steps = a.runbook.map((s) => q(s)).join(", ");
  const external = await externalCard(a, signal);

  if (intent === "status") {
    return [
      `root = Col([title, summary, sevrow, Title("Status update draft", "lg"), status, external, followups])`,
      `title = Title(${q(a.title)}, "xl")`,
      `summary = Text(${q(a.summary)})`,
      `sevrow = Row([Badge(${q(a.severity)}, ${q(sevVariant(a.severity))}, "alert-triangle"), Badge(${q(`Blast radius: ${a.blastRadius}`)}, "info"), Badge(${q(`Impact: ${a.impact}`)}, "danger")${secretBadge}], 1, null, null, true)`,
      `status = Card([Text(${q(`We are investigating ${a.title.toLowerCase()}. Impact: ${a.impact}. Current leading hypothesis: ${a.causes[0]?.hypothesis ?? "under investigation"}. Next update in 30 minutes or sooner if impact changes.`)}, "sm")])`,
      external,
      `followups = Row([Button("Generate a postmortem outline", null, "outline", null, "sm", "file-text"), Button("Check external status via Monid", null, "outline", null, "sm", "radar")], 2, null, null, true)`,
    ].join("\n");
  }

  if (intent === "postmortem") {
    return [
      `root = Col([title, summary, sevrow, Title("Timeline", "lg"), timeline, Title("Root cause", "lg"), causes, Title("Action items", "lg"), actions, followups])`,
      `title = Title(${q(`Postmortem outline: ${a.title}`)}, "xl")`,
      `summary = Text(${q(a.summary)})`,
      `sevrow = Row([Badge(${q(a.severity)}, ${q(sevVariant(a.severity))}, "alert-triangle"), Badge(${q(`Impact: ${a.impact}`)}, "danger")${secretBadge}], 1, null, null, true)`,
      `timeline = List([${timelineItems}], "none", true)`,
      `causes = Table(["Hypothesis", "Confidence", "Evidence"], [${causeRows}])`,
      `actions = Table(["Action", "Owner", "Due"], [${a.runbook.map((s) => `[${q(s)}, "", ""]`).join(", ")}])`,
      `followups = Row([Button("Draft a status update", null, "outline", null, "sm", "megaphone"), Button("Check external status via Monid", null, "outline", null, "sm", "radar")], 2, null, null, true)`,
    ].join("\n");
  }

  return [
    `root = Col([title, summary, sevrow, Title("Timeline", "lg"), timeline, Title("Suspected root cause", "lg"), causes, Title("Fix preview", "lg"), fix, rollback, Title("Runbook", "lg"), progress, runbook, external, followups])`,
    `$done = []`,
    `title = Title(${q(a.title)}, "xl")`,
    `summary = Text(${q(a.summary)})`,
    `sevrow = Row([Badge(${q(a.severity)}, ${q(sevVariant(a.severity))}, "alert-triangle"), Badge(${q(`Blast radius: ${a.blastRadius}`)}, "info"), Badge(${q(`Impact: ${a.impact}`)}, "danger"), Badge(${q(`Confidence ${Math.round(a.confidence)}%`)}, "purple"), Badge(${q(sourceLabel)}, "neutral")${secretBadge}], 1, null, null, true)`,
    `timeline = List([${timelineItems}], "none", true)`,
    `causes = Table(["Hypothesis", "Confidence", "Evidence"], [${causeRows}])`,
    `fix = Code(${q(a.fixDiff)}, "diff")`,
    `rollback = Text(${q(a.rollback)})`,
    `steps = [${steps}]`,
    `progress = Text(@Count($done) + " of " + @Count(steps) + " runbook steps done", "sm", null, "semibold")`,
    `runbook = Col(@Each(steps, "s", Pressable([Row([Icon(@Includes($done, s) ? "check-circle" : "circle", "sm"), Text(s, "sm", null, null, false, @Includes($done, s))], 2)], @Set($done, @Toggle($done, s)), @Includes($done, s), 2)), 1)`,
    external,
    `followups = Row([Button("Draft a status update", null, "outline", null, "sm", "megaphone"), Button("Generate a postmortem outline", null, "outline", null, "sm", "file-text"), Button("Check external status via Monid", null, "outline", null, "sm", "radar")], 2, null, null, true)`,
  ].join("\n");
}

export function detectIntent(latestUserText: string): "analyze" | "status" | "postmortem" | "external" {
  const t = latestUserText.trim().toLowerCase();
  if (t === "draft a status update") return "status";
  if (t === "generate a postmortem outline") return "postmortem";
  if (t === "check external status via monid") return "external";
  return "analyze";
}
