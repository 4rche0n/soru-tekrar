/* Soru Tekrar — arayüz, tekrar sistemi, içe aktarma, analiz ve yedekleme */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const LETTERS = ['A', 'B', 'C', 'D', 'E'];
  const MIN = 60000, DAY = 86400000;
  const LEARNED_IVL = 21;          // 21+ gün aralığa ulaşan soru "öğrenildi" sayılır
  const TRASH_DAYS = 30;
  const REASONS = Catalog.REASONS;
  const reasonLabel = (id) => (REASONS.find(r => r.id === id) || {}).label || '';
  const tick = () => new Promise(r => setTimeout(r, 0));

  const toast = (msg, ms = 2400) => { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms); };
  const fmtTime = (ms) => { const s = Math.round(ms / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  const fmtSec = (ms) => ms == null ? '–' : (ms < 60000 ? `${Math.round(ms / 1000)} sn` : `${(ms / 60000).toFixed(1)} dk`);
  const fmtDays = (d) => d < 1 ? 'bugün' : d === 1 ? 'yarın' : d < 30 ? `${d} gün sonra` : `${Math.round(d / 30)} ay sonra`;
  const qLabel = (q) => `${q.test != null ? 'Test-' + q.test + ' · ' : ''}${q.no != null ? 'Soru ' + q.no : q.source === 'foto' ? 'Fotoğraf' : 'Soru ?'}${q.printed != null ? ' · s.' + q.printed : ''}`;
  // sorunun şıkları: fotoğrafla eklenen 3/4 şıklı sorularda A–C / A–D, diğerlerinde A–E
  const lettersOf = (q) => LETTERS.slice(0, q && (q.choices === 3 || q.choices === 4) ? q.choices : 5);
  const trSort = (a, b) => String(a).localeCompare(String(b), 'tr');
  const lower = (s) => String(s || '').toLocaleLowerCase('tr');
  const uniq = (arr) => [...new Set(arr.filter(Boolean))];
  // Gün sınırı gece 04:00 (daily.js'te tanımlı; kartlar ve plan aynı günü kullansın)
  const { dayStart, dayKey } = Daily;

  // ---------------------------------------------------------------------
  // durum
  // ---------------------------------------------------------------------
  let Q = [];            // tüm sorular (silinenler dahil; resimsiz)
  let BOOKS = [];
  let PREFS = { fav: { ders: [], kaynak: [], konu: [] }, recent: { ders: [], kaynak: [], konu: [] }, custom: { ders: [], konu: {}, kaynak: {} } };
  let BACKUP = { last: 0, changes: 0 };
  // Uygulama modu: 'yks' (lise) ya da 'sinif2' (ilkokul 2. sınıf: yalnız o dersler, sade ekran). Cihaza özel, meta'da 'mode'.
  let MODE = 'yks';
  function applyMode(m) {
    MODE = m === 'sinif2' ? 'sinif2' : 'yks';
    Catalog.setMode(MODE);
    document.body.classList.toggle('kid', MODE === 'sinif2'); document.documentElement.classList.toggle('kid', MODE === 'sinif2');
    $('.brand span:last-child').textContent = MODE === 'sinif2' ? 'Soru Tekrar · 2. sınıf' : 'Soru Tekrar';
    $('.pad-hint').textContent = MODE === 'sinif2' ? 'Parmakla ya da kalemle yaz, iki parmakla kaydır' : 'Kalemle yaz, parmakla kaydır';
    if (MODE === 'sinif2' && $('#view-cards').classList.contains('active')) show('study');
    // ders seçicide artık listede olmayan ders kaldıysa temizle
    ['ph-ders', 'ph-konu', 'ph-kaynak'].forEach(id => { const v = pickerValue(id); if (v && id === 'ph-ders' && !optionsFor('ders').includes(v)) setPicker(id, ''); });
  }
  async function setMode(m) { await DB.setMeta('mode', m); applyMode(m); refreshFilters(); updateHome(); renderModeBox(); }
  function chooseMode() {
    return new Promise(res => {
      openModal(`<h2>Bu uygulamayı kim kullanacak?</h2>
        <p class="muted">Sonradan Yedek sekmesinden değiştirebilirsin.</p>
        <div class="mode-pick"><button class="btn primary lg" data-m="sinif2">İlkokul 2. sınıf</button><button class="btn soft lg" data-m="yks">Lise (YKS)</button></div>`);
      $('#modal-box').addEventListener('click', async e => { const b = e.target.closest('[data-m]'); if (!b) return; await DB.setMeta('mode', b.dataset.m); applyMode(b.dataset.m); closeModal(); res(); });
    });
  }
  // Hazır soru paketleri (app/paketler): her soru sabit kimlikle eklenir, ikinci kez eklenmez
  const pkId = (pid, f) => `paket|${pid}|${f.replace(/\.jpg$/, '')}`;
  async function renderPacks() {
    const el = $('#pk-list'); if (!el || MODE !== 'sinif2') return;
    let list = [];
    try { list = await (await fetch('paketler/index.json', { cache: 'no-cache' })).json(); }
    catch (e) { el.innerHTML = '<p class="muted small">Hazır soru listesi için internet gerekiyor.</p>'; return; }
    el.innerHTML = list.filter(p => p.mod === MODE).map(p => {
      const n = Q.filter(q => q.id.startsWith(`paket|${p.id}|`)).length;
      return `<div class="pk-row"><div><b>${esc(p.ad)}</b><div class="muted small">${p.adet} soru${n ? ` · ${n} eklendi` : ''}</div></div>
        ${n >= p.adet ? '<span class="muted small">Eklendi</span>' : `<button class="btn primary" data-pk="${esc(p.id)}">${n ? 'Kalanları ekle' : 'Ekle'}</button>`}</div>`;
    }).join('') || '<p class="muted small">Şimdilik hazır soru yok.</p>';
  }
  // Paketi kurar: yeni soruları ekler; paket sürümü (ver) arttıysa eklenmiş soruların cevabını/resmini günceller (geçmiş korunur)
  async function installPack(pk, getBlob, onStep) {
    if (!pk || !pk.id || !Array.isArray(pk.sorular)) throw new Error('Bu bir soru paketi değil.');
    const byId = new Map(Q.map(q => [q.id, q])), items = [], now = Date.now(); let added = 0, fixed = 0;
    for (const [i, s] of pk.sorular.entries()) {
      const id = pkId(pk.id, s.file), old = byId.get(id);
      if (old && (old.pkVer || 1) >= (pk.ver || 1)) continue;
      const blob = await getBlob(s.file); if (!blob) throw new Error('Resim bulunamadı: ' + s.file);
      if (old) { old.answer = s.answer; old.pkVer = pk.ver || 1; old.updated = Date.now(); delete old.rv; items.push({ q: old, blob }); fixed++; }
      else {
        const q = normalizeQ({ id, source: 'paket', ders: pk.ders || 'BİLSEM', kaynak: pk.kaynak || '', konu: s.konu || 'Diğer', test: pk.banka ? (s.test ?? null) : null, no: s.no ?? null, printed: null, page: null, file: null, bookId: null, crop: null,
          answer: s.answer || null, myAnswer: null, choices: pk.choices || 4, pkVer: pk.ver || 1, wrong: false, star: false, hasImg: true,
          ivl: 0, ease: 2.3, lapses: 0, reps: 0, due: pk.banka ? BANK_DUE : now + i, history: [], created: now + i, updated: now + i, deleted: null });
        if (pk.banka) q.bank = true; // soru bankası: çözülene kadar tekrar planına girmez
        items.push({ blob, q });
        added++;
      }
      if (onStep) onStep(items.length);
    }
    if (items.length) { await DB.saveQuestions(items); items.forEach(it => dropImg(it.q.id)); await markChanged(items.length); await reload(); }
    return { added, fixed };
  }
  const packMsg = (r) => r.added || r.fixed ? `${r.added ? r.added + ' soru eklendi' : ''}${r.added && r.fixed ? ', ' : ''}${r.fixed ? r.fixed + ' soru düzeltildi' : ''}. "Çalış"tan başlayabilirsin.` : 'Bu sorular zaten ekli.';
  async function addPack(pid, btn) {
    btn.disabled = true; btn.textContent = 'Ekleniyor…';
    try {
      const pk = await (await fetch(`paketler/${pid}/paket.json`, { cache: 'no-cache' })).json();
      const r = await installPack(pk, async f => { const res = await fetch(`paketler/${pk.id}/${f}`); return res.ok ? res.blob() : null; }, n => { btn.textContent = `Ekleniyor… ${n}`; });
      toast(packMsg(r));
    } catch (e) { console.error(e); toast('Eklenemedi: ' + e.message, 5000); }
    renderPacks();
  }
  // Paket dosyası (.zip: paket.json + resimler) cihazdan yüklenir; internete konmayan paketler için
  async function addPackFile(file) {
    const st = $('#pk-file-status'); st.textContent = 'Okunuyor…';
    try {
      const zip = await Zip.read(file), txt = await zip.text('paket.json'); if (!txt) throw new Error('Dosyada paket.json yok.');
      const pk = JSON.parse(txt);
      const r = await installPack(pk, async f => { const b = await zip.blob(f); return b ? new Blob([b], { type: 'image/jpeg' }) : null; }, n => { st.textContent = `Ekleniyor… ${n}`; });
      st.textContent = `${pk.ad || pk.id}: ${packMsg(r)}`; toast(packMsg(r));
    } catch (e) { console.error(e); st.textContent = 'Yüklenemedi: ' + e.message; }
    renderPacks();
  }
  // Paket düzeltildiyse (ver arttıysa) eklenmiş soruların cevabını ve resmini güncelle; çözüm geçmişi korunur
  async function syncPacks() {
    if (MODE !== 'sinif2') return;
    let list = []; try { list = await (await fetch('paketler/index.json', { cache: 'no-cache' })).json(); } catch (e) { return; }
    for (const { id: pid } of list) {
      if (!Q.some(q => q.id.startsWith(`paket|${pid}|`))) continue;
      try {
        const pk = await (await fetch(`paketler/${pid}/paket.json`, { cache: 'no-cache' })).json();
        const have = new Set(Q.filter(q => q.id.startsWith(`paket|${pid}|`)).map(q => q.id));
        pk.sorular = pk.sorular.filter(s => have.has(pkId(pk.id, s.file))); // yalnız düzeltme: eksikleri kendiliğinden ekleme
        await installPack(pk, async f => { const res = await fetch(`paketler/${pk.id}/${f}`); return res.ok ? res.blob() : null; });
      } catch (e) { console.warn('paket eşitlenemedi', pid, e); }
    }
  }
  // ---------------------------------------------------------------------
  // Soru bankası: kitaplardan kesilmiş paketler gizli GitHub deposunda; kişisel erişim anahtarıyla çekilir
  // ---------------------------------------------------------------------
  const BANK_REPO = '4rche0n/soru-bankasi', BANK_DUE = 8.64e15, BANK_SESSION = 20;
  const BANK = { token: '' };
  const bankQs = () => Q.filter(q => q.bank && !q.deleted);
  const normKonu = (s) => String(s || '').toLocaleLowerCase('tr').replace(/[^a-zçğıöşü0-9]/g, '');
  async function bankFetch(path) {
    const url = `https://api.github.com/repos/${BANK_REPO}/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
    let r;
    try { r = await fetch(url, { headers: { Authorization: `Bearer ${BANK.token}`, Accept: 'application/vnd.github.raw+json' }, cache: 'no-store' }); }
    catch (e) { throw new Error('İnternete bağlanılamadı.'); }
    if (r.status === 401 || r.status === 403) throw new Error('Erişim anahtarı geçersiz ya da süresi dolmuş.');
    if (!r.ok) throw new Error('Bulunamadı: ' + path);
    return r;
  }
  async function renderBank() {
    const el = $('#bank-list'); if (!el || MODE === 'sinif2') return;
    if (!BANK.token) {
      el.innerHTML = `<p class="muted small">Bir kez erişim anahtarını gir (GitHub › Settings › Developer settings › Fine-grained tokens; yalnız <b>soru-bankasi</b> deposu, Contents: Read-only). Anahtar yalnız bu iPad'de saklanır.</p>
        <div class="bank-key"><input id="bank-token" type="password" autocomplete="off" placeholder="github_pat_…"><button class="btn primary" id="bank-save">Kaydet</button></div>`;
      return;
    }
    el.innerHTML = '<p class="muted small">Liste yükleniyor…</p>';
    let list;
    try { list = await (await bankFetch('paketler/index.json')).json(); }
    catch (e) { el.innerHTML = `<p class="bad-text small">${esc(e.message)}</p><button class="btn ghost sm" id="bank-forget">Anahtarı değiştir</button>`; return; }
    const ders = [...new Set(list.map(p => p.ders))].sort(trSort);
    el.innerHTML = ders.map(d => `<h3 class="bank-ders">${esc(d)}</h3>` + list.filter(p => p.ders === d).map(p => {
      const mine = Q.filter(q => q.id.startsWith(`paket|${p.id}|`)), fresh = mine.filter(q => q.bank && !q.deleted && !q.history.length).length;
      return `<div class="pk-row"><div><b>${esc(p.konu || p.ad)}</b><div class="muted small">${esc(p.kaynak || '')} · ${p.adet} soru${mine.length ? ` · ${fresh} çözülmemiş` : ''}</div></div>
        <div class="row">${mine.length < p.adet ? `<button class="btn ${mine.length ? 'soft' : 'primary'} sm" data-bank-add="${esc(p.id)}">${mine.length ? 'Kalanları indir' : 'İndir'}</button>` : ''}
        ${fresh ? `<button class="btn primary sm" data-bank-go="${esc(p.id)}">Çöz</button>` : ''}</div></div>`;
    }).join('')).join('') + `<p class="muted small" style="margin-top:12px">Doğru çözdüğün soru bankada kalır. Yanlış yaptığın ya da tahminle bildiğin soru tekrar listesine geçer. <button class="btn ghost sm" id="bank-forget">Anahtarı değiştir</button></p>`;
  }
  async function bankAdd(pid, btn) {
    btn.disabled = true; btn.textContent = 'İndiriliyor…';
    try {
      const pk = await (await bankFetch(`paketler/${pid}/paket.json`)).json(); pk.banka = true;
      const r = await installPack(pk, async f => (await bankFetch(`paketler/${pk.id}/${f}`)).blob(), n => { btn.textContent = `İndiriliyor… ${n}`; });
      toast(r.added ? `${r.added} soru indirildi. "Çöz"e dokunarak başlayabilirsin.` : 'Bu sorular zaten var.');
    } catch (e) { console.error(e); toast('İndirilemedi: ' + e.message, 5000); }
    renderBank();
  }
  function bankStart(qs) {
    const ids = qs.filter(q => !q.history.length).sort((a, b) => (a.test ?? 0) - (b.test ?? 0) || (a.no ?? 0) - (b.no ?? 0)).slice(0, BANK_SESSION).map(q => q.id);
    if (!ids.length) return toast('Bu konuda çözülmemiş soru kalmadı.');
    startSession(ids);
  }
  document.addEventListener('click', async e => {
    const add = e.target.closest('[data-bank-add]'); if (add && !add.disabled) return bankAdd(add.dataset.bankAdd, add);
    const go = e.target.closest('[data-bank-go]'); if (go) return bankStart(bankQs().filter(q => q.id.startsWith(`paket|${go.dataset.bankGo}|`)));
    if (e.target.closest('#bank-save')) {
      const t = $('#bank-token').value.trim(); if (!t) return toast('Anahtarı yapıştır.');
      BANK.token = t; await DB.setMeta('bankToken', t); renderBank();
    } else if (e.target.closest('#bank-forget')) {
      if (!confirm('Kayıtlı erişim anahtarı silinsin mi? İndirilmiş sorular kalır.')) return;
      BANK.token = ''; await DB.setMeta('bankToken', ''); renderBank();
    }
  });
  document.addEventListener('change', e => { if (e.target.id === 'pk-file' && e.target.files[0]) { addPackFile(e.target.files[0]); e.target.value = ''; } });
  document.addEventListener('click', e => { const b = e.target.closest('[data-pk]'); if (b && !b.disabled) addPack(b.dataset.pk, b); });
  function renderModeBox() {
    const el = $('#mode-box'); if (!el) return;
    el.innerHTML = `<h2>Uygulama modu</h2><p class="muted">Şu an: <b>${MODE === 'sinif2' ? 'İlkokul 2. sınıf' : 'Lise (YKS)'}</b>. Mod değişince eklenmiş sorular silinmez; sadece ders listesi ve ekranlar değişir.</p>
      <div class="actions"><button class="btn soft" id="mode-switch">${MODE === 'sinif2' ? 'Lise (YKS) moduna geç' : 'İlkokul 2. sınıf moduna geç'}</button></div>`;
    $('#mode-switch').onclick = async () => { if (!confirm('Mod değiştirilsin mi?')) return; await setMode(MODE === 'sinif2' ? 'yks' : 'sinif2'); toast('Mod değişti.'); };
  }
  // soru bankasındaki (henüz tekrar listesine geçmemiş) sorular tekrar, analiz ve listelere girmez
  const live = () => Q.filter(q => !q.deleted && !q.bank);

  async function reload() { Q = await DB.all(); Q.forEach(normalizeQ); refreshFilters(); updateHome(); }
  // Kayıt biçimini her zaman güvenli hale getirir (eski sürümler, bozuk ya da elle düzenlenmiş yedekler):
  // yanlış tipteki alanlar uygulamayı çökertmesin
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const str = (v, d = '') => (typeof v === 'string' ? v : v == null ? d : String(v));
  function normalizeQ(q) {
    q.history = Array.isArray(q.history) ? q.history.filter(h => h && typeof h === 'object' && isFinite(h.t)) : [];
    if (q.ivl == null) { const I = [0, 1, 3, 7, 14, 30, 60]; q.ivl = I[q.box || 0] || 0; }
    q.ivl = num(q.ivl, 0); q.ease = num(q.ease, 2.3); q.due = num(q.due, Date.now());
    q.lapses = num(q.lapses, q.history.filter(h => !h.ok).length);
    q.ders = str(q.ders, 'Diğer'); q.kaynak = str(q.kaynak); q.konu = str(q.konu, 'Diğer');
    if (q.no != null && typeof q.no !== 'number') q.no = num(+q.no, null);
    if (q.answer != null && !LETTERS.includes(q.answer)) q.answer = null;
    if (q.myAnswer != null && !LETTERS.includes(q.myAnswer)) q.myAnswer = null;
    if (q.note != null && (typeof q.note !== 'string' || !q.note.trim())) delete q.note;
    if (q.choices != null && q.choices !== 3 && q.choices !== 4 && q.choices !== 5) q.choices = null;
    if (q.choices === 3 || q.choices === 4) { // 4 şıklı soruda E, 3 şıklıda D ve E olamaz
      const L = LETTERS.slice(0, q.choices);
      if (q.answer != null && !L.includes(q.answer)) q.answer = null; if (q.myAnswer != null && !L.includes(q.myAnswer)) q.myAnswer = null;
    }
    if (q.printed != null && typeof q.printed !== 'number') q.printed = num(+q.printed, null);
    return q;
  }
  async function savePrefs() { await DB.setMeta('prefs', PREFS); }
  async function markChanged(n = 1) { BACKUP.changes += n; await DB.setMeta('backup', BACKUP); }
  async function saveQ(q, blob) { q.updated = Date.now(); delete q.rv; await DB.saveQuestions([{ q, blob }]); if (blob) dropImg(q.id); await markChanged(1); }

  // ---------------------------------------------------------------------
  // resimler: IndexedDB'den gerektiğinde yüklenir, son kullanılan 250 tanesi önbellekte
  // ---------------------------------------------------------------------
  const imgCache = new Map();
  async function imgURL(id) {
    if (imgCache.has(id)) { const u = imgCache.get(id); imgCache.delete(id); imgCache.set(id, u); return u; }
    const r = await DB.images.get(id); if (!r || !r.blob) return '';
    const u = URL.createObjectURL(r.blob); imgCache.set(id, u);
    if (imgCache.size > 250) { const [k, v] = imgCache.entries().next().value; URL.revokeObjectURL(v); imgCache.delete(k); }
    return u;
  }
  function dropImg(id) { const u = imgCache.get(id); if (u) { URL.revokeObjectURL(u); imgCache.delete(id); } }
  const lazyObs = 'IntersectionObserver' in window ? new IntersectionObserver((ents) => {
    for (const e of ents) if (e.isIntersecting) { lazyObs.unobserve(e.target); loadImgEl(e.target); }
  }, { rootMargin: '400px' }) : null;
  async function loadImgEl(el) { const u = await imgURL(el.dataset.img); if (u) el.src = u; }
  function hydrateImgs(root) { $$('img[data-img]:not([src])', root).forEach(el => lazyObs ? lazyObs.observe(el) : loadImgEl(el)); }

  // ---------------------------------------------------------------------
  // tekrar sistemi (aralıklı tekrar)
  // Yanlış → 10 dk sonra yeniden (aynı oturumda da tekrar sorulur), kolaylık azalır.
  // Zorlandım → aralık yavaş büyür. Rahat → aralık kolaylık katsayısıyla büyür.
  // ---------------------------------------------------------------------
  const dueAfterDays = (now, d) => dayStart(now) + d * DAY;
  // yeni eklenen sorunun ilk tekrarı ertesi sabah: aynı gün, cevap henüz akıldayken çözmek öğretmiyor
  const firstDue = (now) => (MODE === 'sinif2' ? now : dueAfterDays(now, 1));
  function nextState(q, g, now = Date.now()) {
    let ivl = q.ivl || 0, ease = q.ease || 2.3, due;
    // boş ("Çözemedim") yanlış gibi zamanlanır; geçmişte g: 'blank' ile ayrı durur
    if (g === 'wrong' || g === 'blank') { ivl = 0; ease = Math.max(1.3, ease - 0.2); due = now + 10 * MIN; }
    // tahminle doğru: bilinmiyor sayılır, yarın yeniden gelir (kolaylık değişmez, yanlış sayılmaz)
    else if (g === 'guess') { ivl = 1; due = dueAfterDays(now, 1); }
    else if (g === 'hard') { ivl = ivl < 1 ? 1 : Math.min(180, Math.max(ivl + 1, Math.round(ivl * 1.2))); ease = Math.max(1.3, ease - 0.15); due = dueAfterDays(now, ivl); }
    else { ivl = ivl < 1 ? 3 : Math.min(180, Math.max(ivl + 2, Math.round(ivl * ease))); ease = Math.min(3, ease + 0.05); due = dueAfterDays(now, ivl); }
    return { ivl, ease: Math.round(ease * 100) / 100, due };
  }
  function applyGrade(q, g, now = Date.now()) {
    Object.assign(q, nextState(q, g, now));
    q.reps = (q.reps || 0) + 1; q.last = now;
    if (g === 'wrong' || g === 'blank') q.lapses = (q.lapses || 0) + 1;
  }
  const isDue = (q) => (q.due ?? 0) <= Date.now();
  const isLearned = (q) => (q.ivl || 0) >= LEARNED_IVL;
  function stats(q) {
    const h = (q.history || []).filter(x => !x.rq);
    const wrong = h.filter(x => !x.ok).length;
    const times = h.filter(x => x.ms).map(x => x.ms);
    return { tries: h.length, wrong, right: h.length - wrong, avgMs: times.length ? times.reduce((a, b) => a + b, 0) / times.length : null };
  }
  const weakness = (q) => { const s = stats(q); return (q.wrong ? 1 : 0) + (q.lapses || 0) * 2 - s.right * 0.4 + (q.ease ? (2.5 - q.ease) : 0); };
  const isLeech = (q) => (q.lapses || 0) >= 2 && !isLearned(q);

  // ---------------------------------------------------------------------
  // filtre açılır listeleri (var olan verilere göre)
  // ---------------------------------------------------------------------
  function fillSelect(sel, values, allLabel = 'Hepsi') {
    const cur = sel.value;
    sel.innerHTML = `<option value="">${allLabel}</option>` + values.map(v => `<option>${esc(v)}</option>`).join('');
    if (values.includes(cur)) sel.value = cur;
  }
  function refreshFilters() {
    const L = live(), dersler = uniq(L.map(q => q.ders)).sort(trSort);
    for (const id of ['#st-ders', '#ls-ders']) fillSelect($(id), dersler);
    // Analiz filtresinde yalnız sayaçla çalışılan dersler de seçilebilsin
    fillSelect($('#sa-ders'), uniq([...dersler, ...Daily.sessions().map(s => s.ders)]).sort(trSort));
    refreshKonu('#st-ders', '#st-konu'); refreshKonu('#ls-ders', '#ls-konu');
    updateStudyCount();
  }
  function refreshKonu(dersSel, konuSel) {
    const d = $(dersSel).value;
    fillSelect($(konuSel), uniq(live().filter(q => !d || q.ders === d).map(q => q.konu)).sort(trSort));
  }
  const byFilter = (d, k) => live().filter(q => (!d || q.ders === d) && (!k || q.konu === k));

  // ---------------------------------------------------------------------
  // sekmeler
  // ---------------------------------------------------------------------
  function show(view) {
    if (view === 'timer' && MODE === 'sinif2') view = 'study'; // sayaç YKS'ye özgü
    if (view !== 'study' && window.Pad) Pad.end(); // sekme değişirken yarım kalan kalem çizgisini bitir
    $$('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
    if (view === 'list') renderList(true);
    if (view === 'stats') renderStats();
    if (view === 'study') { updateStudyCount(); updateHome(); }
    if (view === 'backup') { renderBackup(); renderModeBox(); }
    if (view === 'import') { renderPacks(); renderBank(); }
    if (view === 'cards' && window.Cards) Cards.renderHome();
    if (view === 'timer' && window.Timer) Timer.render();
    window.scrollTo({ top: 0 });
  }
  $('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) show(b.dataset.view); });
  // sayfa içi "şuraya git" düğmeleri (Sayaç / Analiz panelleri)
  document.addEventListener('click', e => { const b = e.target.closest('[data-tmgo]'); if (b) { closeModal(); show(b.dataset.tmgo); } });

  // ---------------------------------------------------------------------
  // modal, tam ekran görüntüleyici
  // ---------------------------------------------------------------------
  function openModal(html, cls = '') { $('#modal-box').className = 'modal-box ' + cls; $('#modal-box').innerHTML = html; $('#modal').classList.remove('hidden'); }
  function closeModal() { $('#modal').classList.add('hidden'); $('#modal-box').innerHTML = ''; }
  // "locked" pencereler (kırpma) dışına dokununca kapanmaz; yanlışlıkla iş kaybı olmasın
  $('#modal').addEventListener('click', e => { if ((e.target.id === 'modal' && !$('#modal-box').classList.contains('locked')) || e.target.closest('[data-close]')) closeModal(); });

  const V = { s: 1, x: 0, y: 0, pts: new Map(), start: null };
  function openViewer(src) {
    if (!src) return;
    $('#viewer-img').src = src; V.s = 1; V.x = V.y = 0; applyV();
    $('#viewer').classList.remove('hidden');
  }
  function applyV() { $('#viewer-img').style.transform = `translate(${V.x}px, ${V.y}px) scale(${V.s})`; }
  function zoomTo(s) { V.s = Math.min(6, Math.max(1, s)); if (V.s === 1) V.x = V.y = 0; applyV(); }
  $('#viewer').addEventListener('click', e => {
    const z = e.target.closest('[data-z]')?.dataset.z;
    if (z === 'close') $('#viewer').classList.add('hidden');
    if (z === 'in') zoomTo(V.s * 1.5); if (z === 'out') zoomTo(V.s / 1.5); if (z === 'reset') zoomTo(1);
  });
  const stage = $('.viewer-stage');
  let lastTap = 0;
  stage.addEventListener('pointerdown', e => {
    stage.setPointerCapture(e.pointerId); V.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (V.pts.size === 1) {
      const now = Date.now(); if (now - lastTap < 300) zoomTo(V.s > 1 ? 1 : 2.5); lastTap = now;
    }
    V.start = { s: V.s, x: V.x, y: V.y, pts: [...V.pts.values()].map(p => ({ ...p })) };
  });
  stage.addEventListener('pointermove', e => {
    if (!V.pts.has(e.pointerId)) return;
    V.pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const P = [...V.pts.values()], S0 = V.start; if (!S0) return;
    if (P.length >= 2 && S0.pts.length >= 2) {
      const d0 = Math.hypot(S0.pts[0].x - S0.pts[1].x, S0.pts[0].y - S0.pts[1].y), d1 = Math.hypot(P[0].x - P[1].x, P[0].y - P[1].y);
      V.s = Math.min(6, Math.max(1, S0.s * d1 / Math.max(1, d0)));
    } else if (P.length === 1 && V.s > 1) { V.x = S0.x + P[0].x - S0.pts[0].x; V.y = S0.y + P[0].y - S0.pts[0].y; }
    applyV();
  });
  const endPtr = e => { V.pts.delete(e.pointerId); V.start = { s: V.s, x: V.x, y: V.y, pts: [...V.pts.values()].map(p => ({ ...p })) }; if (V.s === 1) { V.x = V.y = 0; applyV(); } };
  stage.addEventListener('pointerup', endPtr); stage.addEventListener('pointercancel', endPtr);
  stage.addEventListener('wheel', e => { e.preventDefault(); zoomTo(V.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15)); }, { passive: false });

  // ---------------------------------------------------------------------
  // ders / konu / kaynak seçici (hazır liste + favoriler + son kullanılanlar + kendi ekledikleri)
  // ---------------------------------------------------------------------
  const favKey = (kind, ders, v) => kind === 'konu' ? `${ders}::${v}` : v;
  function optionsFor(kind, ders) {
    if (kind === 'ders') return uniq([...Catalog.dersler, ...PREFS.custom.ders, ...live().map(q => q.ders), ...BOOKS.map(b => b.ders)]);
    if (kind === 'konu') return uniq([...Catalog.konular(ders), ...(PREFS.custom.konu[ders] || []), ...live().filter(q => q.ders === ders).map(q => q.konu), ...BOOKS.filter(b => b.ders === ders).flatMap(b => b.pages.map(p => p.konu))]);
    return uniq([...Catalog.kaynaklar(ders), ...(PREFS.custom.kaynak[ders] || []), ...live().filter(q => q.ders === ders).map(q => q.kaynak), ...BOOKS.filter(b => b.ders === ders).map(b => b.kaynak)]);
  }
  function openPicker({ kind, ders, current, onPick }) {
    const title = { ders: 'Ders seç', konu: `Konu seç${ders ? ' · ' + ders : ''}`, kaynak: `Kaynak seç${ders ? ' · ' + ders : ''}` }[kind];
    openModal(`<div class="pick-sheet"><div class="row between"><h3>${esc(title)}</h3><button data-close>Kapat</button></div>
      <span class="search"><svg><use href="#i-search"/></svg><input id="pkr-q" type="search" placeholder="Ara ya da yeni ekle…" autocomplete="off"></span>
      <div id="pkr-list"></div></div>`, 'narrow');
    const render = () => {
      const all = optionsFor(kind, ders), q = lower($('#pkr-q').value.trim());
      const favs = PREFS.fav[kind].filter(k => kind !== 'konu' || k.startsWith(ders + '::')).map(k => kind === 'konu' ? k.split('::')[1] : k).filter(v => all.includes(v) || kind !== 'konu');
      const recents = PREFS.recent[kind].filter(k => kind !== 'konu' || k.startsWith(ders + '::')).map(k => kind === 'konu' ? k.split('::')[1] : k).filter(v => !favs.includes(v));
      const match = (v) => !q || lower(v).includes(q);
      const row = (v) => { const fk = favKey(kind, ders, v), on = PREFS.fav[kind].includes(fk);
        return `<div class="opt ${v === current ? 'sel' : ''}" data-v="${esc(v)}"><span class="t">${esc(v)}</span><button class="fav ${on ? 'on' : ''}" data-fav="${esc(v)}" title="Favori"><svg><use href="#i-star"/></svg></button></div>`; };
      let html = '';
      const F = favs.filter(match), R = recents.filter(match).slice(0, 6), A = all.filter(v => match(v) && !F.includes(v) && !R.includes(v));
      if (F.length) html += `<div class="sheet-sec">Favoriler</div><div class="opt-list">${F.map(row).join('')}</div>`;
      if (R.length) html += `<div class="sheet-sec">Son kullanılanlar</div><div class="opt-list">${R.map(row).join('')}</div>`;
      if (A.length) html += `<div class="sheet-sec">${F.length || R.length ? 'Tümü' : 'Seçenekler'}</div><div class="opt-list">${A.map(row).join('')}</div>`;
      const typed = $('#pkr-q').value.trim();
      if (typed && !all.some(v => lower(v) === lower(typed))) html += `<div class="opt-list"><div class="opt add" data-add="1"><span class="t">+ "${esc(typed)}" ekle</span></div></div>`;
      if (!html) html = '<p class="muted">Sonuç yok.</p>';
      $('#pkr-list').innerHTML = html;
    };
    $('#pkr-q').addEventListener('input', render);
    $('#pkr-list').addEventListener('click', async e => {
      const fav = e.target.closest('[data-fav]');
      if (fav) { e.stopPropagation(); const fk = favKey(kind, ders, fav.dataset.fav), L = PREFS.fav[kind]; const i = L.indexOf(fk); i >= 0 ? L.splice(i, 1) : L.unshift(fk); await savePrefs(); render(); return; }
      const opt = e.target.closest('.opt'); if (!opt) return;
      let v = opt.dataset.v;
      if (opt.dataset.add) {
        v = $('#pkr-q').value.trim();
        if (kind === 'ders') PREFS.custom.ders.push(v); else (PREFS.custom[kind][ders] ||= []).push(v);
      }
      const rk = favKey(kind, ders, v), R = PREFS.recent[kind];
      const i = R.indexOf(rk); if (i >= 0) R.splice(i, 1); R.unshift(rk); R.length = Math.min(R.length, 12);
      await savePrefs(); closeModal(); onPick(v);
    });
    render();
    if (matchMedia('(hover: hover)').matches) $('#pkr-q').focus();
  }
  const pickerValue = (id) => $('#' + id).dataset.value || '';
  function setPicker(id, v) { const b = $('#' + id); b.dataset.value = v || ''; b.innerHTML = v ? `<span>${esc(v)}</span>` : '<span class="ph">Seç…</span>'; }
  $$('.picker').forEach(b => setPicker(b.id, ''));
  document.addEventListener('click', e => {
    const b = e.target.closest('button.picker'); if (!b || !b.id) return;
    const kind = b.dataset.kind, ders = b.dataset.dersFrom ? pickerValue(b.dataset.dersFrom) : '';
    if (kind !== 'ders' && !ders) return toast('Önce ders seç.');
    openPicker({ kind, ders, current: b.dataset.value, onPick: (v) => {
      setPicker(b.id, v);
      if (kind === 'ders') $$(`.picker[data-ders-from="${b.id}"]`).forEach(x => setPicker(x.id, ''));
      if (b.id.startsWith('tm-') && window.Timer) Timer.render(); // hızlı başlat listesi seçime göre değişir
    } });
  });

  // =====================================================================
  // ÇALIŞ
  // =====================================================================
  function pickQueue() {
    const mode = $('input[name=mode]:checked').value, now = Date.now();
    let pool = byFilter($('#st-ders').value, $('#st-konu').value);
    const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    // gecikmesi (aralığına göre) en büyük olan önce
    const overdue = (q) => (now - (q.due || 0)) / ((q.ivl || 0) * DAY + DAY);
    if (mode === 'due') pool = shuffle(pool.filter(isDue)).sort((a, b) => overdue(b) - overdue(a));
    else if (mode === 'weak') pool = pool.filter(q => weakness(q) > 0).sort((a, b) => weakness(b) - weakness(a));
    else if (mode === 'star') pool = shuffle(pool.filter(q => q.star));
    else pool = shuffle(pool);
    const lim = +$('#st-limit').value;
    return lim ? pool.slice(0, lim) : pool;
  }
  function updateStudyCount() {
    const n = pickQueue().length, L = live();
    const due = byFilter($('#st-ders').value, $('#st-konu').value).filter(isDue).length;
    $('#st-count').textContent = L.length ? `Bu seçimle ${n} soru gelecek · sırası gelen ${due}` : 'Henüz soru yok. "PDF Ekle" sekmesinden başla.';
    $('#st-start').disabled = !n;
  }
  // gün gün çalışılan farklı soru ve kart sayısı (oturum içi ikinci denemeler sayılmaz)
  function dayCounts() {
    const m = new Map(), add = (k, f, id) => { let d = m.get(k); if (!d) m.set(k, d = { q: 0, c: 0, qs: new Set(), cs: new Set() }); if (!d[f + 's'].has(id)) { d[f + 's'].add(id); d[f]++; } };
    for (const q of Q) if (!q.bank) for (const h of q.history) if (!h.rq) add(dayKey(h.t), 'q', q.id);
    if (window.Cards) for (const c of Cards.all()) for (const h of c.history) add(dayKey(h.t), 'c', c.id);
    return m;
  }
  const todayCounts = (m = dayCounts()) => m.get(dayKey(Date.now())) || { q: 0, c: 0 };
  const streak = (m = dayCounts()) => Daily.streak(m);
  // planın soru kuyruğu: en gecikmiş (aralığına göre) sırası gelenler seçilir, sonra karıştırılır.
  // İlk soru en az yanlış yapılanlardan: güne en zor sorularla başlamak başlamayı zorlaştırıyor.
  function planQuestions(n) {
    const now = Date.now(), overdue = (q) => (now - (q.due || 0)) / ((q.ivl || 0) * DAY + DAY);
    const mix = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    const out = mix(live().filter(isDue).sort((a, b) => overdue(b) - overdue(a) || (b.lapses || 0) - (a.lapses || 0)).slice(0, n));
    if (out.length > 1) { const e = out.reduce((m, q, i) => ((q.lapses || 0) < (out[m].lapses || 0) ? i : m), 0); [out[0], out[e]] = [out[e], out[0]]; }
    return out;
  }
  function planAvail(m) {
    const d = todayCounts(m), ca = window.Cards ? Cards.avail() : { due: 0, avail: 0 }, qDue = live().filter(isDue).length;
    return { qDone: d.q, qAvail: qDue, qDue, cDone: d.c, cAvail: ca.avail, cDue: ca.due };
  }
  let READY = false; // kartlar yüklenmeden günün hedefi sabitlenmesin
  async function renderPlan() {
    if (!READY) return;
    const box = $('#plan'), L = live(), hasCards = window.Cards && Cards.count();
    // içerik yoksa da günün (0/0) hedefi sabitlenir: sonradan eklenen soru bugünün hedefini değiştirmez
    if (!L.length && !hasCards && !(MODE !== 'sinif2' && Daily.prefs().m)) { await Daily.ensureToday(planAvail(dayCounts())); box.classList.add('hidden'); return; }
    const m = dayCounts(), d = todayCounts(m), g = await Daily.ensureToday(planAvail(m)), s = streak(m);
    const qd = Math.min(d.q, g.q), cd = Math.min(d.c, g.c), tot = g.q + g.c, pct = tot ? Math.round((qd + cd) / tot * 100) : 100;
    const met = tot > 0 && qd >= g.q && cd >= g.c, P = Daily.prefs();
    const R = 34, C = 2 * Math.PI * R;
    const qRem = g.q - qd, cRem = g.c - cd;
    const next = met ? (g.soft ? 'Zor bir günde bile bitirdin. Yarın görüşürüz.' : 'Bugünün planı tamam. Yarın görüşürüz.') : !tot ? 'Bugün sırası gelen iş yok. Seri bozulmaz.' :
      `Sırada: ${qRem > 0 ? `${qRem} soru` : ''}${qRem > 0 && cRem > 0 ? ' · sonra ' : ''}${cRem > 0 ? `${cRem} kart` : ''}${g.soft ? ' · bugün yarım hedef' : ''}`;
    const canSoft = !met && tot > 1 && !g.soft && MODE !== 'sinif2';
    const pile = Daily.cardsPiling() && Cards.newPerDay() > 0;
    box.innerHTML = `
      <div class="plan-head"><div><p class="eyebrow">Bugünün planı</p><h1>${met ? 'Tamamlandı' : 'Bugün'}</h1></div>
        <span class="streak-pill${met ? ' on' : ''}"><svg><use href="#i-flame"/></svg>${s} gün seri</span></div>
      <div class="plan-body">
        <svg class="ring" viewBox="0 0 84 84" aria-label="Yüzde ${pct}"><circle cx="42" cy="42" r="${R}" class="ring-bg"/><circle cx="42" cy="42" r="${R}" class="ring-fg${met ? ' done' : ''}" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${(C * (1 - pct / 100)).toFixed(1)}" transform="rotate(-90 42 42)"/><text x="42" y="47" text-anchor="middle">%${pct}</text></svg>
        <div class="plan-nums">
          <div>Sorular <b>${qd} / ${g.q}</b></div>${MODE === 'sinif2' ? '' : `<div>Kartlar <b>${cd} / ${g.c}</b></div>`}
          ${MODE !== 'sinif2' && P.m && window.Timer ? `<div>Masa başı <b>${Timer.fmtDur(Timer.todayMs())} / ${Timer.fmtDur(P.m * MIN)}</b></div>` : ''}
          <div class="muted small">${met ? `Seri ${s} gün oldu.` : tot ? `Bitirince seri ${s + 1} gün olur.` : ''}</div>
        </div>
      </div>
      <p class="muted plan-next">${next}</p>
      ${pile ? `<div class="plan-warn">Kart tekrarların birkaç gündür hedefinden fazla birikiyor. Günlük yeni kart sayısını azaltırsan yığın erir. <button class="btn soft sm" id="plan-lessnew">Yeni kartı azalt</button></div>` : ''}
      <div class="plan-actions">
        ${met || !tot ? '' : `<button class="btn primary xl" id="plan-go"><svg><use href="#i-play"/></svg>Bugünün planını başlat</button>`}
        <button class="btn ghost sm" id="plan-set">Hedefi değiştir (${P.q} soru${MODE === 'sinif2' ? '' : ` · ${P.c} kart`})</button>
        ${canSoft ? `<button class="btn ghost sm" id="plan-soft" title="Kulak çınlaması ya da odak kötüyse: bugünün hedefi yarıya iner, seri bozulmaz">Zor gün: yarım hedef</button>` : ''}
      </div>`;
    box.classList.remove('hidden');
  }
  // açık bekleyen ekranda 04:00 gün dönümü ve vadesi gelenler için planı tazele
  const planTick = () => { if (READY && !document.hidden && $('#view-study').classList.contains('active') && !$('#study-setup').classList.contains('hidden') && $('#modal').classList.contains('hidden')) { renderPlan().catch(() => {}); if (window.Planner) Planner.refresh().catch(() => {}); } };
  setInterval(planTick, 60000); document.addEventListener('visibilitychange', planTick);
  // plan akışı: önce sorular, sonra kartlar
  async function planStart() {
    const m = dayCounts(), d = todayCounts(m), g = await Daily.ensureToday(planAvail(m));
    const qRem = g.q - d.q, cRem = g.c - d.c;
    if (qRem > 0) {
      const qs = planQuestions(qRem);
      if (qs.length) return startSession(qs.map(q => q.id), true);
    }
    if (cRem > 0 && window.Cards && Cards.startPlan(cRem)) return;
    toast('Bugün için çalışılacak iş kalmadı.'); renderPlan();
  }
  function openGoalSettings() {
    const P = Daily.prefs(), opt = (arr, v) => arr.map(n => `<option${n === v ? ' selected' : ''}>${n}</option>`).join('');
    openModal(`<h2>Günlük hedef</h2>
      <p class="muted">Her gün bu kadar sırası gelen soru ve kart. Hepsini bitirince seri bir gün uzar. O gün daha az iş varsa hedef kendiliğinden küçülür.</p>
      <div class="grid-2"><label class="field">Soru <select id="gs-q">${opt([0, 5, 10, 15, 20, 25, 30, 40, 50], P.q)}</select></label>
      <label class="field${MODE === 'sinif2' ? ' hidden' : ''}">Kart <select id="gs-c">${opt([0, 10, 20, 30, 40, 50, 60, 80, 100], P.c)}</select></label></div>
      <label class="field" style="margin-top:12px">"Konuya dön" uyarısı: üst üste kaç kez bilemeyince <select id="gs-l">${opt([3, 4, 5, 6, 7, 8], P.leech)}</select></label>
      <div class="actions modal-actions"><button class="btn ghost" id="gs-cancel">Vazgeç</button><button class="btn primary" id="gs-ok">Kaydet</button></div>`);
    $('#gs-cancel').onclick = closeModal;
    $('#gs-ok').onclick = async () => {
      await Daily.setPrefs({ q: +$('#gs-q').value, c: +$('#gs-c').value, leech: +$('#gs-l').value }, planAvail(dayCounts()));
      closeModal(); updateHome(); toast('Hedef kaydedildi.');
    };
  }
  $('#plan').addEventListener('click', async e => {
    if (e.target.closest('#plan-go')) planStart();
    else if (e.target.closest('#plan-set')) openGoalSettings();
    else if (e.target.closest('#plan-soft')) {
      await Daily.softToday(); renderPlan();
      toast('Bugün yarım hedef. Az ama yaptın sayılır; seri bozulmaz.', 3500);
      afterGraded().catch(() => {});
    }
    else if (e.target.closest('#plan-lessnew')) {
      const cur = Cards.newPerDay(), n = [0, 10, 15, 20, 30, 50].filter(x => x < cur).pop() ?? 0;
      await Cards.setNewPerDay(n); toast(`Günlük yeni kart: ${n}.`); renderPlan();
    }
  });
  // her çözülen soru/karttan sonra: hedefe ilk ulaşıldıysa kutla
  async function afterGraded() {
    const m = dayCounts();
    if (await Daily.markMet(todayCounts(m))) toast(`Bugünün planı tamam. Seri ${streak(m)} gün.`, 4000);
  }
  // açık pencere kapanınca çözülür (ne ile kapandığından bağımsız)
  function modalClosed() {
    return new Promise(res => {
      const m = $('#modal'); if (m.classList.contains('hidden')) return res();
      const ob = new MutationObserver(() => { if (m.classList.contains('hidden')) { ob.disconnect(); res(); } });
      ob.observe(m, { attributes: true, attributeFilter: ['class'] });
    });
  }
  // konuya dön uyarısı: üst üste birkaç tekrarda bilinemeyen soru/kart. Uyarı kapanınca çözülür.
  function leechWarn(it) {
    if (!Daily.needsStudy(it.id, it.entries)) return Promise.resolve();
    const n = Daily.failStreak(it.id, it.entries);
    openModal(`<h2 class="bad-text">Konuya geri dön</h2>
      <p>Bu ${it.kind === 'kart' ? 'kartı' : 'soruyu'} <b>${n} kez üst üste</b> bilemedin. Tekrar etmek yetmiyor; konuyu kitaptan yeniden çalışman gerekiyor.</p>
      <p class="muted">Konu: ${esc(it.ders)} · ${esc(it.konu)}${it.ref ? ' · ' + esc(it.ref) : ''}</p>
      <div class="actions modal-actions"><button class="btn ghost" id="lw-later">Sonra hatırlat</button><button class="btn primary" id="lw-ok">Çalıştım, devam</button></div>`);
    $('#lw-later').onclick = closeModal;
    $('#lw-ok').onclick = async () => { await Daily.ackStudy(it.id); closeModal(); };
    return modalClosed();
  }
  const qStudyEntries = (q) => q.history.filter(h => !h.rq && h.t > (q.resetAt || 0)).map(h => ({ t: h.t, fail: !h.ok }));
  function updateHome() {
    const L = live(), today = dayKey(Date.now());
    const doneToday = L.reduce((s, q) => s + q.history.filter(h => dayKey(h.t) === today).length, 0);
    const tile = (v, k) => `<div class="tile"><div class="v">${v}</div><div class="k">${k}</div></div>`;
    $('#st-today').innerHTML = L.length ? tile(L.filter(isDue).length, 'Bekleyen tekrar') + tile(doneToday, 'Bugün çözülen') + tile(L.length, 'Toplam soru') : '';
    renderPlan().catch(e => console.error(e));
    if (window.Planner && READY) Planner.render();
    if (window.Cards && Cards.count()) $('#st-today').insertAdjacentHTML('beforeend', `<button class="tile tile-link" data-go="cards"><div class="v">${Cards.dueCount()}</div><div class="k">Bekleyen kart →</div></button>`);
    // yedek hatırlatıcı
    const ban = $('#backup-banner'), age = Date.now() - (BACKUP.last || 0);
    const need = L.length && BACKUP.changes > 0 && (!BACKUP.last || age > 7 * DAY || BACKUP.changes >= 60);
    ban.classList.toggle('hidden', !need);
    if (need) ban.innerHTML = `<span>${BACKUP.last ? `Son yedeğin ${Math.floor(age / DAY)} gün önce alındı` : 'Henüz hiç yedek almadın'} · ${BACKUP.changes} değişiklik yedekte değil.</span><button class="btn primary" id="ban-go">Şimdi yedek al</button>`;
  }
  // iPad'de "Dosyalar'a kaydet" düğmesi Yedek sekmesinde çıkar: önce oraya geç
  $('#backup-banner').addEventListener('click', e => { if (e.target.closest('#ban-go')) { show('backup'); exportBackup(); } });
  $('#st-today').addEventListener('click', e => { if (e.target.closest('[data-go=cards]')) show('cards'); });
  $('#st-ders').addEventListener('change', () => { refreshKonu('#st-ders', '#st-konu'); updateStudyCount(); });
  $('#st-konu').addEventListener('change', updateStudyCount);
  $('#st-mode').addEventListener('change', updateStudyCount);
  $('#st-limit').addEventListener('change', updateStudyCount);

  const S = { queue: [], i: 0, t0: 0, pausedAt: 0, timer: null, phase: 'idle', token: 0, seen: new Set(), results: [], requeued: new Set(), cur: null, choice: null, ok: false, ms: 0, reason: null };
  const elapsed = () => (S.pausedAt || Date.now()) - S.t0;
  // uygulamadan çıkınca süre durur, dönünce devam eder
  document.addEventListener('visibilitychange', () => {
    if (S.phase !== 'answer') return;
    if (document.hidden) S.pausedAt = Date.now();
    else if (S.pausedAt) { S.t0 += Date.now() - S.pausedAt; S.pausedAt = 0; }
  });

  // onEnd (isteğe bağlı): oturum kapanınca { all: sıra sonuna gelindi mi, d, y } ile bir kez çağrılır (Program'ın konu tekrarı)
  function startSession(ids, plan = false, onEnd = null) {
    S.queue = ids; S.i = 0; S.seen = new Set(); S.results = []; S.requeued = new Set(); S.plan = plan; S.onEnd = onEnd;
    // karışık oturum (birden çok konu): konu adı cevaptan sonra görünür, soru konusunu ele vermesin
    S.mixed = new Set(ids.map(id => { const q = Q.find(x => x.id === id); return q ? q.ders + '|' + q.konu : ''; })).size > 1;
    if (!S.queue.length) return;
    show('study');
    $('#study-setup').classList.add('hidden'); $('#study-done').classList.add('hidden'); $('#study-run').classList.remove('hidden');
    showQuestion();
  }
  $('#st-start').addEventListener('click', () => startSession(pickQueue().map(q => q.id)));
  $('#run-stop').addEventListener('click', finishSession);
  $('#run-skip').addEventListener('click', () => { S.i++; next(); });
  $('#run-blank').addEventListener('click', () => { if (S.cur) blank(S.cur); });
  $('#run-next').addEventListener('click', () => { if (S.phase === 'grade' && !S.ok) commit(S.blank ? 'blank' : 'wrong'); });
  // resme dokunmak artık kalemle yazmak için; büyütme ayrı düğmede
  $('#pad-zoom').addEventListener('click', () => openViewer($('#run-img').src));
  Pad.init();
  document.addEventListener('keydown', e => {
    if (!$('#view-study').classList.contains('active') || $('#study-run').classList.contains('hidden') || !$('#modal').classList.contains('hidden')) return;
    if (e.target.matches('input, select, textarea')) return;
    const k = e.key.toUpperCase();
    if (S.phase === 'answer' && LETTERS.includes(k)) { const b = $$('#run-choices button').find(b => b.dataset.l === k && !b.disabled); if (b) b.click(); }
    else if (S.phase === 'grade' && S.ok && (e.key === '1' || e.key === '2')) commit(e.key === '1' ? 'hard' : 'easy');
    else if (S.phase === 'grade' && S.ok && e.key === '3' && MODE !== 'sinif2') commit('guess');
    else if (S.phase === 'grade' && !S.ok && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); commit(S.blank ? 'blank' : 'wrong'); }
  });

  function next() { if (S.i >= S.queue.length) finishSession(); else showQuestion(); }

  async function showQuestion() {
    const q = Q.find(x => x.id === S.queue[S.i]);
    if (!q || q.deleted) { S.i++; return next(); }
    // yüklenirken önceki sorunun şıkları kullanılamasın; art arda geçişlerde sadece son istek ekrana gelsin
    const token = ++S.token;
    S.cur = q; S.phase = 'loading'; S.choice = null; S.reason = null; S.pausedAt = 0; S.blank = false;
    $('#run-choices').innerHTML = ''; $('#run-skip').disabled = true; $('#run-blank').disabled = true;
    $('#run-meta').textContent = S.mixed ? `${q.ders} · ${q.kaynak} · ${qLabel(q)}` : metaText(q);
    $('#run-progress').textContent = `${S.i + 1} / ${S.queue.length}`;
    $('#run-bar').style.width = `${Math.round(S.i / S.queue.length * 100)}%`;
    const img = $('#run-img'); img.removeAttribute('src');
    const src = await imgURL(q.id);
    if (token !== S.token) return;
    img.src = src; S.phase = 'answer'; $('#run-skip').disabled = false; $('#run-blank').disabled = false;
    Pad.reset(); // her soruda temiz sayfa
    $('#run-feedback').className = 'feedback hidden'; $('#run-grade').className = 'grade hidden';
    $('#run-next').classList.add('hidden'); $('#run-skip').classList.remove('hidden'); $('#run-blank').classList.remove('hidden');
    const ql = lettersOf(q);
    $('#run-choices').style.gridTemplateColumns = `repeat(${ql.length}, 1fr)`;
    $('#run-choices').innerHTML = ql.map(l => `<button data-l="${l}">${l}</button>`).join('');
    $$('#run-choices button').forEach(b => b.addEventListener('click', () => answer(q, b.dataset.l)));
    S.t0 = Date.now();
    clearInterval(S.timer);
    const st = stats(q), tEl = $('#run-timer'), tTxt = $('#run-timer b');
    S.timer = setInterval(() => { const ms = elapsed(); tTxt.textContent = fmtTime(ms); tEl.classList.toggle('slow', ms > 180000); }, 250);
    tTxt.textContent = '00:00'; tEl.classList.remove('slow');
    tEl.title = st.avgMs ? `Bu soruda ortalaman: ${fmtSec(st.avgMs)}` : '';
    window.scrollTo({ top: 0 });
  }

  async function answer(q, choice) {
    if (S.phase !== 'answer' || q !== S.cur) return;
    const ms = elapsed();
    if (!q.answer) {
      // cevap anahtarı yoksa: doğru şıkkı bir kez sor, kaydet, sonra değerlendir
      clearInterval(S.timer); S.phase = 'ask';
      const fb = $('#run-feedback');
      fb.className = 'feedback ask'; fb.textContent = `Bu sorunun cevabı kayıtlı değil. Cevap anahtarına bak: doğru şık hangisi? (Senin cevabın: ${choice})`;
      $$('#run-choices button').forEach(b => { const nb = b.cloneNode(true); b.replaceWith(nb); nb.addEventListener('click', async () => { q.answer = nb.dataset.l; await saveQ(q); S.phase = 'answer'; S.t0 = Date.now() - ms; answer(q, choice); }); });
      return;
    }
    clearInterval(S.timer);
    S.phase = 'grade'; S.choice = choice; S.ms = ms; S.ok = choice === q.answer;
    $$('#run-choices button').forEach(b => {
      b.disabled = true;
      if (b.dataset.l === q.answer) b.classList.add('correct');
      if (b.dataset.l === choice && !S.ok) b.classList.add('picked-bad');
    });
    $('#run-skip').classList.add('hidden'); $('#run-blank').classList.add('hidden');
    $('#run-meta').textContent = metaText(q);
    const fb = $('#run-feedback'), gr = $('#run-grade'), first = !S.seen.has(q.id);
    if (S.ok) {
      fb.className = 'feedback ok'; fb.textContent = `Doğru · ${fmtSec(ms)}`;
      const h = nextState(q, 'hard'), e = nextState(q, 'easy');
      gr.innerHTML = `<div class="q">Nasıldı?${first ? '' : ' (bu oturumda ikinci deneme, tekrar zamanı değişmez)'}</div>
        <div class="grade-btns${MODE === 'sinif2' ? '' : ' three'}">${MODE === 'sinif2' ? '' : `<button class="guess" data-g="guess" title="Doğru ama emin değildin: bilinmiyor sayılır, yarın yeniden gelir">Tahmin ettim<small>${first ? 'tekrar yarın' : '3'}</small></button>`}
        <button class="hard" data-g="hard">Zorlandım<small>${first ? 'tekrar ' + fmtDays(h.ivl) : '1'}</small></button>
        <button class="easy" data-g="easy">Rahat çözdüm<small>${first ? 'tekrar ' + fmtDays(e.ivl) : '2'}</small></button></div>`;
    } else {
      fb.className = 'feedback bad'; fb.textContent = `Yanlış · doğru cevap ${q.answer} · ${fmtSec(ms)}`;
      gr.innerHTML = MODE === 'sinif2' ? '' : `<div class="q">Neden yanlış yaptın? (isteğe bağlı)</div><div class="reasons">${REASONS.map(r => `<button data-r="${r.id}">${r.label}</button>`).join('')}</div>`;
      $('#run-next').classList.remove('hidden');
    }
    // çözüm notu: cevaptan sonra görünür (önce kendin hatırlamaya çalış), istersen yazar/düzeltirsin
    if (MODE !== 'sinif2') gr.insertAdjacentHTML('beforeend', noteHtml(q));
    gr.className = 'grade';
  }
  const metaText = (q) => `${q.ders} · ${q.konu} · ${q.kaynak} · ${qLabel(q)}`;
  const noteHtml = (q) => `<div class="qnote">${q.note ? `<div class="qnote-show"><b>Notun:</b> ${esc(q.note)}</div>` : ''}
      <details><summary>${q.note ? 'Notu düzenle' : 'Çözüm notu ekle'}</summary>
      <textarea id="run-note" rows="2" maxlength="400" placeholder="Kilit nokta ya da yaptığın hata, tek cümle. Bir dahaki tekrarda cevaptan sonra görünür.">${esc(q.note || '')}</textarea></details></div>`;
  // "Çözemedim": cevabı ve notu gösterir; soru yanlış gibi yakında yeniden gelir (nextState yanlış yolu) ama
  // geçmişte g: 'blank', c: '-' ile ayrı durur ve özette "Boş" sayılır
  function blank(q) {
    if (S.phase !== 'answer' || q !== S.cur) return;
    const ms = elapsed();
    clearInterval(S.timer);
    S.phase = 'grade'; S.choice = '-'; S.ms = ms; S.ok = false; S.blank = true;
    $$('#run-choices button').forEach(b => { b.disabled = true; if (b.dataset.l === q.answer) b.classList.add('correct'); });
    $('#run-skip').classList.add('hidden'); $('#run-blank').classList.add('hidden');
    $('#run-meta').textContent = metaText(q);
    const fb = $('#run-feedback'), gr = $('#run-grade');
    fb.className = 'feedback bad'; fb.textContent = q.answer ? `Boş · doğru cevap ${q.answer}` : 'Boş · bu sorunun cevabı kayıtlı değil';
    gr.innerHTML = MODE === 'sinif2' ? '' : noteHtml(q);
    gr.className = 'grade';
    $('#run-next').classList.remove('hidden');
  }
  $('#run-grade').addEventListener('click', e => {
    const g = e.target.closest('[data-g]'); if (g) return commit(g.dataset.g);
    const r = e.target.closest('[data-r]');
    if (r) { S.reason = S.reason === r.dataset.r ? null : r.dataset.r; $$('#run-grade [data-r]').forEach(b => b.classList.toggle('on', b.dataset.r === S.reason)); }
  });

  async function commit(g) {
    if (S.phase !== 'grade') return;
    S.phase = 'saving';
    const q = S.cur, now = Date.now(), first = !S.seen.has(q.id);
    // kayıt başarısız olursa bellekteki soru eski haline döner ve kullanıcı yeniden deneyebilir
    const before = { history: q.history.slice(), ivl: q.ivl, ease: q.ease, due: q.due, reps: q.reps, last: q.last, lapses: q.lapses, updated: q.updated, rv: q.rv, note: q.note };
    const nEl = $('#run-note'), note = nEl ? nEl.value.trim() : null;
    if (note !== null && note !== (q.note || '')) { if (note) q.note = note; else delete q.note; }
    const entry = { t: now, c: S.choice, ok: S.ok, ms: S.ms, g };
    if (S.reason) entry.r = S.reason;
    if (!first) entry.rq = true; // aynı oturumdaki tekrar denemesi: istatistikte ayrı tutulur
    q.history.push(entry);
    if (first) applyGrade(q, g, now);
    // soru bankası: yanlış ya da tahminle doğruysa tekrar listesine geçer; emin doğruysa bankada kalır
    const wasBank = !!q.bank, wasWrong = q.wrong;
    if (first && q.bank) {
      if (!S.ok || g === 'guess') { delete q.bank; if (!S.ok) q.wrong = true; }
      else q.due = BANK_DUE;
    }
    try { await saveQ(q); }
    catch (e) {
      console.error(e); Object.assign(q, before); if (before.rv === undefined) delete q.rv; if (before.note === undefined) delete q.note;
      if (wasBank) q.bank = true; q.wrong = wasWrong;
      S.phase = 'grade';
      toast('Kaydedilemedi (' + (e.message || 'depolama hatası') + '). Tekrar dene; sorun sürerse Yedek sekmesinden yer durumuna bak.', 6000);
      return;
    }
    S.seen.add(q.id);
    if (first) S.results.push({ id: q.id, ok: S.ok, ms: S.ms, g, r: S.reason });
    afterGraded().catch(e => console.error(e));
    // uyarı açıksa sıradaki soru (ve süresi) uyarı kapanınca başlar
    if (first && !S.ok) await leechWarn({ id: q.id, ders: q.ders, konu: q.konu, ref: `${q.kaynak ? q.kaynak + ' · ' : ''}${qLabel(q)}`, entries: qStudyEntries(q), kind: 'soru' });
    // yanlışsa aynı oturumda birkaç soru sonra yeniden sor
    if (!S.ok && !S.requeued.has(q.id)) { S.requeued.add(q.id); S.queue.splice(Math.min(S.i + 4, S.queue.length), 0, q.id); }
    S.i++; next();
  }

  function finishSession() {
    clearInterval(S.timer); S.phase = 'idle';
    $('#study-run').classList.add('hidden');
    const r = S.results, ok = r.filter(x => x.ok).length, bos = r.filter(x => x.g === 'blank').length;
    // all: sıradaki her soru gerçekten cevaplandı ("Geç" ile atlanan varsa tekrar bitmiş sayılmaz)
    if (S.onEnd) { const f = S.onEnd, answered = new Set(r.map(x => x.id)), all = r.length > 0 && S.queue.every(id => answered.has(id)); S.onEnd = null; Promise.resolve().then(() => f({ all, d: ok, y: r.length - ok })).catch(e => console.error(e)); }
    const avg =r.length ? r.reduce((a, b) => a + b.ms, 0) / r.length : null;
    const wrongs = r.filter(x => !x.ok).map(x => Q.find(q => q.id === x.id)).filter(Boolean);
    const rc = {}; r.filter(x => x.r).forEach(x => { rc[x.r] = (rc[x.r] || 0) + 1; });
    // plan oturumuysa ve kart hedefi kaldıysa: kartlara geçiş düğmesi
    let planNext = 0;
    if (S.plan && window.Cards) { const g = Daily.today(), d = todayCounts(); if (g) planNext = Math.max(0, g.c - d.c); }
    $('#study-done').innerHTML = `
      <h2>Oturum bitti</h2>
      <div class="tiles" style="margin-top:14px">
        <div class="tile"><div class="v">${r.length}</div><div class="k">Çözülen</div></div>
        <div class="tile"><div class="v">${ok}</div><div class="k">Doğru</div></div>
        <div class="tile"><div class="v">${r.length - ok - bos}</div><div class="k">Yanlış</div></div>
        ${bos ? `<div class="tile"><div class="v">${bos}</div><div class="k">Boş</div></div>` : ''}
        <div class="tile"><div class="v">${fmtSec(avg)}</div><div class="k">Ort. süre</div></div>
      </div>
      ${Object.keys(rc).length ? `<p class="muted">Hata nedenlerin: ${Object.entries(rc).map(([k, v]) => `${reasonLabel(k)} (${v})`).join(', ')}</p>` : ''}
      ${wrongs.length ? `<h3 style="margin:16px 0 10px">${bos ? 'Yanlış ve boş bıraktıkların' : 'Yanlış yaptıkların'}</h3><div class="cards small">${wrongs.map(cardSmall).join('')}</div>` : ''}
      <p style="margin-top:18px" class="actions">${planNext ? `<button class="btn primary" id="done-cards">Kartlara geç (${planNext} kart)</button><button class="btn ghost" id="done-back">Şimdilik bu kadar</button>` : `<button class="btn primary" id="done-back">${S.plan ? 'Bugünün planına dön' : 'Yeni oturum'}</button>`}</p>`;
    $('#study-done').classList.remove('hidden');
    S.plan = false;
    const back = () => { $('#study-done').classList.add('hidden'); $('#study-setup').classList.remove('hidden'); updateStudyCount(); updateHome(); };
    $('#done-back').addEventListener('click', back);
    if (planNext) $('#done-cards').addEventListener('click', () => { back(); Cards.startPlan(planNext) || toast('Şu an çalışılacak kart yok.'); });
    bindCards($('#study-done'));
    refreshFilters(); updateHome();
  }

  // =====================================================================
  // KİTAPLAR
  // =====================================================================
  let IM = null; // içe aktarma oturumu
  // kitap PDF önbelleği: aynı anda tek kitap açık tutulur (iPad belleği için); çıkarılan kapatılır
  const bookPdfCache = new Map();
  function cacheBookPdf(id, pdf) {
    // içe aktarma incelemesinde hâlâ kullanılan kitap kapatılmaz
    for (const [k, v] of bookPdfCache) if (k !== id && !(IM && IM.bookPdf === v)) { try { v.destroy(); } catch (e) {} bookPdfCache.delete(k); }
    bookPdfCache.set(id, pdf);
  }
  // içe aktarma oturumunu kapat: işaretli PDF'in belleğini bırak (kitap PDF'i önbellekte kalır)
  function endImport() { if (IM && IM.pdf) { try { IM.pdf.destroy(); } catch (e) {} } IM = null; releaseHq(); }
  const compact = (s) => lower(s).replace(/[^a-zçğıöşüâîû0-9]/g, '');
  const isSubseq = (s, t) => { let i = 0; for (const c of t) if (c === s[i]) i++; return i === s.length; };
  // Font bozulması harf düşürür/boşluk ekler: kısa ad uzun adın alt dizisiyse aynı başlıktır.
  // ("Üslü"/"Köklü", "Yaş"/"Sayı" ya da "Yüzde Problemleri"/"Yüzde ve Kâr-Zarar Problemleri" birleşmez.)
  const similar = (a, b) => {
    const x = compact(a), y = compact(b); if (!x || !y) return false;
    if (x === y) return true;
    const [s, t, sn, tn] = x.length <= y.length ? [x, y, a, b] : [y, x, b, a];
    if (!(s.length >= t.length * 0.6 && isSubseq(s, t))) return false;
    const words = (n) => n.split(/[\s\-–]+/).map(compact).filter(Boolean);
    const tw = new Set(words(tn));
    return !words(sn).every(w => tw.has(w));
  };
  const nameQuality = (s) => compact(s).length * 10 + ((' ' + s + ' ').match(/ (ve|ile) /g) || []).length;
  function canonKonu(pages, ders) {
    let last = null;
    for (const p of pages) { if (!p.konu && p.key) p.konu = last; if (p.konu) last = p.konu; }
    const runs = [];
    for (const p of pages) { if (!p.key) continue; const r = runs[runs.length - 1]; if (r && r.k === p.konu) r.pages.push(p); else runs.push({ k: p.konu, pages: [p] }); }
    const sameCompact = (a, b) => compact(a) && compact(a) === compact(b);
    for (const test of [sameCompact, similar]) {
      for (let changed = true; changed;) {
        changed = false;
        for (let i = 0; i < runs.length && !changed; i++) for (let j = i + 1; j <= i + 2 && j < runs.length && !changed; j++) {
          if (runs[i].k !== runs[j].k && test(runs[i].k, runs[j].k)) {
            const best = nameQuality(runs[i].k) >= nameQuality(runs[j].k) ? runs[i].k : runs[j].k;
            const a = runs[i].k, b = runs[j].k;
            runs.forEach(r => { if (r.k === a || r.k === b) r.k = best; });
            changed = true;
          }
        }
      }
    }
    // müfredattaki adla eşleştir (ör. "Basiteşitsizlikler" → "Basit Eşitsizlikler"); dersler arası tutarlı istatistik için
    const cat = Catalog.konular(ders);
    for (const r of runs) { const m = cat.find(c => sameCompact(c, r.k)) || cat.find(c => similar(c, r.k)); if (m) r.k = m; }
    for (const r of runs) r.pages.forEach(p => { p.konu = r.k; });
    return pages;
  }
  const keyMap = (s) => Object.fromEntries((s || '').split(',').filter(Boolean).map(x => [+x.slice(0, -1), x.slice(-1)]));

  async function loadBooks() {
    BOOKS = await DB.books.all();
    const sel = $('#im-book'), cur = sel.value;
    sel.innerHTML = BOOKS.map(b => `<option value="${esc(b.id)}">${esc(b.ders)} · ${esc(b.name)}</option>`).join('') + '<option value="">Kitapsız (bilgileri ben seçerim)</option>';
    if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
    renderBooks(); updateImportForm();
  }
  function konuRuns(b) {
    const runs = [];
    for (const p of b.pages) { if (!p.key) continue; const r = runs[runs.length - 1]; if (r && r.k === p.konu) r.to = p.printed ?? p.p; else runs.push({ k: p.konu, from: p.printed ?? p.p, to: p.printed ?? p.p }); }
    return runs;
  }
  function renderBooks() {
    $('#bk-list').innerHTML = BOOKS.length ? BOOKS.map(b => {
      const konular = new Set(b.pages.map(p => p.konu).filter(Boolean)).size;
      const nq = live().filter(q => q.bookId === b.id).length;
      return `<div class="bookrow" data-bid="${esc(b.id)}">
        <div><b>${esc(b.name)}</b> <span class="muted">· ${esc(b.ders)} · ${b.numPages} sayfa · ${konular} konu · ${nq} soru kayıtlı</span>
        <br><small>${b.hasFile ? 'PDF bu cihazda kayıtlı' : 'PDF bu cihazda kayıtlı değil (bölüm eklerken seçmen istenir)'}</small></div>
        <div class="row"><button data-act="konu">Konuları düzenle</button><button data-act="del" class="danger">Sil</button></div></div>`;
    }).join('') : '<p class="muted">Henüz kitap yok.</p>';
    if (!BOOKS.length) $('#bk-add-box').open = true;
  }
  $('#bk-list').addEventListener('click', async e => {
    const b = BOOKS.find(x => x.id === e.target.closest('[data-bid]')?.dataset.bid); if (!b) return;
    const act = e.target.closest('button')?.dataset.act;
    if (act === 'del') {
      if (!confirm(`"${b.name}" kitabı silinsin mi? (Kaydedilmiş soruların silinmez.)`)) return;
      await DB.books.del(b.id); await DB.bookfiles.del(b.id); const bp = bookPdfCache.get(b.id); if (bp) { try { bp.destroy(); } catch (e) {} } bookPdfCache.delete(b.id); await loadBooks();
    }
    if (act === 'konu') openKonuEditor(b);
  });
  function openKonuEditor(b) {
    const runs = konuRuns(b), names = [...new Set(runs.map(r => r.k))];
    openModal(`<div class="row between"><b>${esc(b.name)} — konu adları</b><button data-close>Kapat</button></div>
      <p class="muted">Sayfa başlıklarından okunan adlar. Yanlış okunan varsa düzelt; aynı adı verdiğin bölümler birleşir. Kayıtlı soruların konusu da güncellenir.</p>
      <table class="topics"><thead><tr><th>Sayfalar</th><th>Konu</th></tr></thead><tbody>
      ${names.map((k, i) => `<tr><td class="muted">${runs.filter(r => r.k === k).map(r => r.from === r.to ? r.from : r.from + '–' + r.to).join(', ')}</td>
        <td><input data-i="${i}" value="${esc(k || '')}" list="ke-dl" style="width:100%"></td></tr>`).join('')}
      </tbody></table><datalist id="ke-dl">${optionsFor('konu', b.ders).map(k => `<option>${esc(k)}</option>`).join('')}</datalist>
      <div class="row between" style="margin-top:12px"><span></span><button id="ke-save" class="primary">Kaydet</button></div>`);
    $('#ke-save').onclick = async () => {
      const map = new Map(names.map((k, i) => [k, $(`#modal-box input[data-i="${i}"]`).value.trim() || k]));
      b.pages.forEach(p => { if (map.has(p.konu)) p.konu = map.get(p.konu); });
      b.updated = Date.now(); delete b.rv;
      await DB.books.put(b);
      const qs = live().filter(q => q.bookId === b.id && map.has(q.konu) && map.get(q.konu) !== q.konu);
      for (const q of qs) { q.konu = map.get(q.konu); q.updated = Date.now(); delete q.rv; }
      if (qs.length) { await DB.putMany(qs); await markChanged(qs.length); }
      closeModal(); await reload(); await loadBooks(); toast('Konu adları kaydedildi.');
    };
  }

  $('#ba-run').addEventListener('click', async () => {
    const f = $('#ba-file').files[0], ders = pickerValue('ba-ders'), kaynak = pickerValue('ba-kaynak'), extra = $('#ba-name').value.trim();
    if (!ders || !kaynak) return toast('Ders ve kaynak seç.');
    if (!f) return toast('Kitabın PDF dosyasını seç.');
    const st = $('#ba-status'); $('#ba-run').disabled = true;
    try {
      const buf = await f.arrayBuffer();
      const blob = new Blob([buf], { type: 'application/pdf' });
      const pdf = await Detect.loadPdf(buf.slice(0));
      const pages = [];
      for (let p = 1; p <= pdf.numPages; p++) {
        if (p % 10 === 1) { st.textContent = `Sayfa ${p} / ${pdf.numPages} okunuyor…`; await tick(); }
        pages.push(await Detect.indexPage(pdf, p));
      }
      canonKonu(pages, ders);
      const id = 'b' + Date.now();
      const book = { id, ders, kaynak, name: extra ? `${kaynak} – ${extra}` : kaynak, fileName: f.name, size: f.size, numPages: pdf.numPages, pages, created: Date.now(), updated: Date.now(), hasFile: false };
      try { await DB.bookfiles.put({ id, blob }); book.hasFile = true; } catch (e) { console.warn('Kitap PDF saklanamadı', e); }
      await DB.books.put(book);
      cacheBookPdf(id, pdf);
      const testPages = pages.filter(p => p.key).length;
      st.textContent = `Eklendi: ${testPages} soru sayfası, ${new Set(pages.map(p => p.konu).filter(Boolean)).size} konu.${book.hasFile ? '' : ' (Cihazda yer yetmediği için PDF saklanmadı; bölüm eklerken kitabı seçmen istenecek.)'}`;
      resetFile('#ba-file'); $('#ba-name').value = ''; $('#bk-add-box').open = false;
      await loadBooks(); $('#im-book').value = id; updateImportForm();
      if (!testPages) toast('Uyarı: bu PDF\'te cevap anahtarı olan sayfa bulunamadı. Taranmış (resim) bir PDF ya da farklı bir düzen olabilir; kitapsız ekleme yapabilirsin.', 7000);
    } catch (e) { console.error(e); st.textContent = 'Hata: ' + e.message; }
    finally { $('#ba-run').disabled = false; }
  });

  function updateImportForm() {
    const b = BOOKS.find(x => x.id === $('#im-book').value);
    $('#im-nobook').classList.toggle('hidden', !!b);
    $('#im-bookfile-wrap').classList.toggle('hidden', !b || b.hasFile || bookPdfCache.has(b.id));
  }
  $('#im-book').addEventListener('change', updateImportForm);

  async function getBookPdf(b, fileInput = '#im-bookfile') {
    if (bookPdfCache.has(b.id)) return bookPdfCache.get(b.id);
    let buf = null;
    if (b.hasFile) { const r = await DB.bookfiles.get(b.id); if (r && r.blob) buf = await r.blob.arrayBuffer(); }
    if (!buf) { const f = $(fileInput)?.files[0]; if (!f) throw new Error('Bu kitabın PDF\'i cihazda yok. "Kitap PDF\'i" alanından seç.'); buf = await f.arrayBuffer(); }
    const pdf = await Detect.loadPdf(buf);
    cacheBookPdf(b.id, pdf);
    return pdf;
  }

  // Yüksek çözünürlüklü kırpma (aynı sayfa üst üste istenirse yeniden çizmez)
  let hqPage = { key: null, canvas: null };
  async function hqCrop(pdf, page, box) {
    const key = pdf.fingerprints?.[0] + '#' + page;
    if (hqPage.key !== key) { if (hqPage.canvas) hqPage.canvas.width = 0; hqPage = { key, canvas: (await Detect.renderPage(pdf, page, Detect.HQ_WIDTH)).canvas }; }
    const c = hqPage.canvas, k = c.width / Detect.RENDER_WIDTH;
    return Detect.crop(c, { x: box.x * k, y: box.y * k, w: box.w * k, h: box.h * k });
  }
  function releaseHq() { if (hqPage.canvas) hqPage.canvas.width = 0; hqPage = { key: null, canvas: null }; }

  // =====================================================================
  // İÇE AKTARMA
  // =====================================================================
  $('#im-run').addEventListener('click', async () => {
    const f = $('#im-file').files[0];
    const book = BOOKS.find(x => x.id === $('#im-book').value) || null;
    const ders = book ? book.ders : pickerValue('im-ders'), kaynak = book ? book.kaynak : pickerValue('im-kaynak'), manualKonu = pickerValue('im-konu');
    if (!f) return toast('Önce işaretli PDF dosyasını seç.');
    if (!book && (!ders || !kaynak)) return toast('Ders ve kaynak seç (ya da bir kitap seç).');
    const status = $('#im-status');
    $('#im-run').disabled = true; $('#im-review').classList.add('hidden');
    endImport(); // önceki taramanın belleğini bırak
    let pdf = null;
    try {
      pdf = await Detect.loadPdf(await f.arrayBuffer());
      const bookPdf = book ? await getBookPdf(book) : null;
      const items = [], pages = {}; let unmatched = 0;
      for (let p = 1; p <= pdf.numPages; p++) {
        status.textContent = `Sayfa ${p} / ${pdf.numPages} taranıyor…`;
        const r = await Detect.analyzePage(pdf, p);
        const bp = book ? Detect.matchBookPage(r, book.pages) : null;
        if (book && !bp && r.questions.length) unmatched++;
        const off = bp ? Detect.alignOffset(r.questions, bp.nums) : { dx: 0, dy: 0 };
        const srcPage = bp ? bp.p : p;
        const konu = (bp && bp.konu) || r.konu || manualKonu || 'Diğer';
        const test = bp ? bp.test : r.test, printed = bp ? bp.printed : r.printed;
        pages[p] = { fromBook: !!bp, srcPage, konu, test, printed, warn: r.pageWarn || (r.noNumbers && r.questions.length === 0) };
        // önizleme: işaretli sorular yüksek çözünürlükte, diğerleri düşük çözünürlükte (bellek tasarrufu)
        const lo = bp ? (await Detect.renderPage(bookPdf, bp.p)).canvas : r.canvas;
        const bkey = bp ? keyMap(bp.key) : {};
        for (const q of r.questions) {
          const box = { x: q.box.x + off.dx, y: q.box.y + off.dy, w: q.box.w, h: q.box.h };
          const picked = q.wrong || q.star;
          const img = picked ? await hqCrop(bp ? bookPdf : pdf, srcPage, box) : Detect.crop(lo, box, 700);
          items.push({
            hq: picked, regen: { fromBook: !!bp, page: srcPage, box }, pageNo: p,
            // kitapsız: basılı sayfa no da kimliğe girer (aynı yayının farklı kitaplarındaki aynı test/soru no çakışmasın)
            id: bp ? `${book.id}|${bp.p}|${q.n}` : [ders, kaynak, konu, test != null ? 'T' + test : f.name + '#p' + p, printed != null ? 'S' + printed : '', q.n].join('|'),
            bookId: bp ? book.id : null, bookPage: bp ? bp.p : null, clean: !!bp,
            ders, kaynak, konu, test, printed, no: q.n, page: p, file: f.name,
            img, answer: q.answer || bkey[q.n] || null, wrong: q.wrong, star: q.star, suggest: q.suggest,
            include: picked, detected: picked || q.suggest
          });
        }
        releaseHq();
        if (lo !== r.canvas) lo.width = 0; r.canvas.width = 0;
        await tick();
      }
      IM = { items, pdf, bookPdf, book, pages, ders, kaynak, fileName: f.name };
      const nW = items.filter(i => i.wrong).length, nS = items.filter(i => i.star).length, nSug = items.filter(i => i.suggest).length, noKey = items.filter(i => i.include && !i.answer).length;
      status.textContent = `${pdf.numPages} sayfada ${items.length} soru bulundu.`;
      $('#im-summary').innerHTML = `<b>${nW}</b> yanlış, <b>${nS}</b> yıldızlı${nSug ? `, <b>${nSug}</b> kontrol edilmesi gereken` : ''} soru${noKey ? ` · ${noKey} sorunun cevabı okunamadı` : ''}. Kontrol et, gerekirse düzelt, sonra kaydet.`;
      const warnPages = Object.entries(pages).filter(([, v]) => v.warn).map(([k]) => +k);
      $('#im-warn').innerHTML = `<div class="row" style="margin:0 0 14px;gap:8px;align-items:center"><span class="muted small">Kaçırılan soru mu var?</span><select id="im-addpage" class="compact">${Object.keys(pages).map(p => `<option value="${p}">PDF sayfa ${p}${pages[p].printed != null ? ' (s.' + pages[p].printed + ')' : ''}</option>`).join('')}</select><button class="btn soft" data-addsel="1"><svg><use href="#i-crop"/></svg>Elle soru ekle</button></div>` + (unmatched ? `<div class="warnbox">${unmatched} sayfa kitapta eşleşmedi; o sayfaların soruları işaretli halinden kesildi (el yazın görünebilir).</div>` : '') +
        (warnPages.length ? `<div class="warnbox">Şu sayfalarda işaret var ama soruya bağlanamadı: ${warnPages.map(p => `<button class="btn soft" data-addq="${p}">Sayfa ${p} · soru ekle</button>`).join('')}</div>` : '');
      renderImport();
      $('#im-review').classList.remove('hidden');
    } catch (e) {
      console.error(e); status.textContent = 'Hata: ' + e.message;
      if (pdf && (!IM || IM.pdf !== pdf)) { try { pdf.destroy(); } catch (er) {} } // başarısız taramanın belleğini bırak
    } finally { $('#im-run').disabled = false; }
  });

  $('#im-showall').addEventListener('change', renderImport);
  $('#im-cancel').addEventListener('click', () => { endImport(); $('#im-review').classList.add('hidden'); $('#im-status').textContent = ''; });
  function renderImport() {
    const all = $('#im-showall').checked;
    const list = IM.items.filter(i => all || i.detected || i.include);
    $('#im-cards').innerHTML = list.length ? list.map(i => {
      const idx = IM.items.indexOf(i), exists = Q.some(q => q.id === i.id && !q.deleted);
      return `<div class="card ${i.include ? '' : 'off'} ${i.suggest && !i.include ? 'suggest' : ''}" data-idx="${idx}">
        <img src="${i.img}" data-zoom="${idx}" alt="">
        <div class="body">
          <div><b>${esc(qLabel(i))}</b> ${i.suggest && !i.include ? '<span class="badge warn">Kontrol et</span>' : ''} ${exists ? '<span class="badge dup">Kayıtlı</span>' : ''}</div>
          <div class="muted small">${i.clean ? 'temiz kitaptan' : '<span style="color:var(--star)">işaretli sayfadan</span>'} · PDF sayfa ${i.pageNo}</div>
          <div class="chips">
            <button class="chip wrong ${i.wrong ? 'on' : ''}" data-t="wrong">✗ Yanlış</button>
            <button class="chip star ${i.star ? 'on' : ''}" data-t="star">★ Yıldız</button>
            <span class="chip">Cevap <select data-t="ans"><option value="">?</option>${LETTERS.map(l => `<option ${i.answer === l ? 'selected' : ''}>${l}</option>`).join('')}</select></span>
          </div>
          <div class="tools"><button class="btn soft" data-act="crop"><svg><use href="#i-crop"/></svg>Kırp</button><button class="chip konu" data-act="konu">${esc(i.konu)}</button></div>
        </div></div>`;
    }).join('') : '<p class="muted">İşaretli soru bulunamadı. "İşaretsizleri de göster" ile soruları elle seçebilirsin.</p>';
    updateImportSave();
  }
  function updateImportSave() { const n = IM.items.filter(i => i.include).length; $('#im-save').textContent = `Kaydet (${n} soru)`; $('#im-save').disabled = !n; }
  $('#im-cards').addEventListener('click', async e => {
    const card = e.target.closest('.card'); if (!card) return;
    const it = IM.items[+card.dataset.idx];
    if (e.target.closest('[data-zoom]')) return openViewer(it.img);
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'crop') return editImportCrop(it);
    if (act === 'konu') return openPicker({ kind: 'konu', ders: it.ders, current: it.konu, onPick: (v) => { it.konu = v; renderImport(); } });
    const b = e.target.closest('button.chip[data-t]'); if (!b) return;
    it[b.dataset.t] = !it[b.dataset.t];
    it.include = it.wrong || it.star;
    if (it.include && !it.hq) { it.img = await hqCrop(it.regen.fromBook ? IM.bookPdf : IM.pdf, it.regen.page, it.regen.box); it.hq = true; releaseHq(); }
    renderImport();
  });
  $('#im-cards').addEventListener('change', e => {
    if (e.target.dataset.t !== 'ans') return;
    IM.items[+e.target.closest('.card').dataset.idx].answer = e.target.value || null;
  });
  $('#im-warn').addEventListener('click', e => {
    const b = e.target.closest('[data-addq]'); if (b) return addManualQuestion(+b.dataset.addq);
    if (e.target.closest('[data-addsel]')) addManualQuestion(+$('#im-addpage').value);
  });

  async function editImportCrop(it) {
    const pdf = it.regen.fromBook ? IM.bookPdf : IM.pdf;
    const box = await openCropper({ pdf, page: it.regen.page, box: it.regen.box, title: qLabel(it) });
    if (!box) return;
    it.regen.box = box; it.img = await hqCrop(pdf, it.regen.page, box); it.hq = true; releaseHq();
    renderImport();
  }
  async function addManualQuestion(pageNo) {
    const pg = IM.pages[pageNo], pdf = pg.fromBook ? IM.bookPdf : IM.pdf;
    const res = await openCropper({ pdf, page: pg.srcPage, box: null, title: `Sayfa ${pageNo} · yeni soru`, askNo: true });
    if (!res) return;
    const { box, no } = res;
    const img = await hqCrop(pdf, pg.srcPage, box); releaseHq();
    const bookId = pg.fromBook ? IM.book.id : null;
    const bkey = pg.fromBook ? keyMap((IM.book.pages.find(p => p.p === pg.srcPage) || {}).key) : {};
    IM.items.push({
      hq: true, regen: { fromBook: pg.fromBook, page: pg.srcPage, box }, pageNo,
      id: bookId ? `${bookId}|${pg.srcPage}|${no}` : [IM.ders, IM.kaynak, pg.konu, pg.test != null ? 'T' + pg.test : IM.fileName + '#p' + pageNo, pg.printed != null ? 'S' + pg.printed : '', no].join('|'),
      bookId, bookPage: bookId ? pg.srcPage : null, clean: pg.fromBook,
      ders: IM.ders, kaynak: IM.kaynak, konu: pg.konu, test: pg.test, printed: pg.printed, no, page: pageNo, file: IM.fileName,
      img, answer: bkey[no] || null, wrong: true, star: false, include: true, detected: true
    });
    renderImport();
  }

  $('#im-save').addEventListener('click', async () => {
    const btn = $('#im-save'); btn.disabled = true;
    try {
      const sel = IM.items.filter(i => i.include);
      for (const i of sel) if (!i.hq) { i.img = await hqCrop(i.regen.fromBook ? IM.bookPdf : IM.pdf, i.regen.page, i.regen.box); i.hq = true; }
      releaseHq();
      const now = Date.now();
      const out = sel.map(i => {
        const old = Q.find(q => q.id === i.id);
        const base = { id: i.id, bookId: i.bookId, bookPage: i.bookPage, ders: i.ders, kaynak: i.kaynak, konu: i.konu, test: i.test, printed: i.printed, no: i.no, page: i.page, file: i.file,
          answer: i.answer || (old && old.answer) || null, wrong: i.wrong, star: i.star, hasImg: true,
          crop: i.regen.fromBook ? { bookId: i.bookId, page: i.regen.page, box: i.regen.box } : null, updated: now, deleted: null, rv: null };
        const q = old ? { ...old, ...base, wrong: old.wrong || i.wrong, star: old.star || i.star } : normalizeQ({ ...base, ivl: 0, ease: 2.3, lapses: 0, reps: 0, due: firstDue(now), history: [], created: now });
        return { q, blob: DB.dataURLToBlob(i.img) };
      });
      await DB.saveQuestions(out);
      out.forEach(o => dropImg(o.q.id));
      await markChanged(out.length);
      await reload();
      toast(`${out.length} soru kaydedildi.`);
      endImport(); $('#im-review').classList.add('hidden'); $('#im-status').textContent = ''; resetFile('#im-file');
      renderBooks(); show('study');
    } catch (e) { console.error(e); toast('Kaydedilemedi: ' + e.message, 6000); }
    finally { btn.disabled = false; }
  });

  // ---------------------------------------------------------------------
  // kırpma düzenleyici: sayfa görüntüsü üstünde sürüklenebilir kutu
  // box: RENDER_WIDTH koordinatlarında {x,y,w,h}; null ise ortada yeni kutu
  // ---------------------------------------------------------------------
  // image: { src, W, H } verilirse PDF yerine bu resim kullanılır (fotoğrafla ekleme)
  async function openCropper({ pdf, page, box, title, askNo, image, hint, okLabel }) {
    let W, H, src;
    if (image) ({ W, H, src } = image);
    else {
      const { canvas } = await Detect.renderPage(pdf, page);
      W = canvas.width; H = canvas.height; src = canvas.toDataURL('image/jpeg', 0.85); canvas.width = 0;
    }
    let b = box ? { ...box } : { x: W * 0.08, y: H * 0.15, w: W * 0.42, h: H * 0.3 };
    return new Promise(resolve => {
      openModal(`<div class="row between"><b>${esc(title)} · kırpma</b><button data-close id="cr-x">Kapat</button></div>
        <p class="muted small">${hint ? esc(hint) : 'Kutuyu sürükle, köşelerinden boyutlandır. Sorunun tamamı kutunun içinde kalsın.'}</p>
        <div class="crop-wrap"><div class="cropper" id="cr"><img id="cr-img" src="${src}" alt=""><div class="crop-box" id="cr-box"><i data-h="nw"></i><i data-h="ne"></i><i data-h="sw"></i><i data-h="se"></i></div></div></div>
        <div class="row between" style="margin-top:12px">${askNo ? '<label>Soru no <input id="cr-no" type="number" min="1" max="200" style="width:110px"></label>' : '<span></span>'}<button class="primary" id="cr-ok">${esc(okLabel || 'Kaydet')}</button></div>`, 'wide locked');
      const img = $('#cr-img'), el = $('#cr-box');
      const sc = () => img.clientWidth / W;
      const draw = () => { const s = sc(); Object.assign(el.style, { left: b.x * s + 'px', top: b.y * s + 'px', width: b.w * s + 'px', height: b.h * s + 'px' }); };
      img.onload = draw; if (img.complete) draw(); window.addEventListener('resize', draw);
      let drag = null;
      el.addEventListener('pointerdown', e => { e.preventDefault(); el.setPointerCapture(e.pointerId); drag = { h: e.target.dataset.h || 'move', x: e.clientX, y: e.clientY, b: { ...b } }; });
      el.addEventListener('pointermove', e => {
        if (!drag) return;
        const s = sc(), dx = (e.clientX - drag.x) / s, dy = (e.clientY - drag.y) / s, o = drag.b, min = 40;
        let { x, y, w, h } = o;
        if (drag.h === 'move') { x = o.x + dx; y = o.y + dy; }
        if (drag.h.includes('w')) { x = Math.min(o.x + o.w - min, o.x + dx); w = o.w - (x - o.x); }
        if (drag.h.includes('e')) w = Math.max(min, o.w + dx);
        if (drag.h.includes('n')) { y = Math.min(o.y + o.h - min, o.y + dy); h = o.h - (y - o.y); }
        if (drag.h.includes('s')) h = Math.max(min, o.h + dy);
        x = Math.max(0, Math.min(W - w, x)); y = Math.max(0, Math.min(H - h, y));
        b = { x, y, w: Math.min(w, W - x), h: Math.min(h, H - y) }; draw();
      });
      const up = () => { drag = null; }; el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
      const done = (v) => { window.removeEventListener('resize', draw); closeModal(); resolve(v); };
      $('#cr-x').addEventListener('click', () => { window.removeEventListener('resize', draw); resolve(null); });
      $('#cr-ok').addEventListener('click', () => {
        if (askNo) { const n = +$('#cr-no').value; if (!n) return toast('Soru numarasını yaz.'); done({ box: b, no: n }); }
        else done(b);
      });
    });
  }

  // =====================================================================
  // FOTOĞRAFLA SORU EKLE — tamamen cihazda çalışır, fotoğraf hiçbir yere gönderilmez.
  // Akış: fotoğraf çek / galeriden seç → soruyu çerçevele → ders, konu, kaynak, şıklar → kaydet.
  // =====================================================================
  // work: küçültülmüş fotoğraf (canvas) · box: çerçeve · out: kesilmiş soru (JPEG Blob)
  // mine: senin cevabın (undefined = seçilmedi, null = boş bıraktım) · ans: doğru cevap
  const PH = { work: null, box: null, out: null, url: '', mine: undefined, ans: null, ch: 5, wrongTouched: false, busy: false, last: null };
  const PH_WORK_MAX = 2400, PH_OUT_MAX = 1600;
  const canvasBlob = (c, q = 0.88) => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Resim hazırlanamadı (cihazda bellek yetmemiş olabilir).')), 'image/jpeg', q));

  // fotoğrafı çalışma boyutuna küçültür; telefonun yön bilgisini (yan çekim) tarayıcı uygular
  async function photoToCanvas(f) {
    const u = URL.createObjectURL(f);
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Fotoğraf açılamadı. Başka bir fotoğraf dene.')); i.src = u; });
      const w0 = img.naturalWidth, h0 = img.naturalHeight;
      if (!w0 || !h0) throw new Error('Fotoğraf okunamadı.');
      const k = Math.min(1, PH_WORK_MAX / Math.max(w0, h0));
      const c = document.createElement('canvas'); c.width = Math.round(w0 * k); c.height = Math.round(h0 * k);
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, c.width, c.height);
      return c;
    } finally { URL.revokeObjectURL(u); }
  }
  async function cropToBlob(c, b) {
    const k = Math.min(1, PH_OUT_MAX / Math.max(b.w, b.h));
    const o = document.createElement('canvas'); o.width = Math.max(1, Math.round(b.w * k)); o.height = Math.max(1, Math.round(b.h * k));
    const x = o.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(c, b.x, b.y, b.w, b.h, 0, 0, o.width, o.height);
    try { return await canvasBlob(o); } finally { o.width = 0; }
  }
  // çerçeveleme penceresi; vazgeçilirse false döner ve önceki kesim aynen kalır
  async function phCrop() {
    const c = PH.work; if (!c) return false;
    const W = c.width, H = c.height, src = URL.createObjectURL(await canvasBlob(c, 0.85));
    try {
      const box = await openCropper({ image: { src, W, H }, box: PH.box || { x: W * 0.03, y: H * 0.03, w: W * 0.94, h: H * 0.94 }, title: 'Fotoğraf', okLabel: 'Tamam',
        hint: 'Kutuyu eklemek istediğin sorunun üstüne getir. Soru metni ve şıkların hepsi içinde kalsın; sayfadaki diğer sorular dışarıda kalsın.' });
      if (!box) return false;
      const out = await cropToBlob(c, box);
      PH.box = box; PH.out = out;
      if (PH.url) URL.revokeObjectURL(PH.url);
      PH.url = URL.createObjectURL(out); $('#ph-img').src = PH.url;
      return true;
    } finally { URL.revokeObjectURL(src); }
  }
  async function phPick(e) {
    const f = e.target.files && e.target.files[0]; e.target.value = '';
    if (!f || PH.busy) return;
    const st = $('#ph-status'); PH.busy = true;
    const prev = { work: PH.work, box: PH.box };
    try {
      if (f.type && !f.type.startsWith('image/')) throw new Error('Seçilen dosya bir fotoğraf değil.');
      st.textContent = 'Fotoğraf hazırlanıyor…';
      PH.work = await photoToCanvas(f); PH.box = null;
      const cropped = await phCrop(); st.textContent = '';
      if (cropped) { if (prev.work) prev.work.width = 0; phOpenForm(); }
      else { PH.work.width = 0; PH.work = prev.work; PH.box = prev.box; } // vazgeçildi: önceki fotoğraf (varsa) kalır
    } catch (err) {
      console.error(err); st.textContent = '';
      if (PH.work && PH.work !== prev.work) PH.work.width = 0;
      PH.work = prev.work; PH.box = prev.box;
      toast(err.message, 5000);
    } finally { PH.busy = false; }
  }
  $('#ph-cam').addEventListener('change', phPick);
  $('#ph-gal').addEventListener('change', phPick);
  $('#ph-gal2').addEventListener('change', phPick);
  $('#ph-recrop').addEventListener('click', async () => { if (PH.busy) return; PH.busy = true; try { await phCrop(); } catch (e) { toast(e.message, 5000); } finally { PH.busy = false; } });
  $('#ph-img').addEventListener('click', () => openViewer(PH.url));

  function phOpenForm() {
    const form = $('#ph-form'), first = form.classList.contains('hidden');
    form.classList.remove('hidden'); $('#ph-start').classList.add('hidden');
    if (first) {
      // son kaydettiğin sorunun ders/kaynak/konusu hazır gelir (aynı kitaptan art arda eklemek kolay olsun)
      const L = PH.last || {};
      if (!pickerValue('ph-ders') && L.ders) { setPicker('ph-ders', L.ders); setPicker('ph-kaynak', L.kaynak || ''); setPicker('ph-konu', L.konu || ''); }
      phRender();
    }
    form.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function phVerdict() {
    if (PH.mine === null) return { wrong: true, cls: 'bad', text: 'Boş bırakmışsın: yanlış olarak eklenecek.' };
    if (PH.mine && PH.ans) return PH.mine === PH.ans
      ? { wrong: false, cls: 'ok', text: 'Doğru yapmışsın. Yine de tekrar listesine eklenir; önemliyse yıldızla.' }
      : { wrong: true, cls: 'bad', text: `Yanlış: senin cevabın ${PH.mine}, doğrusu ${PH.ans}.` };
    if (PH.mine && !PH.ans) return { wrong: true, cls: 'info', text: 'Doğru cevabı girmezsen soru yanlış olarak eklenir; cevap ilk tekrarında sorulur.' };
    if (PH.ans) return { wrong: true, cls: 'info', text: 'Kendi cevabını seçmezsen yanlış olarak eklenir.' };
    return { wrong: true, cls: 'info', text: 'İkisi de isteğe bağlı. Boş geçersen yanlış olarak eklenir, doğru cevap ilk tekrarında sorulur.' };
  }
  function phRender() {
    const L = LETTERS.slice(0, PH.ch);
    if (PH.mine && !L.includes(PH.mine)) PH.mine = undefined;
    if (PH.ans && !L.includes(PH.ans)) PH.ans = null;
    $$('#ph-ch button').forEach(b => b.classList.toggle('on', +b.dataset.ch === PH.ch));
    $('#ph-mine').innerHTML = L.map(l => `<button type="button" data-l="${l}" class="${PH.mine === l ? 'on' : ''}">${l}</button>`).join('') +
      `<button type="button" data-l="" class="blank ${PH.mine === null ? 'on' : ''}">Boş</button>`;
    $('#ph-ans').innerHTML = L.map(l => `<button type="button" data-l="${l}" class="${PH.ans === l ? 'on' : ''}">${l}</button>`).join('');
    const v = phVerdict(), el = $('#ph-verdict');
    el.className = 'ph-verdict ' + v.cls; el.textContent = v.text;
    if (!PH.wrongTouched) $('#ph-wrong').checked = v.wrong;
  }
  $('#ph-ch').addEventListener('click', e => { const b = e.target.closest('[data-ch]'); if (b) { PH.ch = +b.dataset.ch; phRender(); } });
  $('#ph-mine').addEventListener('click', e => { const b = e.target.closest('[data-l]'); if (!b) return; const v = b.dataset.l || null; PH.mine = PH.mine === v ? undefined : v; phRender(); });
  $('#ph-ans').addEventListener('click', e => { const b = e.target.closest('[data-l]'); if (!b) return; PH.ans = PH.ans === b.dataset.l ? null : b.dataset.l; phRender(); });
  $('#ph-wrong').addEventListener('change', () => { PH.wrongTouched = true; });

  // keep: kaydettikten sonra ders/kaynak/konu, şık sayısı ve sayfa kalır (sıradaki soru için)
  function phReset(keep) {
    if (PH.work) PH.work.width = 0;
    if (PH.url) URL.revokeObjectURL(PH.url);
    Object.assign(PH, { work: null, box: null, out: null, url: '', mine: undefined, ans: null, wrongTouched: false });
    $('#ph-img').removeAttribute('src'); $('#ph-no').value = ''; $('#ph-star').checked = false;
    if (!keep) { $('#ph-page').value = ''; }
    $('#ph-form').classList.add('hidden'); $('#ph-start').classList.remove('hidden');
    phRender();
  }
  $('#ph-cancel').addEventListener('click', () => {
    if (PH.busy) return;
    if (PH.out && !confirm('Bu soru kaydedilmeden silinsin mi?')) return;
    phReset(true);
  });
  // more: kaydettikten sonra aynı fotoğraftan bir soru daha kes (aynı sayfada birkaç yanlış varsa)
  async function phSave(more) {
    if (PH.busy) return;
    const ders = pickerValue('ph-ders'), konu = pickerValue('ph-konu'), kaynak = pickerValue('ph-kaynak');
    if (!PH.out) return toast('Önce fotoğraf çek ya da seç.');
    if (!ders) return toast('Ders seç.');
    if (!konu) return toast('Konu seç.');
    const no = parseInt($('#ph-no').value, 10), pg = parseInt($('#ph-page').value, 10);
    const btns = [$('#ph-save'), $('#ph-more')]; PH.busy = true; btns.forEach(b => { b.disabled = true; });
    try {
      const now = Date.now(), id = `foto|${now.toString(36)}|${Math.random().toString(36).slice(2, 8)}`;
      const q = normalizeQ({
        id, source: 'foto', ders, kaynak, konu, test: null, no: no > 0 ? no : null, printed: pg > 0 ? pg : null, page: null, file: null, bookId: null, crop: null,
        answer: PH.ans || null, myAnswer: PH.mine || null, choices: PH.ch, wrong: $('#ph-wrong').checked, star: $('#ph-star').checked, hasImg: true,
        ivl: 0, ease: 2.3, lapses: 0, reps: 0, due: firstDue(now), history: [], created: now, updated: now, deleted: null
      });
      try { await DB.saveQuestions([{ q, blob: PH.out }]); } // soru + resim tek işlemde: ya ikisi de yazılır ya hiçbiri
      catch (e) {
        console.error(e);
        return toast('Kaydedilemedi: ' + (e && e.name === 'QuotaExceededError' ? 'cihazda yer kalmadı.' : e.message), 6000);
      }
      // kayıt kesinleşti: form hemen temizlenir (sonraki adımlar başarısız olsa da aynı soru ikinci kez kaydedilmesin)
      PH.last = { ders, kaynak, konu };
      for (const step of [() => markChanged(1), () => DB.setMeta('photoLast', PH.last), reload]) {
        try { await step(); } catch (e) { console.warn('Kayıt sonrası adım başarısız', e); }
      }
      if (more && PH.work) {
        // fotoğraf kalır; cevaplar ve kesim temizlenir, soru no bir artar, çerçeve yeniden açılır
        if (PH.url) URL.revokeObjectURL(PH.url);
        Object.assign(PH, { out: null, url: '', mine: undefined, ans: null, wrongTouched: false });
        $('#ph-img').removeAttribute('src'); $('#ph-star').checked = false; $('#ph-no').value = no > 0 ? String(no + 1) : '';
        phRender();
        toast('Kaydedildi. Şimdi aynı fotoğraftaki sıradaki soruyu çerçevele.', 3000);
        let ok = false;
        try { ok = await phCrop(); } catch (e) { toast(e.message, 5000); }
        if (!ok) phReset(true);
        else $('#ph-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
      } else {
        phReset(true);
        toast('Soru kaydedildi. Sıradakini çekebilirsin.', 3000);
      }
    } finally { PH.busy = false; btns.forEach(b => { b.disabled = false; }); }
  }
  $('#ph-save').addEventListener('click', () => phSave(false));
  $('#ph-more').addEventListener('click', () => phSave(true));

  // =====================================================================
  // SORULAR
  // =====================================================================
  function cardSmall(q) {
    const s = stats(q);
    return `<div class="card" data-qid="${esc(q.id)}">
      <img data-img="${esc(q.id)}" alt="">
      <div class="body">
        <div><b>${esc(q.konu)}</b> · ${esc(qLabel(q))}</div>
        <div class="muted small">${esc(q.kaynak)} · ${isDue(q) ? 'tekrar zamanı geldi' : 'tekrar ' + new Date(q.due).toLocaleDateString('tr-TR')}</div>
        <div class="chips">
          ${q.wrong ? '<span class="chip wrong on">✗ Yanlış</span>' : ''}${q.star ? '<span class="chip star on">★</span>' : ''}
          ${isLearned(q) ? '<span class="chip learned">Öğrenildi</span>' : ''}${isLeech(q) ? `<span class="chip wrong on">${q.lapses}× yanlış</span>` : ''}
          <span class="chip">${s.tries} deneme · ${s.wrong} yanlış</span>
        </div>
      </div></div>`;
  }
  function bindCards(root) {
    root.querySelectorAll('[data-qid]').forEach(c => { if (!c._b) { c._b = 1; c.addEventListener('click', () => openQuestion(c.dataset.qid)); } });
    hydrateImgs(root);
  }
  let LS = { list: [], shown: 0 };
  function renderList(reset) {
    const f = $('#ls-filter').value, srt = $('#ls-sort').value, term = lower($('#ls-q').value.trim());
    let list = byFilter($('#ls-ders').value, $('#ls-konu').value);
    if (f === 'wrong') list = list.filter(q => q.wrong || stats(q).wrong);
    if (f === 'star') list = list.filter(q => q.star);
    if (f === 'due') list = list.filter(isDue);
    if (f === 'leech') list = list.filter(isLeech);
    if (f === 'learned') list = list.filter(isLearned);
    if (f === 'noans') list = list.filter(q => !q.answer);
    if (term) {
      // "test 3", "soru 5", "sayfa 12" / "s.12" numara olarak; kalan kelimeler metinde aranır
      let rest = term, m;
      const num = {};
      if ((m = rest.match(/test\s*-?\s*(\d+)/))) { num.test = +m[1]; rest = rest.replace(m[0], ' '); }
      if ((m = rest.match(/soru\s*(\d+)/))) { num.no = +m[1]; rest = rest.replace(m[0], ' '); }
      if ((m = rest.match(/(?:sayfa|s\.)\s*(\d+)/))) { num.printed = +m[1]; rest = rest.replace(m[0], ' '); }
      const words = rest.split(/\s+/).filter(Boolean);
      list = list.filter(q => {
        for (const k in num) if (q[k] !== num[k]) return false;
        const hay = lower(`${q.ders} ${q.kaynak} ${q.konu} ${q.answer || ''} ${q.source === 'foto' ? 'fotoğraf' : ''} ${q.history.map(h => reasonLabel(h.r)).join(' ')}`);
        return words.every(w => hay.includes(w));
      });
    }
    const sorters = {
      konu: (a, b) => trSort(a.ders, b.ders) || trSort(a.konu, b.konu) || (a.test ?? 0) - (b.test ?? 0) || (a.no ?? 0) - (b.no ?? 0) || (a.created || 0) - (b.created || 0),
      new: (a, b) => (b.created || 0) - (a.created || 0),
      due: (a, b) => (a.due || 0) - (b.due || 0),
      weak: (a, b) => weakness(b) - weakness(a)
    };
    list.sort(sorters[srt] || sorters.konu);
    LS = { list, shown: 0 };
    $('#ls-count').textContent = `${list.length} soru`;
    $('#ls-cards').innerHTML = list.length ? '' : '<p class="muted">Soru yok.</p>';
    moreList();
  }
  function moreList() {
    const chunk = LS.list.slice(LS.shown, LS.shown + 60);
    $('#ls-cards').insertAdjacentHTML('beforeend', chunk.map(cardSmall).join(''));
    LS.shown += chunk.length;
    $('#ls-more').classList.toggle('hidden', LS.shown >= LS.list.length);
    bindCards($('#ls-cards'));
  }
  $('#ls-more').addEventListener('click', moreList);
  let lsT = null;
  $('#ls-q').addEventListener('input', () => { clearTimeout(lsT); lsT = setTimeout(() => renderList(true), 180); });
  $('#ls-ders').addEventListener('change', () => { refreshKonu('#ls-ders', '#ls-konu'); renderList(true); });
  for (const id of ['#ls-konu', '#ls-filter', '#ls-sort']) $(id).addEventListener('change', () => renderList(true));

  async function openQuestion(id) {
    const q = Q.find(x => x.id === id); if (!q) return;
    const s = stats(q), src = await imgURL(q.id);
    const gl = { wrong: 'yanlış', hard: 'zorlandım', easy: 'rahat', guess: 'tahmin', blank: 'boş (çözemedim)' };
    const hist = q.history.slice().reverse().map(h => `<div>${new Date(h.t).toLocaleString('tr-TR')} — ${esc(h.c)} ${h.ok ? '✓' : '✗'}${h.g ? ' · ' + gl[h.g] : ''}${h.r ? ' · ' + esc(reasonLabel(h.r)) : ''} (${fmtSec(h.ms)})${h.rq ? ' · oturum içi tekrar' : ''}</div>`).join('') || 'Henüz çözülmedi.';
    let konu = q.konu;
    openModal(`
      <div class="row between"><b>${esc(q.ders)} · ${esc(q.kaynak)} · ${esc(qLabel(q))}</b><button data-close>Kapat</button></div>
      <img src="${src}" alt="" id="md-img" style="cursor:zoom-in">
      <div class="row">
        <div class="field" style="min-width:220px;flex:1">Konu <button type="button" class="picker" id="md-konu"></button></div>
        <label>Doğru cevap <select id="md-ans"><option value="">?</option>${LETTERS.map(l => `<option ${q.answer === l ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label>Şık sayısı <select id="md-ch"><option value="5" ${q.choices !== 4 && q.choices !== 3 ? 'selected' : ''}>5 (A–E)</option><option value="4" ${q.choices === 4 ? 'selected' : ''}>4 (A–D)</option><option value="3" ${q.choices === 3 ? 'selected' : ''}>3 (A–C)</option></select></label>
        <label class="inline"><input type="checkbox" id="md-wrong" ${q.wrong ? 'checked' : ''}> Yanlış</label>
        <label class="inline"><input type="checkbox" id="md-star" ${q.star ? 'checked' : ''}> Yıldızlı</label>
      </div>
      ${q.source === 'foto' ? `<p class="muted small">Fotoğrafla eklendi${q.created ? ' · ' + new Date(q.created).toLocaleDateString('tr-TR') : ''} · ilk cevabın: <b>${q.myAnswer ? esc(q.myAnswer) : 'boş'}</b></p>` : ''}
      <label class="field">Çözüm notu <small>isteğe bağlı, tekrarda cevaptan sonra görünür</small><textarea id="md-note" rows="2" maxlength="400">${esc(q.note || '')}</textarea></label>
      <p class="muted">${s.tries} deneme · ${s.wrong} yanlış · ort. süre ${fmtSec(s.avgMs)} · aralık ${q.ivl || 0} gün · kolaylık ${(q.ease || 2.3).toFixed(2)} · sıradaki tekrar ${isDue(q) ? 'şimdi' : new Date(q.due).toLocaleDateString('tr-TR')}</p>
      <details><summary>Çözüm geçmişi</summary><div class="hist">${hist}</div></details>
      <div class="row between" style="margin-top:12px">
        <div class="row">${q.crop ? '<button id="md-crop"><svg><use href="#i-crop"/></svg>Kırpmayı düzenle</button>' : ''}<button id="md-reset">Geçmişi sıfırla</button><button id="md-del" class="danger">Sil</button></div>
        <button id="md-save" class="primary">Kaydet</button>
      </div>`, 'wide');
    // konu seçici (seçim hemen kaydedilir, sonra soru penceresi yeniden açılır)
    const kb = $('#md-konu'); kb.removeAttribute('id'); kb.innerHTML = `<span>${esc(konu)}</span>`;
    kb.addEventListener('click', ev => {
      ev.stopPropagation();
      openPicker({ kind: 'konu', ders: q.ders, current: konu, onPick: async (v) => { q.konu = v; await saveQ(q); await reload(); toast('Konu değişti.'); openQuestion(id); } });
    });
    $('#md-img').onclick = () => openViewer(src);
    $('#md-save').onclick = async () => {
      const ch = +$('#md-ch').value, ans = $('#md-ans').value || null;
      if (ans && !LETTERS.slice(0, ch).includes(ans)) return toast(`${ch} şıklı soruda doğru cevap ${ans} olamaz.`);
      q.answer = ans; q.wrong = $('#md-wrong').checked; q.star = $('#md-star').checked;
      const nt = $('#md-note').value.trim(); if (nt) q.note = nt; else delete q.note;
      if (ch !== 5 || q.choices != null) q.choices = ch;
      if (q.myAnswer && !LETTERS.slice(0, ch).includes(q.myAnswer)) q.myAnswer = null;
      await saveQ(q); closeModal(); await reload(); renderList(true); toast('Kaydedildi.');
    };
    $('#md-del').onclick = async () => { q.deleted = Date.now(); await saveQ(q); closeModal(); await reload(); renderList(true); toast('Çöp kutusuna taşındı (30 gün içinde geri alabilirsin).'); };
    $('#md-reset').onclick = async () => {
      if (!confirm('Bu sorunun çözüm geçmişi ve tekrar durumu sıfırlansın mı?')) return;
      Object.assign(q, { history: [], ivl: 0, ease: 2.3, lapses: 0, reps: 0, due: Date.now(), last: null, resetAt: Date.now() });
      await saveQ(q); closeModal(); await reload(); renderList(true);
    };
    const cb = $('#md-crop');
    if (cb) cb.onclick = async () => {
      const book = BOOKS.find(b => b.id === q.crop.bookId);
      if (!book) return toast('Bu sorunun kitabı bu cihazda yok.');
      try {
        const pdf = await getBookPdf(book, null);
        const box = await openCropper({ pdf, page: q.crop.page, box: q.crop.box, title: qLabel(q) });
        if (!box) return openQuestion(id);
        const img = await hqCrop(pdf, q.crop.page, box); releaseHq();
        q.crop = { ...q.crop, box };
        await saveQ(q, DB.dataURLToBlob(img));
        toast('Kırpma güncellendi.'); openQuestion(id);
      } catch (e) { toast(e.message, 5000); }
    };
  }

  // =====================================================================
  // ANALİZ
  // =====================================================================
  $('#sa-ders').addEventListener('change', renderStats);
  function renderStats() {
    const list = byFilter($('#sa-ders').value, ''), now = Date.now();
    const H = list.flatMap(q => q.history.filter(h => !h.rq));
    const right = H.filter(h => h.ok).length, times = H.map(h => h.ms).filter(Boolean);
    const tile = (v, k) => `<div class="tile"><div class="v">${v}</div><div class="k">${k}</div></div>`;
    const tom = dayStart(now) + DAY, week = dayStart(now) + 7 * DAY;
    $('#sa-tiles').innerHTML =
      tile(list.length, 'Toplam soru') +
      tile(list.filter(isDue).length, 'Bekleyen tekrar') +
      tile(list.filter(q => q.due >= tom && q.due < tom + DAY).length, 'Yarın gelecek') +
      tile(list.filter(q => q.due > now && q.due < week).length, '7 gün içinde') +
      tile(list.filter(isLearned).length, 'Öğrenilen') +
      tile(H.length ? Math.round(right / H.length * 100) + '%' : '–', 'Tekrarda başarı') +
      tile(times.length ? fmtSec(times.reduce((a, b) => a + b, 0) / times.length) : '–', 'Ort. çözüm süresi') +
      tile(streak() + ' gün', 'Seri');

    // son 14 gün
    const days = [];
    for (let i = 13; i >= 0; i--) { const t = now - i * DAY; days.push({ k: dayKey(t), d: new Date(dayStart(t)), ok: 0, bad: 0 }); }
    const dm = new Map(days.map(d => [d.k, d]));
    list.forEach(q => q.history.forEach(h => { const d = dm.get(dayKey(h.t)); if (d) h.ok ? d.ok++ : d.bad++; }));
    const max = Math.max(1, ...days.map(d => d.ok + d.bad));
    $('#sa-daily').innerHTML = days.map(d => { const n = d.ok + d.bad;
      return `<div class="d" tabindex="0"><span class="tip">${d.d.toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' })}: ${n} soru · ${d.ok} doğru · ${d.bad} yanlış</span><span class="n">${n || ''}</span><div class="b ${n ? '' : 'zero'}" style="height:${Math.max(2, n / max * 120)}px"></div><span class="l">${d.d.getDate()}</span></div>`; }).join('');

    // ders tablosu
    const dg = {};
    for (const q of live()) { const g = dg[q.ders] ||= { n: 0, t: 0, ok: 0, l: 0 }; const s = stats(q); g.n++; g.t += s.tries; g.ok += s.right; if (isLearned(q)) g.l++; }
    const drows = Object.entries(dg).sort((a, b) => trSort(a[0], b[0]));
    $('#sa-ders-table').innerHTML = drows.length ? `<table class="topics"><thead><tr><th>Ders</th><th class="num">Soru</th><th>Başarı</th><th class="num">Öğrenilen</th></tr></thead><tbody>${drows.map(([d, g]) => {
      const r = g.t ? g.ok / g.t : null;
      return `<tr><td><b>${esc(d)}</b></td><td class="num">${g.n}</td><td><div class="bar-cell"><div class="bar good"><i style="width:${Math.round((r ?? 0) * 100)}%"></i></div><span>${r == null ? '–' : Math.round(r * 100) + '%'}</span></div></td><td class="num">${g.l}</td></tr>`; }).join('')}</tbody></table>` : '<p class="muted">Henüz veri yok.</p>';

    // hata nedenleri
    const rc = {}; let rn = 0;
    list.forEach(q => q.history.forEach(h => { if (h.r) { rc[h.r] = (rc[h.r] || 0) + 1; rn++; } }));
    const rmax = Math.max(1, ...Object.values(rc));
    $('#sa-reasons').innerHTML = rn ? REASONS.filter(r => rc[r.id]).sort((a, b) => rc[b.id] - rc[a.id]).map(r =>
      `<div class="hbar"><span>${r.label}</span><div class="bar"><i style="width:${rc[r.id] / rmax * 100}%"></i></div><span class="v">${rc[r.id]}</span></div>`).join('') +
      `<p class="muted small">Toplam ${rn} yanlışta neden seçildi.</p>` : '<p class="muted">Yanlış yaptığında nedenini seçersen burada görünür.</p>';

    // konu tablosu
    const groups = {};
    for (const q of list) {
      const key = q.ders + ' › ' + q.konu;
      const g = groups[key] ||= { ders: q.ders, konu: q.konu, n: 0, marked: 0, tries: 0, wrong: 0, ms: [], learned: 0, due: 0 };
      const s = stats(q);
      g.n++; if (q.wrong) g.marked++; if (isLearned(q)) g.learned++; if (isDue(q)) g.due++;
      g.tries += s.tries; g.wrong += s.wrong; q.history.forEach(h => !h.rq && h.ms && g.ms.push(h.ms));
    }
    const rows = Object.values(groups).map(g => ({ ...g, rate: g.tries ? (g.tries - g.wrong) / g.tries : null, avg: g.ms.length ? g.ms.reduce((a, b) => a + b, 0) / g.ms.length : null }))
      .sort((a, b) => ((a.rate ?? 1) - (b.rate ?? 1)) || (b.marked - a.marked));
    $('#sa-topics').innerHTML = rows.length ? `<table class="topics">
      <thead><tr><th>Konu</th><th class="num">Soru</th><th class="num">İlk yanlış</th><th class="num">Bekleyen</th><th>Başarı (tekrarda)</th><th class="num">Ort. süre</th><th class="num">Öğrenilen</th></tr></thead>
      <tbody>${rows.map(g => `<tr>
        <td><b>${esc(g.konu)}</b><br><small>${esc(g.ders)}</small></td>
        <td class="num">${g.n}</td><td class="num">${g.marked}</td><td class="num">${g.due}</td>
        <td><div class="bar-cell"><div class="bar good" title="${g.tries - g.wrong} doğru / ${g.tries} deneme"><i style="width:${Math.round((g.rate ?? 0) * 100)}%"></i></div><span>${g.rate == null ? '–' : Math.round(g.rate * 100) + '%'}</span></div></td>
        <td class="num">${fmtSec(g.avg)}</td><td class="num">${g.learned} / ${g.n}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">Henüz veri yok.</p>';

    const worst = list.filter(q => (q.lapses || 0) > 0).sort((a, b) => (b.lapses || 0) - (a.lapses || 0) || weakness(b) - weakness(a)).slice(0, 12);
    $('#sa-worst').innerHTML = worst.map(cardSmall).join('') || '<p class="muted">Tekrarlarda henüz yanlış yok.</p>';
    bindCards($('#sa-worst'));
    renderTime(); renderGoalDays(); renderStudyList(list); renderExams(); renderWeekly();
    if (window.Timer) $('#sa-desk').innerHTML = Timer.statsHtml($('#sa-ders').value);
  }

  // ---------------------------------------------------------------------
  // haftalık öneriler: son 14 günün çözümlerinden somut, uygulanabilir cümleler
  // ---------------------------------------------------------------------
  const WEEK_TOPIC_MAX = 15;
  function renderWeekly() {
    const now = Date.now(), d7 = now - 7 * DAY, d14 = now - 14 * DAY, L = live();
    const hs = L.flatMap(q => q.history.filter(h => !h.rq && h.t > d14).map(h => ({ ...h, q })));
    const tips = [];
    // masa başı (sayaç) oturumlarından çıkan öneriler: tekrar olmasa da gösterilir
    const desk = window.Timer ? Timer.weeklyTips($('#sa-ders').value) : [];
    const wkHtml = (t, i) => `<div class="wk ${t.cls}"><p>${t.html}</p>${t.topic ? `<button class="btn soft sm" data-wk="${i}">Bu konudan ${Math.min(WEEK_TOPIC_MAX, L.filter(q => q.ders === t.topic.ders && q.konu === t.topic.konu).length)} soru çöz</button>` : ''}</div>`;
    if (!hs.length) { $('#sa-weekly').innerHTML = desk.map(wkHtml).join('') + '<p class="muted">Son iki haftada çözülmüş tekrar yok. Birkaç gün plan yapınca tekrar önerileri de burada çıkar.</p>'; return; }
    // 1) bu hafta / geçen hafta
    const w1 = hs.filter(h => h.t > d7), w0 = hs.filter(h => h.t <= d7), acc = (a) => (a.length ? a.filter(h => h.ok).length / a.length : null);
    const a1 = acc(w1), a0 = acc(w0);
    if (w1.length) tips.push({ cls: 'info', html: `Bu hafta <b>${w1.length}</b> tekrar çözdün, doğru payın <b>%${Math.round(a1 * 100)}</b>${a0 != null && w0.length >= 5 ? ` (geçen hafta %${Math.round(a0 * 100)}${a1 - a0 >= 0.05 ? ', yükseliyor' : a0 - a1 >= 0.05 ? ', düşüyor' : ''})` : ''}.` });
    // 2) en çok yanlış yapılan konu → o konudan çalış
    const byT = new Map();
    for (const h of hs) { const k = h.q.ders + '|' + h.q.konu; const g = byT.get(k) || { ders: h.q.ders, konu: h.q.konu, n: 0, bad: 0, ms: [] }; g.n++; if (!h.ok) g.bad++; if (h.ms) g.ms.push(Math.min(h.ms, 5 * 60000)); byT.set(k, g); }
    const weak = [...byT.values()].filter(g => g.bad >= 2).sort((a, b) => b.bad - a.bad || b.bad / b.n - a.bad / a.n)[0];
    if (weak) tips.push({ cls: 'bad', topic: weak, html: `En çok takıldığın konu <b>${esc(weak.konu)}</b> (${esc(weak.ders)}): son 2 haftada ${weak.n} tekrarda <b>${weak.bad} yanlış</b>. Önce kitaptan konuyu 20–30 dk gözden geçir, sonra bu konunun sorularını art arda çöz.` });
    // 3) en sık hata nedeni → ona özel öneri
    const rc = {}; hs.forEach(h => { if (h.r) rc[h.r] = (rc[h.r] || 0) + 1; });
    const top = Object.entries(rc).sort((a, b) => b[1] - a[1])[0];
    const REASON_TIP = {
      konu: 'Tekrar tek başına yetmiyor: bu yanlışlarda kısa konu özeti çıkar ve "Çözüm notu"na kuralı yaz.',
      islem: 'İşlemi kâğıtta sıralı yaz, sonucu şıklara bakmadan bul; son adımda bir kez geri kontrol et.',
      dikkat: 'Soru kökündeki "değildir / yanlıştır / en az" gibi sözcüklerin altını çiz; şıkkı işaretlemeden önce kökü bir kez daha oku.',
      okuma: 'Uzun sorularda önce kökü oku, sonra metne dön. Verilenleri kenara madde madde yaz.',
      sure: 'Süre yetmiyorsa: 1,5 dakikayı geçen soruyu işaretleyip geç, turun sonunda dön. Denemelerde iki tur taktiği uygula.',
      diger: 'Yanlış nedenini seçerken daha belirgin olanı seçersen öneriler de netleşir.'
    };
    if (top && top[1] >= 3) tips.push({ cls: 'star', html: `Yanlışlarının en sık nedeni <b>${esc(reasonLabel(top[0]))}</b> (${top[1]} kez). ${REASON_TIP[top[0]] || ''}` });
    // 4) en yavaş konu (en az 3 çözüm)
    const slow = [...byT.values()].filter(g => g.ms.length >= 3).map(g => ({ ...g, avg: g.ms.reduce((a, b) => a + b, 0) / g.ms.length })).sort((a, b) => b.avg - a.avg)[0];
    if (slow && slow.avg > 120000) tips.push({ cls: 'info', html: `<b>${esc(slow.konu)}</b> sorularında ortalaman ${fmtSec(slow.avg)}. Bu konuda hız için aynı tip soruyu süre tutarak çöz; hedef 1,5 dk altı.` });
    // 5) tahminle doğru bilinenler
    const guess = w1.filter(h => h.ok && h.g === 'guess').length;
    if (guess >= 3) tips.push({ cls: 'star', html: `Bu hafta <b>${guess}</b> soruyu tahminle doğru yaptın. Bunlar ertesi gün yeniden geliyor; şansa bırakma, çözüm yolunu not et.` });
    tips.push(...desk);
    $('#sa-weekly').innerHTML = tips.map(wkHtml).join('');
    $('#sa-weekly').onclick = (e) => {
      const b = e.target.closest('[data-wk]'); if (!b) return; const t = tips[+b.dataset.wk].topic;
      // kendi soruların + soru bankasından aynı konudan hiç görmediğin birkaç soru (ezberi değil yöntemi ölçer)
      const fresh = bankQs().filter(q => !q.history.length && q.ders === t.ders && normKonu(q.konu) === normKonu(t.konu)).slice(0, 5).map(q => q.id);
      const ids = [...live().filter(q => q.ders === t.ders && q.konu === t.konu).sort((a, b2) => (b2.lapses || 0) - (a.lapses || 0)).slice(0, WEEK_TOPIC_MAX - fresh.length).map(q => q.id), ...fresh];
      if (ids.length) startSession(ids);
    };
  }

  // ---------------------------------------------------------------------
  // deneme netleri
  // ---------------------------------------------------------------------
  const fmtNet = (n) => Number(n.toFixed(2)).toLocaleString('tr-TR');
  const signed = (n) => (n > 0 ? '+' : n < 0 ? '−' : '±') + fmtNet(Math.abs(n));
  function examChart(xs, max) {
    const W = 640, H = 170, L = 52, R = 34, T = 18, B = 26, pts = xs.slice(-12), nets = pts.map(Daily.examTotal);
    const lo = Math.max(0, Math.floor((Math.min(...nets) - 5) / 10) * 10), hi = Math.min(max, Math.max(lo + 10, Math.ceil((Math.max(...nets) + 5) / 10) * 10));
    const x = (i) => L + (pts.length === 1 ? (W - L - R) / 2 : i * (W - L - R) / (pts.length - 1)), y = (v) => H - B - (v - lo) / (hi - lo) * (H - T - B);
    const grid = [lo, (lo + hi) / 2, hi].map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="ex-grid"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" class="ex-ax">${Math.round(v)}</text>`).join('');
    const line = pts.length > 1 ? `<polyline class="ex-line" points="${pts.map((e, i) => `${x(i).toFixed(1)},${y(nets[i]).toFixed(1)}`).join(' ')}"/>` : '';
    const dots = pts.map((e, i) => `<circle cx="${x(i)}" cy="${y(nets[i])}" r="4.5" class="ex-dot"><title>${new Date(e.t).toLocaleDateString('tr-TR')}${e.ad ? ' · ' + esc(e.ad) : ''}: ${fmtNet(nets[i])} net</title></circle>
      <text x="${x(i)}" y="${y(nets[i]) - 9}" text-anchor="middle" class="ex-val">${fmtNet(nets[i])}</text>
      <text x="${x(i)}" y="${H - 8}" text-anchor="middle" class="ex-ax">${new Date(e.t).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' })}</text>`).join('');
    return `<svg class="ex-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Toplam net gidişatı">${grid}${line}${dots}</svg>`;
  }
  function renderExams() {
    const all = Daily.exams(), box = $('#sa-exams');
    if (!all.length) { box.innerHTML = '<p class="muted">Henüz deneme yok. İlk denemeni girince net grafiğin burada çıkar.</p>'; return; }
    box.innerHTML = ['TYT', 'AYT'].map(tur => {
      const xs = all.filter(e => e.tur === tur); if (!xs.length) return '';
      const secs = Daily.SECTIONS[tur], max = secs.reduce((s, [, , m]) => s + m, 0), last = xs[xs.length - 1], prev = xs[xs.length - 2];
      const tot = Daily.examTotal(last), avg3 = xs.slice(-3).reduce((s, e) => s + Daily.examTotal(e), 0) / Math.min(3, xs.length);
      // en çok puan kaybettiğin bölüm: son denemede boş + yanlışın götürdüğü net (soru sayısına göre)
      const loss = secs.map(([k, l, m]) => ({ l, lost: m - Daily.examNet(last, k), m })).sort((a, b) => b.lost - a.lost)[0];
      const rows = secs.map(([k, l, m]) => {
        const n = Daily.examNet(last, k), d = prev ? n - Daily.examNet(prev, k) : null, v = last.s[k];
        return `<tr><td><b>${l}</b></td><td class="num">${v.d} / ${v.y} / ${m - v.d - v.y}</td><td class="num"><b>${fmtNet(n)}</b> <small class="muted">/ ${m}</small></td><td class="num ${d > 0 ? 'good-text' : d < 0 ? 'bad-text' : ''}">${d == null ? '–' : signed(d)}</td></tr>`;
      }).join('');
      const td = prev ? tot - Daily.examTotal(prev) : null;
      return `<div class="ex-block"><div class="ex-sum"><span class="pill">${tur}${tur === 'AYT' ? ' Sayısal' : ''}</span>
          <b class="ex-big">${fmtNet(tot)}</b><span class="muted">net (son deneme${td == null ? '' : `, öncekine göre <b class="${td > 0 ? 'good-text' : td < 0 ? 'bad-text' : ''}">${signed(td)}</b>`})</span>
          ${xs.length >= 3 ? `<span class="muted">· son 3 ortalama ${fmtNet(avg3)}</span>` : ''}</div>
        ${examChart(xs, max)}
        <table class="topics ex-table"><thead><tr><th>Bölüm</th><th class="num">D / Y / B</th><th class="num">Net</th><th class="num">Değişim</th></tr></thead><tbody>${rows}</tbody></table>
        <p class="ex-tip">En çok net kaybettiğin yer <b>${loss.l}</b>: ${fmtNet(loss.lost)} net açık (${loss.m} soruda). Yanlışlarını eklerken önce bu bölümün sorularını ekle.</p></div>`;
    }).join('') + `<details class="ex-all"><summary>Tüm denemeler (${all.length})</summary>${all.slice().reverse().map(e =>
      `<div class="ex-row"><span>${new Date(e.t).toLocaleDateString('tr-TR')} · ${e.tur}${e.ad ? ' · ' + esc(e.ad) : ''}</span><b>${fmtNet(Daily.examTotal(e))} net</b><button class="btn ghost sm" data-exdel="${esc(e.id)}">Sil</button></div>`).join('')}</details>`;
  }
  function openExamForm(tur = 'TYT') {
    const secs = Daily.SECTIONS[tur], d = new Date(), iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    openModal(`<h2>Deneme ekle</h2>
      <div class="ex-tur"><button type="button" data-t="TYT" class="${tur === 'TYT' ? 'on' : ''}">TYT</button><button type="button" data-t="AYT" class="${tur === 'AYT' ? 'on' : ''}">AYT Sayısal</button></div>
      <div class="grid-2"><label class="field">Tarih <input type="date" id="ex-date" value="${iso}"></label>
        <label class="field">Yayın / ad <small>isteğe bağlı</small><input id="ex-ad" maxlength="60" placeholder="ör. Türkiye geneli 3"></label></div>
      <table class="topics ex-form"><thead><tr><th>Bölüm</th><th class="num">Doğru</th><th class="num">Yanlış</th><th class="num">Net</th></tr></thead>
        <tbody>${secs.map(([k, l, m]) => `<tr data-k="${k}" data-m="${m}"><td><b>${l}</b><br><small class="muted">${m} soru</small></td>
          <td class="num"><input type="number" inputmode="numeric" min="0" max="${m}" class="ex-d"></td><td class="num"><input type="number" inputmode="numeric" min="0" max="${m}" class="ex-y"></td><td class="num ex-n">0</td></tr>`).join('')}</tbody>
        <tfoot><tr><td><b>Toplam</b></td><td></td><td></td><td class="num"><b id="ex-tot">0</b></td></tr></tfoot></table>
      <div class="actions modal-actions"><button class="btn ghost" data-close>Vazgeç</button><button class="btn primary" id="ex-ok">Kaydet</button></div>`);
    const read = () => [...$$('.ex-form tbody tr')].map(r => ({ k: r.dataset.k, m: +r.dataset.m, r, d: Math.max(0, parseInt(r.querySelector('.ex-d').value, 10) || 0), y: Math.max(0, parseInt(r.querySelector('.ex-y').value, 10) || 0) }));
    const upd = () => {
      let t = 0;
      read().forEach(v => { const n = v.d - v.y / 4; t += n; v.r.querySelector('.ex-n').textContent = fmtNet(n); v.r.classList.toggle('bad', v.d + v.y > v.m); });
      $('#ex-tot').textContent = fmtNet(t);
    };
    $('.ex-form').addEventListener('input', upd);
    $$('.ex-tur button').forEach(b => { b.onclick = () => { if (b.dataset.t !== tur) openExamForm(b.dataset.t); }; });
    $('#ex-ok').onclick = async () => {
      const v = read(), bad = v.find(x => x.d + x.y > x.m);
      if (bad) return toast(`${secs.find(s => s[0] === bad.k)[1]}: doğru + yanlış ${bad.m}'i geçemez.`);
      if (!v.some(x => x.d + x.y > 0)) return toast('En az bir bölümün doğru/yanlışını gir.');
      const day = $('#ex-date').value, t = day ? new Date(day + 'T12:00').getTime() : Date.now();
      const prev = Daily.exams().filter(e => e.tur === tur && e.t <= t).pop();
      const e = await Daily.addExam({ t, tur, ad: $('#ex-ad').value.trim(), s: Object.fromEntries(v.map(x => [x.k, { d: x.d, y: x.y }])) });
      await markChanged(1);
      closeModal(); renderStats();
      const n = Daily.examTotal(e);
      toast(prev ? `${tur}: ${fmtNet(n)} net (öncekine göre ${signed(n - Daily.examTotal(prev))}).` : `${tur}: ${fmtNet(n)} net kaydedildi.`, 4000);
    };
  }
  $('#ex-add').addEventListener('click', () => openExamForm(Daily.exams().slice(-1)[0]?.tur || 'TYT'));
  $('#sa-exams').addEventListener('click', async e => {
    const b = e.target.closest('[data-exdel]'); if (!b) return;
    if (!confirm('Bu deneme silinsin mi?')) return;
    await Daily.delExam(b.dataset.exdel); await markChanged(1); renderStats();
  });
  const fmtDur = (ms) => { const m = Math.round(ms / 60000); return m < 60 ? `${m} dk` : `${Math.floor(m / 60)} sa ${m % 60} dk`; };
  function renderTime() {
    const now = Date.now(), days = [];
    for (let i = 6; i >= 0; i--) { const t = now - i * DAY, u = Daily.usageOf(dayKey(t)); days.push({ t: dayStart(t), u, all: u.q + u.c + u.o }); }
    const td = days[6], week = days.reduce((s, d) => s + d.all, 0), max = Math.max(60000, ...days.map(d => d.all));
    const wd = ['Pz', 'Pt', 'Sa', 'Ça', 'Pe', 'Cu', 'Ct'];
    const tile = (v, k) => `<div class="tile"><div class="v">${v}</div><div class="k">${k}</div></div>`;
    $('#sa-time').innerHTML = `<div class="tiles compact-tiles">${tile(fmtDur(td.all), 'Bugün')}${tile(fmtDur(week), 'Son 7 gün')}${tile(fmtDur(week / 7), 'Günlük ortalama')}</div>
      <div class="time-bars">${days.map((d, i) => `<div class="tb${i === 6 ? ' today' : ''}" title="${fmtDur(d.all)}"><span class="n">${d.all >= 60000 ? Math.round(d.all / 60000) : ''}</span><div class="b" style="height:${Math.max(2, d.all / max * 100)}px"></div><span class="l">${wd[new Date(d.t).getDay()]}</span></div>`).join('')}</div>
      <p class="muted small">Bugün: sorular ${fmtDur(td.u.q)} · kartlar ${fmtDur(td.u.c)} · diğer ekranlar ${fmtDur(td.u.o)}. Çubuklardaki sayılar dakika.</p>`;
  }
  function renderGoalDays() {
    const D = Daily.lastDays(14, dayCounts());
    $('#sa-goals').innerHTML = D.map((d, i) => {
      const today = i === D.length - 1; // bugün bitmediyse "yarım" değil, sürüyor
      const cls = d.met === true ? 'ok' : d.met === false ? (today ? 'now' : 'no') : 'none';
      const tip = d.goal ? (d.met === null ? 'iş yoktu' : `${d.done.q}/${d.goal.q} soru · ${d.done.c}/${d.goal.c} kart`) : 'plan yok';
      return `<div class="gd ${cls}" title="${new Date(d.t).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' })}: ${tip}"><span>${new Date(d.t).getDate()}</span></div>`;
    }).join('') + `<p class="muted small" style="width:100%">Yeşil: plan bitti · kırmızı: yarım kaldı · çerçeveli: bugün · gri: plan yok ya da iş yoktu.</p>`;
  }
  function renderStudyList(list) {
    const items = list.filter(q => Daily.needsStudy(q.id, qStudyEntries(q))).map(q => ({ ders: q.ders, konu: q.konu, n: Daily.failStreak(q.id, qStudyEntries(q)), kind: 'soru' }));
    const d = $('#sa-ders').value;
    if (window.Cards) Cards.all().filter(c => !c.deleted && (!d || c.ders === d)).forEach(c => { const e = Cards.studyEntries(c); if (Daily.needsStudy(c.id, e)) items.push({ ders: c.ders, konu: c.konu, n: Daily.failStreak(c.id, e), kind: 'kart' }); });
    const g = new Map();
    items.forEach(it => { const k = it.ders + '|' + it.konu; const x = g.get(k) || { ders: it.ders, konu: it.konu, soru: 0, kart: 0 }; x[it.kind]++; g.set(k, x); });
    const rows = [...g.values()].sort((a, b) => (b.soru + b.kart) - (a.soru + a.kart));
    $('#sa-study').innerHTML = rows.length ? `<table class="topics"><thead><tr><th>Konu</th><th class="num">Soru</th><th class="num">Kart</th></tr></thead><tbody>${rows.map(r => `<tr><td><b>${esc(r.konu)}</b><br><small>${esc(r.ders)}</small></td><td class="num">${r.soru}</td><td class="num">${r.kart}</td></tr>`).join('')}</tbody></table>` : `<p class="muted">Şu an yok. Bir soruyu ya da kartı ${Daily.prefs().leech} kez üst üste bilemezsen burada görünür.</p>`;
  }
  $('#sa-daily').addEventListener('click', e => { const d = e.target.closest('.d'); $$('#sa-daily .d').forEach(x => x.classList.toggle('show', x === d && !x.classList.contains('show'))); });

  // =====================================================================
  // YEDEK, GERİ YÜKLEME, ÇÖP KUTUSU
  // =====================================================================
  async function renderBackup() {
    $('#bk-last').textContent = BACKUP.last ? `Son yedek: ${new Date(BACKUP.last).toLocaleString('tr-TR')} · o zamandan beri ${BACKUP.changes} değişiklik.` : 'Henüz yedek alınmadı.';
    const rp = await DB.getMeta('restorePoint', null);
    $('#bk-undo').classList.toggle('hidden', !(rp && rp.added));
    const tr = Q.filter(q => q.deleted).sort((a, b) => b.deleted - a.deleted);
    $('#bk-trash').innerHTML = tr.length ? tr.map(q => `<div class="card" data-tid="${esc(q.id)}"><img data-img="${esc(q.id)}" alt=""><div class="body"><div><b>${esc(q.konu)}</b> · ${esc(qLabel(q))}</div>
      <div class="muted small">${new Date(q.deleted).toLocaleDateString('tr-TR')} tarihinde silindi</div>
      <div class="tools"><button class="btn soft" data-act="restore">Geri al</button><button class="btn danger" data-act="purge">Kalıcı sil</button></div></div></div>`).join('') : '<p class="muted">Çöp kutusu boş.</p>';
    hydrateImgs($('#bk-trash'));
    if (navigator.storage && navigator.storage.estimate) {
      const e = await navigator.storage.estimate(), mb = (x) => (x / 1048576).toFixed(0) + ' MB';
      const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
      $('#bk-usage').textContent = `Kullanılan alan: ${mb(e.usage || 0)} / yaklaşık ${mb(e.quota || 0)}.${persisted ? ' Veriler kalıcı olarak korunuyor.' : ''}`;
    }
  }
  $('#bk-trash').addEventListener('click', async e => {
    const c = e.target.closest('[data-tid]'), act = e.target.closest('[data-act]')?.dataset.act; if (!c || !act) return;
    const q = Q.find(x => x.id === c.dataset.tid); if (!q) return;
    if (act === 'restore') { q.deleted = null; await saveQ(q); toast('Soru geri alındı.'); }
    if (act === 'purge') { if (!confirm('Bu soru kalıcı olarak silinsin mi? Geri alınamaz.')) return; await DB.deleteQuestionHard(q.id); dropImg(q.id); }
    await reload(); renderBackup();
  });
  async function purgeTrash() {
    const old = Q.filter(q => q.deleted && Date.now() - q.deleted > TRASH_DAYS * DAY);
    for (const q of old) await DB.deleteQuestionHard(q.id);
    if (old.length) Q = Q.filter(q => !old.includes(q));
  }

  async function buildBackup(onProgress) {
    // hiç çözülmemiş soru bankası soruları yedeğe girmez (depodan yeniden indirilebilir; yedek küçük kalsın)
    const qs = (await DB.all()).filter(q => !(q.bank && !(q.history || []).length)), books = (await DB.books.all()).map(b => ({ ...b, hasFile: false }));
    const keys = new Set(await DB.images.keys());
    const entries = [], imgMap = {};
    let n = 0;
    for (const q of qs) {
      if (!keys.has(q.id)) continue;
      const r = await DB.images.get(q.id); if (!r || !r.blob) continue;
      const name = `img/${++n}.jpg`; imgMap[q.id] = name; entries.push({ name, data: r.blob });
    }
    const cards = await DB.cards.all();
    // ayarlar, oturumlar ve Program bellekten değil kayıttan okunur: başka sekmede yapılan iş de yedeğe girer
    const daily = await Daily.exportFresh(), prefs = (await DB.getMeta('prefs', null)) || PREFS;
    entries.unshift({ name: 'data.json', data: JSON.stringify({ app: 'soru-tekrar', v: 4, exported: Date.now(), questions: qs, books, prefs, imgMap, cards, daily }) });
    return { blob: await Zip.write(entries, onProgress), qs, n, cards };
  }
  async function exportBackup() {
    const st = $('#bk-status');
    try {
      st.textContent = 'Yedek hazırlanıyor…';
      const { blob, qs, n, cards } = await buildBackup((i, t) => { st.textContent = `Yedek hazırlanıyor… ${i}/${t}`; });
      const fname = `soru-tekrar-yedek-${new Date().toISOString().slice(0, 10)}.zip`;
      const file = new File([blob], fname, { type: 'application/zip' });
      const info = `${qs.length} soru, ${n} resim${cards.length ? `, ${cards.length} kart` : ''} (${(blob.size / 1048576).toFixed(1)} MB)`;
      const done = async () => {
        BACKUP = { last: Date.now(), changes: 0 }; await DB.setMeta('backup', BACKUP);
        st.textContent = `Yedek alındı: ${info}.`; updateHome(); renderBackup();
      };
      const touchApple = /iPad|iPhone|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document;
      if (touchApple && navigator.canShare && navigator.canShare({ files: [file] })) {
        // iPad: paylaşım penceresi kullanıcının dokunuşuyla açılmalı; hazırlık uzun sürdüyse ilk dokunuşun süresi dolmuş olur.
        // Bu yüzden hazır dosya için ayrı bir "Kaydet" düğmesi gösterilir.
        st.innerHTML = `Yedek hazır: ${esc(info)}. <button class="btn primary sm" id="bk-share">Dosyalar'a kaydet / paylaş</button>`;
        $('#bk-share').onclick = async () => {
          try { await navigator.share({ files: [file], title: 'Soru Tekrar yedeği' }); await done(); }
          catch (e) { st.textContent = e.name === 'AbortError' ? 'Yedek kaydedilmedi (iptal edildi). Yeniden "Yedek al"a dokunabilirsin.' : 'Paylaşım açılamadı: ' + e.message; }
        };
        return;
      }
      const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = fname;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      await done();
    } catch (e) { console.error(e); st.textContent = 'Yedek alınamadı: ' + e.message; }
  }
  $('#bk-export').addEventListener('click', exportBackup);

  // Birleştirme: çözüm geçmişleri birleşir; bilgi alanlarında en son düzenlenen, tekrar durumunda en son çözülen kazanır.
  const META_KEYS = ['ders', 'kaynak', 'konu', 'answer', 'myAnswer', 'choices', 'source', 'wrong', 'star', 'deleted', 'crop', 'test', 'printed', 'no', 'bookId', 'bookPage', 'page', 'file', 'note', 'created', 'updated'];
  const SRS_KEYS = ['ivl', 'ease', 'due', 'lapses', 'reps', 'last'];
  // "Geçmişi sıfırla" zamanı (resetAt) birleştirmede korunur: sıfırlamadan önceki geçmiş eski bir yedekten geri gelmez
  const lastT = (q) => Math.max(q.last || 0, q.resetAt || 0, ...(q.history || []).map(h => h.t));
  function mergeQ(o, n) {
    if (!o) return n;
    const resetAt = Math.max(o.resetAt || 0, n.resetAt || 0);
    const hs = new Map([...(o.history || []), ...(n.history || [])].filter(h => h.t > resetAt).map(h => [h.t + '|' + h.c, h]));
    const out = { ...o, history: [...hs.values()].sort((a, b) => a.t - b.t) };
    if (resetAt) out.resetAt = resetAt;
    const m = (n.updated || 0) > (o.updated || 0) ? n : o, s = lastT(n) > lastT(o) ? n : o;
    META_KEYS.forEach(k => { if (k in m) out[k] = m[k]; });
    if (!('note' in m)) delete out.note; // daha yeni kopyada silinmiş çözüm notu eskisinden geri gelmez
    SRS_KEYS.forEach(k => { if (k in s) out[k] = s[k]; });
    // soru bankası: bir cihazda yanlış/tahminle çözülüp tekrar listesine geçtiyse birleşimde de geçmiş kalır
    if ((o.bank || n.bank) && !(o.bank && n.bank)) {
      const gq = !o.bank ? o : n; delete out.bank; if (gq.wrong) out.wrong = true;
      // diğer cihazdaki daha yeni "bankada kalır" çözümü sonsuz vade getirmesin: tekrar takvimi listeye geçen kopyadan
      if ((out.due || 0) >= BANK_DUE) SRS_KEYS.forEach(k => { if (k in gq) out[k] = gq[k]; });
    }
    // sıfırlama varsa eski kayıtların hata sayısı geri gelmesin: sadece sıfırlamadan sonra sayılanlar
    const after = (q) => ((q.resetAt || 0) >= resetAt ? (q.lapses || 0) : 0);
    out.lapses = Math.max(resetAt ? Math.max(after(o), after(n)) : Math.max(o.lapses || 0, n.lapses || 0), out.history.filter(h => !h.ok && !h.rq).length);
    return out;
  }
  $('#bk-import').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    const st = $('#bk-status');
    try {
      st.textContent = 'Yedek okunuyor…';
      let data, zip = null;
      if (/\.zip$/i.test(f.name) || f.type === 'application/zip') { zip = await Zip.read(f); data = JSON.parse(await zip.text('data.json')); }
      else data = JSON.parse(await f.text());
      if (!data || data.app && data.app !== 'soru-tekrar' || !Array.isArray(data.questions)) throw new Error('Bu bir Soru Tekrar yedeği değil');
      const incoming = data.questions.map(q => normalizeQ({ ...q }));
      if (incoming.some(q => typeof q.id !== 'string' || !q.id)) throw new Error('Yedekte kimliği eksik soru kaydı var');
      if ((data.books || []).some(b => !b || typeof b.id !== 'string' || !b.id)) throw new Error('Yedekte kimliği eksik kitap kaydı var');
      if ((data.books || []).some(b => !Array.isArray(b.pages) || b.pages.some(p => !p || typeof p !== 'object'))) throw new Error('Yedekteki kitap dizini bozuk');
      if (data.imgMap && (typeof data.imgMap !== 'object' || Object.values(data.imgMap).some(v => typeof v !== 'string'))) throw new Error('Yedekteki resim listesi bozuk');
      const existing = new Map(Q.map(q => [q.id, q]));
      const localImgs = new Set(await DB.images.keys());
      const now = Date.now();

      // 1) HAZIRLIK — veritabanına hiçbir şey yazılmadan önce her şey okunur ve doğrulanır
      const writes = [], added = [], prevQ = [], prevImg = [], addedImg = []; let imgs = 0;
      for (let i = 0; i < incoming.length; i++) {
        const n = incoming[i], o = existing.get(n.id);
        // resim: yerelde yoksa ya da gelen kayıt daha yeni düzenlenmişse (ör. başka cihazda kırpma düzeltildi) gelen resim alınır
        const wantImg = !localImgs.has(n.id) || (o && (n.updated || 0) > (o.updated || 0));
        let blob = null;
        if (wantImg) {
          if (typeof n.img === 'string' && n.img.startsWith('data:')) blob = DB.dataURLToBlob(n.img);
          else if (zip && data.imgMap && data.imgMap[n.id]) {
            await zip.bytes(data.imgMap[n.id]);                 // CRC doğrulaması (bozuksa hata fırlatır)
            blob = await zip.blob(data.imgMap[n.id]);           // yazarken dosyadan okunur, belleğe kopyalanmaz
            // yedek bu resmi vaat ediyor ama dosya yok ve bu cihazda da yok: soru resimsiz kalmasın, hiçbir şey yazılmasın
            if (!blob && !localImgs.has(n.id)) throw new Error(`Yedekte bir soru resmi eksik (${data.imgMap[n.id]}). Yedek eksik kopyalanmış olabilir`);
          }
          if (blob) {
            imgs++;
            if (o && localImgs.has(n.id)) { const r = await DB.images.get(n.id); if (r) prevImg.push(r); }
            else if (o) addedImg.push(n.id); // var olan ama resmi olmayan soruya resim eklendi: geri alınca silinecek
          }
        }
        delete n.img; if (blob || localImgs.has(n.id)) n.hasImg = true;
        if (o) prevQ.push(o); else added.push(n.id);
        writes.push({ q: normalizeQ(mergeQ(o, n)), blob }); // birleşen alanlar da tutarlı olsun (ör. 4 şık + E cevabı)
        if (i % 50 === 0) { st.textContent = `Yedek doğrulanıyor… ${i + 1}/${incoming.length}`; await tick(); }
      }
      const bookWrites = [], prevBooks = [], addedBooks = [];
      for (const b of data.books || []) {
        const old = BOOKS.find(x => x.id === b.id);
        if (!old || (b.updated || 0) > (old.updated || 0)) { bookWrites.push(old ? { ...b, hasFile: old.hasFile } : { ...b, hasFile: false }); old ? prevBooks.push(old) : addedBooks.push(b.id); }
      }
      const cardPrep = Cards.prepareRestore(data.cards); // bilgi kartları (eski yedeklerde yok)
      const prevPrefs = JSON.parse(JSON.stringify(PREFS)), newPrefs = JSON.parse(JSON.stringify(PREFS));
      if (data.prefs) {
        for (const k of ['ders', 'kaynak', 'konu']) { newPrefs.fav[k] = uniq([...newPrefs.fav[k], ...(data.prefs.fav?.[k] || [])]); newPrefs.recent[k] = uniq([...newPrefs.recent[k], ...(data.prefs.recent?.[k] || [])]).slice(0, 12); }
        newPrefs.custom.ders = uniq([...newPrefs.custom.ders, ...(data.prefs.custom?.ders || [])]);
        for (const k of ['konu', 'kaynak']) for (const [d, arr] of Object.entries(data.prefs.custom?.[k] || {})) newPrefs.custom[k][d] = uniq([...(newPrefs.custom[k][d] || []), ...arr]);
      }
      // geri alma noktası: bu geri yüklemenin eklediği ve değiştirdiği her şeyin önceki hali
      // written: bu geri yüklemenin yazdığı her kaydın damgası; geri alırken "sonradan değişmiş mi" kesin anlaşılır
      writes.forEach(w => { w.q.rv = now; });
      bookWrites.forEach(b => { b.rv = now; });
      cardPrep.writes.forEach(c => { c.rv = now; });
      // başka sekmede yazılan hedef/süre/oturum/Program da hesaba girsin (bellekteki eski kopya onları ezmesin)
      await Daily.flush(); await Daily.reload(); if (window.Planner) await Planner.refresh();
      const dailyPrev = JSON.parse(JSON.stringify(Daily.exportData()));
      // günlük hedef, süre, "konuya dön" ve masa başı oturumları birleştirilir (eski yedeklerde yok); aynı işlemle yazılır
      const dailyPrep = Daily.prepareRestore(data.daily);
      const restorePoint = { t: now, added, prevQ, prevImg, addedImg, addedBooks, prevBooks, prevPrefs, newPrefs: JSON.stringify(newPrefs), addedCards: cardPrep.added, prevCards: cardPrep.prev, dailyPrev, sesTaken: dailyPrep.sesTaken };

      // 2) YAZMA — tek işlem: ya hepsi yazılır ya hiçbiri
      st.textContent = 'Geri yükleniyor…';
      try { await DB.applyRestore({ questions: writes, books: bookWrites, cards: cardPrep.writes, meta: [{ key: 'prefs', value: newPrefs }, { key: 'restorePoint', value: restorePoint }, ...dailyPrep.meta] }); }
      catch (e) { dailyPrep.abort(); throw e; }
      dailyPrep.commit();
      PREFS = newPrefs;
      imgCache.forEach((u) => URL.revokeObjectURL(u)); imgCache.clear();
      await reload(); await loadBooks(); await Cards.reload();
      st.textContent = `Geri yüklendi: ${added.length} yeni soru, ${prevQ.length} soru birleştirildi, ${imgs} resim${bookWrites.length ? `, ${bookWrites.length} kitap dizini` : ''}${cardPrep.writes.length ? `, ${cardPrep.writes.length} kart` : ''}.` + ((data.books || []).length ? ' Kitaplardan yeni bölüm eklemek için kitap PDF\'ini bu cihazda bir kez seçmen gerekebilir.' : '');
      renderBackup();
    } catch (err) { console.error(err); st.textContent = 'Geri yüklenemedi: ' + err.message + ' (Hiçbir şey değiştirilmedi.)'; }
  });
  $('#bk-undo').addEventListener('click', async () => {
    const rp = await DB.getMeta('restorePoint', null); if (!rp || !rp.added) return;
    if (Cards.busy()) return toast('Önce kart oturumunu bitir.');
    if (!confirm(`${new Date(rp.t).toLocaleString('tr-TR')} tarihli geri yükleme geri alınsın mı? Geri yüklemeden sonra üzerinde çalıştığın sorulara dokunulmaz.`)) return;
    // geri yüklemeden SONRA değiştirilen (çözülen, düzenlenen) kayıtlar korunur. Başka sekmede yapılanlar da görülsün diye
    // önce kayıtlı hal okunur; yazma işlemi de aynı damgayı kayıt üzerinde bir kez daha denetler (stamp).
    await reload(); await loadBooks(); await Cards.reload();
    const cur = new Map(Q.map(q => [q.id, q]));
    // geri yüklemenin yazdığı kayıt hâlâ aynıysa (rv damgası duruyor ve sonra kaydedilmemiş) dokunulmamış sayılır
    const untouched = (id) => { const q = cur.get(id); return q && q.rv === rp.t; };
    const delQ = rp.added.filter(untouched);
    const putQ = rp.prevQ.filter(p => untouched(p.id));
    const putImg = rp.prevImg.filter(r => untouched(r.id));
    const delImg = (rp.addedImg || []).filter(untouched);
    const kept = rp.added.length - delQ.length + rp.prevQ.length - putQ.length;
    // kitaplar: sadece geri yüklemenin yazdığı ve sonradan değişmemiş olanlar; kalan sorulardan biri hâlâ kullanıyorsa silinmez
    const bmap = new Map(BOOKS.map(b => [b.id, b])), delSet = new Set(delQ);
    const bookUntouched = (id) => bmap.get(id) && bmap.get(id).rv === rp.t;
    const inUse = (id) => Q.some(q => q.bookId === id && !delSet.has(q.id));
    const delBooks = rp.addedBooks.filter(id => bookUntouched(id) && !inUse(id));
    const putBooks = rp.prevBooks.filter(b => bookUntouched(b.id)).map(b => ({ ...b, hasFile: bmap.get(b.id).hasFile }));
    // ayarlar: geri yüklemeden sonra değiştirilmediyse eski haline döner (değiştiyse sonraki hali korunur)
    const prefsSame = JSON.stringify(PREFS) === rp.newPrefs;
    const undoMeta = prefsSame ? [{ key: 'prefs', value: rp.prevPrefs }] : [];
    // kartlar: aynı kural (geri yüklemeden sonra çalışılan kart korunur)
    const cmap = new Map(Cards.all().map(c => [c.id, c])), cardUntouched = (id) => cmap.get(id) && cmap.get(id).rv === rp.t;
    const delCards = (rp.addedCards || []).filter(cardUntouched), putCards = (rp.prevCards || []).filter(c => cardUntouched(c.id));
    // günlük hedef/süre kayıtları: geri yüklemenin getirdikleri kalkar, bugün ve sonrası korunur (eski geri alma noktalarında yok)
    // hedef, kullanım, oturum ve Program: başka sekmede sonradan yapılanlar silinmesin diye hepsi kayıttan okunur
    if (rp.dailyPrev) { await Daily.flush(); await Daily.reload(); if (window.Planner) await Planner.refresh(); }
    const dailyUndo = rp.dailyPrev ? Daily.prepareUndo(rp.dailyPrev, rp.t, rp.sesTaken) : null;
    try { await DB.applyUndo({ delQ, putQ, putImg, delBooks, putBooks, meta: [...undoMeta, ...(dailyUndo ? dailyUndo.meta : [])], delMeta: ['restorePoint'], delImg, delCards, putCards, stamp: rp.t }); }
    catch (e) { dailyUndo && dailyUndo.abort(); throw e; }
    dailyUndo && dailyUndo.commit();
    if (prefsSame) PREFS = rp.prevPrefs;
    imgCache.forEach((u) => URL.revokeObjectURL(u)); imgCache.clear();
    await reload(); await loadBooks(); await Cards.reload(); renderBackup();
    toast('Geri yükleme geri alındı.' + (kept ? ` Sonradan üzerinde çalıştığın ${kept} soru korundu.` : ''), 5000);
  });
  $('#bk-wipe').addEventListener('click', async () => {
    const t = prompt('Tüm sorular, kartlar, geçmiş ve kitaplar silinecek. Onaylamak için SİL yaz.');
    if (!t || t.trim().toLocaleUpperCase('tr') !== 'SİL') return toast('Silme iptal edildi.');
    await DB.clearAll(); bookPdfCache.clear(); imgCache.forEach(u => URL.revokeObjectURL(u)); imgCache.clear();
    BACKUP = { last: 0, changes: 0 };
    await Daily.wipe(); await Timer.wipe(); await Transfer.wipe();
    await reload(); await loadBooks(); await Cards.reload(); renderBackup(); toast('Tüm veriler silindi.');
  });

  // ---------------------------------------------------------------------
  // dosya seçici etiketi
  // ---------------------------------------------------------------------
  document.addEventListener('change', e => {
    if (!e.target.matches('.file input[type=file]')) return;
    const wrap = e.target.closest('.file'), f = e.target.files[0];
    wrap.querySelector('.fname').textContent = f ? f.name : 'Seçilmedi';
    wrap.classList.toggle('has', !!f);
  });
  function resetFile(sel) { const i = $(sel); i.value = ''; const w = i.closest('.file'); if (w) { w.classList.remove('has'); w.querySelector('.fname').textContent = 'Seçilmedi'; } }

  // ---------------------------------------------------------------------
  // başlat
  // ---------------------------------------------------------------------
  // Güncelleme: yeni sürüm arka planda eksiksiz indirilince bir bildirim çıkar. Kullanıcı dokunursa hemen,
  // dokunmazsa uygulama bir sonraki açılışta yeni sürümle başlar. Çalışma ortasında kendiliğinden yenilenmez.
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    let applying = false; // sayfa SADECE bilerek uygulanan güncellemede yenilenir (ilk kurulumda değil)
    // meşgul: çalışma oturumu, içe aktarma incelemesi, açık pencere ya da süren tarama/kitap okuma/kaydetme (düğmesi kilitli)
    // yazılıp kaydedilmemiş metin (ör. yeni bilgi kartının ön/arka yüzü): yenileme bunu silerdi
    // (gizli alanlar sayılmaz: biten oturumun not kutusunda kaydedilmiş metin kalabiliyor)
    const draft = () => { try { return [...document.querySelectorAll('textarea')].some(t => t.value.trim() && !t.closest('.hidden')); } catch (e) { return false; } };
    const busy = () => draft() || S.phase !== 'idle' || (window.Cards && Cards.busy()) || !!IM || PH.busy || !!PH.work || !$('#modal').classList.contains('hidden') || !$('#viewer').classList.contains('hidden') ||
      $('#im-run').disabled || $('#ba-run').disabled || $('#im-save').disabled && !$('#im-review').classList.contains('hidden');
    let autoApplyUntil = 0; // uygulamaya dönüşte başlayan kontrol kısa süre içinde yeni sürüm bulursa, boştaysa hemen uygula
    const apply = (w) => { if (!w || applying) return; applying = true; w.postMessage('skipWaiting'); };
    const offer = (w) => {
      if (!w || !navigator.serviceWorker.controller) return; // ilk kurulumda bildirim gerekmez
      $('#update-banner').classList.remove('hidden');
      $('#update-go').onclick = () => {
        if (PH.work && !confirm('Fotoğrafla eklediğin soru henüz kaydedilmedi. Güncellersen kaybolacak. Yine de güncellensin mi?')) return;
        if (draft() && !confirm('Yazıp kaydetmediğin bir metin var (ör. yeni kart). Güncellersen silinecek. Yine de güncellensin mi?')) return;
        $('#update-go').disabled = true; apply(w);
      };
    };
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (applying) location.reload(); });
    navigator.serviceWorker.register('sw.js').then(reg => {
      if (reg.waiting) offer(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w && w.addEventListener('statechange', () => {
          if (w.state !== 'installed') return;
          if (Date.now() < autoApplyUntil && !document.hidden && !busy() && navigator.serviceWorker.controller) apply(w);
          else offer(w);
        });
      });
      // iPad'de uygulamaya geri dönmek "yeniden açılış" sayılmaz: dönüşte yeni sürüm var mı bak;
      // yarım iş yoksa (oturum, tarama, açık pencere) hazır güncellemeyi kendiliğinden uygula
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) return;
        if (reg.waiting && !busy()) apply(reg.waiting);
        else { autoApplyUntil = Date.now() + 2 * 60 * 1000; reg.update().catch(() => {}); }
      });
      setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
    }).catch(() => {});
  }
  (async () => {
    try {
      const p = await DB.getMeta('prefs', null);
      if (p) PREFS = { fav: { ...PREFS.fav, ...p.fav }, recent: { ...PREFS.recent, ...p.recent }, custom: { ders: p.custom?.ders || [], konu: p.custom?.konu || {}, kaynak: p.custom?.kaynak || {} } };
      BACKUP = await DB.getMeta('backup', BACKUP);
      const pl = await DB.getMeta('photoLast', null); if (pl && typeof pl === 'object') PH.last = pl;
      const bt = await DB.getMeta('bankToken', ''); if (typeof bt === 'string') BANK.token = bt;
      Q = await DB.all(); await purgeTrash();
      // mod: kayıtlı değilse, veri olan cihaz (lise kullanıcısı) sessizce YKS'de kalır; boş cihazda sorulur
      const savedMode = await DB.getMeta('mode', null);
      if (savedMode) applyMode(savedMode);
      else if (Q.length || (await DB.books.all()).length) { await DB.setMeta('mode', 'yks'); applyMode('yks'); }
      else await chooseMode();
      if (MODE === 'sinif2') { PH.ch = 3; setTimeout(() => syncPacks(), 3000); }
      // gizli süre sayacı: hangi ekranda geçtiği (soru oturumu / kart oturumu / diğer)
      await Daily.init({ getMeta: DB.getMeta, setMeta: DB.setMeta, updateMeta: DB.updateMeta,
        category: () => (!$('#study-run').classList.contains('hidden') && $('#view-study').classList.contains('active') ? 'q' : Cards.running() && $('#view-cards').classList.contains('active') ? 'c' : 'o') });
      await reload(); await loadBooks();
      await Cards.init({ esc, toast, openModal, closeModal, dayStart, dayKey, markChanged, fmtDays, onChange: updateHome, show, leechWarn, onGraded: () => afterGraded().catch(e => console.error(e)) });
      // masa başı sayaç ve cihazlar arası QR aktarımı
      const tctx = { getMeta: DB.getMeta, setMeta: DB.setMeta, updateMeta: DB.updateMeta, toast, openModal, closeModal, setPicker, pickerValue, markChanged, show, renderStats,
        openExamForm: () => openExamForm(Daily.exams().slice(-1)[0]?.tur || 'TYT'), onChange: () => { refreshFilters(); updateHome(); },
        onImported: () => { Timer.render(); refreshFilters(); updateHome(); if ($('#view-stats').classList.contains('active')) renderStats(); } };
      await Transfer.init(tctx); await Timer.init(tctx);
      // Program (günlük görevler): tekrar akışı, konu soruları ve sayaçla bağlantı
      await Planner.init({ getMeta: DB.getMeta, setMeta: DB.setMeta, updateMeta: DB.updateMeta, esc, toast, openModal, closeModal, show, startSession, planStart,
        mode: () => MODE, onChange: () => markChanged(1).catch(() => {}),
        tekrarInfo: () => { const g = Daily.today(); const m = dayCounts(), d = todayCounts(m); return g ? { q: Math.max(0, g.q - d.q), c: Math.max(0, g.c - d.c) } : { q: 0, c: 0 }; },
        tekrarDue: () => { const a = planAvail(dayCounts()); return a.qDue + a.cDue > 0; },
        // her seferinde güncel hedefe göre: hedef sonradan artırılırsa kart yeniden açılır ("met" yalnız kutlamanın gösterildiğini tutar)
        tekrarMet: () => { const g = Daily.today(); if (!g) return false; const d = todayCounts(dayCounts()); return d.q >= g.q && d.c >= g.c; },
        konuQuestions: (ders, konu) => live().filter(q => q.ders === ders && q.konu === konu).sort((a, b) => (a.due ?? 0) - (b.due ?? 0)).map(q => q.id) });
      READY = true;
      // sayaç çalışıyorsa ya da bilgisayardaki kısayoldan (#sayac) açıldıysa doğrudan Sayaç ekranı
      show(MODE !== 'sinif2' && (Timer.running() || location.hash === '#sayac') ? 'timer' : 'study');
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    } catch (e) {
      console.error(e);
      document.querySelector('main').insertAdjacentHTML('afterbegin', `<div class="warnbox">Veriler açılamadı: ${esc(e.message)}. Sayfayı yenile; sorun sürerse yedekten geri yükleyebilirsin.</div>`);
    }
  })();
  window.__app = { reload, loadBooks, get Q() { return Q; }, get BOOKS() { return BOOKS; }, nextState, mergeQ, exportBackup, buildBackup, setPicker, openCropper };
})();
