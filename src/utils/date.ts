/**
 * Safe date parser supporting ISO strings, Indonesian DD/MM/YYYY formats
 * (from Google Sheets), space-separated timestamps, and DAN-/DSM- order IDs.
 */
export function parseDateSafe(val: unknown, fallbackId?: string): Date | null {
  if (!val && !fallbackId) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val;

  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed) {
      // 1. Indonesian DD/MM/YYYY or DD-MM-YYYY format (optional time)
      const dmyMatch = trimmed.match(
        /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:[,\s]+(\d{1,2})[:.](\d{1,2})(?:[:.](\d{1,2}))?)?/
      );
      if (dmyMatch) {
        const day = parseInt(dmyMatch[1], 10);
        const month = parseInt(dmyMatch[2], 10) - 1;
        const year = parseInt(dmyMatch[3], 10);
        const hours = dmyMatch[4] ? parseInt(dmyMatch[4], 10) : 0;
        const minutes = dmyMatch[5] ? parseInt(dmyMatch[5], 10) : 0;
        const seconds = dmyMatch[6] ? parseInt(dmyMatch[6], 10) : 0;
        const parsed = new Date(year, month, day, hours, minutes, seconds);
        if (!isNaN(parsed.getTime())) return parsed;
      }

      // 2. Standard ISO or space-separated YYYY-MM-DD HH:mm:ss
      const d = new Date(trimmed.replace(' ', 'T'));
      if (!isNaN(d.getTime())) return d;

      const d2 = new Date(trimmed);
      if (!isNaN(d2.getTime())) return d2;
    }
  } else if (typeof val === 'number' && isFinite(val)) {
    const d = new Date(val);
    if (!isNaN(d.getTime())) return d;
  }

  // 3. Fallback to order ID (DAN-YYYYMMDD-HHMMSS / DSM-YYYYMMDD-HHMMSS)
  if (fallbackId && typeof fallbackId === 'string') {
    const idMatch = fallbackId.match(/(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/);
    if (idMatch) {
      const parsed = new Date(
        parseInt(idMatch[1], 10),
        parseInt(idMatch[2], 10) - 1,
        parseInt(idMatch[3], 10),
        parseInt(idMatch[4], 10),
        parseInt(idMatch[5], 10),
        parseInt(idMatch[6], 10)
      );
      if (!isNaN(parsed.getTime())) return parsed;
    }
    const idDayMatch = fallbackId.match(/(\d{4})(\d{2})(\d{2})/);
    if (idDayMatch) {
      const parsed = new Date(
        parseInt(idDayMatch[1], 10),
        parseInt(idDayMatch[2], 10) - 1,
        parseInt(idDayMatch[3], 10)
      );
      if (!isNaN(parsed.getTime())) return parsed;
    }
  }

  return null;
}

export function formatDateTimeId(
  val: unknown,
  fallbackId?: string,
  options: Intl.DateTimeFormatOptions = {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }
): string {
  const dt = parseDateSafe(val, fallbackId);
  if (!dt) return typeof val === 'string' && val.trim() ? val : '-';
  return dt.toLocaleString('id-ID', options);
}
