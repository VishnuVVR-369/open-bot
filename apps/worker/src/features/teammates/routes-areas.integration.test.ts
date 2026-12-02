import { randomUUID } from "node:crypto";
import { areas, teammates } from "@open-bot/db";
import { MAX_AREAS } from "@open-bot/domain";
import { asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { teammateRouteHarness } from "./testing-routes";
import { AreaService } from "./areas";
import { failure, ID, rpcEnabled, rpcHarness } from "../../testing/rpc";

describe.skipIf(!rpcEnabled)("areas of life, end to end", () => {
  const h = rpcHarness();
  const { db, ctx, worker } = h;
  const { imported } = teammateRouteHarness(h);
  const service = new AreaService(ctx);

  const names = async () => (await service.list()).map((area) => area.name);
  const areaOf = async (teammateId: string) => {
    const [row] = await db
      .select({ areaId: teammates.areaId })
      .from(teammates)
      .where(eq(teammates.id, teammateId));
    return row!.areaId;
  };
  const fresh = () => db.delete(areas);

  it("adds areas in order, refusing a name you already have however it's written", async () => {
    await fresh();
    await worker.areas.create({ name: "Career", emoji: "💼" });
    await worker.areas.create({ name: " Finance ", emoji: "" });
    expect(await service.list()).toEqual([
      { id: expect.any(String), name: "Career", emoji: "💼" },
      { id: expect.any(String), name: "Finance", emoji: "" },
    ]);
    expect(await failure(worker.areas.create({ name: "career", emoji: "" }))).toEqual({
      status: 409,
      message: "You already have an area called Career.",
    });
    expect(await failure(worker.areas.create({ name: "Two", emoji: "💼💰" }))).toMatchObject({
      status: 400,
    });
    expect(await names()).toEqual(["Career", "Finance"]);
  });

  it(`stops at ${MAX_AREAS} areas`, async () => {
    await fresh();
    for (let n = 0; n < MAX_AREAS; n += 1)
      await worker.areas.create({ name: `Area ${n}`, emoji: "" });
    expect(await failure(worker.areas.create({ name: "One more", emoji: "" }))).toEqual({
      status: 409,
      message: `You can have up to ${MAX_AREAS} areas.`,
    });
  });

  it("renames an area, keeping names apart, and says when it's gone", async () => {
    await fresh();
    const { areaId } = await worker.areas.create({ name: "Money", emoji: "" });
    await worker.areas.create({ name: "Health", emoji: "🌿" });
    await worker.areas.update({ areaId, name: "Finance", emoji: "💰" });
    // Its own name in other letters is still its own.
    await worker.areas.update({ areaId, name: "FINANCE", emoji: "💰" });
    expect(await failure(worker.areas.update({ areaId, name: "health", emoji: "" }))).toEqual({
      status: 409,
      message: "You already have an area called Health.",
    });
    expect(await failure(worker.areas.update({ areaId: ID, name: "X", emoji: "" }))).toEqual({
      status: 404,
      message: "That area no longer exists.",
    });
    expect(await names()).toEqual(["FINANCE", "Health"]);
  });

  it("reorders, keeping areas left out after the given ones and skipping ids that are gone", async () => {
    await fresh();
    const ids: string[] = [];
    for (const name of ["A", "B", "C", "D"])
      ids.push((await worker.areas.create({ name, emoji: "" })).areaId);
    const [a, b, c, d] = ids as [string, string, string, string];
    await worker.areas.reorder({ areaIds: [c, ID, a] });
    expect(await names()).toEqual(["C", "A", "B", "D"]);
    await worker.areas.reorder({ areaIds: [d, c, b, a] });
    expect(await names()).toEqual(["D", "C", "B", "A"]);
    const positions = await db
      .select({ position: areas.position })
      .from(areas)
      .orderBy(asc(areas.position));
    expect(positions.map((row) => row.position)).toEqual([0, 1, 2, 3]);
  });

  it("puts a teammate in an area and back in none, refusing an area or teammate that's gone", async () => {
    await fresh();
    const { areaId } = await worker.areas.create({ name: "Career", emoji: "" });
    const scout = await imported("Scout");
    await worker.teammates.setArea({ teammateId: scout.teammateId, areaId });
    expect(await areaOf(scout.teammateId)).toBe(areaId);
    expect((await h.teammates.list()).find((t) => t.id === scout.teammateId)).toMatchObject({
      area: "Career",
    });
    await worker.teammates.setArea({ teammateId: scout.teammateId, areaId: null });
    expect(await areaOf(scout.teammateId)).toBeNull();
    expect(
      await failure(worker.teammates.setArea({ teammateId: scout.teammateId, areaId: ID })),
    ).toEqual({
      status: 404,
      message: "That area no longer exists.",
    });
    await worker.teammates.archive({ teammateId: scout.teammateId });
    expect(
      await failure(worker.teammates.setArea({ teammateId: scout.teammateId, areaId })),
    ).toEqual({
      status: 404,
      message: "That teammate no longer exists.",
    });
  });

  it("deletes an area, leaving its teammates in none, and deleting it again succeeds", async () => {
    await fresh();
    const { areaId } = await worker.areas.create({ name: "Fun", emoji: "🎨" });
    const quill = await imported("Quill");
    await worker.teammates.setArea({ teammateId: quill.teammateId, areaId });
    await worker.areas.remove({ areaId });
    await worker.areas.remove({ areaId });
    expect(await names()).toEqual([]);
    expect(await areaOf(quill.teammateId)).toBeNull();
  });

  it("creates a teammate in an area, and its copy joins the same one", async () => {
    await fresh();
    const { areaId } = await worker.areas.create({ name: "Learning", emoji: "📚" });
    const tutor = await worker.teammates.create({
      name: "Tutor",
      role: "Teacher",
      area_id: areaId,
    });
    expect(await areaOf(tutor.teammateId)).toBe(areaId);
    const copy = await worker.teammates.duplicate({
      teammateId: tutor.teammateId,
      name: "Tutor 2",
      copyMemory: false,
      copyId: randomUUID(),
    });
    expect(await areaOf(copy.teammateId)).toBe(areaId);
  });

  it("refuses a new teammate in an area that's gone, and adds nobody", async () => {
    await fresh();
    const before = (await db.select({ id: teammates.id }).from(teammates)).length;
    expect(
      await failure(worker.teammates.create({ name: "Lost", role: "Nobody", area_id: ID })),
    ).toEqual({ status: 404, message: "That area no longer exists." });
    expect(await db.select({ id: teammates.id }).from(teammates)).toHaveLength(before);
  });
});
