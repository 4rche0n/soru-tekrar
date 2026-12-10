/* Program (TYT planlayıcı): her gün sırayla video ve test görevleri verir.
   Kaynak içeriği plan/tyt.json: ders → konu sırası (video dakikaları, soru bankası test sayıları; banka[0] ana, banka[1] tekrar için).
   Kullanıcı durumu meta 'plan' kaydında (IndexedDB şeması değişmez):
     kur:   { dk: günlük hedef dakika (120/180/240), rest: dinlenme günü (0 = Pazar … 6, -1 yok), bas: { ders: başlanan konu sırası }, t, u }
     done:  { görevId: { t, d, y, ms } }      yapılan görevler (d/y: doğru/yanlış, ms: süre)
     gun:   { gün: [görevId] }               günün ilk açılışında sabitlenen liste
     ok:    { gün: t }                       o günün listesi tamamlandı (haftalık alışma hesabı buna bakar)
     ert:   { gün: [görevId] }               o gün ertelenenler: aynı gün "Bir görev daha" ile geri gelmez, o gün tamam sayılmaz
     tatil: { gün: t }                       tatil günleri: görev yok, eksik sayılmaz
     rv:    { 'ders|k': { n, due, last, b, u } } öğrenilen konunun sarmal tekrarı (n: aşama, b: ikinci bankadan kullanılan test)
     ramp:  { L, w }                         hafta basamağı (1. hafta seçilen süre ile yarım saat azı dönüşümlü, sonra her hafta +30 dk, en çok 7 saat), son değerlendirilen hafta
     act:   { id, rid }                      sayaçla başlatılan görev ve sayaç kimliği
     part:  { görevId: { t, d, y, ms } }      yarım kalan (ya da yeniden açılan) görevde şimdiye kadar yapılan; görev bitince done'a eklenir.
                                             Aynı görev hem done hem part'ta varsa hangisinin t'si yeniyse o geçerli (yedek birleştirme).
   Her değişiklik kayıtlı hal üzerinde tek işlemde yapılır (DB.updateMeta): açık iki sekme birbirini ezmez.
   Bitmeyen görev silinmez: sıradaki iş olduğu için ertesi gün yine başta gelir. Tatil ve dinlenme günleri boş kalır,
   ertesi güne yığılmaz; program yalnız bir gün kayar. */
(function () {
  'use strict';
  const KEY = 'plan', DAY = 86400000;
  const IV = [3, 7, 21, 60];            // sarmal tekrar aralıkları (gün)
  const ADIM = 30, TAVAN = 420;          // 1. hafta: seçilen süre ve yarım saat azı (gün aşırı); sonra her hafta +30 dk, tavan 7 saat
  const maxL = (dk) => 1 + Math.ceil(Math.max(0, TAVAN - dk) / ADIM);
  // 1. hafta gün aşırı: kurulum gününden sayılır (ayın gününe bakınca 31 → 1 art arda aynı çıkıyordu)
  const alt = (t) => { const t0 = S && S.kur && S.kur.t ? ds(S.kur.t) : 0; return t0 ? Math.round((ds(t) - t0) / DAY) % 2 === 0 : new Date(ds(t) + 12 * 3600e3).getDate() % 2 === 1; };
  const mins = (L, dk, t = Date.now()) => (L === 0 ? (alt(t) ? dk : dk - ADIM) : Math.min(TAVAN, dk + (L - 1) * ADIM));
  const GUNLER = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
  const SAAT = [[180, '3 saat'], [210, '3,5 saat'], [240, '4 saat']];
  const KISA = { 'TYT Türkçe': 'Türkçe', 'TYT Matematik': 'Mat', 'TYT Fizik': 'Fizik', 'TYT Kimya': 'Kimya', 'TYT Biyoloji': 'Biyo' };
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const $ = (s, r = document) => r.querySelector(s);

  let C = null, D = null, S = null, ITEMS = {}, BYID = new Map(), hold = false, shown = '';

  function clean(s) {
    s = obj(s); const k = obj(s.kur), r = obj(s.ramp);
    const kur = s.kur ? {
      dk: SAAT.some(([m]) => m === k.dk) ? k.dk : 240,
      rest: Number.isInteger(k.rest) && k.rest >= -1 && k.rest <= 6 ? k.rest : 0,
      bas: Object.fromEntries(Object.entries(obj(k.bas)).filter(([, v]) => Number.isInteger(v) && v >= 0)), t: num(k.t, 0), u: num(k.u, num(k.t, 0))
    } : null;
    const rec = (o) => { const out = {}; for (const [id, v] of Object.entries(obj(o))) if (v && typeof v === 'object') out[id] = { t: num(v.t, 0), d: num(v.d, 0), y: num(v.y, 0), ms: num(v.ms, 0) }; return out; };
    const done = rec(s.done), part = rec(s.part);
    for (const id of Object.keys(part)) if (done[id]) { if (part[id].t > done[id].t) delete done[id]; else delete part[id]; }
    const ids = (o) => { const out = {}; for (const [k2, v] of Object.entries(obj(o))) if (Array.isArray(v)) out[k2] = v.filter(x => typeof x === 'string'); return out; };
    const gun = ids(s.gun), ert = ids(s.ert);
    const stamp = (o) => { const out = {}; for (const [k2, v] of Object.entries(obj(o))) if (v) out[k2] = num(v, 1); return out; };
    const rv = {}; for (const [k2, v] of Object.entries(obj(s.rv))) if (v && typeof v === 'object') rv[k2] = { n: Math.min(IV.length - 1, Math.max(0, num(v.n, 0))), due: num(v.due, 0), last: typeof v.last === 'string' ? v.last : '', b: num(v.b, 0), u: num(v.u, 0) };
    return { kur, done, part, gun, ert, ok: stamp(s.ok), tatil: stamp(s.tatil), rv, ramp: { L: Math.min(maxL(kur ? kur.dk : 240), Math.max(0, Math.round(num(r.L, 0)))), w: num(r.w, 0) },
      act: s.act && typeof s.act.id === 'string' ? { id: s.act.id, rid: String(s.act.rid || '') } : null };
  }
  // kayıtlı hali okuyup fn ile değiştirir ve aynı işlemde yazar (fn eşzamanlı olmalı; S bu sırada güncel kayda işaret eder)
  async function mutate(fn) {
    if (hold) throw new Error('Geri yükleme sürüyor, birazdan tekrar dene.');
    let out;
    await C.updateMeta(KEY, (v) => { S = clean(v); out = fn(S); return [S, out]; });
    return out;
  }
  async function refresh() { if (!C || hold) return; S = clean(await C.getMeta(KEY, null)); build(); render(); }
  const dk = (t = Date.now()) => Daily.dayKey(t);
  const ds = (t = Date.now()) => Daily.dayStart(t);
  const keyT = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, m - 1, d, 12).getTime() || 0; }; // "2026-12-9" → öğlen
  const dersOf = (id) => D.dersler.find(d => d.id === id);

  // kaynak dosyası bozuksa uygulamanın geri kalanı yine açılır, Program gizlenir
  function validData(x) {
    if (!x || !Array.isArray(x.dersler)) return null;
    const dersler = x.dersler.filter(d => d && typeof d.id === 'string' && Array.isArray(d.konular) && Array.isArray(d.banka)).map(d => ({
      id: d.id, video: String(d.video || ''), banka: d.banka.filter(b => typeof b === 'string'),
      konular: d.konular.filter(k => k && typeof k.ad === 'string').map(k => ({
        ad: k.ad, katalog: typeof k.katalog === 'string' && k.katalog ? k.katalog : k.ad,
        v: (Array.isArray(k.v) ? k.v : []).map(n => Math.round(+n || 0)).filter(n => n > 0),
        t: Object.fromEntries(Object.entries(obj(k.t)).map(([b, n]) => [b, Math.max(0, Math.round(+n || 0))]))
      }))
    })).filter(d => d.konular.length);
    return dersler.length ? { ver: x.ver, dersler } : null;
  }

  // -------------------------------------------------------------------
  // görev listesi: her ders için konu sırasıyla video parçaları (≤ ~50 dk) ve ana bankanın testleri
  // -------------------------------------------------------------------
  function build() {
    ITEMS = {}; BYID = new Map();
    if (!D || !S.kur) return;
    for (const d of D.dersler) {
      const bas = num(S.kur.bas[d.id], 0), list = [];
      d.konular.forEach((k, ki) => {
        if (ki < bas) return;
        const base = { ders: d.id, ki, konu: k.ad, kat: k.katalog };
        for (let i = 0; i < k.v.length;) {
          let j = i, sum = 0;
          do { sum += k.v[j]; j++; } while (j < k.v.length && sum + k.v[j] <= 50);
          list.push({ ...base, id: `${d.id}|${ki}|v${i}`, tip: 'video', kaynak: d.video, a: i + 1, b: j, dk: sum, est: Math.round(sum * 1.3) });
          i = j;
        }
        const bank = d.banka.find(b => (k.t[b] || 0) > 0);
        if (bank) {
          const n = k.t[bank];
          for (let t = 1; t <= n; t++) list.push({ ...base, id: `${d.id}|${ki}|${bank}|${t}`, tip: 'test', kaynak: bank, no: t, n,
            est: n === 1 ? 45 : 25 }); // n = 1: test sayısı bilinmiyor, konunun bütün testleri tek görev
        }
      });
      ITEMS[d.id] = list; list.forEach(it => BYID.set(it.id, it));
    }
  }
  const acc = (r) => (r && r.d + r.y >= 5 ? r.d / (r.d + r.y) : null);
  // bütün testler sırayla çözülür, hiçbiri atlanmaz (kullanıcı, 2026-12-09)
  const open = (it) => !S.done[it.id];
  const queue = (ders) => (ITEMS[ders] || []).filter(open);
  const restMin = (ders) => queue(ders).reduce((t, it) => t + it.est, 0);
  const totalMin = (ders) => (ITEMS[ders] || []).reduce((t, it) => t + it.est, 0);

  // biten konu sarmal tekrara girer
  function sweep() {
    let ch = false;
    for (const d of D.dersler) {
      const by = new Map();
      for (const it of ITEMS[d.id] || []) { const a = by.get(it.ki) || []; a.push(it); by.set(it.ki, a); }
      for (const [ki, arr] of by) {
        const key = `${d.id}|${ki}`;
        if (S.rv[key] || arr.some(open)) continue;
        const last = Math.max(...arr.map(it => num(S.done[it.id]?.t, 0)));
        S.rv[key] = { n: 0, due: ds(last || Date.now()) + IV[0] * DAY, last: '', b: 0, u: Date.now() }; ch = true;
      }
    }
    return ch;
  }

  // -------------------------------------------------------------------
  // gün
  // -------------------------------------------------------------------
  const weekday = (t) => new Date(ds(t) + 12 * 3600e3).getDay();
  const isRest = (t) => !!S.kur && (weekday(t) === S.kur.rest || !!S.tatil[dk(t)]);
  const cap = () => mins(S.ramp.L, S.kur.dk);
  // sarmal tekrarın test bankası (ikinci banka). Konunun ana testleri zaten o bankadan verildiyse (ana bankada testi yok)
  // aynı testler tekrar olarak yeniden gelmesin: boş döner, tekrar "karışık soru" olur
  const rvBank = (d, ki) => { const b2 = d && d.banka[1], k = d && d.konular[ki]; if (!b2 || !k || !((k.t[b2] || 0) > 0)) return ''; return d.banka.find(b => (k.t[b] || 0) > 0) === b2 ? '' : b2; };
  const rvLabel = (key) => { const [ders, ki] = key.split('|'); const d = dersOf(ders); return d && d.konular[+ki] ? { ders, ki: +ki, konu: d.konular[+ki].ad, kat: d.konular[+ki].katalog } : null; };
  function dueReviews() {
    const end = ds() + DAY, k = dk();
    return Object.entries(S.rv).filter(([key, r]) => r.due < end && r.last !== k && rvLabel(key)).sort((a, b) => a[1].due - b[1].due).map(([key]) => 'rv|' + key);
  }
  // liste: tekrar → sarmal tekrar (en fazla 2) → derslerden sıradaki işler (süre dolana kadar)
  // have: bugünün listesinde zaten olanlar (ek görevde: aynı dersten ikinci video verilmesin)
  function pickDay(have = new Set(), budget = cap(), withFixed = true) {
    const ids = [];
    let left = budget;
    if (withFixed) {
      if (C.tekrarDue()) { ids.push('tekrar'); left -= 20; }
      if (dersOf('TYT Türkçe')) { ids.push('par|' + dk()); left -= 30; } // her gün paragraf
      for (const id of dueReviews().slice(0, 2)) { ids.push(id); left -= 20; }
    }
    const vids = {}; for (const id of have) { const it = BYID.get(id); if (it && it.tip === 'video') vids[it.ders] = 1; }
    const qs = D.dersler.map(d => ({ d: d.id, q: queue(d.id).filter(it => !have.has(it.id)), i: 0, vid: vids[d.id] || 0 })).filter(x => x.q.length);
    const rem = (x) => x.q.slice(x.i).reduce((t, it) => t + it.est, 0);
    let added = 0;
    for (let pass = 0; pass < 12 && left >= 10; pass++) {
      qs.sort((a, b) => rem(b) - rem(a)); // kalan işi en çok olan ders önce; her turda her dersten en fazla bir görev
      let any = false;
      for (const x of qs) {
        const it = x.q[x.i]; if (!it) continue;
        if (it.tip === 'video' && x.vid >= 1) continue; // derste günde en fazla bir video parçası
        // bütçeyi aşma; tek istisna: günün hiç ilerleme görevi yoksa uzun tek video yine verilir
        if (it.est > left && !(added === 0 && left >= 20)) continue;
        ids.push(it.id); x.i++; left -= it.est; added++; any = true;
        if (it.tip === 'video') x.vid++;
      }
      if (!any) break;
    }
    return ids;
  }
  function state(id) {
    if (id === 'tekrar') return C.tekrarMet() ? 'done' : 'open';
    if (id.startsWith('par|')) return S.done[id] ? 'done' : 'open';
    if (id.startsWith('rv|')) { const r = S.rv[id.slice(3)]; return !r || r.last === dk() || r.due >= ds() + DAY ? 'done' : 'open'; }
    if (S.done[id]) return 'done';
    const it = BYID.get(id); return !it ? 'done' : 'open';
  }
  // haftalık alışma: geçen hafta en az 4 gün listeyi bitirdiysen yük bir basamak artar; geri düşmek yok
  function weekly() {
    const now = Date.now(), wk = ds(now) - ((weekday(now) + 6) % 7) * DAY;
    if (S.ramp.w >= wk) return false;
    if (S.ramp.w) {
      let ok = 0;
      // gün tamam: o gün tamamlandı diye işaretlenmiş ya da listedeki bütün video/testler o gün bitirilmiş
      const dayOk = (k) => S.ok[k] || ((S.gun[k] || []).length && !(S.ert[k] || []).length && S.gun[k].every(id => (BYID.has(id) || id.startsWith('par|')) && S.done[id] && dk(S.done[id].t) === k));
      for (let i = 1; i <= 7; i++) if (dayOk(dk(wk - i * DAY + 12 * 3600e3))) ok++;
      if (ok >= 4) S.ramp.L = Math.min(maxL(S.kur.dk), S.ramp.L + 1);
    }
    S.ramp.w = wk; return true;
  }
  function prune() {
    const lim = Date.now() - 90 * DAY;
    for (const o of [S.gun, S.ok, S.ert]) for (const k of Object.keys(o)) if (keyT(k) < lim) delete o[k];
  }
  // bugünün listesi (gerekirse kurar). Tatil günü her zaman boş görünür; dinlenme gününde "yine de çalış" listesi gösterilir.
  function todayIds() { const k = dk(); return S.tatil[k] ? [] : S.gun[k]; }
  // gün tamam: listedeki her iş bitti ve o gün hiçbir iş ertelenmedi (erteleyerek küçülen liste haftalık artışı kazandırmaz)
  function dayDone() { const ids = todayIds(); return !!(ids && ids.length && !(S.ert[dk()] || []).length && ids.every(id => state(id) !== 'open')); }
  function needsWrite() {
    const k = dk(), now = Date.now(), wk = ds(now) - ((weekday(now) + 6) % 7) * DAY;
    if (S.ramp.w < wk || !S.gun[k]) return true;
    if (D.dersler.some(d => { const by = new Set(); for (const it of ITEMS[d.id] || []) by.add(it.ki); return [...by].some(ki => !S.rv[`${d.id}|${ki}`] && !(ITEMS[d.id] || []).some(it => it.ki === ki && open(it))); })) return true;
    return !S.ok[k] && dayDone();
  }
  async function ensureToday() {
    if (!needsWrite()) return;
    await mutate(s => {
      const k = dk();
      weekly(); sweep();
      if (!s.gun[k]) { s.gun[k] = isRest(Date.now()) ? [] : pickDay(); prune(); }
      if (dayDone()) s.ok[k] = s.ok[k] || Date.now();
    });
  }

  // -------------------------------------------------------------------
  // görev kartları
  // -------------------------------------------------------------------
  const esc = (s) => C.esc(s);
  const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)} sa${m % 60 ? ` ${m % 60} dk` : ''}` : `${m} dk`);
  function describe(id) {
    if (id === 'tekrar') { const t = C.tekrarInfo(); return { icon: 'i-repeat', title: 'Sırası gelen tekrarlar', sub: `${t.q ? `${t.q} soru` : ''}${t.q && t.c ? ' · ' : ''}${t.c ? `${t.c} kart` : ''}${t.q || t.c ? ' · ' : ''}her gün ilk iş`, est: 20 }; }
    if (id.startsWith('par|')) return { icon: 'i-book', ders: 'TYT Türkçe', title: 'Paragraf', sub: '15–20 soru · süre tut, yanlışları işaretle', est: 30, par: true };
    if (id.startsWith('rv|')) {
      const key = id.slice(3), L = rvLabel(key), r = S.rv[key]; if (!L || !r) return null;
      const qs = C.konuQuestions(L.ders, L.kat), d = dersOf(L.ders), b2 = rvBank(d, L.ki), n2 = (b2 && d.konular[L.ki].t[b2]) || 0;
      const bank = !qs.length && r.b < n2 ? b2 : '';
      const sub = qs.length ? `Bu konudaki ${Math.min(qs.length, 12)} sorunu yeniden çöz` : bank ? `${bank}: ${r.b + 1}. test (${n2} testten)` : '10 soru karışık çöz, takıldığını not al';
      return { icon: 'i-shuffle', ders: L.ders, title: `Tekrar: ${L.konu}`, sub: sub + ' · aralıklı tekrar', est: 20, L, qs, bank };
    }
    const it = BYID.get(id); if (!it) return null;
    if (it.tip === 'video') return { icon: 'i-play', ders: it.ders, title: it.konu, sub: `${it.kaynak} · video ${it.a}${it.b > it.a ? `–${it.b}` : ''} · ${it.dk} dk · çözümden önce durdur, tahminini yaz`, est: it.est, it };
    return { icon: 'i-file', ders: it.ders, title: it.konu, sub: it.n === 1 ? `${it.kaynak} · bu konunun bütün testleri` : `${it.kaynak} · ${it.no}. test (${it.n} testten)`, est: it.est, it };
  }
  function card(id) {
    const x = describe(id); if (!x) return '';
    const st = state(id), done = st !== 'open', p = !done && S.part[id];
    // yanlışlıkla bitmiş sayılan video/test/paragraf yeniden açılabilir (tekrar kartları kendi hesabından gelir)
    const canReopen = done && S.done[id] && (BYID.has(id) || id.startsWith('par|'));
    const sub = x.sub + (p && p.ms >= 60000 ? ` · yarım kaldı, ${Math.round(p.ms / 60000)} dk çalışıldı` : p ? ' · yarım kaldı' : '');
    return `<div class="pg-task${done ? ' done' : ''}" data-id="${esc(id)}">
      <span class="pg-ic"><svg><use href="#${x.icon}"/></svg></span>
      <div class="pg-txt">${x.ders ? `<span class="pg-ders">${esc(KISA[x.ders] || x.ders)}</span>` : ''}<b>${esc(x.title)}</b><small>${esc(sub)}</small></div>
      <div class="pg-act">${done ? `${canReopen ? '<button class="btn ghost sm" data-a="reopen" title="Bitmedi, yeniden aç">Geri al</button>' : ''}<span class="pg-ok">✓</span>` : `${id === 'tekrar' ? '' : '<button class="btn ghost sm" data-a="later" title="Ertesi güne bırak">Ertele</button><button class="btn soft sm" data-a="done">Bitti</button>'}<button class="btn primary sm" data-a="go">${p ? 'Devam et' : 'Başla'}</button>`}</div>
    </div>`;
  }
  // çizimler sıraya girer (aynı anda iki çizim birbirinin listesini ezmesin)
  let rq = Promise.resolve();
  function render() { rq = rq.then(draw, draw).catch(e => console.error(e)); return rq; }
  async function draw() {
    const box = $('#program'); if (!box) return;
    if (!D || !C || !S || C.mode() === 'sinif2') { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    if (!S.kur) {
      shown = dk();
      box.innerHTML = `<div class="pg-head"><div><p class="eyebrow">Program</p><h1>Her gün ne yapacağın hazır olsun</h1></div></div>
        <p class="muted">Matematik, fizik, kimya ve biyoloji için video ve test görevleri. Ertelediğin iş ertesi güne geçer, eski konular aralıklı tekrar gelir. Kurulum 3 soru.</p>
        <div class="plan-actions"><button class="btn primary" data-a="setup">Programı kur</button></div>`;
      return;
    }
    try { await ensureToday(); } catch (e) { console.error(e); }
    const k = dk(), ids = todayIds() || [], left = ids.filter(id => state(id) === 'open');
    const mins = left.reduce((t, id) => t + (describe(id)?.est || 0), 0), restT = isRest(Date.now());
    const allDone = !D.dersler.some(d => queue(d.id).length);
    shown = k;
    const head = !ids.length ? (S.tatil[k] ? 'Tatil' : restT ? 'Dinlenme günü' : allDone ? 'Bütün görevler bitti' : 'Bugün görev yok') : left.length ? `${left.length} görev` : (S.ert[k] || []).length ? 'Kalanlar ertelendi' : 'Bugün tamam';
    box.innerHTML = `<div class="pg-head"><div><p class="eyebrow">Program · bugün</p><h1>${head}</h1></div>
        <button class="btn ghost sm" data-a="cal">Takvim</button></div>
      ${!ids.length ? (S.tatil[k] || restT
          ? `<p class="muted">Bugün görev yok, eksik sayılmaz. Program ertesi günden devam eder.</p><div class="plan-actions"><button class="btn soft sm" data-a="anyway">Yine de çalışmak istiyorum</button></div>`
          : `<p class="muted">${allDone ? 'Kaynaklardaki bütün video ve testleri bitirdin. Aralıklı tekrarlar gelmeye devam eder.' : 'Yarın yeni görevler gelecek.'}</p>`)
        : `<p class="muted pg-sum">${left.length ? `Kalan yaklaşık ${fmtMin(mins)}.` : (S.ert[k] || []).length ? `${S.ert[k].length} görevi yarına bıraktın; bugün tamam sayılmaz.` : 'Hepsini bitirdin, yarın görüşürüz.'}</p>
      <div class="pg-list">${ids.map(card).join('')}</div>
      <div class="plan-actions">${left.length ? '<button class="btn ghost sm" data-a="holiday">Bugün tatil yap</button>' : '<button class="btn soft sm" data-a="more">Bir görev daha</button>'}</div>`}`;
  }

  // -------------------------------------------------------------------
  // eylemler
  // -------------------------------------------------------------------
  async function go(id) {
    if (id === 'tekrar') return C.planStart();
    const x = describe(id); if (!x) return;
    // konunun soruları varsa tekrar, mevcut soru oturumunda yapılır (sonuçlar soruların kendi tekrar takvimine yazılır).
    // Başla tek başına tekrarı bitmiş saymaz: sorular sonuna kadar çözülünce kaydedilir; yarıda bırakılırsa kart açık kalır
    // (istersen karttaki "Bitti" ile nasıl geçtiğini seçersin).
    if (id.startsWith('rv|') && x.qs.length) return C.startSession(x.qs.slice(0, 12), false, (e) => (e.all ? finish(id, { d: e.d, y: e.y }) : null));
    if (window.Timer && Timer.running()) { C.toast('Önce çalışan sayacı bitir.'); return C.show('timer'); }
    const o = x.it ? { ders: x.it.ders, konu: x.it.kat, kaynak: x.it.kaynak, tur: x.it.tip === 'video' ? 'konu' : 'soru' }
      : x.par ? { ders: 'TYT Türkçe', konu: 'Paragraf', kaynak: '', tur: 'soru' }
      : { ders: x.L.ders, konu: x.L.kat, kaynak: x.bank || '', tur: 'tekrar' };
    await Timer.start(o);
    const rid = Timer.runId() || '';
    await mutate(s => { s.act = { id, rid }; });
    C.show('timer');
  }
  // sayaçta kaydedilen oturum: başlatılan göreve bağlanır
  async function onSaved(s) {
    if (!S || !s) return;
    const cur = clean(await C.getMeta(KEY, null)); // başka sekmede başlatılmış olabilir
    if (!cur.act || s.id !== cur.act.rid) return;
    // görev yalnız açıkça "Görev bitti" denince kapanır; "Yarım kaldı" ya da seçim sorulamadıysa (eski bilgili sekme)
    // görev açık kalır, yapılan kısım saklanır
    if (s.bitti !== true) {
      const id = cur.act.id;
      await mutate(st => { if (st.act && st.act.rid === s.id) st.act = null; addPart(st, id, s); });
      render(); C.onChange(); return;
    }
    await finish(cur.act.id, { d: s.d, y: s.y, ms: s.ms }, true);
  }
  // yarım iş birikir; rv tekrarlarının ayrı hesabı var, onlara yazılmaz
  function addPart(s, id, r) {
    if (id.startsWith('rv|') || id === 'tekrar' || s.done[id]) return;
    const p = s.part[id] || { d: 0, y: 0, ms: 0 };
    s.part[id] = { t: Date.now(), d: p.d + num(r.d, 0), y: p.y + num(r.y, 0), ms: p.ms + num(r.ms, 0) };
  }
  // yanlışlıkla bitmiş sayılan görevi yeniden açar: yapılan süre/doğru/yanlış korunur, bugünün "tamam" işareti ve
  // henüz hiç yapılmamış sarmal tekrar geri alınır
  async function reopen(id) {
    await mutate(s => {
      const r = s.done[id]; if (!r) return;
      delete s.done[id];
      const p = s.part[id] || { d: 0, y: 0, ms: 0 };
      s.part[id] = { t: Date.now(), d: p.d + r.d, y: p.y + r.y, ms: p.ms + r.ms };
      delete s.ok[dk()];
      const it = BYID.get(id), key = it && `${it.ders}|${it.ki}`, rv = key && s.rv[key];
      if (rv && rv.n === 0 && !rv.last) delete s.rv[key];
    });
    render(); C.onChange(); C.toast('Görev yeniden açıldı. "Devam et" ile kaldığın yerden sürdür.');
  }
  async function finish(id, r = {}, clearAct = false) {
    await mutate(s => {
      if (clearAct || (s.act && s.act.id === id)) s.act = null;
      if (s.part[id] && !id.startsWith('rv|')) { const p = s.part[id]; r = { ...r, d: num(r.d, 0) + p.d, y: num(r.y, 0) + p.y, ms: num(r.ms, 0) + p.ms }; delete s.part[id]; }
      if (id.startsWith('rv|')) {
        const key = id.slice(3), rv = s.rv[key]; if (!rv) return;
        const a = acc(r), lvl = r.lvl || (a == null ? 3 : a >= 0.8 ? 5 : a >= 0.5 ? 3 : 1);
        const L = rvLabel(key), d = L && dersOf(L.ders), b2 = d && rvBank(d, L.ki);
        if (d && b2 && !C.konuQuestions(L.ders, L.kat).length && rv.b < (d.konular[L.ki].t[b2] || 0)) rv.b++;
        rv.n = lvl === 5 ? Math.min(IV.length - 1, rv.n + 1) : lvl === 1 ? 0 : rv.n;
        rv.due = ds() + (lvl === 1 ? 2 : IV[rv.n]) * DAY; rv.last = dk(); rv.u = Date.now();
      } else s.done[id] = { t: Date.now(), d: num(r.d, 0), y: num(r.y, 0), ms: num(r.ms, 0) };
      sweep();
      const k = dk();
      if (dayDone()) s.ok[k] = s.ok[k] || Date.now();
    });
    render(); C.onChange();
  }
  function askDone(id) {
    const x = describe(id); if (!x) return;
    if (x.it && x.it.tip === 'video') return finish(id);
    if (id.startsWith('rv|')) {
      C.openModal(`<h2>Tekrar nasıl geçti?</h2><p class="muted">${esc(x.title)}</p>
        <div class="seg tm-seg pg-3">${[[5, 'Kolay'], [3, 'Orta'], [1, 'Zor']].map(([v, t]) => `<button type="button" data-v="${v}">${t}</button>`).join('')}</div>
        <p class="muted small">Kolay geldiyse bir sonraki tekrar daha geç, zorsa daha erken gelir.</p>
        <div class="actions modal-actions"><button class="btn ghost" data-close>Vazgeç</button></div>`, 'narrow');
      $('.pg-3').addEventListener('click', async e => { const b = e.target.closest('button'); if (!b) return; const lvl = +b.dataset.v; C.closeModal(); await finish(id, { lvl }); });
      return;
    }
    C.openModal(`<form id="pg-f"><h2>Test bitti</h2><p class="muted">${esc(x.title)} · ${esc(x.sub.split(' · ').slice(0, 2).join(' · '))}</p>
      <div class="grid-2"><label class="field">Doğru <input type="number" inputmode="numeric" id="pg-d" min="0" max="99"></label>
      <label class="field">Yanlış <input type="number" inputmode="numeric" id="pg-y" min="0" max="99"></label></div>
      <p class="muted small">İstersen boş bırak.</p>
      <div class="actions modal-actions"><button type="button" class="btn ghost" data-close>Vazgeç</button><button type="submit" class="btn primary" id="pg-ok">Kaydet</button></div></form>`, 'narrow');
    $('#pg-f').addEventListener('submit', async e => {
      e.preventDefault();
      const v = (s) => Math.max(0, Math.min(99, parseInt($(s).value, 10) || 0));
      const r = { d: v('#pg-d'), y: v('#pg-y') }; // değerler pencere kapanmadan okunur
      $('#pg-ok').disabled = true;
      try { await finish(id, r); C.closeModal(); } catch (err) { $('#pg-ok').disabled = false; C.toast('Kaydedilemedi: ' + err.message); }
    });
  }
  async function later(id) {
    await mutate(s => {
      const k = dk(); s.gun[k] = (s.gun[k] || []).filter(x => x !== id); if (s.act && s.act.id === id) s.act = null;
      s.ert[k] = [...new Set([...(s.ert[k] || []), id])];
    });
    render(); C.toast('Ertelendi: yarın listenin başında olacak.');
  }
  async function more() {
    const n = await mutate(s => {
      const k = dk(), have = new Set([...(s.gun[k] || []), ...(s.ert[k] || [])]), next = pickDay(have, 40, false).slice(0, 1); // ertelenen aynı gün geri gelmez
      if (next.length) s.gun[k] = [...(s.gun[k] || []), ...next];
      return next.length;
    });
    if (!n) C.toast('Sırada iş kalmadı.'); render();
  }
  async function anyway() { await mutate(s => { const k = dk(); delete s.tatil[k]; s.gun[k] = pickDay(new Set(s.ert[k] || [])); }); render(); }
  async function holiday(day) {
    const k = day || dk();
    await mutate(s => { s.tatil[k] = Date.now(); if (k === dk() && s.act) s.act = null; });
    render();
    C.toast(k === dk() ? 'Bugün tatil. İşler kaybolmaz, program bir gün kayar.' : 'Tatil eklendi.');
  }
  async function unholiday(k) {
    // bugünün tatili kalkarsa liste yeniden kurulur (bitirdiğin görevler korunur)
    await mutate(s => { delete s.tatil[k]; if (k === dk() && !(s.gun[k] || []).length) delete s.gun[k]; });
    render();
  }

  // -------------------------------------------------------------------
  // kurulum ve takvim
  // -------------------------------------------------------------------
  function setup() {
    const k = S.kur || { dk: 240, rest: 0, bas: {} };
    C.openModal(`<form id="pg-setup"><h2>Programı kur</h2>
      <p class="muted">Sonra istediğin zaman Takvim'den değiştirebilirsin; yaptıkların silinmez.</p>
      <h3 class="pg-h3">1. Her derste nereden başlıyorsun?</h3>
      ${D.dersler.map(d => `<label class="field">${esc(d.id)} <small class="muted">${esc(d.video)}</small><select data-d="${esc(d.id)}">${d.konular.map((x, i) => `<option value="${i}"${i === num(k.bas[d.id], 0) ? ' selected' : ''}>${i === 0 ? 'Baştan: ' : ''}${esc(x.ad)}</option>`).join('')}</select></label>`).join('')}
      <p class="muted small">Seçtiğin konudan öncekiler bitmiş sayılır ve ara ara tekrar olarak gelir.</p>
      <h3 class="pg-h3">2. Başlangıçta günde kaç saat TYT?</h3>
      <div class="seg tm-seg pg-dk">${SAAT.map(([m, t]) => `<button type="button" data-v="${m}" class="${m === k.dk ? 'on' : ''}">${t}</button>`).join('')}</div>
      <p class="muted small">İlk hafta gün aşırı yarım saat daha az. Sonra her hafta yarım saat artar, en çok 7 saate kadar. Haftada en az 4 günü bitiremezsen artmaz, geri de düşmez.</p>
      <h3 class="pg-h3">3. Haftalık dinlenme günü</h3>
      <label class="field"><select id="pg-rest">${[1, 2, 3, 4, 5, 6, 0].map(i => `<option value="${i}"${i === k.rest ? ' selected' : ''}>${GUNLER[i]}</option>`).join('')}<option value="-1"${k.rest === -1 ? ' selected' : ''}>Dinlenme günü yok</option></select></label>
      <div class="actions modal-actions"><button type="button" class="btn ghost" data-close>Vazgeç</button><button type="submit" class="btn primary" id="pg-sok">Kaydet</button></div></form>`, 'narrow');
    let dkSel = k.dk;
    $('.pg-dk').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; dkSel = +b.dataset.v; [...b.parentNode.children].forEach(x => x.classList.toggle('on', x === b)); });
    $('#pg-setup').addEventListener('submit', async e => {
      e.preventDefault();
      const bas = {}; document.querySelectorAll('#pg-setup select[data-d]').forEach(s => { bas[s.dataset.d] = +s.value; });
      const rest = +$('#pg-rest').value, now = Date.now();
      $('#pg-sok').disabled = true;
      let first = false;
      try {
        await mutate(s => {
          first = !s.kur; const prevBas = s.kur ? s.kur.bas : {};
          s.kur = { dk: dkSel, rest, bas, t: first ? now : s.kur.t, u: now };
          // önceden bitmiş konular aralıklı tekrara girer: 3. günden itibaren günde en fazla ikisi
          let slot = 0;
          for (const d of D.dersler) for (let ki = num(prevBas[d.id], 0); ki < (bas[d.id] || 0); ki++) {
            const key = `${d.id}|${ki}`; if (s.rv[key]) continue;
            s.rv[key] = { n: 0, due: ds() + (3 + Math.floor(slot / 2) * 2) * DAY, last: '', b: 0, u: now }; slot++;
          }
          delete s.gun[dk()]; // bugünün listesi yeni ayarla kurulsun
          build();
        });
      } catch (err) { $('#pg-sok').disabled = false; return C.toast('Kaydedilemedi: ' + err.message); }
      C.closeModal(); render();
      C.toast(first ? 'Program kuruldu. İlk görevlerin hazır.' : 'Program güncellendi.');
    });
  }
  // tahmini bitiş: kalan iş × gerçek hızın, çalışılan günlere dağıtılır (tatil ve dinlenme günü sayılmaz)
  function speed() {
    let e = 0, m = 0, n = 0;
    for (const [id, r] of Object.entries(S.done)) { const it = BYID.get(id); if (it && r.ms > 60000) { e += it.est; m += r.ms / 60000; n++; } }
    return n >= 5 ? Math.min(1.8, Math.max(0.6, m / e)) : 1;
  }
  // günlük listeyi kuran kurallarla gün gün yürütülür (derste günde en fazla bir video, bütçe, sıra);
  // yalnız toplam dakikaya bakmak, videosu çok olan derste olmayacak kadar erken tarih veriyordu.
  // Süre artışı her hafta varsayılır (haftada 4 gün bitmezse tarih kayar).
  function finishDate() {
    const sp = speed(), qs = D.dersler.map(d => queue(d.id).map(it => ({ tip: it.tip, est: it.est }))).filter(q => q.length);
    if (!qs.length) return null;
    const at = qs.map(() => 0), left0 = qs.map(q => q.reduce((t, it) => t + it.est, 0)), rem = (j) => left0[j];
    let t = ds() + DAY + 12 * 3600e3, L = S.ramp.L, i = 0, last = t;
    while (qs.some((q, j) => at[j] < q.length) && i < 2000) {
      if (!isRest(t)) {
        // %20'si tekrar ve aralıklı tekrara gider; yavaşsan aynı süreye daha az iş sığar
        let left = mins(L, S.kur.dk, t) * 0.8 / sp, added = 0;
        const vid = qs.map(() => 0), ord = qs.map((_, j) => j);
        for (let pass = 0; pass < 12 && left >= 10; pass++) {
          ord.sort((a, b) => rem(b) - rem(a)); let any = false;
          for (const j of ord) {
            const it = qs[j][at[j]]; if (!it || (it.tip === 'video' && vid[j])) continue;
            if (it.est > left && !(added === 0 && left >= 20)) continue;
            at[j]++; left0[j] -= it.est; left -= it.est; added++; any = true; if (it.tip === 'video') vid[j]++;
          }
          if (!any) break;
        }
        last = t;
      }
      i++; t += DAY; if (i % 7 === 0) L = Math.min(maxL(S.kur.dk), L + 1);
    }
    return last;
  }
  function calendar() {
    const f = finishDate(), sp = speed();
    const rows = D.dersler.map(d => {
      const tot = totalMin(d.id), rem = restMin(d.id), p = tot ? (rem > 0 ? Math.min(99, Math.round((1 - rem / tot) * 100)) : 100) : 100; // iş kaldıkça %100 yazmaz
      return `<div class="pg-row"><div><b>${esc(d.id)}</b><small class="muted">${esc(d.video)} + ${esc(d.banka[0] || '')} · kalan ~${fmtMin(rem * sp >= 60 ? Math.round(rem * sp / 60) * 60 : Math.round(rem * sp))}</small></div><div class="progress"><i style="width:${p}%"></i></div><span>%${p}</span></div>`;
    }).join('');
    const tt = Object.keys(S.tatil).filter(k => keyT(k) >= ds()).sort((a, b) => keyT(a) - keyT(b));
    const iso = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    C.openModal(`<h2>Takvim</h2>
      <p>${f ? `Bu hızla TYT konuları yaklaşık <b>${new Date(f).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' })}</b> civarı biter.` : 'Bütün görevler bitti.'}</p>
      <p class="muted small">Şu an günde ${fmtMin(cap())}. ${cap() >= TAVAN ? 'En üst süreye (7 saat) ulaştın.' : 'Haftada en az 4 günü bitirince süre yarım saat artar; tarih bunun her hafta olduğunu varsayar.'} Dinlenme günü: ${S.kur.rest < 0 ? 'yok' : GUNLER[S.kur.rest]}. ${sp !== 1 ? `Gerçek hızına göre hesaplandı (tahminin ${sp.toFixed(1).replace('.', ',')} katı).` : 'Birkaç görev bitirince hesap senin hızına göre düzelir.'}</p>
      <div class="pg-rows">${rows}</div>
      <h3 class="pg-h3">Tatil ekle</h3>
      <div class="pg-hol"><input type="date" id="pg-hd" min="${iso(ds() + 12 * 3600e3)}"><button class="btn soft sm" id="pg-hadd">Ekle</button></div>
      ${tt.length ? `<p class="muted small pg-tt">Tatiller: ${tt.map(k => `<button class="chip" data-del="${k}" title="Kaldır">${k.split('-').reverse().join('.')} ✕</button>`).join(' ')}</p>` : ''}
      <div class="actions modal-actions"><button class="btn ghost" id="pg-set">Ayarları değiştir</button><button class="btn primary" data-close>Kapat</button></div>`, 'narrow');
    $('#pg-set').onclick = () => { C.closeModal(); setup(); };
    $('#pg-hadd').onclick = async () => { const v = $('#pg-hd').value; if (!v) return; const [y, m, d] = v.split('-').map(Number); await holiday(`${y}-${m}-${d}`); calendar(); };
    document.querySelectorAll('.pg-tt [data-del]').forEach(b => b.onclick = async () => { await unholiday(b.dataset.del); calendar(); });
  }

  // -------------------------------------------------------------------
  // yedek: birleştirme (yapılanlar kimliğe göre, tatiller birleşir, tekrarlarda son değişen kazanır; ayarlar bu cihazda yoksa yedekten)
  // -------------------------------------------------------------------
  const exportData = () => (S ? JSON.parse(JSON.stringify(S)) : null);
  function merged(base, inc) {
    const out = clean(base), b = clean(inc);
    if (!out.kur && b.kur) { out.kur = b.kur; out.ramp = b.ramp; }
    for (const [id, r] of Object.entries(b.done)) if (!out.done[id] || r.t > out.done[id].t) out.done[id] = r;
    for (const [id, r] of Object.entries(b.part)) if (!out.part[id] || r.t > out.part[id].t) out.part[id] = r;
    for (const [k, t] of Object.entries(b.tatil)) out.tatil[k] = Math.max(out.tatil[k] || 0, t);
    for (const [k, t] of Object.entries(b.ok)) if (k !== dk()) out.ok[k] = out.ok[k] || t; // bugünün "tamam"ı bu cihazdaki listeye göre
    for (const [k, g] of Object.entries(b.gun)) if (!out.gun[k]) out.gun[k] = g;
    // ertelenen: bu cihazda o günün listesinde duran görev ertelenmiş sayılmaz (iki durum birden olmasın)
    for (const [k, g] of Object.entries(b.ert)) out.ert[k] = [...new Set([...(out.ert[k] || []), ...g.filter(id => !(out.gun[k] || []).includes(id))])];
    const gelen = new Set(); // bu cihazda hiç olmayıp yalnız yedekten gelen tekrarlar
    for (const [k, r] of Object.entries(b.rv)) if (!out.rv[k] || r.u > out.rv[k].u) { if (!out.rv[k]) gelen.add(k); out.rv[k] = r; }
    const v = clean(out); // aynı görev hem bitmiş hem yarım geldiyse yeni olan kalır (yeniden açılan görevi eski yedek kapatmaz)
    // konusu yeniden açılmış (bitmemiş görevi olan) ve hiç yapılmamış sarmal tekrar eski yedekten dirilmesin
    for (const [key, r] of Object.entries(v.rv)) {
      if (!gelen.has(key) || r.n || r.last) continue;
      const [ders, ki] = key.split('|');
      if ((ITEMS[ders] || []).some(it => it.ki === +ki && !v.done[it.id])) delete v.rv[key];
    }
    return v;
  }
  function prepareRestore(d) {
    if (!S || !d) return { meta: [], commit() {}, abort() {} };
    const v = merged(S, d), k = dk(); hold = true;
    if (v.tatil[k] && v.gun[k]) v.gun[k] = []; // yedekten gelen bugünkü tatil: bugünün listesi boşalır
    return { meta: [{ key: KEY, value: v }], commit() { S = v; hold = false; build(); render(); }, abort() { hold = false; } };
  }
  // geri alma: geri yüklemeden önceki hal + geri yüklemeden SONRA değişenler (ayar, yapılan, tatil, tekrar, bugünün listesi)
  function prepareUndo(prev, t) {
    if (!S || !prev) return { meta: [], commit() {}, abort() {} };
    const v = clean(prev);
    for (const [id, r] of Object.entries(S.done)) if (r.t > t) v.done[id] = r;
    for (const [id, r] of Object.entries(S.part)) if (r.t > t) v.part[id] = r;
    for (const [k, x] of Object.entries(S.tatil)) if (x > t) v.tatil[k] = x;
    for (const [k, x] of Object.entries(S.ok)) if (x > t) v.ok[k] = x;
    for (const [k, r] of Object.entries(S.rv)) if (r.u > t) v.rv[k] = r;
    if (S.kur && S.kur.u > t) { v.kur = S.kur; v.ramp = S.ramp; }
    for (const [k, g] of Object.entries(S.gun)) if (keyT(k) >= ds(t)) v.gun[k] = g; // geri yükleme günü ve sonrasının listeleri
    for (const [k, g] of Object.entries(S.ert)) if (keyT(k) >= ds(t)) v.ert[k] = g;
    Object.assign(v, clean(v));
    hold = true;
    return { meta: [{ key: KEY, value: v }], commit() { S = v; hold = false; build(); render(); }, abort() { hold = false; } };
  }
  async function wipe() { if (!C) return; S = clean(null); build(); await C.setMeta(KEY, S); render(); }

  async function init(ctx) {
    C = ctx;
    S = clean(await C.getMeta(KEY, null));
    try { const r = await fetch('plan/tyt.json', { cache: 'no-cache' }); if (r.ok) D = validData(await r.json()); } catch (e) { D = null; }
    try { build(); } catch (e) { console.error(e); D = null; }
    $('#program').addEventListener('click', e => {
      const b = e.target.closest('[data-a]'); if (!b) return;
      // gün değiştiyse (04:00) eski listenin düğmeleri çalışmaz: önce yeni gün çizilir
      if (S.kur && shown && shown !== dk()) { render(); return C.toast('Yeni gün başladı, liste yenilendi.'); }
      const id = b.closest('[data-id]')?.dataset.id, a = b.dataset.a;
      const f = { setup, cal: calendar, more, anyway, holiday: () => holiday(), go: () => go(id), done: () => askDone(id), later: () => later(id), reopen: () => reopen(id) }[a];
      if (f) Promise.resolve(f()).catch(err => { console.error(err); C.toast('Olmadı: ' + err.message); });
    });
    addEventListener('tm:saved', e => onSaved(e.detail).catch(err => console.error(err)));
    // sayaç kaydedildi ama sayfa Program'a haber veremeden kapandıysa: görev bağlı kalmasın, yapılan iş yarım olarak eklensin
    try {
      const ses = S.act && window.Daily && Daily.sessionById(S.act.rid);
      if (ses) await mutate(s => { if (!s.act || s.act.rid !== ses.id) return; const id = s.act.id; s.act = null; addPart(s, id, ses); });
    } catch (e) { console.error(e); }
    render();
  }
  // sayaç bitiş formu sorar: bu sayaç bir Program görevine bağlı mı (bağlıysa görevin adı)
  function linked(rid) {
    if (!S || !S.act || !rid || S.act.rid !== rid) return null;
    const x = describe(S.act.id); return x ? x.title : null;
  }
  window.Planner = { init, render, refresh, linked, exportData, prepareRestore, prepareUndo, wipe, get data() { return D; }, get state() { return S; } };
})();
