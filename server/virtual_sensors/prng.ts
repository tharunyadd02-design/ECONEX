// Deterministic Mulberry32 PRNG and Box-Muller Gaussian helper for reproducible virtual sensors.

export class SeededRandom {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
    if (this.state === 0) {
      this.state = 0x6d2b79f5;
    }
  }

  next(): number {
    let t = (this.state += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  normal(mean: number, std: number): number {
    const u1 = Math.max(1e-9, this.next());
    const u2 = this.next();
    const z0 = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    return mean + z0 * std;
  }

  int(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }
}

export function deriveStepSeed(baseSeed: number, timestampMs: number, zoneSalt: number): number {
  const bucket = Math.floor(timestampMs / 60000);
  let h = (baseSeed ^ zoneSalt ^ Math.imul(bucket, 2654435761)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 2246822507) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
