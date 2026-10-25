import { useEffect, useState } from "react";
import { Badge, Button, Card, ErrorNote, Input, Select, Spinner } from "../components/ui.jsx";
import { CA_MAX, CURRENT_TERM, EXAM_MAX } from "../config.js";
import { lookups, saveScores, scoreSheet } from "../lib/school-api.js";

/** `classes`: the teacher's classes (null = admin, all classes). */
export default function Teacher({ classes }) {
  const [meta, setMeta] = useState(null);
  const [classId, setClassId] = useState(classes?.[0] ?? "");
  const [subjectId, setSubjectId] = useState("");
  const [sheet, setSheet] = useState(null);
  const [draft, setDraft] = useState({});
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => void lookups().then((m) => (setMeta(m), setSubjectId(m.subjects[0]?.id ?? ""), setClassId((c) => c || m.classes[0]?.id || "")), setError), []);
  useEffect(() => {
    if (!classId) return;
    setSheet(null);
    scoreSheet(classId, CURRENT_TERM).then((s) => (setSheet(s), setDraft({})), setError);
  }, [classId]);
  if (!meta) return error ? <ErrorNote error={error} /> : <Spinner />;
  const visible = meta.classes.filter((c) => !classes || classes.includes(c.id));
  const value = (s, k) => draft[s.id]?.[k] ?? s.scores[subjectId]?.[k] ?? "";
  const set = (sid, k, v) => setDraft({ ...draft, [sid]: { ...draft[sid], [k]: v.replace(/\D/g, "").slice(0, 3) } });
  const save = async () => {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const entries = Object.entries(draft).map(([studentId, v]) => {
        const s = sheet.students.find((x) => x.id === studentId);
        return { studentId, subjectId, ca: v.ca ?? s.scores[subjectId]?.ca ?? null, exam: v.exam ?? s.scores[subjectId]?.exam ?? null };
      });
      setSheet(await saveScores(classId, CURRENT_TERM, entries));
      setDraft({});
      setSaved(true);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">Enter scores</h1>
      <div className="grid grid-cols-2 gap-3">
        <Select aria-label="Class" value={classId} onChange={(e) => setClassId(e.target.value)}>{visible.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        <Select aria-label="Subject" value={subjectId} onChange={(e) => (setSubjectId(e.target.value), setDraft({}))}>{meta.subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
      </div>
      {!sheet ? <Spinner /> : (
        <Card className="space-y-3">
          {sheet.published && <Badge tone="blue">Published: changes go through the school office</Badge>}
          <div className="grid grid-cols-[1fr_4.5rem_4.5rem] items-center gap-2 text-xs font-semibold text-slate-500"><span>Student</span><span>CA /{CA_MAX}</span><span>Exam /{EXAM_MAX}</span></div>
          {sheet.students.map((s) => (
            <div key={s.id} className="grid grid-cols-[1fr_4.5rem_4.5rem] items-center gap-2">
              <span className="truncate text-sm">{s.name}</span>
              <Input aria-label={`${s.name} CA`} inputMode="numeric" value={value(s, "ca")} onChange={(e) => set(s.id, "ca", e.target.value)} disabled={sheet.published && classes !== null} />
              <Input aria-label={`${s.name} exam`} inputMode="numeric" value={value(s, "exam")} onChange={(e) => set(s.id, "exam", e.target.value)} disabled={sheet.published && classes !== null} />
            </div>
          ))}
          <ErrorNote error={error} />
          {saved && <p className="text-sm text-emerald-700" role="status">Scores saved.</p>}
          <Button loading={busy} disabled={!Object.keys(draft).length} onClick={save}>Save scores</Button>
        </Card>
      )}
    </div>
  );
}
