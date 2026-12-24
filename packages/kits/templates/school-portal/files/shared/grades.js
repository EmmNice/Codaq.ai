// Scores and grades (WAEC-style scale). Shared by the server and the browser.
export const SCALE = [
  [75, "A1", "Excellent"],
  [70, "B2", "Very good"],
  [65, "B3", "Good"],
  [60, "C4", "Credit"],
  [55, "C5", "Credit"],
  [50, "C6", "Credit"],
  [45, "D7", "Pass"],
  [40, "E8", "Pass"],
  [0, "F9", "Fail"],
];

export function grade(total) {
  const row = SCALE.find(([min]) => total >= min) ?? SCALE[SCALE.length - 1];
  return { grade: row[1], remark: row[2] };
}

/** Checks a score sheet entry; null means "not entered yet". */
export function checkScore(value, max) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > max) throw new Error(`Scores must be whole numbers from 0 to ${max}.`);
  return n;
}

/** A report card from raw rows: [{ subjectId, ca, exam }] → per subject total/grade, plus average. */
export function reportCard(rows, subjects) {
  const lines = subjects.map((s) => {
    const r = rows.find((x) => x.subjectId === s.id);
    const total = r && r.ca !== null && r.exam !== null ? r.ca + r.exam : null;
    return { subjectId: s.id, subject: s.name, ca: r?.ca ?? null, exam: r?.exam ?? null, total, ...(total === null ? { grade: null, remark: null } : grade(total)) };
  });
  const done = lines.filter((l) => l.total !== null);
  return { lines, average: done.length ? Math.round((done.reduce((s, l) => s + l.total, 0) / done.length) * 10) / 10 : null };
}
