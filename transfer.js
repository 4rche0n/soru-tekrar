/* Cihazlar arası oturum aktarımı: sunucusuz, hesapsız, internetsiz.
   Gönderen cihaz aktarılmamış oturumları bir ya da birkaç QR kod olarak gösterir; alan cihaz uygulamanın İÇİNDEKİ kamerayla okur.
   (iPad'in Kamera uygulaması kullanılmaz: ana ekran uygulaması ile Safari ayrı hafıza kullanır, kayıt yanlış yere giderdi.)
   QR içeriği: 'S','T', biçim (1 = deflate-raw, 0 = düz) + JSON { v:1, b: paket kimliği, i, n, s: [oturumlar] }.
   Her QR kendi başına tamdır: sırası önemsiz, aynı QR iki kez okunsa da çift kayıt olmaz (kimliğe göre birleşir).
   Kütüphaneler yalnız gerektiğinde yüklenir: vendor/qrcode.js (MIT), vendor/jsQR.js (Apache-2.0). */
(function () {
  'use strict';
  const SENT_KEY = 'timerSent';
  const LIMIT = 300;   // bir QR'daki en fazla bayt (≈ sürüm 12–13, ECC M): ekrandan iPad kamerasıyla rahat okunur; fazlası birden çok koda bölünür
  const F = ['id', 't0', 't1', 'ms', 'ders', 'konu', 'kaynak', 'tur', 'n', 'd', 'y', 'odak', 'tin', 'muz', 'not', 'dev', 'c', 'u'];
  let C = null, SENT = {};
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isPc = () => !(matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 1);
  const other = () => (isPc() ? "iPad'e" : 'bilgisayara');

  const loaded = {};
  const loadScript = (src) => (loaded[src] ||= new Promise((res, rej) => {
    const s = document.createElement('script'); s.src = src; s.onload = res;
    s.onerror = () => { delete loaded[src]; s.remove(); rej(new Error('Dosya yüklenemedi: ' + src)); };
    document.head.appendChild(s);
  }));

  // ---------------------------------------------------------------------
  // paketleme
  // ---------------------------------------------------------------------
  const pack = (s) => (s.del ? [s.id, 0, s.u] : F.map(k => s[k]));
  const unpack = (a) => (!Array.isArray(a) ? null : a.length === 3 && a[1] === 0 ? { id: a[0], del: 1, u: a[2] } : Object.fromEntries(F.map((k, i) => [k, a[i]])));
  const canZip = () => typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
  async function pipe(bytes, stream) { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer()); }
  async function encode(obj) {
    const raw = new TextEncoder().encode(JSON.stringify(obj));
    let mode = 0, body = raw;
    if (canZip()) { try { const z = await pipe(raw, new CompressionStream('deflate-raw')); if (z.length < raw.length) { mode = 1; body = z; } } catch (e) { /* sıkıştırma yoksa düz gönder */ } }
    const out = new Uint8Array(body.length + 3); out.set([0x53, 0x54, mode]); out.set(body, 3); return out;
  }
  async function decode(bytes) {
    bytes = Uint8Array.from(bytes);
    if (bytes.length < 4 || bytes[0] !== 0x53 || bytes[1] !== 0x54) throw new Error('Bu bir Soru Tekrar aktarım kodu değil.');
    let body = bytes.subarray(3);
    if (bytes[2] === 1) {
      if (typeof DecompressionStream !== 'function') throw new Error("Bu cihazın tarayıcısı sıkıştırılmış kodu açamıyor (iPadOS'u güncellemek gerekebilir).");
      body = await pipe(body, new DecompressionStream('deflate-raw'));
    } else if (bytes[2] !== 0) throw new Error('Kod daha yeni bir sürümden; iki cihazda da uygulamayı güncelle.');
    if (body.length > 65536) throw new Error('Kod okunamadı (beklenenden büyük).');
    const o = JSON.parse(new TextDecoder().decode(body));
    const okInt = (x) => Number.isInteger(x) && x >= 1 && x <= 999;
    if (!o || o.v !== 1 || !Array.isArray(o.s) || o.s.length > 500 || typeof o.b !== 'string' || o.b.length > 20 || !okInt(o.i) || !okInt(o.n) || o.i > o.n)
      throw new Error('Kod okunamadı (bozuk ya da farklı sürüm).');
    return o;
  }
  // oturumları QR boyutuna sığan parçalara böler; her parça kendi başına tam
  async function makeParts(list) {
    const b = Math.random().toString(36).slice(2, 8), groups = [];
    let cur = [];
    for (const s of list) {
      const next = [...cur, pack(s)];
      if (cur.length && (await encode({ v: 1, b, i: 99, n: 99, s: next })).length > LIMIT) { groups.push(cur); cur = [pack(s)]; }
      else cur = next;
    }
    if (cur.length) groups.push(cur);
    return { b, parts: await Promise.all(groups.map((s, i) => encode({ v: 1, b, i: i + 1, n: groups.length, s }))) };
  }

  const unsent = () => Daily.allSessions().filter(s => SENT[s.id] !== s.u);
  async function markSent(list) { for (const s of list) SENT[s.id] = s.u; await C.setMeta(SENT_KEY, SENT); }

  // ---------------------------------------------------------------------
  // panel (Sayaç ekranında)
  // ---------------------------------------------------------------------
  function renderPanel() {
    const box = $('#tm-transfer'); if (!box || !C) return;
    const u = unsent(), live = u.filter(s => !s.del).length;
    box.innerHTML = `<h2>Diğer cihazla eşitle</h2>
      <p class="muted">${isPc() ? "Bilgisayarda tuttuğun oturumları QR kodla iPad'e geçir: burada <b>QR ile gönder</b>, iPad'de <b>Diğer cihazdan al</b>." : 'Bilgisayarda tuttuğun oturumları QR kodla buraya alırsın: bilgisayarda <b>QR ile gönder</b>, burada <b>Diğer cihazdan al</b>.'} İnternet ya da hesap gerekmez.</p>
      <div class="tm-sync"><span class="${u.length ? 'tm-badge' : 'muted small'}">${u.length ? `${other()} geçmemiş <b>${live || u.length}</b> ${live ? 'oturum' : 'silme'}` : 'Bu cihazdaki her şey aktarıldı.'}</span>
        <button class="btn ${u.length && isPc() ? 'primary' : 'soft'} sm" id="tr-send"${u.length ? '' : ' data-all="1"'}>${u.length ? 'QR ile gönder' : 'Yeniden gönder (son 30 gün)'}</button>
        <button class="btn ${!isPc() ? 'primary' : 'soft'} sm" id="tr-recv"><svg><use href="#i-camera"/></svg>Diğer cihazdan al</button></div>`;
    $('#tr-send').onclick = (e) => {
      const all = !!e.currentTarget.dataset.all, since = Date.now() - 30 * 86400000;
      const list = all ? Daily.allSessions().filter(s => (s.del ? s.u : s.t0) >= since) : unsent();
      if (!list.length) return C.toast('Gönderilecek oturum yok.');
      showQr(list);
    };
    $('#tr-recv').onclick = () => scan();
  }

  // ---------------------------------------------------------------------
  // gönder: QR göster
  // ---------------------------------------------------------------------
  function drawQr(canvas, bytes) {
    let bin = ''; for (const x of bytes) bin += String.fromCharCode(x);
    const qr = qrcode(0, 'M'); qr.addData(bin, 'Byte'); qr.make();
    const n = qr.getModuleCount(), quiet = 4;
    const room = Math.min(560, innerWidth - 64, innerHeight - 300);
    const cell = Math.max(3, Math.floor(Math.max(200, room) / (n + quiet * 2)));
    const size = cell * (n + quiet * 2);
    canvas.width = canvas.height = size; canvas.style.width = canvas.style.height = size + 'px';
    const g = canvas.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, size, size); g.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) g.fillRect((c + quiet) * cell, (r + quiet) * cell, cell, cell);
    return n;
  }
  async function showQr(list) {
    try { await loadScript('vendor/qrcode.js'); } catch (e) { return C.toast(e.message); }
    list = list.slice().sort((a, b) => a.u - b.u);
    const MAXS = 240, rest = Math.max(0, list.length - MAXS); // bir seferde en çok ~60 kod; kalanlar sonraki gönderimde
    if (rest) list = list.slice(0, MAXS);
    const { parts } = await makeParts(list), N = parts.length;
    const live = list.filter(s => !s.del).length;
    C.openModal(`<h2>${isPc() ? "iPad'e aktar" : 'Bilgisayara aktar'}</h2>
      <p class="muted">${isPc() ? "iPad'de Soru Tekrar → <b>Sayaç</b> → <b>Diğer cihazdan al</b>. Kamerayı bu koda 30–50 cm'den tut." : 'Bilgisayarda Sayaç → <b>Diğer cihazdan al</b>. Bilgisayarın kamerasına bu ekranı göster.'}</p>
      <div class="qr-wrap"><canvas id="qr-c" aria-label="Aktarım QR kodu"></canvas></div>
      <p class="qr-info"><b id="qr-part"></b>${N > 1 ? `<span class="qr-dots">${'<i></i>'.repeat(Math.min(N, 30))}</span>` : ''} <span class="muted">· ${live} oturum${list.length > live ? ` + ${list.length - live} silme` : ''}${rest ? ` (kalan ${rest} oturum bir sonraki gönderimde)` : ''}</span></p>
      ${N > 1 ? `<div class="qr-nav"><button class="btn soft sm" id="qr-prev">← Önceki</button><button class="btn soft sm" id="qr-play">Durdur</button><button class="btn soft sm" id="qr-next">Sonraki →</button></div><p class="muted small center">Kodlar sırayla kendiliğinden değişir; kamerayı tutman yeterli. Sıra önemli değil.</p>` : ''}
      <p class="muted small qr-note">Diğer cihaz "Hepsi alındı" deyince sağdaki düğmeye bas: bu oturumlar aktarıldı sayılır, bir dahakine yeniden gönderilmez. Emin değilsen Kapat'a bas; sonra yine gönderebilirsin.</p>
      <div class="actions modal-actions"><button class="btn ghost" data-close>Kapat</button><button class="btn primary" id="qr-done">Aktarıldı olarak işaretle</button></div>`);
    let i = 0, play = N > 1;
    const show = () => { drawQr($('#qr-c'), parts[i]); $('#qr-part').textContent = N > 1 ? `Kod ${i + 1} / ${N}` : 'Tek kod'; document.querySelectorAll('.qr-dots i').forEach((d, k) => d.classList.toggle('on', k === i)); };
    show();
    const timer = setInterval(() => { if (!$('#qr-c')) return clearInterval(timer); if (play) { i = (i + 1) % N; show(); } }, 2200);
    if (N > 1) {
      $('#qr-prev').onclick = () => { i = (i - 1 + N) % N; show(); };
      $('#qr-next').onclick = () => { i = (i + 1) % N; show(); };
      $('#qr-play').onclick = (e) => { play = !play; e.currentTarget.textContent = play ? 'Durdur' : 'Oynat'; };
    }
    $('#qr-done').onclick = async () => { clearInterval(timer); await markSent(list); C.closeModal(); renderPanel(); C.toast('Aktarıldı olarak işaretlendi.'); };
  }

  // ---------------------------------------------------------------------
  // al: kamerayla oku (ya da fotoğraftan)
  // ---------------------------------------------------------------------
  const got = new Map(); // paket kimliği → okunan parça numaraları
  async function receive(bytes) {
    const o = await decode(bytes);
    const pk = got.get(o.b) || { n: o.n, seen: new Set() };
    if (pk.n !== o.n) throw new Error('Kodlar farklı aktarımlardan karışmış; gönderen cihazda yeniden aç.');
    const isNew = !pk.seen.has(o.i);
    // kimliği ve zamanları düzgün olmayan kayıt alınmaz (varsayılanla kalıcı oturuma dönüşmesin)
    const list = o.s.map(unpack).filter(x => x && typeof x.id === 'string' && x.id && x.id.length <= 40 && Number.isFinite(x.u) && (x.del || (Number.isFinite(x.t0) && Number.isFinite(x.t1) && Number.isFinite(x.ms))));
    const r = await Daily.importSessions(list);
    await markSent(list.map(Daily.cleanSession)); // diğer cihazda zaten var: geri gönderilmesin
    pk.seen.add(o.i); got.set(o.b, pk); // parça ancak yazım başarılıysa sayılır
    if (r.added + r.changed) await C.markChanged(r.added + r.changed).catch(() => {});
    return { ...r, i: o.i, n: o.n, b: o.b, isNew, done: pk.seen.size >= o.n, count: pk.seen.size };
  }
  function scanAt(g, src, w, h) {
    g.drawImage(src, 0, 0, w, h);
    const img = g.getImageData(0, 0, w, h);
    return jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
  }
  async function scan() {
    C.openModal(`<h2>Diğer cihazdan al</h2>
      <p class="muted">Diğer cihazda Sayaç → <b>QR ile gönder</b>e bas; ekrandaki kodu bu cihazın kamerasına 30–50 cm'den göster. Birden çok kod varsa hepsini sırayla okur.</p>
      <div class="scan-box"><video id="sc-v" playsinline muted autoplay></video><div class="scan-frame"></div></div>
      <p id="sc-status" class="sc-status">Kamera açılıyor…</p>
      <div class="actions modal-actions"><label class="btn ghost" id="sc-photo">Fotoğraftan oku<input type="file" id="sc-file" accept="image/*" capture="environment" hidden></label><button class="btn soft" id="sc-close">Kapat</button></div>`, 'narrow locked');
    const v = $('#sc-v'), st = $('#sc-status');
    let stream = null, stopped = false, busy = false, total = { added: 0, changed: 0 };
    const cv = document.createElement('canvas'), g = cv.getContext('2d', { willReadFrequently: true });
    const stop = () => { stopped = true; if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; if (v) v.srcObject = null; document.removeEventListener('visibilitychange', onVis); };
    const onVis = () => { if (document.hidden) { stop(); st.textContent = 'Kamera durdu. Yeniden okumak için pencereyi kapatıp tekrar aç.'; } };
    document.addEventListener('visibilitychange', onVis);
    $('#sc-close').onclick = () => { stop(); C.closeModal(); C.onImported(); };
    const report = (r) => {
      total.added += r.added; total.changed += r.changed;
      const head = r.n > 1 ? `Kod ${r.i}/${r.n} okundu (${r.count}/${r.n}).` : 'Kod okundu.';
      st.textContent = `${head} ${total.added ? `${total.added} yeni oturum eklendi.` : r.isNew ? 'Bu oturumlar zaten vardı.' : ''}${r.done ? ' Hepsi alındı, aktarım tamamlandı.' : ' Sıradaki kodu bekliyorum…'}`;
      st.className = 'sc-status ok';
      if (r.done) { $('#sc-close').textContent = 'Bitti'; $('#sc-close').className = 'btn primary'; }
    };
    const handle = async (code) => {
      if (!code || !code.binaryData || busy || !v.isConnected) return false; // pencere kapandıysa sonradan yazma
      busy = true;
      try { const r = await receive(code.binaryData); report(r); if (r.done) { stop(); C.onImported(); } return true; }
      catch (e) { st.textContent = e.message; st.className = 'sc-status bad'; return false; }
      finally { busy = false; }
    };
    $('#sc-file').addEventListener('change', async (e) => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      st.textContent = 'Fotoğraf okunuyor…';
      try {
        await loadScript('vendor/jsQR.js');
        const bmp = await createImageBitmap(f), k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
        cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k);
        const code = scanAt(g, bmp, cv.width, cv.height);
        if (!code) { st.textContent = 'Fotoğrafta kod bulunamadı. Kodu ekranı dolduracak kadar yakından, parlamasız çek.'; st.className = 'sc-status bad'; return; }
        await handle(code);
      } catch (err) { st.textContent = err.message; st.className = 'sc-status bad'; }
    });
    try {
      await loadScript('vendor/jsQR.js');
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('nocam');
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      if (stopped || !v.isConnected) { stream.getTracks().forEach(t => t.stop()); return; }
      v.srcObject = stream; await v.play().catch(() => {});
      st.textContent = 'Kodu çerçevenin içine getir…'; st.className = 'sc-status';
    } catch (e) {
      st.textContent = e.message === 'nocam' || e.name === 'NotFoundError' ? 'Kamera bulunamadı. "Fotoğraftan oku" ile kodun fotoğrafını seçebilirsin.'
        : e.name === 'NotAllowedError' ? 'Kamera izni verilmedi. İzin isteğinde "İzin ver"e dokun ya da "Fotoğraftan oku"yu kullan.' : 'Kamera açılamadı: ' + e.message;
      st.className = 'sc-status bad';
      $('#sc-photo').className = 'btn primary'; $('.scan-box').classList.add('nocam'); // kamera yoksa fotoğraf ana yol
      return;
    }
    let last = 0;
    const loop = async (t) => {
      if (stopped || !v.isConnected) return stop();
      if (t - last > 140 && v.readyState >= 2 && v.videoWidth && !busy) {
        last = t;
        const k = Math.min(1, 900 / v.videoWidth);
        cv.width = Math.round(v.videoWidth * k); cv.height = Math.round(v.videoHeight * k);
        const code = scanAt(g, v, cv.width, cv.height);
        if (code) await handle(code);
      }
      if (!stopped) requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  async function init(ctx) {
    C = ctx;
    const s = await C.getMeta(SENT_KEY, null);
    SENT = s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  }
  async function wipe() { SENT = {}; got.clear(); await C.setMeta(SENT_KEY, {}); renderPanel(); }
  window.Transfer = { init, wipe, renderPanel, scan, showQr, _encode: encode, _decode: decode, _makeParts: makeParts, _receive: receive, pack, unpack };
})();
