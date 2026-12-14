(() => {
  const key = 'briefly.browser-links.v1';

  function read() {
    try {
      const parsed = JSON.parse(localStorage.getItem(key) || '[]');
      return Array.isArray(parsed) ? parsed.filter(link =>
        link && typeof link.code === 'string' && typeof link.url === 'string'
      ) : [];
    } catch { return []; }
  }

  function write(links) {
    try {
      localStorage.setItem(key, JSON.stringify(links));
      return true;
    } catch { return false; }
  }

  window.BrieflyLinks = {
    load: read,
    save(link) {
      const links = read().filter(item => item.code !== link.code);
      links.unshift({
        code: link.code,
        url: link.url,
        shortUrl: link.shortUrl,
        createdAt: link.createdAt || new Date().toISOString()
      });
      return write(links);
    },
    remove(code) {
      return write(read().filter(link => link.code !== code));
    },
    merge(remoteLinks) {
      const remoteByCode = new Map(remoteLinks.map(link => [link.code, link]));
      const saved = read();
      const current = saved.filter(link => remoteByCode.has(link.code));
      if (current.length !== saved.length) write(current);
      return current
        .map(savedLink => ({ ...savedLink, ...remoteByCode.get(savedLink.code), createdAt: savedLink.createdAt }))
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    }
  };
})();
