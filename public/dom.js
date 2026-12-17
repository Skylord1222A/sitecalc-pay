export const SVG_NS = "http://www.w3.org/2000/svg";

const ICONS = {
  lock: [
    ["rect", { x: 5, y: 11, width: 14, height: 10, rx: 2 }],
    ["path", { d: "M8 11V8a4 4 0 0 1 8 0v3" }],
  ],
  check: [["path", { d: "M20 6 9 17l-5-5" }]],
  x: [["path", { d: "M18 6 6 18M6 6l12 12" }]],
  print: [
    ["path", { d: "M6 9V3h12v6" }],
    ["rect", { x: 6, y: 14, width: 12, height: 7, rx: 1 }],
    ["path", { d: "M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" }],
  ],
  download: [
    ["path", { d: "M12 3v12" }],
    ["path", { d: "m7 10 5 5 5-5" }],
    ["path", { d: "M4 19h16" }],
  ],
  alert: [
    ["path", { d: "M12 3 2.5 20h19L12 3Z" }],
    ["path", { d: "M12 9v5" }],
    ["path", { d: "M12 17h.01" }],
  ],
  refresh: [
    ["path", { d: "M20 11a8 8 0 0 0-14.9-3M4 4v4h4" }],
    ["path", { d: "M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4" }],
  ],
  info: [
    ["circle", { cx: 12, cy: 12, r: 9 }],
    ["path", { d: "M12 11v5" }],
    ["path", { d: "M12 8h.01" }],
  ],
  receipt: [
    ["path", { d: "M6 3h12v18l-3-2-3 2-3-2-3 2V3Z" }],
    ["path", { d: "M9 8h6M9 12h6" }],
  ],
  plus: [["path", { d: "M12 5v14M5 12h14" }]],
  layers: [
    ["path", { d: "M12 3 3 8l9 5 9-5-9-5Z" }],
    ["path", { d: "m3 13 9 5 9-5" }],
    ["path", { d: "m3 17 9 5 9-5" }],
  ],
};

const BOOLEAN_PROPS = new Set(["checked", "disabled", "hidden", "selected", "readOnly", "required"]);

function appendChildren(node, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) {
      appendChildren(node, child);
    } else if (child instanceof Node) {
      node.append(child);
    } else {
      node.append(document.createTextNode(String(child)));
    }
  }
}

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "className") {
      node.className = value;
    } else if (key === "text") {
      node.textContent = String(value);
    } else if (key === "dataset") {
      Object.assign(node.dataset, value);
    } else if (key === "attrs") {
      for (const [attrName, attrValue] of Object.entries(value || {})) {
        if (attrValue === null || attrValue === undefined || attrValue === false) continue;
        node.setAttribute(attrName, attrValue === true ? "" : String(attrValue));
      }
    } else if (key === "on") {
      for (const [eventName, handler] of Object.entries(value)) {
        node.addEventListener(eventName, handler);
      }
    } else if (BOOLEAN_PROPS.has(key)) {
      node[key] = Boolean(value);
    } else if (value === true) {
      node.setAttribute(key, "");
    } else {
      node.setAttribute(key, String(value));
    }
  }
  appendChildren(node, children);
  return node;
}

export function svgIcon(name, className = "icon") {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", className);
  for (const [tag, attrs] of ICONS[name] || []) {
    const child = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs)) child.setAttribute(key, String(value));
    svg.append(child);
  }
  return svg;
}

export function clear(node) {
  node.replaceChildren();
  return node;
}

export function byId(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element: #${id}`);
  return node;
}

export function prefersReducedMotion() {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
