import { useEffect } from "react";
import { NavLink } from "react-router-dom";
import { APP_NAME } from "../config.js";
import { useOnline } from "../hooks/useOnline.js";
import { signOut } from "../lib/auth.js";
import { syncQueue, useQueueSize } from "../lib/pos-api.js";
import { StatusBar } from "./ui.jsx";

const nav = ({ isActive }) => `whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium ${isActive ? "bg-brand-soft text-brand" : "text-slate-700"}`;

export default function Layout({ user, children }) {
  const online = useOnline();
  const queued = useQueueSize();
  // Send offline sales as soon as the connection is back, and every minute.
  useEffect(() => {
    if (!online || queued === 0) return undefined;
    void syncQueue();
    const t = setInterval(() => void syncQueue(), 60_000);
    return () => clearInterval(t);
  }, [online, queued]);
  return (
    <div className="flex min-h-screen flex-col">
      <StatusBar />
      {queued > 0 && <div className="bg-amber-100 px-4 py-1.5 text-center text-sm text-amber-900" role="status">{queued} sale{queued === 1 ? "" : "s"} saved on this device, will sync when online.</div>}
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-2 px-4 py-2">
          <p className="truncate font-bold">{APP_NAME}</p>
          <button className="text-sm text-slate-600 underline" onClick={signOut}>Sign out ({user.role === "admin" ? "owner" : "cashier"})</button>
        </div>
        <nav className="mx-auto flex max-w-5xl gap-1 overflow-x-auto px-3 pb-2">
          <NavLink to="/" end className={nav}>Till</NavLink>
          <NavLink to="/report" className={nav}>Today</NavLink>
          {user.role === "admin" && <NavLink to="/stock" className={nav}>Stock</NavLink>}
          {user.role === "admin" && <NavLink to="/staff" className={nav}>Cashiers</NavLink>}
        </nav>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-4">{children}</main>
    </div>
  );
}
