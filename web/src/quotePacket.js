import { Buffer } from "buffer";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { check, PLACEHOLDER } from "./routePacket.js";

const key = x => x.toBase58();
export const pub = s => {
  check(typeof s === "string" && s.length <= 44);
  const k = new PublicKey(s);
  check(key(k) === s);
  return k;
};
export function amountOf(s) {
  check(typeof s === "string" && /^[1-9]\d{0,19}$/.test(s) && BigInt(s) < 2n**64n);
  return BigInt(s);
}

export function readQuote(raw, request, decode) {
  const {from,to,amount,slip} = request;
  check(raw.inputMint === from && raw.outputMint === to && raw.inAmount === String(amount) &&
    Number.isInteger(slip) && slip >= 1 && slip <= 5000 && raw.slippageBps === slip &&
    Array.isArray(raw.tables) && raw.tables.length <= 4);
  const out = amountOf(raw.outAmount), min = amountOf(raw.otherAmountThreshold);
  check(min === out - out * BigInt(slip) / 10000n);
  const {programId,accounts,data} = raw.swapInstruction;
  check(Array.isArray(accounts) && accounts.length <= 100 && typeof data === "string" && data.length <= 256);
  const ix = new TransactionInstruction({
    programId:pub(programId), data:Buffer.from(data,"base64"),
    keys:accounts.map(({pubkey,isWritable,isSigner}) => {
      check(typeof isWritable === "boolean" && typeof isSigner === "boolean");
      return { pubkey:pub(pubkey),isWritable,isSigner };
    }),
  });
  check(ix.data.toString("base64") === data);
  const info = decode(ix, PLACEHOLDER);
  const {input,output} = info;
  check(info.amount === amount && info.out === out && info.slip === slip && key(input.mint) === from &&
    key(output.mint) === to);
  check(new Set(raw.tables).size===raw.tables.length);
  return {ix,info,out,min,tables:raw.tables.map(pub)};
}
