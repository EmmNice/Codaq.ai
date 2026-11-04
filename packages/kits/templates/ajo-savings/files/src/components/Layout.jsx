import { Link, useNavigate } from "react-router-dom";
import { APP_NAME } from "../config.js";
import { signOut } from "../lib/auth.js";
import { StatusBar } from "./ui.jsx";

export default function Layout({ user, children }) {
  const navigate = useNavigate();
  const leave = async () => {
    await signOut();
    navigate("/", { replace: true });
  };
  return (
    <div className="flex min-h-screen flex-col">
      <StatusBar />
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-3">
          <Link to="/" className="text-lg font-bold tracking-tight">{APP_NAME}</Link>
          {user && <button className="text-sm text-slate-600 underline" onClick={leave}>Sign out</button>}
        </div>
      </header>
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6">{children}</main>
      <footer className="border-t border-slate-200 bg-white px-4 py-4 text-center text-xs text-slate-500">Everyone in a group sees the same record of contributions and payouts.</footer>
    </div>
  );
}
