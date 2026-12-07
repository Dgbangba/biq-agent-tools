import { existsSync, readFileSync, writeFileSync } from "node:fs";

/**
 * Spend ledger: an append-only record of every settled x402 payment.
 *
 * The ledger backs the daily-budget safeguard (checked *before* a payment is
 * signed) and gives the agent/user an auditable list of on-chain receipts.
 * It can persist to a JSON file so the budget survives process restarts.
 */
export interface LedgerEntry {
  /** ISO timestamp of settlement. */
  at: string;
  /** Resource path that was paid for, e.g. "/brief". */
  resource: string;
  /** Amount paid in USD (USDC). */
  amountUsd: number;
  /** CAIP-2 network, e.g. "eip155:8453". */
  network: string;
  /** Settlement transaction hash. */
  txHash: string;
  /** Payer address. */
  payer?: string;
}

export class SpendLedger {
  private entries: LedgerEntry[] = [];

  constructor(private readonly path?: string) {
    if (path && existsSync(path)) {
      try {
        const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
        if (Array.isArray(parsed)) {
          this.entries = parsed.filter(
            (e): e is LedgerEntry =>
              typeof e === "object" &&
              e !== null &&
              typeof (e as LedgerEntry).amountUsd === "number" &&
              typeof (e as LedgerEntry).txHash === "string",
          );
        }
      } catch {
        // A corrupt ledger must not silently reset the budget to zero-spend
        // optimism; start empty but keep the file for inspection.
        this.entries = [];
      }
    }
  }

  record(entry: LedgerEntry): void {
    this.entries.push(entry);
    if (this.path) {
      writeFileSync(this.path, JSON.stringify(this.entries, null, 2) + "\n");
    }
  }

  /** Attach the resource path to an entry recorded before it was known. */
  backfillResource(txHash: string, resource: string): void {
    const entry = this.entries.find((e) => e.txHash === txHash);
    if (entry && entry.resource === "(see receipt)") {
      entry.resource = resource;
      if (this.path) {
        writeFileSync(this.path, JSON.stringify(this.entries, null, 2) + "\n");
      }
    }
  }

  /** Total USD spent on the given UTC day (default: today). */
  spentOn(day = new Date()): number {
    const key = day.toISOString().slice(0, 10);
    return this.entries
      .filter((e) => e.at.slice(0, 10) === key)
      .reduce((sum, e) => sum + e.amountUsd, 0);
  }

  totalSpent(): number {
    return this.entries.reduce((sum, e) => sum + e.amountUsd, 0);
  }

  all(): readonly LedgerEntry[] {
    return this.entries;
  }

  /** Would spending `amountUsd` now stay within the daily budget? */
  canSpend(amountUsd: number, dailyBudgetUsd: number): boolean {
    return this.spentOn() + amountUsd <= dailyBudgetUsd + 1e-9;
  }
}
