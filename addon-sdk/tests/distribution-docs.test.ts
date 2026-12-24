import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CLOCKIFY_KIT_MIGRATIONS } from "../src/define/kit";
import { CLOCKIFY_JOB_MIGRATIONS } from "../src/jobs/schema";
import { CLOCKIFY_SDK_MIGRATIONS } from "../src/stores/schema";
import { migrate, sql } from "../src/stores/sql";
import { ciSteps } from "./ci-steps.js";
import { ownDatabase, postgresUrl } from "./own-database";

describe("published distribution docs", () => {
  const packageRoot = process.cwd();
  const repoRoot = resolve(packageRoot, "..");

  it("provides a builder-first documentation path", () => {
    const builderDocs = [
      "docs/getting-started.md",
      "docs/how-an-addon-works.md",
      "docs/guides/manifest-and-registration.md",
      "docs/guides/installation-and-storage.md",
      "docs/guides/components-and-ui.md",
      "docs/guides/webhooks-and-idempotency.md",
      "docs/guides/calling-clockify.md",
      "docs/guides/deployment-and-operations.md",
      "docs/guides/troubleshooting.md",
    ];
    for (const file of builderDocs) expect(existsSync(resolve(repoRoot, file))).toBe(true);

    const rootReadme = readFileSync(resolve(repoRoot, "README.md"), "utf8");
    const index = readFileSync(resolve(repoRoot, "docs/README.md"), "utf8");
    const gettingStarted = readFileSync(resolve(repoRoot, "docs/getting-started.md"), "utf8");
    const lifecycle = readFileSync(resolve(repoRoot, "docs/how-an-addon-works.md"), "utf8");

    expect(rootReadme).toContain("docs/getting-started.md");
    // Until version 2 is on npm the README builds from source: local:setup, then local:new.
    expect(rootReadme).toContain("npm run local:setup");
    expect(rootReadme).toContain("npm run local:new");
    expect(index).toContain("getting-started.md");
    expect(index).toContain("how-an-addon-works.md");
    expect(gettingStarted).toContain("GET /manifest");
    expect(gettingStarted).toContain("PUBLIC_BASE_URL");
    expect(gettingStarted).toContain("CLOCKIFY_PARENT_ORIGIN");
    for (const owner of ["Clockify", "SDK", "Add-on application", "1.5"]) {
      expect(lifecycle).toContain(owner);
    }
    for (const classification of ["Maintainers", "Upstream", "generated", "historical"]) {
      expect(index).toContain(classification);
    }
    for (const boundary of [
      "MARKETPLACE_DOCS/provenance.json",
      "addon-sdk/public-api.snapshot.md",
    ]) {
      expect(existsSync(resolve(repoRoot, boundary))).toBe(true);
    }
    for (const stage of ["INSTALLED", "auth_token", "webhook", "X-Addon-Token", "DELETED"]) {
      expect(lifecycle).toContain(stage);
    }
  });

  it("documents every builder lifecycle responsibility", () => {
    const guides = new Map([
      ["manifest-and-registration.md", ["v1_5Builder", "registerComponent", "/manifest"]],
      ["installation-and-storage.md", ["INSTALLED", "installedAt", "encrypted", "DELETED"]],
      [
        "components-and-ui.md",
        ["auth_token", "CLOCKIFY_PARENT_ORIGIN", "createClockifyHtmlResponse"],
      ],
      [
        "webhooks-and-idempotency.md",
        ["getExpectedWebhookAuthToken", "runClockifyIdempotentWebhook", "release"],
      ],
      ["calling-clockify.md", ["ClockifyAddonClient", "X-Addon-Token", "backendUrl"]],
      ["deployment-and-operations.md", ["PUBLIC_BASE_URL", "durable", "Node", "Worker"]],
      ["troubleshooting.md", ["404", "405", "413", "503"]],
    ]);

    const index = readFileSync(resolve(repoRoot, "docs", "README.md"), "utf8");
    for (const [file, terms] of guides) {
      const path = resolve(repoRoot, "docs", "guides", file);
      expect(existsSync(path)).toBe(true);
      expect(index).toContain(`guides/${file}`);
      const content = readFileSync(path, "utf8");
      for (const term of terms) expect(content).toContain(term);
    }
  });

  it("documents missing webhook tokens at the verification boundary", () => {
    const lifecycle = readFileSync(resolve(repoRoot, "docs/how-an-addon-works.md"), "utf8");
    const unavailable = lifecycle.match(/- `503 Service Unavailable`:[\s\S]*?(?=\n\n|$)/)?.[0];

    expect(lifecycle).toContain("Missing expected webhook tokens");
    expect(lifecycle).toContain("before the handler runs");
    expect(unavailable).toBeDefined();
    expect(unavailable).not.toContain("webhook");
  });

  it("distinguishes transient component tokens from stored credentials", () => {
    const lifecycle = readFileSync(resolve(repoRoot, "docs/how-an-addon-works.md"), "utf8");

    expect(lifecycle).toContain("transiently in the iframe query URL");
    expect(lifecycle).toContain("must not be logged, persisted, or re-emitted");
    expect(lifecycle).toContain("Installation and webhook credentials remain server-side");
  });

  it("runs the manifest probe from a second terminal", () => {
    const gettingStarted = readFileSync(resolve(repoRoot, "docs/getting-started.md"), "utf8");

    expect(gettingStarted).toContain("In a second terminal");
  });

  it("ships complete npm release metadata for both packages", () => {
    const packageJson = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"));
    const creatorPackageJson = JSON.parse(
      readFileSync(resolve(repoRoot, "create-clockify-addon", "package.json"), "utf8"),
    );

    expect(packageJson).toMatchObject({
      name: "@apet97/clockify-addon-sdk",
      publishConfig: { access: "public" },
      repository: {
        type: "git",
        url: "git+https://github.com/apet97/addon-ts-sdk.git",
        directory: "addon-sdk",
      },
    });
    expect(creatorPackageJson).toMatchObject({
      name: "create-clockify-addon",
      publishConfig: { access: "public" },
      repository: {
        type: "git",
        url: "git+https://github.com/apet97/addon-ts-sdk.git",
        directory: "create-clockify-addon",
      },
      homepage: "https://github.com/apet97/addon-ts-sdk#readme",
      bugs: "https://github.com/apet97/addon-ts-sdk/issues",
    });
  });

  it("links npm readers to the public builder guide", () => {
    const publicGuide = "https://github.com/apet97/addon-ts-sdk/blob/main/docs/getting-started.md";
    const packageReadme = readFileSync(resolve(packageRoot, "README.md"), "utf8");
    const creatorReadme = readFileSync(
      resolve(repoRoot, "create-clockify-addon", "README.md"),
      "utf8",
    );

    expect(packageReadme).toContain(publicGuide);
    expect(creatorReadme).toContain(publicGuide);
  });

  it("names no option or function of the removed generator, except where it says how to leave it", () => {
    const pages = execFileSync("git", ["ls-files", "*.md", "*.txt"], {
      cwd: repoRoot,
      encoding: "utf8",
    })
      .trim()
      .split("\n")
      .filter((page) => !["CHANGELOG.md", "docs/migration-2.0.md"].includes(page));
    expect(pages).toContain("create-clockify-addon/README.md");
    const removed = /--(?:runtime|features|schema-version)\b|scaffoldClockifyAddon/;
    expect(removed.test("npm create clockify-addon x -- --runtime=node")).toBe(true);
    expect(
      pages.filter((page) => {
        const file = resolve(repoRoot, page);
        return existsSync(file) && removed.test(readFileSync(file, "utf8"));
      }),
    ).toEqual([]);
  });

  it("documents registry installation for both public packages", () => {
    const rootReadme = readFileSync(resolve(repoRoot, "README.md"), "utf8");
    const packageReadme = readFileSync(resolve(packageRoot, "README.md"), "utf8");
    const maintainerDocs = resolve(repoRoot, "docs", "maintainers");
    const creatorReadme = readFileSync(
      resolve(repoRoot, "create-clockify-addon", "README.md"),
      "utf8",
    );
    const productSurface = readFileSync(resolve(maintainerDocs, "product-surface.md"), "utf8");
    const releaseReadiness = readFileSync(resolve(maintainerDocs, "release-readiness.md"), "utf8");
    const securityPolicy = readFileSync(resolve(repoRoot, "SECURITY.md"), "utf8");
    const architecture = readFileSync(resolve(maintainerDocs, "architecture.md"), "utf8");
    const preReleaseMigration = readFileSync(
      resolve(maintainerDocs, "pre-release-migration.md"),
      "utf8",
    );
    const qualityGates = readFileSync(resolve(maintainerDocs, "quality-gates.md"), "utf8");
    const marketplaceCoverage = readFileSync(
      resolve(maintainerDocs, "marketplace-coverage.md"),
      "utf8",
    );
    const dependencyStrategy = readFileSync(
      resolve(packageRoot, "docs", "dependency-strategy.md"),
      "utf8",
    );
    const agents = readFileSync(resolve(repoRoot, "AGENTS.md"), "utf8");
    const claude = readFileSync(resolve(repoRoot, "CLAUDE.md"), "utf8");
    const evidenceMap = readFileSync(
      resolve(maintainerDocs, "java-parity", "evidence-map.md"),
      "utf8",
    );
    const rootPackageJson = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8"));
    const packageLock = JSON.parse(readFileSync(resolve(repoRoot, "package-lock.json"), "utf8"));
    const packageJson = JSON.parse(readFileSync(resolve(packageRoot, "package.json"), "utf8"));
    const creatorPackageJson = JSON.parse(
      readFileSync(resolve(repoRoot, "create-clockify-addon", "package.json"), "utf8"),
    );

    expect(rootReadme).toContain("npm install @apet97/clockify-addon-sdk");
    expect(packageReadme).toContain("npm install @apet97/clockify-addon-sdk");
    expect(creatorReadme).toContain("npm create clockify-addon@latest");
    expect(productSurface).toContain("published to the npm registry");
    expect(releaseReadiness).toContain("Published versions");
    expect(releaseReadiness).toContain(`${packageJson.name}@${packageJson.version}`);
    expect(releaseReadiness).toContain(`${creatorPackageJson.name}@${creatorPackageJson.version}`);

    const activeVersionNeutralDocuments = [
      rootReadme,
      packageReadme,
      productSurface,
      qualityGates,
      agents,
      claude,
    ];
    for (const version of new Set([packageJson.version, creatorPackageJson.version])) {
      for (const document of activeVersionNeutralDocuments) {
        expect(document).not.toContain(version);
      }
    }

    for (const document of [
      rootReadme,
      packageReadme,
      creatorReadme,
      productSurface,
      releaseReadiness,
      securityPolicy,
      architecture,
      preReleaseMigration,
    ]) {
      expect(document).not.toContain("source-only");
      expect(document).not.toContain("not published to the npm registry");
      expect(document).not.toContain("not been published to npm");
      expect(document).not.toContain("no published npm version");
    }

    expect(securityPolicy).toContain("current npm `latest` release");
    expect(preReleaseMigration).toContain("Before the public `1.0.0` release");
    expect(architecture).toMatch(
      /legacy\s+`\/adapters` aggregate remains available for package consumers/,
    );
    expect(packageReadme).not.toContain("git+https://github.com/apet97/addon-ts-sdk.git#main");
    expect(packageReadme).toContain("npm pack --ignore-scripts -w @apet97/clockify-addon-sdk");
    expect(packageReadme).toContain("## Fetch and edge runtimes");
    expect(packageReadme).toContain("Hono");
    expect(packageReadme).toContain("handleFetchRequest(addon, request)");
    expect(rootReadme).toContain("npm run release:verify");
    expect(rootReadme).toContain("npm run verify:registry");
    expect(releaseReadiness).toContain("npm run release:preflight");
    expect(releaseReadiness).toContain("npm run verify:registry");
    expect(releaseReadiness).toContain(
      "Run `release:verify` only for unpublished workspace versions",
    );
    expect(releaseReadiness).not.toContain(
      `npm view ${packageJson.name}@${packageJson.version} version`,
    );
    expect(releaseReadiness).toContain(
      "npm publish --dry-run -w @apet97/clockify-addon-sdk --access public",
    );
    expect(releaseReadiness).toContain("explicit npm-owner approval");
    expect(qualityGates).toContain("npm run verify:public-api");
    expect(qualityGates).toContain("npm run verify:package-lint");
    expect(qualityGates).toContain("public-api.snapshot.md");
    expect(qualityGates).toContain(
      "Node with memory, SQLite or PostgreSQL, and Workers with memory or D1",
    );
    expect(qualityGates).toContain("It starts the Node projects");
    expect(qualityGates).toContain("real `workerd`");
    expect(marketplaceCoverage).toContain("real `workerd`");
    expect(qualityGates).toContain("installs the creator tarball");
    expect(qualityGates).toContain("Wrangler dry-runs");
    expect(qualityGates).toContain("npm run release:preflight");
    expect(qualityGates).toContain("npm run verify:registry");
    expect(releaseReadiness).toContain("Final-SHA manual checkpoint");
    expect(releaseReadiness).toContain("e74e1f7c1b307791b485f0a25b10a0df0fe7e725");
    expect(dependencyStrategy).toContain("`jose@6` is ESM-only");
    expect(dependencyStrategy).toContain("npm run verify:package-consumer");
    expect(dependencyStrategy).toContain("CommonJS support");
    expect(rootPackageJson.scripts["release:dry-run"]).toBe(
      "npm publish --dry-run -w @apet97/clockify-addon-sdk --access public && npm publish --dry-run -w create-clockify-addon --access public",
    );
    expect(rootPackageJson.scripts["release:preflight"]).toBe("node scripts/release-preflight.mjs");
    expect(rootPackageJson.scripts["verify:registry"]).toBe(
      "node scripts/verify-registry-consumer.mjs",
    );
    expect(ciSteps("ci:verify")).not.toContain("npm run release:preflight");
    expect(ciSteps("ci:verify")).not.toContain("npm run verify:registry");
    expect(rootPackageJson.scripts["release:verify"]).toBe(
      "npm run ci:verify && npm run verify:schema-live && npm run release:dry-run",
    );
    expect(packageJson.sideEffects).toBe(false);
    expect(packageLock.packages["addon-sdk"].version).toBe(packageJson.version);
    expect(packageLock.packages["create-clockify-addon"].version).toBe(creatorPackageJson.version);
    expect(packageJson.devDependencies["@types/node"]).toMatch(/^\^22\./);
    expect(evidenceMap).toContain("clockify-request-verifiers.ts");
    expect(evidenceMap).toContain("clockify-request-handlers.ts");
    expect(evidenceMap).toContain("clockify-request-wire.ts");
  });

  it("has a row on the migration page for each breaking change since the last release", () => {
    // A row names its changelog entries in comments with their first words, as the migration page of clockify-ts-sdk does.
    const [newer = ""] = readFileSync(resolve(repoRoot, "CHANGELOG.md"), "utf8").split(
      "\n## 1.3.1 ",
    );
    const changes = newer.split(/^#{2,3} /m).flatMap((part) =>
      part
        .split(/^- /m)
        .slice(1)
        .filter((entry) => part.startsWith("Breaking") || entry.includes("Migration:")),
    );
    const page = readFileSync(resolve(repoRoot, "docs/migration-2.0.md"), "utf8");
    const marks = [...page.matchAll(/<!-- (.*?) -->/g)].map(([, mark = ""]) => mark);
    expect(changes.length).toBeGreaterThan(30);
    expect(
      changes
        .filter((entry) => !marks.some((mark) => entry.startsWith(mark)))
        .map((entry) => entry.slice(0, 90)),
      "changelog entries without a row",
    ).toEqual([]);
    expect(
      marks.filter((mark) => changes.filter((entry) => entry.startsWith(mark)).length !== 1),
      "comments that do not name exactly one entry",
    ).toEqual([]);
  });

  it("says at the first npm command of a page that npm has an older version, until the release", () => {
    const read = (page: string) => readFileSync(resolve(repoRoot, page), "utf8");
    const note = /version 2\b[^.]*\bon npm\b/i;
    const near = (page: string) => {
      const command =
        /npm create clockify-addon|npm install @apet97\/clockify-addon-sdk|npx -p create-clockify-addon/;
      const text = read(page);
      const start = text.search(command);
      expect(start, page).toBeGreaterThan(0);
      const before = text.slice(0, text.indexOf("\n", start));
      const introduction = before.slice(0, before.indexOf("\n## "));
      return introduction + before.slice(before.lastIndexOf("\n#"));
    };
    const pages = [
      "README.md",
      "addon-sdk/README.md",
      "create-clockify-addon/README.md",
      "create-clockify-addon/skill/SKILL.md",
      "docs/getting-started.md",
      "docs/quick-start.md",
    ];
    const guides = ["docs/guides/local-host.md", "docs/guides/request-to-addon.md"];
    // The release gives the version its heading in the changelog. From then on no page may have the note.
    const released = /^## 2\.0\.0\b/m.test(read("CHANGELOG.md"));
    const wrong = released
      ? [...pages, ...guides].filter((page) => note.test(read(page)))
      : pages.filter((page) => !note.test(near(page)));
    expect(wrong).toEqual([]);
  });

  it("numbers the ci:verify steps in the quality gates runbook in script order", () => {
    const runbook = readFileSync(resolve(repoRoot, "docs/maintainers/quality-gates.md"), "utf8");
    const documented = [...runbook.matchAll(/^(\d+)\. \*\*`([^`]+)`\*\*/gm)].map(
      ([, step, command]) => `${step}. ${command}`,
    );
    expect(documented).toEqual(
      ciSteps("ci:verify").map((command, index) => `${index + 1}. ${command}`),
    );
  });

  it("indexes maintainer and captured upstream documentation", () => {
    const maintainerDocs = resolve(repoRoot, "docs", "maintainers");
    const maintainerIndex = readFileSync(resolve(maintainerDocs, "README.md"), "utf8");
    const maintainerLinks = [
      "architecture.md",
      "product-surface.md",
      "quality-gates.md",
      "release-readiness.md",
      "marketplace-coverage.md",
      "pre-release-migration.md",
      "java-parity/adversarial-review.md",
      "java-parity/evidence-map.md",
      "java-parity/parity-checklist.md",
    ];

    for (const link of maintainerLinks) {
      expect(existsSync(resolve(maintainerDocs, link))).toBe(true);
      expect(maintainerIndex).toContain(`](${link})`);
    }

    const marketplaceIndex = readFileSync(
      resolve(repoRoot, "MARKETPLACE_DOCS", "README.md"),
      "utf8",
    );
    expect(marketplaceIndex).toContain("numbered files");
    expect(marketplaceIndex).toContain("upstream snapshots");
    expect(marketplaceIndex).toContain("npm run verify:marketplace-docs");
    expect(marketplaceIndex).toContain("provenance.json");
    expect(marketplaceIndex).toContain("scripts/verify-marketplace-docs.mjs");
    expect(marketplaceIndex).toContain("../docs/how-an-addon-works.md");
  });

  it("says which tables hold data about people, and how long D1 can restore deleted rows", () => {
    const guide = readFileSync(
      resolve(repoRoot, "docs/guides/deployment-and-operations.md"),
      "utf8",
    );
    const answers = guide.split("### Answer a customer about data")[1]!.split("\n## ")[0]!;
    expect(answers).toContain("Time Travel");
    // D1 refuses a longer pattern, such as a long email address.
    expect(answers).toContain("50 bytes");
    expect(answers).toContain("On PostgreSQL, write `ILIKE`");
    const [, workspace] = /\*\*"What do you store about us\?":\*\*(.*)/.exec(answers)!;
    for (const table of [
      "clockify_job_subjects",
      "clockify_job_rows",
      "clockify_addon_job_progress",
    ])
      expect(workspace).toContain(table);
  });

  it.each(["sqlite", ...(postgresUrl ? (["postgres"] as const) : [])] as const)(
    "finds one person with the statements of the operations guide on %s",
    async (store) => {
      const guide = readFileSync(
        resolve(repoRoot, "docs/guides/deployment-and-operations.md"),
        "utf8",
      );
      const block = /about this person\?":.*?```sql\n(.*?)```/s.exec(guide)![1]!;
      const statements = block
        .replace(/^--.*$/gm, "")
        .split(";")
        .map((text) => text.trim())
        .filter(Boolean);

      const db = await ownDatabase(store);
      for (const [namespace, migrations] of [
        ["sdk", CLOCKIFY_SDK_MIGRATIONS],
        ["jobs", CLOCKIFY_JOB_MIGRATIONS],
        ["kit", CLOCKIFY_KIT_MIGRATIONS],
      ] as const)
        await migrate(db, { namespace, migrations });
      const generation = "00000000-0000-4000-8000-000000000001";
      const insert = (table: string, row: Record<string, string | number>) =>
        db.run(
          sql(
            `INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row)
              .map(() => "?")
              .join(", ")})`,
            Object.values(row),
          ),
        );
      const ann = "64a000000000000000000001";
      const bob = "64a000000000000000000002";
      // The same people are in a second workspace, whose rows no answer may show.
      for (const [workspace, person] of [
        ["w1", ann],
        ["w1", bob],
        ["w2", ann],
      ] as const) {
        // An installation belongs to one person, so each person has an add-on here.
        const id = { workspace_id: workspace, addon_id: `addon-${person}` };
        const own = `${workspace}-${person}`;
        const at = { updated_at: 1 };
        const email = `${person === ann ? "Ann" : "Bob"}@Example.com`;
        const value = JSON.stringify([{ userId: person, email, hours: 8 }]);
        await insert("clockify_installations", {
          ...id,
          ...at,
          addon_user_id: "a",
          as_user: person,
          api_url: "https://api.clockify.me/api/v1",
          auth_token: "encrypted",
          installed_at: 1,
          generation,
        });
        const data = { ...id, ...at, revision: 1 };
        await insert("clockify_addon_data", {
          ...data,
          collection: "weeks",
          item_key: "2026-12-07",
          value_json: value,
        });
        await insert("clockify_addon_data", {
          ...data,
          collection: "kit/secrets",
          item_key: `calendar:${person}`,
          value_json: '"encrypted"',
        });
        await insert("clockify_settings", { ...data, generation, data_json: value });
        await insert("clockify_addon_webhook_failures", {
          ...id,
          id: own,
          path: "/webhooks/entries",
          event: "NEW_TIME_ENTRY",
          payload_json: value,
          attempts: 1,
          error: "Error",
          failed_at: 1,
        });
        const message = { ...id, ...at, service: "chat", attempt: 1, address: "https://x.example" };
        const sent = { ...message, sends: 1, may_have_arrived: 0, hold_until: 0 };
        await insert("clockify_addon_deliveries", {
          ...sent,
          message_id: "week-50",
          body: value,
          state: "waiting",
        });
        // A message that ended has no body, and its ID can still name the person.
        await insert("clockify_addon_deliveries", {
          ...sent,
          message_id: `hello-${person}`,
          state: "delivered",
        });
        await insert("clockify_addon_deliveries", {
          ...sent,
          message_id: "week-51",
          state: "refused",
          reason: `No user ${person}`,
        });
        const job = { ...id, kind: "import", generation };
        await insert("clockify_job_subjects", {
          ...job,
          ...at,
          id: own,
          state: "idle",
          revision: 1,
          data_json: value,
          created_at: 1,
        });
        await insert("clockify_job_receipts", {
          ...job,
          id: own,
          subject_id: own,
          owner: "o",
          status: "succeeded",
          started_at: 1,
          result_json: value,
        });
        const row = { ...id, ...at, subject_id: own, generation };
        await insert("clockify_job_rows", {
          ...row,
          row_key: "entry:1",
          marker: "m",
          status: "refused",
          reason: `No user ${person}`,
        });
        await insert("clockify_addon_job_progress", {
          ...row,
          done: 1,
          message: `Reads ${person}`,
        });
      }

      const find = async (text: string) => {
        const counts: [string, number][] = [];
        for (const statement of statements) {
          const written =
            store === "postgres" ? statement.replaceAll(" LIKE ", " ILIKE ") : statement;
          const rows = await db.run(sql(written, ["w1", `%${text}%`]));
          // Bob's rows and those of the other workspace stay out.
          expect(JSON.stringify(rows), statement).not.toMatch(new RegExp(`${bob}|w2`));
          counts.push([/FROM (\w+)/.exec(statement)![1]!, rows.length]);
        }
        return counts;
      };
      expect(await find(ann)).toEqual([
        ["clockify_installations", 1],
        ["clockify_addon_data", 2],
        ["clockify_settings", 1],
        ["clockify_addon_webhook_failures", 1],
        ["clockify_addon_deliveries", 3],
        ["clockify_job_subjects", 1],
        ["clockify_job_receipts", 1],
        ["clockify_job_rows", 1],
        ["clockify_addon_job_progress", 1],
      ]);
      // A customer writes the address with other capital letters.
      expect((await find("ann@example.com")).filter(([, rows]) => rows)).toEqual([
        ["clockify_addon_data", 1],
        ["clockify_settings", 1],
        ["clockify_addon_webhook_failures", 1],
        ["clockify_addon_deliveries", 1],
        ["clockify_job_subjects", 1],
        ["clockify_job_receipts", 1],
      ]);
    },
  );

  it("documents the root, Clockify, and client subpath boundary", () => {
    const architecture = readFileSync(
      resolve(repoRoot, "docs", "maintainers", "architecture.md"),
      "utf8",
    );

    expect(architecture).toContain("The root entrypoint aggregates");
    expect(architecture).toContain("`/clockify` exports Clockify add-on modules only");
    expect(architecture).toContain("`/client` exports the Fetch-based `ClockifyAddonClient`");
  });

  it("documents exact 404 and 405 routing across Java-parity evidence", () => {
    const parityRoot = resolve(repoRoot, "docs", "maintainers", "java-parity");
    const documents = ["adversarial-review.md", "evidence-map.md", "parity-checklist.md"].map(
      (file) => readFileSync(resolve(parityRoot, file), "utf8"),
    );

    for (const document of documents) {
      expect(document).toContain("404");
      expect(document).toContain("405");
      expect(document).toContain("Allow");
      expect(document).toContain("exact path");
      expect(document).toContain("another method");
      expect(document).not.toContain("405 Method Not Allowed for unmatched paths or methods");
      expect(document).not.toContain("405 on unmatched");
    }
  });

  it("scopes the verification-helper layer separately from the add-on client", () => {
    const evidenceMap = readFileSync(
      resolve(repoRoot, "docs", "maintainers", "java-parity", "evidence-map.md"),
      "utf8",
    );

    expect(evidenceMap).toContain("listed verification-helper layer");
    expect(evidenceMap).toContain("`ClockifyAddonClient`");
    expect(evidenceMap).toContain("`/client`");
    expect(evidenceMap).toContain("token exchange, settings, and generic authenticated transport");
  });

  it("keeps AGENTS.md and CLAUDE.md synchronized with stable shared sections", () => {
    const agentsSource = readFileSync(resolve(repoRoot, "AGENTS.md"), "utf8");
    const claudeSource = readFileSync(resolve(repoRoot, "CLAUDE.md"), "utf8");
    const agents = agentsSource.split("\n").slice(4);
    const claude = claudeSource.split("\n").slice(4);

    if (claudeSource.trimStart().split(/\r?\n/, 1)[0].trim() !== "@AGENTS.md") {
      expect(claudeSource.trimStart()).not.toMatch(/^@/);
      expect(claude).toEqual(agents);
    }
    for (const heading of [
      "## How an add-on works",
      "## Commands",
      "## Documentation ownership",
      "## Stable engineering rules",
      "## Layout",
      "## Delivery",
    ]) {
      expect(agentsSource).toContain(heading);
    }
    expect(agentsSource).toContain("npm run verify:docs");
    expect(agentsSource).not.toContain("Current hardening checkpoint");
    expect(agentsSource).not.toContain("Discarded commit");
  });

  it("documents the secure server installation and webhook token recipe", () => {
    const packageReadme = readFileSync(resolve(packageRoot, "README.md"), "utf8");
    const recipe = readFileSync(resolve(packageRoot, "docs", "secure-server-recipe.md"), "utf8");

    expect(packageReadme).toContain("Secure Server Recipe");
    expect(recipe).toContain("withClockifyInstalledLifecycleRequest");
    expect(recipe).toContain("getExpectedWebhookAuthToken");
    expect(recipe).toContain("X-Addon-Token");
    expect(recipe).toContain("server-side");
    expect(recipe).toContain("ClockifyAddonClient");
    expect(recipe).toContain("Marketplace-specific");
    expect(recipe).toContain("entity-specific");
    expect(recipe).not.toContain("does not add a Clockify REST client");
  });

  it("distinguishes the signed backend URL from the installed API URL", () => {
    const tokenValidation = readFileSync(
      resolve(packageRoot, "docs", "token-validation.md"),
      "utf8",
    );

    expect(tokenValidation).toContain("`backendUrl` is a signed JWT claim");
    expect(tokenValidation).toContain("`apiUrl` comes from the verified `INSTALLED` payload");
    expect(tokenValidation).toContain("`ClockifyAddonClient` requires that verified `backendUrl`");
    expect(tokenValidation).toContain("Retain the verified `backendUrl` separately");
    expect(tokenValidation).not.toContain("raw `backendUrl`/`apiUrl` claim");
  });

  it("shows the full address that a request of world.userFetch needs", () => {
    const page = readFileSync(
      resolve(repoRoot, "create-clockify-addon/skill/references/invariants.md"),
      "utf8",
    );
    const row = page.split("\n").find((line) => line.startsWith("| `world.userFetch(userId)`"));
    expect(row).toContain("`${world.clock.url}/workspaces/${world.workspaceId}/");
  });

  it("documents current routing and manifest-builder reference behavior", () => {
    const routing = readFileSync(resolve(packageRoot, "docs", "routing.md"), "utf8");
    const manifestBuilders = readFileSync(
      resolve(packageRoot, "docs", "manifest-builders.md"),
      "utf8",
    );
    const javaMigration = readFileSync(resolve(packageRoot, "docs", "java-migration.md"), "utf8");
    const typeScriptMigration = javaMigration.split("### TypeScript")[1];

    expect(routing).toContain("An unknown path returns `404 Not Found`");
    expect(routing).toContain(
      "A known path requested with the wrong method returns `405 Method Not Allowed`",
    );
    expect(manifestBuilders).toContain("ClockifyManifest.v1_5Builder()");
    expect(typeScriptMigration).toContain("ClockifyManifest.v1_5Builder()");
    expect(typeScriptMigration).toContain("ClockifyComponent.v1_5Builder()");
  });
});
