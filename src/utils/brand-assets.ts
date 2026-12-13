import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AttachmentBuilder } from 'discord.js';
import { ValidationError } from './errors.js';

export interface ResolvedBrandAsset {
  url: string;
  file?: AttachmentBuilder;
}

const currentDir = dirname(fileURLToPath(import.meta.url));
const projectRootFromModule = resolve(currentDir, '..', '..');
const LOCAL_QRIS_PREFIX = 'local://qris/';
const MAX_QRIS_BYTES = 8 * 1024 * 1024;
const ALLOWED_QRIS_MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
};

function resolveLocalAssetPath(filename: string): string | null {
  const candidates = [
    resolve(process.cwd(), 'assets', filename),
    resolve(projectRootFromModule, 'assets', filename),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function getQrisStorageDir(): string {
  return resolve(process.cwd(), 'data', 'qris');
}

const DISCORD_CDN_HOSTS = new Set(['cdn.discordapp.com', 'media.discordapp.net']);
const DISCORD_URL_EXPIRY_BUFFER_SECONDS = 300;

/**
 * Checks whether a remote HTTPS asset URL is valid and not an expired Discord CDN attachment link.
 * Discord CDN attachment links (`?ex=<hex>`) expire after ~24h and cause HTTP 400 errors in
 * Components v2 MediaGallery / Thumbnail payloads once expired.
 */
export function isUsableRemoteAssetUrl(value: string | null | undefined): value is string {
  if (!value) {
    return false;
  }
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'https:') {
      return false;
    }

    if (DISCORD_CDN_HOSTS.has(parsed.hostname.toLowerCase())) {
      const exParam = parsed.searchParams.get('ex');
      if (!exParam || !/^[0-9a-f]+$/i.test(exParam)) {
        return false;
      }
      const expiresAtSeconds = Number.parseInt(exParam, 16);
      const nowSeconds = Math.floor(Date.now() / 1000);
      if (
        !Number.isFinite(expiresAtSeconds) ||
        expiresAtSeconds <= nowSeconds + DISCORD_URL_EXPIRY_BUFFER_SECONDS
      ) {
        return false;
      }
    }

    return true;
  } catch {
    return false;
  }
}

function isSafeHttpsUrl(value: string | null | undefined): value is string {
  return isUsableRemoteAssetUrl(value);
}

export function isLocalQrisRef(value: string | null | undefined): value is string {
  if (!value) {
    return false;
  }
  return /^local:\/\/qris\/[a-zA-Z0-9._-]+$/.test(value.trim());
}

export async function saveUploadedQrisImage(input: {
  url: string;
  filename: string;
  contentType: string | null;
  sizeBytes: number;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const mime = input.contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  const extFromMime = ALLOWED_QRIS_MIME_TO_EXT[mime];
  if (!extFromMime) {
    throw new ValidationError(
      `Unsupported QRIS content type: ${mime || 'unknown'}`,
      'Gambar QRIS harus berformat **PNG**, **JPG**, atau **WEBP**.',
    );
  }

  if (
    !Number.isFinite(input.sizeBytes) ||
    input.sizeBytes <= 0 ||
    input.sizeBytes > MAX_QRIS_BYTES
  ) {
    throw new ValidationError(
      `Invalid QRIS size: ${input.sizeBytes}`,
      'Ukuran file gambar QRIS maksimal **8 MB**.',
    );
  }

  const fetchFn = input.fetchImpl ?? globalThis.fetch;
  const response = await fetchFn(input.url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    throw new ValidationError(
      `Failed to download uploaded QRIS image (${response.status})`,
      'Gagal mengunduh lampiran gambar QRIS dari Discord. Silakan coba upload ulang.',
    );
  }

  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  if (buffer.byteLength === 0 || buffer.byteLength > MAX_QRIS_BYTES) {
    throw new ValidationError(
      `Downloaded QRIS image invalid size: ${buffer.byteLength}`,
      'Ukuran file gambar QRIS tidak valid atau melebihi **8 MB**.',
    );
  }

  const storageDir = getQrisStorageDir();
  mkdirSync(storageDir, { recursive: true });
  const safeName = `qris-${Date.now()}-${randomBytes(4).toString('hex')}${extFromMime}`;
  const fullPath = resolve(storageDir, safeName);
  writeFileSync(fullPath, buffer);

  return `${LOCAL_QRIS_PREFIX}${safeName}`;
}

export function resolveQrisAsset(qrImageUrl: string | null | undefined): ResolvedBrandAsset | null {
  if (isLocalQrisRef(qrImageUrl)) {
    const safeFilename = basename(qrImageUrl.trim().slice(LOCAL_QRIS_PREFIX.length));
    const localPath = resolve(getQrisStorageDir(), safeFilename);
    if (existsSync(localPath)) {
      return {
        url: `attachment://${safeFilename}`,
        file: new AttachmentBuilder(localPath, { name: safeFilename }),
      };
    }
  }

  if (isSafeHttpsUrl(qrImageUrl)) {
    return { url: qrImageUrl.trim() };
  }

  const fallbackAssetsQris = resolveLocalAssetPath('qris.png') ?? resolveLocalAssetPath('qris.jpg');
  if (fallbackAssetsQris) {
    const name = basename(fallbackAssetsQris);
    return {
      url: `attachment://${name}`,
      file: new AttachmentBuilder(fallbackAssetsQris, { name }),
    };
  }

  return null;
}

export function resolveLogoAsset(settings?: {
  logoUrl?: string | null;
}): ResolvedBrandAsset | null {
  if (isSafeHttpsUrl(settings?.logoUrl)) {
    return { url: settings.logoUrl.trim() };
  }

  const localPath = resolveLocalAssetPath('static.png');
  if (!localPath) {
    return null;
  }

  return {
    url: 'attachment://static.png',
    file: new AttachmentBuilder(localPath, { name: 'static.png' }),
  };
}

export function resolveMainBannerAsset(settings?: {
  bannerUrl?: string | null;
}): ResolvedBrandAsset | null {
  if (isSafeHttpsUrl(settings?.bannerUrl)) {
    return { url: settings.bannerUrl.trim() };
  }

  const localPath =
    resolveLocalAssetPath('banner-toko-acil.gif') ??
    resolveLocalAssetPath('banner-main.png') ??
    resolveLocalAssetPath('standard.gif');
  if (!localPath) {
    return null;
  }

  const name = basename(localPath);
  return {
    url: `attachment://${name}`,
    file: new AttachmentBuilder(localPath, { name }),
  };
}

export function resolveThinBannerAsset(): ResolvedBrandAsset | null {
  const localPath =
    resolveLocalAssetPath('banner-toko-acil.gif') ??
    resolveLocalAssetPath('banner-thin.png') ??
    resolveLocalAssetPath('standard_2.gif');
  if (!localPath) {
    return null;
  }

  const name = basename(localPath);
  return {
    url: `attachment://${name}`,
    file: new AttachmentBuilder(localPath, { name }),
  };
}
