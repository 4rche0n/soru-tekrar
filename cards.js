/* Bilgi kartları: ön yüz / arka yüz, FSRS-6 ile aralıklı tekrar, hazır desteler.
   Kayıt: { id, deck, key, dv (deste sürümü), ord, ders, konu, front, back, note, ref,
            f: FSRS durumu (null = hiç çalışılmadı), history: [{t, g, ms}], lapses, edited, created, updated, deleted }
   Sorulardan ayrı depoda (DB.cards) durur; yedek/geri yükleme app.js'teki tek işleme dahildir. */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const MIN = 60000, DAY = 86400000;
  const LEECH = 6; // bu kadar kez unutulan kart "zor kart" sayılır: yeniden yazmak gerekir
  const DECKS = [
    { id: 'tyt-bio', file: 'decks/tyt-biyoloji.json', title: 'TYT Biyoloji', desc: '9. sınıf: Yaşam Bilimi Biyoloji, Hücre, Sınıflandırma ve Biyoçeşitlilik' },
    // exact: yazılan cevap harfi harfine karşılaştırılır (yazım destesinde "haketmek" ≠ "hak etmek")
    { id: 'tyt-yazim', file: 'decks/tyt-turkce-yazim.json', title: 'TYT Türkçe: Yazım ve Noktalama', desc: 'Birleşik kelimeler, büyük harf, ekler, virgül, noktalı virgül ve diğer işaretler (ÖSYM 2021-2026 ağırlığıyla)', exact: true }
  ];
  const isExact = (c) => DECKS.some(d => d.id === c.deck && d.exact);
  // doğru/yanlış yargı kartı: ön yüz "Doğru mu?" ile, arka yüz **Doğru.** / **Yanlış.** (ya da Evet/Hayır) ile başlar.
  // Böyle kartlar ✓ / ✗ düğmesiyle cevaplanır. Cevap çıkarılamazsa null (normal kart).
  function tfOf(c) {
    if (!/^Doğru mu\?/.test(c.front)) return null;
    const m = /^\*\*(Doğru|Evet|Yanlış|Hayır)(?=[.,!\s(*])/.exec(c.back);
    return m ? (m[1] === 'Doğru' || m[1] === 'Evet') : null;
  }
  // birebir karşılaştırma için: kesme işaretinin türü ve fazla boşluk önemsiz, harfler ve büyük-küçük harf önemli
  const exactNorm = (s) => ' ' + String(s).replace(/[’‘`´]/g, "'").replace(/\s+/g, ' ').trim() + ' ';
  const GRADES = [
    { g: 1, cls: 'again', label: 'Bilemedim' }, { g: 2, cls: 'hard', label: 'Zor hatırladım' },
    { g: 3, cls: 'good', label: 'Bildim' }, { g: 4, cls: 'easy', label: 'Çok kolay' }];

  let X = null;            // app.js'ten gelen yardımcılar
  let C = [];              // tüm kartlar (silinenler dahil)
  let P = { newPerDay: 20, retention: 0.9, typed: true };
  let F = null;            // FSRS zamanlayıcısı
  const live = () => C.filter(c => !c.deleted);
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const str = (v, d = '') => (typeof v === 'string' ? v : v == null ? d : String(v));
  const trSort = (a, b) => String(a).localeCompare(String(b), 'tr');
  const lower = (s) => String(s || '').toLocaleLowerCase('tr');
  const uniq = (a) => [...new Set(a.filter(Boolean))];

  function normalize(c) {
    c.ders = str(c.ders, 'Diğer'); c.konu = str(c.konu, 'Diğer');
    c.front = str(c.front); c.back = str(c.back); c.note = str(c.note); c.ref = str(c.ref); c.img = str(c.img); c.hl = num(c.hl, 0);
    c.history = Array.isArray(c.history) ? c.history.filter(h => h && isFinite(h.t) && [1, 2, 3, 4].includes(h.g)) : [];
    c.lapses = num(c.lapses, 0); c.ord = num(c.ord, 0);
    const f = c.f;
    if (!f || typeof f !== 'object' || ![1, 2, 3].includes(f.st) || !isFinite(f.due)) c.f = null;
    else if (f.st === 2 && !(f.s > 0 && f.d >= 1)) c.f = null; // bozuk durum: kart yeni sayılır, geçmiş korunur
    return c;
  }
  // kart metni: **kalın** ve satır sonu desteklenir; geri kalan her şey düz metin
  const fmt = (s) => X.esc(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/_{3,}/g, '<span class="blank">?</span>').replace(/\n/g, '<br>');
  // şemalı kartlar: SVG metni bir kez indirilir, sayfaya gömülür; sorulan numara (hl) vurgulanır
  const svgCache = new Map();
  function svgHTML(src) {
    if (!/^decks\/img\/[a-z0-9-]+\.svg$/.test(src)) return Promise.resolve('');
    if (!svgCache.has(src)) svgCache.set(src, fetch(src).then(r => (r.ok ? r.text() : '')).catch(() => ''));
    return svgCache.get(src);
  }
  async function showImg(box, c) {
    box.innerHTML = ''; box.classList.toggle('hidden', !c.img);
    if (!c.img) return;
    const html = await svgHTML(c.img);
    if (R.cur !== c) return; // bu arada başka karta geçildiyse eski şemayı koyma
    box.innerHTML = html;
    if (c.hl) { const g = box.querySelector(`[data-n="${c.hl}"]`); if (g) g.classList.add('hl'); }
  }

  const isNew = (c) => !c.f;
  const isDue = (c, now = Date.now()) => !!c.f && c.f.due <= now;
  const today = () => X.dayKey(Date.now());
  // yeni kart kotası: bugün ilk kez (ya da sıfırlandıktan sonra ilk kez) çalışılanlar; sonradan silinenler de sayılır
  const firstDay = (c) => { const h = c.history.find(x => x.t > (c.resetAt || 0)); return h ? X.dayKey(h.t) : null; };
  const newToday = () => C.filter(c => firstDay(c) === today()).length;
  const newLeft = () => Math.max(0, P.newPerDay - newToday());
  const byFilter = () => { const d = $('#cd-ders').value, k = $('#cd-konu').value; return live().filter(c => (!d || c.ders === d) && (!k || c.konu === k)); };
  const deckOrder = (a, b) => (a.deck || '').localeCompare(b.deck || '') || a.ord - b.ord || a.created - b.created;
  // yeni kartlar desteler arasında sırayla (biri, öbürü…) seçilir; yoksa hep alfabetik ilk desteden gelirdi
  function pickFresh(list, n) {
    const by = new Map();
    for (const c of list.filter(isNew).sort(deckOrder)) { const k = c.deck || ''; if (!by.has(k)) by.set(k, []); by.get(k).push(c); }
    const lanes = [...by.values()], out = [];
    for (let i = 0; out.length < n && lanes.some(l => i < l.length); i++) for (const l of lanes) if (i < l.length && out.length < n) out.push(l[i]);
    return out;
  }

  async function reload() { C = (await DB.cards.all()).map(normalize); refreshFilters(); renderHome(); X.onChange && X.onChange(); }
  async function save(c) {
    c.updated = Date.now(); delete c.rv;
    await DB.cards.put(c); await X.markChanged(1);
  }

  // ---------------------------------------------------------------------
  // ana ekran
  // ---------------------------------------------------------------------
  function fill(sel, values) {
    const cur = sel.value;
    sel.innerHTML = '<option value="">Hepsi</option>' + values.map(v => `<option>${X.esc(v)}</option>`).join('');
    if (values.includes(cur)) sel.value = cur;
  }
  function refreshFilters() {
    fill($('#cd-ders'), uniq(live().map(c => c.ders)).sort(trSort));
    const d = $('#cd-ders').value;
    fill($('#cd-konu'), uniq(live().filter(c => !d || c.ders === d).map(c => c.konu)).sort(trSort));
  }
  function queue() {
    const now = Date.now(), pool = byFilter();
    // vadesi gelen tekrarlar karışık sırada: konular birbirine karışır (karışık tekrar, benzer kavramları ayırt etmeyi çalıştırır)
    const due = pool.filter(c => isDue(c, now));
    for (let i = due.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [due[i], due[j]] = [due[j], due[i]]; }
    const fresh = pickFresh(pool, newLeft());
    // yeni kartlar tekrarların arasına serpiştirilir (karışık çalışma)
    const out = [], step = fresh.length ? Math.max(1, Math.floor(due.length / fresh.length)) : 0;
    let j = 0;
    due.forEach((c, i) => { out.push(c.id); if (step && (i + 1) % step === 0 && j < fresh.length) out.push(fresh[j++].id); });
    while (j < fresh.length) out.push(fresh[j++].id);
    return out;
  }
  // son 30 günde, vadesi gelmiş (tekrar durumundaki) kartlarda doğru hatırlama oranı
  function retention() {
    const from = Date.now() - 30 * DAY;
    const h = live().flatMap(c => c.history.filter(x => x.rev && x.t > from));
    return h.length >= 20 ? Math.round(h.filter(x => x.g > 1).length / h.length * 100) + '%' : '–';
  }
  function renderTop() {
    if (!X) return;
    const L = live(), q = queue(), now = Date.now();
    const dueN = byFilter().filter(c => isDue(c, now)).length, newN = Math.min(newLeft(), byFilter().filter(isNew).length);
    $('#cd-count').textContent = L.length ? (q.length ? `Bugün ${dueN} tekrar + ${newN} yeni kart` : 'Bugünlük kart bitti. Yarın görüşürüz.') : 'Henüz kart yok. Aşağıdan hazır bir deste ekle ya da kendi kartını yaz.';
    $('#cd-start').disabled = !q.length;
    const doneToday = L.filter(c => c.history.some(h => X.dayKey(h.t) === today())).length;
    const tile = (v, k) => `<div class="tile"><div class="v">${v}</div><div class="k">${k}</div></div>`;
    $('#cd-today').innerHTML = L.length ? tile(L.filter(c => isDue(c, now)).length, 'Bekleyen tekrar') + tile(doneToday, 'Bugün çalışılan kart') +
      tile(L.filter(c => !isNew(c)).length + ' / ' + L.length, 'Başlanan kart') + tile(retention(), 'Hatırlama (son 30 gün)') : '';
    $('#cd-newlim').value = String(P.newPerDay);
    $('#cd-typed').checked = P.typed;
  }
  function renderHome() { if (!X) return; renderTop(); renderDecks(); renderList(true); }
  // ekran açık beklerken vadesi gelen kartlar ve 04:00 gün dönümü için sayaçları tazele
  const tick = () => { if (X && R.phase === 'idle' && document.visibilityState === 'visible' && $('#view-cards').classList.contains('active')) renderTop(); };
  document.addEventListener('visibilitychange', tick); setInterval(tick, 60000);
  $('#cd-ders').addEventListener('change', () => { refreshFilters(); renderHome(); });
  $('#cd-konu').addEventListener('change', renderHome);
  $('#cd-newlim').addEventListener('change', async () => { P.newPerDay = +$('#cd-newlim').value; await DB.setMeta('cardPrefs', P); renderHome(); });
  $('#cd-typed').addEventListener('change', async () => { P.typed = $('#cd-typed').checked; await DB.setMeta('cardPrefs', P); });

  // ---------------------------------------------------------------------
  // yazarak cevaplama: yalnızca kısa cevaplı kartlarda. Arka yüzde **kalın** yazılan anahtar terimler,
  // yazılan cevapta aranır (Türkçe ekler, ı/i ve tek harflik yazım hatası tolere edilir).
  // Anlamı denetleyemez ("düşükten yükseğe" ile "yüksekten düşüğe" aynı kelimeler); son puanı kullanıcı verir.
  // ---------------------------------------------------------------------
  // ünsüz yumuşaması da katlanır (asit/asidi, renk/rengi)
  const FOLD = { 'ç': 'c', 'ğ': 'k', 'ı': 'i', 'ö': 'o', 'ş': 's', 'ü': 'u', 'â': 'a', 'î': 'i', 'û': 'u', 'd': 't', 'b': 'p', 'g': 'k' };
  const STOP = new Set(['ve', 'ile', 'veya', 'ya', 'da', 'de', 'bir', 'or', 'vb', 'gibi', 'olarak']);
  const words = (s) => String(s).toLocaleLowerCase('tr').replace(/[çğıöşüâîûdbg]/g, ch => FOLD[ch])
    .replace(/[₀-₉]/g, ch => String(ch.charCodeAt(0) - 0x2080)).split(/[^a-z0-9]+/).filter(w => w && !STOP.has(w));
  function keyTerms(c) {
    if (c.back.includes('\n')) return null; // çok satırlı karşılaştırma kartları: yazmak çok uzun sürer
    if (/^Doğru mu\?/.test(c.front)) return null; // doğru/yanlış yargı kartı: içinden karar vermek yeter
    if (c.back.replace(/\(.*?\)/g, '').replace(/\*\*/g, '').trim().length > 60) return null; // açıklamalı uzun cevap: kalınlar vurgu, cevabın kendisi değil
    const terms = [...c.back.matchAll(/\*\*(.+?)\*\*/g)]
      .flatMap(m => m[1].replace(/\(.*?\)/g, '').split(/,| ve | ile | veya /))
      .map(s => ({ label: s.replace(/[.:;]+\s*$/, '').trim(), w: words(s) })).filter(t => t.w.length);
    return terms.length && terms.length <= 5 && terms.every(t => t.w.length <= 4) ? terms : null;
  }
  const near = (a, b) => { // en fazla bir harf farkı
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, d = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++d > 1) return false;
      if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
    }
    return d + (a.length - i) + (b.length - j) <= 1;
  };
  // kök: Türkçe ekler için kelimenin sonu esnek; kısa kelimede yalnız son harf (artar ≠ artmaz)
  const stem = (w) => w.length <= 3 ? w : w.length <= 5 ? w.slice(0, -1) : w.slice(0, Math.max(4, w.length - 4));
  const hasWord = (typed, w) => {
    const p = stem(w);
    return typed.some(t => t.startsWith(p) || (p.length >= 5 && near(t.slice(0, p.length), p)) || (w.length >= 5 && near(t.slice(0, w.length), w)));
  };
  // doğru cevap metnini kelime kelime işaretler: yazılmış (yeşil) / atlanmış (gri). Kısa ve bağlaç kelimeler işaretlenmez.
  // **kalın**, satır sonu ve ___ biçimi fmt() ile aynı kalır.
  function markBack(back, typedWords) {
    let bold = false, hit = 0, total = 0, out = '';
    const seen = new Map();
    for (const m of String(back).matchAll(/\*\*|\n|_{3,}|[\p{L}\p{N}]+|[^\p{L}\p{N}*\n_]+|[*_]/gu)) {
      const t = m[0];
      if (t === '**') { out += bold ? '</b>' : '<b>'; bold = !bold; continue; }
      if (t === '\n') { out += '<br>'; continue; }
      if (/^_{3,}$/.test(t)) { out += '<span class="blank">?</span>'; continue; }
      const w = /^[\p{L}\p{N}]+$/u.test(t) ? words(t) : [];
      if (w.length !== 1 || w[0].length < 4) { out += X.esc(t); continue; }
      const k = w[0];
      // kök eşleşmesi ya da bütün kelimede tek harf hatası (kök üzerinde harf hatası "karşılar"ı "kansızlık" sanar)
      if (!seen.has(k)) { seen.set(k, typedWords.some(t => t.startsWith(stem(k)) || (k.length >= 6 && near(t.slice(0, k.length), k)))); total++; if (seen.get(k)) hit++; }
      out += `<span class="${seen.get(k) ? 'w-hit' : 'w-miss'}">${X.esc(t)}</span>`;
    }
    if (bold) out += '</b>';
    return { html: out, hit, total };
  }
  function checkTyped(raw, terms, exact) {
    if (exact) { // kelime sınırında birebir geçmeli: "haketmek" içinde "hak etmek" yok, "sabretmeyi" "sabretmek" değil
      const t = exactNorm(raw).replace(/[.,;:!?"()]/g, ' ').replace(/ +/g, ' ');
      // küçük harfle başlayan cevabın ilk harfini büyük yazmak hata sayılmaz (cümle başı alışkanlığı); tersi sayılır (Türk ≠ türk)
      const cap = (s) => s.charAt(0).toLocaleUpperCase('tr') + s.slice(1);
      const ok = terms.map(x => t.includes(exactNorm(x.label)) || t.includes(exactNorm(cap(x.label))));
      return { ok, all: ok.every(Boolean) };
    }
    const t = words(raw), ok = terms.map(x => x.w.every(w => hasWord(t, w)));
    return { ok, all: ok.every(Boolean) };
  }

  // ---------------------------------------------------------------------
  // hazır desteler
  // ---------------------------------------------------------------------
  const deckCache = new Map();
  async function loadDeck(d) {
    if (deckCache.has(d.id)) return deckCache.get(d.id);
    const r = await fetch(d.file); if (!r.ok) throw new Error('Deste dosyası açılamadı');
    const j = await r.json();
    if (j.id !== d.id || !Array.isArray(j.cards)) throw new Error('Deste dosyası bozuk');
    deckCache.set(d.id, j); return j;
  }
  // destedeki değişiklikler: yeni kartlar, metni düzeltilen kartlar (kullanıcının elle düzenlediklerine dokunulmaz), kaldırılanlar
  function deckDiff(j) {
    const mine = new Map(C.filter(c => c.deck === j.id).map(c => [c.key, c]));
    const add = [], upd = [], del = [];
    j.cards.forEach((k, i) => {
      const c = mine.get(k.k);
      if (!c) add.push([k, i]);
      else if (!c.edited && (c.dv || 0) < j.ver && (c.front !== k.front || c.back !== k.back || c.konu !== k.konu || c.note !== (k.note || '') || c.ref !== (k.ref || '') || (c.img || '') !== (k.img || '') || (c.hl || 0) !== (k.hl || 0) || c.ord !== i || c.deleted)) upd.push([k, i, c]);
    });
    const keys = new Set(j.cards.map(k => k.k));
    mine.forEach(c => { if (!keys.has(c.key) && !c.deleted && !c.edited) del.push(c); });
    return { add, upd, del, installed: mine.size > 0 };
  }
  async function renderDecks() {
    const box = $('#cd-decks'); if (!box) return;
    const rows = [];
    for (const d of DECKS) {
      let j = null, diff = null, err = '';
      try { j = await loadDeck(d); diff = deckDiff(j); } catch (e) { err = e.message; }
      const n = j ? j.cards.length : 0, mine = C.filter(c => c.deck === d.id && !c.deleted).length;
      const changes = diff ? diff.add.length + diff.upd.length + diff.del.length : 0;
      let act = '';
      if (err) act = `<span class="muted small">${X.esc(err)}</span>`;
      else if (!diff.installed) act = `<button class="btn primary" data-deck="${d.id}" data-act="add">Desteyi ekle (${n} kart)</button>`;
      else if (changes) act = `<button class="btn soft" data-deck="${d.id}" data-act="add">Güncelle (${diff.add.length} yeni, ${diff.upd.length} düzeltme${diff.del.length ? ', ' + diff.del.length + ' kaldırılan' : ''})</button>`;
      else act = '<span class="chip learned">Ekli ve güncel</span>';
      rows.push(`<div class="deckrow"><div><b>${X.esc(d.title)}</b><div class="muted small">${X.esc(d.desc)}${j ? ' · ' + n + ' kart' + (mine ? ' · sende ' + mine : '') : ''}</div>${j && j.source ? `<div class="muted small">Kaynak: ${X.esc(j.source)}</div>` : ''}</div>${act}</div>`);
    }
    box.innerHTML = rows.join('');
  }
  $('#cd-decks').addEventListener('click', async e => {
    const b = e.target.closest('[data-act=add]'); if (!b) return;
    b.disabled = true;
    try {
      const d = DECKS.find(x => x.id === b.dataset.deck), j = await loadDeck(d), { add, upd, del } = deckDiff(j), now = Date.now();
      const writes = [];
      for (const [k, i] of add) writes.push(normalize({ id: `${j.id}:${k.k}`, deck: j.id, key: k.k, dv: j.ver, ord: i, ders: j.ders, konu: k.konu, front: k.front, back: k.back, note: k.note || '', ref: k.ref || '', img: k.img || '', hl: k.hl || 0, f: null, history: [], lapses: 0, created: now + i, updated: now, deleted: null }));
      // düzeltmeler: metin güncellenir, ilerleme (f, geçmiş) korunur
      for (const [k, i, c] of upd) writes.push({ ...c, dv: j.ver, ord: i, konu: k.konu, front: k.front, back: k.back, note: k.note || '', ref: k.ref || '', img: k.img || '', hl: k.hl || 0, deleted: null, updated: now });
      for (const c of del) writes.push({ ...c, deleted: now, updated: now });
      await DB.cards.putMany(writes); await X.markChanged(writes.length);
      await reload();
      X.toast(`${add.length} kart eklendi${upd.length ? ', ' + upd.length + ' kart düzeltildi' : ''}${del.length ? ', ' + del.length + ' kart kaldırıldı' : ''}.`);
    } catch (err) { console.error(err); X.toast('Deste eklenemedi: ' + err.message, 5000); b.disabled = false; }
  });

  // ---------------------------------------------------------------------
  // kart ekleme / düzenleme / liste
  // ---------------------------------------------------------------------
  $('#cd-add').addEventListener('click', async () => {
    const ders = $('#cd-new-ders').dataset.value, konu = $('#cd-new-konu').dataset.value;
    const front = $('#cd-new-front').value.trim(), back = $('#cd-new-back').value.trim();
    if (!ders || !konu) return X.toast('Ders ve konu seç.');
    if (!front || !back) return X.toast('Ön ve arka yüzü yaz.');
    const now = Date.now();
    const c = normalize({ id: 'k' + now.toString(36) + Math.random().toString(36).slice(2, 7), deck: null, ders, konu, front, back, f: null, history: [], lapses: 0, created: now, updated: now, deleted: null });
    try { await save(c); } catch (e) { return X.toast('Kaydedilemedi: ' + e.message, 5000); }
    $('#cd-new-front').value = ''; $('#cd-new-back').value = ''; $('#cd-new-front').focus();
    await reload(); X.toast('Kart eklendi. Ders ve konu seçili kaldı, sıradakini yazabilirsin.');
  });

  let listN = 30;
  function renderList(reset) {
    if (reset) listN = 30;
    const q = lower($('#cd-q').value.trim());
    const all = byFilter().filter(c => !q || lower(c.front + ' ' + c.back).includes(q)).sort(deckOrder);
    const when = (c) => isNew(c) ? 'yeni' : isDue(c) ? 'tekrar zamanı geldi' : 'tekrar ' + new Date(c.f.due).toLocaleDateString('tr-TR');
    $('#cd-list').innerHTML = all.length ? all.slice(0, listN).map(c => `<div class="kart-row" data-cid="${X.esc(c.id)}">
      <div class="kf">${fmt(c.front)}</div><div class="kb muted">${fmt(c.back)}</div>
      <div class="muted small">${c.img ? 'şemalı · ' : ''}${X.esc(c.konu)} · ${when(c)}${c.lapses >= LEECH ? ' · <b class="bad-text">zor kart: yeniden yazmayı dene</b>' : ''}${c.edited ? ' · düzenlendi' : ''}</div></div>`).join('') : '<p class="muted">Kart yok.</p>';
    $('#cd-more').classList.toggle('hidden', all.length <= listN);
  }
  $('#cd-q').addEventListener('input', () => renderList(true));
  $('#cd-more').addEventListener('click', () => { listN += 30; renderList(); });
  $('#cd-list').addEventListener('click', e => { const r = e.target.closest('[data-cid]'); if (r) openEdit(C.find(c => c.id === r.dataset.cid)); });

  function openEdit(c) {
    if (!c) return;
    const st = c.f ? `Kalıcılık ${c.f.s.toFixed(1)} gün · zorluk ${c.f.d.toFixed(1)}/10 · ${c.history.length} tekrar · ${c.lapses} kez unutuldu` : 'Henüz çalışılmadı';
    X.openModal(`<div class="pick-sheet"><div class="row between"><h3>Kartı düzenle</h3><button data-close>Kapat</button></div>
      <p class="muted small">${X.esc(c.ders)} · ${X.esc(c.konu)}${c.ref ? ' · ' + X.esc(c.ref) : ''}<br>${st}</p>
      <label class="field">Ön yüz <textarea id="ce-front" rows="3">${X.esc(c.front)}</textarea></label>
      <label class="field">Arka yüz <textarea id="ce-back" rows="4">${X.esc(c.back)}</textarea></label>
      <label class="field">Not (isteğe bağlı, cevaptan sonra görünür) <textarea id="ce-note" rows="2">${X.esc(c.note)}</textarea></label>
      ${c.deck ? '<p class="muted small">Hazır destedeki bir kartı düzenlersen, deste güncellemeleri bu karta artık dokunmaz.</p>' : ''}
      <div class="actions"><button class="btn primary" id="ce-save">Kaydet</button><button class="btn soft" id="ce-reset">İlerlemeyi sıfırla</button><button class="btn danger" id="ce-del">Sil</button></div></div>`, 'narrow');
    $('#ce-save').onclick = async () => {
      const front = $('#ce-front').value.trim(), back = $('#ce-back').value.trim(), note = $('#ce-note').value.trim();
      if (!front || !back) return X.toast('Ön ve arka yüz boş olamaz.');
      if (front !== c.front || back !== c.back || note !== c.note) { Object.assign(c, { front, back, note }); if (c.deck) c.edited = true; await save(c); }
      X.closeModal(); await reload();
    };
    $('#ce-reset').onclick = async () => { if (!confirm('Bu kartın tekrar durumu sıfırlansın mı? Yeni kart gibi baştan başlar.')) return; c.f = null; c.lapses = 0; c.resetAt = Date.now(); await save(c); X.closeModal(); await reload(); };
    $('#ce-del').onclick = async () => { if (!confirm('Bu kart silinsin mi?')) return; c.deleted = Date.now(); if (c.deck) c.edited = true; /* deste güncellemesi geri getirmesin */ await save(c); X.closeModal(); await reload(); X.toast('Kart silindi.'); };
  }

  // ---------------------------------------------------------------------
  // çalışma oturumu
  // ---------------------------------------------------------------------
  const R = { q: [], i: 0, cur: null, phase: 'idle', t0: 0, results: [], again: new Set() };
  const fmtStep = (ms) => ms < 60 * MIN ? Math.max(1, Math.round(ms / MIN)) + ' dk' : Math.round(ms / 3600e3) + ' sa';
  const fmtIvl = (n, now) => n.ivl ? X.fmtDays(n.ivl) : fmtStep(n.due - now);

  function begin(q, pool, plan) {
    R.q = q; R.i = 0; R.results = []; R.again = new Set(); R.plan = plan;
    if (!R.q.length) return false;
    // önceki oturumdan kalan, birkaç dakika içinde vadesi dolacak öğrenme adımları da bu oturuma alınır
    const now = Date.now(), inQ = new Set(R.q);
    // plan oturumunda kart kotası aşılmasın: ek öğrenme adımları yalnız serbest çalışmada eklenir
    if (!plan) pool.filter(c => c.f && c.f.st !== 2 && c.f.due > now && c.f.due - now < 30 * MIN && !inQ.has(c.id)).forEach(c => R.q.push(c.id));
    $('#cd-setup').classList.add('hidden'); $('#cd-done').classList.add('hidden'); $('#cd-run').classList.remove('hidden');
    showCard();
    return true;
  }
  $('#cd-start').addEventListener('click', () => begin(queue(), byFilter(), false));
  // bugünün planı: filtre yok; en gecikmiş ve en çok unutulan tekrarlar önce, kalan yer yeni kartlarla dolar
  function planQueue(n) {
    const now = Date.now(), L = live();
    const overdue = (c) => (now - c.f.due) / (Math.max(1, c.f.s || 1) * DAY);
    // en gecikmişler seçilir, sonra karıştırılır; ilk kart en az unutulanlardan (kolay bir başlangıç)
    const due = L.filter(c => isDue(c, now)).sort((a, b) => overdue(b) - overdue(a) || b.lapses - a.lapses).slice(0, n);
    for (let i = due.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [due[i], due[j]] = [due[j], due[i]]; }
    if (due.length > 1) { const e = due.reduce((m, c, i) => (c.lapses < due[m].lapses ? i : m), 0); [due[0], due[e]] = [due[e], due[0]]; }
    const fresh = pickFresh(L, Math.min(newLeft(), n - due.length));
    const out = [], step = fresh.length ? Math.max(1, Math.floor(due.length / fresh.length)) : 0;
    let j = 0;
    due.forEach((c, i) => { out.push(c.id); if (step && (i + 1) % step === 0 && j < fresh.length) out.push(fresh[j++].id); });
    while (j < fresh.length) out.push(fresh[j++].id);
    return out;
  }
  function startPlan(n) {
    X.show('cards');
    return begin(planQueue(n), live(), true);
  }
  // bugünün hedefi için: şu an çalışılabilecek kart sayısı (vadesi gelen + bugünkü yeni kart hakkı)
  function avail() {
    const L = live(), now = Date.now(), due = L.filter(c => isDue(c, now)).length;
    return { due, avail: due + Math.min(newLeft(), L.filter(isNew).length) };
  }
  // konuya dön sayımı için gerçek tekrarlar (yeni kartın ilk öğrenmesi sayılmaz)
  const studyEntries = (c) => c.history.filter(h => h.rev === 1 && h.t > (c.resetAt || 0)).map(h => ({ t: h.t, fail: h.g === 1 }));
  $('#cd-stop').addEventListener('click', finish);
  $('#cd-show').addEventListener('click', reveal);
  $('#cd-tf').addEventListener('click', e => { const b = e.target.closest('[data-tf]'); if (!b || R.phase !== 'front') return; R.tfPick = b.dataset.tf === '1'; reveal(); });
  $('#cd-grade').addEventListener('click', e => { const b = e.target.closest('[data-g]'); if (b) grade(+b.dataset.g); });
  document.addEventListener('keydown', e => {
    if (!$('#view-cards').classList.contains('active') || $('#cd-run').classList.contains('hidden') || !$('#modal').classList.contains('hidden')) return;
    if (e.target.id === 'cd-type' && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); reveal(); return; }
    if (e.target.matches('input, select, textarea')) return;
    if (R.phase === 'front' && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); reveal(); }
    else if (R.phase === 'back' && ['1', '2', '3', '4'].includes(e.key)) grade(+e.key);
  });

  // sıradaki hazır kart: yeni kart ya da vadesi gelmiş kart. Dakika adımındaki kart vaktinden önce gösterilmez
  // (birkaç saniye sonra tekrar sormak kısa süreli belleği ölçer, kalıcı öğrenmeyi değil).
  let waitT = null;
  function pickNext() {
    const now = Date.now();
    for (let j = R.i; j < R.q.length; j++) {
      const c = C.find(x => x.id === R.q[j] && !x.deleted);
      if (!c) continue;
      if (!c.f || c.f.due <= now + 15000) { if (j !== R.i) { R.q.splice(j, 1); R.q.splice(R.i, 0, c.id); } return c; }
    }
    return null;
  }
  function wait() {
    R.phase = 'wait'; R.cur = null;
    const now = Date.now(), rest = R.q.slice(R.i).map(id => C.find(x => x.id === id && !x.deleted)).filter(Boolean);
    const left = Math.max(0, Math.min(...rest.map(c => c.f.due)) - now);
    $('#cd-meta').textContent = 'Kısa ara'; $('#cd-progress').textContent = `${R.i} / ${R.q.length}`;
    $('#cd-front').innerHTML = `Kalan ${rest.length} kart henüz hazır değil. Hafızan biraz unutsun diye <b>${fmtStep(left)}</b> sonra gelecek.<div class="muted small" style="margin-top:10px">Bekleyebilir ya da “Bitir” diyebilirsin; kartlar bir dahaki açılışta gelir.</div>`;
    $('#cd-img').innerHTML = ''; $('#cd-img').classList.add('hidden');
    $('#cd-back').innerHTML = ''; $('#cd-back').classList.add('hidden'); $('#cd-hint').classList.add('hidden');
    $('#cd-show').classList.add('hidden'); $('#cd-tf').classList.add('hidden'); $('#cd-grade').className = 'grade hidden'; $('#cd-type').classList.add('hidden');
    waitT = setTimeout(showCard, Math.min(left + 500, 30000));
  }
  function showCard() {
    clearTimeout(waitT);
    while (R.i < R.q.length && !C.find(c => c.id === R.q[R.i] && !c.deleted)) R.i++;
    if (R.i >= R.q.length) return finish();
    const c = pickNext();
    if (!c) return wait();
    R.cur = c;
    R.phase = 'front'; R.t0 = Date.now();
    $('#cd-meta').textContent = `${c.ders} · ${c.konu}${isNew(c) ? ' · yeni kart' : ''}`;
    $('#cd-progress').textContent = `${R.i + 1} / ${R.q.length}`;
    $('#cd-bar').style.width = `${Math.round(R.i / R.q.length * 100)}%`;
    R.tf = tfOf(c); R.tfPick = null;
    $('#cd-front').innerHTML = fmt(R.tf === null ? c.front : c.front.replace(/^Doğru mu\?\s*/, ''));
    showImg($('#cd-img'), c);
    $('#cd-back').innerHTML = ''; $('#cd-back').classList.add('hidden');
    R.typing = P.typed && R.tf === null; R.terms = R.typing ? keyTerms(c) : null; R.exact = isExact(c);
    const ta = $('#cd-type'); ta.value = ''; ta.classList.toggle('hidden', !R.typing);
    ta.rows = R.terms ? 2 : 4;
    $('#cd-hint').textContent = R.tf !== null ? 'Kalın yazılan yer doğru mu? Doğruysa ✓, yanlışsa ✗.'
      : R.typing ? (R.exact && R.terms ? 'Cevabı yaz; yazım harfi harfine karşılaştırılır (boşluk ve büyük harf dahil).' : 'Cevabını yaz ya da klavyedeki mikrofonla söyle (boş da bırakabilirsin), sonra çevir.')
      : 'Önce cevabı içinden söyle ya da kâğıda yaz, sonra çevir.';
    if (R.typing && matchMedia('(pointer: fine)').matches) ta.focus({ preventScroll: true }); // dokunmatikte klavye kendiliğinden açılmasın
    $('#cd-hint').classList.remove('hidden');
    $('#cd-show').classList.toggle('hidden', R.tf !== null); $('#cd-tf').classList.toggle('hidden', R.tf === null);
    $('#cd-grade').className = 'grade hidden';
    window.scrollTo({ top: 0 });
  }
  function reveal() {
    if (R.phase !== 'front') return;
    const c = R.cur, now = Date.now();
    R.phase = 'back'; R.ms = now - R.t0;
    let typed = '', suggest = 0;
    const ta = $('#cd-type'), raw = ta.value.trim();
    ta.classList.add('hidden'); ta.blur();
    $('#cd-tf').classList.add('hidden');
    if (R.tf !== null && R.tfPick !== null) {
      const right = R.tfPick === R.tf; suggest = right ? 3 : 1;
      typed = `<div class="typed tf-res ${right ? 'ok' : 'bad'}">${right ? '✓ Doğru bildin.' : `✗ Bilemedin: bu ${R.tf ? 'doğruydu' : 'yanlıştı'}.`}</div>`;
    }
    if (R.terms && raw) {
      const r = checkTyped(raw, R.terms, R.exact); suggest = r.all ? 3 : 1;
      const msg = R.exact ? (r.all ? 'Yazım birebir aynı.' : 'Yazım farklı. Harf harf, boşluk boşluk karşılaştır.')
        : r.all ? 'Anahtar terimler var. Anlam da doğruysa <b>Bildim</b>.' : 'Eksik terim var. Aynı şeyi başka sözcükle yazdıysan kendin karar ver.';
      typed = `<div class="typed"><div class="muted small">Senin cevabın</div><div>${X.esc(raw)}</div>
        <div class="chips">${R.terms.map((x, i) => `<span class="chip ${r.ok[i] ? 'hit' : 'miss'}">${r.ok[i] ? '✓' : '✗'} ${X.esc(x.label)}</span>`).join('')}</div>
        <div class="muted small">${msg}</div></div>`;
    }
    let backHTML = fmt(c.back);
    if (R.typing && !R.terms && raw) {
      // uzun cevap: doğru cevaptaki önemli kelimeler yazdıklarınla karşılaştırılır; puanı kullanıcı verir
      const h = markBack(c.back, words(raw));
      backHTML = h.html;
      typed = `<div class="typed"><div class="muted small">Senin cevabın</div><div>${X.esc(raw)}</div>
        <div class="muted small">Aşağıda <span class="w-hit">yeşil</span> olanları yazmışsın, <span class="w-miss">gri</span> olanları atlamışsın (${h.hit} / ${h.total}). Aynı şeyi başka sözcükle söylemiş olabilirsin; puanı sen ver.</div></div>`;
    }
    $('#cd-back').innerHTML = typed + backHTML + (c.note ? `<div class="knote">${fmt(c.note)}</div>` : '') + (c.ref ? `<div class="muted small kref">${X.esc(c.ref)}</div>` : '');
    $('#cd-back').classList.remove('hidden'); $('#cd-hint').classList.add('hidden'); $('#cd-show').classList.add('hidden');
    $('#cd-grade').innerHTML = `<div class="q">Cevabı çevirmeden hatırlamış mıydın? Hatırlayamadıysan ya da eksik/yanlışsa <b>Bilemedim</b> de; algoritma buna göre zamanlar.</div><div class="grade-btns four">${GRADES.map(x =>
      `<button class="${x.cls}${x.g === suggest ? ' on' : ''}" data-g="${x.g}">${x.label}<small>${fmtIvl(F.preview(c.f, x.g, now), now)}</small></button>`).join('')}</div>`;
    $('#cd-grade').className = 'grade';
  }
  async function grade(g) {
    if (R.phase !== 'back') return;
    R.phase = 'saving';
    const c = R.cur, now = Date.now(), before = { f: c.f, history: c.history.slice(), lapses: c.lapses, updated: c.updated, rv: c.rv };
    const wasReview = !!c.f && c.f.st === 2;
    const entry = { t: now, g, ms: R.ms }; if (wasReview) entry.rev = 1;
    c.f = F.review(c.f, g, now);
    c.history.push(entry);
    if (g === 1 && wasReview) c.lapses++;
    try { await save(c); }
    catch (e) { Object.assign(c, before); if (before.rv === undefined) delete c.rv; R.phase = 'back'; X.toast('Kaydedilemedi (' + (e.message || 'depolama hatası') + '). Tekrar dene.', 6000); return; }
    if (!R.again.has(c.id)) R.results.push({ id: c.id, g });
    X.onGraded && X.onGraded();
    // uyarı açıksa sıradaki kart, uyarı kapanınca gelir (süresi uyarıyı okurken akmasın)
    if (g === 1 && wasReview && X.leechWarn) await X.leechWarn({ id: c.id, ders: c.ders, konu: c.konu, ref: c.ref, entries: studyEntries(c), kind: 'kart' });
    // öğrenme adımındaki kart (dakikalar sonra) aynı oturumda yeniden gelir
    if (c.f.due - now < 30 * MIN) { R.again.add(c.id); R.q.splice(Math.min(R.i + 1 + Math.max(3, Math.round((c.f.due - now) / MIN)), R.q.length), 0, c.id); }
    R.i++; showCard();
  }
  function finish() {
    clearTimeout(waitT); R.phase = 'idle';
    $('#cd-run').classList.add('hidden');
    const r = R.results, know = r.filter(x => x.g > 1).length;
    $('#cd-done').innerHTML = `<h2>Oturum bitti</h2><div class="tiles" style="margin-top:14px">
      <div class="tile"><div class="v">${r.length}</div><div class="k">Kart</div></div>
      <div class="tile"><div class="v">${know}</div><div class="k">Hatırladığın</div></div>
      <div class="tile"><div class="v">${r.length - know}</div><div class="k">Bilemediğin</div></div></div>
      <p class="muted">Bilemediklerin birkaç dakika sonra yeniden gelir; sonraki tekrar zamanını algoritma belirler. Unutmak öğrenmenin parçası.</p>
      <p style="margin-top:18px"><button class="btn primary" id="cd-back-home">${R.plan ? 'Bugünün planına dön' : 'Tamam'}</button></p>`;
    $('#cd-done').classList.remove('hidden');
    const plan = R.plan; R.plan = false;
    $('#cd-back-home').onclick = () => { $('#cd-done').classList.add('hidden'); $('#cd-setup').classList.remove('hidden'); renderHome(); if (plan) X.show('study'); };
    renderHome(); X.onChange && X.onChange();
  }

  // ---------------------------------------------------------------------
  // yedek birleştirme (app.js kullanır)
  // ---------------------------------------------------------------------
  const TEXT_KEYS = ['deck', 'key', 'dv', 'ord', 'ders', 'konu', 'front', 'back', 'note', 'ref', 'img', 'hl', 'edited', 'deleted', 'created', 'updated'];
  const lastT = (c) => Math.max(c.f ? c.f.last || 0 : 0, c.resetAt || 0, ...c.history.map(h => h.t));
  function merge(o, n) {
    if (!o) return n;
    const resetAt = Math.max(o.resetAt || 0, n.resetAt || 0);
    const hs = new Map([...o.history, ...n.history].filter(h => h.t > resetAt).map(h => [h.t + '|' + h.g, h]));
    const out = { ...o, history: [...hs.values()].sort((a, b) => a.t - b.t) };
    if (resetAt) out.resetAt = resetAt;
    const m = (n.updated || 0) > (o.updated || 0) ? n : o, s = lastT(n) > lastT(o) ? n : o;
    TEXT_KEYS.forEach(k => { if (k in m) out[k] = m[k]; });
    out.f = s.f; out.lapses = s.lapses;
    return normalize(out);
  }
  function prepareRestore(incoming) {
    if (incoming == null) return { writes: [], added: [], prev: [] };
    if (!Array.isArray(incoming) || incoming.some(c => !c || typeof c.id !== 'string' || !c.id)) throw new Error('Yedekteki kart kayıtları bozuk');
    const cur = new Map(C.map(c => [c.id, c])), writes = [], added = [], prev = [];
    for (const raw of incoming) {
      const n = normalize(JSON.parse(JSON.stringify(raw))), o = cur.get(n.id);
      if (o) prev.push(o); else added.push(n.id);
      writes.push(merge(o, n));
    }
    return { writes, added, prev };
  }

  async function init(ctx) {
    X = ctx;
    const p = await DB.getMeta('cardPrefs', null);
    if (p && typeof p === 'object') P = { newPerDay: num(p.newPerDay, 20), retention: Math.min(0.97, Math.max(0.7, num(p.retention, 0.9))), typed: p.typed !== false };
    F = FSRS.create({ retention: P.retention, dayAlign: X.dayStart });
    await reload();
  }
  window.Cards = {
    init, reload, renderHome, prepareRestore, merge,
    all: () => C, dueCount: () => live().filter(c => isDue(c)).length, count: () => live().length,
    busy: () => R.phase !== 'idle', running: () => R.phase !== 'idle' && !$('#cd-run').classList.contains('hidden'),
    startPlan, avail, studyEntries, newPerDay: () => P.newPerDay,
    async setNewPerDay(n) { P.newPerDay = n; await DB.setMeta('cardPrefs', P); renderHome(); }
  };
})();
