import { HashRouter, Link, NavLink, Route, Routes } from "react-router-dom";
import { DemoCheckout, PaymentReturn } from "./components/PaymentPages.jsx";
import { StatusBar } from "./components/ui.jsx";
import { APP_NAME, KITCHEN } from "./config.js";
import { useBasket } from "./lib/basket.js";
import Checkout from "./pages/Checkout.jsx";
import Kitchen from "./pages/Kitchen.jsx";
import Menu from "./pages/Menu.jsx";
import Rider from "./pages/Rider.jsx";
import Track from "./pages/Track.jsx";
import { formatPhone } from "../shared/validation.js";

const nav = ({ isActive }) => `rounded-lg px-3 py-2 text-sm font-medium ${isActive ? "bg-brand-soft text-brand" : "text-slate-700"}`;

export default function App() {
  const count = useBasket().reduce((s, i) => s + i.quantity, 0);
  return (
    <HashRouter>
      <div className="flex min-h-screen flex-col">
        <StatusBar />
        <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/95 backdrop-blur">
          <div className="mx-auto flex max-w-3xl items-center justify-between gap-2 px-4 py-3">
            <Link to="/" className="truncate text-lg font-bold tracking-tight">{APP_NAME}</Link>
            <nav className="flex gap-1">
              <NavLink to="/track" className={nav}>Track</NavLink>
              <NavLink to="/checkout" className={nav} aria-label={`Basket, ${count} items`}>Basket{count > 0 && <span className="ml-1.5 rounded-full bg-brand px-2 py-0.5 text-xs text-on-brand">{count}</span>}</NavLink>
            </nav>
          </div>
        </header>
        <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6">
          <Routes>
            <Route path="/" element={<Menu />} />
            <Route path="/checkout" element={<Checkout />} />
            <Route path="/track" element={<Track />} />
            <Route path="/kitchen" element={<Kitchen />} />
            <Route path="/rider" element={<Rider />} />
            <Route path="/payment/return" element={<PaymentReturn successLink="/track" successLabel="Track your order" />} />
            <Route path="/demo-checkout/:reference" element={<DemoCheckout />} />
            <Route path="*" element={<Menu />} />
          </Routes>
        </main>
        <footer className="border-t border-slate-200 bg-white">
          <div className="mx-auto flex max-w-3xl flex-wrap justify-between gap-3 px-4 py-4 text-sm text-slate-600">
            <p>{KITCHEN.address} · <a className="underline" href={`tel:${KITCHEN.phone}`}>{formatPhone(KITCHEN.phone)}</a></p>
            <p className="flex gap-3"><Link className="underline" to="/kitchen">Kitchen</Link><Link className="underline" to="/rider">Riders</Link></p>
          </div>
        </footer>
      </div>
    </HashRouter>
  );
}
