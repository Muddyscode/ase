import { describe, expect, it } from "vitest";
import { LAGOS, NEW_YORK, REST, easeOut, graticule, greatCircle, project, viewAt } from "./globe";

describe("globe projection", () => {
  it("puts the centre of the view at the centre of the disc", () => {
    expect(project({ lon: REST.lon0, lat: REST.lat0 }, REST)).toEqual({ x: 200, y: 200 });
  });

  it("shows Lagos near the centre and hides the far side", () => {
    const lagos = project(LAGOS, REST);
    expect(lagos).not.toBeNull();
    expect(Math.hypot((lagos?.x ?? 0) - 200, (lagos?.y ?? 0) - 200)).toBeLessThan(40);
    expect(project({ lon: LAGOS.lon + 180, lat: -LAGOS.lat }, REST)).toBeNull();
  });

  it("draws the payment's whole path on the visible side at rest", () => {
    const route = greatCircle(LAGOS, NEW_YORK);
    expect(route[0]?.lon).toBeCloseTo(LAGOS.lon, 6);
    expect(route.at(-1)?.lat).toBeCloseTo(NEW_YORK.lat, 6);
    expect(route.every((p) => project(p, REST) !== null)).toBe(true);
  });

  it("turns from 150 degrees away and comes to rest exactly on Lagos", () => {
    expect(viewAt(0).lon0).toBeCloseTo(REST.lon0 - 150, 9);
    expect(viewAt(1)).toEqual(REST);
    expect(easeOut(2)).toBe(1);
    expect(easeOut(-1)).toBe(0);
  });

  it("keeps every coordinate inside the disc", () => {
    const nums = graticule(REST).match(/-?\d+\.\d/g) ?? [];
    expect(nums.length).toBeGreaterThan(100);
    for (const n of nums) expect(Math.abs(Number(n) - 200)).toBeLessThanOrEqual(200.1);
  });
});
