/* IndexedDB katmanı.
   Depolar: questions (soru bilgisi + geçmiş, resimsiz), images (soru resmi, Blob),
   books (kitap sayfa dizini), bookfiles (kitap PDF'i), meta (ayarlar, favoriler, yedek tarihi).
   Sürüm 3: resimler sorulardan ayrıldı (bellek ve hız için); eski kayıtlar otomatik taşınır.
   Sürüm 4: cards (bilgi kartları, FSRS ile tekrar) deposu eklendi; var olan veriye dokunulmaz. */
(function (global) {
  const NAME = 'soru-tekrar', VER = 4;
  let dbp = null;

  function dataURLToBlob(u) {
    const [head, b64] = u.split(',');
    const mime = (head.match(/data:([^;]+)/) || [])[1] || 'image/jpeg';
    const bin = atob(b64); const a = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    return new Blob([a], { type: mime });
  }
  const INTERVALS_V1 = [0, 1, 3, 7, 14, 30, 60];

  function open() {
    if (!dbp) dbp = new Promise((res, rej) => {
      const r = indexedDB.open(NAME, VER);
      r.onupgradeneeded = (ev) => {
        const db = r.result, tx = r.transaction;
        for (const [n, key] of [['questions', 'id'], ['books', 'id'], ['bookfiles', 'id'], ['images', 'id'], ['meta', 'key'], ['cards', 'id']])
          if (!db.objectStoreNames.contains(n)) db.createObjectStore(n, { keyPath: key });
        if (ev.oldVersion > 0 && ev.oldVersion < 3) {
          // v1/v2 → v3: resmi ayrı depoya taşı, tekrar verisini yeni modele çevir
          const qs = tx.objectStore('questions'), im = tx.objectStore('images');
          qs.openCursor().onsuccess = (e) => {
            const c = e.target.result; if (!c) return;
            const q = c.value;
            if (typeof q.img === 'string' && q.img.startsWith('data:')) { im.put({ id: q.id, blob: dataURLToBlob(q.img) }); q.hasImg = true; }
            delete q.img;
            if (q.ivl == null) { q.ivl = INTERVALS_V1[q.box || 0] || 0; q.ease = 2.3; q.lapses = (q.history || []).filter(h => !h.ok).length; }
            q.updated = q.updated || q.created || Date.now();
            c.update(q); c.continue();
          };
        }
      };
      r.onsuccess = () => { const db = r.result; db.onversionchange = () => { db.close(); location.reload(); }; res(db); };
      r.onerror = () => rej(r.error);
      r.onblocked = () => rej(new Error('Uygulama başka bir sekmede açık. Diğer sekmeleri kapatıp yeniden dene.'));
    });
    return dbp;
  }
  async function tx(stores, mode, fn) {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(stores, mode);
      let out;
      const fail = (err) => { try { t.abort(); } catch (e) {} rej(err); };
      // fn anında (eşzamanlı) hata fırlatırsa da işlem iptal edilir: önceki put'lar yazılmaz
      try { Promise.resolve(fn(t)).then(v => { out = v; }, fail); } catch (err) { fail(err); }
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error('Kayıt iptal edildi'));
    });
  }
  const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const store = (name) => ({
    all: () => tx(name, 'readonly', t => reqP(t.objectStore(name).getAll())),
    get: (id) => tx(name, 'readonly', t => reqP(t.objectStore(name).get(id))),
    keys: () => tx(name, 'readonly', t => reqP(t.objectStore(name).getAllKeys())),
    put: (v) => tx(name, 'readwrite', t => { t.objectStore(name).put(v); }),
    putMany: (vs) => tx(name, 'readwrite', t => { const s = t.objectStore(name); vs.forEach(v => s.put(v)); }),
    del: (id) => tx(name, 'readwrite', t => { t.objectStore(name).delete(id); }),
    clear: () => tx(name, 'readwrite', t => { t.objectStore(name).clear(); })
  });

  const meta = store('meta');
  // meta kaydı: fn verilirse değer AYNI işlem içinde güncel kayıttan üretilir (fn(güncel değer) → yazılacak değer).
  // Geri yükleme kararı hazırlanırken başka sekmede yapılan değişiklik böylece ezilmez. Üretilen değer m.value'ya yazılır.
  const putMeta = (ms, m) => {
    if (typeof m.fn !== 'function') return ms.put(m);
    const r = ms.get(m.key);
    r.onsuccess = () => { m.value = m.fn(r.result ? r.result.value : null); ms.put({ key: m.key, value: m.value }); };
  };
  global.DB = Object.assign(store('questions'), {
    books: store('books'), bookfiles: store('bookfiles'), images: store('images'), cards: store('cards'), meta,
    getMeta: async (key, def) => { const r = await meta.get(key); return r ? r.value : def; },
    setMeta: (key, value) => meta.put({ key, value }),
    // oku-değiştir-yaz TEK işlemde: aynı anda açık iki sekme birbirinin yazdığını ezmez.
    // f(eski değer) → [yeni değer, dönüş]; yeni değer undefined ise yazılmaz
    updateMeta: (key, f) => tx('meta', 'readwrite', t => new Promise((res, rej) => {
      const s = t.objectStore('meta'), r = s.get(key);
      r.onsuccess = () => { try { const [v, out] = f(r.result ? r.result.value : undefined); if (v !== undefined) s.put({ key, value: v }); res(out); } catch (e) { rej(e); } };
      r.onerror = () => rej(r.error);
    })),
    // soru + resim tek işlemde (yarım kayıt kalmaz)
    saveQuestions: (items) => tx(['questions', 'images'], 'readwrite', t => {
      const qs = t.objectStore('questions'), im = t.objectStore('images');
      for (const { q, blob } of items) { qs.put(q); if (blob) im.put({ id: q.id, blob }); }
    }),
    // geri yükleme: sorular, resimler, kitaplar ve ayarlar TEK işlemde yazılır.
    // Herhangi bir hata (ör. yer kalmadı) olursa hiçbiri yazılmaz.
    applyRestore: ({ questions = [], books = [], meta = [], cards = [] }) => tx(['questions', 'images', 'books', 'meta', 'cards'], 'readwrite', t => {
      const qs = t.objectStore('questions'), im = t.objectStore('images'), bs = t.objectStore('books'), ms = t.objectStore('meta'), cs = t.objectStore('cards');
      for (const { q, blob } of questions) { qs.put(q); if (blob) im.put({ id: q.id, blob }); }
      books.forEach(b => bs.put(b)); meta.forEach(m => putMeta(ms, m)); cards.forEach(c => cs.put(c));
    }),
    // geri yüklemeyi geri alma: silinecekler, geri konacak kayıtlar ve resimler tek işlemde
    // stamp verilirse: soru ve kart işlemleri yalnız kayıt AYNI işlem içinde hâlâ bu damgayı taşıyorsa uygulanır
    // (geri yüklemeden sonra başka sekmede çözülen/düzenlenen kayıt silinmez, eskisiyle ezilmez)
    applyUndo: ({ delQ = [], putQ = [], putImg = [], delImg = [], delBooks = [], putBooks = [], meta = [], delMeta = [], delCards = [], putCards = [], stamp }) => tx(['questions', 'images', 'books', 'meta', 'cards'], 'readwrite', t => {
      const qs = t.objectStore('questions'), im = t.objectStore('images'), bs = t.objectStore('books'), ms = t.objectStore('meta'), cs = t.objectStore('cards');
      // önce bütün okumalar istenir, yazmalar sonuçlar gelince yapılır: okumalar hep geri alma öncesi hali görür
      const plan = (store, ops) => {
        const by = new Map(); for (const [id, f] of ops) (by.get(id) || by.set(id, []).get(id)).push(f);
        for (const [id, fs] of by) {
          if (stamp == null) { fs.forEach(f => f()); continue; }
          const r = store.get(id); r.onsuccess = () => { if (r.result && r.result.rv === stamp) fs.forEach(f => f()); };
        }
      };
      plan(cs, [...delCards.map(id => [id, () => cs.delete(id)]), ...putCards.map(c => [c.id, () => cs.put(c)])]);
      plan(qs, [...delQ.map(id => [id, () => { qs.delete(id); im.delete(id); }]), ...putQ.map(q => [q.id, () => qs.put(q)]),
        ...putImg.map(r => [r.id, () => im.put(r)]), ...delImg.map(id => [id, () => im.delete(id)])]);
      // kitap: işlem anında hâlâ ona bağlı (silinmeyecek) bir soru varsa silinmez
      if (delBooks.length) {
        const dq = new Set(delQ), r = qs.getAll();
        r.onsuccess = () => {
          const used = new Set(r.result.filter(q => q.bookId && !(dq.has(q.id) && (stamp == null || q.rv === stamp))).map(q => q.bookId));
          delBooks.forEach(id => { if (!used.has(id)) bs.delete(id); });
        };
      }
      putBooks.forEach(b => bs.put(b)); meta.forEach(m => putMeta(ms, m)); delMeta.forEach(k => ms.delete(k));
    }),
    deleteQuestionHard: (id) => tx(['questions', 'images'], 'readwrite', t => { t.objectStore('questions').delete(id); t.objectStore('images').delete(id); }),
    // uygulama modu (lise / 2. sınıf) cihaza aittir, "tüm verileri sil" sonrası da kalır
    clearAll: () => tx(['questions', 'images', 'books', 'bookfiles', 'meta', 'cards'], 'readwrite', t => {
      for (const n of ['questions', 'images', 'books', 'bookfiles', 'cards']) t.objectStore(n).clear();
      const ms = t.objectStore('meta'), r = ms.get('mode');
      r.onsuccess = () => { ms.clear(); if (r.result) ms.put(r.result); };
    }),
    dataURLToBlob
  });
})(window);
