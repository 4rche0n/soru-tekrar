/* Karalama alanı (v2): Apple Pencil ile soru üstüne ve altındaki büyüyen alana yazma.

   Neden böyle:
   - Her çizgi TEK dolgu şekli olarak çizilir (perfect-freehand): kenarlar pürüzsüz, kalınlık basınçla
     yumuşakça değişir; parça parça çizimdeki basamaklar/tırtıklar oluşmaz.
   - İki katman: çizilmekte olan çizgi "canlı" katmanda her karede yeniden üretilir (ucu kaleme yetişir,
     iPad'in tahmini noktaları da kullanılır); kalem kalkınca kalıcı katmana işlenir.
   - Kalıcı katman 1024 px yüksekliğinde karolardan oluşur: sayfa uzasa da her karo tam ekran
     çözünürlüğünde kalır, büyüme eski çizgileri yeniden çizmez.
   - Sadece kalem (bilgisayarda fare) çizer; parmak sayfayı kaydırır. Çizimler kaydedilmez. */
(function (global) {
  // Görünüm (GoodNotes'a yakın): sıcak siyah mürekkep, daha dolgun çizgi, yumuşak kenar,
  // basınç değişimi daha uzun mesafeye yayılır, bitmiş çizginin ucu hafifçe incelir.
  const INK = '#23221f';
  const SIZES = { 1: 2.8, 2: 4.2, 3: 6.0 };            // çizgi çapı (CSS px), basınçla incelir/kalınlaşır
  const PEN = { thinning: 0.30, smoothing: 0.65, streamline: 0.36 };
  const PRESSURE_TAU = 14;                             // basınç yumuşatma zaman sabiti (ms): örnek sıklığından bağımsız
  const ERASER_R = 12;                                 // silgi yarıçapı (CSS px)
  const TILE = 1024;                                    // karo yüksekliği (CSS px)
  const GROW_AT = 160, GROW_BY = 480, MAX_H = 4500;     // alt kenara yaklaşınca büyü; en fazla ~4 ekran (iPad belleği için sınırlı)
  const PF = () => global.PerfectFreehand;

  let sheet, hit, tilesEl, live, lctx, space, img;
  let strokes = [], cur = null, size = 2, W = 0, H = 0, dpr = 1, tiles = [], liveTop = 0, raf = 0, predicted = null;
  let tool = 'pen', erasing = null;   // silgi: dokunduğu çizginin tamamını siler
  let history = [];                   // geri al için işlemler: {t:'add', s} | {t:'erase', items:[{s,i}]} | {t:'clear', all}

  function init() {
    sheet = document.getElementById('sheet'); hit = document.getElementById('pad-hit'); tilesEl = document.getElementById('pad-tiles');
    live = document.getElementById('pad-live'); space = document.getElementById('pad-space'); img = document.getElementById('run-img');
    if (!sheet || !hit) return;
    // desynchronized (düşük gecikmeli) bağlam KULLANMA: Android Chrome'da tuval ekrana doğrudan basılıyor;
    // her karedeki silip yeniden çizme titreme olarak görünüyor ve boş (saydam) tuval siyah kutu olarak çıkıyor.
    // iPad Safari bu ayarı zaten yok sayıyordu.
    lctx = live.getContext('2d');
    live.width = 0; live.height = 0; // ilk çizime kadar yer kaplamasın

    // kalem dokunuşunda sayfa kaymasın; parmak dokunuşu normal kaydırsın.
    // iPad touchType bildirir; Android Chrome bildirmez, orada önce gelen pointerdown'dan (pen) anlaşılır.
    let penTouch = false;
    hit.addEventListener('pointerdown', e => { penTouch = e.pointerType === 'pen'; }, true);
    const isStylus = (e) => penTouch || [...e.touches].some(t => t.touchType === 'stylus');
    sheet.addEventListener('touchstart', e => { if (isStylus(e)) e.preventDefault(); }, { passive: false });
    sheet.addEventListener('touchmove', e => { if (isStylus(e)) e.preventDefault(); }, { passive: false });

    hit.addEventListener('pointerdown', down);
    hit.addEventListener('pointermove', move);
    hit.addEventListener('pointerup', lift);
    hit.addEventListener('pointercancel', lift);
    window.addEventListener('resize', () => resize());
    if ('ResizeObserver' in window) new ResizeObserver(() => { if (sheet.clientWidth && (sheet.clientWidth !== W || sheet.clientHeight !== H)) resize(); }).observe(sheet);

    document.getElementById('pad-undo').addEventListener('click', undo);
    document.getElementById('pad-clear').addEventListener('click', () => { if (!strokes.length) return; history.push({ t: 'clear', all: strokes }); strokes = []; clearTiles(); });
    document.getElementById('pad-tool').addEventListener('click', e => {
      const b = e.target.closest('[data-tool]'); if (!b) return;
      up(); tool = b.dataset.tool;
      document.querySelectorAll('#pad-tool button').forEach(x => x.classList.toggle('on', x === b));
      sheet.classList.toggle('erasing', tool === 'eraser');
    });
    // kesintiler: kalem yakalaması kaybolursa, uygulamadan çıkılırsa ya da pencere odağı giderse çizgiyi bitir
    hit.addEventListener('lostpointercapture', up);
    document.addEventListener('visibilitychange', () => { if (document.hidden) up(); });
    window.addEventListener('blur', () => up());
    // kalem basılıyken sayfa kaydırılırsa koordinatlar eskir: çizgiyi orada bitir
    window.addEventListener('scroll', () => { if (cur) up(); }, { passive: true });
    document.getElementById('pad-size').addEventListener('click', e => {
      const b = e.target.closest('[data-s]'); if (!b) return;
      size = +b.dataset.s;
      document.querySelectorAll('#pad-size button').forEach(x => x.classList.toggle('on', x === b));
    });
  }

  // ---------- giriş ----------
  // 2. sınıf modunda (html.kid) parmak / pilsiz kalem de çizer: pilsiz kalem Android'e parmak gibi görünür.
  // O modda sayfa iki parmakla kaydırılır.
  const fingerMode = () => document.documentElement.classList.contains('kid');
  const drawable = (e) => e.pointerType === 'pen' || e.pointerType === 'mouse' || (e.pointerType === 'touch' && fingerMode());
  const fingers = new Map(); let panning = false;
  // ikinci parmak: çizgi yeni başladıysa (ilk parmak kaydırmak içindi) çizgiyi at ve kaydırmaya geç;
  // uzun süredir çiziyorsa ikinci temas büyük olasılıkla avuç içidir, yok say
  function fingerDown(e) {
    fingers.set(e.pointerId, e.clientY);
    if (fingers.size < 2 && !panning) return false;
    e.preventDefault();
    if (cur && !cur.pen && (e.timeStamp || 0) - cur.t0 > 300) { fingers.delete(e.pointerId); return true; }
    if (cur) { cur = null; predicted = null; if (raf) { cancelAnimationFrame(raf); raf = 0; } lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.clearRect(0, 0, live.width, live.height); }
    if (erasing) up();
    try { hit.setPointerCapture(e.pointerId); } catch (err) { /* yok say */ }
    panning = true; return true;
  }
  function lift(e) {
    if (e && fingers.has(e.pointerId)) { fingers.delete(e.pointerId); if (panning) { if (!fingers.size) panning = false; return; } }
    up(e);
  }
  let rect = null, lastP = 0.5, lastT = 0;
  // noktalar sayfa genişliğine oranla tutulur: ekran döndürülünce çizim resimle hizalı kalır
  function sample(e) {
    let p = 0.5;
    if (e.pointerType === 'pen') {
      // Apple Pencil basıncı gürültülü: zaman tabanlı yumuşatma (örnek sıklığı değişse de aynı davranır)
      const raw = e.pressure > 0 ? e.pressure : lastP;
      const dt = Math.max(0, Math.min(50, (e.timeStamp || 0) - lastT)); lastT = e.timeStamp || 0;
      const a = 1 - Math.exp(-dt / PRESSURE_TAU);
      p = lastP = lastP + (raw - lastP) * a;
    }
    return [(e.clientX - rect.left) / W, (e.clientY - rect.top) / W, p];
  }
  function down(e) {
    if (!drawable(e) || (e.pointerType === 'mouse' && e.button !== 0) || !W) return;
    if (e.pointerType === 'touch' && fingerDown(e)) return;
    e.preventDefault();
    try { hit.setPointerCapture(e.pointerId); } catch (err) { /* desteklenmezse de çizer */ }
    rect = sheet.getBoundingClientRect();
    if (tool === 'eraser') { erasing = { id: e.pointerId, items: [] }; placeLive(); eraseAt(e); return; }
    lastP = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5; lastT = e.timeStamp || 0;
    cur = { id: e.pointerId, s: size, pen: e.pointerType === 'pen', t0: e.timeStamp || 0, pts: [sample(e)] };
    placeLive();
    schedule();
  }
  function move(e) {
    if (panning && fingers.has(e.pointerId)) {
      e.preventDefault();
      const dy = e.clientY - fingers.get(e.pointerId); fingers.set(e.pointerId, e.clientY);
      window.scrollBy(0, -dy / fingers.size); // parmakların ortalama hareketi kadar kaydır
      return;
    }
    if (erasing && e.pointerId === erasing.id) {
      e.preventDefault();
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
      for (const ce of (evs && evs.length ? evs : [e])) eraseAt(ce);
      return;
    }
    if (!cur || e.pointerId !== cur.id) return;
    e.preventDefault();
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : null;
    for (const ce of (evs && evs.length ? evs : [e])) cur.pts.push(sample(ce));
    // iPad'in tahmini noktaları sadece canlı katmanda gösterilir (kalıcı çizgiye girmez)
    const pr = e.getPredictedEvents ? e.getPredictedEvents() : null;
    predicted = pr && pr.length ? pr.map(p => [(p.clientX - rect.left) / W, (p.clientY - rect.top) / W, lastP]) : null;
    if ((e.clientY - rect.top) > H - GROW_AT) grow();
    schedule();
  }
  function up(e) {
    if (erasing && (!e || e.pointerId === erasing.id)) {
      if (erasing.items.length) history.push({ t: 'erase', items: erasing.items });
      erasing = null; lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.clearRect(0, 0, live.width, live.height);
      return;
    }
    if (!cur || (e && e.pointerId !== cur.id)) return;
    if (e && e.type === 'pointerup' && drawable(e)) cur.pts.push(sample(e)); // kaldırma anındaki son nokta
    const st = cur; cur = null; predicted = null;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.clearRect(0, 0, live.width, live.height);
    commit(st);
  }

  // ---------- çizgi geometrisi ----------
  function outlineOf(pts, s, pen, last) {
    const px = pts.map(p => [p[0] * W, p[1] * W, p[2]]);
    // bitmiş ve yeterince uzun çizgide uç hafifçe incelir (kısa işaretler — nokta, "1" — bozulmasın diye uzunluğa bağlı)
    let len = 0; for (let i = 1; i < px.length; i++) len += Math.hypot(px[i][0] - px[i - 1][0], px[i][1] - px[i - 1][1]);
    const endTaper = last && len > 24 ? Math.min(6, len * 0.12) : 0;
    return PF().getStroke(px, {
      size: SIZES[s], thinning: pen ? PEN.thinning : 0, smoothing: PEN.smoothing, streamline: PEN.streamline,
      simulatePressure: !pen, easing: (t) => Math.sin((t * Math.PI) / 2), last,
      start: { cap: true, taper: 0 }, end: { cap: true, taper: endTaper }
    });
  }
  // dış hattı yumuşak (quadratic) kapalı bir şekle çevir: her köşe kontrol noktası, geçişler orta noktalardan
  // (başlangıç da bir orta noktadan yapılır; böylece kapanışta köşe kalmaz)
  function pathOf(o, dy = 0) {
    const p = new Path2D(), n = o.length;
    if (n < 3) { if (n) { p.arc(o[0][0], o[0][1] + dy, 1, 0, Math.PI * 2); } return p; }
    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + dy];
    const s = mid(o[0], o[1]);
    p.moveTo(s[0], s[1]);
    for (let i = 1; i <= n; i++) {
      const a = o[i % n], m = mid(a, o[(i + 1) % n]);
      p.quadraticCurveTo(a[0], a[1] + dy, m[0], m[1]);
    }
    p.closePath();
    return p;
  }
  function bboxOf(o) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const q of o) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
    return { x0, x1, y0, y1 };
  }

  // ---------- canlı katman ----------
  function placeLive() {
    // canlı katman ekranda görünen bölümü kaplar (çizerken sayfa kaymaz)
    const vis = Math.max(0, -rect.top);
    liveTop = Math.min(vis, Math.max(0, H - 10));
    const h = Math.max(10, Math.min(window.innerHeight + 200, H - liveTop));
    live.style.top = liveTop + 'px'; live.style.width = W + 'px'; live.style.height = h + 'px';
    const bw = Math.round(W * dpr), bh = Math.round(h * dpr);
    if (live.width !== bw || live.height !== bh) { live.width = bw; live.height = bh; }
    lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.clearRect(0, 0, live.width, live.height);
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(frame); }
  function frame() {
    raf = 0;
    if (!cur) return;
    const pts = predicted ? cur.pts.concat(predicted.slice(-1)) : cur.pts;
    const o = outlineOf(pts, cur.s, cur.pen, false);
    lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    lctx.clearRect(0, 0, live.width / dpr, live.height / dpr);
    lctx.fillStyle = INK;
    lctx.fill(pathOf(o, -liveTop));
  }

  // ---------- kalıcı katman (karolar) ----------
  function makeTiles() {
    const need = Math.max(1, Math.ceil(H / TILE));
    while (tiles.length < need) {
      const c = document.createElement('canvas'), i = tiles.length;
      c.className = 'pad-tile'; tilesEl.appendChild(c);
      tiles.push({ c, ctx: c.getContext('2d'), top: i * TILE });
    }
    while (tiles.length > need) { const t = tiles.pop(); t.c.width = 0; t.c.remove(); }
    for (const t of tiles) {
      const h = Math.min(TILE, H - t.top), bw = Math.round(W * dpr), bh = Math.round(h * dpr);
      t.h = h; t.c.style.top = t.top + 'px'; t.c.style.width = W + 'px'; t.c.style.height = h + 'px';
      if (t.c.width !== bw || t.c.height !== bh) { t.c.width = bw; t.c.height = bh; t.fresh = true; }
    }
  }
  function drawStroke(st, onlyFresh) {
    if (!st.o || st.w !== W) { st.o = outlineOf(st.pts, st.s, st.pen, true); st.w = W; st.box = bboxOf(st.o); }
    for (const t of tiles) {
      if (onlyFresh && !t.fresh) continue;
      if (st.box.y1 < t.top - 8 || st.box.y0 > t.top + t.h + 8) continue;
      t.ctx.setTransform(dpr, 0, 0, dpr, 0, -t.top * dpr);
      t.ctx.fillStyle = INK; t.ctx.fill(pathOf(st.o));
    }
  }
  function commit(st) { strokes.push(st); history.push({ t: 'add', s: st }); drawStroke(st, false); }

  // ---------- silgi ----------
  // kalem ucunun ERASER_R yarıçapındaki çizgiler (tamamı) silinir; canlı katmanda silgi halkası gösterilir
  function eraseAt(e) {
    const x = e.clientX - rect.left, y = e.clientY - rect.top;
    lctx.setTransform(dpr, 0, 0, dpr, 0, 0); lctx.clearRect(0, 0, live.width / dpr, live.height / dpr);
    lctx.strokeStyle = 'rgba(80,80,90,.55)'; lctx.lineWidth = 1.5;
    lctx.beginPath(); lctx.arc(x, y - liveTop, ERASER_R, 0, Math.PI * 2); lctx.stroke();
    let changed = null;
    for (let i = strokes.length - 1; i >= 0; i--) {
      const st = strokes[i], r = ERASER_R + SIZES[st.s] / 2;
      if (!st.box || y < st.box.y0 - r || y > st.box.y1 + r || x < st.box.x0 - r || x > st.box.x1 + r) continue;
      if (hitsStroke(st.pts, x, y, r)) {
        strokes.splice(i, 1); erasing.items.push({ s: st, i });
        changed = changed ? { y0: Math.min(changed.y0, st.box.y0), y1: Math.max(changed.y1, st.box.y1) } : { y0: st.box.y0, y1: st.box.y1 };
      }
    }
    if (changed) repaint(changed);
  }
  // silgi noktası çizgiye yeterince yakın mı: noktalar arasındaki doğru parçalarına uzaklık (seyrek örneklenmiş
  // hızlı çizgilerde iki nokta arası boşluğa dokunulduğunda da silinsin)
  function hitsStroke(pts, x, y, r) {
    const r2 = r * r;
    if (pts.length === 1) { const dx = pts[0][0] * W - x, dy = pts[0][1] * W - y; return dx * dx + dy * dy <= r2; }
    for (let i = 1; i < pts.length; i++) {
      const ax = pts[i - 1][0] * W, ay = pts[i - 1][1] * W, bx = pts[i][0] * W, by = pts[i][1] * W;
      const vx = bx - ax, vy = by - ay, L = vx * vx + vy * vy;
      const t = L ? Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / L)) : 0;
      const dx = ax + vx * t - x, dy = ay + vy * t - y;
      if (dx * dx + dy * dy <= r2) return true;
    }
    return false;
  }
  // geri al: son işlemi tersine çevir (çizgi ekleme, silgi ya da temizle)
  function undo() {
    up();
    const a = history.pop(); if (!a) return;
    if (a.t === 'add') { const i = strokes.lastIndexOf(a.s); if (i >= 0) strokes.splice(i, 1); repaint(a.s.box); }
    else if (a.t === 'erase') { for (const it of a.items.slice().reverse()) strokes.splice(Math.min(it.i, strokes.length), 0, it.s); a.items.forEach(it => repaint(it.s.box)); }
    else if (a.t === 'clear') { strokes = a.all.slice(); repaint(null); }
  }
  function clearTiles() { tiles.forEach(t => { t.ctx.setTransform(1, 0, 0, 1, 0, 0); t.ctx.clearRect(0, 0, t.c.width, t.c.height); }); }
  // bir bölgeyi (geri alma sonrası) sadece etkilenen karolarda yeniden çiz
  function repaint(box) {
    for (const t of tiles) {
      if (box && (box.y1 < t.top - 8 || box.y0 > t.top + t.h + 8)) continue;
      t.ctx.setTransform(1, 0, 0, 1, 0, 0); t.ctx.clearRect(0, 0, t.c.width, t.c.height);
      for (const st of strokes) {
        if (st.box.y1 < t.top - 8 || st.box.y0 > t.top + t.h + 8) continue;
        t.ctx.setTransform(dpr, 0, 0, dpr, 0, -t.top * dpr); t.ctx.fillStyle = INK; t.ctx.fill(pathOf(st.o));
      }
    }
  }

  function resize() {
    // görünmezken (başka sekme açıkken) ölçüler 0 olur: eski boyutu koru, görünür olunca yeniden ölçülür
    if (!sheet || !sheet.clientWidth || !sheet.clientHeight) return;
    const widthChanged = sheet.clientWidth !== W;
    // çizerken genişlik değişirse (ekran döndürme) eski ölçülerle devam etmek çizgiyi kaydırır: önce bitir
    if (cur && widthChanged) up();
    W = sheet.clientWidth; H = sheet.clientHeight; dpr = Math.min(3, window.devicePixelRatio || 1);
    tiles.forEach(t => { t.fresh = false; });
    makeTiles();
    if (widthChanged) { clearTiles(); strokes.forEach(st => drawStroke(st, false)); }
    else strokes.forEach(st => drawStroke(st, true)); // sadece yeni/yeniden boyutlanan karolar
    tiles.forEach(t => { t.fresh = false; });
  }
  function grow() {
    if (H + GROW_BY > MAX_H) return;
    space.style.height = (space.offsetHeight + GROW_BY) + 'px';
    resize();
    // çizim sürerken canlı katmanı yeni alt sınıra kadar genişlet (çizgi yeni bölümde de görünsün)
    if (cur) { rect = sheet.getBoundingClientRect(); const h = Math.max(10, Math.min(window.innerHeight + 200, H - liveTop)); live.style.height = h + 'px'; const bh = Math.round(h * dpr); if (live.height !== bh) live.height = bh; schedule(); }
  }
  // yeni soru: çizimi sil, boş alanı ilk boyuna getir
  function reset() {
    strokes = []; history = []; cur = null; erasing = null; predicted = null; fingers.clear(); panning = false;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    space.style.height = '';
    clearTiles();
    if (lctx) { lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.clearRect(0, 0, live.width, live.height); }
    const go = () => resize();
    if (img.complete && img.naturalWidth) requestAnimationFrame(go); else img.addEventListener('load', go, { once: true });
  }

  global.Pad = { init, reset, resize, end: () => up(), _debug: () => ({ W, H, dpr, tiles: tiles.length, strokes: strokes.length }) };
})(window);
