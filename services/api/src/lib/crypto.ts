import { DecryptCommand, EncryptCommand, KMSClient } from "@aws-sdk/client-kms";
import { env } from "./env.js";

/**
 * Encrypts user secrets (deploy tokens, app environment variables) with the platform KMS key.
 * The encryption context binds each ciphertext to its owner, so a value copied to another
 * user's record cannot be decrypted.
 */
const kms = new KMSClient({});

export async function encryptSecret(plaintext: string, context: Record<string, string>): Promise<string> {
  const res = await kms.send(
    new EncryptCommand({ KeyId: env.secretsKeyId, Plaintext: new TextEncoder().encode(plaintext), EncryptionContext: context }),
  );
  return Buffer.from(res.CiphertextBlob!).toString("base64");
}

export async function decryptSecret(ciphertext: string, context: Record<string, string>): Promise<string> {
  const res = await kms.send(new DecryptCommand({ CiphertextBlob: Buffer.from(ciphertext, "base64"), EncryptionContext: context }));
  return new TextDecoder().decode(res.Plaintext);
}

/** "sk_live_abcdef123456" → "sk_l••••3456" for display. */
export function maskSecret(value: string): string {
  if (value.length <= 8) return "••••";
  return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}
