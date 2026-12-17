import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ClickSafetyError,
  PlaywrightBrowserRuntime,
  availableKeys,
  byKey,
  executeClick,
  inspectUiElements,
  planElementClick,
  resetConsumedPlans,
} from "@gamepilot/browser-runtime";
import { MAGIC_CAMPUS_HUD, MagicCampusAdapter, readHud } from "@gamepilot/adapter-magic-campus";
import type { BrowserSession } from "@gamepilot/core";
import { startFixtureServer, type FixtureServer } from "../fixtures/server";

let fixtures: FixtureServer;
let artifactsDir: string;
let runtime: PlaywrightBrowserRuntime;
let session: BrowserSession;

beforeAll(async () => {
  fixtures = await startFixtureServer();
  artifactsDir = await mkdtemp(join(tmpdir(), "gamepilot-hud-"));
  runtime = new PlaywrightBrowserRuntime({ headless: true, artifactsDir, timeoutMs: 20_000 });
  await runtime.launch();
  session = await runtime.createSession();
});

afterAll(async () => {
  await runtime.close();
  await fixtures.close();
  await rm(artifactsDir, { recursive: true, force: true });
});

beforeEach(async () => {
  resetConsumedPlans();
  await session.navigate(fixtures.url("/hud-page.html"));
});

describe("inspectUiElements", () => {
  it("resolves every catalogue entry, present or not", async () => {
    const elements = await inspectUiElements(session, MAGIC_CAMPUS_HUD);
    expect(elements).toHaveLength(MAGIC_CAMPUS_HUD.length);
    expect(elements.map((element) => element.key)).toEqual(MAGIC_CAMPUS_HUD.map((spec) => spec.key));
  });

  it("reports an absent element without throwing", async () => {
    const [missing] = await inspectUiElements(session, [{ key: "nope", selector: "#stage .does-not-exist" }]);
    expect(missing).toMatchObject({ exists: false, visible: false, interactive: false, bounds: null });
  });

  it("survives an invalid selector in the catalogue", async () => {
    const [broken] = await inspectUiElements(session, [{ key: "bad", selector: "#stage >>>" }]);
    expect(broken?.exists).toBe(false);
  });

  it("treats a child that opts back into pointer events as interactive", async () => {
    // #stage is pointer-events:none; the HUD widgets set auto. A naive
    // ancestor walk would wrongly call all of these unreachable.
    const elements = byKey(await inspectUiElements(session, MAGIC_CAMPUS_HUD));
    expect(elements.get("chat.send")).toMatchObject({ visible: true, interactive: true, hitTestPasses: true });
    expect(elements.get("auto.toggle")?.interactive).toBe(true);
  });

  it("filters by text so one selector can serve several buttons", async () => {
    const elements = byKey(await inspectUiElements(session, MAGIC_CAMPUS_HUD));
    expect(elements.get("action.donate")?.text).toBe("Donate");
    expect(elements.get("action.entrust")?.text).toBe("Ủy thác");
    expect(elements.get("action.manor")?.exists).toBe(false);
  });

  it("detects an element covered by something above it", async () => {
    const [covered] = await inspectUiElements(session, [{ key: "covered", selector: ".covered-target" }]);
    expect(covered?.visible).toBe(true);
    expect(covered?.hitTestPasses).toBe(false);
    expect(covered?.coveredBy).toContain("blocker");
  });

  it("reports bounds in viewport pixels", async () => {
    const elements = byKey(await inspectUiElements(session, MAGIC_CAMPUS_HUD));
    expect(elements.get("self.panel")?.bounds).toMatchObject({ x: 4, y: 0, width: 320, height: 100 });
  });

  it("availableKeys lists only what is usable right now", async () => {
    const elements = await inspectUiElements(session, MAGIC_CAMPUS_HUD);
    const usable = availableKeys(elements);
    expect(usable).toContain("chat.send");
    expect(usable).not.toContain("action.manor");
  });
});

describe("readHud", () => {
  it("reads the character", async () => {
    const hud = await readHud(session);
    expect(hud.inWorld).toBe(true);
    expect(hud.character).toEqual({ name: "Redduss", level: 70, vipLevel: 3, levelUpAvailable: true });
  });

  it("reads the pet when one exists", async () => {
    const hud = await readHud(session);
    expect(hud.pet).toEqual({ name: "Nấm Điện", level: 69 });
  });

  it("parses map name and coordinates out of the location strip", async () => {
    const hud = await readHud(session);
    expect(hud.location).toEqual({ map: "Điêu Linh Thôn", x: 33, y: 110 });
  });

  it("reads the online count from the right strip", async () => {
    expect((await readHud(session)).onlineCount).toBe(314);
  });

  it("reads the game's own auto toggle and follows it when it changes", async () => {
    expect((await readHud(session)).autoState).toBe("off");
    await session.clickSelector(".hud-auto");
    expect((await readHud(session)).autoState).toBe("on");
  });

  it("lists open modal windows", async () => {
    const hud = await readHud(session);
    expect(hud.openWindows).toEqual([{ title: "Lợi ích", closable: true }]);
  });

  it("lists quest entries", async () => {
    const hud = await readHud(session);
    expect(hud.questEntries).toEqual(["Săn 10 Lang Yêu", "Nói chuyện với Trưởng Thôn"]);
  });

  it("lists action and activity labels", async () => {
    const hud = await readHud(session);
    expect(hud.actionLabels).toEqual(["Donate", "Chế tạo", "Ủy thác"]);
    expect(hud.activityLabels).toEqual(["Phúc Lợi", "Shop VIP"]);
  });

  it("counts skill slots and reads recent chat", async () => {
    const hud = await readHud(session);
    expect(hud.skillSlotCount).toBe(3);
    expect(hud.recentChat.join(" ")).toContain("Điêu Linh Thôn");
  });

  it("reports pet as null when the panel has no name", async () => {
    await session.evaluate(() => {
      document.querySelector(".hud-pet .hud-name")!.textContent = "";
    });
    expect((await readHud(session)).pet).toBeNull();
  });

  it("reports not-in-world rather than inventing data", async () => {
    await session.navigate(fixtures.url("/dom-page.html"));
    const hud = await readHud(session);
    expect(hud.inWorld).toBe(false);
    expect(hud.character).toBeNull();
    expect(hud.location).toBeNull();
    expect(hud.actionLabels).toEqual([]);
  });
});

describe("dismissModals", () => {
  const adapter = new MagicCampusAdapter({ portalUrl: "https://example.test/", clientUrl: "https://example.test/" });

  it("closes the blocking window and reports its title", async () => {
    expect((await readHud(session)).openWindows).toHaveLength(1);
    const dismissed = await adapter.dismissModals(session);
    expect(dismissed).toEqual(["Lợi ích"]);
    expect((await readHud(session)).openWindows).toEqual([]);
  });

  it("is a no-op when nothing is open", async () => {
    await adapter.dismissModals(session);
    expect(await adapter.dismissModals(session)).toEqual([]);
  });

  it("leaves a window the caller asked to keep", async () => {
    // Every game panel is a .mc-win, so without `keep` this would close the
    // very panel a task had just opened and then reopen it on the next pass.
    const dismissed = await adapter.dismissModals(session, { keep: ".act-win" });
    expect(dismissed).toEqual([]);
    expect((await readHud(session)).openWindows).toHaveLength(1);
  });
});

describe("planElementClick", () => {
  it("plans a click at the centre of a catalogue element", async () => {
    const elements = byKey(await inspectUiElements(session, MAGIC_CAMPUS_HUD));
    const send = elements.get("chat.send")!;
    const plan = await planElementClick(session, send, "chat-send");

    expect(plan.allowed).toBe(true);
    expect(plan.point.x).toBeCloseTo(send.bounds!.x + send.bounds!.width / 2, 1);
    expect(plan.hitTarget?.isCanvas).toBe(false);
  });

  it("refuses an element that does not exist", async () => {
    const [missing] = await inspectUiElements(session, [{ key: "nope", selector: ".missing" }]);
    await expect(planElementClick(session, missing!, "nope")).rejects.toBeInstanceOf(ClickSafetyError);
  });

  it("refuses an element that is covered", async () => {
    const [covered] = await inspectUiElements(session, [{ key: "covered", selector: ".covered-target" }]);
    await expect(planElementClick(session, covered!, "covered")).rejects.toThrow(/covered by/);
  });

  it("still requires confirmation before it fires", async () => {
    const elements = byKey(await inspectUiElements(session, MAGIC_CAMPUS_HUD));
    const plan = await planElementClick(session, elements.get("action.donate")!, "donate");
    await expect(executeClick(session, plan, { confirmed: false, authorizedBy: "tester" })).rejects.toBeInstanceOf(
      ClickSafetyError,
    );
    expect(await session.evaluate(() => (window as unknown as { __fixtureClicks(): string[] }).__fixtureClicks())).toEqual(
      [],
    );
  });

  it("performs exactly one confirmed click and observes the result", async () => {
    const elements = byKey(await inspectUiElements(session, MAGIC_CAMPUS_HUD));
    const plan = await planElementClick(session, elements.get("action.donate")!, "donate");
    const outcome = await executeClick(session, plan, { confirmed: true, authorizedBy: "tester" }, 200);

    expect(
      await session.evaluate(() => (window as unknown as { __fixtureClicks(): string[] }).__fixtureClicks()),
    ).toEqual(["donate"]);
    expect(outcome.changed).toBe(true);
  });
});
