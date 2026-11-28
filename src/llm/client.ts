import fs from "node:fs";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import { config, features } from "../config.js";
import { MOCK_OUTPUTS } from "./mock.js";

let client: Anthropic | null = null;
const getClient = () => (client ??= new Anthropic({ timeout: 120_000, maxRetries: 2 }));

export class LlmError extends Error {}

type Content = Anthropic.Beta.BetaContentBlockParam[];

/**
 * One focused, structured Claude call. Output is constrained to the zod schema,
 * validated again with zod, and retried once on validation failure.
 * Server-side refusal fallbacks are on (`fallbacks: "default"`).
 */
export async function callStructured<S extends z.ZodType>(opts: {
  label: string;
  schema: S;
  system: string;
  content: Content | string;
  effort: "low" | "medium" | "high";
  maxTokens?: number;
}): Promise<z.infer<S>> {
  if (!features.llm()) throw new LlmError("Claude is not configured (set ANTHROPIC_API_KEY).");
  if (config.LLM_MOCK) {
    const mocked = opts.schema.safeParse(MOCK_OUTPUTS[opts.label]);
    if (!mocked.success) throw new LlmError(`No valid mock output for "${opts.label}"`);
    console.log(`[llm:${opts.label}] MOCK`);
    return mocked.data;
  }
  const content: Content = typeof opts.content === "string" ? [{ type: "text", text: opts.content }] : opts.content;

  let lastError = "";
  let maxTokens = opts.maxTokens ?? 16000;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const retryNote: Content = lastError
      ? [{ type: "text", text: `Your previous answer failed validation: ${lastError}. Return valid JSON matching the schema.` }]
      : [];
    const t0 = Date.now();
    let res;
    try {
      res = await getClient().beta.messages.parse({
        model: config.ANTHROPIC_MODEL,
        max_tokens: maxTokens,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: opts.system,
        messages: [{ role: "user", content: [...content, ...retryNote] }],
        output_config: { effort: opts.effort, format: betaZodOutputFormat(opts.schema) },
      });
    } catch (e) {
      if (e instanceof Anthropic.APIError && e.status === undefined) throw new LlmError(`Claude unreachable: ${e.message}`);
      if (e instanceof Anthropic.AuthenticationError) throw new LlmError("Claude rejected the API key.");
      if (e instanceof Anthropic.RateLimitError) throw new LlmError("Claude rate limit hit, try again in a minute.");
      if (e instanceof Anthropic.APIError) throw new LlmError(`Claude API error ${e.status}: ${e.message}`);
      // Anything else here is most likely a JSON/zod parse failure inside .parse()
      lastError = e instanceof Error ? e.message.slice(0, 300) : String(e);
      console.warn(`[llm:${opts.label}] attempt ${attempt} parse error: ${lastError}`);
      continue;
    }
    console.log(
      `[llm:${opts.label}] ${res.model} ${Date.now() - t0}ms in=${res.usage.input_tokens} out=${res.usage.output_tokens} stop=${res.stop_reason}`,
    );
    if (res.stop_reason === "refusal") throw new LlmError("Claude declined this request.");
    if (res.stop_reason === "max_tokens") {
      lastError = "output was cut off (too long)";
      maxTokens *= 2; // thinking counts toward max_tokens; give the retry more room
      continue;
    }
    const checked = opts.schema.safeParse(res.parsed_output);
    if (checked.success) return checked.data;
    lastError = checked.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ").slice(0, 300);
    console.warn(`[llm:${opts.label}] attempt ${attempt} validation error: ${lastError}`);
  }
  throw new LlmError(`Claude returned invalid output twice (${lastError}).`);
}

function mediaType(buf: Buffer): "image/jpeg" | "image/png" | "image/webp" | "image/gif" {
  if (buf[0] === 0x89 && buf[1] === 0x50) return "image/png";
  if (buf.subarray(0, 4).toString() === "RIFF") return "image/webp";
  if (buf.subarray(0, 3).toString() === "GIF") return "image/gif";
  return "image/jpeg";
}

export function imageBlocks(paths: string[]): Content {
  return paths.map((p) => {
    const buf = fs.readFileSync(p);
    return { type: "image" as const, source: { type: "base64" as const, media_type: mediaType(buf), data: buf.toString("base64") } };
  });
}
