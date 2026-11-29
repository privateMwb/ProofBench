// Three-tab switcher for the library page: Try / Benchmark / Verify. Deep-linkable via #t-bench, #t-verify
// (prefixed so the browser never jumps to the section headings that share the plain names).
const tabs = [...document.querySelectorAll('.tab')];
const panes = Object.fromEntries([...document.querySelectorAll('.pane')].map((p) => [p.id.replace('pane-', ''), p]));

function show(name, { focus = false, push = true } = {}) {
  if (!panes[name]) name = 'try';
  for (const t of tabs) {
    const on = t.dataset.tab === name;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    if (on && focus) t.focus();
  }
  for (const [k, p] of Object.entries(panes)) p.hidden = k !== name;
  if (push) {
    try { history.replaceState(null, '', name === 'try' ? location.pathname : `#t-${name}`); } catch { /* ignore */ }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

tabs.forEach((t, i) => {
  t.addEventListener('click', () => show(t.dataset.tab));
  t.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (d) { e.preventDefault(); show(tabs[(i + d + tabs.length) % tabs.length].dataset.tab, { focus: true }); }
  });
});
addEventListener('hashchange', () => show(location.hash.replace(/^#t-/, ''), { push: false }));
show(location.hash.replace(/^#t-/, ''), { push: false });
