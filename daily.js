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

  function cleanPrefs(p, since) {
    p = obj(p);
    return { q: clamp(Math.round(num(p.q, 20)), 0, 200), c: clamp(Math.round(num(p.c, 30)), 0, 300), leech: clamp(Math.round(num(p.leech, 5)), 3, 8), since: num(p.since, since) };
  }
  async function load() {
    P = cleanPrefs(await X.getMeta('goalPrefs', null), dayStart(Date.now()));
    G = obj(await X.getMeta('goals', null)); U = obj(await X.getMeta('usage', null)); A = obj(await X.getMeta('leechAck', null));
    E = cleanExams(await X.getMeta('exams', null));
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
  async function ensureToday(a) {
    const k = dayKey(Date.now());
    if (!G[k]) { G[k] = goalFrom(a); await X.setMeta('goals', G); }
    return G[k];
  }
  // hedef değiştirilince bugünün hedefi yeni sayıya göre yeniden kurulur
  async function setPrefs(p, a) {
    P = cleanPrefs({ ...P, ...p }, P.since); await X.setMeta('goalPrefs', P);
    const k = dayKey(Date.now()); G[k] = { ...goalFrom(a), met: G[k] && G[k].met };
    await X.setMeta('goals', G);
  }
  // zor gün: bugünün hedefi yarıya iner (seri bozulmasın); günde bir kez
  async function softToday() {
    const g = G[dayKey(Date.now())]; if (!g || g.soft) return;
    g.q = Math.ceil(g.q / 2); g.c = Math.ceil(g.c / 2); g.soft = true;
    await X.setMeta('goals', G);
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
    g.met = true; await X.setMeta('goals', G); return true;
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
  function tick() {
    const now = Date.now(), dt = Math.min(now - lastTick, STEP * 2); lastTick = now;
    if (hold || document.visibilityState !== 'visible') return;
    const cat = X.category(), lim = cat === 'o' ? IDLE : IDLE_RUN;
    if (now - lastAct > lim) return;
    const k = dayKey(now), u = U[k] || (U[k] = { q: 0, c: 0, o: 0 });
    u[cat] = num(u[cat], 0) + dt; dirty = true;
    if (now - flushT > 30000) flush();
  }
  async function flush() {
    if (!dirty || hold) return;
    dirty = false; flushT = Date.now();
    try { await X.setMeta('usage', U); } catch (e) { dirty = true; }
  }
  function startTimer() {
    ['pointerdown', 'keydown', 'wheel', 'touchstart', 'input', 'scroll'].forEach(ev => addEventListener(ev, poke, { passive: true, capture: true }));
    document.addEventListener('visibilitychange', () => { lastTick = Date.now(); if (document.hidden) flush(); else poke(); });
    addEventListener('pagehide', flush);
    setInterval(tick, STEP);
  }
  const usageOf = (k) => { const u = U[k] || {}; return { q: num(u.q, 0), c: num(u.c, 0), o: num(u.o, 0) }; };

  // ---------------------------------------------------------------------
  // yedek: dışa aktarma ve birleştirme (geri yükleme app.js'teki tek işlemle yazılır)
  // ---------------------------------------------------------------------
  const exportData = () => ({ goalPrefs: P, goals: G, usage: U, leechAck: A, exams: E });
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
    hold = true; // birleştirilen değerler yazılana kadar sayaç eski hali kaydetmesin
    return {
      meta: [{ key: 'goals', value: goals }, { key: 'usage', value: usage }, { key: 'leechAck', value: ack }, { key: 'goalPrefs', value: prefs }, { key: 'exams', value: exs }],
      commit() { G = goals; U = usage; A = ack; P = prefs; E = exs; hold = false; },
      abort() { hold = false; }
    };
  }
  // geri yüklemeyi geri alma: geri yüklemenin getirdiği günler/değerler kalkar; bugün ve sonradan yapılanlar korunur
  // prev: geri yüklemeden önceki exportData(), t: geri yükleme anı. Döner: yazılacak meta kayıtları + commit
  function prepareUndo(prev, t) {
    prev = obj(prev); const today = dayKey(Date.now()), pg = obj(prev.goals), pu = obj(prev.usage), pa = obj(prev.leechAck);
    const goals = {}; for (const [k, g] of Object.entries(G)) if (k in pg || k === today) goals[k] = k === today ? g : pg[k];
    const usage = {}; for (const [k, u] of Object.entries(U)) if (k === today) usage[k] = u; else if (k in pu) usage[k] = pu[k];
    const ack = {}; for (const [id, at] of Object.entries(A)) if (at > t) ack[id] = at; else if (id in pa) ack[id] = pa[id];
    const prefs = prev.goalPrefs ? cleanPrefs(prev.goalPrefs, P.since) : P;
    // denemeler: geri yüklemeden önceki liste + geri yüklemeden sonra girilenler
    const pe = cleanExams(prev.exams), exs = [...pe, ...E.filter(e => e.c > t && !pe.some(p => p.id === e.id))];
    hold = true;
    return {
      meta: [{ key: 'goals', value: goals }, { key: 'usage', value: usage }, { key: 'leechAck', value: ack }, { key: 'goalPrefs', value: prefs }, { key: 'exams', value: exs }],
      commit() { G = goals; U = usage; A = ack; P = prefs; E = exs; hold = false; },
      abort() { hold = false; }
    };
  }
  async function wipe() { G = {}; U = {}; A = {}; E = []; P = cleanPrefs({ q: P.q, c: P.c, leech: P.leech }, dayStart(Date.now())); await X.setMeta('goalPrefs', P); }

  window.Daily = {
    dayStart, dayKey, init, reload: load,
    prefs: () => ({ ...P }), setPrefs, ensureToday, softToday, today: () => G[dayKey(Date.now())] || null,
    streak, markMet, cardsPiling, lastDays,
    failStreak, needsStudy, ackStudy,
    usageOf, flush, exportData, prepareRestore, prepareUndo, wipe,
    SECTIONS, exams, addExam, delExam, examNet, examTotal
  };
})();
