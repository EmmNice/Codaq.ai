import json, subprocess, sys
main = 'import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);'
pkg = json.dumps({"dependencies": {"react": "^18.3.1", "react-dom": "^18.3.1"}})
cases = {
  "runtime-crash": "export default function App() { const items = undefined; return <ul>{items.map(i => <li key={i}>{i}</li>)}</ul>; }",
  "broken-image+overflow": 'export default function App() { return <main><h1>Shop</h1><img src="https://codaq-audit-nonexistent.invalid/x.jpg" alt="x" /><div style={{width: "1800px"}}>wide</div></main>; }',
  "failed-api-call": 'import { useEffect, useState } from "react";\nexport default function App() { const [s,setS]=useState("loading"); useEffect(()=>{fetch("https://httpbin.org/status/500").then(r=>setS(String(r.status)))},[]); return <p>Status: {s}</p>; }',
  "healthy": 'export default function App() { return <main className="p-8"><h1 className="text-3xl">Coffee</h1><p>Fresh beans daily.</p></main>; }',
}
for name, app in cases.items():
    for vp in ({"width": 1280, "height": 800}, {"width": 390, "height": 844}):
        if name != "broken-image+overflow" and vp["width"] == 390: continue
        req = {"files": {"index.html": '<div id="root"></div>', "src/main.jsx": main, "src/App.jsx": app, "package.json": pkg}, "viewport": vp}
        open("/tmp/breq.json", "w").write(json.dumps(req))
        subprocess.run(["aws", "lambda", "invoke", "--region", "us-east-1", "--function-name", "codaq-dev-browser-check", "--cli-read-timeout", "90", "--payload", "fileb:///tmp/breq.json", "/tmp/bout.json"], check=True, capture_output=True)
        r = json.load(open("/tmp/bout.json"))
        r.pop("text", None)
        print(f"{name} @{vp['width']}px ->", json.dumps({k: r.get(k) for k in ["ok", "rendered", "pageErrors", "consoleErrors", "failedRequests", "brokenImages", "horizontalOverflowPx", "durationMs"]})[:700])
