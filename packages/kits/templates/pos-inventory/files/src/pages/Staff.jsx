import { useEffect, useState } from "react";
import { Button, Card, ErrorNote, Field, Input } from "../components/ui.jsx";
import { listStaff, setStaff } from "../lib/pos-api.js";
import { formatPhone } from "../../shared/validation.js";

export default function Staff() {
  const [staff, setList] = useState([]);
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState(null);
  const load = () => listStaff().then(setList, setError);
  useEffect(() => void load(), []);
  const change = async (body) => {
    setError(null);
    try {
      await setStaff(body);
      setPhone("");
      setName("");
      await load();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">Cashiers</h1>
      <Card className="space-y-3">
        <Field label="Name" id="sname"><Input id="sname" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Phone number" id="sphone" hint="They sign in with this number and a texted code."><Input id="sphone" type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        <ErrorNote error={error} />
        <Button onClick={() => change({ phone, name, role: "cashier" })}>Add cashier</Button>
      </Card>
      {staff.map((s) => (
        <Card key={s.id} className="flex items-center justify-between">
          <p>{s.name ?? "Cashier"} · {formatPhone(s.phone)}</p>
          <Button variant="secondary" className="text-xs" onClick={() => change({ phone: s.phone, role: "customer" })}>Remove</Button>
        </Card>
      ))}
    </div>
  );
}
