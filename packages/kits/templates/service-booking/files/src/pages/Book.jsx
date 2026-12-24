import { useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Button, Card, ErrorNote, Field, Input, Money, Spinner } from "../components/ui.jsx";
import { BOOK_AHEAD_DAYS, OPENING_HOURS, TZ_OFFSET } from "../config.js";
import { SERVICES, STAFF } from "../data/services.js";
import { book, getTimes } from "../lib/booking-api.js";
import { startCheckout } from "../lib/payments.js";
import { formatWhen, localDate } from "../../shared/booking-rules.js";
import { isValidPhone } from "../../shared/validation.js";

function nextDays() {
  const out = [];
  for (let i = 0; i < Math.min(BOOK_AHEAD_DAYS, 14); i++) {
    const date = localDate(Date.now() + i * 86_400_000, TZ_OFFSET);
    const wd = new Date(`${date}T12:00:00Z`).getUTCDay();
    if (OPENING_HOURS[wd]) out.push(date);
  }
  return out;
}
const dayLabel = (date) => formatWhen(`${date}T11:00:00.000Z`, "+00:00").split(",")[0];

export default function Book() {
  const { serviceId } = useParams();
  const navigate = useNavigate();
  const service = SERVICES.find((s) => s.id === serviceId) ?? SERVICES[0];
  const days = useMemo(nextDays, []);
  const [staffId, setStaffId] = useState("");
  const [date, setDate] = useState(days[0]);
  const [times, setTimes] = useState(null);
  const [slot, setSlot] = useState(null);
  const [form, setForm] = useState({ name: "", phone: "", note: "" });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(null);

  useEffect(() => {
    setTimes(null);
    setSlot(null);
    getTimes(service.id, date, staffId).then(setTimes, setError);
  }, [service.id, date, staffId]);

  async function submit(e) {
    e.preventDefault();
    const next = {};
    if (!form.name.trim()) next.name = "Enter your name.";
    if (!isValidPhone(form.phone)) next.phone = "Enter a valid phone number, e.g. 0803 123 4567.";
    setErrors(next);
    if (Object.keys(next).length || !slot) return;
    setBusy(true);
    setError(null);
    try {
      const b = await book({ serviceId: service.id, staffId: staffId || undefined, startsAt: slot.startsAt, customer: { name: form.name, phone: form.phone }, note: form.note });
      if (b.status === "awaiting_deposit") await startCheckout({ purpose: "booking", purposeId: b.id, navigate });
      else setConfirmed(b);
    } catch (err) {
      setError(err);
      if (err.code === "SLOT_TAKEN") getTimes(service.id, date, staffId).then(setTimes);
    } finally {
      setBusy(false);
    }
  }

  if (confirmed)
    return (
      <Card className="space-y-2 text-center">
        <h1 className="text-xl font-bold">You're booked</h1>
        <p>{confirmed.serviceName} with {confirmed.staffName}, {formatWhen(confirmed.startsAt, TZ_OFFSET)}.</p>
        <p className="text-sm text-slate-600">Your code: <strong className="font-mono">{confirmed.code}</strong></p>
      </Card>
    );

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{service.name}</h1>
        <p className="text-slate-600"><Money minor={service.priceMinor} /> · {service.durationMin} minutes</p>
      </div>

      {service.staff.length > 1 && (
        <Field label="With" id="staff">
          <select id="staff" className="block min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="">Anyone available</option>
            {service.staff.map((id) => <option key={id} value={id}>{STAFF.find((s) => s.id === id)?.name}</option>)}
          </select>
        </Field>
      )}

      <div>
        <p className="mb-2 text-sm font-medium">Day</p>
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
          {days.map((d) => (
            <button key={d} onClick={() => setDate(d)} aria-pressed={d === date} className={`min-h-11 whitespace-nowrap rounded-xl px-3 text-sm font-medium ${d === date ? "bg-brand text-on-brand" : "bg-white ring-1 ring-slate-200"}`}>
              {dayLabel(d)}
            </button>
          ))}
        </div>
      </div>

      <div>
        <p className="mb-2 text-sm font-medium">Time</p>
        {!times ? (
          <Spinner />
        ) : times.length === 0 ? (
          <p className="text-sm text-slate-600">No free times this day. Try another day.</p>
        ) : (
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
            {times.map((t) => (
              <button key={t.startsAt} onClick={() => setSlot(t)} aria-pressed={slot?.startsAt === t.startsAt} className={`min-h-11 rounded-xl text-sm font-medium tabular-nums ${slot?.startsAt === t.startsAt ? "bg-brand text-on-brand" : "bg-white ring-1 ring-slate-200"}`}>
                {t.time}
              </button>
            ))}
          </div>
        )}
      </div>

      {slot && (
        <Card>
          <form onSubmit={submit} className="space-y-4" noValidate>
            <p className="font-medium">{formatWhen(slot.startsAt, TZ_OFFSET)}</p>
            <Field label="Your name" id="name" error={errors.name}><Input id="name" autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="Phone number" id="phone" error={errors.phone} hint="We'll send your confirmation and a reminder."><Input id="phone" type="tel" inputMode="tel" autoComplete="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
            <Field label="Anything we should know? (optional)" id="note"><Input id="note" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
            <ErrorNote error={error} />
            <Button type="submit" className="w-full" loading={busy}>Confirm booking</Button>
          </form>
        </Card>
      )}
    </div>
  );
}
