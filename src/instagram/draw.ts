import satori from 'satori';

type SatoriNode = Parameters<typeof satori>[0];
type SatoriOptions = Parameters<typeof satori>[1];

/**
 * Every template was laid out with padding inside an element's width (border-box), which is how satori sized boxes
 * up to 0.18. Satori 0.64 follows CSS instead (content-box by default), so a 1080-wide frame with 80px padding
 * became 1240 wide: text ran off the right edge and the footer fell below the canvas. Each element gets
 * border-box unless its own style says otherwise.
 */
export function borderBox(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(borderBox);
  if (!node || typeof node !== 'object' || !('props' in node)) return node;
  const el = node as { props?: { style?: Record<string, unknown>; children?: unknown } };
  const props = el.props ?? {};
  return { ...el, props: { ...props, style: { boxSizing: 'border-box', ...props.style }, children: borderBox(props.children) } };
}

/** satori(), for the element trees the templates build (plain objects shaped like React elements). */
export const drawSvg = (el: unknown, options: SatoriOptions): Promise<string> => satori(borderBox(el) as SatoriNode, options);
