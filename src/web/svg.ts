/**
 * Re-serialises SVG markup as well-formed XML. Mermaid writes HTML labels (inside <foreignObject>)
 * with HTML rules (`<br>` left open, `&nbsp;`), which a browser rejects when it loads the SVG as an
 * image, since that is strict XML. Parsing with the HTML parser and serialising with XMLSerializer
 * fixes that; parsing does not run scripts. Input without an <svg> root is returned unchanged.
 */
export function wellFormedSvg(svg: string): string {
  try {
    // Already valid XML: keep it as is (the HTML parser would restructure markup it does not expect).
    if (new DOMParser().parseFromString(svg, 'image/svg+xml').getElementsByTagName('parsererror').length === 0) return svg;
    const el = new DOMParser().parseFromString(svg, 'text/html').querySelector('svg');
    if (!el) return svg;
    // On HTML elements (the labels) `xmlns` is a plain attribute; the serializer writes the namespace
    // declaration itself, and some serializers would emit a duplicate.
    for (const node of el.querySelectorAll('[xmlns]')) {
      if (node.getAttributeNodeNS(null, 'xmlns')) node.removeAttributeNS(null, 'xmlns');
    }
    return new XMLSerializer().serializeToString(el);
  } catch {
    return svg;
  }
}

/** data: URL for SVG markup. Shown through <img>, so scripts inside never run. */
export function svgDataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

/**
 * True when SVG markup carries script: a <script> element or an on* event attribute. An <img> never
 * runs it, so such markup is shown in the sandboxed /svg-frame instead.
 */
export function svgHasScript(svg: string): boolean {
  return /<(?:[\w-]+:)?script[\s>/]/i.test(svg) || /<[^>]*\son[a-z]+\s*=/i.test(svg);
}

/** CSS aspect-ratio of the root <svg> from its viewBox, else its numeric width/height; undefined if unknown. */
export function svgAspectRatio(svg: string): string | undefined {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0];
  if (!root) return undefined;
  const attr = (name: string) => new RegExp(String.raw`\s${name}\s*=\s*["']([^"']*)["']`, 'i').exec(root)?.[1];
  const box = attr('viewBox')?.trim().split(/[\s,]+/).map(Number);
  if (box && box.length === 4 && box[2] > 0 && box[3] > 0) return `${box[2]} / ${box[3]}`;
  // Only unitless or px sizes: 10cm by 50mm (or a percentage) gives no ratio from the numbers alone.
  const size = (v: string | undefined) => (v && /^\s*[\d.]+\s*(px)?\s*$/i.test(v) ? parseFloat(v) : NaN);
  const w = size(attr('width'));
  const h = size(attr('height'));
  return w > 0 && h > 0 ? `${w} / ${h}` : undefined;
}
