// Which lines differ between two versions of a file. Ranges are [start, end), counted from 0.
exports.hunks = (a, b) => {
  let s = 0, ea = a.length, eb = b.length;
  while (s < ea && s < eb && a[s] === b[s]) s++;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const n = ea - s, m = eb - s, one = [{ oldStart: s, oldEnd: ea, newStart: s, newEnd: eb }];
  if (!n && !m) return [];
  if (!n || !m || n + m > 40000) return one;
  // Myers: the shortest list of edits, given up on (as one big change) when the files hardly match
  const max = Math.min(n + m, 1500), v = new Map([[1, 0]]), trace = [];
  let d = 0, found = false;
  for (; d <= max && !found; d++) {
    trace.push(new Map(v));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && (v.get(k - 1) ?? -1) < (v.get(k + 1) ?? -1)) ? v.get(k + 1) ?? 0 : (v.get(k - 1) ?? 0) + 1, y = x - k;
      while (x < n && y < m && a[s + x] === b[s + y]) { x++; y++; }
      v.set(k, x);
      if (x >= n && y >= m) { found = true; break; }
    }
  }
  if (!found) return one;
  const out = [];
  let x = n, y = m;
  for (let i = d - 1; i > 0; i--) {
    const w = trace[i], k = x - y, up = k === -i || (k !== i && (w.get(k - 1) ?? -1) < (w.get(k + 1) ?? -1));
    const pk = up ? k + 1 : k - 1, px = w.get(pk) ?? 0, py = px - pk;
    while (x > px && y > py && (x > (up ? px : px + 1) || y > (up ? py + 1 : py)) && a[s + x - 1] === b[s + y - 1]) { x--; y--; }
    const h = { oldStart: s + px, oldEnd: s + x, newStart: s + py, newEnd: s + y }, last = out[out.length - 1];
    if (last && last.oldStart === h.oldEnd && last.newStart === h.newEnd) { last.oldStart = h.oldStart; last.newStart = h.newStart; } else out.push(h);
    x = px; y = py;
  }
  return out.reverse();
};
