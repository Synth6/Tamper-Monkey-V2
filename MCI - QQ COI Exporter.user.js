// ==UserScript==
// @name         MCI - QQ COI Exporter
// @namespace    https://middlecreekins.com/
// @version      1.1.1
// @description  Export current ACORD 25 certificate holder schedules from the QQ ACORD toolbar.
// @match        https://app.qqcatalyst.com/*
// @grant        none
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/MCI%20-%20QQ%20COI%20Exporter.user.js
// @downloadURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/MCI%20-%20QQ%20COI%20Exporter.user.js
// ==/UserScript==
(() => {
    'use strict';

    const BUTTON_ID = 'mci-coi-export-list';
    let busy = false;
    let controller = null;
    let scheduled = false;
    let toastTimer;

    function numericId(value) {
        const text = String(value ?? '').trim();
        const id = Number(text);
        return /^\d+$/.test(text) && Number.isSafeInteger(id) && id > 0 ? id : null;
    }

    // The page dump contains two ToolBar IDs. Scope strictly to the editable
    // ACORD Forms list; the History toolbar must never receive this button.
    function context() {
        const customer = location.pathname.match(/^\/Contacts\/CommercialCustomer\/Details\/(\d+)\/?$/i);
        const policy = location.pathname.match(/^\/Policies\/Policy\/Details\/(\d+)\/?$/i);
        if (!customer && !policy) return null;
        const tab = document.querySelector('#AcordForms');
        const list = tab?.querySelector('#AcordList');
        const toolbar = list?.querySelector('[id="ToolBar"]');
        if (!toolbar || !tab.getClientRects().length || !toolbar.getClientRects().length) return null;
        const policyId = policy ? numericId(policy[1]) : null;
        const customerId = customer ? numericId(customer[1]) : numericId(document.querySelector('#overview input[name="hidCustomerId"]')?.value);
        if (!customerId || (policy && !policyId)) return null;
        const customerName = (policy ? document.querySelector('#SummaryTitle a[href*="/Contacts/"]')?.textContent : null)
            || document.title.split(' - ')[0].split(' | ')[0] || `QQ ${customerId}`;
        return {customerId, policyId, customerName: customerName.trim(), list, toolbar, path: location.pathname};
    }

    function visibleMasters(ctx) {
        // On policy pages the rendered list is the authority for membership,
        // not a policy number (renewals can reuse the same number).
        const search = ctx.list.querySelector('.SearchTextBox');
        if (search?.value.trim()) throw Error('Clear the ACORD Forms search before exporting.');
        const loading = [...ctx.list.querySelectorAll('.docsLoading, .section-loading')].some(e => e.getClientRects().length);
        if (loading) throw Error('ACORD Forms are still loading. Try again when the list is ready.');
        const pagination = ctx.list.querySelector('.top_Pagination');
        if (pagination?.querySelector('a, button, [role="button"]')) {
            throw Error('This policy has a paginated ACORD list. Open the customer ACORD tab to export all forms instead.');
        }
        const ids = new Set();
        for (const row of ctx.list.querySelectorAll('.AcordListTemplateContainer .AcordItemRow')) {
            if (row.querySelector('.PolicyItem.Number')?.textContent.trim() !== '25') continue;
            if (row.dataset.locked !== 'false') continue;
            const id = numericId(row.dataset.acordformid);
            if (!id || numericId(row.dataset.customerid) !== ctx.customerId) throw Error('ACORD row/customer mismatch.');
            // A form can be associated with multiple policies. Its presence in
            // the policy's own ACORD list is the scope, even if its primary ID differs.
            ids.add(id);
        }
        return ids;
    }

    function notify(message, error = false) {
        let toast = document.getElementById('mci-coi-export-notice');
        if (!toast) {
            toast = document.createElement('div');
            toast.id = 'mci-coi-export-notice';
            toast.setAttribute('role', 'status');
            document.body.append(toast);
        }
        toast.style.cssText = `position:fixed;top:18px;left:50%;transform:translateX(-50%);z-index:2147483647;max-width:620px;padding:10px 16px;border-radius:6px;background:${error ? '#a83232' : '#367526'};color:white;box-shadow:0 4px 16px #0004;font:600 13px Arial;white-space:pre-wrap;pointer-events:none;`;
        toast.textContent = message;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toast.remove(), error ? 10000 : 5000);
    }

    function samePage(ctx) {
        const current = context();
        return current && current.customerId === ctx.customerId && current.policyId === ctx.policyId && current.list === ctx.list && current.path === ctx.path;
    }

    function filename(ctx) {
        const safe = ctx.customerName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 100).replace(/[. ]+$/, '') || `QQ ${ctx.customerId}`;
        const policy = ctx.policyId ? ` - Policy ${ctx.policyId}` : '';
        return `${safe} - QQ Certificate Holders${policy} - ${new Date().toISOString().slice(0,10)}.csv`;
    }

    const pause = ms => new Promise(r=>setTimeout(r,ms));
    async function post(path, body, json, signal) {
      const r=await fetch(path,{method:'POST',credentials:'same-origin',signal,headers:{'Content-Type':json?'application/json; charset=UTF-8':'application/x-www-form-urlencoded; charset=UTF-8','X-Requested-With':'XMLHttpRequest'},body:json?JSON.stringify(body):new URLSearchParams(body)});
      if(!r.ok || r.redirected) throw Error('Unexpected HTTP response '+r.status);
      return json ? r.json() : r.text();
    }
    async function forms(id,signal) {
      const all=new Map();
      for(let page=1;page<=100;page++) {
        const Parameters=Object.entries({Filter:'Forms',PageNumber:page,OrderBy:null,SortDirection:null,CustomerID:id,Search:''}).map(([Key,Value])=>({Key,Value}));
        const data=await post('/Contacts/CommercialCustomer/GetTheSectionData',{sectionName:'AcordForms',sectionKey:{value:id,PageID:0,parentId:0,RequestedForChild:false,ReturnValueIsList:true,Parameters}},true,signal);
        if(!Array.isArray(data.Items)) throw Error('Unexpected ACORD list format');
        let added=0;
        for(const f of data.Items){if(!f.AcordFormID || Number(f.CustomerID)!==id) throw Error('Unexpected form/customer ID'); if(!all.has(f.AcordFormID)){all.set(f.AcordFormID,f);added++;}}
        const p=data.PagingInfo||data.Pagination||data;
        const total=Number(p.TotalPages??p.totalPages);
        const rows=Number(p.TotalRows??p.totalRows);
        if(Number.isFinite(total)&&page>=total || Number.isFinite(rows)&&all.size>=rows || !data.Items.length) return [...all.values()];
        if(!added) throw Error('Pagination repeated; completeness not verified');
        await pause(150);
      }
      throw Error('Pagination limit reached');
    }
    async function holders(f,signal){
      const html=await post('/Documents/DocumentDesigner/FetchCertHolderList',{DocumentData:JSON.stringify({DocumentID:f.AcordFormID,SelectedList:[]})},false,signal);
      const d=new DOMParser().parseFromString(html,'text/html');
      if(!d.querySelector('.editCertHoldersContent')) throw Error('Unexpected holder response');
      const nodes=[...d.querySelectorAll('input[name="GroupItems"]')];
      if(!nodes.length && !d.querySelector('.noneFound')) throw Error('Unrecognized empty holder list');
      return nodes.map(n=>{
        const box=n.closest('.group-item'); if(!box) throw Error('Unrecognized holder row');
        const get=e=>e?.getAttribute('title')||e?.textContent.trim()||'';
        const spans=box.querySelectorAll('.holder-address-description');
        const name=get(box.querySelector('.holder-name'))||n.dataset.name||'';
        if(!name||Number(n.dataset.groupid)!==Number(f.AcordFormID)) throw Error('Holder name or document mismatch');
        return {holderID:n.value,holderName:name,address:get(spans[0]),email:get(box.querySelector('.email-indicator')),description:get(spans[1]),selected:n.checked?'Yes':'No'};
      });
    }
    const cols=['QQ ID','Customer / Form Name','ACORD Document ID','Policy Numbers','Holder ID','Holder Name','Address','Email','Description','Selected','Status'];
    function download(rows, filename){
      const quote=v=>{let s=String(v??'');if(/^[\s]*[=+\-@]/.test(s)||/^[\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
      const blob=new Blob(['\ufeff'+[cols,...rows].map(r=>r.map(quote).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
      const url=URL.createObjectURL(blob), a=document.createElement('a');a.href=url;a.download=filename;a.click();setTimeout(()=>URL.revokeObjectURL(url),3000);
    }

    async function exportList(button) {
        if (busy) return;
        const ctx = context();
        if (!ctx) { notify('Open the ACORD tab first.', true); return; }
        let allowed;
        try {
            if (ctx.policyId) allowed = visibleMasters(ctx);
            if (allowed && !allowed.size) { notify('No editable ACORD 25 forms on this policy.', true); return; }
        } catch (e) { notify(e.message, true); return; }
        busy = true;
        controller = new AbortController();
        const signal = controller.signal;
        const rows = [];
        let count = 0, errors = 0;
        button.disabled = true;
        button.textContent = 'Loading forms…';
        try {
            const list = await forms(ctx.customerId, signal);
            if (!samePage(ctx)) throw Error('Page changed; export cancelled.');
            const master = list.filter(f => String(f.FormNumber) === '25' && (f.Locked === false || f.Locked === 'false') && (!allowed || allowed.has(numericId(f.AcordFormID))));
            if (allowed && (master.length !== allowed.size || [...allowed].some(id => !master.some(f => numericId(f.AcordFormID) === id)))) {
                throw Error('The current policy forms could not be verified against the customer form list. Refresh and try again.');
            }
            if (!master.length) { notify('No editable ACORD 25 forms found.', true); return; }
            for (let i = 0; i < master.length; i++) {
                if (signal.aborted || !samePage(ctx)) throw Error('Page changed; export cancelled.');
                const f = master[i];
                button.textContent = `Exporting ${i + 1}/${master.length}…`;
                const prefix = [ctx.customerId, f.Name, f.AcordFormID, f.PolicyNumber];
                try {
                    const hs = await holders(f, signal);
                    if (!hs.length) rows.push([...prefix, '', '', '', '', '', '', 'EMPTY SCHEDULE - review']);
                    for (const h of hs) {
                        rows.push([...prefix, h.holderID, h.holderName, h.address, h.email, h.description, h.selected, 'OK']);
                        count++;
                    }
                } catch (e) {
                    if (signal.aborted) throw e;
                    errors++;
                    rows.push([...prefix, '', '', '', '', '', '', 'ERROR: ' + e.message]);
                }
                await pause(150);
            }
            if (signal.aborted || !samePage(ctx)) throw Error('Page changed; export cancelled.');
            download(rows, filename(ctx));
            notify(`CSV downloaded: ${count} holder row(s), ${master.length} form(s).${errors ? `\n${errors} form error(s). Review non-OK rows.` : ''}`, errors > 0);
        } catch (e) {
            notify(signal.aborted ? 'Export cancelled because the ACORD page changed.' : `Export stopped: ${e.message}`, true);
        } finally {
            busy = false;
            controller = null;
            button.disabled = false;
            button.textContent = 'Export CSV List';
            schedule();
        }
    }

    let activeContext = null;
    function install() {
        const ctx = context();
        const old = document.getElementById(BUTTON_ID);
        if (busy && activeContext && !samePage(activeContext)) controller?.abort();
        if (!ctx) { old?.remove(); return; }
        if (old && old.parentElement === ctx.toolbar) {
            if (old.disabled !== busy) old.disabled = busy;
            if (!busy && old.textContent !== 'Export CSV List') old.textContent = 'Export CSV List';
            return;
        }
        old?.remove();
        const button = document.createElement('button');
        button.id = BUTTON_ID;
        button.type = 'button';
        button.textContent = 'Export CSV List';
        button.title = 'Export editable ACORD 25 certificate holders to CSV (no PDFs generated)';
        button.style.cssText = 'display:inline-block;vertical-align:middle;margin:0 8px;padding:3px 9px;background:#438b32;color:#fff;border:1px solid #367526;border-radius:3px;font:600 12px/16px Arial;cursor:pointer;';
        button.disabled = busy;
        button.addEventListener('mouseenter', () => { if (!button.disabled) button.style.background = '#367526'; });
        button.addEventListener('mouseleave', () => { button.style.background = '#438b32'; });
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            activeContext = context();
            exportList(button);
        });
        const icon = ctx.toolbar.querySelector('img[alt="List View"]');
        if (icon) icon.after(button);
        else ctx.toolbar.prepend(button);
    }

    function schedule() {
        if (scheduled) return;
        scheduled = true;
        setTimeout(() => { scheduled = false; install(); }, 100);
    }

    new MutationObserver(schedule).observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden']});
    window.addEventListener('hashchange', schedule);
    window.addEventListener('popstate', schedule);
    install();
})();
