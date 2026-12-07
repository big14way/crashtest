import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  defineChain,
  formatUnits,
  http,
  parseUnits,
  toHex,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type TestClient,
  type WalletClient,
} from "viem";
import { mnemonicToAccount } from "viem/accounts";

import {
  borrowerOperationsAbi,
  musdAbi,
  oracleAbi,
  priceFeedAbi,
  stabilityPoolAbi,
  troveManagerAbi,
} from "./abi.js";
import { networkByChainId, ORACLE_ADDRESS, type MezoNetwork } from "./networks.js";
import { ORACLE_RUNTIME_BYTECODE } from "./oracleBytecode.js";

const ONE = 10n ** 18n;
const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
/** Mezo's block gas limit is 10,000,000. */
const MAX_GAS = 9_500_000n;
const DEV_MNEMONIC = "test test test test test test test test test test test junk";

/** Local accounts that every anvil and Hardhat node starts with. */
export const DEV_ACCOUNTS: Address[] = Array.from(
  { length: 10 },
  (_, addressIndex) => mnemonicToAccount(DEV_MNEMONIC, { addressIndex }).address,
);
/** Holds the very safe loan that keeps every other loan liquidatable. */
export const ANCHOR_ACCOUNT = DEV_ACCOUNTS[9];
/** Sends liquidations when Crashtest plays the keeper. */
export const KEEPER_ACCOUNT = DEV_ACCOUNTS[8];

export type LoanStatus = "none" | "active" | "closed by owner" | "liquidated" | "redeemed";
const STATUS: LoanStatus[] = ["none", "active", "closed by owner", "liquidated", "redeemed"];

export interface Loan {
  owner: Address;
  /** "anchor", "dev 0" … "dev 8", or undefined for any other address. */
  label?: string;
  status: LoanStatus;
  /** BTC collateral, 18 decimals. */
  collateral: bigint;
  /** MUSD owed, principal plus interest, 18 decimals. */
  debt: bigint;
  interest: bigint;
  /** Collateral ratio at the current price, 1e18 = 100%. */
  ratio: bigint;
  /** BTC price below which the loan can be liquidated, 18 decimals. */
  liquidationPrice: bigint;
  liquidatable: boolean;
}

export interface Status {
  network: string;
  chainId: number;
  block: bigint;
  price: bigint | null;
  stale: boolean;
  minimumRatio: bigint;
  loans: number;
  liquidatable: number;
  systemCollateral: bigint;
  systemDebt: bigint;
  stabilityPoolMusd: bigint;
}

export type Outcome =
  | "safe"
  | "rescued"
  | "closed by owner"
  | "liquidated"
  | "under the minimum, not liquidated"
  | "redeemed";

export interface CrashStep {
  step: number;
  price: bigint;
  crossed: Address[];
  liquidated: Address[];
}

export interface CrashResult {
  startPrice: bigint;
  endPrice: bigint;
  steps: CrashStep[];
  loans: Array<{
    owner: Address;
    label?: string;
    startCollateral: bigint;
    startDebt: bigint;
    startRatio: bigint;
    /** Step and price at which the loan first fell under the minimum ratio. */
    crossedAtStep: number | null;
    crossedAtPrice: bigint | null;
    liquidatedAtStep: number | null;
    endCollateral: bigint;
    endDebt: bigint;
    endRatio: bigint;
    outcome: Outcome;
  }>;
}

export interface CrashOptions {
  /** Final BTC price, 18 decimals. */
  to: bigint;
  /** Number of price moves between the start and the final price. Default 10. */
  steps?: number;
  /** Pause after each move so the app under test can react. Default 2000 ms. */
  intervalMs?: number;
  /**
   * Play the keeper: liquidate a loan once it has been under the minimum for
   * this many steps. `false` (default) leaves liquidation to you.
   */
  keeperGrace?: number | false;
  /** Extra steps to stay at the final price before reporting. Default 0. */
  hold?: number;
  onStep?: (step: CrashStep) => void;
}

export function toWei(value: bigint | number | string): bigint {
  return typeof value === "bigint" ? value : parseUnits(String(value), 18);
}

export function fromWei(value: bigint, digits = 2): string {
  const [whole, fraction = ""] = formatUnits(value, 18).split(".");
  return digits === 0 ? whole : `${whole}.${fraction.padEnd(digits, "0").slice(0, digits)}`;
}

function label(owner: Address): string | undefined {
  const index = DEV_ACCOUNTS.findIndex((a) => a.toLowerCase() === owner.toLowerCase());
  if (index === -1) return undefined;
  return index === 9 ? "anchor" : `dev ${index}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class Crashtest {
  private constructor(
    readonly rpcUrl: string,
    readonly network: MezoNetwork,
    readonly chain: Chain,
    readonly client: PublicClient,
    private readonly test: TestClient,
    private readonly wallet: WalletClient,
  ) {}

  /**
   * Connect to a local fork of Mezo. The node must be anvil or Hardhat and its
   * chain id must be Mezo's (31612 or 31611).
   */
  static async connect(rpcUrl = "http://127.0.0.1:8545"): Promise<Crashtest> {
    const probe = createPublicClient({ transport: http(rpcUrl) });
    let chainId: number;
    let clientVersion: string;
    try {
      chainId = await probe.getChainId();
      clientVersion = (await probe.request({ method: "web3_clientVersion" })) as string;
    } catch {
      throw new Error(`No node answers at ${rpcUrl}. Start one with: crashtest up`);
    }
    const network = networkByChainId(chainId);
    if (!network) {
      throw new Error(
        `The node at ${rpcUrl} has chain id ${chainId}. Crashtest works on a local copy of Mezo (31612 or 31611).`,
      );
    }
    const version = clientVersion.toLowerCase();
    const mode = version.includes("anvil") ? "anvil" : version.includes("hardhat") ? "hardhat" : null;
    if (!mode) {
      throw new Error(
        `The node at ${rpcUrl} is "${clientVersion}", not a local test node. Crashtest never changes a live network.`,
      );
    }
    const chain = defineChain({
      id: chainId,
      name: `${network.label} (local copy)`,
      nativeCurrency: { name: "Bitcoin", symbol: "BTC", decimals: 18 },
      rpcUrls: { default: { http: [rpcUrl] } },
    });
    const transport = http(rpcUrl, { timeout: 120_000 });
    return new Crashtest(
      rpcUrl,
      network,
      chain,
      createPublicClient({ chain, transport }) as PublicClient,
      createTestClient({ chain, transport, mode }) as TestClient,
      createWalletClient({ chain, transport }),
    );
  }

  // ---------------------------------------------------------------- price

  /** True once the controllable price source is in place. */
  async isInstalled(): Promise<boolean> {
    const code = await this.client.getCode({ address: ORACLE_ADDRESS });
    return code?.toLowerCase() === ORACLE_RUNTIME_BYTECODE.toLowerCase();
  }

  /** Put the controllable price source at Mezo's price address and set its first price. */
  async install(price: bigint | number | string): Promise<void> {
    await this.test.setCode({ address: ORACLE_ADDRESS, bytecode: ORACLE_RUNTIME_BYTECODE });
    await this.writeSlot(1, 0n);
    await this.writeSlot(0, toWei(price));
    await this.test.mine({ blocks: 1 });
  }

  private async requireInstalled(): Promise<void> {
    if (!(await this.isInstalled())) {
      throw new Error(
        `The node at ${this.rpcUrl} is a copy of ${this.network.label} without Crashtest's price source. Run: crashtest install`,
      );
    }
  }

  private async writeSlot(slot: number, value: bigint): Promise<void> {
    await this.test.setStorageAt({
      address: ORACLE_ADDRESS,
      index: slot,
      value: toHex(value, { size: 32 }),
    });
  }

  /** The price MUSD's PriceFeed reports. Throws "PriceFeed: Oracle is stale." when the feed is stale. */
  async price(): Promise<bigint> {
    return this.client.readContract({
      address: this.network.contracts.priceFeed,
      abi: priceFeedAbi,
      functionName: "fetchPrice",
    });
  }

  /** The value on the dial, whether or not the feed is stale. */
  async dial(): Promise<bigint> {
    return this.client.readContract({ address: ORACLE_ADDRESS, abi: oracleAbi, functionName: "price" });
  }

  async isStale(): Promise<boolean> {
    try {
      await this.price();
      return false;
    } catch {
      return true;
    }
  }

  /** Set the BTC price in USD and mine a block so apps that watch blocks see it. */
  async setPrice(price: bigint | number | string): Promise<bigint> {
    await this.requireInstalled();
    const value = toWei(price);
    if (value <= 0n) throw new Error("The price must be positive.");
    await this.writeSlot(0, value);
    await this.test.mine({ blocks: 1 });
    return value;
  }

  /**
   * Stop the price feed's clock and move time forward so the feed is stale:
   * MUSD's PriceFeed rejects a price older than 60 seconds.
   */
  async freeze(): Promise<void> {
    await this.requireInstalled();
    const block = await this.client.getBlock();
    await this.writeSlot(1, block.timestamp);
    await this.warp(61);
  }

  async unfreeze(): Promise<void> {
    await this.requireInstalled();
    await this.writeSlot(1, 0n);
    await this.test.mine({ blocks: 1 });
  }

  // ----------------------------------------------------------------- time

  /** Move the chain's clock forward and mine a block. Interest on loans accrues. */
  async warp(seconds: number): Promise<void> {
    await this.test.increaseTime({ seconds });
    await this.test.mine({ blocks: 1 });
  }

  async mine(blocks = 1): Promise<void> {
    await this.test.mine({ blocks });
  }

  async snapshot(): Promise<Hex> {
    return this.test.snapshot();
  }

  async revert(id: Hex): Promise<void> {
    await this.test.revert({ id });
  }

  // ---------------------------------------------------------------- loans

  async minimumRatio(): Promise<bigint> {
    return this.client.readContract({
      address: this.network.contracts.troveManager,
      abi: troveManagerAbi,
      functionName: "MCR",
    });
  }

  private async readLoan(owner: Address, price: bigint, minimum: bigint): Promise<Loan> {
    const troveManager = { address: this.network.contracts.troveManager, abi: troveManagerAbi } as const;
    const [statusCode, entire] = await Promise.all([
      this.client.readContract({ ...troveManager, functionName: "getTroveStatus", args: [owner] }),
      this.client.readContract({ ...troveManager, functionName: "getEntireDebtAndColl", args: [owner] }),
    ]);
    const [collateral, principal, interest] = entire;
    const debt = principal + interest;
    const status = STATUS[statusCode] ?? "none";
    const active = status === "active" && debt > 0n && collateral > 0n;
    const ratio = active ? (collateral * price) / debt : 0n;
    return {
      owner,
      label: label(owner),
      status,
      collateral,
      debt,
      interest,
      ratio,
      liquidationPrice: active ? (debt * minimum) / collateral : 0n,
      liquidatable: active && ratio < minimum,
    };
  }

  /** One loan, at the current price. */
  async loan(owner: Address): Promise<Loan> {
    const [price, minimum] = await Promise.all([this.dial(), this.minimumRatio()]);
    return this.readLoan(owner, price, minimum);
  }

  /** Every open loan, riskiest first. */
  async loans(): Promise<Loan[]> {
    const troveManager = { address: this.network.contracts.troveManager, abi: troveManagerAbi } as const;
    const [count, price, minimum] = await Promise.all([
      this.client.readContract({ ...troveManager, functionName: "getTroveOwnersCount" }),
      this.dial(),
      this.minimumRatio(),
    ]);
    const owners = await Promise.all(
      Array.from({ length: Number(count) }, (_, i) =>
        this.client.readContract({
          ...troveManager,
          functionName: "getTroveFromTroveOwnersArray",
          args: [BigInt(i)],
        }),
      ),
    );
    const loans = await Promise.all(owners.map((owner) => this.readLoan(owner, price, minimum)));
    return loans.sort((a, b) => (a.ratio < b.ratio ? -1 : a.ratio > b.ratio ? 1 : 0));
  }

  private async write(
    from: Address,
    call: { address: Address; abi: any; functionName: string; args?: readonly unknown[]; value?: bigint },
  ): Promise<Hex> {
    await this.test.impersonateAccount({ address: from });
    // Simulate first so a revert carries the contract's own message.
    const { request } = await this.client.simulateContract({ ...call, account: from } as any);
    // The estimate is taken one block early; interest accrues with time, so leave room.
    const estimate = await this.client.estimateContractGas({ ...call, account: from } as any);
    const gas = estimate * 2n > MAX_GAS ? MAX_GAS : estimate * 2n;
    const hash = await this.wallet.writeContract({ ...request, account: from, chain: this.chain, gas } as any);
    const receipt = await this.client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`Transaction ${hash} reverted.`);
    return hash;
  }

  /**
   * Open a MUSD loan from any address. Give `collateral` in BTC, or a target
   * `ratio` in percent and Crashtest works out the collateral at the current price.
   */
  async openLoan(options: {
    from: Address;
    /** MUSD to borrow. */
    debt: bigint | number | string;
    /** BTC to lock. */
    collateral?: bigint | number | string;
    /** Target collateral ratio in percent, e.g. 130. Used when `collateral` is not given. */
    ratio?: number;
  }): Promise<Loan> {
    await this.requireInstalled();
    const { from } = options;
    const debt = toWei(options.debt);
    const borrowerOperations = {
      address: this.network.contracts.borrowerOperations,
      abi: borrowerOperationsAbi,
    } as const;

    let collateral: bigint;
    if (options.collateral !== undefined) {
      collateral = toWei(options.collateral);
    } else if (options.ratio !== undefined) {
      const [fee, gasCompensation, price] = await Promise.all([
        this.client.readContract({ ...borrowerOperations, functionName: "getBorrowingFee", args: [debt] }),
        this.client.readContract({
          address: this.network.contracts.troveManager,
          abi: troveManagerAbi,
          functionName: "MUSD_GAS_COMPENSATION",
        }),
        this.price(),
      ]);
      const totalDebt = debt + fee + gasCompensation;
      // Round up so the loan opens at or just above the target.
      collateral = (totalDebt * BigInt(Math.round(options.ratio * 100)) * ONE) / (price * 10_000n) + 1n;
    } else {
      throw new Error("Give the loan a collateral amount or a target ratio.");
    }

    const balance = await this.client.getBalance({ address: from });
    if (balance < collateral + ONE / 100n) {
      await this.test.setBalance({ address: from, value: collateral + ONE });
    }
    await this.write(from, {
      ...borrowerOperations,
      functionName: "openTrove",
      args: [debt, ZERO_ADDRESS, ZERO_ADDRESS],
      value: collateral,
    });
    return this.loan(from);
  }

  /**
   * Open the anchor loan: 10 BTC against the smallest allowed debt. The protocol
   * never liquidates the last loan in the system, so this one keeps every other
   * loan liquidatable. Does nothing if it is already open.
   */
  async openAnchor(): Promise<Loan> {
    const existing = await this.loan(ANCHOR_ACCOUNT);
    if (existing.status === "active") return existing;
    const minimumDebt = await this.client.readContract({
      address: this.network.contracts.borrowerOperations,
      abi: borrowerOperationsAbi,
      functionName: "minNetDebt",
    });
    return this.openLoan({ from: ANCHOR_ACCOUNT, debt: minimumDebt, collateral: 10n * ONE });
  }

  /** Add BTC collateral to an open loan. */
  async addCollateral(from: Address, btc: bigint | number | string): Promise<Loan> {
    const amount = toWei(btc);
    const balance = await this.client.getBalance({ address: from });
    if (balance < amount + ONE / 100n) await this.test.setBalance({ address: from, value: amount + ONE });
    await this.write(from, {
      address: this.network.contracts.borrowerOperations,
      abi: borrowerOperationsAbi,
      functionName: "addColl",
      args: [ZERO_ADDRESS, ZERO_ADDRESS],
      value: amount,
    });
    return this.loan(from);
  }

  /** Repay part of a loan's MUSD debt from the owner's balance. */
  async repay(from: Address, musd: bigint | number | string): Promise<Loan> {
    await this.write(from, {
      address: this.network.contracts.borrowerOperations,
      abi: borrowerOperationsAbi,
      functionName: "repayMUSD",
      args: [toWei(musd), ZERO_ADDRESS, ZERO_ADDRESS],
    });
    return this.loan(from);
  }

  /** Loans that are under the minimum ratio at the current price. */
  async liquidatable(): Promise<Loan[]> {
    return (await this.loans()).filter((loan) => loan.liquidatable);
  }

  /** Liquidate one loan through TroveManager, as any keeper would. */
  async liquidate(owner: Address, from: Address = KEEPER_ACCOUNT): Promise<Hex> {
    await this.requireInstalled();
    return this.write(from, {
      address: this.network.contracts.troveManager,
      abi: troveManagerAbi,
      functionName: "liquidate",
      args: [owner],
    });
  }

  // ---------------------------------------------------------------- funds

  /** Give an address BTC, MUSD or both. MUSD is minted outside any loan, for testing only. */
  async fund(address: Address, amounts: { btc?: bigint | number | string; musd?: bigint | number | string }) {
    if (amounts.btc !== undefined) {
      const balance = await this.client.getBalance({ address });
      await this.test.setBalance({ address, value: balance + toWei(amounts.btc) });
    }
    if (amounts.musd !== undefined) {
      // BorrowerOperations is allowed to mint MUSD; borrow its identity for one call.
      const minter = this.network.contracts.borrowerOperations;
      const before = await this.client.getBalance({ address: minter });
      await this.test.setBalance({ address: minter, value: before + ONE });
      try {
        await this.write(minter, {
          address: this.network.contracts.musd,
          abi: musdAbi,
          functionName: "mint",
          args: [address, toWei(amounts.musd)],
        });
      } finally {
        await this.test.setBalance({ address: minter, value: before });
        await this.test.stopImpersonatingAccount({ address: minter });
      }
    }
    return {
      btc: await this.client.getBalance({ address }),
      musd: await this.client.readContract({
        address: this.network.contracts.musd,
        abi: musdAbi,
        functionName: "balanceOf",
        args: [address],
      }),
    };
  }

  // --------------------------------------------------------------- status

  async status(): Promise<Status> {
    const troveManager = { address: this.network.contracts.troveManager, abi: troveManagerAbi } as const;
    const [block, dial, stale, minimumRatio, loans, systemCollateral, systemDebt, stabilityPoolMusd] =
      await Promise.all([
        this.client.getBlockNumber(),
        this.dial(),
        this.isStale(),
        this.minimumRatio(),
        this.loans(),
        this.client.readContract({ ...troveManager, functionName: "getEntireSystemColl" }),
        this.client.readContract({ ...troveManager, functionName: "getEntireSystemDebt" }),
        this.client.readContract({
          address: this.network.contracts.stabilityPool,
          abi: stabilityPoolAbi,
          functionName: "getTotalMUSDDeposits",
        }),
      ]);
    return {
      network: this.network.label,
      chainId: this.network.chainId,
      block,
      price: dial === 0n ? null : dial,
      stale,
      minimumRatio,
      loans: loans.length,
      liquidatable: loans.filter((loan) => loan.liquidatable).length,
      systemCollateral,
      systemDebt,
      stabilityPoolMusd,
    };
  }

  // ---------------------------------------------------------------- crash

  /**
   * Walk the BTC price down (or up) to `to` in equal steps, pausing after each
   * so the app under test can react, then report what happened to every loan.
   */
  async crash(options: CrashOptions): Promise<CrashResult> {
    await this.requireInstalled();
    const steps = Math.max(1, options.steps ?? 10);
    const intervalMs = options.intervalMs ?? 2000;
    const hold = Math.max(0, options.hold ?? 0);
    const keeperGrace = options.keeperGrace ?? false;
    const minimum = await this.minimumRatio();
    const startPrice = await this.dial();
    const endPrice = options.to;
    if (endPrice <= 0n) throw new Error("The final price must be positive.");

    const tracked = (await this.loans()).filter((loan) => loan.label !== "anchor");
    const start = new Map(tracked.map((loan) => [loan.owner, loan]));
    const crossedAt = new Map<Address, { step: number; price: bigint }>();
    const liquidatedAt = new Map<Address, number>();
    const log: CrashStep[] = [];

    for (let step = 1; step <= steps + hold; step++) {
      const price =
        step >= steps ? endPrice : startPrice + ((endPrice - startPrice) * BigInt(step)) / BigInt(steps);
      if (step <= steps) await this.setPrice(price);
      else await this.mine(1);
      if (intervalMs > 0) await sleep(intervalMs);

      const crossed: Address[] = [];
      const liquidated: Address[] = [];
      for (const owner of start.keys()) {
        if (liquidatedAt.has(owner)) continue;
        const now = await this.readLoan(owner, price, minimum);
        if (now.status === "liquidated") {
          // Liquidated by someone else during the pause.
          if (!crossedAt.has(owner)) crossedAt.set(owner, { step, price });
          liquidatedAt.set(owner, step);
          liquidated.push(owner);
          continue;
        }
        if (!now.liquidatable) continue;
        if (!crossedAt.has(owner)) {
          crossedAt.set(owner, { step, price });
          crossed.push(owner);
        }
        if (keeperGrace !== false && step - crossedAt.get(owner)!.step >= keeperGrace) {
          try {
            await this.liquidate(owner);
            liquidatedAt.set(owner, step);
            liquidated.push(owner);
          } catch {
            // Rescued or liquidated by someone else between the read and the send.
          }
        }
      }
      const entry = { step, price, crossed, liquidated };
      log.push(entry);
      options.onStep?.(entry);
    }

    const loans: CrashResult["loans"] = [];
    for (const [owner, before] of start) {
      const after = await this.readLoan(owner, endPrice, minimum);
      const untouchedRatio = before.debt > 0n ? (before.collateral * endPrice) / before.debt : 0n;
      let outcome: Outcome;
      if (after.status === "liquidated") outcome = "liquidated";
      else if (after.status === "closed by owner") outcome = "closed by owner";
      else if (after.status === "redeemed") outcome = "redeemed";
      else if (after.liquidatable) outcome = "under the minimum, not liquidated";
      else if (untouchedRatio < minimum) outcome = "rescued";
      else outcome = "safe";
      loans.push({
        owner,
        label: before.label,
        startCollateral: before.collateral,
        startDebt: before.debt,
        startRatio: before.ratio,
        crossedAtStep: crossedAt.get(owner)?.step ?? null,
        crossedAtPrice: crossedAt.get(owner)?.price ?? null,
        liquidatedAtStep: liquidatedAt.get(owner) ?? null,
        endCollateral: after.collateral,
        endDebt: after.debt,
        endRatio: after.ratio,
        outcome,
      });
    }
    return { startPrice, endPrice, steps: log, loans };
  }
}
