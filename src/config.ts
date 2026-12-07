import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Configuration for the Blockchain IQ x402 integration.
 *
 * Everything secret comes from the environment (or a local `.env` file that is
 * gitignored). Nothing secret is ever hard-coded or committed.
 */

// --- tiny .env loader (no dependency; existing env vars win) ----------------
export function loadDotEnv(path = resolve(process.cwd(), ".env")): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

// --- constants ---------------------------------------------------------------

/** Blockchain IQ x402 API base (free catalog lives here too). */
export const BIQ_BASE_URL =
  process.env.BIQ_BASE_URL ?? "https://www.blockchainiq.co/api/x402/v1";

/** Base mainnet, CAIP-2. Payments are pinned to this network. */
export const BASE_NETWORK = "eip155:8453" as const;

/** Native USDC on Base (6 decimals). */
export const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

/**
 * Blockchain IQ's published Base payTo address, taken from the free catalog
 * (GET /api/x402/v1 → paymentRails) and the agent index. The client refuses
 * to pay any other address. Override with BIQ_PAYTO if Blockchain IQ rotates
 * it — always verify against https://www.blockchainiq.co/agent-index.json.
 */
export const BIQ_PAYTO_BASE =
  process.env.BIQ_PAYTO ?? "0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e";

/** Public Base RPC used only for read-only balance checks. */
export const BASE_RPC_URL =
  process.env.BASE_RPC_URL ?? "https://mainnet.base.org";

// --- user-tunable safeguards ---------------------------------------------------

export interface BiqConfig {
  /** Private key of the dedicated agent wallet (Base USDC). Never logged. */
  privateKey?: string;
  /** Hard per-payment cap in USD. The client refuses to sign above this. */
  maxUsdcPerCall: number;
  /** Hard daily budget in USD across all paid calls. */
  dailyBudgetUsdc: number;
  /** payTo allowlist (lowercase addresses). */
  allowedPayTo: string[];
  /** Where the spend ledger is persisted (JSON). Empty = in-memory only. */
  ledgerPath?: string;
}

function parseUsd(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`${name} must be a positive number, got "${value}"`);
  }
  return n;
}

export function loadConfig(): BiqConfig {
  loadDotEnv();
  const privateKey = process.env.AGENT_PRIVATE_KEY;
  if (privateKey && !/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
    throw new Error(
      "AGENT_PRIVATE_KEY must be a 0x-prefixed 32-byte hex private key. " +
        "Use a dedicated wallet with a small USDC balance — never a main wallet.",
    );
  }
  return {
    privateKey,
    // Blockchain IQ's own guidance: per-payment cap of $2.00 or less.
    // We default far lower: the priciest tool here is $0.05.
    maxUsdcPerCall: parseUsd(process.env.MAX_USDC_PER_CALL, 0.1, "MAX_USDC_PER_CALL"),
    dailyBudgetUsdc: parseUsd(process.env.DAILY_BUDGET_USDC, 1.0, "DAILY_BUDGET_USDC"),
    allowedPayTo: [BIQ_PAYTO_BASE.toLowerCase()],
    ledgerPath: process.env.BIQ_LEDGER_PATH || undefined,
  };
}

/** USDC has 6 decimals; convert an atomic amount string to USD. */
export function atomicToUsd(atomic: string): number {
  return Number(BigInt(atomic)) / 1_000_000;
}

export function formatUsd(usd: number): string {
  return `$${usd.toFixed(usd < 0.1 ? 4 : 2)}`;
}
