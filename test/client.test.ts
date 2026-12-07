import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { BASE_USDC, BIQ_PAYTO_BASE, type BiqConfig } from "../src/config.js";
import {
  BiqApiError,
  PaymentRefusedError,
  createBiqClient,
} from "../src/client.js";
import { createBiqTools } from "../src/tools.js";

/**
 * Tests run against a mocked Blockchain IQ server: no network, no real
 * funds. The mock speaks real x402 v2 (PAYMENT-REQUIRED challenge →
 * PAYMENT-SIGNATURE retry → PAYMENT-RESPONSE settlement), and the client
 * signs with a throwaway local key, so the full payment path — policy
 * filter, spend cap, budget hook, receipt parsing, ledger — is exercised.
 */

const TEST_KEY = generatePrivateKey();
const TEST_ACCOUNT = privateKeyToAccount(TEST_KEY);
const ATTACKER_PAYTO = "0x000000000000000000000000000000000000dEaD";

function testConfig(overrides: Partial<BiqConfig> = {}): BiqConfig {
  return {
    privateKey: TEST_KEY,
    maxUsdcPerCall: 0.1,
    dailyBudgetUsdc: 1.0,
    allowedPayTo: [BIQ_PAYTO_BASE.toLowerCase()],
    ...overrides,
  };
}

function paymentRequiredHeader(amount: string, payTo: string): string {
  const challenge = {
    x402Version: 2,
    error: "Payment required",
    resource: {
      url: "https://www.blockchainiq.co/api/x402/v1/brief",
      description: "Crypto Market Brief for Agents",
      mimeType: "application/json",
    },
    accepts: [
      {
        scheme: "exact",
        network: "eip155:8453",
        amount,
        asset: BASE_USDC,
        payTo,
        maxTimeoutSeconds: 300,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
  return Buffer.from(JSON.stringify(challenge)).toString("base64");
}

function paymentResponseHeader(txHash: string): string {
  const settle = {
    success: true,
    transaction: txHash,
    network: "eip155:8453",
    payer: TEST_ACCOUNT.address,
  };
  return Buffer.from(JSON.stringify(settle)).toString("base64");
}

interface MockServer {
  fetch: typeof fetch;
  calls: { url: string; paymentSignature?: string }[];
}

/** Mock that 402s until a PAYMENT-SIGNATURE header arrives, then serves data. */
function mockPaidServer(amount = "10000", payTo = BIQ_PAYTO_BASE): MockServer {
  const calls: MockServer["calls"] = [];
  const fetchImpl = (async (...args: Parameters<typeof fetch>) => {
    const [input, init] = args;
    const url = input instanceof Request ? input.url : String(input);
    const headers =
      input instanceof Request ? input.headers : new Headers(init?.headers);
    const signature = headers.get("payment-signature") ?? undefined;
    calls.push({ url, paymentSignature: signature });

    if (!signature) {
      return new Response(JSON.stringify({ error: "Payment required" }), {
        status: 402,
        headers: {
          "content-type": "application/json",
          "payment-required": paymentRequiredHeader(amount, payTo),
        },
      });
    }
    return new Response(
      JSON.stringify({ source: "Blockchain IQ", data: { asOf: "2026-12-07" } }),
      {
        status: 200,
        headers: {
          "content-type": "application/json",
          "payment-response": paymentResponseHeader("0x" + "ab".repeat(32)),
        },
      },
    );
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}

describe("free calls", () => {
  it("fetches the free sample without any payment", async () => {
    let seenSignature: string | null = "unset";
    const fetchImpl = (async (...args: Parameters<typeof fetch>) => {
      seenSignature = new Headers(args[1]?.headers).get("payment-signature");
      return new Response(JSON.stringify({ data: { chain: "btc" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const client = createBiqClient(testConfig({ privateKey: undefined }), fetchImpl);
    const data = await client.getFree<{ data: { chain: string } }>("/sample");
    assert.equal(data.data.chain, "btc");
    assert.equal(seenSignature, null);
    assert.equal(client.ledger.all().length, 0);
  });
});

describe("paid calls", () => {
  it("completes the 402 → pay → data flow and returns a receipt", async () => {
    const server = mockPaidServer();
    const client = createBiqClient(testConfig(), server.fetch);

    const { data, receipt } = await client.getPaid<{ data: { asOf: string } }>("/brief");

    assert.equal(data.data.asOf, "2026-12-07");
    assert.equal(server.calls.length, 2);
    assert.equal(server.calls[0].paymentSignature, undefined);
    assert.ok(server.calls[1].paymentSignature, "retry must carry PAYMENT-SIGNATURE");
    assert.equal(receipt?.amountUsd, 0.01);
    assert.equal(receipt?.txHash, "0x" + "ab".repeat(32));
    assert.equal(receipt?.payTo.toLowerCase(), BIQ_PAYTO_BASE.toLowerCase());
    assert.match(receipt?.explorerUrl ?? "", /basescan\.org\/tx\/0xab/);

    const entries = client.ledger.all();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].amountUsd, 0.01);
    assert.equal(entries[0].resource, "/brief");
    assert.equal(client.ledger.spentOn(), 0.01);
  });

  it("refuses to pay above the per-call cap, before signing", async () => {
    const server = mockPaidServer("500000"); // $0.50 ask, cap is $0.10
    const client = createBiqClient(testConfig(), server.fetch);

    await assert.rejects(client.getPaid("/brief"), PaymentRefusedError);
    assert.equal(server.calls.length, 1, "must never retry with a payment");
    assert.equal(client.ledger.all().length, 0);
  });

  it("refuses to pay a payTo that is not Blockchain IQ's", async () => {
    const server = mockPaidServer("10000", ATTACKER_PAYTO);
    const client = createBiqClient(testConfig(), server.fetch);

    await assert.rejects(client.getPaid("/brief"), PaymentRefusedError);
    assert.equal(server.calls.length, 1);
    assert.equal(client.ledger.all().length, 0);
  });

  it("refuses when the daily budget would be exceeded", async () => {
    const server = mockPaidServer("50000"); // $0.05 ask
    const client = createBiqClient(
      testConfig({ dailyBudgetUsdc: 1.0 }),
      server.fetch,
    );
    client.ledger.record({
      at: new Date().toISOString(),
      resource: "/earlier",
      amountUsd: 0.99,
      network: "eip155:8453",
      txHash: "0x" + "cd".repeat(32),
    });

    await assert.rejects(client.getPaid("/event-risk"), PaymentRefusedError);
    assert.equal(server.calls.length, 1);
    assert.equal(client.ledger.all().length, 1, "no new payment recorded");
  });

  it("surfaces API errors without recording a payment", async () => {
    const fetchImpl = (async () =>
      new Response("upstream exploded", { status: 500 })) as typeof fetch;
    const client = createBiqClient(testConfig(), fetchImpl);

    await assert.rejects(client.getPaid("/brief"), BiqApiError);
    assert.equal(client.ledger.all().length, 0);
  });

  it("refuses paid calls when no wallet is configured", async () => {
    const server = mockPaidServer();
    const client = createBiqClient(
      testConfig({ privateKey: undefined }),
      server.fetch,
    );
    await assert.rejects(client.getPaid("/brief"), PaymentRefusedError);
    assert.equal(server.calls.length, 0);
  });
});

describe("AI SDK tools", () => {
  it("getMarketBrief returns data with cost and tx hash", async () => {
    const server = mockPaidServer();
    const tools = createBiqTools(createBiqClient(testConfig(), server.fetch));
    const result = (await tools.getMarketBrief.execute!(
      {},
      { toolCallId: "t1", messages: [], context: {} },
    )) as { ok: boolean; costUsd: number; txHash?: string };
    assert.equal(result.ok, true);
    assert.equal(result.costUsd, 0.01);
    assert.equal(result.txHash, "0x" + "ab".repeat(32));
  });

  it("tools report refusal as a value the model can react to", async () => {
    const server = mockPaidServer("500000");
    const tools = createBiqTools(createBiqClient(testConfig(), server.fetch));
    const result = (await tools.getMarketBrief.execute!(
      {},
      { toolCallId: "t2", messages: [], context: {} },
    )) as { ok: boolean; error?: string };
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /Payment refused/);
  });

  it("getSpendReport reflects the ledger", async () => {
    const server = mockPaidServer();
    const client = createBiqClient(testConfig(), server.fetch);
    await client.getPaid("/brief");
    const tools = createBiqTools(client);
    const result = (await tools.getSpendReport.execute!(
      {},
      { toolCallId: "t3", messages: [], context: {} },
    )) as { data: { spentTodayUsd: number; payments: unknown[] } };
    assert.equal(result.data.spentTodayUsd, 0.01);
    assert.equal(result.data.payments.length, 1);
  });
});
