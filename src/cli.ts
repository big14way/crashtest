#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { Command } from "commander";
import { getAddress, isAddress, type Address, type Hex } from "viem";

import {
  Crashtest,
  DEV_ACCOUNTS,
  fromWei,
  toWei,
  type CrashResult,
  type Loan,
} from "./crashtest.js";
import { start } from "./node.js";
import { networkByName, ORACLE_ADDRESS } from "./networks.js";

const DEFAULT_RPC = process.env.CRASHTEST_RPC ?? "http://127.0.0.1:8545";

// ------------------------------------------------------------- formatting

const usd = (value: bigint) => `$${Number(fromWei(value, 2)).toLocaleString("en-US", { minimumFractionDigits: 2 })}`;
const musd = (value: bigint) => `${Number(fromWei(value, 2)).toLocaleString("en-US", { minimumFractionDigits: 2 })} MUSD`;
const btc = (value: bigint) => `${fromWei(value, 5)} BTC`;
const percent = (ratio: bigint) => (ratio === 0n ? "-" : `${(Number(ratio / 10n ** 14n) / 100).toFixed(1)}%`);

function json(value: unknown): string {
  return JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2);
}

function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd();
  return [line(headers), line(widths.map((w) => "-".repeat(w))), ...rows.map(line)].join("\n");
}

function name(loan: { owner: Address; label?: string }): string {
  return loan.label ? `${loan.owner} (${loan.label})` : loan.owner;
}

function loanTable(loans: Loan[]): string {
  if (loans.length === 0) return "No open loans.";
  return table(
    ["owner", "collateral", "debt", "ratio", "liquidated below", ""],
    loans.map((loan) => [
      name(loan),
      btc(loan.collateral),
      musd(loan.debt),
      percent(loan.ratio),
      usd(loan.liquidationPrice),
      loan.liquidatable ? "CAN BE LIQUIDATED" : "",
    ]),
  );
}

// ---------------------------------------------------------------- parsing

/** "30000", "-20%" or "+5%" → a price with 18 decimals. */
function parsePrice(input: string, current: bigint): bigint {
  const relative = /^([+\-~])(\d+(?:\.\d+)?)%$/.exec(input);
  if (relative) {
    const basisPoints = BigInt(Math.round(Number(relative[2]) * 100));
    const change = (current * basisPoints) / 10_000n;
    const next = relative[1] === "+" ? current + change : current - change;
    if (next <= 0n) throw new Error("That change takes the price to zero or below.");
    return next;
  }
  if (!/^\d+(\.\d+)?$/.test(input)) {
    throw new Error(`"${input}" is not a price. Use a number (30000) or a change (-20%).`);
  }
  return toWei(input);
}

/** "0", "dev 3" style index, or a full address. */
function parseAccount(input: string): Address {
  if (/^\d$/.test(input)) return DEV_ACCOUNTS[Number(input)];
  if (isAddress(input)) return getAddress(input);
  throw new Error(`"${input}" is not an address or a dev account number (0-9).`);
}

/** "90", "45m", "12h", "30d" → seconds. */
function parseDuration(input: string): number {
  const match = /^(\d+(?:\.\d+)?)(s|m|h|d|w)?$/.exec(input);
  if (!match) throw new Error(`"${input}" is not a duration. Use 90, 45m, 12h, 30d or 2w.`);
  const unit = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 }[match[2] ?? "s"]!;
  return Math.round(Number(match[1]) * unit);
}

async function connect(rpc: string, requireInstalled = true): Promise<Crashtest> {
  const crashtest = await Crashtest.connect(rpc);
  if (requireInstalled && !(await crashtest.isInstalled())) {
    throw new Error(
      `The node at ${rpc} is a copy of ${crashtest.network.label} without Crashtest's price source. Run: crashtest install`,
    );
  }
  return crashtest;
}

function crashReport(result: CrashResult): string {
  const rows = result.loans.map((loan) => [
    name(loan),
    percent(loan.startRatio),
    loan.crossedAtPrice === null ? "never" : `step ${loan.crossedAtStep} at ${usd(loan.crossedAtPrice)}`,
    loan.outcome + (loan.liquidatedAtStep !== null ? ` (step ${loan.liquidatedAtStep})` : ""),
    loan.outcome === "rescued" || loan.outcome === "safe" || loan.outcome === "under the minimum, not liquidated"
      ? percent(loan.endRatio)
      : "-",
  ]);
  const counts = new Map<string, number>();
  for (const loan of result.loans) counts.set(loan.outcome, (counts.get(loan.outcome) ?? 0) + 1);
  const summary = [...counts].map(([outcome, n]) => `${n} ${outcome}`).join(", ");
  return [
    `BTC ${usd(result.startPrice)} -> ${usd(result.endPrice)} in ${result.steps.length} steps`,
    "",
    result.loans.length === 0
      ? "No loans were open besides the anchor."
      : table(["owner", "ratio before", "fell under the minimum", "outcome", "ratio after"], rows),
    "",
    result.loans.length === 0 ? "" : `Result: ${summary}.`,
  ]
    .join("\n")
    .trimEnd();
}

// --------------------------------------------------------------- commands

const program = new Command();
program
  .name("crashtest")
  .description("Drop the BTC price on a local copy of Mezo and watch your app face a real liquidation.")
  .version("0.1.0");

const rpcOption = ["--rpc <url>", "the local node to control", DEFAULT_RPC] as const;

program
  .command("up")
  .description("start a local copy of Mezo with a BTC price you control")
  .option("-n, --network <name>", "mainnet or testnet", "mainnet")
  .option("-p, --port <port>", "local port", "8545")
  .option("--from-rpc <url>", "RPC to copy from (default: the network's public RPC)")
  .option("--block <number>", "copy the chain as of this block")
  .option("--block-time <seconds>", "mine a block every N seconds (default: on each transaction)")
  .option("--price <usd>", "first BTC price (default: the live price)")
  .option("--no-anchor", "do not open the anchor loan")
  .action(async (options) => {
    console.log(`Copying ${networkByName(options.network).label}...`);
    const running = await start({
      network: options.network,
      port: Number(options.port),
      upstreamRpc: options.fromRpc,
      forkBlock: options.block ? BigInt(options.block) : undefined,
      blockTime: options.blockTime ? Number(options.blockTime) : undefined,
      price: options.price,
      anchor: options.anchor,
    });
    const { crashtest, network } = running;
    const status = await crashtest.status();
    console.log(
      [
        "",
        `${network.label}, local copy at block ${status.block}`,
        `  RPC        ${running.rpcUrl}   (chain id ${network.chainId})`,
        `  BTC price  ${usd(running.startPrice)}   change it with: crashtest price 30000`,
        `  Loans      ${status.loans} open${options.anchor ? ", including the anchor (keeps every other loan liquidatable)" : ""}`,
        "",
        "Point your app, bot or tests at the RPC above. Then, in another terminal:",
        "  crashtest open --debt 10000 --ratio 130     open a loan at 130% from dev account 0",
        "  crashtest price -20%                        move the BTC price",
        "  crashtest loans                             see which loans can be liquidated",
        "  crashtest liquidate --all                   liquidate them",
        "  crashtest crash --to 30000 --keeper 2       staged crash with a keeper, then a report",
        "",
        "Dev accounts (10,000 BTC each, same keys as anvil):",
        ...DEV_ACCOUNTS.slice(0, 3).map((address, i) => `  ${i}  ${address}`),
        "  ...  3-7 are free, 8 is the keeper, 9 holds the anchor loan",
        "",
        "Ctrl+C to stop.",
      ].join("\n"),
    );
    const shutdown = async () => {
      await running.stop();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    await new Promise(() => {});
  });

program
  .command("install")
  .description("add the controllable price source to a Mezo fork you started yourself")
  .requiredOption("--price <usd>", "first BTC price")
  .option("--no-anchor", "do not open the anchor loan")
  .option(...rpcOption)
  .action(async (options) => {
    const crashtest = await connect(options.rpc, false);
    await crashtest.install(toWei(options.price));
    if (options.anchor) await crashtest.openAnchor();
    console.log(`Price source installed at ${ORACLE_ADDRESS}. BTC is ${usd(await crashtest.price())}.`);
  });

program
  .command("status")
  .description("price, loans and pool balances on the local copy")
  .option(...rpcOption)
  .option("--json", "print JSON")
  .action(async (options) => {
    const crashtest = await connect(options.rpc);
    const status = await crashtest.status();
    if (options.json) return console.log(json(status));
    console.log(
      [
        `${status.network} (local copy), block ${status.block}`,
        `  BTC price        ${status.price === null ? "not set" : usd(status.price)}${status.stale ? "   STALE: the price feed rejects it" : ""}`,
        `  Minimum ratio    ${percent(status.minimumRatio)}`,
        `  Open loans       ${status.loans} (${status.liquidatable} can be liquidated)`,
        `  All collateral   ${btc(status.systemCollateral)}`,
        `  All debt         ${musd(status.systemDebt)}`,
        `  Stability Pool   ${musd(status.stabilityPoolMusd)}`,
      ].join("\n"),
    );
  });

program
  .command("price [value]")
  .description("show the BTC price, or set it: 30000, -20%, +5%")
  .option(...rpcOption)
  .option("--json", "print JSON")
  .action(async (value: string | undefined, options) => {
    const crashtest = await connect(options.rpc);
    const before = await crashtest.dial();
    if (value === undefined) {
      const stale = await crashtest.isStale();
      if (options.json) return console.log(json({ price: before, stale }));
      return console.log(`BTC ${usd(before)}${stale ? "   STALE: the price feed rejects it" : ""}`);
    }
    const after = await crashtest.setPrice(parsePrice(value, before));
    const loans = await crashtest.loans();
    if (options.json) return console.log(json({ before, price: after, loans }));
    console.log(`BTC ${usd(before)} -> ${usd(after)}\n`);
    console.log(loanTable(loans));
  });

program
  .command("loans")
  .description("every open loan, riskiest first")
  .option(...rpcOption)
  .option("--json", "print JSON")
  .action(async (options) => {
    const crashtest = await connect(options.rpc);
    const loans = await crashtest.loans();
    if (options.json) return console.log(json(loans));
    console.log(`BTC ${usd(await crashtest.dial())}\n`);
    console.log(loanTable(loans));
  });

program
  .command("open")
  .description("open a MUSD loan")
  .requiredOption("--debt <musd>", "MUSD to borrow")
  .option("--collateral <btc>", "BTC to lock")
  .option("--ratio <percent>", "target collateral ratio, e.g. 130 (instead of --collateral)")
  .option("--from <account>", "dev account number (0-9) or any address", "0")
  .option(...rpcOption)
  .option("--json", "print JSON")
  .action(async (options) => {
    if (!options.collateral && !options.ratio) throw new Error("Give --collateral <btc> or --ratio <percent>.");
    const crashtest = await connect(options.rpc);
    const loan = await crashtest.openLoan({
      from: parseAccount(options.from),
      debt: options.debt,
      collateral: options.collateral,
      ratio: options.ratio ? Number(options.ratio) : undefined,
    });
    if (options.json) return console.log(json(loan));
    console.log(
      `Opened: ${name(loan)}\n  ${btc(loan.collateral)} locked, ${musd(loan.debt)} owed, ratio ${percent(loan.ratio)}\n  Can be liquidated when BTC is below ${usd(loan.liquidationPrice)}`,
    );
  });

program
  .command("liquidate [owner]")
  .description("liquidate one loan, or every loan under the minimum with --all")
  .option("--all", "liquidate every loan that is under the minimum ratio")
  .option("--from <account>", "who sends the liquidation: dev account number or address", "8")
  .option(...rpcOption)
  .option("--json", "print JSON")
  .action(async (owner: string | undefined, options) => {
    const crashtest = await connect(options.rpc);
    const from = parseAccount(options.from);
    let targets: Address[];
    if (options.all) targets = (await crashtest.liquidatable()).map((loan) => loan.owner);
    else if (owner) targets = [parseAccount(owner)];
    else throw new Error("Name a loan owner, or pass --all.");

    const results: Array<{ owner: Address; hash?: Hex; error?: string }> = [];
    for (const target of targets) {
      try {
        results.push({ owner: target, hash: await crashtest.liquidate(target, from) });
      } catch (error) {
        const message = (error as { shortMessage?: string; message: string }).shortMessage ?? (error as Error).message;
        results.push({ owner: target, error: message });
      }
    }
    if (options.json) return console.log(json(results));
    if (results.length === 0) return console.log("No loan is under the minimum ratio.");
    for (const result of results) {
      console.log(result.hash ? `Liquidated ${result.owner}\n  tx ${result.hash}` : `Not liquidated ${result.owner}\n  ${result.error}`);
    }
    if (results.some((result) => result.error)) process.exitCode = 1;
  });

program
  .command("crash")
  .description("walk the BTC price to a target in steps, then report what happened to every loan")
  .option("--to <price>", "final price: 30000 or -40%", "-40%")
  .option("--steps <n>", "number of price moves", "10")
  .option("--every <seconds>", "pause after each move, so your app can react", "2")
  .option("--keeper <steps>", "liquidate a loan once it has been under the minimum for this many steps")
  .option("--hold <steps>", "extra steps to stay at the final price", "0")
  .option("--report <file>", "also write the report as JSON")
  .option(...rpcOption)
  .option("--json", "print JSON")
  .action(async (options) => {
    const crashtest = await connect(options.rpc);
    const start = await crashtest.dial();
    const result = await crashtest.crash({
      to: parsePrice(options.to, start),
      steps: Number(options.steps),
      intervalMs: Number(options.every) * 1000,
      hold: Number(options.hold),
      keeperGrace: options.keeper === undefined ? false : Number(options.keeper),
      onStep: options.json
        ? undefined
        : (step) => {
            const notes = [
              ...step.crossed.map((owner) => `${owner} fell under the minimum`),
              ...step.liquidated.map((owner) => `${owner} liquidated`),
            ];
            console.log(`step ${String(step.step).padStart(2)}  BTC ${usd(step.price)}${notes.length ? "   " + notes.join("; ") : ""}`);
          },
    });
    if (options.report) writeFileSync(options.report, json(result) + "\n");
    if (options.json) return console.log(json(result));
    console.log("\n" + crashReport(result));
  });

program
  .command("warp <duration>")
  .description("move the clock forward so interest accrues: 90, 45m, 12h, 30d")
  .option(...rpcOption)
  .action(async (duration: string, options) => {
    const crashtest = await connect(options.rpc);
    const seconds = parseDuration(duration);
    await crashtest.warp(seconds);
    console.log(`Clock moved forward ${seconds} seconds.\n`);
    console.log(loanTable(await crashtest.loans()));
  });

program
  .command("stale")
  .description("stop the price feed so it goes stale (MUSD rejects a price older than 60 seconds)")
  .option(...rpcOption)
  .action(async (options) => {
    const crashtest = await connect(options.rpc);
    await crashtest.freeze();
    console.log('The price feed is stale. PriceFeed.fetchPrice() now reverts with "PriceFeed: Oracle is stale."\nUndo with: crashtest fresh');
  });

program
  .command("fresh")
  .description("bring a stale price feed back")
  .option(...rpcOption)
  .action(async (options) => {
    const crashtest = await connect(options.rpc);
    await crashtest.unfreeze();
    console.log(`The price feed is live again. BTC ${usd(await crashtest.price())}`);
  });

program
  .command("fund <account>")
  .description("give an address BTC or MUSD for testing")
  .option("--btc <amount>", "BTC to add")
  .option("--musd <amount>", "MUSD to add (minted outside any loan)")
  .option(...rpcOption)
  .action(async (account: string, options) => {
    if (!options.btc && !options.musd) throw new Error("Give --btc <amount>, --musd <amount> or both.");
    const crashtest = await connect(options.rpc);
    const address = parseAccount(account);
    const balance = await crashtest.fund(address, { btc: options.btc, musd: options.musd });
    console.log(`${address} now holds ${btc(balance.btc)} and ${musd(balance.musd)}.`);
  });

program
  .command("snapshot")
  .description("save the copy's state and print an id")
  .option(...rpcOption)
  .action(async (options) => {
    const crashtest = await connect(options.rpc, false);
    console.log(await crashtest.snapshot());
  });

program
  .command("revert <id>")
  .description("return to a saved state")
  .option(...rpcOption)
  .action(async (id: string, options) => {
    const crashtest = await connect(options.rpc, false);
    await crashtest.revert(id as Hex);
    console.log(`Back at snapshot ${id}.`);
  });

// "-20%" looks like a flag to the argument parser, so pass it through as "~20%".
const argv = process.argv.map((arg, i) => (i >= 2 && /^-\d+(\.\d+)?%$/.test(arg) ? `~${arg.slice(1)}` : arg));

program.parseAsync(argv).catch((error: Error) => {
  console.error(`crashtest: ${error.message}`);
  process.exit(1);
});
