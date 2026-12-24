import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { backendMode } from "./lib/api.js";
import { registerDemo } from "./demo/index.js";
import "./styles.css";
import "./brand.css";

if (backendMode === "demo") registerDemo();

createRoot(document.getElementById("root")).render(<App />);
