// Core Solana + SPL helpers used to talk to devnet, build accounts, and submit transactions.
import {
  Connection,
  Keypair,
  clusterApiUrl,
  sendAndConfirmTransaction,
  Transaction,
  LAMPORTS_PER_SOL,
  SendTransactionError,
  SystemProgram,
} from "@solana/web3.js";
import {
  ExtensionType,
  getMintLen,
  getOrCreateAssociatedTokenAccount,
  mintTo,
  TOKEN_2022_PROGRAM_ID,
  createInitializeNonTransferableMintInstruction,
  createInitializeMintInstruction,
} from "@solana/spl-token";
import crypto from "crypto";
import fs from "fs";

// ------------------------------------
// CONFIG: load devnet connection + keypairs + demo analytics payload.
// ------------------------------------
const connection = new Connection(clusterApiUrl("devnet"), "confirmed");
const payer = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(fs.readFileSync("authority.json", "utf8")))
);
const engineerWallet = Keypair.generate();

// Dummy performance metrics
const engineerData = {
  name: "Aditya Bilawar",
  commits: 82,
  bugRate: 0.06,
  aiSpend: 10.5,
  reviewLatency: 1.9,
  overallScore: 9.1,
};
const hash = crypto
  .createHash("sha256")
  .update(JSON.stringify(engineerData))
  .digest("hex");

// Require at least 0.5 SOL before attempting any instructions so rent + fees succeed.
const MIN_PAYER_BALANCE = 0.5 * LAMPORTS_PER_SOL;

// Request an airdrop if the authority wallet has run dry.
async function ensurePayerFunded() {
  const balance = await connection.getBalance(payer.publicKey);
  if (balance >= MIN_PAYER_BALANCE) {
    return;
  }
  console.log(
    `💸 Funding payer with 1 SOL airdrop (current balance: ${balance / LAMPORTS_PER_SOL} SOL)`
  );
  const signature = await connection.requestAirdrop(
    payer.publicKey,
    LAMPORTS_PER_SOL
  );
  const latestBlockhash = await connection.getLatestBlockhash();
  await connection.confirmTransaction(
    { signature, ...latestBlockhash },
    "confirmed"
  );
  console.log("✅ Airdrop confirmed");
}

(async () => {
  console.log("🔗 Connecting to Solana Devnet...");
  console.log("Payer:", payer.publicKey.toBase58());
  console.log("Engineer Wallet:", engineerWallet.publicKey.toBase58());

  try {
    // Make sure fees + rent are covered before we touch the chain.
    await ensurePayerFunded();

    // ------------------------------------
    // CREATE NON-TRANSFERABLE TOKEN-2022 MINT
    // 1) create account owned by Token-2022
    // 2) attach the NonTransferable extension
    // 3) initialize mint authority + decimals
    // ------------------------------------
    const mintKeypair = Keypair.generate();

    const mintSpace = getMintLen([ExtensionType.NonTransferable]);
    const lamports = await connection.getMinimumBalanceForRentExemption(
      mintSpace
    );

    const createMintAccountIx = SystemProgram.createAccount({
      fromPubkey: payer.publicKey,
      newAccountPubkey: mintKeypair.publicKey,
      lamports,
      space: mintSpace,
      programId: TOKEN_2022_PROGRAM_ID,
    });

    const initNonTransferableIx = createInitializeNonTransferableMintInstruction(
      mintKeypair.publicKey,
      TOKEN_2022_PROGRAM_ID
    );

    const initMintIx = createInitializeMintInstruction(
      mintKeypair.publicKey,
      0,
      payer.publicKey,
      null,
      TOKEN_2022_PROGRAM_ID
    );

    await sendAndConfirmTransaction(
      connection,
      new Transaction().add(
        createMintAccountIx,
        initNonTransferableIx,
        initMintIx
      ),
      [payer, mintKeypair],
      { commitment: "confirmed" }
    );

    console.log(
      "✅ Created Mint with Non-Transferable extension:",
      mintKeypair.publicKey.toBase58()
    );

    const mint = mintKeypair.publicKey;

    // ------------------------------------
    // CREATE TOKEN ACCOUNT FOR ENGINEER
    // ------------------------------------
    // Associated token accounts hold tokens for a wallet + mint pair.
    const tokenAccount = await getOrCreateAssociatedTokenAccount(
      connection,
      payer,
      mint,
      engineerWallet.publicKey,
      false,
      "confirmed",
      undefined,
      TOKEN_2022_PROGRAM_ID
    );

    console.log("🧩 Token Account:", tokenAccount.address.toBase58());

    // ------------------------------------
    // MINT THE SOULBOUND TOKEN (exactly 1 token to the engineer wallet)
    // ------------------------------------
    await mintTo(
      connection,
      payer,
      mint,
      tokenAccount.address,
      payer,
      1,
      [],
      { commitment: "confirmed" },
      TOKEN_2022_PROGRAM_ID
    );

    console.log("🏅 Minted 1 non-transferable SBT token to engineer wallet");

    // ------------------------------------
    // RECORD HASH (off-chain metadata)
    // ------------------------------------
    console.log("Engineer Metrics Hash:", hash);
    console.log("Engineer Data:", engineerData);
    console.log("SBT successfully minted on Solana Devnet!");
  console.log("Check on Explorer:", `https://explorer.solana.com/address/${mint.toBase58()}?cluster=devnet`);
  } catch (error) {
    // Surface precise Solana errors (with logs) so debugging is approachable.
    if (error instanceof SendTransactionError) {
      console.error("Transaction failed:", error.message);
      try {
        const logs = await error.getLogs(connection);
        if (logs.length) {
          console.error("Solana logs:");
          logs.forEach((log) => console.error(`  • ${log}`));
        }
      } catch (logError) {
        console.error("Unable to fetch transaction logs:", logError);
      }
    } else {
      console.error("Unexpected error:", error);
    }
    process.exit(1);
  }
})();
