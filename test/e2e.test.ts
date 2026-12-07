import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { DEV_ACCOUNTS, start, toWei, type RunningCrashtest } from "../src/index.js";

// Runs against a local copy of Mezo mainnet. Needs anvil and network access.
describe("crashtest on a copy of Mezo mainnet", { timeout: 600_000 }, () => {
  let running: RunningCrashtest;
  const [alice, bob, carol] = DEV_ACCOUNTS;

  before(async () => {
    running = await start({ network: "mainnet", port: 8611, price: 48_000 });
  });

  after(async () => {
    await running?.stop();
  });

  it("serves the price through MUSD's own PriceFeed", async () => {
    const { crashtest } = running;
    assert.equal(await crashtest.price(), toWei(48_000));
    await crashtest.setPrice(51_250.5);
    assert.equal(await crashtest.price(), toWei("51250.5"));
    await crashtest.setPrice(48_000);
  });

  it("opens the anchor loan so other loans can be liquidated", async () => {
    const loans = await running.crashtest.loans();
    assert.ok(loans.some((loan) => loan.label === "anchor" && loan.status === "active"));
  });

  it("opens a loan at a target ratio", async () => {
    const loan = await running.crashtest.openLoan({ from: alice, debt: 10_000, ratio: 130 });
    assert.equal(loan.status, "active");
    const ratio = Number(loan.ratio / 10n ** 14n) / 100;
    assert.ok(ratio >= 130 && ratio < 130.1, `ratio was ${ratio}%`);
    assert.equal(loan.liquidatable, false);
  });

  it("refuses to liquidate a safe loan, with the protocol's own message", async () => {
    await assert.rejects(running.crashtest.liquidate(alice), /nothing to liquidate/);
  });

  it("liquidates the loan after the price falls", async () => {
    const { crashtest } = running;
    const snapshot = await crashtest.snapshot();
    await crashtest.setPrice(38_000);
    assert.equal((await crashtest.loan(alice)).liquidatable, true);
    await crashtest.liquidate(alice);
    assert.equal((await crashtest.loan(alice)).status, "liquidated");
    await crashtest.revert(snapshot);
    assert.equal((await crashtest.loan(alice)).status, "active");
  });

  it("goes stale when the feed is frozen and recovers", async () => {
    const { crashtest } = running;
    await crashtest.freeze();
    await assert.rejects(crashtest.price(), /Oracle is stale/);
    assert.equal(await crashtest.isStale(), true);
    await crashtest.unfreeze();
    assert.equal(await crashtest.isStale(), false);
  });

  it("accrues interest when the clock moves", async () => {
    const { crashtest } = running;
    const before = await crashtest.loan(alice);
    await crashtest.warp(30 * 86_400);
    const after = await crashtest.loan(alice);
    assert.ok(after.debt > before.debt, "debt should grow over 30 days");
  });

  it("funds an address with BTC and MUSD", async () => {
    const stranger = "0x000000000000000000000000000000000000dEaD" as const;
    const before = await running.crashtest.fund(stranger, {});
    const balance = await running.crashtest.fund(stranger, { btc: 2, musd: 5_000 });
    assert.equal(balance.btc - before.btc, toWei(2));
    assert.equal(balance.musd - before.musd, toWei(5_000));
  });

  it("reports liquidated and safe loans after a staged crash", async () => {
    const { crashtest } = running;
    await crashtest.setPrice(48_000);
    await crashtest.openLoan({ from: bob, debt: 8_000, ratio: 140 });
    await crashtest.openLoan({ from: carol, debt: 5_000, ratio: 400 });

    const result = await crashtest.crash({ to: toWei(30_000), steps: 9, intervalMs: 0, keeperGrace: 1 });

    const byOwner = new Map(result.loans.map((loan) => [loan.owner, loan]));
    assert.equal(byOwner.get(alice)!.outcome, "liquidated");
    assert.equal(byOwner.get(bob)!.outcome, "liquidated");
    assert.equal(byOwner.get(carol)!.outcome, "safe");
    assert.ok(byOwner.get(alice)!.crossedAtStep! < byOwner.get(bob)!.crossedAtStep!);
    assert.equal(result.loans.some((loan) => loan.label === "anchor"), false);
  });

  it("reports a loan as rescued when its owner adds collateral in time", async () => {
    const { crashtest } = running;
    const dave = DEV_ACCOUNTS[3];
    await crashtest.setPrice(48_000);
    await crashtest.openLoan({ from: dave, debt: 8_000, ratio: 140 });

    // A guard for Dave's loan: add collateral as soon as it falls under the minimum,
    // inside the two steps the keeper waits.
    const topUps: Promise<unknown>[] = [];
    const result = await crashtest.crash({
      to: toWei(30_000),
      steps: 9,
      intervalMs: 300,
      keeperGrace: 2,
      onStep: (step) => {
        if (step.crossed.includes(dave)) topUps.push(crashtest.addCollateral(dave, 0.3));
      },
    });
    await Promise.all(topUps);

    const loan = result.loans.find((entry) => entry.owner === dave)!;
    assert.equal(loan.outcome, "rescued");
    assert.ok(loan.endCollateral > loan.startCollateral);
  });
});
