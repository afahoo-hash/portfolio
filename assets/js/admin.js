/* لوحة التحرير: تعديل المحتوى وحفظه كمسودة على الجهاز، ثم نشره دفعة واحدة إلى GitHub */
(function () {
  'use strict';
  const { esc, uid, LIBS, loadScript, BLOCK_TYPES } = PF;
  const app = document.getElementById('app');
  const CFG_KEY = 'pf-github';
  const MAX_FILE_MB = 25;

  /* ===== أدوات عامة ===== */
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    kids.flat().forEach((c) => { if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c)); });
    return el;
  }
  const icon = (n) => h('i', { class: n });
  let toastTimer;
  function toast(msg, isErr) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.className = 'toast'), isErr ? 6000 : 3000);
  }
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const stable = (o) => JSON.stringify(o, null, 1);

  /* ===== التخزين المحلي للمسودة (IndexedDB) ===== */
  const idb = {
    db: null,
    open() {
      if (this.db) return Promise.resolve(this.db);
      return new Promise((res, rej) => {
        const r = indexedDB.open('pf-editor', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => { this.db = r.result; res(this.db); };
        r.onerror = () => rej(r.error);
      });
    },
    async get(k) {
      const db = await this.open();
      return new Promise((res, rej) => { const r = db.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    },
    async set(k, v) {
      const db = await this.open();
      return new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); });
    },
    async del(k) {
      const db = await this.open();
      return new Promise((res) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k); t.oncomplete = res; });
    }
  };

  /* ===== الحالة ===== */
  const st = {
    gh: null,
    cfg: null,
    remote: { sha: null, index: null, text: {} }, // النسخة المنشورة (نص JSON لكل ملف)
    draft: { index: null, p: {}, deleted: [] },    // المسودة
    files: {},                                     // ملفات جديدة لم تُنشر: المسار ← Blob
    urls: {},                                      // المسار ← رابط مؤقت للمعاينة
    slug: null,
    pageId: null,
    view: 'page'
  };
  const D = () => st.draft.p[st.slug];

  let saveTimer;
  function changed(rerender) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveDraft, 400);
    updateCounter();
    if (rerender) render();
  }
  async function saveDraft() {
    const key = draftKey();
    // base: نص المحتوى المنشور الذي بُنيت عليه هذه التعديلات (لاكتشاف أي تعديل على المحتوى نفسه من مكان آخر)
    await idb.set(key, { draft: st.draft, files: st.files, base: baseTexts(), baseSha: st.remote.sha, savedAt: Date.now() });
  }
  const draftKey = () => 'draft:' + st.cfg.owner + '/' + st.cfg.repo;

  // عدد التعديلات الفعلية التي ستُنشر (الملفات المرفوعة ثم المحذوفة من المحتوى لا تُحسب)
  function pendingCount() {
    try { return collectChanges().length; } catch (e) { return 0; }
  }
  function updateCounter() {
    const b = document.getElementById('pubCount');
    if (b) { const n = pendingCount(); b.textContent = n; b.parentElement.disabled = !n; }
  }

  function fileSrc(path) { return st.urls[path] || path; }
  function refsOf(data) {
    const out = new Set();
    const add = (v) => { if (v && typeof v === 'string' && v.startsWith('files/')) out.add(v); };
    add(data.settings && data.settings.logo);
    add(data.settings && data.settings.printLogo);
    add(data.settings && data.settings.coverBg);
    (data.sections || []).forEach((s) => s.pages.forEach((p) => (p.blocks || []).forEach((b) => {
      add(b.src);
      (b.images || []).forEach((x) => add(x.src));
    })));
    return out;
  }

  /* ===== الدخول ===== */
  function guessRepo() {
    const m = location.hostname.match(/^([^.]+)\.github\.io$/i);
    if (!m) return { owner: '', repo: '' };
    const seg = location.pathname.split('/').filter(Boolean)[0];
    return { owner: m[1], repo: seg && !seg.endsWith('.html') ? seg : m[1] + '.github.io' };
  }

  function loginView(msg) {
    const saved = JSON.parse(localStorage.getItem(CFG_KEY) || 'null') || {};
    const g = guessRepo();
    const f = {
      owner: h('input', { type: 'text', value: saved.owner || g.owner, dir: 'ltr', placeholder: 'username' }),
      repo: h('input', { type: 'text', value: saved.repo || g.repo, dir: 'ltr', placeholder: 'repository' }),
      branch: h('input', { type: 'text', value: saved.branch || 'main', dir: 'ltr' }),
      token: h('input', { type: 'password', value: '', dir: 'ltr', placeholder: 'github_pat_…' })
    };
    const out = h('p', { class: 'err' }, msg || '');
    const btn = h('button', { class: 'btn', type: 'submit' }, icon('fa-solid fa-right-to-bracket'), ' دخول');
    const form = h('form', { class: 'panel login', onsubmit: async (e) => {
      e.preventDefault();
      const cfg = { owner: f.owner.value.trim(), repo: f.repo.value.trim(), branch: f.branch.value.trim() || 'main', token: f.token.value.trim(), api: saved.api };
      if (!cfg.owner || !cfg.repo || !cfg.token) { out.textContent = 'أكملي الحقول كلها.'; return; }
      btn.disabled = true; out.textContent = '';
      try {
        await new GitHub(cfg).check();
        localStorage.setItem(CFG_KEY, JSON.stringify(cfg));
        start(cfg);
      } catch (err) {
        btn.disabled = false;
        out.textContent = err.status === 401 ? 'المفتاح غير صحيح أو منتهي الصلاحية.' : err.status === 404 ? 'لم يُعثر على المستودع، أو أن المفتاح لا يملك صلاحية عليه.' : ('تعذر الاتصال: ' + err.message);
      }
    } },
      h('img', { class: 'logo', src: 'assets/img/moe-logo.png', alt: '' }),
      h('h1', null, 'لوحة تحرير ملف الإنجاز'),
      h('label', { class: 'field' }, h('span', null, 'مفتاح الدخول (Token)'), f.token, h('small', null, 'يُحفظ في هذا المتصفح فقط، ولا يُرسل إلا إلى GitHub.')),
      h('div', { class: 'grid2' },
        h('label', { class: 'field' }, h('span', null, 'اسم الحساب'), f.owner),
        h('label', { class: 'field' }, h('span', null, 'اسم المستودع'), f.repo)),
      h('label', { class: 'field' }, h('span', null, 'الفرع'), f.branch),
      out, btn,
      h('div', { class: 'help', style: 'margin-top:1rem' }, h('b', null, 'إنشاء مفتاح الدخول (مرة واحدة):'),
        h('ol', null,
          h('li', null, 'GitHub ← Settings ← Developer settings ← Personal access tokens ← Fine-grained tokens ← Generate new token.'),
          h('li', null, 'في Repository access اختاري: Only select repositories ← مستودع الموقع.'),
          h('li', null, 'في Permissions ← Repository permissions ← Contents: Read and write.'),
          h('li', null, 'انسخي المفتاح والصقيه هنا.')))
    );
    app.replaceChildren(form);
    if (saved.token) f.token.value = saved.token;
  }

  /* ===== التحميل ===== */
  async function start(cfg) {
    st.cfg = cfg;
    st.gh = new GitHub(cfg);
    app.replaceChildren(h('p', { class: 'empty-note' }, 'جارٍ تحميل البيانات من GitHub…'));
    try {
      st.remote.sha = await st.gh.headSha();
      const idxText = await st.gh.readText('data/index.json');
      st.remote.index = JSON.parse(idxText);
      st.remote.text['data/index.json'] = stable(st.remote.index);
      const saved = await idb.get(draftKey());
      if (saved && saved.draft) {
        st.draft = saved.draft;
        st.draft.deleted = st.draft.deleted || [];
        st.files = saved.files || {};
        st.restored = saved.baseSha !== st.remote.sha ? 'other' : 'same';
        st.base = saved.base || null;
      } else {
        st.draft = { index: clone(st.remote.index), p: {}, deleted: [] };
      }
      Object.keys(st.files).forEach((p) => (st.urls[p] = URL.createObjectURL(st.files[p])));
      const q = new URLSearchParams(location.search).get('p');
      st.slug = (q && st.draft.index.portfolios.some((x) => x.slug === q)) ? q : (st.draft.index.default || (st.draft.index.portfolios[0] || {}).slug);
      if (st.slug) await ensurePortfolio(st.slug);
      render();
      if (st.restored === 'other') toast('تم استرجاع تعديلات غير منشورة محفوظة على هذا الجهاز.');
    } catch (err) {
      console.error(err);
      if (err.status === 401 || err.status === 403) loginView('انتهت صلاحية المفتاح أو لا يملك الصلاحية. أدخليه مرة أخرى.');
      else app.replaceChildren(h('div', { class: 'panel login' }, h('p', { class: 'err' }, 'تعذر التحميل: ' + err.message), h('button', { class: 'btn', onclick: () => start(cfg) }, 'إعادة المحاولة'), ' ', h('button', { class: 'btn btn-ghost', onclick: logout }, 'تسجيل الخروج')));
    }
  }

  async function loadRemotePortfolio(slug) {
    const path = 'data/p/' + slug + '.json';
    if (st.remote.text[path] !== undefined) return;
    try {
      st.remote.text[path] = stable(JSON.parse(await st.gh.readText(path)));
    } catch (e) {
      if (e.status === 404) st.remote.text[path] = null; else throw e;
    }
  }
  async function ensurePortfolio(slug) {
    await loadRemotePortfolio(slug);
    if (!st.draft.p[slug]) {
      const t = st.remote.text['data/p/' + slug + '.json'];
      if (t) st.draft.p[slug] = JSON.parse(t);
    }
    const d = st.draft.p[slug];
    if (d) {
      PF.settings = d.settings || {};
      PF.applyTheme(d.settings || {});
      const all = PF.allPages(d);
      if (!st.pageId || !all.some((x) => x.page.id === st.pageId)) st.pageId = all.length ? all[0].page.id : null;
    }
  }

  function logout() {
    const saved = JSON.parse(localStorage.getItem(CFG_KEY) || '{}');
    delete saved.token;
    localStorage.setItem(CFG_KEY, JSON.stringify(saved));
    location.reload();
  }

  /* ===== الواجهة ===== */
  function render() {
    const d = D();
    const top = h('header', { class: 'topbar' }, h('div', { class: 'in' },
      h('div', { class: 'brand' }, icon('fa-solid fa-pen-ruler'), 'لوحة التحرير'),
      h('select', { title: 'ملف الإنجاز', onchange: async (e) => { st.slug = e.target.value; st.pageId = null; st.view = 'page'; await ensurePortfolio(st.slug); render(); } },
        st.draft.index.portfolios.map((p) => h('option', { value: p.slug, selected: p.slug === st.slug }, p.name || p.slug))),
      h('button', { class: 'btn btn-sm', onclick: newPortfolioDialog }, icon('fa-solid fa-plus'), ' ملف جديد'),
      h('button', { class: 'btn btn-sm', onclick: () => { st.view = 'settings'; render(); } }, icon('fa-solid fa-sliders'), ' الإعدادات'),
      h('button', { class: 'btn btn-sm', onclick: backupDialog }, icon('fa-solid fa-box-archive'), ' نسخة احتياطية'),
      h('a', { class: 'btn btn-sm', href: 'index.html?p=' + encodeURIComponent(st.slug || '') + (st.pageId ? '#/' + st.pageId : ''), target: '_blank', rel: 'noopener' }, icon('fa-solid fa-eye'), ' عرض الموقع'),
      h('button', { class: 'btn btn-sm btn-gold', onclick: publishDialog }, icon('fa-solid fa-cloud-arrow-up'), ' نشر التعديلات ', h('span', { class: 'badge', id: 'pubCount' }, '0')),
      h('button', { class: 'btn btn-sm', title: 'تسجيل الخروج', onclick: logout }, icon('fa-solid fa-right-from-bracket'))
    ));
    const banner = pendingCount() ? h('div', { class: 'banner' }, icon('fa-solid fa-circle-info'),
      'لديك تعديلات محفوظة على هذا الجهاز ولم تُنشر بعد — لن يراها الزوار حتى تضغطي «نشر التعديلات».',
      h('button', { class: 'btn btn-sm btn-danger', onclick: discardAll }, 'تجاهل التعديلات غير المنشورة')) : null;

    if (!d) {
      app.replaceChildren(top, banner || '', h('div', { class: 'layout', style: 'grid-template-columns:1fr' }, h('div', { class: 'panel' },
        h('p', { class: 'empty-note' }, 'لا يوجد ملف إنجاز بعد.'), h('p', { style: 'text-align:center' }, h('button', { class: 'btn', onclick: newPortfolioDialog }, 'إنشاء ملف إنجاز')))));
      updateCounter();
      return;
    }
    const main = st.view === 'settings' ? settingsView() : pageView();
    app.replaceChildren(top, banner || '', h('div', { class: 'layout' }, sidebar(), main));
    updateCounter();
  }

  function move(arr, i, dir) {
    const j = i + dir;
    if (j < 0 || j >= arr.length) return false;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    return true;
  }

  function sidebar() {
    const d = D();
    const box = h('aside', { class: 'panel side' }, h('h3', null, 'الأقسام والصفحات',
      h('button', { class: 'btn btn-soft btn-sm', onclick: () => {
        const t = prompt('اسم القسم الجديد:');
        if (!t || !t.trim()) return;
        const pg = { id: uid('p'), title: 'صفحة جديدة', blocks: [] };
        d.sections.push({ id: uid('s'), title: t.trim(), pages: [pg] });
        st.pageId = pg.id; st.view = 'page';
        changed(true);
      } }, icon('fa-solid fa-plus'), ' قسم')));
    d.sections.forEach((s, si) => {
      const sec = h('div', { class: 'sec' }, h('div', { class: 'sec-head' },
        h('span', { class: 't', title: s.title }, s.title),
        h('button', { class: 'ib', title: 'تحريك لأعلى', onclick: () => move(d.sections, si, -1) && changed(true) }, icon('fa-solid fa-arrow-up')),
        h('button', { class: 'ib', title: 'تحريك لأسفل', onclick: () => move(d.sections, si, 1) && changed(true) }, icon('fa-solid fa-arrow-down')),
        h('button', { class: 'ib', title: 'إعادة التسمية', onclick: () => { const t = prompt('اسم القسم:', s.title); if (t && t.trim()) { s.title = t.trim(); changed(true); } } }, icon('fa-solid fa-pen')),
        h('button', { class: 'ib del', title: 'حذف القسم', onclick: () => {
          if (!confirm('حذف القسم «' + s.title + '» بكل صفحاته ومحتواها؟')) return;
          d.sections.splice(si, 1);
          if (s.pages.some((p) => p.id === st.pageId)) st.pageId = null;
          ensurePageSelected(); changed(true);
        } }, icon('fa-solid fa-trash'))));
      s.pages.forEach((p, pi) => {
        sec.append(h('div', { class: 'pg' + (p.id === st.pageId && st.view === 'page' ? ' active' : ''), onclick: (e) => { if (e.target.closest('.ib')) return; st.pageId = p.id; st.view = 'page'; render(); } },
          h('span', { class: 't', title: p.title }, p.title),
          h('span', { class: 'cnt' }, (p.blocks || []).length ? String(p.blocks.length) : ''),
          h('button', { class: 'ib', title: 'تحريك لأعلى', onclick: () => move(s.pages, pi, -1) && changed(true) }, icon('fa-solid fa-arrow-up')),
          h('button', { class: 'ib', title: 'تحريك لأسفل', onclick: () => move(s.pages, pi, 1) && changed(true) }, icon('fa-solid fa-arrow-down')),
          h('button', { class: 'ib del', title: 'حذف الصفحة', onclick: () => {
            if (!confirm('حذف صفحة «' + p.title + '» ومحتواها؟')) return;
            s.pages.splice(pi, 1);
            if (p.id === st.pageId) st.pageId = null;
            ensurePageSelected(); changed(true);
          } }, icon('fa-solid fa-trash'))));
      });
      sec.append(h('button', { class: 'add-pg', onclick: () => {
        const t = prompt('عنوان الصفحة الجديدة:');
        if (!t || !t.trim()) return;
        const pg = { id: uid('p'), title: t.trim(), blocks: [] };
        s.pages.push(pg); st.pageId = pg.id; st.view = 'page';
        changed(true);
      } }, icon('fa-solid fa-plus'), ' صفحة'));
      box.append(sec);
    });
    return box;
  }
  function ensurePageSelected() {
    const all = PF.allPages(D());
    if (!st.pageId && all.length) st.pageId = all[0].page.id;
  }

  /* ===== محرر الصفحة ===== */
  function pageView() {
    const d = D();
    const found = st.pageId && PF.findPage(d, st.pageId);
    if (!found) return h('section', { class: 'panel' }, h('p', { class: 'empty-note' }, 'اختاري صفحة من القائمة، أو أضيفي قسمًا جديدًا.'));
    const { section, page } = found;
    const secSel = h('select', { class: 'inp', style: 'width:auto', title: 'القسم', onchange: (e) => {
      const to = d.sections.find((s) => s.id === e.target.value);
      section.pages.splice(section.pages.indexOf(page), 1);
      to.pages.push(page);
      changed(true);
    } }, d.sections.map((s) => h('option', { value: s.id, selected: s === section }, 'القسم: ' + s.title)));
    const list = h('div', { id: 'blocks' });
    (page.blocks || []).forEach((b, i) => list.append(blockEditor(page, b, i)));
    const add = h('div', { class: 'add-bar' }, h('span', null, 'إضافة:'),
      Object.keys(BLOCK_TYPES).map((t) => h('button', { class: 'btn btn-soft btn-sm', onclick: () => addBlock(page, t) }, icon(typeIcon(t)), ' ' + BLOCK_TYPES[t])));
    return h('section', { class: 'panel' },
      h('div', { class: 'editor-head' },
        h('input', { class: 'title-input', type: 'text', value: page.title, oninput: (e) => { page.title = e.target.value; changed(); const sb = document.querySelector('.pg.active .t'); if (sb) sb.textContent = page.title; } }),
        secSel,
        h('a', { class: 'btn btn-ghost btn-sm', href: 'print.html?p=' + encodeURIComponent(st.slug) + '&scope=page&page=' + encodeURIComponent(page.id), target: '_blank', rel: 'noopener', title: 'النسخة الطباعية للنسخة المنشورة' }, icon('fa-solid fa-print'))),
      list, add);
  }

  function typeIcon(t) {
    return { charter: 'fa-solid fa-file-signature', heading: 'fa-solid fa-heading', text: 'fa-solid fa-align-right', table: 'fa-solid fa-table', image: 'fa-regular fa-image', evidence: 'fa-solid fa-award', pdf: 'fa-regular fa-file-pdf', audio: 'fa-solid fa-microphone-lines', video: 'fa-solid fa-film' }[t];
  }

  function addBlock(page, type) {
    const b = type === 'charter' ? { ...PF.newCharter(), id: uid('b') } : { id: uid('b'), type };
    if (type === 'heading') b.text = '';
    if (type === 'text') b.html = '';
    if (type === 'table') { b.header = true; b.rows = [['', '', ''], ['', '', '']]; }
    if (type === 'image') { b.src = ''; b.caption = ''; }
    if (type === 'evidence') { b.title = ''; b.desc = ''; b.images = []; }
    if (type === 'pdf' || type === 'audio' || type === 'video') { b.src = ''; b.title = ''; }
    page.blocks = page.blocks || [];
    page.blocks.push(b);
    changed(true);
    setTimeout(() => { const els = document.querySelectorAll('.blk'); const last = els[els.length - 1]; if (last) { last.scrollIntoView({ behavior: 'smooth', block: 'center' }); const f = last.querySelector('input, .rte'); if (f) f.focus(); } }, 50);
  }

  function blockEditor(page, b, i) {
    const wrap = h('div', { class: 'blk', 'data-bid': b.id });
    let rebuilt = false;
    const rebuild = () => { if (rebuilt || !wrap.isConnected) return; rebuilt = true; wrap.replaceWith(blockEditor(page, b, page.blocks.indexOf(b))); };
    wrap.append(h('div', { class: 'blk-head' },
      h('span', { class: 'kind' }, icon(typeIcon(b.type)), ' ' + BLOCK_TYPES[b.type]),
      h('button', { class: 'ib', title: 'تحريك لأعلى', onclick: () => move(page.blocks, i, -1) && changed(true) }, icon('fa-solid fa-arrow-up')),
      h('button', { class: 'ib', title: 'تحريك لأسفل', onclick: () => move(page.blocks, i, 1) && changed(true) }, icon('fa-solid fa-arrow-down')),
      h('button', { class: 'ib del', title: 'حذف', onclick: () => { if (confirm('حذف هذا العنصر؟')) { page.blocks.splice(page.blocks.indexOf(b), 1); changed(true); } } }, icon('fa-solid fa-trash'))));
    const body = h('div', { class: 'blk-body' });
    wrap.append(body);
    const set = (k) => (e) => { b[k] = e.target.value; changed(); };

    switch (b.type) {
      case 'charter':
        body.append(charterEditor(b, rebuild));
        break;
      case 'heading':
        body.append(h('input', { type: 'text', value: b.text || '', placeholder: 'اكتبي العنوان…', oninput: set('text') }));
        break;
      case 'text': {
        const ed = h('div', { class: 'rte', contenteditable: 'true', 'data-ph': 'اكتبي النص هنا…', html: PF.sanitize(b.html || '') });
        const sync = () => { b.html = PF.sanitize(ed.innerHTML); if (!ed.textContent.trim()) b.html = ''; changed(); };
        ed.addEventListener('input', sync);
        ed.addEventListener('paste', (e) => { e.preventDefault(); const t = (e.clipboardData || window.clipboardData).getData('text/plain'); document.execCommand('insertText', false, t); });
        const cmd = (c, title, ic) => h('button', { type: 'button', title, onmousedown: (e) => { e.preventDefault(); document.execCommand(c); sync(); } }, icon(ic));
        body.append(h('div', { class: 'rte-bar' }, cmd('bold', 'غامق', 'fa-solid fa-bold'), cmd('underline', 'تسطير', 'fa-solid fa-underline'),
          cmd('insertUnorderedList', 'قائمة نقطية', 'fa-solid fa-list-ul'), cmd('insertOrderedList', 'قائمة مرقمة', 'fa-solid fa-list-ol'), cmd('removeFormat', 'إزالة التنسيق', 'fa-solid fa-text-slash')), ed);
        break;
      }
      case 'table':
        body.append(tableEditor(b, rebuild));
        break;
      case 'image': {
        const th = h('div', { class: 'thumb' }, b.src ? h('img', { src: fileSrc(b.src), alt: '' }) : icon('fa-regular fa-image'));
        body.append(h('div', { class: 'media-row' }, th, h('div', { style: 'flex:1;min-width:220px' },
          fileButton('image/*', b.src ? 'استبدال الصورة' : 'اختيار صورة', async (f) => { b.src = await addFile(f, 'image'); changed(); rebuild(); }),
          pendingNote(b.src),
          h('label', { class: 'field', style: 'margin-top:.6rem' }, h('span', null, 'تعليق (اختياري)'), h('input', { type: 'text', value: b.caption || '', oninput: set('caption') })))));
        break;
      }
      case 'evidence': {
        const items = h('div', { class: 'ev-items' });
        (b.images || []).forEach((x, k) => items.append(h('div', { class: 'ev-item' },
          h('div', { class: 'thumb' }, h('img', { src: fileSrc(x.src), alt: '' })),
          h('button', { class: 'ib del', title: 'حذف الصورة', onclick: () => { b.images.splice(k, 1); changed(); rebuild(); } }, icon('fa-solid fa-xmark')),
          h('input', { type: 'text', value: x.caption || '', placeholder: 'تعليق', oninput: (e) => { x.caption = e.target.value; changed(); } }))));
        body.append(
          h('label', { class: 'field' }, h('span', null, 'عنوان الشاهد'), h('input', { type: 'text', value: b.title || '', oninput: set('title') })),
          h('label', { class: 'field' }, h('span', null, 'الوصف'), h('textarea', { rows: 2, oninput: set('desc') }, b.desc || '')),
          items,
          fileButton('image/*', 'إضافة صور', async (files) => {
            for (const f of files) b.images.push({ src: await addFile(f, 'image'), caption: '' });
            changed(); rebuild();
          }, true));
        break;
      }
      case 'pdf':
        body.append(
          h('label', { class: 'field' }, h('span', null, 'عنوان الملف'), h('input', { type: 'text', value: b.title || '', placeholder: 'مثال: شهادة دورة…', oninput: set('title') })),
          b.src ? h('div', { class: 'file-chip' }, icon('fa-regular fa-file-pdf'), b.pages ? b.pages + ' صفحة' : 'ملف PDF', ' ', h('a', { href: fileSrc(b.src), target: '_blank', rel: 'noopener' }, 'فتح')) : '',
          b.src ? h('label', { class: 'field' }, h('span', null, 'في النسخة المطبوعة'), h('select', { class: 'inp', onchange: (e) => { b.qr = e.target.value === 'qr'; if (!b.qr) delete b.qr; changed(); } },
            h('option', { value: 'pages', selected: !b.qr }, 'إدراج صفحات الملف'),
            h('option', { value: 'qr', selected: !!b.qr }, 'باركود يفتح الملف (لا يزيد عدد الصفحات)'))) : '',
          pendingNote(b.src), ' ',
          fileButton('application/pdf', b.src ? 'استبدال الملف' : 'اختيار ملف PDF', async (f) => {
            const info = await pdfInfo(f);
            b.src = await addFile(f, 'pdf');
            b.pages = info.pages;
            if (!b.title) b.title = f.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim();
            if (info.encrypted) toast('هذا الملف محمي من التعديل؛ سيظهر في ملف PDF النهائي كصورة عالية الدقة بدل صفحاته الأصلية.', true);
            changed(); rebuild();
          }));
        break;
      case 'audio':
      case 'video': {
        const isV = b.type === 'video';
        const link = h('input', { type: 'url', dir: 'ltr', value: PF.isExternal(b.src) ? b.src : '', placeholder: isV ? 'https://youtube.com/…' : 'https://…', onchange: (e) => { b.src = e.target.value.trim(); changed(); rebuild(); } });
        body.append(
          h('label', { class: 'field' }, h('span', null, 'عنوان المقطع'), h('input', { type: 'text', value: b.title || '', oninput: set('title') })),
          b.src ? h('div', { class: 'field' }, isV && PF.youtubeId(b.src) ? h('div', { class: 'file-chip' }, icon('fa-brands fa-youtube'), 'رابط يوتيوب') : h(isV ? 'video' : 'audio', { controls: true, src: fileSrc(b.src), style: isV ? 'max-width:100%;max-height:260px;border-radius:10px' : 'width:100%' })) : '',
          pendingNote(b.src),
          h('div', { class: 'grid2' },
            h('div', { class: 'field' }, h('span', null, 'رفع ملف'), fileButton(isV ? 'video/*' : 'audio/*', 'اختيار ملف', async (f) => { b.src = await addFile(f, b.type); changed(); rebuild(); })),
            h('label', { class: 'field' }, h('span', null, 'أو رابط'), link)),
          h('small', { class: 'muted' }, 'في النسخة المطبوعة يظهر رمز QR يفتح المقطع.'));
        break;
      }
    }
    return wrap;
  }

  /* ميثاق الأداء: ثلاث طرق للإدخال */
  function charterEditor(b, rebuild) {
    const fresh = PF.newCharter();
    b.mode = b.mode || 'form';
    b.form = b.form || fresh.form;
    b.manual = b.manual || fresh.manual;
    const modes = [['form', 'fa-solid fa-table-list', 'تعبئة النموذج الرسمي'], ['image', 'fa-regular fa-image', 'صورة الميثاق'], ['manual', 'fa-solid fa-pen-ruler', 'إعداد نموذج يدويًا']];
    const box = h('div', null, h('div', { class: 'mode-tabs' }, modes.map(([m, ic, label]) =>
      h('button', { type: 'button', class: 'mode-tab' + (b.mode === m ? ' on' : ''), onclick: () => { if (b.mode !== m) { b.mode = m; changed(); rebuild(); } } }, icon(ic), ' ' + label))));

    if (b.mode === 'image') {
      const th = h('div', { class: 'thumb', style: 'width:180px;height:130px' }, b.src ? h('img', { src: fileSrc(b.src), alt: '', style: 'object-fit:contain;background:#fff' }) : icon('fa-regular fa-image'));
      box.append(h('div', { class: 'media-row' }, th, h('div', { style: 'flex:1;min-width:220px' },
        fileButton('image/*', b.src ? 'استبدال الصورة' : 'رفع صورة الميثاق', async (f) => { b.src = await addFile(f, 'image'); changed(); rebuild(); }),
        pendingNote(b.src),
        h('label', { class: 'field', style: 'margin-top:.6rem' }, h('span', null, 'تعليق (اختياري)'), h('input', { type: 'text', value: b.caption || '', oninput: (e) => { b.caption = e.target.value; changed(); } })),
        h('small', { class: 'muted' }, 'صورة واضحة أو مسح ضوئي للميثاق المعتمد؛ تُطبع بعرض الصفحة.'))));
      return box;
    }

    if (b.mode === 'manual') {
      box.append(h('label', { class: 'field' }, h('span', null, 'عنوان النموذج'), h('input', { type: 'text', value: b.manual.title || '', oninput: (e) => { b.manual.title = e.target.value; changed(); } })),
        tableEditor(b.manual, rebuild),
        h('small', { class: 'muted' }, 'صممي الجدول بالأعمدة والصفوف التي تريدينها؛ يُعرض ويُطبع بألوان النموذج الرسمي.'));
      return box;
    }

    const f = b.form;
    const totalEl = h('span');
    const showTotal = () => {
      const t = PF.charterTotal(f);
      totalEl.innerHTML = 'المجموع: <b>' + (t === '' ? '—' : t + ' %') + '</b>' + (t !== '' && t !== 100 ? ' <span class="err">(المجموع لا يساوي 100%)</span>' : '');
    };
    showTotal();
    box.append(
      h('label', { class: 'field' }, h('span', null, 'عنوان النموذج'), h('input', { type: 'text', value: f.title || '', oninput: (e) => { f.title = e.target.value; changed(); } })),
      h('div', { class: 'grid2' }, PF.CHARTER_FIELDS.map(([k, label]) => h('label', { class: 'field' }, h('span', null, label),
        h('input', { type: 'text', value: f[k] || '', placeholder: k === 'name' ? ((PF.settings && PF.settings.employeeName) || '') : '', oninput: (e) => { f[k] = e.target.value; changed(); } })))));
    const tbl = h('table', { class: 'ch-edit' }, h('tr', null, h('th', null, 'م'), PF.CHARTER_COLS.map(([, l]) => h('th', null, l)), h('th')));
    f.goals.forEach((g, i) => {
      tbl.append(h('tr', null, h('td', { class: 'n' }, String(i + 1)),
        PF.CHARTER_COLS.map(([k]) => h('td', null, k === 'goal'
          ? h('textarea', { rows: 2, oninput: (e) => { g[k] = e.target.value; changed(); } }, g[k] || '')
          : h('input', { type: 'text', value: g[k] || '', oninput: (e) => { g[k] = e.target.value; changed(); if (k === 'weight') showTotal(); } }))),
        h('td', null, f.goals.length > 1 ? h('button', { class: 'ib del', title: 'حذف الهدف', onclick: () => { f.goals.splice(i, 1); changed(); rebuild(); } }, icon('fa-solid fa-xmark')) : '')));
    });
    box.append(h('div', { class: 'tbl-edit' }, tbl),
      h('div', { class: 'tbl-tools' },
        f.goals.length < 6 ? h('button', { class: 'btn btn-soft btn-sm', onclick: () => { f.goals.push({ goal: '', measure: '', weight: '', target: '', actual: '' }); changed(); rebuild(); } }, icon('fa-solid fa-plus'), ' هدف') : h('small', { class: 'muted' }, 'الحد الأقصى 6 أهداف'),
        totalEl));
    return box;
  }

  function pendingNote(src) {
    return src && st.files[src] ? h('div', { class: 'pending' }, icon('fa-solid fa-clock'), ' لم يُنشر بعد') : '';
  }

  function fileButton(accept, label, onPick, multiple) {
    const inp = h('input', { type: 'file', accept, hidden: true, multiple: !!multiple });
    inp.addEventListener('change', async () => {
      const files = [...inp.files];
      if (!files.length) return;
      try {
        await onPick(multiple ? files : files[0]);
      } catch (err) {
        toast(err.message || String(err), true);
      }
    });
    return h('span', null, inp, h('button', { type: 'button', class: 'btn btn-soft btn-sm', onclick: () => inp.click() }, icon('fa-solid fa-upload'), ' ' + label));
  }

  function tableEditor(b, rebuild) {
    b.rows = b.rows && b.rows.length ? b.rows : [['']];
    const cols = Math.max(...b.rows.map((r) => r.length));
    b.rows.forEach((r) => { while (r.length < cols) r.push(''); });
    const tbl = h('table');
    const ctlRow = h('tr', null, h('td', { class: 'ctl' }), [...Array(cols)].map((_, j) => h('td', { class: 'ctl' },
      cols > 1 ? h('button', { class: 'ib del', title: 'حذف العمود', onclick: () => { b.rows.forEach((r) => r.splice(j, 1)); changed(); rebuild(); } }, icon('fa-solid fa-xmark')) : '')));
    tbl.append(ctlRow);
    b.rows.forEach((r, i) => {
      const tr = h('tr', { class: i === 0 && b.header ? 'hdr' : '' },
        h('td', { class: 'ctl' }, b.rows.length > 1 ? h('button', { class: 'ib del', title: 'حذف الصف', onclick: () => { b.rows.splice(i, 1); changed(); rebuild(); } }, icon('fa-solid fa-xmark')) : ''));
      r.forEach((c, j) => {
        const inp = h('input', { type: 'text', value: c, oninput: (e) => { r[j] = e.target.value; changed(); } });
        inp.addEventListener('paste', (e) => {
          const t = e.clipboardData.getData('text/plain');
          if (!t.includes('\t') && !t.includes('\n')) return;
          e.preventDefault();
          const lines = t.replace(/\r/g, '').replace(/\n$/, '').split('\n').map((l) => l.split('\t'));
          lines.forEach((ln, di) => {
            const ri = i + di;
            if (!b.rows[ri]) b.rows[ri] = Array(Math.max(cols, j + ln.length)).fill('');
            ln.forEach((v, dj) => { const cj = j + dj; while (b.rows[ri].length <= cj) b.rows.forEach((rr) => rr.push('')); b.rows[ri][cj] = v; });
          });
          changed(); rebuild();
        });
        tr.append(h('td', null, inp));
      });
      tbl.append(tr);
    });
    return h('div', null, h('div', { class: 'tbl-edit' }, tbl),
      h('div', { class: 'tbl-tools' },
        h('button', { class: 'btn btn-soft btn-sm', onclick: () => { b.rows.push(Array(cols).fill('')); changed(); rebuild(); } }, icon('fa-solid fa-plus'), ' صف'),
        h('button', { class: 'btn btn-soft btn-sm', onclick: () => { b.rows.forEach((r) => r.push('')); changed(); rebuild(); } }, icon('fa-solid fa-plus'), ' عمود'),
        h('label', null, h('input', { type: 'checkbox', checked: !!b.header, onchange: (e) => { b.header = e.target.checked; changed(); rebuild(); } }), ' الصف الأول عناوين أعمدة'),
        h('small', { class: 'muted' }, 'يمكنك لصق جدول منسوخ من Excel أو Word في أي خانة.')));
  }

  /* ===== الملفات ===== */
  const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };
  async function addFile(file, kind) {
    let blob = file;
    if (kind === 'image') blob = await compressImage(file);
    if (blob.size > MAX_FILE_MB * 1024 * 1024) {
      throw new Error('حجم الملف أكبر من ' + MAX_FILE_MB + ' ميجابايت.' + (kind === 'video' ? ' ارفعي الفيديو على يوتيوب وضعي رابطه.' : ''));
    }
    let ext = EXT[blob.type] || (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '');
    const d = new Date();
    const stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    const path = 'files/' + st.slug + '/' + stamp + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
    st.files[path] = blob;
    st.urls[path] = URL.createObjectURL(blob);
    return path;
  }
  async function compressImage(file) {
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
    const MAX = 2200;
    const bmp = await createImageBitmap(file).catch(() => null);
    if (!bmp) return file;
    const scale = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size < 700 * 1024) return file;
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    const ctx = c.getContext('2d');
    const keepPng = file.type === 'png' || (file.type === 'image/png' && file.size < 400 * 1024);
    if (!keepPng) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
    ctx.drawImage(bmp, 0, 0, c.width, c.height);
    const out = await new Promise((r) => c.toBlob(r, keepPng ? 'image/png' : 'image/jpeg', 0.86));
    return out && out.size < file.size ? out : file;
  }
  async function pdfInfo(file) {
    await loadScript(LIBS.pdflib);
    try {
      const doc = await window.PDFLib.PDFDocument.load(new Uint8Array(await file.arrayBuffer()), { ignoreEncryption: true });
      return { pages: doc.getPageCount(), encrypted: doc.isEncrypted };
    } catch (e) {
      throw new Error('تعذر قراءة ملف PDF هذا. تأكدي أنه ملف سليم.');
    }
  }

  /* ===== الإعدادات ===== */
  function settingsView() {
    const d = D();
    const s = d.settings = d.settings || {};
    const entry = st.draft.index.portfolios.find((p) => p.slug === st.slug);
    const base = location.href.replace(/admin\.html.*$/, '');
    const link = base + st.slug + '/';
    const fieldText = (label, key, ph) => h('label', { class: 'field' }, h('span', null, label), h('input', { type: 'text', value: s[key] || '', placeholder: ph || '', oninput: (e) => {
      s[key] = e.target.value;
      if (key === 'employeeName' && entry) { entry.name = e.target.value || entry.slug; const o = document.querySelector('.topbar select option[value="' + st.slug + '"]'); if (o) o.textContent = entry.name; }
      changed();
    } }));
    const color = (label, key, def) => {
      const inp = h('input', { type: 'color', value: s[key] || def, oninput: (e) => { s[key] = e.target.value; PF.applyTheme(s); changed(); } });
      return h('div', { class: 'field' }, h('span', null, label), h('div', { class: 'color-row' }, inp,
        h('button', { class: 'btn btn-ghost btn-sm', onclick: () => { s[key] = def; inp.value = def; PF.applyTheme(s); changed(); } }, 'اللون الافتراضي')));
    };
    const logo = (label, key) => h('div', { class: 'field' }, h('span', null, label), h('div', { class: 'media-row' },
      h('div', { class: 'thumb', style: 'width:140px;height:90px;background:#fff' }, h('img', { src: fileSrc(s[key] || 'assets/img/moe-logo.png'), style: 'object-fit:contain', alt: '' })),
      h('div', null, fileButton('image/*', 'تغيير', async (f) => { s[key] = await addFile(f, 'image'); changed(true); }), ' ',
        h('button', { class: 'btn btn-ghost btn-sm', onclick: () => { s[key] = 'assets/img/moe-logo.png'; changed(true); } }, 'شعار الوزارة'))));
    const copyRow = (v) => { const i = h('input', { type: 'text', value: v, readonly: true }); return h('div', { class: 'copy-row' }, i, h('button', { class: 'btn btn-soft btn-sm', onclick: () => { i.select(); navigator.clipboard && navigator.clipboard.writeText(v); toast('تم النسخ'); } }, icon('fa-regular fa-copy'))); };

    return h('section', { class: 'panel' },
      h('div', { class: 'editor-head' }, h('h2', { style: 'margin:0;color:var(--primary)' }, icon('fa-solid fa-sliders'), ' إعدادات ملف الإنجاز')),
      h('h3', null, 'بيانات الغلاف'),
      fieldText('عنوان الملف', 'title', 'ملف الإنجاز الوظيفي'),
      h('div', { class: 'grid2' }, fieldText('اسم الموظفة', 'employeeName'), fieldText('العام الدراسي', 'academicYear', '1447 - 1448هـ')),
      h('h3', null, 'خلفية الغلاف'),
      coverBox(s),
      h('div', { class: 'field', style: 'margin-bottom:1rem' }, h('span', null, 'صفحة الختام (آخر صفحة في النسخة المطبوعة)'),
        h('label', null, h('input', { type: 'checkbox', checked: s.closing !== false, onchange: (e) => { s.closing = e.target.checked; changed(true); } }), ' إظهار صفحة الختام بخط زخرفي'),
        s.closing !== false ? h('input', { class: 'inp', value: s.closingText || 'الحمد لله', placeholder: 'الحمد لله', oninput: (e) => { s.closingText = e.target.value; changed(); } }) : ''),
      h('h3', null, 'الهوية'),
      h('div', { class: 'grid2' }, color('اللون الرئيسي', 'primary', '#0f5e63'), color('اللون الثانوي', 'accent', '#c9a227')),
      h('div', { class: 'grid2' }, logo('شعار الموقع', 'logo'), logo('شعار النسخة المطبوعة', 'printLogo')),
      h('h3', null, 'الروابط'),
      h('div', { class: 'field' }, h('span', null, 'رابط ملف الإنجاز (للمشاركة أو للتضمين في Google Sites)'), copyRow(link),
        h('small', null, 'يعمل هذا الرابط بعد أول نشر للملف. في Google Sites: إدراج ← تضمين ← «عن طريق عنوان URL» ← الصقي الرابط.')),
      h('label', { class: 'field' }, h('span', null, h('input', { type: 'checkbox', checked: st.draft.index.default === st.slug, onchange: (e) => { if (e.target.checked) st.draft.index.default = st.slug; changed(); } }), ' يظهر هذا الملف عند فتح رابط الموقع بدون تحديد ملف')),
      h('div', { class: 'danger' }, h('h4', null, 'حذف ملف الإنجاز'),
        h('p', { class: 'muted', style: 'margin:.2rem 0 .6rem' }, 'يُحذف الملف وكل صوره ومرفقاته من الموقع بعد النشر.'),
        h('button', { class: 'btn btn-danger btn-sm', onclick: deletePortfolio }, icon('fa-solid fa-trash'), ' حذف هذا الملف')));
  }

  function coverBox(s) {
    const prev = h('div', { class: 'thumb', style: 'width:110px;height:155px;background:#fff' },
      s.coverBg ? h('img', { src: fileSrc(s.coverBg), alt: '' }) : h('span', { style: 'font-size:.8rem;text-align:center;padding:.4rem' }, 'التصميم الافتراضي'));
    return h('div', { class: 'media-row', style: 'margin-bottom:1rem' }, prev, h('div', { style: 'flex:1;min-width:240px' },
      h('div', null, fileButton('image/*', s.coverBg ? 'تغيير صورة الخلفية' : 'رفع صورة خلفية', async (f) => { s.coverBg = await addFile(f, 'image'); changed(true); }), ' ',
        s.coverBg ? h('button', { class: 'btn btn-ghost btn-sm', onclick: () => { delete s.coverBg; changed(true); } }, 'إزالة الصورة') : ''),
      h('small', { class: 'muted', style: 'display:block;margin:.4rem 0' }, 'الأفضل صورة عمودية بمقاس A4 (مثل 2480×3508). تملأ الصفحة كاملة ويُكتب فوقها العنوان والاسم والعام.'),
      s.coverBg ? h('div', { class: 'grid2' },
        h('label', { class: 'field' }, h('span', null, 'لون النص فوق الصورة'),
          h('select', { class: 'inp', onchange: (e) => { s.coverText = e.target.value; changed(); } },
            h('option', { value: 'dark', selected: s.coverText !== 'light' }, 'داكن (لخلفية فاتحة)'),
            h('option', { value: 'light', selected: s.coverText === 'light' }, 'فاتح (لخلفية داكنة)'))),
        h('div', { class: 'field' }, h('span', null, 'خيارات'),
          h('label', null, h('input', { type: 'checkbox', checked: !!s.coverPanel, onchange: (e) => { s.coverPanel = e.target.checked; changed(); } }), ' إطار شفاف خلف النص'),
          h('label', null, h('input', { type: 'checkbox', checked: s.coverLogo !== false, onchange: (e) => { s.coverLogo = e.target.checked; changed(); } }), ' إظهار الشعار'))) : '',
      h('a', { class: 'btn btn-soft btn-sm', style: 'margin-top:.3rem', href: 'print.html?p=' + encodeURIComponent(st.slug) + '&scope=all&toc=0&sections=', target: '_blank', rel: 'noopener' }, icon('fa-solid fa-eye'), ' معاينة الغلاف (النسخة المنشورة)')));
  }

  function deletePortfolio() {
    const entry = st.draft.index.portfolios.find((p) => p.slug === st.slug);
    const name = (entry && entry.name) || st.slug;
    if (prompt('للتأكيد اكتبي: حذف\n(سيُحذف ملف «' + name + '» بعد النشر)') !== 'حذف') return;
    const slug = st.slug;
    st.draft.index.portfolios = st.draft.index.portfolios.filter((p) => p.slug !== slug);
    if (st.draft.index.default === slug) st.draft.index.default = (st.draft.index.portfolios[0] || {}).slug || '';
    delete st.draft.p[slug];
    if (st.remote.text['data/p/' + slug + '.json']) st.draft.deleted.push(slug);
    Object.keys(st.files).filter((p) => p.startsWith('files/' + slug + '/')).forEach((p) => delete st.files[p]);
    st.slug = st.draft.index.default || (st.draft.index.portfolios[0] || {}).slug || null;
    st.pageId = null; st.view = 'page';
    (st.slug ? ensurePortfolio(st.slug) : Promise.resolve()).then(() => changed(true));
  }

  /* ===== ملف جديد ===== */
  function modal(title, ...content) {
    const back = h('div', { class: 'modal-back', onclick: (e) => { if (e.target === back && !back.dataset.locked) back.remove(); } });
    const box = h('div', { class: 'modal' }, h('h2', null, title), ...content);
    back.append(box);
    document.body.append(back);
    return back;
  }

  async function newPortfolioDialog() {
    const name = h('input', { type: 'text', placeholder: 'مثال: نورة محمد' });
    const year = h('input', { type: 'text', placeholder: '1447 - 1448هـ' });
    const n = st.draft.index.portfolios.length + 1;
    let suggestion = 'p' + n;
    while (st.draft.index.portfolios.some((p) => p.slug === suggestion)) suggestion = 'p' + (+suggestion.slice(1) + 1);
    const slug = h('input', { type: 'text', dir: 'ltr', value: suggestion });
    const src = h('select', { class: 'inp' }, h('option', { value: '' }, 'القالب الأساسي'),
      st.draft.index.portfolios.map((p) => h('option', { value: p.slug }, 'نسخ هيكل: ' + (p.name || p.slug))));
    const err = h('p', { class: 'err' });
    const m = modal('ملف إنجاز جديد',
      h('label', { class: 'field' }, h('span', null, 'اسم الموظفة'), name),
      h('label', { class: 'field' }, h('span', null, 'العام الدراسي'), year),
      h('label', { class: 'field' }, h('span', null, 'المعرّف في الرابط'), slug, h('small', null, 'حروف إنجليزية وأرقام فقط، مثل: noura أو p2')),
      h('label', { class: 'field' }, h('span', null, 'البداية من'), src, h('small', null, 'نسخ الهيكل ينقل الأقسام والصفحات وعناوين الجداول والهوية، بدون المحتوى والملفات.')),
      err,
      h('div', { class: 'acts' },
        h('button', { class: 'btn', onclick: async () => {
          const sl = slug.value.trim().toLowerCase();
          if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(sl)) { err.textContent = 'المعرّف غير صالح.'; return; }
          if (PF.RESERVED.includes(sl)) { err.textContent = 'هذا المعرّف محجوز للموقع، اختاري غيره.'; return; }
          if (st.draft.index.portfolios.some((p) => p.slug === sl) || st.draft.p[sl]) { err.textContent = 'هذا المعرّف مستخدم.'; return; }
          let data;
          try {
            if (src.value) {
              await ensurePortfolio(src.value);
              data = structureOf(st.draft.p[src.value]);
            } else {
              data = JSON.parse(await st.gh.readText('data/template.json'));
            }
          } catch (e) { err.textContent = 'تعذر تحميل القالب: ' + e.message; return; }
          data.settings = data.settings || {};
          data.settings.employeeName = name.value.trim();
          data.settings.academicYear = year.value.trim();
          st.draft.p[sl] = data;
          st.draft.deleted = st.draft.deleted.filter((x) => x !== sl);
          st.draft.index.portfolios.push({ slug: sl, name: name.value.trim() || sl });
          if (!st.draft.index.default) st.draft.index.default = sl;
          st.remote.text['data/p/' + sl + '.json'] = st.remote.text['data/p/' + sl + '.json'] || null;
          m.remove();
          st.slug = sl; st.pageId = null; st.view = 'page';
          await ensurePortfolio(sl);
          changed(true);
          toast('تم إنشاء الملف — لا تنسي النشر بعد التعبئة.');
        } }, 'إنشاء'),
        h('button', { class: 'btn btn-ghost', onclick: () => m.remove() }, 'إلغاء')));
    name.focus();
  }

  function structureOf(src) {
    const d = clone(src);
    d.settings = { ...d.settings, employeeName: '', academicYear: '' };
    d.sections.forEach((s) => {
      s.id = uid('s');
      s.pages.forEach((p) => {
        p.id = uid('p');
        p.blocks = (p.blocks || []).filter((b) => b.type === 'table' || b.type === 'heading' || b.type === 'charter').map((b) => {
          if (b.type === 'charter') {
            const fresh = { ...PF.newCharter(), id: uid('b'), mode: b.mode || 'form' };
            if (b.form) Object.assign(fresh.form, { title: b.form.title, agency: b.form.agency, dept: b.form.dept });
            if (b.manual) fresh.manual = { title: b.manual.title, header: b.manual.header, rows: b.manual.header ? [b.manual.rows[0], b.manual.rows[0].map((c, j) => (j === 0 ? '1' : ''))] : [b.manual.rows[0].map(() => '')] };
            return fresh;
          }
          const nb = { ...b, id: uid('b') };
          if (b.type === 'table') nb.rows = b.rows.map((r, i) => r.map((c, j) => ((b.header && i === 0) || (!b.header && j === 0 && r.length === 2)) ? c : ''));
          if (b.type === 'table' && b.header) nb.rows = [nb.rows[0], nb.rows[0].map(() => '')];
          return nb;
        });
      });
    });
    return d;
  }

  /* ===== النسخ الاحتياطي ===== */
  function backupDialog() {
    const status = h('p', { class: 'muted' });
    const input = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true });
    input.addEventListener('change', async () => { if (input.files[0]) await restoreZip(input.files[0], status, m); });
    const m = modal('النسخة الاحتياطية',
      h('p', null, 'تنزيل نسخة كاملة من ملف الإنجاز الحالي (المحتوى مع الصور والمرفقات) في ملف ZIP واحد، أو استعادة نسخة سابقة.'),
      h('div', { class: 'acts' },
        h('button', { class: 'btn', onclick: () => downloadZip(status) }, icon('fa-solid fa-download'), ' تنزيل نسخة احتياطية'),
        h('button', { class: 'btn btn-soft', onclick: () => input.click() }, icon('fa-solid fa-upload'), ' استعادة من نسخة'), input),
      status,
      h('p', { class: 'muted', style: 'font-size:.88rem' }, 'الاستعادة تستبدل محتوى الملف الحالي بمحتوى النسخة، وتبقى كمسودة حتى تنشريها.'));
  }

  async function downloadZip(status) {
    try {
      status.textContent = 'جارٍ تجهيز النسخة…';
      await loadScript(LIBS.jszip);
      const d = D();
      const zip = new window.JSZip();
      zip.file('portfolio.json', JSON.stringify({ format: 'pf-backup-1', slug: st.slug, data: d }, null, 1));
      const refs = [...refsOf(d)];
      let i = 0;
      for (const p of refs) {
        i++;
        status.textContent = 'جارٍ جمع الملفات ' + i + ' / ' + refs.length + '…';
        let blob = st.files[p];
        if (!blob) {
          const r = await fetch(p, { cache: 'no-store' });
          if (!r.ok) { try { const t = await fetchRaw(p); blob = t; } catch (e) { continue; } } else blob = await r.blob();
        }
        zip.file(p, blob);
      }
      const out = await zip.generateAsync({ type: 'blob' });
      const a = h('a', { href: URL.createObjectURL(out), download: 'نسخة-' + (d.settings.employeeName || st.slug) + '-' + new Date().toISOString().slice(0, 10) + '.zip' });
      document.body.append(a); a.click(); a.remove();
      status.innerHTML = '<span class="ok">تم تنزيل النسخة الاحتياطية.</span>';
    } catch (e) {
      status.innerHTML = '<span class="err">تعذر إنشاء النسخة: ' + esc(e.message) + '</span>';
    }
  }
  async function fetchRaw(path) {
    const r = await fetch(st.gh.api + '/repos/' + st.gh.owner + '/' + st.gh.repo + '/contents/' + path + '?ref=' + st.gh.branch, { headers: { Authorization: 'Bearer ' + st.gh.token, Accept: 'application/vnd.github.raw+json' } });
    if (!r.ok) throw new Error('missing');
    return r.blob();
  }

  async function restoreZip(file, status, m) {
    try {
      await loadScript(LIBS.jszip);
      const zip = await window.JSZip.loadAsync(file);
      const meta = zip.file('portfolio.json');
      if (!meta) throw new Error('هذا الملف ليس نسخة احتياطية لملف إنجاز.');
      const pack = JSON.parse(await meta.async('string'));
      if (!pack.data || !pack.data.sections) throw new Error('محتوى النسخة غير صالح.');
      if (!confirm('سيُستبدل محتوى الملف الحالي بمحتوى النسخة. متابعة؟')) return;
      const map = {};
      const files = Object.keys(zip.files).filter((p) => p.startsWith('files/') && !zip.files[p].dir);
      for (const p of files) {
        const blob = await zip.file(p).async('blob');
        const ext = p.split('.').pop().toLowerCase();
        const type = Object.keys(EXT).find((k) => EXT[k] === ext) || '';
        const np = 'files/' + st.slug + '/' + p.split('/').pop();
        st.files[np] = type ? new Blob([blob], { type }) : blob;
        st.urls[np] = URL.createObjectURL(st.files[np]);
        map[p] = np;
      }
      const remap = (v) => (map[v] || v);
      const d = pack.data;
      d.settings.logo = remap(d.settings.logo);
      d.settings.printLogo = remap(d.settings.printLogo);
      if (d.settings.coverBg) d.settings.coverBg = remap(d.settings.coverBg);
      d.sections.forEach((s) => s.pages.forEach((p) => (p.blocks || []).forEach((b) => { if (b.src) b.src = remap(b.src); (b.images || []).forEach((x) => (x.src = remap(x.src))); })));
      st.draft.p[st.slug] = d;
      const entry = st.draft.index.portfolios.find((p) => p.slug === st.slug);
      if (entry && d.settings.employeeName) entry.name = d.settings.employeeName;
      st.pageId = null; await ensurePortfolio(st.slug);
      m.remove();
      changed(true);
      toast('تمت الاستعادة — راجعي المحتوى ثم انشريه.');
    } catch (e) {
      status.innerHTML = '<span class="err">' + esc(e.message) + '</span>';
    }
  }

  /* ===== النشر ===== */
  function collectChanges() {
    const changes = [];
    const idxText = stable(st.draft.index);
    // ملفات لم تعد مستخدمة في أي ملف إنجاز
    const used = new Set();
    for (const s in st.draft.p) refsOf(st.draft.p[s]).forEach((x) => used.add(x));
    const removed = new Set();
    for (const s in st.draft.p) {
      const t = st.remote.text['data/p/' + s + '.json'];
      if (t) refsOf(JSON.parse(t)).forEach((x) => { if (!used.has(x)) removed.add(x); });
    }
    st.draft.deleted.forEach((s) => {
      const t = st.remote.text['data/p/' + s + '.json'];
      if (t) refsOf(JSON.parse(t)).forEach((x) => { if (!used.has(x)) removed.add(x); });
      changes.push({ path: 'data/p/' + s + '.json', remove: true });
    });
    Object.keys(st.files).forEach((p) => { if (used.has(p)) changes.push({ path: p, blob: st.files[p] }); });
    removed.forEach((p) => { if (!st.files[p]) changes.push({ path: p, remove: true }); });
    for (const s in st.draft.p) {
      const txt = stable(st.draft.p[s]);
      if (txt !== st.remote.text['data/p/' + s + '.json']) changes.push({ path: 'data/p/' + s + '.json', text: txt + '\n', slug: s });
    }
    if (idxText !== st.remote.text['data/index.json']) changes.push({ path: 'data/index.json', text: idxText + '\n' });
    return changes;
  }

  function publishDialog() {
    const changes = collectChanges();
    if (!changes.length) { toast('لا توجد تعديلات للنشر.'); return; }
    const nFiles = changes.filter((c) => c.blob).length;
    const nDel = changes.filter((c) => c.remove).length;
    const bar = h('div', null);
    const status = h('p', { class: 'muted' });
    const go = h('button', { class: 'btn btn-gold' }, icon('fa-solid fa-cloud-arrow-up'), ' نشر الآن');
    const m = modal('نشر التعديلات',
      h('p', null, 'سيتم رفع كل التعديلات إلى الموقع دفعة واحدة:'),
      h('ul', null,
        h('li', null, 'تحديث المحتوى: ' + changes.filter((c) => c.text).length + ' ملف بيانات'),
        nFiles ? h('li', null, 'رفع ' + nFiles + ' ملف (صور ومرفقات)') : '',
        nDel ? h('li', null, 'حذف ' + nDel + ' ملف لم يعد مستخدمًا') : ''),
      h('div', { class: 'progress' }, bar), status,
      h('div', { class: 'acts' }, go, h('button', { class: 'btn btn-ghost', id: 'pubClose', onclick: () => m.remove() }, 'إلغاء')));
    go.onclick = async () => {
      go.disabled = true; m.dataset.locked = '1';
      try {
        // التنبيه فقط إذا تغيّر محتوى ملف الإنجاز نفسه من مكان آخر (رفع ملفات الموقع من GitHub لا يُعد تعارضًا)
        status.textContent = 'جارٍ التحقق من عدم وجود تعديلات أخرى على المحتوى…';
        const conflicts = await findConflicts(changes);
        if (conflicts.length && !confirm('تم تعديل محتوى ' + conflicts.join('، ') + ' من مكان آخر (جهاز أو متصفح آخر) بعد بدء تعديلاتك هذه.\nإذا تابعتِ ستحلّ تعديلاتك محل ذلك التعديل. متابعة؟')) { go.disabled = false; delete m.dataset.locked; status.textContent = ''; return; }
        status.textContent = 'جارٍ تجهيز روابط الملفات…';
        await addFolderPages(changes);
        const sha = await st.gh.commit(changes, 'تحديث ملف الإنجاز', (i, n, p) => {
          bar.style.width = Math.round((i / n) * 90) + '%';
          status.textContent = 'جارٍ الرفع (' + i + ' / ' + n + ')…';
        });
        bar.style.width = '100%';
        st.remote.sha = sha;
        st.restored = 'same';
        st.base = null;
        changes.forEach((c) => { if (c.text) st.remote.text[c.path] = c.text.replace(/\n$/, ''); if (c.remove && c.path.startsWith('data/p/')) delete st.remote.text[c.path]; });
        st.files = {};
        st.draft.deleted = [];
        await saveDraft();
        await idb.del(draftKey());
        status.innerHTML = '<span class="ok">تم النشر بنجاح ✔ — يظهر التحديث للزوار خلال دقيقة إلى دقيقتين.</span>';
        go.remove(); delete m.dataset.locked;
        const cl = m.querySelector('#pubClose'); if (cl) cl.textContent = 'إغلاق';
        render();
      } catch (e) {
        console.error(e);
        go.disabled = false; delete m.dataset.locked;
        status.innerHTML = '<span class="err">تعذر النشر: ' + esc(e.status === 401 ? 'انتهت صلاحية المفتاح.' : e.message) + ' — تعديلاتك ما زالت محفوظة على هذا الجهاز.</span>';
      }
    };
  }

  function baseTexts() {
    const out = {};
    const src = st.base || {};
    for (const k in st.remote.text) out[k] = k in src ? src[k] : st.remote.text[k];
    for (const k in src) if (!(k in out)) out[k] = src[k];
    return out;
  }
  async function findConflicts(changes) {
    const base = baseTexts();
    const names = [];
    for (const c of changes) {
      if (!c.text || !c.path.startsWith('data/')) continue;
      let cur = null;
      try { cur = stable(JSON.parse(await st.gh.readText(c.path))); } catch (e) { if (e.status !== 404) throw e; }
      const was = base[c.path] === undefined ? null : base[c.path];
      if (cur !== was) {
        if (c.path === 'data/index.json') names.push('قائمة الملفات');
        else {
          const sl = c.path.replace('data/p/', '').replace('.json', '');
          const e = st.draft.index.portfolios.find((p) => p.slug === sl);
          names.push('ملف «' + ((e && e.name) || sl) + '»');
        }
      }
    }
    return names;
  }

  /* صفحة قصيرة لكل ملف إنجاز: portfolio/<المعرّف>/ — نسخة من صفحة العرض تقرأ من المجلد الأعلى */
  async function addFolderPages(changes) {
    const tpl = await st.gh.readText('index.html');
    for (const p of st.draft.index.portfolios) {
      const page = tpl
        .replace(/(href|src)="assets\//g, '$1="../assets/')
        .replace('<script src="../assets/js/common.js">', '<script>window.PF_ROOT = "../"; window.PF_SLUG = ' + JSON.stringify(p.slug) + ';</script>\n<script src="../assets/js/common.js">');
      changes.push({ path: p.slug + '/index.html', text: page });
    }
    for (const slug of st.draft.deleted) {
      try { await st.gh.readText(slug + '/index.html'); changes.push({ path: slug + '/index.html', remove: true }); } catch (e) { /* غير موجودة */ }
    }
  }

  async function discardAll() {
    if (!confirm('تجاهل كل التعديلات غير المنشورة والرجوع إلى النسخة المنشورة؟')) return;
    await idb.del(draftKey());
    location.reload();
  }

  window.addEventListener('beforeunload', () => { clearTimeout(saveTimer); if (st.cfg) saveDraft(); });

  /* ===== البدء ===== */
  const saved = JSON.parse(localStorage.getItem(CFG_KEY) || 'null');
  if (saved && saved.token && saved.owner && saved.repo) start(saved); else loginView();
})();
