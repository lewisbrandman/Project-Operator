/**
 * Splits a whole number of units across shares so the parts sum exactly to the
 * total (largest-remainder method). Ties go to the earlier share.
 */
export function splitByShares(total: number, shares: number[]): number[] {
  if (total <= 0 || shares.length === 0) return shares.map(() => 0);
  const sum = shares.reduce((a, b) => a + Math.max(0, b), 0);
  const normalized = sum > 0 ? shares.map((s) => Math.max(0, s) / sum) : shares.map(() => 1 / shares.length);
  const raw = normalized.map((s) => s * total);
  const parts = raw.map(Math.floor);
  let remaining = total - parts.reduce((a, b) => a + b, 0);
  const order = raw
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (remaining <= 0) break;
    parts[index]! += 1;
    remaining -= 1;
  }
  return parts;
}

/** A minimal binary min-heap keyed by a numeric priority. */
export class MinHeap<T> {
  private items: { priority: number; value: T }[] = [];

  get size() {
    return this.items.length;
  }

  push(value: T, priority: number) {
    this.items.push({ value, priority });
    let i = this.items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.items[parent]!.priority <= this.items[i]!.priority) break;
      [this.items[parent], this.items[i]] = [this.items[i]!, this.items[parent]!];
      i = parent;
    }
  }

  pop(): T | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0]!;
    const last = this.items.pop()!;
    if (this.items.length > 0) {
      this.items[0] = last;
      let i = 0;
      for (;;) {
        const left = 2 * i + 1;
        const right = left + 1;
        let smallest = i;
        if (left < this.items.length && this.items[left]!.priority < this.items[smallest]!.priority) smallest = left;
        if (right < this.items.length && this.items[right]!.priority < this.items[smallest]!.priority) smallest = right;
        if (smallest === i) break;
        [this.items[smallest], this.items[i]] = [this.items[i]!, this.items[smallest]!];
        i = smallest;
      }
    }
    return top.value;
  }
}
