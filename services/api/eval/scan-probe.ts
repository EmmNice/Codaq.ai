import { LambdaClient, InvokeCommand } from "@aws-sdk/client-lambda";
import { SAMPLES } from "../src/security/samples.js";
const l = new LambdaClient({ region: "us-east-1" });
const [core, iac] = process.argv.slice(2);
const s = SAMPLES.find((x) => x.id === "hardcoded-secret") ?? SAMPLES[0]!;
for (const [fn, tools] of [[core, ["gitleaks", "opengrep", "osv"]], [iac, ["trivy"]]] as const) {
  for (const run of ["cold", "warm"]) {
    const t = Date.now();
    const r = await l.send(new InvokeCommand({ FunctionName: fn, Payload: Buffer.from(JSON.stringify({ files: s.files, tools })) }));
    const out = JSON.parse(Buffer.from(r.Payload!).toString());
    console.log(fn.split("-").slice(1,3).join("-"), run, Date.now() - t, "ms", r.FunctionError ?? "", JSON.stringify(out.tools ?? out).slice(0, 400));
  }
}
