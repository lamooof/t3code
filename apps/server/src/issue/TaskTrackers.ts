import { IssueTrackerKind, type StandaloneIssueTrackerDescriptor } from "@t3tools/contracts";
import {
  IssueTrackerError,
  type IssueTrackerCredential,
  type StandaloneIssueTrackerApi,
  type TrackerIssueSummary,
} from "@t3tools/source-control-core/server/IssueTracker";
import { IssueTrackerHost } from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as S from "effect/Schema";

const click = IssueTrackerKind.make("clickup");
const air = IssueTrackerKind.make("airassvet");
const id = S.Union([S.String, S.Number]);
const person = S.Struct({
  id,
  name: S.optional(S.NullOr(S.String)),
  username: S.optional(S.NullOr(S.String)),
});
const clickTask = S.Struct({
  id: S.String,
  name: S.String,
  list: S.Struct({ id }),
  status: S.Struct({ status: S.String, type: S.String }),
  date_created: S.String,
  date_updated: S.String,
  date_closed: S.optional(S.NullOr(S.String)),
  description: S.optional(S.NullOr(S.String)),
  creator: S.optional(person),
  assignees: S.Array(person),
  tags: S.Array(S.Struct({ name: S.String })),
});
const airTask = S.Struct({
  id: S.String,
  projectId: S.String,
  columnId: S.NullOr(S.String),
  numberInProject: S.Number,
  title: S.String,
  status: S.NullOr(S.String),
  createdBy: S.optional(S.NullOr(id)),
  assigneeUserId: S.optional(S.NullOr(id)),
  systemStatus: S.optional(S.String),
  createdAt: S.String,
  updatedAt: S.String,
  completedAt: S.optional(S.NullOr(S.String)),
  creator: S.optional(S.NullOr(person)),
  assignee: S.optional(S.NullOr(person)),
  description: S.optional(S.Unknown),
  tags: S.optional(S.NullOr(S.Array(S.Union([S.String, S.Struct({ name: S.String })])))),
});
const column = S.Struct({
  id: S.String,
  name: S.String,
  isDoneColumn: S.Boolean,
  isCancelledColumn: S.Boolean,
});
const workflow = S.Struct({
  projects: S.Array(
    S.Struct({
      id: S.String,
      key: S.String,
      spaces: S.Array(S.Struct({ boards: S.Array(S.Struct({ columns: S.Array(column) })) })),
    }),
  ),
});
type Task = TrackerIssueSummary & { body: string };
type ListInput = Parameters<StandaloneIssueTrackerApi["listIssues"]>[0];
type Credential = IssueTrackerCredential;

function actor(user: typeof person.Type) {
  return { login: String(user.id), name: user.name ?? user.username ?? null, avatarUrl: null };
}
function labels(names: readonly string[]) {
  return names
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => ({ name, color: null }));
}
function description(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  if ("text" in value && typeof value.text === "string") return value.text;
  if ("type" in value && value.type === "hardBreak") return "\n";
  if (!("content" in value) || !Array.isArray(value.content)) return "";
  return value.content
    .map(description)
    .join("type" in value && value.type === "paragraph" ? "" : "\n");
}
function clickRow(t: typeof clickTask.Type, scope: string): Task {
  if (String(t.list.id) !== scope) throw new Response(null, { status: 404 });
  const closed = ["done", "closed"].includes(t.status.type);
  return {
    key: t.id,
    displayKey: t.id,
    title: t.name.trim() || t.id,
    url: "https://app.clickup.com/t/" + encodeURIComponent(t.id) + "?list=" + scope,
    state: { category: closed ? "closed" : "open", name: t.status.status },
    author: t.creator ? actor(t.creator) : null,
    assignees: t.assignees.map(actor),
    labels: labels(t.tags.map((tag) => tag.name)),
    commentCount: 0,
    createdAt: new Date(Number(t.date_created)).toISOString(),
    updatedAt: new Date(Number(t.date_updated)).toISOString(),
    closedAt: t.date_closed ? new Date(Number(t.date_closed)).toISOString() : null,
    body: t.description ?? "",
  };
}
function airRow(t: typeof airTask.Type, project: (typeof workflow.Type.projects)[number]): Task {
  if (t.projectId !== project.id) throw new Response(null, { status: 404 });
  const current = project.spaces
    .flatMap((s) => s.boards)
    .flatMap((b) => b.columns)
    .find((c) => c.id === t.columnId);
  const status = t.systemStatus ?? t.status ?? "open";
  const creator = t.creator ?? (t.createdBy == null ? null : { id: t.createdBy });
  const assignee = t.assignee ?? (t.assigneeUserId == null ? null : { id: t.assigneeUserId });
  const closed =
    ["done", "cancelled", "archived"].includes(status) ||
    current?.isDoneColumn ||
    current?.isCancelledColumn;
  return {
    key: t.id,
    displayKey: project.key + "-" + t.numberInProject,
    title: t.title.trim() || t.id,
    url:
      "https://airassvet.ru/taskboard/project/" +
      encodeURIComponent(project.id) +
      "?taskId=" +
      encodeURIComponent(t.id),
    state: { category: closed ? "closed" : "open", name: current?.name ?? t.status ?? status },
    author: creator ? actor(creator) : null,
    assignees: assignee ? [actor(assignee)] : [],
    labels: labels((t.tags ?? []).map((tag) => (typeof tag === "string" ? tag : tag.name))),
    commentCount: 0,
    createdAt: new Date(t.createdAt).toISOString(),
    updatedAt: new Date(t.updatedAt).toISOString(),
    closedAt: t.completedAt ? new Date(t.completedAt).toISOString() : null,
    body: description(t.description),
  };
}

function client(credential: Credential, signal: AbortSignal) {
  const request = async (url: string, init: RequestInit) => {
    const response = await fetch(url, {
      ...init,
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
    if (!response.ok) throw response;
    return (await response.json()) as unknown;
  };
  return {
    click: (path: string) =>
      request("https://api.clickup.com/api/v2/" + path, {
        headers: { Authorization: credential.token },
      }),
    air: async (tool: string, input: Record<string, unknown>) => {
      const raw = await request("https://airassvet.ru/api/mcp/call", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + credential.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          tool,
          input: { ...input, organizationId: credential.fields["organizationId"] },
        }),
      });
      return S.decodeUnknownSync(S.Struct({ ok: S.Literal(true), result: S.Unknown }))(raw).result;
    },
  };
}
type Client = ReturnType<typeof client>;
async function projectFor(api: Client, projectId: string) {
  const project = S.decodeUnknownSync(workflow)(
    await api.air("taskboard_workflow_context", { projectId }),
  ).projects.find((p) => p.id === projectId);
  if (!project) throw new Response(null, { status: 404 });
  return project;
}
function matches(t: Task, input: ListInput, filteredByProvider: boolean) {
  const query = input.query?.trim().toLowerCase();
  return (
    (input.state === "all" || t.state.category === input.state) &&
    (!query ||
      [t.key, t.displayKey, t.title, t.body].some((s) => s.toLowerCase().includes(query))) &&
    (!input.assignee || t.assignees.some((a) => a.login === input.assignee)) &&
    (!input.labels || input.labels.every((l) => t.labels.some((tag) => tag.name === l))) &&
    (input.involvement === "all" ||
      filteredByProvider ||
      (input.involvement === "assigned"
        ? t.assignees.some((a) => a.login === input.viewer)
        : t.author?.login === input.viewer))
  );
}
async function list(api: Client, input: ListInput, isAir: boolean) {
  let offset = Number(input.cursor ?? 0);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error();
  const project = isAir ? await projectFor(api, input.scope) : null;
  const items: TrackerIssueSummary[] = [];
  for (let page = 0; page < 5; page++) {
    let tasks: Task[], more: boolean;
    let nextOffset: number | undefined;
    if (project) {
      const result = S.decodeUnknownSync(S.Struct({ tasks: S.Array(airTask), total: S.Number }))(
        await api.air("taskboard_task_list", {
          projectId: project.id,
          limit: 100,
          offset,
          sort: input.sort + "At",
          order: "desc",
          type: input.involvement === "authored" ? "created" : input.involvement,
        }),
      );
      tasks = result.tasks.map((t) => airRow(t, project));
      more = offset + tasks.length < result.total;
    } else {
      const result = S.decodeUnknownSync(
        S.Struct({ tasks: S.Array(clickTask), last_page: S.optional(S.Boolean) }),
      )(
        await api.click(
          "list/" +
            encodeURIComponent(input.scope) +
            "/task?include_closed=true&subtasks=true&order_by=" +
            input.sort +
            "&reverse=true&page=" +
            Math.floor(offset / 100),
        ),
      );
      nextOffset = (Math.floor(offset / 100) + 1) * 100;
      tasks = result.tasks.slice(offset % 100).map((t) => clickRow(t, input.scope));
      more =
        result.last_page === false ||
        (result.last_page === undefined && result.tasks.length === 100);
    }
    for (const [i, task] of tasks.entries()) {
      offset++;
      if (!matches(task, input, isAir)) continue;
      const { body: _, ...summary } = task;
      items.push(summary);
      if (items.length === input.limit)
        return {
          items,
          nextCursor:
            i + 1 < tasks.length ? String(offset) : more ? String(nextOffset ?? offset) : null,
        };
    }
    if (!more || !tasks.length) return { items, nextCursor: null };
    offset = nextOffset ?? offset;
  }
  return { items, nextCursor: String(offset) };
}
function tracker(
  standalone: StandaloneIssueTrackerDescriptor,
  parseIssueUrl: StandaloneIssueTrackerApi["parseIssueUrl"],
) {
  const kind = standalone.tracker;
  const isAir = kind === air;
  return Effect.gen(function* () {
    const host = yield* IssueTrackerHost;
    function run<A>(
      operation: string,
      work: (api: Client, c: Credential) => Promise<A>,
      provided?: Credential,
    ) {
      return Effect.gen(function* () {
        const credential = provided ?? Option.getOrUndefined(yield* host.credentials.get(kind));
        if (!credential)
          return yield* new IssueTrackerError({
            tracker: kind,
            operation,
            reason: "unauthenticated",
            detail: "Connect " + standalone.displayName + " in Settings.",
          });
        return yield* Effect.tryPromise({
          try: (signal) => work(client(credential, signal), credential),
          catch: (error) => {
            const status = error instanceof Response ? error.status : null;
            return new IssueTrackerError({
              tracker: kind,
              operation,
              reason:
                status === 401
                  ? "unauthenticated"
                  : status === 404
                    ? "not-found"
                    : status === 429
                      ? "rate-limited"
                      : "failed",
              detail:
                standalone.displayName +
                " " +
                operation +
                " failed" +
                (status ? " (HTTP " + status + ")" : "") +
                ". Check the connection, scope and permissions.",
            });
          },
        });
      });
    }
    const api: StandaloneIssueTrackerApi = {
      kind,
      standalone,
      parseIssueUrl,
      capabilities: {
        create: false,
        edit: false,
        comment: false,
        labels: false,
        assignees: false,
        reactions: false,
        templates: false,
        linkedPullRequests: false,
        events: false,
        search: true,
      },
      probeCredential: (c) =>
        run(
          "connect",
          async (api) => {
            if (isAir) {
              const scopes = [];
              for (;;) {
                const result = S.decodeUnknownSync(
                  S.Struct({
                    projects: S.Array(S.Struct({ id: S.String, name: S.String })),
                    total: S.Number,
                  }),
                )(await api.air("taskboard_project_list", { offset: scopes.length, limit: 100 }));
                scopes.push(...result.projects.map((p) => ({ key: p.id, name: p.name })));
                if (scopes.length >= result.total || !result.projects.length) break;
              }
              return { account: c.fields["organizationId"]!, scopes };
            }
            const listId = c.fields["listId"] ?? "";
            if (!/^\d+$/.test(listId)) throw new Error();
            const list = S.decodeUnknownSync(S.Struct({ id, name: S.String }))(
              await api.click("list/" + listId),
            );
            if (String(list.id) !== listId) throw new Error();
            return { account: list.name, scopes: [{ key: listId, name: list.name }] };
          },
          c,
        ),
      getViewer: () =>
        isAir
          ? Effect.succeed("airassvet-self")
          : run("viewer", async (api) =>
              String(
                S.decodeUnknownSync(S.Struct({ user: person }))(await api.click("user")).user.id,
              ),
            ),
      listIssues: (input) =>
        input.involvement === "mentioned"
          ? Effect.fail(
              new IssueTrackerError({
                tracker: kind,
                operation: "list",
                reason: "failed",
                detail: standalone.displayName + " does not support filtering by mentions.",
              }),
            )
          : run("list", (api, c) => {
              if (!isAir && input.scope !== c.fields["listId"])
                throw new Response(null, { status: 404 });
              return list(api, input, isAir);
            }),
      getIssue: ({ scope, key }) =>
        run("read", async (api, c) => {
          if (!isAir && scope !== c.fields["listId"]) throw new Response(null, { status: 404 });
          const task = isAir
            ? airRow(
                S.decodeUnknownSync(S.Struct({ task: airTask }))(
                  await api.air("taskboard_task_get", { taskId: key }),
                ).task,
                await projectFor(api, scope),
              )
            : clickRow(
                S.decodeUnknownSync(clickTask)(await api.click("task/" + encodeURIComponent(key))),
                scope,
              );
          if (task.key !== key) throw new Response(null, { status: 404 });
          return {
            ...task,
            viewer: null,
            viewerPermissions: {
              setState: false,
              comment: false,
              edit: false,
              labels: false,
              assignees: false,
            },
            states: [task.state],
            comments: [],
            commentsCursor: null,
            events: [],
            linkedPullRequests: [],
          };
        }),
      getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
    };
    return api;
  });
}
export const clickUp = tracker(
  {
    tracker: click,
    displayName: "ClickUp",
    host: "app.clickup.com",
    scopeNoun: "list",
    credential: {
      label: "Personal API token",
      helpUrl: "https://developer.clickup.com/docs/authentication",
      fields: [{ key: "listId", label: "List ID", placeholder: "123456789" }],
    },
  },
  (url) => {
    const key = /^\/t\/([a-zA-Z0-9_-]+)\/?$/.exec(url.pathname)?.[1];
    const scope = url.searchParams.get("list");
    return url.origin === "https://app.clickup.com" && key && scope && /^\d+$/.test(scope)
      ? { key, scope, host: url.hostname, workspace: scope }
      : null;
  },
);
export const airassvet = tracker(
  {
    tracker: air,
    displayName: "Airassvet",
    host: "airassvet.ru",
    scopeNoun: "project",
    credential: {
      label: "Integration token",
      helpUrl: "https://airassvet.ru/marketplace/mcp",
      fields: [{ key: "organizationId", label: "Organization UUID", placeholder: null }],
    },
  },
  (url) => {
    const scope = /^\/taskboard\/project\/([a-f0-9-]+)\/?$/i.exec(url.pathname)?.[1];
    const key = url.searchParams.get("taskId");
    return url.origin === "https://airassvet.ru" && key && /^[a-f0-9-]+$/i.test(key) && scope
      ? { key, scope, host: url.hostname, workspace: scope }
      : null;
  },
);
