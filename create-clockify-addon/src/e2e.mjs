import { WRANGLER_COMPATIBILITY_DATE } from "./wrangler-date.mjs";

function node(postgres, memory) {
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
      ${postgres ? 'import {Pool} from "pg"; import {createPostgresDatabase,sql} from "@apet97/clockify-addon-sdk/stores/postgres";' : ""}`,
    setup: `${setup}
      const server = await serve(addon, {
        env:{}, port:0, publicOrigin:manifest.baseUrl, parentOrigin, publicKey:clock.publicKeyPem, fetch:clock.fetch,
        ${postgres ? "db," : memory ? "" : 'databasePath:":memory:",allowEphemeralStorage:true,'}
        ${memory ? "" : "codec:tokenCodec(secret),"}
      });
      ${postgres ? "cleanup.defer" : "t.after"}(()=>server.close());
      function dispatch(request:Request): Promise<Response> {return fetch(server.url+request.url.slice(manifest.baseUrl.length),request);}`,
  };
}

function worker(d1) {
  return {
    imports: `import {build} from "esbuild";
      import {Miniflare, convertV4MiniflareOptions, Response as WorkerResponse} from "miniflare";`,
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
      ${d1 ? 'd1Databases:["DB"],' : ""}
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
    };`,
  };
}

export function e2e({ runtime, store }) {
  const memory = store === "memory";
  const local =
    runtime === "worker"
      ? worker(store === "d1")
      : node(store === "postgres", memory);
  return `import assert from "node:assert/strict";
    import {test} from "node:test";
    import {emulateAddon} from "@apet97/clockify115-testkit/addon";
    import {addon} from "../src/generated/addon.js";
    import {webhookExamples} from "../src/generated/operations.js";
    import expected from "../manifest.json" with {type:"json"};
    ${!memory && runtime === "node" ? 'import {tokenCodec} from "../src/generated/codec.js";' : ""}
    ${local.imports}

    test("signed Clockify installation, delivery and removal",async t=>{
      const { manifest } = await addon.compile();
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
      for (const {path} of manifest.components ?? []) {
        assert.equal((await get(path)).status,401);
        assert.ok((await clock.sendComponent(path)).ok,path);
      }
      if (typeof manifest.settings==="string") assert.ok((await clock.sendComponent(manifest.settings)).ok);
      for (const {event,path,payload,once} of webhookExamples) {
        const send=()=>clock.sendWebhook(event,{...payload,workspaceId:clock.workspaceId},{path});
        const delivery = await send();
        assert.ok(delivery.ok,event+" returned "+delivery.status);
        if (once) assert.equal((await send()).status,204,event);
      }
      assert.ok((await clock.sendLifecycle("DELETED")).ok);
      assert.equal((await clock.sendLifecycle("STATUS_CHANGED",{status:"ACTIVE"})).status,401);
    });`;
}
