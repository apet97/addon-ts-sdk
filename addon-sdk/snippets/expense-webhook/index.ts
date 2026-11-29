import {
  ClockifyAddon,
  ClockifyManifest,
  type ClockifySignatureParser,
  type CreateClockifySignatureParserOptions,
  createClockifySignatureParser,
  ClockifyAddonClaims,
  ClockifyWebhook,
  ClockifyWebhookAuthTokenLookup,
  withClockifyVerifiedWebhookRequest,
} from "../../src";

export interface ExpenseWebhookPayload {
  id?: string;
  expenseId?: string;
  workspaceId?: string;
  userId?: string;
  date?: string;
  categoryId?: string;
  quantity?: number;
  billable?: boolean;
  total?: number;
}

export function resolveExpenseId(payload: ExpenseWebhookPayload | null | undefined): string | null {
  if (!payload) return null;
  if (typeof payload.id === "string" && payload.id.trim() !== "") return payload.id;
  if (typeof payload.expenseId === "string" && payload.expenseId.trim() !== "")
    return payload.expenseId;
  return null;
}

export type ConversionSource = "WEBHOOK_CREATED";
export type ConvertFn = (
  claims: ClockifyAddonClaims,
  expenseId: string,
  source: ConversionSource,
  eventType: string,
) => void | Promise<void>;

export interface ExpenseWebhookAddonOptions {
  key: string;
  name: string;
  baseUrl: string;
  publicKey?: CreateClockifySignatureParserOptions["publicKey"];
  signatureParser?: ClockifySignatureParser;
  getExpectedWebhookAuthToken: ClockifyWebhookAuthTokenLookup;
  onConvert: ConvertFn;
}

export function createExpenseWebhookAddon(
  opts: ExpenseWebhookAddonOptions,
): ClockifyAddon<ClockifyManifest<"1.5">> {
  const parser =
    opts.signatureParser ?? createClockifySignatureParser(opts.key, { publicKey: opts.publicKey });

  const manifest = ClockifyManifest.v1_5Builder()
    .key(opts.key)
    .name(opts.name)
    .baseUrl(opts.baseUrl)
    .requireProPlan()
    .scopes(["EXPENSE_READ", "EXPENSE_WRITE"])
    .build();

  const addon = new ClockifyAddon(manifest);

  const webhook = ClockifyWebhook.v1_5Builder()
    .event("EXPENSE_CREATED")
    .path("/webhook/expense-created")
    .build();

  addon.registerWebhook(
    webhook,
    withClockifyVerifiedWebhookRequest(
      parser,
      {
        expectedEventType: "EXPENSE_CREATED",
        getExpectedWebhookAuthToken: opts.getExpectedWebhookAuthToken,
      },
      async (req, claims, context) => {
        const expenseId = resolveExpenseId(req.body as ExpenseWebhookPayload | undefined);
        if (!expenseId) return { status: 200 };
        await opts.onConvert(claims, expenseId, "WEBHOOK_CREATED", context.eventType);
        return { status: 200 };
      },
    ),
  );

  return addon;
}
