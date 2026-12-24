import { HashRouter, Route, Routes } from "react-router-dom";
import Layout from "./components/Layout.jsx";
import { DemoCheckout, PaymentReturn } from "./components/PaymentPages.jsx";
import Book from "./pages/Book.jsx";
import Home from "./pages/Home.jsx";
import MyBooking from "./pages/MyBooking.jsx";
import Staff from "./pages/Staff.jsx";

export default function App() {
  return (
    <HashRouter>
      <Layout>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/book/:serviceId" element={<Book />} />
          <Route path="/my-booking" element={<MyBooking />} />
          <Route path="/staff" element={<Staff />} />
          <Route path="/payment/return" element={<PaymentReturn successLink="/my-booking" successLabel="See your booking" />} />
          <Route path="/demo-checkout/:reference" element={<DemoCheckout />} />
          <Route path="*" element={<Home />} />
        </Routes>
      </Layout>
    </HashRouter>
  );
}
