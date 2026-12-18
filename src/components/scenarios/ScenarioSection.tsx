import { saveScenarioAssumptions } from "@/app/(app)/scenario-actions";
import { requireSession } from "@/lib/auth";
import { loadScenario } from "@/lib/scenarios/load";
import type { Assumptions, ForecastInput, TabId } from "@/lib/scenarios/model";
import { AssumptionsPanel, ScenarioLab } from "./Scenarios";

/**
 * The read-only preview has no server: with OPERATOR_PREVIEW_DATA set, each scenario
 * block also carries its data, so the preview's own script can let people try values.
 */
function PreviewData({ kind, tab, input, assumptions }: { kind: "lab" | "panel"; tab?: TabId; input: ForecastInput; assumptions: Assumptions }) {
  if (!process.env.OPERATOR_PREVIEW_DATA) return null;
  const json = JSON.stringify({ kind, tab, input, assumptions }).replace(/</g, "\\u003c");
  return <script type="application/json" data-scenario-props dangerouslySetInnerHTML={{ __html: json }} />;
}

/** Finance: every case, the graphs and every assumption. */
export async function FinanceScenarios() {
  const session = await requireSession();
  const { input, assumptions } = await loadScenario(session.brandId);
  return (
    <>
      <div data-scenario-root="lab">
        <ScenarioLab input={input} assumptions={assumptions} canSave={session.role !== "member"} save={saveScenarioAssumptions} />
      </div>
      <PreviewData kind="lab" input={input} assumptions={assumptions} />
    </>
  );
}

/** A tab's own assumptions, at the foot of the tab. */
export async function TabAssumptions({ tab }: { tab: TabId }) {
  const session = await requireSession();
  const { input, assumptions } = await loadScenario(session.brandId);
  return (
    <>
      <div data-scenario-root="panel" data-tab={tab}>
        <AssumptionsPanel tab={tab} input={input} assumptions={assumptions} canSave={session.role !== "member"} save={saveScenarioAssumptions} />
      </div>
      <PreviewData kind="panel" tab={tab} input={input} assumptions={assumptions} />
    </>
  );
}
