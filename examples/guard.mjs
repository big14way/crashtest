// A minimal loan guard, the kind of bot Crashtest is for.
// It watches one MUSD loan and adds BTC collateral when the ratio gets close
// to the 110% minimum. Run it against a Crashtest copy, then crash the price:
//
//   crashtest up
//   crashtest open --debt 10000 --ratio 140 --from 1
//   node examples/guard.mjs                       # in a second terminal
//   crashtest crash --to -40% --keeper 2          # in a third
//
// The report says "rescued" if the guard acted in time, "liquidated" if not.
import { createPublicClient, createWalletClient, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const RPC = process.env.RPC ?? "http://127.0.0.1:8545";
// Dev account 1 on every anvil node. Never use this key on a real network.
const account = privateKeyToAccount(
  process.env.PRIVATE_KEY ?? "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
);
const ACT_BELOW = 1.25; // top up when the ratio is under 125%
const TARGET = 1.6; // back to 160%

// Mezo mainnet. On testnet use the addresses from mezo-org/musd deployments.
const PRICE_FEED = "0xc5aC5A8892230E0A3e1c473881A2de7353fFcA88";
const TROVE_MANAGER = "0x94AfB503dBca74aC3E4929BACEeDfCe19B93c193";
const BORROWER_OPERATIONS = "0x44b1bac67dDA612a41a58AAf779143B181dEe031";
const ZERO = "0x0000000000000000000000000000000000000000";

const abi = parseAbi([
  "function fetchPrice() view returns (uint256)",
  "function getTroveStatus(address) view returns (uint8)",
  "function getEntireDebtAndColl(address) view returns (uint256 coll, uint256 principal, uint256 interest, uint256, uint256, uint256)",
  "function addColl(address upperHint, address lowerHint) payable",
]);

const transport = http(RPC);
const client = createPublicClient({ transport, pollingInterval: 250 });
const wallet = createWalletClient({ account, transport });
const chain = { id: await client.getChainId(), name: "Mezo", nativeCurrency: { name: "Bitcoin", symbol: "BTC", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } };

console.log(`Guarding the loan of ${account.address}: top up under ${ACT_BELOW * 100}%`);

let busy = false;
client.watchBlockNumber({
  pollingInterval: 500,
  onBlockNumber: async () => {
    if (busy) return;
    busy = true;
    try {
      const status = await client.readContract({ address: TROVE_MANAGER, abi, functionName: "getTroveStatus", args: [account.address] });
      if (status !== 1) return;
      const price = await client.readContract({ address: PRICE_FEED, abi, functionName: "fetchPrice" });
      const [coll, principal, interest] = await client.readContract({ address: TROVE_MANAGER, abi, functionName: "getEntireDebtAndColl", args: [account.address] });
      const debt = principal + interest;
      const ratio = Number((coll * price) / debt) / 1e18;
      if (ratio >= ACT_BELOW) return;

      // Collateral needed for the target ratio at this price, minus what is already locked.
      const needed = (debt * BigInt(Math.round(TARGET * 1000)) * 10n ** 18n) / (price * 1000n) - coll;
      const hash = await wallet.writeContract({
        chain, address: BORROWER_OPERATIONS, abi, functionName: "addColl", args: [ZERO, ZERO], value: needed, gas: 1_500_000n,
      });
      await client.waitForTransactionReceipt({ hash });
      console.log(`ratio ${(ratio * 100).toFixed(1)}% at BTC $${(Number(price) / 1e18).toFixed(0)}: added ${(Number(needed) / 1e18).toFixed(5)} BTC`);
    } catch (error) {
      console.error(`guard error: ${error.shortMessage ?? error.message}`);
    } finally {
      busy = false;
    }
  },
});
