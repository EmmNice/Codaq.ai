import { Link, NavLink } from "react-router-dom";
import { APP_NAME, WHATSAPP } from "../config.js";
import { useCart } from "../lib/cart.js";
import { StatusBar } from "./ui.jsx";

const nav = ({ isActive }) => `rounded-lg px-3 py-2 text-sm font-medium ${isActive ? "bg-brand-soft text-brand" : "text-slate-700 hover:bg-slate-100"}`;

export default function Layout({ children }) {
  const count = useCart().reduce((s, i) => s + i.quantity, 0);
  return (
    <div className="flex min-h-screen flex-col">
      <StatusBar />
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-3 px-4 py-3">
          <Link to="/" className="text-lg font-bold tracking-tight text-slate-900">{APP_NAME}</Link>
          <nav className="flex items-center gap-1">
            <NavLink to="/track" className={nav}>Track order</NavLink>
            <NavLink to="/cart" className={nav} aria-label={`Cart, ${count} items`}>
              Cart{count > 0 && <span className="ml-1.5 rounded-full bg-brand px-2 py-0.5 text-xs text-on-brand">{count}</span>}
            </NavLink>
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-6">{children}</main>
      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-5 text-sm text-slate-600">
          <p>© {new Date().getFullYear()} {APP_NAME}. Prices in naira, VAT included.</p>
          <div className="flex gap-4">
            <a className="underline" href={`https://wa.me/${WHATSAPP.replace(/\D/g, "")}`} target="_blank" rel="noreferrer">Chat on WhatsApp</a>
            <Link className="underline" to="/admin">Owner</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
