import { tool } from "ai";
import { z } from "zod";
import type { BiqClient, BiqResult } from "./client.js";

/**
 * Vercel AI SDK tools that buy Blockchain IQ market intelligence by the call.
 *
 * Every paid tool states its price in its description so the model can reason
 * about cost before spending, and returns the settlement receipt (tx hash,
 * amount) next to the data so spend is auditable in the conversation.
 * Payments run under the safeguards in client.ts: Base-only, payTo
 * allowlist, per-call cap, daily budget.
 */

function paidResult<T>(result: BiqResult<T>) {
  return {
    ok: true as const,
    costUsd: result.receipt?.amountUsd ?? 0,
    txHash: result.receipt?.txHash,
    explorerUrl: result.receipt?.explorerUrl,
    data: result.data,
  };
}

function errorResult(err: unknown) {
  return {
    ok: false as const,
    costUsd: 0,
    error: err instanceof Error ? err.message : String(err),
  };
}

export function createBiqTools(client: BiqClient) {
  return {
    getMarketBrief: tool({
      description:
        "Crypto market brief in one call: BTC, ETH, SOL and XRP prices with " +
        "24h/7d/30d moves, scheduled macro and crypto events in the next 48 " +
        "hours, and short risk flags. Refreshed every minute. " +
        "Costs $0.01 USDC (paid via x402 on Base). Start here — it is the " +
        "cheapest way to orient before buying deeper data.",
      inputSchema: z.object({}),
      execute: async () => {
        try {
          return paidResult(await client.getPaid("/brief"));
        } catch (err) {
          return errorResult(err);
        }
      },
    }),

    getEventRisk: tool({
      description:
        "Scheduled market-moving events (US CPI/jobs/GDP/PCE/PPI releases, " +
        "FOMC/ECB/BoJ decisions, Treasury auctions, crypto milestones) with " +
        "importance 1-3 and official sources. Costs $0.05 USDC. Use before " +
        "any trade or scheduled action to see what is on the calendar.",
      inputSchema: z.object({
        days: z
          .number()
          .int()
          .min(1)
          .max(90)
          .default(7)
          .describe("Lookahead window in days (1-90, default 7)"),
        minImportance: z
          .number()
          .int()
          .min(1)
          .max(3)
          .default(1)
          .describe("Minimum importance 1-3 (default 1 = everything)"),
      }),
      execute: async ({ days, minImportance }) => {
        try {
          const q = new URLSearchParams({
            days: String(days),
            minImportance: String(minImportance),
          });
          return paidResult(await client.getPaid(`/event-risk?${q}`));
        } catch (err) {
          return errorResult(err);
        }
      },
    }),

    getNetworkActivity: tool({
      description:
        "One blockchain's on-chain activity: latest weekly transactions, " +
        "active addresses, fees, blocks, value moved and new accounts with " +
        "7-day change, plus an analyst read per metric. Costs $0.03 USDC. " +
        "Use to judge whether a chain is heating up or cooling down.",
      inputSchema: z.object({
        chain: z
          .string()
          .min(1)
          .describe(
            "Chain slug or symbol, e.g. 'btc', 'eth', 'sol', 'xrp', " +
              "'bitcoin-network', 'ethereum-network', 'solana-network'",
          ),
      }),
      execute: async ({ chain }) => {
        try {
          return paidResult(
            await client.getPaid(`/network/${encodeURIComponent(chain)}`),
          );
        } catch (err) {
          return errorResult(err);
        }
      },
    }),

    getStablecoinSnapshot: tool({
      description:
        "Circle USDC and EURC snapshot across Ethereum, Base and Arbitrum: " +
        "total supply, 1/7/30-day change, 7-day net issuance split by minter " +
        "class, pause flag, blacklist count and last control event. " +
        "Costs $0.02 USDC. Use to watch stablecoin supply and freeze risk.",
      inputSchema: z.object({}),
      execute: async () => {
        try {
          return paidResult(await client.getPaid("/stablecoins"));
        } catch (err) {
          return errorResult(err);
        }
      },
    }),

    getMacroIndicators: tool({
      description:
        "US macro indicators in one call: real GDP growth, CPI, core PCE, " +
        "unemployment, nonfarm payrolls, Fed funds rate, 2y/10y Treasury " +
        "yields, WTI, gold and silver — each with latest value, prior value " +
        "and as-of date. Costs $0.05 USDC. Use for the macro backdrop.",
      inputSchema: z.object({}),
      execute: async () => {
        try {
          return paidResult(await client.getPaid("/macro"));
        } catch (err) {
          return errorResult(err);
        }
      },
    }),

    getCalendar: tool({
      description:
        "Economic and crypto calendar for the next 90 days: US data " +
        "releases with times, FOMC/ECB/BoJ decisions, Treasury auctions and " +
        "crypto milestones, ranked by importance. Costs $0.03 USDC. " +
        "Use for longer-horizon planning than getEventRisk.",
      inputSchema: z.object({}),
      execute: async () => {
        try {
          return paidResult(await client.getPaid("/calendar"));
        } catch (err) {
          return errorResult(err);
        }
      },
    }),

    getFreeSample: tool({
      description:
        "Free sample (no payment): Bitcoin's latest-day network activity " +
        "from AWS Public Blockchain Data. Use to sanity-check connectivity " +
        "and data shapes before spending anything.",
      inputSchema: z.object({}),
      execute: async () => {
        try {
          const data = await client.getFree("/sample");
          return { ok: true as const, costUsd: 0, data };
        } catch (err) {
          return errorResult(err);
        }
      },
    }),

    getSpendReport: tool({
      description:
        "Local spend report (free, no API call): how much USDC this agent " +
        "has spent on Blockchain IQ calls today and in total, with the " +
        "settlement transaction hashes. Check this before buying more data.",
      inputSchema: z.object({}),
      execute: async () => {
        const entries = client.ledger.all();
        return {
          ok: true as const,
          costUsd: 0,
          data: {
            spentTodayUsd: client.ledger.spentOn(),
            totalSpentUsd: client.ledger.totalSpent(),
            payments: entries.map((e) => ({
              at: e.at,
              resource: e.resource,
              amountUsd: e.amountUsd,
              txHash: e.txHash,
            })),
          },
        };
      },
    }),
  };
}
