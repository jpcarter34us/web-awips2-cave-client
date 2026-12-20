// Pure helpers for the text products window (kept apart so tests need no DOM).
/** "2 h ago" style age of an issue time. */
export function ageOf(ms: number | null, now = Date.now()) {
  if (!ms) return ''; const m = Math.round((now - ms) / 60e3);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
}
/** Split text into plain and matched pieces for a case-insensitive search (matches are odd indices). */
export function splitMatches(text: string, find: string): string[] {
  if (!find) return [text]; const out: string[] = [], lo = text.toLowerCase(), f = find.toLowerCase(); let i = 0;
  for (let j = lo.indexOf(f); j >= 0; j = lo.indexOf(f, j + f.length)) { out.push(text.slice(i, j), text.slice(j, j + f.length)); i = j + f.length; }
  out.push(text.slice(i)); return out;
}
