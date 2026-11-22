// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Project locking: manual locks by the integration manager or a platform
// admin, the derived lock of an approved project, which writes stay possible
// while locked (runs, access management) and the lock/unlock audit trail.
import { describe, test, expect, beforeAll } from "bun:test";
import {
  ADMIN_EMAIL, adminClient, buildProject, clientFor, createUser, grant, q, setupIntegrationFile, USER_PASSWORD,
  type BuiltProject, type TestClient,
} from "./helpers.ts";

const E = {
  im: "lk-im@test.local", ed: "lk-ed@test.local", view: "lk-view@test.local",
  extra1: "lk-extra1@test.local", extra2: "lk-extra2@test.local",
};
const ID: Record<keyof typeof E, number> = {} as any;
let adminId: number;
let admin: TestClient, im: TestClient, ed: TestClient, viewer: TestClient;
let P: BuiltProject;   // manual-lock project
let A: BuiltProject;   // approved-status project

const login = (email: string) => clientFor(email, USER_PASSWORD);

beforeAll(async () => {
  await setupIntegrationFile();
  admin = await adminClient();
  adminId = Number((await q("SELECT id FROM app_user WHERE email = ?", [ADMIN_EMAIL]))[0]!.id);
  ID.im = await createUser(E.im, "editor");
  ID.ed = await createUser(E.ed, "editor");
  ID.view = await createUser(E.view, "viewer");
  ID.extra1 = await createUser(E.extra1, "viewer");
  ID.extra2 = await createUser(E.extra2, "viewer");
  im = await login(E.im);
  // The creator of a project becomes its integration manager.
  P = await buildProject(im, "Lock P");
  A = await buildProject(im, "Lock Approved");
  for (const projId of [P.projId, A.projId]) {
    await im.post(`/api/v1/projects/${projId}/members`, { email: E.ed, role: "editor" });
    await im.post(`/api/v1/projects/${projId}/members`, { email: E.view, role: "viewer" });
  }
  ed = await login(E.ed);
  viewer = await login(E.view);
});

const lockPath = (id: number) => `/api/v1/projects/${id}/lock`;
const unlockPath = (id: number) => `/api/v1/projects/${id}/unlock`;

// Design edits an editor would normally be allowed to make in project P.
async function designEditStatuses(c: TestClient, b: BuiltProject, tag: string): Promise<number[]> {
  return [
    (await c.call("PATCH", `/api/v1/projects/${b.projId}`, { problemStatement: `edit ${tag}` })).status,
    (await c.call("POST", `/api/v1/projects/${b.projId}/systems`, { name: `Sys ${tag}`, baseUrl: "http://x" })).status,
    (await c.call("PATCH", `/api/v1/systems/${b.sysA.id}`, { notes: `notes ${tag}` })).status,
    (await c.call("POST", `/api/v1/projects/${b.projId}/mappings`, {
      entity: `Ent ${tag}`, sourceEndpointId: b.epA.id, targetEndpointId: b.epB.id,
    })).status,
    (await c.call("POST", `/api/v1/projects/${b.projId}/flows`, { name: `Flow ${tag}`, triggerType: "on_demand" })).status,
  ];
}

describe("setup", () => {
  test("roles and an unlocked baseline", async () => {
    expect((await im.get(`/api/v1/projects/${P.projId}`)).my_role).toBe("integration_manager");
    expect((await ed.get(`/api/v1/projects/${P.projId}`)).my_role).toBe("editor");
    expect((await viewer.get(`/api/v1/projects/${P.projId}`)).my_role).toBe("viewer");
    const p = await im.get(`/api/v1/projects/${P.projId}`);
    expect(p.lock_state).toBeNull();
    expect(p.lock_level).toBeNull();
    expect(p.locked_UTC).toBeNull();
    expect(p.locked_by_user_id).toBeNull();
    expect(p.lock_reason).toBeNull();
    expect(p.locked_by_name).toBeNull();
  });
});

describe("who may lock", () => {
  test("editor and viewer get 403 on lock and unlock", async () => {
    for (const c of [ed, viewer]) {
      expect((await c.call("POST", lockPath(P.projId), {})).status).toBe(403);
      expect((await c.call("POST", unlockPath(P.projId), {})).status).toBe(403);
    }
    expect((await im.get(`/api/v1/projects/${P.projId}`)).lock_state).toBeNull();
  });

  test("unlocking a project that is not locked is 409", async () => {
    expect((await im.call("POST", unlockPath(P.projId), {})).status).toBe(409);
  });
});

describe("integration manager lock", () => {
  test("IM lock sets lock_level integration_manager with who, when and why", async () => {
    const p = await im.post(lockPath(P.projId), { reason: "  frozen for UAT  " });
    expect(p.lock_state).toBe("integration_manager");
    expect(p.lock_level).toBe("integration_manager");
    expect(p.locked_UTC).not.toBeNull();
    expect(Number(p.locked_by_user_id)).toBe(ID.im);
    expect(p.locked_by_name).toBe("lk-im");
    expect(p.lock_reason).toBe("frozen for UAT");
    // The list carries the lock too.
    const row = (await ed.get<any[]>("/api/v1/projects")).find((x) => x.id === P.projId)!;
    expect(row.lock_state).toBe("integration_manager");
  });

  test("locking again is 409", async () => {
    const r = await im.call("POST", lockPath(P.projId), {});
    expect(r.status).toBe(409);
    expect(r.body.details?.lockState).toBe("integration_manager");
  });

  test("design edits are 409 for the editor and the IM; reads still work", async () => {
    expect(await designEditStatuses(ed, P, "ed-locked")).toEqual([409, 409, 409, 409, 409]);
    expect(await designEditStatuses(im, P, "im-locked")).toEqual([409, 409, 409, 409, 409]);
    const r = await ed.call("PATCH", `/api/v1/projects/${P.projId}`, { name: "renamed" });
    expect(r.status).toBe(409);
    expect(r.body.details?.lockState).toBe("integration_manager");
    // The viewer is still stopped by its role first.
    expect((await viewer.call("PATCH", `/api/v1/projects/${P.projId}`, { name: "x" })).status).toBe(403);

    expect((await ed.call("GET", `/api/v1/projects/${P.projId}`)).status).toBe(200);
    expect((await ed.call("GET", `/api/v1/projects/${P.projId}/systems`)).status).toBe(200);
    expect((await ed.call("GET", `/api/v1/systems/${P.sysA.id}`)).status).toBe(200);
    expect((await ed.call("GET", `/api/v1/projects/${P.projId}/flows`)).status).toBe(200);
    expect((await viewer.call("GET", `/api/v1/projects/${P.projId}`)).status).toBe(200);
    // Nothing was written.
    const systems = await ed.get<any[]>(`/api/v1/projects/${P.projId}/systems`);
    expect(systems.some((s) => String(s.name).startsWith("Sys "))).toBe(false);
  });

  test("access management stays possible: add a member and a role grant", async () => {
    const m = await im.post(`/api/v1/projects/${P.projId}/members`, { email: E.extra1, role: "viewer" });
    expect(m.role).toBe("viewer");
    const g = await grant(admin, { projectId: P.projId }, { userId: ID.extra2 }, "viewer");
    expect(g.id).toBeGreaterThan(0);
    expect((await (await login(E.extra2)).get(`/api/v1/projects/${P.projId}`)).my_role).toBe("viewer");
  });

  test("a DEV run is allowed while locked", async () => {
    const r = await im.post(`/api/v1/flows/${P.flow.id}/run?env=DEV&inline=true`);
    expect(r.run.status).toBe("succeeded");
  });

  test("IM unlock clears the lock and edits work again", async () => {
    const p = await im.post(unlockPath(P.projId));
    expect(p.lock_state).toBeNull();
    expect(p.lock_level).toBeNull();
    expect(p.locked_UTC).toBeNull();
    expect(p.locked_by_user_id).toBeNull();
    expect(p.lock_reason).toBeNull();
    expect(p.locked_by_name).toBeNull();
    const statuses = await designEditStatuses(ed, P, "ed-unlocked");
    expect(statuses.every((s) => s === 200)).toBe(true);
  });
});

describe("admin lock", () => {
  test("admin lock: the IM can't lock or unlock it, the admin can unlock", async () => {
    const p = await admin.post(lockPath(P.projId), { reason: "audit hold" });
    expect(p.lock_state).toBe("admin");
    expect(p.lock_level).toBe("admin");
    expect(Number(p.locked_by_user_id)).toBe(adminId);
    expect(p.lock_reason).toBe("audit hold");

    expect((await im.call("POST", lockPath(P.projId), {})).status).toBe(409);
    const u = await im.call("POST", unlockPath(P.projId), {});
    expect(u.status).toBe(403);
    expect((await im.get(`/api/v1/projects/${P.projId}`)).lock_state).toBe("admin");
    const r = await ed.call("POST", `/api/v1/projects/${P.projId}/systems`, { name: "Sys admin-locked" });
    expect(r.status).toBe(409);
    expect(r.body.details?.lockState).toBe("admin");
    // Even the admin's own design edits are blocked while locked.
    expect((await admin.call("PATCH", `/api/v1/projects/${P.projId}`, { problemStatement: "x" })).status).toBe(409);
    // An admin lock can't be "raised" again.
    expect((await admin.call("POST", lockPath(P.projId), {})).status).toBe(409);

    const un = await admin.post(unlockPath(P.projId));
    expect(un.lock_state).toBeNull();
    expect((await ed.call("PATCH", `/api/v1/projects/${P.projId}`, { problemStatement: "after admin unlock" })).status).toBe(200);
  });

  test("an admin raises an IM lock to an admin lock", async () => {
    await im.post(lockPath(P.projId), { reason: "im" });
    const p = await admin.post(lockPath(P.projId), {});
    expect(p.lock_level).toBe("admin");
    expect(p.lock_state).toBe("admin");
    expect(Number(p.locked_by_user_id)).toBe(adminId);
    expect(p.lock_reason).toBeNull();
    expect((await im.call("POST", unlockPath(P.projId), {})).status).toBe(403);
    expect((await admin.post(unlockPath(P.projId))).lock_state).toBeNull();
  });
});

describe("approved project", () => {
  test("approving needs an Accountable person", async () => {
    const bare = await im.post("/api/v1/projects", { name: "Lock no accountable" });
    expect((await im.call("PATCH", `/api/v1/projects/${bare.id}`, { status: "approved" })).status).toBe(422);
  });

  test("approved = locked: design edits are 409", async () => {
    const p = await im.patch(`/api/v1/projects/${A.projId}`, { status: "approved" });
    expect(p.status).toBe("approved");
    expect(p.lock_state).toBe("approved");
    expect(p.lock_level).toBeNull();

    const r = await ed.call("POST", `/api/v1/projects/${A.projId}/systems`, { name: "Sys approved" });
    expect(r.status).toBe(409);
    expect(r.body.details?.lockState).toBe("approved");
    expect(await designEditStatuses(ed, A, "ed-approved")).toEqual([409, 409, 409, 409, 409]);
    expect((await ed.call("GET", `/api/v1/projects/${A.projId}/systems`)).status).toBe(200);
  });

  test("PATCH of anything but moving the status out of approved is 409", async () => {
    expect((await im.call("PATCH", `/api/v1/projects/${A.projId}`, { name: "renamed" })).status).toBe(409);
    expect((await im.call("PATCH", `/api/v1/projects/${A.projId}`, { status: "approved" })).status).toBe(409);
    expect((await im.call("PATCH", `/api/v1/projects/${A.projId}`, { status: "draft", name: "renamed" })).status).toBe(409);
    expect((await ed.call("PATCH", `/api/v1/projects/${A.projId}`, { problemStatement: "x" })).status).toBe(409);
  });

  test("the editor can't move it out of approved (403); a viewer neither", async () => {
    expect((await ed.call("PATCH", `/api/v1/projects/${A.projId}`, { status: "draft" })).status).toBe(403);
    expect((await viewer.call("PATCH", `/api/v1/projects/${A.projId}`, { status: "draft" })).status).toBe(403);
    expect((await im.get(`/api/v1/projects/${A.projId}`)).status).toBe("approved");
  });

  test("unlock is 409 on an approved project (it has no manual lock)", async () => {
    expect((await im.call("POST", unlockPath(A.projId), {})).status).toBe(409);
  });

  test("a manual lock on an approved project wins in lock_state", async () => {
    const p = await im.post(lockPath(A.projId));
    expect(p.lock_state).toBe("integration_manager");
    // Manual lock: even the status change is refused.
    expect((await im.call("PATCH", `/api/v1/projects/${A.projId}`, { status: "draft" })).status).toBe(409);
    const u = await im.post(unlockPath(A.projId));
    expect(u.lock_state).toBe("approved");
  });

  test("access management and runs still work on an approved project", async () => {
    const m = await im.post(`/api/v1/projects/${A.projId}/members`, { email: E.extra1, role: "viewer" });
    expect(m.role).toBe("viewer");
    const r = await im.post(`/api/v1/flows/${A.flow.id}/run?env=DEV&inline=true`);
    expect(r.run.status).toBe("succeeded");
  });

  test("the IM moves it back to draft and edits work again", async () => {
    const p = await im.patch(`/api/v1/projects/${A.projId}`, { status: "draft" });
    expect(p.status).toBe("draft");
    expect(p.lock_state).toBeNull();
    const s = await ed.post(`/api/v1/projects/${A.projId}/systems`, { name: "Sys after draft" });
    expect(s.id).toBeGreaterThan(0);
    expect((await ed.call("PATCH", `/api/v1/projects/${A.projId}`, { problemStatement: "editable" })).status).toBe(200);
  });

  test("an admin may also move a project out of approved", async () => {
    await im.patch(`/api/v1/projects/${A.projId}`, { status: "approved" });
    const p = await admin.patch(`/api/v1/projects/${A.projId}`, { status: "in_review" });
    expect(p.status).toBe("in_review");
    expect(p.lock_state).toBeNull();
  });
});

describe("audit", () => {
  test("lock and unlock are audited on the project (failed attempts are not)", async () => {
    const audit = await im.get<any[]>(`/api/v1/projects/${P.projId}/audit?entityType=project`);
    const locks = audit.filter((a) => a.action === "lock");
    const unlocks = audit.filter((a) => a.action === "unlock");
    // P: IM lock, admin lock, IM lock + admin raise = 4 locks; IM, admin, admin = 3 unlocks.
    expect(locks.length).toBe(4);
    expect(unlocks.length).toBe(3);
    expect([...locks, ...unlocks].every((a) => Number(a.entity_id) === P.projId)).toBe(true);
    expect(locks.filter((a) => Number(a.actor_user_id) === ID.im).length).toBe(2);
    expect(locks.filter((a) => Number(a.actor_user_id) === adminId).length).toBe(2);
    expect(unlocks.filter((a) => Number(a.actor_user_id) === ID.im).length).toBe(1);
    expect(unlocks.filter((a) => Number(a.actor_user_id) === adminId).length).toBe(2);

    const aAudit = await q(
      "SELECT action FROM audit_entry WHERE entity_type = 'project' AND entity_id = ? AND action IN ('lock','unlock') ORDER BY id",
      [A.projId],
    );
    expect(aAudit.map((a) => a.action)).toEqual(["lock", "unlock"]);
  });
});
