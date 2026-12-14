const linksBody = document.querySelector('#links-body');
const dashboardMessage = document.querySelector('#dashboard-message');
const searchInput = document.querySelector('#link-search');
const panel = document.querySelector('#detail-panel');
const panelBackdrop = document.querySelector('#panel-backdrop');
let links = [];
let activeLink = null;
let returnFocus = null;
const copyTimers = new WeakMap();

const escapeHTML = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function relativeTime(value) {
  const seconds = Math.floor((Date.now() - new Date(value).getTime()) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function setEmptyState({ visible, title = 'No links yet', text = 'Shorten a URL and your links will appear here.' }) {
  const state = document.querySelector('#empty-state');
  state.hidden = !visible;
  document.querySelector('#empty-title').textContent = title;
  document.querySelector('#empty-copy').textContent = text;
}

function visibleLinks() {
  const query = searchInput.value.trim().toLowerCase();
  return links.filter(link => !query || link.code.toLowerCase().includes(query) || link.url.toLowerCase().includes(query));
}

function renderLinks() {
  const filtered = visibleLinks();
  document.querySelector('#link-count-label').textContent = searchInput.value.trim()
    ? `${filtered.length} matching ${filtered.length === 1 ? 'link' : 'links'}`
    : `${links.length} ${links.length === 1 ? 'short link' : 'short links'}`;
  if (!filtered.length) {
    linksBody.innerHTML = '';
    setEmptyState(links.length
      ? { visible: true, title: 'No matches', text: 'Try a different code or destination.' }
      : { visible: true });
    return;
  }
  setEmptyState({ visible: false });
  linksBody.innerHTML = filtered.map(link => `<tr data-code="${escapeHTML(link.code)}" tabindex="0" aria-label="Open analytics for /${escapeHTML(link.code)}"><td data-label="SHORT CODE"><button class="short-code-button" type="button" data-copy="${escapeHTML(link.code)}" aria-label="Copy short link ${escapeHTML(link.code)}">/${escapeHTML(link.code)}</button></td><td data-label="ORIGINAL URL"><span class="destination" title="${escapeHTML(link.url)}">${escapeHTML(link.url)}</span></td><td data-label="CLICKS"><span class="click-count">${Number(link.clicks).toLocaleString()}</span></td><td data-label="CREATED"><span class="created-date">${escapeHTML(relativeTime(link.createdAt))}</span></td><td class="delete-cell"><button class="delete-button" type="button" data-delete="${escapeHTML(link.code)}" aria-label="Delete /${escapeHTML(link.code)}" aria-expanded="false" title="Delete link"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4.5h10M6 4.5V3h4v1.5m-5.5 0 .5 9h6l.5-9M6.5 7v4m3-4v4"/></svg></button></td></tr>`).join('');
  }

async function loadLinks() {
  dashboardMessage.textContent = '';
  try {
    const response = await window.BrieflyOwner.fetch('/api/links');
    if (!response.ok) throw new Error('Links could not be loaded. Please refresh and try again.');
    links = await response.json();
    const totalClicks = links.reduce((sum, link) => sum + Number(link.clicks || 0), 0);
    document.querySelector('#total-links').textContent = links.length.toLocaleString();
    document.querySelector('#total-clicks').textContent = totalClicks.toLocaleString();
    document.querySelector('#clicks-today').textContent = '…';
    renderLinks();
    const stats = await Promise.all(links.map(async link => {
      try {
        const statsResponse = await window.BrieflyOwner.fetch(`/api/links/${encodeURIComponent(link.code)}/stats`);
        return statsResponse.ok ? await statsResponse.json() : null;
      } catch { return null; }
    }));
    const today = new Date().toISOString().slice(0, 10);
    const todayClicks = stats.reduce((sum, item) => sum + (item?.days.find(day => day.date === today)?.clicks || 0), 0);
    document.querySelector('#clicks-today').textContent = todayClicks.toLocaleString();
  } catch (error) {
    dashboardMessage.textContent = error.message;
    document.querySelector('#clicks-today').textContent = '—';
    setEmptyState({ visible: true, title: 'Could not load links', text: 'Refresh the page to try again.' });
  }
}

async function copyText(value, button) {
  try {
    await navigator.clipboard.writeText(value);
    const originalText = button.dataset.originalCopyText || button.textContent;
    const original = button.dataset.originalCopyLabel || button.getAttribute('aria-label');
    button.dataset.originalCopyText = originalText;
    button.dataset.originalCopyLabel = original;
    button.classList.add('is-copied');
    if (button.matches('.short-code-button')) button.textContent = 'Copied';
    button.setAttribute('aria-label', 'Copied short link');
    window.clearTimeout(copyTimers.get(button));
    const timer = window.setTimeout(() => {
      button.classList.remove('is-copied');
      if (button.matches('.short-code-button')) button.textContent = originalText;
      button.setAttribute('aria-label', original);
      delete button.dataset.originalCopyText;
      delete button.dataset.originalCopyLabel;
    }, 1500);
    copyTimers.set(button, timer);
  } catch {
    dashboardMessage.textContent = 'Clipboard access is unavailable. Open the link details to copy it from your browser.';
  }
}

function chartSVG(days) {
  const width = 388, height = 154, left = 23, right = 8, top = 13, bottom = 27;
  const plotHeight = height - top - bottom;
  const slot = (width - left - right) / days.length;
  const barWidth = Math.min(28, slot * .5);
  const max = Math.max(1, ...days.map(day => day.clicks));
  const grid = [0, .5, 1].map(fraction => `<line class="chart-gridline" x1="${left}" y1="${(top + plotHeight * fraction).toFixed(1)}" x2="${width - right}" y2="${(top + plotHeight * fraction).toFixed(1)}"/>`).join('');
  const bars = days.map((day, index) => {
    const amount = Number(day.clicks) || 0;
    const barHeight = amount ? Math.max(4, amount / max * plotHeight) : 2;
    const x = left + index * slot + (slot - barWidth) / 2;
    const y = top + plotHeight - barHeight;
    const weekday = new Date(`${day.date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short' });
    const label = `${day.date}: ${amount} ${amount === 1 ? 'click' : 'clicks'}`;
    return `<g><title>${escapeHTML(label)}</title><rect class="chart-bar" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${barHeight.toFixed(1)}" rx="${Math.min(5, barWidth / 2)}" opacity="${amount ? 1 : .35}"/><text class="chart-label" x="${(x + barWidth / 2).toFixed(1)}" y="${height - 7}" text-anchor="middle">${weekday}</text>${amount ? `<text class="chart-value" x="${(x + barWidth / 2).toFixed(1)}" y="${Math.max(9, y - 5).toFixed(1)}" text-anchor="middle">${amount}</text>` : ''}</g>`;
  }).join('');
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Clicks per day over the last seven days">${grid}${bars}</svg>`;
}

function renderReferrers(referrers) {
  const list = document.querySelector('#referrers');
  const maximum = Math.max(1, ...referrers.map(row => Number(row.clicks)));
  if (!referrers.length) {
    list.innerHTML = '<li class="no-referrers">No visits recorded yet.</li>';
    return;
  }
  list.innerHTML = referrers.map(row => {
    const percentage = Math.max(3, (Number(row.clicks) / maximum) * 100);
    return `<li><span class="referrer-name" title="${escapeHTML(row.referrer)}">${escapeHTML(row.referrer)}</span><span class="referrer-count">${Number(row.clicks).toLocaleString()}</span><span class="referrer-track"><span class="referrer-fill" style="width:${percentage.toFixed(1)}%"></span></span></li>`;
  }).join('');
}

function openPanel(link, trigger) {
  returnFocus = trigger || document.activeElement;
  activeLink = link;
  panel.setAttribute('aria-hidden', 'false');
  panel.inert = false;
  panelBackdrop.hidden = false;
  document.body.classList.add('panel-open');
  requestAnimationFrame(() => panel.classList.add('is-open'));
  document.querySelector('#detail-title').textContent = `/${link.code}`;
  const destination = document.querySelector('#detail-destination');
  destination.href = link.url;
  destination.textContent = link.url;
  document.querySelector('#panel-total-clicks').textContent = Number(link.clicks).toLocaleString();
  document.querySelector('#chart').innerHTML = '';
  document.querySelector('#referrers').innerHTML = '<li class="no-referrers">Loading…</li>';
  document.querySelector('#close-detail').focus();
  window.BrieflyOwner.fetch(`/api/links/${encodeURIComponent(link.code)}/stats`).then(async response => {
    const stats = await response.json();
    if (!response.ok) throw new Error(stats.error || 'Analytics could not be loaded.');
    if (activeLink?.code !== link.code) return;
    document.querySelector('#panel-total-clicks').textContent = Number(stats.totalClicks).toLocaleString();
    document.querySelector('#chart').innerHTML = chartSVG(stats.days);
    renderReferrers(stats.referrers);
    const mobile = Number(stats.devices.mobile) || 0, desktop = Number(stats.devices.desktop) || 0;
    const total = mobile + desktop;
    const mobilePercent = total ? (mobile / total) * 100 : 0;
    const desktopPercent = total ? (desktop / total) * 100 : 0;
    document.querySelector('#mobile-count').textContent = mobile.toLocaleString();
    document.querySelector('#desktop-count').textContent = desktop.toLocaleString();
    document.querySelector('#mobile-segment').style.width = `${mobilePercent}%`;
    document.querySelector('#desktop-segment').style.width = `${desktopPercent}%`;
    document.querySelector('#device-bar').setAttribute('aria-label', `${mobile} mobile clicks and ${desktop} desktop clicks`);
  }).catch(error => {
    if (activeLink?.code === link.code) dashboardMessage.textContent = error.message;
  });
}

function closePanel() {
  if (panel.getAttribute('aria-hidden') === 'true') return;
  panel.classList.remove('is-open');
  panelBackdrop.hidden = true;
  panel.setAttribute('aria-hidden', 'true');
  panel.inert = true;
  document.body.classList.remove('panel-open');
  activeLink = null;
  if (returnFocus?.isConnected) returnFocus.focus();
}

linksBody.addEventListener('click', event => {
  const codeButton = event.target.closest('[data-copy]');
  if (codeButton) {
    event.stopPropagation();
    const link = links.find(item => item.code === codeButton.dataset.copy);
    if (link) copyText(link.shortUrl, codeButton);
    return;
  }
  const deleteButton = event.target.closest('[data-delete]');
  if (deleteButton) {
    event.stopPropagation();
    const existing = deleteButton.parentElement.querySelector('.delete-confirm');
    if (existing) { existing.remove(); deleteButton.setAttribute('aria-expanded', 'false'); return; }
    linksBody.querySelectorAll('.delete-confirm').forEach(confirm => confirm.remove());
    linksBody.querySelectorAll('[data-delete]').forEach(button => button.setAttribute('aria-expanded', 'false'));
    deleteButton.setAttribute('aria-expanded', 'true');
    const confirm = document.createElement('div');
    confirm.className = 'delete-confirm';
    confirm.innerHTML = `<span>Delete this link?</span><button type="button" data-cancel-delete>Cancel</button><button type="button" class="confirm-delete" data-confirm-delete="${escapeHTML(deleteButton.dataset.delete)}">Delete</button>`;
    deleteButton.parentElement.append(confirm);
    confirm.querySelector('[data-cancel-delete]').focus();
    return;
  }
  const cancel = event.target.closest('[data-cancel-delete]');
  if (cancel) {
    const cell = cancel.closest('.delete-cell'); cell.querySelector('.delete-confirm').remove();
    cell.querySelector('[data-delete]').setAttribute('aria-expanded', 'false');
    cell.querySelector('[data-delete]').focus();
    return;
  }
  const confirmDelete = event.target.closest('[data-confirm-delete]');
  if (confirmDelete) {
    event.stopPropagation();
    const code = confirmDelete.dataset.confirmDelete;
    confirmDelete.disabled = true;
    window.BrieflyOwner.fetch(`/api/links/${encodeURIComponent(code)}`, { method: 'DELETE' }).then(async response => {
      if (!response.ok) { const data = await response.json(); throw new Error(data.error || 'Could not delete this link.'); }
      if (activeLink?.code === code) closePanel();
      await loadLinks();
    }).catch(error => { dashboardMessage.textContent = error.message; confirmDelete.disabled = false; });
    return;
  }
  const row = event.target.closest('tr[data-code]');
  if (row) {
    const link = links.find(item => item.code === row.dataset.code);
    if (link) openPanel(link, row);
  }
});

linksBody.addEventListener('keydown', event => {
  const row = event.target.closest('tr[data-code]');
  if (row && (event.key === 'Enter' || event.key === ' ') && event.target === row) {
    event.preventDefault();
    const link = links.find(item => item.code === row.dataset.code);
    if (link) openPanel(link, row);
  }
});

searchInput.addEventListener('input', renderLinks);
document.querySelector('#close-detail').addEventListener('click', closePanel);
panelBackdrop.addEventListener('click', closePanel);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') closePanel();
  if (event.key === 'Tab' && panel.getAttribute('aria-hidden') === 'false') {
    const focusable = [...panel.querySelectorAll('a[href], button:not([disabled])')];
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
    event.preventDefault(); searchInput.focus();
  }
});

loadLinks();
