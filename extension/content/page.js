// Agent Browser page helper. Runs as a content script (isolated world), so the page
// cannot see or tamper with the element references kept here.
// The background calls these functions through chrome.scripting.executeScript.
(() => {
  if (globalThis.__ab) return;

  // ---------------------------------------------------------------- refs
  // A ref ("ref_12") stays attached to the same element for as long as the element
  // lives, so refs from an earlier read_page keep working while the page is unchanged.
  const refs = new Map(); // "ref_N" -> WeakRef(element)
  const refOf = new WeakMap(); // element -> "ref_N"
  let counter = 0;

  function refFor(el) {
    let r = refOf.get(el);
    if (r && refs.get(r)?.deref() === el) return r;
    r = `ref_${++counter}`;
    refs.set(r, new WeakRef(el));
    refOf.set(el, r);
    return r;
  }

  const normRef = (r) => String(r ?? "").trim();

  function byRef(r) {
    r = normRef(r);
    const el = refs.get(r)?.deref();
    if (!el || !el.isConnected)
      throw new Error(`Element ${r} not found. It may have been removed from the page. Use read_page or find to get fresh refs.`);
    return el;
  }

  // ---------------------------------------------------------------- helpers
  const clean = (s, n = 100) => {
    s = String(s ?? "").replace(/[\s\u0000-\u001f]+/g, " ").trim();
    return s.length > n ? s.slice(0, n) + "…" : s;
  };
  const q = (s) => '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';

  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "META", "LINK", "BASE", "PARAM", "SOURCE", "TRACK"]);

  const IMPLICIT = {
    A: (el) => (el.hasAttribute("href") ? "link" : "generic"),
    AREA: (el) => (el.hasAttribute("href") ? "link" : "generic"),
    BUTTON: () => "button",
    SUMMARY: () => "button",
    SELECT: (el) => (el.multiple || el.size > 1 ? "listbox" : "combobox"),
    TEXTAREA: () => "textbox",
    OPTION: () => "option",
    INPUT: (el) => {
      const t = (el.getAttribute("type") || "text").toLowerCase();
      if (["button", "submit", "reset", "image"].includes(t)) return "button";
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "range") return "slider";
      if (t === "number") return "spinbutton";
      if (t === "search") return "searchbox";
      if (t === "file") return "button";
      if (t === "hidden") return "hidden";
      return "textbox";
    },
    H1: () => "heading", H2: () => "heading", H3: () => "heading", H4: () => "heading", H5: () => "heading", H6: () => "heading",
    IMG: (el) => (el.getAttribute("alt") === "" ? "presentation" : "image"),
    SVG: (el) => (el.getAttribute("aria-label") || el.querySelector("title") ? "image" : "presentation"),
    CANVAS: () => "canvas",
    VIDEO: () => "video",
    AUDIO: () => "audio",
    IFRAME: () => "iframe",
    NAV: () => "navigation",
    MAIN: () => "main",
    HEADER: () => "banner",
    FOOTER: () => "contentinfo",
    ASIDE: () => "complementary",
    SECTION: (el) => (el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby") ? "region" : "generic"),
    ARTICLE: () => "article",
    FORM: () => "form",
    SEARCH: () => "search",
    DIALOG: () => "dialog",
    TABLE: () => "table",
    THEAD: () => "rowgroup", TBODY: () => "rowgroup", TFOOT: () => "rowgroup",
    TR: () => "row",
    TH: () => "columnheader",
    TD: () => "cell",
    UL: () => "list", OL: () => "list", MENU: () => "list",
    LI: () => "listitem",
    DL: () => "list", DT: () => "term", DD: () => "definition",
    LABEL: () => "label",
    FIELDSET: () => "group",
    LEGEND: () => "legend",
    P: () => "paragraph",
    BLOCKQUOTE: () => "blockquote",
    PRE: () => "code",
    CODE: () => "code",
    HR: () => "separator",
    PROGRESS: () => "progressbar",
    METER: () => "meter",
    OUTPUT: () => "status",
    FIGURE: () => "figure",
    FIGCAPTION: () => "caption",
    CAPTION: () => "caption",
    DETAILS: () => "group",
  };

  function roleOf(el) {
    const r = (el.getAttribute("role") || "").trim().split(/\s+/)[0];
    if (r && r !== "none" && r !== "presentation") return r;
    const f = IMPLICIT[el.tagName.toUpperCase()];
    let role = f ? f(el) : "generic";
    if (role === "generic" && el.isContentEditable && (el.parentElement === null || !el.parentElement.isContentEditable)) role = "textbox";
    return role;
  }

  const INTERACTIVE_ROLES = new Set([
    "link", "button", "textbox", "searchbox", "combobox", "listbox", "checkbox", "radio", "slider", "spinbutton",
    "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "treeitem", "gridcell",
  ]);
  const STRUCTURAL = new Set([
    "heading", "image", "navigation", "main", "banner", "contentinfo", "complementary", "region", "article", "form",
    "search", "dialog", "alertdialog", "alert", "table", "rowgroup", "row", "columnheader", "rowheader", "cell", "list",
    "listitem", "term", "definition", "group", "legend", "paragraph", "blockquote", "code", "separator", "progressbar",
    "meter", "status", "figure", "caption", "tablist", "tabpanel", "menu", "menubar", "toolbar", "tree", "grid",
    "iframe", "video", "audio", "canvas", "label", "tooltip", "log", "marquee", "timer", "note", "feed",
  ]);
  // roles whose accessible name comes from their text content
  const NAME_FROM_CONTENT = new Set([
    "link", "button", "heading", "option", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "treeitem",
    "cell", "gridcell", "columnheader", "rowheader", "label", "legend", "caption", "switch", "checkbox", "radio", "tooltip",
  ]);

  function isInteractive(el, role) {
    if (role === "hidden" || role === "presentation") return false;
    if (INTERACTIVE_ROLES.has(role)) return true;
    const t = el.tagName;
    if (t === "INPUT" || t === "SELECT" || t === "TEXTAREA" || t === "BUTTON") return true;
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return true;
    if (el.hasAttribute("onclick")) return true;
    if (el.hasAttribute("tabindex") && el.tabIndex >= 0) return true; // focusable custom widget
    if (t === "DIV" || t === "SPAN" || t === "LI" || t === "IMG" || t === "SVG") {
      // custom clickable widgets: cursor:pointer that is not inherited from a clickable parent
      const cs = getComputedStyle(el);
      if (cs.cursor === "pointer") {
        const p = el.parentElement;
        if (!p || getComputedStyle(p).cursor !== "pointer") return true;
      }
    }
    return false;
  }

  function isSensitive(el) {
    const t = (el.getAttribute("type") || "").toLowerCase();
    if (t === "password" || t === "hidden") return true;
    const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
    return /current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp/.test(ac);
  }

  function textOfIds(ids, doc) {
    return ids.split(/\s+/).map((id) => doc.getElementById(id)?.textContent || "").join(" ");
  }

  function labelFor(el) {
    const doc = el.ownerDocument;
    if (el.labels && el.labels.length) return [...el.labels].map((l) => l.innerText || l.textContent).join(" ");
    if (el.id) {
      try {
        const l = doc.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (l) return l.innerText || l.textContent;
      } catch {}
    }
    return "";
  }

  function nameOf(el, role) {
    const doc = el.ownerDocument;
    let n = el.getAttribute("aria-label");
    if (!n && el.getAttribute("aria-labelledby")) n = textOfIds(el.getAttribute("aria-labelledby"), doc);
    const tag = el.tagName;
    if (!n && (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || tag === "METER" || tag === "PROGRESS")) n = labelFor(el);
    if (!n && tag === "INPUT" && ["button", "submit", "reset"].includes((el.type || "").toLowerCase())) n = el.value || (el.type === "submit" ? "Submit" : "");
    if (!n && tag === "INPUT" && el.type === "image") n = el.alt;
    if (!n && (tag === "IMG" || tag === "AREA")) n = el.getAttribute("alt");
    if (!n && tag.toUpperCase() === "SVG") n = el.querySelector("title")?.textContent;
    if (!n && tag === "IFRAME") n = el.title || el.name;
    if (!n && tag === "FIELDSET") n = el.querySelector("legend")?.textContent;
    if (!n && tag === "TABLE") n = el.querySelector("caption")?.textContent;
    if (!n && tag === "FIGURE") n = el.querySelector("figcaption")?.textContent;
    if (!n && NAME_FROM_CONTENT.has(role)) {
      n = el.innerText ?? el.textContent;
      if (!clean(n)) {
        // icon-only buttons/links: use an inner image or svg label
        const img = el.querySelector("img[alt], [aria-label], svg title");
        n = img ? img.getAttribute?.("alt") || img.getAttribute?.("aria-label") || img.textContent : "";
      }
    }
    if (!n) n = el.getAttribute("title") || "";
    if (!n && (tag === "INPUT" || tag === "TEXTAREA")) n = el.getAttribute("placeholder") || "";
    if (!n && tag === "INPUT" && (el.type || "").toLowerCase() === "file") n = el.multiple ? "Choose files" : "Choose file";
    return clean(n, 100);
  }

  function directText(el) {
    let t = "";
    for (const c of el.childNodes) if (c.nodeType === 3) t += c.textContent;
    return t.replace(/\s+/g, " ").trim();
  }

  // inline (phrasing) content only, e.g. <p>Hello <b>world</b> <a>x</a></p>
  const BLOCKY = /^(DIV|P|UL|OL|LI|TABLE|SECTION|ARTICLE|NAV|MAIN|HEADER|FOOTER|ASIDE|FORM|H[1-6]|FIGURE|DL|BLOCKQUOTE|PRE|FIELDSET|DETAILS|IFRAME|VIDEO|CANVAS|SELECT|TEXTAREA|BUTTON|INPUT|HR|IMG)$/;
  function onlyInline(el) {
    for (const c of el.children) if (BLOCKY.test(c.tagName) || c.shadowRoot) return false;
    return true;
  }

  function visibleBox(el) {
    // false for display:none / visibility:hidden / zero-size-and-clipped subtrees
    if (el.checkVisibility) {
      if (el.checkVisibility({ visibilityProperty: true, opacityProperty: false })) return true;
      const d = getComputedStyle(el).display;
      return d === "contents";
    }
    const cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden";
  }

  function inViewport(el) {
    const r = el.getBoundingClientRect();
    const w = el.ownerDocument.defaultView;
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < w.innerHeight && r.left < w.innerWidth;
  }

  function childrenOf(el) {
    const sr = el.shadowRoot || (globalThis.chrome?.dom?.openOrClosedShadowRoot?.(el) ?? null);
    if (sr) return sr.childNodes;
    if (el.tagName === "SLOT") {
      const a = el.assignedNodes({ flatten: true });
      if (a.length) return a;
    }
    if (el.tagName === "IFRAME") {
      try {
        const d = el.contentDocument;
        if (d?.body) return [d.body];
      } catch {}
      return [];
    }
    return el.childNodes;
  }

  function states(el, role) {
    let s = "";
    const tag = el.tagName;
    if (role === "heading") {
      const lvl = /^H([1-6])$/.exec(tag)?.[1] || el.getAttribute("aria-level");
      if (lvl) s += ` level=${lvl}`;
    }
    if (tag === "INPUT" || tag === "TEXTAREA") {
      if (el.type === "checkbox" || el.type === "radio") s += el.checked ? " (checked)" : " (unchecked)";
      else if (el.value && el.type !== "file") s += isSensitive(el) ? ' value="[redacted]"' : ` value=${q(clean(el.value, 100))}`;
      else if (el.type === "file" && el.files?.length) s += ` files=${q([...el.files].map((f) => f.name).join(", "))}`;
    } else if (el.isContentEditable && role === "textbox") {
      const v = clean(el.innerText, 100);
      if (v) s += ` value=${q(v)}`;
    }
    const ac = el.getAttribute("aria-checked");
    if (ac && !(tag === "INPUT")) s += ac === "true" ? " (checked)" : ac === "mixed" ? " (mixed)" : " (unchecked)";
    const ap = el.getAttribute("aria-pressed");
    if (ap) s += ap === "true" ? " (pressed)" : " (not pressed)";
    const ae = el.getAttribute("aria-expanded");
    if (ae) s += ae === "true" ? " (expanded)" : " (collapsed)";
    if (el.getAttribute("aria-selected") === "true") s += " (selected)";
    if (el.getAttribute("aria-current") && el.getAttribute("aria-current") !== "false") s += " (current)";
    if (el.disabled || el.getAttribute("aria-disabled") === "true") s += " (disabled)";
    if (el.required || el.getAttribute("aria-required") === "true") s += " (required)";
    if (el.readOnly && (tag === "INPUT" || tag === "TEXTAREA")) s += " (readonly)";
    if (el === el.ownerDocument.activeElement && el !== el.ownerDocument.body) s += " (focused)";
    if (role === "slider" || role === "spinbutton" || role === "progressbar" || role === "meter") {
      const v = el.getAttribute("aria-valuenow") ?? (tag === "PROGRESS" || tag === "METER" ? el.value : null);
      if (v != null && !(tag === "INPUT")) s += ` value=${q(v)}`;
    }
    return s;
  }

  // ---------------------------------------------------------------- read_page
  function buildTree(opts = {}) {
    const filter = opts.filter === "interactive" ? "interactive" : "all";
    const maxDepth = opts.depth ?? 15;
    const onScreenOnly = !!opts.onScreenOnly;
    const collect = opts.collect || null; // used by find(): gather candidates instead of text
    const lines = [];
    const deadline = Date.now() + 4000;
    let timedOut = false;
    let nodes = 0;

    let root = document.body || document.documentElement;
    let interactiveAll = false;
    if (opts.refId) {
      root = byRef(opts.refId);
      interactiveAll = true; // inside a chosen subtree, list off-screen controls too
    }

    const emit = (el, role, depth, name, extra = "") => {
      const ref = refFor(el);
      if (collect) {
        collect.push({ el, ref, role, name, depth });
        return;
      }
      let line = (filter === "interactive" ? "" : " ".repeat(depth)) + role;
      if (name) line += " " + q(name);
      line += ` [${ref}]`;
      const href = el.getAttribute("href");
      if (href && !/^javascript:/i.test(href)) line += ` href=${q(clean(href, 150))}`;
      const type = el.getAttribute("type");
      if (type && (el.tagName === "INPUT" || el.tagName === "BUTTON")) line += ` type=${q(type)}`;
      const ph = el.getAttribute("placeholder");
      if (ph && name !== clean(ph, 100)) line += ` placeholder=${q(clean(ph, 80))}`;
      line += states(el, role) + extra;
      lines.push(line);
    };

    const walk = (node, depth, insideNamed) => {
      if (timedOut) return;
      if (++nodes % 500 === 0 && Date.now() > deadline) {
        timedOut = true;
        return;
      }
      if (node.nodeType === 3) {
        // loose text directly inside a non-emitted container
        if (insideNamed || filter === "interactive" || collect) return;
        const t = clean(node.textContent, 300);
        if (t && node.parentElement && visibleBox(node.parentElement)) lines.push(" ".repeat(depth) + "text " + q(t));
        return;
      }
      if (node.nodeType === 11) {
        // shadow root / fragment
        for (const c of node.childNodes) walk(c, depth, insideNamed);
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node;
      const tag = el.tagName.toUpperCase();
      if (SKIP.has(tag)) return;
      if (el.getAttribute("aria-hidden") === "true" && !el.contains(el.ownerDocument.activeElement)) return;
      if (!visibleBox(el)) {
        // closed <details>, hidden menus etc. are not interactable: skip them
        return;
      }
      const role = roleOf(el);
      if (role === "hidden") return;
      const interactive = isInteractive(el, role);
      if (onScreenOnly && !inViewport(el) && el.children.length === 0) return;

      let emitted = false;
      let nameFromContent = false;
      let childDepth = depth;
      let inlineDone = false;

      if (filter === "interactive") {
        if (interactive && (interactiveAll || inViewport(el))) {
          emit(el, role, depth, nameOf(el, role));
        }
      } else if (depth <= maxDepth) {
        if (interactive || STRUCTURAL.has(role) || tag === "SVG" && role === "image") {
          const name = nameOf(el, role);
          emit(el, role, depth, name);
          emitted = true;
          nameFromContent = NAME_FROM_CONTENT.has(role) && !el.getAttribute("aria-label") && !!name;
          if (tag === "SELECT") {
            for (const o of el.options) {
              let l = " ".repeat(depth + 1) + "option " + q(clean(o.textContent, 100));
              if (o.selected) l += " (selected)";
              if (o.value && o.value !== o.textContent.trim()) l += ` value=${q(clean(o.value, 60))}`;
              if (!collect) lines.push(l);
            }
            return;
          }
          if (tag === "TEXTAREA" || tag === "INPUT") return;
          // paragraph-like elements with only inline content: their text is the name
          if (!nameFromContent && (role === "paragraph" || role === "listitem" || role === "code" || role === "blockquote") && onlyInline(el)) {
            const t = clean(el.innerText, 300);
            if (t && !collect) lines[lines.length - 1] = lines[lines.length - 1].replace(`${role} [`, `${role} ${q(t)} [`);
            if (t && collect) collect[collect.length - 1].name = t;
            inlineDone = true;
          }
        } else {
          // generic container: show it only if it holds text of its own
          const dt = directText(el);
          if (dt) {
            const t = onlyInline(el) ? clean(el.innerText, 300) : clean(dt, 300);
            emit(el, "generic", depth, t);
            emitted = true;
            if (onlyInline(el)) inlineDone = true;
          }
        }
        if (emitted) childDepth = depth + 1;
      } else {
        // beyond max depth: still surface interactive controls, unindented
        if (interactive) emit(el, role, maxDepth + 1, nameOf(el, role));
      }

      const quiet = insideNamed || nameFromContent || inlineDone;
      if (emitted && childDepth > maxDepth && filter !== "interactive") return;
      for (const c of childrenOf(el)) walk(c, childDepth, quiet);
    };

    if (root) walk(root, 0, false);
    if (collect) return collect;
    return { lines, timedOut };
  }

  function header() {
    const se = document.scrollingElement || document.documentElement;
    return (
      `URL: ${location.href}\nTitle: ${document.title}\n` +
      `Viewport: ${innerWidth}x${innerHeight}, scroll ${Math.round(scrollX)},${Math.round(scrollY)} of ${se.scrollWidth}x${se.scrollHeight}\n`
    );
  }

  function truncate(text, max, hint) {
    if (text.length <= max) return text;
    let cut = text.lastIndexOf("\n", max);
    if (cut < max * 0.8) cut = max;
    return text.slice(0, cut) + `\n\n[Output truncated at ${cut} of ${text.length} characters. ${hint}]`;
  }

  function readPage(opts = {}) {
    const maxChars = opts.maxChars || 50000;
    const { lines, timedOut } = buildTree(opts);
    let body = lines.join("\n");
    if (!body) body = opts.filter === "interactive" ? "(no interactive elements on screen; scroll, or use filter \"all\")" : "(page is empty)";
    let out = header() + "\n" + body;
    if (timedOut) out += "\n\n[Page is very large: stopped reading early. Use ref_id or a smaller depth.]";
    return truncate(out, maxChars, "Pass a larger max_chars, or use depth / ref_id / filter \"interactive\" to focus.");
  }

  // ---------------------------------------------------------------- find
  const STOP = new Set(
    "a an the of on in at to for with that this these those is are be my me i it its page element elements item items field fields thing any some containing contains called named labeled labelled which where near there here please".split(" ")
  );
  const ROLE_WORDS = {
    button: ["button"], buttons: ["button"], btn: ["button"],
    link: ["link"], links: ["link"], anchor: ["link"],
    input: ["textbox", "searchbox", "spinbutton", "combobox"], textbox: ["textbox", "searchbox"], textfield: ["textbox"], box: ["textbox", "searchbox", "checkbox"],
    textarea: ["textbox"], bar: ["searchbox", "textbox", "navigation", "toolbar", "menubar"],
    search: ["searchbox"], searchbox: ["searchbox"],
    checkbox: ["checkbox"], checkboxes: ["checkbox"], tick: ["checkbox"],
    radio: ["radio"], option: ["option", "radio"], options: ["option", "radio"],
    dropdown: ["combobox", "listbox", "button"], select: ["combobox", "listbox"], combobox: ["combobox"], picker: ["combobox"],
    image: ["image"], images: ["image"], img: ["image"], picture: ["image"], photo: ["image"], logo: ["image", "link"], icon: ["image", "button"],
    heading: ["heading"], headline: ["heading"], title: ["heading"], header: ["heading", "banner"],
    tab: ["tab"], tabs: ["tab"], menu: ["menu", "menubar", "button", "navigation"], menuitem: ["menuitem"],
    slider: ["slider"], toggle: ["switch", "checkbox", "button"], switch: ["switch", "checkbox"],
    upload: ["button"], file: ["button"], form: ["form"], table: ["table"], row: ["row"], cell: ["cell"], list: ["list"],
    nav: ["navigation"], navigation: ["navigation"], dialog: ["dialog", "alertdialog"], modal: ["dialog", "alertdialog"], popup: ["dialog"],
    video: ["video"], paragraph: ["paragraph"], text: ["paragraph", "generic"],
  };
  const SYN = [
    ["login", "log in", "sign in", "signin", "log on"],
    ["logout", "log out", "sign out", "signout"],
    ["signup", "sign up", "register", "create account", "join"],
    ["cart", "basket", "bag", "trolley"],
    ["close", "dismiss", "x", "×", "✕", "cancel"],
    ["submit", "send", "go", "ok", "confirm", "continue", "next", "save", "apply"],
    ["search", "find", "query", "magnifier", "magnifying"],
    ["menu", "hamburger", "navigation", "nav", "more"],
    ["profile", "account", "avatar", "user", "me"],
    ["settings", "preferences", "options", "gear", "config"],
    ["delete", "remove", "trash", "bin", "discard"],
    ["edit", "modify", "pencil", "change", "update"],
    ["add", "plus", "new", "create", "+"],
    ["email", "e-mail", "mail"],
    ["password", "passcode", "pass"],
    ["username", "user name", "login", "user id"],
    ["phone", "mobile", "telephone", "tel"],
    ["buy", "purchase", "checkout", "order", "pay"],
    ["home", "homepage", "start"],
    ["help", "support", "faq"],
    ["like", "favorite", "favourite", "heart", "love"],
    ["share", "forward"],
    ["play", "start"],
    ["previous", "prev", "back"],
  ];
  const synonyms = (w) => {
    const out = new Set([w]);
    for (const g of SYN) if (g.includes(w)) g.forEach((x) => out.add(x));
    if (w.endsWith("s") && w.length > 3) out.add(w.slice(0, -1));
    return [...out];
  };
  const ed1 = (a, b) => {
    // edit distance <= 1
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, e = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++e > 1) return false;
      if (a.length > b.length) i++;
      else if (b.length > a.length) j++;
      else { i++; j++; }
    }
    return e + (a.length - i) + (b.length - j) <= 1;
  };

  function find(query, limit = 20) {
    const raw = String(query || "").toLowerCase().trim();
    if (!raw) throw new Error("Empty query");
    const words = raw.replace(/["'`()[\],.:;!?]/g, " ").split(/\s+/).filter(Boolean);
    const wantRoles = new Set();
    const terms = [];
    for (const w of words) {
      if (ROLE_WORDS[w]) ROLE_WORDS[w].forEach((r) => wantRoles.add(r));
      if (!STOP.has(w) && !(ROLE_WORDS[w] && ["button", "buttons", "link", "links", "input", "field", "box", "element"].includes(w))) terms.push(w);
    }
    const quoted = [...String(query).matchAll(/["“']([^"”']{2,})["”']/g)].map((m) => m[1].toLowerCase());
    const phrase = terms.join(" ");

    const cands = buildTree({ filter: "all", depth: 1000, collect: [] });
    const scored = [];
    for (const c of cands) {
      const el = c.el;
      const name = (c.name || "").toLowerCase();
      const attrs = [
        el.getAttribute("placeholder"), el.getAttribute("title"), el.getAttribute("aria-label"), el.getAttribute("alt"),
        el.getAttribute("name"), el.id, typeof el.className === "string" ? el.className : "", el.getAttribute("href"),
        el.getAttribute("type"), el.getAttribute("data-testid"), el.getAttribute("value"), labelFor(el),
      ].filter(Boolean).join(" ").toLowerCase().replace(/[-_/]/g, " ");
      const hay = name + " " + attrs;
      let score = 0;
      let hits = 0;
      for (const t of terms) {
        let best = 0;
        for (const s of synonyms(t)) {
          const re = new RegExp(`(^|[^a-z0-9])${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`);
          if (re.test(name)) best = Math.max(best, s === t ? 4 : 3);
          else if (name.includes(s)) best = Math.max(best, s.length > 2 ? 2.5 : 0);
          else if (re.test(attrs)) best = Math.max(best, s === t ? 2 : 1.5);
          else if (s.length > 3 && attrs.includes(s)) best = Math.max(best, 1);
          else if (s.length >= 5 && hay.split(/[^a-z0-9]+/).some((w) => ed1(w, s))) best = Math.max(best, 1.5);
        }
        if (best) hits++;
        score += best;
      }
      if (terms.length && !hits && !wantRoles.has(c.role)) continue;
      if (terms.length > 1 && phrase.length > 3 && hay.includes(phrase)) score += 3;
      for (const qt of quoted) if (hay.includes(qt)) score += 5;
      if (name && name === phrase) score += 3;
      if (wantRoles.size) score += wantRoles.has(c.role) ? 3 : -1.5;
      if (terms.length) score += (hits / terms.length) * 2;
      if (isInteractive(el, c.role)) score += 0.5;
      if (inViewport(el)) score += 0.5;
      if (c.role === "generic") score -= 0.5;
      if (score <= (terms.length ? 2 : 2.5)) continue;
      scored.push({ ...c, score, hits });
    }
    // if some elements match the words, drop the ones that only match by role
    const anyHit = scored.some((x) => x.hits > 0);
    if (anyHit) for (let i = scored.length - 1; i >= 0; i--) if (!scored[i].hits) scored.splice(i, 1);
    scored.sort((a, b) => b.score - a.score);
    // drop wrappers whose best-scoring descendant is also listed with the same name
    const out = [];
    for (const s of scored) {
      if (out.some((o) => o.name === s.name && (o.el.contains(s.el) || s.el.contains(o.el)))) continue;
      out.push(s);
    }
    if (!out.length) return `No elements match "${query}". Try other words, or use read_page.`;
    const lines = out.slice(0, limit).map((s) => {
      let l = `${s.role}${s.name ? " " + q(s.name) : ""} [${s.ref}]`;
      const href = s.el.getAttribute("href");
      if (href && !/^javascript:/i.test(href)) l += ` href=${q(clean(href, 120))}`;
      const ph = s.el.getAttribute("placeholder");
      if (ph) l += ` placeholder=${q(clean(ph, 60))}`;
      l += states(s.el, s.role);
      if (!inViewport(s.el)) l += " (off screen)";
      return l;
    });
    let txt = `Found ${Math.min(out.length, limit)} element(s) for "${query}" (best match first):\n` + lines.join("\n");
    if (out.length > limit) txt += `\n\n${out.length} elements matched; only the best ${limit} are shown. Use a more specific query.`;
    return txt;
  }

  // ---------------------------------------------------------------- actions
  // Position of an element in top-level viewport coordinates (adds iframe offsets).
  function rectInTop(el) {
    const r = el.getBoundingClientRect();
    let x = r.left, y = r.top;
    let win = el.ownerDocument.defaultView;
    while (win && win !== window && win.frameElement) {
      const fe = win.frameElement;
      const fr = fe.getBoundingClientRect();
      x += fr.left + fe.clientLeft;
      y += fr.top + fe.clientTop;
      win = fe.ownerDocument.defaultView;
    }
    return { x, y, w: r.width, h: r.height };
  }

  function locate(ref, opts = {}) {
    const el = byRef(ref);
    let r = rectInTop(el);
    const fully = r.y >= 0 && r.x >= 0 && r.y + r.h <= innerHeight && r.x + r.w <= innerWidth;
    if (!fully || opts.scroll) {
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      r = rectInTop(el);
    }
    if (r.w === 0 && r.h === 0) throw new Error(`Element ${normRef(ref)} has no size on screen (it may be hidden).`);
    // pick a point that is really on the element (not covered by its own padding/overlays)
    let x = r.x + r.w / 2, y = r.y + r.h / 2;
    x = Math.max(1, Math.min(innerWidth - 2, x));
    y = Math.max(1, Math.min(innerHeight - 2, y));
    // the element really at that point, looking inside shadow roots
    let top = document.elementFromPoint(x, y);
    while (top?.shadowRoot) {
      const inner = top.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === top) break;
      top = inner;
    }
    const composedContains = (a, b) => {
      for (let n = b; n; n = n.parentNode || n.host) if (n === a) return true;
      return false;
    };
    const covered = top && top !== el && !composedContains(el, top) && !composedContains(top, el) && el.ownerDocument === document;
    return {
      x: Math.round(x), y: Math.round(y), w: Math.round(r.w), h: Math.round(r.h),
      tag: el.tagName, type: (el.getAttribute("type") || "").toLowerCase(), editable: !!el.isContentEditable,
      covered: covered ? clean(top.innerText || top.tagName, 40) : null,
    };
  }

  function scrollToRef(ref) {
    const el = byRef(ref);
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const r = rectInTop(el);
    return `Scrolled ${normRef(ref)} into view (now at ${Math.round(r.x + r.w / 2)}, ${Math.round(r.y + r.h / 2)}).`;
  }

  function focusRef(ref, select) {
    const el = byRef(ref);
    el.scrollIntoView({ block: "center", behavior: "instant" });
    el.focus();
    if (select) {
      if ("value" in el && typeof el.select === "function") el.select();
      else if (el.isContentEditable) {
        const range = el.ownerDocument.createRange();
        range.selectNodeContents(el);
        const s = el.ownerDocument.getSelection();
        s.removeAllRanges();
        s.addRange(range);
      }
    }
    return true;
  }

  function setNative(el, value) {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
  }
  const fire = (el, ...types) => types.forEach((t) => el.dispatchEvent(new Event(t, { bubbles: true })));

  function formInput(ref, value) {
    const el = byRef(ref);
    const tag = el.tagName;
    const role = roleOf(el);
    el.scrollIntoView({ block: "center", behavior: "instant" });
    if (tag === "SELECT") {
      const want = String(value).trim().toLowerCase();
      const opts = [...el.options];
      const o = opts.find((o) => o.value === String(value)) || opts.find((o) => o.textContent.trim().toLowerCase() === want) ||
        opts.find((o) => o.value.toLowerCase() === want) || opts.find((o) => o.textContent.toLowerCase().includes(want));
      if (!o) throw new Error(`No option "${value}" in ${normRef(ref)}. Options: ${opts.map((o) => clean(o.textContent, 40)).join(" | ")}`);
      el.focus();
      setNative(el, o.value);
      o.selected = true;
      fire(el, "input", "change");
      return `Selected "${clean(o.textContent, 60)}" in ${normRef(ref)}.`;
    }
    if (tag === "INPUT" && (el.type === "checkbox" || el.type === "radio")) {
      const want = typeof value === "boolean" ? value : !/^(false|0|off|no|unchecked)$/i.test(String(value));
      if (el.checked !== want) {
        el.click(); // fires input/change the way a user click does
        if (el.checked !== want) {
          el.checked = want;
          fire(el, "input", "change");
        }
      }
      return `${el.type === "radio" ? "Radio" : "Checkbox"} ${normRef(ref)} is now ${el.checked ? "checked" : "unchecked"}.`;
    }
    if (["checkbox", "switch", "radio", "menuitemcheckbox"].includes(role)) {
      const want = typeof value === "boolean" ? value : !/^(false|0|off|no|unchecked)$/i.test(String(value));
      const cur = el.getAttribute("aria-checked") === "true";
      if (cur !== want) el.click();
      return `${role} ${normRef(ref)} is now ${el.getAttribute("aria-checked") === "true" ? "checked" : "unchecked"}.`;
    }
    if (tag === "INPUT" && el.type === "file") throw new Error("Use file_upload for file inputs.");
    if (tag === "INPUT" || tag === "TEXTAREA") {
      el.focus();
      setNative(el, String(value));
      fire(el, "input", "change");
      return `Set ${normRef(ref)} to ${isSensitive(el) ? "[redacted]" : q(clean(String(value), 80))}.`;
    }
    if (el.isContentEditable) {
      focusRef(ref, true);
      el.ownerDocument.execCommand("insertText", false, String(value));
      return `Set ${normRef(ref)} to ${q(clean(String(value), 80))}.`;
    }
    throw new Error(`${normRef(ref)} (${tag.toLowerCase()}, role ${role}) is not a form field. Use computer clicks/typing instead.`);
  }

  function pageText(maxChars = 50000) {
    // prefer the article / main content when it holds most of the text
    const body = document.body;
    if (!body) return header() + "\n(no content)";
    const bodyText = body.innerText || "";
    let main = null;
    const cands = [...document.querySelectorAll("article, main, [role=main], #content, .content, #main")];
    for (const c of cands) {
      const t = c.innerText || "";
      if (t.length > 500 && t.length > bodyText.length * 0.4 && (!main || t.length > main.t.length)) main = { c, t };
    }
    let txt = (main ? main.t : bodyText).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    // same-origin iframes
    for (const f of document.querySelectorAll("iframe")) {
      try {
        const t = f.contentDocument?.body?.innerText?.trim();
        if (t) txt += `\n\n[iframe ${f.title || f.src || ""}]\n` + t;
      } catch {}
    }
    if (!txt) return header() + "\n(no text on this page)";
    return truncate(header() + (main ? "(main content)\n" : "") + "\n" + txt, maxChars, "Pass a larger max_chars, or use read_page with a ref_id to focus on one section.");
  }

  function hasText(t) {
    return (document.body?.innerText || "").toLowerCase().includes(String(t).toLowerCase());
  }

  // Mark an element so CDP (DOM.querySelector) can find it, e.g. for file uploads.
  function mark(ref) {
    const el = byRef(ref);
    if (el.ownerDocument !== document) throw new Error("Element is inside an iframe; not supported for this action.");
    const id = "ab" + Math.random().toString(36).slice(2);
    el.setAttribute("data-ab-mark", id);
    setTimeout(() => el.removeAttribute("data-ab-mark"), 10000);
    return { selector: `[data-ab-mark="${id}"]`, tag: el.tagName, type: (el.getAttribute("type") || "").toLowerCase() };
  }

  function b64ToFile(f) {
    const bin = atob(f.data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new File([bytes], f.name || "file", { type: f.mimeType || "application/octet-stream" });
  }

  // Put files into a file input (ref) or drop them at a point (x, y) like drag & drop.
  function putFiles(target, files) {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(b64ToFile(f));
    if (target.ref != null) {
      const el = byRef(target.ref);
      if (el.tagName === "INPUT" && el.type === "file") {
        el.files = dt.files;
        fire(el, "input", "change");
        return `Uploaded ${files.map((f) => f.name).join(", ")} to ${normRef(target.ref)}.`;
      }
      const r = rectInTop(el);
      target = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    }
    const el = document.elementFromPoint(target.x, target.y);
    if (!el) throw new Error(`Nothing at (${target.x}, ${target.y}) to drop onto.`);
    const opts = { bubbles: true, cancelable: true, composed: true, clientX: target.x, clientY: target.y, dataTransfer: dt };
    el.dispatchEvent(new DragEvent("dragenter", opts));
    el.dispatchEvent(new DragEvent("dragover", opts));
    el.dispatchEvent(new DragEvent("drop", opts));
    return `Dropped ${files.map((f) => f.name).join(", ")} onto <${el.tagName.toLowerCase()}> at (${Math.round(target.x)}, ${Math.round(target.y)}).`;
  }

  function scrollEdge(where) {
    const se = document.scrollingElement || document.documentElement;
    let target = se;
    if (se.scrollHeight <= innerHeight + 5) {
      const c = [...document.querySelectorAll("*")].filter((e) => e.scrollHeight > e.clientHeight + 50 && /(auto|scroll)/.test(getComputedStyle(e).overflowY));
      c.sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth);
      if (c[0]) target = c[0];
    }
    target.scrollTop = where === "top" ? 0 : target.scrollHeight;
    return `Scrolled to the ${where}.`;
  }

  function info() {
    const se = document.scrollingElement || document.documentElement;
    return { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, sx: scrollX, sy: scrollY, sw: se.scrollWidth, sh: se.scrollHeight, url: location.href, title: document.title };
  }

  globalThis.__ab = { readPage, find, locate, scrollToRef, focusRef, formInput, pageText, hasText, mark, putFiles, scrollEdge, info };
})();
