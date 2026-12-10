/* Masa başı çalışma sayacı ve analizi.
   - Sayaç saate göre hesaplar (Date.now farkı): sekme arka planda kalsa, sayfa yenilense, uygulama kapanıp açılsa da süre kaybolmaz.
     Çalışan sayacın durumu bu cihazın meta deposunda 'timerRun' anahtarında (yedeğe girmez); bitince oturum Daily.saveSession ile kaydedilir.
   - Uzun süre haber alınamazsa (bilgisayar uyudu, sekme donduruldu) dönüşte sorulur: o süre çalışmaya sayılsın mı?
   - Analiz: Analiz sekmesindeki "Masa başı çalışma" paneli ve "Bu hafta ne yapmalı?" önerileri. Az veriyle karşılaştırma yapılmaz. */
(function () {
  'use strict';
  const DAY = 86400000, MIN = 60000;
  const RUN_KEY = 'timerRun', SET_KEY = 'timerSet';
  const GAP = 15 * MIN;          // bu kadar süre haber alınamazsa sorulur (arka plan sekmesi bile dakikada bir haber verir)
  const BEAT = 30000;            // çalışırken durum bu aralıkla kaydedilir
  const TUR = { soru: 'Soru çözme', konu: 'Konu çalışma', tekrar: 'Tekrar', deneme: 'Deneme' };
  const TUR_KISA = { soru: 'Soru', konu: 'Konu', tekrar: 'Tekrar', deneme: 'Deneme' };
  const counted = (s) => s.tur === 'soru' || s.tur === 'tekrar' || s.tur === 'deneme';

  let C = null;                  // app.js'ten gelen yardımcılar
  let R = null;                  // çalışan sayaç: { id, t0, ders, konu, kaynak, tur, segs: [[başla, bitti|null]], seen, remind }
  let SET = { last: [], muz: 1, brk: 0, tur: 'soru' };
  let lastBeat = 0, wake = null, gapOpen = false, baseTitle = document.title;

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad2 = (n) => String(n).padStart(2, '0');
  const fmtClock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? `${h}:${pad2(m)}:${pad2(s % 60)}` : `${pad2(m)}:${pad2(s % 60)}`; };
  const fmtDur = (ms) => { const m = Math.round(ms / MIN); return m < 60 ? `${m} dk` : `${Math.floor(m / 60)} sa${m % 60 ? ` ${m % 60} dk` : ''}`; };
  const fmtNet = (n) => Number(n.toFixed(2)).toLocaleString('tr-TR');
  const pct = (a, b) => (b ? Math.round(a / b * 100) : null);
  const net = (d, y) => d - y / 4;
  const hhmm = (t) => new Date(t).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
  const dateShort = (t) => new Date(t).toLocaleDateString('tr-TR', { day: 'numeric', month: 'short' });
  const device = () => (matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 1 ? 'tablet' : 'pc');
  const label = (o) => [o.ders, o.konu].filter(Boolean).join(' · ') || 'Ders seçilmedi';

  // ---------------------------------------------------------------------
  // sayaç durumu
  // ---------------------------------------------------------------------
  const activeMs = (r, now = Date.now()) => (r ? r.segs.reduce((t, [a, b]) => t + Math.max(0, (b ?? now) - a), 0) : 0);
  const isPaused = () => !!R && R.segs.length > 0 && R.segs[R.segs.length - 1][1] != null;
  // gün sınırını (04:00) geçen oturum: süresi günlere bölünür. Kayıtlı oturumda aralar saklanmadığı için
  // çalışılan süre, oturumun o güne düşen saat payı oranında dağıtılır; çalışan sayaçta parçalar kesin bilinir.
  const msIn = (s, a, b) => {
    const t1 = Math.max(s.t0, s.t1 || s.t0);
    if (t1 <= s.t0) return s.t0 >= a && s.t0 < b ? s.ms : 0;
    const ov = Math.min(b, t1) - Math.max(a, s.t0);
    return ov > 0 ? s.ms * ov / (t1 - s.t0) : 0;
  };
  const activeIn = (r, a, b, now = Date.now()) => (r ? r.segs.reduce((t, [x, y]) => t + Math.max(0, Math.min(b, y ?? now) - Math.max(a, x)), 0) : 0);
  const breakMs = (r, now = Date.now()) =>(r ? Math.max(0, now - r.t0 - activeMs(r, now)) : 0);
  let rev = 0; // bu sekmedeki kullanıcı işlemi sayacı (duraklat/devam/başlat)
  async function saveRun() { rev++; R.seen = Date.now(); lastBeat = R.seen; await C.setMeta(RUN_KEY, R); }
  // kendiliğinden kayıt (her 30 sn, sekme gizlenince, kapanırken): başka sekme bu oturumu bitirdiyse ya da sildiyse
  // eski hali geri yazma, buradaki sayacı da kapat
  async function beat() {
    if (!R) return;
    const id = R.id, rv = rev, remind = R.remind || 0; lastBeat = Date.now();
    // tek işlemde: kayıtlı hal okunur, yalnız "haber verdim" anı (ve mola sayacı) yazılır; duraklat/devam ezilmez
    const cur = await C.updateMeta(RUN_KEY, (v) => {
      const c = cleanRun(v); if (!c || c.id !== id) return [undefined, c];
      c.seen = Date.now(); c.remind = Math.max(c.remind || 0, remind); return [c, c];
    });
    if (!R || R.id !== id) return;
    if (!cur || cur.id !== id) { R = null; unlockScreen(); document.title = baseTitle; render(); return; }
    if (rev !== rv) return; // bu arada burada duraklat/devam yapıldı: bellekteki hal daha yeni
    const pausedBefore = isPaused();
    R = cur;
    if (isPaused() !== pausedBefore) render();
  }
  async function saveSet() { await C.setMeta(SET_KEY, SET); }
  function cleanRun(r) {
    if (!r || typeof r !== 'object' || !Array.isArray(r.segs) || !r.segs.length || typeof r.t0 !== 'number') return null;
    const segs = r.segs.filter(s => Array.isArray(s) && typeof s[0] === 'number').map(([a, b]) => [a, typeof b === 'number' ? b : null]);
    if (!segs.length) return null;
    return { id: String(r.id || ''), t0: r.t0, ders: r.ders || '', konu: r.konu || '', kaynak: r.kaynak || '', tur: TUR[r.tur] ? r.tur : 'soru', segs, seen: typeof r.seen === 'number' ? r.seen : Date.now(), remind: r.remind || 0 };
  }

  async function start(o) {
    if (R) return;
    const now = Date.now();
    R = { id: 'w' + now.toString(36) + Math.random().toString(36).slice(2, 7), t0: now, ders: o.ders, konu: o.konu || '', kaynak: o.kaynak || '', tur: o.tur, segs: [[now, null]], seen: now, remind: 0 };
    // son kullanılanlar: tek dokunuşla yeniden başlatmak için
    const key = (x) => [x.ders, x.konu, x.kaynak, x.tur].join('|');
    SET.last = [{ ders: o.ders, konu: o.konu || '', kaynak: o.kaynak || '', tur: o.tur }, ...SET.last.filter(x => key(x) !== key(o))].slice(0, 4);
    SET.tur = o.tur;
    await Promise.all([saveRun(), saveSet()]);
    lockScreen(); render();
  }
  async function pause() {
    if (!R || isPaused()) return;
    R.segs[R.segs.length - 1][1] = Date.now(); await saveRun(); unlockScreen(); render();
  }
  async function resume() {
    if (!R || !isPaused()) return;
    R.segs.push([Date.now(), null]); await saveRun(); lockScreen(); render();
  }
  async function clearRun() { R = null; await C.setMeta(RUN_KEY, null); unlockScreen(); document.title = baseTitle; render(); }

  // uzun süre haber alınamadıysa (uyku, kapanan sekme): o süreyi şimdilik ara say, kullanıcıya sor
  function checkGap() {
    if (!R || isPaused() || gapOpen || $('#tm-form')) return; // bitiş formu açıkken sorma: süre formda zaten düzeltilebilir
    const now = Date.now(), seen = R.seen;
    if (now - seen < GAP) return;
    gapOpen = true;
    const last = R.segs[R.segs.length - 1]; last[1] = seen; R.segs.push([now, null]);
    saveRun();
    const gap = now - seen;
    C.openModal(`<h2>Sayaç bir süre senden haber alamadı</h2>
      <p class="muted"><b>${hhmm(seen)}</b> ile <b>${hhmm(now)}</b> arası (${fmtDur(gap)}) sayaçtan ses çıkmadı. Bilgisayar uykuya geçmiş ya da sekme kapanmış olabilir.</p>
      <p>Bu sürede ders çalışıyor muydun?</p>
      <div class="actions modal-actions"><button class="btn ghost" id="gap-no">Hayır, ara say</button><button class="btn primary" id="gap-yes">Evet, çalışmaya say</button></div>`, 'narrow locked');
    $('#gap-yes').onclick = async () => {
      gapOpen = false;
      if (R) { R.segs.splice(R.segs.length - 1, 0, [seen, now]); await saveRun(); }
      C.closeModal(); render(); C.toast(`${fmtDur(gap)} çalışmaya eklendi.`);
    };
    $('#gap-no').onclick = () => { gapOpen = false; C.closeModal(); render(); C.toast('O süre ara sayıldı.'); };
  }

  // ekran kapanıp bilgisayar uykuya geçmesin (destekleyen tarayıcıda; desteklemezse sessizce geçer)
  async function lockScreen() {
    if (!R || isPaused() || document.hidden || !('wakeLock' in navigator) || wake) return;
    try { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); } catch (e) { wake = null; }
  }
  function unlockScreen() { if (wake) { wake.release().catch(() => {}); wake = null; } }

  // her saniye: saat, sekme başlığı, mola hatırlatması; 30 sn'de bir durum kaydı
  function tick() {
    if (!R) return;
    const now = Date.now();
    if (!isPaused() && now - R.seen >= GAP) return checkGap();
    const ms = activeMs(R, now), paused = isPaused();
    const clock = fmtClock(ms);
    document.title = `${paused ? '⏸' : '⏱'} ${clock} · ${R.ders || 'Çalışma'}`;
    const el = $('#tm-clock'); if (el && el.textContent !== clock) el.textContent = clock;
    const pill = $('#tm-pill b'); if (pill) pill.textContent = clock;
    if (!paused && SET.brk) {
      const k = Math.floor(ms / (SET.brk * MIN));
      if (k > (R.remind || 0)) { R.remind = k; beat(); showBreak(ms); }
    }
    if (!paused && now - lastBeat >= BEAT) beat();
    if ($('#tm-info') && !$('#tm-run').classList.contains('hidden')) $('#tm-info').textContent = infoLine(now);
  }
  const infoLine = (now) => {
    const ds = Daily.dayStart(now), g = Daily.prefs().m, td = todayMs() + activeIn(R, ds, ds + DAY, now); // bugün: kaydedilenler + bu oturumun bugüne düşen kısmı
    return `Başlangıç ${hhmm(R.t0)}${breakMs(R, now) >= MIN ? ` · ara ${fmtDur(breakMs(R, now))}` : ''}${isPaused() ? ' · duraklatıldı' : ''} · bugün ${fmtDur(td)}${g ? ` / ${fmtDur(g * MIN)}` : ''}`;
  };
  function showBreak(ms) {
    const b = $('#tm-break'); if (!b) return;
    b.innerHTML = `<span>${fmtDur(ms)} oldu. 5–10 dakikalık bir ara iyi gelir: kalk, su iç, gözlerini dinlendir.</span><button class="btn soft sm" id="tm-break-go">Araya çık</button>`;
    b.classList.remove('hidden');
    $('#tm-break-go').onclick = () => { b.classList.add('hidden'); pause(); };
  }

  // ---------------------------------------------------------------------
  // ekran
  // ---------------------------------------------------------------------
  function render() {
    if (!C) return;
    const run = !!R;
    $('#tm-setup').classList.toggle('hidden', run);
    $('#tm-run').classList.toggle('hidden', !run);
    $('#tm-pill').classList.toggle('hidden', !run);
    $('#tm-pill').classList.toggle('paused', run && isPaused());
    if (run) {
      $('#tm-what').textContent = `${label(R)} · ${TUR[R.tur]}`;
      $('#tm-pause').innerHTML = isPaused() ? '<svg><use href="#i-play"/></svg>Devam et' : '<svg><use href="#i-pause"/></svg>Duraklat';
      $('#tm-run').classList.toggle('paused', isPaused());
      if (!SET.brk) $('#tm-break').classList.add('hidden');
      tick();
    } else {
      document.title = baseTitle;
      renderSetup();
    }
  }
  function renderSetup() {
    $$('#tm-tur button').forEach(b => b.classList.toggle('on', b.dataset.t === SET.tur));
    $('#tm-brk').value = String(SET.brk);
    const P = Daily.prefs(); $('#tm-goal').value = String(P.m);
    // formda zaten seçili olanla aynı kısayol gösterilmez (iki ayrı "başlat" kafa karıştırır)
    const cur = chosen(), same = (x) => x.ders === cur.ders && (x.konu || '') === (cur.konu || '') && (x.kaynak || '') === (cur.kaynak || '') && x.tur === cur.tur;
    const qs = SET.last.map((x, i) => [x, i]).filter(([x]) => !same(x));
    $('#tm-quick').innerHTML = qs.length ? `<span class="muted small">Hızlı başlat:</span>` + qs.map(([x, i]) =>
      `<button class="chip tm-q" data-q="${i}"><svg><use href="#i-play"/></svg>${esc(label(x))} · ${TUR_KISA[x.tur]}</button>`).join('') : '';
    renderToday();
    if (window.Transfer) Transfer.renderPanel();
  }
  function renderToday() {
    const now = Date.now(), ds = Daily.dayStart(now), xs = Daily.sessions().filter(s => s.t0 >= ds);
    const ms = todayMs(), q = xs.filter(counted), n = q.reduce((t, s) => t + s.n, 0), d = q.reduce((t, s) => t + s.d, 0), y = q.reduce((t, s) => t + s.y, 0);
    const P = Daily.prefs(), goal = P.m * MIN;
    const tile = (v, k) => `<div class="tile"><div class="v">${v}</div><div class="k">${k}</div></div>`;
    $('#tm-today').innerHTML = `<h2>Bugün</h2>
      <div class="tiles compact-tiles">${tile(fmtDur(ms), 'Masa başı süre')}${tile(n, 'Soru')}${tile(n ? fmtNet(net(d, y)) : '–', 'Net')}${tile(d + y ? '%' + pct(d, d + y) : '–', 'Doğruluk')}</div>
      ${goal ? `<div class="tm-goal"><div class="bar good"><i style="width:${Math.min(100, ms / goal * 100)}%"></i></div><span>${fmtDur(ms)} / ${fmtDur(goal)} hedef${ms >= goal ? ' · tamam' : ''}</span></div>` : ''}
      ${xs.length ? `<div class="tm-list">${xs.slice().reverse().map(rowHtml).join('')}</div>` : '<p class="muted">Bugün henüz oturum yok. Dersini seçip Başlat\'a bas.</p>'}`;
  }
  const rowHtml = (s) => `<div class="tm-row"><span class="tm-r-t">${hhmm(s.t0)}</span><span class="tm-r-l"><b>${esc(label(s))}</b><small>${TUR[s.tur]}${s.dev === 'tablet' ? ' · iPad' : s.dev === 'pc' ? ' · bilgisayar' : ''}${s.not ? ' · ' + esc(s.not) : ''}</small></span>
    <span class="tm-r-v">${fmtDur(s.ms)}${counted(s) && s.n ? `<small>${s.n} soru · ${s.d}D ${s.y}Y · ${fmtNet(net(s.d, s.y))} net</small>` : ''}</span>
    <button class="btn ghost sm" data-tmdel="${esc(s.id)}" aria-label="Sil">Sil</button></div>`;

  function chosen() { return { ders: C.pickerValue('tm-ders'), konu: C.pickerValue('tm-konu'), kaynak: C.pickerValue('tm-kaynak'), tur: SET.tur }; }

  // ---------------------------------------------------------------------
  // bitiş / elle ekleme formu
  // ---------------------------------------------------------------------
  // o: { ders, konu, kaynak, tur, t0, ms } ; manual: sayaçsız ekleme (tarih/saat/süre girilir)
  function openFinish(o, manual) {
    const t1 = Date.now(), ms = manual ? 0 : activeMs(R, t1), sid = manual ? 'w' + t1.toString(36) + Math.random().toString(36).slice(2, 7) : R.id;
    const c = counted(o) && o.tur !== 'deneme';
    // Program görevinden başlatıldıysa kaydetmek görevi kendiliğinden bitirmez: kullanıcı seçer
    const task = !manual && window.Planner && Planner.linked ? Planner.linked(sid) : null;
    let bitti = false;
    const d = new Date(manual ? t1 - 60 * MIN : o.t0), iso = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    // 3 seçenek: kayıtta 1 / 3 / 5 (eski 1–5 kayıtları ve analiz eşikleri aynen çalışır)
    const scale = (id, txt, hint, names) => `<div class="tm-scale words" id="${id}"><span class="lab">${txt}</span><div class="seg tm-seg">${[1, 3, 5].map((v, i) => `<button type="button" data-v="${v}">${names[i]}</button>`).join('')}</div>${hint ? `<small>${hint}</small>` : ''}</div>`;
    C.openModal(`<form id="tm-form" autocomplete="off">
      <h2>${manual ? 'Sayaçsız oturum ekle' : 'Oturumu bitir'}</h2>
      <p class="muted">${esc(label(o))} · ${TUR[o.tur]}</p>
      <div class="grid-2 tm-when">
        ${manual ? `<label class="field">Tarih <input type="date" id="tf-date" value="${iso}"></label><label class="field">Başlangıç <input type="time" id="tf-time" value="${pad2(d.getHours())}:${pad2(d.getMinutes())}"></label>` : ''}
        <label class="field">Çalışılan süre (dk) <input type="number" inputmode="numeric" id="tf-min" min="1" max="960" value="${manual ? '' : Math.max(1, Math.round(ms / MIN))}" ${manual ? 'required' : ''}></label>
      </div>
      ${c ? `<div class="tm-nums">
        <label class="field">Soru sayısı <input type="number" inputmode="numeric" id="tf-n" min="0" max="999"></label>
        <label class="field">Doğru <input type="number" inputmode="numeric" id="tf-d" min="0" max="999"></label>
        <label class="field">Yanlış <input type="number" inputmode="numeric" id="tf-y" min="0" max="999"></label>
      </div><p class="tm-calc muted" id="tf-calc">Boş ve net kendiliğinden hesaplanır (4 yanlış 1 doğruyu götürür).</p>` : ''}
      ${o.tur === 'deneme' ? `<p class="muted">Deneme netlerini bölüm bölüm girmek için kaydettikten sonra deneme formu açılır.</p>` : ''}
      <details class="tm-more" open><summary>Nasıl geçti? <small>isteğe bağlı, atlayabilirsin</small></summary>
        ${scale('tf-odak', 'Odak', '', ['Dağınık', 'Orta', 'İyi'])}
        ${scale('tf-tin', 'Tinnitus', 'çalışırken ne kadar rahatsız etti?', ['Düşük', 'Orta', 'Yüksek'])}
        <div class="tm-scale"><span class="lab">Müzik</span><div class="seg tm-seg" id="tf-muz"><button type="button" data-v="1" class="${SET.muz === 1 ? 'on' : ''}">Açıktı</button><button type="button" data-v="0" class="${SET.muz === 0 ? 'on' : ''}">Kapalıydı</button></div></div>
        <label class="field">Not <input id="tf-not" maxlength="160" placeholder="ör. türev çok zorladı"></label>
      </details>
      ${task ? `<p class="muted small">Program görevi: <b>${esc(task)}</b>. Ara verip sonra devam edeceksen <b>Yarım kaldı</b> de; görev açık kalır.</p>` : ''}
      <div class="actions modal-actions">${manual ? '<button type="button" class="btn ghost" data-close>Vazgeç</button>' : '<button type="button" class="btn ghost" id="tf-back">Sayaca dön</button>'}${task
        ? '<button type="submit" class="btn soft" id="tf-half">Yarım kaldı</button><button type="submit" class="btn primary" id="tf-ok">Görev bitti</button>'
        : '<button type="submit" class="btn primary" id="tf-ok">Kaydet</button>'}</div>
    </form>`, 'narrow locked');
    if (task) { $('#tf-half').onclick = () => { bitti = false; }; $('#tf-ok').onclick = () => { bitti = true; }; }
    const lock = (v) => $$('#tm-form [type=submit]').forEach(b => { b.disabled = v; });
    const val = (id) => { const e = $('#' + id); return e && e.value !== '' ? Math.max(0, parseInt(e.value, 10) || 0) : null; };
    const pick = { odak: 0, tin: 0, muz: SET.muz };
    $$('.tm-seg', $('#tm-form')).forEach(sg => sg.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b) return;
      const k = sg.id === 'tf-muz' ? 'muz' : sg.closest('.tm-scale').id === 'tf-odak' ? 'odak' : 'tin', v = +b.dataset.v;
      const off = k !== 'muz' && pick[k] === v; // aynı puana ikinci dokunuş seçimi kaldırır
      pick[k] = off ? 0 : v;
      $$('button', sg).forEach(x => x.classList.toggle('on', !off && +x.dataset.v === v));
    }));
    const calc = () => {
      if (!c) return;
      const n = val('tf-n'), dd = val('tf-d') || 0, yy = val('tf-y') || 0, m = val('tf-min') || 0, N = n ?? dd + yy;
      const bad = n != null && dd + yy > n;
      $('#tf-calc').classList.toggle('bad-text', bad);
      $('#tf-calc').textContent = bad ? 'Doğru + yanlış, soru sayısını geçemez.' : dd + yy || N ? `Boş ${Math.max(0, N - dd - yy)} · net ${fmtNet(net(dd, yy))}${dd + yy ? ` · doğruluk %${pct(dd, dd + yy)}` : ''}${N && m ? ` · soru başına ${(m / N).toFixed(1).replace('.', ',')} dk` : ''}` : 'Boş ve net kendiliğinden hesaplanır (4 yanlış 1 doğruyu götürür).';
    };
    $('#tm-form').addEventListener('input', calc);
    if (matchMedia('(hover: hover)').matches) setTimeout(() => { const f = $('#tf-n') || $('#tf-min'); if (f) f.focus(); }, 50);
    if (!manual) $('#tf-back').onclick = () => C.closeModal();
    $('#tm-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const m = val('tf-min');
      if (!m || m > 960) return C.toast('Süreyi dakika olarak gir (1–960).');
      let n = c ? val('tf-n') : 0; const dd = c ? val('tf-d') || 0 : 0, yy = c ? val('tf-y') || 0 : 0;
      if (n == null) n = dd + yy;
      if (n > 999) return C.toast('Bir oturumda en fazla 999 soru girilebilir.');
      if (dd + yy > n) return C.toast('Doğru + yanlış, soru sayısını geçemez.');
      let t0 = o.t0, end = t1;
      if (manual) {
        const day = $('#tf-date').value, tm = $('#tf-time').value || '12:00';
        t0 = day ? new Date(`${day}T${tm}`).getTime() : t1 - m * MIN;
        if (!isFinite(t0)) return C.toast('Tarih ya da saat okunamadı.');
        if (t0 > t1) return C.toast('Gelecekteki bir zaman girilemez.');
        end = t0 + m * MIN;
      }
      lock(true);
      try {
        // kimlik form açılırken sabit: kayıt yarıda kalıp yeniden basılırsa aynı oturum güncellenir, çift kayıt olmaz
        const s = await Daily.saveSession({ id: sid, t0, t1: end, ms: m * MIN,
          ders: o.ders, konu: o.konu, kaynak: o.kaynak, tur: o.tur, n, d: dd, y: yy, odak: pick.odak, tin: pick.tin, muz: pick.muz,
          not: $('#tf-not').value, dev: device() });
        if (!manual && R && R.id === sid) { R = null; unlockScreen(); document.title = baseTitle; }
        // yalnız bu oturumun sayacı temizlenir (bu arada başka sekmede yeni sayaç başladıysa ona dokunulmaz)
        if (!manual) await C.updateMeta(RUN_KEY, (v) => [v && v.id === sid ? null : undefined]).catch(() => {});
        SET.muz = pick.muz; saveSet().catch(() => {});
        await C.markChanged(1).catch(() => {});
        C.closeModal(); render();
        // Program: sayaçla başlatılan görev "Görev bitti" seçildiyse tamamlanır, "Yarım kaldı" ise açık kalır
        dispatchEvent(new CustomEvent('tm:saved', { detail: { ...s, bitti: task ? bitti : undefined } }));
        C.toast(`Kaydedildi: ${fmtDur(s.ms)}${s.n ? ` · ${s.n} soru · ${fmtNet(net(s.d, s.y))} net` : ''}${task ? (bitti ? ' · görev bitti' : ' · görev yarım, Program\'dan devam edebilirsin') : ''}.`, 3500);
        if (o.tur === 'deneme') C.openExamForm();
        else if (s.y >= 3 && o.tur === 'soru') wrongHint(s);
      } catch (err) { console.error(err); lock(false); C.toast('Kaydedilemedi: ' + err.message); }
    });
  }
  // çok yanlış çıktıysa: yanlışları tekrar listesine ekleme hatırlatması
  function wrongHint(s) {
    const b = $('#tm-hint'); if (!b) return;
    b.innerHTML = `<span><b>${s.y} yanlış</b> çıktı. GoodNotes'ta pembe çerçeveyle işaretleyip PDF'i eklersen tekrar listene girer.</span><button class="btn soft sm" id="tm-hint-go">Soru Ekle'ye git</button><button class="btn ghost sm" id="tm-hint-x">Kapat</button>`;
    b.classList.remove('hidden');
    $('#tm-hint-go').onclick = () => { b.classList.add('hidden'); C.show('import'); };
    $('#tm-hint-x').onclick = () => b.classList.add('hidden');
  }

  // ---------------------------------------------------------------------
  // olaylar
  // ---------------------------------------------------------------------
  function bind() {
    $('#tm-start').addEventListener('click', () => {
      const o = chosen();
      if (!o.ders) return C.toast('Önce ders seç.');
      start(o);
    });
    $('#tm-quick').addEventListener('click', e => {
      const b = e.target.closest('[data-q]'); if (!b) return;
      const o = SET.last[+b.dataset.q]; if (!o) return;
      C.setPicker('tm-ders', o.ders); C.setPicker('tm-konu', o.konu); C.setPicker('tm-kaynak', o.kaynak);
      start(o);
    });
    $('#tm-tur').addEventListener('click', e => { const b = e.target.closest('[data-t]'); if (!b) return; SET.tur = b.dataset.t; saveSet(); renderSetup(); });
    $('#tm-brk').addEventListener('change', e => { SET.brk = +e.target.value; saveSet(); });
    $('#tm-goal').addEventListener('change', async e => { await Daily.setDeskGoal(+e.target.value); renderToday(); C.onChange(); });
    $('#tm-manual').addEventListener('click', () => {
      const o = chosen(); if (!o.ders) return C.toast('Önce ders seç.');
      openFinish(o, true);
    });
    $('#tm-pause').addEventListener('click', () => (isPaused() ? resume() : pause()));
    // Program görevi başka sekmede başlatılmış olabilir: bağlantı kayıttan okunsun ki "Yarım kaldı" seçeneği çıksın
    $('#tm-finish').addEventListener('click', () => { if (R) openFinish(R, false); });
    $('#tm-discard').addEventListener('click', async () => {
      if (!R) return;
      if (activeMs(R) > MIN && !confirm(`${fmtDur(activeMs(R))} süren oturum kaydedilmeden silinsin mi?`)) return;
      await clearRun(); C.toast('Oturum silindi.');
    });
    $('#tm-pill').addEventListener('click', () => C.show('timer'));
    document.addEventListener('click', async e => {
      const b = e.target.closest('[data-tmdel]'); if (!b) return;
      const s = Daily.sessionById(b.dataset.tmdel); if (!s) return;
      if (!confirm(`${dateShort(s.t0)} ${hhmm(s.t0)} · ${label(s)} (${fmtDur(s.ms)}) silinsin mi?`)) return;
      await Daily.delSession(s.id); await C.markChanged(1);
      render(); if ($('#view-stats').classList.contains('active')) C.renderStats();
    });
    // klavye (bilgisayar): boşluk = duraklat / devam
    document.addEventListener('keydown', e => {
      if (e.code !== 'Space' || !R || !$('#view-timer').classList.contains('active') || !$('#modal').classList.contains('hidden')) return;
      if (e.target.closest('input, textarea, select, button')) return;
      e.preventDefault(); isPaused() ? resume() : pause();
    });
    document.addEventListener('visibilitychange', async () => {
      if (document.hidden) { if (R && !isPaused()) beat(); return; }
      // başka sekmede/cihaz penceresinde değişmiş olabilir: kayıtlı hali oku
      const r = cleanRun(await C.getMeta(RUN_KEY, null));
      if (!gapOpen) { R = r; render(); }
      // Program görevi başka sekmede başlatılmış olabilir: bitiş formunda "Yarım kaldı" çıksın diye bağlantı kayıttan okunur
      if (window.Planner) Planner.refresh().catch(() => {});
      checkGap(); lockScreen();
    });
    addEventListener('pagehide', () => { if (R && !isPaused()) beat(); });
    setInterval(tick, 1000);
  }

  async function init(ctx) {
    C = ctx;
    const s = await C.getMeta(SET_KEY, null);
    if (s && typeof s === 'object') SET = { ...SET, ...s, last: Array.isArray(s.last) ? s.last.filter(x => x && x.ders) : [] };
    if (!TUR[SET.tur]) SET.tur = 'soru';
    R = cleanRun(await C.getMeta(RUN_KEY, null));
    if (R && Daily.sessionById(R.id)) { R = null; await C.setMeta(RUN_KEY, null); } // kaydedilmiş ama durumu temizlenememiş sayaç
    ['tm-ders', 'tm-konu', 'tm-kaynak'].forEach(id => C.setPicker(id, ''));
    if (SET.last[0]) { C.setPicker('tm-ders', SET.last[0].ders); C.setPicker('tm-konu', SET.last[0].konu); C.setPicker('tm-kaynak', SET.last[0].kaynak); }
    bind(); render();
    if (R) { checkGap(); lockScreen(); }
  }
  // bugün masa başı süre (plan kartı için)
  const todayMs = () => { const ds = Daily.dayStart(Date.now()); return Math.round(Daily.sessions().reduce((t, s) => t + msIn(s, ds, ds + DAY), 0)); };

  // =====================================================================
  // ANALİZ
  // =====================================================================
  const sum = (a, f) => a.reduce((t, x) => t + f(x), 0);
  // soru sayılan oturumların özeti
  function agg(xs) {
    const q = xs.filter(s => counted(s) && s.n > 0);
    const n = sum(q, s => s.n), d = sum(q, s => s.d), y = sum(q, s => s.y), qms = sum(q, s => s.ms);
    return { ms: sum(xs, s => s.ms), k: xs.length, qk: q.length, n, d, y, acc: d + y ? d / (d + y) : null, spq: n ? qms / n : null };
  }
  const accTxt = (a) => (a.acc == null ? '–' : '%' + Math.round(a.acc * 100));
  const spqTxt = (a) => (a.spq == null ? '–' : (a.spq / MIN).toFixed(1).replace('.', ',') + ' dk');
  const weekStart = (t) => { const ds = Daily.dayStart(t), wd = (new Date(ds).getDay() + 6) % 7; return Daily.dayStart(ds - wd * DAY + DAY / 2); };

  function statsHtml(ders) {
    const all = Daily.sessions().filter(s => !ders || s.ders === ders);
    if (!all.length) return `<p class="muted">Henüz masa başı oturum yok. <b>Sayaç</b> sekmesinde dersini seçip başlat; bitince soru sayını gir. Bilgisayarda tuttuklarını QR ile buraya alabilirsin.</p>`;
    const now = Date.now(), today = Daily.dayStart(now), d7 = today - 6 * DAY, d14 = today - 13 * DAY, d28 = today - 27 * DAY;
    const tile = (v, k) => `<div class="tile"><div class="v">${v}</div><div class="k">${k}</div></div>`;
    const dayMs = (t) => Math.round(all.reduce((x, s) => x + msIn(s, t, t + DAY), 0)); // 04:00'ı geçen oturum iki güne bölünür
    const a7 = { ...agg(all.filter(s => s.t0 >= d7)), ms: [0, 1, 2, 3, 4, 5, 6].reduce((x, i) => x + dayMs(today - i * DAY), 0) }, aT = { ...agg(all.filter(s => s.t0 >= today)), ms: dayMs(today) }, P = Daily.prefs();
    let h = `<div class="tiles compact-tiles">${tile(fmtDur(aT.ms), P.m ? `Bugün · hedef ${fmtDur(P.m * MIN)}` : 'Bugün')}${tile(fmtDur(a7.ms), 'Son 7 gün')}${tile(a7.n, 'Soru (7 gün)')}${tile(accTxt(a7), 'Doğruluk (7 gün)')}${tile(spqTxt(a7), 'Soru başına (7 gün)')}</div><!--WEAK-->`;

    // son 14 gün: günlük süre
    const days = []; for (let i = 13; i >= 0; i--) { const t = today - i * DAY; const xs = all.filter(s => s.t0 >= t && s.t0 < t + DAY); days.push({ t, a: { ...agg(xs), ms: dayMs(t) } }); }
    const max = Math.max(30 * MIN, P.m * MIN, ...days.map(x => x.a.ms)); // hedef varsa tavan hedef: çubuk dolu görünüp yanıltmasın
    h += `<h3 class="tm-h">Son 14 gün</h3><div class="tm-bars">${days.map((x, i) => `<div class="tb${i === 13 ? ' today' : ''}" title="${dateShort(x.t)}: ${fmtDur(x.a.ms)}${x.a.n ? ` · ${x.a.n} soru · ${accTxt(x.a)}` : ''}"><span class="n">${x.a.ms >= MIN ? (x.a.ms / 3600e3).toFixed(1).replace('.', ',') : ''}</span><div class="b" style="height:${Math.max(2, x.a.ms / max * 110)}px"></div><span class="l">${new Date(x.t).getDate()}</span></div>`).join('')}</div>
      <p class="muted small">Çubuktaki sayı saat. ${P.m ? `Günlük hedefin ${fmtDur(P.m * MIN)}.` : 'Günlük süre hedefini Sayaç ekranından açabilirsin.'}</p>`;

    // haftalar: süre + doğruluk
    const ws = []; for (let i = 7; i >= 0; i--) { const w = weekStart(now - i * 7 * DAY); ws.push({ w, a: agg(all.filter(s => weekStart(s.t0) === w)) }); }
    const firstW = ws.findIndex(x => x.a.k > 0), W = ws.slice(Math.max(0, Math.min(firstW, 5)));
    if (firstW >= 0 && W.length >= 2) {
      const wmax = Math.max(3600e3, ...W.map(x => x.a.ms));
      h += `<details class="tm-fold"><summary>Haftalık gidiş</summary><div class="tm-weeks">${W.map((x, i) => `<div class="tw${i === W.length - 1 ? ' now' : ''}"><span class="acc">${x.a.d + x.a.y >= 10 ? accTxt(x.a) : ''}</span><div class="b" style="height:${Math.max(2, x.a.ms / wmax * 100)}px"></div><span class="v">${x.a.ms ? fmtDur(x.a.ms) : '–'}</span><span class="l">${dateShort(x.w)}</span></div>`).join('')}</div>
        <p class="muted small">Üstteki yüzde o haftanın doğruluğu (en az 10 soru varsa), alttaki süre toplam çalışma.</p></details>`;
    }

    // ders tablosu (son 28 gün) + son 14 / önceki 14 gün doğruluk farkı
    const r28 = all.filter(s => s.t0 >= d28), byD = new Map();
    for (const s of r28) { const k = s.ders || '—'; (byD.get(k) || byD.set(k, []).get(k)).push(s); }
    if (byD.size) {
      const rows = [...byD.entries()].map(([k, xs]) => ({ k, a: agg(xs), a1: agg(xs.filter(s => s.t0 >= d14)), a0: agg(xs.filter(s => s.t0 < d14)) })).sort((p, q) => q.a.ms - p.a.ms);
      h += `<h3 class="tm-h">Ders ders (son 4 hafta)</h3><div class="table-wrap"><table class="topics"><thead><tr><th>Ders</th><th class="num">Süre</th><th class="num">Soru</th><th class="num">Doğruluk</th><th class="num">Net</th><th class="num">Soru başına</th><th class="num">Son 2 hafta</th></tr></thead><tbody>${rows.map(r => {
        const dd = r.a1.d + r.a1.y >= 20 && r.a0.d + r.a0.y >= 20 ? Math.round(r.a1.acc * 100) - Math.round(r.a0.acc * 100) : null;
        return `<tr><td><b>${esc(r.k)}</b></td><td class="num">${fmtDur(r.a.ms)}</td><td class="num">${r.a.n || '–'}</td>
          <td class="num"><b>${accTxt(r.a)}</b></td>
          <td class="num">${r.a.n ? fmtNet(net(r.a.d, r.a.y)) : '–'}</td><td class="num">${spqTxt(r.a)}</td>
          <td class="num"><span class="${dd >= 5 ? 'tm-chg good' : dd <= -5 ? 'tm-chg bad' : 'muted'}">${dd == null ? '–' : (dd > 0 ? '+' : dd < 0 ? '−' : '±') + Math.abs(dd) + ' puan'}</span></td></tr>`; }).join('')}</tbody></table></div>
        <p class="muted small">"Son 2 hafta": son 14 günün doğruluğu, önceki 14 güne göre (iki dönemde de en az 20 soru varsa).</p>`;
    }

    // saat dilimleri
    const r60 = all.filter(s => s.t0 >= today - 59 * DAY);
    const SLOT = [['Sabah', 4, 12], ['Öğlen', 12, 17], ['Akşam', 17, 22], ['Gece', 22, 28]];
    const slotOf = (t) => { const hr = new Date(t).getHours(), x = hr < 4 ? hr + 24 : hr; return SLOT.findIndex(([, a, b]) => x >= a && x < b); };
    const sl = SLOT.map(([n], i) => ({ n, a: agg(r60.filter(s => slotOf(s.t0) === i)) })).filter(x => x.a.k);
    if (sl.length >= 2) {
      const tot = sum(sl, x => x.a.ms) || 1, ok = sl.filter(x => x.a.d + x.a.y >= 30);
      const srt = ok.slice().sort((p, q) => q.a.acc - p.a.acc);
      const best = ok.length >= 2 && Math.round(srt[0].a.acc * 100) - Math.round(srt[srt.length - 1].a.acc * 100) >= 4 ? srt[0] : null;
      h += `<details class="tm-fold"><summary>Günün hangi saatinde?</summary><div class="tm-slots">${sl.map(x => `<div class="tm-slot${best && best.n === x.n ? ' best' : ''}"><b>${x.n}</b><span>${fmtDur(x.a.ms)} <small>(sürenin %${Math.round(x.a.ms / tot * 100)}'i)</small></span><small>${x.a.d + x.a.y >= 30 ? `Doğruluk ${accTxt(x.a)}<br>Hız <span class="nw">${spqTxt(x.a)}/soru</span>` : 'doğruluk için az soru'}</small></div>`).join('')}</div>
        ${best ? `<p class="muted small">Son 60 günde en yüksek doğruluk <b>${best.n.toLowerCase()}</b> saatlerinde. Zor konuları bu saatlere koymayı dene.</p>` : ok.length >= 2 ? '<p class="muted small">Saat dilimleri arasında doğrulukta belirgin fark yok.</p>' : '<p class="muted small">Saat karşılaştırması için her dilimde en az 30 soru gerekir.</p>'}</details>`;
    }

    // ilişkiler: müzik, odak, tinnitus, oturum uzunluğu (yeterli veri yoksa söylenir, yorum yapılmaz)
    h += `<details class="tm-fold"><summary>Neyin işine yaradığını gör</summary>${compareHtml(r60)}</details>`;

    // zayıf konular
    const byK = new Map();
    for (const s of r28.filter(s => counted(s) && s.konu && s.d + s.y > 0)) { const k = s.ders + '|' + s.konu; const g = byK.get(k) || { ders: s.ders, konu: s.konu, d: 0, y: 0 }; g.d += s.d; g.y += s.y; byK.set(k, g); }
    const weak = [...byK.values()].filter(g => g.d + g.y >= 15).sort((p, q) => q.y / (q.d + q.y) - p.y / (p.d + p.y)).slice(0, 5).filter(g => g.y / (g.d + g.y) >= 0.15);
    // en somut iş listesi: özetin hemen altına
    if (weak.length) h = h.replace('<!--WEAK-->', () => `<h3 class="tm-h">Öncelikli konular: en çok yanlış çıkanlar (son 4 hafta)</h3><div class="tm-weak">${weak.map(g => `<div class="tm-wk"><span><b>${esc(g.konu)}</b> <small>${esc(g.ders)}</small></span><span>${g.d + g.y} soruda <b class="bad-text">${g.y} yanlış</b> (%${pct(g.y, g.d + g.y)})</span></div>`).join('')}</div>
      <p class="muted small">Bu konuların yanlışlarını GoodNotes'ta işaretleyip <b>Soru Ekle</b>'den eklersen tekrar planına girer. <button class="btn soft sm" data-tmgo="import">Soru Ekle'ye git</button></p>`);

    // son oturumlar
    h += `<details class="ex-all"><summary>Tüm oturumlar (${all.length})</summary><div class="tm-list">${all.slice(-60).reverse().map(s => `<div class="tm-row"><span class="tm-r-t">${dateShort(s.t0)}<br>${hhmm(s.t0)}</span>${rowHtml(s).replace(/^<div class="tm-row"><span class="tm-r-t">[^<]*<\/span>/, '')}`).join('')}</div></details>`;
    return h;
  }
  function compareHtml(xs) {
    const q = xs.filter(s => counted(s) && s.d + s.y > 0);
    const MINK = 4, MINQ = 40; // her grupta en az 4 oturum ve 40 soru
    const ok = (a) => a.qk >= MINK && a.d + a.y >= MINQ;
    const need = (a) => `${Math.min(a.qk, MINK)}/${MINK} oturum, ${Math.min(a.d + a.y, MINQ)}/${MINQ} soru`;
    const tests = [
      { t: 'Müzik', a: ['açıkken', q.filter(s => s.muz === 1)], b: ['kapalıyken', q.filter(s => s.muz === 0)] },
      { t: 'Odak', a: ['iyi olduğunda', q.filter(s => s.odak >= 4)], b: ['dağınık olduğunda', q.filter(s => s.odak && s.odak <= 2)] },
      { t: 'Tinnitus', a: ['düşükken', q.filter(s => s.tin && s.tin <= 2)], b: ['yüksekken', q.filter(s => s.tin >= 4)] },
      { t: 'Oturum uzunluğu', a: ['1 saatten kısa oturumlarda', q.filter(s => s.ms < 60 * MIN)], b: ['1,5 saati geçen oturumlarda', q.filter(s => s.ms >= 90 * MIN)] }
    ];
    const out = [], wait = [];
    for (const x of tests) {
      const A = agg(x.a[1]), B = agg(x.b[1]);
      if (!ok(A) || !ok(B)) { wait.push(`<b>${x.t}</b>: ${x.a[0]} ${need(A)} · ${x.b[0]} ${need(B)}`); continue; }
      const diff = Math.round(A.acc * 100) - Math.round(B.acc * 100), sp = A.spq && B.spq ? (B.spq - A.spq) / B.spq : 0;
      const verdict = Math.abs(diff) < 5 ? 'Doğrulukta belirgin fark yok.' : diff > 0 ? `${x.a[0][0].toLocaleUpperCase('tr') + x.a[0].slice(1)} <b>${Math.abs(diff)} puan</b> daha doğru çözüyorsun.` : `${x.b[0][0].toLocaleUpperCase('tr') + x.b[0].slice(1)} <b>${Math.abs(diff)} puan</b> daha doğru çözüyorsun.`;
      out.push(`<div class="wk ${Math.abs(diff) < 5 ? 'info' : 'star'}"><p><b>${x.t}:</b> ${x.a[0]} doğruluk ${accTxt(A)} (${spqTxt(A)}/soru), ${x.b[0]} ${accTxt(B)} (${spqTxt(B)}/soru). ${verdict}${Math.abs(sp) >= 0.15 ? ` Hızda da %${Math.round(Math.abs(sp) * 100)} fark var.` : ''}</p></div>`);
    }
    return (out.join('') || '') + (out.length ? '<p class="muted small">Bunlar son 60 günün karşılaştırması; birlikte görülen şeyler, kesin neden değil. Veri arttıkça netleşir.</p>' : '')
      + (wait.length ? `<details class="tm-wait"${out.length ? '' : ' open'}><summary>${out.length ? 'Henüz verisi yetmeyenler' : 'Karşılaştırmalar için biraz daha veri gerekiyor'}</summary><p class="muted small">Bitiş formunda odak, tinnitus ve müziği işaretledikçe dolar. Her iki tarafta da en az ${MINK} oturum ve ${MINQ} soru gerekir:</p><ul class="muted small">${wait.map(w => `<li>${w}</li>`).join('')}</ul></details>` : '');
  }

  // "Bu hafta ne yapmalı?" için masa başı önerileri
  function weeklyTips(ders) {
    const all = Daily.sessions().filter(s => !ders || s.ders === ders), tips = [];
    if (!all.length) return tips;
    const now = Date.now(), today = Daily.dayStart(now), d7 = today - 6 * DAY, d14 = today - 13 * DAY, d28 = today - 27 * DAY;
    const w1 = agg(all.filter(s => s.t0 >= d7)), w0 = agg(all.filter(s => s.t0 >= d14 && s.t0 < d7));
    if (w1.k) {
      const cmp = w0.k ? ` Önceki 7 gün: ${fmtDur(w0.ms)}${w0.d + w0.y >= 20 && w1.d + w1.y >= 20 ? `, doğruluk %${Math.round(w0.acc * 100)}` : ''}.` : '';
      tips.push({ cls: 'info', html: `Son 7 günde masa başı <b>${fmtDur(w1.ms)}</b> çalıştın${w1.n ? `, <b>${w1.n}</b> soru çözdün${w1.d + w1.y >= 20 ? ` (doğruluk ${accTxt(w1)})` : ''}` : ''}.${cmp}` });
    } else if (w0.k) tips.push({ cls: 'bad', html: `Son 7 günde sayaçla oturum yok (önceki hafta ${fmtDur(w0.ms)}). Kısa da olsa bir oturumla başla: 25 dakika yeter.` });
    if (!ders) {
      // ihmal edilen ders: son 4 haftada en az 2 oturum, son 7 günde hiç
      const old = new Map(); all.filter(s => s.t0 >= d28 && s.t0 < d7 && s.ders).forEach(s => old.set(s.ders, (old.get(s.ders) || 0) + s.ms));
      const recent = new Set(all.filter(s => s.t0 >= d7).map(s => s.ders));
      const cnt = (d) => all.filter(s => s.ders === d && s.t0 >= d28).length;
      const left = [...old.entries()].filter(([d]) => !recent.has(d) && cnt(d) >= 2).sort((p, q) => q[1] - p[1]).slice(0, 2);
      if (left.length && w1.k) tips.push({ cls: 'bad', html: `Son 7 günde <b>${left.map(([d]) => esc(d)).join('</b> ve <b>')}</b> için hiç oturum yok (önceki haftalarda ${left.map(([, m]) => fmtDur(m)).join(', ')}). Unutma eğrisi başlamadan bu hafta en az bir oturum koy.` });
    }
    // doğruluğu düşen ders
    const byD = new Map(); all.filter(s => s.t0 >= d28).forEach(s => (byD.get(s.ders) || byD.set(s.ders, []).get(s.ders)).push(s));
    const drop = [...byD.entries()].map(([d, xs]) => ({ d, a1: agg(xs.filter(s => s.t0 >= d7)), a0: agg(xs.filter(s => s.t0 < d7)) }))
      .filter(r => r.a1.d + r.a1.y >= 20 && r.a0.d + r.a0.y >= 20 && r.a0.acc - r.a1.acc >= 0.08).sort((p, q) => (q.a0.acc - q.a1.acc) - (p.a0.acc - p.a1.acc))[0];
    if (drop) tips.push({ cls: 'star', html: `<b>${esc(drop.d)}</b> doğruluğun bu hafta ${accTxt(drop.a1)} (önceki 3 hafta ${accTxt(drop.a0)}). Hızı değil doğruluğu hedefle: her sorunun sonunda işlemi bir kez kontrol et, yanlışlarını tekrar listesine ekle.` });
    // uzun oturumlarda düşüş
    const r = all.filter(s => s.t0 >= d28 && counted(s) && s.d + s.y > 0), L = agg(r.filter(s => s.ms >= 100 * MIN)), S = agg(r.filter(s => s.ms < 60 * MIN));
    if (L.qk >= 3 && S.qk >= 3 && L.d + L.y >= 40 && S.d + S.y >= 40 && S.acc - L.acc >= 0.06) tips.push({ cls: 'info', html: `1 saat 40 dakikayı geçen oturumlarında doğruluğun ${accTxt(L)}, kısa oturumlarda ${accTxt(S)}. Sayaç ekranında <b>mola hatırlatıcısını</b> 50 dakikaya kur.` });
    return tips;
  }

  // "Tüm verileri sil": çalışan sayaç ve hızlı başlat listesi de gider
  async function wipe() { R = null; unlockScreen(); document.title = baseTitle; SET = { last: [], muz: 1, brk: 0, tur: 'soru' }; await C.setMeta(RUN_KEY, null); await saveSet(); render(); }
  window.Timer = { init, render, wipe, start, runId: () => (R ? R.id : ''), running: () => !!R, todayMs, statsHtml, weeklyTips, fmtDur, TUR, label };
})();
