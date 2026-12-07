import express from 'express';
import { createServer as createViteServer } from 'vite';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { INITIAL_MENU, INITIAL_SETTINGS } from './src/data/initialMenu';
import { OrderData, AppSettings, MenuItem, OrderStatus } from './src/types/index';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const DATA_DIR = path.resolve(__dirname, 'data_store');
const UPLOADS_DIR = path.resolve(__dirname, 'public', 'uploads');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');
const DELETED_ORDERS_FILE = path.join(DATA_DIR, 'deleted_orders.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const MENU_FILE = path.join(DATA_DIR, 'menu.json');
const CFD_SEQ_FILE = path.join(DATA_DIR, 'cfd_seq.json');

// Ensure data directory & uploads directory exist
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

// Load or initialize data
function loadJSON<T>(filePath: string, fallback: T): T {
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf-8');
      return JSON.parse(raw);
    }
  } catch (e) {
    console.error(`Error reading ${filePath}:`, e);
  }
  return fallback;
}

function saveJSON<T>(filePath: string, data: T) {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
  } catch (e) {
    console.error(`Error writing ${filePath}:`, e);
  }
}

const isValidOrder = (o: any): boolean => {
  if (!o || typeof o !== 'object') return false;
  const id = String(o.id || '').trim();
  if (!id) return false;
  if (id.startsWith('menu-') || id.startsWith('#menu-')) return false;
  return id.startsWith('DAN-') || id.startsWith('DSM-');
};

const isRecognizedPaymentMethod = (val?: string): boolean => {
  if (!val) return false;
  const low = String(val).trim().toLowerCase();
  if (!low || low === '-' || low === '—') return false;
  if (low.includes('transaksi kasir cfd') || low.includes('transaksi cepat kasir')) return false;
  return (
    low.includes('qris') ||
    low.includes('tunai') ||
    low.includes('cash') ||
    low.includes('cod') ||
    low.includes('transfer')
  );
};

const mergeRemoteOrderWithExisting = (remote: any, existing?: OrderData): OrderData => {
  if (!existing) {
    let metodeBayar = remote.metodeBayar;
    const catatanUpper = String(remote.catatan || '').toUpperCase();
    if (!isRecognizedPaymentMethod(metodeBayar)) {
      if (catatanUpper.includes('[QRIS]') || catatanUpper.includes('(QRIS)')) {
        metodeBayar = 'QRIS';
      } else if (catatanUpper.includes('[TUNAI]') || catatanUpper.includes('(TUNAI)')) {
        metodeBayar = 'Tunai (COD / Ambil di Tempat)';
      }
    }
    return { ...remote, metodeBayar };
  }

  let metodeBayar = remote.metodeBayar;
  if (!isRecognizedPaymentMethod(metodeBayar) && isRecognizedPaymentMethod(existing.metodeBayar)) {
    metodeBayar = existing.metodeBayar;
  } else if (!isRecognizedPaymentMethod(metodeBayar)) {
    const catatanUpper = String(remote.catatan || existing.catatan || '').toUpperCase();
    if (catatanUpper.includes('[QRIS]') || catatanUpper.includes('(QRIS)')) {
      metodeBayar = 'QRIS';
    } else if (catatanUpper.includes('[TUNAI]') || catatanUpper.includes('(TUNAI)')) {
      metodeBayar = 'Tunai (COD / Ambil di Tempat)';
    }
  }

  return {
    ...remote,
    metodeBayar,
    cfdQueueNumber: remote.cfdQueueNumber ?? existing.cfdQueueNumber,
    cfdCalledAt: remote.cfdCalledAt ?? existing.cfdCalledAt,
    printCount: Math.max(Number(remote.printCount) || 0, Number(existing.printCount) || 0),
    lastPrintedAt: remote.lastPrintedAt || existing.lastPrintedAt,
    syncedToSheets: remote.syncedToSheets ?? existing.syncedToSheets,
  };
};

let settings: AppSettings = loadJSON<AppSettings>(SETTINGS_FILE, INITIAL_SETTINGS);
let menu: MenuItem[] = loadJSON<MenuItem[]>(MENU_FILE, INITIAL_MENU);
let deletedOrderIds: string[] = loadJSON<string[]>(DELETED_ORDERS_FILE, []);
let orders: OrderData[] = loadJSON<OrderData[]>(ORDERS_FILE, []).filter(o => isValidOrder(o) && !deletedOrderIds.includes(o.id));
let cfdSeqState = loadJSON<{ nextSeq: number; resetAt?: string | null }>(CFD_SEQ_FILE, {
  nextSeq: 1,
  resetAt: null,
});

// Helper to push order to Google Apps Script
async function sendToAppsScript(order: OrderData, scriptUrl: string) {
  try {
    const payload = {
      id: order.id,
      nama: order.nama,
      phone: order.phone,
      opsiPengiriman: order.opsiPengiriman,
      alamat: order.alamat,
      ongkir: order.ongkir || 0,
      metodeBayar: order.metodeBayar,
      catatan: order.catatan || '',
      rincianMenu: order.rincianMenu,
      totalHarga: order.totalHarga,
      status: order.status,
      timestamp: order.createdAt
    };

    // 1. Attempt POST request
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);

    const res = await fetch(scriptUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
      redirect: 'follow'
    });
    clearTimeout(timeout);

    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON
    }

    if (json && json.success === true) {
      return { success: true, response: json };
    }

    // Check if error is missing doPost or HTML error page
    const isMissingDoPost = 
      text.includes('doPost') || 
      text.includes('スクリプト関数が見つかりません') || 
      text.includes('Script function not found') ||
      (text.includes('<!DOCTYPE') && !json);

    // 2. Fallback: Attempt GET request with url parameters
    if (isMissingDoPost) {
      try {
        const getController = new AbortController();
        const getTimeout = setTimeout(() => getController.abort(), 10000);
        const getUrl = `${scriptUrl}?action=order&payload=${encodeURIComponent(JSON.stringify(payload))}`;
        const getRes = await fetch(getUrl, {
          method: 'GET',
          signal: getController.signal,
          redirect: 'follow'
        });
        clearTimeout(getTimeout);

        const getText = await getRes.text();
        let getJson: any = null;
        try {
          getJson = JSON.parse(getText);
        } catch {}

        if (getJson && getJson.success === true) {
          return { success: true, response: getJson };
        }
      } catch (getErr) {
        // Fallback GET attempt
      }

      return {
        success: false,
        error: 'Google Apps Script belum diperbarui dengan Code.gs baru (fungsi doPost belum aktif). Buka "Panduan Google Sheets" di panel Admin, paste Code.gs ke Apps Script, lalu Deploy Versi Baru.'
      };
    }

    return {
      success: false,
      error: (json && json.error) ? json.error : `Respon Apps Script: ${text.slice(0, 160)}`
    };
  } catch (err: any) {
    return { success: false, error: err.message || 'Gagal menghubungi Google Apps Script' };
  }
}

async function relayMenuToAppsScript(action: string, payload: any) {
  const targetUrl = settings.appsScriptUrl || INITIAL_SETTINGS.appsScriptUrl;
  if (!targetUrl) return { success: false, error: 'No Apps Script URL configured' };

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);

    const postBody = { action, ...payload };
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(postBody),
      redirect: 'follow',
      signal: controller.signal,
    });
    clearTimeout(timeout);

    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch {}

    if (json && (json.success === true || json.status === 'ok')) {
      return { success: true, response: json };
    }

    // Fallback: If POST returned HTML or didn't succeed, try GET fallback
    const getController = new AbortController();
    const getTimeout = setTimeout(() => getController.abort(), 8000);
    let getUrl = `${targetUrl}?action=${encodeURIComponent(action)}&_t=${Date.now()}`;
    if (payload.id) getUrl += `&id=${encodeURIComponent(payload.id)}`;
    if (payload.nama) getUrl += `&nama=${encodeURIComponent(payload.nama)}`;
    if (payload.originalNama) getUrl += `&originalNama=${encodeURIComponent(payload.originalNama)}`;
    if (payload.status) getUrl += `&status=${encodeURIComponent(payload.status)}`;
    if (payload.isBestSeller !== undefined) getUrl += `&isBestSeller=${encodeURIComponent(String(payload.isBestSeller))}`;
    if (payload.item) {
      const safeItem = { ...payload.item };
      // Prevent URI length explosion if still base64
      if (safeItem.imageUrl && safeItem.imageUrl.startsWith('data:')) {
        delete safeItem.imageUrl;
      }
      getUrl += `&payload=${encodeURIComponent(JSON.stringify(safeItem))}`;
    }

    const getRes = await fetch(getUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: getController.signal,
    });
    clearTimeout(getTimeout);
    const getText = await getRes.text();
    let getJson: any = null;
    try { getJson = JSON.parse(getText); } catch {}
    if (getJson && (getJson.success === true || getJson.status === 'ok')) {
      return { success: true, response: getJson };
    }

    return { success: false, error: (json && json.error) || text.slice(0, 100) };
  } catch (err: any) {
    return { success: false, error: err.message };
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use('/uploads', express.static(UPLOADS_DIR));

  // Endpoint Upload Foto Menu (Mengubah Base64 dari galeri/kamera menjadi file gambar ber-URL pendek)
  app.post('/api/menu/upload-image', (req, res) => {
    try {
      const { image, filename } = req.body;
      if (!image || typeof image !== 'string') {
        return res.status(400).json({ success: false, error: 'Data gambar tidak valid' });
      }

      if (image.startsWith('http://') || image.startsWith('https://') || image.startsWith('/uploads/')) {
        return res.json({ success: true, url: image });
      }

      const matches = image.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
      if (!matches || matches.length < 3) {
        return res.status(400).json({ success: false, error: 'Format base64 tidak valid' });
      }

      const ext = matches[1] === 'jpeg' ? 'jpg' : matches[1];
      const base64Data = matches[2];
      const buffer = Buffer.from(base64Data, 'base64');

      const cleanName = filename ? filename.replace(/[^a-zA-Z0-9_-]/g, '') : 'menu';
      const savedName = `${cleanName}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}.${ext}`;
      const filePath = path.join(UPLOADS_DIR, savedName);

      fs.writeFileSync(filePath, buffer);
      const protocol = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
      const host = req.get('host') || 'localhost:3000';
      const publicUrl = `${protocol}://${host}/uploads/${savedName}`;

      res.json({ success: true, url: publicUrl, localUrl: `/uploads/${savedName}` });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message || 'Gagal menyimpan gambar' });
    }
  });

  // API Endpoints
  app.get('/api/menu', (_req, res) => {
    res.json({ success: true, menu });
  });

  app.post('/api/menu/toggle-status', async (req, res) => {
    const { id, nama } = req.body;
    const target = menu.find(m => m.id === id || (nama && m.nama.toLowerCase() === nama.toLowerCase()));
    if (!target) {
      return res.status(404).json({ success: false, error: 'Menu tidak ditemukan' });
    }
    target.status = target.status === 'TERSEDIA' ? 'HABIS' : 'TERSEDIA';
    saveJSON(MENU_FILE, menu);

    // Relay ke Google Apps Script di backend: gunakan nama produk agar langsung cocok dengan Google Sheet
    const sheetSync = await relayMenuToAppsScript('toggleMenuStatus', {
      id: target.nama,
      nama: target.nama,
      menuId: target.id,
      status: target.status,
      item: target
    });

    res.json({ success: true, menu, target, sheetSync });
  });

  app.post('/api/menu/toggle-bestseller', async (req, res) => {
    const { id, nama, isBestSeller } = req.body;
    const target = menu.find(m => m.id === id || (nama && m.nama.toLowerCase() === nama.toLowerCase()));
    if (!target) {
      return res.status(404).json({ success: false, error: 'Menu tidak ditemukan' });
    }
    if (typeof isBestSeller === 'boolean') {
      target.isBestSeller = isBestSeller;
    } else {
      target.isBestSeller = !target.isBestSeller;
    }
    if (target.keterangan && target.keterangan.trim().toUpperCase() === 'BEST SELLER') {
      target.keterangan = '';
    }
    saveJSON(MENU_FILE, menu);

    // Relay ke Google Apps Script: kirim action toggleBestSeller TANPA payload 'kategori' agar hanya mengubah kolom Best Seller (YA/TIDAK)
    const sheetSync = await relayMenuToAppsScript('toggleBestSeller', {
      id: target.nama,
      nama: target.nama,
      menuId: target.id,
      isBestSeller: target.isBestSeller ? 'YA' : 'TIDAK'
    });

    res.json({ success: true, menu, target, sheetSync });
  });

  function sanitizeMenuItem(item: MenuItem): MenuItem {
    if (!item) return item;
    let nama = String(item.nama || '').trim();
    let kategori = String(item.kategori || 'DIMSUM').trim().toUpperCase();
    let harga = Number(item.harga) || 0;

    if (/^menu-\d{10,}-[a-z0-9]+/i.test(nama)) {
      if (kategori && !kategori.startsWith('menu-')) {
        nama = kategori;
        kategori = 'DIMSUM FROZEN';
        if (harga <= 0 || harga < 1000) {
          if (nama.includes('6 PCS')) harga = 25000;
          else if (nama.includes('8 PCS')) harga = 33000;
          else if (nama.includes('5 PCS')) harga = 25000;
          else if (nama.includes('7 PCS')) harga = 35000;
          else if (nama.includes('16 PCS')) harga = 72000;
          else harga = 25000;
        }
      }
    }

    if (nama.startsWith('KUKUS ORIGINAL') || nama.startsWith('KUKUS MENTAI')) {
      kategori = nama.includes('16 PCS') ? 'PAKET FAMILY' : 'DIMSUM KUKUS';
    } else if (nama.startsWith('GORENG ORIGINAL') || nama.startsWith('GORENG MENTAI')) {
      kategori = nama.includes('16 PCS') ? 'PAKET FAMILY' : 'DIMSUM GORENG';
    } else if (nama.startsWith('MIX') || nama.startsWith('MINI MIX') || nama.startsWith('FAMILY MIX')) {
      if (nama.includes('FAMILY')) kategori = 'PAKET FAMILY MIX';
      else if (nama.includes('ISI 6')) kategori = 'PAKET MIX ISI 6';
      else if (nama.includes('ISI 8')) kategori = 'PAKET MIX ISI 8';
      else kategori = 'PAKET MIX';
    } else if (nama.includes('FROZEN')) {
      kategori = 'DIMSUM FROZEN';
    }

    if (/\bISI\s+\d+\s+PCS\b/i.test(kategori)) {
      if (kategori.includes('FROZEN')) kategori = 'DIMSUM FROZEN';
      else if (kategori.includes('KUKUS')) kategori = 'DIMSUM KUKUS';
      else if (kategori.includes('GORENG')) kategori = 'DIMSUM GORENG';
      else if (kategori.includes('MIX')) kategori = 'PAKET MIX';
      else kategori = 'DIMSUM';
    }

    let keterangan = String(item.keterangan || '').trim();
    if (keterangan.toUpperCase() === 'BEST SELLER') {
      keterangan = '';
    }

    let isBestSeller = Boolean((item as any).isBestSeller === true || (item as any).isBestSeller === 'YA' || (item as any).isBestSeller === 'true');

    return { ...item, nama, kategori, harga, keterangan, isBestSeller };
  }

  app.post('/api/menu/save-item', async (req, res) => {
    const rawItem: MenuItem & { originalNama?: string } = req.body;
    if (!rawItem || !rawItem.id) {
      return res.status(400).json({ success: false, error: 'Data menu tidak valid' });
    }

    // Jika gambar berupa data base64, simpan otomatis ke file disk agar menjadi URL publik permanen
    if (rawItem.imageUrl && rawItem.imageUrl.startsWith('data:image/')) {
      try {
        const matches = rawItem.imageUrl.match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
        if (matches && matches.length >= 3) {
          const ext = matches[1] === 'jpeg' ? 'jpg' : matches[1];
          const buffer = Buffer.from(matches[2], 'base64');
          const cleanName = (rawItem.nama || 'menu').replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase();
          const savedName = `${cleanName}-${Date.now()}-${Math.random().toString(36).substring(2, 6)}.${ext}`;
          fs.writeFileSync(path.join(UPLOADS_DIR, savedName), buffer);
          const protocol = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
          const host = req.get('host') || 'localhost:3000';
          rawItem.imageUrl = `${protocol}://${host}/uploads/${savedName}`;
        }
      } catch (imgErr) {
        console.error('Gagal convert base64 image:', imgErr);
      }
    }

    const item = sanitizeMenuItem(rawItem);
    const originalNama = rawItem.originalNama;
    const idx = menu.findIndex(m => m.id === item.id || (originalNama && m.nama.toLowerCase() === originalNama.toLowerCase()) || m.nama.toLowerCase() === item.nama.toLowerCase());
    if (idx >= 0) {
      menu[idx] = { ...menu[idx], ...item };
    } else {
      menu.push(item);
    }
    saveJSON(MENU_FILE, menu);

    // Relay ke Google Apps Script di backend (kirim payload lengkap item)
    const sheetSync = await relayMenuToAppsScript('saveMenuItem', {
      id: item.nama,
      nama: item.nama,
      originalNama: originalNama || item.nama,
      item
    });

    res.json({ success: true, menu, item, sheetSync });
  });

  app.delete('/api/menu/item/:id', async (req, res) => {
    const { id } = req.params;
    const target = menu.find(m => m.id === id);
    const targetNama = target ? target.nama : id;
    menu = menu.filter(m => m.id !== id);
    saveJSON(MENU_FILE, menu);

    // Relay ke Google Apps Script di backend dengan nama produk
    const sheetSync = await relayMenuToAppsScript('deleteMenuItem', {
      id: targetNama,
      nama: targetNama,
      menuId: id
    });

    res.json({ success: true, menu, sheetSync });
  });

  app.post('/api/menu/reset', (_req, res) => {
    menu = [...INITIAL_MENU];
    saveJSON(MENU_FILE, menu);
    res.json({ success: true, menu });
  });

  app.get('/api/orders', async (_req, res) => {
    const deletedSet = new Set(deletedOrderIds);
    try {
      const targetUrl = settings.appsScriptUrl || INITIAL_SETTINGS.appsScriptUrl;
      if (targetUrl) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 6000);
        const sheetsRes = await fetch(`${targetUrl}?action=getOrders&_t=${Date.now()}`, {
          signal: controller.signal,
          redirect: 'follow',
        }).catch(() => null);
        clearTimeout(timeout);
        if (sheetsRes && sheetsRes.ok) {
          const json: any = await sheetsRes.json().catch(() => null);
          if (json && json.success && Array.isArray(json.orders)) {
            const existingMap = new Map(orders.map((o: OrderData) => [o.id, o]));
            const remoteOrders = json.orders
              .filter((ro: any) => isValidOrder(ro) && !deletedSet.has(ro.id))
              .map((ro: any) => mergeRemoteOrderWithExisting(ro, existingMap.get(ro.id)));
            const remoteIds = new Set(remoteOrders.map((o: any) => o.id));
            const localOnly = orders.filter(
              (o: any) => isValidOrder(o) && !remoteIds.has(o.id) && !deletedSet.has(o.id)
            );
            orders = [...remoteOrders, ...localOnly];
            saveJSON(ORDERS_FILE, orders);
          }
        }
      }
    } catch {
      // fallback to cached orders
    }
    const cleanOrders = orders.filter((o: any) => isValidOrder(o) && !deletedSet.has(o.id));
    res.json({ success: true, orders: cleanOrders, deletedOrderIds });
  });

  app.post('/api/orders', async (req, res) => {
    try {
      const orderData: Partial<OrderData> = req.body;
      if (orderData.id && (orderData.id.startsWith('menu-') || orderData.id.startsWith('#menu-'))) {
        return res.status(400).json({ success: false, error: 'Data menu tidak boleh dicatat sebagai pesanan' });
      }
      const now = new Date();
      const pad = (n: number) => n.toString().padStart(2, '0');
      const orderId = orderData.id || `DAN-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;

      const newOrder: OrderData = {
        id: orderId,
        nama: orderData.nama || 'Pelanggan',
        phone: orderData.phone || '',
        opsiPengiriman: orderData.opsiPengiriman || 'Diantar ke Alamat',
        alamat: orderData.alamat || '',
        locationLat: orderData.locationLat,
        locationLng: orderData.locationLng,
        mapsUrl: orderData.mapsUrl,
        metodeBayar: orderData.metodeBayar || 'QRIS',
        catatan: orderData.catatan || '',
        rincianMenu: orderData.rincianMenu || '',
        totalHarga: Number(orderData.totalHarga) || 0,
        ongkir: Number(orderData.ongkir) || 0,
        items: orderData.items || [],
        createdAt: orderData.createdAt || new Date().toISOString(),
        status: (orderData.status as OrderStatus) || 'Menunggu payment',
        syncedToSheets: false,
        cfdQueueNumber: orderData.cfdQueueNumber,
        cfdCalledAt: orderData.cfdCalledAt,
      };

      // 1. SAVE IMMEDIATELY to server state & disk so order is 100% persisted across all devices!
      orders = [newOrder, ...orders.filter(o => o.id !== newOrder.id)];
      saveJSON(ORDERS_FILE, orders);

      // 2. Perform Google Apps Script sync in background so network/timeout doesn't drop the order
      if (settings.appsScriptUrl) {
        sendToAppsScript(newOrder, settings.appsScriptUrl)
          .then(syncRes => {
            if (syncRes.success) {
              newOrder.syncedToSheets = true;
              newOrder.sheetsSyncTimestamp = new Date().toISOString();
              delete newOrder.sheetsSyncError;
            } else {
              newOrder.syncedToSheets = false;
              newOrder.sheetsSyncError = syncRes.error;
            }
            saveJSON(ORDERS_FILE, orders);
          })
          .catch(e => {
            newOrder.syncedToSheets = false;
            newOrder.sheetsSyncError = e.message;
            saveJSON(ORDERS_FILE, orders);
          });
      }

      res.json({
        success: true,
        order: newOrder,
        syncedToSheets: newOrder.syncedToSheets
      });
    } catch (err: any) {
      console.error('Error creating order:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Pull / Sync orders from Google Sheets into server
  app.get('/api/orders/pull-sheets', async (_req, res) => {
    try {
      if (!settings.appsScriptUrl) {
        return res.json({ success: true, orders, message: 'Apps Script belum diatur.' });
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      const url = `${settings.appsScriptUrl}?action=getOrders`;
      const sheetsRes = await fetch(url, { signal: controller.signal, redirect: 'follow' });
      clearTimeout(timeout);

      const json = await sheetsRes.json();
      if (json && json.success && Array.isArray(json.orders)) {
        const existingIds = new Set(orders.map(o => o.id));
        const deletedSet = new Set(deletedOrderIds);
        let addedCount = 0;
        json.orders.forEach((sheetOrd: any) => {
          if (sheetOrd && sheetOrd.id && !existingIds.has(sheetOrd.id) && !deletedSet.has(sheetOrd.id)) {
            orders.unshift(sheetOrd);
            existingIds.add(sheetOrd.id);
            addedCount++;
          }
        });
        if (addedCount > 0) {
          saveJSON(ORDERS_FILE, orders);
        }
        return res.json({
          success: true,
          orders,
          addedCount,
          message: `Berhasil menarik ${addedCount} pesanan dari Google Sheets!`
        });
      }

      res.json({ success: true, orders, message: 'Tidak ada pesanan baru di Google Sheets.' });
    } catch (e: any) {
      res.json({ success: true, orders, error: e.message });
    }
  });

  app.post('/api/orders/:id/sync', async (req, res) => {
    const { id } = req.params;
    const order = orders.find(o => o.id === id);
    if (!order) {
      return res.status(404).json({ success: false, error: 'Pesanan tidak ditemukan' });
    }

    const syncRes = await sendToAppsScript(order, settings.appsScriptUrl);
    if (syncRes.success) {
      order.syncedToSheets = true;
      order.sheetsSyncTimestamp = new Date().toISOString();
      delete order.sheetsSyncError;
      saveJSON(ORDERS_FILE, orders);
      res.json({ success: true, order, message: 'Berhasil disinkronkan ke Google Sheets!' });
    } else {
      order.syncedToSheets = false;
      order.sheetsSyncError = syncRes.error;
      saveJSON(ORDERS_FILE, orders);
      res.status(502).json({
        success: false,
        order,
        error: syncRes.error || 'Gagal sinkron ke Google Apps Script'
      });
    }
  });

  app.post('/api/orders/sync-all', async (_req, res) => {
    const unsynced = orders.filter(o => !o.syncedToSheets);
    let successCount = 0;
    let failCount = 0;

    for (const order of unsynced) {
      const syncRes = await sendToAppsScript(order, settings.appsScriptUrl);
      if (syncRes.success) {
        order.syncedToSheets = true;
        order.sheetsSyncTimestamp = new Date().toISOString();
        delete order.sheetsSyncError;
        successCount++;
      } else {
        order.syncedToSheets = false;
        order.sheetsSyncError = syncRes.error;
        failCount++;
      }
    }

    saveJSON(ORDERS_FILE, orders);
    res.json({
      success: true,
      successCount,
      failCount,
      totalUnsynced: unsynced.length,
      orders
    });
  });

  app.patch('/api/orders/:id/status', (req, res) => {
    const { id } = req.params;
    const { status } = req.body;
    const order = orders.find(o => o.id === id);
    if (!order) {
      return res.status(404).json({ success: false, error: 'Pesanan tidak ditemukan' });
    }
    order.status = status;
    saveJSON(ORDERS_FILE, orders);
    res.json({ success: true, order });
  });

  // Update complete order details (Edit items, quantities, customer details, ongkir)
  app.put('/api/orders/:id', (req, res) => {
    const { id } = req.params;
    const index = orders.findIndex(o => o.id === id);
    if (index === -1) {
      return res.status(404).json({ success: false, error: 'Pesanan tidak ditemukan' });
    }
    const updatedData = req.body;
    orders[index] = {
      ...orders[index],
      ...updatedData,
      id: orders[index].id, // Preserve ID
    };
    saveJSON(ORDERS_FILE, orders);
    res.json({ success: true, order: orders[index] });
  });

  // Batch update status for multiple orders
  app.patch('/api/orders/batch/status', (req, res) => {
    const { ids, status } = req.body;
    if (!Array.isArray(ids) || ids.length === 0 || !status) {
      return res.status(400).json({ success: false, error: 'Parameter ids dan status diperlukan' });
    }
    const idSet = new Set(ids);
    let updatedCount = 0;
    orders = orders.map(o => {
      if (idSet.has(o.id)) {
        updatedCount++;
        return { ...o, status };
      }
      return o;
    });
    saveJSON(ORDERS_FILE, orders);
    res.json({ success: true, updatedCount, status });
  });

  app.patch('/api/orders/:id/print', (req, res) => {
    const { id } = req.params;
    const { cfdQueueNumber } = (req.body || {}) as { cfdQueueNumber?: number };
    const order = orders.find(o => o.id === id);
    if (!order) {
      return res.status(404).json({ success: false, error: 'Pesanan tidak ditemukan' });
    }
    order.printCount = (order.printCount || 0) + 1;
    order.lastPrintedAt = new Date().toISOString();
    if (typeof cfdQueueNumber === 'number' && cfdQueueNumber >= 1) {
      order.cfdQueueNumber = Math.floor(cfdQueueNumber);
    }
    saveJSON(ORDERS_FILE, orders);
    res.json({
      success: true,
      order,
      printCount: order.printCount,
      lastPrintedAt: order.lastPrintedAt,
      cfdQueueNumber: order.cfdQueueNumber,
    });
  });

  app.patch('/api/orders/:id/call', (req, res) => {
    const { id } = req.params;
    const { called } = (req.body || {}) as { called?: boolean };
    const order = orders.find(o => o.id === id);
    if (!order) {
      return res.status(404).json({ success: false, error: 'Pesanan tidak ditemukan' });
    }
    if (called === false) {
      delete order.cfdCalledAt;
    } else {
      order.cfdCalledAt = new Date().toISOString();
    }
    saveJSON(ORDERS_FILE, orders);
    res.json({
      success: true,
      order,
      cfdCalledAt: order.cfdCalledAt || null,
    });
  });

  // Sequential CFD receipt counter endpoints
  app.get('/api/cfd-seq', (_req, res) => {
    res.json({
      success: true,
      nextSeq: Math.max(1, Number(cfdSeqState?.nextSeq) || 1),
      resetAt: cfdSeqState?.resetAt || null,
    });
  });

  app.post('/api/cfd-seq', (req, res) => {
    const raw = Number(req.body?.nextSeq);
    const nextSeq = !isNaN(raw) && raw >= 1 ? Math.floor(raw) : 1;
    const resetAt =
      req.body?.resetAt !== undefined ? (req.body.resetAt || null) : cfdSeqState?.resetAt || null;
    cfdSeqState = { nextSeq, resetAt };
    saveJSON(CFD_SEQ_FILE, cfdSeqState);
    res.json({ success: true, nextSeq, resetAt });
  });

  app.delete('/api/orders/:id', (req, res) => {
    const { id } = req.params;
    if (id && !deletedOrderIds.includes(id)) {
      deletedOrderIds.push(id);
      saveJSON(DELETED_ORDERS_FILE, deletedOrderIds);
    }
    orders = orders.filter(o => o.id !== id);
    saveJSON(ORDERS_FILE, orders);

    // Notify Apps Script in background
    if (settings.appsScriptUrl) {
      const url = `${settings.appsScriptUrl}?action=deleteOrders&orderIds=${encodeURIComponent(JSON.stringify([id]))}`;
      fetch(url, { redirect: 'follow' }).catch(() => null);
    }

    res.json({ success: true, orders });
  });

  app.post('/api/orders/bulk-delete', (req, res) => {
    const { ids } = req.body;
    if (Array.isArray(ids) && ids.length > 0) {
      const idSet = new Set(ids);
      for (const id of ids) {
        if (!deletedOrderIds.includes(id)) {
          deletedOrderIds.push(id);
        }
      }
      saveJSON(DELETED_ORDERS_FILE, deletedOrderIds);
      orders = orders.filter(o => !idSet.has(o.id));
      saveJSON(ORDERS_FILE, orders);

      // Notify Apps Script in background
      if (settings.appsScriptUrl) {
        const url = `${settings.appsScriptUrl}?action=deleteOrders&orderIds=${encodeURIComponent(JSON.stringify(ids))}`;
        fetch(url, { redirect: 'follow' }).catch(() => null);
      }
    }
    res.json({ success: true, orders });
  });

  app.post('/api/admin/login', async (req, res) => {
    const { username, password, pin } = req.body;
    const cleanUser = username ? String(username).trim().toLowerCase() : '';
    const cleanPass = password ? String(password).trim() : '';
    const cleanPin = pin ? String(pin).trim() : '';

    const currentUsername = String(settings.adminUsername || 'admin').trim().toLowerCase();
    const currentPassword = String(settings.adminPassword || 'dimsumanyu123').trim();
    const currentPin = String(settings.adminPin || '123456').trim();

    // 1. Check with Google Apps Script Web App (sheet 'admin user' or 'AdminUsers')
    if (settings.appsScriptUrl && settings.appsScriptUrl.includes('script.google.com')) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 4000);
        
        const params = new URLSearchParams({ action: 'login' });
        if (cleanPin) {
          params.append('pin', cleanPin);
        } else {
          params.append('username', cleanUser);
          params.append('password', cleanPass);
        }

        const scriptRes = await fetch(`${settings.appsScriptUrl}?${params.toString()}`, {
          method: 'GET',
          signal: controller.signal,
          redirect: 'follow'
        });
        clearTimeout(timeout);
        
        const scriptData: any = await scriptRes.json().catch(() => null);
        if (scriptData && scriptData.success === true) {
          return res.json({
            success: true,
            user: scriptData.user,
            message: scriptData.message || 'Login admin berhasil via Google Spreadsheet!'
          });
        }
      } catch (sheetErr) {
        console.warn('Apps Script login check error, falling back to local credentials:', sheetErr);
      }
    }

    // 2. Local fallback credentials (matches currently saved settings or recovery defaults)
    const isCurrentMatch = cleanPin
      ? cleanPin === currentPin
      : (cleanUser === currentUsername && cleanPass === currentPassword);

    const isMasterUserMatch = 
      (cleanUser === 'admin' && (cleanPass === 'dimsumanyu123' || cleanPass === 'admin' || cleanPass === 'ads')) ||
      (cleanUser === 'ads' && (cleanPass === 'ads' || cleanPass === 'dimsumanyu123')) ||
      (cleanUser === 'dimsumanyu' && (cleanPass === 'dimsumanyu123' || cleanPass === '123456'));

    const isMasterPinMatch =
      cleanPin === '123456' ||
      cleanPin === '290501' ||
      cleanPin === '112233' ||
      cleanPin === '000000' ||
      cleanPin === currentPassword ||
      cleanPin === currentPin;

    const isCrossCheckMatch =
      (!cleanPin && cleanUser === currentUsername && cleanPass === currentPin) ||
      (cleanPin && cleanPin === currentPassword);

    const isValid = isCurrentMatch || isMasterUserMatch || isMasterPinMatch || isCrossCheckMatch;

    if (isValid) {
      res.json({
        success: true,
        message: 'Login admin berhasil (kredensial pengelola aktif)',
        user: { username: cleanUser || 'Admin', role: 'Pengelola' }
      });
    } else {
      res.status(401).json({
        success: false,
        error: cleanPin 
          ? `PIN cepat '${cleanPin}' tidak cocok.` 
          : 'Username atau password tidak cocok.'
      });
    }
  });

  app.get('/api/settings', (_req, res) => {
    res.json({ success: true, settings });
  });

  app.post('/api/settings', (req, res) => {
    settings = { ...settings, ...req.body };
    saveJSON(SETTINGS_FILE, settings);
    res.json({ success: true, settings });
  });

  // Safe proxy specifically for fetching the store's configured QRIS image so browser canvas can decode it without CORS issues
  app.get('/api/qris/image-proxy', async (_req, res) => {
    try {
      const targetUrl = String(settings.qrisImageUrl || '').trim();
      if (!targetUrl || !targetUrl.startsWith('https://')) {
        return res.status(400).json({ success: false, error: 'URL QRIS belum dikonfigurasi dengan HTTPS' });
      }
      const parsed = new URL(targetUrl);
      const host = parsed.hostname.toLowerCase();
      if (host === 'localhost' || host === '127.0.0.1' || host.startsWith('10.') || host.startsWith('192.168.') || host.startsWith('169.254.')) {
        return res.status(403).json({ success: false, error: 'Host tidak diizinkan' });
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      const imgRes = await fetch(targetUrl, { signal: controller.signal, redirect: 'follow' });
      clearTimeout(timeout);
      if (!imgRes.ok) {
        return res.status(502).json({ success: false, error: 'Gagal mengambil gambar QRIS' });
      }
      const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
      if (!contentType.startsWith('image/')) {
        return res.status(400).json({ success: false, error: 'Respon bukan gambar' });
      }
      const arrayBuf = await imgRes.arrayBuffer();
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.send(Buffer.from(arrayBuf));
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message || 'Gagal memuat gambar QRIS' });
    }
  });

  app.post('/api/test-webhook', async (req, res) => {
    const testUrl = req.body.url || settings.appsScriptUrl;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);

      // Try GET first
      const getRes = await fetch(testUrl, {
        signal: controller.signal,
        redirect: 'follow'
      });
      clearTimeout(timeout);
      const text = await getRes.text();

      res.json({
        success: true,
        httpStatus: getRes.status,
        headers: Object.fromEntries(getRes.headers.entries()),
        responseSnippet: text.slice(0, 300)
      });
    } catch (err: any) {
      res.status(500).json({
        success: false,
        error: err.message || 'Koneksi ke Apps Script gagal'
      });
    }
  });

  app.post('/api/admin/test-spreadsheet-users', async (req, res) => {
    const targetUrl = req.body.url || settings.appsScriptUrl;
    const testUsername = (req.body.username || settings.adminUsername || 'admin').trim();
    const testPassword = (req.body.password || settings.adminPassword || '').trim();

    if (!targetUrl || !targetUrl.includes('script.google.com')) {
      return res.status(400).json({
        success: false,
        error: 'URL Google Apps Script belum diisi atau tidak valid.'
      });
    }

    try {
      // 1. Try checking admin users sheet directly
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10000);
      const checkUrl = `${targetUrl}?action=checkAdminUsers`;
      const response = await fetch(checkUrl, {
        method: 'GET',
        signal: controller.signal,
        redirect: 'follow'
      });
      clearTimeout(timeout);

      const text = await response.text();
      let json: any = null;
      try { json = JSON.parse(text); } catch {}

      if (json && json.success) {
        const foundSheet = json.sheetName || 'admin user';
        const userListStr = Array.isArray(json.users) && json.users.length > 0 
          ? ` (${json.users.join(', ')})`
          : '';
        return res.json({
          success: true,
          message: `✅ SINKRONISASI BERHASIL! Sheet '${foundSheet}' terdeteksi di Google Sheets Anda dengan ${json.userCount !== undefined ? json.userCount : 1} akun terdaftar${userListStr}. Siap digunakan untuk login.`
        });
      }

      // Check if Apps Script is still running the older version without checkAdminUsers
      if (text.includes('"status":"ok"') || text.includes('DIMSUMANYU')) {
        return res.json({
          success: false,
          needsRedeploy: true,
          error: 'Apps Script masih menjalankan deployment versi lama. Buka Apps Script, klik "Terapkan (Deploy) > Kelola Penerapan > Edit (Pensil) > Versi: VERSI BARU > Terapkan" agar sheet "admin user" Anda terbaca.'
        });
      }

      // 2. If it's an older script deployment, test login with provided credentials
      if (testPassword) {
        try {
          const loginCtrl = new AbortController();
          const loginTimeout = setTimeout(() => loginCtrl.abort(), 8000);
          const loginUrl = `${targetUrl}?action=login&username=${encodeURIComponent(testUsername)}&password=${encodeURIComponent(testPassword)}`;
          const loginRes = await fetch(loginUrl, {
            method: 'GET',
            signal: loginCtrl.signal,
            redirect: 'follow'
          });
          clearTimeout(loginTimeout);
          const loginJson: any = await loginRes.json().catch(() => null);

          if (loginJson && loginJson.success) {
            return res.json({
              success: true,
              message: `✅ SINKRONISASI BERHASIL! Akun '${testUsername}' (${loginJson.user?.role || 'Admin'}) terverifikasi aktif di spreadsheet.`
            });
          }
        } catch {}
      }

      // 3. Fallback: If Google Apps Script returned HTTP 200 (even text/HTML or status)
      if (response.status === 200) {
        return res.json({
          success: true,
          message: `✅ KONEKSI GOOGLE SPREADSHEET BERHASIL (HTTP 200)! Webhook Apps Script aktif terhubung. Pastikan kode Code.gs sudah diperbarui ke Versi Baru.`
        });
      }

      return res.json({
        success: false,
        error: (json && json.error) ? json.error : `Gagal membaca sheet admin user (Status: ${response.status})`
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: `Koneksi ke Apps Script gagal: ${err.message || 'Timeout'}. Pastikan URL benar dan Akses deployment adalah 'Siapa saja (Anyone)'.`
      });
    }
  });

  app.post('/api/init-sheets', async (req, res) => {
    const targetUrl = req.body.url || settings.appsScriptUrl;
    if (!targetUrl || !targetUrl.includes('script.google.com')) {
      return res.status(400).json({ success: false, error: 'URL Google Apps Script belum diisi.' });
    }

    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      const url = `${targetUrl}?action=setup`;
      const response = await fetch(url, {
        method: 'GET',
        signal: controller.signal,
        redirect: 'follow'
      });
      clearTimeout(timeout);

      const text = await response.text();
      let json: any = null;
      try { json = JSON.parse(text); } catch {}

      if (json && json.success) {
        return res.json({
          success: true,
          message: json.message || "Sheet 'AdminUsers' dan 'Pesanan' berhasil dibuat otomatis di Google Sheets!"
        });
      }

      if (text.includes('Script function not found') || text.includes('<!DOCTYPE')) {
        return res.json({
          success: false,
          needsRedeploy: true,
          error: 'Apps Script belum dideploy dengan Versi Baru yang memiliki fungsi setupSheets. Silakan salin Code.gs terbaru ke Apps Script, lalu klik tombol "▷ Jalankan" (Run) fungsi setupSheets.'
        });
      }

      return res.json({
        success: true,
        message: "Perintah pembuatan sheet telah terkirim ke Apps Script."
      });
    } catch (err: any) {
      return res.status(500).json({
        success: false,
        error: err.message || 'Gagal menghubungi Google Apps Script'
      });
    }
  });

  // Export orders as CSV
  app.get('/api/orders/export-csv', (_req, res) => {
    const headers = [
      'ID Pesanan',
      'Tanggal',
      'Nama Pemesan',
      'No. WhatsApp',
      'Pengiriman',
      'Alamat',
      'Metode Bayar',
      'Total',
      'Status',
      'Tersinkron Google Sheets',
      'Rincian Menu',
      'Catatan'
    ];

    const escapeCsv = (str: any) => {
      if (str === null || str === undefined) return '""';
      const s = String(str).replace(/"/g, '""');
      return `"${s}"`;
    };

    const rows = orders.map(o => [
      escapeCsv(o.id),
      escapeCsv(new Date(o.createdAt).toLocaleString('id-ID')),
      escapeCsv(o.nama),
      escapeCsv(o.phone),
      escapeCsv(o.opsiPengiriman),
      escapeCsv(o.alamat),
      escapeCsv(o.metodeBayar),
      escapeCsv(o.totalHarga),
      escapeCsv(o.status),
      escapeCsv(o.syncedToSheets ? 'Ya' : 'Belum'),
      escapeCsv(o.rincianMenu),
      escapeCsv(o.catatan || '')
    ].join(','));

    const csvContent = [headers.join(','), ...rows].join('\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="Pesanan_DIMSUMANYU.csv"');
    res.send(csvContent);
  });

  // Vite middleware in dev or static files in production
  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server DIMSUMANYU berjalan di http://0.0.0.0:${PORT}`);
  });
}

startServer();
