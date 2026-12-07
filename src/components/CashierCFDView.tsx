import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  QrCode,
  Banknote,
  Calculator,
  ShoppingBag,
  CheckCircle2,
  Maximize2,
  X,
  Upload,
  Settings,
  Delete,
  RotateCcw,
  Plus,
  Minus,
  Printer,
  Trash2,
  AlertTriangle,
  RefreshCw,
  Flame,
  Hash,
  ArrowRight,
  BellRing,
  Check,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { MenuItem, OrderData, AppSettings, PaymentMethod } from '../types';
import { formatRupiah } from '../utils/whatsapp';
import {
  validateQrisPayload,
  generateDynamicQrisString,
  generateQrDataUrl,
  decodeQrFromImageSrc,
  decodeQrFromFile,
} from '../utils/qris';
import { CategoryFilter } from './CategoryFilter';
import {
  CashierReceiptModal,
  getCfdResetAt,
  getNextCfdPrintSeq,
  setNextCfdPrintSeq,
  resetCfdPrintSeq,
  syncCfdSeqFromServer,
  formatCfdSeq,
} from './CashierReceiptModal';

interface CashierCFDViewProps {
  menuItems: MenuItem[];
  cart: Record<string, number>;
  onUpdateQty: (itemId: string, delta: number) => void;
  onClearCart: () => void;
  orders: OrderData[];
  settings: AppSettings;
  onUpdateSettings: (newSettings: Partial<AppSettings>) => Promise<void>;
  onRecordOrder: (order: OrderData) => Promise<void>;
  onDeleteOrder: (id: string) => Promise<void>;
  onMarkAsPrinted: (id: string, cfdQueueNumber?: number) => Promise<void>;
  onToggleQueueCalled?: (id: string, called: boolean) => Promise<void>;
  onViewStore: () => void;
  onViewAdmin: () => void;
}

function isOrderQrisPayment(ord?: Partial<OrderData> | null): boolean {
  if (!ord) return false;
  const metode = String(ord.metodeBayar || '').toUpperCase();
  const catatan = String(ord.catatan || '').toUpperCase();
  return (
    metode.includes('QRIS') ||
    catatan.includes('[QRIS]') ||
    catatan.includes('(QRIS)')
  );
}

function parseCfdDateSafe(val: any, fallbackId?: string): Date | null {
  if (!val && !fallbackId) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    const dmyMatch = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:[,\s]+(\d{1,2})[:.](\d{1,2})(?:[:.](\d{1,2}))?)?/);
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
    const d = new Date(trimmed.replace(' ', 'T'));
    if (!isNaN(d.getTime())) return d;
    const d2 = new Date(val);
    if (!isNaN(d2.getTime())) return d2;
  }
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
  }
  return null;
}

const PRESET_AMOUNTS = [15000, 25000, 28000, 32000, 33000, 35000, 43000, 47000, 50000];
const ADD_AMOUNTS = [3000, 5000, 10000, 25000];
const CASH_QUICK_AMOUNTS = [20000, 50000, 100000];

function playQueueCallChime() {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const playTone = (freq: number, start: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.16, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + duration);
    };

    playTone(783.99, now, 0.16); // G5
    playTone(1046.5, now + 0.14, 0.24); // C6
    setTimeout(() => {
      try {
        ctx.close();
      } catch {}
    }, 600);
  } catch {}
}

function speakQueueAnnouncement(seqLabel: string) {
  playQueueCallChime();
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const synth = window.speechSynthesis;
    synth.cancel();

    const utterance = new SpeechSynthesisUtterance(
      `Nomor antrian ${seqLabel}, pesanan sudah siap. Silakan diambil.`
    );
    utterance.lang = 'id-ID';
    utterance.rate = 0.94;
    utterance.pitch = 1.02;
    utterance.volume = 1;

    const voices = synth.getVoices();
    const indoVoice =
      voices.find((v) => v.lang.toLowerCase().replace('_', '-').startsWith('id-id')) ||
      voices.find((v) => v.lang.toLowerCase().startsWith('id')) ||
      voices.find((v) => v.name.toLowerCase().includes('indonesia'));
    if (indoVoice) {
      utterance.voice = indoVoice;
    }

    synth.speak(utterance);
  } catch {}
}

export const CashierCFDView: React.FC<CashierCFDViewProps> = ({
  menuItems,
  cart,
  onUpdateQty,
  onClearCart,
  orders,
  settings,
  onUpdateSettings,
  onRecordOrder,
  onDeleteOrder,
  onMarkAsPrinted,
  onToggleQueueCalled,
  onViewStore,
  onViewAdmin,
}) => {
  // Default ke 'menu' agar kasir langsung melihat & memilih menu yang sinkron dengan toko
  const [inputMode, setInputMode] = useState<'menu' | 'nominal'>('menu');
  const [nominalText, setNominalText] = useState<string>('');
  const [manualNote, setManualNote] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [showBestSellerOnly, setShowBestSellerOnly] = useState<boolean>(false);

  // Payment method: 'QRIS' vs 'TUNAI'
  const [paymentType, setPaymentType] = useState<'QRIS' | 'TUNAI'>('QRIS');
  const [cashReceivedText, setCashReceivedText] = useState<string>('');

  // Dynamic QRIS rendering states
  const [qrImageDataUrl, setQrImageDataUrl] = useState<string>('');
  const [qrError, setQrError] = useState<string>('');
  const [isFullscreenQr, setIsFullscreenQr] = useState<boolean>(false);

  // QRIS base payload setup states
  const [showQrisSetupModal, setShowQrisSetupModal] = useState<boolean>(false);
  const [qrisInputText, setQrisInputText] = useState<string>(settings.qrisPayload || '');
  const [isDecodingImage, setIsDecodingImage] = useState<boolean>(false);
  const [decodeStatusMsg, setDecodeStatusMsg] = useState<string>('');
  const autoTriedProxyRef = useRef<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Submission & Payment Success Confirmation Screen State
  const [isSavingOrder, setIsSavingOrder] = useState<boolean>(false);
  const [paymentSuccessOrder, setPaymentSuccessOrder] = useState<OrderData | null>(null);
  const [receiptOrder, setReceiptOrder] = useState<OrderData | null>(null);

  // In-app delete confirmation modal & feedback (replaces window.confirm which is blocked in iframe)
  const [orderToDelete, setOrderToDelete] = useState<OrderData | null>(null);
  const [isDeletingOrder, setIsDeletingOrder] = useState<boolean>(false);
  const [deleteNotice, setDeleteNotice] = useState<string | null>(null);

  // Queue call chime toggle (persisted locally)
  const [isCallSoundEnabled, setIsCallSoundEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('dimsumanyu_cfd_call_sound');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });

  // Sequential queue numbers for CFD special receipts (01, 02, 03...)
  const [nextPrintSeq, setNextPrintSeqState] = useState<number>(() => getNextCfdPrintSeq());
  const [cfdResetAt, setCfdResetAt] = useState<string | null>(() => getCfdResetAt());
  const [printedSeqMap, setPrintedSeqMap] = useState<Record<string, number>>(() => {
    try {
      const saved = localStorage.getItem('dimsumanyu_cfd_order_seqs');
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  });

  // Sync sequential queue counter with backend & preload TTS voices on mount
  useEffect(() => {
    syncCfdSeqFromServer().then(({ nextSeq, resetAt }) => {
      setNextPrintSeqState(nextSeq);
      if (resetAt !== undefined) setCfdResetAt(resetAt);
    });
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.getVoices();
      }
    } catch {}
  }, []);

  // Validate saved base QRIS payload
  const baseQrisValidation = useMemo(() => {
    return validateQrisPayload(settings.qrisPayload || '');
  }, [settings.qrisPayload]);

  // Sync setup input when settings change
  useEffect(() => {
    if (settings.qrisPayload) {
      setQrisInputText(settings.qrisPayload);
    }
  }, [settings.qrisPayload]);

  // Auto-extract QRIS string from existing settings.qrisImageUrl once if qrisPayload is not yet configured
  useEffect(() => {
    if (baseQrisValidation.valid || autoTriedProxyRef.current || !settings.qrisImageUrl) {
      return;
    }
    autoTriedProxyRef.current = true;
    let cancelled = false;

    const tryAutoExtract = async () => {
      setIsDecodingImage(true);
      try {
        const decoded = await decodeQrFromImageSrc(`/api/qris/image-proxy?t=${Date.now()}`);
        if (cancelled) return;
        if (decoded) {
          const check = validateQrisPayload(decoded);
          if (check.valid) {
            setQrisInputText(decoded);
            await onUpdateSettings({ qrisPayload: decoded });
            setDecodeStatusMsg(
              `QRIS ${check.merchantName || 'DIMSUMANYU'} berhasil terbaca otomatis dari gambar QRIS toko.`
            );
          }
        }
      } catch {
        // Silent fallback
      } finally {
        if (!cancelled) setIsDecodingImage(false);
      }
    };

    tryAutoExtract();
    return () => {
      cancelled = true;
    };
  }, [baseQrisValidation.valid, settings.qrisImageUrl, onUpdateSettings]);

  // Calculate synced cart total
  const posCartEntries = useMemo(() => {
    return Object.entries(cart).filter(([_, qty]) => qty > 0);
  }, [cart]);

  const posTotalAmount = useMemo(() => {
    return posCartEntries.reduce((sum, [id, qty]) => {
      const m = menuItems.find((item) => item.id === id);
      return sum + (m ? m.harga * qty : 0);
    }, 0);
  }, [posCartEntries, menuItems]);

  const posTotalQty = useMemo(() => {
    return posCartEntries.reduce((sum, [_, qty]) => sum + qty, 0);
  }, [posCartEntries]);

  // Final transaction amount based on active mode
  const activeAmount = useMemo(() => {
    if (inputMode === 'nominal') {
      const parsed = parseInt(nominalText.replace(/[^0-9]/g, ''), 10);
      return isNaN(parsed) ? 0 : parsed;
    }
    return posTotalAmount;
  }, [inputMode, nominalText, posTotalAmount]);

  // Generate Dynamic QRIS QR code image whenever activeAmount or base payload changes
  useEffect(() => {
    let cancelled = false;

    const buildQr = async () => {
      if (paymentType !== 'QRIS' || activeAmount <= 0 || !baseQrisValidation.valid || !settings.qrisPayload) {
        setQrImageDataUrl('');
        setQrError('');
        return;
      }
      try {
        const dynamicPayload = generateDynamicQrisString(settings.qrisPayload, activeAmount);
        const dataUrl = await generateQrDataUrl(dynamicPayload, isFullscreenQr ? 460 : 340);
        if (!cancelled) {
          setQrImageDataUrl(dataUrl);
          setQrError('');
        }
      } catch (err: any) {
        if (!cancelled) {
          setQrImageDataUrl('');
          setQrError(err?.message || 'Gagal membuat barcode QRIS.');
        }
      }
    };

    buildQr();
    return () => {
      cancelled = true;
    };
  }, [paymentType, activeAmount, baseQrisValidation.valid, settings.qrisPayload, isFullscreenQr]);

  // Categories identical to Lihat Toko
  const categories = useMemo(() => {
    const rawList = menuItems.map((m) => m.kategori.trim().toUpperCase());
    const valid = rawList.filter((cat) => cat && !/\bISI\s+\d+\s+PCS\b/i.test(cat) && cat.length < 25);
    const unique = Array.from(new Set(valid));
    return ['ALL', ...unique];
  }, [menuItems]);

  // Menu filter logic identical to Lihat Toko (still allows tapping items marked HABIS online at CFD/OTR)
  const filteredPosMenus = useMemo(() => {
    return menuItems.filter((item) => {
      const matchCategory = selectedCategory === 'ALL' || item.kategori === selectedCategory;
      const matchSearch =
        searchQuery === '' ||
        item.nama.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.kategori.toLowerCase().includes(searchQuery.toLowerCase());
      const matchBestSeller = !showBestSellerOnly || item.isBestSeller;
      return matchCategory && matchSearch && matchBestSeller;
    });
  }, [menuItems, selectedCategory, searchQuery, showBestSellerOnly]);

  // Today's CFD/OTR orders (synchronized date parsing with AdminPanel)
  const todayCfdOrders = useMemo(() => {
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth();
    const d = now.getDate();

    return orders.filter((o) => {
      if (!o) return false;
      const isCfd = o.id.startsWith('DAN-CFD-') || o.alamat === 'Kasir CFD / OTR';
      if (!isCfd) return false;
      const dt = parseCfdDateSafe(o.createdAt, o.id);
      if (!dt || isNaN(dt.getTime())) return true;
      return dt.getFullYear() === y && dt.getMonth() === m && dt.getDate() === d;
    });
  }, [orders]);

  // Automatic chronological sequential numbering (01, 02, 03...) for today's CFD transactions
  const { resolvedSeqMap, computedNextSeq } = useMemo(() => {
    const map: Record<string, number> = {};
    const resetTs = cfdResetAt ? new Date(cfdResetAt).getTime() : 0;

    const chronological = [...todayCfdOrders]
      .filter((o) => o.status !== 'Dibatalkan')
      .sort((a, b) => {
        const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        if (ta !== tb) return ta - tb;
        return a.id.localeCompare(b.id);
      });

    let runningAfterReset = 0;
    for (const ord of chronological) {
      const ordTime = ord.createdAt ? new Date(ord.createdAt).getTime() : 0;
      const explicitSeq = printedSeqMap[ord.id] || ord.cfdQueueNumber;

      if (resetTs > 0 && ordTime > 0 && ordTime < resetTs) {
        if (explicitSeq && explicitSeq >= 1) {
          map[ord.id] = explicitSeq;
        }
        continue;
      }

      if (explicitSeq && explicitSeq >= 1) {
        map[ord.id] = explicitSeq;
        runningAfterReset = Math.max(runningAfterReset, explicitSeq);
      } else {
        runningAfterReset += 1;
        map[ord.id] = runningAfterReset;
      }
    }

    return {
      resolvedSeqMap: map,
      computedNextSeq: Math.max(nextPrintSeq, runningAfterReset + 1),
    };
  }, [todayCfdOrders, printedSeqMap, cfdResetAt, nextPrintSeq]);

  const cfdStats = useMemo(() => {
    let qrisTotal = 0;
    let cashTotal = 0;
    let waitingCount = 0;
    let calledCount = 0;
    let latestCalledOrder: OrderData | null = null;
    let latestCalledTs = 0;

    todayCfdOrders.forEach((o) => {
      if (o.status === 'Dibatalkan') return;
      const amt = Number(o.totalHarga) || 0;
      if (isOrderQrisPayment(o)) qrisTotal += amt;
      else cashTotal += amt;

      if (o.cfdCalledAt) {
        calledCount += 1;
        const ts = new Date(o.cfdCalledAt).getTime();
        if (!isNaN(ts) && ts >= latestCalledTs) {
          latestCalledTs = ts;
          latestCalledOrder = o;
        }
      } else {
        waitingCount += 1;
      }
    });

    const latestCalledSeq = latestCalledOrder
      ? resolvedSeqMap[(latestCalledOrder as OrderData).id] ||
        printedSeqMap[(latestCalledOrder as OrderData).id] ||
        (latestCalledOrder as OrderData).cfdQueueNumber
      : undefined;

    return {
      count: todayCfdOrders.filter((o) => o.status !== 'Dibatalkan').length,
      qrisTotal,
      cashTotal,
      grandTotal: qrisTotal + cashTotal,
      waitingCount,
      calledCount,
      latestCalledSeq,
    };
  }, [todayCfdOrders, resolvedSeqMap, printedSeqMap]);

  // Wrapper for updating cart qty that automatically dismisses the previous Pembayaran Berhasil screen
  const handlePosUpdateQty = (itemId: string, delta: number) => {
    if (paymentSuccessOrder) {
      setPaymentSuccessOrder(null);
    }
    onUpdateQty(itemId, delta);
  };

  // Numpad handlers
  const handleNumpadPress = (key: string) => {
    if (paymentSuccessOrder) setPaymentSuccessOrder(null);
    setNominalText((prev) => {
      const clean = prev.replace(/[^0-9]/g, '');
      if (key === 'C') return '';
      if (key === 'BACK') return clean.slice(0, -1);
      if (clean.length >= 8) return clean;
      if (clean === '' && (key === '0' || key === '000')) return '';
      return clean + key;
    });
  };

  const handleSetPresetAmount = (val: number) => {
    if (paymentSuccessOrder) setPaymentSuccessOrder(null);
    setNominalText(String(val));
  };

  const handleAddAmount = (delta: number) => {
    if (paymentSuccessOrder) setPaymentSuccessOrder(null);
    const next = activeAmount + delta;
    setNominalText(String(next));
  };

  const handleResetTransaction = () => {
    if (inputMode === 'nominal') {
      setNominalText('');
      setManualNote('');
    } else {
      onClearCart();
      setManualNote('');
    }
    setCashReceivedText('');
    setIsFullscreenQr(false);
  };

  // Upload & decode QRIS image file
  const handleUploadQrisFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsDecodingImage(true);
    setDecodeStatusMsg('');
    try {
      const decoded = await decodeQrFromFile(file);
      if (!decoded) {
        setDecodeStatusMsg(
          'Barcode QRIS pada gambar tidak terbaca otomatis. Coba foto lebih jelas/crop kotak QR-nya saja, atau paste teks QRIS manual.'
        );
        return;
      }
      const check = validateQrisPayload(decoded);
      if (!check.valid) {
        setDecodeStatusMsg(`QR terbaca tetapi bukan QRIS standar: ${check.reason}`);
        return;
      }
      setQrisInputText(decoded);
      await onUpdateSettings({ qrisPayload: decoded });
      setDecodeStatusMsg(
        `Berhasil! QRIS milik "${check.merchantName || 'DIMSUMANYU'}" (${check.merchantCity || 'ID'}) tersimpan dan siap dipakai.`
      );
    } finally {
      setIsDecodingImage(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSaveManualQrisPayload = async () => {
    const check = validateQrisPayload(qrisInputText);
    if (!check.valid) {
      setDecodeStatusMsg(check.reason || 'Format teks QRIS tidak valid.');
      return;
    }
    await onUpdateSettings({ qrisPayload: qrisInputText.trim() });
    setDecodeStatusMsg(
      `Tersimpan! QRIS "${check.merchantName || 'DIMSUMANYU'}" (${check.merchantCity || 'ID'}) siap menghasilkan nominal otomatis.`
    );
    setTimeout(() => {
      setShowQrisSetupModal(false);
    }, 800);
  };

  const handleRetryAutoDecode = async () => {
    if (!settings.qrisImageUrl) return;
    setIsDecodingImage(true);
    setDecodeStatusMsg('');
    try {
      const decoded = await decodeQrFromImageSrc(`/api/qris/image-proxy?t=${Date.now()}`);
      if (decoded) {
        const check = validateQrisPayload(decoded);
        if (check.valid) {
          setQrisInputText(decoded);
          await onUpdateSettings({ qrisPayload: decoded });
          setDecodeStatusMsg(
            `Berhasil membaca QRIS "${check.merchantName || 'DIMSUMANYU'}" dari gambar QRIS toko!`
          );
          return;
        }
      }
      setDecodeStatusMsg(
        'Gambar QRIS dari link belum terbaca otomatis. Silakan upload foto/screenshot kotak QRIS langsung atau paste teks QRIS-nya.'
      );
    } finally {
      setIsDecodingImage(false);
    }
  };

  // Cash change calculation
  const cashReceivedNum = useMemo(() => {
    const parsed = parseInt(cashReceivedText.replace(/[^0-9]/g, ''), 10);
    return isNaN(parsed) ? 0 : parsed;
  }, [cashReceivedText]);

  const cashChange = cashReceivedNum > 0 ? cashReceivedNum - activeAmount : 0;

  // Complete & record transaction -> transform panel into "Pembayaran Berhasil" screen
  const handleCompleteOrder = async () => {
    if (activeAmount <= 0 || isSavingOrder) return;

    setIsSavingOrder(true);
    try {
      const now = new Date();
      const pad = (n: number) => n.toString().padStart(2, '0');
      const orderId = `DAN-CFD-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

      let items: OrderData['items'] = [];
      let rincianMenu = '';

      if (inputMode === 'menu' && posCartEntries.length > 0) {
        items = posCartEntries
          .map(([id, qty]) => {
            const m = menuItems.find((item) => item.id === id);
            if (!m) return null;
            return {
              id: m.id,
              nama: m.nama,
              harga: m.harga,
              qty,
              subtotal: m.harga * qty,
            };
          })
          .filter(Boolean) as OrderData['items'];
        rincianMenu = items.map((it) => `${it.qty}x ${it.nama} (${formatRupiah(it.subtotal)})`).join('\n');
      } else {
        const label = manualNote.trim() || 'Pembelian Langsung CFD / OTR';
        items = [
          {
            id: 'cfd-custom',
            nama: label,
            harga: activeAmount,
            qty: 1,
            subtotal: activeAmount,
          },
        ];
        rincianMenu = `1x ${label} (${formatRupiah(activeAmount)})`;
      }

      const metodeBayar: PaymentMethod =
        paymentType === 'QRIS' ? 'QRIS' : 'Tunai (COD / Ambil di Tempat)';
      const noteTag = paymentType === 'QRIS' ? '[QRIS]' : '[TUNAI]';
      const catatanFinal = manualNote.trim()
        ? `${manualNote.trim()} ${noteTag}`
        : `Transaksi Kasir CFD / OTR ${noteTag}`;

      const assignedSeq = computedNextSeq;

      const newOrder: OrderData = {
        id: orderId,
        nama: 'Pelanggan CFD / OTR',
        phone: '-',
        opsiPengiriman: 'Ambil di Outlet',
        alamat: 'Kasir CFD / OTR',
        metodeBayar,
        catatan: catatanFinal,
        rincianMenu,
        totalHarga: activeAmount,
        ongkir: 0,
        items,
        createdAt: now.toISOString(),
        status: 'Pesanan selesai',
        syncedToSheets: false,
        cfdQueueNumber: assignedSeq,
      };

      const nextAfter = setNextCfdPrintSeq(assignedSeq + 1);
      setNextPrintSeqState(nextAfter);
      setPrintedSeqMap((prev) => {
        const updated = { ...prev, [orderId]: assignedSeq };
        try {
          localStorage.setItem('dimsumanyu_cfd_order_seqs', JSON.stringify(updated));
        } catch {}
        return updated;
      });

      await onRecordOrder(newOrder);

      // Clear cart/nominal for next customer, close fullscreen QR, and show Pembayaran Berhasil screen
      handleResetTransaction();
      setPaymentSuccessOrder(newOrder);
    } finally {
      setIsSavingOrder(false);
    }
  };

  const handleResetQueueSeq = () => {
    const { nextSeq, resetAt } = resetCfdPrintSeq();
    setNextPrintSeqState(nextSeq);
    setCfdResetAt(resetAt);
  };

  const handleConfirmDeleteOrder = async () => {
    if (!orderToDelete || isDeletingOrder) return;
    const target = orderToDelete;
    setIsDeletingOrder(true);
    try {
      await onDeleteOrder(target.id);
      setPrintedSeqMap((prev) => {
        if (!(target.id in prev)) return prev;
        const next = { ...prev };
        delete next[target.id];
        try {
          localStorage.setItem('dimsumanyu_cfd_order_seqs', JSON.stringify(next));
        } catch {}
        return next;
      });
      if (paymentSuccessOrder?.id === target.id) {
        setPaymentSuccessOrder(null);
      }
      if (receiptOrder?.id === target.id) {
        setReceiptOrder(null);
      }
      setOrderToDelete(null);
      setDeleteNotice(`Transaksi #${target.id} berhasil dihapus dan disinkronkan dengan Panel Admin.`);
      setTimeout(() => setDeleteNotice(null), 4000);
    } catch (err: any) {
      setDeleteNotice(`Gagal menghapus transaksi: ${err?.message || 'Terjadi kesalahan'}`);
      setTimeout(() => setDeleteNotice(null), 4000);
    } finally {
      setIsDeletingOrder(false);
    }
  };

  return (
    <div className="space-y-4 sm:space-y-5">
      {/* Top Cashier Header (Simplified per user feedback) */}
      <div className="bg-stone-900 text-white rounded-3xl px-4 py-3.5 sm:px-5 sm:py-4 shadow-md flex items-center gap-3">
        <div className="w-10 h-10 rounded-2xl bg-red-600 flex items-center justify-center shrink-0 shadow-md shadow-red-600/30">
          <QrCode className="w-5 h-5 text-white" />
        </div>
        <h2 className="text-base sm:text-lg font-black tracking-tight">
          Kasir Khusus CFD / OTR
        </h2>
      </div>

      {/* Main Split Grid: Left Menu / Manual Nominal, Right Payment & QRIS Display */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN (7 cols): Synced Menu Selection (default) or Manual Nominal */}
        <div className="lg:col-span-7 bg-white rounded-3xl border border-stone-200 p-4 sm:p-5 shadow-xs space-y-4">
          {/* Mode Switcher Tabs */}
          <div className="grid grid-cols-2 gap-2 bg-stone-100 p-1 rounded-2xl border border-stone-200">
            <button
              type="button"
              onClick={() => setInputMode('menu')}
              className={`py-2.5 px-3 rounded-xl text-xs sm:text-sm font-black flex items-center justify-center gap-2 transition cursor-pointer ${
                inputMode === 'menu'
                  ? 'bg-red-600 text-white shadow-sm'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              <ShoppingBag className="w-4 h-4" />
              <span>Pilih Menu ({posTotalQty})</span>
            </button>
            <button
              type="button"
              onClick={() => setInputMode('nominal')}
              className={`py-2.5 px-3 rounded-xl text-xs sm:text-sm font-black flex items-center justify-center gap-2 transition cursor-pointer ${
                inputMode === 'nominal'
                  ? 'bg-red-600 text-white shadow-sm'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              <Calculator className="w-4 h-4" />
              <span>Input Nominal Manual</span>
            </button>
          </div>

          {inputMode === 'menu' ? (
            /* MODE 1 (DEFAULT): Synced POS Menu Selection with exact Lihat Toko Filter */
            <div className="space-y-3">
              <CategoryFilter
                categories={categories}
                selectedCategory={selectedCategory}
                onSelectCategory={setSelectedCategory}
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                showBestSellerOnly={showBestSellerOnly}
                onToggleBestSeller={() => setShowBestSellerOnly((prev) => !prev)}
                menuItems={menuItems}
              />

              {/* Menu Grid */}
              {filteredPosMenus.length === 0 ? (
                <div className="bg-stone-50 border border-dashed border-stone-300 rounded-2xl p-6 text-center space-y-2 text-xs text-stone-500">
                  <p className="font-bold text-stone-700">Tidak ada menu yang sesuai dengan pencarian Anda.</p>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedCategory('ALL');
                      setSearchQuery('');
                      setShowBestSellerOnly(false);
                    }}
                    className="px-3 py-1.5 rounded-xl bg-red-600 text-white font-bold cursor-pointer"
                  >
                    Reset Filter Menu
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-[500px] overflow-y-auto pr-1">
                  {filteredPosMenus.map((item) => {
                    const qty = cart[item.id] || 0;
                    return (
                      <div
                        key={item.id}
                        onClick={() => handlePosUpdateQty(item.id, 1)}
                        className={`rounded-2xl border p-2.5 sm:p-3 transition cursor-pointer select-none flex flex-col justify-between gap-2 ${
                          qty > 0
                            ? 'bg-red-50/80 border-red-400 shadow-xs ring-1 ring-red-200'
                            : 'bg-white border-stone-200 hover:border-stone-300 hover:bg-stone-50'
                        }`}
                      >
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-1">
                            <div className="flex items-center gap-1 min-w-0">
                              <span className="text-[9px] font-extrabold text-stone-400 uppercase truncate">
                                {item.kategori}
                              </span>
                              {item.isBestSeller && (
                                <span className="bg-amber-500 text-white text-[8px] font-black px-1.5 py-0.5 rounded-full inline-flex items-center gap-0.5 shrink-0">
                                  <Flame className="w-2.5 h-2.5 fill-white" />
                                  <span>BEST</span>
                                </span>
                              )}
                            </div>

                            {qty > 0 && (
                              <span className="bg-red-600 text-white text-[10px] font-black px-1.5 py-0.5 rounded-full shadow-2xs shrink-0">
                                {qty}x
                              </span>
                            )}
                          </div>

                          <p className="font-black text-stone-900 text-xs leading-snug line-clamp-2">
                            {item.nama}
                          </p>

                          {item.status === 'HABIS' && (
                            <span className="inline-block bg-stone-900/80 text-amber-200 text-[8px] font-bold px-1.5 py-0.5 rounded">
                              Online: Habis
                            </span>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-1 pt-2 border-t border-stone-100">
                          <span className="text-red-600 font-black text-xs">
                            {formatRupiah(item.harga)}
                          </span>

                          {qty === 0 ? (
                            <span className="text-[10px] font-extrabold text-red-700 bg-red-50 border border-red-200 px-2 py-0.5 rounded-lg">
                              + Pilih
                            </span>
                          ) : (
                            <div
                              className="flex items-center gap-1"
                              onClick={(e) => e.stopPropagation()}
                            >
                                <button
                                  type="button"
                                  onClick={() => handlePosUpdateQty(item.id, -1)}
                                  className="w-6 h-6 rounded-lg bg-white border border-stone-300 text-stone-700 flex items-center justify-center hover:bg-stone-100 cursor-pointer"
                                >
                                  <Minus className="w-3 h-3" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handlePosUpdateQty(item.id, 1)}
                                  className="w-6 h-6 rounded-lg bg-red-600 text-white flex items-center justify-center hover:bg-red-700 cursor-pointer"
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                              </div>
                            )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Selected Items Summary */}
              {posCartEntries.length > 0 && (
                <div className="bg-red-50/60 rounded-2xl border border-red-200 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black text-stone-900">
                      Pesanan Dipilih ({posTotalQty} Porsi)
                    </span>
                    <button
                      type="button"
                      onClick={onClearCart}
                      className="text-xs font-bold text-stone-500 hover:text-red-600 flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Kosongkan</span>
                    </button>
                  </div>

                  <div className="space-y-1 divide-y divide-red-100 text-xs">
                    {posCartEntries.map(([id, qty]) => {
                      const item = menuItems.find((m) => m.id === id);
                      if (!item) return null;
                      return (
                        <div key={id} className="pt-1 first:pt-0 flex items-center justify-between gap-2">
                          <span className="text-stone-800 truncate">
                            <b className="text-red-700">{qty}x</b> {item.nama}
                          </span>
                          <span className="font-bold text-stone-900 shrink-0">
                            {formatRupiah(item.harga * qty)}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  <div className="pt-1.5 border-t border-red-200 flex items-center justify-between text-xs">
                    <span className="font-bold text-stone-700">Total Tagihan:</span>
                    <span className="font-black text-red-600 text-base">
                      {formatRupiah(posTotalAmount)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* MODE 2: Input Nominal Manual Cepat */
            <div className="space-y-4">
              {/* Big Nominal Screen */}
              <div className="bg-stone-950 text-white rounded-2xl p-4 sm:p-5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-stone-400 block">
                    Nominal Tagihan Pembeli
                  </span>
                  <div className="text-2xl sm:text-4xl font-black tracking-tight text-white mt-0.5 truncate">
                    {formatRupiah(activeAmount)}
                  </div>
                </div>
                {activeAmount > 0 && (
                  <button
                    type="button"
                    onClick={() => setNominalText('')}
                    className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold text-stone-200 flex items-center gap-1.5 shrink-0 cursor-pointer transition"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </button>
                )}
              </div>

              {/* Optional short item note */}
              <div>
                <input
                  type="text"
                  value={manualNote}
                  onChange={(e) => setManualNote(e.target.value)}
                  placeholder="Catatan item (opsional, misal: Kukus Mentai 6 + Chili Oil)"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-stone-50 border border-stone-200 focus:border-red-600 focus:bg-white outline-none text-xs font-medium text-stone-800"
                />
              </div>

              {/* Quick Price Presets */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-extrabold text-stone-500 uppercase tracking-wider">
                    Nominal Cepat Harga Menu
                  </span>
                  <div className="flex items-center gap-1">
                    {ADD_AMOUNTS.map((addVal) => (
                      <button
                        key={addVal}
                        type="button"
                        onClick={() => handleAddAmount(addVal)}
                        className="px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-extrabold transition cursor-pointer active:scale-95"
                      >
                        +{addVal / 1000}rb
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
                  {PRESET_AMOUNTS.map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => handleSetPresetAmount(val)}
                      className={`py-2 px-2 rounded-xl text-xs font-extrabold border transition cursor-pointer active:scale-95 ${
                        activeAmount === val
                          ? 'bg-red-50 border-red-400 text-red-700'
                          : 'bg-stone-50 hover:bg-stone-100 border-stone-200 text-stone-800'
                      }`}
                    >
                      {formatRupiah(val)}
                    </button>
                  ))}
                </div>
              </div>

              {/* Tactile Numeric Keypad */}
              <div className="grid grid-cols-3 gap-2">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9', '000', '0', 'BACK'].map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => handleNumpadPress(k)}
                    className={`py-3.5 rounded-2xl font-black text-base sm:text-lg border transition cursor-pointer active:scale-95 flex items-center justify-center ${
                      k === 'BACK'
                        ? 'bg-stone-100 hover:bg-stone-200 text-stone-700 border-stone-300'
                        : 'bg-white hover:bg-stone-50 text-stone-900 border-stone-200 shadow-2xs'
                    }`}
                  >
                    {k === 'BACK' ? <Delete className="w-5 h-5" /> : k}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* RIGHT COLUMN (5 cols): Dynamic QRIS Display / Pembayaran Berhasil Screen */}
        <div className="lg:col-span-5 bg-white rounded-3xl border border-stone-200 p-4 sm:p-5 shadow-xs space-y-4 lg:sticky lg:top-20">
          {paymentSuccessOrder ? (
            /* PEMBAYARAN BERHASIL SCREEN + PRINT RESI */
            <div className="bg-emerald-50 border-2 border-emerald-500 rounded-3xl p-5 sm:p-6 text-center space-y-4 animate-in zoom-in-95 duration-150">
              <div className="w-16 h-16 rounded-full bg-emerald-600 text-white flex items-center justify-center mx-auto shadow-lg shadow-emerald-600/30">
                <CheckCircle2 className="w-9 h-9" />
              </div>

              <div className="space-y-1">
                <span className="inline-block bg-emerald-200/80 text-emerald-950 text-[10px] font-black px-2.5 py-0.5 rounded-full uppercase tracking-wider">
                  {isOrderQrisPayment(paymentSuccessOrder) ? 'QRIS' : 'TUNAI'}
                </span>
                <h3 className="text-xl sm:text-2xl font-black text-emerald-950 tracking-tight">
                  Pembayaran Berhasil
                </h3>
                <p className="text-2xl sm:text-3xl font-black text-emerald-700">
                  {formatRupiah(paymentSuccessOrder.totalHarga)}
                </p>
                <p className="text-[11px] font-mono text-emerald-800/80">
                  #{paymentSuccessOrder.id}
                </p>
              </div>

              <div className="bg-white/85 border border-emerald-200 rounded-2xl p-3 text-left text-xs text-stone-800 space-y-1 max-h-36 overflow-y-auto">
                <p className="font-bold whitespace-pre-line leading-snug">
                  {paymentSuccessOrder.rincianMenu}
                </p>
              </div>

              <div className="space-y-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    const effectiveSeq =
                      resolvedSeqMap[paymentSuccessOrder.id] ||
                      printedSeqMap[paymentSuccessOrder.id] ||
                      paymentSuccessOrder.cfdQueueNumber ||
                      computedNextSeq;
                    setReceiptOrder({
                      ...paymentSuccessOrder,
                      cfdQueueNumber: effectiveSeq,
                    });
                  }}
                  className="w-full py-3.5 px-4 rounded-2xl bg-stone-900 hover:bg-stone-800 text-white font-black text-sm flex items-center justify-center gap-2 shadow-md transition cursor-pointer active:scale-98"
                >
                  <Printer className="w-5 h-5 text-amber-400" />
                  <span>
                    Print Resi (#
                    {formatCfdSeq(
                      resolvedSeqMap[paymentSuccessOrder.id] ||
                        printedSeqMap[paymentSuccessOrder.id] ||
                        paymentSuccessOrder.cfdQueueNumber ||
                        computedNextSeq
                    )}
                    )
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setPaymentSuccessOrder(null)}
                  className="w-full py-2.5 px-4 rounded-2xl bg-white hover:bg-emerald-100 text-emerald-900 border border-emerald-300 font-extrabold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer"
                >
                  <span>Transaksi Baru</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Payment Type Selector */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPaymentType('QRIS')}
                  className={`py-2.5 px-3 rounded-2xl border font-black text-xs flex items-center justify-center gap-2 transition cursor-pointer ${
                    paymentType === 'QRIS'
                      ? 'bg-red-50 border-red-500 text-red-700 shadow-2xs'
                      : 'bg-stone-50 border-stone-200 text-stone-600 hover:bg-stone-100'
                  }`}
                >
                  <QrCode className="w-4 h-4" />
                  <span>QRIS Otomatis</span>
                </button>

                <button
                  type="button"
                  onClick={() => setPaymentType('TUNAI')}
                  className={`py-2.5 px-3 rounded-2xl border font-black text-xs flex items-center justify-center gap-2 transition cursor-pointer ${
                    paymentType === 'TUNAI'
                      ? 'bg-emerald-50 border-emerald-500 text-emerald-700 shadow-2xs'
                      : 'bg-stone-50 border-stone-200 text-stone-600 hover:bg-stone-100'
                  }`}
                >
                  <Banknote className="w-4 h-4" />
                  <span>Tunai (Cash)</span>
                </button>
              </div>

              {paymentType === 'QRIS' ? (
                <div className="space-y-3">
                  {!baseQrisValidation.valid ? (
                    /* Setup QRIS Payload Prompt */
                    <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 space-y-3 text-xs">
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                        <div>
                          <h4 className="font-black text-amber-950">
                            Aktifkan Data QRIS Toko Sekali Saja
                          </h4>
                          <p className="text-amber-800 mt-0.5 leading-relaxed">
                            {isDecodingImage
                              ? 'Sedang mencoba membaca QRIS dari gambar toko...'
                              : 'Upload foto/poster QRIS Dimsumanyu Anda (1x saja) atau paste teks QRIS agar nominal bisa otomatis terisi saat pembeli scan.'}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          disabled={isDecodingImage}
                          className="flex-1 bg-amber-600 hover:bg-amber-700 text-white font-extrabold py-2 px-3 rounded-xl flex items-center justify-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                        >
                          <Upload className="w-4 h-4" />
                          <span>{isDecodingImage ? 'Membaca QR...' : 'Upload Foto QRIS'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setShowQrisSetupModal(true)}
                          className="bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 font-bold py-2 px-3 rounded-xl cursor-pointer transition"
                        >
                          Paste Teks QRIS
                        </button>
                      </div>
                    </div>
                  ) : activeAmount <= 0 ? (
                    /* Waiting for menu selection or amount */
                    <div className="bg-stone-50 border border-dashed border-stone-300 rounded-2xl p-8 text-center space-y-2">
                      <div className="w-12 h-12 rounded-2xl bg-red-50 text-red-600 flex items-center justify-center mx-auto">
                        <QrCode className="w-6 h-6" />
                      </div>
                      <h4 className="font-black text-stone-800 text-sm">
                        Silakan Pilih Menu di Sebelah Kiri
                      </h4>
                      <p className="text-xs text-stone-500 max-w-xs mx-auto">
                        Begitu menu diklik, barcode QRIS dengan nominal tagihan otomatis langsung muncul di sini.
                      </p>
                    </div>
                  ) : (
                    /* Active Dynamic QRIS Card (Cleaned per screenshot) */
                    <div className="bg-white border-2 border-stone-900 rounded-3xl p-4 text-center space-y-3 shadow-sm">
                      <div className="text-xs border-b border-stone-100 pb-2 text-left">
                        <span className="font-black text-stone-900 uppercase tracking-wide">
                          QRIS {baseQrisValidation.merchantName || settings.storeName}
                        </span>
                      </div>

                      <div>
                        <span className="text-[10px] font-bold uppercase text-stone-400 block">
                          Total yang Harus Dibayar
                        </span>
                        <p className="text-2xl sm:text-3xl font-black text-red-600 tracking-tight">
                          {formatRupiah(activeAmount)}
                        </p>
                      </div>

                      {qrError ? (
                        <div className="text-xs text-red-600 bg-red-50 p-3 rounded-xl">{qrError}</div>
                      ) : qrImageDataUrl ? (
                        <div className="bg-white p-2 rounded-2xl inline-block border border-stone-200 shadow-2xs">
                          <img
                            src={qrImageDataUrl}
                            alt={`QRIS ${formatRupiah(activeAmount)}`}
                            className="w-52 h-52 sm:w-60 sm:h-60 mx-auto object-contain"
                          />
                        </div>
                      ) : (
                        <div className="w-52 h-52 mx-auto flex items-center justify-center text-xs text-stone-400">
                          Membuat barcode QRIS...
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => setIsFullscreenQr(true)}
                        disabled={!qrImageDataUrl}
                        className="w-full py-2.5 px-3 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-800 font-extrabold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                      >
                        <Maximize2 className="w-4 h-4 text-red-600" />
                        <span>Perbesar Layar QR</span>
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                /* TUNAI / CASH PAYMENT PANEL */
                <div className="bg-stone-50 border border-stone-200 rounded-2xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-stone-600">Total Tagihan:</span>
                    <span className="text-lg font-black text-stone-900">
                      {formatRupiah(activeAmount)}
                    </span>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-stone-600 mb-1">
                      Uang Tunai Diterima (Opsional untuk hitung kembalian)
                    </label>
                    <input
                      type="number"
                      inputMode="numeric"
                      value={cashReceivedText}
                      onChange={(e) => setCashReceivedText(e.target.value)}
                      placeholder="Misal: 50000"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-white border border-stone-300 focus:border-emerald-600 outline-none font-black text-base text-stone-900"
                    />
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCashReceivedText(String(activeAmount))}
                      disabled={activeAmount <= 0}
                      className="px-2.5 py-1.5 rounded-xl bg-emerald-100 hover:bg-emerald-200 text-emerald-900 font-extrabold text-xs cursor-pointer disabled:opacity-50"
                    >
                      Uang Pas
                    </button>
                    {CASH_QUICK_AMOUNTS.map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => setCashReceivedText(String(amt))}
                        className="px-2.5 py-1.5 rounded-xl bg-white hover:bg-stone-100 border border-stone-200 text-stone-800 font-bold text-xs cursor-pointer"
                      >
                        {formatRupiah(amt)}
                      </button>
                    ))}
                  </div>

                  {cashReceivedNum > 0 && activeAmount > 0 && (
                    <div
                      className={`p-3 rounded-xl border flex items-center justify-between ${
                        cashChange >= 0
                          ? 'bg-emerald-100/70 border-emerald-300 text-emerald-900'
                          : 'bg-red-50 border-red-200 text-red-700'
                      }`}
                    >
                      <span className="text-xs font-bold">
                        {cashChange >= 0 ? 'Kembalian:' : 'Uang Kurang:'}
                      </span>
                      <span className="text-lg font-black">
                        {formatRupiah(Math.abs(cashChange))}
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Primary Green LUNAS Button */}
              <button
                type="button"
                onClick={handleCompleteOrder}
                disabled={activeAmount <= 0 || isSavingOrder}
                className="w-full py-3.5 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-stone-200 disabled:text-stone-400 text-white font-black text-sm uppercase tracking-wide flex items-center justify-center gap-2 shadow-md shadow-emerald-600/20 transition cursor-pointer disabled:cursor-not-allowed active:scale-98"
              >
                <CheckCircle2 className="w-5 h-5" />
                <span>
                  {isSavingOrder
                    ? 'Menyimpan...'
                    : activeAmount > 0
                    ? 'LUNAS'
                    : 'Pilih Menu / Isi Nominal'}
                </span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Hidden File Input for QRIS Image Decoding */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={handleUploadQrisFile}
        className="hidden"
      />

      {/* TODAY'S CFD / OTR SUMMARY & HISTORY */}
      <div className="bg-white rounded-3xl border border-stone-200 p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="font-black text-stone-900 text-sm sm:text-base">
              Riwayat Transaksi Kasir CFD / OTR Hari Ini
            </h3>
            <p className="text-xs text-stone-500">
              Klik tombol print untuk membuka Resi Khusus CFD/OTR ber-nomor urut (01, 02, 03, dst.).
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap text-xs">
            <div className="bg-red-50 text-red-800 px-3 py-1.5 rounded-xl font-extrabold border border-red-200 flex items-center gap-1.5">
              <Hash className="w-3.5 h-3.5 text-red-600" />
              <span>Urut Berikutnya: #{formatCfdSeq(computedNextSeq)}</span>
              {computedNextSeq > 1 && (
                <button
                  type="button"
                  onClick={handleResetQueueSeq}
                  className="ml-1 px-1.5 py-0.5 rounded-md bg-white hover:bg-red-100 border border-red-300 text-[10px] font-black text-red-700 cursor-pointer"
                  title="Reset nomor urut ke 01"
                >
                  Reset 01
                </button>
              )}
            </div>
            <span className="bg-stone-100 text-stone-800 px-3 py-1.5 rounded-xl font-bold border border-stone-200">
              {cfdStats.count} Transaksi
            </span>
            <span className="bg-red-50 text-red-700 px-3 py-1.5 rounded-xl font-bold border border-red-200">
              QRIS: {formatRupiah(cfdStats.qrisTotal)}
            </span>
            <span className="bg-emerald-50 text-emerald-800 px-3 py-1.5 rounded-xl font-bold border border-emerald-200">
              Tunai: {formatRupiah(cfdStats.cashTotal)}
            </span>
            <span className="bg-stone-900 text-white px-3 py-1.5 rounded-xl font-black">
              Total: {formatRupiah(cfdStats.grandTotal)}
            </span>
          </div>
        </div>

        {deleteNotice && (
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-3.5 py-2.5 rounded-2xl text-xs font-bold flex items-center justify-between gap-2 animate-in fade-in">
            <span>{deleteNotice}</span>
            <button
              type="button"
              onClick={() => setDeleteNotice(null)}
              className="text-emerald-700 hover:text-emerald-950 p-0.5 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Queue Call Status Bar */}
        {todayCfdOrders.length > 0 && (
          <div className="bg-stone-50 border border-stone-200 rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 font-extrabold text-stone-700">
                <BellRing className="w-3.5 h-3.5 text-orange-500" />
                <span>Status Antrian:</span>
              </span>
              <span
                className={`px-2.5 py-0.5 rounded-lg font-extrabold text-[11px] border ${
                  cfdStats.waitingCount > 0
                    ? 'bg-orange-50 text-orange-800 border-orange-200'
                    : 'bg-white text-stone-500 border-stone-200'
                }`}
              >
                Menunggu: {cfdStats.waitingCount}
              </span>
              <span className="px-2.5 py-0.5 rounded-lg font-extrabold text-[11px] bg-emerald-50 text-emerald-800 border border-emerald-200">
                Sudah Dipanggil: {cfdStats.calledCount}
              </span>
              {cfdStats.latestCalledSeq && (
                <div className="inline-flex items-center gap-1 bg-stone-900 text-amber-300 rounded-lg px-2.5 py-0.5 font-mono font-black text-[11px]">
                  <span>Terakhir Dipanggil: #{formatCfdSeq(cfdStats.latestCalledSeq)}</span>
                  <button
                    type="button"
                    onClick={() => speakQueueAnnouncement(formatCfdSeq(cfdStats.latestCalledSeq!))}
                    className="ml-1 bg-amber-400 hover:bg-amber-300 text-stone-950 px-1.5 py-0.2 rounded font-sans text-[10px] font-black inline-flex items-center gap-0.5 cursor-pointer active:scale-95"
                    title={`Panggil ulang suara nomor antrian #${formatCfdSeq(cfdStats.latestCalledSeq)}`}
                  >
                    <Volume2 className="w-3 h-3" />
                    <span>Panggil Ulang</span>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                const next = !isCallSoundEnabled;
                setIsCallSoundEnabled(next);
                try {
                  localStorage.setItem('dimsumanyu_cfd_call_sound', String(next));
                } catch {}
              }}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border text-[11px] font-bold transition cursor-pointer ${
                isCallSoundEnabled
                  ? 'bg-white hover:bg-stone-100 text-stone-700 border-stone-300'
                  : 'bg-stone-200/70 text-stone-500 border-stone-300'
              }`}
              title="Aktifkan/matikan suara panggilan nomor antrian"
            >
              {isCallSoundEnabled ? (
                <>
                  <Volume2 className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Suara Aktif</span>
                </>
              ) : (
                <>
                  <VolumeX className="w-3.5 h-3.5 text-stone-400" />
                  <span>Suara Senyap</span>
                </>
              )}
            </button>
          </div>
        )}

        {todayCfdOrders.length === 0 ? (
          <div className="bg-stone-50 border border-stone-200 rounded-2xl p-6 text-center text-xs text-stone-400">
            Belum ada transaksi Kasir CFD / OTR hari ini.
          </div>
        ) : (
          <div className="divide-y divide-stone-100 border border-stone-200 rounded-2xl overflow-hidden">
            {todayCfdOrders.map((ord) => {
              const dt = parseCfdDateSafe(ord.createdAt, ord.id);
              const timeStr =
                dt && !isNaN(dt.getTime())
                  ? dt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
                  : '-';
              const effectiveSeq =
                resolvedSeqMap[ord.id] || printedSeqMap[ord.id] || ord.cfdQueueNumber;
              const seqLabel = formatCfdSeq(effectiveSeq || computedNextSeq);
              const isQrisOrd = isOrderQrisPayment(ord);
              const isCalled = Boolean(ord.cfdCalledAt);
              const calledTimeDt = ord.cfdCalledAt ? new Date(ord.cfdCalledAt) : null;
              const calledTimeStr =
                calledTimeDt && !isNaN(calledTimeDt.getTime())
                  ? calledTimeDt.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
                  : null;

              return (
                <div
                  key={ord.id}
                  className={`p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs transition border-l-4 ${
                    isCalled
                      ? 'bg-emerald-50/35 hover:bg-emerald-50/60 border-l-emerald-500'
                      : 'bg-white hover:bg-stone-50 border-l-orange-400'
                  }`}
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      {effectiveSeq && (
                        <span
                          className={`px-2 py-0.5 rounded-md font-mono font-black text-[10px] ${
                            isCalled
                              ? 'bg-emerald-700 text-white'
                              : 'bg-stone-900 text-amber-300'
                          }`}
                        >
                          Urut #{formatCfdSeq(effectiveSeq)}
                        </span>
                      )}
                      <span className="font-mono font-bold text-stone-400 text-[11px]">
                        {timeStr}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                          isQrisOrd
                            ? 'bg-red-50 text-red-700 border border-red-200'
                            : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        }`}
                      >
                        {isQrisOrd ? 'QRIS' : 'Tunai'}
                      </span>
                      {isCalled && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-200">
                          <Check className="w-2.5 h-2.5" />
                          <span>Dipanggil{calledTimeStr ? ` ${calledTimeStr}` : ''}</span>
                        </span>
                      )}
                      <span className="font-mono text-[10px] text-stone-400">#{ord.id}</span>
                    </div>
                    <p
                      className={`font-bold whitespace-pre-line leading-snug ${
                        isCalled ? 'text-stone-600' : 'text-stone-900'
                      }`}
                    >
                      {ord.rincianMenu}
                    </p>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-1.5 flex-wrap shrink-0">
                    <span className="font-black text-stone-900 text-sm mr-1">
                      {formatRupiah(ord.totalHarga)}
                    </span>

                    {/* 1-Tap Queue Call Button */}
                    <button
                      type="button"
                      onClick={() => {
                        const nextCalled = !isCalled;
                        if (nextCalled && isCallSoundEnabled) {
                          speakQueueAnnouncement(seqLabel);
                        }
                        onToggleQueueCalled?.(ord.id, nextCalled);
                      }}
                      className={`px-2.5 py-1.5 rounded-xl font-extrabold text-[11px] flex items-center gap-1.5 transition cursor-pointer active:scale-95 border ${
                        isCalled
                          ? 'bg-emerald-100 hover:bg-emerald-200 text-emerald-800 border-emerald-300'
                          : 'bg-orange-500 hover:bg-orange-600 text-white border-orange-500 shadow-xs'
                      }`}
                      title={
                        isCalled
                          ? 'Antrian sudah dipanggil (klik lagi untuk kembalikan ke menunggu)'
                          : `Tandai & panggil nomor antrian #${seqLabel}`
                      }
                    >
                      {isCalled ? (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Sudah Dipanggil</span>
                        </>
                      ) : (
                        <>
                          <BellRing className="w-3.5 h-3.5" />
                          <span>Panggil #{seqLabel}</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setReceiptOrder({
                          ...ord,
                          cfdQueueNumber: effectiveSeq ?? ord.cfdQueueNumber,
                        })
                      }
                      className="px-2.5 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 cursor-pointer transition flex items-center gap-1 font-bold text-[11px]"
                      title="Cetak Resi Khusus CFD/OTR 58mm"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>Resi #{seqLabel}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setOrderToDelete(ord)}
                      className="p-2 rounded-xl bg-stone-100 hover:bg-red-50 text-stone-500 hover:text-red-600 border border-stone-200 hover:border-red-200 cursor-pointer transition active:scale-95"
                      title="Hapus transaksi (otomatis tersinkron ke Panel Admin)"
                      aria-label={`Hapus transaksi ${ord.id}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* IN-APP DELETE CONFIRMATION MODAL (Synced with Panel Admin) */}
      {orderToDelete && (
        <div
          onClick={() => !isDeletingOrder && setOrderToDelete(null)}
          className="fixed inset-0 z-50 bg-stone-900/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in duration-150"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-3xl max-w-sm w-full p-6 shadow-2xl border border-stone-200 space-y-4 animate-in zoom-in-95 duration-150"
          >
            <div className="w-12 h-12 rounded-2xl bg-red-50 border border-red-100 text-red-600 flex items-center justify-center mx-auto shadow-xs">
              <Trash2 className="w-6 h-6 text-red-600" />
            </div>

            <div className="text-center space-y-1.5">
              <h3 className="font-black text-stone-900 text-base">
                Hapus Transaksi Kasir CFD?
              </h3>
              <p className="text-xs text-stone-500 leading-relaxed">
                Transaksi <span className="font-mono font-bold text-stone-800">#{orderToDelete.id}</span> senilai{' '}
                <b className="text-red-600">{formatRupiah(orderToDelete.totalHarga)}</b> akan dihapus dari riwayat kasir dan Panel Admin.
              </p>
              <div className="bg-stone-50 border border-stone-200 rounded-xl p-2.5 text-left text-[11px] text-stone-700 font-semibold whitespace-pre-line max-h-24 overflow-y-auto">
                {orderToDelete.rincianMenu}
              </div>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={isDeletingOrder}
                onClick={() => setOrderToDelete(null)}
                className="flex-1 py-2.5 rounded-xl border border-stone-200 text-stone-700 font-bold text-xs hover:bg-stone-50 transition cursor-pointer disabled:opacity-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isDeletingOrder}
                onClick={handleConfirmDeleteOrder}
                className="flex-1 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-black text-xs shadow-md shadow-red-700/20 transition cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5 active:scale-95"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isDeletingOrder ? 'Menghapus...' : 'Ya, Hapus'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* FULLSCREEN CUSTOMER QR MODAL */}
      {isFullscreenQr && qrImageDataUrl && (
        <div
          onClick={() => setIsFullscreenQr(false)}
          className="fixed inset-0 z-50 bg-stone-950/95 flex items-center justify-center p-4 animate-in fade-in duration-150"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-3xl max-w-sm w-full p-5 sm:p-6 text-center space-y-4 shadow-2xl relative"
          >
            <button
              type="button"
              onClick={() => setIsFullscreenQr(false)}
              className="absolute top-3 right-3 p-2 rounded-full bg-stone-100 hover:bg-stone-200 text-stone-600 cursor-pointer"
              aria-label="Tutup layar QR"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="pt-1">
              <span className="text-[11px] font-black uppercase tracking-wider text-red-600">
                QRIS {baseQrisValidation.merchantName || settings.storeName}
              </span>
              <p className="text-3xl font-black text-stone-900 mt-1">
                {formatRupiah(activeAmount)}
              </p>
            </div>

            <div className="bg-white p-2 rounded-2xl border-2 border-stone-900 inline-block">
              <img
                src={qrImageDataUrl}
                alt={`QRIS ${formatRupiah(activeAmount)}`}
                className="w-64 h-64 sm:w-72 sm:h-72 mx-auto object-contain"
              />
            </div>

            <div className="grid grid-cols-1 gap-2 pt-1">
              <button
                type="button"
                onClick={handleCompleteOrder}
                disabled={isSavingOrder}
                className="w-full py-3.5 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-sm flex items-center justify-center gap-2 shadow-md cursor-pointer active:scale-98 uppercase tracking-wide"
              >
                <CheckCircle2 className="w-5 h-5" />
                <span>{isSavingOrder ? 'Menyimpan...' : 'LUNAS'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* QRIS BASE SETUP MODAL */}
      {showQrisSetupModal && (
        <div
          onClick={() => setShowQrisSetupModal(false)}
          className="fixed inset-0 z-50 bg-stone-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 animate-in fade-in duration-150"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-3xl max-w-lg w-full p-5 sm:p-6 shadow-2xl border border-stone-200 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-stone-100 pb-3">
              <div className="flex items-center gap-2">
                <QrCode className="w-5 h-5 text-red-600" />
                <h3 className="font-black text-stone-900 text-base">
                  Pengaturan QRIS Dasar Toko
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowQrisSetupModal(false)}
                className="p-1.5 rounded-full text-stone-400 hover:text-stone-700 hover:bg-stone-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <p className="text-stone-600 leading-relaxed">
                Agar web dapat membuat barcode QRIS baru dengan nominal otomatis setiap kali Anda pilih menu atau input harga di CFD/OTR, sistem hanya butuh <b>data QRIS asli milik toko</b> (sudah terpasang).
              </p>

              {/* Option 1: Upload / Auto-read image */}
              <div className="bg-stone-50 border border-stone-200 rounded-2xl p-3.5 space-y-2.5">
                <span className="font-black text-stone-800 block">
                  Cara 1 (Jika ganti QRIS): Upload Gambar / Screenshot QRIS Baru
                </span>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isDecodingImage}
                    className="flex-1 py-2.5 px-3 rounded-xl bg-red-600 hover:bg-red-700 text-white font-extrabold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <Upload className="w-4 h-4" />
                    <span>{isDecodingImage ? 'Membaca Gambar...' : 'Pilih Foto / Screenshot QRIS'}</span>
                  </button>

                  {settings.qrisImageUrl && (
                    <button
                      type="button"
                      onClick={handleRetryAutoDecode}
                      disabled={isDecodingImage}
                      className="py-2.5 px-3 rounded-xl bg-white hover:bg-stone-100 border border-stone-300 text-stone-700 font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isDecodingImage ? 'animate-spin' : ''}`} />
                      <span>Baca Ulang dari Link Toko</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Option 2: Paste String QRIS */}
              <div className="space-y-1.5">
                <label className="font-black text-stone-800 block">
                  Cara 2: Atau Paste Teks String QRIS (Diawali 000201...)
                </label>
                <textarea
                  rows={3}
                  value={qrisInputText}
                  onChange={(e) => setQrisInputText(e.target.value)}
                  placeholder="00020101021126..."
                  className="w-full px-3 py-2 rounded-xl bg-stone-50 border border-stone-300 focus:border-red-600 outline-none font-mono text-[11px]"
                />
              </div>

              {decodeStatusMsg && (
                <div
                  className={`p-3 rounded-xl border text-xs font-bold ${
                    decodeStatusMsg.toLowerCase().includes('berhasil') ||
                    decodeStatusMsg.toLowerCase().includes('tersimpan')
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                      : 'bg-amber-50 border-amber-300 text-amber-900'
                  }`}
                >
                  {decodeStatusMsg}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-stone-100">
                <button
                  type="button"
                  onClick={() => setShowQrisSetupModal(false)}
                  className="px-4 py-2 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-700 font-bold cursor-pointer"
                >
                  Tutup
                </button>
                <button
                  type="button"
                  onClick={handleSaveManualQrisPayload}
                  className="px-4 py-2 rounded-xl bg-stone-900 hover:bg-stone-800 text-white font-extrabold cursor-pointer"
                >
                  Simpan &amp; Validasi QRIS
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Resi Khusus CFD / OTR Modal (Dengan No Urut 01, 02, 03...) */}
      {receiptOrder && (
        <CashierReceiptModal
          order={receiptOrder}
          isOpen={!!receiptOrder}
          onClose={() => {
            setReceiptOrder(null);
            setNextPrintSeqState(getNextCfdPrintSeq());
            setCfdResetAt(getCfdResetAt());
          }}
          onMarkAsPrinted={onMarkAsPrinted}
          onSequencePrinted={(orderId, printedSeq, nextSeq) => {
            setNextPrintSeqState(nextSeq);
            setPrintedSeqMap((prev) => {
              const updated = { ...prev, [orderId]: printedSeq };
              try {
                localStorage.setItem('dimsumanyu_cfd_order_seqs', JSON.stringify(updated));
              } catch {}
              return updated;
            });
            setPaymentSuccessOrder((prev) =>
              prev && prev.id === orderId ? { ...prev, cfdQueueNumber: printedSeq } : prev
            );
          }}
          settings={settings}
          menuItems={menuItems}
        />
      )}
    </div>
  );
};
