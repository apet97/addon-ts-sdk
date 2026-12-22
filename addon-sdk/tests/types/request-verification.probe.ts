import type {
  ClockifyAddonClaims,
  ClockifyHandler,
  ClockifyVerifiedComponentRequestOptions,
  ClockifyVerifiedWebhookRequestOptions,
  ClockifyPrivateKeyInput,
  ClockifyWebhookVerificationOptions,
} from "../../src";
import { signTestToken } from "../../src/testing";

const rawWebhookOptions: ClockifyWebhookVerificationOptions = {
  expectedEventType: "EXPENSE_CREATED",
  expectedWebhookAuthToken: "stored-token",
};

// @ts-expect-error raw webhook verification always requires a fixed stored token
const missingRawWebhookToken: ClockifyWebhookVerificationOptions = {
  expectedEventType: "EXPENSE_CREATED",
};

const fixedWebhookOptions: ClockifyVerifiedWebhookRequestOptions = {
  expectedEventType: "EXPENSE_CREATED",
  expectedWebhookAuthToken: "stored-token",
  onError: () => undefined,
};

const lookupWebhookOptions: ClockifyVerifiedWebhookRequestOptions = {
  expectedEventType: "EXPENSE_CREATED",
  getExpectedWebhookAuthToken: () => "stored-token",
};

// @ts-expect-error webhook wrappers must configure exactly one token source
const missingWebhookTokenSource: ClockifyVerifiedWebhookRequestOptions = {
  expectedEventType: "EXPENSE_CREATED",
};

// @ts-expect-error webhook wrappers must choose either a fixed token or a lookup, not both
const ambiguousWebhookOptions: ClockifyVerifiedWebhookRequestOptions = {
  expectedEventType: "EXPENSE_CREATED",
  expectedWebhookAuthToken: "stored-token",
  getExpectedWebhookAuthToken: () => "stored-token",
};

void rawWebhookOptions;
void missingRawWebhookToken;
void fixedWebhookOptions;
void lookupWebhookOptions;
void missingWebhookTokenSource;
void ambiguousWebhookOptions;

const pageRoles: ClockifyVerifiedComponentRequestOptions = {
  requiredRoles: ["OWNER", "ADMIN", "REGULAR_USER"],
};
const pageForNobody: ClockifyVerifiedComponentRequestOptions = {
  // @ts-expect-error the token of a team manager says REGULAR_USER, so this page would refuse everyone
  requiredRoles: ["TEAM_MANAGER"],
};
const neverTrue = (claims: ClockifyAddonClaims): boolean =>
  // @ts-expect-error no token names this role, so the comparison is never true
  claims.workspaceRole === "TEAM_MANAGER";

const testToken = (key: ClockifyPrivateKeyInput) =>
  // @ts-expect-error a test that signs this role proves nothing: Clockify never does
  signTestToken(key, "my-addon", { workspaceRole: "MEMBER" });

void testToken;
void pageRoles;
void pageForNobody;
void neverTrue;

const installedHandler: ClockifyHandler<"installed"> = (_request, context) => {
  const workspaceId: string = context.claims.workspaceId;
  const addonId: string = context.claims.addonId;
  const authToken: string = context.payload.authToken;
  void workspaceId;
  void addonId;
  void authToken;
  return { status: 200 };
};

const componentHandler: ClockifyHandler<"component"> = (_request, context) => {
  // @ts-expect-error component claims are not lifecycle-matched — workspaceId stays optional
  const workspaceId: string = context.claims.workspaceId;
  void workspaceId;
  return { status: 200 };
};

const webhookHandler: ClockifyHandler<"webhook"> = (_request, context) => {
  const eventType: string = context.eventType;
  void eventType;
  return { status: 200 };
};

void installedHandler;
void componentHandler;
void webhookHandler;
