import { createProviderFromModel } from "@future-agi/omega-core";
import type { ModelProvider } from "@future-agi/omega-core";
import { runTirionAsk } from "./tirion.ts";
import type { Config } from "./config.ts";

type ModelConfig = Pick<Config, "model" | "tirion">;

export function crewModel(
  config: ModelConfig,
  locksmithEnv: Record<string, string>,
): { provider?: ModelProvider; name: string } {
  if (!config.model) return { name: "house rules (no model)" };
  if (config.model !== "tirion") {
    return { provider: createProviderFromModel(config.model), name: config.model };
  }
  const provider: ModelProvider = {
    id: "tirion",
    supports: ["text"],
    async generate(request) {
      const prompt = request.messages
        .map((message) => `${message.role}: ${messageContent(message.content)}`)
        .join("\n\n");
      const result = await runTirionAsk({
        command: config.tirion.command,
        args: config.tirion.args,
        env: { ...config.tirion.env, ...locksmithEnv },
        prompt,
        cwd: process.cwd(),
        signal: request.signal,
      });
      const response = { content: [{ type: "text" as const, text: result.text }] };
      if (result.usage !== undefined) return { ...response, usage: result.usage as never };
      return response;
    },
  };
  return { provider, name: "tirion" };
}

function messageContent(content: unknown): string {
  if (typeof content === "string") return content;
  return JSON.stringify(content);
}
