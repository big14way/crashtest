# Crashtest

Crashtest drops the BTC price on a local copy of Mezo, so you can watch your app face a real MUSD liquidation before your users do.

```
$ crashtest up                              # a local copy of Mezo mainnet, BTC price on a dial
$ crashtest open --debt 10000 --ratio 140   # a 10,000 MUSD loan at 140%
$ crashtest price -25%                      # BTC falls 25%; the loan is now under the 110% minimum
$ crashtest liquidate --all                 # TroveManager liquidates it, exactly as on mainnet
```

![Crashtest running a staged BTC crash against two loans on a local copy of Mezo mainnet](docs/demo.svg)

[![test](https://github.com/big14way/crashtest/actions/workflows/test.yml/badge.svg)](https://github.com/big14way/crashtest/actions/workflows/test.yml) 4 Solidity fork tests and 10 end-to-end tests run against Mezo mainnet on every push. [Try it in five commands](#try-it); no keys, accounts or funds needed.

**What is different.** Unlike unit tests with a mocked price feed, or scripts that wait for testnet prices to move, Crashtest runs Mezo's deployed contracts (TroveManager, BorrowerOperations, PriceFeed, the Stability Pool) and replaces exactly one thing: the price.

## Why this exists

Three things stop you testing a liquidation on Mezo today:

1. **The price cannot be moved.** On testnet and mainnet BTC costs what it costs. A loan at 150% stays at 150%.
2. **A fork has no price at all.** Mezo serves BTC/USD from the chain itself, at `0x7b7c000000000000000000000000000000000015`. On a local fork that address stops answering, so `PriceFeed.fetchPrice()` reverts and every loan operation fails with it.
3. **The last loan is never liquidated.** The protocol refuses with `TroveManager: nothing to liquidate` when only one loan is open. Mezo mainnet had exactly one open loan on 7 December 2026.

Crashtest fixes all three: it copies the chain with anvil, puts a price source you control at Mezo's price address, and opens one very safe "anchor" loan so that every other loan can be liquidated.

## Try it

You need [Node.js](https://nodejs.org) 20 or newer and [Foundry](https://getfoundry.sh) (for `anvil`).

```
git clone https://github.com/big14way/crashtest
cd crashtest
npm install
npm link            # puts `crashtest` on your PATH
crashtest up
```

Starting takes 30 to 60 seconds on the public RPC. You then have Mezo mainnet at `http://127.0.0.1:8545` with chain id 31612, so wallets, bots and tests work unchanged. Use `crashtest up --network testnet` for a copy of testnet (chain id 31611).

In a second terminal:

```
$ crashtest open --debt 10000 --ratio 140 --from 1
Opened: 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 (dev 1)
  0.29604 BTC locked, 10,210.00 MUSD owed, ratio 140.0%
  Can be liquidated when BTC is below $37,937.40

$ crashtest price 36000
BTC $48,283.97 -> $36,000.00

owner                                                collateral    debt            ratio     liquidated below
---------------------------------------------------  ------------  --------------  --------  ----------------  -----------------
0x70997970C51812dc3A010C7d01b50e0d17dc79C8 (dev 1)   0.29604 BTC   10,210.00 MUSD  104.4%    $37,937.40        CAN BE LIQUIDATED
0x593c427d8C7bf5C555Ed41cd7CB7cCe8C9F15bB5           0.46891 BTC   14,491.56 MUSD  116.5%    $33,994.94
0xa0Ee7A142d267C1f36714E4a8F75612F20a79720 (anchor)  10.00000 BTC  2,001.80 MUSD   17983.8%  $220.19

$ crashtest liquidate --all
Liquidated 0x70997970C51812dc3A010C7d01b50e0d17dc79C8
  tx 0x1b985ea71265078fb8fc5fba0ae7e7a3df2511ec3ff38f50dbe57b379d2e1c16
```

The second loan in that table is the real one from mainnet. It came along with the copy.

## Test a bot against a crash

`crashtest crash` walks the price down in steps, pauses after each one so your app can react, optionally plays the keeper, and then reports what happened to every loan.

The repository includes a 60-line guard bot, [`examples/guard.mjs`](examples/guard.mjs), that adds collateral when its loan drops under 125%. This is a real run with two identical loans, one guarded and one not:

```
$ crashtest open --debt 10000 --ratio 140 --from 1     # guarded
$ crashtest open --debt 10000 --ratio 140 --from 2     # not guarded
$ node examples/guard.mjs &
$ crashtest crash --to -40% --keeper 2

step  1  BTC $46,352.61
...
step  6  BTC $36,695.82   0x3C44...93BC fell under the minimum
step  7  BTC $34,764.46
step  8  BTC $32,833.10   0x593c...5bB5 fell under the minimum; 0x3C44...93BC liquidated
step  9  BTC $30,901.74
step 10  BTC $28,970.38   0x593c...5bB5 liquidated

BTC $48,283.97 -> $28,970.38 in 10 steps

owner                 ratio before  fell under the minimum  outcome               ratio after
--------------------  ------------  ----------------------  --------------------  -----------
0x7099...79C8 (dev 1)  140.0%        never                   rescued               141.2%
0x3C44...93BC (dev 2)  140.0%        step 6 at $36,695.82    liquidated (step 8)   -
0x593c...5bB5          156.2%        step 8 at $32,833.10    liquidated (step 10)  -

Result: 1 rescued, 2 liquidated.
```

(Addresses shortened here; the tool prints them in full.) `--keeper 2` means a loan is liquidated once it has spent two steps under the minimum, which is the window your bot has to act. Add `--report run.json` to keep the result. `status`, `price`, `loans`, `open`, `liquidate` and `crash` take `--json` for machine-readable output.

## Commands

| Command | What it does |
|---|---|
| `crashtest up` | Start a local copy of Mezo mainnet or testnet with a controllable BTC price |
| `crashtest price [30000 \| -20% \| +5%]` | Show or set the BTC price |
| `crashtest loans` | Every open loan, riskiest first, with the price at which it can be liquidated |
| `crashtest open --debt 10000 --ratio 130` | Open a loan from a dev account or any address (`--from`) |
| `crashtest liquidate <owner> \| --all` | Liquidate through `TroveManager.liquidate` |
| `crashtest crash --to -40% --keeper 2` | Staged crash with a report per loan: safe, rescued, liquidated |
| `crashtest warp 30d` | Move the clock so interest accrues |
| `crashtest stale` / `fresh` | Make the price feed stale (MUSD rejects a price older than 60 seconds) and bring it back |
| `crashtest fund <address> --btc 1 --musd 5000` | Give a wallet BTC or MUSD |
| `crashtest snapshot` / `revert <id>` | Save and restore the copy's state between runs |
| `crashtest status` | Price, loan count, total collateral and debt, Stability Pool balance |
| `crashtest install --price 48000` | Add the price source to a Mezo fork you started yourself |

Every command except `up` takes `--rpc <url>` (default `http://127.0.0.1:8545`, or the `CRASHTEST_RPC` variable); `up` takes `--port`. Crashtest refuses to act on anything that is not a local anvil or Hardhat node.

## In Foundry tests

Copy [`contracts/MezoCrashtest.sol`](contracts/MezoCrashtest.sol) and [`contracts/CrashtestOracle.sol`](contracts/CrashtestOracle.sol) into your project. They have no dependencies.

```solidity
import {MezoCrashtest} from "./MezoCrashtest.sol";

function setUp() public {
    vm.createSelectFork("https://rpc-http.mezo.boar.network");
    MezoCrashtest.install(48_000e18);      // the price feed works on the fork again
}

function test_MyVaultSurvivesACrash() public {
    // ... open positions through your contracts ...
    MezoCrashtest.setPrice(30_000e18);     // crash
    // ... assert what your contracts do ...
}
```

[`contracts/test/Liquidation.t.sol`](contracts/test/Liquidation.t.sol) is a complete example: it opens a loan on a fork of mainnet, drops the price, liquidates the loan and checks that the keeper was paid.

## In JavaScript or TypeScript tests

The package is not on npm yet. Install it from GitHub with `npm install github:big14way/crashtest`.

```ts
import { start, DEV_ACCOUNTS } from "mezo-crashtest";

const { crashtest, rpcUrl, stop } = await start({ network: "mainnet", price: 48_000 });

await crashtest.openLoan({ from: DEV_ACCOUNTS[0], debt: 10_000, ratio: 130 });
await crashtest.setPrice(38_000);
const loan = await crashtest.loan(DEV_ACCOUNTS[0]);   // loan.liquidatable === true
await crashtest.liquidate(DEV_ACCOUNTS[0]);

await stop();
```

## How it works

- `crashtest up` runs `anvil --fork-url <Mezo RPC> --chain-id 31612`, reads the live BTC price before the fork, and places [`CrashtestOracle`](contracts/CrashtestOracle.sol) at `0x7b7c…0015` with `anvil_setCode`. The contract answers `latestRoundData()` and `decimals()` the way Mezo's built-in source does, so MUSD's own `PriceFeed` reads it without any change.
- `crashtest price` writes the new price straight into that contract's storage and mines a block.
- The anchor loan is 10 BTC against the smallest allowed debt, opened from dev account 9. It stays safe down to about $220 per BTC.
- Loans, ratios and liquidations all come from Mezo's contracts. Addresses are taken from [`mezo-org/musd`](https://github.com/mezo-org/musd) deployments and listed in [`src/networks.ts`](src/networks.ts).

## Tests

```
npm run test:forge   # 4 Solidity tests on a fork of mainnet
npm test             # 10 end-to-end tests through the library
```

Both suites need network access and pass against Mezo mainnet as of 7 December 2026. The end-to-end suite takes about two minutes on the public RPC.

## What it does not do yet

- **Only the BTC/USD source used by MUSD is replaced.** Mezo's other built-in addresses, including BTC as an ERC-20 token at `0x7b7c…0000`, do not answer on a copy. Swaps through Mezo's pools that involve BTC will fail.
- **Pyth prices do not move.** Apps that read BTC from Pyth see the price from the moment of the copy.
- **Tested with anvil only.** The code detects Hardhat nodes, but that path has no tests.
- **MUSD loans only.** Scenarios cover loans, liquidations, interest and a stale feed. Redemptions and Mezo Earn are not scripted.

## What ran where

| Claim | Where it ran | Proof |
|---|---|---|
| MUSD's `PriceFeed` reads the price Crashtest sets | Local copy of Mezo mainnet | `test_PriceFeedFollowsTheDial` in [`Liquidation.t.sol`](contracts/test/Liquidation.t.sol) |
| A loan is liquidated after the price falls, and the keeper is paid in BTC | Local copy of Mezo mainnet | `test_LoanIsLiquidatedAfterTheCrash`; "liquidates the loan after the price falls" in [`e2e.test.ts`](test/e2e.test.ts) |
| A frozen feed goes stale after 60 seconds | Local copy of Mezo mainnet | `test_FrozenFeedGoesStaleAfterSixtySeconds` |
| A staged crash reports loans as safe, rescued or liquidated | Local copy of Mezo mainnet | Last two tests in [`e2e.test.ts`](test/e2e.test.ts); the run shown above |
| Interest accrues when the clock moves | Local copy of Mezo mainnet | "accrues interest when the clock moves" in [`e2e.test.ts`](test/e2e.test.ts) |
| The same commands work on a copy of testnet | Local copy of Mezo testnet | Run by hand on 7 December 2026 (`crashtest up --network testnet`, open, price, liquidate); not in the automated suites yet |

Crashtest is a developer tool that runs on your machine. It deploys nothing to Mezo mainnet or testnet, and nobody outside this repository has used it yet.

## How this meets the Mezo Ignition brief

Requirements are quoted from the [Ignition Program page](https://www.supernormal.foundation/initiative/mezo-ignition-program).

| Requirement | Where it is met |
|---|---|
| "Have a functional prototype, MVP, or detailed technical spec" | Working CLI, library and Foundry helper: [Try it](#try-it), [Tests](#tests) |
| "3-month roadmap covering testnet and mainnet phases" | [Roadmap](#roadmap) |
| "Integrate MUSD as a practical medium of exchange or deploy on Mezo" | Runs Mezo's deployed MUSD contracts on a copy of the chain: [How it works](#how-it-works). It is tooling for apps that integrate MUSD and does not move MUSD on a live network itself |
| "Building something new to the Mezo ecosystem: a novel protocol, tool, or infrastructure component" | A local testing tool for MUSD liquidations: [Why this exists](#why-this-exists) |
| "Committed to validating your idea on testnet with real usage and feedback" | Testnet phase of the [Roadmap](#roadmap). No outside usage yet |
| Funded category: "developer tooling ... and testnet utilities" | The whole repository |

## Mezo's role

Crashtest only makes sense on Mezo. The problem it solves comes from how Mezo serves its BTC price (a built-in address that stops answering on a fork) and from MUSD's rules (a 110% minimum ratio, a 60-second price freshness limit, no liquidation of the last loan). Everything it runs is Mezo's own code at Mezo's own addresses. Point it at another chain and it refuses to start.

## Roadmap

Three months, in a testnet phase and a mainnet phase.

| Phase | When | What |
|---|---|---|
| Done (v0.1) | 7 December 2026 | Copies of mainnet and testnet, price dial, loans, liquidations, staged crash report, stale feed, interest, Foundry helper, library |
| Testnet | Month 1 | npm release. Automated tests for the testnet copy. Builders with apps on Mezo testnet run them against a crash; their problems and requests are tracked as GitHub issues. Results of running public Mezo liquidation bots through the same crash |
| Mainnet | Month 2 | What mainnet apps need beyond loans: BTC as an ERC-20 on the copy so pool swaps work, a Pyth price dial, Hardhat tests |
| Mainnet | Month 3 | A GitHub Action that runs a crash on every pull request, scenario files that replay historical BTC drawdowns, redemption scenarios, version 1.0 |

## Licence

MIT
