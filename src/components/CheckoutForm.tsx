import React, { useState, useEffect, useMemo } from 'react';
import {
  ArrowLeft,
  Receipt,
  User,
  Phone,
  Truck,
  MapPin,
  CreditCard,
  QrCode,
  Copy,
  Check,
  Download,
  Send,
  Loader2,
  ExternalLink,
  Navigation,
  MessageCircle,
  Info,
  Sparkles
} from 'lucide-react';
import { MenuItem, ShippingOption, PaymentMethod, OrderData, AppSettings } from '../types';
import { formatRupiah, createWhatsAppUrl, openExternalUrl } from '../utils/whatsapp';
import { validateQrisPayload, generateDynamicQrisString, generateQrDataUrl } from '../utils/qris';
import { LocationPickerModal } from './LocationPickerModal';

interface CheckoutFormProps {
  cart: Record<string, number>;
  menuItems: MenuItem[];
  settings: AppSettings;
  onBackToMenu: () => void;
  onSubmitOrder: (orderPayload: {
    nama: string;
    phone: string;
    opsiPengiriman: ShippingOption;
    alamat: string;
    locationLat?: number;
    locationLng?: number;
    mapsUrl?: string;
    ongkir?: number;
    metodeBayar: PaymentMethod;
    catatan: string;
  }) => Promise<void>;
  isSubmitting: boolean;
}

export const CheckoutForm: React.FC<CheckoutFormProps> = ({
  cart,
  menuItems,
  settings,
  onBackToMenu,
  onSubmitOrder,
  isSubmitting,
}) => {
  const [nama, setNama] = useState('');
  const [phone, setPhone] = useState('');
  const [shippingOption, setShippingOption] = useState<ShippingOption>('Diantar ke Alamat');
  const [alamat, setAlamat] = useState('');
  const [ongkir, setOngkir] = useState<number>(0);
  const [ongkirInput, setOngkirInput] = useState<string>('0');
  const [metodeBayar, setMetodeBayar] = useState<PaymentMethod>('QRIS');
  const [catatan, setCatatan] = useState('');
  const [copiedBank, setCopiedBank] = useState(false);

  // Free Map Location Pin State (Leaflet -> Google Maps link)
  const [showMapModal, setShowMapModal] = useState<boolean>(false);
  const [locationLat, setLocationLat] = useState<number | undefined>();
  const [locationLng, setLocationLng] = useState<number | undefined>();
  const [mapsUrl, setMapsUrl] = useState<string | undefined>();

  const cartEntries = Object.entries(cart).filter(([_, qty]) => qty > 0);
  const totalAmount = cartEntries.reduce((sum, [id, qty]) => {
    const item = menuItems.find(m => m.id === id);
    return sum + (item ? item.harga * qty : 0);
  }, 0);
  const totalItems = cartEntries.reduce((sum, [_, qty]) => sum + qty, 0);

  // Effective Ongkir is 0 if pickup, otherwise user-confirmed ongkir
  const effectiveOngkir = shippingOption === 'Diantar ke Alamat' ? Math.max(0, ongkir || 0) : 0;
  const finalTotalAmount = totalAmount + effectiveOngkir;

  // Dynamic QRIS barcode for CheckoutForm
  const [dynamicQrDataUrl, setDynamicQrDataUrl] = useState<string>('');
  const isBaseQrisValid = useMemo(() => validateQrisPayload(settings.qrisPayload || '').valid, [settings.qrisPayload]);

  useEffect(() => {
    let cancelled = false;
    const generateQr = async () => {
      if (metodeBayar !== 'QRIS' || finalTotalAmount <= 0 || !isBaseQrisValid || !settings.qrisPayload) {
        setDynamicQrDataUrl('');
        return;
      }
      try {
        const dynamicPayload = generateDynamicQrisString(settings.qrisPayload, finalTotalAmount);
        const dataUrl = await generateQrDataUrl(dynamicPayload, 320);
        if (!cancelled) setDynamicQrDataUrl(dataUrl);
      } catch {
        if (!cancelled) setDynamicQrDataUrl('');
      }
    };
    generateQr();
    return () => {
      cancelled = true;
    };
  }, [metodeBayar, finalTotalAmount, isBaseQrisValid, settings.qrisPayload]);

  const handleOngkirChange = (valStr: string) => {
    setOngkirInput(valStr);
    const parsed = parseInt(valStr.replace(/[^0-9]/g, ''), 10);
    setOngkir(isNaN(parsed) ? 0 : parsed);
  };

  const handleSelectPresetOngkir = (val: number) => {
    setOngkir(val);
    setOngkirInput(val.toString());
  };

  const handleAskOngkirWa = () => {
    const adminPhone = settings.adminWaNumber || '085754623156';
    const addressHint = alamat.trim() ? `ke alamat: "${alamat.trim()}"` : 'ke alamat saya';
    const message = `Halo Dimsumanyu! Saya mau pesan makanan dan ingin konfirmasi ongkos kirim ${addressHint} kira-kira berapa ya? Terima kasih.`;
    openExternalUrl(createWhatsAppUrl(adminPhone, message));
  };

  const handleCopyBank = async () => {
    try {
      await navigator.clipboard.writeText(settings.bankAccount);
      setCopiedBank(true);
      setTimeout(() => setCopiedBank(false), 2500);
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = settings.bankAccount;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        setCopiedBank(true);
        setTimeout(() => setCopiedBank(false), 2500);
      } catch {}
    }
  };

  const handleDownloadQris = async () => {
    if (dynamicQrDataUrl) {
      const a = document.createElement('a');
      a.href = dynamicQrDataUrl;
      a.download = `QRIS_DIMSUMANYU_${finalTotalAmount}.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return;
    }
    try {
      const response = await fetch(settings.qrisImageUrl, { mode: 'cors' });
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'QRIS_DIMSUMANYU.jpg';
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch {
      openExternalUrl(settings.qrisImageUrl);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nama.trim() || !phone.trim() || !alamat.trim()) {
      return;
    }
    await onSubmitOrder({
      nama: nama.trim(),
      phone: phone.trim(),
      opsiPengiriman: shippingOption,
      alamat: alamat.trim(),
      locationLat,
      locationLng,
      mapsUrl,
      ongkir: effectiveOngkir,
      metodeBayar,
      catatan: catatan.trim(),
    });
  };

  return (
    <div className="space-y-4">
      {/* Back button */}
      <button
        type="button"
        onClick={onBackToMenu}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-stone-600 hover:text-red-700 bg-white border border-stone-200 px-3 py-1.5 rounded-xl transition shadow-xs cursor-pointer"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        <span>Kembali Pilih Menu</span>
      </button>

      {/* Order Summary Box */}
      <section className="bg-red-50/60 rounded-2xl border border-red-200 p-4 space-y-3">
        <div className="flex justify-between items-center border-b border-red-200/80 pb-2">
          <div className="flex items-center gap-2">
            <Receipt className="w-4 h-4 text-red-600" />
            <h3 className="font-extrabold text-stone-900 text-xs sm:text-sm">
              Ringkasan Pesanan Anda
            </h3>
          </div>
          <span className="text-[10px] font-extrabold bg-red-600 text-white px-2 py-0.5 rounded-full">
            {totalItems} Porsi
          </span>
        </div>

        <div className="space-y-1.5 text-xs text-stone-700 divide-y divide-red-100">
          {cartEntries.map(([id, qty]) => {
            const item = menuItems.find(m => m.id === id);
            if (!item) return null;
            return (
              <div key={id} className="pt-1.5 first:pt-0 flex justify-between items-center">
                <span>
                  • <b className="text-red-700 font-extrabold">{qty}x</b> {item.nama}
                </span>
                <span className="font-bold text-stone-900">
                  {formatRupiah(item.harga * qty)}
                </span>
              </div>
            );
          })}
        </div>

        {shippingOption === 'Diantar ke Alamat' && (
          <div className="border-t border-dashed border-red-200 pt-2 space-y-1 text-xs">
            <div className="flex justify-between items-center text-stone-700">
              <span>Subtotal Menu:</span>
              <span className="font-bold">{formatRupiah(totalAmount)}</span>
            </div>
            <div className="flex justify-between items-center text-stone-700">
              <span>Ongkos Kirim:</span>
              <span className="font-bold text-red-700">
                {effectiveOngkir > 0 ? formatRupiah(effectiveOngkir) : 'Rp 0'}
              </span>
            </div>
          </div>
        )}

        <div className="border-t border-red-200 pt-2.5 flex justify-between items-center font-black text-stone-900 text-sm">
          <span>Total Pembayaran:</span>
          <span className="text-red-600 text-base">{formatRupiah(finalTotalAmount)}</span>
        </div>
      </section>

      {/* Customer Form */}
      <section className="bg-white rounded-2xl border border-stone-200 p-5 shadow-xs">
        <h3 className="text-xs sm:text-sm font-extrabold text-stone-900 border-b border-stone-100 pb-3 mb-4 flex items-center justify-between">
          <span className="flex items-center gap-2">
            <User className="w-4 h-4 text-red-600" />
            <span>Data Pemesan & Pengiriman</span>
          </span>
          <span className="text-[10px] text-stone-400 font-medium">Tanda (*) wajib diisi</span>
        </h3>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Name */}
          <div>
            <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
              Nama Lengkap *
            </label>
            <div className="relative">
              <User className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                required
                value={nama}
                onChange={(e) => setNama(e.target.value)}
                placeholder="Masukkan nama lengkap Anda"
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-stone-50 border border-stone-200 focus:border-red-600 focus:bg-white focus:ring-2 focus:ring-red-100 outline-none text-xs text-stone-900 transition"
              />
            </div>
          </div>

          {/* WhatsApp */}
          <div>
            <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
              No. WhatsApp Aktif *
            </label>
            <div className="relative">
              <Phone className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="Contoh: 08123456789 atau 628123456789"
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-stone-50 border border-stone-200 focus:border-red-600 focus:bg-white focus:ring-2 focus:ring-red-100 outline-none text-xs text-stone-900 transition font-mono"
              />
            </div>
          </div>

          {/* Shipping Option */}
          <div>
            <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
              Opsi Pengiriman *
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setShippingOption('Diantar ke Alamat');
                  setAlamat('');
                }}
                className={`py-2 px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  shippingOption === 'Diantar ke Alamat'
                    ? 'bg-red-600 text-white border-red-700 shadow-xs'
                    : 'bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100'
                }`}
              >
                <Truck className="w-3.5 h-3.5" />
                <span>🚗 Diantar ke Alamat</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setShippingOption('Ambil di Outlet');
                  setAlamat('Ambil langsung di Outlet DIMSUMANYU');
                  setLocationLat(undefined);
                  setLocationLng(undefined);
                  setMapsUrl(undefined);
                  setOngkir(0);
                  setOngkirInput('0');
                }}
                className={`py-2 px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer ${
                  shippingOption === 'Ambil di Outlet'
                    ? 'bg-red-600 text-white border-red-700 shadow-xs'
                    : 'bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100'
                }`}
              >
                <span>🛍️ Ambil di Outlet</span>
              </button>
            </div>
          </div>

          {/* 📍 Titik Lokasi Peta (Google Maps) Khusus Diantar ke Alamat */}
          {shippingOption === 'Diantar ke Alamat' && (
            <div className="bg-red-50/70 border border-red-200 rounded-2xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <MapPin className="w-4 h-4 text-red-600" />
                  <span className="font-extrabold text-xs text-stone-900">
                    Titik Lokasi Peta (Google Maps)
                  </span>
                </div>

                {mapsUrl && (
                  <span className="text-[10px] font-bold text-emerald-800 bg-emerald-100 px-2 py-0.5 rounded-full border border-emerald-300 flex items-center gap-1">
                    <Check className="w-3 h-3 text-emerald-700" />
                    <span>Titik Terpasang</span>
                  </span>
                )}
              </div>

              {mapsUrl ? (
                <div className="bg-white p-3 rounded-xl border border-red-200 space-y-2 text-xs">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                    <span className="text-[11px] font-mono font-bold text-stone-700">
                      📍 {locationLat?.toFixed(6)}, {locationLng?.toFixed(6)}
                    </span>
                    <a
                      href={mapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-red-600 hover:text-red-700 transition"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>Cek di Google Maps ↗</span>
                    </a>
                  </div>

                  <div className="flex items-center gap-2 pt-1 border-t border-stone-100">
                    <button
                      type="button"
                      onClick={() => setShowMapModal(true)}
                      className="flex-1 bg-stone-100 hover:bg-stone-200 text-stone-800 font-bold py-1.5 px-3 rounded-lg text-xs transition cursor-pointer"
                    >
                      Ubah Titik Lokasi Peta
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLocationLat(undefined);
                        setLocationLng(undefined);
                        setMapsUrl(undefined);
                      }}
                      className="text-stone-400 hover:text-red-600 font-bold px-2 py-1.5 text-xs transition cursor-pointer"
                    >
                      Hapus
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <p className="text-[11px] text-stone-600 leading-relaxed">
                    Pasang pin lokasi rumah Anda pada peta. Link Google Maps otomatis dikirimkan ke WhatsApp penjual agar kurir langsung menuju ke depan rumah Anda tanpa tersasar.
                  </p>

                  <button
                    type="button"
                    onClick={() => setShowMapModal(true)}
                    className="w-full bg-red-600 hover:bg-red-700 active:scale-95 text-white font-extrabold text-xs py-2.5 px-3 rounded-xl transition flex items-center justify-center gap-2 shadow-xs cursor-pointer"
                  >
                    <MapPin className="w-4 h-4" />
                    <span>📍 Buka Peta &amp; Pilih Titik Pengantaran</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Address / Pickup Notes */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider">
                {shippingOption === 'Ambil di Outlet' ? 'Lokasi Pengambilan *' : 'Detail Alamat & Patokan Rumah *'}
              </label>
              {shippingOption === 'Ambil di Outlet' && (
                <span className="text-[10px] text-emerald-700 font-bold bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                  ✓ Terisi otomatis
                </span>
              )}
            </div>
            <div className="relative">
              <MapPin className="w-4 h-4 text-stone-400 absolute left-3 top-3" />
              <textarea
                rows={2}
                required
                value={alamat}
                onChange={(e) => setAlamat(e.target.value)}
                placeholder={
                  shippingOption === 'Ambil di Outlet'
                    ? 'Contoh: Diambil sekitar jam 16:30 sore'
                    : 'Contoh: Jl. Ahmad Yani No. 12, RT 03/RW 02 (Pagar hitam samping minimarket)'
                }
                className="w-full pl-9 pr-3 py-2 rounded-xl bg-stone-50 border border-stone-200 focus:border-red-600 focus:bg-white focus:ring-2 focus:ring-red-100 outline-none text-xs text-stone-900 transition resize-none"
              />
            </div>
          </div>

          {/* 🛵 Ongkos Kirim (Konfirmasi Penjual) - Khusus Diantar ke Alamat */}
          {shippingOption === 'Diantar ke Alamat' && (
            <div className="bg-amber-50/80 border border-amber-300 rounded-2xl p-4 space-y-3 shadow-xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Truck className="w-4 h-4 text-amber-700" />
                  <span className="font-extrabold text-xs text-stone-900">
                    Ongkos Kirim Pengantaran
                  </span>
                </div>
                {effectiveOngkir > 0 ? (
                  <span className="text-[10px] font-black text-amber-900 bg-amber-200/80 px-2.5 py-0.5 rounded-full border border-amber-300">
                    + {formatRupiah(effectiveOngkir)}
                  </span>
                ) : (
                  <span className="text-[10px] font-bold text-stone-700 bg-stone-100 px-2.5 py-0.5 rounded-full border border-stone-200">
                    Rp 0
                  </span>
                )}
              </div>

              {/* Notice Banner */}
              <div className="bg-amber-100/70 border border-amber-200 rounded-xl p-3 flex items-start gap-2.5">
                <Info className="w-4 h-4 text-amber-800 shrink-0 mt-0.5" />
                <div className="text-[11px] text-amber-950 leading-relaxed space-y-1">
                  <p className="font-bold">
                    Pastikan nominal ongkos kirim sudah dikonfirmasikan / didiskusikan dengan penjual terlebih dahulu.
                  </p>
                  <p className="text-[10.5px] text-amber-900">
                    Belum tahu ongkir ke lokasi Anda? Klik tombol di bawah untuk bertanya langsung ke WhatsApp penjual.
                  </p>
                </div>
              </div>

              {/* Action Button: Tanya Ongkir via WhatsApp */}
              <button
                type="button"
                onClick={handleAskOngkirWa}
                className="w-full bg-emerald-600 hover:bg-emerald-700 active:scale-98 text-white font-bold py-2.5 px-3 rounded-xl text-xs flex items-center justify-center gap-2 transition shadow-xs cursor-pointer"
              >
                <MessageCircle className="w-4 h-4" />
                <span>💬 Tanya Ongkir ke Penjual via WhatsApp</span>
              </button>

              {/* Input Nominal Ongkir */}
              <div className="pt-1 space-y-1.5">
                <label className="block text-[11px] font-bold text-stone-800">
                  Nominal Ongkir yang Disepakati (Rp) *
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-black text-stone-500">
                    Rp
                  </span>
                  <input
                    type="number"
                    min="0"
                    step="1000"
                    value={ongkirInput}
                    onChange={(e) => handleOngkirChange(e.target.value)}
                    placeholder="Contoh: 15000 (atau 0 jika gratis/sesuai kesepakatan)"
                    className="w-full pl-9 pr-3 py-2 rounded-xl bg-white border border-amber-300 focus:border-amber-600 focus:ring-2 focus:ring-amber-200 outline-none text-xs text-stone-900 font-mono font-bold transition"
                  />
                </div>
                <p className="text-[10px] text-stone-500 leading-normal">
                  * Masukkan nominal ongkir yang telah dikonfirmasikan (misal: 10000, 15000, atau 20000). Jika ongkos kirim gratis atau 0, masukkan angka <b>0</b>.
                </p>

                {/* Quick Selection Chips */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  <span className="text-[10px] font-bold text-stone-500">Pilihan Cepat:</span>
                  <button
                    type="button"
                    onClick={() => handleSelectPresetOngkir(0)}
                    className={`text-[10px] font-bold px-2.5 py-1 rounded-lg border transition cursor-pointer ${
                      effectiveOngkir === 0
                        ? 'bg-amber-700 text-white border-amber-800 shadow-xs'
                        : 'bg-white text-stone-700 border-stone-200 hover:bg-stone-50'
                    }`}
                  >
                    Rp 0
                  </button>
                  {[10000, 15000, 20000, 25000].map((val) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => handleSelectPresetOngkir(val)}
                      className={`text-[10px] font-bold px-2.5 py-1 rounded-lg border transition cursor-pointer ${
                        effectiveOngkir === val
                          ? 'bg-amber-700 text-white border-amber-800 shadow-xs'
                          : 'bg-white text-stone-700 border-stone-200 hover:bg-stone-50'
                      }`}
                    >
                      {formatRupiah(val)}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Payment Method */}
          <div>
            <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
              Metode Pembayaran *
            </label>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setMetodeBayar('QRIS')}
                className={`py-2 px-2 rounded-xl border text-[11px] font-bold flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
                  metodeBayar === 'QRIS'
                    ? 'bg-red-50 text-red-700 border-red-400 ring-2 ring-red-100 font-extrabold'
                    : 'bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100'
                }`}
              >
                <QrCode className="w-4 h-4 text-red-600" />
                <span>QRIS (All Bank)</span>
              </button>

              <button
                type="button"
                onClick={() => setMetodeBayar('Transfer Bank')}
                className={`py-2 px-2 rounded-xl border text-[11px] font-bold flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
                  metodeBayar === 'Transfer Bank'
                    ? 'bg-red-50 text-red-700 border-red-400 ring-2 ring-red-100 font-extrabold'
                    : 'bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100'
                }`}
              >
                <CreditCard className="w-4 h-4 text-red-600" />
                <span>Transfer Bank</span>
              </button>

              <button
                type="button"
                onClick={() => setMetodeBayar('Tunai (COD / Ambil di Tempat)')}
                className={`py-2 px-2 rounded-xl border text-[11px] font-bold flex flex-col items-center justify-center gap-1 transition cursor-pointer ${
                  metodeBayar === 'Tunai (COD / Ambil di Tempat)'
                    ? 'bg-red-50 text-red-700 border-red-400 ring-2 ring-red-100 font-extrabold'
                    : 'bg-stone-50 text-stone-700 border-stone-200 hover:bg-stone-100'
                }`}
              >
                <span>💵</span>
                <span>Tunai / COD</span>
              </button>
            </div>
          </div>

          {/* Payment Specific Box */}
          {metodeBayar === 'QRIS' && (
            <div className="bg-stone-50 border border-stone-200 rounded-2xl p-4 space-y-3">
              <div className="text-center">
                <div className="flex items-center justify-center gap-1.5 flex-wrap mb-1">
                  <span className="bg-red-100 text-red-700 text-[10px] font-black px-3 py-0.5 rounded-full uppercase tracking-wider inline-block border border-red-200">
                    Scan QRIS DIMSUMANYU
                  </span>
                  {dynamicQrDataUrl && (
                    <span className="bg-emerald-100 text-emerald-800 text-[10px] font-extrabold px-2.5 py-0.5 rounded-full inline-flex items-center gap-1 border border-emerald-200">
                      <Sparkles className="w-3 h-3" />
                      Nominal Otomatis
                    </span>
                  )}
                </div>
                <p className="text-xs text-stone-600">
                  Total Tagihan: <b className="text-red-600 text-sm font-black">{formatRupiah(finalTotalAmount)}</b>
                </p>
                <p className="text-[11px] text-stone-500 mt-1 max-w-sm mx-auto">
                  {dynamicQrDataUrl
                    ? 'Saat di-scan lewat m-banking / e-wallet, nominal tagihan otomatis terisi tanpa perlu ketik manual.'
                    : 'Dapat di-scan menggunakan seluruh m-banking (BCA, BRI, Mandiri, BNI, BSI) & e-wallet (GoPay, OVO, ShopeePay, Dana).'}
                </p>
              </div>

              <div className="flex flex-col items-center justify-center space-y-2">
                <div className="p-2 bg-white rounded-xl border border-stone-200 shadow-sm">
                  <img
                    src={dynamicQrDataUrl || settings.qrisImageUrl}
                    alt="QRIS DIMSUMANYU"
                    className="w-48 h-48 object-contain rounded-lg"
                    crossOrigin={dynamicQrDataUrl ? undefined : 'anonymous'}
                  />
                </div>

                <button
                  type="button"
                  onClick={handleDownloadQris}
                  className="bg-stone-800 hover:bg-stone-900 text-white text-xs font-bold py-2 px-4 rounded-xl shadow-xs flex items-center justify-center gap-1.5 transition active:scale-95 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Simpan Gambar QRIS ke Galeri</span>
                </button>
              </div>
            </div>
          )}

          {metodeBayar === 'Transfer Bank' && (
            <div className="bg-stone-50 border border-stone-200 rounded-2xl p-4 space-y-2">
              <div className="flex justify-between items-center text-xs">
                <div>
                  <p className="font-extrabold text-stone-900 text-sm">{settings.bankName}</p>
                  <p className="text-xs text-stone-600">
                    Atas Nama: <b className="text-stone-900">{settings.bankHolder}</b>
                  </p>
                  <p className="text-sm font-mono font-black text-red-600 tracking-wider mt-1">
                    {settings.bankAccount}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={handleCopyBank}
                  className="bg-red-600 hover:bg-red-700 text-white text-xs font-bold px-3 py-2 rounded-xl shadow-xs flex items-center gap-1.5 transition active:scale-95 cursor-pointer"
                >
                  {copiedBank ? <Check className="w-3.5 h-3.5 text-white" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedBank ? 'Tersalin!' : 'Salin Rekening'}</span>
                </button>
              </div>

              {copiedBank && (
                <p className="text-[11px] text-emerald-600 font-bold flex items-center gap-1">
                  <Check className="w-3 h-3" /> Nomor rekening berhasil disalin ke papan klip!
                </p>
              )}
            </div>
          )}

          {metodeBayar === 'Tunai (COD / Ambil di Tempat)' && (
            <div className="bg-stone-50 border border-stone-200 rounded-2xl p-3.5 text-xs text-stone-700">
              <p className="font-bold text-stone-900">💵 Pembayaran Tunai</p>
              <p className="text-[11px] text-stone-500 mt-0.5">
                Silakan siapkan uang pas sebesar <b className="text-red-700">{formatRupiah(finalTotalAmount)}</b> saat pesanan diantar kurir atau diambil di outlet.
              </p>
            </div>
          )}

          {/* Notes */}
          <div>
            <label className="block text-[11px] font-bold text-stone-700 uppercase tracking-wider mb-1">
              Catatan Pesanan (Opsional)
            </label>
            <input
              type="text"
              value={catatan}
              onChange={(e) => setCatatan(e.target.value)}
              placeholder="Contoh: Saus mentai dipisah, sambal diperbanyak"
              className="w-full px-3 py-2 rounded-xl bg-stone-50 border border-stone-200 focus:border-red-600 focus:bg-white focus:ring-2 focus:ring-red-100 outline-none text-xs text-stone-900 transition"
            />
          </div>

          {/* Submit Button */}
          <div className="pt-2">
            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full bg-emerald-600 hover:bg-emerald-700 active:scale-98 text-white font-black py-3.5 px-4 rounded-xl shadow-md transition flex items-center justify-center gap-2 text-xs sm:text-sm uppercase tracking-wider cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Memproses Pesanan...</span>
                </>
              ) : (
                <>
                  <Send className="w-4 h-4" />
                  <span>Buat Pesanan</span>
                </>
              )}
            </button>
          </div>
        </form>
      </section>

      {/* 🗺️ MODAL PILIH TITIK PETA (GRATIS) */}
      <LocationPickerModal
        isOpen={showMapModal}
        onClose={() => setShowMapModal(false)}
        initialLat={locationLat}
        initialLng={locationLng}
        onSelectLocation={(data) => {
          setLocationLat(data.lat);
          setLocationLng(data.lng);
          setMapsUrl(data.mapsUrl);
          if (data.addressHint && (!alamat || alamat.trim() === '')) {
            setAlamat(data.addressHint);
          }
        }}
      />
    </div>
  );
};
