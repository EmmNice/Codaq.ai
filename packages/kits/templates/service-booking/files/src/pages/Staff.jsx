import { useEffect, useState } from "react";
import SignIn from "../components/SignIn.jsx";
import { Badge, Button, Card, Empty, ErrorNote, Input, Money, Spinner } from "../components/ui.jsx";
import { TZ_OFFSET } from "../config.js";
import { signOut } from "../lib/auth.js";
import { setBookingStatus, staffSchedule } from "../lib/booking-api.js";
import { useUser } from "../lib/session.js";
import { localDate, localTime, STATUS_LABEL } from "../../shared/booking-rules.js";
import { formatPhone } from "../../shared/validation.js";

export default function Staff() {
  const user = useUser();
  const [date, setDate] = useState(localDate(Date.now(), TZ_OFFSET));
  const [bookings, setBookings] = useState(null);
  const [error, setError] = useState(null);
  const allowed = user && ["staff", "admin"].includes(user.role);
  const load = () => staffSchedule(date).then(setBookings, setError);
  useEffect(() => {
    if (allowed) void load();
  }, [allowed, date]);

  if (!user) return <SignIn title="Staff sign-in" subtitle="Use the phone number the owner added. Demo: 0800 000 0000." />;
  if (!allowed) return <Card className="space-y-3"><p>This page is for staff.</p><Button variant="secondary" onClick={signOut}>Sign out</Button></Card>;

  const move = async (id, status) => {
    setError(null);
    try {
      await setBookingStatus(id, status);
      await load();
    } catch (e) {
      setError(e);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">Schedule</h1>
        <Button variant="ghost" onClick={signOut}>Sign out</Button>
      </div>
      <Input type="date" aria-label="Day" value={date} onChange={(e) => setDate(e.target.value)} className="max-w-xs" />
      <ErrorNote error={error} />
      {!bookings ? <Spinner /> : bookings.length === 0 ? <Empty title="Nothing booked">Bookings for this day appear here.</Empty> : bookings.map((b) => (
        <Card key={b.id} className="space-y-2">
          <div className="flex items-center justify-between"><p className="font-semibold tabular-nums">{localTime(b.startsAt, TZ_OFFSET)} · {b.staffName}</p><Badge tone={b.status === "confirmed" ? "green" : "amber"}>{STATUS_LABEL[b.status]}</Badge></div>
          <p>{b.serviceName} · <Money minor={b.priceMinor} /></p>
          <p className="text-sm text-slate-600">{b.customer.name} · <a className="underline" href={`tel:${b.customer.phone}`}>{formatPhone(b.customer.phone)}</a>{b.note ? ` · ${b.note}` : ""}</p>
          {b.status === "confirmed" && (
            <div className="flex flex-wrap gap-2">
              <Button className="text-xs" onClick={() => move(b.id, "completed")}>Completed</Button>
              <Button variant="secondary" className="text-xs" onClick={() => move(b.id, "no_show")}>No-show</Button>
              <Button variant="secondary" className="text-xs" onClick={() => move(b.id, "cancelled")}>Cancel</Button>
            </div>
          )}
        </Card>
      ))}
    </div>
  );
}
