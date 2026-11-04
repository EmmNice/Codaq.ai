import { HashRouter, Route, Routes } from "react-router-dom";
import Layout from "./components/Layout.jsx";
import SignIn from "./components/SignIn.jsx";
import { Card } from "./components/ui.jsx";
import Report from "./pages/Report.jsx";
import Staff from "./pages/Staff.jsx";
import Stock from "./pages/Stock.jsx";
import Till from "./pages/Till.jsx";
import { useUser } from "./lib/session.js";
import { APP_NAME } from "./config.js";

export default function App() {
  const user = useUser();
  if (!user)
    return (
      <div className="min-h-screen px-4 py-10">
        <Card className="mx-auto max-w-sm">
          <SignIn title={`${APP_NAME} till`} subtitle="Sign in with your phone number. Demo: owner 0800 000 0000, cashier 0801 111 1111." />
        </Card>
      </div>
    );
  if (!["cashier", "admin"].includes(user.role)) return <Card className="m-6">Ask the owner to add your number as a cashier.</Card>;
  return (
    <HashRouter>
      <Layout user={user}>
        <Routes>
          <Route path="/" element={<Till />} />
          <Route path="/report" element={<Report />} />
          {user.role === "admin" && <Route path="/stock" element={<Stock />} />}
          {user.role === "admin" && <Route path="/staff" element={<Staff />} />}
          <Route path="*" element={<Till />} />
        </Routes>
      </Layout>
    </HashRouter>
  );
}
