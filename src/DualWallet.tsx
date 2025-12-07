// src/DualWallet.tsx
import React, { useEffect, useState } from "react";
import { randomBytes, Mnemonic, HDNodeWallet, ethers } from "ethers";
import {
  Shield,
  Key,
  Copy,
  Trash2,
  Eye,
  EyeOff,
  Upload,
  Wallet,
  CheckCircle,
  AlertCircle,
} from "lucide-react";
import { saveWalletDB, loadWalletDB, deleteWalletDB, WalletDataShape } from "./walletStore";

/**
 * Helper: compute deterministic keystore id from mnemonic using SHA-256 (hex)
 */
async function sha256Hex(input: string) {
  const enc = new TextEncoder();
  const data = enc.encode(input);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hex = hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
  return hex;
}

interface Account {
  type: "ECDSA" | "FALCON";
  address?: string;
  publicKey?: string;
  privateKey?: string | null;
}

export default function DualWallet() {
  const [walletData, setWalletData] = useState<WalletDataShape | null>(null);
  const [loading, setLoading] = useState(true);
  const [stage, setStage] = useState<"choose" | "create" | "import" | "unlock">("choose");
  const [mnemonic, setMnemonic] = useState("");
  const [importInput, setImportInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [ecdsaAccount, setEcdsaAccount] = useState<Account | null>(null);
  const [falconAccount, setFalconAccount] = useState<Account | null>(null);
  const [showPrivateKeys, setShowPrivateKeys] = useState(false);
  const [activeTab, setActiveTab] = useState<"ECDSA" | "FALCON">("ECDSA");
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const existing = await loadWalletDB();
        if (existing) {
          setWalletData(existing);
          setStage("unlock");
        }
      } catch (e) {
        console.error("loadWalletDB failed", e);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  // Create: generate mnemonic and show it
  function handleCreateWallet() {
    const entropy = randomBytes(32);
    const phrase = Mnemonic.fromEntropy(entropy).phrase;
    setMnemonic(phrase);
    setStage("create");
    setError(null);
    setSuccess(null);
  }

  // Import button -> show import textarea
  function handleImportClick() {
    setStage("import");
    setError(null);
    setSuccess(null);
  }

  // Validate import mnemonic and proceed to "create" (so we reuse same flow)
  function handleImport() {
    setError(null);
    const phrase = importInput.trim().toLowerCase();
    if (!Mnemonic.isValidMnemonic(phrase)) {
      setError("Invalid mnemonic phrase. Make sure it's 12 or 24 words and correct.");
      return;
    }
    setMnemonic(phrase);
    setStage("create"); // reuse same save flow, but save will try recover first
    setImportInput("");
  }

  // Save wallet: ECDSA encrypted with mnemonic, and ensure Falcon keystore exists on server.
  async function handleSaveWallet() {
    if (!mnemonic || !Mnemonic.isValidMnemonic(mnemonic)) {
      setError("No valid mnemonic to save.");
      return;
    }

    setCreating(true);
    setError(null);
    setSuccess(null);

    try {
      // 1) Create ECDSA keystore encrypted with mnemonic (mnemonic is the "password")
      const ecdsaWallet = HDNodeWallet.fromPhrase(mnemonic);
      const ecdsaKeystore = await ecdsaWallet.encrypt(mnemonic);

      // 2) Deterministic Falcon keystore id derived from mnemonic
      const idHash = await sha256Hex(mnemonic);
      const accountId = `falcon_${idHash}`;

      // 3) Try to recover existing keystore on server first
      const recoverResp = await fetch("http://127.0.0.1:8081/recover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          password: mnemonic,
          account_id: accountId,
          return_private_key: false,
        }),
      });

      let falconPub: string | null = null;
      if (recoverResp.ok) {
        const j = await recoverResp.json();
        falconPub = j.pubkey_base64;
      } else {
        // If recover failed (404 or not found), call generate to create & save server keystore
        const genResp = await fetch("http://127.0.0.1:8081/generate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: mnemonic, account_id: accountId }),
        });

        if (!genResp.ok) {
          const text = await genResp.text();
          throw new Error("Falcon generate failed: " + text);
        }
        const j = await genResp.json();
        falconPub = j.pubkey_base64;
      }

      // 4) Save everything to IndexedDB
      const walletDataToSave: WalletDataShape = {
        mnemonic,
        ecdsaKeystore,
        falconData: {
          pubkey: falconPub || "",
          keystoreId: accountId,
        },
      };

      await saveWalletDB(walletDataToSave);
      setWalletData(walletDataToSave);
      setSuccess("✅ Wallet created/imported and saved locally. You can now unlock it.");
      // automatically move to unlock stage
      setTimeout(() => {
        setStage("unlock");
        setMnemonic("");
      }, 800);
    } catch (err: any) {
      console.error("handleSaveWallet error", err);
      setError(err?.message || "Failed to save wallet");
    } finally {
      setCreating(false);
    }
  }

  // Unlock: use mnemonic from local walletData (we stored it) to derive ECDSA and recover Falcon private/public
  async function handleUnlockWithLocalMnemonic() {
    if (!walletData) {
      setError("No wallet saved locally");
      return;
    }

    setError(null);
    setSuccess(null);
    setCreating(true);

    try {
      const mn = walletData.mnemonic;
      // ECDSA: decrypt keystore using mnemonic
      const ecdsaWallet = await ethers.Wallet.fromEncryptedJson(walletData.ecdsaKeystore, mn);
      setEcdsaAccount({ type: "ECDSA", address: ecdsaWallet.address, privateKey: ecdsaWallet.privateKey });

      // Falcon: recover private/public (ask server for private key)
      const resp = await fetch("http://127.0.0.1:8081/recover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          password: mn,
          account_id: walletData.falconData.keystoreId,
          return_private_key: true,
        }),
      });

      if (!resp.ok) {
        const txt = await resp.text();
        throw new Error("Falcon recover failed: " + txt);
      }

      const j = await resp.json();
      setFalconAccount({
        type: "FALCON",
        publicKey: j.pubkey_base64,
        privateKey: j.private_key_base64 ?? null,
      });

      setSuccess("✅ Wallet unlocked");
    } catch (err: any) {
      console.error("unlock error", err);
      setError(err?.message || "Failed to unlock wallet");
      setEcdsaAccount(null);
      setFalconAccount(null);
    } finally {
      setCreating(false);
    }
  }

  // Delete local wallet (IndexedDB) and clear state
  async function confirmDelete() {
    try {
      await deleteWalletDB();
      setWalletData(null);
      setEcdsaAccount(null);
      setFalconAccount(null);
      setShowPrivateKeys(false);
      setStage("choose");
      setSuccess("✅ Wallet deleted locally");
      setTimeout(() => setSuccess(null), 2500);
    } catch (err) {
      console.error("delete error", err);
      setError("Failed to delete wallet locally");
    } finally {
      setShowDeleteConfirm(false);
    }
  }

  function copyToClipboard(text?: string, label?: string) {
    if (!text) return;
    navigator.clipboard.writeText(text).then(
      () => {
        setSuccess(`${label ?? "Value"} copied`);
        setTimeout(() => setSuccess(null), 1500);
      },
      () => setError("Copy failed")
    );
  }

  function togglePrivateKeys() {
    setShowPrivateKeys((s) => !s);
    if (!showPrivateKeys) {
      setSuccess("Private keys visible — keep them safe!");
      setTimeout(() => setSuccess(null), 3000);
    }
  }

  if (loading) {
    return (
      <div className="wallet-container">
        <div className="loading-spinner">
          <div className="spinner" />
          <p>Loading wallet...</p>
        </div>
      </div>
    );
  }

  // Dashboard when unlocked
  if (ecdsaAccount && falconAccount) {
    return (
      <div className="wallet-container">
        <div className="wallet-content">
          <header className="wallet-header">
            <div className="header-left">
              <div className="logo-icon"><Wallet size={32} /></div>
              <div>
                <h1 className="title">Dual Crypto Wallet</h1>
                <p className="subtitle">ECDSA + Falcon-512</p>
              </div>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button onClick={() => setShowDeleteConfirm(true)} className="btn-delete"><Trash2 size={16} /> Delete</button>
            </div>
          </header>

          {success && <div className="alert alert-success"><CheckCircle /> {success}</div>}
          {error && <div className="alert alert-error"><AlertCircle /> {error}</div>}

          <div className="tabs">
            <button onClick={() => setActiveTab("ECDSA")} className={`tab ${activeTab === "ECDSA" ? "active" : ""}`}><Key /> ECDSA</button>
            <button onClick={() => setActiveTab("FALCON")} className={`tab ${activeTab === "FALCON" ? "active" : ""}`}><Shield /> Falcon</button>
          </div>

          <div className="account-container">
            {activeTab === "ECDSA" ? (
              <div className="account-content">
                <h3>ECDSA Account</h3>
                <div className="field">
                  <label>Address</label>
                  <div className="row">
                    <input readOnly value={ecdsaAccount.address} />
                    <button onClick={() => copyToClipboard(ecdsaAccount.address, "Address")}><Copy /></button>
                  </div>
                </div>

                {showPrivateKeys && ecdsaAccount.privateKey && (
                  <div className="field">
                    <label>Private Key</label>
                    <div className="row">
                      <input readOnly value={ecdsaAccount.privateKey} />
                      <button onClick={() => copyToClipboard(ecdsaAccount.privateKey ?? undefined, "Private Key")} className="danger">Copy</button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="account-content">
                <h3>Falcon-512 Account</h3>
                <div className="field">
                  <label>Public Key (base64)</label>
                  <div className="row">
                    <textarea readOnly value={falconAccount.publicKey} rows={3} />
                    <button onClick={() => copyToClipboard(falconAccount.publicKey, "Falcon Public Key")}><Copy /></button>
                  </div>
                </div>

                {showPrivateKeys && falconAccount.privateKey && (
                  <div className="field">
                    <label>Private Key (base64)</label>
                    <div className="row">
                      <textarea readOnly value={falconAccount.privateKey} rows={4} />
                      <button onClick={() => copyToClipboard(falconAccount.privateKey!, "Falcon Private Key")} className="danger">Copy</button>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="divider" />
            <button onClick={togglePrivateKeys} className="btn-secondary full-width">{showPrivateKeys ? <EyeOff /> : <Eye />} {showPrivateKeys ? "Hide" : "Show"} Private Keys</button>
          </div>
        </div>

        {showDeleteConfirm && (
          <div className="modal-backdrop">
            <div className="modal">
              <h3>Delete Wallet</h3>
              <p>This removes local wallet data (IndexedDB). Keystore file on the server is not removed.</p>
              <div className="modal-actions">
                <button onClick={() => setShowDeleteConfirm(false)}>Cancel</button>
                <button className="danger" onClick={confirmDelete}>Delete</button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // LOGIN / CREATE / IMPORT UI
  return (
    <div className="wallet-container">
      <div className="wallet-card">
        <div className="card-header">
          <div className="logo"><Shield size={48} /></div>
          <div>
            <h1>Dual Crypto Wallet</h1>
            <p className="muted">Create or import using your mnemonic (mnemonic is used as the encryption password & Falcon key password).</p>
          </div>
        </div>

        {success && <div className="alert alert-success">{success}</div>}
        {error && <div className="alert alert-error">{error}</div>}

        {stage === "choose" && (
          <div className="actions">
            <button className="btn-primary" onClick={handleCreateWallet}><Wallet /> Create New Wallet</button>
            <button className="btn-outline" onClick={handleImportClick}><Upload /> Import Wallet</button>
          </div>
        )}

        {stage === "create" && (
          <div className="form">
            <label>Your recovery phrase (write this down)</label>
            <textarea readOnly rows={3} value={mnemonic} />
            <p className="muted">This mnemonic is used as your ECDSA keystore password and as the Falcon keystore password.</p>

            <div className="row" style={{ marginTop: 12 }}>
              <button className="btn-primary" onClick={handleSaveWallet} disabled={creating}>{creating ? "Saving..." : "Save Wallet"}</button>
              <button className="btn-secondary" onClick={() => { setStage("choose"); setMnemonic(""); }}>Back</button>
            </div>
          </div>
        )}

        {stage === "import" && (
          <div className="form">
            <label>Paste your mnemonic</label>
            <textarea rows={3} value={importInput} onChange={(e) => setImportInput(e.target.value)} />
            <div className="row" style={{ marginTop: 12 }}>
              <button className="btn-primary" onClick={handleImport} disabled={!importInput.trim()}>Continue</button>
              <button className="btn-secondary" onClick={() => { setStage("choose"); setImportInput(""); }}>Back</button>
            </div>
          </div>
        )}

        {stage === "unlock" && (
          <div className="form">
            <label>Unlock wallet</label>
            <p className="muted">This will use the locally stored mnemonic to decrypt the ECDSA keystore and recover Falcon keys from server.</p>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn-primary" onClick={handleUnlockWithLocalMnemonic} disabled={creating}>{creating ? "Unlocking..." : "Unlock Wallet"}</button>
              <button className="btn-secondary" onClick={() => { setStage("choose"); }}>Back</button>
            </div>
          </div>
        )}
      </div>

      <footer className="footer">🔒 Secured with AES-256-GCM & Falcon-512 (server-side keystore)</footer>
    </div>
  );
}
