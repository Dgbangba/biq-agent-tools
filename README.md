# biq-agent-tools

**Blockchain IQ pay-per-call crypto market intelligence, as Vercel AI SDK tools.**

An AI agent buys exactly the data it needs — a $0.01 market brief, a $0.05
event-risk scan, one chain's on-chain activity — paying per call in USDC on
Base over the open [x402](https://www.x402.org) protocol. No account, no API
key, no subscription: the agent's wallet is the credential, and every payment
settles on-chain with a public transaction hash.

Built for the Blockchain IQ Happy Holidays Build Contest (Vercel AI SDK slot).

## Quickstart (paid call in ~2 minutes)

Prerequisites: Node.js 20+, and a wallet holding a few cents of **USDC on
Base**. Use a *dedicated* wallet with a small balance — never a main wallet.
You do **not** need ETH: in x402's exact scheme the facilitator pays gas.

```bash
git clone <this-repo>
cd biq-agent-tools
npm install

cp .env.example .env
# edit .env: set AGENT_PRIVATE_KEY to your dedicated wallet's private key

npm run sample   # free connectivity check (no wallet needed)
npm run demo     # buys the $0.01 market brief and prints the tx receipt
```

`npm run demo` checks your USDC balance, makes one paid call to
`GET /api/x402/v1/brief`, and prints the brief plus the settlement receipt:

```
--- payment receipt ---
Paid:    $0.0100 USDC on Base
Tx hash: 0x…
Verify:  https://basescan.org/tx/0x…
```

## Run the agent

With any one model credential set (`AI_GATEWAY_API_KEY`, `OPENAI_API_KEY`, or
`ANTHROPIC_API_KEY`):

```bash
npm run agent -- "What is the risk picture for BTC this week?"
```

The agent sees each tool's price, starts with the $0.01 brief, buys deeper
data only when the question needs it, cites as-of dates, and ends with a
spend report (total USDC + tx hashes).

## Tools

| Tool | Endpoint | Price | What it returns |
| --- | --- | --- | --- |
| `getMarketBrief` | `GET /brief` | $0.01 | BTC/ETH/SOL/XRP moves, next-48h events, risk flags |
| `getEventRisk` | `GET /event-risk` | $0.05 | Dated macro/crypto events with importance + sources |
| `getNetworkActivity` | `GET /network/{chain}` | $0.03 | One chain's activity + 7-day change + analyst read |
| `getStablecoinSnapshot` | `GET /stablecoins` | $0.02 | USDC/EURC supply, issuance split, freeze risk |
| `getMacroIndicators` | `GET /macro` | $0.05 | GDP, CPI, PCE, jobs, yields, oil, gold, silver |
| `getCalendar` | `GET /calendar` | $0.03 | 90-day economic + crypto calendar |
| `getFreeSample` | `GET /sample` | free | Bitcoin latest-day activity (connectivity check) |
| `getSpendReport` | local | free | Session spend + settlement tx hashes |

Paid tools return `{ ok, costUsd, txHash, explorerUrl, data }`, so the model
can account for every cent it spends. Failures return `{ ok: false, error }`
— errors are never charged by Blockchain IQ, and our safeguards refuse
*before* signing, so a refusal also costs nothing.

## Spending safeguards

An agent with a wallet needs hard limits, not good intentions. Every payment
passes four gates before anything is signed:

1. **Network pin** — only Base (`eip155:8453`) is registered; the client
   cannot pay on any other network.
2. **payTo allowlist** — only Blockchain IQ's published payTo address
   (from the free catalog / agent index) is payable, in Base USDC, via the
   exact scheme. A spoofed 402 pointing elsewhere is filtered out.
3. **Per-call cap** — `MAX_USDC_PER_CALL` (default $0.10), enforced by the
   x402 client's spend controls. Blockchain IQ recommends ≤ $2.00; our
   priciest tool is $0.05, so the default is far tighter.
4. **Daily budget** — `DAILY_BUDGET_USDC` (default $1.00), checked against
   an append-only spend ledger before signing. Set `BIQ_LEDGER_PATH` to
   persist the ledger across restarts.

Every settled payment is recorded with its tx hash and is visible to the
agent via `getSpendReport`. Secrets live only in `.env` (gitignored) and are
never logged.

## How the payment works

```
agent ──GET /brief────────────────▶ Blockchain IQ
      ◀─402 PAYMENT-REQUIRED────────  (price, payTo, asset, network)
agent ──GET /brief + PAYMENT-SIGNATURE (EIP-3009 USDC authorization)─▶
      ◀─200 data + PAYMENT-RESPONSE─  (settlement tx hash)
```

The client is `@x402/fetch` + `@x402/evm` (`ExactEvmScheme`) with a viem
signer. The authorization is signed locally; the facilitator settles it
on-chain and pays the gas, which is why the agent wallet needs USDC only.

## Use it in your own AI SDK app

```ts
import { generateText, stepCountIs } from "ai";
import { loadConfig } from "./src/config.js";
import { createBiqClient } from "./src/client.js";
import { createBiqTools } from "./src/tools.js";

const tools = createBiqTools(createBiqClient(loadConfig()));

const { text } = await generateText({
  model: "anthropic/claude-sonnet-4.5", // any AI SDK model
  tools,
  stopWhen: stepCountIs(10),
  prompt: "Brief me on crypto markets and flag this week's event risk.",
});
```

## Tests

```bash
npm test        # mocked x402 server: full 402 → pay → receipt flow,
                # cap refusal, payTo-mismatch refusal, budget refusal,
                # API-error handling, tool result shapes
npm run typecheck
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `AGENT_PRIVATE_KEY` | — | Dedicated wallet key (Base USDC). Required for paid calls. |
| `MAX_USDC_PER_CALL` | `0.10` | Hard per-payment cap in USD |
| `DAILY_BUDGET_USDC` | `1.00` | Hard daily budget in USD |
| `BIQ_LEDGER_PATH` | — | Optional JSON file for a persistent spend ledger |
| `BIQ_PAYTO` | published address | Override if Blockchain IQ rotates its payTo (verify via the agent index first) |
| `AI_GATEWAY_API_KEY` / `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | — | One is needed for `npm run agent` only |

## Notes

- Data is market data and analysis, not investment advice (Blockchain IQ's
  own disclaimer, carried in every response).
- Prices above are from the live catalog (`GET /api/x402/v1`); the 402
  challenge always controls the actual price, and the caps above bound what
  this client will ever sign.
- Run the demo with `BIQ_WRITE_EVIDENCE=1` to write
  `evidence/paid-call-receipt.json` with your settlement receipt (tx hash,
  amount, response summary) — handy for auditing or contest submissions.

## License

MIT — see [LICENSE](LICENSE).
