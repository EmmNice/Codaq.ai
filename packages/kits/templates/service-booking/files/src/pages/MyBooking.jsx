import { useState } from "react";
import { Badge, Button, Card, ErrorNote, Field, Input } from "../components/ui.jsx";
import { CANCEL_HOURS, TZ_OFFSET } from "../config.js";
import { cancel, lookup } from "../lib/booking-api.js";
import { formatWhen, STATUS_LABEL } from "../../shared/booking-rules.js";

export default function MyBooking() {
  const [code, setCode] = useState("");
  const [phone, setPhone] = useState("");
  const [booking, setBooking] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn) => {
    setBusy(true);
    setError(null);
    try {
      setBooking(await fn());
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-md space-y-5">
      <h1 className="text-2xl font-bold tracking-tight">Your booking</h1>
      <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), run(() => lookup(code, phone)))}>
        <Field label="Booking code" id="code"><Input id="code" placeholder="BK-7KX3Q2" value={code} onChange={(e) => setCode(e.target.value)} required /></Field>
        <Field label="Phone number" id="phone"><Input id="phone" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} required /></Field>
        <Button type="submit" className="w-full" loading={busy}>Find booking</Button>
      </form>
      <ErrorNote error={error} />
      {booking && (
        <Card className="space-y-2">
          <div className="flex items-center justify-between"><p className="font-mono font-semibold">{booking.code}</p><Badge tone={booking.status === "confirmed" ? "green" : booking.status === "cancelled" ? "red" : "amber"}>{STATUS_LABEL[booking.status]}</Badge></div>
          <p>{booking.serviceName} with {booking.staffName}</p>
          <p className="text-slate-600">{formatWhen(booking.startsAt, TZ_OFFSET)}</p>
          {["confirmed", "awaiting_deposit"].includes(booking.status) && (
            <>
              <p className="text-xs text-slate-500">You can cancel up to {CANCEL_HOURS} hours before. Deposits are kept for late cancellations.</p>
              <Button variant="secondary" loading={busy} onClick={() => run(() => cancel(booking.code, phone))}>Cancel booking</Button>
            </>
          )}
        </Card>
      )}
    </div>
  );
}
