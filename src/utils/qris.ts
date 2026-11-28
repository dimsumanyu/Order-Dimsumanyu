import QRCode from 'qrcode';
import jsQR from 'jsqr';

interface TlvField {
  tag: string;
  value: string;
}

/**
 * Computes EMVCo CRC-16/CCITT-FALSE checksum (polynomial 0x1021, init 0xFFFF).
 */
export function computeCrc16Ccitt(input: string): string {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= input.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Parses an EMVCo QRIS string into ordered TLV fields.
 */
function parseTlv(payload: string): TlvField[] | null {
  const fields: TlvField[] = [];
  let idx = 0;

  while (idx < payload.length) {
    if (idx + 4 > payload.length) return null;
    const tag = payload.slice(idx, idx + 2);
    const lenStr = payload.slice(idx + 2, idx + 4);
    const len = parseInt(lenStr, 10);
    if (isNaN(len) || len < 0 || idx + 4 + len > payload.length) {
      return null;
    }
    const value = payload.slice(idx + 4, idx + 4 + len);
    fields.push({ tag, value });
    idx += 4 + len;
  }

  return fields;
}

function serializeTlv(fields: TlvField[]): string {
  return fields
    .map((f) => `${f.tag}${String(f.value.length).padStart(2, '0')}${f.value}`)
    .join('');
}

export interface QrisValidationResult {
  valid: boolean;
  reason?: string;
  merchantName?: string;
  merchantCity?: string;
  existingAmount?: number;
  isDynamic?: boolean;
}

/**
 * Validates a QRIS string against EMVCo TLV format and CRC-16 checksum.
 */
export function validateQrisPayload(rawPayload: string): QrisValidationResult {
  const trimmed = (rawPayload || '').trim();
  if (!trimmed) {
    return { valid: false, reason: 'Teks QRIS kosong.' };
  }
  if (!trimmed.startsWith('000201')) {
    return { valid: false, reason: 'Format bukan QRIS standar (tidak diawali 000201).' };
  }

  const fields = parseTlv(trimmed);
  if (!fields || fields.length < 4) {
    return { valid: false, reason: 'Struktur TLV QRIS tidak valid atau terpotong.' };
  }

  const crcField = fields[fields.length - 1];
  if (!crcField || crcField.tag !== '63' || crcField.value.length !== 4) {
    return { valid: false, reason: 'Checksum CRC16 (tag 63) tidak ditemukan.' };
  }

  const bodyWithCrcPrefix = trimmed.slice(0, trimmed.length - 4);
  const expectedCrc = computeCrc16Ccitt(bodyWithCrcPrefix);
  if (expectedCrc !== crcField.value.toUpperCase()) {
    return { valid: false, reason: 'Checksum CRC16 QRIS tidak cocok.' };
  }

  const merchantName = fields.find((f) => f.tag === '59')?.value?.trim();
  const merchantCity = fields.find((f) => f.tag === '60')?.value?.trim();
  const amountRaw = fields.find((f) => f.tag === '54')?.value;
  const initMethod = fields.find((f) => f.tag === '01')?.value;

  return {
    valid: true,
    merchantName,
    merchantCity,
    existingAmount: amountRaw ? parseInt(amountRaw, 10) || 0 : undefined,
    isDynamic: initMethod === '12',
  };
}

/**
 * Converts a static (or existing) EMVCo QRIS string into a dynamic-amount QRIS string
 * with Tag 01 = '12', Tag 54 = amount (integer IDR), and a freshly calculated CRC-16.
 */
export function generateDynamicQrisString(basePayload: string, amount: number): string {
  const cleanPayload = (basePayload || '').trim();
  const fields = parseTlv(cleanPayload);
  if (!fields) {
    throw new Error('String QRIS dasar tidak valid.');
  }

  const roundedAmount = Math.max(0, Math.round(amount));
  const filtered = fields.filter((f) => f.tag !== '63' && f.tag !== '54');

  // Update or insert Point of Initiation Method (Tag 01): 12 = Dynamic amount, 11 = Static
  const tag01Idx = filtered.findIndex((f) => f.tag === '01');
  const targetInitVal = roundedAmount > 0 ? '12' : '11';
  if (tag01Idx !== -1) {
    filtered[tag01Idx] = { tag: '01', value: targetInitVal };
  } else {
    const tag00Idx = filtered.findIndex((f) => f.tag === '00');
    filtered.splice(tag00Idx + 1, 0, { tag: '01', value: targetInitVal });
  }

  // Insert Transaction Amount (Tag 54) right after Transaction Currency (Tag 53) or before Country Code (Tag 58)
  if (roundedAmount > 0) {
    const amountField: TlvField = { tag: '54', value: String(roundedAmount) };
    const tag53Idx = filtered.findIndex((f) => f.tag === '53');
    if (tag53Idx !== -1) {
      filtered.splice(tag53Idx + 1, 0, amountField);
    } else {
      const tag58Idx = filtered.findIndex((f) => f.tag === '58');
      if (tag58Idx !== -1) {
        filtered.splice(tag58Idx, 0, amountField);
      } else {
        filtered.push(amountField);
      }
    }
  }

  const bodyWithCrcPrefix = `${serializeTlv(filtered)}6304`;
  const crc = computeCrc16Ccitt(bodyWithCrcPrefix);
  return `${bodyWithCrcPrefix}${crc}`;
}

/**
 * Renders a crisp high-contrast PNG data URL for a QRIS payload string.
 */
export async function generateQrDataUrl(payload: string, width: number = 360): Promise<string> {
  return QRCode.toDataURL(payload, {
    width,
    margin: 2,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#000000',
      light: '#FFFFFF',
    },
  });
}

function tryDecodeCanvas(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  targetW: number,
  targetH: number,
  img: HTMLImageElement,
  threshold?: number
): string | null {
  canvas.width = targetW;
  canvas.height = targetH;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, targetW, targetH);

  const imageData = ctx.getImageData(0, 0, targetW, targetH);

  if (typeof threshold === 'number') {
    const d = imageData.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      const val = lum > threshold ? 255 : 0;
      d[i] = val;
      d[i + 1] = val;
      d[i + 2] = val;
      d[i + 3] = 255;
    }
  }

  const decoded = jsQR(imageData.data, targetW, targetH, {
    inversionAttempts: 'attemptBoth',
  });
  return decoded?.data ? decoded.data.trim() : null;
}

/**
 * Attempts multi-scale, multi-crop QR decoding from a loaded HTMLImageElement.
 * Works reliably on both clean QR images and styled Indonesian QRIS posters.
 */
export function decodeQrFromImageElement(img: HTMLImageElement): string | null {
  const naturalW = img.naturalWidth || img.width;
  const naturalH = img.naturalHeight || img.height;
  if (!naturalW || !naturalH) return null;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  // Define crop regions: full image + center/bottom regions common on QRIS posters
  const regions = [
    { sx: 0, sy: 0, sw: naturalW, sh: naturalH },
    {
      sx: Math.floor(naturalW * 0.1),
      sy: Math.floor(naturalH * 0.15),
      sw: Math.floor(naturalW * 0.8),
      sh: Math.floor(naturalH * 0.75),
    },
    {
      sx: Math.floor(naturalW * 0.15),
      sy: Math.floor(naturalH * 0.25),
      sw: Math.floor(naturalW * 0.7),
      sh: Math.floor(naturalH * 0.65),
    },
  ];

  const maxSizes = [900, 1400, 600];

  for (const region of regions) {
    for (const maxDim of maxSizes) {
      const scale = Math.min(1, maxDim / Math.max(region.sw, region.sh));
      const tw = Math.max(120, Math.round(region.sw * scale));
      const th = Math.max(120, Math.round(region.sh * scale));

      const rawResult = tryDecodeCanvas(
        canvas,
        ctx,
        region.sx,
        region.sy,
        region.sw,
        region.sh,
        tw,
        th,
        img
      );
      if (rawResult) return rawResult;

      // Retry with binarized high-contrast threshold for low-contrast / compressed posters
      const binResult = tryDecodeCanvas(
        canvas,
        ctx,
        region.sx,
        region.sy,
        region.sw,
        region.sh,
        tw,
        th,
        img,
        135
      );
      if (binResult) return binResult;
    }
  }

  return null;
}

export function decodeQrFromImageSrc(src: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        resolve(decodeQrFromImageElement(img));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export function decodeQrFromFile(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = async (ev) => {
      const dataUrl = ev.target?.result;
      if (typeof dataUrl !== 'string') {
        resolve(null);
        return;
      }
      const decoded = await decodeQrFromImageSrc(dataUrl);
      resolve(decoded);
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}
