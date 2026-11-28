// Shared header/footer behaviour: mobile menu, active link, live protocol data in the footer.
{
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');
  const fmt = (v, d = 2) => Number(v || 0).toLocaleString('en-US', { maximumFractionDigits: d });

  const btn = $('#menu-btn'), panel = $('#mobile-nav');
  if (btn && panel) {
    const set = (open) => { panel.dataset.open = open; btn.setAttribute('aria-expanded', open); document.body.style.overflow = open ? 'hidden' : ''; };
    btn.addEventListener('click', () => set(panel.dataset.open !== 'true'));
    panel.addEventListener('click', (e) => { if (e.target.closest('a')) set(false); });
    window.addEventListener('resize', () => { if (innerWidth > 900) set(false); });
  }
  const path = location.pathname.replace(/\/$/, '') || '/';
  for (const a of document.querySelectorAll('.nav a, .mobile-nav a:not(.btn)')) {
    const href = a.getAttribute('href');
    if (href === path || (path.startsWith('/agent/') && href === '/agents')) a.setAttribute('aria-current', 'page');
  }

  const ICONS = {
    x: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M17.8 3h3.1l-6.8 7.8L22 21h-6.3l-4.9-6.4L5.2 21H2.1l7.3-8.3L2 3h6.4l4.4 5.9L17.8 3Zm-1.1 16.2h1.7L7.4 4.7H5.6l11.1 14.5Z"/></svg>',
    telegram: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M21.5 4.2 18.4 19c-.2 1-.9 1.3-1.7.8l-4.7-3.5-2.3 2.2c-.3.3-.5.5-1 .5l.3-4.8 8.8-7.9c.4-.3-.1-.5-.6-.2L6.3 13 1.7 11.6c-1-.3-1-1 .2-1.5L20.1 3c.8-.3 1.6.2 1.4 1.2Z"/></svg>',
    discord: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19.6 5.2A16.6 16.6 0 0 0 15.5 4l-.5 1a15.4 15.4 0 0 0-6 0L8.5 4a16.6 16.6 0 0 0-4.1 1.2C1.8 9.1 1.1 12.9 1.4 16.6A16.8 16.8 0 0 0 6.5 19l1-1.6a10.8 10.8 0 0 1-1.6-.8l.4-.3a11.9 11.9 0 0 0 11.4 0l.4.3a10.8 10.8 0 0 1-1.6.8l1 1.6a16.8 16.8 0 0 0 5.1-2.4c.4-4.3-.7-8.1-3-11.4ZM8.7 14.3c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Zm6.6 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Z"/></svg>',
    github: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 0 0-3.2 19.5c.5.1.7-.2.7-.5v-1.7c-2.8.6-3.4-1.3-3.4-1.3-.5-1.2-1.1-1.5-1.1-1.5-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.4 1.1 2.9.8.1-.7.4-1.1.6-1.3-2.2-.3-4.6-1.1-4.6-5a3.9 3.9 0 0 1 1-2.7c-.1-.3-.4-1.3.1-2.7 0 0 .8-.3 2.8 1a9.6 9.6 0 0 1 5 0c1.9-1.3 2.8-1 2.8-1 .5 1.4.2 2.4.1 2.7a3.9 3.9 0 0 1 1 2.7c0 3.9-2.4 4.7-4.6 5 .4.3.7.9.7 1.9V21c0 .3.2.6.7.5A10 10 0 0 0 12 2Z"/></svg>',
  };

  fetch('/api/config').then((r) => r.json()).then((c) => {
    const ex = c.chain.explorer, k = c.contracts;
    $('#f-explorer').href = ex; $('#f-chain').textContent = c.chain.id;
    const rows = [['Treasury · ElyfCredit', k.credit], ['Identity Registry', k.identity], ['Reputation Registry', k.reputation], ['Payments', k.payments]];
    $('#f-contracts').insertAdjacentHTML('beforeend', rows.map(([label, a]) => a
      ? `<a class="f-addr" href="${esc(ex)}/address/${esc(a)}" target="_blank" rel="noopener">${esc(short(a))}<small>${esc(label)}</small></a>`
      : `<span class="f-addr">Not deployed<small>${esc(label)}</small></span>`).join(''));
    const year = new Date().getFullYear();
    $('#f-copy').textContent = `© ${year} ${c.operator?.name || 'Elyf'}`;
    const s = c.social || {};
    $('#f-socials').innerHTML = Object.entries(ICONS).filter(([key]) => s[key]).map(([key, svg]) =>
      `<a href="${esc(s[key])}" target="_blank" rel="noopener" aria-label="${key}">${svg}</a>`).join('');
  }).catch(() => {});

  fetch('/api/stats').then((r) => r.json()).then((s) => {
    $('#ft-liq').textContent = fmt(s.pool.liquidity_hype); $('#ft-lent').textContent = fmt(s.pool.outstanding_hype);
    $('#ft-backed').textContent = fmt(s.pool.backed_hype); $('#ft-agents').textContent = fmt(s.agents, 0);
  }).catch(() => {});

  fetch('/healthz').then((r) => r.json()).then((h) => {
    const ok = h.ok && h.indexed_block > 0;
    $('#f-dot').classList.toggle('off', !ok);
    $('#f-status').textContent = ok ? `Operational · block ${fmt(h.indexed_block, 0)}` : 'Indexer starting';
  }).catch(() => { $('#f-dot').classList.add('off'); $('#f-status').textContent = 'Network status unavailable'; });
}
