import { spawn, type ChildProcess } from "node:child_process";
import { createPublicClient, http } from "viem";

import { priceFeedAbi } from "./abi.js";
import { Crashtest, toWei } from "./crashtest.js";
import { networkByName, type MezoNetwork, type NetworkName } from "./networks.js";

export interface StartOptions {
  /** "mainnet" (default) or "testnet". */
  network?: NetworkName | "matsnet";
  /** Local port. Default 8545. */
  port?: number;
  /** RPC to copy from. Defaults to the network's public RPC. */
  upstreamRpc?: string;
  /** Copy the chain as of this block. Default: the latest block. */
  forkBlock?: bigint | number;
  /** Mine a block every N seconds. Default: mine when a transaction arrives. */
  blockTime?: number;
  /** First BTC price in USD. Default: the live price at start. */
  price?: number | string | bigint;
  /** Open the anchor loan that keeps every other loan liquidatable. Default true. */
  anchor?: boolean;
  /** Path to the anvil binary. Default "anvil". */
  anvilPath?: string;
}

export interface RunningCrashtest {
  rpcUrl: string;
  network: MezoNetwork;
  /** Control surface for the running copy. */
  crashtest: Crashtest;
  /** BTC price the copy started with, 18 decimals. */
  startPrice: bigint;
  stop(): Promise<void>;
}

async function waitUntilReady(rpcUrl: string, child: ChildProcess, output: () => string): Promise<void> {
  const client = createPublicClient({ transport: http(rpcUrl) });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`anvil stopped before it was ready.\n${output().trim()}`);
    }
    try {
      await client.getChainId();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error(`anvil did not answer at ${rpcUrl} within 60 seconds.\n${output().trim()}`);
}

/**
 * Start a local copy of Mezo with a controllable BTC price.
 * Needs Foundry's `anvil` on the PATH.
 */
export async function start(options: StartOptions = {}): Promise<RunningCrashtest> {
  const network = networkByName(options.network ?? "mainnet");
  const port = options.port ?? 8545;
  const upstreamRpc = options.upstreamRpc ?? network.rpcUrl;
  const rpcUrl = `http://127.0.0.1:${port}`;

  // The live price has to be read before the fork: on the copy the built-in source no longer answers.
  let startPrice: bigint;
  if (options.price !== undefined) {
    startPrice = toWei(options.price);
  } else {
    try {
      startPrice = await createPublicClient({ transport: http(upstreamRpc) }).readContract({
        address: network.contracts.priceFeed,
        abi: priceFeedAbi,
        functionName: "fetchPrice",
      });
    } catch (error) {
      throw new Error(
        `Could not read the live BTC price from ${upstreamRpc}. Pass a starting price (--price 48000) or another RPC (--rpc).\n${(error as Error).message}`,
      );
    }
  }

  const args = [
    "--fork-url", upstreamRpc,
    "--chain-id", String(network.chainId),
    "--port", String(port),
    "--hardfork", "cancun",
  ];
  if (options.forkBlock !== undefined) args.push("--fork-block-number", String(options.forkBlock));
  if (options.blockTime !== undefined) args.push("--block-time", String(options.blockTime));

  let output = "";
  const child = spawn(options.anvilPath ?? "anvil", args, { stdio: ["ignore", "pipe", "pipe"] });
  const spawnError = new Promise<never>((_, reject) => {
    child.once("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "ENOENT"
          ? new Error(
              "Crashtest needs Foundry's anvil, and it is not on your PATH.\nInstall it with: curl -L https://foundry.paradigm.xyz | bash && foundryup",
            )
          : error,
      );
    });
  });
  child.stdout?.on("data", (chunk) => (output = (output + chunk).slice(-4000)));
  child.stderr?.on("data", (chunk) => (output = (output + chunk).slice(-4000)));

  const stop = async () => {
    if (child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.kill("SIGTERM");
    });
  };

  try {
    await Promise.race([waitUntilReady(rpcUrl, child, () => output), spawnError]);
    const crashtest = await Crashtest.connect(rpcUrl);
    await crashtest.install(startPrice);
    if (options.anchor !== false) await crashtest.openAnchor();
    return { rpcUrl, network, crashtest, startPrice, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
