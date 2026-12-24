import { workflowRunsInvariants } from "./approval.mjs";
import { answerDay } from "./typescript.mjs";
import { WRANGLER_COMPATIBILITY_DATE } from "./wrangler-date.mjs";

/** What a generated test adds when the spec declares outside services or operator variables: a local receiver stands in for the services and gives each variable an example value. */
function receiver({ outside, variables }) {
  return outside || variables
    ? {
        testing: "outsideReceiver,refusalLog",
        metadata: "metadata,",
        start: `
      const outside = await outsideReceiver(${outside ? "metadata.outside" : "undefined"}${variables ? ", metadata.variables" : ""});
      t.after(()=>outside.close());`,
        env: "env:outside.variables,",
        bindings: "...outside.variables,",
        fetch: "(request.url.startsWith(outside.origin) ? fetch : twinFetch)",
        outside: outside ? ",outside" : "",
      }
    : {
        testing: "refusalLog",
        metadata: "",
        start: "",
        env: "env:{},",
        bindings: "",
        fetch: "twinFetch",
        outside: "",
      };
}

/** What the generated test says about a scheduled job whose run does not end. */
const endless = `/** A run that does not end holds the next one back, and it ends with the process. */
  const endless = (job:string) => \`The job \${job} did not end in time. Let each run end and store how far it came. The next run goes on, with every: minute at the soonest.\`;`;

function node(postgres, memory, local, installJob, every) {
  const observe = memory
    ? ""
    : `const jobs = server.addon.jobs.forInstallation(
        {workspaceId:clock.workspaceId,addonId:clock.addonId},
        ()=>Promise.reject(new Error("A status read needs no Clockify client.")),
      );
      const {db:jobStore} = server.addon.stores;
      /** Wait until no job runs, then say how the last run of each job ended. */
      async function settled() {
        for (let poll=0;;poll++) {
          const runs = await jobStore?.run({sql:"SELECT kind, status FROM clockify_job_receipts ORDER BY started_at",params:[]}) ?? [];
          if (poll===jobPolls || runs.every(({status})=>status!=="running"))
            return new Map(runs.map(({kind,status})=>[(JSON.parse(String(kind)) as string[])[0],status]));
          await delay(pollMs);
        }
      }
      async function finished(subjectId:string,succeeded:string) {
        let subject = await jobs.status(subjectId);
        for (let poll=0; poll<jobPolls && subject?.status!=="unowned"; poll++) {
          await delay(pollMs);
          subject = await jobs.status(subjectId);
        }
        assert.equal(subject?.state,succeeded,subjectId);
      }`;
  const setup = postgres
    ? `
    const connectionString = process.env.CLOCKIFY_TEST_POSTGRES_URL;
    assert.ok(connectionString, "Set CLOCKIFY_TEST_POSTGRES_URL to a test database.");
    const pool = new Pool({ connectionString, connectionTimeoutMillis: 5000 });
    await using cleanup = new AsyncDisposableStack();
    cleanup.defer(()=>pool.end());
    const schema = "addon_" + crypto.randomUUID().replaceAll("-", "");
    await pool.query("CREATE SCHEMA " + schema);
    cleanup.defer(async () => {
      await pool.query("DROP SCHEMA " + schema + " CASCADE");
      const result = await pool.query("SELECT 1 FROM pg_namespace WHERE nspname = $1",[schema]);
      assert.equal(result.rowCount,0);
    });
    const db = createPostgresDatabase(pool,{schema});
    const [selected] = await db.run(sql("SELECT current_schema() AS name"));
    assert.equal(selected?.name,schema);`
    : "";
  return {
    imports: `import {serve} from "@apet97/clockify-addon-sdk/runtime/node";
      import {addon} from "../src/generated/addon.js";
      ${memory ? "" : 'import {tokenCodec} from "../src/generated/codec.js"; import {setTimeout as delay} from "node:timers/promises";'}
      ${postgres ? 'import {Pool} from "pg"; import {createPostgresDatabase,sql} from "@apet97/clockify-addon-sdk/stores/postgres";' : ""}`,
    setup: `${setup}
      const server = await serve(addon, {
        ${local.env} port:0, publicOrigin:manifest.baseUrl, parentOrigin, publicKey:clock.publicKeyPem, fetch:refusalLog().watch(clock.fetch),
        ${postgres ? "db," : memory ? "" : 'databasePath:":memory:",allowEphemeralStorage:true,'}
        ${memory ? "" : 'codec:tokenCodec(secret),schedule:"manual",'}
      });
      ${postgres ? "cleanup.defer" : "t.after"}(()=>server.close());
      function dispatch(request:Request): Promise<Response> {
        // On a busy machine the server can close a resting connection as the next request takes it.
        request.headers.set("connection","close");
        return fetch(server.url+request.url.slice(manifest.baseUrl.length),request);}
      ${observe}`,
    constants: memory
      ? ""
      : `const jobPolls = 500; const pollMs = 10;${every ? ` const jobLimitMs = 30_000;\n${endless}` : ""}`,
    finished: memory
      ? ""
      : "await finished(String(reply.subjectId),start.succeeded);",
    settled: "settled()",
    installed: installJob
      ? `
      // The installation starts this job.
      await finished(${JSON.stringify(installJob.job)},${JSON.stringify(installJob.succeeded)});`
      : "",
    scheduled: memory
      ? ""
      : `if (schedules.length) {
        await settled();
        // Jobs with one open run per workspace take turns: a refused one starts when the other has ended.
        for (const turn of schedules.keys()) {
          const outcomes = await server.addon.runSchedules();
          if (turn===0) assert.deepEqual(outcomes.map(({job})=>job),schedules);
          for (const outcome of outcomes) if (outcome.status==="started") ${
            every
              ? `
            assert.notEqual(await Promise.race([outcome.completion,delay(jobLimitMs,"late",{ref:false})]),"late",endless(outcome.job));`
              : "await outcome.completion;"
          }
          if (!outcomes.some(({status})=>status==="refused")) break;
        }
        // The installation or an action may have started a job already, so it is not due again. That run counts.
        const ended = await settled();
        for (const job of schedules) assert.equal(ended.get(job),"succeeded",job);
      }`,
  };
}

function worker(d1, local, installJob, week) {
  return {
    testing: week ? "clockedWorker,scheduledWeek," : "",
    imports: `import {build} from "esbuild";
      import {Miniflare, convertV4MiniflareOptions, Response as WorkerResponse} from "miniflare";
      ${d1 ? 'import {setTimeout as delay} from "node:timers/promises";' : ""}`,
    setup: `const bundle = await build({
      bundle:true, format:"esm", write:false, target:"es2022",external:["cloudflare:workers"],
      stdin: { resolveDir:process.cwd(), contents:${
        week
          ? "clockedWorker"
          : `[
        'import {env} from "cloudflare:workers";',
        'import {worker} from "@apet97/clockify-addon-sdk/runtime/worker";',
        'import {addon} from "./src/generated/addon.ts";',
        ${d1 ? `'import {tokenCodec} from "./src/generated/codec.ts";',` : ""}
        'export default worker(addon,{publicKey:env.PUBLIC_KEY${d1 ? ",codec:tokenCodec(env.ADDON_KEY)" : ""}});'
      ].join("\\n")`
      } }
    });
    const twinFetch = refusalLog().watch(clock.fetch);
    const runtime = new Miniflare(convertV4MiniflareOptions({
      modules:true,script:bundle.outputFiles[0]!.text,compatibilityDate:"${WRANGLER_COMPATIBILITY_DATE}",
      bindings:{PUBLIC_BASE_URL:manifest.baseUrl,CLOCKIFY_PARENT_ORIGIN:parentOrigin,PUBLIC_KEY:clock.publicKeyPem,${local.bindings}${d1 ? "ADDON_KEY:secret" : ""}},
      ${d1 ? 'd1Databases:["DB"],unsafeTriggerHandlers:true,' : ""}
      async outboundService(request) {
        const response=await ${local.fetch}(request.url,{
          method:request.method, headers:Object.fromEntries(request.headers),
          body:request.body && await request.arrayBuffer()
        });
        return new WorkerResponse(response.body && await response.arrayBuffer(),{
          status:response.status,headers:Object.fromEntries(response.headers)
        });
      }
    }));
    t.after(()=>runtime.dispose());
    async function dispatch(request: Request):Promise<Response> {
      const response=await runtime.dispatchFetch(request.url,{
        method:request.method,headers:Object.fromEntries(request.headers),
        body:request.body && await request.arrayBuffer()
      });
      return new Response(response.body && await response.arrayBuffer(),{
        status:response.status,headers:Object.fromEntries(response.headers)
      });
    };
    ${
      d1
        ? `const db = await runtime.getD1Database("DB");
      /** Wait until no job runs and done() holds, then say how the last run of each job ended. */
      async function settled(done:(ended:Map<string,string>)=>boolean) {
        for (let poll=0;;poll++) {
          const {results:runs} = await db.prepare("SELECT kind, status FROM clockify_job_receipts ORDER BY started_at").all<{kind:string;status:string}>();
          const ended = new Map(runs.map(({kind,status})=>[(JSON.parse(kind) as string[])[0]!,status]));
          if (poll===jobPolls || (runs.every(({status})=>status!=="running") && done(ended))) return ended;
          await delay(pollMs);
        }
      }`
        : ""
    }`,
    constants: d1
      ? `const jobPolls = 500; const pollMs = 10;${week ? `\n${endless}` : ""}`
      : "",
    // The next route may start a job that has to wait for this one.
    finished: d1
      ? 'assert.equal((await settled(ended=>ended.has(start.job))).get(start.job),"succeeded",path);'
      : "",
    settled: "settled(()=>true)",
    installed: installJob
      ? `
      // The installation starts this job.
      assert.equal((await settled(ended=>ended.has(${JSON.stringify(installJob.job)}))).get(${JSON.stringify(installJob.job)}),"succeeded");`
      : "",
    scheduled: d1
      ? `if (schedules.length) {
        const all = (ended:Map<string,string>)=>schedules.every(job=>ended.has(job));
        // The installation or an action may have started a scheduled job already. That run counts.
        let ended = await settled(()=>true);
        // Jobs with one open run per workspace take turns: a refused one starts when the other has ended.
        for (const turn of schedules.keys()) {
          if (turn>0 && all(ended)) break;
          assert.equal((await runtime.dispatchFetch("http://localhost/cdn-cgi/local/scheduled")).status,200);
          const {size} = ended;
          ended = await settled(now=>all(now) || now.size>size);
        }
        for (const job of schedules) {${
          week
            ? `
          assert.notEqual(ended.get(job),"running",endless(job));`
            : ""
        }
          assert.equal(ended.get(job),"succeeded",job);
        }
      }${
        week
          ? `
      // A job with a rule about days or hours can have nothing to do now, so the Worker's clock goes through a week.
      const week = await scheduledWeek({clock,db,start:at=>runtime.dispatchFetch("http://localhost/cdn-cgi/local/scheduled?time="+at)${local.outside}});
      for (const line of week.lines) t.diagnostic(line);
      assert.deepEqual(week.failed,[]);`
          : ""
      }`
      : "",
  };
}

export function e2e({ spec, kept, slots }) {
  const { runtime, store, outside, variables } = spec;
  /** The job that each installation starts, with the state that it ends in. */
  const installJob = slots.find(
    ({ id }) => id === "lifecycle.installed",
  )?.start;
  const services = receiver({ outside, variables });
  const memory = store === "memory";
  const every = Object.values(spec.jobs ?? {}).some((job) => job.every);
  const local =
    runtime === "worker"
      ? worker(store === "d1", services, installJob, store === "d1" && every)
      : node(store === "postgres", memory, services, installJob, every);
  /** What the SDK calls to keep a projection stands in no handler's uses. */
  const own = kept.flatMap(({ uses }) =>
    uses.map((use) => JSON.stringify(use)),
  );
  /**
   * An add-on that works when an admin saves the settings. A scheduled job may repair what the event leaves, and only
   * the clock of --ready can move on to its next run.
   */
  const saves =
    Boolean(spec.lifecycle?.settingsUpdated) &&
    spec.settings?.kind === "managed" &&
    !every;
  /** The settings event may have started a job. A database has the table of the job runs only when the add-on has one. */
  const wait =
    !memory && (kept.length || slots.some(({ type }) => type === "Job"))
      ? `{settled:()=>${local.settled}}`
      : "";
  const uses = own.length
    ? `[...Object.values(operations).flat(),${own.join(",")}]`
    : "Object.values(operations).flat()";
  return `import assert from "node:assert/strict";
    import {test} from "node:test";
    import {validateClockifyManifest} from "@apet97/clockify-addon-sdk";
    import {exampleDeliveries,fillWorkspace,${saves ? "limitedSettings," : ""}${local.testing ?? ""}${services.testing},watchUpdates} from "@apet97/clockify-addon-sdk/testing";
    import {emulateAddon} from "@apet97/clockify115-testkit/addon";
    import {routes, ${memory ? "" : "schedules, "}webhookExamples} from "../src/generated/fixtures.js";
    import {${services.metadata}operations} from "../src/generated/operations.js";
    import {assets} from "../src/generated/pages.js";
    import expected from "../manifest.json" with {type:"json"};
    ${local.imports}
    ${local.constants}

    test("signed Clockify installation, pages, actions, deliveries and removal",async t=>{
      const validated = validateClockifyManifest(expected);
      assert.ok(validated.ok);
      const manifest = validated.value;
      const parentOrigin="https://app.clockify.me";
      // The add-on runs on this machine's clock, so its workspace does too. The emulator's own clock stands still, so
      // its limit of requests in one second is off. It holds more rows than one page of each list ${own.length ? "in uses or of the projection" : "in uses"}.
      const clock = emulateAddon({
        manifest,role:"owner",handler:req=>dispatch(req),now:new Date().toISOString(),rateLimit:false,decisions:"model",
      });
      t.after(()=>clock.close());
      fillWorkspace(clock,${uses});
      const updates = watchUpdates(clock);${saves ? "\n      const limited = limitedSettings(clock,manifest.settings);" : ""}
      ${memory ? "" : 'const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");'}${services.start}
      ${local.setup}

      const get = (path:string)=>dispatch(new Request(manifest.baseUrl+path));
      const served=await get("/manifest");
      assert.equal(served.status,200);
      assert.deepEqual(await served.json(),expected);
      assert.equal((await get("/healthz")).status,200);
      assert.ok((await clock.sendLifecycle("INSTALLED")).ok);${local.installed}
      const pages = [
        ...(manifest.components ?? []),
        ...(typeof manifest.settings==="string" ? [{path:manifest.settings,accessLevel:"ADMINS"}] : []),
      ];
      for (const {path,accessLevel} of pages) {
        assert.equal((await get(path)).status,401,path);
        const page = await clock.sendComponent(path);
        assert.equal(page.status,200,path);
        assert.ok(page.headers.get("content-type")?.startsWith("text/html"),path);
        // Clockify shows the tab of a page for everyone to each person. A page that only some can use says who they are.
        assert.equal((await clock.sendComponent(path,{role:"member"})).status,accessLevel==="ADMINS" ? 403 : 200,
          path+(accessLevel==="ADMINS" ? " is for admins." : " is for everyone: answer 200, and say in the page who can use it."));
      }
      for (const [path,{body}] of Object.entries(assets)) {
        const asset = await get(path);
        assert.equal(asset.status,200,path);
        assert.equal(await asset.text(),body,path);
      }
      for (const {path,method,admin,start,url=path,params,body} of routes) {
        const response = await clock.sendFromComponent(url,{method,body});
        // A sample path parameter or body may name nothing (a 404 is a fine answer), so a route only has to
        // accept the caller and not fail. tests/routes.test.ts checks what each route answers.
        if (params || !start) assert.ok(response.status < 500 && ![401,403,405].includes(response.status),path+" returned "+response.status);
        else assert.equal(response.status,200,path);
        // A view may send a file such as a CSV; only a JSON reply carries a job status.
        const json = (response.headers.get("content-type") ?? "").startsWith("application/json");
        const reply = (json ? await response.json() : {}) as {status?:unknown;subjectId?:unknown};
        if (!json) await response.body?.cancel();
        if (start) {
          assert.equal(reply.status,"started",path);
          ${local.finished}
        }
        if (admin) assert.equal((await clock.sendFromComponent(url,{method,body,role:"member"})).status,403,path);
      }
      ${local.scheduled}
      for (const {type} of manifest.lifecycle ?? []) {
        if (type==="STATUS_CHANGED") assert.ok((await clock.sendLifecycle(type,{status:"ACTIVE"})).ok,type);
        if (type==="SETTINGS_UPDATED") assert.ok((await clock.sendLifecycle(type,{settings:[]})).ok,type);
      }
      // A handler reads the record again, and it may be gone by then: each event comes about a record that the emulator
      // holds and, unless it reports a new record, also about one that nobody has.
      for (const {event,path,payload:example,once} of webhookExamples)
        for (const {about,payload} of exampleDeliveries(event,example,clock.state)) {
          const send=()=>clock.sendWebhook(event,{...payload,workspaceId:clock.workspaceId},{path});
          const delivery = await send();
          assert.ok(delivery.ok,event+" about "+about+" returned "+delivery.status);
          if (once) assert.equal((await send()).status,204,event+" about "+about);
        }${
          saves
            ? `
      // Clockify refuses a write that comes too fast, and it must come again.
      assert.deepEqual(await limited.lost(${wait}),[]);`
            : ""
        }
      assert.ok((await clock.sendLifecycle("DELETED")).ok);
      assert.equal((await clock.sendLifecycle("STATUS_CHANGED",{status:"ACTIVE"})).status,401);
      // Clockify resets what the body of an update leaves out.
      assert.deepEqual(updates.lost,[]);
    });`;
}

/**
 * How a generated test opens a fresh database of each store: what it imports, by itself and from the kit's testing module,
 * and the function `database`. tests/twin.ts and the tests with checkInvariants use the same one.
 */
const testDatabase = {
  sqlite: {
    imports:
      'import {createSqliteDatabase} from "@apet97/clockify-addon-sdk/stores/sqlite";',
    open: `async function database() {
      const db = createSqliteDatabase(":memory:");
      return {db, close:()=>db.close()};
    }`,
  },
  postgres: {
    imports: `import {Pool} from "pg";
    import {createPostgresDatabase} from "@apet97/clockify-addon-sdk/stores/postgres";`,
    open: `/** Each test gets its own schema in the test database, dropped again afterwards. */
    async function database() {
      const connectionString = process.env.CLOCKIFY_TEST_POSTGRES_URL;
      if (!connectionString) throw new Error("Set CLOCKIFY_TEST_POSTGRES_URL to a test database.");
      const pool = new Pool({connectionString, connectionTimeoutMillis:5000});
      const schema = "addon_" + crypto.randomUUID().replaceAll("-", "");
      await pool.query("CREATE SCHEMA " + schema);
      return {
        db:createPostgresDatabase(pool, {schema}),
        async close() {
          await pool.query("DROP SCHEMA " + schema + " CASCADE");
          await pool.end();
        },
      };
    }`,
  },
  d1: {
    imports: `import {Miniflare, convertV4MiniflareOptions} from "miniflare";
    import {createD1Database} from "@apet97/clockify-addon-sdk/stores/d1";`,
    testing: ", localD1, localD1Options",
    open: `/** Each test gets its own local D1 database. */
    async function database() {
      const runtime = new Miniflare(convertV4MiniflareOptions(localD1Options));
      return {db:createD1Database(localD1(runtime)), close:()=>runtime.dispose()};
    }`,
  },
};

/**
 * tests/twin.ts: the project's add-on, store and codec for the kit's `openTwin`, which starts the
 * add-on against the Clockify emulator on one clock. The add-on runs in the test process on every
 * target; tests/addon.e2e.test.ts runs it on the project's own runtime.
 */
export function twinHelper(spec) {
  const store = testDatabase[spec.store];
  return `import assert from "node:assert/strict";
    import type {TestContext} from "node:test";
    import {openTwin, type OpenTwinOptions${store?.testing ?? ""}} from "@apet97/clockify-addon-sdk/testing";
    import {emulateAddon} from "@apet97/clockify115-testkit/addon";
    import {addon} from "../src/generated/addon.js";
    ${store ? 'import {tokenCodec} from "../src/generated/codec.js";' : ""}
    ${store?.imports ?? ""}

    type Emulator = ReturnType<typeof emulateAddon>;
    /** The options of emulateAddon, such as role, now, timeZone, seed or decisions, and two of openTwin. */
    export type TwinOptions = Partial<Omit<Parameters<typeof emulateAddon>[0], "manifest" | "handler">> &
      Pick<OpenTwinOptions<Emulator>, "transport" | "env">;

    ${store?.open ?? ""}

    /**
     * Start the add-on in this process against the local Clockify emulator (one workspace with seeded
     * users, projects, clients, tags and entries) and install it. The emulator signs every token, so
     * no Clockify account or API key is needed.
     *
     * ctx.now() is the emulator's clock. It starts at the option now, and a pause of the add-on moves it
     * without waiting. transport stands between the add-on and Clockify, to count or change a request.
     *
     * The test fails when an update of the add-on reset a field that its body did not name.
     */
    export async function startTwin(t:TestContext, {transport, env, ...emulator}:TwinOptions = {}) {
      ${store ? 'const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");' : ""}
      const twin = await openTwin({
        addon, emulate:emulateAddon, emulator, transport,
        ${store ? "env:{codec:tokenCodec(secret), ...env}, database," : "env,"}
      });
      t.after(async ()=>{
        await twin.close();
        assert.deepEqual(twin.updates.lost,[]);
      });
      return twin;
    }`;
}

/** tests/routes.test.ts: one test per page, view and action, which the developer extends. */
export function routeTests(routes, pages = []) {
  const opened = pages.map(
    ({
      path,
      accessLevel,
    }) => `test(${JSON.stringify("page " + path)}, async t => {
      const twin = await startTwin(t);
      // Make the records that the page shows first, as a workspace user, for example:
      //   await twin.user("POST", "/time-entries", {start, end, description:"Example"});
      const page = await twin.clock.sendComponent(${JSON.stringify(path)});
      assert.equal(page.status, 200);
      // Then check what a person reads there, for example:
      //   assert.match(await page.text(), /Example/);
      // and what another person gets: sendComponent(path, {role:"member"}).
      ${accessLevel === "ADMINS" ? `assert.equal((await twin.clock.sendComponent(${JSON.stringify(path)}, {role:"member"})).status, 403);` : ""}
    });`,
  );
  const cases = routes.map(({ path, method, admin, url = path, body }) => {
    const options =
      method === "POST"
        ? `{method:"POST", body:${JSON.stringify(body ?? {})}}`
        : "";
    const comma = options ? ", " : "";
    return `test(${JSON.stringify(method + " " + path)}, async t => {
      const twin = await startTwin(t);
      // Seed what the handler reads first, as a workspace user, for example:
      //   const tag = (await twin.user("POST", "/tags", {name:"Example"})).body;
      //   const project = (await twin.user("POST", "/projects", {name:"Example"})).body;
      const {status, body} = await twin.call(${JSON.stringify(url)}${comma}${options});
      assert.ok(status < 500, "answered " + status + " " + JSON.stringify(body));
      // Then check the exact reply and the workspace, for example:
      //   assert.equal(status, 200); assert.deepEqual(body, {...});
      //   assert.equal((await twin.user("GET", "/tags/" + tag.id)).body.archived, true);
      // and the failures: an unknown ID answers 404, and Clockify's own "doesn't belong" 400 becomes 404 too.
      ${admin ? `assert.equal((await twin.call(${JSON.stringify(url)}${options ? ", " + options.replace(/}$/, ', role:"member"}') : ', {role:"member"}'})).status, 403);` : ""}
      assert.equal((await twin.anonymous(${JSON.stringify(url)}${options ? ', {method:"POST"}' : ""})).status, 401);
    });`;
  });
  return `import assert from "node:assert/strict";
    import {test} from "node:test";
    import {startTwin} from "./twin.js";

    // Each test starts the add-on against the local Clockify emulator and opens a page or calls a view or
    // action the way Clockify does, with a signed token. Run them with npm test. A failing handler prints a
    // [clockify-addon] line with the cause.
    ${[...opened, ...cases].join("\n\n")}`;
}

export const answersTest = "tests/answers.test.ts";
/** What npm run answers writes. The file name is that of node:test. */
export const recordedAnswers = answersTest + ".snapshot";

/** The time zones that settings of the add-on start with, such as that of an office. */
export function zonesOf({ settings }) {
  const zones = new Set();
  const look = (part) => {
    if (part === null || typeof part !== "object") return;
    if (typeof part.value === "string" && /^[A-Z]\w*\//.test(part.value))
      try {
        new Intl.DateTimeFormat("en", { timeZone: part.value });
        zones.add(part.value);
      } catch {
        // Another text with a slash.
      }
    Object.values(part).forEach(look);
  };
  look(settings);
  return [...zones];
}

/**
 * tests/answers.test.ts: what each page, view and action answered when somebody last read the answers. Without a request
 * it holds what the add-on sends for the events of its webhooks and in its jobs.
 */
export function answerTests(requests, jobs, zones = []) {
  const asks = requests.length > 0;
  const given = `{...edgeWorkspace(${JSON.stringify(answerDay)}, hour${zones.length ? `, ${JSON.stringify(zones)}` : ""}), transport`;
  const options = jobs ? ", {jobs:true}" : "";
  return `import {existsSync} from "node:fs";
    import {test, type TestContext} from "node:test";
    import {isDeepStrictEqual} from "node:util";
    import {edgeWorkspace, ${asks ? "everyAnswer, type AnswerRequest" : "everyEvent"}} from "@apet97/clockify-addon-sdk/testing";
    ${asks ? "" : 'import {webhookExamples} from "../src/generated/fixtures.js";\n    '}import {startTwin} from "./twin.js";

    // What ${asks ? "the owner and a member get" : "the add-on sends when people change records and when its jobs run,"} in a workspace with an entry at the start of every day, a running timer, breaks,
    // time off and a time zone far from UTC. npm run answers records it in ${recordedAnswers}. From
    // then on, a change of an answer fails. A recorded answer is not proven right: read it.
    const recorded = existsSync(import.meta.filename + ".snapshot") || process.execArgv.includes("--test-update-snapshots");

    async function unchanged(t:TestContext${asks ? ", request:AnswerRequest" : ""}) {
      if (!recorded) return t.skip("no recorded answers: run npm run answers");
      const answersAt = (hour:number) => ${
        asks
          ? `everyAnswer(
        transport => startTwin(t, ${given}}), request${options});`
          : `everyEvent(
        // The answers hold the errors of the add-on, so the console does not need them.
        transport => startTwin(t, ${given}, env:{onError:()=>undefined}}), webhookExamples${options});`
      }
      const evening = await answersAt(18.5);
      t.assert.snapshot(evening);
      // At 08:30 the day is the same there and still the day before in UTC. A figure of "today" must be about the same day.
      const morning = await answersAt(8.5);
      t.assert.snapshot(isDeepStrictEqual(morning, evening) ? "the same at 08:30" : {"at 08:30":morning});
    }

    ${
      asks
        ? requests
            .map(
              ({ name, request }) =>
                `test(${JSON.stringify(name)}, t => unchanged(t, ${JSON.stringify(request)}));`,
            )
            .join("\n")
        : 'test("what the add-on sends by itself", unchanged);'
    }`;
}

/**
 * What a test with checkInvariants needs to run the add-on on its own store: imports, code before the test, and the options
 * with the token codec and a fresh database for each run. SQLite in memory is the harness's default.
 */
export function invariantHarness(store) {
  if (store === "memory")
    return { testing: "", imports: "", open: "", options: "" };
  const {
    testing = "",
    imports = "",
    open = "",
  } = store === "sqlite" ? {} : testDatabase[store];
  return {
    testing,
    imports: `${imports}
      import {tokenCodec} from "../src/generated/codec.js";`,
    open,
    options: `env:{codec:tokenCodec(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"))},
      ${open && "database,"}`,
  };
}

export const invariantsTest = "tests/invariants.test.ts";

/** The test that runs the rules of workflow/invariants.ts. */
export function invariantsTestSource(store) {
  const harness = invariantHarness(store);
  return `import assert from "node:assert/strict";
import { test } from "node:test";
import { checkInvariants, formatInvariantReport${harness.testing} } from "@apet97/clockify-addon-sdk/testing";
${harness.imports}
import { addon } from "../src/generated/addon.js";
import { invariants } from "../workflow/invariants.js";

${harness.open}

// --workflow verify runs these invariants itself, from the approved file, so they do not run twice.
const skip = process.env.${workflowRunsInvariants} !== undefined;

test("the approved invariants hold across seeded runs with faults and removal", { skip }, async (t) => {
  const report = await checkInvariants({
    addon,
    ${harness.options}
    ...invariants,
  });
  const text = formatInvariantReport(report);
  t.diagnostic(text);
  assert.ok(report.ok, text);
});
`;
}

/** tests/projections.test.ts: the rule that checkInvariants has for each projection, after what people do with entries. */
export function projectionTest({ store }) {
  const { testing, imports, open, options } = invariantHarness(store);
  return `import assert from "node:assert/strict";
    import {test} from "node:test";
    import {checkInvariants, formatInvariantReport, timeEntryFaults, timeEntrySteps${testing}} from "@apet97/clockify-addon-sdk/testing";
    ${imports}
    import {addon} from "../src/generated/addon.js";

    ${open}

    // The SDK checks that each projection equals Clockify's time entries once its hourly job has run. Add your own
    // rules to invariants, for example that a stored total equals the rows.
    test("the projection equals Clockify's time entries after changes, lost webhooks and failed requests", async () => {
      const report = await checkInvariants({
        addon,
        ${options}
        invariants:[],
        steps:timeEntrySteps,
        faults:timeEntryFaults,
        ${store === "d1" ? "// Each run starts its own local D1 database, so this takes fewer runs than on SQLite.\n        runs:5," : ""}
      });
      assert.ok(report.ok, formatInvariantReport(report));
    });`;
}
