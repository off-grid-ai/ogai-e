/** The two per-core numbers Android publishes, by their sysfs names. */
export type CoreMeasure = 'cpu_capacity' | 'cpuinfo_max_freq';

/**
 * A core below this share of the fastest is an efficiency core: never a worker. Frequencies sit closer together than
 * capacities do, so each has its own cutoff.
 * - cpu_capacity: efficiency cores are 0.18 to 0.37 of the fastest (A520 on an 8 Gen 3 is the highest); the slowest
 *   core worth running is the Dimensity 9300+'s A720 at 0.44. One cutoff of 0.75 for both dropped the Snapdragon 8
 *   Elite's six performance cores (0.747) and ran it on two threads.
 * - cpuinfo_max_freq: A520 is 0.69 of the X4 on an 8 Gen 3, Oryon performance cores 0.82 on an 8 Elite.
 */
const EFFICIENCY_CORE_SHARE: Record<CoreMeasure, number> = { cpu_capacity: 0.42, cpuinfo_max_freq: 0.75 };

/** A lone prime core is left out when the bigger cluster beside it reaches this share of its speed. */
const CLOSE_TO_PRIME_SHARE = 0.75;

/** With this many faster cores, the slowest working cluster only holds them back (Tensor G6, the Pixel 11). */
const ENOUGH_FASTER_CORES = 5;

/** More threads than this wrote slower on every phone measured with cores of different speeds. */
const MAX_THREADS = 6;

/**
 * Threads for these cores, from the kernel's per-core numbers, or 0 when they say nothing.
 *
 * Every core that is not an efficiency core is a worker, with one exception: a lone prime core next to a larger
 * performance cluster that is nearly as fast. On the OnePlus CPH2707 (3 efficiency, 4 performance, 1 prime) five
 * threads measured slower than four: the prime shares the performance cluster's thermal budget. A prime PAIR is its
 * own cluster and counts (Snapdragon 8 Elite).
 *
 * - 380x3 873x4 1024x1  -> 4
 * - 627x2 800x4 1024x1  -> 5: the five faster cores do better without the two slowest
 * - 8 Elite (2 prime + 6 performance) -> 6: written tokens a second were 39 on two threads, 62 on six, 48 on eight
 * - 4 + 4 big.LITTLE -> 4; uniform 8 -> 8
 *
 * Seconds for a reply (500 tokens read, 200 written), mean of Llama 3.2 1B and Qwen3.5 0.8B Q4_K_M, llama-bench on
 * Firebase Test Lab phones, 28 December 2026. "This rule" is the count chosen here:
 *
 *   phone chip          this rule   other counts
 *   Snapdragon 8 Elite  6: 4.7      2: 8.1   4: 6.7   8: 5.8
 *   Tensor G5           5: 7.6      4: 8.8   6: 8.2   8: 15.7
 *   Tensor G4           4: 11.4     3: 11.4  6: 15.2  8: 21.1   (after 2,500 tokens 4 beats 3, 25.9 to 27.0)
 *   Tensor G3           5: 10.2     4: 12.3  6: 12.0  8: 14.2
 *   Dimensity 9300+     6: 6.9      4: 8.6   7: 7.4   8: 7.2
 *   Exynos 1480         4: 11.9     2: 15.0  6: 14.9
 *   Dimensity 7030      2: 20.2     4: 21.4  6: 21.7
 *   Dimensity 8020      3: not run  2: 19.9  4: 19.4  6: 15.8
 *
 * Pixel 11, same day, tokens a second read / written on 4, 5 and 6 threads: Qwen3.5 0.8B 557/62.1, 675/64.7,
 * 631/63.5; Gemma 4 E2B 531/26.7, 583/27.8, 594/25.9.
 * Galaxy S24 (Snapdragon 8 Gen 3), next day, Gemma 4 E2B, medians of two: 5 threads 321/22.0, 6 threads 314/18.4.
 */
export function threadsFor(coreValues: readonly number[], measure: CoreMeasure): number {
  const usable = coreValues.filter(value => Number.isFinite(value) && value > 0);
  if (usable.length === 0) return 0;
  const fastest = Math.max(...usable);
  const clusters = new Map<number, number>();
  for (const value of usable) {
    if (value < fastest * EFFICIENCY_CORE_SHARE[measure]) continue;
    clusters.set(value, (clusters.get(value) ?? 0) + 1);
  }
  const fast = [...clusters.values()].reduce((sum, size) => sum + size, 0);
  const primes = clusters.get(fastest) ?? 0;
  const [clusterSpeed, clusterSize] = [...clusters].reduce((a, b) => (b[1] > a[1] ? b : a), [0, 0]);
  const lonePrime = primes === 1 && clusterSize > 1 && clusterSpeed >= fastest * CLOSE_TO_PRIME_SHARE;
  const workers = lonePrime ? fast - 1 : fast;
  const faster = fast - (clusters.get(Math.min(...clusters.keys())) ?? 0);
  if (faster >= ENOUGH_FASTER_CORES) return Math.min(faster, MAX_THREADS);
  return new Set(usable).size === 1 ? workers : Math.min(workers, MAX_THREADS);
}
