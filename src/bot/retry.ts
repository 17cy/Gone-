import type { Item } from "../types.js";
import { startClarify } from "../workflow/clarify.js";
import { deps } from "../workflow/deps.js";
import { runIntake } from "../workflow/intake.js";
import { guard, transition, type Step } from "../workflow/machine.js";
import { runPricing } from "../workflow/price.js";

/** Re-runs the step that failed. One retry per tap, never a loop. */
export async function retryItem(item: Item) {
  if (item.state !== "FAILED") {
    await deps.ui.send(item.chatId, `Nothing to retry: the item is ${item.state}.`);
    return;
  }
  const step = (item.attributes.failedStep as Step | undefined) ?? "intake";
  await guard(item.id, step, async () => {
    switch (step) {
      case "intake":
        await transition(item, "INTAKE");
        return runIntake(item.id);
      case "clarify":
        await transition(item, "CLARIFY");
        return startClarify(item.id);
      case "price":
        await transition(item, "PRICE");
        return runPricing(item.id);
      default:
        await deps.ui.send(item.chatId, `Retry for ${step} isn't available yet.`);
    }
  });
}
