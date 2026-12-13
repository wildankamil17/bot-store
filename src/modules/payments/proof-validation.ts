import { ValidationError } from '../../utils/errors.js';

export const MAX_PAYMENT_PROOF_BYTES = 8 * 1024 * 1024; // 8 MB

const ALLOWED_MIME_TO_EXTENSIONS: Record<string, readonly string[]> = {
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'application/pdf': ['.pdf'],
};

export interface PaymentProofAttachmentInput {
  url: string;
  filename: string;
  contentType: string | null;
  sizeBytes: number;
}

export interface ValidatedPaymentProofAttachment {
  url: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
}

function extractLowercaseExtension(filename: string): string {
  const clean = filename.trim().split('?')[0] ?? '';
  const dotIndex = clean.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === clean.length - 1) {
    return '';
  }
  return clean.slice(dotIndex).toLowerCase();
}

export function validatePaymentProofAttachment(
  input: PaymentProofAttachmentInput,
): ValidatedPaymentProofAttachment {
  const urlStr = input.url.trim();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(urlStr);
  } catch {
    throw new ValidationError(
      'Payment proof attachment URL is invalid',
      'Lampiran bukti pembayaran tidak memiliki URL yang valid. Unggah ulang gambar bukti pembayaran langsung ke Discord.',
    );
  }

  if (parsedUrl.protocol !== 'https:') {
    throw new ValidationError(
      'Payment proof attachment URL must use HTTPS',
      'Lampiran bukti pembayaran harus berasal dari tautan HTTPS yang aman.',
    );
  }

  if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes <= 0) {
    throw new ValidationError(
      `Invalid attachment size: ${input.sizeBytes}`,
      'File bukti pembayaran kosong atau tidak valid. Unggah ulang tangkapan layar bukti transfer Anda.',
    );
  }

  if (input.sizeBytes > MAX_PAYMENT_PROOF_BYTES) {
    throw new ValidationError(
      `Attachment size ${input.sizeBytes} exceeds max ${MAX_PAYMENT_PROOF_BYTES}`,
      'Ukuran file bukti pembayaran melebihi batas maksimum **8 MB**. Kompres atau potong tangkapan layar lalu kirim ulang.',
    );
  }

  const normalizedMime = input.contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  const allowedExtensions = ALLOWED_MIME_TO_EXTENSIONS[normalizedMime];
  if (!allowedExtensions) {
    throw new ValidationError(
      `Disallowed payment proof MIME type: ${normalizedMime || 'missing'}`,
      'Format file bukti pembayaran tidak didukung. Gunakan file gambar **PNG, JPG/JPEG, WEBP**, atau **PDF** asli (jangan sekadar mengganti nama ekstensi).',
    );
  }

  const ext = extractLowercaseExtension(input.filename);
  if (!allowedExtensions.includes(ext)) {
    throw new ValidationError(
      `Filename extension "${ext}" does not match MIME type "${normalizedMime}"`,
      `Ekstensi file (\`${ext || 'tanpa ekstensi'}\`) tidak cocok dengan tipe file \`${normalizedMime}\`. Unggah file bukti pembayaran asli tanpa mengubah ekstensi.`,
    );
  }

  return {
    url: parsedUrl.toString(),
    filename: input.filename.trim(),
    contentType: normalizedMime,
    sizeBytes: input.sizeBytes,
  };
}
