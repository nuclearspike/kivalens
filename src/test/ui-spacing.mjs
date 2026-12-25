// Shared control-spacing check. Pass visible inline actions to locator.evaluateAll.
// Native tests can supply the same rendered bounds in logical points, DIPs or CSS pixels.
export function measureControlSpacing(controls) {
  const bounds = ({ left, top, right, bottom }) => ({ left, top, right, bottom });
  const visible = r => r.width > 0 && r.height > 0;
  function textBoxes(node) {
    const range = document.createRange();
    const text = node.textContent;
    if (!text.trim()) return [];
    range.setStart(node, text.length - text.trimStart().length);
    range.setEnd(node, text.trimEnd().length);
    return Array.from(range.getClientRects()).filter(visible).map(bounds);
  }
  function parts(node) {
    if (node.nodeType === Node.TEXT_NODE) return textBoxes(node);
    if (!(node instanceof Element) || getComputedStyle(node).visibility !== 'visible') return [];
    if (node.matches('img,svg,canvas,video')) return Array.from(node.getClientRects()).filter(visible).map(bounds);
    return Array.from(node.childNodes).flatMap(parts);
  }
  function neighborBoxes(node) {
    if (node.nodeType === Node.TEXT_NODE) return textBoxes(node);
    if (!(node instanceof Element) || getComputedStyle(node).visibility !== 'visible') return [];
    if (getComputedStyle(node).display === 'contents') return Array.from(node.childNodes).flatMap(neighborBoxes);
    return Array.from(node.getClientRects()).filter(visible).map(bounds);
  }
  return controls.map(control => {
    const style = getComputedStyle(control);
    return {
      label: control.getAttribute('aria-label') || control.textContent.trim(),
      box: bounds(control.getBoundingClientRect()),
      content: parts(control),
      neighbors: Array.from(control.parentNode.childNodes).filter(node => node !== control).flatMap(neighborBoxes),
      font: parseFloat(style.fontSize),
      padding: [style.paddingLeft, style.paddingRight, style.paddingTop, style.paddingBottom].map(parseFloat),
    };
  });
}

export function controlSpacingErrors(rows, { minGap = 6, maxPadding, minTarget = 44, stretch = false } = {}) {
  if (!Array.isArray(rows) || !rows.length) return ['No controls measured'];
  const errors = [];
  if (![minGap, minTarget, maxPadding ?? 1].every(n => Number.isFinite(n) && n > 0)) return ['Invalid spacing limits'];
  const valid = r => r && [r.left, r.top, r.right, r.bottom].every(Number.isFinite)
    && r.right > r.left && r.bottom > r.top;
  for (const [i, row] of rows.entries()) {
    const { label, box, content, neighbors, font, padding } = row ?? {};
    const fail = message => errors.push((label || 'Control ' + (i + 1)) + ': ' + message);
    if (!valid(box) || !Array.isArray(content) || !content.length || !content.every(valid) || !Array.isArray(neighbors) || !neighbors.length ||
        !neighbors.every(valid) || !Number.isFinite(font) || font <= 0) {
      fail('missing or invalid control, content, font or neighbor bounds');
      continue;
    }
    const width = box.right - box.left, height = box.bottom - box.top;
    const limit = maxPadding ?? font;
    if (Math.min(width, height) < minTarget - 0.5) fail('target below ' + minTarget);
    if (padding !== undefined) {
      if (!Array.isArray(padding) || padding.length !== 4 || padding.some(p => !Number.isFinite(p) || p < 0))
        fail('invalid padding');
      else if (Math.max(...padding) > limit + 0.5)
        fail('padding ' + padding.join('/') + ' exceeds the allowed inset ' + limit.toFixed(1));
    }
    const left = Math.min(...content.map(r => r.left)) - box.left;
    const right = box.right - Math.max(...content.map(r => r.right));
    const top = Math.min(...content.map(r => r.top)) - box.top;
    const bottom = box.bottom - Math.max(...content.map(r => r.bottom));
    if (Math.min(left, right, top, bottom) < -0.5) fail('content outside the control');
    if (Math.min(left, right) < 3.5) fail('label touches the side');
    // A wrapped line can leave spare width. A required hit area can leave spare height.
    const singleLine = Math.max(...content.map(r => r.top)) < Math.min(...content.map(r => r.bottom));
    if (!stretch && singleLine && width > minTarget + 0.5) {
      if (Math.max(left, right) > limit + 1.5) fail('excess side space ' + left.toFixed(1) + '/' + right.toFixed(1));
      if (Math.abs(left - right) > 2) fail('unequal side space ' + left.toFixed(1) + '/' + right.toFixed(1));
    }
    if (height > minTarget + 0.5 && Math.max(top, bottom) > limit + 1.5) fail('excess vertical space');
    for (const n of neighbors) {
      const gap = Math.max(n.left - box.right, box.left - n.right, n.top - box.bottom, box.top - n.bottom);
      if (gap < minGap - 0.5) fail('neighbor gap ' + gap.toFixed(1) + ' below ' + minGap);
    }
  }
  return errors;
}
