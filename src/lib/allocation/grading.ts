import type { AllocationPolicy, Grade } from "./types";

/**
 * Grades stores A, B or C by net sales over the grading window. The top
 * `shareA` of stores by sales rank are A, the next `shareB` are B, the rest C.
 * Stores whose grade a person has locked keep it.
 */
export function gradeStores(
  storeSales: { locationId: string; netSales: number }[],
  policy: Pick<AllocationPolicy, "grading">,
  locked: Map<string, Grade> = new Map(),
): Map<string, Grade> {
  const grades = new Map<string, Grade>();
  const ranked = [...storeSales].sort((a, b) => b.netSales - a.netSales || a.locationId.localeCompare(b.locationId));
  const n = ranked.length;
  const { shareA, shareB } = policy.grading;
  ranked.forEach((store, index) => {
    const lockedGrade = locked.get(store.locationId);
    if (lockedGrade) {
      grades.set(store.locationId, lockedGrade);
      return;
    }
    const percentile = (index + 1) / n;
    // The best store is always an A, even in a very small fleet.
    const grade: Grade = index === 0 || percentile <= shareA ? "A" : percentile <= shareA + shareB ? "B" : "C";
    grades.set(store.locationId, grade);
  });
  return grades;
}
