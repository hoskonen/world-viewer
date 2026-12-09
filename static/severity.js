// How much a problem matters: 3 high, 2 medium, 1 low. The same rules as wv/severity.py (see there for
// the reasoning); tests/test_severity.py checks that both give the same answers. Object classes come
// from the server (ref.cls); the page needs its own copy because it re-measures depths on the meshes.
export const HIGH = 3, MEDIUM = 2, LOW = 1;
export const SEV_NAMES = { 3: 'high', 2: 'medium', 1: 'low' };
const REL_DEEP = 0.25, REL_SOME = 0.05;

export function clipSeverity(ca, cb, depth, sizeA, sizeB, door = false) {
  const [a, b] = [ca, cb].sort();
  const rel = depth / Math.max(Math.min(sizeA, sizeB), 1);
  if (a === 'marker' || b === 'marker') return LOW;
  if (door && a !== 'natural' && b !== 'natural') return HIGH;
  const pair = `${a}|${b}`;
  if (pair === 'natural|natural' || pair === 'clutter|natural') return LOW;
  if (pair === 'furniture|natural') return MEDIUM;
  if (pair === 'natural|structure') return depth >= 64 ? MEDIUM : LOW;
  if (pair === 'clutter|clutter' || pair === 'clutter|furniture') return rel >= REL_DEEP ? MEDIUM : LOW;
  if (pair === 'clutter|structure') return MEDIUM;
  if (pair === 'furniture|structure') return rel >= REL_DEEP ? HIGH : MEDIUM;
  if (pair === 'furniture|furniture') return MEDIUM;
  if (pair === 'structure|structure') return depth >= 32 && rel >= REL_SOME ? HIGH : MEDIUM;
  return MEDIUM;
}

export function groundSeverity(cls, amount) {
  if (cls === 'structure' || cls === 'furniture') return HIGH;
  if (cls === 'clutter' || cls === 'marker') return MEDIUM;
  return amount >= 64 ? MEDIUM : LOW;
}

export const floatSeverity = (cls) => (cls === 'structure' || cls === 'furniture' ? MEDIUM : LOW);

export const sizeOf = (half) => 2 * Math.max(...half);
