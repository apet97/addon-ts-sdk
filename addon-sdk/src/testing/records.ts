/** The records of the emulator that a rule reads most, as `world.clock.state` holds them. */

interface Rate {
  /** In minor units, such as cents. */
  readonly amount: number;
  readonly currency: string;
}

/** A time entry in `world.clock.state.entries`. A record that the suite gives can leave out what is optional here. */
export type InvariantEntry = {
  readonly id: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly description?: string | null;
  readonly projectId?: string | null;
  readonly taskId?: string | null;
  readonly tagIds?: readonly string[] | null;
  readonly billable?: boolean;
  /** Such as `REGULAR` or `BREAK`. */
  readonly type?: string | null;
  readonly isLocked?: boolean;
  readonly customFieldValues?: readonly object[] | null;
  readonly hourlyRate?: Rate | null;
  readonly costRate?: Rate | null;
  /** `end` is null while the timer runs. */
  readonly timeInterval: {
    readonly start: string;
    readonly end?: string | null;
    readonly duration?: string | null;
  };
};

/** A member of the workspace in `world.clock.state.users`. The list also holds a person who left. */
export type InvariantUser = {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly status?: string;
  readonly settings?: { readonly timeZone?: string; readonly weekStart?: string };
};

/** An expense in `world.clock.state.expenses`. */
export type InvariantExpense = {
  readonly id: string;
  readonly userId: string;
  readonly workspaceId: string;
  readonly date: string;
  readonly categoryId: string;
  readonly projectId?: string | null;
  readonly taskId?: string | null;
  readonly notes?: string | null;
  readonly quantity: number;
  /** In cents. */
  readonly total: number;
  readonly billable?: boolean;
  readonly locked?: boolean;
};

/** The lists of `world.clock.state`. Check the type of each other list where you read it. */
export type InvariantRecords = Readonly<Record<string, unknown>> & {
  readonly entries: InvariantEntry[];
  readonly users: InvariantUser[];
  readonly expenses: InvariantExpense[];
};
