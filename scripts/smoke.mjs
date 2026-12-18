/**
 * Smoke test: posts the three starter incidents to /api/chat and checks that
 * each streamed incident screen carries the required sections.
 * Usage: start the app (npm run start), then `npm run smoke`.
 * Override the target with SMOKE_BASE_URL.
 */
const BASE = process.env.SMOKE_BASE_URL || "http://localhost:3000";

const STARTERS = [
  {
    name: "checkout-502",
    prompt:
      "Analyze this incident:\n14:02 deploy v2.14.1 shipped (connection pool 20 -> 200)\n14:04 POST /checkout 502 gateway timeout after 30s (x312)\n14:07 ERROR pool wait queue saturated, p99 latency 28s\n14:09 FATAL: remaining connection slots are reserved (max_connections=100)\nImpact: ~30% of checkouts failing, other routes healthy.",
    expect: ["SEV2", "Timeline", "Suspected root cause", "max_connections", "Fix preview", "Runbook", "External signals"],
  },
  {
    name: "stripe-vendor",
    prompt:
      "Analyze this incident and check external status via Monid:\n09:15 payment_intent.create failing: Stripe API timeout after 10s (x1,204 in 10 min)\n09:18 retries exhausted, checkout queue backing up\n09:20 our other APIs healthy, DNS resolves, TLS handshake to api.stripe.com slow (4.2s)\nQuestion: is Stripe having an outage right now?",
    expect: ["SEV2", "Timeline", "Suspected root cause", "Stripe", "Fix preview", "Runbook", "External signals"],
  },
  {
    name: "k8s-oom",
    prompt:
      "Analyze this incident:\n10:31 kubectl: api-7d9f CrashLoopBackOff, restarts=14\n10:32 OOMKilled: container exceeded memory limit 512Mi, heap dump shows unbounded cache growth\n10:35 readiness probe failing, 3 of 6 replicas down\n10:40 cache hit ratio fell from 92% to 41% after cache key change in v1.9.0",
    expect: ["SEV2", "Timeline", "Suspected root cause", "OOMKilled", "Fix preview", "Runbook", "External signals"],
  },
];

function extractText(sse) {
  let text = "";
  for (const line of sse.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const chunk = JSON.parse(payload);
      if (chunk.type === "text-delta" && typeof chunk.delta === "string") text += chunk.delta;
      if (chunk.type === "error") throw new Error(chunk.errorText || chunk.message || "stream error");
    } catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
  }
  return text;
}

let failures = 0;
for (const starter of STARTERS) {
  const res = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      threadId: `smoke-${starter.name}`,
      messages: [
        {
          id: `smoke-${starter.name}-1`,
          role: "user",
          parts: [{ type: "text", text: starter.prompt }],
        },
      ],
    }),
  });
  const body = await res.text();
  if (!res.ok) {
    console.log(`FAIL ${starter.name}: HTTP ${res.status} ${body.slice(0, 300)}`);
    failures++;
    continue;
  }
  const text = extractText(body);
  const missing = starter.expect.filter((needle) => !text.includes(needle));
  const hasRoot = /(^|\n)root = Col\(/.test(text);
  if (missing.length || !hasRoot) {
    console.log(`FAIL ${starter.name}: missing=${JSON.stringify(missing)} root=${hasRoot}`);
    console.log(text.slice(0, 600));
    failures++;
  } else {
    console.log(`PASS ${starter.name}: ${text.split("\n").filter(Boolean).length} OpenUI Lang lines`);
  }
}

if (failures) {
  console.log(`SMOKE FAILED: ${failures}/${STARTERS.length}`);
  process.exit(1);
}
console.log(`SMOKE OK: ${STARTERS.length}/${STARTERS.length}`);
