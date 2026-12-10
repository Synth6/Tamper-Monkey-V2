// ==UserScript==
// @name         Progressive - Commercial Downloader (MCI)
// @namespace    https://middlecreekins.com/
// @version      0.1.3
// @description  Progressive Commercial: Batch download selected commercial policy PDFs with descriptive filenames
// @match        https://clpolicy.foragentsonly.com/*
// @match        https://*.foragentsonly.com/Express/*
//
// @updateURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/Progressive%20-%20Commercial%20Downloader%20(MCI).user.js
// @downloadURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/Progressive%20-%20Commercial%20Downloader%20(MCI).user.js
//
// @run-at       document-idle
// @grant        GM_setClipboard
// @exclude      https://*/Express/PDFHandler.ashx*
// ==/UserScript==

(function () {
  'use strict';
  const EVENT = 'mci:progressive-commercial';
  const FLAG = '__mci_prog_comm_active__';
  const selector = '.pdfFileIcon a';
  let active = false, busy = false, observer, panel, status, download, count, timer;
  const selected = new Set(), results = new Map();
  const clean = s => String(s || '').trim().replace(/\s+/g, ' ').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').replace(/[. ]+$/, '');
  const pageOK = () => location.hostname === 'clpolicy.foragentsonly.com' && /\/Express\/Default\.aspx$/i.test(location.pathname) && (document.body?.classList.contains('DocumentSummary_body') || new URLSearchParams(location.search).get('pageName') === 'PolicyDocuments');
  function parse(a) {
    const row = a.closest('tr');
    if (!row) return null;
    const config = a.closest('.g-actionAcross')?.querySelector('[data-config]')?.getAttribute('data-config') || '';
    const match = config.match(/PostFormNewTab\('PDFHandler\.ashx',\s*\{(.*?)\},\s*true\)/s);
    if (!match) return null;
    const fields = new URLSearchParams();
    const re = /\s*([A-Za-z][\w]*)\s*:\s*'([^'\\]*)'\s*(,|$)/gy;
    let pos = 0;
    while (pos < match[1].length) {
      re.lastIndex = pos; const m = re.exec(match[1]);
      if (!m || fields.has(m[1])) return null;
      fields.append(m[1], m[2]); pos = re.lastIndex;
    }
    const date = row.querySelector('[fieldref="PolicyIndexList.Date"]')?.textContent.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    const label = clean(a.textContent);
    if (!date || !label || !['sessionID','PolicyNumber','DocumentType','Timestamp','Index'].every(k=>fields.get(k))) return null;
    const base = clean(fields.get('PolicyNumber'))+' - '+label+' - '+date[1].padStart(2,'0')+'-'+date[2].padStart(2,'0')+'-'+date[3];
    const key = JSON.stringify([fields.get('PolicyNumber'),fields.get('DocumentType'),fields.get('Timestamp'),fields.get('Recipient'),fields.get('Index'),fields.get('DeliveryType')]);
    return {a,row,fields,base,key};
  }
  function items() { return [...document.querySelectorAll(selector)].map(parse).filter(Boolean); }
  function note(s) { if(status) status.textContent=s; }
  function refresh() {
    if (!active || !pageOK()) return;
    const list = items();
    if (!list.length) { note('No supported documents found.'); return; }
    if (!panel?.isConnected) {
      const table=list[0].row.closest('table'); if(!table) return;
      panel=document.createElement('div'); panel.id='mci-prog-batch';
      panel.style.cssText='display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:8px;margin:8px 0;background:#eef5f8;border:1px solid #b9d1dc;border-radius:5px;font:12px Arial;color:#19394a;';
      const button=(label,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.style.cssText='padding:5px 9px;border:1px solid #9bb6c4;border-radius:4px;background:white;color:#19394a;cursor:pointer;font:12px Arial;';b.addEventListener('click',fn);panel.append(b);return b;};
      button('Select all',()=>{if(!busy){items().forEach(i=>selected.add(i.key));refresh();}});
      button('Clear',()=>{if(!busy){selected.clear();refresh();}});
      download=button('Download selected',run);download.style.background='#176e48';download.style.color='white';
      count=document.createElement('span');panel.append(count);status=document.createElement('span');status.setAttribute('role','status');panel.append(status);
      table.before(panel);
    }
    for(const item of list){
      let wrap=item.a.parentElement.querySelector('.mci-prog-choice');
      if(!wrap){wrap=document.createElement('span');wrap.className='mci-prog-choice';wrap.style.cssText='display:inline-flex;align-items:center;gap:3px;margin-right:5px;vertical-align:middle;';const cb=document.createElement('input');cb.type='checkbox';cb.style.cssText='appearance:auto;width:15px;height:15px;margin:0;cursor:pointer;';const mark=document.createElement('span');wrap.append(cb,mark);item.a.before(wrap);cb.addEventListener('change',()=>{const current=parse(item.a);if(!current)return;cb.checked?selected.add(current.key):selected.delete(current.key);refresh();});}
      const cb=wrap.firstChild;cb.checked=selected.has(item.key);cb.disabled=busy;cb.setAttribute('aria-label','Select '+item.base);const mark=wrap.lastChild;const result=results.get(item.key)||'';if(mark.textContent!==result)mark.textContent=result;mark.style.color=result==='✗'?'#b22222':'#187447';
    }
    const n=list.filter(i=>selected.has(i.key)).length; const label=`${n} selected`;if(count.textContent!==label)count.textContent=label;download.disabled=busy||!n;
  }
  async function save(item,name){
    const response=await fetch(new URL('PDFHandler.ashx',location.href),{method:'POST',credentials:'same-origin',body:item.fields,cache:'no-store',redirect:'error'});
    if(!response.ok)throw Error('HTTP '+response.status);
    const blob=await response.blob();const signature=await blob.slice(0,5).text();if(signature!=='%PDF-')throw Error('Response is not a PDF');
    const url=URL.createObjectURL(new Blob([blob],{type:'application/pdf'}));const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
  }
  async function run(){
    if(busy||!active||!pageOK())return;const all=items();const batch=all.filter(i=>selected.has(i.key));if(!batch.length)return;busy=true;refresh();let ok=0,failed=0;const used=new Set();
    for(const [index,item] of batch.entries()){
      let name=item.base; if(all.filter(x=>x.base===item.base).length>1)name+=' - '+clean((item.fields.get('DeliveryType')||'').split('&')[0]||'Document')+' - '+clean(item.fields.get('Recipient')||'');let final=name+'.pdf',suffix=2;while(used.has(final))final=name+' ('+suffix+++').pdf';used.add(final);
      note(`Downloading ${index+1}/${batch.length}…`);
      try{if(!pageOK()||!item.a.isConnected)throw Error('Document page changed');await save(item,final);results.set(item.key,'✓');selected.delete(item.key);ok++;}catch(e){results.set(item.key,'✗');failed++;}refresh();await new Promise(r=>setTimeout(r,350));
    }
    busy=false;refresh();note(`${ok} sent to browser${failed?'; '+failed+' failed (still selected)':''}.`);
  }
  function preview(e){if(!active||!pageOK())return;const a=e.target.closest?.(selector);const item=a&&parse(a);if(!item)return;try{GM_setClipboard(item.base);note('Filename copied for preview.');}catch(_) {note('Clipboard unavailable.');}}
  function activate(){if(!pageOK())return;if(active){refresh();return;}active=true;window[FLAG]=true;document.addEventListener('click',preview,true);observer=new MutationObserver(()=>{clearTimeout(timer);timer=setTimeout(refresh,120);});observer.observe(document.body,{childList:true,subtree:true});refresh();}
  function deactivate(){if(busy)return;active=false;window[FLAG]=false;observer?.disconnect();clearTimeout(timer);document.removeEventListener('click',preview,true);panel?.remove();document.querySelectorAll('.mci-prog-choice').forEach(e=>e.remove());selected.clear();results.clear();}
  window.addEventListener(EVENT,activate);
  document.addEventListener('keydown',e=>{if(pageOK()&&e.altKey&&e.shiftKey&&e.key.toLowerCase()==='p'){e.preventDefault();active?deactivate():activate();}},true);
})();
