/* الاتصال بـ GitHub: قراءة الملفات ونشر كل التعديلات في عملية واحدة */
(function () {
  'use strict';

  function b64FromBytes(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  class GitHub {
    constructor(cfg) {
      this.owner = cfg.owner;
      this.repo = cfg.repo;
      this.branch = cfg.branch || 'main';
      this.token = cfg.token;
      this.api = (cfg.api || 'https://api.github.com').replace(/\/$/, '');
    }
    async req(method, path, body, accept) {
      const r = await fetch(this.api + '/repos/' + this.owner + '/' + this.repo + path, {
        method,
        cache: 'no-store',
        headers: {
          Authorization: 'Bearer ' + this.token,
          Accept: accept || 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(body ? { 'Content-Type': 'application/json' } : {})
        },
        body: body ? JSON.stringify(body) : undefined
      });
      if (!r.ok) {
        let msg = '';
        try { msg = (await r.json()).message || ''; } catch (e) { /* */ }
        const err = new Error(msg || ('HTTP ' + r.status));
        err.status = r.status;
        throw err;
      }
      return accept && accept.includes('raw') ? r.text() : r.json();
    }
    async check() {
      const info = await this.req('GET', '');
      if (!info.permissions || !info.permissions.push) {
        const e = new Error('المفتاح لا يملك صلاحية الكتابة على هذا المستودع.');
        e.status = 403;
        throw e;
      }
      return info;
    }
    async readText(path) {
      return this.req('GET', '/contents/' + path.split('/').map(encodeURIComponent).join('/') + '?ref=' + encodeURIComponent(this.branch), null, 'application/vnd.github.raw+json');
    }
    async readJSON(path) { return JSON.parse(await this.readText(path)); }
    async headSha() {
      const ref = await this.req('GET', '/git/ref/heads/' + encodeURIComponent(this.branch));
      return ref.object.sha;
    }
    /* changes: [{path, text}|{path, blob}|{path, remove:true}] — تُنشر كلها في commit واحد */
    async commit(changes, message, onProgress) {
      const head = await this.headSha();
      const base = await this.req('GET', '/git/commits/' + head);
      const tree = [];
      let i = 0;
      for (const c of changes) {
        i++;
        if (onProgress) onProgress(i, changes.length, c.path);
        if (c.remove) {
          tree.push({ path: c.path, mode: '100644', type: 'blob', sha: null });
        } else if (c.blob) {
          const bytes = new Uint8Array(await c.blob.arrayBuffer());
          const res = await this.req('POST', '/git/blobs', { content: b64FromBytes(bytes), encoding: 'base64' });
          tree.push({ path: c.path, mode: '100644', type: 'blob', sha: res.sha });
        } else {
          tree.push({ path: c.path, mode: '100644', type: 'blob', content: c.text });
        }
      }
      const newTree = await this.req('POST', '/git/trees', { base_tree: base.tree.sha, tree });
      const cm = await this.req('POST', '/git/commits', { message, tree: newTree.sha, parents: [head] });
      await this.req('PATCH', '/git/refs/heads/' + encodeURIComponent(this.branch), { sha: cm.sha });
      return cm.sha;
    }
  }

  window.GitHub = GitHub;
})();
