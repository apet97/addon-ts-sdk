export function webhookExample(event, workspaceId) {
  const entity = { workspaceId, id: "item" };
  const user = { ...entity, email: "user@example.invalid", name: "Example" };
  const member = { ...entity, userId: "user" };
  const start = "2026-01-01T00:00:00Z",
    end = "2026-01-02T00:00:00Z";
  const dateRange = { start, end };
  if (/TIMER|TIME_ENTRY/.test(event))
    return {
      ...member,
      projectId: null,
      taskId: null,
      tagIds: [],
      description: "Test",
      timeInterval: { start, end: null, duration: null },
      billable: false,
      isLocked: false,
      hourlyRate: null,
      costRate: null,
      customFieldValues: [],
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
      clientId: "client",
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
      ownerId: "user",
      dateRange,
      status: {
        state: "PENDING",
        updatedBy: "user",
        updatedAt: start,
        note: "",
      },
    };
  if (event.startsWith("TIME_OFF"))
    return {
      ...member,
      policyId: "policy",
      timeZone: "UTC",
      halfDay: false,
      timeOffPeriod: { period: dateRange },
      note: null,
      balanceDiff: 1,
      createdAt: start,
      requesterUserId: "user",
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
    return { ...member, value: "1", note: "", updatedBy: "user" };
  if (event.startsWith("EXPENSE"))
    return {
      ...member,
      expenseId: "item",
      projectId: "project",
      categoryId: "category",
      date: start,
      notes: "",
      quantity: 1,
      billable: false,
      fileId: "file",
      total: 1,
    };
  if (event.startsWith("ASSIGNMENT"))
    return { ...member, projectId: "project", assignmentId: "item" };
  if (event.includes("RATE_UPDATED"))
    return {
      workspaceId,
      rateChangeSource: "USER",
      currency: { id: "currency", code: "EUR" },
      amount: 1,
      since: start,
      modifiedEntity: {
        userId: "user",
        hourlyRate: { amount: 1 },
        costRate: { amount: 1 },
        targetId: "entity",
        membershipType: "WORKSPACE",
        membershipStatus: "ACTIVE",
      },
    };
  return entity;
}
