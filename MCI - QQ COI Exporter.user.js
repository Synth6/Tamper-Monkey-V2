// ==UserScript==
// @name         MCI - QQ COI Exporter
// @namespace    https://middlecreekins.com/
// @version      2.1.2
// @description  Export, review, create fillable PDFs, compare and reconcile ACORD 25 certificate holders using QQ native controls.
// @match        https://app.qqcatalyst.com/*
// @require      https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js
// @require      https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js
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
    const EXPORTER_VERSION = '2.1.2';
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

    // Navigate only to the customer tied to the current policy.
    function customerAcordUrl(ctx) {
        if (!ctx?.policyId || !numericId(ctx.customerId)) return null;
        const link = document.querySelector('#SummaryTitle a[href*="/Contacts/"]');
        if (link) {
            const url = new URL(link.getAttribute('href'), location.href);
            const match = url.pathname.match(/^\/Contacts\/CommercialCustomer\/Details\/(\d+)\/?$/i);
            if (url.origin !== location.origin || !match || numericId(match[1]) !== ctx.customerId) return null;
        }
        return new URL(`/Contacts/CommercialCustomer/Details/${ctx.customerId}#tabs=AcordForms`, location.origin).href;
    }

    function goToCustomerAcord(ctx) {
        if (busy || !samePage(ctx)) return;
        const url = customerAcordUrl(ctx);
        if (!url) { notify('Could not confirm the customer link. Open the customer record manually.', true); return; }
        closeExportMenu();
        location.assign(url);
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
        if (format === 'json' && ctx.exportPurpose === 'customer_search') {
            const stamp = new Date().toISOString().replace(/[:.]/g, '-');
            return `QQ_COI_${ctx.customerId}_${safe.replace(/\s+/g, '_')}_${stamp}.json`;
        }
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
        // Match the parameters used by QQ's visible ACORD row when available.
        // A list DTO can omit the primary policy or supply a different one.
        if (row && numericId(row.dataset.customerid) !== ctx.customerId) throw Error('ACORD row/customer mismatch.');
        const listPolicy = numericId(f.PolicyID) || numericId(f.PolicyId) || numericId(f.ParentPolicyID);
        const rowPolicy = numericId(row?.dataset.policyid);
        const policyId = rowPolicy || listPolicy || ctx.policyId;
        const template = clean(row?.dataset.templateid) || clean(f.AcordTemplateID) || clean(f.TemplateID) || ACORD25_TEMPLATE;
        const requestDetails = `requested customer=${ctx.customerId}, form=${id}, policy=${policyId || 0}, template=${template}; row policy=${rowPolicy ?? 'missing'}, list policy=${listPolicy ?? 'missing'}`;
        const query = new URLSearchParams({NewAcord: 'false', ContactID: String(ctx.customerId), PolicyID: String(policyId || 0), acordFormId: String(id), TemplateID: template, StackTargetID: ''});
        const response = await fetch('/AcordForms/Acord/OpenForm?' + query, {credentials: 'same-origin', redirect: 'error', signal});
        if (!response.ok) throw Error('ACORD page HTTP ' + response.status);
        const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
        const raw = doc.querySelector('#acord-losspayees')?.getAttribute('data-losspayees');
        const data = raw ? JSON.parse(raw) : null;
        const main = doc.querySelector('#main.acord-main');
        const form = doc.querySelector('#acordFormContainer .parentAcordForm') || doc.querySelector('.parentAcordForm');
        const returnedType = clean(form?.querySelector('.divAcordMain')?.dataset.formid);
        // The editable form list verifies type 25; the raw page may omit it.
        if (numericId(main?.dataset.contactid) !== ctx.customerId || numericId(form?.dataset.formid) !== id || String(f.FormNumber) !== '25' || (returnedType && returnedType !== '25')) {
            throw Error((Array.isArray(data?.Items) && !data.Items.length ? 'UNVERIFIED EMPTY: ' : '') + `ACORD page/customer identity not verified (${requestDetails}; returned customer=${main?.dataset.contactid ?? 'missing'}, form=${form?.dataset.formid ?? 'missing'}, type=${form?.querySelector('.divAcordMain')?.dataset.formid ?? 'missing'}, embedded holders=${Array.isArray(data?.Items) ? data.Items.length : 'unknown'}).`);
        }
        if (!raw) throw Error('Embedded holder data not found.');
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
        if (format === 'json') {
            // Keep the v1 fields intact; add explicit scope and per-form outcomes.
            // The importer's snapshot timestamp is NOT a holder modification date.
            const available = ctx.exportScope?.availableFormIds || [];
            const selected = new Set(ctx.exportScope?.selectedFormIds || []);
            const allSelected = available.length > 0 && selected.size === available.length
                && available.every(id => selected.has(id));
            const formResults = (ctx.availableExportForms || []).map(meta => {
                const rows = records.filter(r => numericId(r.acordFormId) === meta.id);
                const notices = issues.filter(i => numericId(i.acordFormId) === meta.id);
                const problem = notices.some(i => i.status !== 'EMPTY SCHEDULE - verified');
                const verifiedEmpty = !problem && !rows.length
                    && notices.some(i => i.status === 'EMPTY SCHEDULE - verified');
                const verified = !problem && rows.length > 0
                    && rows.every(r => r.source === 'saved_acord' && r.status === 'OK' && numericId(r.holderId));
                const status = !selected.has(meta.id) ? 'not_selected'
                    : verified ? 'retrieved' : verifiedEmpty ? 'empty_verified'
                    : rows.length ? 'fallback_unverified' : 'failed';
                return {...meta, selected: selected.has(meta.id), status,
                    holderCount: rows.length, complete: status === 'retrieved' || status === 'empty_verified',
                    issues: notices};
            });
            const complete = allSelected && formResults.length === available.length
                && formResults.every(f => f.complete) && !issues.some(i => i.status !== 'EMPTY SCHEDULE - verified');
            return JSON.stringify({schema: 'mci.qq.certificate-holders', schemaVersion: 1,
                exporterVersion: EXPORTER_VERSION, exportPurpose: ctx.exportPurpose || 'holder_review',
                customerId: ctx.customerId, customerName: ctx.customerName, policyId: ctx.policyId,
                exportedAt: new Date().toISOString(),
                scope: {...ctx.exportScope, kind: ctx.policyId ? 'policy' : 'customer', allEditableFormsSelected: allSelected},
                complete, formResults, holders: records, issues}, null, 2);
        }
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

    const LOGO = 'data:image/png;base64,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';
  function saveFile(content, type, name) {
    const url = URL.createObjectURL(new Blob([content],{type}));
    const a = document.createElement('a'); a.href=url; a.download=name; document.body.append(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),3000);
  }
  const fileSafe = s => clean(s).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,90) || 'Customer';
  async function createPDF(customer, records) {
    if (typeof PDFLib==='undefined') throw Error('pdf-lib did not load. Check Tampermonkey dependency access.');
    const {PDFDocument,StandardFonts,rgb}=PDFLib;
    const pdf=await PDFDocument.create(), form=pdf.getForm();
    const regular=await pdf.embedFont(StandardFonts.Helvetica), bold=await pdf.embedFont(StandardFonts.HelveticaBold), italic=await pdf.embedFont(StandardFonts.HelveticaOblique);
    const logo=await pdf.embedPng(LOGO);
    const navy=rgb(11/255,58/255,83/255), gray=rgb(183/255,197/255,207/255), black=rgb(0,0,0), dark=rgb(.2,.2,.2);
    const L=46.8,R=565.2,T=741.6,B=50.4,W=R-L,X=L+22,TW=R-X;
    let page=pdf.addPage([612,792]), y=T;
    // Reject unsupported characters rather than silently removing customer data.
    const textValue = v => String(v??'').replace(/\r\n?/g,'\n').replace(/\t/g,'    ');
    function wrap(value,font,size,width) {
      const lines=[];
      for(const paragraph of textValue(value).split('\n')) {
        let line='';
        for(const word of paragraph.split(/\s+/).filter(Boolean)) {
          const combined=line?line+' '+word:word;
          if(font.widthOfTextAtSize(combined,size)<=width){line=combined;continue;}
          if(line){lines.push(line);line='';}
          for(const ch of word){if(line&&font.widthOfTextAtSize(line+ch,size)>width){lines.push(line);line='';}line+=ch;}
        }
        lines.push(line);
      }
      return lines;
    }
    function draw(lines,x,font,size,leading,color=black) {
      for(const line of lines){if(line)page.drawText(line,{x,y:y-size,font,size,color});y-=leading;}
    }
    function rule(color=gray){page.drawLine({start:{x:L,y},end:{x:R,y},thickness:1,color});}
    function newPage(){page=pdf.addPage([612,792]);y=T;}
    function ensure(height){if(y-height<B)newPage();}
    function checkbox(name,x,bottom){form.createCheckBox(name).addToPage(page,{x,y:bottom,width:12,height:12,borderWidth:1,borderColor:navy,backgroundColor:rgb(1,1,1),textColor:navy});}
    function emailField(name,value,x,bottom,width,height,size,multi=false){
      const field=form.createTextField(name); if(multi)field.enableMultiline();
      else field.setMaxLength(Math.max(100,value.length));
      // Create the widget and its default appearance before setting the font size.
      field.addToPage(page,{x,y:bottom,width,height,font:regular,borderWidth:1,borderColor:navy,backgroundColor:rgb(1,1,1),textColor:black});
      field.setText(value);
      field.setFontSize(size);
    }
    const scale=Math.min(90/logo.width,59.04/logo.height), lw=logo.width*scale, lh=logo.height*scale;
    const hx=L+lw+12, hw=R-hx;
    const title=[['Middle Creek Insurance',bold,15.5,17,navy],['Certificate Holder Checklist',bold,12.5,14,black],['Insured / Customer: '+customer,regular,10,13,black],['Date Generated: '+new Date().toLocaleDateString('en-US',{month:'long',day:'2-digit',year:'numeric'}),regular,10,13,black]];
    const wrapped=title.map(([t,f,s,l,c])=>[wrap(t,f,s,hw),f,s,l,c]);
    const th=wrapped.reduce((n,[a,f,s,l])=>n+a.length*l,0), hh=Math.max(th,lh);
    if(hh>200)throw Error('Customer name is too long for the checklist header.');
    page.drawImage(logo,{x:L,y:T-(hh+lh)/2,width:lw,height:lh});
    y=T-(hh-th)/2;
    for(const [a,f,s,l,c] of wrapped)draw(a,hx,f,s,l,c);
    y=T-hh-10;rule(navy);y-=12;
    draw(wrap('Check every certificate holder that still needs a current certificate. Save the completed PDF and return it to Middle Creek Insurance.',regular,10,W),L,regular,10,13);y-=14;
    for(const [i,h] of records.entries()){
      const n=i+1, names=wrap(h.holderName,bold,11,TW), addresses=wrap(h.address||' ',regular,10,TW), remarks=wrap(h.description||'No special conditions or remarks listed.',italic,9.5,TW);
      const head=10+names.length*14+addresses.length*13+4+11+16+7;
      if(head+8>T-B)throw Error('Holder name/address is too long for a page: '+h.holderName);
      ensure(Math.min(head+remarks.length*12+8,T-B));rule();y-=10;
      checkbox('need_certificate_'+n,L,y-13);
      draw(names,X,bold,11,14);draw(addresses,X,regular,10,13);y-=4;
      draw(['Email for certificate delivery:'],X,bold,9.5,11,dark);
      emailField('holder_email_'+n,h.email,X,y-16,Math.min(280.8,TW),16,9);y-=23;
      for(const line of remarks){if(y-12<B){newPage();draw(wrap(h.holderName+' (continued)',bold,11,TW),X,bold,11,14);}draw([line],X,italic,9.5,12,dark);}
      y-=8;
    }
    ensure(110);rule();y-=14;checkbox('none_needed',L,y-2);
    y+=11;draw(['None of these certificate holders are currently needed'],X,regular,10,13);y-=26;
    draw(['Corrections, missing holders, or special instructions:'],L,regular,10,13);y-=5;
    emailField('corrections_notes','',L,y-54,W,54,10,true);
    form.updateFieldAppearances(regular);
    saveFile(await pdf.save(),'application/pdf',fileSafe(customer)+' - Certificate Holder Checklist.pdf');
  }


    // Group for review only: never change the original QQ export records.
    function checklistGroups(entries) {
        const norm = v => String(v ?? '').normalize('NFKC').toLowerCase().trim().replace(/[.,]/g, '').replace(/\s+/g, ' ');
        const emailKey = v => String(v ?? '').trim().toLowerCase();
        const buckets = new Map();
        for (const e of entries) {
            const key = JSON.stringify([norm(e.r.name), norm(e.r.address)]);
            if (!buckets.has(key)) buckets.set(key, []);
            buckets.get(key).push(e);
        }
        const result = [];
        for (const bucket of buckets.values()) {
            const emails = new Map();
            for (const e of bucket) {
                const key = emailKey(e.r.email);
                if (!emails.has(key)) emails.set(key, []);
                emails.get(key).push(e);
            }
            // Only resolve a missing email when there is exactly one known email.
            if (emails.size === 2 && emails.has('')) {
                const key = [...emails.keys()].find(k => k);
                emails.get(key).push(...emails.get(''));
                emails.delete('');
            }
            for (const members of emails.values()) {
                const base = members.find(e => emailKey(e.r.email)) || members[0];
                result.push({r: {...base.r,
                    remarks: [...new Set(members.map(e => String(e.r.remarks || '').trim()).filter(Boolean))].join('\n\n'),
                    acordFormId: [...new Set(members.map(e => e.r.acordFormId))].join(', ')},
                    ids: members.map(e => e.i), company: norm(base.r.name)});
            }
        }
        return result;
    }

    function isRetrievalWarning(issue) {
        return issue.status !== 'EMPTY SCHEDULE - verified' && issue.noticeLevel !== 'info';
    }

    function showChecklistReview(ctx, records, issues) {
        document.getElementById('mci-coi-checklist-review')?.remove();
        const overlay = document.createElement('div');
        overlay.id = 'mci-coi-checklist-review';
        overlay.innerHTML = `<style>
        #mci-coi-checklist-review{position:fixed;inset:0;background:#0006;z-index:2147483646;display:flex;align-items:center;justify-content:center;font:13px Arial,sans-serif;color:#263342}
        #mci-coi-checklist-review .review-box{background:#fff;border-radius:9px;padding:18px;width:1240px;height:82vh;max-width:96vw;max-height:94vh;min-width:320px;min-height:280px;box-sizing:border-box;resize:both;overflow:hidden;display:flex;flex-direction:column;gap:9px;box-shadow:0 8px 35px #0005}
        #mci-coi-checklist-review h2{font:bold 19px Arial;color:#38772b;margin:0}
        #mci-coi-checklist-review button{font:13px Arial;border:1px solid #cbd5c1;background:#f4f8f1;color:#294b24;border-radius:5px;padding:6px 10px;cursor:pointer;white-space:nowrap}
        #mci-coi-checklist-review button:hover{background:#e0efd9} #mci-coi-checklist-review button:disabled{opacity:.5;cursor:default}
        #mci-coi-checklist-review [data-pdf]{background:#438b32;color:white;border-color:#367526} #mci-coi-checklist-review [data-pdf]:hover{background:#367526}
        #mci-coi-checklist-review input:not([type=checkbox]),#mci-coi-checklist-review select{font:13px Arial;border:1px solid #b9c5b6;border-radius:4px;padding:6px;box-sizing:border-box;color:#263342;background:white}
        #mci-coi-checklist-review input[type=checkbox]{appearance:auto;accent-color:#438b32;width:15px;height:15px;cursor:pointer}
        #mci-coi-checklist-review .review-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex-shrink:0}
        #mci-coi-checklist-review .review-scroll{flex:1;min-height:0;overflow:auto;border:1px solid #d7dfd3}
        #mci-coi-checklist-review table{table-layout:fixed;border-collapse:separate;border-spacing:0;text-align:left;font:13px Arial;width:100%}
        #mci-coi-checklist-review th{position:sticky;top:0;z-index:2;background:#eaf2e6;color:#284525;padding:9px 12px 9px 7px;border-bottom:1px solid #bccdb7;text-align:left;box-sizing:border-box;overflow:hidden}
        #mci-coi-checklist-review td{padding:7px;vertical-align:top;border-bottom:1px solid #e1e6df;white-space:pre-wrap;overflow-wrap:anywhere;box-sizing:border-box}
        #mci-coi-checklist-review tr:nth-child(even){background:#f7f9f6} #mci-coi-checklist-review tbody tr:hover{background:#eaf4e5}
        #mci-coi-checklist-review tr.company-row td{background:#dcebd6;font-weight:bold;color:#294b24;cursor:pointer;padding:7px}
        #mci-coi-checklist-review .resize-grip{position:absolute;right:0;top:0;bottom:0;width:8px;cursor:col-resize;border-right:1px solid #bacbb4;touch-action:none}
        #mci-coi-checklist-review details{color:#98531b;max-height:105px;overflow:auto;flex-shrink:0} #mci-coi-checklist-review summary{cursor:pointer;font-weight:bold}
        #mci-coi-checklist-review [data-status]{color:#485c43;min-height:16px;flex-shrink:0}
        </style><div class="review-box">
          <div class="review-bar"><h2>MCI – Certificate Holder Review</h2><button data-close style="margin-left:auto">×</button></div>
          <label style="display:flex;align-items:center;gap:8px">Insured / Customer: <input data-name style="flex:1;min-width:80px"></label>
          <details data-issues><summary></summary><div style="white-space:pre-wrap"></div></details>
          <div class="review-bar"><label>Certificate Form: <select data-form><option value="">All Retrieved Forms</option></select></label>
            <label>View: <select data-view><option value="group">Grouped by Company</option><option value="unique">Unique Holders</option><option value="raw">All QQ Records</option></select></label>
            <button data-reset>Reset Column Widths</button></div>
          <div class="review-bar"><input data-search placeholder="Search holders…" style="width:230px"><button data-all>Select all shown</button><button data-none>Deselect shown</button><span data-count></span></div>
          <div class="review-scroll"><table><colgroup>${Array.from({length:6},()=>'<col>').join('')}</colgroup><thead><tr><th></th><th data-sort="name">Holder ↕</th><th data-sort="address">Address ↕</th><th data-sort="email">Email ↕</th><th data-sort="remarks">Remarks ↕</th><th data-sort="acordFormId">Form ↕</th></tr></thead><tbody></tbody></table></div>
          <div class="review-bar"><button data-pdf>Create Fillable PDF</button><button data-csv>Export CSV</button><button data-json>Export for Customer Search</button><span style="margin-left:auto;color:#657460">Exports retain original QQ records</span><button data-close>Close</button></div>
          <div data-status role="status"></div></div>`;
        document.body.append(overlay);
        const $ = selector => overlay.querySelector(selector);
        $('[data-name]').value = ctx.customerName;
        const notice = $('[data-issues]'); notice.hidden = !issues.length;
        const warnings = issues.filter(isRetrievalWarning);
        const fallbackCount = issues.filter(i => i.source === 'legacy_html' && i.noticeLevel === 'info').length;
        const infoCount = issues.length - warnings.length;
        notice.querySelector('summary').textContent = warnings.length
            ? `Retrieval issues (${warnings.length}) – selected forms may be incomplete${infoCount ? ` · ${infoCount} informational notice(s)` : ''}`
            : fallbackCount ? `Retrieval details (${issues.length}) – fallback returned holders; completeness not independently verified`
                : `Retrieval details (${issues.length}) – verified empty schedules`;
        if (!warnings.length) notice.style.color = '#485c43';
        notice.querySelector('div').textContent = issues.map(i => `${i.formName || 'Form'} (#${i.acordFormId || '?'}): ${i.status}`).join('\n');
        for (const id of [...new Set(records.map(r=>r.acordFormId))].sort((a,b)=>Number(a)-Number(b))) {
            const option=document.createElement('option'); option.value=String(id); const meta=ctx.exportForms?.find(f=>f.id===Number(id)); option.textContent=meta?`${meta.name} (${meta.date}) · #${id}`:`Form ${id}`; $('[data-form]').append(option);
        }
        if(ctx.exportScope){const scope=document.createElement('div'); scope.style.cssText='color:#485c43;flex-shrink:0'; scope.textContent=`Retrieved scope: ${ctx.exportScope.selectedFormIds.length} of ${ctx.exportScope.availableFormIds.length} editable forms selected. Excluded forms were not checked.`; notice.after(scope);}
        const entries=records.map((r,i)=>({r,i}));
        const selected=new Set(entries.map(e=>e.i)), collapsed=new Set();
        let sort='name', ascending=true, generating=false;
        const scoped=()=>entries.filter(e=>!$('[data-form]').value || String(e.r.acordFormId)===$('[data-form]').value);
        const rawRows=es=>es.map(e=>({r:e.r,ids:[e.i],company:String(e.r.name)}));
        const visible=()=>{
            const es=scoped(), mode=$('[data-view]').value;
            return (mode==='raw'?rawRows(es):checklistGroups(es)).filter(({r})=>[r.name,r.address,r.email,r.remarks,r.acordFormId].join(' ').toLowerCase().includes($('[data-search]').value.toLowerCase())).sort((a,b)=>String(a.r[sort]??'').localeCompare(String(b.r[sort]??''),undefined,{numeric:true})*(ascending?1:-1));
        };
        const chosen=()=>scoped().filter(e=>selected.has(e.i));
        const count=()=>{
            const es=scoped(), groups=checklistGroups(es), picked=checklistGroups(chosen());
            $('[data-count]').textContent=`${es.length} QQ records · ${new Set(groups.map(g=>g.company)).size} companies · ${groups.length} unique · ${picked.length} PDF entries selected`;
            $('[data-pdf]').disabled=generating||!picked.length;
        };
        function setSelection(ids,checked){for(const i of ids){if(checked)selected.add(i);else selected.delete(i);}}
        function render(){
            const body=$('tbody');body.replaceChildren(); const rows=visible();
            function appendRow(g){
                const tr=document.createElement('tr'), td=document.createElement('td'), check=document.createElement('input');check.type='checkbox';check.checked=g.ids.every(i=>selected.has(i));check.indeterminate=!check.checked&&g.ids.some(i=>selected.has(i));check.onchange=()=>{setSelection(g.ids,check.checked);render();};td.append(check);tr.append(td);
                for(const value of [g.r.name,g.r.address,g.r.email,g.r.remarks,g.r.acordFormId]){const cell=document.createElement('td');cell.textContent=value??'';tr.append(cell);}
                body.append(tr);
            }
            if($('[data-view]').value==='group'){
                const companies=new Map();for(const g of rows){if(!companies.has(g.company))companies.set(g.company,[]);companies.get(g.company).push(g);}
                for(const [key,gs] of companies){const tr=document.createElement('tr');tr.className='company-row';const td=document.createElement('td');td.colSpan=6;const open=!collapsed.has(key);td.textContent=`${open?'▾':'▸'} ${gs[0].r.name} — ${gs.length} contact/location entries · ${gs.reduce((n,g)=>n+g.ids.length,0)} QQ records`;td.onclick=()=>{if(open)collapsed.add(key);else collapsed.delete(key);render();};tr.append(td);body.append(tr);if(open)gs.forEach(appendRow);}
            }else rows.forEach(appendRow);
            count();
        }
        const defaults=[38,205,245,225,420,100], storageKey='mci-coi-review-widths-v1';let widths=defaults.slice();
        try{const saved=JSON.parse(localStorage.getItem(storageKey)||'null');if(Array.isArray(saved)&&saved.length===6&&saved.every(n=>Number.isFinite(n)&&n>=30&&n<=1600))widths=saved;}catch(_){}
        const cols=[...overlay.querySelectorAll('col')], table=$('table');
        function applyWidths(){cols.forEach((col,i)=>col.style.width=widths[i]+'px');table.style.width=widths.reduce((a,b)=>a+b,0)+'px';}
        function saveWidths(){try{localStorage.setItem(storageKey,JSON.stringify(widths));}catch(_){}}
        applyWidths();
        [...overlay.querySelectorAll('th')].forEach((th,i)=>{
            if(!th.dataset.sort)return;
            th.style.cursor='pointer';th.onclick=()=>{const key=th.dataset.sort;ascending=sort===key?!ascending:true;sort=key;render();};
            const grip=document.createElement('span');grip.className='resize-grip';grip.title='Drag to resize; double-click to fit';th.append(grip);
            grip.onclick=e=>e.stopPropagation();grip.onpointerdown=e=>{e.preventDefault();e.stopPropagation();const start=e.clientX, old=widths[i];grip.setPointerCapture(e.pointerId);grip.onpointermove=ev=>{widths[i]=Math.max(60,Math.min(1600,old+ev.clientX-start));applyWidths();};grip.onpointerup=grip.onpointercancel=()=>{grip.onpointermove=null;saveWidths();};};
            grip.ondblclick=e=>{e.stopPropagation();const canvas=document.createElement('canvas'), c=canvas.getContext('2d');c.font='13px Arial';const cells=[...table.querySelectorAll('tbody tr:not(.company-row)')].map(tr=>tr.cells[i]?.textContent||'');widths[i]=Math.max(80,Math.min(650,Math.ceil(Math.max(c.measureText(th.textContent).width,...cells.map(t=>Math.max(...t.split('\n').map(v=>c.measureText(v).width))))+24)));applyWidths();saveWidths();};
        });
        $('[data-reset]').onclick=()=>{widths=defaults.slice();applyWidths();saveWidths();};
        $('[data-search]').oninput=render; $('[data-form]').onchange=render; $('[data-view]').onchange=render;
        $('[data-all]').onclick=()=>{visible().forEach(g=>setSelection(g.ids,true));render();};
        $('[data-none]').onclick=()=>{visible().forEach(g=>setSelection(g.ids,false));render();};
        overlay.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>overlay.remove());
        $('[data-csv]').onclick=()=>downloadExport(ctx,records,issues,'csv');
        // Database exports always use a fresh, full customer snapshot, not
        // the currently filtered/selected PDF rows or a policy-only review.
        $('[data-json]').title = 'Retrieve all editable ACORD 25 forms for this customer';
        if (ctx.policyId) $('[data-json]').textContent = 'Go to Customer ACORD';
        $('[data-json]').onclick = () => {
            if (generating || busy) return;
            if (ctx.policyId) { goToCustomerAcord(ctx); return; }
            const button = document.getElementById(BUTTON_ID);
            if (!button || !samePage(ctx)) { notify('Return to the customer ACORD tab and try again.', true); return; }
            overlay.remove();
            exportList(button, 'json');
        };
        $('[data-pdf]').onclick=async()=>{
            const name=$('[data-name]').value.trim();if(!name){$('[data-status]').textContent='Enter the insured name.';return;}
            if (warnings.length && !confirm('Some selected forms could not be fully verified. Create a PDF from the available records anyway?')) return;
            if (!warnings.length && fallbackCount && !confirm('HTML fallback returned holder records, but completeness has not been independently verified. Create the PDF from these records?')) return;
            generating=true;count();try{
                const rows=checklistGroups(chosen()).map(({r})=>({holderName:r.name,address:r.address,email:r.email||'',description:r.remarks||''}));
                await createPDF(name,rows);$('[data-status]').textContent='PDF downloaded.';
            }catch(e){$('[data-status]').textContent='PDF failed: '+e.message;}finally{generating=false;count();}
        };
        render();
    }

    // ========================================================================
    // EXPORT WORKFLOW — shared by both file formats
    // ========================================================================
    function formMetadata(f, ctx) {
        const id = numericId(f.AcordFormID);
        const row = [...ctx.list.querySelectorAll('.AcordItemRow')]
            .find(r => numericId(r.dataset.acordformid) === id);
        const lines = (row?.innerText || '').split(/\n|\t/).map(clean).filter(Boolean);
        const displayedDate = lines.find(v => /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(v));
        const rawDate = displayedDate || f.CreatedOn || f.DateAdded || f.AddedOn || f.CreatedDate || '';
        const dotNet = String(rawDate).match(/^\/Date\((-?\d+)/);
        const time = dotNet ? Number(dotNet[1]) : Date.parse(rawDate);
        return {id, name: clean(f.Name || f.Description || lines[1]) || `Form ${id}`,
            date: Number.isFinite(time) ? new Date(time).toLocaleDateString('en-US') : 'Unknown',
            time: Number.isFinite(time) ? time : null, policies: clean(f.PolicyNumber),
            formNumber: clean(f.FormNumber), locked: f.Locked === true || f.Locked === 'true',
            createdOn: clean(f.CreatedOn || f.DateAdded || f.AddedOn || f.CreatedDate || displayedDate),
            templateId: clean(row?.dataset.templateid || f.AcordTemplateID || f.TemplateID) || null,
            primaryPolicyId: numericId(row?.dataset.policyid) || numericId(f.PolicyID) || numericId(f.PolicyId) || numericId(f.ParentPolicyID)};
    }

    function chooseExportForms(master, ctx, signal) {
        const entries = master.map(f => ({f, ...formMetadata(f, ctx)}))
            .sort((a,b) => (b.time ?? -Infinity) - (a.time ?? -Infinity) || b.id - a.id);
        return new Promise(resolve => {
            const overlay = document.createElement('div');
            overlay.id = 'mci-coi-form-picker';
            overlay.style.cssText = 'position:fixed;inset:0;background:#0006;z-index:2147483646;display:flex;align-items:center;justify-content:center;font:13px Arial;color:#263342';
            overlay.innerHTML = `<style>
                #mci-coi-form-picker .picker{background:white;border-radius:8px;padding:18px;width:850px;max-width:94vw;max-height:85vh;display:flex;flex-direction:column;gap:12px;box-sizing:border-box;box-shadow:0 8px 30px #0005}
                #mci-coi-form-picker button{font:13px Arial;padding:7px 11px;border:1px solid #bdcbb8;border-radius:4px;background:#f4f8f1;color:#294b24;cursor:pointer}
                #mci-coi-form-picker button:hover{background:#e0efd9} #mci-coi-form-picker button:disabled{opacity:.5;cursor:default}
                #mci-coi-form-picker [data-go]{background:#438b32;color:white}
                #mci-coi-form-picker table{width:100%;border-collapse:collapse;text-align:left;font:13px Arial}
                #mci-coi-form-picker th{position:sticky;top:0;background:#eaf2e6} #mci-coi-form-picker td,#mci-coi-form-picker th{padding:9px;border-bottom:1px solid #dce4d9}
                #mci-coi-form-picker tr:nth-child(even){background:#f7f9f6} #mci-coi-form-picker input{appearance:auto;accent-color:#438b32}
            </style><div class="picker" role="dialog" aria-modal="true" aria-label="Select ACORD certificates">
                <div style="display:flex;align-items:center"><strong style="font-size:19px;color:#38772b">Select ACORD Certificates</strong><button data-cancel style="margin-left:auto">×</button></div>
                <div data-customer></div><div>Choose the editable ACORD 25 forms to retrieve. Older forms may contain additional holders or outdated duplicates.</div>
                <div style="display:flex;gap:8px;flex-wrap:wrap"><button data-latest>Select Latest</button><button data-all>Select All</button><button data-none>Deselect All</button><span data-count style="align-self:center"></span></div>
                <div style="overflow:auto;min-height:0;max-height:54vh;border:1px solid #d7dfd3"><table><thead><tr><th>Include</th><th>Certificate name</th><th>Date added</th><th>Form ID</th><th>Policies</th></tr></thead><tbody></tbody></table></div>
                <div data-note style="color:#98531b"></div><div style="display:flex;justify-content:flex-end;gap:8px"><button data-cancel>Cancel</button><button data-go>Retrieve Holders</button></div>
            </div>`;
            const $ = q => overlay.querySelector(q);
            $('[data-customer]').textContent = ctx.customerName + (ctx.policyId ? ` · Policy ${ctx.policyId}` : '');
            const checks = entries.map(e => {
                const tr = document.createElement('tr');
                const td = document.createElement('td');
                const check = document.createElement('input'); check.type = 'checkbox'; check.setAttribute('aria-label', e.name); td.append(check); tr.append(td);
                for (const value of [e.name,e.date,e.id,e.policies]) { const cell = document.createElement('td'); cell.textContent = value; tr.append(cell); }
                $('tbody').append(tr); return check;
            });
            const datesKnown = entries.every(e => e.time !== null);
            const update = () => { const count = checks.filter(c=>c.checked).length; $('[data-count]').textContent = `${count} / ${entries.length} selected`; $('[data-go]').disabled = !count; };
            const latest = () => { checks.forEach((c,i)=>c.checked = i===0); update(); };
            const finish = value => { signal.removeEventListener('abort', abort); document.removeEventListener('keydown', keydown); overlay.remove(); resolve(value); };
            const abort = () => finish(null);
            const keydown = e => { if(e.key==='Escape'){e.preventDefault(); finish(null);} };
            checks.forEach(c=>c.onchange=update);
            $('[data-latest]').onclick=latest; $('[data-latest]').disabled=!datesKnown;
            $('[data-all]').onclick=()=>{checks.forEach(c=>c.checked=true);update();};
            $('[data-none]').onclick=()=>{checks.forEach(c=>c.checked=false);update();};
            overlay.querySelectorAll('[data-cancel]').forEach(b=>b.onclick=abort);
            $('[data-go]').onclick=()=>finish(entries.filter((e,i)=>checks[i].checked).map(e=>e.f));
            document.body.append(overlay);
            signal.addEventListener('abort',abort,{once:true}); document.addEventListener('keydown',keydown);
            if (signal.aborted) { abort(); return; }
            if (datesKnown) latest(); else { $('[data-note]').textContent='Some creation dates are unavailable. Select the forms manually; latest cannot be verified.'; update(); }
        });
    }

    async function exportList(button, format) {
        if (busy) return;
        const ctx = context();
        if (!ctx) { notify('Open the ACORD tab first.', true); return; }
        if (format === 'json' && ctx.policyId) {
            goToCustomerAcord(ctx);
            return;
        }
        ctx.exportPurpose = format === 'json' ? 'customer_search' : 'holder_review';
        activeContext = ctx;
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
            let master = list.filter(f => String(f.FormNumber) === '25' && (f.Locked === false || f.Locked === 'false') && (!allowed || allowed.has(numericId(f.AcordFormID))));
            if (allowed && (master.length !== allowed.size || [...allowed].some(id => !master.some(f => numericId(f.AcordFormID) === id)))) throw Error('Policy forms could not be verified. Refresh and try again.');
            if (!master.length) { notify('No editable ACORD 25 forms found.', true); return; }
            const availableForms = master.map(f => formMetadata(f, ctx));
            ctx.availableExportForms = availableForms;
            if (format !== 'json') {
                button.textContent = 'Select forms…';
                const chosenForms = await chooseExportForms(master, ctx, signal);
                if (!chosenForms) return;
                ensurePage();
                master = chosenForms;
            }
            // Customer Search always exports every eligible master form.
            // Review/PDF and CSV retain their existing selection workflow.
            ctx.exportScope = {availableFormIds: availableForms.map(f=>f.id), selectedFormIds: master.map(f=>numericId(f.AcordFormID))};
            ctx.exportForms = master.map(f => formMetadata(f, ctx));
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
                        for (const [id, rows] of recovered) if (failed.has(id)) {
                            const original = failed.get(id);
                            const recoveredForm = scoped.get(id);
                            issues.push({acordFormId: id, formName: clean(recoveredForm.Name || recoveredForm.Description), policyNumbers: clean(recoveredForm.PolicyNumber), status: `REVIEW - import-list fallback returned ${rows.length} holder(s); completeness not independently verified. Primary retrieval: ${original}`, source: 'import_list', primaryError: original});
                            byForm.set(id, rows);
                            failed.delete(id);
                        }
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
                        const primaryError = failed.get(id);
                        issues.push({...base,
                            status: fallback.length
                                ? `INFO - HTML fallback returned ${fallback.length} holder(s); structured address not available; completeness not independently verified. Primary retrieval: ${primaryError}`
                                : `UNVERIFIED EMPTY: HTML fallback returned no holders. Primary retrieval: ${primaryError}`,
                            noticeLevel: fallback.length ? 'info' : 'warning', source: 'legacy_html', primaryError});
                    } catch (e) { ensurePage(); issues.push({...base, status: (failed.get(id).startsWith('UNVERIFIED EMPTY:') ? '' : 'ERROR: ') + failed.get(id) + '; fallback: ' + e.message}); }
                }
                const rows = byForm.get(id);
                if (rows && !rows.length && !failed.has(id)) issues.push({...base, status: 'EMPTY SCHEDULE - verified'});
                if (rows) records.push(...rows);
            }
            ensurePage();
            // Keep distinct saved source records for review, including different
            // remarks for the same location. Only exact repeats of a source ID
            // and identical contents can be safely dropped at export time.
            const unique = [...new Map(records.map(r => [JSON.stringify(r), r])).values()];
            if (format === 'review') { showChecklistReview(ctx, unique, issues); return; }
            downloadExport(ctx, unique, issues, format);
            if (format === 'json') {
                const incomplete = !JSON.parse(exportContent(ctx, unique, issues, 'json')).complete;
                notify(`Customer Search export downloaded: ${unique.length} holder row(s), ${master.length} form(s).${incomplete ? '\nIncomplete export — review the reported forms before importing.' : '\nAll eligible master forms retrieved or verified empty.'}`, incomplete);
            } else {
                notify(`${format.toUpperCase()} downloaded: ${unique.length} holder row(s), ${master.length} form(s).${issues.length ? '\n' + issues.length + ' review notice(s). Check export status.' : ''}`, issues.some(isRetrievalWarning));
            }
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
    // UNIVERSAL HOLDER IMPORT: local files -> mapped fields -> native review
    // ========================================================================
    const IMPORT_FIELDS = {
        name: ['Holder Name', 'Certificate Holder', 'Certificate Holder Name', 'Company Name', 'Company', 'Business Name', 'Name'],
        line1: ['Address Line 1', 'Address 1', 'Street Address', 'Street', 'Mailing Address 1', 'Line1'],
        line2: ['Address Line 2', 'Address 2', 'Suite', 'Unit', 'Line2'],
        city: ['City', 'Town'], state: ['State', 'Province', 'ST'],
        zip: ['ZIP', 'ZIP Code', 'Postal Code', 'Postal'],
        email: ['Email', 'Email Address', 'Email Addresses', 'Email Address(es)', 'COI Email', 'Contact Email', 'COI Contact', 'Primary Email', 'Secondary Email', 'Email 1', 'Email 2', 'Email 3'],
        remarks: ['Description', 'Remarks', 'Notes', 'Special Instructions', 'Special Conditions', 'Description of Operations', 'Special Conditions/Remarks'],
        full: ['Full Address', 'Address', 'Mailing Address', 'Address Display']
    };
    const headerKey = value => String(value ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9]/g, '');
    const presetKey = 'mci-coi-universal-mappings-v1';
    const limits = {bytes: 8000000, rows: 2001, columns: 150};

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
        return rows;
    }

    function checkedMatrix(rows) {
        if (!Array.isArray(rows) || !rows.length) throw Error('No data found in this sheet.');
        if (rows.length > limits.rows || rows.some(r => !Array.isArray(r) || r.length > limits.columns)) throw Error('Sheet exceeds 2,001 rows or 150 columns. Split the file first.');
        return rows.map(r => Array.from(r, v => String(v ?? '')));
    }

    async function loadHolderFile(file, ctx) {
        if (file.size > limits.bytes) throw Error('File exceeds 8 MB.');
        const ext = file.name.split('.').pop().toLowerCase();
        if (ext === 'csv') {
            const matrix=checkedMatrix(parseCSV(await file.text()));
            return {sheets:['CSV'],read:()=>matrix};
        }
        if (ext === 'json') {
            const data = JSON.parse(await file.text());
            const envelope = !Array.isArray(data) && data && typeof data === 'object';
            if (envelope && data.customerId != null && numericId(data.customerId) !== ctx.customerId) throw Error('JSON belongs to another QQ customer.');
            const records = Array.isArray(data) ? data : data?.holders;
            if (!Array.isArray(records) || !records.length || records.length > 2000) throw Error('JSON must contain 1–2,000 holder objects (array or holders property).');
            if (records.some(r => !r || typeof r !== 'object' || Array.isArray(r))) throw Error('Invalid JSON holder record.');
            const headers = [...new Set(records.flatMap(Object.keys))];
            const matrix = checkedMatrix([headers, ...records.map(r => headers.map(h => {
                const v = r[h];
                return v == null ? '' : typeof v === 'object' ? (Array.isArray(v) && v.every(x=>typeof x==='string') ? v.join('; ') : '') : String(v);
            }))]);
            return {sheets:['JSON'], read:()=>matrix, insured:clean(data?.customerName), notice: envelope && data.complete === false ? 'Source JSON is marked incomplete. Only included records will be compared.' : ''};
        }
        if (!['xlsx','xls'].includes(ext)) throw Error('Choose XLSX, XLS, CSV or JSON.');
        if (typeof XLSX === 'undefined') throw Error('Excel library unavailable. Reload QQ or use CSV.');
        const book = XLSX.read(await file.arrayBuffer(), {type:'array', cellFormula:false, cellHTML:false});
        return {sheets:book.SheetNames, read:name=>{
            const sheet=book.Sheets[name];
            if (!sheet?.['!ref']) throw Error('Empty worksheet.');
            const range=XLSX.utils.decode_range(sheet['!ref']);
            if (range.e.r >= limits.rows || range.e.c >= limits.columns) throw Error('Worksheet exceeds 2,001 rows or 150 columns. Split the file first.');
            // Start at physical row 1 so the header selector matches Excel row numbers.
            return checkedMatrix(XLSX.utils.sheet_to_json(sheet,{header:1,raw:false,defval:'',blankrows:true,range:{s:{r:0,c:0},e:range.e}}));
        }};
    }

    function mappedHolderSource(matrix, headerRow, mapping, ctx, meta) {
        const headers = matrix[headerRow].map(headerKey);
        if (!mapping.includes('name')) throw Error('Map a Holder Name column.');
        const mapped = mapping.filter(field => field && field !== 'email');
        if (new Set(mapped).size !== mapped.length) throw Error('Map each destination field only once, except Email.');
        const groups = new Map(); let skipped = 0; const missing = [];
        const index = (...keys) => headers.findIndex(h=>keys.includes(h));
        const idCol=index('qqid','customerid'), statusCol=index('status'), formCol=index('acorddocumentid','acordformid'), titleCol=index('customerformname','formname');
        for (let i=headerRow+1; i<matrix.length; i++) {
            const row=matrix[i];
            if (!row.some(v=>clean(v))) continue;
            if (idCol>=0 && clean(row[idCol]) && numericId(row[idCol])!==ctx.customerId) throw Error(`Row ${i+1} belongs to another QQ customer.`);
            // Honor the status markers in MCI exports only; a generic company's
            // own Status column need not contain the word OK.
            if (idCol>=0 && formCol>=0 && statusCol>=0 && clean(row[statusCol]) && !['ok','saved'].includes(clean(row[statusCol]).toLowerCase())) {skipped++;continue;}
            const item=Object.fromEntries(Object.keys(FIELD_MAP).map(k=>[k,'']));
            let full=''; const emails=[];
            mapping.forEach((field,j)=>{
                if(field==='full') full=clean(row[j]);
                else if(field==='email') emails.push(...clean(row[j]).split(/[;,\r\n]+/).map(clean).filter(Boolean));
                else if(field) item[field]=clean(row[j]);
            });
            item.email=[...new Map(emails.map(v=>[v.toLowerCase(),v])).values()].join('; ');
            if (!Object.values(item).some(Boolean) && !full) {skipped++;continue;}
            if (!item.name) {missing.push(i+1);continue;}
            // Never guess the street/city boundary in a single-line address.
            // Preserve the original and allow manual correction in comparison.
            const lines=full.split(/\r?\n/).map(clean).filter(Boolean);
            const tail=lines.length>1 ? lines.at(-1).match(/^(.+?),\s*([A-Z]{2})\s+(\d{5}(?:-?\d{4})?)$/i) : null;
            if (tail) {
                item.line1 ||= lines[0]; item.line2 ||= lines.slice(1,-1).join(' ');
                item.city ||= tail[1]; item.state ||= tail[2]; item.zip ||= tail[3];
            }
            item.state=item.state.toUpperCase();
            item.raw=full;
            item.unresolved=Boolean(full && (!item.line1 || !item.city || !item.state || !item.zip));
            const group=clean(row[formCol]) || 'local';
            if (!groups.has(group)) groups.set(group,{label:clean(row[titleCol]) || (group==='local' ? meta.label : `Source form ${group}`),rows:[]});
            groups.get(group).rows.push(item);
        }
        if (missing.length) throw Error(`Missing holder names on row(s): ${missing.slice(0,20).join(', ')}${missing.length>20?' …':''}. Correct the mapping or source file.`);
        if (!groups.size) throw Error('No usable holder rows.');
        return {groups,skipped,insured:meta.insured || ''};
    }

    function openUniversalImporter(ctx) {
        assertEditor(ctx);
        const overlay=document.createElement('div');
        overlay.style.cssText='position:fixed;inset:0;z-index:2147483646;background:#0009;display:flex;align-items:center;justify-content:center;';
        const panel=document.createElement('div');
        panel.style.cssText='width:min(950px,95vw);max-height:90vh;overflow:auto;background:white;color:#222;padding:18px;border-radius:8px;box-sizing:border-box;font:13px Arial;box-shadow:0 5px 25px #0008;';
        overlay.append(panel);document.body.append(overlay);importPanel=overlay;
        const el=(tag,text='',parent=panel)=>{const e=document.createElement(tag);e.textContent=text;parent.append(e);return e;};
        const button=(text,parent=panel)=>{const b=el('button',text,parent);b.type='button';b.style.cssText='padding:7px 12px;border:1px solid #aab5a8;background:#f4f6f3;color:#315d32;border-radius:4px;cursor:pointer;margin:3px;';return b;};
        const close=()=>{overlay.remove();if(importPanel===overlay)importPanel=null;};
        el('h2','MCI – Universal Certificate Holder Importer').style.cssText='color:#39752c;margin:0 0 10px;font-size:19px;';
        el('p',`Destination: ${ctx.name} • QQ customer ${ctx.customerId} • Form ${ctx.id}. Nothing saves automatically.`);
        el('p','Map each field once, except Email (multiple email columns can be combined). Ambiguous full addresses require correction during review.');
        const drop=el('div','');drop.style.cssText='border:2px dashed #9eb79a;border-radius:7px;background:#f5f8f3;text-align:center;padding:16px;';
        el('div','Drop an Excel, CSV or JSON holder list here',drop);
        const browse=button('Browse for File',drop), template=button('Download Import Template',drop);
        const fileInput=el('input','',drop);fileInput.type='file';fileInput.accept='.xlsx,.xls,.csv,.json';fileInput.hidden=true;
        const info=el('p','');info.style.cssText='color:#315d32;white-space:pre-wrap;overflow-wrap:anywhere;';
        const tools=el('div','');tools.hidden=true;tools.style.cssText='margin:10px 0;';
        const sheetLabel=el('label','Worksheet: ',tools), sheet=el('select','',sheetLabel);
        const rowLabel=el('label','   Header row: ',tools), header=el('input','',rowLabel);header.type='number';header.min='1';header.value='1';header.style.width='65px';
        const reset=button('Reset Mapping',tools);
        const table=el('table','');table.style.cssText='width:100%;border-collapse:collapse;table-layout:fixed;';
        const footer=el('div','');footer.style.cssText='display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:12px;';
        const rememberLabel=el('label','',footer), remember=el('input','',rememberLabel);remember.type='checkbox';rememberLabel.append(' Remember mapping for matching headers');
        const cancel=button('Cancel',footer), next=button('Compare / Review →',footer);next.disabled=true;next.style.background='#438b32';next.style.color='white';
        let loaded=null,matrix=null,selects=[],signature='',filename='',reading=false;
        const showError=e=>{info.textContent=e.message;info.style.color='#a83232';};
        function render(usePreset=true) {
            next.disabled=true;table.replaceChildren();selects=[];
            if (!matrix) return;
            const h=Number(header.value)-1;
            if (!Number.isInteger(h)||h<0||h>=matrix.length-1) throw Error('Choose a header row above the data.');
            const width=Math.max(...matrix.slice(h).map(r=>r.length));
            const headers=Array.from({length:width},(_,i)=>clean(matrix[h][i]));
            signature=JSON.stringify(headers.map(headerKey));
            let saved=null;
            if(usePreset) try {saved=JSON.parse(localStorage.getItem(presetKey)||'{}')[signature];}catch(_){}
            const used=new Set();
            const tr=el('tr','',table);tr.style.cssText='background:#e1ecdf;color:#315d32;';
            for(const t of ['Source column','Map to holder field','Sample values (first 3 nonblank)']){const th=el('th',t,tr);th.style.cssText='padding:8px;text-align:left;';}
            headers.forEach((name,i)=>{
                const r=el('tr','',table);r.style.cssText=`background:${i%2?'#f5f7f4':'white'};border-bottom:1px solid #d9e0d8;`;
                const cell=t=>{const c=el('td',t,r);c.style.cssText='padding:7px;overflow-wrap:anywhere;vertical-align:top;';return c;};
                cell(`${i+1}. ${name||'(blank header)'}`);
                const select=el('select','',cell(''));select.style.width='100%';
                el('option','Ignore',select).value='';
                for(const [key,aliases] of Object.entries(IMPORT_FIELDS))el('option',aliases[0],select).value=key;
                const auto=Object.keys(IMPORT_FIELDS).find(k=>IMPORT_FIELDS[k].some(a=>headerKey(a)===headerKey(name)));
                const preferred=Array.isArray(saved)?saved[i]:auto;
                if(preferred && Object.hasOwn(IMPORT_FIELDS,preferred)&&(preferred==='email'||!used.has(preferred))){select.value=preferred;used.add(preferred);}
                selects.push(select);
                cell(matrix.slice(h+1).map(row=>clean(row[i])).filter(Boolean).slice(0,3).map(v=>v.slice(0,250)).join(' | '));
            });
            info.style.color='#315d32';info.textContent=`${filename} — ${matrix.length-h-1} rows after header. Review mapping and samples.${loaded.notice?'\n'+loaded.notice:''}`;
            next.disabled=false;
        }
        function loadSheet(){matrix=null;next.disabled=true;try{matrix=loaded.read(sheet.value);header.max=String(Math.max(1,matrix.length-1));header.value='1';render();}catch(e){table.replaceChildren();showError(e);}}
        async function choose(file){
            if(!file||reading)return;reading=true;next.disabled=true;table.replaceChildren();matrix=null;loaded=null;tools.hidden=true;
            info.textContent='Reading file locally…';
            try{assertEditor(ctx);loaded=await loadHolderFile(file,ctx);if(importPanel!==overlay)return;filename=file.name;sheet.replaceChildren();for(const name of loaded.sheets)el('option',name,sheet).value=name;tools.hidden=false;loadSheet();}catch(e){showError(e);}finally{reading=false;}
        }
        browse.onclick=()=>fileInput.click();fileInput.onchange=()=>{const f=fileInput.files[0];fileInput.value='';choose(f);};
        drop.ondragover=e=>{e.preventDefault();drop.style.background='#dfedda';};drop.ondragleave=()=>drop.style.background='#f5f8f3';drop.ondrop=e=>{e.preventDefault();drop.style.background='#f5f8f3';if(e.dataTransfer.files.length!==1){showError(Error('Drop one file at a time.'));return;}choose(e.dataTransfer.files[0]);};
        sheet.onchange=loadSheet;header.onchange=()=>{try{render();}catch(e){showError(e);}};reset.onclick=()=>{try{render(false);}catch(e){showError(e);}};cancel.onclick=close;
        template.onclick=()=>{try{if(typeof XLSX==='undefined')throw Error('Excel library unavailable.');const book=XLSX.utils.book_new();const ws=XLSX.utils.aoa_to_sheet([Object.keys(FIELD_MAP).map(k=>IMPORT_FIELDS[k][0])]);ws['!cols']=[{wch:35},{wch:32},{wch:22},{wch:22},{wch:10},{wch:12},{wch:35},{wch:55}];for(let i=2;i<=101;i++)ws['F'+i]={t:'s',v:'',z:'@'};ws['!ref']='A1:H101';XLSX.utils.book_append_sheet(book,ws,'Certificate Holders');XLSX.writeFile(book,'MCI_Certificate_Holder_Import_Template.xlsx');}catch(e){showError(e);}};
        next.onclick=async()=>{try{
            assertEditor(ctx);const mapping=selects.map(s=>s.value);const source=mappedHolderSource(matrix,Number(header.value)-1,mapping,ctx,{label:filename+' / '+sheet.value,insured:loaded.insured});
            if(remember.checked)try{const presets=JSON.parse(localStorage.getItem(presetKey)||'{}');presets[signature]=mapping;localStorage.setItem(presetKey,JSON.stringify(presets));}catch(_){}
            if(loaded.notice&&!window.confirm(loaded.notice+' Continue to review?'))return;
            close();await showImport(ctx,source);
        }catch(e){if(importPanel===overlay)showError(e);else notify(e.message,true);}};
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
        if (insured) el('p', `Source insured: ${insured} | ACORD insured: ${actualInsured || 'Unavailable'}${customerName ? ' | QQ customer: '+customerName : ''}${insuredMismatch ? ' — NAME REVIEW REQUIRED' : ' — Match'}`).style.color = insuredMismatch ? '#a66a00' : '#287b35';
        el('p', 'Expand a holder to compare fields. Click imported values to select or undo; double-click to edit. QQ information is kept by default. Repeated source rows with the same name/address require review; combine intended email recipients in the source or edit the chosen record. Policy coverage and insurance indicators are not imported.');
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
            policies.textContent='Only holder details are staged; policy coverage and indicators are unchanged.';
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
                if (insuredMismatch) warnings.push(`Confirm correct customer: source insured ${insured}; QQ insured ${actualInsured || 'Unavailable'}; QQ customer ${customerName || 'Unavailable'}.`);
                if (edits.some(e=>e.replacement.remarks!==e.original.remarks) || chosen.some(r=>r.remarks)) warnings.push('Review imported special conditions. Policy coverage and endorsement indicators are not changed.');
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
            try { openUniversalImporter(ctx); } catch(e) { notify(e.message,true); }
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
        const ctx = context();
        if (busy || !ctx || ctx.policyId) return;
        const bounds = button.getBoundingClientRect();
        const menu = document.createElement('div');
        menu.setAttribute('role', 'group');
        menu.setAttribute('aria-label', 'Export format');
        menu.style.cssText = `position:fixed;z-index:2147483645;left:${Math.max(4, Math.min(bounds.left, innerWidth - 150))}px;top:${bounds.bottom + 4}px;min-width:140px;padding:4px;background:white;border:1px solid #aab5a8;border-radius:4px;box-shadow:0 3px 12px #0004;`;
        for (const format of ['review', 'csv', 'json']) {
            const item = document.createElement('button');
            item.type = 'button';
            item.textContent = format === 'review' ? 'Review / Create PDF' : format === 'json' ? 'Export for Customer Search' : 'Export CSV (.csv)';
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
        const mode = ctx.policyId ? 'policy' : 'customer';
        const label = ctx.policyId ? 'Go to Customer ACORD' : 'Export List ▾';
        if (old && old.parentElement === ctx.toolbar && old.dataset.mciMode === mode) {
            if (old.disabled !== busy) old.disabled = busy;
            if (!busy && old.textContent !== label) old.textContent = label;
            alignExportButton(ctx.toolbar, old);
            return;
        }
        closeExportMenu();
        old?.remove();
        const button = document.createElement('button');
        button.id = BUTTON_ID;
        button.type = 'button';
        button.dataset.mciMode = mode;
        button.textContent = label;
        button.title = ctx.policyId ? 'Open the customer ACORD tab to export all master certificates' : 'Review certificate holders, export CSV, or export all customer masters for Customer Search';
        button.setAttribute('aria-expanded', 'false');
        button.style.cssText = 'position:absolute;top:50%;left:8px;transform:translateY(-50%);display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;height:24px;min-height:0;margin:0;padding:0 9px;background:#438b32;color:#fff;border:1px solid #367526;border-radius:3px;font:600 12px/16px Arial;cursor:pointer;white-space:nowrap;overflow:hidden;';
        button.disabled = busy;
        button.addEventListener('mouseenter', () => { if (!button.disabled) button.style.background = '#367526'; });
        button.addEventListener('mouseleave', () => { button.style.background = '#438b32'; });
        button.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            const current = context();
            if (!current || busy) return;
            if (current.policyId) goToCustomerAcord(current);
            else showExportMenu(button);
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
