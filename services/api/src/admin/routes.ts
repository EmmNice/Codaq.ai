/**
 * Every Admin API route. Shared by the Lambda (services/api/src/admin/handler.ts) and the API
 * Gateway definition (infra/lib/constructs/admin-api.ts) so the two can never drift apart.
 * Keep this file free of imports.
 */
export const ADMIN_ROUTES = [
  ["GET", "/v1/me"],
  ["PUT", "/v1/me/profile"],
  ["GET", "/v1/overview"],
  // Users
  ["GET", "/v1/users"],
  ["GET", "/v1/users/{sub}"],
  ["POST", "/v1/users/{sub}/actions"],
  // Referrals: one account's referrals, the review queue, staff decisions
  ["GET", "/v1/users/{sub}/referrals"],
  ["GET", "/v1/referrals/review"],
  ["POST", "/v1/referrals/{sub}/actions"],
  // AI operations & agent monitoring
  ["GET", "/v1/ai"],
  ["GET", "/v1/ai/usage"],
  ["GET", "/v1/evals"],
  ["POST", "/v1/evals/run"],
  ["POST", "/v1/evals/stop"],
  ["GET", "/v1/outreach"],
  ["POST", "/v1/outreach/templates"],
  ["POST", "/v1/outreach/templates/delete"],
  ["POST", "/v1/outreach/preview"],
  ["POST", "/v1/outreach/test"],
  ["POST", "/v1/outreach/campaigns"],
  ["GET", "/v1/outreach/campaigns/{id}"],
  ["POST", "/v1/outreach/campaigns/{id}/retry"],
  ["POST", "/v1/outreach/campaigns/{id}/cancel"],
  ["GET", "/v1/outreach/staff"],
  // Email: Codaq's own emails to customers (announcements, promotions, important notices)
  ["GET", "/v1/email"],
  ["POST", "/v1/email/templates"],
  ["POST", "/v1/email/preview"],
  ["POST", "/v1/email/test"],
  ["POST", "/v1/email/campaigns"],
  ["GET", "/v1/email/campaigns/{id}"],
  ["POST", "/v1/email/campaigns/{id}/retry"],
  ["POST", "/v1/email/campaigns/{id}/cancel"],
  ["POST", "/v1/outreach/staff/{sub}"],
  ["GET", "/v1/generations"],
  ["GET", "/v1/generations/detail"],
  ["GET", "/v1/logs"],
  // Runtime
  ["GET", "/v1/runs"],
  ["GET", "/v1/runs/{sub}/{runId}/logs"],
  ["POST", "/v1/runs/{sub}/{runId}/stop"],
  // Projects & deployments
  ["GET", "/v1/projects"],
  ["GET", "/v1/projects/{sub}/{projectId}"],
  ["POST", "/v1/projects/{sub}/{projectId}/unpublish"],
  ["GET", "/v1/deployments"],
  ["GET", "/v1/published"],
  // Billing
  ["GET", "/v1/billing"],
  ["GET", "/v1/subscriptions"],
  ["POST", "/v1/subscriptions/{sub}/actions"],
  // Plans & models
  ["GET", "/v1/plans"],
  ["PUT", "/v1/plans/models"],
  // FraudShield & security
  ["GET", "/v1/fraud"],
  ["POST", "/v1/fraud/{alertId}/resolve"],
  ["GET", "/v1/security"],
  ["POST", "/v1/security/block-ip"],
  ["POST", "/v1/security/unblock-ip"],
  // Security & abuse prevention (admin/security.ts)
  ["GET", "/v1/security/overview"],
  ["GET", "/v1/security/events"],
  ["GET", "/v1/security/subjects/{subject}"],
  ["POST", "/v1/security/subjects/{subject}/clear"],
  ["POST", "/v1/security/subjects/{subject}/analyse"],
  ["POST", "/v1/security/accounts/{sub}/restriction"],
  ["POST", "/v1/security/accounts/{sub}/notes"],
  ["GET", "/v1/security/policy"],
  ["PUT", "/v1/security/policy"],
  // Credit allocation (Four-Eyes dual approval)
  ["GET", "/v1/credit-requests"],
  ["POST", "/v1/credit-requests"],
  ["GET", "/v1/credit-requests/{id}"],
  ["POST", "/v1/credit-requests/{id}/approve"],
  ["POST", "/v1/credit-requests/{id}/reject"],
  ["POST", "/v1/credit-requests/{id}/revoke"],
  // Support inbox
  ["GET", "/v1/support/tickets"],
  ["GET", "/v1/support/tickets/{ticketId}"],
  ["POST", "/v1/support/tickets/{ticketId}/reply"],
  ["POST", "/v1/support/tickets/{ticketId}/update"],
  ["POST", "/v1/support/tickets/{ticketId}/transfer"],
  ["POST", "/v1/support/tickets/{ticketId}/investigate"],
  ["GET", "/v1/support/assignees"],
  // Community: Codaq Ambassador applications
  ["GET", "/v1/ambassadors"],
  ["POST", "/v1/ambassadors/{sub}/decision"],
  // Knowledge base (support assistant)
  ["GET", "/v1/knowledge"],
  ["POST", "/v1/knowledge"],
  ["PUT", "/v1/knowledge/{articleId}"],
  ["DELETE", "/v1/knowledge/{articleId}"],
  ["POST", "/v1/knowledge/test"],
  // Cases (investigations)
  ["GET", "/v1/cases"],
  ["POST", "/v1/cases"],
  ["GET", "/v1/cases/{caseId}"],
  ["POST", "/v1/cases/{caseId}/notes"],
  ["POST", "/v1/cases/{caseId}/update"],
  // Staff & access management (Super Admin)
  ["GET", "/v1/staff"],
  ["POST", "/v1/staff/invite"],
  ["POST", "/v1/staff/{sub}/role"],
  ["POST", "/v1/staff/{sub}/revoke"],
  ["POST", "/v1/staff/{sub}/departments"],
  // Audit & settings
  ["GET", "/v1/audit"],
  ["GET", "/v1/settings"],
  ["PUT", "/v1/settings"],
  ["PUT", "/v1/settings/caps"],
  ["PUT", "/v1/settings/payments"],
] as const;
