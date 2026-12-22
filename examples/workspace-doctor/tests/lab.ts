import { validateClockifyManifest } from "@apet97/clockify-addon-sdk";
import type { CompiledAddon } from "@apet97/clockify-addon-sdk/define";
import { serve } from "@apet97/clockify-addon-sdk/runtime/node";
import { emulatorSettings } from "@apet97/clockify115-testkit/emulator";
import { refusalLog } from "@apet97/clockify-addon-sdk/testing";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";
import expected from "../manifest.json" with { type: "json" };
import { addon as shipped } from "../src/generated/addon.js";
import { tokenCodec } from "../src/generated/codec.js";
import type { Diagnosis, Symptom } from "../src/lib/model.js";

type EmulateOptions = Omit<
  Parameters<typeof emulateAddon>[0],
  "manifest" | "handler"
>;
type Seed = NonNullable<EmulateOptions["seed"]>;

export const WORKSPACE = "000000000000000000000001";
export const OWNER = "000000000000000000000002";
const LABELS: Readonly<Record<Symptom, string>> = {
  any: "Anything unexpected",
  "wrong-amounts": "Wrong amounts",
  "missing-entries": "Missing entries",
  rounding: "Rounding surprise",
  "time-zone": "Time-zone surprise",
};

/** A workspace member row as users.list returns it, with a workspace membership. */
export function member(
  id: string,
  name: string,
  timeZone: string,
  status: "ACTIVE" | "INACTIVE" = "ACTIVE",
) {
  const email = `${name.toLowerCase().replaceAll(" ", ".")}@example.com`;
  return {
    id,
    name,
    email,
    activeWorkspace: WORKSPACE,
    defaultWorkspace: WORKSPACE,
    status: "ACTIVE",
    profilePicture: "",
    memberships: [
      {
        userId: id,
        targetId: WORKSPACE,
        membershipType: "WORKSPACE",
        membershipStatus: status,
      },
    ],
    customFields: [],
    settings: {
      weekStart: "MONDAY",
      timeZone,
      timeFormat: "HOUR24",
      dateFormat: "YYYY-MM-DD",
      lang: "en",
    },
    roles: [],
  };
}

/** A project row with the full wire shape the twin verifies, a rate in minor units and member rates. */
export function project(
  id: string,
  name: string,
  hourlyRate: { amount: number; currency: string } | null,
  members: readonly {
    userId: string;
    hourlyRate: { amount: number; currency: string } | null;
  }[],
) {
  return {
    id,
    name,
    workspaceId: WORKSPACE,
    clientId: "",
    clientName: "",
    color: "#03A9F4",
    billable: true,
    public: true,
    archived: false,
    note: "",
    duration: "PT0S",
    hourlyRate,
    costRate: null,
    estimate: { estimate: "PT0S", type: "AUTO" },
    timeEstimate: {
      estimate: "PT0S",
      type: "AUTO",
      resetOption: null,
      active: false,
      includeNonBillable: true,
    },
    budgetEstimate: null,
    template: false,
    memberships: members.map((row) => ({
      userId: row.userId,
      hourlyRate: row.hourlyRate,
      costRate: null,
      targetId: id,
      membershipType: "PROJECT",
      membershipStatus: "ACTIVE",
    })),
  };
}

export interface Asked {
  readonly status: number;
  readonly message?: string;
  readonly diagnosis?: Diagnosis;
  readonly errors?: Record<string, string>;
}

export interface Question {
  readonly symptom: Symptom;
  readonly member?: string;
  readonly from: string;
  readonly to: string;
}

/** Ask the doctor from its sidebar, as the admin. */
export async function ask(
  clock: {
    sendFromComponent(
      path: string,
      options: { method: "POST"; body: unknown },
    ): Promise<Response>;
  },
  { symptom, member = "", from, to }: Question,
): Promise<Asked> {
  const response = await clock.sendFromComponent("/actions/diagnose", {
    method: "POST",
    body: { symptom: LABELS[symptom], member, from, to },
  });
  const body = (await response.json().catch(() => ({}))) as Omit<
    Asked,
    "status"
  >;
  return { status: response.status, ...body };
}

export interface Lab {
  readonly clock: ReturnType<typeof emulateAddon>;
  readonly events: unknown[];
  readonly errors: string[];
  readonly manifestScopes: readonly string[];
  ask(question: Question): Promise<Asked>;
  /** Uninstall and return the rows that still name the installation. */
  uninstall(): Promise<Record<string, number>>;
  close(): Promise<void>;
}

/** Run the add-on (or a planted variant) installed in a seeded Clockify twin. */
export async function lab(
  options: EmulateOptions & { readonly seed?: Seed } = {},
  addon: CompiledAddon = shipped,
): Promise<Lab> {
  const validated = validateClockifyManifest(expected);
  if (!validated.ok) throw new Error("The manifest is invalid.");
  const manifest = validated.value;
  const clock = emulateAddon({
    manifest,
    role: "owner",
    workspaceId: WORKSPACE,
    userId: OWNER,
    handler: (request) => dispatch(request),
    ...options,
  });
  const events: unknown[] = [];
  const errors: string[] = [];
  const server = await serve(addon, {
    env: {},
    port: 0,
    publicOrigin: manifest.baseUrl,
    parentOrigin: "https://app.clockify.me",
    publicKey: clock.publicKeyPem,
    fetch: refusalLog().watch(clock.fetch),
    databasePath: ":memory:",
    allowEphemeralStorage: true,
    codec: tokenCodec(
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
        "base64",
      ),
    ),
    observe: (event) => events.push(event),
    onError: (error) => errors.push(String(error)),
  });
  function dispatch(request: Request): Promise<Response> {
    return fetch(
      server.url + request.url.slice(manifest.baseUrl.length),
      request,
    );
  }
  const installed = await clock.sendLifecycle("INSTALLED");
  if (!installed.ok) throw new Error(`Install answered ${installed.status}.`);
  return {
    clock,
    events,
    errors,
    manifestScopes: manifest.scopes ?? [],
    ask: (question) => ask(clock, question),
    async uninstall() {
      const removed = await clock.sendLifecycle("DELETED");
      if (!removed.ok) throw new Error(`Uninstall answered ${removed.status}.`);
      return server.addon.residualData({
        workspaceId: clock.workspaceId,
        addonId: clock.addonId,
      });
    },
    async close() {
      await server.close();
      await clock.close();
    },
  };
}

/** The twin's default workspace settings with a different rounding rule. */
function roundedSettings(round: string, minutes: number) {
  return { ...emulatorSettings(), round: { round, minutes: String(minutes) } };
}

/** The four planted causes, each a seeded twin and the question that should find it. */
export const SCENARIOS = {
  dst: {
    cause: "dst-shift",
    question: {
      symptom: "time-zone",
      member: "dana.shift@example.com",
      from: "2026-03-08",
      to: "2026-03-08",
    },
    twin: {
      seed: {
        users: [
          member(
            "0000000000000000000000d1",
            "Dana Shift",
            "America/Los_Angeles",
          ),
        ],
        entries: [
          {
            id: "000000000000000000001401",
            userId: "0000000000000000000000d1",
            description: "Night shift",
            timeInterval: {
              start: "2026-03-08T09:30:00Z",
              end: "2026-03-08T11:30:00Z",
            },
          },
        ],
      },
    },
  },
  rounding: {
    cause: "rounding",
    question: {
      symptom: "rounding",
      member: "",
      from: "2026-12-14",
      to: "2026-12-14",
    },
    twin: {
      settings: roundedSettings("Round up to", 15),
      seed: {
        entries: [
          {
            id: "000000000000000000001402",
            userId: OWNER,
            description: "Client call",
            timeInterval: {
              start: "2026-12-14T09:00:00Z",
              end: "2026-12-14T10:07:00Z",
            },
          },
        ],
      },
    },
  },
  rate: {
    cause: "rate-change",
    question: {
      symptom: "wrong-amounts",
      member: "rui.rate@example.com",
      from: "2026-12-07",
      to: "2026-12-11",
    },
    twin: {
      currency: "EUR",
      seed: {
        users: [
          member("0000000000000000000000d2", "Rui Rate", "Europe/Lisbon"),
        ],
        projects: [
          project(
            "000000000000000000000a21",
            "Website",
            { amount: 8000, currency: "EUR" },
            [{ userId: "0000000000000000000000d2", hourlyRate: null }],
          ),
        ],
        entries: [
          {
            id: "000000000000000000001403",
            userId: "0000000000000000000000d2",
            projectId: "000000000000000000000a21",
            billable: true,
            description: "Design review",
            hourlyRate: { amount: 5000, currency: "EUR" },
            timeInterval: {
              start: "2026-12-08T09:00:00Z",
              end: "2026-12-08T12:00:00Z",
            },
          },
        ],
      },
    },
  },
  filtered: {
    cause: "deactivated-member",
    question: {
      symptom: "missing-entries",
      member: "ines.gone@example.com",
      from: "2026-12-07",
      to: "2026-12-11",
    },
    twin: {
      seed: {
        users: [
          member("0000000000000000000000d3", "Ines Gone", "UTC", "INACTIVE"),
        ],
        entries: [
          {
            id: "000000000000000000001404",
            userId: "0000000000000000000000d3",
            description: "Migration",
            timeInterval: {
              start: "2026-12-09T13:00:00Z",
              end: "2026-12-09T15:00:00Z",
            },
          },
        ],
      },
    },
  },
} as const satisfies Record<
  string,
  {
    cause: string;
    question: { symptom: Symptom; member: string; from: string; to: string };
    twin: EmulateOptions;
  }
>;
