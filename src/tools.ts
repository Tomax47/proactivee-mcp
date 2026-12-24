import { z } from "zod";
import type { ProactiveClient, Query } from "./client.js";
import { RICH_TEXT_FIELD } from "./richText.js";

export const MAX_OUTPUT_CHARS = 20_000;

const TASK_STATUSES = ["DRAFT", "TODO", "IN_PROGRESS", "NEEDS_INFO", "REVIEW", "TESTING", "READY_FOR_RELEASE", "DONE", "BLOCKED", "ON_HOLD", "CANCELLED", "WONT_FIX", "DUPLICATE", "CANNOT_REPRODUCE"] as const;

const id = (description: string) => z.string().min(1).max(100).describe(description);
const page = z.number().int().min(1).optional();
const pageSize = z.number().int().min(1).max(50).optional();
const seg = encodeURIComponent;

export interface ToolDef {
  name: string;
  description: string;
  readOnly: boolean;
  /** Removes or discards data; clients may ask the user to confirm. */
  destructive: boolean;
  shape: z.ZodRawShape;
  run: (client: ProactiveClient, args: Record<string, never>) => Promise<unknown>;
}

// Typed helper so each handler gets its own argument types.
function tool<S extends z.ZodRawShape>(def: {
  name: string;
  description: string;
  readOnly: boolean;
  destructive?: boolean;
  shape: S;
  run: (client: ProactiveClient, args: z.infer<z.ZodObject<S>>) => Promise<unknown>;
}): ToolDef {
  return { destructive: false, ...def } as unknown as ToolDef;
}

const TASK_PRIORITIES = ["LOW", "MEDIUM", "HIGH", "URGENT"] as const;
const TASK_TYPES = ["FEATURE", "IMPROVEMENT", "BUG_FIX", "HOTFIX", "REGRESSION", "SECURITY", "PERFORMANCE_UPLIFT", "UI_UPDATE", "DESIGN", "REFACTOR", "TESTS", "DOCUMENTATION", "INFRASTRUCTURE", "CHORE", "INVESTIGATION", "SUPPORT"] as const;
const BUG_SEVERITIES = ["LOW", "MODERATE", "HIGH", "CRITICAL", "FATAL"] as const;
const PROJECT_STATUSES = ["ACTIVE", "PAUSED", "FINISHED", "ARCHIVED", "DISCARDED"] as const;

const taskFields = {
  title: z.string().min(1).max(255),
  description: z.string().optional().describe(RICH_TEXT_FIELD),
  status: z.enum(TASK_STATUSES).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  type: z.enum(TASK_TYPES),
  bug_severity: z.enum(BUG_SEVERITIES).optional().describe("Only valid when type is BUG_FIX, HOTFIX, REGRESSION or SECURITY"),
  assigned_to_id: z.string().optional().describe("User id of the assignee"),
  due_date: z.string().optional().describe("ISO date"),
  estimated_hours: z.number().min(0).optional(),
};

function taskBody(a: Record<string, unknown>): Record<string, unknown> {
  const map: Record<string, string> = {
    bug_severity: "bugSeverity",
    assigned_to_id: "assignedToId",
    due_date: "dueDate",
    estimated_hours: "estimatedHours",
  };
  return Object.fromEntries(
    Object.entries(a)
      .filter(([k, v]) => v !== undefined && k !== "project_id" && k !== "task_id")
      .map(([k, v]) => [map[k] ?? k, v]),
  );
}

const tags = z.array(z.string().min(1).max(50)).max(6).describe("Up to 6 unique tags");
const categoryId = z.string().nullable().optional().describe("Knowledge category id");

/** Knowledge vault collections: list/get/create/update/delete, all user-scoped. */
const KNOWLEDGE: { key: string; singular: string; create: z.ZodRawShape }[] = [
  { key: "prompts", singular: "prompt", create: { title: z.string().min(1).max(255), prompt: z.string().min(1).max(20000), category_id: categoryId, tags } },
  {
    key: "skills",
    singular: "skill",
    create: {
      title: z.string().min(1).max(255),
      description: z.string().max(5000).nullable().optional().describe("Plain text: what the skill does and when to use it"),
      category_id: categoryId,
      tags,
    },
  },
  {
    key: "runbooks",
    singular: "runbook",
    create: {
      title: z.string().min(1).max(255),
      category_id: categoryId,
      tags,
      steps: z.array(z.object({ command: z.string().min(1).max(10000), position: z.number().int().min(0) })).min(1),
    },
  },
  { key: "commands", singular: "command", create: { title: z.string().min(1).max(255), command: z.string().min(1).max(10000), category_id: categoryId, tags } },
  {
    key: "resources",
    singular: "resource",
    create: {
      title: z.string().min(1).max(255),
      type: z.enum(["LINK", "VIDEO", "NOTE", "DOCUMENTATION"]),
      url: z.string().optional().describe("Required unless type is NOTE"),
      notes: z.string().optional().describe(RICH_TEXT_FIELD),
      category_id: categoryId,
      access_level: z
        .enum(["PRIVATE", "ONLY_ME", "ORGANIZATION", "EVERYONE"])
        .optional()
        .describe(
          "Who can open the share link. PRIVATE (default) turns it off, ONLY_ME needs the owner signed in, ORGANIZATION needs a signed-in viewer with an email on access_domain, EVERYONE is anyone with the link.",
        ),
      access_domain: z
        .string()
        .optional()
        .describe("Work-email domain for ORGANIZATION, e.g. acme.com. Must be the domain of one of the user's linked emails. Optional when the user has exactly one work domain."),
      public_access: z.boolean().optional().describe("Deprecated, use access_level. true = EVERYONE, false = PRIVATE. Ignored when access_level is set."),
      tags: tags.optional(),
    },
  },
  { key: "categories", singular: "category", create: { name: z.string().min(1).max(100), color: z.string().regex(/^#[0-9A-Fa-f]{6}$/).describe("Hex color, e.g. #FF5733") } },
];

function knowledgeBody(a: Record<string, unknown>): Record<string, unknown> {
  const map: Record<string, string> = {
    category_id: "categoryId",
    public_access: "publicAccess",
    access_level: "accessLevel",
    access_domain: "accessDomain",
  };
  return Object.fromEntries(
    Object.entries(a)
      .filter(([k, v]) => v !== undefined && k !== "id")
      .map(([k, v]) => [map[k] ?? k, v]),
  );
}

const REPORT_KINDS = ["DAILY_SUMMARY", "WEEKLY_SUMMARY", "QA_GUIDE", "INVESTIGATION", "FEATURE_BRIEF", "OTHER"] as const;

const reportFields = {
  kind: z.enum(REPORT_KINDS).describe("Daily or weekly summary, QA test guide, investigation, feature brief or other"),
  title: z.string().min(1).max(255),
  body: z.string().optional().describe(RICH_TEXT_FIELD),
  project_id: z.string().nullable().optional().describe("Project the report belongs to, or null for none"),
  period_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe("YYYY-MM-DD"),
  period_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe("YYYY-MM-DD"),
  previous_report_id: z.string().nullable().optional().describe("Earlier report of the same series to continue, or null"),
  task_ids: z.array(z.string().min(1)).max(50).optional().describe("Tasks the report covers. They must belong to project_id when it is set. Replaces the whole list."),
  access_level: z
    .enum(["PRIVATE", "ONLY_ME", "ORGANIZATION", "EVERYONE"])
    .optional()
    .describe("Who can open the share link. PRIVATE (default) turns it off. Only change it when the user asks to share the report."),
  access_domain: z.string().nullable().optional().describe("Work-email domain for ORGANIZATION, e.g. acme.com. Optional when the user has exactly one work domain."),
  status: z.enum(["DRAFT", "PUBLISHED"]).optional().describe("DRAFT (default) or PUBLISHED when ready for review. Approval is set by reviewers."),
};

function reportBody(a: Record<string, unknown>): Record<string, unknown> {
  const map: Record<string, string> = {
    project_id: "projectId",
    period_start: "periodStart",
    period_end: "periodEnd",
    previous_report_id: "previousReportId",
    task_ids: "taskIds",
    access_level: "accessLevel",
    access_domain: "accessDomain",
  };
  return Object.fromEntries(
    Object.entries(a)
      .filter(([k, v]) => v !== undefined && k !== "id")
      .map(([k, v]) => [map[k] ?? k, v]),
  );
}

/** Marking a release as released is done in Proactive, so it is not offered. */
const RELEASE_STATUSES = ["PLANNED", "IN_QA", "QA_PASSED", "PREPPING"] as const;

const releasePath = (projectId: string, releaseId?: string) =>
  `/api/v1/projects/${seg(projectId)}/releases${releaseId ? `/${seg(releaseId)}` : ""}`;

const releaseIds = { project_id: id("Project id"), release_id: id("Release id from releases_list") };

const taskRefs = z.array(z.string().min(1).max(100)).max(200).optional();
const reportRefs = z.array(z.string().min(1).max(100)).max(50).optional();

const releaseFields = {
  version: z.string().min(1).max(64).describe('Version, e.g. "v1.4.0"'),
  name: z.string().max(255).nullable().optional().describe("Short name, or null to clear it"),
  target_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe("YYYY-MM-DD, or null to clear it"),
};

function releaseTools(): ToolDef[] {
  return [
    tool({
      name: "releases_list",
      description: "List a project's releases with status, target date and task and QA guide counts.",
      readOnly: true,
      shape: { project_id: id("Project id") },
      run: (c, a) => c.request("GET", releasePath(a.project_id)),
    }),
    tool({
      name: "release_get",
      description: "Get one release with its tasks, their pull requests, its QA guides and what still blocks QA.",
      readOnly: true,
      shape: releaseIds,
      run: (c, a) => c.request("GET", releasePath(a.project_id, a.release_id)),
    }),
    tool({
      name: "release_create",
      description: "Create a release in a project, optionally with its tasks. Returns added and skipped tasks.",
      readOnly: false,
      shape: { project_id: id("Project id"), ...releaseFields, task_ids: taskRefs.describe("Task ids or short ids") },
      run: (c, a) =>
        c.request("POST", releasePath(a.project_id), {
          body: { version: a.version, name: a.name, targetDate: a.target_date, taskIds: a.task_ids },
        }),
    }),
    tool({
      name: "release_update",
      description: "Edit a release's version, name, target date or notes. Send only the fields to change. A released version can't be edited.",
      readOnly: false,
      shape: {
        ...releaseIds,
        version: releaseFields.version.optional(),
        name: releaseFields.name,
        target_date: releaseFields.target_date,
        notes: z.string().optional().describe(RICH_TEXT_FIELD),
      },
      run: (c, a) =>
        c.request("PATCH", releasePath(a.project_id, a.release_id), {
          body: { version: a.version, name: a.name, targetDate: a.target_date, notes: a.notes },
        }),
    }),
    tool({
      name: "release_update_status",
      description:
        "Move a release one step forward or any number back. QA_PASSED and PREPPING need every attached QA guide done. Marking as released is done in Proactive. Only move a release when the user asks for it.",
      readOnly: false,
      destructive: true,
      shape: { ...releaseIds, status: z.enum(RELEASE_STATUSES) },
      run: (c, a) =>
        c.request("POST", `${releasePath(a.project_id, a.release_id)}/status`, { body: { status: a.status } }),
    }),
    tool({
      name: "release_tasks_update",
      description: "Add tasks to a release and/or remove them. Returns added, removed and skipped tasks with reasons.",
      readOnly: false,
      shape: { ...releaseIds, add: taskRefs.describe("Task ids or short ids"), remove: taskRefs.describe("Task ids or short ids") },
      run: (c, a) =>
        c.request("PATCH", `${releasePath(a.project_id, a.release_id)}/tasks`, { body: { add: a.add, remove: a.remove } }),
    }),
    tool({
      name: "release_reports_update",
      description: "Attach QA guide reports to a release and/or detach them. Returns added, removed and skipped guides.",
      readOnly: false,
      shape: { ...releaseIds, add: reportRefs.describe("QA guide report ids"), remove: reportRefs.describe("QA guide report ids") },
      run: (c, a) =>
        c.request("PATCH", `${releasePath(a.project_id, a.release_id)}/reports`, { body: { add: a.add, remove: a.remove } }),
    }),
  ];
}

function knowledgeTools(): ToolDef[] {
  return KNOWLEDGE.flatMap(({ key, singular, create }) => {
    const base = `/api/v1/knowledge-vault/${key}`;
    const optional = Object.fromEntries(Object.entries(create).map(([k, v]) => [k, (v as z.ZodTypeAny).optional()])) as z.ZodRawShape;
    const idShape = { id: id(`${singular} id`) };
    const richNote = key === "resources" ? " The notes field is rich text: write it as HTML (see the notes field for the supported formatting)." : "";
    const skillNote =
      key === "skills" ? " Metadata only: the skill's .md or .zip file can only be uploaded or replaced in the Proactive app." : "";
    const def = (d: Omit<ToolDef, "run"> & { run: (c: ProactiveClient, a: Record<string, unknown>) => Promise<unknown> }) => d as unknown as ToolDef;
    return [
      def({
        name: `knowledge_${key}_list`,
        description: `List ${key} from the knowledge vault.`,
        readOnly: true,
        destructive: false,
        shape: { page, page_size: pageSize },
        run: (c, a) => c.request("GET", base, { query: { page: a.page as number, pageSize: a.page_size as number } }),
      }),
      def({
        name: `knowledge_${singular}_get`,
        description: `Get one ${singular} from the knowledge vault.`,
        readOnly: true,
        destructive: false,
        shape: idShape,
        run: (c, a) => c.request("GET", `${base}/${seg(String(a.id))}`),
      }),
      def({
        name: `knowledge_${singular}_create`,
        description: `Create a ${singular} in the knowledge vault.${richNote}${skillNote}`,
        readOnly: false,
        destructive: false,
        shape: create,
        run: (c, a) => c.request("POST", base, { body: knowledgeBody(a) }),
      }),
      def({
        name: `knowledge_${singular}_update`,
        description: `Update a ${singular}. Send only the fields to change.${richNote}${skillNote}`,
        readOnly: false,
        destructive: false,
        shape: { ...idShape, ...optional },
        run: (c, a) => c.request("PATCH", `${base}/${seg(String(a.id))}`, { body: knowledgeBody(a) }),
      }),
      def({
        name: `knowledge_${singular}_delete`,
        description: `Permanently delete a ${singular} from the knowledge vault.${key === "skills" ? " Its uploaded file is deleted too." : ""} Destructive.`,
        readOnly: false,
        destructive: true,
        shape: idShape,
        run: (c, a) => c.request("DELETE", `${base}/${seg(String(a.id))}`),
      }),
    ];
  });
}

/**
 * The complete tool surface. Anything added here must also be on the
 * server-side IDE route allowlist (lib/api-tokens/ide-policy.ts), which is what
 * actually limits a token. Still excluded: repository management, the
 * assistant, integrations and token endpoints. Projects have no hard delete in
 * Proactive; project_delete sets status DISCARDED.
 */
export const TOOLS: ToolDef[] = [
  tool({
    name: "me_get",
    description: "Get the Proactive user this token belongs to.",
    readOnly: true,
    shape: {},
    run: (c) => c.request("GET", "/api/v1/me"),
  }),
  tool({
    name: "projects_list",
    description: "List projects this token can access. Use the returned ids with the other tools.",
    readOnly: true,
    shape: { page, page_size: pageSize },
    run: (c, a) => c.request("GET", "/api/v1/projects", { query: { page: a.page, pageSize: a.page_size, statusFilter: "ACTIVE_ONLY" } }),
  }),
  tool({
    name: "tasks_list",
    description: "List tasks of a project in one status.",
    readOnly: true,
    shape: { project_id: id("Project id"), status: z.enum(TASK_STATUSES), page, page_size: pageSize },
    run: (c, a) =>
      c.request("GET", `/api/v1/projects/${seg(a.project_id)}/tasks`, {
        query: { status: a.status, page: a.page, pageSize: a.page_size },
      }),
  }),
  tool({
    name: "task_get",
    description: "Get one task with its details.",
    readOnly: true,
    shape: { project_id: id("Project id"), task_id: id("Task id") },
    run: (c, a) => c.request("GET", `/api/v1/projects/${seg(a.project_id)}/tasks/${seg(a.task_id)}`),
  }),
  tool({
    name: "task_update_status",
    description: "Move a task to a new status (for example IN_PROGRESS or REVIEW). Only the status can be changed.",
    readOnly: false,
    shape: { project_id: id("Project id"), task_id: id("Task id"), status: z.enum(TASK_STATUSES) },
    run: (c, a) =>
      c.request("PATCH", `/api/v1/projects/${seg(a.project_id)}/tasks/${seg(a.task_id)}`, {
        body: { status: a.status },
      }),
  }),
  tool({
    name: "task_link_pull_request",
    description: "Link a GitHub pull request to a task.",
    readOnly: false,
    shape: {
      task_id: id("Task id"),
      repository_full_name: z.string().regex(/^[\w.-]+\/[\w.-]+$/).describe("owner/repo"),
      pull_number: z.number().int().min(1),
    },
    run: (c, a) =>
      c.request("POST", `/api/v1/tasks/${seg(a.task_id)}/github/pull-requests`, {
        body: { repositoryFullName: a.repository_full_name, pullNumber: a.pull_number },
      }),
  }),
  tool({
    name: "task_pull_requests_list",
    description: "List pull requests linked to a task.",
    readOnly: true,
    shape: { task_id: id("Task id") },
    run: (c, a) => c.request("GET", `/api/v1/tasks/${seg(a.task_id)}/github/pull-requests`),
  }),
  tool({
    name: "github_pull_requests_list",
    description: "List synced GitHub pull requests of a project.",
    readOnly: true,
    shape: {
      project_id: id("Project id"),
      state: z.enum(["open", "closed", "merged", "all"]).optional(),
      page,
      page_size: pageSize,
    },
    run: (c, a) =>
      c.request("GET", "/api/v1/github/pull-requests", {
        query: { projectId: a.project_id, state: a.state, page: a.page, pageSize: a.page_size },
      }),
  }),
  tool({
    name: "github_pull_request_get",
    description: "Get a pull request with reviews, comments and CI status.",
    readOnly: true,
    shape: { github_pr_id: id("githubPrId from github_pull_requests_list") },
    run: (c, a) => c.request("GET", `/api/v1/github/pull-requests/${seg(a.github_pr_id)}`),
  }),
  tool({
    name: "github_pull_request_logs_get",
    description: "Get the review-round log of a pull request.",
    readOnly: true,
    shape: { github_pr_id: id("githubPrId from github_pull_requests_list") },
    run: (c, a) => c.request("GET", `/api/v1/github/pull-requests/${seg(a.github_pr_id)}/logs`),
  }),
  tool({
    name: "github_pull_request_merge_readiness_get",
    description:
      "What is still needed before a pull request can be merged (unresolved review items, checks, review requests, linked task), blocking first.",
    readOnly: true,
    shape: { github_pr_id: id("githubPrId from github_pull_requests_list") },
    run: (c, a) =>
      c.request("GET", `/api/v1/github/pull-requests/${seg(a.github_pr_id)}/merge-readiness`),
  }),
  tool({
    name: "project_get",
    description: "Get one project.",
    readOnly: true,
    shape: { project_id: id("Project id") },
    run: (c, a) => c.request("GET", `/api/v1/projects/${seg(a.project_id)}`),
  }),
  tool({
    name: "project_create",
    description: "Create a project. Not available to tokens limited to specific projects.",
    readOnly: false,
    shape: { name: z.string().min(1).max(255), description: z.string().optional().describe(RICH_TEXT_FIELD), status: z.enum(PROJECT_STATUSES).default("ACTIVE") },
    run: (c, a) => c.request("POST", "/api/v1/projects", { body: a }),
  }),
  tool({
    name: "project_update",
    description: "Update a project's name, description or status. Send only the fields to change.",
    readOnly: false,
    shape: {
      project_id: id("Project id"),
      name: z.string().min(1).max(255).optional(),
      description: z.string().optional().describe(RICH_TEXT_FIELD),
      status: z.enum(PROJECT_STATUSES).optional(),
    },
    run: (c, a) => {
      const { project_id, ...body } = a;
      return c.request("PATCH", `/api/v1/projects/${seg(project_id)}`, { body });
    },
  }),
  tool({
    name: "project_delete",
    description: "Delete a project. Proactive has no hard delete, so this sets the status to DISCARDED (reversible with project_update). Destructive.",
    readOnly: false,
    destructive: true,
    shape: { project_id: id("Project id") },
    run: (c, a) => c.request("PATCH", `/api/v1/projects/${seg(a.project_id)}`, { body: { status: "DISCARDED" } }),
  }),
  tool({
    name: "task_create",
    description: "Create a task in a project. The description is rich text: write it as HTML (see the description field for the supported formatting).",
    readOnly: false,
    shape: { project_id: id("Project id"), ...taskFields },
    run: (c, a) => c.request("POST", `/api/v1/projects/${seg(a.project_id)}/tasks`, { body: taskBody(a) }),
  }),
  tool({
    name: "task_update",
    description: "Update task fields (title, description, status, priority, type, assignee, due date, estimate). Send only the fields to change. The description is rich text HTML and is replaced as a whole, so fetch it with task_get first when editing.",
    readOnly: false,
    shape: {
      project_id: id("Project id"),
      task_id: id("Task id"),
      ...Object.fromEntries(Object.entries(taskFields).map(([k, v]) => [k, (v as z.ZodTypeAny).optional()])),
    },
    run: (c, a) => c.request("PATCH", `/api/v1/projects/${seg(a.project_id)}/tasks/${seg(a.task_id)}`, { body: taskBody(a) }),
  }),
  tool({
    name: "task_delete",
    description: "Delete a task (it is discarded and hidden from lists). Destructive.",
    readOnly: false,
    destructive: true,
    shape: { project_id: id("Project id"), task_id: id("Task id") },
    run: (c, a) => c.request("DELETE", `/api/v1/projects/${seg(a.project_id)}/tasks/${seg(a.task_id)}`),
  }),
  tool({
    name: "knowledge_search",
    description: "Search the knowledge vault (resources, commands, runbooks, prompts and skills). Returns matching hits with type, title and snippet.",
    readOnly: true,
    shape: {
      query: z.string().min(1).max(500).describe("Search text"),
      types: z.array(z.string().min(1).max(50)).max(10).optional().describe("Restrict to these hit types"),
      limit: z.number().int().min(1).max(50).optional().describe("Maximum number of hits"),
    },
    run: (c, a) =>
      c.request("GET", "/api/v1/knowledge-vault/search", {
        query: { q: a.query, types: a.types?.length ? a.types.join(",") : undefined, limit: a.limit },
      }),
  }),
  tool({
    name: "task_context_pack_get",
    description: "Get a ready-made markdown context pack for a task.",
    readOnly: true,
    shape: { project_id: id("Project id"), task_id: id("Task id") },
    run: (c, a) => c.request("GET", `/api/v1/projects/${seg(a.project_id)}/tasks/${seg(a.task_id)}/context-pack`),
  }),
  tool({
    name: "vector_ask",
    description:
      "Ask the Proactive assistant a question about your projects, tasks and notes. Works only if you enabled it in Proactive. Uses your configured AI provider.",
    readOnly: true,
    shape: { prompt: z.string().min(1).max(4000).describe("Your question") },
    run: (c, a) => c.request("POST", "/api/v1/assistant/ask", { body: { prompt: a.prompt } }),
  }),
  ...knowledgeTools(),
  ...releaseTools(),
  tool({
    name: "reports_list",
    description:
      "List reports (daily or weekly summaries, QA test guides, investigations, feature briefs) without their bodies. Pass latest=true to get only the newest match, for example to continue a series.",
    readOnly: true,
    shape: { kind: z.enum(REPORT_KINDS).optional(), project_id: z.string().optional(), latest: z.boolean().optional(), page, page_size: pageSize },
    run: (c, a) =>
      c.request("GET", "/api/v1/reports", {
        query: { kind: a.kind, projectId: a.project_id, latest: a.latest ? "1" : undefined, page: a.page, pageSize: a.page_size },
      }),
  }),
  tool({
    name: "report_get",
    description: "Get one report with its body, linked tasks and pull requests, comment threads, QA points and reviews.",
    readOnly: true,
    shape: { id: id("Report id") },
    run: (c, a) => c.request("GET", `/api/v1/reports/${seg(a.id)}`),
  }),
  tool({
    name: "report_create",
    description:
      "Create a report. The body is rich text: write it as HTML (see the body field for the supported formatting). Link the tasks it covers with task_ids and continue a series with previous_report_id. Reports start as private drafts.",
    readOnly: false,
    shape: reportFields,
    run: (c, a) => c.request("POST", "/api/v1/reports", { body: reportBody(a) }),
  }),
  tool({
    name: "report_update",
    description:
      "Update a report. Send only the fields to change. The body and task_ids are replaced as a whole, so fetch the report with report_get first when editing the body.",
    readOnly: false,
    shape: { id: id("Report id"), ...Object.fromEntries(Object.entries(reportFields).map(([k, v]) => [k, (v as z.ZodTypeAny).optional()])) },
    run: (c, a) => c.request("PATCH", `/api/v1/reports/${seg(a.id)}`, { body: reportBody(a) }),
  }),
  tool({
    name: "report_delete",
    description: "Delete a report. Destructive.",
    readOnly: false,
    destructive: true,
    shape: { id: id("Report id") },
    run: (c, a) => c.request("DELETE", `/api/v1/reports/${seg(a.id)}`),
  }),
  tool({
    name: "report_comments_list",
    description:
      "Read the comment threads, QA points and reviews on a report. Each thread has the report text it is attached to (quote), its replies and whether it is resolved. points lists a QA guide's steps with their key and who marked them done.",
    readOnly: true,
    shape: { id: id("Report id") },
    run: (c, a) => c.request("GET", `/api/v1/reports/${seg(a.id)}/comments`),
  }),
  tool({
    name: "report_comment_create",
    description:
      "Comment on a report with plain text. Comments are attached to report text: reply to a thread with parent_id, or start a new thread with quote. One of the two is required.",
    readOnly: false,
    shape: {
      id: id("Report id"),
      body: z.string().min(1).max(5000).describe("Plain-text comment"),
      parent_id: z.string().min(1).max(64).optional().describe("Comment to reply to. Replying reopens a resolved thread."),
      quote: z.string().min(1).max(2000).optional().describe("To start a thread: the report text it is about, copied exactly from the body"),
      quote_prefix: z.string().max(200).optional().describe("A little text just before the quote, when the quote repeats"),
      quote_suffix: z.string().max(200).optional().describe("A little text just after the quote"),
    },
    run: (c, a) =>
      c.request("POST", `/api/v1/reports/${seg(a.id)}/comments`, {
        body: { body: a.body, parentId: a.parent_id, quote: a.quote, quotePrefix: a.quote_prefix, quoteSuffix: a.quote_suffix },
      }),
  }),
  tool({
    name: "report_comment_resolve",
    description: "Resolve or reopen a comment thread on a report.",
    readOnly: false,
    shape: {
      id: id("Report id"),
      comment_id: id("Id of the thread's first comment"),
      resolved: z.boolean().describe("true to resolve, false to reopen"),
    },
    run: (c, a) =>
      c.request("PATCH", `/api/v1/reports/${seg(a.id)}/comments/${seg(a.comment_id)}`, { body: { resolved: a.resolved } }),
  }),
  tool({
    name: "report_point_update",
    description: "Mark a step of a QA guide done or not done.",
    readOnly: false,
    shape: {
      id: id("Report id"),
      point_key: z.string().min(1).max(64).describe("Point key from report_comments_list"),
      done: z.boolean().describe("true to mark done, false to clear"),
    },
    run: (c, a) => c.request("PATCH", `/api/v1/reports/${seg(a.id)}/points`, { body: { pointKey: a.point_key, done: a.done } }),
  }),
];

export function formatResult(data: unknown): string {
  const text = JSON.stringify(data ?? null, null, 2);
  return text.length <= MAX_OUTPUT_CHARS
    ? text
    : `${text.slice(0, MAX_OUTPUT_CHARS)}\n... [truncated ${text.length - MAX_OUTPUT_CHARS} chars; use page/page_size to narrow]`;
}
