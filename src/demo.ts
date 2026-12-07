import { mkdirSync, writeFileSync } from "node:fs";
import { createPublicClient, http } from "viem";
import { base } from "viem/chains";
import { BASE_RPC_URL, BASE_USDC, formatUsd, loadConfig } from "./config.js";
import { createBiqClient } from "./client.js";
import { createBiqTools } from "./tools.js";

/**
 * Deterministic paid-call demo — no LLM key needed.
 *
 *   npm run demo
 *
 * Checks the agent wallet's Base USDC balance, buys the $0.01 market brief
 * through the same AI SDK tool the agent uses, and prints the data plus the
 * on-chain settlement receipt (tx hash). This is the fastest way to verify
 * the whole x402 payment path end to end.
 */

const USDC_ABI = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

interface BriefCoin {
  symbol?: string;
  price?: number;
  change24h?: number;
  change7d?: number;
  change30d?: number;
}
interface BriefEnvelope {
  data?: {
    asOf?: string;
    coins?: BriefCoin[];
    events?: { date?: string; time?: string; title?: string; importance?: number }[];
    flags?: string[];
  };
  flagCount?: number;
  eventCount?: number;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const client = createBiqClient(config);

  if (!client.payerAddress) {
    console.error(
      "AGENT_PRIVATE_KEY is not set.\n" +
        "Copy .env.example to .env and set AGENT_PRIVATE_KEY to a dedicated " +
        "wallet's private key, then fund that wallet with at least $0.05 " +
        "USDC on Base (no ETH needed — the x402 facilitator pays gas).",
    );
    process.exit(1);
  }

  // 1. Balance check (read-only).
  const publicClient = createPublicClient({
    chain: base,
    transport: http(BASE_RPC_URL),
  });
  const balance = await publicClient.readContract({
    address: BASE_USDC,
    abi: USDC_ABI,
    functionName: "balanceOf",
    args: [client.payerAddress as `0x${string}`],
  });
  const balanceUsd = Number(balance) / 1_000_000;
  console.log(`Agent wallet: ${client.payerAddress}`);
  console.log(`Base USDC balance: ${formatUsd(balanceUsd)}`);
  if (balanceUsd < 0.01) {
    console.error(
      `\nNot enough USDC for the $0.01 brief. Send at least $0.05 USDC on ` +
        `Base to ${client.payerAddress} and re-run. (No ETH needed.)`,
    );
    process.exit(1);
  }

  // 2. Buy the brief through the AI SDK tool (the exact path the agent uses).
  const tools = createBiqTools(client);
  const briefTool = tools.getMarketBrief;
  if (!briefTool.execute) throw new Error("getMarketBrief tool has no execute");
  console.log("\nBuying the market brief ($0.01 via x402 on Base)...");
  const result = (await briefTool.execute(
    {},
    { toolCallId: "demo-brief", messages: [], context: {} },
  )) as {
    ok: boolean;
    costUsd: number;
    txHash?: string;
    explorerUrl?: string;
    data?: BriefEnvelope;
    error?: string;
  };

  if (!result.ok) {
    console.error(`\nPaid call failed: ${result.error}`);
    process.exit(1);
  }

  // 3. Show the data.
  const brief = result.data?.data;
  console.log(`\nMarket brief (as of ${brief?.asOf ?? "unknown"}):`);
  for (const coin of brief?.coins ?? []) {
    console.log(
      `  ${coin.symbol?.toUpperCase().padEnd(5)} $${coin.price}  ` +
        `24h ${coin.change24h}%  7d ${coin.change7d}%  30d ${coin.change30d}%`,
    );
  }
  console.log(`\nEvents in the next 48h: ${result.data?.eventCount ?? 0}`);
  for (const ev of brief?.events ?? []) {
    console.log(
      `  ${ev.date} ${ev.time ?? ""}  [importance ${ev.importance}] ${ev.title}`,
    );
  }
  console.log(`\nRisk flags: ${result.data?.flagCount ?? 0}`);
  for (const flag of brief?.flags ?? []) console.log(`  - ${flag}`);

  // 4. Show the receipt.
  console.log("\n--- payment receipt ---");
  console.log(`Paid:    ${formatUsd(result.costUsd)} USDC on Base`);
  console.log(`Tx hash: ${result.txHash}`);
  console.log(`Verify:  ${result.explorerUrl}`);
  console.log(
    `Ledger:  ${formatUsd(client.ledger.spentOn())} spent today, ` +
      `${formatUsd(client.ledger.totalSpent())} total`,
  );

  // 5. Optional evidence file (used for the contest submission).
  if (process.env.BIQ_WRITE_EVIDENCE === "1" && result.txHash) {
    mkdirSync("evidence", { recursive: true });
    const evidence = {
      resource: "GET /api/x402/v1/brief",
      at: new Date().toISOString(),
      amountUsd: result.costUsd,
      network: "eip155:8453",
      txHash: result.txHash,
      explorerUrl: result.explorerUrl,
      payer: client.payerAddress,
      responseSummary: {
        asOf: brief?.asOf,
        coins: (brief?.coins ?? []).map((c) => c.symbol),
        eventCount: result.data?.eventCount,
        flagCount: result.data?.flagCount,
      },
    };
    writeFileSync(
      "evidence/paid-call-receipt.json",
      JSON.stringify(evidence, null, 2) + "\n",
    );
    console.log("\nEvidence written to evidence/paid-call-receipt.json");
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
