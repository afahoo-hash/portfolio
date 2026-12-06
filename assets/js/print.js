/* النسخة الطباعية: بناء المحتوى، التقسيم إلى صفحات A4 (Paged.js)، الطباعة، ودمج مرفقات PDF الأصلية */
(async function () {
  'use strict';
  const { esc, sanitize, LIBS, loadScript, renderTable, youtubeId, absUrl, pageHasContent } = PF;
  const $ = (id) => document.getElementById(id);
  const statusEl = $('status');
  const params = new URLSearchParams(location.search);
  const scope = params.get('scope') === 'page' ? 'page' : 'all';
  const mode = params.get('mode') || '';
  const pageId = params.get('page');
  const DPI = 170;

  const setStatus = (html, cls) => { statusEl.innerHTML = html; statusEl.className = 'status ' + (cls || ''); };

  let data, slug;
  try {
    const index = await PF.loadIndex();
    slug = PF.currentSlug(index);
    data = await PF.loadPortfolio(slug);
  } catch (e) {
    setStatus('تعذر تحميل ملف الإنجاز.', 'err');
    return;
  }
  const S = data.settings || {};
  PF.settings = S;
  PF.applyTheme(S);
  document.title = 'النسخة الطباعية — ' + (S.title || 'ملف الإنجاز') + (S.employeeName ? ' — ' + S.employeeName : '');

  /* ===== الخيارات ===== */
  const selSecs = params.has('sections') ? params.get('sections').split(',').filter(Boolean) : data.sections.map((s) => s.id);
  const withCover = scope === 'all' && params.get('cover') !== '0';
  const withToc = scope === 'all' && params.get('toc') !== '0';
  const withClosing = scope === 'all' && S.closing !== false && params.get('closing') !== '0';

  if (scope === 'all') {
    $('uiTitle').innerHTML = '<i class="fa-solid fa-book"></i> النسخة الكاملة — ' + esc(S.employeeName || S.title || '');
    $('opts').innerHTML =
      '<label><input type="checkbox" id="oCover"' + (withCover ? ' checked' : '') + '> الغلاف</label>' +
      '<label><input type="checkbox" id="oToc"' + (withToc ? ' checked' : '') + '> الفهرس</label>' +
      (S.closing !== false ? '<label><input type="checkbox" id="oClosing"' + (withClosing ? ' checked' : '') + '> صفحة الختام</label>' : '') +
      '<span style="color:#94a3a8">|</span>' +
      data.sections.map((s) => '<label><input type="checkbox" class="oSec" value="' + esc(s.id) + '"' + (selSecs.includes(s.id) ? ' checked' : '') + '> ' + esc(s.title) + '</label>').join('');
    $('btnApply').onclick = () => {
      const p = new URLSearchParams(location.search);
      p.set('cover', $('oCover').checked ? '1' : '0');
      p.set('toc', $('oToc').checked ? '1' : '0');
      if ($('oClosing')) p.set('closing', $('oClosing').checked ? '1' : '0');
      p.set('sections', [...document.querySelectorAll('.oSec:checked')].map((x) => x.value).join(','));
      location.search = p.toString();
    };
    if (params.get('sections') || params.get('cover') || params.get('toc') || params.get('closing')) $('optsBox').open = true;
  } else {
    $('optsBox').style.display = 'none';
    const f = PF.findPage(data, pageId);
    $('uiTitle').innerHTML = '<i class="fa-solid fa-file-lines"></i> ' + esc(f ? f.page.title : 'الصفحة');
  }

  /* ===== تجهيز المرفقات: صفحات PDF تُرسم مؤقتًا للمعاينة والطباعة الورقية ===== */
  let pdfjs = null;
  async function getPdfjs() {
    if (!pdfjs) {
      pdfjs = await import(LIBS.pdfjs);
      const wrapper = URL.createObjectURL(new Blob(['import "' + LIBS.pdfjsWorker + '";'], { type: 'text/javascript' }));
      pdfjs.GlobalWorkerOptions.workerPort = new Worker(wrapper, { type: 'module' });
    }
    return pdfjs;
  }
  const rasterCache = {};
  async function rasterize(src) {
    if (rasterCache[src]) return rasterCache[src];
    rasterCache[src] = (async () => {
      const lib = await getPdfjs();
      const doc = await lib.getDocument({ url: src }).promise;
      const out = [];
      for (let k = 1; k <= doc.numPages; k++) {
        const page = await doc.getPage(k);
        const vp = page.getViewport({ scale: DPI / 72 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(vp.width);
        canvas.height = Math.floor(vp.height);
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
        out.push({ url: URL.createObjectURL(blob), w: canvas.width, h: canvas.height, land: canvas.width > canvas.height });
        page.cleanup();
      }
      doc.cleanup();
      return out;
    })();
    return rasterCache[src];
  }

  /* ===== بناء محتوى النسخة الطباعية ===== */
  const HEAD_MM = { sec: 17, pg: 13, h: 10 };
  let qrLoaded = false;

  function qrSvg(text) {
    const q = window.qrcode(0, 'M');
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
  }

  const st = { afterAtt: false };
  async function buildPageBody(page, pend) {
    /* pend: عناوين لم يأتِ بعدها محتوى بعد — تُلحق بأول محتوى، وإن كان مرفقًا تُوضع أعلى صفحته لتجنب صفحة شبه فارغة */
    let html = '';
    let hadHeading = false;
    // بعد صفحة مرفق يبدأ المحتوى التالي في صفحة جديدة
    let articleBreak = false;
    const open = () => {
      if (!st.afterAtt) return '';
      st.afterAtt = false;
      if (!html) { articleBreak = true; return ''; } // الفاصل على عنصر الصفحة نفسه لتجنب صفحة فارغة
      html += '<div class="after-att">';
      return '</div>';
    };
    let closer = '';
    const flush = () => { closer += open(); html += pend.html; pend.html = ''; pend.mm = 0; pend.sectionStart = false; };
    for (const b of page.blocks || []) {
      if (b.type === 'heading') {
        if (b.text) { pend.html += '<h3 class="b-heading">' + esc(b.text) + '</h3>'; pend.mm += HEAD_MM.h; hadHeading = true; }
        continue;
      }
      if (b.type === 'pdf' && !b.qr) {
        if (!b.src) continue;
        let pages;
        try { pages = await rasterize(b.src); } catch (e) {
          flush();
          html += '<div class="att-missing">تعذر تحميل المرفق: ' + esc(b.title || b.src) + '</div>';
          continue;
        }
        html += closer; closer = '';
        pages.forEach((r, k) => {
          const first = k === 0 && pend.html;
          const base = r.land ? 161 : 248;
          const maxH = first ? Math.max(60, base - pend.mm) : base;
          const brk = first && pend.sectionStart ? ' style="break-before:auto"' : '';
          html += '<div class="att-page ' + (r.land ? 'land' : 'port') + '"' + brk + '>' + (first ? pend.html : '') +
            '<img src="' + r.url + '" style="max-height:' + maxH + 'mm" data-src="' + esc(b.src) + '" data-k="' + k + '" data-w="' + r.w + '" data-h="' + r.h + '" alt=""></div>';
          if (first) { pend.html = ''; pend.mm = 0; pend.sectionStart = false; }
        });
        st.afterAtt = true;
        continue;
      }
      let part = '';
      switch (b.type) {
        case 'charter': part = PF.renderCharter(b); break;
        case 'text': if (b.html) part = '<div class="b-text">' + sanitize(b.html) + '</div>'; break;
        case 'table': {
          part = renderTable(b);
          if (part && (b.rows || []).length <= 14) part = part.replace('<table class="b-table', '<table class="b-table small');
          break;
        }
        case 'image':
          if (b.src) part = '<figure class="b-image"><img src="' + esc(b.src) + '" alt="">' + (b.caption ? '<figcaption>' + esc(b.caption) + '</figcaption>' : '') + '</figure>';
          break;
        case 'evidence': {
          const imgs = (b.images || []).filter((x) => x.src);
          const fig = (x) => '<figure><img src="' + esc(x.src) + '" alt="">' + (x.caption ? '<figcaption>' + esc(x.caption) + '</figcaption>' : '') + '</figure>';
          const top = '<div class="ev-head">' + esc(b.title || 'شاهد') + '</div>' + (b.desc ? '<p class="ev-desc">' + esc(b.desc) + '</p>' : '');
          // العنوان والوصف يبقيان مع أول صف من الصور فلا ينفصل العنوان وحده في آخر الصفحة
          part = '<section class="b-evidence' + (imgs.length <= 2 ? ' small' : '') + '">' +
            (imgs.length > 2
              ? '<div class="ev-keep">' + top + '<div class="ev-grid">' + imgs.slice(0, 2).map(fig).join('') + '</div></div><div class="ev-grid">' + imgs.slice(2).map(fig).join('') + '</div>'
              : top + (imgs.length ? '<div class="ev-grid' + (imgs.length === 1 ? ' one' : '') + '">' + imgs.map(fig).join('') + '</div>' : '')) +
            '</section>';
          break;
        }
        case 'pdf': {
          if (!b.src) break;
          if (!qrLoaded) { await loadScript(LIBS.qrcode); qrLoaded = true; }
          const url = /^https?:/i.test(b.src) ? b.src : absUrl(b.src);
          part = '<div class="qr-block"><div class="qr">' + qrSvg(url) + '</div><div class="qr-text"><strong>' + esc(b.title || 'ملف PDF') + '</strong>' +
            '<span>' + (b.pages ? b.pages + ' صفحات — ' : '') + 'امسح الرمز بكاميرا الجوال لفتح الملف</span></div></div>';
          break;
        }
        case 'audio':
        case 'video': {
          if (!b.src) break;
          if (!qrLoaded) { await loadScript(LIBS.qrcode); qrLoaded = true; }
          const url = youtubeId(b.src) || /^https?:/i.test(b.src) ? b.src : absUrl(b.src);
          const label = b.type === 'audio' ? 'مقطع صوتي' : 'مقطع مرئي';
          part = '<div class="qr-block"><div class="qr">' + qrSvg(url) + '</div><div class="qr-text"><strong>' + esc(b.title || label) + '</strong>' +
            '<span>' + label + ' — امسح الرمز بكاميرا الجوال لتشغيله</span></div></div>';
          break;
        }
      }
      if (part) { flush(); html += part; }
    }
    if (pend.html && (html || hadHeading)) flush();
    return { html: html + closer, articleBreak };
  }

  // صفحة نصية قصيرة (مقدمة، بيانات، رؤية…): تُوزَّع على مساحة الصفحة بدل أن تتكدس في أعلاها
  function isShortPage(p) {
    const bl = (p.blocks || []).filter((b) => b.type !== 'heading' || b.text);
    if (!bl.length || bl.some((b) => !['text', 'heading', 'table'].includes(b.type))) return false;
    let chars = 0, rows = 0;
    bl.forEach((b) => {
      if (b.type === 'text') chars += String(b.html || '').replace(/<[^>]+>/g, '').length;
      if (b.type === 'heading') chars += 60;
      if (b.type === 'table') { rows += (b.rows || []).length; chars += (b.rows || []).flat().join('').length; }
    });
    return chars < 1700 && rows <= 14;
  }

  async function buildContent() {
    const runHead = '<div class="run-head"><img src="' + esc(S.printLogo || S.logo || 'assets/img/moe-logo.png') + '" alt=""><span class="rh-title">' + esc(S.title || 'ملف الإنجاز') + '</span>' +
      (S.employeeName ? '<span class="rh-name">' + esc(S.employeeName) + '</span>' : '') + '<span class="rh-bar"></span></div>';
    let html = '';
    let headPlaced = false;
    const head = () => { if (headPlaced) return ''; headPlaced = true; return runHead; };

    if (withCover) {
      const bg = S.coverBg;
      const cls = ['cover', bg ? 'has-bg' : 'plain', S.coverText === 'light' ? 'txt-light' : 'txt-dark', bg && S.coverPanel ? 'with-panel' : ''].filter(Boolean).join(' ');
      html += '<section class="' + cls + '">' + head() +
        (bg ? '<img class="c-bg" src="' + esc(bg) + '" alt="">' : '<div class="c-deco d1"></div><div class="c-deco d2"></div><div class="c-frame"></div>') +
        '<div class="c-box">' +
        (S.coverLogo !== false ? '<img class="c-logo" src="' + esc(S.printLogo || S.logo || 'assets/img/moe-logo.png') + '" alt="">' : '') +
        '<h1 class="c-title">' + esc(S.title || 'ملف الإنجاز') + '</h1>' +
        '<div class="c-div"><span></span><i></i><span></span></div>' +
        (S.employeeName ? '<div class="c-name">' + esc(S.employeeName) + '</div>' : '') +
        (S.academicYear ? '<div class="c-year">العام الدراسي ' + esc(S.academicYear) + '</div>' : '') +
        '</div>' + (bg ? '' : '<div class="c-foot"></div>') + '</section>';
    }

    let sections;
    if (scope === 'page') {
      const f = PF.findPage(data, pageId);
      sections = f ? [{ id: f.section.id, title: f.section.title, pages: [f.page], single: true }] : [];
    } else {
      sections = data.sections.filter((s) => selSecs.includes(s.id)).map((s) => ({ id: s.id, title: s.title, pages: s.pages.filter(pageHasContent) })).filter((s) => s.pages.length);
    }

    if (withToc && sections.length) {
      html += '<nav class="toc">' + head() + '<h1>الفهرس</h1><ul>' + sections.map((s) =>
        '<li class="toc-sec"><a href="#sec-' + esc(s.id) + '"><span class="t">' + esc(s.title) + '</span><span class="dots"></span></a></li>' +
        s.pages.map((p) => '<li class="toc-page"><a href="#pg-' + esc(p.id) + '"><span class="t">' + esc(p.title) + '</span><span class="dots"></span></a></li>').join('')
      ).join('') + '</ul></nav>';
    }

    let body = '';
    let first = !withCover && !withToc;
    const ORD = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس', 'السابع', 'الثامن', 'التاسع', 'العاشر'];
    for (const [si, s] of sections.entries()) {
      // كل قسم من أقسام الموقع يبدأ بصفحة فاصلة خاصة به
      if (!s.single) {
        body += '<section class="sec-divider' + (first ? ' first-in-scope' : '') + '" id="sec-' + esc(s.id) + '">' + head() +
          '<div class="sd-num">القسم ' + (ORD[si] || (si + 1)) + '</div>' +
          '<h1 class="sd-title">' + esc(s.title) + '</h1><div class="sd-line"></div>' +
          '<ul class="sd-list">' + s.pages.map((p) => '<li>' + esc(p.title) + '</li>').join('') + '</ul></section>';
        first = false;
      }
      // كل صفحة من صفحات الموقع تبدأ في صفحة مطبوعة مستقلة
      for (const p of s.pages) {
        setStatus('جارٍ تجهيز: ' + esc(p.title) + '…');
        st.afterAtt = false;
        const pend = { html: head() + '<h2 class="pg-title" id="pg-' + esc(p.id) + '">' + esc(p.title) + '</h2>', mm: HEAD_MM.pg, sectionStart: true };
        const r = await buildPageBody(p, pend);
        let inner = r.html;
        if (!inner && scope === 'page') inner = pend.html + '<p class="empty-doc">لا يوجد محتوى في هذه الصفحة بعد.</p>';
        if (inner) { body += '<article class="p-page' + (first ? ' first-in-scope' : '') + (isShortPage(p) ? ' p-short' : '') + '">' + inner + '</article>'; first = false; }
      }
    }
    if (withClosing && body) {
      const bg = S.coverBg;
      const cls = ['cover', 'closing', bg ? 'has-bg' : 'plain', S.coverText === 'light' ? 'txt-light' : 'txt-dark', bg && S.coverPanel ? 'with-panel' : ''].filter(Boolean).join(' ');
      body += '<section class="' + cls + '">' +
        (bg ? '<img class="c-bg" src="' + esc(bg) + '" alt="">' : '<div class="c-deco d1"></div><div class="c-deco d2"></div><div class="c-frame"></div>') +
        '<div class="c-box"><div class="cl-text">' + esc(S.closingText || 'الحمد لله') + '</div>' +
        '<div class="c-div"><span></span><i></i><span></span></div>' +
        (S.employeeName ? '<div class="cl-name">' + esc(S.employeeName) + '</div>' : '') +
        '</div>' + (bg ? '' : '<div class="c-foot"></div>') + '</section>';
    }
    if (!body && !withCover) body = '<div>' + head() + '<p class="empty-doc">لا يوجد محتوى للطباعة بعد.</p></div>';
    return html + body;
  }

  /* Chrome لا يطبّق مقاس الصفحات الأفقية إن وُجدت قاعدة @page عامة فيها size،
     لذلك نحذف القواعد العامة ونعطي كل صفحة اسمًا بمقاسها (عمودي أو أفقي) */
  function fixPrintPageSizes() {
    for (const sh of document.styleSheets) {
      let rules;
      try { rules = sh.cssRules; } catch (e) { continue; }
      for (let i = rules.length - 1; i >= 0; i--) {
        const r = rules[i];
        if (r.type === 6 && !r.selectorText) sh.deleteRule(i);
      }
    }
    const st = document.createElement('style');
    st.textContent =
      '@page { margin: 0 }' +
      '@page pfPortrait { size: 210mm 297mm; margin: 0 }' +
      '@page pfLandscape { size: 297mm 210mm; margin: 0 }' +
      '@media print {' +
      ' html, body, .pagedjs_pages { height: auto !important; min-height: 0 !important; max-height: none !important; }' +
      ' .pagedjs_pages > .pagedjs_page { page: pfPortrait; width: 210mm !important; height: 296.9mm !important; min-height: 0 !important; max-height: none !important; overflow: hidden; }' +
      ' .pagedjs_pages > .pagedjs_page.pagedjs_landscape_page { page: pfLandscape; width: 297mm !important; height: 209.9mm !important; }' +
      '}';
    document.head.appendChild(st);
  }

  /* ===== التقسيم إلى صفحات ===== */
  let pageMap = [];
  let totalPages = 0;
  try {
    await loadScript(LIBS.paged);
    await Promise.all(['400', '500', '700', '800'].map((w) => document.fonts.load(w + ' 16px Tajawal')));
    const html = await buildContent();
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    // تحميل الصور مسبقًا حتى يُحسب توزيعها على الصفحات بدقة
    await Promise.all([...tpl.content.querySelectorAll('img')].map((im) => new Promise((res) => {
      const i = new Image();
      i.onload = () => { im.setAttribute('width', i.naturalWidth); im.setAttribute('height', i.naturalHeight); res(); };
      i.onerror = res;
      i.src = im.getAttribute('src');
    })));
    setStatus('جارٍ توزيع المحتوى على صفحات A4…');
    // تكرار رأس الجدول في أعلى كل صفحة عند انقسام الجدول
    class RepeatTableHead extends window.PagedModule.Handler {
      renderNode(clone, node) {
        if (!clone || clone.nodeType !== 1 || clone.nodeName !== 'TR') return;
        const table = clone.closest('table');
        if (!table || !table.hasAttribute('data-split-from') || table.querySelector('thead')) return;
        const srcHead = node.closest && node.closest('table') && node.closest('table').querySelector('thead');
        if (!srcHead || srcHead.contains(node)) return;
        const h = srcHead.cloneNode(true);
        [h, ...h.querySelectorAll('*')].forEach((el) => { el.removeAttribute('data-ref'); el.removeAttribute('id'); });
        table.insertBefore(h, table.firstChild);
      }
    }
    window.PagedModule.registerHandlers(RepeatTableHead);
    const previewer = new window.PagedModule.Previewer();
    const flow = await previewer.preview(tpl.content, ['assets/css/print.css'], $('preview'));
    fixPrintPageSizes();
    const pages = [...$('preview').querySelectorAll('.pagedjs_page')];
    totalPages = pages.length;
    pageMap = [];
    pages.forEach((pg, i) => {
      const im = pg.querySelector('.att-page img[data-src]');
      if (im) pageMap.push({ index: i, src: im.dataset.src, k: +im.dataset.k, w: +im.dataset.w, h: +im.dataset.h });
    });
    setStatus('المعاينة جاهزة — عدد الصفحات: <b>' + totalPages + '</b>' + (pageMap.length ? ' (منها ' + pageMap.length + ' صفحة مرفقات)' : ''), 'ok');
    $('btnPrint').disabled = false;
    $('btnPdf').disabled = false;
    if (pageMap.length) $('btnMergeShow').style.display = '';
    window.__printReady = { totalPages, pageMap };
  } catch (e) {
    console.error(e);
    setStatus('حدث خطأ أثناء تجهيز النسخة الطباعية: ' + esc(e.message || e), 'err');
    return;
  }

  /* ===== الطباعة والتصدير ===== */
  let pdfMode = false;
  $('btnPrint').onclick = () => { pdfMode = false; $('tipPdf').classList.remove('show'); window.print(); };
  $('btnPdf').onclick = () => {
    pdfMode = true;
    $('tipMerge').textContent = pageMap.length ? ' بعد الحفظ ستظهر لك خانة لدمج صفحات المرفقات الأصلية — أفلتي فيها الملف المحفوظ.' : '';
    $('tipPdf').classList.add('show');
    setTimeout(() => window.print(), 50);
  };
  window.addEventListener('afterprint', () => { if (pdfMode && pageMap.length) showMerge(); });
  $('btnMergeShow').onclick = showMerge;
  function showMerge() { $('merge').classList.add('show'); $('merge').scrollIntoView({ block: 'nearest' }); }
  if (mode === 'pdf') { $('tipMerge').textContent = pageMap.length ? ' بعد الحفظ أفلتي الملف المحفوظ في خانة الدمج.' : ''; $('tipPdf').classList.add('show'); }

  /* ===== دمج صفحات المرفقات الأصلية ===== */
  const drop = $('drop');
  drop.onclick = () => $('mergeInput').click();
  $('mergeInput').onchange = (e) => e.target.files[0] && doMerge(e.target.files[0]);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) doMerge(f); };

  const mStatus = (h, cls) => { $('mergeStatus').innerHTML = h; $('mergeStatus').className = 'status ' + (cls || ''); };

  async function doMerge(file) {
    try {
      mStatus('جارٍ الدمج…');
      await loadScript(LIBS.pdflib);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const result = await mergeAttachments(bytes, pageMap, totalPages);
      const name = (S.title || 'ملف الإنجاز') + (S.employeeName ? ' - ' + S.employeeName : '') + (scope === 'page' ? ' - صفحة' : '') + '.pdf';
      const url = URL.createObjectURL(new Blob([result.bytes], { type: 'application/pdf' }));
      const a = document.createElement('a');
      a.href = url; a.download = name.replace(/[\\/:*?"<>|]/g, '');
      document.body.appendChild(a); a.click(); a.remove();
      mStatus('تم الدمج وتنزيل الملف النهائي ✔ — دُمجت ' + result.replaced + ' صفحة من المرفقات الأصلية.' +
        (result.kept.length ? '<br><span class="err">بقيت ' + result.kept.length + ' صفحة كصورة لأن ملفها الأصلي محمي أو تعذر قراءته: ' + esc(result.kept.join('، ')) + '</span>' : '') +
        ' <a href="' + url + '" download="' + esc(name) + '">تنزيل مرة أخرى</a>', 'ok');
    } catch (e) {
      console.error(e);
      mStatus(esc(e.message || String(e)), 'err');
    }
  }

  /* يستبدل الصورة المؤقتة في كل صفحة مرفق بصفحة PDF الأصلية (متجهة، بنصها الحقيقي) في المكان نفسه */
  async function mergeAttachments(bytes, map, expected) {
    const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef, PDFStream, PDFNumber } = window.PDFLib;
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    if (doc.getPageCount() !== expected) {
      throw new Error('عدد صفحات الملف المحفوظ (' + doc.getPageCount() + ') لا يطابق المعاينة (' + expected + '). تأكدي أنك حفظتِ كل الصفحات من هذه النافذة نفسها، بمقياس افتراضي.');
    }
    const ctx = doc.context;
    const srcDocs = {};
    const loadSrc = async (src) => {
      if (!(src in srcDocs)) {
        srcDocs[src] = (async () => {
          const r = await fetch(src);
          if (!r.ok) throw new Error('fetch');
          const d = await PDFDocument.load(new Uint8Array(await r.arrayBuffer()), { ignoreEncryption: true });
          if (d.isEncrypted) throw new Error('encrypted');
          return d;
        })().catch(() => null);
      }
      return srcDocs[src];
    };

    // البحث عن الصورة المؤقتة داخل موارد الصفحة (وما بداخلها من نماذج)
    function findImage(resources, w, h, seen) {
      if (!(resources instanceof PDFDict)) return null;
      const xo = resources.lookup(PDFName.of('XObject'));
      if (!(xo instanceof PDFDict)) return null;
      let best = null;
      for (const [key, val] of xo.entries()) {
        const obj = val instanceof PDFRef ? ctx.lookup(val) : val;
        if (!(obj instanceof PDFStream)) continue;
        const st = obj.dict.lookup(PDFName.of('Subtype'));
        if (st === PDFName.of('Image')) {
          const W = obj.dict.lookup(PDFName.of('Width')), H = obj.dict.lookup(PDFName.of('Height'));
          const ww = W && W.asNumber(), hh = H && H.asNumber();
          if (ww === w && hh === h) return { dict: xo, key, exact: true };
          if (!best || ww * hh > best.area) best = { dict: xo, key, area: ww * hh };
        } else if (st === PDFName.of('Form') && val instanceof PDFRef && !seen.has(val.toString())) {
          seen.add(val.toString());
          const r = findImage(obj.dict.lookup(PDFName.of('Resources')), w, h, seen);
          if (r && r.exact) return r;
          if (r && (!best || r.area > best.area)) best = r;
        }
      }
      return best;
    }

    // مصفوفة تحويل تضع صفحة المرفق في المربع (0..1) الذي كانت الصورة تُرسم فيه، مع مراعاة تدوير الصفحة
    function unitMatrix(page) {
      const cb = page.getCropBox();
      const x0 = cb.x, y0 = cb.y, W = cb.width, H = cb.height;
      const rot = ((page.getRotation().angle % 360) + 360) % 360;
      if (rot === 90) return [0, -1 / W, 1 / H, 0, -y0 / H, 1 + x0 / W];
      if (rot === 180) return [-1 / W, 0, 0, -1 / H, 1 + x0 / W, 1 + y0 / H];
      if (rot === 270) return [0, 1 / W, -1 / H, 0, 1 + y0 / H, -x0 / W];
      return [1 / W, 0, 0, 1 / H, -x0 / W, -y0 / H];
    }

    let replaced = 0;
    const kept = [];
    const embCache = {};
    for (const m of map) {
      const src = await loadSrc(m.src);
      const label = decodeURIComponent(m.src.split('/').pop()) + ' ص' + (m.k + 1);
      if (!src || m.k >= src.getPageCount()) { kept.push(label); continue; }
      const page = doc.getPage(m.index);
      const hit = findImage(page.node.Resources(), m.w, m.h, new Set());
      if (!hit) { kept.push(label); continue; }
      const ck = m.src + '#' + m.k;
      if (!embCache[ck]) {
        const sp = src.getPage(m.k);
        const cb = sp.getCropBox();
        const emb = await doc.embedPage(sp, { left: cb.x, bottom: cb.y, right: cb.x + cb.width, top: cb.y + cb.height }, unitMatrix(sp));
        await emb.embed();
        embCache[ck] = emb.ref;
      }
      hit.dict.set(hit.key, embCache[ck]);
      replaced++;
    }

    // حذف الصور المؤقتة التي لم تعد مستخدمة حتى لا يزيد حجم الملف
    const reach = new Set();
    const stack = [ctx.trailerInfo.Root, ctx.trailerInfo.Info].filter(Boolean);
    while (stack.length) {
      const o = stack.pop();
      if (o instanceof PDFRef) {
        const k = o.toString();
        if (reach.has(k)) continue;
        reach.add(k);
        const t = ctx.lookup(o);
        if (t) stack.push(t);
      } else if (o instanceof PDFDict) {
        for (const [, v] of o.entries()) stack.push(v);
      } else if (o instanceof PDFArray) {
        for (let i = 0; i < o.size(); i++) stack.push(o.get(i));
      } else if (o instanceof PDFStream) {
        stack.push(o.dict);
      }
    }
    for (const [ref] of ctx.enumerateIndirectObjects()) {
      if (!reach.has(ref.toString())) ctx.delete(ref);
    }
    const out = await doc.save({ useObjectStreams: true });
    return { bytes: out, replaced, kept };
  }
  window.__mergeAttachments = mergeAttachments;
})();
