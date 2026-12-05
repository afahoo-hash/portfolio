/* واجهة العرض */
(async function () {
  'use strict';
  const { esc, renderBlocks, allPages, findPage, applyTheme } = PF;
  const main = document.getElementById('main');
  const nav = document.getElementById('nav');
  let data, slug;

  try {
    const index = await PF.loadIndex();
    slug = PF.currentSlug(index);
    if (!slug) { main.innerHTML = '<p class="empty-note">لا يوجد ملف إنجاز بعد.</p>'; return; }
    data = await PF.loadPortfolio(slug);
  } catch (e) {
    main.innerHTML = '<p class="empty-note">تعذر تحميل ملف الإنجاز.</p>';
    return;
  }

  const s = data.settings || {};
  PF.settings = s;
  applyTheme(s);
  document.title = (s.title || 'ملف الإنجاز') + (s.employeeName ? ' — ' + s.employeeName : '');
  document.getElementById('siteTitle').textContent = s.title || 'ملف الإنجاز';
  document.getElementById('siteSub').textContent = [s.employeeName, s.academicYear].filter(Boolean).join(' • ');
  if (s.logo) document.getElementById('logo').src = PF.fileUrl(s.logo);
  else document.getElementById('logo').style.display = 'none';

  // أزرار الطباعة والتصدير تظهر لصاحبة لوحة التحرير فقط (المتصفح الذي سُجّل فيه الدخول للوحة)
  const isOwner = (() => {
    try { const c = JSON.parse(localStorage.getItem('pf-github') || 'null'); return !!(c && c.token); } catch (e) { return false; }
  })();
  const qs = (extra) => '?p=' + encodeURIComponent(slug) + (extra || '');
  const printUrl = (extra) => PF.ROOT + 'print.html' + qs(extra);

  function buildNav(currentId) {
    let html = '<ul><li class="' + (!currentId ? 'active' : '') + '"><a href="#/"><i class="fa-solid fa-house"></i> الرئيسية</a></li>';
    data.sections.forEach((sec) => {
      const active = sec.pages.some((p) => p.id === currentId);
      html += '<li class="' + (active ? 'active' : '') + '"><button class="sec-btn" type="button">' + esc(sec.title) + ' <i class="fa-solid fa-angle-down" style="font-size:.75em"></i></button><ul class="sub">' +
        sec.pages.map((p) => '<li><a href="#/' + esc(p.id) + '" class="' + (p.id === currentId ? 'current' : '') + '">' + esc(p.title) + '</a></li>').join('') +
        '</ul></li>';
    });
    nav.innerHTML = html + '</ul>';
    nav.querySelectorAll('.sec-btn').forEach((b) => b.addEventListener('click', (e) => {
      const li = b.parentElement;
      const was = li.classList.contains('open');
      nav.querySelectorAll('li.open').forEach((x) => x.classList.remove('open'));
      if (!was) li.classList.add('open');
      e.stopPropagation();
    }));
  }
  document.addEventListener('click', () => nav.querySelectorAll('li.open').forEach((x) => x.classList.remove('open')));
  document.getElementById('navToggle').addEventListener('click', () => nav.classList.toggle('open'));

  function renderHome() {
    buildNav(null);
    main.innerHTML =
      '<section class="hero"' + (s.coverBg ? ' style="background-image:linear-gradient(rgba(8,40,44,.55),rgba(8,40,44,.55)),url(\'' + esc(PF.fileUrl(s.coverBg)) + '\');background-size:cover;background-position:center"' : '') + '><h1>' + esc(s.title || 'ملف الإنجاز') + '</h1>' +
      (s.employeeName ? '<div class="name">' + esc(s.employeeName) + '</div>' : '') +
      (s.academicYear ? '<div class="year">العام الدراسي ' + esc(s.academicYear) + '</div>' : '') + '</section>' +
      (isOwner ? '<div class="home-actions"><a class="btn btn-gold" target="_blank" rel="noopener" href="' + printUrl('&scope=all') + '"><i class="fa-solid fa-file-pdf"></i> تصدير ملف الإنجاز كاملًا</a></div>' : '') +
      '<div class="toc-grid">' + data.sections.map((sec) => '<div class="toc-card"><h2>' + esc(sec.title) + '</h2><ul>' +
        sec.pages.map((p) => '<li><a href="#/' + esc(p.id) + '"><i class="fa-solid fa-circle"></i>' + esc(p.title) + '</a></li>').join('') + '</ul></div>').join('') + '</div>';
  }

  function renderPage(id) {
    const found = findPage(data, id);
    if (!found) { renderHome(); return; }
    buildNav(id);
    const { section, page } = found;
    const list = allPages(data);
    const i = list.findIndex((x) => x.page.id === id);
    const prev = list[i - 1], next = list[i + 1];
    const body = renderBlocks(page.blocks);
    main.innerHTML =
      '<article class="page-card">' +
      '<div class="crumb">' + esc(section.title) + '</div>' +
      '<h1 class="page-title">' + esc(page.title) + '</h1>' +
      (isOwner ? '<div class="page-actions">' +
      '<a class="btn btn-soft btn-sm" target="_blank" rel="noopener" href="' + printUrl('&scope=page&page=' + encodeURIComponent(id) + '&mode=print') + '"><i class="fa-solid fa-print"></i> طباعة الصفحة</a>' +
      '<a class="btn btn-soft btn-sm" target="_blank" rel="noopener" href="' + printUrl('&scope=page&page=' + encodeURIComponent(id) + '&mode=pdf') + '"><i class="fa-solid fa-file-arrow-down"></i> تصدير الصفحة PDF</a>' +
      '<a class="btn btn-gold btn-sm" target="_blank" rel="noopener" href="' + printUrl('&scope=all') + '"><i class="fa-solid fa-file-pdf"></i> تصدير الملف كاملًا</a>' +
      '</div>' : '') +
      (body || '<p class="empty-note">لا يوجد محتوى في هذه الصفحة بعد.</p>') +
      '</article>' +
      '<div class="pager">' +
      (prev ? '<a class="btn btn-ghost" href="#/' + esc(prev.page.id) + '"><i class="fa-solid fa-arrow-right"></i> ' + esc(prev.page.title) + '</a>' : '<span></span>') +
      (next ? '<a class="btn btn-ghost" href="#/' + esc(next.page.id) + '">' + esc(next.page.title) + ' <i class="fa-solid fa-arrow-left"></i></a>' : '<span></span>') +
      '</div>';
  }

  function route() {
    const id = decodeURIComponent((location.hash || '').replace(/^#\/?/, ''));
    nav.classList.remove('open');
    if (id) renderPage(id); else renderHome();
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', route);
  route();

  /* Ctrl+P يفتح النسخة الطباعية بدل طباعة واجهة الموقع */
  document.addEventListener('keydown', (e) => {
    if (isOwner && (e.ctrlKey || e.metaKey) && (e.key === 'p' || e.key === 'P')) {
      e.preventDefault();
      const id = decodeURIComponent((location.hash || '').replace(/^#\/?/, ''));
      window.open(id ? printUrl('&scope=page&page=' + encodeURIComponent(id) + '&mode=print') : printUrl('&scope=all'), '_blank');
    }
  });

  document.getElementById('foot').textContent = (s.employeeName ? s.employeeName + ' — ' : '') + (s.title || 'ملف الإنجاز');
})();
