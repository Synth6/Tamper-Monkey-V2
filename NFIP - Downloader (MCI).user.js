// ==UserScript==
// @name         NFIP - Downloader (MCI)
// @namespace    https://github.com/Synth6/Tampermonkey
// @version      1.4.2
// @description  MCI Flood document downloader (NFIP). Adds document selection on the native Document Manager without navigation; retains Print Documents fallback. Names files: Policy - (their name minus policy) - Type - Date.
// @author       MCI / Ron
// @match        https://nationalgeneral.torrentflood.com/*
// @match        https://*.torrentflood.com/*
// @run-at       document-end
// @grant        none
// @updateURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/NFIP%20-%20Downloader%20(MCI).user.js
// @downloadURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/NFIP%20-%20Downloader%20(MCI).user.js
// ==/UserScript==

(function () {
  'use strict';

  var FLAG_KEY = '__mci_nfip_run_on_audit__';
  var BTN_ID = '__mci_nfip_download_selected__';

  var toastTimer;
  function toast(msg) {
    console.log('[MCI NFIP]', msg);
    var box = document.getElementById('mci-nfip-download-notice');
    if (!box) {
      box = document.createElement('div');
      box.id = 'mci-nfip-download-notice';
      box.setAttribute('role', 'status');
      box.style.cssText = 'position:fixed;bottom:24px;right:24px;z-index:2147483647;background:#17374b;color:white;padding:12px 18px;border-radius:8px;box-shadow:0 3px 15px #0004;max-width:420px;font:14px/1.4 system-ui,sans-serif;pointer-events:none';
      document.body.appendChild(box);
    }
    box.textContent = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { box.remove(); }, 6500);
  }

  function cleanFileName(s) {
    return String(s || '')
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizeDate(v) {
    var s = String(v || '').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    var m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (m) return m[1] + '-' + m[2] + '-' + m[3];
    if (/^\d{1,2}-\d{1,2}-\d{2,4}$/.test(s)) return s;
    return '';
  }

  function escapeRegExp(str) {
    return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function getPolicyNumber() {
    var selectors = [
      ".display_value_PolicySummaryView_NFIPPolicyNum",
      ".display_value_PolicySummaryView_PolicyNum",
      ".display_value_PolicySummaryView_PolicyNumber",
      "[class*='PolicyNum']",
      "[id*='PolicyNum']",
      "[data-testid*='policy']",
      ".policyNumber",
      "#policyNumber"
    ];
    for (var i = 0; i < selectors.length; i++) {
      var el = document.querySelector(selectors[i]);
      if (el && el.textContent) {
        var t = el.textContent.replace(/\s+/g, ' ').trim();
        if (/^\d{5,}$/.test(t)) return t;
      }
    }
    var labels = Array.from(document.querySelectorAll('label, span, dt, div, td')).filter(function(x){return x.children.length===0 && /^Policy Number:?$/i.test(text(x.textContent));});
    for(var label of labels){for(var next of [label.nextElementSibling,label.parentElement?.nextElementSibling]){var val=text(next?.textContent);if(/^\d{5,}$/.test(val))return val;}}
    return 'NoPolicy';
  }

  function isAuditPage() {
    return /\/Policy\/DocumentManagerAudit/i.test(location.pathname);
  }

  function setRunFlag() {
    try { sessionStorage.setItem(FLAG_KEY, '1'); } catch (e) {}
  }

  function consumeRunFlag() {
    try {
      var v = sessionStorage.getItem(FLAG_KEY);
      if (v) sessionStorage.removeItem(FLAG_KEY);
      return !!v;
    } catch (e) { return false; }
  }

  function findPrintDocumentsLink() {
    var a = document.querySelector('li[name="DocumentManagerAuditAction"] a[href*="DocumentManagerAudit"]');
    if (a) return a;

    a = document.querySelector('a[href*="/Policy/DocumentManagerAudit"]');
    if (a) return a;

    var as = document.querySelectorAll("a");
    for (var i = 0; i < as.length; i++) {
      var tx = as[i].textContent ? as[i].textContent.replace(/\s+/g, ' ').trim() : '';
      if (tx === "Print Documents") return as[i];
    }
    return null;
  }

  var navigating = false;
  function goToAuditPage() {
    if (navigating || /\/(?:Dashboard|Search)(?:\/|$)/i.test(location.pathname)) return;
    var a = findPrintDocumentsLink();
    if (!a || a.matches('[disabled], [aria-disabled="true"], .disabled') || a.closest('.disabled, [aria-disabled="true"]')) return;
    navigating = true;
    setRunFlag();
    try { a.click(); } catch (e) {
      navigating = false;
      consumeRunFlag();
      toast('Could not open Print Documents. Try the carrier link manually.');
    }
    // Permit a deliberate retry if the carrier did not navigate.
    setTimeout(function () { navigating = false; }, 10000);
  }

  function buttonAlreadyThere() {
    return !!document.getElementById(BTN_ID);
  }

  function findDocumentContentsTopBar() {
    var bars = document.querySelectorAll("div.top-bar");
    for (var i = 0; i < bars.length; i++) {
      var title = bars[i].querySelector(".top-bar-title");
      var txt = title && title.textContent ? title.textContent.replace(/\s+/g, ' ').trim() : '';
      if (/^Document Contents$/i.test(txt)) return bars[i];
    }
    return null;
  }

  function injectButton() {
    if (buttonAlreadyThere()) return;

    var topBar = findDocumentContentsTopBar();
    if (!topBar) return;

    var rightMenu = topBar.querySelector(".top-bar-right ul.menu");
    if (!rightMenu) return;

    var li = document.createElement("li");
    li.style.marginLeft = "10px";

    var btn = document.createElement("button");
    btn.id = BTN_ID;
    btn.type = "button";
    btn.textContent = "Download Selected";
    btn.style.padding = "6px 12px";
    btn.style.borderRadius = "10px";
    btn.style.border = "1px solid #06b6d4";
    btn.style.cursor = "pointer";
    btn.style.background = "#bff7f6"; // aqua
    btn.style.fontWeight = "800";

    btn.onclick = function () {
      if (btn.disabled) return;
      btn.disabled = true;
      downloadSelected().finally(function () { btn.disabled = false; });
    };

    li.appendChild(btn);
    rightMenu.appendChild(li);
  }

  function getAuditTable() {
    return managerTable(document);
  }

  function getHeaderMap(table) {
    // Build map of column name -> index from THEAD
    var map = {};
    if (!table) return map;

    var headRow = table.querySelector("thead tr");
    if (!headRow) {
      // Sometimes they may omit thead; try first row in table
      headRow = table.querySelector("tr");
    }
    if (!headRow) return map;

    var ths = headRow.cells;
    for (var i = 0; i < ths.length; i++) {
      var key = ths[i].textContent ? ths[i].textContent.replace(/\s+/g, ' ').trim().toLowerCase() : '';
      if (key) map[key] = i;
    }
    return map;
  }

  function getDataRows(table) {
    if (!table) return [];
    var rows = table.querySelectorAll("tbody tr");
    return rows && rows.length ? rows : [];
  }

  function extractRow(row, headerMap) {
    headerMap = headerMap || {};

    // selection checkbox on each row
    var sel = row.querySelector("input.IsSelected") ||
              row.querySelector("input[type='checkbox'][name*='.IsSelected']") ||
              row.querySelector("input[type='checkbox']");
    var checked = sel ? !!sel.checked : false;

    // name column link
    var nameCellIndex = (headerMap["name"] != null) ? headerMap["name"] : 3;
    var nameCell = row.cells && row.cells.length > nameCellIndex ? row.cells[nameCellIndex] : null;
    var a = nameCell ? nameCell.querySelector("a") : row.querySelector("a");

    var rawName = a && a.textContent ? a.textContent.replace(/\s+/g, ' ').trim() : "Document";
    var href = a && a.getAttribute ? a.getAttribute("href") : "";
    var link = href ? new URL(href, location.href).href : "";

    // type column
    var typeCellIndex = (headerMap["type"] != null) ? headerMap["type"] : 4;
    var typeCell = row.cells && row.cells.length > typeCellIndex ? row.cells[typeCellIndex] : null;
    var typeText = typeCell && typeCell.innerText ? typeCell.innerText.replace(/\s+/g, ' ').trim() : "";

    // received/created
    var receivedIdx = (headerMap["received on"] != null) ? headerMap["received on"] : 6;
    var createdIdx  = (headerMap["created on"]  != null) ? headerMap["created on"]  : 5;

    var received = "";
    var created = "";

    var rCell = row.cells && row.cells.length > receivedIdx ? row.cells[receivedIdx] : null;
    if (rCell && rCell.innerText) received = normalizeDate(rCell.innerText);

    var cCell = row.cells && row.cells.length > createdIdx ? row.cells[createdIdx] : null;
    if (cCell && cCell.innerText) created = normalizeDate(cCell.innerText);

    var date = received || created || "Date";

    return { checked: checked, rawName: rawName, typeText: typeText, date: date, link: link };
  }

  async function downloadSelected() {
    var table = getAuditTable();
    if (!table) { toast("Couldn't find the document table."); return; }

    var headerMap = getHeaderMap(table);
    var rows = getDataRows(table);
    if (!rows.length) { toast("No document rows found on this page."); return; }

    var picked = [];
    for (var i = 0; i < rows.length; i++) {
      var info = extractRow(rows[i], headerMap);
      if (info.checked) picked.push(info);
    }

    if (!picked.length) { toast("No files selected."); return; }

    await downloadBatch(picked, getPolicyNumber());
  }

  async function downloadBatch(picked, policyNum, progress) {
    var polRe = new RegExp("^" + escapeRegExp(policyNum) + "\\s*[-_\\s]+", "i");

    var succeeded = 0, failed = 0;
    for (var j = 0; j < picked.length; j++) {
      try {
        var info = picked[j];
        if (progress) progress(j + 1, picked.length);

        if (!info.link || new URL(info.link, location.href).origin !== location.origin) throw new Error("Missing or unexpected document link");

        // Keep their file name, but remove ".pdf" and remove leading policy if present
        var base = String(info.rawName || "Document").replace(/\s+/g, ' ').trim();
        base = base.replace(/\.pdf$/i, '');
        base = base.replace(polRe, '');

        // Type
        var typePart = String(info.typeText || "").replace(/\s+/g, ' ').trim();
        if (!typePart) typePart = "Document";

        // Policy - base - Type - Date.pdf
        var fileName = cleanFileName(policyNum + " - " + base + " - " + typePart + " - " + info.date + ".pdf");

        var resp = await fetch(info.link, { credentials: "include" });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        var blob = await resp.blob();
        // Check actual bytes, not just Content-Type (some PDF endpoints use octet-stream).
        var signature = new Uint8Array(await blob.slice(0, 5).arrayBuffer());
        if (signature.length !== 5 || String.fromCharCode.apply(null, signature) !== '%PDF-') {
          throw new Error('Response is not a PDF. Check your carrier session.');
        }
        blob = new Blob([blob], { type: 'application/pdf' });
        var url = URL.createObjectURL(blob);

        var a = document.createElement("a");
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.parentNode.removeChild(a);

        setTimeout(URL.revokeObjectURL.bind(URL, url), 60000);
        succeeded++;

        // small delay helps Chrome queue downloads reliably
        await new Promise(function (res) { setTimeout(res, 350); });
      } catch (e) {
        failed++;
        try { console.warn("[MCI NFIP] download error", e); } catch (e2) {}
      }
    }
    toast(succeeded + ' PDF download(s) started.' + (failed ? ' ' + failed + ' failed; check your session or the document links and retry.' : ''));
  }

  var watching = false;
  function ensureInjectedWithObserver() {
    if (watching || buttonAlreadyThere()) return;
    watching = true;
    injectButton();

    var tries = 0;
    var maxTries = 120; // ~30s
    var t = setInterval(function () {
      tries++;
      injectButton();
      if (buttonAlreadyThere() || tries >= maxTries) clearInterval(t);
    }, 250);

    var mo = new MutationObserver(function () {
      injectButton();
    });
    try { mo.observe(document.documentElement, { childList: true, subtree: true }); } catch (e) {}
    setTimeout(function () { try { mo.disconnect(); } catch (e2) {} watching = false; }, 30000);
  }

  function isManager() { return /^\/Policy\/Documents\/\d+\/?$/i.test(location.pathname); }
  var enabled = false, manual = false, managerBusy = false, scanTimer;
  var selected = new Set(), currentTable = null, currentPath = '';
  function text(v) { return String(v || '').replace(/\s+/g, ' ').trim(); }
  function managerTable(doc) {
    return Array.from(doc.querySelectorAll('table')).find(function(t) {
      var h = getHeaderMap(t);
      return h.name != null && h.type != null && (h.created != null || h['created on'] != null) && (h.received != null || h['received on'] != null);
    });
  }
  function rowInfo(row, h) {
    function cell(key, alt) {
      var el = row.cells[h[key] != null ? h[key] : h[alt]];
      if (!el) return '';
      var copy = el.cloneNode(true);
      copy.querySelectorAll('.show-for-small-only,.show-for-sr,.clientHide,.mci-nfip-select').forEach(function(n){n.remove();});
      return text(copy.textContent);
    }
    var name = cell('name'), type = cell('type'), created = normalizeDate(cell('created','created on')), received = normalizeDate(cell('received','received on'));
    if (!/\.pdf$/i.test(name) || !type) return null;
    var id = row.querySelector('[data-toggle-details-key]')?.getAttribute('data-toggle-details-key') || cell('id');
    return {rawName:name, typeText:type, date:received || created || 'Date', id:id, key:JSON.stringify([name,type,created,received])};
  }
  function autoEnabled() {
    return document.getElementById('mci-shadow-host')?.shadowRoot?.querySelector('#mci_fd_auto_toggle')?.getAttribute('data-on') === '1';
  }
  function managerRows(table) {
    var h = getHeaderMap(table);
    return Array.from(table.tBodies).flatMap(function(body){return Array.from(body.rows);}).map(function(row) { return {row:row, info:rowInfo(row,h)}; }).filter(function(x) { return x.info; });
  }
  function checkbox(label) {
    var cb=document.createElement('input'); cb.type='checkbox';
    cb.setAttribute('aria-label',label); cb.title=label;
    cb.style.cssText='appearance:auto!important;display:inline-block!important;position:static!important;opacity:1!important;width:16px!important;height:16px!important;margin:0!important;vertical-align:middle;accent-color:#1685ad;cursor:pointer';
    cb.addEventListener('click',function(e){e.stopPropagation();});
    return cb;
  }
  function selectionCell(row, header) {
    var cell=row.querySelector(':scope > .mci-nfip-column');
    if(!cell){cell=document.createElement(header?'th':'td');cell.className='mci-nfip-column';cell.style.cssText='width:30px!important;min-width:30px!important;padding:4px!important;text-align:center!important;vertical-align:middle!important';if(header)cell.scope='col';row.prepend(cell);}
    return cell;
  }
  function clearManagerUI() {
    document.getElementById('mci-nfip-manager-bar')?.remove();
    document.querySelectorAll('#ResultsRegion .mci-nfip-column').forEach(function(c){c.remove();});
    document.querySelectorAll('#ResultsRegion [data-mci-original-span]').forEach(function(c){c.colSpan=Number(c.dataset.mciOriginalSpan);delete c.dataset.mciOriginalSpan;});
    document.querySelectorAll('#ResultsRegion .mci-nfip-picked').forEach(function(r){r.classList.remove('mci-nfip-picked');});
    selected.clear();
  }
  function managerUI() {
    if (!isManager() || !(enabled || manual || autoEnabled())) return;
    var table = document.querySelector('#ResultsRegion.documentManagerModelCtrl'); if (!table) return;
    var heading = document.querySelector('#DocumentsSection > .top-bar .top-bar-right'); if (!heading) return;
    if (currentPath !== location.pathname || currentTable !== table) { selected.clear(); currentPath=location.pathname; currentTable=table; }
    var head=table.querySelector('thead tr'); if(!head)return;
    var headCell=selectionCell(head,true), all=headCell.querySelector('input');
    if(!all){all=checkbox('Select all documents');all.id='mci-nfip-all';headCell.append(all);}
    // Add the same column to each actual document row before calculating header indexes.
    Array.from(table.querySelectorAll('tbody > tr')).forEach(function(row){
      if(row.querySelector(':scope > .documentName'))selectionCell(row,false);
      else if(row.cells.length===1 && row.cells[0].colSpan===head.cells.length-1){var c=row.cells[0];c.dataset.mciOriginalSpan=String(c.colSpan);c.colSpan=head.cells.length;}
    });
    var rows=managerRows(table),counts=new Map();
    rows.forEach(function(x){counts.set(x.info.key,(counts.get(x.info.key)||0)+1);});
    rows=rows.filter(function(x){return counts.get(x.info.key)===1;});
    var valid=new Set(rows.map(function(x){return x.info.key;}));
    selected.forEach(function(k){if(!valid.has(k))selected.delete(k);});
    var bar=document.getElementById('mci-nfip-manager-bar');
    if(!bar || bar.parentElement!==heading || bar._mciTable!==table){
      if(bar)bar.remove();
      bar=document.createElement('span');bar.id='mci-nfip-manager-bar';bar.style.cssText='display:inline-flex;align-items:center;margin:0 8px 0 0;vertical-align:middle';
      var button=document.createElement('button');button.type='button';button.id='mci-nfip-manager-download';button.style.cssText='background:#3cafd0!important;color:white!important;padding:6px 12px!important;border:1px solid #06b6d4!important;border-radius:10px;font-weight:800;cursor:pointer;margin:0!important;line-height:1.2;white-space:nowrap';bar.append(button);
      bar._mciTable=table;heading.prepend(bar);bar.addEventListener('click',function(e){e.stopPropagation();});
      button.onclick=function(){if(!managerBusy)managerDownload(table);};
    }
    if(!document.getElementById('mci-nfip-manager-style')){var style=document.createElement('style');style.id='mci-nfip-manager-style';style.textContent='#ResultsRegion tr.mci-nfip-picked > td{background-color:#e3f3fa!important} #mci-nfip-manager-download:not(:disabled):hover{filter:brightness(.92)} #mci-nfip-manager-download:disabled{cursor:default!important}';document.head.append(style);}
    rows.forEach(function(x){var cell=selectionCell(x.row,false),cb=cell.querySelector('input');if(!cb){cb=checkbox('Select document');cb.className='mci-nfip-select';cell.append(cb);}cb.setAttribute('aria-label','Select '+x.info.rawName);cb.checked=selected.has(x.info.key);cb.disabled=managerBusy;x.row.classList.toggle('mci-nfip-picked',cb.checked);cb.onchange=function(){if(cb.checked)selected.add(x.info.key);else selected.delete(x.info.key);managerUI();};});
    table.querySelectorAll('.mci-nfip-select').forEach(function(cb){if(!rows.some(function(x){return x.row===cb.closest('tr');})){cb.closest('tr').classList.remove('mci-nfip-picked');cb.remove();}});
    all.onchange=function(){if(all.checked)rows.forEach(function(x){selected.add(x.info.key);});else selected.clear();managerUI();};
    var button=bar.querySelector('#mci-nfip-manager-download');
    all.checked=rows.length>0&&selected.size===rows.length;all.indeterminate=selected.size>0&&!all.checked;all.disabled=managerBusy||!rows.length;
    if(!managerBusy){var caption='Download Selected ('+selected.size+')';if(button.textContent!==caption)button.textContent=caption;button.disabled=!selected.size;button.style.opacity='1';}else button.disabled=true;
  }
  async function managerDownload(table) {
    var picks=managerRows(table).filter(function(x){return selected.has(x.info.key);}).map(function(x){return x.info;});if(!picks.length)return;
    managerBusy=true;managerUI();var button=document.getElementById('mci-nfip-manager-download');
    try {
      var link=findPrintDocumentsLink();if(!link)throw Error('Print Documents link unavailable. Use the carrier Print Documents page as fallback.');
      var url=new URL(link.getAttribute('href'),location.href), id=location.pathname.match(/\d+\/?$/)[0].replace('/','');
      if(url.origin!==location.origin||!/^\/Policy\/DocumentManagerAudit$/i.test(url.pathname)||url.searchParams.get('policyID')!==id)throw Error('Could not verify the Print Documents link.');
      button.textContent='Loading document links…';
      var resp=await fetch(url.href,{credentials:'same-origin'});if(!resp.ok)throw Error('HTTP '+resp.status);
      var final=new URL(resp.url);if(final.origin!==url.origin||final.pathname.toLowerCase()!==url.pathname.toLowerCase()||final.searchParams.get('policyID')!==id)throw Error('Unexpected document page.');
      var doc=new DOMParser().parseFromString(await resp.text(),'text/html'), audit=managerTable(doc);if(!audit)throw Error('Document links not found. Use Print Documents manually.');
      var h=getHeaderMap(audit), available=managerRows(audit), matched=[];
      for(var pick of picks){var matches=available.filter(function(x){return x.info.key===pick.key && (!pick.id || !x.info.id || pick.id===x.info.id);});if(matches.length!==1)continue;var a=matches[0].row.cells[h.name]?.querySelector('a[href]');if(!a)continue;var u=new URL(a.getAttribute('href'),final.href);if(u.origin!==location.origin||!/^https:$/.test(u.protocol)||a.getAttribute('href').startsWith('#'))continue;matched.push({...pick,link:u.href});}
      if(matched.length!==picks.length)throw Error('Could not uniquely match every selected document. No files downloaded; use Print Documents manually.');
      var policy=getPolicyNumber();if(!/^\d{5,}$/.test(policy))throw Error('Could not verify the policy number. Use Print Documents manually.');
      await downloadBatch(matched,policy,function(i,n){button.textContent='Downloading '+i+' / '+n+'…';});
    }catch(e){toast(e.message);}
    finally{managerBusy=false;managerUI();}
  }
  function safeRun(automatic) {
    if (isAuditPage()) { ensureInjectedWithObserver(); return; }
    if (isManager()) { if (automatic === true) enabled=true; else manual=true; managerUI(); return; }
  }
  if (isAuditPage()) { consumeRunFlag(); ensureInjectedWithObserver(); }
  // Read the actual toggle in the Master Menu's open shadow root, including late mounts.
  if (isManager()) {
    var previousToggle=null;
    var scan=function(){
      var toggle=document.getElementById('mci-shadow-host')?.shadowRoot?.querySelector('#mci_fd_auto_toggle');
      if(toggle){var next=toggle.getAttribute('data-on')==='1';if(previousToggle===true&&!next)manual=false;previousToggle=next;enabled=next;}
      if(enabled||manual)managerUI();else if(!managerBusy)clearManagerUI();
    };
    var poll=setInterval(scan,400);scan();
    window.addEventListener('pagehide',function(){clearInterval(poll);},{once:true});
  }

  // Master Menu triggers
  window.addEventListener('mci-flood-trigger', function (e) {
    try {
      if (e && e.detail && e.detail.eventName === "mci:flood-nfip") safeRun();
    } catch (err) {}
  });
  window.addEventListener("mci:flood-nfip", function (e) { safeRun(e.detail?.automatic === true); });

  // Debug
  window.MCI_FLOOD_DOWNLOADER_RUN = safeRun;

})();
