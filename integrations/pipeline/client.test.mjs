// Run with node --test client.test.mjs using web/package.json's @solana/web3.js.
// Set NODE_PATH to an existing node_modules directory for a separate checkout.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { makeClient } from "./client.mjs";

const web3 = createRequire(new URL("../../web/package.json", import.meta.url))("@solana/web3.js");
const c = makeClient(web3);
const key = n => new web3.PublicKey(Buffer.alloc(32, n));
const payer = key(1), strategyProgram = key(7), marketState = key(8);
const mints = [key(14), key(13)], vaults = [key(17), key(16)];
const registration = {
  payer, strategyProgram, listingFeeRecipient: key(2), metadataUri: "https://example.com/strategy.json",
};
const trade = {
  trader: key(30), strategyProgram, marketState, mints, vaults, traderInput: key(31), traderOutput: key(32),
  input: 1, amountIn: 1_000_000n, minAmountOut: 990_000n,
};

// Addresses and instruction bytes from Pipeline's Rust-generated sdk/ts/test/fixtures.json
// at dd2dcb0188f3b04ebfe13ea194d188bae0f1ce14. Use the payer for both
// signers, omit info accounts, and append Lean's output vault and authority.
const router = "PiPEf4fFBpYXCtgfiWgVWzZNXnq2wZ7bnXidJCTwf34";
const config = "BmdeX3kWjQavcjggCd1YDws67szz7iqcJRa1KebtRQZ8";
const programData = "4yrM33Q1cAjX6urcAiqhHzoBmbm2HaeYLvFQiP7mGWdX";
const eventAuthority = "8Zp1XYra8KUSDj3CpS4FbnAPewCncTPPWtz9Aq4b7L2N";
const strategy = "6Lu83KEiYTJhRRCaxo8kDEDKBAGUpX7Ej5ToWK3uCTuD";
const market = new web3.PublicKey("6gmoXp6ySebjvUKc58pWWJDtNZvSFFhfWniqpwcabbej");
const feeAuthority = "E91LWYZqpGAtUa8zxFrszueCivrTTUyp4PfQNyJyGPfP";
const fees = ["FqMdKvrkzPZLszb1jXW9xBZ59hber3bgBwjEEjespz2V", "6tCyN9WpQwMfp1PgrxCnKrbYMoe8b29KQKDNRiAYxEzQ"];
const token = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ata = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const poolAuthority = "T9bWYeUwkmgd53BHkVHYK7JmDUHpno3nTD76CiqvNGg";

function checkIx(ix, hex, keys, signers, writable) {
  assert.ok(ix instanceof web3.TransactionInstruction);
  assert.equal(String(ix.programId), router);
  assert.equal(ix.data.toString("hex"), hex);
  assert.deepEqual(ix.keys.map(k => String(k.pubkey)), keys.map(String));
  assert.deepEqual(ix.keys.map(k => k.isSigner), keys.map((_, i) => signers.includes(i)));
  assert.deepEqual(ix.keys.map(k => k.isWritable), keys.map((_, i) => writable.includes(i)));
}

test("register the upgrade authority as payer with a fixed listing cap", () => {
  checkIx(c.registerStrategy(registration),
    "790c404b630fb18f2100000068747470733a2f2f6578616d706c652e636f6d2f73747261746567792e6a736f6e018096980000000000",
    [payer, payer, strategyProgram, programData, config, key(2), strategy, key(0), eventAuthority, router],
    [0, 1], [0, 5, 6]);
  const withUri = metadataUri => c.registerStrategy({ ...registration, metadataUri });
  const { data } = withUri("é".repeat(100));
  assert.equal(data.readUInt32LE(8), 200);
  assert.equal(data.readBigUInt64LE(213), 10_000_000n);
  assert.throws(() => withUri("é".repeat(101)), /metadata URI/);
});

test("register an existing pool and create the two classic SPL fee accounts", () => {
  checkIx(c.registerExistingMarket({ payer, strategyProgram, marketState }), "65a037a696967b36",
    [payer, strategy, strategyProgram, marketState, market, key(0), eventAuthority, router], [0], [0, 1, 4]);
  mints.forEach((mint, i) => checkIx(c.initFeeAccount({ payer, market, mint }), "55a9b9d367996f02",
    [payer, market, feeAuthority, mint, fees[i], token, ata, key(0)], [0], [0, 4]));
});

test("both swap directions use the B fee account and the two resolved Lean accounts", () => {
  for (const input of [0, 1]) {
    const output = 1 - input;
    checkIx(c.swapExactIn({ ...trade, input }),
      "f8c69e91e17587c80040420f00000000000000000000000000301b0f000000000000000000000000",
      [trade.trader, strategyProgram, market, marketState, trade.traderInput, trade.traderOutput,
        vaults[input], mints[input], mints[output], token, token, feeAuthority, fees[1],
        router, eventAuthority, router, vaults[output], poolAuthority],
      [0], [3, 4, 5, 6, 12, 16]);
  }
});

test("swap amounts preserve u64 precision and reject invalid inputs", () => {
  const max = (1n << 64n) - 1n;
  const { data } = c.swapExactIn({ ...trade, input: 0, amountIn: max, minAmountOut: max - 1n });
  assert.equal(data.readBigUInt64LE(9), max);
  assert.equal(data.readBigUInt64LE(25), max - 1n);
  for (const changes of [{ amountIn: 0n }, { amountIn: 10 }, { amountIn: max + 1n },
    { minAmountOut: -1n }, { minAmountOut: 1 }, { minAmountOut: max + 1n }, { input: 2 },
    { mints: [key(3), key(3)] }, { vaults: [] }]) {
    assert.throws(() => c.swapExactIn({ ...trade, ...changes }));
  }
});

test("decode a config and variable-length strategy, including a signed timestamp", () => {
  const cfg = Buffer.concat([Buffer.from("9b0caae01efacc82", "hex"), payer.toBuffer(),
    Buffer.from("00002f685900000000", "hex"), key(2).toBuffer(), key(3).toBuffer(), Buffer.of(254)]);
  assert.deepEqual(c.decodeConfig(cfg), {
    admin: payer, reserved: 0, listingFeeLamports: 1_500_000_000n, listingFeeRecipient: key(2),
    treasuryOwner: key(3), bump: 254,
  });
  const record = Buffer.concat([Buffer.from("ae6e2777526aa966", "hex"), strategyProgram.toBuffer(),
    Buffer.from("21000000", "hex"), Buffer.from(registration.metadataUri),
    Buffer.from("01000fac9affffffff0300000000000000fd", "hex")]);
  const expected = {
    programId: strategyProgram, metadataUri: registration.metadataUri,
    interfaceVersion: 1, registeredAt: -1_700_000_000n, marketCount: 3n, bump: 253,
  };
  assert.deepEqual(c.decodeStrategy(record), expected);
  assert.deepEqual(c.decodeStrategy(Buffer.concat([record, Buffer.alloc(167)])), expected);
  assert.throws(() => c.decodeConfig(record), /router account/);
  assert.throws(() => c.decodeStrategy(record.subarray(0, -1)), /metadata length/);
  record[44] = 255;
  assert.throws(() => c.decodeStrategy(record), TypeError);
});

test("decode the two active entries of a four-slot market and reject invalid fields", () => {
  const record = Buffer.concat([Buffer.from("dbbed53700e3c69a", "hex"),
    strategyProgram.toBuffer(), marketState.toBuffer(), Buffer.of(2),
    ...mints.map(k => k.toBuffer()), Buffer.alloc(64), ...vaults.map(k => k.toBuffer()), Buffer.alloc(64),
    Buffer.of(0), payer.toBuffer(), Buffer.from("0078e76800000000fcfb01", "hex")]);
  assert.deepEqual(c.decodeMarket(record), {
    strategyProgram, marketState, mintCount: 2, mints, vaults, supportsExactOut: false, createdBy: payer,
    createdAt: 1_760_000_000n, bump: 252, feeAuthorityBump: 251, feeMintIndex: 1,
  });
  assert.throws(() => c.decodeMarket(record.subarray(0, -1)), /router account/);
  for (const [offset, value] of [[0, 0], [72, 1], [72, 5], [329, 2], [372, 2]]) {
    const bad = Buffer.from(record);
    bad[offset] = value;
    assert.throws(() => c.decodeMarket(bad));
  }
});

function pool() {
  const d = Buffer.alloc(1024);
  d.write("LEANAMM2");
  d[11] = 1;
  d.writeBigUInt64LE(1_000_000_000n, 176);
  d.writeBigUInt64LE(4_000_000_000n, 184);
  d.writeBigUInt64LE(2_000_000_000n, 208);
  d.writeBigUInt64LE(3_000_000n, 288);
  return d;
}

test("replay the eight successive LiteSVM quotes in lean_market.rs", () => {
  const poolData = pool();
  // Input index, strategy input, strategy output, total spent, net received, Pipeline, LP, protocol.
  const rows = [
    [0, 10000003n, 39485160n, 10000003n, 39386447n, 98713n, 59406n, 59406n],
    [1, 10000003n, 2536215n, 10025004n, 2536215n, 25001n, 15000n, 15001n],
    [0, 997n, 3917n, 997n, 3907n, 10n, 6n, 6n],
    [1, 997n, 252n, 1000n, 252n, 3n, 1n, 2n],
    [0, 37000003n, 140227581n, 37000003n, 139877012n, 350569n, 210974n, 210975n],
    [1, 37000003n, 9964627n, 37092504n, 9964627n, 92501n, 55500n, 55501n],
    [0, 1000000n, 3722841n, 1000000n, 3713533n, 9308n, 5601n, 5602n],
    [1, 1000000n, 267191n, 1002500n, 267191n, 2500n, 1500n, 1500n],
  ];
  const add = (offset, delta) => poolData.writeBigUInt64LE(poolData.readBigUInt64LE(offset) + delta, offset);
  for (const [input, amountIn, strategyOut, spent, received, pipelineFee, lpFee, protocolFee] of rows) {
    assert.deepEqual(c.quoteExactIn({ poolData, input, amountIn }),
      { strategyOut, spent, received, pipelineFee, lpFee, protocolFee });
    add(176, input === 0 ? amountIn : -strategyOut);
    add(184, (input === 0 ? -strategyOut : amountIn) - lpFee - protocolFee);
    add(264, lpFee);
    add(280, protocolFee);
  }
});

test("reject unsupported pools, dust and overflows", () => {
  const quote = (poolData, amountIn = 1000n) => c.quoteExactIn({ poolData, input: 1, amountIn });
  assert.throws(() => quote(pool().subarray(0, -1)), /pool/);
  for (const offset of [0, 11, 12, 14, 15, 192, 200, 288, 328, 376, 380]) {
    const d = pool();
    d[offset] ^= 1;
    assert.throws(() => quote(d));
  }
  const empty = pool();
  empty.writeBigUInt64LE(0n, 208);
  assert.throws(() => quote(empty), /liquidity/);
  assert.throws(() => quote(pool(), 1n), /pool fee/);
  assert.throws(() => quote(pool(), 2n), /Zero strategy/);
  assert.throws(() => quote(pool(), (1n << 64n) - 1n), /obligations/);
  assert.throws(() => quote(pool(), (1n << 64n) - 5_000_000_000n), /spend/);
});
