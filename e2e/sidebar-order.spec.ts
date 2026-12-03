import { expect, test, type Locator, type Page } from "./fixtures";
import { apiFor, createTeammate, teammateIdOf, uniqueName } from "./helpers";

/** The rows' names, top to bottom, from their test ids, of those that carry `marker`. */
function namesIn(rows: Locator, prefix: string, marker: string) {
  return rows.evaluateAll(
    (elements, [start, mark]) =>
      elements
        .map((element) => (element.getAttribute("data-testid") ?? "").slice(start!.length))
        .filter((name) => name.includes(mark!)),
    [prefix, marker],
  );
}

/** Drops `row` just above `target`: on its top quarter, where the line shows above it. */
async function dropAbove(page: Page, row: Locator, target: Locator) {
  const box = await target.boundingBox();
  await row.dragTo(target, { targetPosition: { x: 24, y: Math.round(box!.height / 4) } });
}

test("put teammates and group chats in your own order", async ({ page }) => {
  const marker = uniqueName("Order");
  const [ada, bea] = [`Ada ${marker}`, `Bea ${marker}`];
  await createTeammate(page, ada);
  await createTeammate(page, bea);
  const api = apiFor(page);
  const ids = [await teammateIdOf(page, ada), await teammateIdOf(page, bea)];

  const sidebar = page.getByRole("navigation", { name: "Main" });
  const teammateRows = sidebar.locator('[data-testid^="sidebar-teammate-"]');
  const teammates = () =>
    teammateRows.evaluateAll(
      (elements, mark) =>
        elements
          .map((element) => (element.getAttribute("title") ?? "").split(",")[0]!)
          .filter((name) => name.includes(mark)),
      marker,
    );
  const row = (name: string) => sidebar.getByTitle(new RegExp(`^${name},`));

  // A new teammate goes last; dragged above another, it stays there after a reload.
  await page.goto("/");
  await expect.poll(teammates).toEqual([ada, bea]);
  await dropAbove(page, row(bea), row(ada));
  await expect.poll(teammates).toEqual([bea, ada]);
  await page.reload();
  await expect.poll(teammates).toEqual([bea, ada]);

  // The row's menu moves it too.
  await row(ada).hover();
  await sidebar.getByRole("button", { name: `${ada} options` }).click();
  await page.getByRole("menuitem", { name: "Move up" }).click();
  await expect.poll(teammates).toEqual([ada, bea]);

  // A new group chat goes on top of the others; drag it back under.
  const [first, second] = [`Plans ${marker}`, `Trips ${marker}`];
  await api.chats.createGroup({ title: first, teammateIds: ids });
  await api.chats.createGroup({ title: second, teammateIds: ids });
  await page.reload();
  const groupRows = sidebar.locator('[data-testid^="sidebar-group-"]');
  const groups = async () =>
    (await namesIn(groupRows, "sidebar-group-", marker)).map((title) => title.split(" ")[0]);
  await expect.poll(groups).toEqual(["Trips", "Plans"]);
  await dropAbove(
    page,
    sidebar.getByTestId(`sidebar-group-${first}`),
    sidebar.getByTestId(`sidebar-group-${second}`),
  );
  await expect.poll(groups).toEqual(["Plans", "Trips"]);
  await page.reload();
  await expect.poll(groups).toEqual(["Plans", "Trips"]);
});
