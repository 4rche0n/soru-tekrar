/* FSRS-6 aralıklı tekrar zamanlayıcısı.
   Resmî py-fsrs 6.3.3 (open-spaced-repetition) Scheduler.review_card'ın birebir JavaScript karşılığı;
   testler/fsrs-ref/karsilastir.* ile referansa karşı doğrulanır.
   Kart durumu: { st: 1 öğrenme | 2 tekrar | 3 yeniden öğrenme, step, s: kalıcılık (gün), d: zorluk (1–10), due, last } (zamanlar ms).
   Not: tek fark isteğe bağlı `dayAlign`: tekrar durumundaki kart, aralık bittiği günün başında (gece 04:00) açılır
   ve geçen süre takvim günü farkıyla sayılır (dayAlign verilmezse py-fsrs ile birebir aynı). */
(function (root) {
  'use strict';
  const W = [0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542];
  const S_MIN = 0.001, D_MIN = 1, D_MAX = 10, MIN = 60000, DAY = 86400000;
  const AGAIN = 1, HARD = 2, GOOD = 3, EASY = 4;
  const LEARNING = 1, REVIEW = 2, RELEARNING = 3;
  const FUZZ = [{ start: 2.5, end: 7, factor: 0.15 }, { start: 7, end: 20, factor: 0.1 }, { start: 20, end: Infinity, factor: 0.05 }];

  function create(opts = {}) {
    const w = opts.w || W;
    const retention = opts.retention ?? 0.9;
    const learning = opts.learning || [1 * MIN, 10 * MIN];
    const relearning = opts.relearning || [10 * MIN];
    const maxIvl = opts.maxIvl ?? 36500;
    const fuzz = opts.fuzz ?? true;
    const rng = opts.rng || Math.random;
    const dayAlign = opts.dayAlign || null; // (t) => o günün başlangıcı (ms)
    const DECAY = -w[20], FACTOR = Math.pow(0.9, 1 / DECAY) - 1;

    const clampD = (d) => Math.min(Math.max(d, D_MIN), D_MAX);
    const clampS = (s) => Math.max(s, S_MIN);
    const initS = (g) => clampS(w[g - 1]);
    const initD = (g, clamp) => { const d = w[4] - Math.exp(w[5] * (g - 1)) + 1; return clamp ? clampD(d) : d; };
    // Python timedelta.days: aşağı yuvarlanmış tam gün
    const wholeDays = (ms) => Math.floor(ms / DAY);
    // geçen gün: dayAlign varsa takvim günü farkı (Anki gibi: 23:00'te bakılıp ertesi sabah açılan kart 1 gün sayılır)
    const elapsed = (now, last) => dayAlign ? Math.round((dayAlign(now) - dayAlign(last)) / DAY) : wholeDays(now - last);
    const retrievability = (c, now) => {
      if (c.last == null || c.s == null) return 0;
      const t = Math.max(0, elapsed(now, c.last));
      return Math.pow(1 + FACTOR * t / c.s, DECAY);
    };
    const pyRound = (x) => { // Python round(): yarımlarda çifte yuvarlar
      const f = Math.floor(x), r = x - f;
      if (r > 0.5) return f + 1; if (r < 0.5) return f;
      return f % 2 === 0 ? f : f + 1;
    };
    const nextInterval = (s) => Math.min(Math.max(pyRound((s / FACTOR) * (Math.pow(retention, 1 / DECAY) - 1)), 1), maxIvl);
    const shortTermS = (s, g) => {
      let inc = Math.exp(w[17] * (g - 3 + w[18])) * Math.pow(s, -w[19]);
      if (g >= HARD) inc = Math.max(inc, 1);
      return clampS(s * inc);
    };
    const nextD = (d, g) => {
      const delta = -(w[6] * (g - 3));
      const a2 = d + (10 - d) * delta / 9;
      return clampD(w[7] * initD(EASY, false) + (1 - w[7]) * a2);
    };
    const forgetS = (d, s, r) => Math.min(
      w[11] * Math.pow(d, -w[12]) * (Math.pow(s + 1, w[13]) - 1) * Math.exp((1 - r) * w[14]),
      s / Math.exp(w[17] * w[18]));
    const recallS = (d, s, r, g) => s * (1 + Math.exp(w[8]) * (11 - d) * Math.pow(s, -w[9]) *
      (Math.exp((1 - r) * w[10]) - 1) * (g === HARD ? w[15] : 1) * (g === EASY ? w[16] : 1));
    const nextS = (d, s, r, g) => clampS(g === AGAIN ? forgetS(d, s, r) : recallS(d, s, r, g));

    function fuzzDays(days) {
      if (days < 2.5) return days;
      let delta = 1;
      for (const f of FUZZ) delta += f.factor * Math.max(Math.min(days, f.end) - f.start, 0);
      let lo = pyRound(days - delta), hi = pyRound(days + delta);
      lo = Math.max(2, lo); hi = Math.min(hi, maxIvl); lo = Math.min(lo, hi);
      return Math.min(Math.floor(rng() * (hi - lo + 1) + lo), maxIvl);
    }

    // c: kart durumu (yeni kart için {} ya da null). g: 1–4. Yeni durum döner, c değişmez.
    function review(c, g, now = Date.now()) {
      if (![AGAIN, HARD, GOOD, EASY].includes(g)) throw new Error('Geçersiz puan: ' + g);
      c = { st: LEARNING, step: 0, s: null, d: null, due: now, last: null, ...(c || {}) };
      const since = c.last != null ? elapsed(now, c.last) : null;
      let ivlMs = null, ivlDays = null; // biri dolar: dakika adımı ya da gün aralığı
      const toReview = () => { c.st = REVIEW; c.step = null; ivlDays = nextInterval(c.s); };
      const steps = c.st === LEARNING ? learning : relearning;

      if (c.st === LEARNING || c.st === RELEARNING) {
        if (c.s == null || c.d == null) { c.s = initS(g); c.d = initD(g, true); }
        else if (since != null && since < 1) { c.s = shortTermS(c.s, g); c.d = nextD(c.d, g); }
        else { c.s = nextS(c.d, c.s, retrievability(c, now), g); c.d = nextD(c.d, g); }
        if (steps.length === 0 || (c.step >= steps.length && g >= HARD)) toReview();
        else if (g === AGAIN) { c.step = 0; ivlMs = steps[0]; }
        else if (g === HARD) {
          if (c.step === 0 && steps.length === 1) ivlMs = steps[0] * 1.5;
          else if (c.step === 0 && steps.length >= 2) ivlMs = (steps[0] + steps[1]) / 2;
          else ivlMs = steps[c.step];
        }
        else if (g === GOOD) { if (c.step + 1 === steps.length) toReview(); else { c.step += 1; ivlMs = steps[c.step]; } }
        else toReview();
      } else if (c.st === REVIEW) {
        c.s = since != null && since < 1 ? shortTermS(c.s, g) : nextS(c.d, c.s, retrievability(c, now), g);
        c.d = nextD(c.d, g);
        if (g === AGAIN && relearning.length) { c.st = RELEARNING; c.step = 0; ivlMs = relearning[0]; }
        else ivlDays = nextInterval(c.s);
      } else throw new Error('Bilinmeyen kart durumu: ' + c.st);

      if (ivlDays != null) {
        if (fuzz && c.st === REVIEW) ivlDays = fuzzDays(ivlDays);
        c.due = dayAlign ? dayAlign(now) + ivlDays * DAY : now + ivlDays * DAY;
        c.ivl = ivlDays;
      } else { c.due = now + ivlMs; c.ivl = 0; }
      c.last = now;
      return c;
    }
    // fuzz'suz tahmini aralık (düğmelerde "3 gün" gibi göstermek için)
    const noFuzz = fuzz ? create({ ...opts, fuzz: false }) : null;
    const preview = noFuzz ? noFuzz.review : review;
    return { review, preview, retrievability, nextInterval, W: w, AGAIN, HARD, GOOD, EASY, LEARNING, REVIEW, RELEARNING };
  }

  const api = { create, DEFAULT_W: W, AGAIN, HARD, GOOD, EASY, LEARNING, REVIEW, RELEARNING };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FSRS = api;
})(typeof window !== 'undefined' ? window : globalThis);
