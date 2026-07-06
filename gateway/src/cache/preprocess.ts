// Listed in any order — sorted by length descending at module load so the
// most-specific (longest) prefix wins on each pass. Without that, "can you "
// would consume "can you explain " and leave a stray "explain ".
const STRIP_PREFIXES: readonly string[] = [
  'please ',
  'kindly ',
  'pls ',
  'plz ',
  'can you please ',
  'could you please ',
  'can you ',
  'could you ',
  'would you ',
  'will you ',
  'tell me ',
  'explain me ',
  'explain to me ',
  'can you explain ',
  'please explain ',
  'explain ',
  'i want to know ',
  'i would like to know ',
  'i wanted to know ',
  'i need help with ',
  'i need to know ',
].slice().sort((a, b) => b.length - a.length);

export function normalize(text: string): string {
  let s = text.trim().toLowerCase();
  s = s.replace(/[?!.]+$/g, '').trim();

  let changed = true;
  while (changed) {
    changed = false;
    for (const p of STRIP_PREFIXES) {
      if (s.startsWith(p)) {
        s = s.slice(p.length).trim();
        changed = true;
        break;
      }
    }
  }
  return s;
}
