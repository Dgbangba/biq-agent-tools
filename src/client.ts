import {
  decodePaymentResponseHeader,
  wrapFetchWithPayment,
  x402Client,
  type PaymentRequirements,
} from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";
import { privateKeyToAccount, type LocalAccount } from "viem/accounts";
import {
  BASE_NETWORK,
  BASE_USDC,
  BIQ_BASE_URL,
  atomicToUsd,
  formatUsd,
  type BiqConfig,
} from "./config.js";
import { SpendLedger } from "./ledger.js";

/** The API answered with a non-2xx status (errors are never charged). */
export class BiqApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    readonly path: string,
  ) {
    super(`Blockchain IQ API ${status} on ${path}: ${body.slice(0, 300)}`);
    this.name = "BiqApiError";
  }
}

/** A payment was refused by our own safeguards before anything was signed. */
export class PaymentRefusedError extends Error {
  constructor(reason: string) {
    super(`Payment refused: ${reason}`);
    this.name = "PaymentRefusedError";
  }
}

/** Proof of a settled x402 payment, returned alongside paid data. */
export interface PaymentReceipt {
  /** Settlement transaction hash on Base. */
  txHash: string;
  /** Amount paid in USD (USDC). */
  amountUsd: number;
  /** Address that was paid. */
  payTo: string;
  /** CAIP-2 network, e.g. "eip155:8453". */
  network: string;
  /** Payer (agent wallet) address. */
  payer?: string;
  /** Basescan link for the settlement transaction. */
  explorerUrl: string;
}

export interface BiqResult<T> {
  data: T;
  /** Present when the call was paid for. */
  receipt?: PaymentReceipt;
}

interface SettleResponseLike {
  success?: boolean;
  transaction?: string;
  network?: string;
  payer?: string;
  errorReason?: string;
}

export class BiqClient {
  readonly ledger: SpendLedger;
  readonly account?: LocalAccount;
  private readonly paidFetch?: typeof fetch;
  /** Requirements accepted by the in-flight payment (for receipt building). */
  private pendingRequirements?: PaymentRequirements;
  private lastSettle?: SettleResponseLike;

  constructor(
    private readonly config: BiqConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.ledger = new SpendLedger(config.ledgerPath);
    if (!config.privateKey) return; // free-only mode

    this.account = privateKeyToAccount(config.privateKey as `0x${string}`);

    const client = new x402Client()
      // Only Base is registered: the client cannot pay on any other network.
      .register(BASE_NETWORK, new ExactEvmScheme(this.account))
      // Hard per-payment cap, enforced by the x402 client before signing.
      .setSpendControls({
        maxAmountPerPayment: `$${config.maxUsdcPerCall.toFixed(2)}`,
      })
      // Only ever pay Blockchain IQ's published payTo, in Base USDC,
      // via the exact scheme. Anything else is filtered out pre-signing.
      .registerPolicy((_version, requirements) =>
        requirements.filter(
          (r) =>
            r.scheme === "exact" &&
            r.network === BASE_NETWORK &&
            r.asset.toLowerCase() === BASE_USDC.toLowerCase() &&
            config.allowedPayTo.includes(r.payTo.toLowerCase()),
        ),
      )
      // Daily budget check, still before anything is signed.
      .onBeforePaymentCreation(async ({ selectedRequirements }) => {
        const amountUsd = atomicToUsd(selectedRequirements.amount);
        if (!this.ledger.canSpend(amountUsd, config.dailyBudgetUsdc)) {
          return {
            abort: true,
            reason:
              `daily budget ${formatUsd(config.dailyBudgetUsdc)} would be exceeded ` +
              `(spent today ${formatUsd(this.ledger.spentOn())}, ` +
              `this call ${formatUsd(amountUsd)})`,
          };
        }
        this.pendingRequirements = selectedRequirements;
      })
      // Record every settled payment in the ledger.
      .onPaymentResponse(async ({ settleResponse, requirements }) => {
        this.lastSettle = settleResponse as SettleResponseLike | undefined;
        if (settleResponse?.success && settleResponse.transaction) {
          this.ledger.record({
            at: new Date().toISOString(),
            resource: "(see receipt)",
            amountUsd: atomicToUsd(requirements.amount),
            network: settleResponse.network ?? requirements.network,
            txHash: settleResponse.transaction,
            payer: settleResponse.payer,
          });
        }
      });

    this.paidFetch = wrapFetchWithPayment(this.fetchImpl, client);
  }

  get payerAddress(): string | undefined {
    return this.account?.address;
  }

  /** GET a free resource (catalog, sample, free dashboards). No payment. */
  async getFree<T>(path: string): Promise<T> {
    const res = await this.fetchImpl(`${BIQ_BASE_URL}${path}`, {
      headers: { accept: "application/json" },
    });
    return this.parse<T>(res, path);
  }

  /** GET a paid resource, paying via x402 under all safeguards. */
  async getPaid<T>(path: string): Promise<BiqResult<T>> {
    if (!this.paidFetch) {
      throw new PaymentRefusedError(
        "no agent wallet configured (set AGENT_PRIVATE_KEY to a dedicated " +
          "wallet holding a small USDC balance on Base)",
      );
    }
    this.pendingRequirements = undefined;
    this.lastSettle = undefined;

    let res: Response;
    try {
      res = await this.paidFetch(`${BIQ_BASE_URL}${path}`, {
        headers: { accept: "application/json" },
      });
    } catch (err) {
      // Policy filtered everything out, the cap tripped, or the budget
      // hook aborted: nothing was signed, nothing was spent.
      throw new PaymentRefusedError(
        err instanceof Error ? err.message : String(err),
      );
    }

    const data = await this.parse<T>(res, path);
    return { data, receipt: this.buildReceipt(res, path) };
  }

  private async parse<T>(res: Response, path: string): Promise<T> {
    const text = await res.text();
    if (!res.ok) throw new BiqApiError(res.status, text, path);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new BiqApiError(res.status, `non-JSON response: ${text}`, path);
    }
  }

  private buildReceipt(res: Response, path: string): PaymentReceipt | undefined {
    // Primary source: the PAYMENT-RESPONSE settlement header.
    let settle: SettleResponseLike | undefined;
    const header = res.headers.get("payment-response");
    if (header) {
      try {
        settle = decodePaymentResponseHeader(header) as SettleResponseLike;
      } catch {
        settle = undefined;
      }
    }
    settle ??= this.lastSettle;
    if (!settle?.transaction) return undefined;

    const req = this.pendingRequirements;
    const amountUsd = req ? atomicToUsd(req.amount) : 0;

    // Backfill the resource path on the ledger entry the hook just wrote.
    this.ledger.backfillResource(settle.transaction, path);

    return {
      txHash: settle.transaction,
      amountUsd,
      payTo: req?.payTo ?? "",
      network: settle.network ?? req?.network ?? BASE_NETWORK,
      payer: settle.payer ?? this.payerAddress,
      explorerUrl: `https://basescan.org/tx/${settle.transaction}`,
    };
  }
}

export function createBiqClient(
  config: BiqConfig,
  fetchImpl?: typeof fetch,
): BiqClient {
  return new BiqClient(config, fetchImpl);
}
