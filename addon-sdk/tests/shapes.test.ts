import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  approveAddon,
  checkAddonReadiness,
  checkPlantedBugs,
  createFromShape,
  generateFromSpec,
  proposeAddon,
  startAddonRequest,
  type ShapeName,
} from "create-clockify-addon";
import { workflowRunsInvariants } from "../../create-clockify-addon/src/approval.mjs";
import { askedIn, requestText, shapes } from "../../create-clockify-addon/src/shapes.mjs";

const repository = resolve(import.meta.dirname, "../..");
const creator = join(repository, "create-clockify-addon/bin/create-clockify-addon.mjs");
const names = shapes.map(({ name }) => name) as ShapeName[];

async function empty() {
  const directory = await mkdtemp(join(tmpdir(), "shape-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  await symlink(join(repository, "node_modules"), join(directory, "node_modules"));
  return directory;
}

function run(directory: string, command: string, variables: Readonly<Record<string, string>>) {
  return new Promise<{ code: number | null; output: string }>((done) => {
    // The variables of this test run make a nested node --test report to its parent.
    const { NODE_TEST_CONTEXT: _context, NODE_OPTIONS: _options, ...env } = process.env;
    const child = spawn(command, { cwd: directory, env: { ...env, ...variables }, shell: true });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("close", (code) => done({ code, output }));
  });
}

/** Take what the code does now as the requester's answer to each question of the spec. */
async function answerAll(directory: string) {
  const file = join(directory, "addon.spec.json");
  const spec = JSON.parse(await readFile(file, "utf8"));
  for (const entry of [...Object.values(spec.decisions), ...Object.values(spec.questions)])
    (entry as { by: string }).by = "answered";
  await writeFile(file, JSON.stringify(spec));
}

describe("a new add-on from a shape", { timeout: 900_000 }, () => {
  // The last step of verify plants the bugs of tests/planted.json, and the CI jobs verify:examples try them all.
  it.concurrent.each(names)(
    "%s passes verify as it is, and ready with its answers",
    async (shape) => {
      const directory = await mkdtemp(join(tmpdir(), "shape-"));
      try {
        await symlink(join(repository, "node_modules"), join(directory, "node_modules"));
        const { open } = await createFromShape({ directory, shape, key: "new-add-on" });
        const spec = JSON.parse(await readFile(join(directory, "addon.spec.json"), "utf8"));
        expect(spec.key).toBe("new-add-on");
        // No question has a silent answer.
        expect([...open].sort()).toEqual(
          [
            ...Object.keys(spec.decisions),
            ...Object.keys(spec.questions).map((id) => `questions.${id}`),
          ].sort(),
        );
        const { scripts } = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
        const steps: string[] = scripts["verify:steps"].split(" && ");
        expect(steps.pop()).toMatch(/^npm run planted /);
        // The rules run once: --ready runs the same test of them below, and also names each refusal that they reach.
        const verify = await run(directory, steps.join(" && "), { [workflowRunsInvariants]: "1" });
        expect(verify.code, verify.output).toBe(0);
        expect(verify.output).toContain(`open ${open.length} questions`);
        await answerAll(directory);
        const ready = await checkAddonReadiness({ directory, planted: false });
        expect(ready.ready, JSON.stringify(ready.checks, undefined, 2)).toBe(true);
        // The run sent each form of the shape, and each job had work.
        const seen = ["routes.success", "jobs.work", "work.seen"];
        expect(
          ready.checks.filter(({ id, status }) => seen.includes(id) && status === "warn"),
        ).toEqual([]);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
  );

  // This one sends messages, so the check of ctx.deliver asks for a decision too.
  it("counts its open questions in --check, and is not ready before each has an answer", async () => {
    const directory = await empty();
    const { open } = await createFromShape({ directory, shape: "threshold-alert" });
    for (const option of [[], ["--strict"]]) {
      const check = spawnSync(process.execPath, [creator, directory, "--check", ...option], {
        encoding: "utf8",
      });
      expect(check.status, check.stderr).toBe(0);
      expect(check.stdout.split("\n").filter((line) => /undecided|open/i.test(line))).toEqual([
        `open ${open.length} questions in addon.spec.json: ${open.join(", ")}. --ready and --deploy refuse until each has an answer.`,
      ]);
    }
    const { ready, checks } = await checkAddonReadiness({
      directory,
      audit: false,
      invariants: false,
      planted: false,
    });
    expect(ready).toBe(false);
    const failed = checks.filter(({ status }) => status === "fail");
    expect(failed.map(({ id }) => id)).toEqual(["scopes", "decisions"]);
    expect(failed[0]!.message).toMatch(/^E_DELIVERY_UNDECIDED [^\n]*$/);
    const { message } = failed[1]!;
    const listed = [...message.matchAll(/^- (?:decisions\[")?([\w.]+)(?:"\])?: /gm)];
    expect(listed.map(([, id]) => id).sort()).toEqual([...open].sort());
    expect(message).toContain('- decisions["delivery.lostAnswer"]: send-again | leave (now leave)');
    expect(message).toContain('- decisions["period.lateTime"]: follow | days | closed (now days)');
    expect(message).toContain("- questions.again: no | yes (now no)");
    // The author may take a usual default. Only the requester knows the rest.
    const [ask, take] = message.split("You may decide");
    expect(take).toContain(
      '- decisions["period.entryTypes"]: work | all | chosen (now work, usual: work)',
    );
    expect(ask).not.toContain("period.entryTypes");
    expect(take).not.toContain("questions.");
  });

  it("tells the questions that the request itself raises when it creates the add-on", async () => {
    const directory = await empty();
    const request =
      "A report of overtime per week against a budget, with the amount to bill in the currency of the client.";
    const options = { directory, shape: "team-report", request } as const;
    const { open, decisions } = await createFromShape(options);
    expect(open).toEqual(
      expect.arrayContaining(["money.amount", "money.currency", "limits.budget"]),
    );
    const proposal = await proposeAddon({ directory });
    const asked = proposal.decisions.filter(({ open }) => open).map(({ id }) => id);
    expect(open.toSorted()).toEqual(asked.toSorted());
    expect(decisions.filter(({ open }) => open)).toHaveLength(open.length);
    const words = [join(directory, "new"), "--shape", "team-report", "--request", request];
    const { stdout } = spawnSync(process.execPath, [creator, ...words], { encoding: "utf8" });
    for (const id of open) expect(stdout, id).toContain(id);
  });

  it("takes only a heading of its own off a request", () => {
    for (const [request, kept] of [
      ["# Request\n\nShow hours.\n", "Show hours."],
      ["# Request \r\nShow hours.", "Show hours."],
      ["Show hours.", "Show hours."],
      ["# Request: weekly report\n\nShow hours.", "# Request: weekly report\n\nShow hours."],
      ["# Requests from payroll\n\nShow hours.", "# Requests from payroll\n\nShow hours."],
      ["# Requested change", "# Requested change"],
    ] as const) {
      const text = requestText(request);
      expect(text, request).toBe(`# Request\n\n${kept}\n`);
      expect(askedIn(text), request).toBe(kept);
    }
  });

  it("proposes with its open questions and refuses the approval until they are decided", async () => {
    const directory = await empty();
    await createFromShape({
      directory,
      shape: "team-report",
      request: "Show the hours of the team.",
    });
    const { decisions } = await proposeAddon({ directory });
    expect(decisions.filter(({ open }) => open).map(({ id }) => id)).toContain(
      "questions.overnight",
    );
    const proposal = await readFile(join(directory, "workflow/PROPOSAL.md"), "utf8");
    expect(proposal).toContain("To which day belongs an entry that ends after midnight?");
    expect(proposal).toContain("- `start` (the code now): The whole entry counts");
    expect(proposal).toContain("- `split`: The part before midnight");
    // The proposal has 20 KB, and an agent sees 2 KB of an output. The command shows one question, of which two are a little longer.
    const propose = spawnSync(process.execPath, [creator, ".", "--workflow", "propose"], {
      cwd: directory,
      encoding: "utf8",
    });
    const command = /^ {2}(awk .*)$/m.exec(propose.stdout)?.[1] ?? "";
    const show = (id: string) =>
      spawnSync("sh", ["-c", command.replace(/### \.[\w.]+\.:/, `### .${id}.:`)], {
        cwd: directory,
        encoding: "utf8",
      }).stdout;
    for (const { id, question } of decisions.filter(({ open }) => open)) {
      const shown = show(id);
      expect(shown, id).toMatch(new RegExp(`^### \`${id}\`: `));
      expect(shown).toContain(question);
      expect(shown).toContain("OPEN: no answer yet");
      expect(shown.match(/^##/gm)).toHaveLength(1);
      // The last line of the edit, so nothing is cut off.
      expect(shown).toContain('"defaulted"');
      expect(shown.length, id).toBeLessThan(3_000);
    }
    const approve = () => approveAddon({ directory, by: "Reviewer", unattended: true });
    await expect(approve()).rejects.toMatchObject({ code: "E_WORKFLOW_UNDECIDED" });
    await answerAll(directory);
    await proposeAddon({ directory });
    await expect(approve()).resolves.toMatchObject({ mode: "unattended" });
    const file = join(directory, "addon.spec.json");
    const spec = JSON.parse(await readFile(file, "utf8"));
    spec.questions.overnight.choice = "later";
    await writeFile(file, JSON.stringify(spec));
    await expect(proposeAddon({ directory })).rejects.toMatchObject({
      item: "$.questions.overnight.choice",
    });
  });

  // The generator writes the access level of each page and view, and the other text once for the whole add-on.
  const extensions: [
    shape: ShapeName,
    change: string,
    part: (spec: { components: { report: object }; outside: object }) => object,
    added: object,
    text: string,
    places: number,
  ][] = [
    [
      "team-report",
      "a second view for admins",
      ({ components }) => components.report,
      { views: { people: { accessLevel: "ADMINS", uses: ["users.list"] } } },
      'accessLevel: "ADMINS"',
      2,
    ],
    [
      "threshold-alert",
      "a second service",
      ({ outside }) => outside,
      { archive: { address: { typedBy: "ADMINS" }, sends: ["the name of a project"] } },
      'lostAnswer: "leave"',
      1,
    ],
  ];
  it.each(extensions)(
    "%s keeps its listed bugs with %s",
    async (shape, _change, part, added, text, places) => {
      const directory = await empty();
      await createFromShape({ directory, shape });
      const file = join(directory, "addon.spec.json");
      const spec = JSON.parse(await readFile(file, "utf8"));
      Object.assign(part(spec), added);
      await writeFile(file, JSON.stringify(spec));
      await generateFromSpec({ directory });
      const generated = await readFile(join(directory, "src/generated/addon.ts"), "utf8");
      expect(generated.split(text).length - 1).toBe(places);
      // An entry that does not fit is refused before the time begins. CI plants the bugs of each shape in full.
      const report = await checkPlantedBugs({ directory, within: 1 });
      expect(report.skipped).toEqual([]);
    },
  );

  // Each of these adds up or lists whole entries of a day or a month.
  it.each(["team-report", "threshold-alert", "scheduled-export"])(
    "%s asks where an entry over midnight belongs",
    async (shape) => {
      const spec = await readFile(
        join(repository, "create-clockify-addon/shapes", shape, "addon.spec.json"),
        "utf8",
      );
      expect(JSON.parse(spec).questions.overnight).toMatchObject({ choice: "start", by: "open" });
    },
  );

  it("writes nothing when it refuses an option, so the corrected command works", async () => {
    const directory = await empty();
    const target = join(directory, "new");
    for (const option of [{ key: "x" }, { name: "" }, { request: " " }, { sdkSpec: "" }]) {
      await expect(
        createFromShape({ directory: target, shape: "team-report", ...option }),
      ).rejects.toMatchObject({ code: expect.stringMatching(/^E_(?:SPEC_SCHEMA|WORKFLOW)$/) });
      expect(existsSync(target), JSON.stringify(option)).toBe(false);
    }
    await expect(
      createFromShape({ directory: target, shape: "team-report", request: "Show hours." }),
    ).resolves.toMatchObject({ shape: "team-report" });
    expect(existsSync(join(target, "icon.svg"))).toBe(true);
  });

  it("refuses an unknown shape, a used directory and the options of the plain project", async () => {
    const directory = await empty();
    await expect(
      createFromShape({ directory, shape: "calendar" as ShapeName }),
    ).rejects.toMatchObject({ code: "E_SHAPE" });
    await writeFile(join(directory, "notes.txt"), "Mine");
    await expect(createFromShape({ directory, shape: "import" })).rejects.toMatchObject({
      code: "E_SPEC_TARGET",
    });
    for (const option of [
      ["--runtime", "worker"],
      ["--template", "x"],
    ]) {
      const { status, stderr } = spawnSync(
        process.execPath,
        [creator, join(directory, "new"), "--shape", "import", ...option],
        { encoding: "utf8" },
      );
      expect(status).toBe(1);
      expect(stderr).toMatch(option[0] === "--template" ? /Unknown option/ : /Use --shape with/);
    }
  });
});

describe("the choice of a shape", () => {
  it("is the reader's: start lists every shape, with when to take it and when not", async () => {
    const directory = await empty();
    const run = spawnSync(
      process.execPath,
      [creator, directory, "--workflow", "start", "--request", "Fill all blank descriptions."],
      { encoding: "utf8" },
    );
    expect(run.status, run.stderr).toBe(0);
    for (const { name, take, leave } of shapes)
      expect(run.stdout).toContain(`  ${name}: ${take} ${leave}`);
    const { shapes: rows } = await startAddonRequest({
      directory: join(directory, "node"),
      request: "Show the hours of the team.",
    });
    expect(rows.map(({ name }) => name)).toEqual(names);
  });

  // The rules of the shape run one workspace, so they never meet the jobs of others.
  it("bulk-fix says that another fix runs only when one does", async () => {
    const file = join(
      repository,
      "create-clockify-addon/shapes/bulk-fix/src/handlers/components.fix.actions.apply.ts",
    );
    const { default: apply } = await import(pathToFileURL(file).href);
    const answer = (reason: string) =>
      apply({
        body: {
          entries: [`${"a".repeat(24)} ${"b".repeat(24)} 2026-12-01T09:00:00Z 1`],
          text: "Work",
        },
        now: () => 0,
        storage: { put: async () => {}, delete: async () => {} },
        jobs: { start: async () => ({ status: "refused", reason }) },
      });
    for (const reason of ["already-running", "open-subject-exists"])
      expect(await answer(reason)).toEqual({
        status: "refused",
        message: "Another fix runs. Try again when it has ended.",
      });
    expect(await answer("too-many-jobs")).toEqual({ status: "refused", reason: "too-many-jobs" });
  });

  it("reads the same in the skill and the README", async () => {
    const guide = async (name: string) =>
      (await readFile(join(repository, "create-clockify-addon", name), "utf8")).split("\n");
    // Prettier pads a table, so the skill has a list: an agent reads the whole page in one answer of its shell.
    const listed = (await guide("skill/SKILL.md")).filter((line) =>
      names.some((name) => line.startsWith(`- \`${name}\`:`)),
    );
    expect(listed).toEqual(
      shapes.map(({ name, take, leave }) => `- \`${name}\`: ${take} ${leave}`),
    );
    const rows = (await guide("README.md"))
      .filter((line) => names.some((name) => line.startsWith(`| \`${name}\``)))
      .map((line) => line.split("|").map((cell) => cell.trim()));
    expect(rows).toEqual(
      shapes.map(({ name, take, leave }) => ["", `\`${name}\``, take, leave, ""]),
    );
  });
});
