/** The operations that write an expense. Its `amount` is the only money field that Clockify takes in major units. */
const expenseWrites = ["expenses.create", "expenses.update"];

/** What the stub of a handler says below the call of such an operation. */
export const expenseNote = (operation) =>
  expenseWrites.includes(operation)
    ? [
        "  amount: in major units, 12.5 is 12.50; in a category with a unit price, the number of units. The total in the answer is in minor units: 1250.",
      ]
    : [];
