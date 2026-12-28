import { PUBLIC_TOOLS, TOOL_DEFS, TOOL_SCHEMAS, validateToolCall, buildConciergePrompt, readBack, wrapVisitorText, relevantPassages, type PublicTool } from "@knoqknoq/core";
import { guard } from "@knoqknoq/gateway";
import { availability, submitRequest, unavailableReason, type Ctx } from "./service";
import type { RequestRecord } from "./ports";
import { currentPolicy, visitorKnowledge } from "./policy";

/** One implementation of the three skills, shared by MCP, A2A and REST. No extra capabilities. */

export async function askOnce(ctx: Ctx, question: string): Promise<string> {
  const [{ facts, pages, policy }, rules, persona] = await Promise.all([visitorKnowledge(ctx.owner), ctx.owner.rules(), ctx.owner.persona()]);
  const system = buildConciergePrompt({ ownerName: ctx.gate.ownerName, ...persona }, facts, rules.filter((r) => r.active).map((r) => readBack(r.policy)), { capabilities: policy.capabilities, passages: relevantPassages(pages, question) });
  let out = "";
  const stream = ctx.ports.provider(ctx.gate).stream({
    system, messages: [{ role: "user", content: wrapVisitorText(question) }], tools: [], session: `${ctx.gate.agentId}:api:${ctx.ports.id("q")}`,
  });
  for await (const ev of guard(stream)) if (ev.type === "text") out += ev.delta;
  return out.trim();
}

export async function runSkill(ctx: Ctx, callerId: string | null, source: "mcp" | "a2a" | "rest", name: PublicTool, rawArgs: unknown) {
  // Identity is checked before the body is looked at, so an anonymous caller learns nothing about the schema.
  if (name === "submit_request" && !callerId) {
    return { ok: false as const, code: "AUTH_REQUIRED", message: "A verified caller identity is required to submit a request." };
  }
  if (!(PUBLIC_TOOLS as readonly string[]).includes(name)) return { ok: false as const, code: "UNKNOWN_TOOL", message: "Tool is not part of the public contract." };
  const v = validateToolCall({ name, arguments: rawArgs });
  if (!v.ok) return { ok: false as const, code: v.code, message: v.detail };
  const reason = unavailableReason(ctx.gate, ctx.ports.now());
  if (reason) return { ok: false as const, code: "UNAVAILABLE", message: "The assistant is unavailable." };

  switch (v.name as PublicTool) {
    case "answer_from_profile":
      return { ok: true as const, result: { answer: await askOnce(ctx, v.args.question) } };
    case "check_availability": {
      const a = await availability(ctx, v.args.timezone, v.args.duration_minutes);
      return { ok: true as const, result: { timezone: a.timezone, durationMinutes: a.durationMinutes, slots: a.slots } };
    }
    case "submit_request": {
      // Machine submissions need a verified identity. Free text from another agent stays untrusted data.
      if (!callerId) return { ok: false as const, code: "AUTH_REQUIRED", message: "A verified caller identity is required to submit a request." };
      if ((await currentPolicy(ctx.owner)).capabilities.requests === "block") return { ok: false as const, code: "REQUESTS_OFF", message: "Requests are not being taken here." };
      const o = await submitRequest(ctx, `api:${callerId}`, v.args, source);
      return { ok: true as const, result: o };
    }
  }
}

export const a2aState = (s: RequestRecord["status"]) =>
  s === "handled" ? "completed" : s === "declined" ? "rejected" : "input-required"; // waiting on the owner

export function agentCard(ctx: Ctx, baseUrl: string, enabled: { mcp: boolean; a2a: boolean; rest: boolean }) {
  return {
    name: `${ctx.gate.ownerName}'s AI assistant`,
    description: `Answers questions from ${ctx.gate.ownerName}'s verified profile, offers available times and files requests. ${ctx.gate.ownerName} approves every commitment. This is an AI assistant, not a human.`,
    url: `${baseUrl}/a2a`,
    version: "1",
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json"],
    authentication: { schemes: ["bearer"], note: "Anonymous for answer_from_profile and check_availability where enabled; submit_request needs a verified caller." },
    skills: [
      { id: "answer_from_profile", name: "Answer from profile", description: "Answer questions using the owner's approved profile." },
      { id: "check_availability", name: "Check availability", description: "Open meeting times (free/busy only)." },
      { id: "submit_request", name: "Submit request", description: "File a request. The owner decides." },
    ],
    interfaces: enabled,
  };
}

export const mcpTools = () =>
  TOOL_DEFS.filter((t) => (PUBLIC_TOOLS as readonly string[]).includes(t.name)).map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters }));

export function openApi(baseUrl: string, ownerName: string) {
  return {
    openapi: "3.1.0",
    info: { title: `${ownerName}'s assistant`, version: "1", description: "The same three skills as the website chat. An AI assistant answers; the owner decides." },
    servers: [{ url: baseUrl }],
    paths: {
      "/api/v1/profile": { get: { summary: "Public profile", responses: { 200: { description: "Profile" } } } },
      "/api/v1/ask": { post: { summary: "Ask a question", requestBody: { content: { "application/json": { schema: { type: "object", required: ["question"], properties: { question: { type: "string", maxLength: 500 } } } } } }, responses: { 200: { description: "Answer" } } } },
      "/api/v1/availability": { get: { summary: "Open times", parameters: [{ name: "timezone", in: "query", schema: { type: "string" } }], responses: { 200: { description: "Slots" } } } },
      "/api/v1/requests": { post: { summary: "Submit a request (verified caller)", security: [{ bearer: [] }], responses: { 202: { description: "Filed" } } } },
      "/api/v1/requests/{id}": { get: { summary: "Status of your own request", security: [{ bearer: [] }], parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { 200: { description: "Status" } } } },
    },
    components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
  };
}

export { TOOL_SCHEMAS };
