
(function () {
  "use strict";
  const panel = document.getElementById("tabDue");
  const picker = document.getElementById("quickReportDate");
  const grid = document.getElementById("quickReportGrid");
  const totals = document.getElementById("quickReportTotals");
  let userSelectedDate = false, lastData = "", lastSelected = "", reportPage = 0;
  const pager=document.getElementById("quickReportPager"), prev=document.getElementById("quickReportPrev"), next=document.getElementById("quickReportNext"), pageLabel=document.getElementById("quickReportPageLabel");
  const searchInput = document.getElementById("staffReportSearchInput");
  const searchResults = document.getElementById("staffReportSearchResults");
  function reportTypeLabel(type) { return type==="agent" ? "ASSOCIATE" : type==="bank" ? "BANK" : type==="bgl" ? "BGL" : type==="expense" ? "EXPENSES" : "ENTRY"; }
  function reportAmount(entry) {
    if (entry.type==="bank") return "₹"+(Number(entry.amount)||0).toLocaleString("en-IN");
    if (entry.type==="bgl") return "₹"+(Number(entry.bglAmount)||0).toLocaleString("en-IN");
    if (entry.type==="expense") return "₹"+(Number(entry.total)||Number(entry.expenses)||0).toLocaleString("en-IN");
    return "";
  }
  function searchMatches(entry, query) {
    if (!query) return true;
    const type=reportTypeLabel(entry.type).toLowerCase();
    const searchable=[
      type,
      entry.type==="agent" ? String(entry.agentName||"").toLowerCase() : "",
      entry.type==="bank" ? String(entry.bankName||entry.bank||"").toLowerCase() : "",
      entry.type==="bank" ? String(entry.branchName||entry.branch||"").toLowerCase() : ""
    ];
    return searchable.some(value=>value.includes(query));
  }
  function renderSearchRows(rows) {
    searchResults.replaceChildren();
    const limited=rows.slice(0,20);
    if (!limited.length) { const empty=document.createElement("div"); empty.className="quick-report-empty"; empty.textContent="No matching entries."; searchResults.appendChild(empty); return; }
    limited.forEach((entry,index)=>{
      const rejected=String(entry.status||"").toLowerCase()==="rejected"||String(entry.status||"").toLowerCase()==="reject";
      const row=document.createElement("div"); row.className="staff-report-result-row"; row.tabIndex=0; row.setAttribute("role","button");
      const bar=document.createElement("span"); bar.className="staff-report-status-bar "+(rejected?"is-rejected":"is-executed"); bar.setAttribute("aria-hidden","true");
      const text=document.createElement("div"); text.className="staff-report-result-text";
      const line1=document.createElement("strong");
      const customer=entry.customerName||reportTypeLabel(entry.type);
      const work=(entry.workDetails||[]).join(", ")||reportTypeLabel(entry.type);
      line1.textContent=(index+1)+". "+customer+" - "+work;
      const line2=document.createElement("small");
      const owner=entry.type==="agent"?(entry.agentName||"Associate"):reportTypeLabel(entry.type);
      line2.textContent=owner+" - EDIT";
      text.append(line1,line2); row.append(bar,text);
      const openEdit=()=>{if(window.asEditEntryRecord) window.asEditEntryRecord(entry.id);};
      row.addEventListener("click",openEdit); row.addEventListener("keydown",event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();openEdit();}});
      searchResults.appendChild(row);
    });
  }
  function localDate() {
    const d = new Date();
    return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
  }
  function reportEntryDateKey(entry) {
    const raw=String(entry && (entry.dateKey||entry.date||entry.entryDate)||"").trim();
    const iso=raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if(iso) return iso[1]+"-"+iso[2]+"-"+iso[3];
    const indian=raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if(indian) return indian[3]+"-"+indian[2].padStart(2,"0")+"-"+indian[1].padStart(2,"0");
    const timestamp=String(entry && (entry.timestamp||entry.createdAt)||"").slice(0,10);
    return /^\d{4}-\d{2}-\d{2}$/.test(timestamp)?timestamp:"";
  }
  function records() {
    try {
      const data=JSON.parse(localStorage.getItem("as_entries")||"[]");
      if (!Array.isArray(data)) return [];
      const now=new Date(); now.setHours(0,0,0,0);
      const start=new Date(now); start.setDate(start.getDate()-6);
      const min=start.getFullYear()+"-"+String(start.getMonth()+1).padStart(2,"0")+"-"+String(start.getDate()).padStart(2,"0");
      const max=localDate();
      return data.filter(e=>e&&typeof e==="object").map(e=>({...e,dateKey:reportEntryDateKey(e)})).filter(e=>/^\d{4}-\d{2}-\d{2}$/.test(e.dateKey)&&e.dateKey>=min&&e.dateKey<=max);
    } catch (_) { return []; }
  }
  function latestDate(all) {
    return all.map(e=>String(e.dateKey||"")).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d)).sort().pop()||localDate();
  }
  function countText(n) { return String(n).padStart(2,"0"); }
  function resizePanel() {
    if (panel.classList.contains("hidden")) return;
    const nav=document.getElementById("bottomNav"), bounds=panel.getBoundingClientRect();
    const bottom=nav&&!nav.classList.contains("hidden")?nav.getBoundingClientRect().top:window.innerHeight;
    const available=Math.max(0,Math.floor(Math.min(bottom,window.innerHeight)-bounds.top-8)); panel.style.setProperty("height",available+"px","important"); panel.style.setProperty("max-height",available+"px","important");
  }
  function render(force) {
    if(panel.classList.contains("hidden")) return;
    const raw=localStorage.getItem("as_entries")||"[]", all=records();
    picker.max=localDate();
    const shiftDate=(key,n)=>{const d=new Date(key+"T12:00:00");d.setDate(d.getDate()+n);return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");};
    const todayWeekday=new Date(picker.max+"T12:00:00").getDay();
    picker.min=shiftDate(picker.max,-((todayWeekday+6)%7));
    const availableDates=[...new Set(all.map(e=>String(e.dateKey||"")).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d)&&d>=picker.min&&d<=picker.max))].sort();
    if(!userSelectedDate || !availableDates.includes(picker.value)) picker.value=availableDates.at(-1)||picker.max;
    const date=picker.value||localDate();
    resizePanel();
    if(!force&&raw===lastData&&date===lastSelected) return;
    if(lastSelected!==date) reportPage=0;
    lastData=raw; lastSelected=date;
    const query=String(searchInput?.value||"").trim().toLowerCase();
    const searching=Boolean(query);
    const activeDate=date;
    if(searching && picker.value!==activeDate) picker.value=activeDate;
    const day=all.filter(e=>String(e.dateKey||"")===activeDate);
    const filtered=day.filter(entry=>searchMatches(entry,query));
    if(searchResults){
      searchResults.classList.toggle("hidden",!searching);
      grid.classList.toggle("hidden",searching);
      if(searching) renderSearchRows(filtered);
    }
    const editHost=document.getElementById("staffLastDayEditList");
    if(editHost){
      const editable=day.slice().sort((a,b)=>new Date(b.timestamp||b.dateKey)-new Date(a.timestamp||a.dateKey));
      editHost.replaceChildren();
      if(!editable.length){
        const empty=document.createElement("div"); empty.className="quick-report-empty"; empty.textContent="No entries for this date."; editHost.appendChild(empty);
      } else editable.forEach((entry,index)=>{
        const row=document.createElement("div"); row.className="staff-edit-row";
        const text=document.createElement("span"); text.className="staff-edit-text";
        const type=String(entry.type||"").toUpperCase();
        text.textContent=(index+1)+". "+type+" · "+(entry.customerName||entry.agentName||"Entry");
        const button=document.createElement("button"); button.type="button"; button.className="staff-edit-btn"; button.textContent="EDIT";
        button.addEventListener("click",(event)=>{event.preventDefault();event.stopPropagation();if(window.asEditEntryRecord) window.asEditEntryRecord(entry.id);});
        row.append(text,button); editHost.appendChild(row);
      });
    }
    const agents=day.filter(e=>e.type==="agent");
    const rejected=agents.filter(e=>String(e.status||"").toLowerCase()==="rejected").length;
    const associateEntries=agents.length-rejected;
    const counts=[["EXECUTED ENTRY",associateEntries],["REJECT ENTRY",rejected],["TOTAL ENTRY",agents.length]];
    totals.replaceChildren(...counts.map(([label,n])=>{let x=document.createElement("span");if(label==="REJECT ENTRY")x.className="rej";x.textContent=label+" "+countText(n);return x;}));
    const shortLabels=["EXE","REJ","TOT"];
    Array.from(totals.children).forEach((el,i)=>{if(shortLabels[i])el.textContent=shortLabels[i]+" "+el.textContent.trim().split(/\s+/).pop();});
    const nav=document.createElement("div");nav.className="report-date-nav";
    const dateText=document.createElement("strong");dateText.textContent=date.split("-").reverse().join("-");
    const makeDateButton=(n,label)=>{const button=document.createElement("button");button.type="button";button.textContent=label;button.setAttribute("aria-label",n<0?"Previous date":"Next date");const target=availableDates[availableDates.indexOf(date)+n];button.disabled=!target||!availableDates.includes(date);button.onclick=()=>{if(!target||!availableDates.includes(date))return;userSelectedDate=true;picker.value=target;reportPage=0;render(true);};return button;};
    nav.append(makeDateButton(-1,"PREV"),dateText,makeDateButton(1,"NEXT"));totals.append(nav);

    const groups=new Map();
    agents.forEach(e=>{const name=String(e.agentName||"").trim();if(!name)return;const key=name.toLocaleLowerCase();if(!groups.has(key))groups.set(key,{name,entries:[]});groups.get(key).entries.push(e);});
    const items=Array.from(groups.values()).sort((a,b)=>a.name.localeCompare(b.name));
    grid.replaceChildren();
    const pageSize=window.innerHeight<=680?10:12, pages=Math.max(1,Math.ceil(items.length/pageSize));
    reportPage=Math.min(reportPage,pages-1); const shown=items.slice(reportPage*pageSize,(reportPage+1)*pageSize);
    pager.hidden=pages<=1; prev.disabled=reportPage===0; next.disabled=reportPage>=pages-1; pageLabel.textContent=(reportPage+1)+" / "+pages;
    const banks=day.filter(e=>e.type==="bank");
    const showBank=true, showBgl=true, bglWide=(shown.length+1)%2===0;
    const cardCount=shown.length+1+Number(showBgl);
    grid.style.gridTemplateColumns="repeat(2,minmax(0,1fr))";
    grid.style.gridTemplateRows=bglWide?"repeat("+Math.max(1,(shown.length+1)/2)+", minmax(0, 1fr)) clamp(28px, 5dvh, 42px)":"repeat("+Math.max(1,Math.ceil(cardCount/2))+", minmax(0, 1fr))";
    shown.forEach((item,localIndex)=>{const index=reportPage*pageSize+localIndex;
      const bad=item.entries.filter(e=>String(e.status||"").toLowerCase()==="rejected").length;
      const button=document.createElement("button");button.type="button";button.className="quick-report-card pearl-report"+(bad?" pearl-rejected":"");button.setAttribute("aria-label",item.name+", Total "+item.entries.length+", Executed "+(item.entries.length-bad)+", Rejected "+bad+". Open details");
      const serial=document.createElement("span");serial.className="pearl-serial";serial.textContent=countText(index+1)+".";serial.setAttribute("aria-hidden","true");
      const title=document.createElement("span");title.className="pearl-name";title.textContent=item.name;
      title.style.setProperty("--associate-ink", "hsl(" + Math.round((index * 137.508) % 360) + " 88% 31%)");
      const info=document.createElement("span");info.className="pearl-counts";
      [["qt",countText(item.entries.length)],["qr",countText(bad)],["qe",countText(item.entries.length-bad)]].forEach(([cl,text])=>{const v=document.createElement("span");v.className="pearl-value "+cl;v.dataset.label=({qt:"Tot.",qr:"Rej.",qe:"Exe."})[cl];v.textContent=text;v.setAttribute("aria-hidden","true");info.appendChild(v);});
      button.append(serial,title,info);button.dataset.detailName=item.name;button.addEventListener("click",e=>{e.preventDefault();e.stopPropagation();openAssociateDetails(item,date);});grid.appendChild(button);
    });
    if(showBank){const card=document.createElement("div");card.className="quick-report-card quick-bank-card pearl-report";const title=document.createElement("span");title.className="pearl-name";title.textContent="BANK";title.style.setProperty("--associate-ink","#075dc4");const info=document.createElement("span");info.className="pearl-counts";const amount=banks.reduce((sum,e)=>sum+(Number(e.amount)||0),0);for(const [label,value,cl] of [["Tot.",banks.length,"qt"],["Amt.","₹"+amount.toLocaleString("en-IN",{maximumFractionDigits:2}),"qe"]]){const v=document.createElement("span");v.className="pearl-value "+cl;v.dataset.label=label;v.textContent=value;info.appendChild(v);}card.append(title,info);card.addEventListener("click",()=>openAssociateDetails({name:"BANK"},date,true));grid.appendChild(card);}
    if(showBgl){
      const rows=day.filter(e=>e.type==="bgl");
      const card=document.createElement("div");card.className="quick-report-card quick-bgl-card pearl-report"+(bglWide?" bgl-wide":"");
      const title=document.createElement("span");title.className="pearl-name";title.textContent=bglWide?"BGL":"BGL & EXP";
      const info=document.createElement("span");info.className="pearl-counts";
      for(const [label,key] of [["AMT","bglAmount"],["DEP","bglDeposit"],["EXP","expense"]]){
        const cell=document.createElement("span");cell.className="pearl-value "+({AMT:"qt",DEP:"qe",EXP:"qr"})[label];cell.dataset.label=label[0]+label.slice(1).toLowerCase()+".";
        cell.textContent="₹"+(key==="expense"?day.filter(e=>e.type==="expense").reduce((sum,e)=>sum+(Number(e.total)||Number(e.expenses)||0),0):rows.reduce((sum,e)=>sum+(Number(e[key])||0),0)).toLocaleString("en-IN",{maximumFractionDigits:2});info.appendChild(cell);
      }
      card.append(title,info);grid.appendChild(card);
    }
  }
  function openAssociateDetails(item,date,isBank=false) {
    const old=document.getElementById("asAssociateDetails");if(old)old.remove();
    const host=document.createElement("section");host.id="asAssociateDetails";host.setAttribute("aria-label",item.name+" details");
    const make=(tag,txt,cls)=>{const e=document.createElement(tag);e.textContent=txt;if(cls)e.className=cls;return e;};
    const back=make("button","‹ BACK","ad-back");back.onclick=()=>host.remove();
    const title=make("h2",item.name,"ad-title"), day=make("div",date,"ad-date"), stats=make("div","","ad-stats"), list=make("div","","ad-list"), actions=make("div","","ad-actions");
    const edit=make("button","EDIT ENTRY"), share=make("button","SHARE REPORT");let editing=false;
    const refresh=()=>{const rows=records().filter(e=>e.dateKey===date&&(isBank?e.type==="bank":e.type==="agent"&&String(e.agentName||"").trim().toLowerCase()===item.name.trim().toLowerCase()));const bad=rows.filter(e=>/^reject/i.test(e.status||"")).length;
      stats.replaceChildren(...(isBank?[["TOTAL",rows.length],["AMOUNT","₹"+rows.reduce((a,e)=>a+(Number(e.amount)||0),0)]]:[["TOTAL",rows.length],["REJECT",bad],["EXECUTED",rows.length-bad]]).map(([k,v])=>make("span",k+" "+v)));
      list.replaceChildren();const half=Math.ceil(rows.length/2);for(const part of [rows.slice(0,half),rows.slice(half)]){const col=make("div","","ad-col");part.forEach(e=>{const row=make("div","","ad-row");const name=make("span",String(rows.indexOf(e)+1).padStart(2,"0")+". "+(e.customerName||"—"),/^reject/i.test(e.status||"")?"ad-red":"ad-green");row.append(name);if(editing){const b=make("button","EDIT");b.onclick=()=>window.asEditEntryRecord?.(e.id);row.append(b);}col.append(row);});list.append(col);}
    };
    edit.onclick=()=>{editing=!editing;edit.textContent=editing?"CLOSE EDIT":"EDIT ENTRY";refresh();};share.onclick=()=>shareReport(item,date);actions.append(edit);if(!isBank)actions.append(share);host.append(back,title,day,stats,list,actions);document.body.append(host);const bounds=panel.getBoundingClientRect();host.style.top=bounds.top+"px";host.style.bottom=Math.max(0,innerHeight-bounds.bottom)+"px";refresh();
    // The detail overlay observes actual edits, not a 600ms full-data poll.
    let lastDetailRows=localStorage.getItem("as_entries")||"";
    const watcher=new MutationObserver(()=>{if(panel.classList.contains("hidden"))closeDetail();});
    const closeDetail=()=>{
      watcher.disconnect();
      window.removeEventListener("as:records-changed",updateDetail);
      window.removeEventListener("storage",updateDetail);
      host.remove();
    };
    const updateDetail=()=>{
      if(!host.isConnected||panel.classList.contains("hidden")){closeDetail();return;}
      const rows=localStorage.getItem("as_entries")||"";
      if(rows===lastDetailRows)return;
      lastDetailRows=rows;
      refresh();
    };
    watcher.observe(panel,{attributes:true,attributeFilter:["class"]});
    window.addEventListener("as:records-changed",updateDetail);
    window.addEventListener("storage",updateDetail);
    back.onclick=closeDetail;
  }
  async function shareReport(item,date) {
    if (typeof window.shareQuickAssociateReport !== "function") {
      alert("Report is loading. Please refresh the app and try again.");
      return;
    }
    await window.shareQuickAssociateReport(item.name, date);
  }
  document.addEventListener("click",e=>{const card=e.target.closest?.("#quickReportGrid .quick-report-card:not(.quick-bgl-card)");if(!card)return;e.preventDefault();e.stopImmediatePropagation();openAssociateDetails({name:card.dataset.detailName||"BANK"},picker.value,card.classList.contains("quick-bank-card"));},true);
  picker.addEventListener("change",()=>{userSelectedDate=true;render(true);});
  searchInput?.addEventListener("input",()=>render(true));
  prev.addEventListener("click",()=>{reportPage=Math.max(0,reportPage-1);render(true);}); next.addEventListener("click",()=>{reportPage++;render(true);});
  // Match index.html: avoid blocking navigation with a forced full cloud reload.
  let reportPaintQueued=false, reportPaintNeedsForce=false;
  const queueReportPaint=(force=true)=>{
    if(panel.classList.contains("hidden"))return;
    reportPaintNeedsForce=reportPaintNeedsForce||force;
    if(reportPaintQueued)return;
    reportPaintQueued=true;
    requestAnimationFrame(()=>window.setTimeout(()=>{
      reportPaintQueued=false;
      const shouldForce=reportPaintNeedsForce;
      reportPaintNeedsForce=false;
      if(!document.hidden&&!panel.classList.contains("hidden"))render(shouldForce);
    },0));
  };
  new MutationObserver(()=>queueReportPaint(true)).observe(panel,{attributes:true,attributeFilter:["class"]});
  window.addEventListener("as:records-changed",()=>queueReportPaint(true));
  window.addEventListener("resize",()=>queueReportPaint(true));
  window.setInterval(()=>{if(!document.hidden&&!panel.classList.contains("hidden"))queueReportPaint(false);},15000);
})();
