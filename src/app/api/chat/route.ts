import librarySpec from "@/generated/spec.json";
import { createOpenAI } from "@ai-sdk/openai";
import { generateSystemPrompt } from "@openuidev/lang-core";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  stepCountIs,
  streamText,
  toUIMessageStream,
  type UIMessage,
} from "ai";

import { storeTurn } from "@/lib/history";
import { buildIncidentProgram, detectIntent } from "@/lib/local-incident";
import { resolveRequestedModel } from "@/lib/models";
import { ownsThread } from "@/lib/openui";
import { appTools } from "@/lib/tools";

// The generated spec carries the library and its prompt options; generateSystemPrompt takes them separately.
const { promptOptions, ...library } = librarySpec;

export const runtime = "nodejs";

/** Gateway mode needs a Thesys key; without one the app runs the local demo analyzer. */
function gatewayEnabled(): boolean {
  return Boolean(process.env.THESYS_API_KEY);
}

function textOfMessage(message: UIMessage): string {
  return message.parts
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n")
    .trim();
}

async function localIncidentResponse(messages: UIMessage[], signal: AbortSignal): Promise<Response> {
  const userTexts = messages.filter((m) => m.role === "user").map(textOfMessage).filter(Boolean);
  const latest = userTexts.at(-1) ?? "";
  const intent = detectIntent(latest);
  const incidentText = intent === "analyze" ? latest : (userTexts.at(-2) ?? latest);
  const program = await buildIncidentProgram(incidentText, intent, signal);
  const id = "incident-screen";
  const stream = createUIMessageStream({
    execute: async ({ writer }) => {
      writer.write({ type: "start" });
      writer.write({ type: "text-start", id });
      for (const line of program.split("\n")) {
        writer.write({ type: "text-delta", id, delta: `${line}\n` });
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      writer.write({ type: "text-end", id });
      writer.write({ type: "finish" });
    },
    onError: (error) => (error instanceof Error ? error.message : String(error)),
  });
  return createUIMessageStreamResponse({ stream });
}

export async function POST(req: Request) {
  const {
    messages,
    threadId,
    model: requestedModel,
  } = (await req.json()) as {
    messages?: UIMessage[];
    threadId?: string;
    model?: unknown;
  };

  if (!Array.isArray(messages) || messages.length === 0) {
    return badRequest("messages must be a non-empty UIMessage[]");
  }

  if (typeof threadId !== "string" || !threadId.trim()) {
    return badRequest("threadId is required");
  }

  if (!gatewayEnabled()) {
    return localIncidentResponse(messages, req.signal);
  }

  let owned: boolean;
  try {
    owned = await ownsThread(threadId, req.signal);
  } catch (error) {
    // A rejected Gateway key (401/403) should degrade to the local analyzer
    // instead of failing the request: the incident screen still renders.
    const status = (error as { status?: number })?.status;
    if (status === 401 || status === 403) {
      console.error("OpenUI Gateway key rejected; falling back to local analyzer.");
      return localIncidentResponse(messages, req.signal);
    }
    throw error;
  }
  if (!owned) {
    return Response.json({ error: { message: "Thread not found" } }, { status: 404 });
  }

  const model = resolveRequestedModel(requestedModel);
  if (!model) {
    return badRequest("model is not available in this agent");
  }

  const modelMessages = await convertToModelMessages(messages);
  const question = modelMessages.at(-1);
  if (question?.role !== "user") {
    return badRequest("messages must end with a user message");
  }

  const openai = createOpenAI({ baseURL: "https://api.thesys.dev/v1", apiKey: process.env.THESYS_API_KEY });
  const result = streamText({
    model: openai.chat(model),
    system: generateSystemPrompt({ cloud: true, library, promptOptions }),
    messages: modelMessages,
    tools: appTools,
    stopWhen: stepCountIs(5),
    // Gateway already retries and falls back between providers; a refusal such as
    // "needs credits" should show at once, not after three slow retries.
    maxRetries: 0,
    reasoning: "low",
    abortSignal: req.signal,
    // Save the completed turn so OpenUI Cloud storage can reload the thread.
    // Only the new user message and this turn's replies; never the replayed history.
    onEnd: async ({ responseMessages }) => {
      try {
        await storeTurn(threadId, [question, ...responseMessages]);
      } catch (error) {
        console.error("Failed to save the turn to OpenUI Cloud:", error);
      }
    },
  });

  return createUIMessageStreamResponse({
    // Show Gateway refusals in the chat, such as a paid model with no credits.
    stream: toUIMessageStream({
      stream: result.stream,
      onError: (error) => (error instanceof Error ? error.message : String(error)),
    }),
  });
}

function badRequest(message: string): Response {
  return Response.json({ error: { message } }, { status: 400 });
}
