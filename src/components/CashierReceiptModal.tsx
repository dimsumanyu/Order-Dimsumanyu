import React, { useState, useEffect, useRef } from 'react';
import {
  Printer,
  X,
  Copy,
  Check,
  CheckCircle2,
  AlertCircle,
  Smartphone,
  Settings,
  Bluetooth,
  Wifi,
  RotateCcw,
  Hash,
} from 'lucide-react';
import { OrderData, AppSettings, MenuItem } from '../types';
import { formatRupiah } from '../utils/whatsapp';
import { formatDateTimeId } from '../utils/date';
import {
  PrinterConfig,
  loadPrinterConfig,
  createEscPosBuffer,
  sendBluetoothEscPos,
  createRawBtUrl,
  isIosDevice,
  getLogoEscPosRaster,
} from '../utils/printer';
import { PrinterSetupModal } from './PrinterSetupModal';
import type { ReceiptMarkerStyle } from './ThermalReceiptModal';

const CFD_PRINT_SEQ_STORAGE_KEY = 'dimsumanyu_cfd_print_seq';
const CFD_RESET_AT_STORAGE_KEY = 'dimsumanyu_cfd_seq_reset_at';
let memoryCfdPrintSeq: number | null = null;
let memoryCfdResetAt: string | null = null;

export function getCfdResetAt(): string | null {
  try {
    const raw = localStorage.getItem(CFD_RESET_AT_STORAGE_KEY);
    if (raw) {
      memoryCfdResetAt = raw;
      return raw;
    }
  } catch {}
  return memoryCfdResetAt;
}

export function getNextCfdPrintSeq(): number {
  try {
    const raw = localStorage.getItem(CFD_PRINT_SEQ_STORAGE_KEY);
    if (raw !== null) {
      const parsed = parseInt(raw, 10);
      if (!isNaN(parsed) && parsed >= 1) {
        memoryCfdPrintSeq = parsed;
        return parsed;
      }
    }
  } catch {}
  return memoryCfdPrintSeq && memoryCfdPrintSeq >= 1 ? memoryCfdPrintSeq : 1;
}

export function setNextCfdPrintSeq(
  seq: number,
  syncServer: boolean = true,
  resetAt?: string | null
): number {
  const valid = Math.max(1, Math.floor(seq) || 1);
  memoryCfdPrintSeq = valid;
  try {
    localStorage.setItem(CFD_PRINT_SEQ_STORAGE_KEY, String(valid));
    if (resetAt !== undefined) {
      memoryCfdResetAt = resetAt;
      if (resetAt) localStorage.setItem(CFD_RESET_AT_STORAGE_KEY, resetAt);
      else localStorage.removeItem(CFD_RESET_AT_STORAGE_KEY);
    }
  } catch {}
  if (syncServer && typeof fetch === 'function') {
    fetch('/api/cfd-seq', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(
        resetAt !== undefined ? { nextSeq: valid, resetAt } : { nextSeq: valid }
      ),
    }).catch(() => {});
  }
  return valid;
}

export function resetCfdPrintSeq(): { nextSeq: number; resetAt: string } {
  const nowIso = new Date().toISOString();
  const nextSeq = setNextCfdPrintSeq(1, true, nowIso);
  return { nextSeq, resetAt: nowIso };
}

export async function syncCfdSeqFromServer(): Promise<{ nextSeq: number; resetAt: string | null }> {
  try {
    const res = await fetch('/api/cfd-seq');
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data?.success && typeof data.nextSeq === 'number' && data.nextSeq >= 1) {
        const localRaw = (() => {
          try {
            return localStorage.getItem(CFD_PRINT_SEQ_STORAGE_KEY);
          } catch {
            return null;
          }
        })();
        const serverResetAt: string | null = data.resetAt || null;
        if (serverResetAt && !getCfdResetAt()) {
          memoryCfdResetAt = serverResetAt;
          try {
            localStorage.setItem(CFD_RESET_AT_STORAGE_KEY, serverResetAt);
          } catch {}
        }
        if (localRaw === null || (parseInt(localRaw, 10) <= 1 && data.nextSeq > 1)) {
          setNextCfdPrintSeq(data.nextSeq, false, serverResetAt);
          return { nextSeq: data.nextSeq, resetAt: getCfdResetAt() };
        }
      }
    }
  } catch {}
  return { nextSeq: getNextCfdPrintSeq(), resetAt: getCfdResetAt() };
}

export function formatCfdSeq(seq: number): string {
  const valid = Math.max(1, Math.floor(seq) || 1);
  return String(valid).padStart(2, '0');
}

function getCleanCustomerNote(catatan?: string): string {
  if (!catatan) return '';
  const cleaned = catatan
    .replace(/\s*\[(QRIS|TUNAI)\]/gi, '')
    .trim();
  if (
    !cleaned ||
    cleaned === '-' ||
    cleaned.toLowerCase().startsWith('transaksi kasir cfd') ||
    cleaned.toLowerCase().startsWith('transaksi cepat kasir cfd')
  ) {
    return '';
  }
  return cleaned;
}

interface CashierReceiptModalProps {
  order: OrderData | null;
  isOpen: boolean;
  onClose: () => void;
  onMarkAsPrinted: (orderId: string, cfdQueueNumber?: number) => Promise<void>;
  onSequencePrinted?: (orderId: string, printedSeq: number, nextSeq: number) => void;
  settings?: AppSettings;
  menuItems?: MenuItem[];
}

export const CashierReceiptModal: React.FC<CashierReceiptModalProps> = ({
  order,
  isOpen,
  onClose,
  onMarkAsPrinted,
  onSequencePrinted,
  settings,
  menuItems,
}) => {
  const [copied, setCopied] = useState(false);
  const [isPrinting, setIsPrinting] = useState(false);
  const [showPrinterSetup, setShowPrinterSetup] = useState(false);
  const [printerConfig, setPrinterConfig] = useState<PrinterConfig>(() => loadPrinterConfig());
  const [printFeedback, setPrintFeedback] = useState<{
    text: string;
    type: 'success' | 'error' | 'info';
  } | null>(null);

  // Active queue number displayed on the receipt preview (01, 02, 03...)
  const [activeSeq, setActiveSeq] = useState<number>(() => getNextCfdPrintSeq());
  const [hasPrintedCurrentSeq, setHasPrintedCurrentSeq] = useState<boolean>(false);
  const [nextSeqPreview, setNextSeqPreview] = useState<number>(() => getNextCfdPrintSeq());
  const activeSeqRef = useRef<number>(activeSeq);

  const [includeLogo, setIncludeLogo] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('dimsumanyu_print_logo');
      return saved !== null ? saved === 'true' : true;
    } catch {
      return true;
    }
  });

  const [markerStyle, setMarkerStyle] = useState<ReceiptMarkerStyle>(() => {
    try {
      return (localStorage.getItem('dimsumanyu_receipt_marker') as ReceiptMarkerStyle) || 'bullet';
    } catch {
      return 'bullet';
    }
  });

  // Reset modal print state whenever opened for a transaction
  useEffect(() => {
    if (isOpen && order) {
      let cancelled = false;
      const initSeq = async () => {
        const storedNext = getNextCfdPrintSeq();
        const assigned =
          typeof order.cfdQueueNumber === 'number' && order.cfdQueueNumber >= 1
            ? Math.floor(order.cfdQueueNumber)
            : null;
        const initialSeq = assigned ?? storedNext;

        setActiveSeq(initialSeq);
        activeSeqRef.current = initialSeq;
        setNextSeqPreview(Math.max(storedNext, initialSeq + (assigned ? 1 : 0)));
        setHasPrintedCurrentSeq(false);
        setPrinterConfig(loadPrinterConfig());
        setPrintFeedback(null);

        if (!assigned) {
          const synced = await syncCfdSeqFromServer();
          if (!cancelled && synced.nextSeq !== storedNext) {
            setActiveSeq(synced.nextSeq);
            activeSeqRef.current = synced.nextSeq;
            setNextSeqPreview(synced.nextSeq);
          }
        }
      };
      initSeq();
      return () => {
        cancelled = true;
      };
    }
  }, [isOpen, order?.id, order?.cfdQueueNumber]);

  const handleToggleLogo = (val: boolean) => {
    setIncludeLogo(val);
    try {
      localStorage.setItem('dimsumanyu_print_logo', String(val));
    } catch {}
  };

  const handleMarkerChange = (style: ReceiptMarkerStyle) => {
    setMarkerStyle(style);
    try {
      localStorage.setItem('dimsumanyu_receipt_marker', style);
    } catch {}
  };

  const handleResetSeqToOne = () => {
    const { nextSeq } = resetCfdPrintSeq();
    setActiveSeq(nextSeq);
    activeSeqRef.current = nextSeq;
    setNextSeqPreview(nextSeq);
    setHasPrintedCurrentSeq(false);
    setPrintFeedback({
      type: 'info',
      text: 'Nomor urut resi khusus direset kembali ke 01.',
    });
  };

  if (!isOpen || !order) return null;

  const orderDate = formatDateTimeId(order.createdAt, order.id, {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const formattedSeq = formatCfdSeq(activeSeq);
  const paymentShort =
    (order.metodeBayar || '').toUpperCase().includes('QRIS') ||
    (order.catatan || '').toUpperCase().includes('[QRIS]')
      ? 'QRIS'
      : 'TUNAI';
  const cleanCustomerNote = getCleanCustomerNote(order.catatan);

  const getItemPricing = (it: {
    id?: string;
    nama: string;
    qty: number;
    harga?: number;
    subtotal?: number;
  }) => {
    let harga = it.harga || 0;
    let subtotal = it.subtotal || 0;
    if (harga === 0 || subtotal === 0) {
      if (menuItems && menuItems.length > 0) {
        const match = menuItems.find(
          (m) =>
            m.nama.toLowerCase().trim() === it.nama.toLowerCase().trim() ||
            it.nama.toLowerCase().includes(m.nama.toLowerCase()) ||
            m.nama.toLowerCase().includes(it.nama.toLowerCase())
        );
        if (match) {
          harga = match.harga;
          subtotal = match.harga * (it.qty || 1);
        }
      }
      if ((subtotal === 0 || harga === 0) && order.items?.length === 1 && order.totalHarga > 0) {
        subtotal = order.totalHarga;
        harga = Math.round(order.totalHarga / (it.qty || 1));
      }
    }
    return { harga, subtotal: subtotal || harga * (it.qty || 1) };
  };

  const generateCfdRawText = (seqNum: number): string => {
    const seqStr = formatCfdSeq(seqNum);
    const divider = '--------------------------------\n';
    const doubleDivider = '================================\n';
    let text = '';
    text += '      DIMSUMANYU - CFD/OTR      \n';
    text += '       #SensasiNgedaging        \n';
    text += doubleDivider;
    text += `       NO. URUT :  ${seqStr}          \n`;
    text += doubleDivider;
    text += `Waktu  : ${orderDate}\n`;
    text += `Order  : #${order.id}\n`;
    text += `Bayar  : ${paymentShort} (LUNAS)\n`;
    text += divider;
    text += 'PESANAN:\n';

    const marker =
      markerStyle === 'bullet'
        ? '* '
        : markerStyle === 'dash'
        ? '- '
        : markerStyle === 'box'
        ? '[ ] '
        : '';

    if (order.items && order.items.length > 0) {
      order.items.forEach((it) => {
        const { harga, subtotal } = getItemPricing(it);
        const title = `${marker}${it.qty}x ${it.nama.toUpperCase()}`;
        const subtotalStr = formatRupiah(subtotal);

        if (it.qty > 1) {
          text += `${title}\n`;
          const unit = `   @ ${formatRupiah(harga)}`;
          const spaces = Math.max(1, 32 - unit.length - subtotalStr.length);
          text += `${unit}${' '.repeat(spaces)}${subtotalStr}\n`;
        } else if (title.length + 1 + subtotalStr.length <= 32) {
          const spaces = 32 - title.length - subtotalStr.length;
          text += `${title}${' '.repeat(spaces)}${subtotalStr}\n`;
        } else {
          text += `${title}\n`;
          const spaces = Math.max(1, 32 - subtotalStr.length);
          text += `${' '.repeat(spaces)}${subtotalStr}\n`;
        }
      });
    } else {
      order.rincianMenu
        .split('\n')
        .filter(Boolean)
        .forEach((line) => {
          text += `${marker}${line.trim()}\n`;
        });
    }

    text += divider;
    const totalLabel = 'TOTAL BAYAR:';
    const totalVal = formatRupiah(order.totalHarga);
    const totalSpaces = Math.max(1, 32 - totalLabel.length - totalVal.length);
    text += `${totalLabel}${' '.repeat(totalSpaces)}${totalVal}\n`;

    if (cleanCustomerNote) {
      text += divider;
      text += `Catatan: ${cleanCustomerNote}\n`;
    }

    text += doubleDivider;
    text += '     Simpan Struk Ini Sesuai    \n';
    text += `       No. Urut Antrian #${seqStr}     \n`;
    text += '         IG: @dimsumanyu        \n';
    text += '\n';
    return text;
  };

  const generateCfdEscPosLines = (seqNum: number): string[] => {
    const seqStr = formatCfdSeq(seqNum);
    const lines: string[] = [];
    lines.push('CMD_CENTER');
    lines.push('CMD_BOLD_ON');
    lines.push('DIMSUMANYU • CFD / OTR');
    lines.push('CMD_BOLD_OFF');
    lines.push('#SensasiNgedaging');
    lines.push('================================');
    lines.push('CMD_BOLD_ON');
    lines.push(`NO. URUT ANTRIAN : ${seqStr}`);
    lines.push('CMD_BOLD_OFF');
    lines.push('================================');
    lines.push('CMD_LEFT');
    lines.push(`Waktu  : ${orderDate}`);
    lines.push(`Order  : #${order.id}`);
    lines.push(`Bayar  : ${paymentShort} (LUNAS)`);
    lines.push('--------------------------------');
    lines.push('PESANAN:');

    const marker =
      markerStyle === 'bullet'
        ? '* '
        : markerStyle === 'dash'
        ? '- '
        : markerStyle === 'box'
        ? '[ ] '
        : '';

    if (order.items && order.items.length > 0) {
      order.items.forEach((it) => {
        const { harga, subtotal } = getItemPricing(it);
        lines.push(`${marker}${it.qty}x ${it.nama.toUpperCase()}`);
        if (it.qty > 1) {
          lines.push(`   @ ${formatRupiah(harga)} = ${formatRupiah(subtotal)}`);
        } else {
          lines.push(`   ${formatRupiah(subtotal)}`);
        }
      });
    } else {
      order.rincianMenu
        .split('\n')
        .filter(Boolean)
        .forEach((line) => {
          lines.push(`${marker}${line.trim()}`);
        });
    }

    lines.push('--------------------------------');
    lines.push('CMD_BOLD_ON');
    lines.push(`TOTAL BAYAR: ${formatRupiah(order.totalHarga)}`);
    lines.push('CMD_BOLD_OFF');

    if (cleanCustomerNote) {
      lines.push('--------------------------------');
      lines.push(`Catatan: ${cleanCustomerNote}`);
    }

    lines.push('================================');
    lines.push('CMD_CENTER');
    lines.push(`Simpan Struk No. Urut #${seqStr}`);
    lines.push('Terima Kasih • IG: @dimsumanyu');
    lines.push('================================');
    return lines;
  };

  /**
   * Resolves which sequence number belongs to THIS print click,
   * updates activeSeq DOM if printing repeatedly in the same modal,
   * and advances the stored counter to seq + 1.
   */
  const reserveSeqForPrint = async (): Promise<number> => {
    let seqToPrint = activeSeqRef.current;
    if (hasPrintedCurrentSeq) {
      // Subsequent print in the same open modal: pull latest counter & re-render DOM before print
      seqToPrint = getNextCfdPrintSeq();
      setActiveSeq(seqToPrint);
      activeSeqRef.current = seqToPrint;
      await new Promise((r) => setTimeout(r, 120));
    }

    const nextSeq = setNextCfdPrintSeq(Math.max(getNextCfdPrintSeq(), seqToPrint + 1));
    setHasPrintedCurrentSeq(true);
    setNextSeqPreview(nextSeq);
    onSequencePrinted?.(order.id, seqToPrint, nextSeq);
    return seqToPrint;
  };

  const handleCopyText = async () => {
    try {
      const raw = generateCfdRawText(activeSeqRef.current);
      await navigator.clipboard.writeText(raw);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setPrintFeedback({
        type: 'error',
        text: 'Gagal menyalin teks resi. Browser membatasi akses clipboard.',
      });
    }
  };

  const handleTriggerPrint = async () => {
    setIsPrinting(true);
    setPrintFeedback(null);

    try {
      const seqPrinted = await reserveSeqForPrint();
      await onMarkAsPrinted(order.id, seqPrinted);

      if (printerConfig.type === 'bluetooth') {
        const lines = generateCfdEscPosLines(seqPrinted);
        let logoRaster: Uint8Array | null = null;
        if (includeLogo) {
          try {
            logoRaster = await getLogoEscPosRaster();
          } catch {}
        }
        const buffer = createEscPosBuffer(lines, logoRaster, 1);
        const sent = await sendBluetoothEscPos(buffer);
        if (sent) {
          setPrintFeedback({
            type: 'success',
            text: `Resi No. Urut #${formatCfdSeq(seqPrinted)} berhasil dicetak ke "${printerConfig.name}"! (Berikutnya: #${formatCfdSeq(seqPrinted + 1)})`,
          });
        } else {
          setPrintFeedback({
            type: 'error',
            text: `Bluetooth terputus. Membuka dialog cetak browser untuk No. Urut #${formatCfdSeq(seqPrinted)}...`,
          });
          setTimeout(() => window.print(), 200);
        }
      } else if (printerConfig.type === 'rawbt') {
        const raw = generateCfdRawText(seqPrinted);
        window.location.href = createRawBtUrl(raw);
        setPrintFeedback({
          type: 'success',
          text: `Resi No. Urut #${formatCfdSeq(seqPrinted)} dikirim ke RawBT! (Berikutnya: #${formatCfdSeq(seqPrinted + 1)})`,
        });
      } else {
        setTimeout(() => {
          window.print();
        }, 120);
        setPrintFeedback({
          type: 'success',
          text: `Mencetak Resi No. Urut #${formatCfdSeq(seqPrinted)} (Urutan berikutnya: #${formatCfdSeq(seqPrinted + 1)}).`,
        });
      }
    } catch {
      window.print();
    } finally {
      setIsPrinting(false);
    }
  };

  const handlePrintViaRawBt = async () => {
    try {
      const seqPrinted = await reserveSeqForPrint();
      await onMarkAsPrinted(order.id, seqPrinted);
      const raw = generateCfdRawText(seqPrinted);
      window.location.href = createRawBtUrl(raw);
      setPrintFeedback({
        type: 'success',
        text: `Resi No. Urut #${formatCfdSeq(seqPrinted)} dikirim ke RawBT! (Berikutnya: #${formatCfdSeq(seqPrinted + 1)})`,
      });
    } catch (e) {
      console.error('RawBT CFD trigger error:', e);
    }
  };

  return (
    <>
      <div
        id="thermal-receipt-modal"
        className="fixed inset-0 z-50 bg-stone-900/75 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto"
      >
        <div className="bg-white rounded-3xl max-w-lg w-full p-4 sm:p-6 shadow-2xl border border-stone-200 space-y-4 my-auto animate-in zoom-in-95 duration-150">
          {/* Modal Header */}
          <div className="flex items-center justify-between pb-3 border-b border-stone-100 no-print">
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-2xl bg-red-50 border border-red-200 text-red-700 flex items-center justify-center font-bold shrink-0 shadow-xs">
                <Hash className="w-5 h-5 text-red-600" />
              </div>
              <div>
                <h3 className="text-sm sm:text-base font-black text-stone-900 leading-tight">
                  Resi Khusus Kasir CFD / OTR
                </h3>
                <p className="text-[11px] text-stone-500">
                  Dilengkapi Nomor Urut Antrian otomatis (01, 02, 03, dst.)
                </p>
              </div>
            </div>

            <button
              onClick={onClose}
              className="p-1.5 rounded-full text-stone-400 hover:text-stone-700 hover:bg-stone-100 transition cursor-pointer"
              title="Tutup dialog"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Queue Number Banner & Reset Control */}
          <div className="bg-red-50 border border-red-200 rounded-2xl p-3 flex items-center justify-between gap-2 no-print">
            <div className="flex items-center gap-2.5">
              <div className="px-2.5 py-1 rounded-xl bg-red-600 text-white font-black text-sm font-mono shadow-xs">
                #{formattedSeq}
              </div>
              <div className="text-xs">
                <p className="font-black text-red-950">
                  {hasPrintedCurrentSeq
                    ? `Sudah Dicetak Urut #${formattedSeq}`
                    : `No. Urut Print Ini: #${formattedSeq}`}
                </p>
                <p className="text-[11px] text-red-700">
                  {hasPrintedCurrentSeq
                    ? `Print berikutnya otomatis memakai #${formatCfdSeq(nextSeqPreview)}`
                    : 'Setiap kali cetak, nomor otomatis bertambah (+1)'}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={handleResetSeqToOne}
              className="px-2.5 py-1.5 rounded-xl bg-white hover:bg-red-100 text-red-700 border border-red-200 text-[11px] font-extrabold flex items-center gap-1 cursor-pointer transition shrink-0"
              title="Reset nomor urut kembali ke 01 (misal untuk hari CFD baru)"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset 01</span>
            </button>
          </div>

          {/* Printer Bar */}
          <div className="bg-stone-900 text-white rounded-2xl p-3 flex items-center justify-between gap-2 no-print shadow-sm">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-stone-800 text-amber-400 flex items-center justify-center shrink-0">
                {printerConfig.type === 'bluetooth' ? (
                  <Bluetooth className="w-4 h-4 text-blue-400" />
                ) : printerConfig.type === 'wifi' ? (
                  <Wifi className="w-4 h-4 text-emerald-400" />
                ) : printerConfig.type === 'rawbt' ? (
                  <Smartphone className="w-4 h-4 text-purple-400" />
                ) : (
                  <Printer className="w-4 h-4 text-amber-400" />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      printerConfig.type !== 'system'
                        ? 'bg-emerald-400 animate-pulse'
                        : 'bg-stone-400'
                    }`}
                  />
                  <span className="text-[10px] uppercase font-bold text-stone-400 tracking-wider">
                    Printer Kasir:
                  </span>
                </div>
                <p className="text-xs font-black text-white truncate">{printerConfig.name}</p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowPrinterSetup(true)}
              className="shrink-0 bg-amber-500 hover:bg-amber-400 active:scale-95 text-stone-950 font-black text-[11px] px-3 py-1.5 rounded-xl flex items-center gap-1.5 transition cursor-pointer shadow-xs"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Hubungkan Printer</span>
            </button>
          </div>

          {isIosDevice() && printerConfig.type !== 'bluetooth' && (
            <div className="bg-blue-50 border border-blue-200 rounded-2xl p-2.5 text-xs text-blue-950 flex items-center justify-between gap-2 no-print">
              <span className="text-[11px] leading-snug">
                📱 <b>Pengguna iPhone:</b> Buka di browser <b>Bluefy</b> agar printer Bluetooth langsung terdeteksi.
              </span>
              <button
                type="button"
                onClick={() => setShowPrinterSetup(true)}
                className="shrink-0 bg-blue-600 hover:bg-blue-700 text-white font-bold text-[10px] px-2.5 py-1 rounded-lg"
              >
                Panduan
              </button>
            </div>
          )}

          {printFeedback && (
            <div
              className={`p-3 rounded-2xl text-xs flex items-start gap-2 border no-print ${
                printFeedback.type === 'success'
                  ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
                  : printFeedback.type === 'info'
                  ? 'bg-blue-50 text-blue-900 border-blue-200'
                  : 'bg-red-50 text-red-900 border-red-200'
              }`}
            >
              {printFeedback.type === 'error' ? (
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              )}
              <p className="font-medium">{printFeedback.text}</p>
            </div>
          )}

          {/* Marker & Logo Options */}
          <div className="bg-stone-50 border border-stone-200 rounded-2xl p-2.5 space-y-2 no-print">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-stone-700">Penanda Menu:</span>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => handleMarkerChange('bullet')}
                  className={`px-2.5 py-1 rounded-xl text-[11px] font-bold cursor-pointer ${
                    markerStyle === 'bullet'
                      ? 'bg-stone-900 text-white'
                      : 'bg-white text-stone-700 border border-stone-200'
                  }`}
                >
                  • Titik
                </button>
                <button
                  type="button"
                  onClick={() => handleMarkerChange('dash')}
                  className={`px-2.5 py-1 rounded-xl text-[11px] font-bold cursor-pointer ${
                    markerStyle === 'dash'
                      ? 'bg-stone-900 text-white'
                      : 'bg-white text-stone-700 border border-stone-200'
                  }`}
                >
                  - Garis
                </button>
                <button
                  type="button"
                  onClick={() => handleMarkerChange('box')}
                  className={`px-2.5 py-1 rounded-xl text-[11px] font-bold cursor-pointer ${
                    markerStyle === 'box'
                      ? 'bg-stone-900 text-white'
                      : 'bg-white text-stone-700 border border-stone-200'
                  }`}
                >
                  [ ] Ceklis
                </button>
              </div>
            </div>

            <div className="pt-2 border-t border-stone-200 flex items-center justify-between">
              <span className="text-[11px] font-bold text-stone-600">Logo di Resi:</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => handleToggleLogo(true)}
                  className={`px-2.5 py-1 rounded-xl text-[10.5px] font-bold cursor-pointer ${
                    includeLogo
                      ? 'bg-emerald-600 text-white'
                      : 'bg-white text-stone-600 border border-stone-200'
                  }`}
                >
                  ✓ Logo
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleLogo(false)}
                  className={`px-2.5 py-1 rounded-xl text-[10.5px] font-bold cursor-pointer ${
                    !includeLogo
                      ? 'bg-stone-800 text-white'
                      : 'bg-white text-stone-600 border border-stone-200'
                  }`}
                >
                  Teks Saja
                </button>
              </div>
            </div>
          </div>

          {/* 58mm SPECIAL CFD/OTR RECEIPT PREVIEW & PRINTABLE TARGET */}
          <div className="bg-stone-100 rounded-2xl p-3 sm:p-4 flex flex-col items-center justify-center border border-stone-200">
            <p className="text-[10px] font-bold text-stone-400 uppercase tracking-wider mb-2 no-print">
              ● Preview Resi Khusus CFD / OTR (58mm)
            </p>

            <div
              id="thermal-receipt-print-wrapper"
              className="thermal-receipt-printable bg-white text-black p-3 rounded-md shadow-sm border border-stone-200 text-[11px] font-mono leading-tight"
              style={{ width: '228px', maxWidth: '228px' }}
            >
              {/* Header */}
              <div className="text-center pb-1.5">
                {includeLogo && (
                  <img
                    src="/assets/aistudio/WhatsApp_Image_2026-10-09_at_14.12.38_aa6284a2.jpeg"
                    alt="Logo DIMSUMANYU"
                    className="w-14 h-14 mx-auto object-contain object-top mb-1 thermal-receipt-logo"
                  />
                )}
                <h1 className="text-sm font-black tracking-wider text-black uppercase whitespace-nowrap">
                  DIMSUMANYU
                </h1>
                <p className="text-[9.5px] font-black uppercase tracking-widest text-black">
                  ★ KASIR CFD / OTR ★
                </p>
                <p className="text-[9px] text-black">#SensasiNgedaging</p>
              </div>

              {/* BIG SEQUENTIAL QUEUE NUMBER BOX */}
              <div className="border-2 border-black rounded-sm py-1.5 px-2 my-1.5 text-center bg-white">
                <p className="text-[9px] font-extrabold tracking-widest uppercase text-black">
                  NO. URUT ANTRIAN
                </p>
                <p className="text-3xl font-black tracking-widest text-black leading-none mt-0.5">
                  {formattedSeq}
                </p>
              </div>

              {/* Compact CFD Meta (Distinct from online store receipt) */}
              <div className="text-[10px] space-y-0.5 pt-0.5">
                <div className="flex justify-between">
                  <span>WAKTU :</span>
                  <span>{orderDate}</span>
                </div>
                <div className="flex justify-between">
                  <span>ORDER :</span>
                  <span className="font-bold text-[9.5px]">#{order.id}</span>
                </div>
                <div className="flex justify-between">
                  <span>BAYAR :</span>
                  <span className="font-black uppercase">{paymentShort} • LUNAS</span>
                </div>
              </div>

              <div className="border-b border-dashed border-black my-1.5" />

              {/* Item List */}
              <div className="space-y-1.5 py-0.5">
                <p className="text-[9px] font-bold uppercase tracking-wider text-black">
                  PESANAN:
                </p>
                {order.items && order.items.length > 0 ? (
                  order.items.map((it, idx) => {
                    const { harga, subtotal } = getItemPricing(it);
                    return (
                      <div key={idx} className="space-y-0.5">
                        <div className="flex items-start justify-between gap-1">
                          <div className="flex items-start gap-1 flex-1 min-w-0">
                            {markerStyle === 'bullet' && (
                              <span className="font-black text-black select-none text-[11px] leading-tight shrink-0">
                                •
                              </span>
                            )}
                            {markerStyle === 'dash' && (
                              <span className="font-black text-black select-none text-[11px] leading-tight shrink-0">
                                -
                              </span>
                            )}
                            {markerStyle === 'box' && (
                              <span className="inline-block w-2.5 h-2.5 border border-black rounded-[1px] shrink-0 mt-0.5" />
                            )}
                            <span className="font-bold text-[10.5px] uppercase leading-tight">
                              {it.qty}x {it.nama}
                            </span>
                          </div>
                          <span className="font-bold text-[10.5px] shrink-0 text-right">
                            {formatRupiah(subtotal)}
                          </span>
                        </div>
                        {it.qty > 1 && (
                          <div
                            className={`text-[9px] text-stone-600 ${
                              markerStyle === 'none' ? 'pl-2' : 'pl-3.5'
                            }`}
                          >
                            @ {formatRupiah(harga)}
                          </div>
                        )}
                      </div>
                    );
                  })
                ) : (
                  <div className="text-[10px] space-y-1">
                    {order.rincianMenu
                      .split('\n')
                      .filter(Boolean)
                      .map((line, lIdx) => (
                        <div key={lIdx} className="flex items-start gap-1.5">
                          <span>• {line}</span>
                        </div>
                      ))}
                  </div>
                )}
              </div>

              <div className="border-b border-dashed border-black my-1.5" />

              {/* Total */}
              <div className="flex justify-between font-black text-[12px] pt-0.5">
                <span>TOTAL BAYAR:</span>
                <span>{formatRupiah(order.totalHarga)}</span>
              </div>

              {cleanCustomerNote && (
                  <>
                    <div className="border-b border-dashed border-black my-1.5" />
                    <div className="text-[10px]">
                      <span className="font-bold">CATATAN:</span>
                      <p className="italic text-[9px] break-words mt-0.5">{cleanCustomerNote}</p>
                    </div>
                  </>
                )}

              <div className="border-b-2 border-dashed border-black my-1.5" />

              {/* CFD Footer */}
              <div className="text-center text-[9.5px] space-y-0.5 pt-0.5 pb-0">
                <p className="font-bold">Simpan Struk Sesuai</p>
                <p className="font-black text-[10px]">No. Urut Antrian #{formattedSeq}</p>
                <p className="font-semibold">IG: @dimsumanyu</p>
              </div>
            </div>
          </div>

          {/* Print Actions */}
          <div className="space-y-2 pt-1 no-print">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleTriggerPrint}
                disabled={isPrinting}
                className="w-full bg-red-600 hover:bg-red-700 text-white font-black py-2.5 px-4 rounded-xl text-xs flex items-center justify-center gap-2 transition cursor-pointer shadow-md active:scale-95 disabled:opacity-50"
              >
                <Printer className="w-4 h-4 text-white" />
                <span>
                  {isPrinting
                    ? 'Mencetak...'
                    : hasPrintedCurrentSeq
                    ? `Cetak Lagi (Urut #${formatCfdSeq(nextSeqPreview)})`
                    : `Cetak Resi #${formattedSeq}`}
                </span>
              </button>

              <button
                type="button"
                onClick={handlePrintViaRawBt}
                className="w-full bg-purple-50 hover:bg-purple-100 text-purple-900 font-bold py-2.5 px-4 rounded-xl text-xs flex items-center justify-center gap-2 transition cursor-pointer border border-purple-200 active:scale-95"
              >
                <Smartphone className="w-4 h-4 text-purple-600" />
                <span>
                  Cetak RawBT (#
                  {hasPrintedCurrentSeq ? formatCfdSeq(nextSeqPreview) : formattedSeq})
                </span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleCopyText}
                className="w-full bg-stone-100 hover:bg-stone-200 text-stone-800 font-bold py-2 px-3 rounded-xl text-xs flex items-center justify-center gap-1.5 transition cursor-pointer border border-stone-200"
              >
                {copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-emerald-700">Tersalin!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-stone-500" />
                    <span>Salin Teks Resi</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setShowPrinterSetup(true)}
                className="w-full bg-amber-50 hover:bg-amber-100 text-stone-900 font-bold py-2 px-3 rounded-xl text-xs flex items-center justify-center gap-1.5 transition cursor-pointer border border-amber-300"
              >
                <Settings className="w-3.5 h-3.5 text-amber-600" />
                <span>Kelola Printer</span>
              </button>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-[11px] text-stone-400 flex items-center gap-1">
                <Smartphone className="w-3.5 h-3.5 text-stone-400" />
                <span>
                  Mode: {printerConfig.type.toUpperCase()} ({printerConfig.name})
                </span>
              </span>
              <button
                type="button"
                onClick={onClose}
                className="text-stone-500 hover:text-stone-800 font-bold text-xs px-3 py-1.5 rounded-lg cursor-pointer"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      </div>

      <PrinterSetupModal
        isOpen={showPrinterSetup}
        onClose={() => {
          setShowPrinterSetup(false);
          setPrinterConfig(loadPrinterConfig());
        }}
        onPrinterUpdated={(newCfg) => {
          setPrinterConfig(newCfg);
        }}
      />
    </>
  );
};
