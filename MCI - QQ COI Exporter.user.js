// ==UserScript==
// @name         MCI - QQ COI Exporter
// @namespace    https://middlecreekins.com/
// @version      1.7.6
// @description  Export, compare and reconcile ACORD 25 certificate holders using QQ native controls.
// @match        https://app.qqcatalyst.com/*
// @grant        none
// @run-at       document-idle
// @noframes
// @updateURL    https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/MCI%20-%20QQ%20COI%20Exporter.user.js
// @downloadURL  https://raw.githubusercontent.com/Synth6/Tamper-Monkey-V2/main/MCI%20-%20QQ%20COI%20Exporter.user.js
// ==/UserScript==
(() => {
    'use strict';

    // ========================================================================
    // SHARED STATE AND HELPERS
    // ========================================================================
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

    // ========================================================================
    // CUSTOMER AND POLICY CONTEXT
    // ========================================================================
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

    // ========================================================================
    // NOTIFICATIONS AND PAGE GUARDS
    // ========================================================================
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

    function filename(ctx, format) {
        const safe = ctx.customerName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 100).replace(/[. ]+$/, '') || `QQ ${ctx.customerId}`;
        const policy = ctx.policyId ? ` - Policy ${ctx.policyId}` : '';
        return `${safe} - QQ Certificate Holders${policy} - ${new Date().toISOString().slice(0,10)}.${format}`;
    }

    // ========================================================================
    // QQ REQUESTS AND LEGACY HTML FALLBACK
    // ========================================================================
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
    // ========================================================================
    // STRUCTURED EXPORT — saved holder data from editable ACORD forms
    // ========================================================================
    const REMARK_KEY = 'CertificateOfLiabilityInsurance_ACORDForm_RemarkText_A';
    const ACORD25_TEMPLATE = 'b959b2fc-14a9-4036-af36-5c9cd1fc8727';
    const clean = value => String(value ?? '').trim();

    function structuredHolder(holder, f) {
        let data = holder.Data;
        if (typeof data === 'string') data = data.trim() ? JSON.parse(data) : null;
        const remarks = (data?.Pages || []).flatMap(page => page.Fields || [])
            .filter(field => field.Key === REMARK_KEY).map(field => clean(field.Value)).filter(Boolean);
        const r = {
            acordFormId: numericId(f.AcordFormID), formName: clean(f.Name || f.Description),
            policyNumbers: clean(f.PolicyNumber), holderId: numericId(holder.LossPayeeID ?? holder.AcordLossPayeeID),
            name: clean(holder.Name), addressLine1: clean(holder.AddressLine1 ?? holder.Line1),
            addressLine2: clean(holder.AddressLine2 ?? holder.Line2), city: clean(holder.City),
            state: clean(holder.State), zip: clean(holder.Zip), email: clean(holder.Email),
            remarks: [...new Set(remarks)].join('\n') || clean(holder.AcordDescription ?? holder.DescriptionOp),
            source: 'saved_acord', status: 'OK', selected: ''
        };
        if (!r.name || !r.holderId) throw Error('Unrecognized saved holder record.');
        r.address = [r.addressLine1, r.addressLine2, [r.city, [r.state, r.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join('\n');
        return r;
    }

    async function savedSchedule(f, ctx, signal) {
        // QQ initializes lossPayeeList from this embedded JSON. Read it without
        // opening a visible tab, executing page scripts or changing a holder.
        const id = numericId(f.AcordFormID);
        const row = [...ctx.list.querySelectorAll('.AcordItemRow')].find(r => numericId(r.dataset.acordformid) === id);
        const policyId = numericId(f.PolicyID ?? f.PolicyId ?? f.ParentPolicyID ?? row?.dataset.policyid) || ctx.policyId;
        const template = clean(f.AcordTemplateID ?? f.TemplateID ?? row?.dataset.templateid) || ACORD25_TEMPLATE;
        const query = new URLSearchParams({NewAcord: 'false', ContactID: String(ctx.customerId), PolicyID: String(policyId || 0), acordFormId: String(id), TemplateID: template, StackTargetID: ''});
        const response = await fetch('/AcordForms/Acord/OpenForm?' + query, {credentials: 'same-origin', redirect: 'error', signal});
        if (!response.ok) throw Error('ACORD page HTTP ' + response.status);
        const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
        const main = doc.querySelector('#main.acord-main');
        const form = doc.querySelector('#acordFormContainer .parentAcordForm') || doc.querySelector('.parentAcordForm');
        if (numericId(main?.dataset.contactid) !== ctx.customerId || numericId(form?.dataset.formid) !== id || form.querySelector('.divAcordMain')?.dataset.formid !== '25') {
            throw Error('ACORD page/customer identity not verified.');
        }
        const raw = doc.querySelector('#acord-losspayees')?.getAttribute('data-losspayees');
        if (!raw) throw Error('Embedded holder data not found.');
        const data = JSON.parse(raw);
        if (!Array.isArray(data.Items)) throw Error('Unexpected saved holder list.');
        return data.Items.map(h => structuredHolder(h, f));
    }

    // The import-list endpoint returns OTHER forms, not the requested form.
    // Use only verified in-scope ACORD categories; never import global contacts
    // or policy additional interests as if they were saved certificate holders.
    function otherSchedules(response, allowed, currentId) {
        if (!Array.isArray(response?.Categories) || !Array.isArray(response?.LossPayees)) throw Error('Unexpected import list.');
        const result = new Map();
        for (const category of response.Categories) {
            const id = numericId(category.AcordFormID);
            if (!id || id === currentId || !allowed.has(id) || ['0','1'].includes(String(category.ImportSourceID))) continue;
            const rows = response.LossPayees.filter(h => numericId(h.AcordFormID) === id && String(h.ImportSource) === String(category.ImportSourceID));
            // An empty category is not sufficient evidence of a complete list.
            if (rows.length) result.set(id, rows.map(h => structuredHolder(h, allowed.get(id))));
        }
        return result;
    }

    async function recoverSchedules(f, ctx, allowed, signal) {
        const id = numericId(f.AcordFormID);
        const row = [...ctx.list.querySelectorAll('.AcordItemRow')].find(r => numericId(r.dataset.acordformid) === id);
        const policy = numericId(f.PolicyID ?? f.PolicyId ?? f.ParentPolicyID ?? row?.dataset.policyid);
        // Only use the request when the primary policy is known. The direct
        // saved schedule remains authoritative; this is a fallback for peers.
        if (!policy) return new Map();
        const response = await post('/AcordForms/Acord/GetLossPayeeImportList', {
            templateID: ACORD25_TEMPLATE, parentPolicyID: policy, relatedPolicyLineIDs: [], AcordFormID: id, CustomerID: ctx.customerId
        }, true, signal);
        return otherSchedules(response, allowed, id);
    }

    // ========================================================================
    // EXPORT FORMATS — compatible CSV and versioned JSON
    // ========================================================================
    const cols = ['QQ ID','Customer / Form Name','ACORD Document ID','Policy Numbers','Holder ID','Holder Name','Address','Email','Description','Selected','Status', 'Address Line 1','Address Line 2','City','State','ZIP','Source'];

    function exportContent(ctx, records, issues, format) {
        if (format === 'json') return JSON.stringify({schema: 'mci.qq.certificate-holders', schemaVersion: 1,
            customerId: ctx.customerId, customerName: ctx.customerName, policyId: ctx.policyId,
            exportedAt: new Date().toISOString(), complete: !issues.some(i => i.status !== 'EMPTY SCHEDULE - review'), holders: records, issues}, null, 2);
        const rows = [...records, ...issues].map(r => [ctx.customerId, r.formName, r.acordFormId, r.policyNumbers, r.holderId,
            r.name, r.address, r.email, r.remarks, r.selected, r.status, r.addressLine1, r.addressLine2, r.city, r.state, r.zip, r.source]);
        const quote = value => {
            let text = String(value ?? '');
            if (/^[\s]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
            return '"' + text.replace(/"/g, '""') + '"';
        };
        return '\ufeff' + [cols, ...rows].map(row => row.map(quote).join(',')).join('\r\n');
    }

    function downloadExport(ctx, records, issues, format) {
        const content = exportContent(ctx, records, issues, format);
        const type = format === 'json' ? 'application/json' : 'text/csv';
        const url = URL.createObjectURL(new Blob([content], {type: type + ';charset=utf-8'}));
        const a = document.createElement('a');
        a.href = url;
        a.download = filename(ctx, format);
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 3000);
    }

    // ========================================================================
    // EXPORT WORKFLOW — shared by both file formats
    // ========================================================================
    async function exportList(button, format) {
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
        const records = [], issues = [], failed = new Map();
        const byForm = new Map();
        const ensurePage = () => { if (signal.aborted || !samePage(ctx)) throw Error('Page changed; export cancelled.'); };
        button.disabled = true;
        button.textContent = 'Loading forms…';
        try {
            const list = await forms(ctx.customerId, signal);
            ensurePage();
            const master = list.filter(f => String(f.FormNumber) === '25' && (f.Locked === false || f.Locked === 'false') && (!allowed || allowed.has(numericId(f.AcordFormID))));
            if (allowed && (master.length !== allowed.size || [...allowed].some(id => !master.some(f => numericId(f.AcordFormID) === id)))) throw Error('Policy forms could not be verified. Refresh and try again.');
            if (!master.length) { notify('No editable ACORD 25 forms found.', true); return; }
            const scoped = new Map(master.map(f => [numericId(f.AcordFormID), f]));
            for (let i = 0; i < master.length; i++) {
                ensurePage();
                const f = master[i], id = numericId(f.AcordFormID);
                button.textContent = `Exporting ${i + 1}/${master.length}…`;
                try { byForm.set(id, await savedSchedule(f, ctx, signal)); }
                catch (e) { ensurePage(); failed.set(id, e.message); }
            }
            // If embedded JSON could not be read, try the verified import-list
            // endpoint for other forms before falling back to the old HTML list.
            if (failed.size && master.length > 1) {
                for (const f of master) {
                    ensurePage();
                    try {
                        const recovered = await recoverSchedules(f, ctx, scoped, signal);
                        for (const [id, rows] of recovered) if (failed.has(id)) { byForm.set(id, rows); failed.delete(id); }
                    } catch (e) { ensurePage(); }
                    if (!failed.size) break;
                }
            }
            for (const f of master) {
                ensurePage();
                const id = numericId(f.AcordFormID);
                const base = {acordFormId: id, formName: clean(f.Name || f.Description), policyNumbers: clean(f.PolicyNumber)};
                if (failed.has(id)) {
                    try {
                        const fallback = await holders(f, signal);
                        byForm.set(id, fallback.map(h => ({...base, holderId: h.holderID, name: h.holderName, address: h.address, email: h.email, remarks: h.description, selected: h.selected, source: 'legacy_html', status: 'OK', addressLine1: '', addressLine2: '', city: '', state: '', zip: ''})));
                        issues.push({...base, status: 'REVIEW - HTML fallback; structured address not available', source: 'legacy_html'});
                    } catch (e) { ensurePage(); issues.push({...base, status: 'ERROR: ' + failed.get(id) + '; fallback: ' + e.message}); }
                }
                const rows = byForm.get(id);
                if (rows && !rows.length) issues.push({...base, status: 'EMPTY SCHEDULE - review'});
                if (rows) records.push(...rows);
            }
            ensurePage();
            // Keep distinct saved source records for review, including different
            // remarks for the same location. Only exact repeats of a source ID
            // and identical contents can be safely dropped at export time.
            const unique = [...new Map(records.map(r => [JSON.stringify(r), r])).values()];
            downloadExport(ctx, unique, issues, format);
            notify(`${format.toUpperCase()} downloaded: ${unique.length} holder row(s), ${master.length} form(s).${issues.length ? '\n' + issues.length + ' review notice(s). Check export status.' : ''}`, issues.length > 0);
        } catch (e) {
            notify(signal.aborted ? 'Export cancelled because the ACORD page changed.' : `Export stopped: ${e.message}`, true);
        } finally {
            busy = false;
            controller = null;
            button.disabled = false;
            button.textContent = 'Export List ▾';
            schedule();
        }
    }

    // ========================================================================
    // NATIVE QQ HOLDER EDITOR AND VALIDATION
    // ========================================================================
    // Import only through QQ's native ACORD 25 holder editor. No save requests.
    const FIELD_MAP = {
        name: '.holder-name input', line1: '.holder-line1 input',
        line2: '.holder-line2 input', city: 'input.holder-city',
        state: 'input.holder-state', zip: 'input.holder-zip',
        email: '.holder-email input', remarks: '.holder-desc textarea'
    };
    let importPanel = null;
    const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const emailKey = s => String(s ?? '').toLowerCase().split(/[;,\s]+/).filter(Boolean).sort().join(';');
    const addressKey = r => norm([r.line1, r.line2, r.city, r.state, r.zip].join(' ')).replace(/\b(?:suite|ste|unit)\b/g,'').replace(/\s+/g,' ').trim();
    const recordKey = r => JSON.stringify([norm(r.name), addressKey(r), emailKey(r.email), norm(r.remarks)]);
    const fieldValue = (key, value) => key === 'zip' ? String(value ?? '').replace(/[-_\s]/g, '') : String(value ?? '').trim();
    const snapshotKey = r => JSON.stringify(Object.keys(FIELD_MAP).map(key => fieldValue(key, r[key])));
    const identityKey = r => norm(r.name) + '|' + addressKey(r);
    function validateEdit(original, replacement, others) {
        const changed = Object.keys(FIELD_MAP).filter(key => fieldValue(key, original[key]) !== fieldValue(key, replacement[key]));
        if (!changed.length) throw Error(`No changed fields for ${original.name}.`);
        if (changed.some(key => !['email','remarks'].includes(key))) {
            if (!replacement.name || !replacement.line1 || !replacement.city || !/^[A-Z]{2}$/.test(replacement.state) || !/^\d{5}(?:-?\d{4})?$/.test(replacement.zip)) {
                throw Error(`Complete name, street, city, state and ZIP for ${replacement.name}.`);
            }
            if (identityKey(original) !== identityKey(replacement) && others.some(r => identityKey(r) === identityKey(replacement) || (addressKey(r) === addressKey(replacement) && candidatesFor(replacement,[r]).length))) {
                throw Error(`Updated name/address may duplicate another QQ holder: ${replacement.name}.`);
            }
        }
        if (changed.includes('email') && replacement.email && replacement.email.split(/[;,]/).some(s=>!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim()))) throw Error(`Check email address(es) for ${replacement.name}.`);
        return changed;
    }
    function editorContext() {
        if (!/^\/AcordForms\/Acord\/(OpenForm|Acord25SelectionsView)$/i.test(location.pathname)) return null;
        const form = document.querySelector('.parentAcordForm');
        const modal = document.querySelector('#simplemodal-data .ManageCertHoldersContainer');
        const id = numericId(form?.dataset.formid);
        const customerId = numericId(document.querySelector('#main.acord-main')?.dataset.contactid);
        if (!id || !customerId || form.querySelector('.divAcordMain')?.dataset.formid !== '25' || !modal?.getClientRects().length) return null;
        return {form, modal, id, customerId, name: form.dataset.formdescription || `Form ${id}`};
    }
    function assertEditor(ctx) {
        const now = editorContext();
        if (!now || now.modal !== ctx.modal || now.form !== ctx.form || now.id !== ctx.id || now.customerId !== ctx.customerId) throw Error('QQ form or holder window changed.');
        if (ctx.modal.querySelector('.search-existing-list')?.value.trim()) throw Error('Clear the QQ holder search first.');
    }
    function fields(ctx) {
        return Object.fromEntries(Object.entries(FIELD_MAP).map(([key, selector]) => {
            const field = ctx.modal.querySelector('.holder-edit-fields ' + selector);
            if (!field || field.disabled) throw Error('QQ holder fields are not available.');
            return [key, field];
        }));
    }
    function readSelected(ctx) {
        return Object.fromEntries(Object.entries(fields(ctx)).map(([key, field]) => [key, field.value.trim()]));
    }
    function liveHolders(ctx) {
        assertEditor(ctx);
        const rows = [...ctx.modal.querySelectorAll('.row-holder .holder-row')];
        if (!rows.length && !ctx.modal.querySelector('.no-holders-found')?.getClientRects().length) throw Error('QQ list is not ready.');
        const original = rows.find(row => row.classList.contains('selected'));
        const result = [];
        for (const row of rows) {
            row.click();
            if (!row.classList.contains('selected')) throw Error('Could not select a QQ holder.');
            const holder = readSelected(ctx);
            if (!holder.name) throw Error('Finish or cancel the blank QQ holder before importing.');
            result.push(holder);
        }
        if (original) original.click();
        return result;
    }
    // ========================================================================
    // CSV IMPORT
    // ========================================================================
    function parseCSV(text) {
        const rows = []; let row = [], field = '', quoted = false, closed = false;
        text = text.replace(/^\uFEFF/, '');
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (quoted) {
                if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
                else if (c === '"') { quoted = false; closed = true; }
                else field += c;
            } else if (c === ',' || c === '\n' || c === '\r') {
                row.push(field); field = ''; closed = false;
                if (c !== ',') { if (c === '\r' && text[i + 1] === '\n') i++; rows.push(row); row = []; }
            } else if (c === '"' && !field && !closed) quoted = true;
            else { if (closed || c === '"') throw Error('Malformed CSV quotation.'); field += c; }
        }
        if (quoted) throw Error('Unclosed CSV quotation.');
        if (row.length || field || closed) { row.push(field); rows.push(row); }
        const header = rows.shift()?.map(norm) || [];
        if (new Set(header).size !== header.length) throw Error('Duplicate CSV headers.');
        return rows.filter(r => r.some(v => v.trim())).map(r => {
            if (r.length !== header.length) throw Error('CSV column count mismatch.');
            return Object.fromEntries(header.map((h, i) => [h, r[i].trim()]));
        });
    }
    function sourceRows(text, ctx) {
        const rows = parseCSV(text);
        if (!rows.length || !('holder name' in rows[0]) && !('certificate holder' in rows[0])) throw Error('CSV needs Holder Name or Certificate Holder column.');
        const groups = new Map();
        let skipped = 0;
        for (const r of rows) {
            if (r['qq id'] && numericId(r['qq id']) !== ctx.customerId) throw Error('CSV contains another QQ customer.');
            if (r.status && !['ok', 'saved'].includes(r.status.toLowerCase())) { skipped++; continue; }
            const name = r['holder name'] || r['certificate holder'];
            if (!name) { skipped++; continue; }
            const group = r['acord document id'] || 'local';
            const a = r.address || '';
            const structured = r['address line 1'] || r['address line1'] || r['street address'] || '';
            // Flattened QQ addresses cannot safely distinguish the street from city.
            // Only split a multiline street/city address; otherwise require manual review.
            const lines = a.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
            const tail = lines.length > 1 ? lines[lines.length - 1].match(/^(.+?),\s*([A-Z]{2})\s+(\d{5}(?:-?\d{4})?)$/i) : null;
            const item = {name, line1: structured || (tail ? lines[0] : ''),
                line2: r['address line 2'] || r['address line2'] || (tail ? lines.slice(1,-1).join(' ') : ''),
                city: r.city || (tail?.[1] || ''), state: r.state || (tail?.[2] || ''),
                zip: r.zip || r['zip code'] || (tail?.[3] || ''), email: r.email || r['email address es'] || r['email addresses'] || '',
                remarks: r.description || r['special conditions remarks'] || r.remarks || '', raw: a,
                unresolved: !!a && !structured && !tail};
            if (!groups.has(group)) groups.set(group, {label: `${r['customer form name'] || 'CSV schedule'} (${group})`, rows: []});
            groups.get(group).rows.push(item);
        }
        if (!groups.size) throw Error('No usable holder rows.');
        return {groups, skipped};
    }
    // ========================================================================
    // ERIE WORD SCHEDULE IMPORT
    // ========================================================================
    // Read only the Word document body from the ZIP package, locally in Chrome.
    async function readDocx(file) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const v = new DataView(bytes.buffer);
        const u16 = p => v.getUint16(p, true), u32 = p => v.getUint32(p, true);
        let end = bytes.length - 22;
        while (end >= Math.max(0, bytes.length - 65557) && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
        if (end < Math.max(0, bytes.length - 65557) || u16(end+4) || u16(end+6)) throw Error('Invalid or unsupported Word ZIP.');
        let p = u32(end+16), entry = null;
        for (let i=0; i<u16(end+10); i++) {
            if (p+46 > end || u32(p)!==0x02014b50) throw Error('Invalid Word ZIP directory.');
            const n=u16(p+28), extra=u16(p+30), comment=u16(p+32);
            const name=new TextDecoder().decode(bytes.subarray(p+46,p+46+n)).replace(/\\/g,'/');
            if (name==='word/document.xml') {
                if (entry || u16(p+8)&1) throw Error('Duplicate or encrypted Word document.');
                entry={method:u16(p+10), size:u32(p+20), plain:u32(p+24), offset:u32(p+42)};
            }
            p+=46+n+extra+comment;
        }
        if (!entry || entry.plain>8e6 || entry.offset+30>bytes.length || u32(entry.offset)!==0x04034b50) throw Error('Unsupported Word document.');
        const start=entry.offset+30+u16(entry.offset+26)+u16(entry.offset+28);
        if (start+entry.size>bytes.length) throw Error('Truncated Word document.');
        let data=bytes.slice(start,start+entry.size);
        if (entry.method===8) {
            const reader=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
            const chunks=[]; let length=0;
            while (true) { const {done,value}=await reader.read(); if(done) break; length+=value.length; if(length>8e6 || length>entry.plain) { await reader.cancel(); throw Error('Word document exceeds size limit.'); } chunks.push(value); }
            data=new Uint8Array(length); let offset=0; for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.length;}
        } else if(entry.method!==0) throw Error('Unsupported Word compression.');
        if(data.length!==entry.plain) throw Error('Word document size mismatch.');
        const xml=new TextDecoder().decode(data);
        if(/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('Unsupported Word XML.');
        const doc=new DOMParser().parseFromString(xml,'application/xml');
        const ns='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
        const body=doc.getElementsByTagNameNS(ns,'body')[0];
        if(!body || doc.querySelector('parsererror')) throw Error('Invalid Word XML.');
        const lines=[];
        for(const para of body.getElementsByTagNameNS(ns,'p')) {
            let line='';
            for(const node of para.getElementsByTagNameNS(ns,'*')) {
                if(node.localName==='t') line+=node.textContent;
                else if(node.localName==='tab') line+=' ';
                else if(node.localName==='br' || node.localName==='cr') line+='\n';
            }
            lines.push(...line.split('\n').map(s=>s.trim()).filter(Boolean));
        }
        return parseErie(lines);
    }
    function parseErie(lines) {
        if(!lines.includes('Certificate Documentation Summary')) throw Error('Unrecognized Word certificate schedule.');
        const insured=lines[lines.indexOf('Insured Name')+1];
        if(!insured || !lines.includes('Insured Name')) throw Error('Missing insured name.');
        const markers=lines.map((s,i)=>({i,m:s.match(/^Certificate Holder (\d+) of (\d+)$/i)})).filter(x=>x.m);
        if(!markers.length || markers.some((x,i)=>+x.m[1]!==i+1 || +x.m[2]!==markers.length)) throw Error('Incomplete certificate holder schedule.');
        const rows=markers.map((marker,i)=>{
            const block=lines.slice(marker.i+1,markers[i+1]?.i??lines.length);
            const a=block.indexOf('Certificate Holder Name and Address'), b=block.indexOf('Policies Listed');
            if(a!==0 || b<3) throw Error(`Holder ${i+1}: missing name/address or policies.`);
            const address=block.slice(a+1,b), raw=address.join('\n');
            const tail=address.at(-1).match(/^(.+?),\s*([A-Z]{2})\s+(\d{5}(?:-\d{4})?)$/i);
            const middle=address.slice(1,-1);
            const street=middle.findIndex(s=>/^(?:\d+\s|P\.?\s*O\.?\s+BOX\b)/i.test(s));
            let name=address[0], line1='',line2='', unresolved=!tail || street<0;
            if(street>=0) {
                const prefix=middle.slice(0,street);
                const attention=prefix.findIndex(s=>/^(?:ATTN\b|C\/O\b|CARE OF\b)/i.test(s));
                name=[name,...(attention<0?prefix:prefix.slice(0,attention))].join(' ');
                line1=middle[street]; line2=[...(attention<0?[]:prefix.slice(attention)),...middle.slice(street+1)].join(' ');
            } else line1=middle.join(' ');
            const policies=[], notes=[], endorsements=[], jobs=[]; let section='policies';
            for(const s of block.slice(b+1)) {
                if(s==='Description of Operations'){section='remarks';continue;}
                if(/^Jobs:?$/i.test(s)){section='jobs';continue;}
                if(s==='Additional Insured Information'){section='endorsements';continue;}
                if(section==='policies') {
                    const m=s.match(/^(.+?)\s+-\s+Effective:\s*(\d{2}\/\d{2}\/\d{4})\s+-\s+Expiration:\s*(\d{2}\/\d{2}\/\d{4})$/i);
                    if(!m) throw Error(`Holder ${i+1}: unrecognized policy line: ${s.slice(0,180)}`);
                    policies.push({number:m[1],effective:m[2],expiration:m[3]});
                } else (section==='remarks'?notes:section==='jobs'?jobs:endorsements).push(s);
            }
            if(!policies.length) throw Error(`Holder ${i+1}: no policies.`);
            return {name,line1,line2,city:tail?.[1]||'',state:tail?.[2]||'',zip:tail?.[3]||'',email:'',remarks:notes.join(' '),raw,unresolved,policies,endorsements,jobs,docx:true};
        });
        return {groups:new Map([['word',{label:insured+' — Word schedule',rows}]]),skipped:0,insured};
    }
    // ========================================================================
    // POLICY REVIEW AND MATCHING
    // ========================================================================
    function policyReview(ctx, item) {
        const key=s=>String(s||'').replace(/[^a-z0-9]/gi,'').toUpperCase();
        const date=s=>String(s||'').trim().replace(/\b0(\d)/g,'$1');
        const fields=[...ctx.form.querySelectorAll('[data-fieldid$="PolicyNumberIdentifier_A"]')];
        return (item.policies||[]).map(p=>{
            const matched=fields.filter(f=>key(f.value)===key(p.number));
            const valid=matched.some(f=>{
                const id=f.dataset.fieldid;
                const prefix=id.replace('PolicyNumberIdentifier_A','');
                const get=s=>ctx.form.querySelector(`[data-fieldid="${prefix}${s}_A"]`)?.value;
                return date(get('EffectiveDate')||get('PolicyEffectiveDate'))===date(p.effective) && date(get('ExpirationDate')||get('PolicyExpirationDate'))===date(p.expiration);
            });
            return `${p.number} ${p.effective}–${p.expiration}: ${valid?'Term matches':matched.length?'Check term dates':'Not on form'}`;
        });
    }

    const nameCore = s => norm(s).replace(/\b(llc|inc|corp|corporation|company|co|custom|the)\b/g,'').replace(/\s+/g,' ').trim();
    function candidatesFor(r, existing) {
        const addr = r.unresolved ? norm(r.raw) : addressKey(r);
        const core = nameCore(r.name);
        return existing.filter(e => {
            const other = nameCore(e.name);
            return norm(e.name) === norm(r.name) || (addr && addressKey(e) === addr) ||
                (core && other && (core === other || (core.length > 5 && other.includes(core)) || (other.length > 5 && core.includes(other))));
        });
    }
    function classify(r, existing) {
        const sameName = existing.filter(e => norm(e.name) === norm(r.name));
        const addr = r.unresolved ? norm(r.raw) : addressKey(r);
        const exact = sameName.filter(e => addr && addressKey(e) === addr);
        if (exact.length) {
            if (exact.some(e => (!r.email || emailKey(e.email) === emailKey(r.email)) && (!r.remarks || norm(e.remarks) === norm(r.remarks)))) return 'Match';
            return 'Details differ';
        }
        const candidates = candidatesFor(r, existing);
        if (sameName.length && candidates.every(e => sameName.includes(e)) && !r.unresolved && r.line1 && r.city && r.zip && sameName.every(e=>e.line1 && e.city && e.zip)) return 'Different address';
        return candidates.length ? 'Review' : 'Missing';
    }
    // Read the actual customer overview, not the editable ACORD insured field or form title.
    async function businessName(ctx) {
        const path = `/Contacts/CommercialCustomer/Details/${ctx.customerId}`;
        try {
            const response = await fetch(path, {credentials:'same-origin', redirect:'error'});
            if (!response.ok || new URL(response.url).pathname.toLowerCase() !== path.toLowerCase()) return '';
            const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
            const node = doc.querySelector('#ContactDisplayName[data-fullname]');
            return node?.dataset.fullname?.trim() || '';
        } catch { return ''; }
    }
    function canAdd(item, existing) {
        const status=classify(item, existing);
        return status==='Missing' || (status==='Different address' && item.confirmAddress===true) ||
            (status==='Review' && item.confirmSeparate===true && candidatesFor(item,existing).every(e=>e.line1 && e.city && e.zip && addressKey(e)!==addressKey(item)));
    }
    // ========================================================================
    // NATIVE QQ STAGING
    // ========================================================================
    function appendNative(ctx, item) {
        assertEditor(ctx);
        const before = liveHolders(ctx);
        if (!canAdd(item, before)) throw Error(`Possible duplicate: ${item.name}`);
        const add = ctx.modal.querySelector('.add-holders-link');
        if (!add?.getClientRects().length) throw Error('QQ Add Holder is unavailable.');
        add.click();
        const rows = [...ctx.modal.querySelectorAll('.row-holder .holder-row')];
        if (rows.length !== before.length + 1 || !rows.at(-1).classList.contains('selected')) throw Error('QQ did not create exactly one selected holder.');
        const f = fields(ctx);
        for (const key of Object.keys(FIELD_MAP)) f[key].value = item[key] || '';
        // QQ's own focusout handler serializes all eight inputs into its modal model.
        // Use jQuery's native application event path, confirmed in QQ_ACORD_Source.js.
        if (typeof window.jQuery !== 'function') throw Error('QQ jQuery is unavailable.');
        window.jQuery(f.remarks).trigger('focusout');
        const after = liveHolders(ctx);
        if (after.length !== before.length + 1 || before.some((r,i) => recordKey(r) !== recordKey(after[i])) || recordKey(after.at(-1)) !== recordKey(item)) throw Error('QQ holder verification failed. Cancel the QQ holder popup to discard staged additions.');
    }
    function editNative(ctx, original, replacement) {
        assertEditor(ctx);
        const before = liveHolders(ctx);
        const matches = before.map((r,i)=>snapshotKey(r)===snapshotKey(original)?i:-1).filter(i=>i>=0);
        if (matches.length!==1) throw Error('Existing holder is no longer uniquely identifiable.');
        const index = matches[0];
        const changed = validateEdit(original,replacement,before.filter((r,i)=>i!==index));
        const row = [...ctx.modal.querySelectorAll('.row-holder .holder-row')][index];
        row.click();
        if (!row.classList.contains('selected') || snapshotKey(readSelected(ctx))!==snapshotKey(original)) throw Error('QQ holder selection changed.');
        if (typeof window.jQuery !== 'function') throw Error('QQ jQuery is unavailable.');
        const f = fields(ctx);
        if (ctx.modal.querySelector('.holder-premises')?.getClientRects().length) throw Error('Premises-specific holders require manual editing.');
        // Modify only the explicitly approved fields of the existing native model.
        // QQ's focusout handler retains the holder ID and other Data fields.
        for (const key of changed) f[key].value = replacement[key];
        window.jQuery(f.remarks).trigger('focusout');
        const after = liveHolders(ctx);
        if (after.length!==before.length || after.some((r,i)=>snapshotKey(r)!==snapshotKey(i===index?replacement:before[i]))) throw Error('QQ edit verification failed. Cancel the QQ holder popup to discard staged changes.');
    }
    // ========================================================================
    // IMPORT COMPARISON UI
    // ========================================================================
    async function showImport(ctx, source) {
        const {groups, skipped, insured} = source;
        assertEditor(ctx);
        const actualInsured = ctx.form.querySelector('[data-fieldid="NamedInsured_FullName_A"]')?.value || '';
        const customerName = insured && norm(insured) !== norm(actualInsured) ? await businessName(ctx) : '';
        assertEditor(ctx);
        const insuredMismatch = !!insured && ![actualInsured, customerName].some(n => norm(n) === norm(insured));
        const initial = liveHolders(ctx);
        const overlay = document.createElement('div');
        overlay.style.cssText = 'position:fixed;inset:0;background:#0009;z-index:2147483646;display:flex;align-items:center;justify-content:center;';
        const panel = document.createElement('div');
        panel.style.cssText = 'background:white;color:#222;box-sizing:border-box;width:min(1186px,96vw);max-height:92vh;display:flex;flex-direction:column;overflow:hidden;padding:18px;border-radius:8px;font:13px Arial;box-shadow:0 5px 25px #0008;';
        panel.className = 'mci-holder-comparison';
        const comparisonStyle = document.createElement('style');
        comparisonStyle.textContent = `
            .mci-holder-comparison > :not(.mci-holder-scroll) { flex: 0 0 auto !important; min-width: 0; }
            @media (max-height: 480px) {
                .mci-holder-comparison { overflow-y: auto !important; }
                .mci-holder-comparison > .mci-holder-scroll { min-height: 120px !important; }
            }
            .mci-holder-comparison > p { margin: 0; line-height: 1.4; overflow-wrap: anywhere; }
            .mci-holder-comparison > .mci-holder-scroll { flex: 1 1 auto !important; min-height: 0 !important; }
            .mci-holder-comparison .mci-holder-row > summary::-webkit-details-marker { display: none; }
            .mci-holder-comparison .mci-holder-row > summary:hover { background: #eaf2e9 !important; }
            .mci-holder-comparison .mci-holder-row[open] > summary { background: #e3eee2 !important; box-shadow: inset 3px 0 #438b32; }
            .mci-holder-comparison .mci-holder-row > summary:focus-visible { outline: 2px solid #438b32; outline-offset: -2px; }
            .mci-holder-comparison .mci-holder-name::before { content: '▸'; display: inline-block; width: 16px; color: #52724d; }
            .mci-holder-comparison .mci-holder-row[open] .mci-holder-name::before { content: '▾'; }
            .mci-holder-comparison .mci-field-table { width: 100%; table-layout: fixed; border-collapse: separate; border-spacing: 0; border: 1px solid #cbd5d0; border-radius: 6px; overflow: hidden; background: white; font: 13px/1.4 Arial; }
            .mci-holder-comparison .mci-field-table th, .mci-holder-comparison .mci-field-table td { padding: 6px 10px; text-align: left; vertical-align: top; overflow-wrap: anywhere; white-space: pre-wrap; border-bottom: 1px solid #e1e7e2; }
            .mci-holder-comparison .mci-field-table tr:last-child td { border-bottom: 0; }
            .mci-holder-comparison .mci-field-table th { background: #eef1ef; font-weight: 600; color: #415247; }
            .mci-holder-comparison .mci-field-table th:nth-child(2) { background: #e4effb; color: #245783; }
            .mci-holder-comparison .mci-field-table th:nth-child(3) { background: #e0efdf; color: #315d32; }
            .mci-holder-comparison .mci-field-table td:first-child { background: #f6f8f6; color: #4b5b50; font-weight: 600; }
            .mci-holder-comparison .mci-field-table td + td { border-left: 1px solid #e1e7e2; }
            .mci-holder-comparison .mci-field-table td.mci-different { background: #fff4d7; color: #785200; }
            .mci-holder-comparison .mci-field-table td.mci-empty { color: #68756c; font-style: italic; }
            .mci-holder-comparison .mci-field-table td.mci-action { cursor: pointer; }
            .mci-holder-comparison .mci-field-table td.mci-action:hover { box-shadow: inset 0 0 0 2px #8ba994; }
            .mci-holder-comparison .mci-field-table td.mci-picked { background: #d8efcf; color: #225d27; font-weight: 600; }
            .mci-holder-comparison .mci-field-table td.mci-custom { background: #dcecfb; color: #245783; font-weight: 600; }
            .mci-holder-comparison .mci-field-table td.mci-action:focus-visible { outline: 2px solid #438b32; outline-offset: -2px; }
            .mci-holder-comparison .mci-inline-editor { box-sizing: border-box; width: 100%; font: inherit; color: #222; background: white; border: 1px solid #438b32; padding: 4px; }
            .mci-holder-comparison .mci-resolution { background: #e7efe5; border: 1px solid #c1d2bd; border-radius: 5px; padding: 9px 12px; margin-top: 10px; }
            .mci-holder-comparison input[type="checkbox"] { accent-color: #438b32; }
            .mci-holder-comparison input:disabled, .mci-holder-comparison textarea:disabled { background: #f1f4f1; color: #526052; }
            .mci-holder-comparison .mci-resolution select { margin-left: 10px; padding: 4px 7px; border: 1px solid #aab5a8; border-radius: 4px; background: white; }
        `;
        panel.append(comparisonStyle);
        overlay.append(panel); document.body.append(overlay); importPanel = overlay;
        const el = (tag, value, parent = panel) => { const node = document.createElement(tag); node.textContent = value; parent.append(node); return node; };
        const close = () => { cancelPendingClicks(); overlay.remove(); importPanel = null; };
        const heading = el('h2', `Compare / Import Holders — ${ctx.name} (ID ${ctx.id})`);
        heading.style.cssText = 'font:bold 18px Arial;margin:0 0 8px;color:#254b24;';
        el('p', `QQ customer ${ctx.customerId} • ${initial.length} existing holders • ${skipped} skipped non-data rows. No changes are saved automatically.`);
        if (insured) el('p', `Word insured: ${insured} | ACORD insured: ${actualInsured || 'Unavailable'}${customerName ? ' | QQ customer: '+customerName : ''}${insuredMismatch ? ' — NAME REVIEW REQUIRED' : ' — Match'}`).style.color = insuredMismatch ? '#a66a00' : '#287b35';
        el('p', 'Expand a holder to compare fields. Click imported values to select or undo; double-click to edit. QQ information is kept by default. Policy coverage and insurance indicators are not imported.');
        const select = el('select',''); select.style.marginBottom = '10px';
        for (const [key,g] of groups) { const o = el('option',g.label,select); o.value = key; }
        const summary = el('div',''); summary.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin:8px 0;font-weight:bold;';
        const locationSummary = el('p','');
        locationSummary.style.cssText = 'color:#315d32;font-weight:600;';
        const policies = el('div',''); policies.style.cssText = 'flex:0 0 auto;max-height:96px;overflow:auto;color:#475569;margin-bottom:8px;line-height:1.4;min-height:1.4em;overflow-wrap:anywhere;';
        const tools = el('div',''); tools.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:0 0 8px;';
        const filter = el('select','',tools);
        for (const value of ['All','Missing','Match','Details differ','Review','Different address','QQ only','Duplicate source row']) el('option',value,filter).value=value;
        const selectAll = el('button','Select All Missing',tools), clear = el('button','Deselect All',tools);
        const collapse = el('button','Collapse All',tools);
        const expandPreferenceKey = 'mci-coi-single-expand';
        const singleLabel = el('label','',tools);
        singleLabel.style.cssText = 'display:inline-flex;align-items:center;gap:5px;cursor:pointer;white-space:nowrap;color:#315d32;font-weight:600;';
        const singleExpand = el('input','',singleLabel);
        singleExpand.type = 'checkbox';
        singleExpand.style.margin = '0';
        singleExpand.checked = true;
        try { singleExpand.checked = localStorage.getItem(expandPreferenceKey) !== 'false'; } catch (_) { /* Default if storage is unavailable. */ }
        singleLabel.append(document.createTextNode('Single Expand'));
        singleLabel.title = 'Keep only one holder comparison open at a time.';
        const content = el('div',''); content.className = 'mci-holder-scroll'; content.style.cssText = 'overflow:auto;min-height:0;flex:1;border:1px solid #d1d5db;border-radius:5px;';
        const footer = el('div',''); footer.style.cssText = 'display:flex;gap:10px;margin-top:12px;align-items:center;flex-wrap:wrap;';
        const apply = el('button','Stage Selected Changes',footer); apply.type = 'button';
        const cancel = el('button','Close',footer); cancel.type = 'button'; cancel.onclick = close;
        const msg = el('span','',footer);
        for (const button of [selectAll,clear,collapse,apply,cancel]) {
            button.type='button'; button.style.cssText='padding:6px 12px;border:1px solid #aab5a8;border-radius:4px;background:#f4f6f3;color:#243b24;cursor:pointer;font:600 12px Arial;';
            button.onmouseenter=()=>button.style.filter='brightness(.94)'; button.onmouseleave=()=>button.style.filter='';
        }
        apply.style.background='#438b32'; apply.style.color='white';
        let controls = [], displayRows = [];
        const pendingClicks = new Set();
        const cancelPendingClicks = () => { for (const id of pendingClicks) clearTimeout(id); pendingClicks.clear(); };
        const colors = {'Match':'#287b35','Missing':'#a83232','QQ only':'#2863a0','Details differ':'#927000','Review':'#a66a00','Different address':'#a66a00','Duplicate source row':'#777'};
        const address = r => [r.line1,r.line2,r.city,r.state,r.zip].filter(Boolean).join(', ');
        // Normalize address presentation only. Never modify the live QQ record,
        // the imported record, or the values used by staging and duplicate checks.
        function displayAddress(record) {
            if (!record || record.line2 || !record.line1) return record;
            const suite = record.line1.match(/^(.+?)\s+((?:STE|SUITE|UNIT)\s+[A-Z0-9-]+|#\s*[A-Z0-9-]+)$/i);
            return suite ? {...record, line1: suite[1], line2: suite[2]} : record;
        }
        function updateSelection() {
            const n=controls.filter(c=>c.cb.checked).length;
            msg.textContent=`${n} selected • No automatic save.`; msg.style.color='#475569'; apply.disabled=!n;
            apply.style.opacity=n?'1':'.55';
        }
        function filterRows() {
            for (const r of displayRows) r.node.hidden = filter.value !== 'All' && r.status !== filter.value && !(filter.value === 'QQ only' && r.extraCount);
        }
        filter.onchange=filterRows;
        selectAll.onclick=()=>{ for(const c of controls) if(c.status==='Missing' && !c.item.unresolved && c.item.line1 && c.item.city && c.item.state && c.item.zip) c.cb.checked=true; updateSelection(); };
        clear.onclick=()=>{ cancelPendingClicks(); for(const c of controls) c.cb.checked=false; updateSelection(); };
        collapse.onclick = () => {
            for (const row of displayRows) row.node.open = false;
        };
        let lastOpened = null;
        function enforceSingleExpand(preferred) {
            if (!singleExpand.checked) return;
            const opened = displayRows.map(row => row.node).filter(node => node.open);
            const keep = opened.includes(preferred) ? preferred : opened.find(node => !node.hidden) || opened[0];
            for (const node of opened) if (node !== keep) node.open = false;
            lastOpened = keep || null;
        }
        singleExpand.onchange = () => {
            try { localStorage.setItem(expandPreferenceKey, String(singleExpand.checked)); } catch (_) { /* Session preference still works. */ }
            enforceSingleExpand(lastOpened);
        };
        function render() {
            cancelPendingClicks(); content.replaceChildren(); summary.replaceChildren(); controls=[]; displayRows=[]; lastOpened=null;
            const list=groups.get(select.value).rows;
            const seen=new Set(), counts={}, referenced=new Set();
            const policyLines=[...new Set(list.flatMap(item=>policyReview(ctx,item)))];
            policies.textContent=policyLines.length ? 'Policy terms: '+policyLines.join(' | ') : 'No policy terms supplied.';
            const gridStyle='display:grid;grid-template-columns:28px minmax(160px,1.3fr) 155px minmax(180px,2fr) 110px;gap:8px;align-items:center;padding:8px;';
            const header=el('div','',content); header.style.cssText=gridStyle+'background:#354638;color:white;font-weight:bold;position:sticky;top:0;z-index:1;';
            for(const h of ['','Holder','Status','Address','Remarks']) el('span',h,header);
            function addRow(item,status,candidates,only=false,extras=[]) {
                counts[status]=(counts[status]||0)+1;
                const box=el('details','',content); box.className='mci-holder-row'; box.style.cssText='border-bottom:1px solid #d8ded8;';
                displayRows.push({node:box,status,extraCount:extras.length});
                counts['QQ only']=(counts['QQ only']||0)+extras.length;
                box.addEventListener('toggle', () => {
                    if (!box.open || !displayRows.some(row => row.node === box)) return;
                    lastOpened = box;
                    enforceSingleExpand(box);
                });
                const top=el('summary','',box); top.style.cssText=gridStyle+'cursor:pointer;list-style:none;background:#fafbfa;';
                const cb=el('input','',top); cb.type='checkbox'; cb.disabled=!['Missing','Different address'].includes(status); cb.style.cssText='margin:0;';
                cb.onclick=e=>e.stopPropagation(); cb.onchange=updateSelection;
                const holderName=el('strong',item.name,top); holderName.className='mci-holder-name'; holderName.style.cssText='overflow-wrap:anywhere;';
                if (candidates.length > 1) {
                    const badge = el('span',` ${candidates.length} QQ locations`,holderName);
                    badge.style.cssText='display:inline-block;margin-left:5px;padding:2px 6px;border-radius:10px;background:#e1ece0;color:#315d32;font:600 11px Arial;';
                }
                const statusCell = el('span',status,top);
                statusCell.style.cssText=`color:${colors[status]};font-weight:bold;`;
                if (extras.length) el('small',`+ ${extras.length} QQ only`,statusCell).style.cssText='display:block;color:#2863a0;font-weight:600;margin-top:3px;';
                el('span',address(item)||item.raw||'—',top).style.overflowWrap='anywhere';
                const matchingCandidates=candidates.filter(e=>norm(e.name)===norm(item.name) && addressKey(e)===addressKey(item));
                const remarkDiff=(matchingCandidates.length?matchingCandidates:candidates).some(e=>item.remarks && norm(item.remarks)!==norm(e.remarks));
                el('span',only?'—':remarkDiff?'Different':item.remarks?'Provided':'Not provided',top);
                const detail=el('div','',box); detail.style.cssText='padding:10px 14px;background:#f0f4f0;';
                const compare=el('div','',detail);
                compare.style.cssText='display:grid;gap:8px;';
                const fieldsToCompare = [
                    ['Holder name', 'name'], ['Street', 'line1'], ['Suite / line 2', 'line2'],
                    ['City', 'city'], ['State', 'state'], ['ZIP', 'zip'], ['Email', 'email'], ['Remarks', 'remarks']
                ];
                const exact = candidates.filter(e=>norm(e.name)===norm(item.name) && addressKey(e)===addressKey(item));
                const targets = exact.length ? exact : candidates;
                const mayEdit = ['Match','Details differ','Review','Different address'].includes(status);
                const original = mayEdit && targets.length===1 && initial.filter(e=>snapshotKey(e)===snapshotKey(targets[0])).length===1 ? targets[0] : null;
                const separate = ['Review','Different address'].includes(status) && !item.unresolved && item.line1 && item.city && item.zip && candidates.length && candidates.every(e=>e.line1 && e.city && e.zip && addressKey(e)!==addressKey(item));
                const choices = new Map();
                let adding = status==='Missing';
                let draft = {...item};
                let separateButton, resetButton, guidance;
                const cells = [];
                const isEdit = () => !adding && !!original;
                const addressFields = ['line1','line2','city','state','zip'];
                function replacement() {
                    const result = {...original};
                    // If either address line is intentionally edited, preserve the other
                    // component of the displayed address (including embedded suite numbers).
                    if (choices.has('line1') || choices.has('line2')) {
                        const normalized = displayAddress(original);
                        result.line1 = normalized.line1 || '';
                        result.line2 = normalized.line2 || '';
                    }
                    for (const [key, change] of choices) result[key] = key==='state' ? change.value.toUpperCase() : change.value;
                    return result;
                }
                function syncSelection(auto=true) {
                    const changed = isEdit() && snapshotKey(replacement())!==snapshotKey(original);
                    cb.disabled = !adding && !changed;
                    if (auto) cb.checked = adding || changed;
                    if (cb.disabled) cb.checked = false;
                    for (const cell of cells) cell.refresh();
                    if (separateButton) separateButton.textContent = adding ? 'Cancel Separate Location' : 'Add as Separate Location';
                    if (guidance) guidance.textContent = adding ? 'Double-click an imported field to edit the new holder. Review all address fields before staging.' : 'Click an imported value to select or undo • Click QQ to keep its value • Double-click either value to edit • Enter accepts, Esc cancels.';
                    updateSelection();
                }
                function comparisonTable(sourceRecord, qqRecord, index, total, parent=compare) {
                    const table=el('table','',parent); table.className='mci-field-table';
                    const cols=el('colgroup','',table);
                    el('col','',cols).style.width='19%';
                    el('col','',cols).style.width='40.5%';
                    el('col','',cols).style.width='40.5%';
                    const head=el('tr','',el('thead','',table));
                    for(const title of ['Field','Imported document',total>1?`Existing QQ information (${index+1} of ${total})`:'Existing QQ information']) {
                        const th=el('th',title,head); th.scope='col';
                    }
                    const body=el('tbody','',table);
                    const sameAddress=sourceRecord && qqRecord && addressKey(sourceRecord)===addressKey(qqRecord);
                    const sourceDisplay = displayAddress(sourceRecord);
                    const qqDisplay = displayAddress(qqRecord);
                    for(const [caption,key] of fieldsToCompare) {
                        const row=el('tr','',body);
                        el('td',caption,row);
                        const incoming=sourceDisplay?.[key]||'', current=qqDisplay?.[key]||'';
                        const normalize=key==='email'?emailKey:norm;
                        const optional=['email','remarks'].includes(key);
                        const different=!!(sourceRecord && qqRecord && !(sameAddress && ['line1','line2'].includes(key)) && (!optional || incoming) && normalize(incoming)!==normalize(current));
                        for(const [side,record,value,emptyText] of [['source',sourceRecord,incoming,'Not listed in source'],['qq',qqRecord,current,'No existing QQ holder']]) {
                            const cell=el('td','',row);
                            const sourceSide=side==='source';
                            const target=!!original && qqRecord===original;
                            const sourceEditable=!!sourceRecord && (status==='Missing' || target || separate);
                            const canEdit=()=>sourceSide ? sourceEditable && (adding || target) : target && !adding;
                            const canPick=()=>target && !adding && sourceSide && !!incoming && different && !(item.unresolved && addressFields.includes(key));
                            let timer=null, editor=null;
                            function refreshCell() {
                                if(editor) return;
                                const change=choices.get(key);
                                const draftDisplay=adding ? displayAddress(draft) : null;
                                const manualNew=adding && sourceSide && sourceRecord && fieldValue(key,draftDisplay[key])!==fieldValue(key,sourceDisplay[key]);
                                const selected=target && !adding && change && change.side===side;
                                const shown=manualNew ? draftDisplay[key] : selected ? change.value : value;
                                cell.textContent=record?(shown||'Not provided'):emptyText;
                                cell.classList.toggle('mci-empty',!shown);
                                cell.classList.toggle('mci-different',different);
                                cell.classList.toggle('mci-picked',!!selected && change.kind==='import');
                                cell.classList.toggle('mci-custom',!!manualNew || (!!selected && change.kind==='manual'));
                                cell.classList.toggle('mci-action',canEdit());
                                cell.tabIndex=canEdit()?0:-1;
                                cell.title=canEdit()?(sourceSide?'Click to select or undo; double-click to edit.':'Click to keep QQ; double-click to edit.') : '';
                                if(record && ['line1','line2'].includes(key) && value !== (record[key]||'')) cell.title += ' Formatted for comparison only. Stored street: '+(record.line1||'Not provided')+'; stored line 2: '+(record.line2||'Not provided');
                                cell.setAttribute('aria-label',`${caption}, ${sourceSide?'imported':'QQ'}: ${cell.textContent}${selected?', selected change':''}`);
                            }
                            function choose() {
                                if(!canEdit() || adding) return;
                                if(!sourceSide) { if(!choices.delete(key)) return; }
                                else if(choices.has(key) && choices.get(key).side==='source') choices.delete(key);
                                else if(canPick()) choices.set(key,{value:incoming,kind:'import',side});
                                else return;
                                syncSelection();
                            }
                            function edit() {
                                if(!canEdit() || editor) return;
                                const prior=choices.get(key);
                                const start=adding ? (displayAddress(draft)[key]||'') : prior ? prior.value : value;
                                editor=document.createElement(key==='remarks'?'textarea':'input');
                                editor.className='mci-inline-editor'; editor.value=start;
                                editor.setAttribute('aria-label','Edit '+caption);
                                cell.replaceChildren(editor);
                                const input=editor;
                                let finished=false;
                                function finish(commit) {
                                    if(finished) return;
                                    finished=true;
                                    let next=input.value.trim();
                                    if(key==='state') next=next.toUpperCase();
                                    editor=null;
                                    if(commit) {
                                        if(adding) {
                                            if (['line1','line2'].includes(key)) draft={...displayAddress(draft)};
                                            draft[key]=next;
                                        }
                                        else {
                                            const baseline=displayAddress(original)[key]||'';
                                            if(fieldValue(key,next)===fieldValue(key,baseline)) choices.delete(key);
                                            else choices.set(key,{value:next,kind:'manual',side});
                                        }
                                    }
                                    syncSelection(commit);
                                }
                                input.addEventListener('click',e=>e.stopPropagation());
                                input.addEventListener('dblclick',e=>e.stopPropagation());
                                input.addEventListener('keydown',e=>{
                                    if(e.key==='Escape' || (e.key==='Enter' && !e.shiftKey)) {e.preventDefault();e.stopPropagation();finish(e.key==='Enter');cell.focus();}
                                });
                                input.addEventListener('blur',()=>finish(false));
                                input.focus();input.select();
                            }
                            cell.addEventListener('click',e=>{
                                if(editor || !canEdit() || adding) return;
                                clearTimeout(timer); pendingClicks.delete(timer);
                                if(e.detail<=1) { timer=setTimeout(()=>{pendingClicks.delete(timer);choose();},280); pendingClicks.add(timer); }
                            });
                            cell.addEventListener('dblclick',()=>{clearTimeout(timer);pendingClicks.delete(timer);edit();});
                            cell.addEventListener('keydown',e=>{
                                if(editor || !canEdit()) return;
                                if(e.key==='F2' || (adding && e.key==='Enter')) {e.preventDefault();edit();}
                                else if(e.key==='Enter' || e.key===' ') {e.preventDefault();choose();}
                            });
                            cells.push({refresh:refreshCell}); refreshCell();
                        }
                    }
                }
                const existingRecords=only?[item]:[...exact,...candidates.filter(e=>!exact.includes(e))];
                if(existingRecords.length) existingRecords.forEach((record,index)=>{
                    const isExtra=extras.includes(record);
                    const isExact=exact.includes(record);
                    let parent=compare;
                    if(existingRecords.length>1) {
                        const location=el('details','',compare);
                        location.style.cssText='border:1px solid #cbd5d0;border-radius:6px;background:white;padding:7px;';
                        location.open=isExact || (!exact.length && index===0);
                        const label=isExtra?'QQ only':isExact?classify(item,[record]):'Possible related location';
                        const title=el('summary',`Location ${index+1} — ${label} | ${record.name} • ${address(record)}`,location);
                        title.style.cssText=`cursor:pointer;font-weight:600;color:${colors[label]||'#785200'};padding:4px;overflow-wrap:anywhere;`;
                        parent=location;
                    }
                    comparisonTable(isExtra||only?null:item,record,index,existingRecords.length,parent);
                });
                else comparisonTable(item,null,0,0);
                if(item.unresolved && item.raw) {
                    el('div','Original source address: '+item.raw,detail).style.cssText='margin-top:7px;color:#785200;overflow-wrap:anywhere;';
                }
                if(item.docx) {
                    el('div',policyReview(ctx,item).join(' | '),detail).style.cssText='margin-top:8px;color:#475569;font-size:12px;';
                    if(item.endorsements.length) el('div','Additional insured information (review only): '+item.endorsements.join('; '),detail);
                    if(item.jobs?.length) el('div','Jobs (review only; not imported automatically): '+item.jobs.join(' '),detail).style.cssText='margin-top:6px;color:#785200;overflow-wrap:anywhere;';
                    if(item.unresolved) el('div','Address needs manual correction before adding.',detail);
                }
                if (original || separate || adding) {
                    const resolution=el('div','',detail); resolution.className='mci-resolution';
                    resolution.style.cssText='display:flex;gap:8px;align-items:center;flex-wrap:wrap;';
                    resetButton=el('button','Reset Changes',resolution); resetButton.type='button';
                    resetButton.onclick=()=>{cancelPendingClicks();choices.clear();draft={...item};adding=status==='Missing';cb.checked=false;syncSelection(false);};
                    if(separate) {
                        separateButton=el('button','Add as Separate Location',resolution);separateButton.type='button';
                        separateButton.onclick=()=>{cancelPendingClicks();adding=!adding;choices.clear();draft={...item};syncSelection();};
                    }
                    for(const button of [resetButton,separateButton].filter(Boolean)) button.style.cssText='padding:5px 10px;border:1px solid #aab5a8;border-radius:4px;background:white;color:#315d32;font-weight:600;cursor:pointer;';
                    guidance=el('span','',resolution);guidance.style.cssText='color:#475569;flex:1 1 260px;';
                    if(separate) el('div','Only add a separate location after confirming that it is not an outdated address.',detail).style.cssText='margin-top:6px;color:#785200;';
                    controls.push({item,cb,status,original,isEdit,replacement,addition:()=>({...draft,unresolved:false,confirmSeparate:status!=='Missing'})});
                    syncSelection(false);
                } else if (mayEdit && candidates.length) {
                    el('div','Multiple or indistinguishable QQ candidates: edit manually in QQ to avoid changing the wrong holder.',detail).style.color='#785200';
                }
            }
            const prepared=[];
            for(const raw of list) {
                const item={...raw};
                // Split only explicit trailing suite/unit markers, leaving uncertain addresses untouched.
                const suite=item.docx && !item.line2 && item.line1.match(/^(.+?)\s+((?:STE|SUITE|UNIT)\s+[A-Z0-9-]+|#\s*[A-Z0-9-]+)$/i);
                if(suite) {item.line1=suite[1]; item.line2=suite[2];}
                let status=classify(item,initial);
                const candidates=candidatesFor(item,initial);
                const key=norm(item.name)+'|'+(item.unresolved?norm(item.raw):addressKey(item));
                if(seen.has(key)) status='Duplicate source row'; seen.add(key);
                const exact=candidates.filter(e=>norm(e.name)===norm(item.name) && addressKey(e)===addressKey(item));
                prepared.push({item,status,candidates,exact});
            }
            // A confirmed match accounts for its exact QQ record(s), not every
            // fuzzy candidate. Keep unresolved review candidates out of QQ-only
            // totals until the user resolves their identity.
            for(const row of prepared) {
                if(row.status==='Duplicate source row') continue;
                for(const record of (row.exact.length?row.exact:row.candidates)) referenced.add(record);
            }
            const groupedExtras=new Set();
            for(const row of prepared) {
                const extras=row.exact.length && row.status!=='Duplicate source row'
                    ? row.candidates.filter(e=>!referenced.has(e) && !groupedExtras.has(e) && addressKey(e)!==addressKey(row.item) && nameCore(e.name) && nameCore(row.item.name) && (nameCore(e.name)===nameCore(row.item.name) || (nameCore(e.name).length>5 && nameCore(row.item.name).includes(nameCore(e.name))) || (nameCore(row.item.name).length>5 && nameCore(e.name).includes(nameCore(row.item.name)))))
                    : [];
                extras.forEach(e=>groupedExtras.add(e));
                // Keep the proven edit target and all ambiguous review candidates.
                // Exact matches display only their own record and assigned extra locations.
                const visible=row.exact.length?[...row.exact,...extras]:row.candidates;
                addRow(row.item,row.status,visible,false,extras);
            }
            const standalone=initial.filter(e=>!referenced.has(e) && !groupedExtras.has(e));
            for(const e of standalone) addRow(e,'QQ only',[],true);
            locationSummary.textContent=`Source: ${list.length} holders | QQ: ${initial.length} holders | QQ-only locations: ${standalone.length+groupedExtras.size}`;
            for(const status of ['Match','Details differ','Review','Different address','Missing','QQ only','Duplicate source row']) {
                if(status==='Duplicate source row'&&!counts[status]) continue;
                const badge=el('button',`${counts[status]||0} ${status}`,summary); badge.type='button'; badge.style.cssText=`color:${colors[status]};border:1px solid currentColor;background:white;border-radius:12px;padding:4px 9px;cursor:pointer;`;
                badge.onclick=()=>{filter.value=status;filterRows();};
            }
            filter.value='All'; filterRows(); updateSelection();
        }
        select.onchange=render; render();
        apply.onclick = () => {
            try {
                if (pendingClicks.size) throw Error('Finish selecting fields, then click Stage Selected Changes again.');
                assertEditor(ctx);
                if (JSON.stringify(liveHolders(ctx).map(snapshotKey)) !== JSON.stringify(initial.map(snapshotKey))) throw Error('QQ list changed; close and compare again.');
                const chosen = controls.filter(c=>c.cb.checked && !c.cb.disabled && !c.isEdit()).map(c=>c.addition());
                const edits = controls.filter(c=>c.cb.checked && !c.cb.disabled && c.isEdit()).map(c=>({original:c.original,item:c.item,replacement:c.replacement()})).filter(e=>snapshotKey(e.original)!==snapshotKey(e.replacement));
                if (!chosen.length && !edits.length) throw Error('Select at least one addition or changed holder.');
                const prospective = [...initial];
                const warnings = [];
                const editedKeys=new Set();
                for (const e of edits) {
                    const key=snapshotKey(e.original);
                    if(editedKeys.has(key)) throw Error('Multiple changes target the same QQ holder.');
                    editedKeys.add(key);
                    const matches=prospective.map((r,i)=>snapshotKey(r)===key?i:-1).filter(i=>i>=0);
                    if(matches.length!==1) throw Error('Edit target is no longer uniquely identifiable.');
                    const index=matches[0];
                    const changed=validateEdit(e.original,e.replacement,prospective.filter((r,i)=>i!==index));
                    prospective[index]=e.replacement;
                    const captions={name:'Holder name',line1:'Street',line2:'Suite / line 2',city:'City',state:'State',zip:'ZIP',email:'Email',remarks:'Remarks'};
                    warnings.push(`Update ${e.original.name}:\n`+changed.map(k=>`${captions[k]}: ${e.original[k]||'(blank)'} → ${e.replacement[k]||'(blank)'}`).join('\n'));
                }
                for (const r of chosen) {
                    r.state = r.state.toUpperCase();
                    if (!r.name || !r.line1 || !r.city || !/^[A-Z]{2}$/.test(r.state) || !/^\d{5}(?:-?\d{4})?$/.test(r.zip)) throw Error(`Complete street, city, state and ZIP for ${r.name}.`);
                    if (r.email && r.email.split(/[;,]/).some(s => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim()))) throw Error(`Check email address(es) for ${r.name}.`);
                    if (classify(r, prospective)==='Different address') {
                        const alternatives=prospective.filter(e=>norm(e.name)===norm(r.name)).map(e=>[e.line1,e.line2,e.city,e.state,e.zip].filter(Boolean).join(', '));
                        warnings.push(`Confirm separate location: ${r.name}\nExisting: ${alternatives.join('; ')}\nNew: ${address(r)}`);
                        r.confirmAddress=true;
                    }
                    if (r.confirmSeparate && classify(r,prospective)==='Review') warnings.push(`Confirm separate location: ${r.name} — ${address(r)}`);
                    if (!canAdd(r, prospective)) throw Error(`Possible duplicate: ${r.name}.`);
                    prospective.push(r);
                }
                if (typeof window.jQuery !== 'function') throw Error('QQ jQuery is unavailable.');
                if (insuredMismatch) warnings.push(`Confirm correct customer: Word insured ${insured}; QQ insured ${actualInsured || 'Unavailable'}; QQ customer ${customerName || 'Unavailable'}.`);
                if (edits.some(e=>e.replacement.remarks!==e.original.remarks) || [...chosen,...edits.map(e=>e.item)].some(r=>r.docx && (r.endorsements.length || r.jobs?.length || policyReview(ctx,r).some(p=>!p.endsWith('Term matches')) || /waiver|additional insured|cancellation/i.test(r.remarks))) ) warnings.push('Some policy terms or special conditions require review. No policy or endorsement indicators will be changed.');
                if (!window.confirm([`Stage ${chosen.length} addition(s) and ${edits.length} update(s) on ${ctx.name}, ID ${ctx.id}? No automatic save.`, ...warnings].join('\n\n'))) return;
                apply.disabled = true;
                try {
                    for (const e of edits) editNative(ctx,e.original,e.replacement);
                    for (const r of chosen) appendNative(ctx,r);
                } catch (e) {
                    close(); notify(`Import stopped: ${e.message}\nCancel QQ's holder popup to discard staged changes.`,true); return;
                }
                close(); notify(`${chosen.length} addition(s), ${edits.length} update(s) staged. Review in QQ, then click OK and Save and Close manually.`);
            } catch(e) { msg.textContent = e.message; msg.style.color = '#a83232'; }
        };
    }
    // ========================================================================
    // INSTALL IMPORT BUTTON
    // ========================================================================
    function installImporter() {
        const ctx = editorContext();
        if (!ctx) { if (importPanel) { importPanel.remove(); importPanel = null; } return; }
        if (ctx.modal.querySelector('#mci-coi-compare')) return;
        const anchor = ctx.modal.querySelector('.add-holders-link')?.parentElement;
        if (!anchor) return;
        const button = document.createElement('button'); button.id = 'mci-coi-compare'; button.type = 'button';
        button.textContent = 'Compare / Import Holders'; button.style.cssText = 'margin:0 8px;padding:3px 8px;background:#438b32;color:white;border:1px solid #367526;border-radius:3px;cursor:pointer;font:600 12px Arial;';
        anchor.after(button);
        button.onclick = event => {
            event.preventDefault(); event.stopPropagation();
            if (importPanel || button.disabled) return;
            const file = document.createElement('input'); file.type='file'; file.accept='.csv,.docx,text/csv,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
            file.onchange = async () => {
                try { if (!file.files[0]) return; button.disabled=true; const selected=file.files[0]; if (selected.size > 8e6) throw Error('File is too large.'); assertEditor(ctx); const source=/\.docx$/i.test(selected.name) ? await readDocx(selected) : /\.csv$/i.test(selected.name) ? sourceRows(await selected.text(),ctx) : (()=>{throw Error('Select a CSV or DOCX file.');})(); await showImport(ctx,source); }
                catch(e) { notify(e.message,true); } finally { button.disabled=false; }
            };
            file.click();
        };
    }

    // ========================================================================
    // TOOLBAR POSITIONING
    // ========================================================================
    // Keep the export button out of the native toolbar's layout flow so it
    // cannot increase its height. Anchor it beside the native list icon.
    function alignExportButton(toolbar, button) {
        if (getComputedStyle(toolbar).position === 'static') {
            toolbar.style.position = 'relative';
        }
        const icon = toolbar.querySelector('img[alt="List View"]');
        const bounds = toolbar.getBoundingClientRect();
        const left = icon && icon.getClientRects().length
            ? Math.max(8, icon.getBoundingClientRect().right - bounds.left - toolbar.clientLeft + 8)
            : 8;
        const position = `${Math.round(left)}px`;
        if (button.style.left !== position) button.style.left = position;
        // Avoid covering QQ's search control if the viewport becomes narrow.
        const search = toolbar.querySelector('.SearchTextBox');
        const available = search && search.getClientRects().length
            ? Math.floor(search.getBoundingClientRect().left - bounds.left - toolbar.clientLeft - left - 8)
            : Math.floor(toolbar.clientWidth - left - 8);
        const width = `${Math.max(0, available)}px`;
        if (button.style.maxWidth !== width) button.style.maxWidth = width;
        const visibility = available < 24 ? 'hidden' : 'visible';
        if (button.style.visibility !== visibility) button.style.visibility = visibility;
    }

    // ========================================================================
    // EXPORT FORMAT MENU — one toolbar button, no editor export button
    // ========================================================================
    let exportMenu = null;
    function closeExportMenu() {
        if (!exportMenu) return;
        exportMenu.remove();
        exportMenu = null;
        document.getElementById(BUTTON_ID)?.setAttribute('aria-expanded', 'false');
    }

    function showExportMenu(button) {
        if (exportMenu) { closeExportMenu(); return; }
        if (busy || !context()) return;
        const bounds = button.getBoundingClientRect();
        const menu = document.createElement('div');
        menu.setAttribute('role', 'group');
        menu.setAttribute('aria-label', 'Export format');
        menu.style.cssText = `position:fixed;z-index:2147483645;left:${Math.max(4, Math.min(bounds.left, innerWidth - 150))}px;top:${bounds.bottom + 4}px;min-width:140px;padding:4px;background:white;border:1px solid #aab5a8;border-radius:4px;box-shadow:0 3px 12px #0004;`;
        for (const format of ['csv', 'json']) {
            const item = document.createElement('button');
            item.type = 'button';
            item.textContent = 'Export ' + format.toUpperCase() + ' (.' + format + ')';
            item.style.cssText = 'display:block;width:100%;text-align:left;padding:7px 10px;border:0;background:white;color:#315d32;font:600 12px Arial;cursor:pointer;';
            item.onmouseenter = () => item.style.background = '#e3eee2';
            item.onmouseleave = () => item.style.background = 'white';
            item.onclick = event => {
                event.preventDefault(); event.stopPropagation();
                closeExportMenu();
                activeContext = context();
                exportList(button, format);
            };
            menu.append(item);
        }
        exportMenu = menu;
        document.body.append(menu);
        button.setAttribute('aria-expanded', 'true');
        menu.querySelector('button').focus();
    }
    document.addEventListener('click', event => {
        if (exportMenu && !exportMenu.contains(event.target) && !document.getElementById(BUTTON_ID)?.contains(event.target)) closeExportMenu();
    }, true);
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && exportMenu) { closeExportMenu(); document.getElementById(BUTTON_ID)?.focus(); }
    });
    window.addEventListener('scroll', closeExportMenu, true);
    window.addEventListener('resize', closeExportMenu);

    // ========================================================================
    // SCRIPT LIFECYCLE AND TOOLBAR INSTALLATION
    // ========================================================================
    let activeContext = null;
    function install() {
        installImporter();
        const ctx = context();
        const old = document.getElementById(BUTTON_ID);
        if (busy && activeContext && !samePage(activeContext)) controller?.abort();
        if (!ctx) { closeExportMenu(); old?.remove(); return; }
        if (old && old.parentElement === ctx.toolbar) {
            if (old.disabled !== busy) old.disabled = busy;
            if (!busy && old.textContent !== 'Export List ▾') old.textContent = 'Export List ▾';
            alignExportButton(ctx.toolbar, old);
            return;
        }
        closeExportMenu();
        old?.remove();
        const button = document.createElement('button');
        button.id = BUTTON_ID;
        button.type = 'button';
        button.textContent = 'Export List ▾';
        button.title = 'Export saved ACORD 25 certificate holders to CSV or JSON';
        button.setAttribute('aria-expanded', 'false');
        button.style.cssText = 'position:absolute;top:50%;left:8px;transform:translateY(-50%);display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;height:24px;min-height:0;margin:0;padding:0 9px;background:#438b32;color:#fff;border:1px solid #367526;border-radius:3px;font:600 12px/16px Arial;cursor:pointer;white-space:nowrap;overflow:hidden;';
        button.disabled = busy;
        button.addEventListener('mouseenter', () => { if (!button.disabled) button.style.background = '#367526'; });
        button.addEventListener('mouseleave', () => { button.style.background = '#438b32'; });
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            showExportMenu(button);
        });
        const icon = ctx.toolbar.querySelector('img[alt="List View"]');
        if (icon) icon.after(button);
        else ctx.toolbar.prepend(button);
        alignExportButton(ctx.toolbar, button);
    }

    function schedule() {
        if (scheduled) return;
        scheduled = true;
        setTimeout(() => { scheduled = false; install(); }, 100);
    }

    new MutationObserver(schedule).observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden']});
    window.addEventListener('hashchange', schedule);
    window.addEventListener('popstate', schedule);
    window.addEventListener('resize', schedule);
    install();
})();
