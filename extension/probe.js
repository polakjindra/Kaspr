// Runs in the page's own JavaScript world, the only place framework internals are
// visible. Answers "which component and file made this element?".
// Source-location approach follows ui-annotate (MIT).
(() => {
  if (window.__kasprProbe) return;
  window.__kasprProbe = true;

  const SKIP = /^(Fragment|Suspense|StrictMode|Provider|Consumer|Context|ForwardRef|Memo|Router|Routes|Route|RenderedRoute|Outlet|Link|NavLink)$|Provider$|Boundary$/;

  const shortPath = (p) => {
    let s = String(p).replace(/^[a-z]+:\/\/[^/]+/i, '').replace(/\?.*?(?=:\d|$)/, '');
    const at = s.search(/\/(src|app|pages|components)\//);
    if (at >= 0) s = s.slice(at);
    return s.replace(/^\/(@fs\/)?/, '');
  };

  function fromAttributes(el) {
    for (let node = el, depth = 0; node && depth < 4; node = node.parentElement, depth++) {
      const value = node.getAttribute?.('data-insp-path')
        ?? node.getAttribute?.('data-source-loc')
        ?? node.getAttribute?.('data-v-inspector')
        ?? node.getAttribute?.('data-locatorjs');
      if (value) return value;
    }
    return null;
  }

  function vue(el) {
    for (let node = el; node; node = node.parentElement) {
      let instance = node.__vueParentComponent;
      if (!instance) continue;
      const names = [];
      let file = null;
      for (; instance && names.length < 3; instance = instance.parent) {
        const type = instance.type ?? {};
        const name = type.__name ?? type.name;
        file ??= type.__file;
        if (name && !SKIP.test(name)) names.push(name);
      }
      return { component: names.join(' < '), source: file ? shortPath(file) : null };
    }
    return null;
  }

  function svelte(el) {
    for (let node = el; node; node = node.parentElement) {
      const loc = node.__svelte_meta?.loc;
      if (loc) {
        const name = loc.file.split(/[\\/]/).pop().replace(/\.svelte$/, '');
        return { component: name, source: `${shortPath(loc.file)}:${loc.line + 1}` };
      }
    }
    return null;
  }

  const nameOf = (type) => {
    if (!type || typeof type === 'string') return null;
    return type.displayName || type.name || nameOf(type.render) || nameOf(type.type) || null;
  };

  function react(el) {
    const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
    if (!key) return null;
    const host = el[key];
    const names = [];
    for (let fiber = host; fiber && names.length < 3; fiber = fiber.return) {
      const name = typeof fiber.type === 'string' ? null : nameOf(fiber.type);
      if (name && !SKIP.test(name) && /^[A-Z]/.test(name) && !names.includes(name)) names.push(name);
    }

    let source = null;
    const debug = host._debugSource ?? host._debugOwner?._debugSource;
    if (debug) {
      source = `${shortPath(debug.fileName)}:${debug.lineNumber}`;
    } else if (host._debugStack?.stack) {
      // React 19: line numbers here point at compiled code, so report the file only.
      const frame = host._debugStack.stack.split('\n').slice(1)
        .find((l) => /(https?|webpack[\w-]*):\/\//.test(l) && !/node_modules|react-dom|jsx-dev-runtime|\/chunks?\//.test(l));
      const url = frame?.match(/((?:https?|webpack[\w-]*):\/\/[^\s)]+?):\d+:\d+/)?.[1];
      if (url && /\.(jsx|tsx|js|ts)(\?|$)/.test(url)) source = shortPath(url);
    }
    return { component: names.join(' < '), source };
  }

  window.addEventListener('kaspr:probe', (event) => {
    const el = event.composedPath()[0];
    let info = {};
    try {
      info = vue(el) ?? svelte(el) ?? react(el) ?? {};
      const marked = fromAttributes(el);
      if (marked) info.source = shortPath(marked);
    } catch {
      // Framework internals differ between versions; the element alone is still useful.
    }
    document.documentElement.setAttribute('data-kaspr-info', JSON.stringify(info));
  }, true);
})();
