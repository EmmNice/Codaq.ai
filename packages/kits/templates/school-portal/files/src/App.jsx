import { useEffect, useState } from "react";
import { HashRouter, NavLink, Route, Routes, useNavigate } from "react-router-dom";
import { DemoCheckout, PaymentReturn } from "./components/PaymentPages.jsx";
import SignIn from "./components/SignIn.jsx";
import { Card, ErrorNote, Spinner, StatusBar } from "./components/ui.jsx";
import { APP_NAME } from "./config.js";
import { signOut } from "./lib/auth.js";
import { me } from "./lib/school-api.js";
import { useUser } from "./lib/session.js";
import Admin from "./pages/Admin.jsx";
import Parent from "./pages/Parent.jsx";
import Teacher from "./pages/Teacher.jsx";

const nav = ({ isActive }) => `whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium ${isActive ? "bg-brand-soft text-brand" : "text-slate-700"}`;

function Shell({ user }) {
  const navigate = useNavigate();
  const [roles, setRoles] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => void me().then(setRoles, setError), [user.id]);
  if (error) return <ErrorNote error={error} />;
  if (!roles) return <Spinner />;
  const home = roles.isParent ? <Parent /> : roles.teacherClasses.length ? <Teacher classes={roles.teacherClasses} /> : roles.isAdmin ? <Admin /> : <Card>Your number isn't linked to a student or class yet. Please contact the school office.</Card>;
  return (
    <>
      <nav className="mb-4 flex gap-1 overflow-x-auto">
        {roles.isParent && <NavLink to="/" end className={nav}>My children</NavLink>}
        {(roles.teacherClasses.length > 0 || roles.isAdmin) && <NavLink to="/scores" className={nav}>Scores</NavLink>}
        {roles.isAdmin && <NavLink to="/admin" className={nav}>School office</NavLink>}
        <button className="ml-auto px-3 text-sm text-slate-600 underline" onClick={() => signOut().then(() => navigate("/", { replace: true }))}>Sign out</button>
      </nav>
      <Routes>
        <Route path="/" element={home} />
        <Route path="/scores" element={<Teacher classes={roles.isAdmin ? null : roles.teacherClasses} />} />
        {roles.isAdmin && <Route path="/admin" element={<Admin />} />}
        <Route path="/payment/return" element={<PaymentReturn successLink="/" successLabel="Back to my children" />} />
        <Route path="/demo-checkout/:reference" element={<DemoCheckout />} />
        <Route path="*" element={home} />
      </Routes>
    </>
  );
}

export default function App() {
  const user = useUser();
  return (
    <HashRouter>
      <div className="flex min-h-screen flex-col">
        <StatusBar />
        <header className="border-b border-slate-200 bg-white"><div className="mx-auto max-w-3xl px-4 py-3 text-lg font-bold tracking-tight">{APP_NAME}</div></header>
        <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6">
          {user ? <Shell user={user} /> : (
            <div className="space-y-6">
              <section className="rounded-3xl bg-brand px-5 py-8 text-on-brand">
                <h1 className="text-3xl font-bold tracking-tight">Results, fees and school news in one place</h1>
                <p className="mt-2 text-white/85">Parents sign in with the phone number the school has on file. Teachers enter scores from any phone.</p>
              </section>
              <SignIn title="Sign in" subtitle="Demo: parent 0803 333 3333, teacher 0801 111 1111, office 0800 000 0000. Code 123456." />
            </div>
          )}
        </main>
      </div>
    </HashRouter>
  );
}
