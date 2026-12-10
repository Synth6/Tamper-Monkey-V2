// ==UserScript==
// @name         Erie - File Downloader (MCI)
// @namespace    mci-tools
// @version      1.0.6
// @description  Batch PDF downloads with automatic filenames and manual clipboard fallback. Triggered from Master Menu.
// @match        https://portal.agentexchange.com/*
// @match        https://www.agentexchange.com/*
// @match        https://*.agentexchange.com/*
// @match        https://customerdatamanagement.agentexchange.com/*
// @run-at       document-idle
// @grant        none
// @updateURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/Erie%20-%20File%20Downloader%20(MCI).user.js
// @downloadURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/Erie%20-%20File%20Downloader%20(MCI).user.js
// ==/UserScript==

(function () {
  'use strict';
  if (!location.pathname.toLowerCase().startsWith('/documentlistweb/')) return;
  const selector = 'form[action*="/api/pdf/download"]';
  const marker = 'mci-erie-batch';
  let active = false, busy = false, lastTrigger = 0, observer, timer, bar;
  const entries = new Map();
  const text = el => (el?.textContent || '').replace(/\s+/g,' ').trim();
  const visible = el => !!el?.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const norm = s => String(s || '').replace(/[^a-z0-9]/gi,'').toUpperCase();
  const policy = () => document.querySelector('#policy-dropdown')?.value || '';
  function descriptor(form) {
    const row = form.closest('tr'), cell = form.closest('td[data-th="Type"]');
    if (!row || !cell || !visible(cell)) return null;
    const data = new URLSearchParams(new FormData(form));
    const url = new URL(form.action, location.href);
    if (url.origin !== location.origin || url.pathname.toLowerCase() !== '/documentlistweb/api/pdf/download' || form.method.toLowerCase() !== 'post') return null;
    if (!data.get('documentHandle') && !data.get('referenceId')) return null;
    const p = data.get('policyNumber');
    if (!p || (policy() && norm(p) !== norm(policy()))) return null;
    const opt = document.querySelector('#policy-dropdown option:checked');
    const display = text(opt).match(/\(([^)]+)\)/)?.[1];
    const displayPolicy = display?.split(/\s+-\s+/)[0].trim();
    const policyLabel = displayPolicy && norm(displayPolicy) === norm(p) ? displayPolicy : p;
    const type = text(form.querySelector('.download-btn')) || text(form.querySelector('.declaration-only'));
    const date = ['Created', 'Document Effective', 'Policy Effective']
      .map(label => text([...row.cells].find(c => c.dataset.th === label && visible(c))))
      .find(value => /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(value)) || '';
    const recipientCell = [...row.cells].find(c => c.dataset.th === 'Recipient' && visible(c));
    const extra = text(recipientCell?.querySelector('.info-label'));
    const clone = recipientCell?.cloneNode(true);
    clone?.querySelectorAll('.info-label').forEach(el => el.remove());
    if (!type) return null;
    const name = [policyLabel,type,text(cell.querySelector('.info-label')),date.replace(/\//g,'-'),text(clone),extra].filter(Boolean).join(' ').replace(/[\\/:*?"<>|\x00-\x1f]/g,'-').slice(0,220).trim();
    return {key:url.href+'?'+data.toString(),url:url.href,body:data.toString(),name,cell,form};
  }
  function button(label, fn) {const b=document.createElement('button'); b.type='button'; b.textContent=label; b.style.cssText='border:1px solid #aab5bf;border-radius:4px;padding:5px 9px;background:white;color:#163c58;cursor:pointer;font:inherit'; b.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();fn();});return b;}
  function update() {
    if (!bar) return;
    const n=[...entries.values()].filter(x=>x.check.checked).length;
    const label=`Download Selected (${n})`;
    if(bar.download.textContent!==label)bar.download.textContent=label;
    bar.download.disabled=busy||!n;
    bar.all.disabled=bar.clear.disabled=busy;
  }
  function scan() {
    if (!active || busy) return;
    const found=new Map();
    document.querySelectorAll(selector).forEach(f=>{const d=descriptor(f);if(d&&!found.has(d.key))found.set(d.key,d);});
    for(const [k,e] of entries) if(!found.has(k)||found.get(k).cell!==e.cell){e.wrap.remove();entries.delete(k);}
    if(!found.size){bar?.remove();bar=null;return;}
    const table=document.querySelector('.right-column > table') || found.values().next().value.cell.closest('table');
    if(!bar || !bar.isConnected){bar=document.createElement('div');bar.className=marker;bar.style.cssText='display:flex;align-items:center;flex-wrap:wrap;gap:7px;padding:7px 0;font:13px Arial,sans-serif;color:#163c58';
      const title=document.createElement('strong');title.textContent='MCI Downloader';
      bar.all=button('Select All',()=>{entries.forEach(e=>e.check.checked=true);update();});
      bar.clear=button('Clear',()=>{entries.forEach(e=>e.check.checked=false);update();});
      bar.download=button('Download Selected',download);bar.download.style.background='#176f43';bar.download.style.color='white';
      bar.status=document.createElement('span');bar.status.setAttribute('role','status');bar.append(title,bar.all,bar.clear,bar.download,bar.status);table.before(bar);
    }
    for(const [key,d] of found){if(entries.has(key))continue;
      const wrap=document.createElement('span');wrap.className=marker;wrap.style.cssText='display:inline-flex;float:left;align-items:center;gap:4px;margin:3px 8px 3px 4px;vertical-align:middle';
      const check=document.createElement('input');check.type='checkbox';check.setAttribute('aria-label','Select '+d.name);check.style.cssText='appearance:auto!important;display:inline-block!important;position:static!important;opacity:1!important;width:16px;height:16px;margin:0;cursor:pointer;accent-color:#176f43';
      const status=document.createElement('span');status.style.fontSize='13px';
      wrap.append(check,status);wrap.addEventListener('click',e=>e.stopPropagation());check.addEventListener('change',update);d.cell.prepend(wrap);entries.set(key,{...d,wrap,check,status});
    }update();
  }
  async function download(){
    if(busy)return;scan();const selected=[...entries.values()].filter(e=>e.check.checked);if(!selected.length)return;
    const startingPolicy=policy();busy=true;update();entries.forEach(e=>e.check.disabled=true);
    let sent=0,failed=0;const used=new Set();
    try{for(const [i,e] of selected.entries()){
      if(policy()!==startingPolicy){bar.status.textContent='Policy changed; stopped.';break;}
      bar.status.textContent=`Downloading ${i+1}/${selected.length}…`;e.status.textContent='…';
      try{
        const live=descriptor(e.form);if(!live||live.key!==e.key)throw new Error('Document changed; select again');
        const response=await fetch(live.url,{method:'POST',credentials:'same-origin',redirect:'error',body:new URLSearchParams(live.body),signal:AbortSignal.timeout(90000)});
        if(!response.ok)throw new Error('HTTP '+response.status);
        const blob=await response.blob();const sig=await blob.slice(0,5).text();if(sig!=='%PDF-')throw new Error('Response is not a PDF');
        if(policy()!==startingPolicy)throw new Error('Policy changed');
        let name=live.name, n=2;while(used.has(name.toLowerCase()))name=live.name+' ('+n+++')';used.add(name.toLowerCase());
        const url=URL.createObjectURL(new Blob([blob],{type:'application/pdf'}));const a=document.createElement('a');a.href=url;a.download=name+'.pdf';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
        e.status.textContent='✓';e.status.style.color='#176f43';e.status.title='PDF sent to browser';e.check.checked=false;sent++;
        await new Promise(r=>setTimeout(r,350));
      }catch(err){failed++;e.status.textContent='✗';e.status.style.color='#b91c1c';e.status.title=err.message;}
    }}finally{busy=false;if(bar)bar.status.textContent=`${sent} sent · ${failed} failed · ${selected.length-sent-failed} skipped`;entries.forEach(e=>e.check.disabled=false);scan();update();}
  }
  function copyPreviewName(event) {
    if (!active || !event.isTrusted || !(event.target instanceof Element)) return;
    const clicked = event.target.closest('button.download-btn, button.declaration-only, button.complete-declaration');
    if (!clicked || clicked.disabled) return;
    // The declaration dropdown toggle is not itself a PDF preview.
    if (clicked.classList.contains('download-btn') && !clicked.closest(selector)) return;
    const cell = clicked.closest('td[data-th="Type"]');
    const form = clicked.closest(selector) || cell?.querySelector(selector);
    const d = form && descriptor(form);
    if (!d) return;
    const filename = d.name + (clicked.classList.contains('complete-declaration') ? ' and forms' : '');
    // Copy before native navigation steals focus; do not intercept the native click.
    const copy = document.createElement('textarea');
    copy.value = filename;
    copy.setAttribute('readonly', '');
    copy.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    const previous = document.activeElement;
    document.body.append(copy);
    let copied = false;
    try { copy.select(); copied = document.execCommand('copy'); } catch (_) {}
    finally { copy.remove(); previous?.focus?.({preventScroll:true}); }
    const report = ok => { if (bar) bar.status.textContent = ok ? 'Filename copied' : 'Clipboard copy failed'; };
    if (copied) report(true);
    else if (navigator.clipboard?.writeText) navigator.clipboard.writeText(filename).then(() => report(true), () => report(false));
    else report(false);
  }
  document.addEventListener('click', copyPreviewName, true);
  function schedule(){clearTimeout(timer);timer=setTimeout(scan,100);}
  function toggle(){if(busy)return;if(active){active=false;observer?.disconnect();clearTimeout(timer);window.removeEventListener('resize',schedule);entries.forEach(e=>e.wrap.remove());entries.clear();bar?.remove();bar=null;return;}
    active=true;scan();observer=new MutationObserver(records=>{if(records.some(r=>!r.target.closest?.('.'+marker)))schedule();});observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['class','style','value']});window.addEventListener('resize',schedule);
  }
  function trigger(detail){if(!['erie','erie-natgen'].includes(detail?.tool))return;const now=Date.now();if(now-lastTrigger<250)return;lastTrigger=now;toggle();}
  window.addEventListener('message',e=>{if(e.data?.__mci==='run-file-downloader')trigger(e.data.detail);});
  window.addEventListener('mci:file-downloader',e=>trigger(e.detail),true);
  document.addEventListener('mci:file-downloader',e=>trigger(e.detail),true);
})();
