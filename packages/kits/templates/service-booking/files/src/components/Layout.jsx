import { Link, NavLink } from "react-router-dom";
import { APP_NAME, BUSINESS } from "../config.js";
import { formatPhone } from "../../shared/validation.js";
import { StatusBar } from "./ui.jsx";

const nav = ({ isActive }) => `rounded-lg px-3 py-2 text-sm font-medium ${isActive ? "bg-brand-soft text-brand" : "text-slate-700 hover:bg-slate-100"}`;

export default function Layout({ children }) {
  return (
    <div className="flex min-h-screen flex-col">
      <StatusBar />
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-3">
          <Link to="/" className="text-lg font-bold tracking-tight">{APP_NAME}</Link>
          <NavLink to="/my-booking" className={nav}>My booking</NavLink>
        </div>
      </header>
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6">{children}</main>
      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-3xl flex-wrap justify-between gap-3 px-4 py-5 text-sm text-slate-600">
          <p>{BUSINESS.address} · <a className="underline" href={`tel:${BUSINESS.phone}`}>{formatPhone(BUSINESS.phone)}</a></p>
          <Link className="underline" to="/staff">Staff</Link>
        </div>
      </footer>
    </div>
  );
}
