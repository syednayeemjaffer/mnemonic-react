// src/walletStore.ts
import { openDB } from "idb";

export interface WalletDataShape {
  mnemonic: string; // plaintext mnemonic (you requested this behavior)
  ecdsaKeystore: string; // keystore JSON produced by ethers
  falconData: {
    pubkey: string;   // base64 pubkey returned by backend
    keystoreId: string; // deterministic ID derived from mnemonic (sha256 hex)
  };
}

const DB_NAME = "DualWalletDB";
const STORE_NAME = "WalletStore";

async function getDB() {
  return openDB(DB_NAME, 1, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    },
  });
}

export async function saveWalletDB(data: WalletDataShape) {
  const db = await getDB();
  await db.put(STORE_NAME, data, "wallet");
}

export async function loadWalletDB(): Promise<WalletDataShape | null> {
  const db = await getDB();
  return (await db.get(STORE_NAME, "wallet")) || null;
}

export async function deleteWalletDB() {
  const db = await getDB();
  await db.delete(STORE_NAME, "wallet");
}
