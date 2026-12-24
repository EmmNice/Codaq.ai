/**
 * BYOK key encryption: envelope encryption with AES-256-GCM.
 *
 *   1. KMS GenerateDataKey (AES_256) gives a fresh 256-bit data key, in plaintext and encrypted
 *      under Codaq's KMS key. The KMS key never leaves KMS; it's separate from the database.
 *   2. The API key is encrypted locally with AES-256-GCM (random 96-bit IV, 128-bit tag), with the
 *      user and provider as additional authenticated data, so a ciphertext copied to another user
 *      or provider fails to decrypt.
 *   3. Only the ciphertext, IV, tag and the KMS-encrypted data key are stored. The plaintext data
 *      key is discarded straight away.
 *
 * Decrypting asks KMS to decrypt the data key (with the same encryption context), then opens the
 * ciphertext in memory. Nothing here logs a key.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { DecryptCommand, GenerateDataKeyCommand, KMSClient } from "@aws-sdk/client-kms";
import { env } from "./env.js";

const kms = new KMSClient({});

export interface SealedKey {
  v: 1;
  alg: "AES-256-GCM";
  /** base64 */
  ct: string;
  iv: string;
  tag: string;
  /** KMS-encrypted data key, base64. */
  edk: string;
}

const aad = (sub: string, provider: string) => Buffer.from(`codaq-byok:v1:${sub}:${provider}`);
const context = (sub: string, provider: string) => ({ purpose: "byok", sub, provider });

export async function sealKey(plaintext: string, sub: string, provider: string, deps: { generateDataKey?: () => Promise<{ plain: Uint8Array; encrypted: Uint8Array }> } = {}): Promise<SealedKey> {
  const dk = deps.generateDataKey
    ? await deps.generateDataKey()
    : await kms.send(new GenerateDataKeyCommand({ KeyId: env.secretsKeyId, KeySpec: "AES_256", EncryptionContext: context(sub, provider) })).then((r) => ({ plain: r.Plaintext!, encrypted: r.CiphertextBlob! }));
  const key = Buffer.from(dk.plain);
  try {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", key, iv);
    c.setAAD(aad(sub, provider));
    const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
    return { v: 1, alg: "AES-256-GCM", ct: ct.toString("base64"), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), edk: Buffer.from(dk.encrypted).toString("base64") };
  } finally {
    key.fill(0);
  }
}

export async function openKey(sealed: SealedKey, sub: string, provider: string, deps: { decryptDataKey?: (edk: Uint8Array) => Promise<Uint8Array> } = {}): Promise<string> {
  if (sealed?.v !== 1 || sealed.alg !== "AES-256-GCM") throw new Error("Unsupported key format");
  const edk = Buffer.from(sealed.edk, "base64");
  const plain = deps.decryptDataKey
    ? await deps.decryptDataKey(edk)
    : await kms.send(new DecryptCommand({ CiphertextBlob: edk, EncryptionContext: context(sub, provider) })).then((r) => r.Plaintext!);
  const key = Buffer.from(plain);
  try {
    const d = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64"));
    d.setAAD(aad(sub, provider));
    d.setAuthTag(Buffer.from(sealed.tag, "base64"));
    return Buffer.concat([d.update(Buffer.from(sealed.ct, "base64")), d.final()]).toString("utf8");
  } finally {
    key.fill(0);
  }
}
