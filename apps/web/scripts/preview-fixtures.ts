/**
 * Realistic apps of the kind the agent generates, used to verify the live preview renders
 * them in a real browser (see scripts/verify-preview.ts). Each fixture lists text that must
 * appear on screen.
 */
export interface Fixture {
  name: string;
  files: Record<string, string>;
  expectText: string[];
}

const html = (title: string) => `<!doctype html><html><head><title>${title}</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>`;
const main = `import React from "react";\nimport ReactDOM from "react-dom/client";\nimport App from "./App.jsx";\nimport "./index.css";\n\nReactDOM.createRoot(document.getElementById("root")).render(<React.StrictMode><App /></React.StrictMode>);\n`;

export const FIXTURES: Fixture[] = [
  {
    name: "dashboard (recharts + lucide)",
    expectText: ["Revenue", "Active users"],
    files: {
      "index.html": html("Dashboard"),
      "package.json": JSON.stringify({ dependencies: { react: "^18.3.1", "react-dom": "^18.3.1", recharts: "^2.12.7", "lucide-react": "^0.460.0" } }),
      "src/index.css": "@tailwind base;\n@tailwind components;\n@tailwind utilities;\n",
      "src/main.jsx": main,
      "src/App.jsx": `import { DollarSign, Users } from "lucide-react";
import { LineChart, Line, XAxis, YAxis, ResponsiveContainer, Tooltip } from "recharts";
import StatCard from "./components/StatCard";

const data = [{ m: "Jan", v: 12 }, { m: "Feb", v: 18 }, { m: "Mar", v: 15 }, { m: "Apr", v: 24 }];

export default function App() {
  return (
    <div className="min-h-screen bg-slate-50 p-8">
      <div className="grid grid-cols-2 gap-4">
        <StatCard icon={DollarSign} label="Revenue" value="$24k" />
        <StatCard icon={Users} label="Active users" value="1,204" />
      </div>
      <div className="mt-6 h-64 rounded-xl bg-white p-4">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data}><XAxis dataKey="m" /><YAxis /><Tooltip /><Line dataKey="v" stroke="#6366f1" /></LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
`,
      "src/components/StatCard.jsx": `export default function StatCard({ icon: Icon, label, value }) {
  return (
    <div className="flex items-center gap-3 rounded-xl bg-white p-4 shadow-sm">
      <Icon className="h-5 w-5 text-indigo-500" />
      <div><p className="text-sm text-slate-500">{label}</p><p className="text-xl font-bold">{value}</p></div>
    </div>
  );
}
`,
    },
  },
  {
    name: "multi-page (react-router BrowserRouter + localStorage)",
    expectText: ["Home page", "Tasks: 0"],
    files: {
      "index.html": html("Router app"),
      "package.json": JSON.stringify({ dependencies: { react: "^18.3.1", "react-dom": "^18.3.1", "react-router-dom": "^6.26.2" } }),
      "src/main.jsx": `import { createRoot } from "react-dom/client";\nimport { BrowserRouter } from "react-router-dom";\nimport App from "./App";\n\ncreateRoot(document.getElementById("root")).render(<BrowserRouter><App /></BrowserRouter>);\n`,
      "src/App.jsx": `import { Routes, Route, Link } from "react-router-dom";
import { useEffect, useState } from "react";

function Home() {
  const [tasks, setTasks] = useState(() => JSON.parse(localStorage.getItem("tasks") || "[]"));
  useEffect(() => localStorage.setItem("tasks", JSON.stringify(tasks)), [tasks]);
  return <div><h1>Home page</h1><p>Tasks: {tasks.length}</p><button onClick={() => setTasks([...tasks, "x"])}>Add</button></div>;
}

export default function App() {
  return (
    <div>
      <nav><Link to="/">Home</Link> <Link to="/about">About</Link></nav>
      <Routes><Route path="/" element={<Home />} /><Route path="/about" element={<p>About us</p>} /></Routes>
    </div>
  );
}
`,
    },
  },
  {
    name: "typescript + framer-motion + @/ alias",
    expectText: ["Welcome to Acme"],
    files: {
      "index.html": html("TS app"),
      "package.json": JSON.stringify({ dependencies: { react: "^18.3.1", "react-dom": "^18.3.1", "framer-motion": "^11.3.0", clsx: "^2.1.1" } }),
      "src/main.tsx": `import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")!).render(<App />);\n`,
      "src/App.tsx": `import { motion } from "framer-motion";
import { Hero } from "@/components/Hero";

export default function App(): JSX.Element {
  return <motion.main initial={{ opacity: 0 }} animate={{ opacity: 1 }}><Hero title="Welcome to Acme" /></motion.main>;
}
`,
      "src/components/Hero.tsx": `import clsx from "clsx";
interface Props { title: string }
export function Hero({ title }: Props) {
  return <h1 className={clsx("text-4xl font-bold", "text-slate-900")}>{title}</h1>;
}
`,
    },
  },
  {
    name: "full-stack project (frontend + server folder + missing assets)",
    expectText: ["Order coffee"],
    files: {
      "index.html": html("Coffee"),
      "package.json": JSON.stringify({ dependencies: { react: "^18.3.1", "react-dom": "^18.3.1", axios: "^1.7.7", "react-hot-toast": "^2.4.1" } }),
      "server/index.js": `import express from "express";\nimport db from "./db.js";\nconst app = express();\napp.listen(process.env.PORT || 3001);\n`,
      "src/main.jsx": main,
      "src/index.css": "body { font-family: system-ui; }",
      "src/App.jsx": `import { useState } from "react";
import axios from "axios";
import toast, { Toaster } from "react-hot-toast";
import logo from "./assets/logo.png";

export default function App() {
  const [busy, setBusy] = useState(false);
  const order = async () => {
    setBusy(true);
    try { await axios.post(import.meta.env.VITE_API_URL + "/orders", {}); } catch { toast.error("Server not running in preview"); }
    setBusy(false);
  };
  return (
    <div className="p-10">
      <Toaster />
      <img src={logo} alt="logo" className="h-10 w-10" />
      <button onClick={order} disabled={busy} className="rounded bg-amber-700 px-4 py-2 text-white">Order coffee</button>
    </div>
  );
}
`,
    },
  },
  {
    name: "aliased HashRouter, Link, no package.json (regression)",
    expectText: ["Still Water", "Classes"],
    files: {
      "index.html": html("Yoga"),
      "src/main.jsx": main,
      "src/App.jsx": `import { HashRouter as Router, Route, Routes, Link } from "react-router-dom";
const Home = () => <section><h1>Still Water</h1><Link to="/classes">Classes</Link></section>;
export default function App() {
  return <Router><Routes><Route path="/" element={<Home />} /><Route path="/classes" element={<p>Schedule</p>} /></Routes></Router>;
}
`,
    },
  },
  {
    name: "app without main entry (auto-mount)",
    expectText: ["Hello from App"],
    files: { "src/App.jsx": "export default function App() { return <h1 className='p-8 text-3xl'>Hello from App</h1>; }" },
  },
];
