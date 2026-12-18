// Incident Screen Copilot starters: three smoke-test incidents (also the demo script).
export const OPENUI_LOGO = "/openui-logo.svg";

export const STARTERS = [
  {
    displayText: "Checkout 502s after a deploy",
    prompt:
      "Analyze this incident:\n14:02 deploy v2.14.1 shipped (connection pool 20 -> 200)\n14:04 POST /checkout 502 gateway timeout after 30s (x312)\n14:07 ERROR pool wait queue saturated, p99 latency 28s\n14:09 FATAL: remaining connection slots are reserved (max_connections=100)\nImpact: ~30% of checkouts failing, other routes healthy.",
  },
  {
    displayText: "Payments failing — is the vendor down?",
    prompt:
      "Analyze this incident and check external status via Monid:\n09:15 payment_intent.create failing: Stripe API timeout after 10s (x1,204 in 10 min)\n09:18 retries exhausted, checkout queue backing up\n09:20 our other APIs healthy, DNS resolves, TLS handshake to api.stripe.com slow (4.2s)\nQuestion: is Stripe having an outage right now?",
  },
  {
    displayText: "Kubernetes pods CrashLoopBackOff",
    prompt:
      "Analyze this incident:\n10:31 kubectl: api-7d9f CrashLoopBackOff, restarts=14\n10:32 OOMKilled: container exceeded memory limit 512Mi, heap dump shows unbounded cache growth\n10:35 readiness probe failing, 3 of 6 replicas down\n10:40 cache hit ratio fell from 92% to 41% after cache key change in v1.9.0",
  },
];
