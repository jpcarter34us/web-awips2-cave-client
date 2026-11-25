// Units, colour maps, ranges and contour intervals, in the spirit of CAVE style rules.
export interface Style { unit: string; a: number; b: number; cmap: string; min?: number; max?: number; step?: number; clipLo?: number; dec?: number; smooth?: boolean }
type Rule = [RegExp, Partial<Style> & { when?: (level: string) => boolean }];
const sfc = (l: string) => /SFC|FHAG/.test(l);
const K2C = { unit: '°C', a: 1, b: -273.15 }, K2F = { unit: '°F', a: 1.8, b: -459.67 }, KT = { unit: 'kt', a: 1.94384, b: 0 };
const INCH = { unit: 'in', a: 1 / 25.4, b: 0, dec: 2 }, MB = { unit: 'mb', a: .01, b: 0 };
const DBZ = { unit: 'dBZ', a: 1, b: 0, min: -32, max: 95.5, clipLo: 5, cmap: 'Radar/8 bit Refl', dec: 1, smooth: false };
const GHT: Record<string, number> = { '1000.0MB': 3, '925.0MB': 3, '850.0MB': 3, '700.0MB': 3, '500.0MB': 6, '300.0MB': 12, '250.0MB': 12, '200.0MB': 12 };
const RULES: Rule[] = [
  [/^GH$|Height$|Hgt/, { unit: 'dam', a: .1, b: 0, step: 6, cmap: 'Grid/gridded data' }],
  [/^(T|DpT|Temp|AppT|.*mb Temp|.*Dew Point)$/, { ...K2F, when: sfc, min: -40, max: 120, step: 5, cmap: 'Grid/Temperature F' }],
  [/^(T|DpT|.*mb Temp|.*Dew Point|ModelSurfaceTemperature)$/, { ...K2C, min: -50, max: 50, step: 2, cmap: 'Grid/warm to cold' }],
  [/^(EPT|PT|.*Theta-?E)$/, { unit: 'K', a: 1, b: 0, step: 4, cmap: 'Grid/gridded data' }],
  [/^RH$|RH$/, { unit: '%', a: 1, b: 0, min: 0, max: 100, step: 10, cmap: 'Grid/Relative Humidity' }],
  [/^(wSp|WGS|uW|vW|WGH)$|Shr Mag$|BlkMag/, { ...KT, min: 0, max: 150, step: 20, cmap: 'Grid/gridded data', dec: 0 }],
  [/^AV$/, { unit: '1e-5/s', a: 1e5, b: 0, min: -10, max: 45, step: 4, cmap: 'Grid/Vorticity', dec: 1 }],
  [/^(PMSL|MMSP|EMSP|P)$/, { ...MB, step: 4, cmap: 'Grid/gridded data', dec: 1 }],
  [/CAPE/, { unit: 'J/kg', a: 1, b: 0, min: 0, max: 5000, step: 500, clipLo: 50, cmap: 'Grid/gridded data', dec: 0 }],
  [/^CIn$|CIN$/, { unit: 'J/kg', a: 1, b: 0, min: -300, max: 0, step: 50, cmap: 'Grid/gridded data', dec: 0 }],
  [/^PW$/, { ...INCH, min: 0, max: 2.5, step: .25, cmap: 'Sat/Precip Water/Precip Water Default' }],
  [/^TP|QPE/, { ...INCH, min: 0, max: 4, step: .25, clipLo: .01, cmap: 'mrms/mrmsQPE' }],
  [/^(SnD|SnowT.*|snod)$/, { unit: 'in', a: 39.3701, b: 0, min: 0, max: 24, step: 2, clipLo: .1, cmap: 'Grid/gridded data', dec: 1 }],
  [/^(CXR|REFC|Reflectivity|.*Reflectivity.*|BREFMax.*|SeamlessHSR)$/, DBZ],
  [/^MESH/, { ...INCH, min: 0, max: 4, clipLo: .05, cmap: 'mrms/mrmsHail' }],
  [/^EchoTop|EchoTop$/, { unit: 'kft', a: 3.28084, b: 0, min: 0, max: 70, clipLo: 1, cmap: 'mrms/mrmsEchoTops' }],
  [/VIL$|VIL\d|^VIL/, { unit: 'kg/m²', a: 1, b: 0, min: 0, max: 80, clipLo: .1, cmap: 'mrms/mrmsVIL', dec: 1 }],
  [/RotationTrack|AzShear/, { unit: '1/s', a: 1, b: 0, min: 0, max: .02, clipLo: .003, cmap: 'mrms/mrmsRotation', dec: 4 }],
  [/^PrecipRate$/, { unit: 'in/hr', a: 1 / 25.4, b: 0, min: 0, max: 6, clipLo: .01, cmap: 'mrms/mrmsQPE', dec: 2 }],
  [/^(PVV|OM)$/, { unit: 'µb/s', a: 10, b: 0, min: -20, max: 20, step: 3, cmap: 'Grid/gridded data', dec: 1 }],
  [/^Vis$/, { unit: 'mi', a: 1 / 1609.34, b: 0, min: 0, max: 10, step: 1, cmap: 'Grid/gridded data', dec: 1 }],
];
export function gridStyle(param: string, level: string, unit: string, min: number, max: number): Required<Style> {
  let s: Partial<Style> = {};
  for (const [re, r] of RULES) if (re.test(param) && (!r.when || r.when(level))) { s = r; break; }
  // EDEX sometimes already delivers the target unit; never convert twice.
  if (s.unit === '°F' || s.unit === '°C') { if (unit !== 'K') s = { ...s, a: 1, b: 0, unit }; }
  if (s.unit === 'kft' && unit === 'm') s = { ...s, a: s.a! / 1000 };
  if (s.unit === 'mb' && max < 2000) s = { ...s, a: 1 };
  if (s.unit === 'in' && unit === 'm') s = { ...s, a: 39.3701 };
  const a = s.a ?? 1, b = s.b ?? 0, lo = s.min ?? a * min + b, hi = s.max ?? a * max + b;
  const step = param === 'GH' && GHT[level] ? GHT[level] : s.step ?? 0;
  return { unit: s.unit ?? (unit === 'None' ? '' : unit), a, b, cmap: s.cmap ?? 'Grid/gridded data', min: lo, max: hi > lo ? hi : lo + 1, step, clipLo: s.clipLo ?? -1e30, dec: s.dec ?? (hi - lo > 50 ? 0 : hi - lo > 5 ? 1 : 2), smooth: s.smooth ?? true };
}
export function satStyle(param: string, unit: string, min: number, max: number): Required<Style> {
  const base = { clipLo: -1e30, dec: 1, smooth: true, step: 0 };
  if (/CH-0[1-6]/.test(param)) return { ...base, unit: 'albedo', a: 1, b: 0, cmap: 'Sat/VIS/ZA (Vis Default)', min: 0, max: 1, dec: 2 };
  if (unit === 'K' && /CH-(08|09|10)/.test(param)) return { ...base, unit: '°C', a: 1, b: -273.15, cmap: 'Sat/WV/SLC WV', min: 5, max: -80 };
  if (unit === 'K' && /CH-(07|1\d)|LST|CTT/.test(param)) return { ...base, unit: '°C', a: 1, b: -273.15, cmap: 'Sat/IR/CIRA (IR Default)', min: 55, max: -109 };
  if (param === 'CTH') return { ...base, unit: unit, a: 1, b: 0, cmap: 'Sat/Cloud Top Height', min, max };
  return { ...base, unit: unit === 'None' ? '' : unit, a: 1, b: 0, cmap: 'Grid/gridded data', min, max: max > min ? max : min + 1 };
}
export const RADAR: Record<string, { name: string; cmap: string; min?: number; max?: number; tilts: boolean }> = {
  153: { name: 'Z', cmap: 'Radar/8 bit Refl', tilts: true }, 154: { name: 'V', cmap: 'Radar/8 bit Vel', tilts: true },
  56: { name: 'SRM', cmap: 'Radar/8 bit Vel', min: -123, max: 123, tilts: true }, 159: { name: 'ZDR', cmap: 'Radar/DualPol/Differential Refl', tilts: true },
  161: { name: 'CC', cmap: 'Radar/DualPol/Correlation Coeff', tilts: true }, 163: { name: 'KDP', cmap: 'Radar/DualPol/Spec Differential Phase', tilts: true },
  165: { name: 'HC', cmap: 'Radar/DualPol/Hydrometeor Class', tilts: true }, 37: { name: 'Composite Refl', cmap: 'Radar/8 bit Refl', min: -32, max: 95.5, tilts: false },
  134: { name: 'Digital VIL', cmap: 'Radar/Digital VIL', tilts: false }, 135: { name: 'Enhanced Echo Tops', cmap: 'Radar/Enhanced Echo Tops', tilts: false },
  177: { name: 'Hybrid HC', cmap: 'Radar/DualPol/Hybrid Hydrometeor Class', tilts: false },
};
export const HYDRO: Record<number, string> = { 10: 'Biological', 20: 'Anomalous prop / clutter', 30: 'Ice crystals', 40: 'Dry snow', 50: 'Wet snow', 60: 'Light-moderate rain', 70: 'Heavy rain', 80: 'Big drops', 90: 'Graupel', 100: 'Hail', 110: 'Large hail', 120: 'Giant hail', 140: 'Unknown', 150: 'Range folded' };
export const PHEN: Record<string, [string, string]> = {
  'TO.W': ['Tornado Warning', '#ff0000'], 'SV.W': ['Severe Thunderstorm Warning', '#ffff00'], 'FF.W': ['Flash Flood Warning', '#00ff00'],
  'MA.W': ['Special Marine Warning', '#ffa500'], 'EW.W': ['Extreme Wind Warning', '#ff8c00'], 'SQ.W': ['Snow Squall Warning', '#c71585'], 'DS.W': ['Dust Storm Warning', '#ffe4c4'],
  'FL.W': ['Flood Warning', '#00ff00'], 'FA.W': ['Areal Flood Warning', '#00dd55'], 'FA.Y': ['Flood Advisory', '#00ff7f'], 'FL.Y': ['Flood Advisory', '#00ff7f'],
  'TO.A': ['Tornado Watch', '#ffff00'], 'SV.A': ['Severe Thunderstorm Watch', '#db7093'], 'FF.A': ['Flash Flood Watch', '#2e8b57'], 'FA.A': ['Flood Watch', '#2e8b57'],
  'WS.W': ['Winter Storm Warning', '#ff69b4'], 'BZ.W': ['Blizzard Warning', '#ff4500'], 'IS.W': ['Ice Storm Warning', '#8b008b'], 'LE.W': ['Lake Effect Snow Warning', '#008b8b'],
  'WW.Y': ['Winter Weather Advisory', '#7b68ee'], 'WS.A': ['Winter Storm Watch', '#4682b4'], 'HW.W': ['High Wind Warning', '#daa520'], 'HW.A': ['High Wind Watch', '#b8860b'], 'WI.Y': ['Wind Advisory', '#d2b48c'],
  'FZ.W': ['Freeze Warning', '#9370db'], 'FZ.A': ['Freeze Watch', '#00ffff'], 'FR.Y': ['Frost Advisory', '#6495ed'], 'FG.Y': ['Dense Fog Advisory', '#708090'],
  'FW.W': ['Red Flag Warning', '#ff1493'], 'FW.A': ['Fire Weather Watch', '#ffdead'], 'GL.W': ['Gale Warning', '#dda0dd'], 'GL.A': ['Gale Watch', '#ffc0cb'], 'SC.Y': ['Small Craft Advisory', '#d8bfd8'],
  'SR.W': ['Storm Warning', '#9400d3'], 'SR.A': ['Storm Watch', '#ffe4b5'], 'SE.W': ['Hazardous Seas Warning', '#d8bfd8'], 'SU.W': ['High Surf Warning', '#228b22'], 'SU.Y': ['High Surf Advisory', '#ba55d3'],
  'CF.W': ['Coastal Flood Warning', '#228b22'], 'CF.A': ['Coastal Flood Watch', '#66cdaa'], 'CF.Y': ['Coastal Flood Advisory', '#7cfc00'], 'CF.S': ['Coastal Flood Statement', '#6b8e23'], 'RP.S': ['Rip Current Statement', '#40e0d0'],
  'LW.Y': ['Lake Wind Advisory', '#d2b48c'], 'HU.W': ['Hurricane Warning', '#dc143c'], 'TR.W': ['Tropical Storm Warning', '#b22222'],
};
export const COLORS = ['#00ff00', '#ffff00', '#00ffff', '#ff66ff', '#ffa500', '#ff5050', '#66aaff', '#ffffff', '#b0e060', '#d8a8ff'];
let maps: Record<string, number[][]> = {};
export async function loadColormaps() { maps = await (await fetch('/colormaps.json')).json(); }
export const cmapNames = () => Object.keys(maps);
export function cmapRGBA(name: string): number[][] { return maps[name] ?? maps['Grid/gridded data']; }
export function cmapBytes(name: string): Uint8Array {
  const m = cmapRGBA(name), o = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) o.set(m[Math.min(m.length - 1, Math.floor(i * m.length / 256))], i * 4);
  return o;
}
