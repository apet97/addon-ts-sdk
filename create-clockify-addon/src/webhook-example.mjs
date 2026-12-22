const id = (name) => Buffer.from(name).toString("hex").padStart(24, "0");

export function webhookExample(event, workspaceId) {
  const entity = { workspaceId, id: id("item") };
  const user = { ...entity, email: "user@example.invalid", name: "Example" };
  const member = { ...entity, userId: id("user") };
  const start = "2026-01-01T00:00:00Z",
    end = "2026-01-02T00:00:00Z";
  const dateRange = { start, end };
  if (/TIMER|TIME_ENTRY/.test(event))
    return {
      ...member,
      projectId: null,
      task: null,
      tags: [],
      description: "Test",
      timeInterval: { start, end: null, duration: null },
      billable: false,
      isLocked: false,
      hourlyRate: null,
      costRate: null,
      customFieldValues: [],
      // Only a split names its task and tags by ID too.
      ...(event === "TIME_ENTRY_SPLIT" && { taskId: null, tagIds: null }),
    };
  if (event.includes("INVOICE"))
    return {
      ...member,
      number: "1",
      status: "DRAFT",
      issuedDate: start,
      dueDate: end,
      subtotal: 1,
      discount: 0,
      tax: 0,
      tax2: 0,
      discountAmount: 0,
      taxAmount: 0,
      tax2Amount: 0,
      amount: 1,
      currency: "EUR",
      subject: "Test",
      note: "",
      clientId: id("client"),
      clientName: "Client",
      clientAddress: "",
      items: [],
    };
  if (event.startsWith("USER_GROUP"))
    return { ...entity, name: "Group", userIds: [], teamManagers: [] };
  if (event.startsWith("USER_"))
    return { ...user, oldEmail: "old@example.invalid" };
  if (event.includes("USERS_"))
    return {
      workspaceId,
      inviter: user,
      invitedUserEmails: [],
      invitedUserNames: [],
    };
  if (event.includes("APPROVAL"))
    return {
      ...entity,
      ownerId: id("user"),
      dateRange,
      status: {
        state: "PENDING",
        updatedBy: id("user"),
        updatedAt: start,
        note: "",
      },
    };
  if (event.startsWith("TIME_OFF"))
    return {
      ...member,
      policyId: id("policy"),
      timeZone: "UTC",
      halfDay: false,
      timeOffPeriod: { period: dateRange },
      note: null,
      balanceDiff: 1,
      createdAt: start,
      requesterUserId: id("user"),
      excludeDays: [],
      negativeBalanceUsed: 0,
      balanceValueAtRequest: 10,
      status: {
        statusType: "PENDING",
        changedByUserId: null,
        changedByUserName: null,
        changedAt: null,
        note: null,
      },
    };
  if (event === "BALANCE_UPDATED")
    return { ...member, value: "1", note: "", updatedBy: id("user") };
  if (event.startsWith("EXPENSE"))
    return {
      ...member,
      expenseId: id("item"),
      projectId: id("project"),
      categoryId: id("category"),
      date: start,
      notes: "",
      quantity: 1,
      billable: false,
      fileId: "file",
      total: 1,
    };
  if (event.startsWith("ASSIGNMENT"))
    return { ...member, projectId: id("project"), assignmentId: id("item") };
  if (event.includes("RATE_UPDATED"))
    return {
      workspaceId,
      rateChangeSource: "USER",
      currency: { id: id("currency"), code: "EUR" },
      amount: 1,
      since: start,
      modifiedEntity: {
        userId: id("user"),
        hourlyRate: { amount: 1 },
        costRate: { amount: 1 },
        targetId: id("entity"),
        membershipType: "WORKSPACE",
        membershipStatus: "ACTIVE",
      },
    };
  return entity;
}

const tables = [
  [/TIMER|TIME_ENTRY/, "entries"],
  [/PROJECT/, "projects"],
  [/CLIENT/, "clients"],
  [/TAG/, "tags"],
];

/**
 * The payload fields that name a record which the emulator holds, as the generated end-to-end test sends them: a
 * handler that reads the record of a new one again must find it.
 */
export function heldRecord(event, state) {
  const table = tables.find(([pattern]) => pattern.test(event))?.[1];
  const { id, userId } = state[table]?.[0] ?? {};
  return { ...(id && { id }), ...(userId && { userId }) };
}
