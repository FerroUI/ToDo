import assert from "node:assert/strict";
import { sleep } from "../../FerroUI/scripts/browser/harness.mjs";
import { button, center, noDetails } from "./touch-input.mjs";
import { dropMarker, endSelection, noTransient, topTasks } from "./touch-combination-helpers.mjs";
import { prepareTabInterruption } from "./tab-interruption.mjs";
import { runPointerStage } from "./input-diagnostics.mjs";

// CDP pen events go through Chromium's PointerEvent/PenDevice pipeline. No
// application command substitutes for a press, hold, move or release.
export async function verifyPenCancellation(ctx) {
  const { page, touch, saved, snapshot, control, until, capture } = ctx;
  const tabs = await prepareTabInterruption(ctx);
  let down = false, last = { x: 0, y: 0 };
  const send = async (type, point = last, settle = true) => {
    last = point;
    const result = await page.send("Input.dispatchMouseEvent", {
      type, ...point, pointerType: "pen", button: type === "mouseMoved" ? "none" : "left",
      buttons: type === "mouseReleased" ? 0 : 1, clickCount: type === "mouseMoved" ? 0 : 1,
      force: type === "mouseReleased" ? 0 : .5, tiltX: 10, tiltY: 20, twist: 30,
    });
    assert(!result.error, result.error?.message);
    down = type !== "mouseReleased";
    if (settle) await touch.frame();
  };
  const penTap = async point => {
    await touch.frame();
    const pressed = send("mousePressed", point, false);
    const released = send("mouseReleased", point, true);
    await pressed;
    await released;
  };
  let failure;
  try {
    await runPointerStage(ctx, "pen cancellation and tab interruption", async () => {
      const tasks = await topTasks(ctx), baseline = await saved();
      await penTap(center(await ctx.row(tasks[0].title)));
      await control(element => element.name === "TaskTitle", "pen opens a task normally");
      await touch.tapControl(button("Close details"), "close pen-opened details");
      for (const penFirst of [true, false]) {
        const first = center(await ctx.row(tasks[0].title)), second = center(await ctx.row(tasks[1].title));
        await touch.frame();
        // Pipeline both contacts without a SwiftShader frame stall in between so the
        // first contact cannot trip the 300ms Holding timer before the second lands.
        if (penFirst) {
          const pen = send("mousePressed", first, false);
          const finger = touch.start(second);
          await pen;
          await finger;
        } else {
          const finger = touch.start(first);
          const pen = send("mousePressed", second, false);
          await finger;
          await pen;
        }
        await touch.frame();
        await send("mouseReleased"); await touch.end();
        await noDetails(ctx, "mixed pen/finger releases do not activate either task");
        await noTransient(ctx, "mixed pen/finger contact clears feedback");
        assert.deepEqual(await saved(), baseline, "mixed-device cancellation keeps every saved field");
      }
      // Clear the native 500ms double-tap window from the preceding pen release at the
      // same row so the next press begins a fresh click_count=1 Holding gesture.
      await sleep(550);
      await send("mousePressed", center(await ctx.row(tasks[1].title)));
      await control(button("Exit task selection"), "native pen Holding enters selection");
      const row = await ctx.row(tasks[0].title), point = { x: center(row).x, y: row.y + row.height * .2 };
      await send("mouseMoved", { x: last.x + 18, y: last.y });
      await send("mouseMoved", point);
      await until(async () => (await snapshot()).elements.some(dropMarker), "held pen displays its native insertion marker");
      await capture("pen-held-drag");
      await page.press("Escape");
      await send("mouseMoved", { x: point.x + 3, y: point.y + 2 });
      await send("mouseReleased");
      await noTransient(ctx, "cancelled pen cannot revive its drag after Escape");
      assert.deepEqual(await saved(), baseline, "late pen release never commits the cancelled drop");
      await endSelection(ctx);

      // A native Button owns capture without an app row recognizer. Tab blur
      // must retire that pen too, otherwise the late Up can click the button.
      // Avoid waiting a full SwiftShader frame before deactivating the tab so
      // the 300ms Holding timer cannot open the menu before blur arrives.
      const listOptionsPoint = center(await control(button("List options"), "list options before pen interruption"));
      await touch.frame();
      await send("mousePressed", listOptionsPoint, false);
      await tabs.deactivate("pen tab actually loses activation");
      await tabs.restore("pen tab returns to the foreground");
      await send("mouseReleased");
      assert(!(await snapshot()).elements.some(element => element.hit && element.type.endsWith("MenuItem")), "a cancelled native button does not click on pen release");
      await penTap(center(await control(button("List options"), "list options after cancellation")));
      await until(async () => (await snapshot()).elements.some(element => element.hit && element.type.endsWith("MenuItem")), "first fresh pen opens the native menu");
      await page.press("Escape");
      assert.deepEqual(await saved(), baseline);
      console.log("ok: native pen tap/hold/drag, mixed pen/finger cancellation, Escape, tab blur, and first fresh pen recovery");
    });
  } catch (error) {
    failure = error;
  } finally {
    for (const cleanup of [() => tabs.restore(), async () => { if (down) await send("mouseReleased"); },
      () => touch.cancel(), () => tabs.close()]) {
      try { await cleanup(); } catch (error) { failure ??= error; }
    }
  }
  if (failure) throw failure;
}
