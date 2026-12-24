import { Duration, RemovalPolicy, aws_dynamodb as dynamodb, aws_kms as kms, aws_s3 as s3, aws_secretsmanager as secrets } from "aws-cdk-lib";
import { Construct } from "constructs";
import type { StageConfig } from "../../config/stages.js";
import { resourceName } from "../shared.js";

/**
 * Persistent state: the single DynamoDB table (see packages/core/src/keys.ts for the key
 * design), private project storage, and the platform secret.
 */
export class Data extends Construct {
  readonly table: dynamodb.TableV2;
  readonly projectsBucket: s3.Bucket;
  readonly appSecret: secrets.Secret;
  /** Encrypts user-provided secrets: cloud deploy tokens and app environment variables. */
  readonly userSecretsKey: kms.Key;

  constructor(scope: Construct, id: string, config: StageConfig) {
    super(scope, id);
    const removalPolicy = config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY;

    this.table = new dynamodb.TableV2(this, "Table", {
      tableName: resourceName(config, "main"),
      partitionKey: { name: "PK", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "SK", type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      timeToLiveAttribute: "ttl",
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: config.retainData,
      removalPolicy,
      globalSecondaryIndexes: [
        {
          indexName: "GSI1",
          partitionKey: { name: "GSI1PK", type: dynamodb.AttributeType.STRING },
          sortKey: { name: "GSI1SK", type: dynamodb.AttributeType.STRING },
        },
        {
          indexName: "GSI2",
          partitionKey: { name: "GSI2PK", type: dynamodb.AttributeType.STRING },
          sortKey: { name: "GSI2SK", type: dynamodb.AttributeType.STRING },
        },
      ],
    });

    this.projectsBucket = new s3.Bucket(this, "Projects", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: config.retainData,
      removalPolicy,
      autoDeleteObjects: !config.retainData,
      lifecycleRules: [
        { abortIncompleteMultipartUploadAfter: Duration.days(1) },
        ...(config.retainData ? [{ noncurrentVersionExpiration: Duration.days(30) }] : []),
        // Bulk app exports are downloadable for 7 days; the files go a day later.
        { id: "exports", prefix: "exports/", expiration: Duration.days(8), ...(config.retainData ? { noncurrentVersionExpiration: Duration.days(1) } : {}) },
        // Voice clips and their transcripts are deleted right after use; this is the backstop.
        { id: "voice", prefix: "voice/", expiration: Duration.days(1), ...(config.retainData ? { noncurrentVersionExpiration: Duration.days(1) } : {}) },
        { id: "voice-out", prefix: "voice-out/", expiration: Duration.days(1), ...(config.retainData ? { noncurrentVersionExpiration: Duration.days(1) } : {}) },
        // Images and videos attached to chat messages: read by the agent, then kept a week for retries.
        { id: "attachments", prefix: "attachments/", expiration: Duration.days(7), ...(config.retainData ? { noncurrentVersionExpiration: Duration.days(1) } : {}) },
        { id: "video-work", prefix: "video-work/", expiration: Duration.days(1), ...(config.retainData ? { noncurrentVersionExpiration: Duration.days(1) } : {}) },
      ],
    });

    this.userSecretsKey = new kms.Key(this, "UserSecretsKey", {
      alias: `alias/${resourceName(config, "user-secrets")}`,
      description: "Encrypts user deploy tokens and project environment variables",
      enableKeyRotation: true,
      removalPolicy,
    });

    // Holds signupHmacKey (generated) plus the Bachs / GitHub credentials added by an operator.
    this.appSecret = new secrets.Secret(this, "AppSecret", {
      secretName: resourceName(config, "app"),
      description: "Codaq platform credentials. Keys: signupHmacKey, bachsSecretKey, bachsWebhookSecret, githubClientId, githubClientSecret.",
      generateSecretString: {
        secretStringTemplate: JSON.stringify({}),
        generateStringKey: "signupHmacKey",
        passwordLength: 64,
        excludePunctuation: true,
      },
      removalPolicy,
    });
  }
}
