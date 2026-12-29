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
    html.entry-keyboard-open body #mainApp#mainApp:has(#tabEntry:not(.hidden)){padding-bottom:62px!important;scroll-padding-bottom:62px!important}
    html.entry-keyboard-open body #mainApp#mainApp #tabEntry#tabEntry > .entry-form:not(.hidden) > :is(#submitAgentEntryBtn,#submitBankEntryBtn,#submitBglEntryBtn,#submitExpenseEntryBtn){
      position:fixed!important;top:var(--entry-save-top)!important;left:var(--entry-save-left)!important;width:var(--entry-save-width)!important;
      bottom:auto!important;right:auto!important;margin:0!important;z-index:1000!important;transform:none!important;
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
