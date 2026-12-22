import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  agentContractErrors,
  collectDocumentationErrors,
  discoverActiveMarkdown,
  exampleReadmeErrors,
} from "../../scripts/verify-docs.mjs";

const temporaryRoots: string[] = [];

async function fixture(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "clockify-docs-"));
  temporaryRoots.push(root);
  for (const [file, content] of Object.entries(files)) {
    const target = join(root, file);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("documentation verification", () => {
  it("accepts a canonical pointer or matching body and rejects broken contracts", async () => {
    const sections = [
      "How an add-on works",
      "Commands",
      "Documentation ownership",
      "Stable engineering rules",
      "Layout",
      "Delivery",
    ]
      .map((s) => `## ${s}`)
      .join("\n");
    const root = await fixture({ "AGENTS.md": `# Agents\n\nIntro\n\n${sections}` });
    expect(await agentContractErrors(root)).toContain("Missing or unreadable CLAUDE.md");
    for (const content of ["\n@AGENTS.md\nLocal notes", `# Claude\n\nIntro\n\n${sections}`]) {
      await writeFile(join(root, "CLAUDE.md"), content);
      expect(await agentContractErrors(root)).toEqual([]);
    }
    for (const content of [
      "",
      "@missing.md",
      "# Other\n@AGENTS.md",
      `@wrong.md\n\nIntro\n\n${sections}`,
    ]) {
      await writeFile(join(root, "CLAUDE.md"), content);
      expect(await agentContractErrors(root)).not.toEqual([]);
    }
    await writeFile(join(root, "CLAUDE.md"), "@AGENTS.md");
    await writeFile(join(root, "AGENTS.md"), "# Empty contract");
    expect(await agentContractErrors(root)).not.toEqual([]);
    await rm(join(root, "AGENTS.md"));
    expect(await agentContractErrors(root)).toContain("Missing or unreadable AGENTS.md");
  });

  it("requires a README of each example add-on, and its row in the table of examples", async () => {
    const root = await fixture({
      "README.md":
        "[a](examples/with/README.md) [b](examples/without/) [c](examples/empty/README.md)",
      "examples/with/addon.spec.json": "{}",
      "examples/with/README.md": "# With",
      "examples/without/addon.spec.json": "{}",
      "examples/empty/addon.spec.json": "{}",
      "examples/empty/README.md": "\n",
      "examples/harness/package.json": "{}",
    });
    const missing = (name: string) =>
      `examples/${name}: missing README.md. Write what the add-on does, what it does not do and how it decides.`;
    expect(await exampleReadmeErrors(root)).toEqual([missing("empty"), missing("without")]);
    expect(await collectDocumentationErrors(root, { requiredFromIndex: [] })).toContain(
      missing("without"),
    );
    await writeFile(join(root, "README.md"), "[a](examples/with-more/) [b](examples/without/)");
    await writeFile(join(root, "examples/empty/README.md"), "# Empty");
    expect(await exampleReadmeErrors(root)).toEqual([
      "README.md: no link to examples/empty. Add a row to the table of examples.",
      "README.md: no link to examples/with. Add a row to the table of examples.",
      missing("without"),
    ]);
    expect(await exampleReadmeErrors(join(import.meta.dirname, "../.."))).toEqual([]);
  });

  it("matches decoded fragments exactly and ignores escaped opening brackets", async () => {
    const root = await fixture({
      "docs/README.md":
        "# literal_name\n\n[ok](#literal%5Fname)\n[wrong](#Literal_name!)\n\\[text](missing.md)",
    });
    expect(await collectDocumentationErrors(root, { requiredFromIndex: [] })).toEqual([
      "docs/README.md: missing anchor in docs/README.md: #Literal_name!",
    ]);
  });

  it("compares Marketplace provenance in both directions and checks each source and digest", async () => {
    const name = "01-guide.md";
    const official = "Source: https://dev-docs.marketplace.cake.com/clockify/guide.html";
    const digest = (source: string) => createHash("sha256").update(source).digest("hex");
    const root = await fixture({
      [`MARKETPLACE_DOCS/${name}`]: official,
      "scripts/verify-marketplace-docs.mjs": "",
    });
    const script = join(root, "scripts/verify-marketplace-docs.mjs");
    await copyFile(join(import.meta.dirname, "../../scripts/verify-marketplace-docs.mjs"), script);
    const verify = () =>
      execFileSync(process.execPath, [script], { stdio: "pipe", encoding: "utf8" });
    const provenance = (documents: Record<string, string>) =>
      writeFile(join(root, "MARKETPLACE_DOCS/provenance.json"), JSON.stringify({ documents }));
    await provenance({ [name]: digest(official) });
    expect(verify()).toContain("1 documents");
    await provenance({});
    expect(verify).toThrow(/every numbered document/);
    await provenance({ [name]: digest(official), "02-missing.md": digest("") });
    expect(verify).toThrow(/every numbered document/);
    await provenance({ [name]: digest("") });
    expect(verify).toThrow(/changed without/);
    const unofficial = "Source: https://example.com/guide";
    await writeFile(join(root, "MARKETPLACE_DOCS", name), unofficial);
    await provenance({ [name]: digest(unofficial) });
    expect(verify).toThrow(/official Marketplace source/);
    await rm(join(root, "MARKETPLACE_DOCS", name));
    await provenance({});
    expect(verify).toThrow(/Missing numbered/);
  });

  it("accepts reachable relative files and anchors", async () => {
    const root = await fixture({
      "docs/README.md": "# Docs\n\n[Guide](guide.md#run-it)\n",
      "docs/guide.md": "# Guide\n\n## Run it\n",
    });
    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual([]);
  });

  it("accepts escaped parentheses and angle-bracketed reference destinations", async () => {
    const root = await fixture({
      "docs/README.md":
        "# Docs\n\n[Escaped](guide\\(one\\).md)\n[Spaced][spaced]\n\n[spaced]: <guide one.md>\n",
      "docs/guide(one).md": "# Parentheses\n",
      "docs/guide one.md": "# Space\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide(one).md", "docs/guide one.md"],
        requiredFromIndex: ["docs/guide(one).md", "docs/guide one.md"],
      }),
    ).resolves.toEqual([]);
  });

  it("ignores tilde fences and long backtick fences containing shorter fences", async () => {
    const root = await fixture({
      "docs/README.md": [
        "# Docs",
        "",
        "~~~markdown",
        "[Tilde](missing-tilde.md)",
        "~~~",
        "",
        "````markdown",
        "[Long](missing-long.md)",
        "```",
        "[Still fenced](missing-after-short-close.md)",
        "````",
        "",
        "[Guide](guide.md)",
        "",
      ].join("\n"),
      "docs/guide.md": "# Guide\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual([]);
  });

  it("decodes reserved path characters and aggregates malformed percent encodings", async () => {
    const root = await fixture({
      "docs/README.md": "# Docs\n\n[Encoded](guide%23one.md)\n[Malformed](guide%ZZ.md)\n",
      "docs/guide#one.md": "# Encoded name\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide#one.md"],
        requiredFromIndex: ["docs/guide#one.md"],
      }),
    ).resolves.toEqual(["docs/README.md: invalid percent-encoding in link target: guide%ZZ.md"]);
  });

  it("reports directories without readable README files as missing targets", async () => {
    const root = await fixture({
      "docs/README.md": "# Docs\n\n[Directory](empty/)\n[Directory anchor](empty/#section)\n",
      "docs/empty/.keep": "",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md"],
        requiredFromIndex: [],
      }),
    ).resolves.toEqual([
      "docs/README.md: missing link target: empty/",
      "docs/README.md: missing link target: empty/#section",
    ]);
  });

  it("supports Setext headings and globally resolves colliding GFM anchors", async () => {
    const root = await fixture({
      "docs/README.md":
        "# Docs\n\n[One](guide.md#same)\n[Two](guide.md#same-1)\n[Three](guide.md#same-1-1)\n[Setext](guide.md#setext-heading)\n",
      "docs/guide.md": "# Same\n\n## Same\n\n### Same-1\n\nSetext heading\n--------------\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual([]);
  });

  it("validates inline image targets without treating images as index navigation", async () => {
    const root = await fixture({
      "docs/README.md":
        "# Docs\n\n![Existing guide image](guide.md)\n![Missing image](missing.png)\n",
      "docs/guide.md": "# Guide\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual([
      "docs/README.md: missing link target: missing.png",
      "docs/README.md: does not link required document docs/guide.md",
    ]);
  });

  it("counts referenced links but not referenced images as index navigation", async () => {
    const root = await fixture({
      "docs/README.md":
        "# Docs\n\n[Guide][guide]\n![Preview][preview]\n\n[guide]: <guide one.md>\n[preview]: preview.png\n",
      "docs/guide one.md": "# Guide\n",
      "docs/preview.png": "image",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide one.md"],
        requiredFromIndex: ["docs/guide one.md", "docs/preview.png"],
      }),
    ).resolves.toEqual(["docs/README.md: does not link required document docs/preview.png"]);
  });

  it("validates linked images and their outer navigation independently", async () => {
    const root = await fixture({
      "docs/README.md": "# Docs\n\n[![Badge](missing.png)](guide.md)\n",
      "docs/guide.md": "# Guide\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual(["docs/README.md: missing link target: missing.png"]);
  });

  it("treats an escaped exclamation mark before a link as literal text", async () => {
    const root = await fixture({
      "docs/README.md": "# Docs\n\n\\![Guide](guide.md)\n",
      "docs/guide.md": "# Guide\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual([]);
  });

  it("ignores links in inline code and HTML comments beside rendered links", async () => {
    const root = await fixture({
      "docs/README.md": [
        "# Docs",
        "",
        "`[Inline](missing-inline.md) [Guide](guide.md)`",
        "<!-- [Comment](missing-comment.md) [Guide](guide.md) -->",
        "[Rendered](rendered.md)",
        "",
      ].join("\n"),
      "docs/guide.md": "# Guide\n",
      "docs/rendered.md": "# Rendered\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md", "docs/rendered.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual(["docs/README.md: does not link required document docs/guide.md"]);
  });

  it("does not treat an HTML comment opener inside inline code as a comment", async () => {
    const root = await fixture({
      "docs/README.md": [
        "# Docs",
        "",
        "<!-- [Comment](missing-comment.md) -->",
        "`<!--`",
        "",
        "[Guide](guide.md)",
        "",
      ].join("\n"),
      "docs/guide.md": "# Guide\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual([]);
  });

  it("does not treat backticks inside HTML comments as inline code", async () => {
    const root = await fixture({
      "docs/README.md": "# Docs\n\n<!-- ` [Comment](missing-comment.md) -->\n[Guide](guide.md)\n",
      "docs/guide.md": "# Guide\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual([]);
  });

  it("ignores links in blockquoted variable-length fences beside rendered links", async () => {
    const root = await fixture({
      "docs/README.md": [
        "# Docs",
        "",
        "> ````markdown",
        "> [Quoted](missing-quoted.md)",
        "> ```",
        "> [Still quoted](missing-after-short-close.md)",
        "> [Guide](guide.md)",
        "> ````",
        "",
        "[Rendered](rendered.md)",
        "",
      ].join("\n"),
      "docs/guide.md": "# Guide\n",
      "docs/rendered.md": "# Rendered\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md", "docs/rendered.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual(["docs/README.md: does not link required document docs/guide.md"]);
  });

  it("ignores links in an unordered-list-contained fence", async () => {
    const root = await fixture({
      "docs/README.md": [
        "# Docs",
        "",
        "- ```",
        "  [Hidden](missing-unordered.md)",
        "  ```",
        "",
        "[Guide](guide.md)",
        "",
      ].join("\n"),
      "docs/guide.md": "# Guide\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual([]);
  });

  it("honors variable fence lengths inside an ordered list", async () => {
    const root = await fixture({
      "docs/README.md": [
        "# Docs",
        "",
        "1. ````markdown",
        "   [Hidden](missing-ordered.md)",
        "   ```",
        "   [Still hidden](missing-after-short-close.md)",
        "   ````",
        "",
        "[Guide](guide.md)",
        "",
      ].join("\n"),
      "docs/guide.md": "# Guide\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual([]);
  });

  it("resolves a reference definition destination on the following line", async () => {
    const root = await fixture({
      "docs/README.md": "# Docs\n\n[Guide][guide]\n\n[guide]:\n  guide.md\n",
      "docs/guide.md": "# Guide\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual([]);
  });

  it("validates a missing multiline reference destination", async () => {
    const root = await fixture({
      "docs/README.md": "# Docs\n\n[Guide][guide]\n\n[guide]:\n  missing.md\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md"],
        requiredFromIndex: [],
      }),
    ).resolves.toEqual(["docs/README.md: missing link target: missing.md"]);
  });

  it("discovers an ATX heading inside a blockquote container", async () => {
    const root = await fixture({
      "docs/README.md": "# Docs\n\n[Quoted](guide.md#quoted-heading)\n",
      "docs/guide.md": "> # Quoted heading\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual([]);
  });

  it("uses rendered reference-link text when discovering heading anchors", async () => {
    const root = await fixture({
      "docs/README.md": "# Docs\n\n[Reference heading](guide.md#guide)\n",
      "docs/guide.md": "## [Guide][g]\n\n[g]: target.md\n",
      "docs/target.md": "# Target\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md", "docs/target.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual([]);
  });

  it("ignores headings inside HTML comments beside rendered headings", async () => {
    const root = await fixture({
      "docs/README.md":
        "# Docs\n\n[Hidden](guide.md#comment-heading)\n[Visible](guide.md#visible-heading)\n",
      "docs/guide.md": "<!--\n# Comment heading\n-->\n# Visible heading\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual(["docs/README.md: missing anchor in docs/guide.md: #comment-heading"]);
  });

  it("ignores headings inside multiline code spans beside rendered headings", async () => {
    const root = await fixture({
      "docs/README.md":
        "# Docs\n\n[Hidden](guide.md#code-heading)\n[Visible](guide.md#visible-heading)\n",
      "docs/guide.md": "`code span\n# Code heading\ncontinues`\n# Visible heading\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual(["docs/README.md: missing anchor in docs/guide.md: #code-heading"]);
  });

  it("uses inline-link text with balanced destinations for heading anchors", async () => {
    const root = await fixture({
      "docs/README.md": "# Docs\n\n[Valid](guide.md#guide)\n[Missing](guide.md#absent)\n",
      "docs/guide.md": "# [Guide](target(one).md)\n",
      "docs/target(one).md": "# Target\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md", "docs/target(one).md"],
        requiredFromIndex: ["docs/guide.md"],
      }),
    ).resolves.toEqual(["docs/README.md: missing anchor in docs/guide.md: #absent"]);
  });

  it("rejects file and directory README symlinks that leave the repository", async () => {
    const outsideRoot = await mkdtemp(join(tmpdir(), "clockify-docs-outside-"));
    temporaryRoots.push(outsideRoot);
    await writeFile(join(outsideRoot, "outside.md"), "# Outside\n");
    await mkdir(join(outsideRoot, "guide"));
    await writeFile(join(outsideRoot, "guide", "README.md"), "# Outside directory\n");

    const root = await fixture({
      "docs/README.md":
        "# Docs\n\n[File](file-link.md)\n[Directory](directory-link/#outside-directory)\n",
    });
    await symlink(join(outsideRoot, "outside.md"), join(root, "docs", "file-link.md"));
    await symlink(join(outsideRoot, "guide"), join(root, "docs", "directory-link"));

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md"],
        requiredFromIndex: [],
      }),
    ).resolves.toEqual([
      "docs/README.md: link escapes the repository: file-link.md",
      "docs/README.md: link escapes the repository: directory-link/#outside-directory",
    ]);
  });

  it("reports broken files, anchors, and index reachability together", async () => {
    const root = await fixture({
      "docs/README.md": "# Docs\n\n[Broken](missing.md)\n[Anchor](guide.md#absent)\n",
      "docs/guide.md": "# Guide\n\n## Present\n",
      "docs/unlinked.md": "# Unlinked\n",
    });
    const errors = await collectDocumentationErrors(root, {
      documents: ["docs/README.md", "docs/guide.md", "docs/unlinked.md"],
      requiredFromIndex: ["docs/unlinked.md"],
    });
    expect(errors.join("\n")).toContain("missing.md");
    expect(errors.join("\n")).toContain("#absent");
    expect(errors.join("\n")).toContain("docs/unlinked.md");
  });

  it("exports the active stale documentation claims", async () => {
    const verifier = (await import("../../scripts/verify-docs.mjs")) as {
      readonly STALE_CLAIMS?: readonly string[];
    };

    expect(verifier.STALE_CLAIMS).toEqual([
      "does not add a Clockify REST client",
      "No REST client or token exchange client is included",
      "not published to the npm registry",
    ]);
  });

  it("reports a configured stale claim in an active document", async () => {
    const root = await fixture({
      "docs/README.md": "# Docs\n",
      "docs/guide.md": "# Guide\n\nThis SDK does not add a Clockify REST client.\n",
    });

    await expect(
      collectDocumentationErrors(root, {
        documents: ["docs/README.md", "docs/guide.md"],
        requiredFromIndex: [],
        staleClaims: ["does not add a Clockify REST client"],
      }),
    ).resolves.toEqual(["docs/guide.md: stale claim: does not add a Clockify REST client"]);
  });

  it("does not scan excluded historical or upstream documents for stale claims", async () => {
    const stale = "This SDK does not add a Clockify REST client.\n";
    const root = await fixture({
      "docs/README.md": "# Docs\n",
      "docs/archive/old.md": stale,
      "MARKETPLACE_DOCS/01-upstream.md": stale,
      ".superpowers/sdd/task.md": stale,
    });

    await expect(
      collectDocumentationErrors(root, {
        requiredFromIndex: [],
        staleClaims: ["does not add a Clockify REST client"],
      }),
    ).resolves.toEqual([]);
  });

  it("excludes local execution metadata from active markdown discovery", async () => {
    const root = await fixture({
      ".remember/now.md": "# Local memory\n\n[Local only](missing.md)\n",
      ".superpowers/sdd/task-3-brief.md": "# Task\n\n[Local only](missing.md)\n",
      ".worktrees/other/docs/guide.md": "# Other worktree\n",
      // The clockify-ts-sdk commit that `npm run local:setup` fetched: another repository's documents.
      ".sdk/0123456789abcdef0123456789abcdef01234567/clockify-ts-sdk/README.md":
        "# Fetched SDK\n\n[Its own link](missing.md)\n",
      "addon-java-sdk-main/readme.md": "# Upstream checkout\n",
      "GOAL.md": "# Local goal\n",
      "NEW_SESSION_PROMPT.md": "# Local prompt\n",
      "verification_report.md": "# Local report\n",
      "docs/README.md": "# Docs\n",
      "docs/guide.md": "# Guide\n",
    });

    await expect(discoverActiveMarkdown(root)).resolves.toEqual([
      "docs/README.md",
      "docs/guide.md",
    ]);
  });
});
