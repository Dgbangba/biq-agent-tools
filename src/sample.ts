import { loadConfig } from "./config.js";
import { createBiqClient } from "./client.js";

/**
 * Free connectivity check — no wallet, no payment.
 *
 *   npm run sample
 *
 * Fetches Blockchain IQ's free sample (Bitcoin's latest-day network
 * activity) so you can verify the API is reachable and the response shape
 * parses before funding a wallet.
 */
async function main(): Promise<void> {
  const client = createBiqClient(loadConfig());
  const sample = await client.getFree<{
    data?: {
      chain?: string;
      title?: string;
      asOf?: string;
      transactions?: { value?: number; unit?: string };
      activeAddresses?: { value?: number; unit?: string };
      fees?: { value?: number; unit?: string };
    };
  }>("/sample");

  const d = sample.data;
  console.log(`Free sample OK: ${d?.title} (${d?.chain}), as of ${d?.asOf}`);
  console.log(`  transactions:    ${d?.transactions?.value} ${d?.transactions?.unit}`);
  console.log(`  active addresses: ${d?.activeAddresses?.value} ${d?.activeAddresses?.unit}`);
  console.log(`  fees:             ${d?.fees?.value} ${d?.fees?.unit}`);
  console.log("\nAPI reachable. Fund a wallet and run `npm run demo` for the paid call.");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
