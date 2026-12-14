const form = document.querySelector('#shorten-form');
const urlInput = document.querySelector('#url-input');
const aliasInput = document.querySelector('#alias-input');
const aliasRow = document.querySelector('#alias-row');
const aliasToggle = document.querySelector('#alias-toggle');
const message = document.querySelector('#form-message');
const result = document.querySelector('#result');
const resultLink = document.querySelector('#result-link');
const copyButton = document.querySelector('#copy-button');
const qrButton = document.querySelector('#qr-button');
const qrWrap = document.querySelector('#qr-wrap');
let recentLinks = window.BrieflyLinks.load();
let copyReset;

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function relativeTime(value) {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return new Date(value).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function renderRecent() {
  const root = document.querySelector('#recent-links');
  if (!recentLinks.length) {
    root.innerHTML = `<div class="recent-empty"><span class="recent-empty-mark" aria-hidden="true">↳</span><span>Your recent links will show up here.</span></div>`;
    return;
  }
  root.innerHTML = recentLinks.slice(0, 3).map(link => `<div class="recent-item"><a class="recent-code mono" href="${escapeHTML(link.shortUrl)}" target="_blank" rel="noopener">${escapeHTML(link.shortUrl)}</a><span class="recent-destination" title="${escapeHTML(link.url)}">${escapeHTML(link.url)}</span><span class="recent-time mono">${escapeHTML(relativeTime(link.createdAt))}</span></div>`).join('');
}

async function loadRecent() {
  recentLinks = window.BrieflyLinks.load();
  renderRecent();
  try {
    const response = await fetch('/api/links');
    if (!response.ok) throw new Error('Could not load recent links.');
    recentLinks = window.BrieflyLinks.merge(await response.json());
    renderRecent();
  } catch {
    if (!recentLinks.length) document.querySelector('#recent-links').innerHTML = `<div class="recent-empty"><span>Recent links are unavailable right now.</span></div>`;
  }
}

aliasToggle.addEventListener('click', () => {
  const expanded = aliasToggle.getAttribute('aria-expanded') === 'true';
  aliasToggle.setAttribute('aria-expanded', String(!expanded));
  aliasRow.hidden = expanded;
  aliasToggle.textContent = expanded ? '+ custom alias' : '− custom alias';
  if (!expanded) aliasInput.focus();
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  message.textContent = '';
  message.classList.remove('form-message-error');
  result.hidden = true;
  const rawUrl = urlInput.value.trim();
  let parsedUrl;
  try { parsedUrl = new URL(rawUrl); } catch { /* handled below */ }
  if (!rawUrl || !parsedUrl || !['http:', 'https:'].includes(parsedUrl.protocol)) {
    message.textContent = 'Enter a valid URL starting with http:// or https://.';
    message.classList.add('form-message-error');
    urlInput.focus();
    return;
  }
  const alias = aliasInput.value.trim();
  if (alias && !/^[A-Za-z0-9]{1,32}$/.test(alias)) {
    message.textContent = 'Aliases can use 1–32 letters and numbers.';
    message.classList.add('form-message-error');
    aliasInput.focus();
    return;
  }

  const submit = document.querySelector('#shorten-button');
  submit.disabled = true;
  submit.classList.add('is-loading');
  submit.querySelector('.button-label').textContent = 'Shortening…';
  try {
    const response = await fetch('/api/links', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: rawUrl, ...(alias ? { customCode: alias } : {}) })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not create your link.');
    const storedInThisBrowser = window.BrieflyLinks.save({ ...data, createdAt: new Date().toISOString() });
    resultLink.href = data.shortUrl;
    resultLink.textContent = data.shortUrl;
    copyButton.dataset.url = data.shortUrl;
    result.hidden = false;
    result.classList.remove('qr-open');
    qrWrap.hidden = true;
    qrButton.setAttribute('aria-expanded', 'false');
    document.querySelector('#qr-code').innerHTML = '';
    if (!storedInThisBrowser) message.textContent = 'This browser blocked local storage, so the link will not remain in its list.';
    urlInput.value = '';
    aliasInput.value = '';
    aliasRow.hidden = true;
    aliasToggle.setAttribute('aria-expanded', 'false');
    aliasToggle.textContent = '+ custom alias';
    await loadRecent();
  } catch (error) {
    message.textContent = error.message || 'Something went wrong. Please try again.';
    message.classList.add('form-message-error');
  } finally {
    submit.disabled = false;
    submit.classList.remove('is-loading');
    submit.querySelector('.button-label').textContent = 'Shorten';
  }
});

copyButton.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(copyButton.dataset.url || resultLink.href);
    copyButton.classList.add('copied');
    copyButton.querySelector('span').textContent = 'Copied';
    copyButton.querySelector('svg').innerHTML = '<path d="m3 8 3.2 3.2L13 4.5"/>';
    window.clearTimeout(copyReset);
    copyReset = window.setTimeout(() => {
      copyButton.classList.remove('copied');
      copyButton.querySelector('span').textContent = 'Copy';
      copyButton.querySelector('svg').innerHTML = '<rect x="5.5" y="5.5" width="8" height="9" rx="1.5"/><path d="M10.5 3.5v-.2A1.3 1.3 0 0 0 9.2 2H3.3A1.3 1.3 0 0 0 2 3.3v6A1.3 1.3 0 0 0 3.3 10.5h.2"/>';
    }, 1500);
  } catch {
    message.textContent = 'Clipboard access is unavailable. Select and copy the link above.';
    message.classList.add('form-message-error');
  }
});

qrButton.addEventListener('click', () => {
  const expanded = qrButton.getAttribute('aria-expanded') === 'true';
  if (expanded) {
    qrWrap.hidden = true;
    result.classList.remove('qr-open');
    qrButton.setAttribute('aria-expanded', 'false');
    qrButton.setAttribute('aria-label', 'Show QR code');
    return;
  }
  result.classList.add('qr-open');
  try {
    document.querySelector('#qr-code').innerHTML = window.BrieflyQR.toSVG(resultLink.href);
    qrWrap.hidden = false;
    qrButton.setAttribute('aria-expanded', 'true');
    qrButton.setAttribute('aria-label', 'Hide QR code');
  } catch {
    document.querySelector('#qr-code').textContent = 'This link is too long for a QR code.';
    qrWrap.hidden = false;
    qrButton.setAttribute('aria-expanded', 'true');
    qrButton.setAttribute('aria-label', 'Hide QR code');
  }
});

document.addEventListener('keydown', event => {
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
    event.preventDefault(); urlInput.focus();
  }
});

loadRecent();
