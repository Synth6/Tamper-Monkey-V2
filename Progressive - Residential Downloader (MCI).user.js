// ==UserScript==
// @name         Progressive - Residential Downloader (MCI)
// @namespace    https://middlecreekins.com/
// @version      1.9
// @description  Progressive archive JSON PDF downloader with native and clipboard fallback.
// @author       Ron
// @match        https://policyservicing.apps.foragentsonly.com/app/documents-hub/*
// @match        https://policyservicing.apps.foragentsonly.com/app/policy-hub/*
// @match        https://www.foragentsonly.com/*
// @match        https://*.foragentsonly.com/*
// @match        https://*.apps.foragentsonly.com/*
// @grant        none
// @sandbox      raw
// @updateURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/Progressive%20-%20Residential%20Downloader%20(MCI).user.js
// @downloadURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/Progressive%20-%20Residential%20Downloader%20(MCI).user.js
// ==/UserScript==

(() => {
  'use strict';

  const ID_STYLE = '__mci_prog_dl_style__';
  const ID_BAR   = '__mci_prog_dl_bar__';

  // Runtime (kept minimal so it won't "ghost run")
  const R = (window.__mciProgDlRuntime__ = window.__mciProgDlRuntime__ || {
    active: false,
    mo: null
  });

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $all = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));
  const clean = (s) => (s || '').toString().replace(/\s+/g, ' ').replace(/^\s+|\s+$/g, '');
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  function toast(msg) {
    const el = document.createElement('div');
    el.textContent = msg;
    el.style.position = 'fixed';
    el.style.right = '14px';
    el.style.bottom = '14px';
    el.style.zIndex = '2147483647';
    el.style.background = 'rgba(17,24,39,0.95)';
    el.style.color = '#fff';
    el.style.padding = '8px 10px';
    el.style.borderRadius = '8px';
    el.style.fontFamily = 'system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif';
    el.style.fontSize = '12px';
    el.style.boxShadow = '0 6px 20px rgba(0,0,0,0.35)';
    document.body.appendChild(el);
    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, 1600);
  }

  // ---- Data helpers ----
  function getPolicyNumber(row) {
    const tile = row && row.closest('pui-tile[data-pgr-id^="tlePolicyNumber"]');
    if (tile) {
      const heading = tile.querySelector('pui-h3[data-pgr-id^="lblPolicyNumber"] span[translate="no"]');
      const value = clean(heading?.textContent);
      const id = tile.getAttribute("data-pgr-id").match(/^tlePolicyNumber(\d{6,})$/);
      return id && (!value || value === id[1]) ? id[1] : "";
    }
    if (row) return "";
    const span = document.querySelector('pui-h3[data-pgr-id^="lblPolicyNumber"] span[translate="no"]');
    const t = clean(span ? span.textContent : '');
    if (t) return t;

    const h3 = document.querySelector('pui-h3[data-pgr-id^="lblPolicyNumber"]') ||
               document.querySelector('ps-policy-document-archive pui-h3');
    const txt = clean(h3 ? h3.textContent : '');
    const m = txt.match(/\b(\d{6,})\b/);
    return m ? m[1] : '';
  }

  function getDocLinks() { return $all('a[data-pgr-id^="lnkDisplayTitle"]'); }

  function getRowFromLink(link) {
    return link.closest('tr') || link.closest('[role="row"]') || link.closest('div');
  }

  function getDateSpan(row) {
    return row ? row.querySelector('span[data-pgr-id^="lblArchiveDate"]') : null;
  }

  function getRowDate(row) {
    const s = getDateSpan(row);
    const t = clean(s ? s.textContent : '');
    return (t && t !== 'â€”') ? t : '';
  }

  function getRowTitle(row) {
    const link = row ? row.querySelector('a[data-pgr-id^="lnkDisplayTitle"]') : null;
    if (link) {
      const tEl = link.querySelector('.linkContainer') || link;
      return clean(tEl ? tEl.textContent : '');
    }
    const t2 = row ? row.querySelector('[data-pgr-id="lnkNoDisplayTitle"]') : null;
    return clean(t2 ? t2.textContent : '');
  }

  function getCheckbox(row) { return row ? row.querySelector('input.__mci_prog_cb') : null; }

  // ---- Formatting helpers ----
  function stripPdfTag(title) {
    return clean(title).replace(/\s*\(PDF\)\s*$/i, '');
  }

  function mmddyyToMDYYYY(s) {
    s = clean(s);
    const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
    if (!m) return s.replace(/\//g, '-');
    const mm = String(parseInt(m[1], 10)); // remove leading 0
    const dd = String(parseInt(m[2], 10));
    let yy = m[3];
    if (yy.length === 2) yy = '20' + yy;   // assume 20xx
    return mm + '-' + dd + '-' + yy;
  }

  function sanitizeForFilenamePart(s) {
    // Keep it human-readable but safe for filenames / batch parsing
    s = clean(s);
    s = s.replace(/[\\\/:*?"<>|]/g, '-');
    s = s.replace(/\s+/g, ' ');
    return clean(s);
  }

  // ---- Style ----
  function ensureStyle() {
    if (document.getElementById(ID_STYLE)) return;
    const style = document.createElement('style');
    style.id = ID_STYLE;
    style.textContent = `
      .__mci_prog_active_row { outline:3px solid rgba(180,83,9,0.88)!important; outline-offset:-2px!important; border-radius:4px; }
      .__mci_prog_sent { box-shadow: inset 4px 0 #16a34a; }
      .__mci_prog_selected_row { background: rgba(245,158,11,0.12)!important; }
      .__mci_prog_cb { width:16px; height:16px; cursor:pointer; accent-color:#16a34a; }
      .__mci_prog_cb_wrap { display:inline-flex; align-items:center; justify-content:center; width:26px; margin-right:10px; }
      #${ID_BAR} { display:flex; gap:10px; align-items:center; padding:8px 12px; margin:6px 0 10px 0;
        border:1px solid rgba(203,213,225,0.9); border-radius:10px; background:rgba(248,250,252,0.92);
        font-family: system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif; }
      #${ID_BAR} button { border-radius:10px; padding:6px 10px; font-weight:800; border:1px solid rgba(203,213,225,1);
        background:#fff; cursor:pointer; font-family:inherit; }
      #${ID_BAR} button.__mci_primary { border:0; color:#fff; background:#16a34a; }
    `;
    document.head.appendChild(style);
  }

  function markSelected(row, on) {
    if (!row) return;
    row.classList.toggle('__mci_prog_selected_row', !!on);
  }

  function clearActiveHighlight() {
    const links = getDocLinks();
    for (let i = 0; i < links.length; i++) {
      const r = getRowFromLink(links[i]);
      if (r) r.classList.remove('__mci_prog_active_row');
    }
  }

  // ---- Inject checkboxes before Date ----
  function ensureCheckboxes() {
    const links = getDocLinks();
    for (let i = 0; i < links.length; i++) {
      const row = getRowFromLink(links[i]);
      if (!row || getCheckbox(row)) continue;

      const dateSpan = getDateSpan(row);
      if (!dateSpan || !dateSpan.parentNode) continue;

      const wrap = document.createElement('span');
      wrap.className = '__mci_prog_cb_wrap';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = '__mci_prog_cb';
      cb.title = 'Select for download';

      wrap.appendChild(cb);
      dateSpan.parentNode.insertBefore(wrap, dateSpan);

      cb.addEventListener('change', () => { markSelected(row, cb.checked); updateCount(); });
    }
  }

  // ---- Bar ----
  function pickBarAnchor() {
    const links = getDocLinks();
    if (!links.length) return null;
    const row = getRowFromLink(links[0]);
    const table = row && row.closest('table');
    return table || (row && row.parentNode) || null;
  }

  function ensureBar() {
    const anchor = pickBarAnchor();
    if (!anchor || !anchor.parentNode) return false;
    if (document.getElementById(ID_BAR)) return true;

    const bar = document.createElement('div');
    bar.id = ID_BAR;
    bar.innerHTML = `
      <button type="button" id="__mci_prog_sel_all__">Select all</button>
      <button type="button" id="__mci_prog_clear__">Clear</button>
      <button type="button" class="__mci_primary" id="__mci_prog_dl__">Download selected</button>
      <button type="button" id="__mci_prog_copy__">Copy filenames (fallback)</button>
      <button type="button" id="__mci_prog_native__">Native download</button>
    `;
    anchor.parentNode.insertBefore(bar, anchor);

    $('#__mci_prog_sel_all__', bar).addEventListener('click', () => {
      ensureCheckboxes();
      let n = 0;
      const links = getDocLinks();
      for (let i = 0; i < links.length; i++) {
        const r = getRowFromLink(links[i]);
        const cb = r && getCheckbox(r);
        if (cb) { cb.checked = true; markSelected(r, true); n++; }
      }
      updateCount(); toast('Selected: ' + n);
    });

    $('#__mci_prog_clear__', bar).addEventListener('click', () => {
      ensureCheckboxes();
      const links = getDocLinks();
      for (let i = 0; i < links.length; i++) {
        const r = getRowFromLink(links[i]);
        const cb = r && getCheckbox(r);
        if (cb) cb.checked = false;
        markSelected(r, false);
      }
      clearActiveHighlight();
      updateCount(); toast('Cleared');
    });

    $('#__mci_prog_copy__', bar).addEventListener('click', async () => {
      ensureCheckboxes();
      

      const lines = [];
      const links = getDocLinks();

      for (let i = 0; i < links.length; i++) {
        const r = getRowFromLink(links[i]);
        const cb = r && getCheckbox(r);
        if (!cb || !cb.checked) continue;

        const policy = sanitizeForFilenamePart(getPolicyNumber(r));
        if (!policy) { toast("Policy # not found"); return; }
        let title = sanitizeForFilenamePart(stripPdfTag(getRowTitle(r)));
        const dateRaw = getRowDate(r);
        const date = sanitizeForFilenamePart(mmddyyToMDYYYY(dateRaw));

        if (!title) title = 'Document';
        if (!date) {
          // If no date exists, still output something deterministic
          lines.push(policy + ' - ' + title);
        } else {
          lines.push(policy + ' - ' + title + ' - ' + date);
        }
      }

      if (!lines.length) { toast('No rows selected'); return; }

      const text = lines.join('\n');

      try {
        await navigator.clipboard.writeText(text);
        toast('Copied ' + lines.length);
      } catch (e) {
        // fallback for sites that block clipboard API
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); toast('Copied ' + lines.length); }
        catch (e2) { toast('Copy failed'); }
        document.body.removeChild(ta);
      }
    });

    $('#__mci_prog_native__', bar).addEventListener('click', async () => {
      if (!R.active || R.busy) return;
      const links = getDocLinks().filter(l => getCheckbox(getRowFromLink(l))?.checked);
      R.busy = true;
      try { for (const link of links) { if (!R.active || !link.isConnected) break; link.click(); await sleep(1800); } }
      finally { R.busy = false; updateCount(); }
    });
    $('#__mci_prog_dl__', bar).addEventListener('click', async () => {
      if (!R.active) { toast('Not active'); return; }
      ensureCheckboxes();
      await downloadSelected(1800);
    });

    updateCount();
    return true;
  }

  // ---- Downloader ----
  function filename(row) {
    const policy = getPolicyNumber(row);
    if (!policy) return '';
    const title = sanitizeForFilenamePart(stripPdfTag(getRowTitle(row))) || 'Document';
    const raw = getRowDate(row);
    const date = /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(raw) ? mmddyyToMDYYYY(raw) : '';
    return [policy, title, date].filter(Boolean).join(' - ');
  }

  function updateCount() {
    const button = document.getElementById('__mci_prog_dl__');
    if (!button || R.busy) return;
    const n = getDocLinks().filter(l => getCheckbox(getRowFromLink(l))?.checked).length;
    const label = `Download selected (${n})`;
    if (button.textContent !== label) button.textContent = label;
    button.disabled = !n;
  }

  async function copyName(text) {
    if (!text) return;
    try { await navigator.clipboard.writeText(text); toast('Filename copied'); }
    catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.cssText = 'position:fixed;left:-9999px';
      document.body.append(ta); ta.select();
      try { toast(document.execCommand('copy') ? 'Filename copied' : 'Copy failed'); }
      catch (_) { toast('Copy failed'); } finally { ta.remove(); }
    }
  }

  // Observe the portal's authenticated XHR, without copying credentials or replaying requests.
  // Rename only a native download whose bytes match the captured archive PDF.
  function nativeDownload(item, name) {
    return new Promise(resolve => {
      const xp = XMLHttpRequest.prototype, ap = HTMLAnchorElement.prototype;
      const originalOpen = xp.open, originalSend = xp.send;
      const originalCreate = URL.createObjectURL, originalClick = ap.click;
      const originalDispatch = EventTarget.prototype.dispatchEvent;
      const originalRevoke = URL.revokeObjectURL;
      const requests = new WeakMap(), blobs = new Map();
      const policy = getPolicyNumber(item.row);
      let finished = false, timer, captured = null, requestCount = 0, saving = false;
      const finish = ok => {
        if (finished) return;
        finished = true; clearTimeout(timer);
        if (xp.open === open) xp.open = originalOpen;
        if (xp.send === send) xp.send = originalSend;
        if (URL.createObjectURL === create) URL.createObjectURL = originalCreate;
        if (ap.click === click) ap.click = originalClick;
        if (EventTarget.prototype.dispatchEvent === dispatch) EventTarget.prototype.dispatchEvent = originalDispatch;
        document.removeEventListener('click', captureClick, true);
        R.cancelPending = null; blobs.clear(); captured = null;
        resolve(ok);
      };
      function open(method, url, ...args) {
        try {
          const u = new URL(url, location.href);
          const m = u.pathname.match(/^\/policypro\/v1\/policies\/(\d+)\/documents\/Archive\/[^/]+\/?$/i);
          if (String(method).toUpperCase() === 'GET' && u.origin === 'https://api.progressive.com' && m && m[1] === policy) requests.set(this, true);
          else requests.delete(this);
        } catch (_) { requests.delete(this); }
        return originalOpen.call(this, method, url, ...args);
      }
      function read(xhr) {
        if (finished || xhr.readyState !== 4 || xhr.status !== 200 || requestCount !== 1) return;
        try {
          const data = xhr.responseType === 'json' ? xhr.response : JSON.parse(xhr.responseText);
          if (String(data.mimeType).toLowerCase() !== 'pdf' || typeof data.document !== 'string') return;
          const raw = atob(data.document.replace(/\s/g, ''));
          if (!raw.startsWith('%PDF-')) return;
          const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
          captured = {bytes, encoded: data.document.replace(/\s/g, '')};
        } catch (_) {}
      }
      function send(...args) {
        if (requests.has(this)) {
          requestCount++;
          const xhr = this;
          xhr.addEventListener('readystatechange', () => read(xhr));
          // The application's handler may run first; inspect completed XHR on demand too.
          currentXHR = xhr;
        }
        return originalSend.apply(this, args);
      }
      let currentXHR;
      function create(obj) {
        const url = originalCreate.call(this, obj);
        if (!finished && obj instanceof Blob) blobs.set(url, obj);
        return url;
      }
      function eligible(anchor) {
        if (finished || saving || !R.active || !(anchor instanceof HTMLAnchorElement) || !anchor.hasAttribute('download')) return false;
        if (currentXHR && !captured) read(currentXHR);
        if (!captured || requestCount !== 1 || !item.link.isConnected || filename(item.row) !== item.base) return false;
        const href = anchor.href;
        const blob = blobs.get(href);
        if (blob && blob.size === captured.bytes.length) return blob;
        if (/^data:[^,]*;base64,/i.test(href) && href.slice(href.indexOf(',')+1) === captured.encoded) return true;
        return false;
      }
      function intercept(anchor, match) {
        if (saving) return;
        saving = true;
        const data = captured.bytes;
        // For blobs, confirm byte-for-byte identity before assigning the filename.
        (async () => {
          let url;
          try {
            if (match !== true) {
              const actual = new Uint8Array(await match.arrayBuffer());
              if (actual.length !== data.length || !actual.every((v,i) => v === data[i])) throw Error('PDF mismatch');
            }
            if (finished || !R.active || !item.link.isConnected || filename(item.row) !== item.base) throw Error('Document changed');
            url = originalCreate.call(URL, new Blob([data], {type:'application/pdf'}));
            const a = document.createElement('a'); a.href = url; a.download = name + '.pdf';
            document.body.append(a);
            try { originalClick.call(a); } finally { a.remove(); }
            finish(true);
          } catch (_) { finish(false); }
          finally { if (url) setTimeout(() => originalRevoke.call(URL,url), 60000); }
        })();
      }
      function click(...args) {
        const match = eligible(this);
        if (match) { intercept(this, match); return; }
        return originalClick.apply(this,args);
      }
      function dispatch(event) {
        if (event?.type === 'click') {
          const match = eligible(this);
          if (match) { intercept(this,match); return false; }
        }
        return originalDispatch.call(this,event);
      }
      function captureClick(e) {
        const a = e.target.closest?.('a[download]');
        const match = eligible(a);
        if (match) { e.preventDefault(); e.stopImmediatePropagation(); intercept(a,match); }
      }
      try {
        xp.open = open; xp.send = send;
        URL.createObjectURL = create; ap.click = click;
        EventTarget.prototype.dispatchEvent = dispatch;
        document.addEventListener('click', captureClick, true);
        R.cancelPending = () => finish(false);
        timer = setTimeout(() => finish(false), 20000);
        item.link.click();
      } catch (_) { finish(false); }
    });
  }

  async function downloadSelected() {
    if (R.busy || !R.active) return;
    const items = getDocLinks().map(link => ({link, row: getRowFromLink(link)}))
      .filter(i => getCheckbox(i.row)?.checked)
      .map(i => ({...i, base: filename(i.row)}));
    if (!items.length || items.some(i => !i.base)) { toast('Select documents with a valid policy number'); return; }
    const used = new Set();
    R.busy = true;
    const bar = document.getElementById(ID_BAR);
    const controls = bar ? [...bar.querySelectorAll('button')] : [];
    const boxes = $all('input.__mci_prog_cb');
    [...controls, ...boxes].forEach(el => el.disabled = true);
    let count = 0;
    // Block other page clicks while a native request is in flight, so a
    // second manual document click cannot be mistaken for this download.
    const guard = e => { if (e.isTrusted && R.busy) { e.preventDefault(); e.stopImmediatePropagation(); } };
    document.addEventListener('click', guard, true);
    try {
      for (const item of items) {
        if (!R.active || !item.link.isConnected || filename(item.row) !== item.base) break;
        let name = item.base, n = 2;
        while (used.has(name.toLowerCase())) name = `${item.base} (${n++})`;
        used.add(name.toLowerCase());
        clearActiveHighlight(); item.row.classList.add('__mci_prog_active_row');
        const button = document.getElementById('__mci_prog_dl__');
        if (button) button.textContent = `Downloading ${count+1}/${items.length}`;
        if (!await nativeDownload(item, name)) {
          toast('Automatic naming not confirmed. Batch stopped; check Downloads and use clipboard fallback.');
          break;
        }
        count++;
        item.row.classList.add('__mci_prog_sent');
        const cb = getCheckbox(item.row); if (cb) cb.checked = false;
        markSelected(item.row, false);
        await sleep(350);
      }
      if (count === items.length) toast(`${count} named PDFs sent to browser`);
    } finally {
      document.removeEventListener('click', guard, true);
      R.busy = false;
      [...controls, ...boxes].forEach(el => el.disabled = false);
      clearActiveHighlight(); updateCount();
    }
  }

  document.addEventListener('click', e => {
    if (!R.active || R.busy || !e.isTrusted) return;
    const link = e.target.closest?.('a[data-pgr-id^="lnkDisplayTitle"]');
    if (link) copyName(filename(getRowFromLink(link)));
  }, true);

  // ---- Activation ----
  async function activate() {
    ensureStyle();
    R.active = true;

    const start = Date.now();
    while (Date.now() - start < 15000) {
      if (getDocLinks().length) break;
      await sleep(250);
    }
    if (!getDocLinks().length) {
      toast('No documents list found');
      R.active = false;
      return;
    }

    ensureBar();
    ensureCheckboxes();

    if (!R.mo) {
      let last = 0;
      R.mo = new MutationObserver(() => {
        if (!R.active) return;
        const now = Date.now();
        if (now - last < 300) return;
        last = now;
        if (!document.getElementById(ID_BAR)) ensureBar();
        ensureCheckboxes();
        updateCount();
      });
      R.mo.observe(document.body, { childList: true, subtree: true });
    }

    toast('Progressive downloader ON');
  }

  function deactivate() {
    R.active = false;
    if (R.cancelPending) R.cancelPending();
    $all('.__mci_prog_cb_wrap').forEach(el => el.remove());
    $all('.__mci_prog_selected_row, .__mci_prog_sent').forEach(el => el.classList.remove('__mci_prog_selected_row', '__mci_prog_sent'));
    if (R.mo) { try { R.mo.disconnect(); } catch (e) {} R.mo = null; }
    const bar = document.getElementById(ID_BAR);
    if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
    clearActiveHighlight();
    toast('Progressive downloader OFF');
  }

  window.addEventListener('mci:progressive-downloader', () => {
    if (R.active) deactivate();
    else activate();
  });
})();
