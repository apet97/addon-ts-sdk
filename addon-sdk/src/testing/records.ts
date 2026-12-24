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
  /** The ID of the receipt. An expense without one has null or an empty text. */
  readonly fileId?: string | null;
  readonly quantity: number;
  /** In cents. */
  readonly total: number;
  readonly billable?: boolean;
  readonly locked?: boolean;
};

/** A project in `world.clock.state.projects`. A record that the suite gives can leave out what is optional here. */
export type InvariantProject = {
  readonly id: string;
  readonly name: string;
  /** A project without a client has null or an empty text. */
  readonly clientId?: string | null;
  readonly clientName?: string | null;
  readonly archived?: boolean;
  readonly billable?: boolean;
  readonly public?: boolean;
  readonly hourlyRate?: Rate | null;
  readonly costRate?: Rate | null;
  /** `estimate` is a duration such as `PT10H`. It counts when `active` is true. */
  readonly timeEstimate?: {
    readonly estimate?: string | number | null;
    readonly type?: string | null;
    readonly active?: boolean;
  } | null;
  /** The people who can log time on a project that is not public. */
  readonly memberships?: readonly { readonly userId: string }[] | null;
};

/** A client in `world.clock.state.clients`. */
export type InvariantClient = {
  readonly id: string;
  readonly name: string;
  readonly archived?: boolean;
};

/** A task in `world.clock.state.tasks`, with the ID of its project. */
export type InvariantTask = {
  readonly id: string;
  readonly name: string;
  readonly projectId: string;
  /** `ACTIVE` or `DONE`. */
  readonly status?: string;
  readonly assigneeIds?: readonly string[] | null;
  readonly billable?: boolean;
  readonly estimate?: string | null;
};

/** A tag in `world.clock.state.tags`. */
export type InvariantTag = {
  readonly id: string;
  readonly name: string;
  readonly archived?: boolean;
};

/** The lists of `world.clock.state`. Check the type of each other list where you read it. */
export type InvariantRecords = Readonly<Record<string, unknown>> & {
  readonly entries: InvariantEntry[];
  readonly users: InvariantUser[];
  readonly expenses: InvariantExpense[];
  readonly projects: InvariantProject[];
  readonly clients: InvariantClient[];
  readonly tasks: InvariantTask[];
  readonly tags: InvariantTag[];
};
