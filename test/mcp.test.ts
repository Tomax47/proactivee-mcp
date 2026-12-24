import { z } from "zod";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { ProactiveClient } from "../src/client.js";
import { assertSafeBaseUrl, loadConfig } from "../src/config.js";
import { TokenStore, needsRefresh } from "../src/credentials.js";
import { TOOLS, formatResult, MAX_OUTPUT_CHARS } from "../src/tools.js";

const jwt = (exp: number) => `x.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.y`;
const future = () => jwt(Math.floor(Date.now() / 1000) + 3600);
const past = () => jwt(Math.floor(Date.now() / 1000) - 10);

const ok = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ status: "success", data }), { status });
const fail = (status: number, msg = "nope") =>
  new Response(JSON.stringify({ status: "failure", error_message: msg }), { status });

function setup(fetchImpl: typeof fetch, access = future()) {
  const path = join(mkdtempSync(join(tmpdir(), "pim-")), "creds.json");
  const config = { baseUrl: "https://app.test", accessToken: access, refreshToken: "r0", requestTimeoutMs: 1000 };
  const store = new TokenStore({ accessToken: access, refreshToken: "r0" }, path);
  return { client: new ProactiveClient(config, store, fetchImpl), store, path };
}

describe("tool surface", () => {
  it("exposes no repository, assistant or token tools", () => {
    for (const t of TOOLS) assert.doesNotMatch(t.name, /assistant|repositor|token|integration/);
  });

  it("marks exactly the delete and release move tools as destructive", () => {
    assert.deepEqual(
      TOOLS.filter((t) => t.destructive).map((t) => t.name).sort(),
      [
        "knowledge_category_delete", "knowledge_command_delete", "knowledge_prompt_delete",
        "knowledge_resource_delete", "knowledge_runbook_delete", "knowledge_skill_delete", "project_delete", "release_update_status", "report_delete",
        "task_delete",
      ],
    );
    for (const t of TOOLS.filter((x) => x.destructive)) assert.equal(t.readOnly, false);
  });

  it("maps writes to the expected requests", async () => {
    const seen: { url: string; method?: string; body?: string }[] = [];
    const { client } = setup((async (url: URL, init: RequestInit) => {
      seen.push({ url: String(url), method: init.method, body: init.body as string });
      return ok({});
    }) as unknown as typeof fetch);
    const run = (name: string, args: Record<string, unknown>) => {
      const def = TOOLS.find((t) => t.name === name)!;
      return def.run(client, z.object(def.shape).parse(args) as never);
    };
    await run("task_create", { project_id: "p1", title: "T", type: "FEATURE", assigned_to_id: "u1", estimated_hours: 2 });
    await run("task_update", { project_id: "p1", task_id: "t1", due_date: "2026-12-01" });
    await run("task_delete", { project_id: "p1", task_id: "t1" });
    await run("project_delete", { project_id: "p1" });
    await run("knowledge_prompt_update", { id: "k1", category_id: null });
    await run("knowledge_resource_create", { title: "R", type: "NOTE", public_access: true });
    await run("knowledge_category_delete", { id: "c/1" });
    await run("knowledge_skill_create", { title: "S", description: "Writes notes", category_id: "c1", tags: ["docs"] });
    await run("knowledge_skill_update", { id: "s1", description: null });
    assert.deepEqual(
      seen.map((s) => `${s.method} ${new URL(s.url).pathname}`),
      [
        "POST /api/v1/projects/p1/tasks",
        "PATCH /api/v1/projects/p1/tasks/t1",
        "DELETE /api/v1/projects/p1/tasks/t1",
        "PATCH /api/v1/projects/p1",
        "PATCH /api/v1/knowledge-vault/prompts/k1",
        "POST /api/v1/knowledge-vault/resources",
        "DELETE /api/v1/knowledge-vault/categories/c%2F1",
        "POST /api/v1/knowledge-vault/skills",
        "PATCH /api/v1/knowledge-vault/skills/s1",
      ],
    );
    assert.deepEqual(JSON.parse(seen[0].body!), { title: "T", type: "FEATURE", assignedToId: "u1", estimatedHours: 2 });
    assert.deepEqual(JSON.parse(seen[1].body!), { dueDate: "2026-12-01" });
    assert.deepEqual(JSON.parse(seen[3].body!), { status: "DISCARDED" });
    assert.deepEqual(JSON.parse(seen[4].body!), { categoryId: null });
    assert.deepEqual(JSON.parse(seen[5].body!), { title: "R", type: "NOTE", publicAccess: true });
    assert.equal(seen[6].body, undefined);
    assert.deepEqual(JSON.parse(seen[7].body!), { title: "S", description: "Writes notes", categoryId: "c1", tags: ["docs"] });
    assert.deepEqual(JSON.parse(seen[8].body!), { description: null });
  });

  it("maps report tools to the expected requests", async () => {
    const seen: { url: string; method?: string; body?: string }[] = [];
    const { client } = setup((async (url: URL, init: RequestInit) => {
      seen.push({ url: String(url), method: init.method, body: init.body as string });
      return ok({});
    }) as unknown as typeof fetch);
    const run = (name: string, args: Record<string, unknown>) => {
      const def = TOOLS.find((t) => t.name === name)!;
      return def.run(client, z.object(def.shape).parse(args) as never);
    };
    await run("reports_list", { kind: "QA_GUIDE", project_id: "p1", latest: true, page_size: 5 });
    await run("reports_list", {});
    await run("report_get", { id: "r/1" });
    await run("report_create", {
      kind: "QA_GUIDE",
      title: "T",
      body: "<p>x</p>",
      project_id: "p1",
      period_start: "2026-11-25",
      previous_report_id: "r0",
      task_ids: ["t1", "t2"],
      access_level: "ORGANIZATION",
      status: "PUBLISHED",
    });
    await run("report_update", { id: "r1", title: "New", project_id: null, task_ids: [] });
    await run("report_delete", { id: "r1" });
    await run("report_comments_list", { id: "r1" });
    await run("report_comment_create", { id: "r1", body: "Fixed", parent_id: "c1" });
    await run("report_comment_create", { id: "r1", body: "Why?", quote: "Open the page", quote_suffix: " twice" });
    await run("report_comment_resolve", { id: "r1", comment_id: "c/1", resolved: true });
    await run("report_point_update", { id: "r1", point_key: "p-1", done: false });
    assert.deepEqual(
      seen.map((s) => `${s.method} ${new URL(s.url).pathname}${new URL(s.url).search}`),
      [
        "GET /api/v1/reports?kind=QA_GUIDE&projectId=p1&latest=1&pageSize=5",
        "GET /api/v1/reports",
        "GET /api/v1/reports/r%2F1",
        "POST /api/v1/reports",
        "PATCH /api/v1/reports/r1",
        "DELETE /api/v1/reports/r1",
        "GET /api/v1/reports/r1/comments",
        "POST /api/v1/reports/r1/comments",
        "POST /api/v1/reports/r1/comments",
        "PATCH /api/v1/reports/r1/comments/c%2F1",
        "PATCH /api/v1/reports/r1/points",
      ],
    );
    assert.deepEqual(JSON.parse(seen[3].body!), {
      kind: "QA_GUIDE",
      title: "T",
      body: "<p>x</p>",
      projectId: "p1",
      periodStart: "2026-11-25",
      previousReportId: "r0",
      taskIds: ["t1", "t2"],
      accessLevel: "ORGANIZATION",
      status: "PUBLISHED",
    });
    assert.deepEqual(JSON.parse(seen[4].body!), { title: "New", projectId: null, taskIds: [] });
    assert.equal(seen[5].body, undefined);
    assert.deepEqual(JSON.parse(seen[7].body!), { body: "Fixed", parentId: "c1" });
    assert.deepEqual(JSON.parse(seen[8].body!), { body: "Why?", quote: "Open the page", quoteSuffix: " twice" });
    assert.deepEqual(JSON.parse(seen[9].body!), { resolved: true });
    assert.deepEqual(JSON.parse(seen[10].body!), { pointKey: "p-1", done: false });
  });

  it("marks the report read tools read-only and the write tools writable", () => {
    for (const name of ["reports_list", "report_get", "report_comments_list"]) {
      assert.equal(TOOLS.find((t) => t.name === name)?.readOnly, true, name);
    }
    for (const name of ["report_create", "report_update", "report_comment_create", "report_comment_resolve", "report_point_update"]) {
      const def = TOOLS.find((t) => t.name === name);
      assert.equal(def?.readOnly, false, name);
      assert.equal(def?.destructive, false, name);
    }
  });

  it("rejects bad report input before any request", () => {
    const def = TOOLS.find((t) => t.name === "report_create")!;
    const parse = (args: Record<string, unknown>) => z.object(def.shape).safeParse(args).success;
    assert.equal(parse({ kind: "QA_GUIDE", title: "T" }), true);
    assert.equal(parse({ kind: "NOPE", title: "T" }), false);
    assert.equal(parse({ kind: "QA_GUIDE", title: "" }), false);
    assert.equal(parse({ kind: "QA_GUIDE", title: "T", status: "APPROVED" }), false);
    assert.equal(parse({ kind: "QA_GUIDE", title: "T", period_start: "26/11/2026" }), false);
    assert.equal(parse({ kind: "QA_GUIDE", title: "T", task_ids: Array.from({ length: 51 }, (_, i) => `t${i}`) }), false);
  });

  it("exposes github_pull_request_merge_readiness_get as a read-only tool", () => {
    const def = TOOLS.find((t) => t.name === "github_pull_request_merge_readiness_get");
    assert.ok(def);
    assert.equal(def.readOnly, true);
    assert.equal(def.destructive, false);
    assert.deepEqual(Object.keys(def.shape), ["github_pr_id"]);
  });

  it("github_pull_request_merge_readiness_get issues the expected GET", async () => {
    let seen: { url: string; method?: string; body?: string } | null = null;
    const { client } = setup((async (url: URL, init: RequestInit) => {
      seen = { url: String(url), method: init.method, body: init.body as string };
      return ok({ ready: false, items: [] });
    }) as unknown as typeof fetch);
    const def = TOOLS.find((t) => t.name === "github_pull_request_merge_readiness_get")!;
    await def.run(client, z.object(def.shape).parse({ github_pr_id: "pr/1" }) as never);
    assert.equal(seen!.method, "GET");
    assert.equal(seen!.url, "https://app.test/api/v1/github/pull-requests/pr%2F1/merge-readiness");
    assert.equal(seen!.body, undefined);
  });

  it("knowledge_search, task_context_pack_get and vector_ask issue the expected requests", async () => {
    const seen: { url: string; method?: string; body?: string }[] = [];
    const { client } = setup((async (url: URL, init: RequestInit) => {
      seen.push({ url: String(url), method: init.method, body: init.body as string });
      return ok({});
    }) as unknown as typeof fetch);
    const run = async (name: string, args: Record<string, unknown>) => {
      const def = TOOLS.find((t) => t.name === name)!;
      assert.equal(def.readOnly, true);
      await def.run(client, z.object(def.shape).parse(args) as never);
    };
    await run("knowledge_search", { query: "deploy notes", types: ["runbook", "prompt"], limit: 5 });
    await run("task_context_pack_get", { project_id: "p/1", task_id: "t1" });
    await run("vector_ask", { prompt: "What is due today?" });
    assert.equal(seen[0].method, "GET");
    assert.equal(
      seen[0].url,
      "https://app.test/api/v1/knowledge-vault/search?q=deploy+notes&types=runbook%2Cprompt&limit=5",
    );
    assert.equal(seen[0].body, undefined);
    assert.equal(seen[1].method, "GET");
    assert.equal(seen[1].url, "https://app.test/api/v1/projects/p%2F1/tasks/t1/context-pack");
    assert.equal(seen[2].method, "POST");
    assert.equal(seen[2].url, "https://app.test/api/v1/assistant/ask");
    assert.deepEqual(JSON.parse(seen[2].body!), { prompt: "What is due today?" });
  });

  it("knowledge_resource_update maps access_level and access_domain", async () => {
    let seen: { url: string; method?: string; body?: string } | null = null;
    const { client } = setup((async (url: URL, init: RequestInit) => {
      seen = { url: String(url), method: init.method, body: init.body as string };
      return ok({});
    }) as unknown as typeof fetch);
    const def = TOOLS.find((t) => t.name === "knowledge_resource_update")!;
    const args = z.object(def.shape).parse({ id: "r1", access_level: "ORGANIZATION", access_domain: "acme.com" });
    await def.run(client, args as never);
    assert.equal(seen!.method, "PATCH");
    assert.deepEqual(JSON.parse(seen!.body!), { accessLevel: "ORGANIZATION", accessDomain: "acme.com" });
    assert.throws(() => z.object(def.shape).parse({ id: "r1", access_level: "TEAM" }));
  });

  it("task_update_status sends only the status field", async () => {
    let seen: { url: string; method?: string; body?: string } | null = null;
    const { client } = setup((async (url: URL, init: RequestInit) => {
      seen = { url: String(url), method: init.method, body: init.body as string };
      return ok({});
    }) as unknown as typeof fetch);
    const def = TOOLS.find((t) => t.name === "task_update_status")!;
    await def.run(client, { project_id: "p/1", task_id: "t1", status: "REVIEW" } as never);
    assert.equal(seen!.method, "PATCH");
    assert.equal(seen!.url, "https://app.test/api/v1/projects/p%2F1/tasks/t1");
    assert.deepEqual(JSON.parse(seen!.body!), { status: "REVIEW" });
  });

  it("truncates large output", () => {
    assert.ok(formatResult("x".repeat(MAX_OUTPUT_CHARS * 2)).includes("truncated"));
  });
});

describe("config", () => {
  it("requires https except for localhost", () => {
    assert.equal(assertSafeBaseUrl("https://a.com/x"), "https://a.com");
    assert.equal(assertSafeBaseUrl("http://localhost:3000"), "http://localhost:3000");
    assert.throws(() => assertSafeBaseUrl("http://a.com"));
    assert.throws(() => assertSafeBaseUrl("nonsense"));
  });
  it("requires base url and refresh token", () => {
    assert.throws(() => loadConfig({}));
  });
});

describe("token handling", () => {
  it("detects expiring access tokens", () => {
    assert.equal(needsRefresh(""), true);
    assert.equal(needsRefresh(past()), true);
    assert.equal(needsRefresh(future()), false);
  });

  it("refreshes an expired token, persists the rotated pair with 0600 and reuses it", async () => {
    const calls: string[] = [];
    const newAccess = future();
    const { client, path } = setup((async (url: URL) => {
      calls.push(String(url));
      if (String(url).endsWith("/auth/refresh")) return ok({ access_token: newAccess, refresh_token: "r1" });
      return ok({ id: "u1" });
    }) as unknown as typeof fetch, past());

    assert.deepEqual(await client.request("GET", "/api/v1/me"), { id: "u1" });
    const saved = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(saved.refreshToken, "r1");
    assert.equal(statSync(path).mode & 0o777, 0o600);

    // A new process with the same env seed picks up the rotated tokens.
    const reloaded = new TokenStore({ accessToken: "", refreshToken: "r0" }, path);
    assert.equal(reloaded.get().refreshToken, "r1");
    // A re-issued token (different seed) discards the stale file.
    const reseeded = new TokenStore({ accessToken: "a", refreshToken: "other" }, path);
    assert.equal(reseeded.get().refreshToken, "other");
  });

  it("retries once after a 401 and reports revoked tokens clearly", async () => {
    let n = 0;
    const { client } = setup((async (url: URL) => {
      if (String(url).endsWith("/auth/refresh")) return fail(401);
      n++;
      return fail(401);
    }) as unknown as typeof fetch);
    await assert.rejects(() => client.request("GET", "/api/v1/me"), /revoked/);
    assert.equal(n, 1);
  });

  it("surfaces API errors without throwing away the message", async () => {
    const { client } = setup((async () => fail(403, "This endpoint is not available to IDE tokens")) as unknown as typeof fetch);
    await assert.rejects(() => client.request("GET", "/api/v1/reports"), /not available to IDE tokens/);
  });
});

describe("release tools", () => {
  const tool = (name: string) => TOOLS.find((t) => t.name === name)!;

  it("maps release tools to the expected requests", async () => {
    const calls: [string, string, unknown][] = [];
    const client = {
      request: async (method: string, path: string, opts?: { body?: unknown }) => {
        calls.push([method, path, opts?.body && JSON.parse(JSON.stringify(opts.body))]);
      },
    };
    const run = (name: string, args: Record<string, unknown>) => tool(name).run(client as never, args as never);
    const ids = { project_id: "p1", release_id: "r/1" };
    const base = "/api/v1/projects/p1/releases";

    await run("releases_list", { project_id: "p1" });
    await run("release_get", ids);
    await run("release_create", { project_id: "p1", version: "v2", target_date: "2027-01-01", task_ids: ["t1"] });
    await run("release_update", { ...ids, name: null });
    await run("release_update_status", { ...ids, status: "IN_QA" });
    await run("release_tasks_update", { ...ids, add: ["t1"] });
    await run("release_reports_update", { ...ids, remove: ["q1"] });

    assert.deepEqual(calls, [
      ["GET", base, undefined],
      ["GET", `${base}/r%2F1`, undefined],
      ["POST", base, { version: "v2", targetDate: "2027-01-01", taskIds: ["t1"] }],
      ["PATCH", `${base}/r%2F1`, { name: null }],
      ["POST", `${base}/r%2F1/status`, { status: "IN_QA" }],
      ["PATCH", `${base}/r%2F1/tasks`, { add: ["t1"] }],
      ["PATCH", `${base}/r%2F1/reports`, { remove: ["q1"] }],
    ]);
  });

  it("offers no way to delete, release or override", () => {
    assert.equal(TOOLS.find((t) => t.name === "release_delete"), undefined);
    const shape = z.object(tool("release_update_status").shape).strict();
    const ids = { project_id: "p", release_id: "r" };
    assert.equal(shape.safeParse({ ...ids, status: "RELEASED" }).success, false);
    assert.equal(shape.safeParse({ ...ids, status: "IN_QA", override_reason: "x" }).success, false);
  });

  it("marks only the release read tools read-only", () => {
    const releaseNames = TOOLS.filter((t) => /^releases?_/.test(t.name));
    assert.deepEqual(releaseNames.filter((t) => t.readOnly).map((t) => t.name), ["releases_list", "release_get"]);
  });
});
