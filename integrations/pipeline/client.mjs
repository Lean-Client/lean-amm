// Pipeline v1, dd2dcb0188f3b04ebfe13ea194d188bae0f1ce14.
// Offline builders for Lean's classic SPL pair. Pass @solana/web3.js v1.
// The caller checks account addresses, owners, activation and live balances.
import { Buffer } from "buffer";

const MAX_LISTING_FEE_LAMPORTS = 10_000_000n;
const U64 = (1n << 64n) - 1n;
const MAX_URI_BYTES = 200;

function check(condition, reason) {
  if (!condition) throw new Error(reason);
}

function checkInput(input, amountIn) {
  check(input === 0 || input === 1, "input must be 0 (A) or 1 (B)");
  check(typeof amountIn === "bigint" && amountIn > 0n && amountIn <= U64, "Expected positive u64 amountIn");
}

const ceilBps = (amount, rate) => (amount * rate + 9999n) / 10000n;

// Mirror lean_market.rs::model. Read booked reserves, excluding unclaimed
// fees and surplus tokens. The price alone cannot establish execution.
function quoteExactIn({ poolData, input, amountIn }) {
  checkInput(input, amountIn);
  const d = Buffer.from(poolData);
  const word = offset => d.readBigUInt64LE(offset);
  check(d.length === 1024 && word(0) === 0x324d4d414e41454cn, "Invalid Lean v2 pool");
  check(d[11] === 1 && d[12] === 0 && d[13] <= 1 && d[14] === 0 && d[15] === 0 &&
    word(192) === 0n && word(200) === 0n && word(288) === 3_000_000n && d.readUInt16LE(328) === 0,
    "Expected a full-range pool with a fixed 30 bps fee in B");

  const reserves = [word(176), word(184)];
  check(reserves.every(r => r > 0n) && word(208) > 0n, "Pool lacks liquidity");
  for (const i of [0, 1]) {
    // Classic mints can have a freeze authority (bit 31) but no extension bits.
    check((d.readUInt32LE(376 + 4 * i) & 0x7fffffff) === 0, "Mint extensions are unsupported");
    const obligations = reserves[i] + word(256 + 8 * i) + word(272 + 8 * i);
    check(obligations + (i === input ? amountIn : 0n) <= U64, "Vault obligations overflow");
  }

  const curve = n => n * reserves[1 - input] / (reserves[input] + n);
  const b = input === 0 ? curve(amountIn) : amountIn;
  const fee = ceilBps(b, 30n);
  const protocolFee = ceilBps(b, 15n);
  check(b > fee, "Amount too small for the pool fee");
  const strategyOut = input === 0 ? b - fee : curve(b - fee);
  check(strategyOut > 0n, "Zero strategy output");

  // Pipeline takes its fee after the strategy pays B, or on top of B sent.
  const pipelineFee = ceilBps(input === 0 ? strategyOut : amountIn, 25n);
  const spent = input === 0 ? amountIn : amountIn + pipelineFee;
  const received = input === 0 ? strategyOut - pipelineFee : strategyOut;
  check(spent <= U64, "Total spend overflows u64");
  return { spent, received, strategyOut, pipelineFee, lpFee: fee - protocolFee, protocolFee };
}

export function makeClient({ PublicKey, TransactionInstruction, SystemProgram }) {
  const PROGRAM_ID = new PublicKey("PiPEf4fFBpYXCtgfiWgVWzZNXnq2wZ7bnXidJCTwf34");
  const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
  const ATA = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
  const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
  const derive = (id, ...seeds) => PublicKey.findProgramAddressSync(
    seeds.map(s => Buffer.isBuffer(s) ? s : s.toBuffer()), id,
  )[0];
  const pda = {
    config: () => derive(PROGRAM_ID, Buffer.from("config")),
    strategy: program => derive(PROGRAM_ID, Buffer.from("strategy"), program),
    market: (program, state) => derive(PROGRAM_ID, Buffer.from("market"), program, state),
    feeAuthority: market => derive(PROGRAM_ID, Buffer.from("fees"), market),
    feeAccount: (market, mint) => pda.associatedToken(pda.feeAuthority(market), mint),
    programData: program => derive(LOADER, program),
    eventAuthority: () => derive(PROGRAM_ID, Buffer.from("__event_authority")),
    associatedToken: (owner, mint) => derive(ATA, owner, TOKEN_PROGRAM_ID, mint),
    poolAuthority: (program, state) => derive(program, Buffer.from("auth"), state),
  };

  const ro = (pubkey, isSigner = false) => ({ pubkey, isSigner, isWritable: false });
  const rw = (pubkey, isSigner = false) => ({ pubkey, isSigner, isWritable: true });
  const events = () => [ro(pda.eventAuthority()), ro(PROGRAM_ID)];
  // Anchor discriminators and account ordering from crates/pipeline-client.
  const ix = (tag, keys, ...args) => new TransactionInstruction({
    programId: PROGRAM_ID, keys, data: Buffer.concat([Buffer.from(tag, "hex"), ...args]),
  });

  function registerStrategy({ payer, strategyProgram, listingFeeRecipient, metadataUri }) {
    check(typeof metadataUri === "string", "Expected a metadata URI");
    const uri = Buffer.from(metadataUri, "utf8");
    check(uri.length <= MAX_URI_BYTES && uri.toString("utf8") === metadataUri, "Invalid metadata URI bytes");
    const length = Buffer.alloc(4);
    length.writeUInt32LE(uri.length);
    const terms = Buffer.alloc(9);
    terms[0] = 1; // Interface version
    terms.writeBigUInt64LE(MAX_LISTING_FEE_LAMPORTS, 1);
    return ix("790c404b630fb18f", [
      rw(payer, true), ro(payer, true), // The payer is also the upgrade authority.
      ro(strategyProgram), ro(pda.programData(strategyProgram)), ro(pda.config()),
      rw(listingFeeRecipient), rw(pda.strategy(strategyProgram)), ro(SystemProgram.programId), ...events(),
    ], length, uri, terms);
  }

  function registerExistingMarket({ payer, strategyProgram, marketState }) {
    return ix("65a037a696967b36", [
      rw(payer, true), rw(pda.strategy(strategyProgram)), ro(strategyProgram), ro(marketState),
      rw(pda.market(strategyProgram, marketState)), ro(SystemProgram.programId), ...events(),
    ]);
  }

  // Include one instruction for each mint when registering a market.
  function initFeeAccount({ payer, market, mint }) {
    return ix("55a9b9d367996f02", [
      rw(payer, true), ro(market), ro(pda.feeAuthority(market)), ro(mint),
      rw(pda.feeAccount(market, mint)), ro(TOKEN_PROGRAM_ID), ro(ATA), ro(SystemProgram.programId),
    ]);
  }

  // mints and vaults are always [A, B]. minAmountOut applies to the trader's
  // net receipt. amountIn is the amount sent to the strategy in either direction.
  function swapExactIn({ trader, strategyProgram, marketState, mints, vaults,
    traderInput, traderOutput, input, amountIn, minAmountOut }) {
    checkInput(input, amountIn);
    check(typeof minAmountOut === "bigint" && minAmountOut >= 0n && minAmountOut <= U64,
      "Expected u64 minAmountOut");
    check(mints.length === 2 && vaults.length === 2 && !mints[0].equals(mints[1]) &&
      !vaults[0].equals(vaults[1]), "Expected two distinct mints and vaults");
    const output = 1 - input;
    const market = pda.market(strategyProgram, marketState);
    // Borsh mode=0, amountIn, amountOut=0, minAmountOut, integratorFeeBps=0,
    // inputHookAccounts=0, extra=[].
    const args = Buffer.alloc(32);
    args.writeBigUInt64LE(amountIn, 1);
    args.writeBigUInt64LE(minAmountOut, 17);
    return ix("f8c69e91e17587c8", [
      ro(trader, true), ro(strategyProgram), ro(market), rw(marketState), rw(traderInput),
      rw(traderOutput), rw(vaults[input]), ro(mints[input]), ro(mints[output]),
      ro(TOKEN_PROGRAM_ID), ro(TOKEN_PROGRAM_ID), ro(pda.feeAuthority(market)),
      rw(pda.feeAccount(market, mints[1])), ro(PROGRAM_ID), // No integrator.
      ...events(), rw(vaults[output]), ro(pda.poolAuthority(strategyProgram, marketState)),
    ], args);
  }

  function account(data, tag, minSize) {
    const d = Buffer.from(data);
    check(d.length >= minSize && d.subarray(0, 8).equals(Buffer.from(tag, "hex")), "Invalid router account");
    return d;
  }
  const key = (d, offset) => new PublicKey(d.subarray(offset, offset + 32));

  function decodeConfig(data) {
    const d = account(data, "9b0caae01efacc82", 114);
    return {
      admin: key(d, 8), reserved: d[40], listingFeeLamports: d.readBigUInt64LE(41),
      listingFeeRecipient: key(d, 49), treasuryOwner: key(d, 81), bump: d[113],
    };
  }

  function decodeStrategy(data) {
    const d = account(data, "ae6e2777526aa966", 62);
    const size = d.readUInt32LE(40);
    const end = 44 + size;
    check(size <= MAX_URI_BYTES && end + 18 <= d.length, "Invalid strategy metadata length");
    const metadataUri = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(d.subarray(44, end));
    return {
      programId: key(d, 8), metadataUri, interfaceVersion: d[end], registeredAt: d.readBigInt64LE(end + 1),
      marketCount: d.readBigUInt64LE(end + 9), bump: d[end + 17],
    };
  }

  function decodeMarket(data) {
    const d = account(data, "dbbed53700e3c69a", 373);
    const mintCount = d[72];
    const feeMintIndex = d[372];
    check(mintCount >= 2 && mintCount <= 4 && d[329] <= 1 &&
      (feeMintIndex < mintCount || feeMintIndex === 255), "Invalid market fields");
    // Each array occupies four keys on the wire regardless of mintCount.
    const keys = start => Array.from({ length: mintCount }, (_, i) => key(d, start + 32 * i));
    return {
      strategyProgram: key(d, 8), marketState: key(d, 40), mintCount, mints: keys(73), vaults: keys(201),
      supportsExactOut: d[329] === 1, createdBy: key(d, 330), createdAt: d.readBigInt64LE(362),
      bump: d[370], feeAuthorityBump: d[371], feeMintIndex,
    };
  }

  return {
    PROGRAM_ID, TOKEN_PROGRAM_ID, MAX_LISTING_FEE_LAMPORTS, pda, registerStrategy,
    registerExistingMarket, initFeeAccount, swapExactIn, quoteExactIn, decodeConfig, decodeStrategy, decodeMarket,
  };
}
