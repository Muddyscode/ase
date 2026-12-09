/**
 * pnpm --filter @ase/worker receipt-key
 *
 * Prints a new receipt signing key and its public key. Put the key in .env
 * (and in Vercel) as RECEIPT_SIGNING_KEY; never commit it. The public key is
 * safe to share: it is what anyone uses to check a receipt.
 */
import { ed25519Signer, newReceiptSeed } from "@ase/adapters";

const seed = newReceiptSeed();
const signer = ed25519Signer(seed);
console.log(`RECEIPT_SIGNING_KEY=${seed}`);
console.log(`# public key ${signer.publicKey.publicKey}  key id ${signer.keyId}`);
