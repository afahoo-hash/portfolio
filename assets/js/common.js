/* ملف الإنجاز — دوال مشتركة بين العرض والتحرير والطباعة */
(function () {
  'use strict';

  const LIBS = {
    paged: 'https://cdn.jsdelivr.net/npm/pagedjs@0.4.3/dist/paged.min.js',
    pdflib: 'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js',
    fontkit: 'https://cdn.jsdelivr.net/npm/@pdf-lib/fontkit@1.1.1/dist/fontkit.umd.min.js',
    pdfjs: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs',
    pdfjsWorker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs',
    qrcode: 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js',
    jszip: 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js'
  };

  const BLOCK_TYPES = {
    charter: 'ميثاق الأداء',
    heading: 'عنوان',
    text: 'نص',
    table: 'جدول',
    image: 'صورة',
    evidence: 'شاهد',
    pdf: 'ملف PDF',
    audio: 'مقطع صوتي',
    video: 'مقطع مرئي'
  };

  const loaded = {};
  function loadScript(url) {
    if (!loaded[url]) {
      loaded[url] = new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = url;
        s.onload = resolve;
        s.onerror = () => reject(new Error('تعذر تحميل مكتبة: ' + url));
        document.head.appendChild(s);
      });
    }
    return loaded[url];
  }

  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* تنظيف النص المنسق: يسمح فقط بوسوم التنسيق البسيطة */
  const ALLOWED = { P: 1, BR: 1, STRONG: 1, B: 1, EM: 1, I: 1, U: 1, UL: 1, OL: 1, LI: 1, DIV: 1, SPAN: 1 };
  function sanitize(html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = String(html || '');
    const walk = (node) => {
      [...node.childNodes].forEach((ch) => {
        if (ch.nodeType === 1) {
          if (!ALLOWED[ch.tagName]) {
            if (/^(SCRIPT|STYLE|IFRAME|OBJECT|EMBED|LINK|META)$/.test(ch.tagName)) { ch.remove(); return; }
            const frag = document.createDocumentFragment();
            while (ch.firstChild) frag.appendChild(ch.firstChild);
            ch.replaceWith(frag);
            walk(node);
            return;
          }
          [...ch.attributes].forEach((a) => ch.removeAttribute(a.name));
          walk(ch);
        } else if (ch.nodeType !== 3) {
          ch.remove();
        }
      });
    };
    walk(tpl.content);
    let out = tpl.innerHTML.replace(/<(div|span)>/g, (m, t) => (t === 'div' ? '<p>' : '')).replace(/<\/(div|span)>/g, (m, t) => (t === 'div' ? '</p>' : ''));
    return out;
  }

  function uid(prefix) {
    return (prefix || 'x') + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function youtubeId(url) {
    const m = String(url || '').match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([\w-]{6,})/);
    return m ? m[1] : null;
  }

  function isExternal(src) { return /^https?:\/\//i.test(String(src || '')); }

  /* يحوّل مسار ملف إلى رابط. في لوحة التحرير يمكن تمرير خريطة للملفات غير المنشورة */
  /* صفحة الملف القصيرة (مثل portfolio/noura/) تقع داخل مجلد، فالمسارات تبدأ من المجلد الأعلى */
  const ROOT = window.PF_ROOT || '';
  function fileUrl(src, overrides) {
    if (!src) return '';
    if (overrides && overrides[src]) return overrides[src];
    if (/^(https?:|blob:|data:|\/)/i.test(src)) return src;
    return ROOT + src;
  }

  function absUrl(src) {
    try { return new URL(src, location.href).href; } catch (e) { return src; }
  }

  async function fetchJSON(path) {
    const sep = path.includes('?') ? '&' : '?';
    const r = await fetch(path + sep + 'v=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error('تعذر تحميل ' + path);
    return r.json();
  }

  async function loadIndex() { return fetchJSON(ROOT + 'data/index.json'); }
  async function loadPortfolio(slug) { return fetchJSON(ROOT + 'data/p/' + encodeURIComponent(slug) + '.json'); }

  // معرّفات محجوزة لا تصلح أسماءً لمجلدات الملفات
  const RESERVED = ['assets', 'data', 'files', 'index', 'admin', 'print', 'readme'];

  function currentSlug(index) {
    const q = window.PF_SLUG || new URLSearchParams(location.search).get('p');
    if (q && index.portfolios.some((p) => p.slug === q)) return q;
    return index.default || (index.portfolios[0] && index.portfolios[0].slug);
  }

  function applyTheme(settings) {
    const r = document.documentElement.style;
    if (settings.primary) r.setProperty('--primary', settings.primary);
    if (settings.accent) r.setProperty('--accent', settings.accent);
  }

  function allPages(data) {
    const out = [];
    data.sections.forEach((s) => s.pages.forEach((p) => out.push({ section: s, page: p })));
    return out;
  }

  function findPage(data, pageId) {
    return allPages(data).find((x) => x.page.id === pageId) || null;
  }

  /* عرض الكتل على الشاشة (واجهة العرض والمعاينة في التحرير) */
  function renderTable(b) {
    const rows = b.rows || [];
    if (!rows.length) return '';
    let html = '<div class="b-table-wrap"><table class="b-table' + (b.header ? '' : ' no-head') + '">';
    rows.forEach((row, i) => {
      if (i === 0 && b.header) {
        html += '<thead><tr>' + row.map((c) => '<th>' + esc(c) + '</th>').join('') + '</tr></thead><tbody>';
      } else {
        if (i === 0) html += '<tbody>';
        html += '<tr>' + row.map((c, j) => (!b.header && j === 0 && row.length === 2 ? '<th scope="row">' + esc(c) + '</th>' : '<td>' + esc(c) + '</td>')).join('') + '</tr>';
      }
    });
    return html + '</tbody></table></div>';
  }

  /* ===== ميثاق الأداء: نموذج رسمي، أو صورة، أو نموذج يدوي ===== */
  const CHARTER_TITLE = 'ميثاق الأداء للموظف على الوظيفة غير الإشرافية';
  const CHARTER_FIELDS = [
    ['name', 'اسم الموظف'], ['agency', 'الوكالة / الإدارة العامة'],
    ['jobTitle', 'المسمى الوظيفي'], ['dept', 'الإدارة / القسم'],
    ['empNo', 'الرقم الوظيفي'], ['manager', 'المدير (المقيم)']
  ];
  const CHARTER_COLS = [['goal', 'الهدف'], ['measure', 'معيار القياس'], ['weight', 'الوزن النسبي'], ['target', 'الناتج المستهدف'], ['actual', 'الناتج الفعلي']];
  function newCharter() {
    return {
      type: 'charter', mode: 'form',
      form: { title: CHARTER_TITLE, name: '', agency: '', jobTitle: '', dept: '', empNo: '', manager: '', goals: [1, 2, 3, 4, 5].map(() => ({ goal: '', measure: '', weight: '', target: '', actual: '' })) },
      src: '', caption: '',
      manual: { title: CHARTER_TITLE, header: true, rows: [['م', 'الهدف', 'معيار القياس', 'الوزن النسبي', 'الناتج المستهدف', 'الناتج الفعلي'], ['1', '', '', '', '', '']] }
    };
  }
  function charterTotal(f) {
    let t = 0, any = false;
    (f.goals || []).forEach((g) => { const n = parseFloat(String(g.weight || '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[%٪\s]/g, '')); if (!isNaN(n)) { t += n; any = true; } });
    return any ? Math.round(t * 100) / 100 : '';
  }
  function charterHasContent(b) {
    if (b.mode === 'image') return !!b.src;
    if (b.mode === 'manual') return (b.manual && b.manual.rows || []).slice(b.manual && b.manual.header ? 1 : 0).some((r) => r.some((c, j) => j > 0 && String(c).trim()));
    const f = b.form || {};
    return (f.goals || []).some((g) => CHARTER_COLS.some(([k]) => String(g[k] || '').trim()));
  }
  function renderCharter(b, ov) {
    if (!charterHasContent(b)) return '';
    if (b.mode === 'image') {
      return '<figure class="b-image charter-img"><a href="' + esc(fileUrl(b.src, ov)) + '" target="_blank" rel="noopener"><img src="' + esc(fileUrl(b.src, ov)) + '" alt="ميثاق الأداء"></a>' +
        (b.caption ? '<figcaption>' + esc(b.caption) + '</figcaption>' : '') + '</figure>';
    }
    if (b.mode === 'manual') {
      const m = b.manual;
      return '<div class="charter manual">' + (m.title ? '<div class="ch-cap">' + esc(m.title) + '</div>' : '') +
        renderTable({ rows: m.rows, header: m.header }).replace('<table class="b-table', '<table class="b-table ch-table') + '</div>';
    }
    const f = b.form || {};
    const name = f.name || (window.PF && PF.settings && PF.settings.employeeName) || '';
    const val = (k) => esc(k === 'name' ? name : f[k] || '');
    let h = '<div class="charter"><table class="ch-table"><colgroup><col style="width:5%"><col style="width:35%"><col style="width:15%"><col style="width:15%"><col style="width:15%"><col style="width:15%"></colgroup>';
    h += '<tr><td colspan="6" class="ch-title">' + esc(f.title || CHARTER_TITLE) + '</td></tr>';
    for (let i = 0; i < CHARTER_FIELDS.length; i += 2) {
      const a = CHARTER_FIELDS[i], c = CHARTER_FIELDS[i + 1];
      h += '<tr class="ch-info"><td colspan="2"><b>' + a[1] + ':</b> ' + val(a[0]) + '</td><td colspan="4"><b>' + c[1] + ':</b> ' + val(c[0]) + '</td></tr>';
    }
    h += '<tr><td colspan="6" class="ch-band">الأهداف</td></tr>';
    h += '<tr class="ch-head"><th>م</th>' + CHARTER_COLS.map((c) => '<th>' + c[1] + '</th>').join('') + '</tr>';
    (f.goals || []).forEach((g, i) => {
      h += '<tr class="ch-row"><td class="ch-n">' + (i + 1) + '</td>' + CHARTER_COLS.map((c) => '<td>' + esc(g[c[0]] || '') + '</td>').join('') + '</tr>';
    });
    const tot = charterTotal(f);
    h += '<tr class="ch-total"><td colspan="2"></td><td>المجموع</td><td>' + (tot === '' ? '' : tot) + ' %</td><td colspan="2"></td></tr>';
    return h + '</table></div>';
  }

  function renderBlock(b, ov) {
    const u = (s) => esc(fileUrl(s, ov));
    switch (b.type) {
      case 'charter':
        return renderCharter(b, ov);
      case 'heading':
        return b.text ? '<h3 class="b-heading">' + esc(b.text) + '</h3>' : '';
      case 'text':
        return b.html ? '<div class="b-text">' + sanitize(b.html) + '</div>' : '';
      case 'table':
        return renderTable(b);
      case 'image':
        if (!b.src) return '';
        return '<figure class="b-image"><a href="' + u(b.src) + '" target="_blank" rel="noopener"><img loading="lazy" src="' + u(b.src) + '" alt="' + esc(b.caption || '') + '"></a>' +
          (b.caption ? '<figcaption>' + esc(b.caption) + '</figcaption>' : '') + '</figure>';
      case 'evidence': {
        const imgs = (b.images || []).filter((x) => x.src);
        return '<section class="b-evidence">' +
          '<div class="ev-head"><i class="fa-solid fa-award"></i><span>' + esc(b.title || 'شاهد') + '</span></div>' +
          (b.desc ? '<p class="ev-desc">' + esc(b.desc) + '</p>' : '') +
          (imgs.length ? '<div class="ev-grid">' + imgs.map((x) => '<figure><a href="' + u(x.src) + '" target="_blank" rel="noopener"><img loading="lazy" src="' + u(x.src) + '" alt=""></a>' + (x.caption ? '<figcaption>' + esc(x.caption) + '</figcaption>' : '') + '</figure>').join('') + '</div>' : '') +
          '</section>';
      }
      case 'pdf':
        if (!b.src) return '';
        return '<div class="b-file"><i class="fa-regular fa-file-pdf"></i><div class="f-info"><strong>' + esc(b.title || 'ملف PDF') + '</strong>' +
          (b.pages ? '<small>' + b.pages + (b.pages > 2 && b.pages < 11 ? ' صفحات' : ' صفحة') + '</small>' : '') + '</div>' +
          '<a class="btn btn-soft" href="' + u(b.src) + '" target="_blank" rel="noopener"><i class="fa-solid fa-up-right-from-square"></i> فتح الملف</a></div>';
      case 'audio':
        if (!b.src) return '';
        return '<figure class="b-media"><figcaption><i class="fa-solid fa-microphone-lines"></i> ' + esc(b.title || 'مقطع صوتي') + '</figcaption>' +
          '<audio controls preload="none" src="' + u(b.src) + '"></audio></figure>';
      case 'video': {
        if (!b.src) return '';
        const yt = youtubeId(b.src);
        const player = yt
          ? '<div class="yt"><iframe src="https://www.youtube-nocookie.com/embed/' + esc(yt) + '" allowfullscreen loading="lazy" title="' + esc(b.title || '') + '"></iframe></div>'
          : '<video controls preload="metadata" src="' + u(b.src) + '"></video>';
        return '<figure class="b-media b-video"><figcaption><i class="fa-solid fa-film"></i> ' + esc(b.title || 'مقطع مرئي') + '</figcaption>' + player + '</figure>';
      }
      default:
        return '';
    }
  }

  function renderBlocks(blocks, ov) {
    return (blocks || []).map((b) => renderBlock(b, ov)).join('');
  }

  function pageHasContent(page) {
    // جدول البيانات (عمودان: البيان والقيمة) يُعد فارغًا إذا كانت القيم كلها فارغة
    const emptyTable = (b) => {
      const rows = (b.rows || []).slice(b.header ? 1 : 0);
      const labelCol = !b.header && rows.every((r) => r.length === 2);
      return rows.every((r) => r.slice(labelCol ? 1 : 0).every((c) => !String(c).trim()));
    };
    return (page.blocks || []).some((b) => renderBlock(b) !== '' && !(b.type === 'table' && emptyTable(b)));
  }

  window.PF = {
    ROOT, RESERVED, LIBS, BLOCK_TYPES, loadScript, esc, sanitize, uid, youtubeId, isExternal, fileUrl, absUrl,
    fetchJSON, loadIndex, loadPortfolio, currentSlug, applyTheme, allPages, findPage,
    renderBlock, renderBlocks, renderTable, pageHasContent,
    renderCharter, charterHasContent, charterTotal, newCharter, CHARTER_FIELDS, CHARTER_COLS, CHARTER_TITLE, settings: null
  };
})();
