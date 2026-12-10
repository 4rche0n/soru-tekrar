/* Günlük plan, seri, gizli süre sayacı ve "konuya dön" sayımı.
   Kayıtlar meta deposunda (şema değişmez):
     goalPrefs: { q, c, leech, since }      günlük soru/kart hedefi, konuya dön sınırı, özelliğin başladığı gün
     goals:     { "2026-11-28": { q, c, qd, cd, met, soft? } }   o günün ilk açılışında sabitlenen hedef (qd/cd: o an sırası gelen; soft: "zor gün", yarım hedef)
     usage:     { "2026-11-28": { q, c, o } }   uygulamada geçen süre (ms): soru oturumu / kart oturumu / diğer
     leechAck:  { id: t }                       "Çalıştım" denen soru/kart: üst üste sayım bu andan sonra başlar
   Yapılan iş geçmişten sayılır (ayrı sayaç tutulmaz), böylece yedek birleştirmede kendiliğinden doğru kalır. */
(function () {
  'use strict';
  const DAY = 86400000;
  // Gün sınırı gece 04:00 (gece geç saatte çalışınca "bugün" bölünmesin)
  const dayStart = (t) => { const d = new Date(t - 4 * 3600e3); d.setHours(0, 0, 0, 0); return d.getTime() + 4 * 3600e3; };
  const dayKey = (t) => { const d = new Date(dayStart(t)); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
  const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  let X = null;
  let P = { q: 20, c: 30, leech: 5, since: 0 };
  let G = {}, U = {}, A = {}, E = [];

  // ---------------------------------------------------------------------
  // deneme netleri: exams = [{ id, t (deneme günü), c (kayıt anı), tur: 'TYT'|'AYT', ad, s: { bölüm: { d, y } } }]
  // ---------------------------------------------------------------------
  const SECTIONS = {
    TYT: [['tr', 'Türkçe', 40], ['sos', 'Sosyal', 20], ['mat', 'Matematik', 40], ['fen', 'Fen', 20]],
    AYT: [['mat', 'Matematik', 40], ['fiz', 'Fizik', 14], ['kim', 'Kimya', 13], ['bio', 'Biyoloji', 13]]
  };
  function cleanExam(e) {
    e = obj(e); const tur = e.tur === 'AYT' ? 'AYT' : 'TYT', s = {};
    for (const [k, , max] of SECTIONS[tur]) {
      const v = obj(obj(e.s)[k]), d = clamp(Math.round(num(v.d, 0)), 0, max), y = clamp(Math.round(num(v.y, 0)), 0, max - d);
      s[k] = { d, y };
    }
    return { id: typeof e.id === 'string' && e.id ? e.id : 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), t: num(e.t, Date.now()), c: num(e.c, num(e.t, Date.now())), tur, ad: typeof e.ad === 'string' ? e.ad.slice(0, 60) : '', s };
  }
  const cleanExams = (a) => (Array.isArray(a) ? a.filter(x => x && typeof x === 'object').map(cleanExam) : []);
  const examNet = (e, k) => { const v = e.s[k]; return v ? v.d - v.y / 4 : 0; };
  const examTotal = (e) => SECTIONS[e.tur].reduce((t, [k]) => t + examNet(e, k), 0);
  async function addExam(e) { const x = cleanExam({ ...e, c: Date.now() }); const next = [...E.filter(o => o.id !== x.id), x]; await X.setMeta('exams', next); E = next; return x; }
  async function delExam(id) { const next = E.filter(o => o.id !== id); await X.setMeta('exams', next); E = next; }
  const exams = () => E.slice().sort((a, b) => a.t - b.t || a.c - b.c);

  // ---------------------------------------------------------------------
  // masa başı çalışma oturumları (sayaç): sessions = [{ id, t0, t1, ms (çalışılan, aralar hariç), ders, konu, kaynak,
  //   tur: 'soru'|'konu'|'tekrar'|'deneme', n (soru), d, y, odak 0–5, tin (tinnitus) 0–5 (0 = girilmedi), muz 1/0/-1 (bilinmiyor),
  //   not, dev ('pc'|'tablet'), c (kayıt anı), u (son değişiklik) }]. Silinen oturum { id, del: 1, u } olarak kalır:
  //   başka cihazdan (QR/yedek) yeniden gelirse geri canlanmaz. Aynı kimlikte son değişen kazanır, silme her zaman kazanır.
  // ---------------------------------------------------------------------
  const TURLER = ['soru', 'konu', 'tekrar', 'deneme'];
  const str = (v, n) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  const int = (v, lo, hi, d = lo) => clamp(Math.round(num(typeof v === 'string' && v !== '' ? +v : v, d)), lo, hi);
  const newId = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  function cleanSession(s) {
    s = obj(s);
    const id = typeof s.id === 'string' && s.id ? s.id.slice(0, 40) : newId('w');
    const u = num(s.u, num(s.c, Date.now()));
    if (s.del) return { id, del: 1, u };
    const t0 = num(s.t0, Date.now()), t1 = Math.max(t0, num(s.t1, t0));
    const ms = clamp(Math.round(num(s.ms, t1 - t0)), 0, 16 * 3600e3);
    const tur = TURLER.includes(s.tur) ? s.tur : 'soru';
    const d = int(s.d, 0, 999), y = int(s.y, 0, 999 - d);
    let n = int(s.n, 0, 999);
    if (n < d + y) n = d + y; // her zaman d + y ≤ n ≤ 999
    const muz = s.muz === 1 || s.muz === 0 ? s.muz : -1;
    return { id, t0, t1, ms, ders: str(s.ders, 60), konu: str(s.konu, 80), kaynak: str(s.kaynak, 60), tur, n, d, y,
      odak: int(s.odak, 0, 5), tin: int(s.tin, 0, 5), muz, not: str(s.not, 160), dev: str(s.dev, 10), c: num(s.c, u), u };
  }
  const cleanSessions = (a) => (Array.isArray(a) ? a.filter(x => x && typeof x === 'object').map(cleanSession) : []);
  // iki kayıttan hangisi kalır: silme kazanır; yoksa son değişen
  const pickSess = (a, b) => (!a ? b : !b ? a : a.del && !b.del ? a : b.del && !a.del ? b : (b.u > a.u ? b : a));
  function mergeSessions(base, inc) {
    const m = new Map(base.map(s => [s.id, s]));
    let added = 0, changed = 0, wrote = 0, taken = [];
    for (const s of inc) {
      const o = m.get(s.id), w = pickSess(o, s);
      if (w === o) continue;
      if (!o) { if (!s.del) added++; } else changed++;
      wrote++; taken.push([s.id, s.u]); // yeni silme kaydı da (karşılığı olmasa bile) yazılmalı: eski kopya sonra gelirse canlanmasın
      m.set(s.id, w);
    }
    return { list: [...m.values()], added, changed, wrote, taken };
  }
  let S = [];
  const sessions = () => S.filter(s => !s.del).sort((a, b) => a.t0 - b.t0);
  const sessionById = (id) => S.find(s => s.id === id && !s.del) || null;
  // yazmadan hemen önce kayıtlı listeyi okuyup birleştirir: aynı anda açık başka sekmenin eklediği/sildiği oturum kaybolmaz
  // kayıtlı liste esas alınır (bellekteki eski liste karıştırılmaz: başka sekmede silinen/geri alınan oturum dirilmez)
  async function mergeWrite(inc) {
    if (X.updateMeta) { const r = await X.updateMeta('sessions', (v) => { const r = mergeSessions(cleanSessions(v), inc); return [r.list, r]; }); S = r.list; return r; }
    const r = mergeSessions(cleanSessions(await X.getMeta('sessions', null)), inc);
    await X.setMeta('sessions', r.list); S = r.list; return r;
  }
  // geri yükleme/geri alma hesabından önce: başka sekmenin yazdıklarını belleğe al
  async function reloadSessions() { S = cleanSessions(await X.getMeta('sessions', null)); }
  async function saveSession(s) {
    const x = cleanSession({ ...s, c: num(s.c, Date.now()), u: Date.now() });
    await mergeWrite([x]); return x;
  }
  async function delSession(id) { await mergeWrite([{ id, del: 1, u: Date.now() }]); }
  // başka cihazdan gelen oturumlar (QR): kimliğe göre birleşir, aynısı ikinci kez eklenmez
  async function importSessions(arr) {
    const inc = cleanSessions(arr), r = mergeSessions(S, inc);
    if (r.wrote) await mergeWrite(inc);
    return { added: r.added, changed: r.changed };
  }

  function cleanPrefs(p, since) {
    p = obj(p);
    return { q: clamp(Math.round(num(p.q, 20)), 0, 200), c: clamp(Math.round(num(p.c, 30)), 0, 300), leech: clamp(Math.round(num(p.leech, 5)), 3, 8), since: num(p.since, since),
      m: clamp(Math.round(num(p.m, 0)), 0, 960) }; // m: günlük masa başı çalışma hedefi (dakika), 0 = kapalı
  }
  async function load() {
    P = cleanPrefs(await X.getMeta('goalPrefs', null), dayStart(Date.now()));
    G = obj(await X.getMeta('goals', null)); U = obj(await X.getMeta('usage', null)); A = obj(await X.getMeta('leechAck', null));
    E = cleanExams(await X.getMeta('exams', null));
    S = cleanSessions(await X.getMeta('sessions', null));
  }
  async function init(ctx) {
    X = ctx; await load();
    await X.setMeta('goalPrefs', P); // "since" ilk açılışta sabitlensin
    startTimer();
  }

  // ---------------------------------------------------------------------
  // hedef ve seri
  // ---------------------------------------------------------------------
  // o günün hedefi: hedef sayı, ama o an yapılabilecek işten fazla değil (boş günde seri haksız bozulmasın)
  const goalFrom = (a) => ({ q: Math.min(P.q, a.qDone + a.qAvail), c: Math.min(P.c, a.cDone + a.cAvail), qd: a.qDue, cd: a.cDue });
  // a: { qDone, qAvail, qDue, cDone, cAvail, cDue }. Bugünün hedefi yoksa sabitler; varsa olduğu gibi döner.
  // tek günün hedefini kayıtlı listeye işler (bellekteki listenin tamamını yazmak, başka sekmenin yazdığı günü siliyordu).
  // f(kayıtlı o günkü hedef) → yeni hedef; undefined dönerse yazılmaz
  async function putGoal(k, f) {
    if (!X.updateMeta) { const v = f(G[k]); if (v !== undefined) { G[k] = v; await X.setMeta('goals', G); } return G[k]; }
    G = await X.updateMeta('goals', (cur) => { const o = { ...obj(cur) }, v = f(o[k]); if (v === undefined) return [undefined, o]; o[k] = v; return [o, o]; });
    return G[k];
  }
  async function ensureToday(a) {
    const k = dayKey(Date.now());
    if (!G[k]) await putGoal(k, (g) => (g ? undefined : goalFrom(a)));
    return G[k];
  }
  // hedef değiştirilince bugünün hedefi yeni sayıya göre yeniden kurulur
  async function setPrefs(p, a) {
    P = cleanPrefs({ ...P, ...p }, P.since); await X.setMeta('goalPrefs', P);
    await putGoal(dayKey(Date.now()), (g) => ({ ...goalFrom(a), met: g && g.met }));
  }
  // zor gün: bugünün hedefi yarıya iner (seri bozulmasın); günde bir kez
  async function softToday() {
    await putGoal(dayKey(Date.now()), (g) => (!g || g.soft ? undefined : { ...g, q: Math.ceil(g.q / 2), c: Math.ceil(g.c / 2), soft: true }));
  }
  const metBy = (g, d) => (!g.q || d.q >= g.q) && (!g.c || d.c >= g.c);
  // counts: Map(dayKey → { q, c }) farklı soru/kart sayısı. Hedef öncesi günler eski kurala göre (en az bir iş) sayılır.
  function streak(counts, now = Date.now()) {
    const dayOk = (k) => {
      const d = counts.get(k) || { q: 0, c: 0 }, g = G[k], any = d.q + d.c > 0;
      if (g) return !g.q && !g.c ? 'skip' : metBy(g, d) ? 'ok' : 'no';
      return any ? 'ok' : 'no';
    };
    let s = 0, t = now;
    if (dayOk(dayKey(t)) !== 'ok') t -= DAY; // bugün henüz bitmediyse dünden say
    for (let i = 0; i < 2000; i++, t -= DAY) {
      const r = dayOk(dayKey(t));
      if (r === 'no') break;
      if (r === 'ok') s++;
    }
    return s;
  }
  // bugün hedefe ilk ulaşıldığında bir kez true döner (kutlama için)
  async function markMet(d) {
    const k = dayKey(Date.now()), g = G[k];
    if (!g || g.met || (!g.q && !g.c) || !metBy(g, d)) return false;
    let first = false;
    await putGoal(k, (cur) => { if (!cur || cur.met) return undefined; first = true; return { ...cur, met: true }; });
    return first;
  }
  // son 3 günün her birinde sırası gelen kart günlük kart hedefinden fazlaysa: tekrarlar birikiyor
  function cardsPiling(now = Date.now()) {
    if (!P.c) return false;
    for (let i = 0; i < 3; i++) { const g = G[dayKey(now - i * DAY)]; if (!g || !(g.cd > P.c)) return false; }
    return true;
  }
  function lastDays(n, counts, now = Date.now()) {
    const out = [];
    for (let i = n - 1; i >= 0; i--) {
      const t = now - i * DAY, k = dayKey(t), g = G[k], d = counts.get(k) || { q: 0, c: 0 };
      out.push({ k, t: dayStart(t), goal: g || null, done: d, met: g ? (!g.q && !g.c ? null : metBy(g, d)) : null });
    }
    return out;
  }

  // ---------------------------------------------------------------------
  // konuya dön: üst üste bilinemeyen tekrar sayısı
  // entries: [{ t, fail }] (yalnız gerçek tekrarlar). Her günün ilk tekrarı sayılır: aynı gün
  // dakikalar arayla tekrar bilememek ayrı bir başarısızlık değildir.
  // ---------------------------------------------------------------------
  function failStreak(id, entries) {
    const since = num(A[id], 0), first = new Map();
    for (const e of entries) { if (e.t <= since) continue; const k = dayKey(e.t); if (!first.has(k) || e.t < first.get(k).t) first.set(k, e); }
    const days = [...first.values()].sort((a, b) => b.t - a.t);
    let n = 0; for (const e of days) { if (!e.fail) break; n++; }
    return n;
  }
  const needsStudy = (id, entries) => failStreak(id, entries) >= P.leech;
  async function ackStudy(id) { A[id] = Date.now(); await X.setMeta('leechAck', A); }

  // ---------------------------------------------------------------------
  // gizli süre sayacı: ekran görünürken sayar; uzun süre dokunulmazsa durur
  // (oturumdayken soru kâğıtta çözülüyor olabilir: orada sınır daha geniş)
  // ---------------------------------------------------------------------
  const STEP = 5000, IDLE = 2 * 60000, IDLE_RUN = 10 * 60000;
  let lastAct = Date.now(), lastTick = Date.now(), dirty = false, hold = false, flushT = 0;
  function poke() { lastAct = Date.now(); }
  // hiding: sayfa gizlenirken çağrılır; gizlenme anına kadar geçen görünür süre de sayılır
  // (GoodNotes ↔ Safari kısa geçişlerinde 5 sn'lik adımın kalanı kaybolmasın)
  function tick(hiding = false) {
    const now = Date.now(), dt = Math.min(now - lastTick, STEP * 2); lastTick = now;
    if (hold || dt <= 0 || (!hiding && document.visibilityState !== 'visible')) return;
    const cat = X.category(), lim = cat === 'o' ? IDLE : IDLE_RUN;
    if (now - lastAct > lim) return;
    const k = dayKey(now), u = U[k] || (U[k] = { q: 0, c: 0, o: 0 });
    u[cat] = num(u[cat], 0) + dt; dirty = true;
    const pk = PEND[k] || (PEND[k] = { q: 0, c: 0, o: 0 }); pk[cat] += dt;
    if (now - flushT > 30000) flush();
  }
  // kayda yalnız bu sekmenin son yazımdan beri eklediği süre işlenir: iki sekme birbirinin süresini ezmez
  let PEND = {};
  async function flush() {
    if (!dirty || hold) return;
    dirty = false; flushT = Date.now();
    const add = PEND; PEND = {};
    try {
      if (!X.updateMeta) { await X.setMeta('usage', U); return; }
      U = await X.updateMeta('usage', (cur) => {
        const o = { ...obj(cur) };
        for (const [k, d] of Object.entries(add)) { const u = obj(o[k]); o[k] = { q: num(u.q, 0) + d.q, c: num(u.c, 0) + d.c, o: num(u.o, 0) + d.o }; }
        return [o, o];
      });
    } catch (e) {
      dirty = true;
      for (const [k, d] of Object.entries(add)) { const p = PEND[k] || (PEND[k] = { q: 0, c: 0, o: 0 }); p.q += d.q; p.c += d.c; p.o += d.o; }
    }
  }
  function startTimer() {
    ['pointerdown', 'keydown', 'wheel', 'touchstart', 'input', 'scroll'].forEach(ev => addEventListener(ev, poke, { passive: true, capture: true }));
    let shown = document.visibilityState === 'visible';
    const hide = () => { if (shown) tick(true); shown = false; flush(); };
    document.addEventListener('visibilitychange', () => { if (document.hidden) hide(); else { shown = true; lastTick = Date.now(); poke(); } });
    addEventListener('pagehide', hide);
    setInterval(() => tick(), STEP);
  }
  const usageOf = (k) => { const u = U[k] || {}; return { q: num(u.q, 0), c: num(u.c, 0), o: num(u.o, 0) }; };

  // ---------------------------------------------------------------------
  // yedek: dışa aktarma ve birleştirme (geri yükleme app.js'teki tek işlemle yazılır)
  // ---------------------------------------------------------------------
  const PL = () => window.Planner; // Program (planner.js): yedekte daily.plan alanı, aynı tek işlemle yazılır
  const exportData = () => ({ goalPrefs: P, goals: G, usage: U, leechAck: A, exams: E, sessions: S, plan: PL() ? PL().exportData() : undefined });
  // yedek için: bellekteki kopya değil, kayıtlı hal (başka sekmede kaydedilen oturum / Program işi de yedeğe girsin)
  async function exportFresh() {
    await flush(); await load();
    if (PL() && PL().refresh) await PL().refresh();
    return exportData();
  }
  // geri yüklemede yazılacak meta kayıtlarını hazırlar; commit() yazma başarılı olunca bellekteki hali günceller
  function prepareRestore(d) {
    d = obj(d);
    const goals = { ...G }; for (const [k, g] of Object.entries(obj(d.goals))) if (!goals[k] && g && typeof g === 'object') goals[k] = { q: num(g.q, 0), c: num(g.c, 0), qd: num(g.qd, 0), cd: num(g.cd, 0), met: !!g.met, ...(g.soft ? { soft: true } : {}) };
    const usage = {}; for (const k of new Set([...Object.keys(U), ...Object.keys(obj(d.usage))])) {
      const a = usageOf(k), b = obj(obj(d.usage)[k]);
      usage[k] = { q: Math.max(a.q, num(b.q, 0)), c: Math.max(a.c, num(b.c, 0)), o: Math.max(a.o, num(b.o, 0)) };
    }
    const ack = { ...A }; for (const [id, t] of Object.entries(obj(d.leechAck))) if (isFinite(t)) ack[id] = Math.max(num(ack[id], 0), t);
    const since = Math.min(P.since, num(obj(d.goalPrefs).since, P.since));
    // bu cihazda henüz hiç plan günü yoksa (yeni kurulum) yedekteki hedef ayarları alınır; yoksa yerel ayar korunur
    const fresh = !Object.keys(G).some(k => k !== dayKey(Date.now()));
    const prefs = fresh && d.goalPrefs ? cleanPrefs({ ...obj(d.goalPrefs), since }, since) : { ...P, since };
    // denemeler: kimliğe göre birleşir, bu cihazdaki kayıt kalır
    const have = new Set(E.map(e => e.id)), exs = [...E, ...cleanExams(d.exams).filter(e => !have.has(e.id))];
    // masa başı oturumlar: kimliğe göre, son değişen / silinen kazanır
    const sr = mergeSessions(S, cleanSessions(d.sessions)), ses = sr.list;
    const pp = PL() ? PL().prepareRestore(d.plan) : null;
    hold = true; // birleştirilen değerler yazılana kadar sayaç eski hali kaydetmesin
    return {
      meta: [{ key: 'goals', value: goals }, { key: 'usage', value: usage }, { key: 'leechAck', value: ack }, { key: 'goalPrefs', value: prefs }, { key: 'exams', value: exs }, { key: 'sessions', value: ses }, ...(pp ? pp.meta : [])],
      sesTaken: sr.taken, // geri yüklemenin yazdığı oturumlar [id, u]: geri alırken yalnız bunlar (hâlâ aynıysa) eski haline döner
      commit() { G = goals; U = usage; PEND = {}; A = ack; P = prefs; E = exs; S = ses; hold = false; pp && pp.commit(); },
      abort() { hold = false; pp && pp.abort(); }
    };
  }
  // geri yüklemeyi geri alma: geri yüklemenin getirdiği günler/değerler kalkar; bugün ve sonradan yapılanlar korunur
  // prev: geri yüklemeden önceki exportData(), t: geri yükleme anı, taken: geri yüklemenin yazdığı oturumlar (yoksa eski kural)
  function prepareUndo(prev, t, taken) {
    prev = obj(prev); const pg = obj(prev.goals), pu = obj(prev.usage), pa = obj(prev.leechAck);
    // geri yükleme günü ve sonrası bu cihazda yaşanan günlerdir: olduğu gibi kalır (yalnız bugünü korumak, aradaki günleri siliyordu)
    const keyT = (k) => { const [y, m, d] = String(k).split('-').map(Number); return new Date(y, m - 1, d, 12).getTime() || 0; };
    const after = (k) => keyT(k) >= dayStart(t);
    const goals = {}; for (const [k, g] of Object.entries(G)) if (after(k)) goals[k] = g; else if (k in pg) goals[k] = pg[k];
    const usage = {}; for (const [k, u] of Object.entries(U)) if (after(k)) usage[k] = u; else if (k in pu) usage[k] = pu[k];
    const ack = {}; for (const [id, at] of Object.entries(A)) if (at > t) ack[id] = at; else if (id in pa) ack[id] = pa[id];
    const prefs = prev.goalPrefs ? cleanPrefs(prev.goalPrefs, P.since) : P;
    // denemeler: geri yüklemeden önceki liste + geri yüklemeden sonra girilenler
    const pe = cleanExams(prev.exams), exs = [...pe, ...E.filter(e => e.c > t && !pe.some(p => p.id === e.id))];
    // oturumlar: geri yüklemeden önceki hal + geri yüklemeden sonra eklenen/değiştirilen/silinenler
    let ses;
    if (Array.isArray(taken)) {
      // geri yüklemenin yazdığı ve sonradan değişmemiş kayıt → önceki hali (yoksa kalkar); diğer her şey (sonradan QR ile gelen dahil) kalır
      const pm = new Map(cleanSessions(prev.sessions).map(s => [s.id, s])), tk = new Map(taken);
      ses = []; for (const s of S) { if (tk.has(s.id) && tk.get(s.id) === s.u) { if (pm.has(s.id)) ses.push(pm.get(s.id)); } else ses.push(s); }
    } else {
      const ps = new Map(cleanSessions(prev.sessions).map(s => [s.id, s]));
      for (const s of S) if (s.u > t) ps.set(s.id, s);
      ses = [...ps.values()];
    }
    const pp = PL() && prev.plan ? PL().prepareUndo(prev.plan, t) : null;
    hold = true;
    return {
      meta: [{ key: 'goals', value: goals }, { key: 'usage', value: usage }, { key: 'leechAck', value: ack }, { key: 'goalPrefs', value: prefs }, { key: 'exams', value: exs }, { key: 'sessions', value: ses }, ...(pp ? pp.meta : [])],
      commit() { G = goals; U = usage; PEND = {}; A = ack; P = prefs; E = exs; S = ses; hold = false; pp && pp.commit(); },
      abort() { hold = false; pp && pp.abort(); }
    };
  }
  async function wipe() { if (PL()) await PL().wipe(); G = {}; U = {}; PEND = {}; A = {}; E = []; S = []; P = cleanPrefs({ q: P.q, c: P.c, leech: P.leech, m: P.m }, dayStart(Date.now())); await X.setMeta('goalPrefs', P); }

  window.Daily = {
    dayStart, dayKey, init, reload: load,
    reloadSessions, prefs: () => ({ ...P }), setPrefs, ensureToday, softToday, today: () => G[dayKey(Date.now())] || null,
    streak, markMet, cardsPiling, lastDays,
    failStreak, needsStudy, ackStudy,
    usageOf, flush, exportData, exportFresh, prepareRestore, prepareUndo, wipe,
    SECTIONS, exams, addExam, delExam, examNet, examTotal,
    TURLER, sessions, sessionById, saveSession, delSession, importSessions, cleanSession,
    allSessions: () => S.slice(), // silinenler dahil (aktarımda silme de gitsin)
    async setDeskGoal(m) { P = cleanPrefs({ ...P, m }, P.since); await X.setMeta('goalPrefs', P); }
  };
})();
