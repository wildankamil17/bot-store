import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { ConfigurationError } from './errors.js';

const CIPHER_ALGORITHM = 'aes-256-gcm';
const ENVELOPE_PREFIX = 'enc:v1';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const HEX_KEY_PATTERN = /^[0-9a-fA-F]{64}$/;

export class InventoryCipher {
  private readonly keyBuffer: Buffer | null;

  public constructor(hexKey?: string) {
    if (!hexKey || hexKey.trim() === '') {
      this.keyBuffer = null;
      return;
    }

    const trimmed = hexKey.trim();
    if (!HEX_KEY_PATTERN.test(trimmed)) {
      throw new ConfigurationError(
        'INVENTORY_ENCRYPTION_KEY has invalid format',
        'Konfigurasi `INVENTORY_ENCRYPTION_KEY` tidak valid (harus 64 karakter hex / 32 byte). Perbaiki di `.env` server.',
      );
    }

    this.keyBuffer = Buffer.from(trimmed, 'hex');
  }

  public isConfigured(): boolean {
    return this.keyBuffer !== null;
  }

  public encrypt(plaintext: string): string {
    const key = this.requireKey();
    const iv = randomBytes(IV_LENGTH_BYTES);
    const cipher = createCipheriv(CIPHER_ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });

    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return `${ENVELOPE_PREFIX}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
  }

  public decrypt(envelope: string): string {
    const key = this.requireKey();
    const parts = envelope.split(':');
    if (parts.length !== 5 || `${parts[0]}:${parts[1]}` !== ENVELOPE_PREFIX) {
      throw new ConfigurationError(
        'Inventory payload envelope format is invalid',
        'Format payload inventori terenkripsi tidak valid. Hubungi admin untuk memeriksa stok produk.',
      );
    }

    const [, , ivHex, authTagHex, ciphertextHex] = parts;
    if (!ivHex || !authTagHex || !ciphertextHex) {
      throw new ConfigurationError(
        'Inventory payload envelope has empty segments',
        'Payload inventori terenkripsi rusak. Hubungi admin.',
      );
    }

    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    const ciphertext = Buffer.from(ciphertextHex, 'hex');

    const decipher = createDecipheriv(CIPHER_ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  }

  private requireKey(): Buffer {
    if (!this.keyBuffer) {
      throw new ConfigurationError(
        'INVENTORY_ENCRYPTION_KEY is not configured',
        'Fitur stok/pengiriman **AUTO** belum dapat digunakan karena `INVENTORY_ENCRYPTION_KEY` belum diatur di environment server.',
      );
    }
    return this.keyBuffer;
  }
}
