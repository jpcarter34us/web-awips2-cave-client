// Line patterns for contours, map outlines and hazard polygons (the CAVE legend menu's Line Style), and
// WSR-88D volume coverage pattern names. DOM-free so it can be tested.

export type LineStyle = 'default' | 'solid' | 'dashed' | 'longdash' | 'dotted' | 'dashdot' | 'dashdotdot' | 'longdashdot';
/** Each style's name and its on/off run lengths in css px for a 1.2 px line (empty = solid). */
export const LINE_STYLES: [LineStyle, string, number[]][] = [
  ['default', 'Default', []], ['solid', 'Solid', []], ['dashed', 'Dashed', [6, 4]], ['longdash', 'Long Dashed', [14, 6]],
  ['dotted', 'Dotted', [1.5, 3.5]], ['dashdot', 'Dash Dot', [9, 3.5, 1.5, 3.5]], ['dashdotdot', 'Dash Dot Dot', [9, 3.5, 1.5, 3.5, 1.5, 3.5]],
  ['longdashdot', 'Long Dash Dot', [16, 4, 2, 4]],
];
export const isLineStyle = (v: unknown): v is LineStyle => LINE_STYLES.some(([k]) => k === v);
/**
 * Run lengths for a style at a line width, in device px. Patterns grow with thick lines so dots and gaps stay
 * visible. 'default' gives the product's own pattern (fallback, already in device px); solid gives [].
 */
export function linePattern(style: LineStyle, width: number, dpr: number, fallback: number[] = []): number[] {
  if (style === 'default') return fallback;
  const p = LINE_STYLES.find(([k]) => k === style)?.[2] ?? [], k = Math.max(1, width / 1.4) * dpr;
  return p.map(x => x * k);
}

/** WSR-88D volume coverage patterns: operating mode and a short description. */
const VCP: Record<number, [string, string]> = {
  11: ['Precip', 'severe, 14 tilts (legacy)'], 12: ['Precip', 'severe, 14 tilts, fast'], 21: ['Precip', '9 tilts (legacy)'],
  112: ['Precip', 'MPDA, widespread precipitation'], 121: ['Precip', 'MPDA, tropical'], 211: ['Precip', 'SZ-2, 14 tilts (legacy)'],
  212: ['Precip', 'SZ-2 severe, 14 tilts, fast'], 215: ['Precip', 'SZ-2 general, 15 tilts'], 221: ['Precip', 'SZ-2, 9 tilts (legacy)'],
  31: ['Clear Air', 'long pulse, 5 tilts'], 32: ['Clear Air', 'short pulse, 5 tilts'], 35: ['Clear Air', 'SZ-2, 7 tilts'],
};
/** "VCP212 Precip" (or just "VCP90" for an unknown pattern); '' when there is none. */
export function vcpLabel(v: number | null | undefined) { if (!v || !Number.isFinite(v)) return ''; const m = VCP[v]; return m ? `VCP${v} ${m[0]}` : `VCP${v}`; }
/** Long form for tooltips: "VCP 212: Precip mode, SZ-2 severe, 14 tilts, fast". */
export function vcpDetail(v: number | null | undefined) { if (!v || !Number.isFinite(v)) return ''; const m = VCP[v]; return m ? `VCP ${v}: ${m[0]} mode, ${m[1]}` : `VCP ${v}`; }
