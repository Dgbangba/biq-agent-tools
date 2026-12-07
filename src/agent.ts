import { gateway, generateText, stepCountIs, type LanguageModel } from "ai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { loadConfig, formatUsd } from "./config.js";
import { createBiqClient } from "./client.js";
import { createBiqTools } from "./tools.js";

/**
 * The market-intelligence agent: a Vercel AI SDK tool loop over the
 * Blockchain IQ tools. The model sees each tool's price, buys only the data
 * it needs, and reports what it spent (with tx hashes) at the end.
 *
 * Usage: npm run agent -- "What is the risk picture for BTC this week?"
 * Needs one model credential: AI_GATEWAY_API_KEY, OPENAI_API_KEY or
 * ANTHROPIC_API_KEY. (The paid data calls themselves need only the agent
 * wallet's USDC — see `npm run demo` for the no-LLM path.)
 */

function pickModel(): LanguageModel {
  if (process.env.AI_GATEWAY_API_KEY) {
    return gateway(process.env.MODEL_ID ?? "anthropic/claude-sonnet-4.5");
  }
  if (process.env.OPENAI_API_KEY) {
    return createOpenAI()(process.env.OPENAI_MODEL ?? "gpt-4o-mini");
  }
  if (process.env.ANTHROPIC_API_KEY) {
    return createAnthropic()(process.env.ANTHROPIC_MODEL ?? "claude-sonnet-4-5");
  }
  throw new Error(
    "No model credential found. Set AI_GATEWAY_API_KEY, OPENAI_API_KEY or " +
      "ANTHROPIC_API_KEY — or run `npm run demo` for the deterministic " +
      "paid-call demo that needs no LLM key.",
  );
}

const SYSTEM = `You are a crypto market-intelligence analyst with a small USDC budget.
You buy data by the call from Blockchain IQ using your tools. Every paid tool
states its price — be cost-aware:

- Start with getMarketBrief ($0.01) to orient. Buy deeper data only when the
  question needs it (event risk before trades, network activity for chain
  health, macro for backdrop, stablecoins for freeze/supply risk).
- Never repeat a call whose answer you already have in this conversation.
- Cite the as-of dates in the data. Prices and events go stale; say how
  fresh each number is.
- End every answer with a one-line spend report: total USDC spent and the
  settlement tx hash(es). Use getSpendReport if unsure.
- This is market data and analysis, not investment advice. Never promise
  returns or tell the user to buy or sell; lay out the evidence and risks.`;

async function main(): Promise<void> {
  const question =
    process.argv.slice(2).join(" ").trim() ||
    "Give me today's crypto market brief: majors, the next 48h of events, and the main risk flags.";

  const config = loadConfig();
  const client = createBiqClient(config);
  const tools = createBiqTools(client);

  const result = await generateText({
    model: pickModel(),
    system: SYSTEM,
    prompt: question,
    tools,
    stopWhen: stepCountIs(10),
  });

  console.log(result.text);
  console.log("\n--- spend ---");
  console.log(
    `Total spent this session: ${formatUsd(client.ledger.totalSpent())} ` +
      `(${client.ledger.all().length} paid call(s))`,
  );
  for (const e of client.ledger.all()) {
    console.log(`  ${e.resource}  ${formatUsd(e.amountUsd)}  ${e.txHash}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
