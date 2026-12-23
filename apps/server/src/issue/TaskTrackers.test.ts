import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { IssueTrackerHost } from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { airassvet, clickUp } from "./TaskTrackers.ts";

const credential = { token: "test-secret", fields: { organizationId: "org", listId: "42" } };
const connect = (driver: typeof clickUp) =>
  Effect.runPromise(
    driver.pipe(
      Effect.provideService(IssueTrackerHost, {
        credentials: { get: () => Effect.succeed(Option.some(credential)) },
      }),
    ),
  );
const input = {
  cwd: "/",
  host: "airassvet.ru",
  scope: "abc",
  sort: "updated",
  involvement: "all",
  state: "all",
  limit: 1,
} as const;
const task = {
  id: "def",
  projectId: "abc",
  numberInProject: 7,
  title: "Example",
  columnId: "col",
  status: "done",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-02-01T00:00:00Z",
  description: { type: "doc", content: [{ type: "paragraph", content: [{ text: "Review" }] }] },
};
const workflow = {
  projects: [
    {
      id: "abc",
      key: "DEMO",
      spaces: [
        {
          boards: [
            {
              columns: [{ id: "col", name: "Ready", isDoneColumn: true, isCancelledColumn: false }],
            },
          ],
        },
      ],
    },
  ],
};
const clickTask = {
  id: "c1",
  name: "One",
  list: { id: "42" },
  date_created: "1000",
  date_updated: "2000",
  assignees: [],
  tags: [],
  status: { type: "open", status: "New" },
};
function mockAir(results: Record<string, unknown>) {
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("https://airassvet.ru/api/mcp/call");
    expect(init.headers).toMatchObject({ Authorization: "Bearer test-secret" });
    const body = JSON.parse(String(init.body));
    expect(body.input.organizationId).toBe("org");
    return Response.json({ ok: true, result: results[body.tool] });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
afterEach(() => vi.unstubAllGlobals());
describe("task trackers", () => {
  it("discovers organization projects and resolves the workflow column separately from completion", async () => {
    mockAir({
      taskboard_project_list: { projects: [{ id: "abc", name: "Demo" }], total: 1 },
      taskboard_workflow_context: workflow,
      taskboard_task_list: { tasks: [task], total: 1 },
      taskboard_task_get: { task },
    });
    const tracker = await connect(airassvet);
    expect((await Effect.runPromise(tracker.probeCredential(credential))).scopes).toEqual([
      { key: "abc", name: "Demo" },
    ]);
    const page = await Effect.runPromise(
      tracker.listIssues({ ...input, state: "closed", query: "review" }),
    );
    expect(page.items[0]).toMatchObject({
      key: "def",
      displayKey: "DEMO-7",
      state: { category: "closed", name: "Ready" },
    });
    const detail = await Effect.runPromise(tracker.getIssue({ ...input, key: "def" }));
    expect(detail.body).toBe("Review");
    expect(detail.viewerPermissions.setState).toBe(false);
    expect(tracker.parseIssueUrl(new URL(detail.url))).toMatchObject({ key: "def", scope: "abc" });
  });
  it("rejects a task outside the bound project", async () => {
    mockAir({
      taskboard_workflow_context: workflow,
      taskboard_task_get: { task: { ...task, projectId: "other" } },
    });
    const tracker = await connect(airassvet);
    expect(
      await Effect.runPromise(Effect.flip(tracker.getIssue({ ...input, key: "def" }))),
    ).toMatchObject({ reason: "not-found" });
  });
  it("continues within a ClickUp page without repeating filtered tasks", async () => {
    const fetch = vi.fn(async () =>
      Response.json({
        tasks: [
          clickTask,
          { ...clickTask, id: "c2", status: { status: "Done", type: "closed" } },
          { ...clickTask, id: "c3" },
        ],
        last_page: true,
      }),
    );
    vi.stubGlobal("fetch", fetch);
    const tracker = await connect(clickUp);
    const request = { ...input, scope: "42", host: "app.clickup.com", state: "open" } as const;
    const first = await Effect.runPromise(tracker.listIssues(request));
    const second = await Effect.runPromise(
      tracker.listIssues({ ...request, cursor: first.nextCursor! }),
    );
    expect(first.items[0]?.key).toBe("c1");
    expect(second.items[0]?.key).toBe("c3");
    expect(second.nextCursor).toBeNull();
    expect(tracker.parseIssueUrl(new URL(first.items[0]!.url))).toMatchObject({
      scope: "42",
      key: "c1",
    });
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("list/42/task?"),
      expect.objectContaining({ headers: { Authorization: "test-secret" }, redirect: "error" }),
    );
  });
  it("hides remote error bodies and distinguishes rate limits", async () => {
    vi.stubGlobal("fetch", async () => new Response("test-secret", { status: 429 }));
    const tracker = await connect(clickUp);
    const error = await Effect.runPromise(Effect.flip(tracker.probeCredential(credential)));
    expect(error.reason).toBe("rate-limited");
    expect(error.message).not.toContain("test-secret");
  });

  it("uses server-side involvement and resumes Airassvet at the first unread row", async () => {
    const request = mockAir({
      taskboard_workflow_context: workflow,
      taskboard_task_list: {
        tasks: [{ ...task, status: "Ready", systemStatus: "done" }],
        total: 5,
      },
    });
    const tracker = await connect(airassvet);
    const result = await Effect.runPromise(
      tracker.listIssues({
        ...input,
        cursor: "2",
        involvement: "authored",
        viewer: await Effect.runPromise(tracker.getViewer(input)),
      }),
    );
    expect(result.nextCursor).toBe("3");
    expect(JSON.parse(String(request.mock.calls[1]?.[1].body)).input).toMatchObject({
      offset: 2,
      type: "created",
      projectId: "abc",
    });
  });
  it("checks the ClickUp home List on detail reads and refuses foreign links", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ ...clickTask, list: { id: "99" } }));
    const tracker = await connect(clickUp);
    expect(
      await Effect.runPromise(Effect.flip(tracker.getIssue({ ...input, scope: "42", key: "c1" }))),
    ).toMatchObject({ reason: "not-found" });
    expect(tracker.parseIssueUrl(new URL("https://example.org/t/c1?list=42"))).toBeNull();
  });
});
