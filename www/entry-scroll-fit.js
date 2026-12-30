(() => {
  const entry = document.getElementById("tabEntry");
  const main = document.getElementById("mainApp");
  const nav = document.getElementById("bottomNav");
  if (!entry || !main || !nav) return;
  const root = document.documentElement;
  const editable = 'input:not([type="file"]):not([type="hidden"]):not([type="button"]):not([type="submit"]),textarea,select';
  const style = document.createElement("style");
  style.textContent = `
  @media(max-width:700px){
    html body #mainApp#mainApp #tabEntry#tabEntry #entryTypePicker:has(~ .entry-form:not(.hidden)) .entry-type-card{
      min-height:40px!important;height:40px!important;flex-direction:row!important;gap:3px!important;padding:2px!important;
    }
    html body #mainApp#mainApp #tabEntry#tabEntry .entry-type-card .entry-type-icon{width:22px!important;height:22px!important;flex:0 0 22px!important}
    html body #mainApp#mainApp #tabEntry#tabEntry .entry-type-card .entry-type-icon svg{width:16px!important;height:16px!important}
    html body #mainApp#mainApp #tabEntry#tabEntry .entry-type-card .entry-type-name{font-size:11px!important}
    html:not(.entry-keyboard-open) body #mainApp#mainApp:has(#tabEntry:not(.hidden)){overflow-y:hidden!important}

    html body #mainApp#mainApp #tabEntry#tabEntry > .entry-form:not(.hidden){
      min-height:0!important;height:auto!important;padding:8px!important;gap:5px!important;
    }
    html body #mainApp#mainApp #tabEntry#tabEntry > .entry-form:not(.hidden) > .form-title{margin:0!important;padding-bottom:4px!important}
    html body #mainApp#mainApp #tabEntry#tabEntry > .entry-form:not(.hidden) > :is(#submitAgentEntryBtn,#submitBankEntryBtn,#submitBglEntryBtn,#submitExpenseEntryBtn){
      height:42px!important;min-height:42px!important;max-height:42px!important;
    }
    /* On unusually short phones reserve space for the read-only seven-row
       table while keeping the entry form and Save controls usable. */
    html.entry-recent-compact:not(.entry-keyboard-open) body #mainApp#mainApp #tabEntry#tabEntry:not(.hidden){gap:3px!important}
    html.entry-recent-compact:not(.entry-keyboard-open) body #mainApp#mainApp #tabEntry#tabEntry > .entry-form:not(.hidden){padding:5px!important;gap:3px!important}
    html.entry-recent-compact:not(.entry-keyboard-open) body #mainApp#mainApp #tabEntry#tabEntry .entry-form .form-group{margin:0!important;gap:2px!important;padding:0!important}
    html.entry-recent-compact:not(.entry-keyboard-open) body #mainApp#mainApp #tabEntry#tabEntry .entry-form :is(input:not([type=file]),select){height:29px!important;min-height:26px!important;max-height:32px!important;padding:3px 5px!important}
    html.entry-recent-compact:not(.entry-keyboard-open) body #mainApp#mainApp #tabEntry#tabEntry .entry-form label{font-size:10px!important;line-height:1.1!important;margin:0!important}
    html.entry-recent-compact:not(.entry-keyboard-open) body #mainApp#mainApp #tabEntry#tabEntry .entry-form :is(.chip-btn,.status-btn,.bgl-slip-picker){height:30px!important;min-height:28px!important;max-height:32px!important;padding:2px!important}
    html.entry-recent-compact:not(.entry-keyboard-open) body #mainApp#mainApp #tabEntry#tabEntry > .entry-form:not(.hidden) > :is(#submitAgentEntryBtn,#submitBankEntryBtn,#submitBglEntryBtn,#submitExpenseEntryBtn){height:36px!important;min-height:36px!important;max-height:36px!important}
    html.entry-recent-compact:not(.entry-keyboard-open) body #mainApp#mainApp #tabEntry#tabEntry #formExpenseEntry .expense-category-grid{gap:3px!important}
    html.entry-recent-compact:not(.entry-keyboard-open) body #mainApp#mainApp #tabEntry#tabEntry #formExpenseEntry :is(.expense-amount-row,.expense-total-row){min-height:46px!important;gap:2px!important;padding:3px!important}
    html.entry-recent-compact:not(.entry-keyboard-open) body #mainApp#mainApp #tabEntry#tabEntry #formExpenseEntry .expense-input-wrap{height:28px!important;padding:0 3px!important}
    html.entry-recent-compact:not(.entry-keyboard-open) body #mainApp#mainApp #tabEntry#tabEntry #formExpenseEntry .expense-category-icon{width:18px!important;height:18px!important}
    html.entry-recent-compact:not(.entry-keyboard-open) body #mainApp#mainApp #tabEntry#tabEntry #formExpenseEntry .expense-form-hint{display:none!important}
    html.entry-recent-compact:not(.entry-keyboard-open) body #mainApp#mainApp #tabEntry#tabEntry .entry-form .form-title{padding-bottom:2px!important}
    html.entry-keyboard-open body #mainApp#mainApp:has(#tabEntry:not(.hidden)){padding-bottom:62px!important;scroll-padding-bottom:62px!important}
    html.entry-keyboard-open body #mainApp#mainApp #tabEntry#tabEntry > .entry-form:not(.hidden) > :is(#submitAgentEntryBtn,#submitBankEntryBtn,#submitBglEntryBtn,#submitExpenseEntryBtn){
      position:fixed!important;top:var(--entry-save-top)!important;left:var(--entry-save-left)!important;width:var(--entry-save-width)!important;
      bottom:auto!important;right:auto!important;margin:0!important;z-index:1000!important;transform:none!important;
    }

    html body #mainApp#mainApp #tabEntry#tabEntry #entryTypePicker .entry-type-grid{display:grid!important;grid-template-columns:repeat(4,minmax(0,1fr))!important;gap:5px!important}
    html body #mainApp#mainApp #tabEntry#tabEntry #entryTypePicker .entry-type-card{
      --p:#8b5cf6;--pale:#e9d5ff;--edge:#c4b5fd;--ink:#60328d;--deep:#581c87;--light:#d8b4fe;
      position:relative!important;display:flex!important;flex-direction:row!important;align-items:center!important;justify-content:center!important;
      width:100%!important;min-width:0!important;height:40px!important;min-height:40px!important;max-height:40px!important;
      padding:2px 3px!important;gap:3px!important;border-radius:11px!important;border:1px solid var(--edge)!important;
      background:linear-gradient(155deg,#fff,var(--pale) 48%,var(--edge))!important;color:var(--ink)!important;
      box-shadow:inset 0 2px 2px #fff,0 3px 5px color-mix(in srgb,var(--p) 22%,transparent)!important;overflow:hidden!important;
    }
    html body #mainApp#mainApp #tabEntry#tabEntry #entryTypePicker .entry-type-card[data-entry-type=bank]{--p:#0891b2;--pale:#cffafe;--edge:#a5dce9;--ink:#185c73;--deep:#155e75;--light:#67e8f9}
    html body #mainApp#mainApp #tabEntry#tabEntry #entryTypePicker .entry-type-card[data-entry-type=bgl]{--p:#d97706;--pale:#fef3c7;--edge:#edce94;--ink:#895315;--deep:#92400e;--light:#fde68a}
    html body #mainApp#mainApp #tabEntry#tabEntry #entryTypePicker .entry-type-card[data-entry-type=expense]{--p:#db2777;--pale:#fce7f3;--edge:#edb5d0;--ink:#94335f;--deep:#9d174d;--light:#fda4af}
    html body #mainApp#mainApp #tabEntry#tabEntry #entryTypePicker .entry-type-card .entry-type-icon{display:grid!important;place-items:center!important;position:static!important;width:20px!important;height:20px!important;min-width:0!important;flex:0 0 20px!important;padding:0!important;margin:0!important;border:0!important;border-radius:50%!important;background:color-mix(in srgb,var(--p) 15%,transparent)!important;box-shadow:none!important;color:inherit!important}
    html body #mainApp#mainApp #tabEntry#tabEntry #entryTypePicker .entry-type-card .entry-type-icon svg{width:15px!important;height:15px!important;stroke:currentColor!important;fill:none!important}
    html body #mainApp#mainApp #tabEntry#tabEntry #entryTypePicker .entry-type-card .entry-type-name{display:block!important;position:static!important;min-width:0!important;width:auto!important;margin:0!important;padding:0!important;font-size:10px!important;font-weight:800!important;line-height:1!important;text-transform:uppercase!important;color:inherit!important;white-space:nowrap!important}
    html body #mainApp#mainApp #tabEntry#tabEntry #entryTypePicker .entry-type-card :is(.entry-type-note,.entry-type-arrow){display:none!important}
    html body #mainApp#mainApp #tabEntry#tabEntry:has(#formAgentEntry:not(.hidden)) [data-entry-type=agent],
    html body #mainApp#mainApp #tabEntry#tabEntry:has(#formBankEntry:not(.hidden)) [data-entry-type=bank],
    html body #mainApp#mainApp #tabEntry#tabEntry:has(#formBglEntry:not(.hidden)) [data-entry-type=bgl],
    html body #mainApp#mainApp #tabEntry#tabEntry:has(#formExpenseEntry:not(.hidden)) [data-entry-type=expense]{
      background:linear-gradient(155deg,var(--light),var(--p) 43%,var(--deep))!important;color:white!important;border-color:white!important;
      box-shadow:inset 0 2px 3px #ffffffb0,0 3px 7px var(--p)!important;
    }
  }`;
  document.head.appendChild(style);
  function setVar(name,value){if(root.style.getPropertyValue(name)!==value)root.style.setProperty(name,value);}
  let queued = false;
  let wasVisible = false;
  let lastFullHeight = window.visualViewport?.height || window.innerHeight;
  let measuredHeight = "";
  function revealField(field, viewport) {
    const viewTop = viewport?.offsetTop || 0;
    const viewBottom = viewTop + (viewport?.height || window.innerHeight);
    const mainRect = main.getBoundingClientRect(), r = field.getBoundingClientRect();
    const top = Math.max(mainRect.top, viewTop) + 8;
    const bottom = Math.min(mainRect.bottom, viewBottom) - 62;
    if (bottom <= top || !r.height) return;
    let targetBottom = r.bottom;
    if (field.id === "agentNameInput") {
      const choices = document.getElementById("agentNameSuggestions");
      if (choices && !choices.classList.contains("hidden") && choices.getClientRects().length) {
        const extra = Math.min(64, Math.max(0, choices.getBoundingClientRect().bottom - r.bottom));
        targetBottom += Math.min(extra, Math.max(0,bottom-top-r.height-4));
      }
    }
    let shift = targetBottom > bottom + 1 ? targetBottom - bottom : r.top < top - 1 ? r.top - top : 0;
    // If the suggestion cannot fit, prioritise seeing the input itself.
    if (shift > 0 && r.top-shift < top) shift = Math.max(r.bottom-bottom, r.top-top, 0);
    if (Math.abs(shift)>1) main.scrollTop += shift;
  }
  function update() {
    queued = false;
    const visible = !main.classList.contains("hidden") && !entry.classList.contains("hidden") && entry.getClientRects().length > 0;
    if (visible && !wasVisible) main.scrollTop = 0;
    wasVisible = visible;
    const field = document.activeElement;
    const editing = visible && entry.contains(field) && !!field?.matches?.(editable) && field.getClientRects().length > 0;
    const viewport = window.visualViewport;
    const height = viewport?.height || window.innerHeight;
    const mobile = window.matchMedia("(max-width:700px)").matches;
    const keyboard = mobile && visible && (editing || root.classList.contains("entry-keyboard-open")) && (document.body.classList.contains("keyboard-open") || height < Math.max(window.innerHeight,lastFullHeight) - 80);
    if (!editing && !document.body.classList.contains("keyboard-open")) lastFullHeight = height;
    const nextHeight = keyboard ? Math.max(100, Math.floor(height + (viewport?.offsetTop || 0)))+"px" : "";
    if (nextHeight !== measuredHeight) {
      measuredHeight = nextHeight;
      if (nextHeight) root.style.setProperty("--entry-visible-height",nextHeight);
      else root.style.removeProperty("--entry-visible-height");
    }
    root.classList.toggle("entry-keyboard-open",keyboard);
    root.classList.toggle("entry-recent-compact",mobile&&visible&&!keyboard&&main.clientHeight<540);
    const fits = visible && !editing && !keyboard && main.scrollHeight <= main.clientHeight + 1;
    root.classList.toggle("entry-screen-fits",fits);
    if (fits && main.scrollTop) main.scrollTop=0;
    if (keyboard) {
      const form=entry.querySelector(".entry-form:not(.hidden)");
      if(form){
        const rect=form.getBoundingClientRect();
        setVar("--entry-save-top",Math.max(0,Math.floor((viewport?.offsetTop||0)+height-48))+"px");
        setVar("--entry-save-left",Math.round(rect.left+8)+"px");
        setVar("--entry-save-width",Math.max(0,Math.round(rect.width-16))+"px");
      }
      if(editing) revealField(field,viewport);
      // Android IME animation often finishes after the first viewport event.
      // A second pass keeps the focused control visible without altering data.
    }
  }
  function schedule() {
    // Keyboard resize can temporarily suspend animation frames. A coalesced
    // task still updates the scroll container while the visual viewport moves.
    if (!queued) { queued = true; window.setTimeout(update, 0); }
  }
  const observer = new MutationObserver(schedule);
  observer.observe(entry, { attributes:true, subtree:true, attributeFilter:["class","style","hidden"] });
  observer.observe(main, { attributes:true, attributeFilter:["class","style","hidden"] });
  observer.observe(nav, { attributes:true, attributeFilter:["class","style","hidden"] });
  observer.observe(document.body, { attributes:true, attributeFilter:["class"] });
  if (window.ResizeObserver) {
    const resize = new ResizeObserver(schedule);
    resize.observe(main); resize.observe(entry); resize.observe(nav);
  }
  window.addEventListener("resize", schedule);
  window.visualViewport?.addEventListener("resize", schedule);
  window.visualViewport?.addEventListener("scroll", schedule);
  document.addEventListener("focusin", schedule);
  document.addEventListener("focusout", schedule);
  entry.querySelectorAll('input:not([type="file"]):not([type="hidden"]):not([type="date"])').forEach(input=>{
    input.setAttribute("enterkeyhint","done");
    input.addEventListener("keydown",event=>{
      if(event.key==="Enter"&&!event.isComposing){event.preventDefault();input.blur();schedule();}
    });
  });
  schedule();
})();
