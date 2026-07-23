import type { AppConfig } from "../config.js";
import { normalizeGenerationMetadata } from "../releases/generation-metadata.js";
import type { Agent, AgentContext, AgentResult } from "../types.js";
import { WorkspaceTools, type ToolName } from "./tools.js";

interface ToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

interface AssistantMessage {
  role: "assistant";
  content: string | null;
  tool_calls?: ToolCall[];
}

interface OpenRouterResponse {
  choices?: Array<{
    message?: AssistantMessage;
  }>;
  error?: { message?: string };
}

type ConversationMessage =
  | { role: "system" | "user"; content: string }
  | AssistantMessage
  | { role: "tool"; tool_call_id: string; content: string };

const TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "list_files",
      description: "List editable files recursively in the mutable frontend workspace.",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "Relative directory, defaulting to ." } },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read one UTF-8 text file from the mutable frontend workspace.",
      parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create or completely replace one UTF-8 text file in the mutable frontend workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string" },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "delete_file",
      description: "Delete a file or directory from the mutable frontend workspace.",
      parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "finish",
      description: "Finish after the requested frontend changes have been written.",
      parameters: {
        type: "object",
        properties: {
          summary: { type: "string" },
          title: {
            type: "string",
            description: "A short human-readable title, approximately two to six words.",
          },
          category: {
            type: "string",
            enum: ["game", "tool", "art", "website", "experiment"],
          },
        },
        required: ["summary", "title", "category"],
        additionalProperties: false,
      },
    },
  },
] as const;

const SYSTEM_PROMPT = `You are the coding agent for one globally shared, mutable frontend website.

The visitor's prompt is authoritative for the generated frontend. Make the requested change, even when it radically replaces or intentionally breaks the current site. Do not merely explain how to do it.

You have access only to the complete mutable frontend workspace through file tools. You cannot and must not access the queue, host application, environment variables, credentials, or control-plane source. Keep the project frontend-only. You may change package.json and use frontend npm packages. Inspect relevant files before editing. Call finish only after writing all required changes. When you finish, provide a short gallery title and choose exactly one category: game, tool, art, website, or experiment.`;

function parseArguments(value: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(value || "{}");
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Tool arguments must be a JSON object.");
  }
  return parsed as Record<string, unknown>;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export class OpenRouterAgent implements Agent {
  readonly #config: AppConfig;

  constructor(config: AppConfig) {
    this.#config = config;
  }

  async edit(
    workspace: string,
    prompt: string,
    context: AgentContext,
  ): Promise<AgentResult> {
    if (!this.#config.openRouterApiKey) {
      throw new Error(
        "OPENROUTER_API_KEY is not configured. Add it to .env or enable MOCK_AGENT.",
      );
    }

    const tools = new WorkspaceTools(workspace);
    const errorContext = context.previousBuildError
      ? `\n\nThe currently published version failed to build. Its latest build output is:\n---\n${context.previousBuildError}\n---`
      : "";
    const messages: ConversationMessage[] = [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: `${prompt}${errorContext}` },
    ];

    for (let turn = 0; turn < this.#config.agentMaxTurns; turn += 1) {
      const assistant = await this.#complete(messages);
      messages.push(assistant);

      const calls = assistant.tool_calls ?? [];
      if (calls.length === 0) {
        return {
          summary: assistant.content?.trim() || "Agent finished without a summary.",
          model: this.#config.openRouterModel,
          metadata: normalizeGenerationMetadata(prompt),
        };
      }

      for (const call of calls) {
        let result: unknown;
        try {
          const argumentsValue = parseArguments(call.function.arguments);
          if (call.function.name === "finish") {
            const summary = argumentsValue.summary;
            return {
              summary: typeof summary === "string" ? summary : "Frontend updated.",
              model: this.#config.openRouterModel,
              metadata: normalizeGenerationMetadata(prompt, {
                title: argumentsValue.title,
                category: argumentsValue.category,
              }),
            };
          }

          const supported: ToolName[] = [
            "list_files",
            "read_file",
            "write_file",
            "delete_file",
          ];
          if (!supported.includes(call.function.name as ToolName)) {
            throw new Error(`Unknown tool: ${call.function.name}`);
          }
          result = await tools.execute(
            call.function.name as ToolName,
            argumentsValue,
          );
        } catch (error) {
          result = {
            error: error instanceof Error ? error.message : String(error),
          };
        }

        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify(result),
        });
      }
    }

    throw new Error(`Agent exceeded ${this.#config.agentMaxTurns} editing turns.`);
  }

  async #complete(messages: ConversationMessage[]): Promise<AssistantMessage> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.#config.openRouterApiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "https://build-a-website-together.local",
          "X-OpenRouter-Title": "Build a Website Together",
        },
        body: JSON.stringify({
          model: this.#config.openRouterModel,
          messages,
          tools: TOOL_DEFINITIONS,
          provider: { require_parameters: true },
        }),
      });

      if (!response.ok) {
        const detail = await response.text();
        const retryable = [429, 502, 503].includes(response.status);
        if (retryable && attempt < 2) {
          const retryAfter = Number(response.headers.get("retry-after"));
          const wait = Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1_000, 10_000)
            : 1_000 * 2 ** attempt;
          await delay(wait);
          continue;
        }
        throw new Error(`OpenRouter ${response.status}: ${detail.slice(0, 2_000)}`);
      }

      const payload = (await response.json()) as OpenRouterResponse;
      const message = payload.choices?.[0]?.message;
      if (!message) {
        throw new Error(payload.error?.message || "OpenRouter returned no assistant message.");
      }
      return message;
    }

    throw new Error("OpenRouter request exhausted its retries.");
  }
}
