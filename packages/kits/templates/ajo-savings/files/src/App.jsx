import { HashRouter, Route, Routes } from "react-router-dom";
import Layout from "./components/Layout.jsx";
import { DemoCheckout, PaymentReturn } from "./components/PaymentPages.jsx";
import SignIn from "./components/SignIn.jsx";
import Group from "./pages/Group.jsx";
import Home from "./pages/Home.jsx";
import { useUser } from "./lib/session.js";

export default function App() {
  const user = useUser();
  return (
    <HashRouter>
      <Layout user={user}>
        {!user ? (
          <div className="space-y-6">
            <section className="rounded-3xl bg-brand px-5 py-8 text-on-brand">
              <h1 className="text-3xl font-bold tracking-tight">Your ajo, with records everyone trusts</h1>
              <p className="mt-2 text-white/85">Set the amount, invite members, draw the payout order fairly, and see every contribution and payout in one place.</p>
            </section>
            <SignIn title="Sign in" subtitle="Use your phone number. Demo: 0800 000 0000 or 0801 111 1111, code 123456." />
          </div>
        ) : (
          <Routes>
            <Route path="/" element={<Home user={user} />} />
            <Route path="/groups/:id" element={<Group user={user} />} />
            <Route path="/payment/return" element={<PaymentReturn successLink="/" successLabel="Back to my groups" />} />
            <Route path="/demo-checkout/:reference" element={<DemoCheckout />} />
            <Route path="*" element={<Home user={user} />} />
          </Routes>
        )}
      </Layout>
    </HashRouter>
  );
}
