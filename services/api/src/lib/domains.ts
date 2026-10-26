/**
 * Custom domains for apps published on Codaq hosting (Codaq Cloud → Domains), with CloudFront
 * SaaS Manager: one multi-tenant distribution serves every connected domain; each domain is a
 * distribution tenant whose "slug" parameter points at the app's folder in the apps bucket, with
 * a certificate CloudFront requests and renews (HTTP validation once the DNS record is in place).
 *
 *   PROJECT#<projectId> / DOMAIN   { domain, tenantId, createdAt, sub }
 *
 * The user adds one CNAME record: <their domain> → the connection group's routing endpoint.
 * Apex domains (example.com) need a provider that supports ALIAS/ANAME/CNAME flattening.
 */
import {
  CloudFrontClient,
  CreateDistributionTenantCommand,
  DeleteDistributionTenantCommand,
  GetDistributionTenantCommand,
  GetManagedCertificateDetailsCommand,
  UpdateDistributionTenantCommand,
  VerifyDnsConfigurationCommand,
} from "@aws-sdk/client-cloudfront";
import { resolve4, resolveCname } from "node:dns/promises";
import { DeleteCommand, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, nowIso } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";

const cf = new CloudFrontClient({ region: "us-east-1" });
const key = (projectId: string) => ({ PK: `PROJECT#${projectId}`, SK: "DOMAIN" });

export interface DomainState {
  domain: string;
  /** What the user must do or wait for. */
  status: "dns_needed" | "certificate_pending" | "active" | "failed" | "removing";
  message: string;
  dns: { type: "CNAME"; name: string; value: string };
  certificate?: string;
  apex: boolean;
}

export function domainsConfigured(): boolean {
  return Boolean(process.env.TENANT_DISTRIBUTION_ID && process.env.ROUTING_ENDPOINT && process.env.CONNECTION_GROUP_ID);
}

/** Lower-cased hostname, or an error the user can act on. */
export function normalizeDomain(input: string): string {
  const d = input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/\.$/, "");
  if (d.length > 253 || !/^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/.test(d) || !/\.[a-z]{2,63}$/.test(d)) {
    throw new HttpError(400, "INVALID_DOMAIN", "Enter a domain like app.yourbusiness.com.");
  }
  if (/(^|\.)(codaq\.com|getcodaq\.com|cloudfront\.net|amazonaws\.com|localhost)$/.test(d)) throw new HttpError(400, "INVALID_DOMAIN", "Use a domain you own.");
  return d;
}

/** Rough apex check (two labels, or three for common second-level suffixes like .co.uk / .com.ng). */
const isApex = (d: string) => {
  const parts = d.split(".");
  return parts.length === 2 || (parts.length === 3 && /^(co|com|org|net|gov|edu|ac)$/.test(parts[1]!));
};

export async function getDomain(projectId: string): Promise<DomainState | null> {
  const item = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: key(projectId) }))).Item;
  if (!item) return null;
  const domain = String(item.domain);
  const dns = { type: "CNAME" as const, name: domain, value: env.required("ROUTING_ENDPOINT") };
  const base = { domain, dns, apex: isApex(domain) };
  // Step 1: CloudFront only accepts a domain that already points at it, so the tenant (and its
  // certificate) is created once the user's DNS record is visible.
  if (!item.tenantId) {
    const pointed = await pointsAtCloudFront(domain, dns.value);
    if (!pointed) return { ...base, status: "dns_needed", message: "Add the DNS record below where you bought the domain. Codaq checks it every few seconds; it can take from a few minutes to a few hours to be seen." };
    const created = await createTenant(String(item.projectId ?? projectId), String(item.slug), domain).catch((e) => e as Error);
    if (created instanceof Error) {
      if (created instanceof HttpError) return { ...base, status: "failed", message: created.message };
      return { ...base, status: "dns_needed", message: "The DNS record is in place; CloudFront hasn't seen it yet. This usually clears within a few minutes." };
    }
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...item, tenantId: created } }));
    return { ...base, status: "certificate_pending", message: "DNS is set up. CloudFront is issuing the SSL certificate; this usually takes 5 to 30 minutes." };
  }
  if (item.removing) {
    await finishRemoval(projectId, String(item.tenantId)).catch(() => undefined);
    return { ...base, status: "removing", message: "Disconnecting. This takes a few minutes." };
  }
  const tenantId = String(item.tenantId);
  const [cert, dnsCheck] = await Promise.all([
    cf.send(new GetManagedCertificateDetailsCommand({ Identifier: tenantId })).then((r) => r.ManagedCertificateDetails).catch(() => undefined),
    cf.send(new VerifyDnsConfigurationCommand({ Identifier: tenantId, Domain: domain })).then((r) => r.DnsConfigurationList?.[0]).catch(() => undefined),
  ]);
  const certStatus = cert?.CertificateStatus;
  if (certStatus === "issued") return { ...base, status: "active", certificate: certStatus, message: `Live at https://${domain} with a free SSL certificate.` };
  if (certStatus === "failed" || certStatus === "validation-timed-out" || certStatus === "revoked")
    return { ...base, status: "failed", certificate: certStatus, message: "The SSL certificate couldn't be issued. Check the DNS record, then disconnect and connect the domain again." };
  if (dnsCheck?.Status !== "valid-configuration")
    return { ...base, status: "dns_needed", certificate: certStatus, message: `Add the DNS record below at your domain provider. ${dnsCheck?.Reason ? `(${dnsCheck.Reason}) ` : ""}It can take from a few minutes to a few hours to work.` };
  return { ...base, status: "certificate_pending", certificate: certStatus, message: "DNS is set up. CloudFront is issuing the SSL certificate; this usually takes 5 to 30 minutes." };
}

export async function connectDomain(sub: string, projectId: string, slug: string | undefined, input: string): Promise<DomainState> {
  if (!domainsConfigured()) throw new HttpError(503, "DOMAINS_UNAVAILABLE", "Custom domains aren't available right now.");
  if (!slug) throw new HttpError(400, "NOT_PUBLISHED", "Publish the app first, then connect your domain.");
  const domain = normalizeDomain(input);
  const existing = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: key(projectId) }))).Item;
  if (existing && !existing.removing) throw new HttpError(409, "DOMAIN_EXISTS", `This app is already connected to ${existing.domain}. Disconnect it first.`);
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...key(projectId), type: "DOMAIN", domain, projectId, slug, sub, createdAt: nowIso() } }));
  return (await getDomain(projectId))!;
}

/** True when the domain's DNS reaches the routing endpoint (CNAME, or ALIAS/flattened A records). */
async function pointsAtCloudFront(domain: string, endpoint: string): Promise<boolean> {
  const cname = await resolveCname(domain).catch(() => [] as string[]);
  if (cname.some((c) => c.toLowerCase().replace(/\.$/, "") === endpoint.toLowerCase())) return true;
  const [mine, theirs] = await Promise.all([resolve4(domain).catch(() => [] as string[]), resolve4(endpoint).catch(() => [] as string[])]);
  return mine.length > 0 && mine.some((ip) => theirs.includes(ip));
}

async function createTenant(projectId: string, slug: string, domain: string): Promise<string> {
  try {
    const r = await cf.send(
      new CreateDistributionTenantCommand({
        DistributionId: env.required("TENANT_DISTRIBUTION_ID"),
        ConnectionGroupId: env.required("CONNECTION_GROUP_ID"),
        Name: `p-${projectId}-${Date.now().toString(36)}`,
        Domains: [{ Domain: domain }],
        Parameters: [{ Name: "slug", Value: slug }],
        ManagedCertificateRequest: { ValidationTokenHost: "cloudfront", PrimaryDomainName: domain, CertificateTransparencyLoggingPreference: "enabled" },
        Enabled: true,
        Tags: { Items: [{ Key: "codaq-project", Value: projectId }, { Key: "codaq-stage", Value: env.stage }] },
      }),
    );
    return r.DistributionTenant!.Id!;
  } catch (e) {
    const name = (e as { name?: string }).name ?? "";
    const msg = (e as Error).message ?? "";
    console.warn("create tenant failed", { name, msg: msg.slice(0, 300) });
    if (/CNAMEAlreadyExists|already associated|DomainConflict|already in use/i.test(`${name} ${msg}`)) throw new HttpError(409, "DOMAIN_IN_USE", "That domain is already connected to another site on CloudFront. Remove it there first.");
    throw e;
  }
}

/** Disables the tenant, then deletes it once CloudFront has deployed the change. */
export async function removeDomain(projectId: string): Promise<void> {
  const item = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: key(projectId) }))).Item;
  if (!item) return;
  if (!item.tenantId) {
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: key(projectId) }));
    return;
  }
  const tenantId = String(item.tenantId);
  const t = await cf.send(new GetDistributionTenantCommand({ Identifier: tenantId })).catch(() => null);
  if (t?.DistributionTenant?.Enabled) {
    const tenant = t.DistributionTenant;
    await cf.send(
      new UpdateDistributionTenantCommand({
        Id: tenantId,
        IfMatch: t.ETag!,
        Enabled: false,
        Domains: tenant.Domains?.map((d) => ({ Domain: d.Domain! })),
        Parameters: tenant.Parameters,
        ConnectionGroupId: tenant.ConnectionGroupId,
      }),
    );
  }
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...item, removing: nowIso() } }));
  await finishRemoval(projectId, tenantId).catch(() => undefined);
}

async function finishRemoval(projectId: string, tenantId: string) {
  const t = await cf.send(new GetDistributionTenantCommand({ Identifier: tenantId })).catch((e) => ((e as { name?: string }).name === "EntityNotFound" ? "gone" : null));
  if (t !== "gone") {
    if (!t?.DistributionTenant || t.DistributionTenant.Enabled || t.DistributionTenant.Status !== "Deployed") return;
    await cf.send(new DeleteDistributionTenantCommand({ Id: tenantId, IfMatch: t.ETag! }));
  }
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: key(projectId) }));
}
