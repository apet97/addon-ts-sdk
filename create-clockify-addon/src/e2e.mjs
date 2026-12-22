import { WRANGLER_COMPATIBILITY_DATE } from "./wrangler-date.mjs";

function node(postgres, memory, installs) {
  const observe = memory
    ? ""
    : `const jobs = server.addon.jobs.forInstallation(
        {workspaceId:clock.workspaceId,addonId:clock.addonId},
        ()=>Promise.reject(new Error("A status read needs no Clockify client.")),
      );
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
    assert.equal(selected.name,schema);`
    : "";
  return {
    imports: `import {serve} from "@apet97/clockify-addon-sdk/runtime/node";
      import {addon} from "../src/generated/addon.js";
      ${memory ? "" : 'import {tokenCodec} from "../src/generated/codec.js"; import {setTimeout as delay} from "node:timers/promises";'}
      ${postgres ? 'import {Pool} from "pg"; import {createPostgresDatabase,sql} from "@apet97/clockify-addon-sdk/stores/postgres";' : ""}`,
    setup: `${setup}
      const server = await serve(addon, {
        env:{}, port:0, publicOrigin:manifest.baseUrl, parentOrigin, publicKey:clock.publicKeyPem, fetch:clock.fetch,
        ${postgres ? "db," : memory ? "" : 'databasePath:":memory:",allowEphemeralStorage:true,'}
        ${memory ? "" : 'codec:tokenCodec(secret),schedule:"manual",'}
      });
      ${postgres ? "cleanup.defer" : "t.after"}(()=>server.close());
      function dispatch(request:Request): Promise<Response> {return fetch(server.url+request.url.slice(manifest.baseUrl.length),request);}
      ${observe}`,
    constants: memory ? "" : "const jobPolls = 500; const pollMs = 10;",
    finished: memory
      ? ""
      : "await finished(String(reply.subjectId),start.succeeded);",
    scheduled: memory
      ? ""
      : installs
        ? `// The installed handler may have started a scheduled job. Its run ends before the job is started again.
      const waiting = new Map(schedules.map(job=>[job,"not started"]));
      for (let poll=0; poll<jobPolls && waiting.size; poll++) {
        for (const outcome of await server.addon.runSchedules()) {
          if (outcome.status==="started") assert.equal((await outcome.completion).status,"succeeded",outcome.job);
          else if (outcome.reason==="not-due") {
            const state = (await jobs.status(outcome.job))?.state;
            assert.ok(state!=="failed" && state!=="interrupted",outcome.job + " " + state);
          } else {
            waiting.set(outcome.job,outcome.reason);
            continue;
          }
          waiting.delete(outcome.job);
        }
        if (waiting.size) await delay(pollMs);
      }
      assert.deepEqual([...waiting],[]);`
        : `const started = await server.addon.runSchedules();
      assert.deepEqual(started.map(({job,status})=>[job,status]),schedules.map(job=>[job,"started"]));
      for (const outcome of started)
        if (outcome.status==="started") assert.equal((await outcome.completion).status,"succeeded",outcome.job);`,
  };
}

function worker(d1) {
  return {
    imports: `import {build} from "esbuild";
      import {Miniflare, convertV4MiniflareOptions, Response as WorkerResponse} from "miniflare";
      ${d1 ? 'import {setTimeout as delay} from "node:timers/promises";' : ""}`,
    setup: `const bundle = await build({
      bundle:true, format:"esm", write:false, target:"es2022",external:["cloudflare:workers"],
      stdin: { resolveDir:process.cwd(), contents:[
        'import {env} from "cloudflare:workers";',
        'import {worker} from "@apet97/clockify-addon-sdk/runtime/worker";',
        'import {addon} from "./src/generated/addon.ts";',
        ${d1 ? `'import {tokenCodec} from "./src/generated/codec.ts";',` : ""}
        'export default worker(addon,{publicKey:env.PUBLIC_KEY${d1 ? ",codec:tokenCodec(env.ADDON_KEY)" : ""}});'
      ].join("\\n") }
    });
    const runtime = new Miniflare(convertV4MiniflareOptions({
      modules:true,script:bundle.outputFiles[0].text,compatibilityDate:"${WRANGLER_COMPATIBILITY_DATE}",
      bindings:{PUBLIC_BASE_URL:manifest.baseUrl,CLOCKIFY_PARENT_ORIGIN:parentOrigin,PUBLIC_KEY:clock.publicKeyPem,${d1 ? "ADDON_KEY:secret" : ""}},
      ${d1 ? 'd1Databases:["DB"],unsafeTriggerHandlers:true,' : ""}
      async outboundService(request) {
        const response=await clock.fetch(request.url,{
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
    async function finished(subjectId:string) {
      const subject = JSON.stringify([clock.workspaceId,clock.addonId,subjectId]);
      let status: string | undefined;
      for (let poll=0; poll<jobPolls && (status===undefined || status==="running"); poll++) {
        await delay(pollMs);
        const receipt = await db.prepare("SELECT status FROM clockify_job_receipts WHERE subject_id = ?").bind(subject).first<{status:string}>();
        status = receipt?.status;
      }
      assert.equal(status,"succeeded",subjectId);
    }`
        : ""
    }`,
    constants: d1 ? "const jobPolls = 500; const pollMs = 10;" : "",
    finished: d1 ? "await finished(String(reply.subjectId));" : "",
    scheduled: d1
      ? `assert.equal((await runtime.dispatchFetch("http://localhost/cdn-cgi/local/scheduled")).status,200);
      for (const job of schedules) await finished(job);`
      : "",
  };
}

export function e2e({ runtime, store, lifecycle, jobs, projections }) {
  const memory = store === "memory";
  const installs =
    lifecycle?.installed !== undefined &&
    (projections !== undefined ||
      Object.values(jobs ?? {}).some(({ every }) => every));
  const local =
    runtime === "worker"
      ? worker(store === "d1")
      : node(store === "postgres", memory, installs);
  return `import assert from "node:assert/strict";
    import {test} from "node:test";
    import {validateClockifyManifest} from "@apet97/clockify-addon-sdk";
    import {emulateAddon} from "@apet97/clockify115-testkit/addon";
    import {routes, ${memory ? "" : "schedules, "}webhookExamples} from "../src/generated/fixtures.js";
    import {assets} from "../src/generated/pages.js";
    import expected from "../manifest.json" with {type:"json"};
    ${local.imports}
    ${local.constants}

    test("signed Clockify installation, pages, actions, deliveries and removal",async t=>{
      const validated = validateClockifyManifest(expected);
      assert.ok(validated.ok);
      const manifest = validated.value;
      const parentOrigin="https://app.clockify.me";
      const clock = emulateAddon({manifest,role:"owner",handler:req=>dispatch(req)});
      t.after(()=>clock.close());
      ${memory ? "" : 'const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");'}
      ${local.setup}

      const get = (path:string)=>dispatch(new Request(manifest.baseUrl+path));
      const served=await get("/manifest");
      assert.equal(served.status,200);
      assert.deepEqual(await served.json(),expected);
      assert.equal((await get("/healthz")).status,200);
      assert.ok((await clock.sendLifecycle("INSTALLED")).ok);
      const pages = [
        ...(manifest.components ?? []),
        ...(typeof manifest.settings==="string" ? [{path:manifest.settings,accessLevel:"ADMINS"}] : []),
      ];
      for (const {path,accessLevel} of pages) {
        assert.equal((await get(path)).status,401,path);
        const page = await clock.sendComponent(path);
        assert.equal(page.status,200,path);
        assert.ok(page.headers.get("content-type")?.startsWith("text/html"),path);
        assert.equal((await clock.sendComponent(path,{role:"member"})).status,accessLevel==="ADMINS" ? 403 : 200,path);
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
      // Each example names a record the emulator holds, so a handler that reads the entity again finds it.
      const tables=[[/TIMER|TIME_ENTRY/,"entries"],[/PROJECT/,"projects"],[/CLIENT/,"clients"],[/TAG/,"tags"]] as const;
      const seeded=(event:string)=>{
        const table=tables.find(([pattern])=>pattern.test(event))?.[1];
        const record=table?clock.state[table][0]:undefined;
        return record?{id:record.id,...(typeof record.userId==="string"&&{userId:record.userId})}:{};
      };
      for (const {event,path,payload,once} of webhookExamples) {
        const send=()=>clock.sendWebhook(event,{...payload,...seeded(event),workspaceId:clock.workspaceId},{path});
        const delivery = await send();
        assert.ok(delivery.ok,event+" returned "+delivery.status);
        if (once) assert.equal((await send()).status,204,event);
      }
      assert.ok((await clock.sendLifecycle("DELETED")).ok);
      assert.equal((await clock.sendLifecycle("STATUS_CHANGED",{status:"ACTIVE"})).status,401);
    });`;
}

/** How tests/twin.ts starts the add-on for each target: imports, start code and what it returns. */
function twinTarget({ runtime, store }) {
  const memory = store === "memory";
  const codec = memory ? "" : "codec:tokenCodec(secret),";
  if (runtime === "worker") {
    const d1 = store === "d1";
    return {
      imports: `import {build} from "esbuild";
    import {Miniflare, convertV4MiniflareOptions, Response as WorkerResponse} from "miniflare";`,
      shared: `// One bundle of the Worker per test run; each test gets its own Miniflare instance.
    let bundled: Promise<string> | undefined;
    function bundle():Promise<string> {
      bundled ??= build({
        bundle:true, format:"esm", write:false, target:"es2022", external:["cloudflare:workers"],
        stdin:{ resolveDir:process.cwd(), contents:[
          'import {env} from "cloudflare:workers";',
          'import {worker} from "@apet97/clockify-addon-sdk/runtime/worker";',
          'import {addon} from "./src/generated/addon.ts";',
          ${d1 ? `'import {tokenCodec} from "./src/generated/codec.ts";',` : ""}
          'export default worker(addon,{publicKey:env.PUBLIC_KEY${d1 ? ",codec:tokenCodec(env.ADDON_KEY)" : ""}});',
        ].join("\\n") },
      }).then(result=>result.outputFiles[0].text);
      return bundled;
    }`,
      start: `const runtime = new Miniflare(convertV4MiniflareOptions({
        modules:true, script:await bundle(), compatibilityDate:"${WRANGLER_COMPATIBILITY_DATE}",
        bindings:{PUBLIC_BASE_URL:manifest.baseUrl, CLOCKIFY_PARENT_ORIGIN:parentOrigin, PUBLIC_KEY:clock.publicKeyPem, ${d1 ? "ADDON_KEY:secret" : ""}},
        ${d1 ? 'd1Databases:["DB"],' : ""}
        async outboundService(request) {
          const response = await clock.fetch(request.url, {
            method:request.method, headers:Object.fromEntries(request.headers),
            body:request.body && await request.arrayBuffer(),
          });
          return new WorkerResponse(response.body && await response.arrayBuffer(), {
            status:response.status, headers:Object.fromEntries(response.headers),
          });
        },
      }));
      t.after(()=>runtime.dispose());
      async function dispatch(request:Request):Promise<Response> {
        const response = await runtime.dispatchFetch(request.url, {
          method:request.method, headers:Object.fromEntries(request.headers),
          body:request.body && await request.arrayBuffer(),
        });
        return new Response(response.body && await response.arrayBuffer(), {
          status:response.status, headers:Object.fromEntries(response.headers),
        });
      }`,
      handle: "runtime",
      handleDoc: "the Miniflare instance running the Worker",
    };
  }
  const postgres = store === "postgres";
  return {
    imports: `import {serve} from "@apet97/clockify-addon-sdk/runtime/node";
    import {addon} from "../src/generated/addon.js";
    ${postgres ? 'import {Pool} from "pg"; import {createPostgresDatabase} from "@apet97/clockify-addon-sdk/stores/postgres";' : ""}`,
    shared: "",
    start: `${
      postgres
        ? `// Each test gets its own schema in the test database, dropped again afterwards.
      const connectionString = process.env.CLOCKIFY_TEST_POSTGRES_URL;
      if (!connectionString) throw new Error("Set CLOCKIFY_TEST_POSTGRES_URL to a test database.");
      const pool = new Pool({connectionString, connectionTimeoutMillis:5000});
      const schema = "addon_" + crypto.randomUUID().replaceAll("-", "");
      await pool.query("CREATE SCHEMA " + schema);
      const db = createPostgresDatabase(pool, {schema});`
        : ""
    }
      const server = await serve(addon, {
        env:{}, port:0, publicOrigin:manifest.baseUrl, parentOrigin, publicKey:clock.publicKeyPem, fetch:clock.fetch,
        ${postgres ? "db," : memory ? "" : 'databasePath:":memory:", allowEphemeralStorage:true,'}
        ${memory ? "" : `${codec} schedule:"manual",`}
      });
      t.after(async ()=>{
        await server.close();
        ${postgres ? 'await pool.query("DROP SCHEMA " + schema + " CASCADE"); await pool.end();' : ""}
      });
      function dispatch(request:Request):Promise<Response> {
        return fetch(server.url + request.url.slice(manifest.baseUrl.length), request);
      }`,
    handle: "server",
    handleDoc: "the running add-on server",
  };
}

/**
 * tests/twin.ts: start the add-on against the Clockify emulator on the project's own runtime and
 * store, install it and return helpers that call a view or action with a signed viewer token and
 * act as a workspace user, whose changes reach the add-on's webhooks.
 */
export function twinHelper(spec) {
  const memory = spec.store === "memory";
  const target = twinTarget(spec);
  return `import type {TestContext} from "node:test";
    import {validateClockifyManifest} from "@apet97/clockify-addon-sdk";
    import {emulateAddon} from "@apet97/clockify115-testkit/addon";
    import expected from "../manifest.json" with {type:"json"};
    ${target.imports}
    ${memory || spec.runtime === "worker" ? "" : `import {tokenCodec} from "../src/generated/codec.js";`}

    type Emulator = ReturnType<typeof emulateAddon>;
    type CallOptions = NonNullable<Parameters<Emulator["sendFromComponent"]>[1]>;
    export interface Reply {
      status:number;
      // A test reads the reply's fields freely; a wrong guess fails the test, which is what it is for.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      body:any;
    }

    async function reply(response:Response):Promise<Reply> {
      const text = await response.text();
      let body: unknown = text;
      try { body = text ? JSON.parse(text) : undefined; } catch { /* not JSON */ }
      return {status:response.status, body};
    }
    ${target.shared}

    /**
     * Start the add-on in this process against the local Clockify emulator (one workspace with seeded
     * users, projects, clients, tags and entries) and install it. The emulator signs every token, so
     * no Clockify account or API key is needed. Options pass to emulateAddon, such as role or now.
     */
    export async function startTwin(t:TestContext, options:Partial<Parameters<typeof emulateAddon>[0]> = {}) {
      const validated = validateClockifyManifest(expected);
      if (!validated.ok) throw new Error("manifest.json is invalid: run npm run regenerate.");
      const manifest = validated.value;
      const parentOrigin = "https://app.clockify.me";
      const clock = emulateAddon({manifest, role:"owner", handler:request=>dispatch(request), ...options});
      t.after(()=>clock.close());
      ${memory ? "" : 'const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");'}
      ${target.start}
      const installed = await clock.sendLifecycle("INSTALLED");
      if (!installed.ok) throw new Error("INSTALLED answered " + installed.status);
      const workspace = clock.backendUrl + "/workspaces/" + clock.workspaceId;
      return {
        clock,
        /** ${target.handleDoc[0].toUpperCase() + target.handleDoc.slice(1)}. */
        ${target.handle},
        /**
         * Call a view (GET) or action (POST) as the add-on's page script does: a fresh signed viewer
         * token in x-addon-token and same-origin headers. options.role signs it for another role,
         * such as "member" or "admin".
         */
        call: async (path:string, options:CallOptions = {}) => reply(await clock.sendFromComponent(path, options)),
        /** Call the add-on with no token and no page headers, as a stranger does: expect 401. */
        anonymous: async (path:string, init:RequestInit = {}) => reply(await dispatch(new Request(manifest.baseUrl + path, init))),
        /**
         * Act as the workspace owner on the emulated Clockify REST API, to seed or read back what the
         * handler uses: user("POST", "/tags", {name:"Old"}), user("GET", "/projects"). The emulator sends
         * the webhooks of a change to the add-on before it answers, so the next line can check what a
         * webhook handler did.
         */
        user: async (method:string, path:string, body?:unknown) => reply(await clock.fetch(workspace + path, {
          method, headers:{"content-type":"application/json"},
          ...(body !== undefined && {body:JSON.stringify(body)}),
        })),
      };
    }`;
}

/** tests/routes.test.ts: one test per view and action, which the developer extends. */
export function routeTests(routes) {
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

    // Each test starts the add-on against the local Clockify emulator and calls a view or action the
    // way Clockify's page does, with a signed token. Run them with npm test. A failing handler prints a
    // [clockify-addon] line with the cause.
    ${cases.join("\n\n")}`;
}

/**
 * What checkInvariants needs to run the add-on on its own store: imports, and options that supply the token codec and
 * a fresh database for each run. SQLite in memory is the harness's default.
 */
export function invariantHarness(store) {
  if (store === "memory") return { imports: "", options: "" };
  const database = {
    sqlite: { imports: "", options: "" },
    d1: {
      imports: `import {createD1Database} from "@apet97/clockify-addon-sdk/stores/d1";
        import {Miniflare, convertV4MiniflareOptions} from "miniflare";`,
      options: `async database() {
        const runtime = new Miniflare(convertV4MiniflareOptions({modules:true, script:"export default {}", d1Databases:["DB"]}));
        return {db:createD1Database(await runtime.getD1Database("DB")), close:()=>runtime.dispose()};
      },`,
    },
    postgres: {
      imports: `import {Pool} from "pg";
        import {createPostgresDatabase} from "@apet97/clockify-addon-sdk/stores/postgres";`,
      options: `async database() {
        const connectionString = process.env.CLOCKIFY_TEST_POSTGRES_URL;
        if (!connectionString) throw new Error("Set CLOCKIFY_TEST_POSTGRES_URL to a test database.");
        const pool = new Pool({connectionString, connectionTimeoutMillis:5000});
        const schema = "addon_" + crypto.randomUUID().replaceAll("-", "");
        await pool.query("CREATE SCHEMA " + schema);
        return {
          db: createPostgresDatabase(pool, {schema}),
          async close() {
            await pool.query("DROP SCHEMA " + schema + " CASCADE");
            await pool.end();
          },
        };
      },`,
    },
  }[store];
  return {
    imports: `${database.imports}
      import {tokenCodec} from "../src/generated/codec.js";`,
    options: `env:{codec:tokenCodec(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64"))},
      ${database.options}`,
  };
}

/** tests/projections.test.ts: the rule that checkInvariants has for each projection, after what people do with entries. */
export function projectionTest({ store }) {
  const { imports, options } = invariantHarness(store);
  return `import assert from "node:assert/strict";
    import {test} from "node:test";
    import {checkInvariants, formatInvariantReport, timeEntryFaults, timeEntrySteps} from "@apet97/clockify-addon-sdk/testing";
    ${imports}
    import {addon} from "../src/generated/addon.js";

    // The SDK checks that each projection equals Clockify's time entries once its hourly job has run. Add your own
    // rules to invariants, for example that a stored total equals the rows.
    test("the projection equals Clockify's time entries after changes, lost webhooks and failed requests", async () => {
      const report = await checkInvariants({
        addon,
        ${options}
        invariants:[],
        steps:timeEntrySteps,
        faults:timeEntryFaults,
        ${store === "d1" ? "// Each run starts its own Miniflare, which takes seconds.\n        runs:5," : ""}
      });
      assert.ok(report.ok, formatInvariantReport(report));
    });`;
}
