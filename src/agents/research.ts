import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import type { LLMProvider, LLMUsage } from "../schema/providers.js";

const SYSTEM_PROMPT_PATH = path.join(process.cwd(), "prompts", "researcher.md");

const ResearchResult = z.object({
  summary: z.string(),
  key_facts: z.array(z.string()),
  mood: z.string(),
  sources: z.array(z.string()),
});
export type ResearchResult = z.infer<typeof ResearchResult>;

export interface ResearchOutput {
  data: ResearchResult;
  usage: LLMUsage;
}

export async function research(
  llm: LLMProvider,
  topic: string,
  searchProvider?: string,
): Promise<ResearchOutput> {
  let systemPrompt =
    "You are a research assistant. Given a topic, analyze the provided web search results and produce a structured research summary with key facts, mood/tone, and sources.";

  try {
    systemPrompt = fs.readFileSync(SYSTEM_PROMPT_PATH, "utf-8");
  } catch {
    // Use default prompt if file doesn't exist
  }

  let searchContext = "";
  const tavilyKey = process.env.TAVILY_API_KEY;
  const shouldUseTavily =
    searchProvider === "tavily" || (searchProvider !== "none" && Boolean(tavilyKey));

  if (shouldUseTavily && tavilyKey) {
    try {
      const resp = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tavilyKey}`,
        },
        body: JSON.stringify({
          query: topic,
          search_depth: "basic",
          max_results: 5,
        }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          results?: Array<{ title?: string; url?: string; content?: string }>;
        };
        if (data.results?.length) {
          searchContext =
            "\n\nWeb search results:\n" +
            data.results
              .map((r, i) => `[${i + 1}] ${r.title} (${r.url}): ${r.content}`)
              .join("\n");
        }
      } else {
        console.warn(`[research] Tavily HTTP ${resp.status}, continuing without web results`);
      }
    } catch (err) {
      console.warn(`[research] Direct Tavily fetch failed, continuing without web results: ${err}`);
    }
  }

  const result = await llm.generate({
    systemPrompt,
    userMessage: `Research this topic for a short-form video script: ${topic}${searchContext}`,
    schema: ResearchResult,
    enableWebSearch: false,
  });
  return { data: result.data, usage: result.usage };
}