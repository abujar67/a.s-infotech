(() => {
  const entry = document.getElementById("tabEntry");
  const main = document.getElementById("mainApp");
  const nav = document.getElementById("bottomNav");
  if (!entry || !main || !nav) return;
  const root = document.documentElement;
  const editable = 'input:not([type="file"]):not([type="hidden"]):not([type="button"]):not([type="submit"]),textarea,select';
  let queued = false;
  let wasVisible = false;
  let lastFullHeight = window.visualViewport?.height || window.innerHeight;
  let measuredHeight = "";
  function revealField(field, viewport) {
    const viewTop = viewport?.offsetTop || 0;
    const viewBottom = viewTop + (viewport?.height || window.innerHeight);
    const mainRect = main.getBoundingClientRect(), r = field.getBoundingClientRect();
    const top = Math.max(mainRect.top, viewTop) + 8;
    const bottom = Math.min(mainRect.bottom, viewBottom) - 10;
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
    const keyboard = mobile && editing && (document.body.classList.contains("keyboard-open") || height < Math.max(window.innerHeight,lastFullHeight) - 80);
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
      revealField(field,viewport);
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
  schedule();
})();
