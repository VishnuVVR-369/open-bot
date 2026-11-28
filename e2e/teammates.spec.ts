import pg from "pg";
import { expect, test } from "./fixtures";
import {
  apiFor,
  e2eStack,
  teammateIdOf,
  createTeammate,
  testLabel,
  testSlug,
  uniqueName,
  worker,
} from "./helpers";

test("create, edit and archive a teammate", async ({ page }) => {
  const name = uniqueName("Tess");
  await createTeammate(page, name, "qa assistant");
  await expect(page.getByRole("navigation", { name: "Main" }).getByText(name)).toBeVisible();

  await page.getByRole("button", { name: "Chat options" }).click();
  await page.getByRole("menuitem", { name: `${name}'s settings` }).click();
  // Until the settings open, the chat's own headings also name the teammate.
  await page.waitForURL(/\/teammates\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: new RegExp(name) })).toBeVisible();
  await page.getByLabel("Job").fill("release manager");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("save-bar")).toContainText("Saved");

  await page.getByRole("tab", { name: "Memory" }).click();
  await expect(page.getByTestId("memory-manager")).toBeVisible();

  await page.getByRole("tab", { name: "Profile" }).click();
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await page.getByRole("button", { name: `Archive ${name}` }).click();
  await expect(page).toHaveURL("/");
  await expect(page.getByRole("navigation", { name: "Main" }).getByText(name)).toHaveCount(0);
});

test("a change besides the profile doesn't refuse a profile edit", async ({ page }) => {
  const name = uniqueName("Rae");
  await createTeammate(page, name, "qa assistant");
  const teammateId = await teammateIdOf(page, name);
  await page.goto(`/teammates/${teammateId}`);
  await page.getByLabel("Job").fill("release manager");

  // The budget and lessons change behind the open form, with no event to refresh it: only the
  // profile counts as a change made meanwhile, so the form's save still goes through.
  const pool = new pg.Pool({ connectionString: e2eStack().databaseUrl });
  try {
    await pool.query(
      "update teammates set monthly_budget_cents = 500, lessons_changed_at = now() where id = $1",
      [teammateId],
    );
  } finally {
    await pool.end();
  }

  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByTestId("save-bar")).toContainText("Saved");
  await page.reload();
  await expect(page.getByLabel("Job")).toHaveValue("release manager");
});

test("create a group chat", async ({ page }) => {
  const a = uniqueName("Ava");
  const b = uniqueName("Ben");
  await createTeammate(page, a);
  await createTeammate(page, b);
  await page.getByRole("button", { name: "New group chat" }).click();
  await page.getByLabel("Name").fill(testLabel("group"));
  await page.getByRole("checkbox", { name: new RegExp(a) }).click();
  await page.getByRole("checkbox", { name: new RegExp(b) }).click();
  await page.getByRole("button", { name: "Create group" }).click();
  await expect(page.getByText("Start the conversation")).toBeVisible();
  // The new chat's message box takes the focus the dialog had.
  await expect(page.getByTestId("composer-input")).toBeFocused();
  const input = page.getByTestId("composer-input");
  await input.fill(`@${b.slice(0, 2)}`);
  await expect(page.getByRole("option", { name: new RegExp(b) })).toBeVisible();
  // A name that only contains what you typed is offered too, and picking it completes the name.
  await input.fill(`@${b.slice(1)}`);
  await expect(page.getByRole("option", { name: new RegExp(b) })).toBeVisible();
  await input.press("Enter");
  await expect(input).toHaveValue(`@${b} `);
  await expect(page.getByRole("listbox", { name: "Teammates" })).toBeHidden();
});

test("duplicate a teammate with their skills and memory", async ({ page }) => {
  const name = uniqueName("Tess");
  await createTeammate(page, name, "qa assistant");
  const id = await teammateIdOf(page, name);
  const skill = testSlug(Math.random().toString(36).slice(2, 7));
  await worker.skills.save({
    name: skill,
    description: "Only for the original",
    instructions: "Reply with ok.",
    teammateId: id,
  });
  await page.goto(`/teammates/${id}`);
  await page.getByRole("tab", { name: "Memory" }).click();
  await page.getByRole("button", { name: "Add memory" }).click();
  await page.getByRole("textbox", { name: "Memory", exact: true }).fill("Likes short answers.");
  await page.getByRole("button", { name: "Save memory", exact: true }).click();
  await expect(page.getByText("Memory saved")).toBeVisible();

  await page.getByTestId("duplicate-teammate").click();
  await expect(page.getByTestId("duplicate-name")).toHaveValue(`${name} 2`);
  await page.getByTestId("duplicate-confirm").click();
  await page.waitForURL(/\/chats\//);
  await expect(page.getByText(`Give ${name} 2 something to do`)).toBeVisible();

  const copyId = await teammateIdOf(page, `${name} 2`);
  await page.goto(`/teammates/${copyId}`);
  await expect(page.getByLabel("Job")).toHaveValue("qa assistant");
  await page.getByRole("tab", { name: "Memory" }).click();
  await expect(
    page.getByTestId("memory-item").filter({ hasText: "Likes short answers." }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Skills" }).click();
  await expect(page.getByTestId("skill").filter({ hasText: `/${skill}` })).toContainText(
    `Only ${name} 2`,
  );
});

test("a duplicate whose answer is lost makes one copy, and opening the dialog again makes another", async ({
  page,
}) => {
  const name = uniqueName("Nell");
  await createTeammate(page, name, "copy editor");
  const id = await teammateIdOf(page, name);
  const copies = async () =>
    (await apiFor(page).teammates.list())
      .filter((entry) => entry.name.startsWith(`${name} `))
      .map((entry) => entry.name)
      .sort();
  // The copy is made, but its answer never arrives.
  const loseAnswer = async () => {
    let lost = 0;
    await page.route("**/api/rpc/teammates/duplicate", async (route) => {
      await route.fetch();
      lost++;
      await route.abort("connectionreset");
    });
    await page.getByTestId("duplicate-confirm").click();
    await expect(page.getByText("Couldn't duplicate the teammate")).toBeVisible();
    expect(lost).toBe(1);
    await page.unroute("**/api/rpc/teammates/duplicate");
  };
  await page.goto(`/teammates/${id}`);
  await page.getByTestId("duplicate-teammate").click();
  await expect(page.getByTestId("duplicate-name")).toHaveValue(`${name} 2`);
  await loseAnswer();

  // Asked again from the same dialog: the server answers with the copy it made.
  await page.getByTestId("duplicate-confirm").click();
  await page.waitForURL(/\/chats\//);
  await expect(page.getByText(`${name} 2 is ready`)).toBeVisible();
  expect(await copies()).toEqual([`${name} 2`]);

  // Lost again, then the dialog is closed and opened again on the same page: a new ask, so a
  // new copy under its own id, not the one the lost ask made.
  await page.goto(`/teammates/${id}`);
  await page.getByTestId("duplicate-teammate").click();
  await expect(page.getByTestId("duplicate-name")).toHaveValue(`${name} 3`);
  await loseAnswer();
  await expect.poll(copies).toEqual([`${name} 2`, `${name} 3`]);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("duplicate-name")).toBeHidden();
  await page.getByTestId("duplicate-teammate").click();
  await page.getByTestId("duplicate-name").fill(`${name} 4`);
  await page.getByTestId("duplicate-confirm").click();
  await page.waitForURL(/\/chats\//);
  await expect(page.getByText(`${name} 4 is ready`)).toBeVisible();
  expect(await copies()).toEqual([`${name} 2`, `${name} 3`, `${name} 4`]);
});

test("start from a template with starter automations", async ({ page }) => {
  await page.goto("/teammates/new");
  await page.getByRole("button", { name: "Chief of staff" }).click();
  await expect(page.getByLabel("Job")).toHaveValue("chief of staff");
  const starters = page.getByTestId("starter-automations");
  await expect(starters).toContainText("Plan my week · Every Monday at 8:00 AM");
  await expect(starters).toContainText("Evening wrap-up · Weekdays at 6:00 PM");
  await starters.getByRole("switch", { name: "Evening wrap-up" }).click();

  const name = uniqueName("Ava");
  await page.getByLabel("Name").fill(name);
  await page.getByRole("button", { name: "Create teammate" }).click();
  await page.waitForURL(/\/chats\//);
  await expect(page.getByText(`${name} starts with 3 automations`)).toBeVisible();

  await page.goto(`/teammates/${await teammateIdOf(page, name)}?tab=automations`);
  const schedules = page.getByTestId("schedule");
  await expect(schedules).toHaveCount(3);
  await expect(schedules.filter({ hasText: "Plan my week" })).toHaveCount(1);
  await expect(schedules.filter({ hasText: "Weekly retro" })).toHaveCount(1);
  // The check-in only speaks up when there's news.
  await expect(schedules.filter({ hasText: "Daily check-in" })).toContainText(
    "tells you only if something changed",
  );
  await expect(
    page.getByTestId("check-in").getByRole("switch", { name: "Daily check-in" }),
  ).toHaveAttribute("aria-checked", "true");

  // Every template checks in and looks back at its week; a developer has nothing else scheduled.
  await page.goto("/teammates/new");
  await page.getByRole("button", { name: "Developer" }).click();
  await expect(page.getByTestId("starter-automations").getByRole("switch")).toHaveCount(2);
  await expect(page.getByTestId("starter-automations")).toContainText(
    "Daily check-in · Every day at 9:00 AM",
  );
  await expect(page.getByTestId("starter-automations")).toContainText(
    "Weekly retro · Every Friday at 4:00 PM",
  );
});

test("old teammate addresses keep working", async ({ page }) => {
  const name = uniqueName("Ida");
  await createTeammate(page, name);
  const teammateId = await teammateIdOf(page, name);
  // As bookmarks and notifications from before the rename have them.
  const oldPages = "/bots"; // vocabulary: allow (an old URL)
  const oldApi = "/api/bots"; // vocabulary: allow (an old URL)
  const oldParam = "botId"; // vocabulary: allow (an old URL)

  for (const [from, to] of [
    [`${oldPages}/${teammateId}?tab=memory`, `/teammates/${teammateId}?tab=memory`],
    [`${oldPages}/new`, "/teammates/new"],
    [`${oldApi}/${teammateId}/export`, `/api/teammates/${teammateId}/export`],
  ]) {
    const response = await page.request.get(from!, { maxRedirects: 0 });
    expect(response.status(), from).toBe(308);
    expect(response.headers().location, from).toBe(to);
  }

  // An old bookmark opens the same tab of the same teammate.
  await page.goto(`${oldPages}/${teammateId}?tab=memory`);
  await expect(page).toHaveURL(`/teammates/${teammateId}?tab=memory`);
  await expect(page.getByRole("heading", { name: new RegExp(name) })).toBeVisible();
  await expect(page.getByTestId("memory-manager")).toBeVisible();

  const file = await page.request.get(`${oldApi}/${teammateId}/export`);
  expect(file.status()).toBe(200);
  expect(((await file.json()) as { teammate: { name: string } }).teammate.name).toBe(name);

  // The memory download still reads its old parameter.
  const memory = await page.request.get(`/api/memory?${oldParam}=${teammateId}`);
  expect(memory.status()).toBe(200);
  expect(memory.headers()["content-type"]).toContain("text/markdown");
  expect((await page.request.get("/api/memory?teammateId=nope")).status()).toBe(400);
  expect((await page.request.get(`/api/memory?${oldParam}=nope`)).status()).toBe(400);
});

test("export a teammate to a file and import it as a new one", async ({ page }) => {
  // A teammate with routines, from a template.
  await page.goto("/teammates/new");
  await page.getByRole("button", { name: "Chief of staff" }).click();
  const original = uniqueName("Ava");
  await page.getByLabel("Name").fill(original);
  await page.getByRole("button", { name: "Create teammate" }).click();
  await page.waitForURL(/\/chats\//);
  const teammateId = await teammateIdOf(page, original);

  await page.goto(`/teammates/${teammateId}`);
  await expect(page.getByTestId("export-teammate")).toHaveAttribute(
    "href",
    `/api/teammates/${teammateId}/export`,
  );
  const response = await page.request.get(`/api/teammates/${teammateId}/export`);
  expect(response.headers()["content-disposition"]).toMatch(/\.openbot\.json"$/);
  const bundle = (await response.json()) as {
    format: string;
    teammate: { name: string; role: string };
    routines: { title: string }[];
  };
  expect(bundle.format).toBe("open-bot.teammate");
  expect(bundle.teammate.role).toBe("chief of staff");
  expect(bundle.routines.map((routine) => routine.title)).toEqual([
    "Plan my week",
    "Evening wrap-up",
    "Daily check-in",
    "Weekly retro",
  ]);

  const copy = uniqueName("Ben");
  bundle.teammate.name = copy;
  await page.goto("/teammates/new");
  await page.getByTestId("import-teammate").setInputFiles({
    name: "teammate.openbot.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(bundle)),
  });
  await page.waitForURL(/\/chats\//);
  await expect(page.getByText(`${copy} joined the team`)).toBeVisible();
  await expect(page.getByText("Their 4 automations are off.", { exact: false })).toBeVisible();

  await page.goto(`/teammates/${await teammateIdOf(page, copy)}?tab=automations`);
  const schedules = page.getByTestId("schedule");
  await expect(schedules).toHaveCount(4);
  await expect(schedules.first().getByTestId("automation-state")).toHaveText("Off");
  await expect(schedules.filter({ hasText: "Daily check-in" })).toContainText(
    "tells you only if something changed",
  );

  // A file that isn't a teammate says so.
  await page.goto("/teammates/new");
  await page.getByTestId("import-teammate").setInputFiles({
    name: "notes.json",
    mimeType: "application/json",
    buffer: Buffer.from('{"hello": "world"}'),
  });
  await expect(page.getByText("This isn't an open-bot teammate file.")).toBeVisible();
});
