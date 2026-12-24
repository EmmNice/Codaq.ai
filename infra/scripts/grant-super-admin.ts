/**
 * Makes an existing staff account a super admin (or removes it). Super admins can't be created or
 * changed from the console on purpose; only someone with AWS access to this account can run this.
 *
 *   AWS_REGION=us-east-1 npx tsx scripts/grant-super-admin.ts <stage> <email> [--revoke]
 *
 * The account keeps no other role: a super admin already has every permission. The user is signed
 * out everywhere so the new role applies on their next sign-in.
 */
import {
  AdminAddUserToGroupCommand,
  AdminListGroupsForUserCommand,
  AdminRemoveUserFromGroupCommand,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
  ListUserPoolsCommand,
} from "@aws-sdk/client-cognito-identity-provider";

const [stage, email, flag] = process.argv.slice(2);
if (!stage || !email) {
  console.error("usage: grant-super-admin.ts <dev|prod|lab> <email> [--revoke]");
  process.exit(1);
}
const cognito = new CognitoIdentityProviderClient({});
const pools = await cognito.send(new ListUserPoolsCommand({ MaxResults: 60 }));
const poolId = pools.UserPools?.find((p) => p.Name === `codaq-${stage}-staff`)?.Id;
if (!poolId) throw new Error(`no staff pool for stage "${stage}"`);

const username = email.toLowerCase();
const groups = (await cognito.send(new AdminListGroupsForUserCommand({ UserPoolId: poolId, Username: username }))).Groups?.map((g) => g.GroupName!) ?? [];
if (flag === "--revoke") {
  for (const g of groups.filter((g) => g === "SUPER_ADMIN" || g === "ADMIN")) await cognito.send(new AdminRemoveUserFromGroupCommand({ UserPoolId: poolId, Username: username, GroupName: g }));
} else {
  for (const g of groups.filter((g) => g !== "SUPER_ADMIN")) await cognito.send(new AdminRemoveUserFromGroupCommand({ UserPoolId: poolId, Username: username, GroupName: g }));
  if (!groups.includes("SUPER_ADMIN")) await cognito.send(new AdminAddUserToGroupCommand({ UserPoolId: poolId, Username: username, GroupName: "SUPER_ADMIN" }));
}
await cognito.send(new AdminUserGlobalSignOutCommand({ UserPoolId: poolId, Username: username }));
const after = (await cognito.send(new AdminListGroupsForUserCommand({ UserPoolId: poolId, Username: username }))).Groups?.map((g) => g.GroupName) ?? [];
console.log(JSON.stringify({ stage, email: username, groups: after }));
