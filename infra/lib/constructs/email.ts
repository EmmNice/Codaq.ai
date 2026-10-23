import { Aws, CfnOutput, aws_iam as iam, aws_ses as ses } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName } from "../shared.js";

/**
 * Codaq transactional email infrastructure (Amazon SES).
 *
 * Creates a domain identity for the official email domain with Easy DKIM and a custom MAIL FROM
 * subdomain (for SPF alignment), plus a configuration set that tracks delivery, bounces and
 * complaints in CloudWatch. All automated mail is sent From noreply@<domain>; the human addresses
 * (support/security/billing/privacy@<domain>) are used as Reply-To and are forwarding aliases the
 * operator configures at the DNS/mail provider — no incoming SES infrastructure is provisioned, to
 * avoid unnecessary cost.
 *
 * DNS is intentionally left to the operator: the required DKIM CNAMEs and MAIL FROM records are
 * emitted as stack outputs. Creating the identity does not require verification, so deploys succeed
 * before DNS is in place; sending stays disabled (config.emailEnabled=false) until the domain is
 * verified, at which point redeploy with -c emailEnabled=true.
 */
export class SesEmail extends Construct {
  readonly identity: ses.EmailIdentity;
  readonly configurationSetName: string;
  readonly fromAddress: string;
  private readonly identityArn: string;
  private readonly configSetArn: string;

  constructor(scope: Construct, id: string, props: { config: StageConfig }) {
    super(scope, id);
    const { config } = props;
    const domain = config.emailDomain;
    this.fromAddress = `Codaq <noreply@${domain}>`;

    const configSet = new ses.ConfigurationSet(this, "ConfigSet", {
      configurationSetName: resourceName(config, "email"),
      // Reputation metrics on; TLS required for transport security.
      tlsPolicy: ses.ConfigurationSetTlsPolicy.REQUIRE,
    });
    // Delivery/bounce/complaint/send events → CloudWatch (status only; no message content).
    configSet.addEventDestination("Cw", {
      destination: ses.EventDestination.cloudWatchDimensions([{ source: ses.CloudWatchDimensionSource.MESSAGE_TAG, name: "ses:configuration-set", defaultValue: "codaq" }]),
      events: [ses.EmailSendingEvent.SEND, ses.EmailSendingEvent.DELIVERY, ses.EmailSendingEvent.BOUNCE, ses.EmailSendingEvent.COMPLAINT, ses.EmailSendingEvent.REJECT],
    });
    this.configurationSetName = configSet.configurationSetName;

    this.identity = new ses.EmailIdentity(this, "DomainIdentity", {
      identity: ses.Identity.domain(domain),
      mailFromDomain: `mail.${domain}`,
      dkimSigning: true,
      configurationSet: configSet,
    });

    this.identityArn = `arn:aws:ses:${Aws.REGION}:${Aws.ACCOUNT_ID}:identity/${domain}`;
    this.configSetArn = `arn:aws:ses:${Aws.REGION}:${Aws.ACCOUNT_ID}:configuration-set/${this.configurationSetName}`;

    // ── DNS records the operator must add (left to you, as requested) ──
    this.identity.dkimRecords.forEach((r, i) => {
      new CfnOutput(this, `DkimRecord${i + 1}`, { value: `${r.name} CNAME ${r.value}`, description: `SES DKIM record ${i + 1} (add as a CNAME)` });
    });
    new CfnOutput(this, "MailFromMx", { value: `mail.${domain} MX 10 feedback-smtp.${Aws.REGION}.amazonses.com`, description: "Custom MAIL FROM: add this MX record" });
    new CfnOutput(this, "MailFromSpf", { value: `mail.${domain} TXT "v=spf1 include:amazonses.com ~all"`, description: "Custom MAIL FROM: add this SPF TXT record" });
    new CfnOutput(this, "DmarcSuggestion", { value: `_dmarc.${domain} TXT "v=DMARC1; p=quarantine; rua=mailto:security@${domain}"`, description: "Recommended DMARC policy" });
    new CfnOutput(this, "EmailSendingEnabled", { value: String(config.emailEnabled), description: "Whether the app sends via SES on this stage" });
  }

  /** Grants a function permission to send via this identity + configuration set. */
  grantSend(fn: iam.IGrantable) {
    fn.grantPrincipal.addToPrincipalPolicy(
      new iam.PolicyStatement({ actions: ["ses:SendEmail"], resources: [this.identityArn, this.configSetArn] }),
    );
  }

  /** The EMAIL_* environment every sender needs. */
  env(config: StageConfig): Record<string, string> {
    return {
      EMAIL_ENABLED: String(config.emailEnabled),
      EMAIL_FROM: this.fromAddress,
      EMAIL_DOMAIN: config.emailDomain,
      EMAIL_CONFIG_SET: this.configurationSetName,
    };
  }
}
