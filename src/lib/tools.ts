import { openui } from "@/lib/openui";
import { executeMonidExternalCheck, monidToolDescription } from "@/lib/tools/monid";
import { tool } from "ai";
import { z } from "zod";

export const appTools = {
  monid_external_check: tool({
    description: monidToolDescription,
    inputSchema: z.object({
      query: z.string().trim().min(1).describe("What to verify externally, e.g. 'Stripe API outage status right now'."),
      dependency: z.string().trim().optional().describe("The external dependency implicated, e.g. 'Stripe', 'AWS us-east-1', 'Cloudflare'."),
    }),
    execute: ({ query, dependency }, { abortSignal }) =>
      executeMonidExternalCheck({ query, dependency }, { signal: abortSignal }),
  }),
  ...openui.search.tools(),
} as const;

export const appToolNames = new Set(Object.keys(appTools));
