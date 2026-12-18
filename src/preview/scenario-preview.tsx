/**
 * The read-only preview's script: it brings the best, base and worst case to life
 * without a server, so people can try values there. Built by the preview capture with
 * esbuild; each block's data comes from the page (OPERATOR_PREVIEW_DATA).
 */
import { createRoot } from "react-dom/client";
import { AssumptionsPanel, ScenarioLab, type Draft } from "@/components/scenarios/Scenarios";
import type { Assumptions, ForecastInput, TabId } from "@/lib/scenarios/model";

const HREFS: Record<string, string> = {
  "/trading": "trading.html",
  "/allocation": "allocation.html",
  "/merchandising": "index.html",
  "/marketing": "marketing.html",
  "/suppliers": "suppliers.html",
  "/finance": "finance.html",
};
const NOTE = "Read-only preview: try any value and every case follows, but nothing saves here. In Operator, Save shares the values with every tab.";

type Hot = { snapshot(fn: () => unknown): void; ready?(fn: (data: unknown) => void): void; data?: unknown };
type Props = { kind: "lab" | "panel"; tab?: TabId; input: ForecastInput; assumptions: Assumptions };

const hot = (window as unknown as { claude?: { hot?: Hot } }).claude?.hot;
const drafts: Record<string, Draft> = {};

function start(data: unknown) {
  const kept = (data && typeof data === "object" ? data : {}) as Record<string, Draft>;
  document.querySelectorAll<HTMLElement>("[data-scenario-root]").forEach((root, i) => {
    const script = root.nextElementSibling;
    if (!(script instanceof HTMLScriptElement) || !script.hasAttribute("data-scenario-props")) return;
    const props = JSON.parse(script.textContent ?? "{}") as Props;
    const key = `${props.kind}-${props.tab ?? "finance"}-${i}`;
    const common = {
      input: props.input,
      assumptions: props.assumptions,
      canSave: false,
      note: NOTE,
      hrefs: HREFS,
      initialDraft: kept[key],
      onDraftChange: (d: Draft) => {
        drafts[key] = d;
      },
    };
    createRoot(root).render(props.kind === "lab" ? <ScenarioLab {...common} /> : <AssumptionsPanel tab={props.tab!} {...common} />);
  });
  hot?.snapshot(() => drafts);
}

if (hot?.ready) hot.ready(start);
else start(hot?.data ?? {});
