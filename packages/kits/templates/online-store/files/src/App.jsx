import { HashRouter, Route, Routes } from "react-router-dom";
import Layout from "./components/Layout.jsx";
import { DemoCheckout, PaymentReturn } from "./components/PaymentPages.jsx";
import Admin from "./pages/Admin.jsx";
import Cart from "./pages/Cart.jsx";
import Home from "./pages/Home.jsx";
import Track from "./pages/Track.jsx";

export default function App() {
  return (
    <HashRouter>
      <Layout>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/cart" element={<Cart />} />
          <Route path="/track" element={<Track />} />
          <Route path="/admin" element={<Admin />} />
          <Route path="/payment/return" element={<PaymentReturn successLink="/track" successLabel="Track your order" />} />
          <Route path="/demo-checkout/:reference" element={<DemoCheckout />} />
          <Route path="*" element={<Home />} />
        </Routes>
      </Layout>
    </HashRouter>
  );
}
