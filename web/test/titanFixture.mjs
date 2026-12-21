// Synthetic, deterministic Titan v3 single-hop Raydium v4 response. Never broadcast.
import { Buffer } from "node:buffer";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { ATA, TOKEN, TOKEN_2022, WSOL, ataOf } from "../src/amm.js";
import { PLACEHOLDER } from "../src/routePacket.js";
const program = new PublicKey("T1TANpTeScyeqVzzgNViGDNrkQ6qHz9KrSBS4aNXvGT");
const atlas = PublicKey.findProgramAddressSync([Buffer.from("atlas")],program)[0];
export function titanFixture({from, to, amount, out, slip=50, payer=PLACEHOLDER}) {
  payer = new PublicKey(payer);
  from = new PublicKey(from);
  to = new PublicKey(to);
  amount = BigInt(amount);
  out = BigInt(out);
  const data = Buffer.alloc(36);
  data[0] = 42;
  data[1] = to.equals(WSOL)?3:from.equals(WSOL)?0:2;
  data.writeBigUInt64LE(amount,2);
  data.writeBigUInt64LE(out,10);
  data.writeUInt16LE(slip,18);
  data[20] = 2;
  data.writeUInt32LE(1,24);
  data[28] = 36;
  data[30] = 1;
  data.writeUInt32LE(1000000000,31);
  data[35] = 9;
  const meta = (address,isWritable=false,isSigner=false) =>
    ({pubkey:address.toString(),isSigner,isWritable});
  const dummy = n => new PublicKey(Buffer.alloc(32,n));
  const user = meta(payer,true,true);
  const src = meta(ataOf(atlas,from,TOKEN),true);
  const dst = meta(ataOf(atlas,to,TOKEN),true);
  const accounts = [user,{...user},meta(atlas),meta(ataOf(payer,from,TOKEN),true),
    meta(ataOf(payer,to,TOKEN),true),meta(TOKEN),meta(TOKEN_2022),meta(SystemProgram.programId),meta(ATA),
    meta(program),meta(program),meta(program),src,dst,meta(from),meta(to),
    meta(TOKEN),meta(dummy(198),true),meta("5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1"),
    meta(dummy(199),true),meta(dummy(200),true),{...src},{...dst},meta(atlas),
    meta("675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8")];
  return {
    inputMint:from.toBase58(),outputMint:to.toBase58(),
    inAmount:String(amount),outAmount:String(out),slippageBps:slip,
    otherAmountThreshold:String(out-out*BigInt(slip)/10000n),
    swapInstruction:{programId:program.toBase58(),accounts,data:data.toString("base64")},
    tables:[],priceImpactPct:null,expiresAtMs:Date.now()+15000,
  };
}
