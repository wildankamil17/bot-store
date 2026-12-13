import { ValidationError } from '../../utils/errors.js';

export const MAX_STOCK_TXT_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_STOCK_UNITS_PER_IMPORT = 500;
export const MAX_STOCK_PAYLOAD_CHARS = 1500;

export function parseStockPayloadsText(
  rawText: string,
  maxUnits = MAX_STOCK_UNITS_PER_IMPORT,
): string[] {
  // Strip optional UTF-8 BOM from Windows Notepad .txt files.
  const withoutBom = rawText.replace(/^\uFEFF/, '');
  const lines = withoutBom
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    throw new ValidationError(
      'Empty stock import text',
      'Tidak ada kode/item yang ditemukan. Pastikan setiap baris berisi 1 kode stok.',
    );
  }

  if (lines.length > maxUnits) {
    throw new ValidationError(
      `Stock import exceeds ${maxUnits} units (${lines.length})`,
      `Maksimal **${maxUnits} baris kode** per sekali upload (file Anda berisi **${lines.length} baris**). Pecah menjadi beberapa file .txt.`,
    );
  }

  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i]!.length > MAX_STOCK_PAYLOAD_CHARS) {
      throw new ValidationError(
        `Stock payload line ${i + 1} exceeds ${MAX_STOCK_PAYLOAD_CHARS} chars`,
        `Baris **#${i + 1}** terlalu panjang (maksimal ${MAX_STOCK_PAYLOAD_CHARS} karakter per item).`,
      );
    }
  }

  return lines;
}

export async function loadStockPayloadsFromTxtAttachment(input: {
  url: string;
  filename: string;
  contentType: string | null;
  sizeBytes: number;
  fetchImpl?: typeof fetch;
}): Promise<string[]> {
  const filenameLower = input.filename.trim().toLowerCase();
  const mime = input.contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  const isTxt = filenameLower.endsWith('.txt') || mime === 'text/plain';

  if (!isTxt) {
    throw new ValidationError(
      `Unsupported stock file type: ${input.filename} (${mime || 'unknown'})`,
      'File stok harus berupa file teks **`.txt`** (1 baris = 1 kode).',
    );
  }

  if (
    !Number.isFinite(input.sizeBytes) ||
    input.sizeBytes <= 0 ||
    input.sizeBytes > MAX_STOCK_TXT_BYTES
  ) {
    throw new ValidationError(
      `Invalid .txt file size: ${input.sizeBytes}`,
      'Ukuran file `.txt` tidak valid atau melebihi batas **2 MB**.',
    );
  }

  const fetchFn = input.fetchImpl ?? globalThis.fetch;
  const response = await fetchFn(input.url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) {
    throw new ValidationError(
      `Failed to download .txt stock attachment (${response.status})`,
      'Gagal mengunduh file `.txt` dari Discord. Silakan coba upload ulang.',
    );
  }

  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_STOCK_TXT_BYTES) {
    throw new ValidationError(
      'Downloaded .txt file exceeds 2 MB',
      'Ukuran file `.txt` melebihi batas **2 MB**.',
    );
  }

  return parseStockPayloadsText(text);
}
