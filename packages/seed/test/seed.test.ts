import { describe, expect, it } from 'vitest';
import { normalisePlate } from '@gatebay/shared';
import {
  Rng,
  addDemoStory,
  generateBhPlate,
  generatePlate,
  generateTestWorld,
  lookAlikeOf,
} from '../src/index';

describe('generateTestWorld', () => {
  const w = generateTestWorld(42);

  it('is deterministic: the same seed gives the same world, another seed a different one', () => {
    expect(JSON.stringify(generateTestWorld(42))).toBe(JSON.stringify(w));
    expect(JSON.stringify(generateTestWorld(43))).not.toBe(JSON.stringify(w));
  });

  it('uses only reserved email domains, unique emails and unique ids', () => {
    for (const u of w.users) expect(u.email).toMatch(/^[a-z0-9.]+@example\.com$/);
    expect(new Set(w.users.map((u) => u.email)).size).toBe(w.users.length);
    const ids = [
      w.organisation.id,
      w.building.id,
      ...w.gates.map((g) => g.id),
      ...w.companies.map((c) => c.id),
      ...w.users.map((u) => u.id),
      ...w.vehicles.map((v) => v.id),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('makes only phone numbers that cannot be real mobile numbers', () => {
    for (const u of w.users) expect(u.phone).toMatch(/^\+91[0-5]\d{9}$/);
  });

  it('makes valid, unique plates that avoid special series', () => {
    const plates = w.vehicles.map((v) => v.plate);
    expect(new Set(plates).size).toBe(plates.length);
    for (const p of plates) {
      const r = normalisePlate(p);
      expect(r.ok && r.plate === p).toBe(true);
      expect(p).not.toMatch(/^[A-Z]{2}\d{2}(CD|CC|UN)\d{4}$/);
    }
    const rng = new Rng(7);
    for (let i = 0; i < 2000; i++) {
      expect(generatePlate(rng)).toMatch(/^[A-Z]{2}\d{2}[A-HJ-NP-Z]{1,2}\d{4}$/);
      expect(generateBhPlate(rng)).toMatch(/^\d{2}BH\d{4}[A-HJ-NP-Z]{2}$/);
    }
  });

  it('has the shape the demo needs: one at its bay limit, one over it, a suspended company, look-alike pairs', () => {
    expect(w.vehicles.length).toBeGreaterThanOrEqual(60);
    const active = (id: string) => w.vehicles.filter((v) => v.companyId === id && v.active).length;
    const [first, second] = w.companies;
    expect(w.vehicles.filter((v) => v.companyId === first!.id).length).toBeGreaterThanOrEqual(
      first!.bayLimit,
    );
    expect(w.vehicles.filter((v) => v.companyId === second!.id).length).toBeGreaterThan(
      second!.bayLimit,
    );
    expect(active(first!.id)).toBeGreaterThan(0);
    expect(w.companies.some((c) => c.status === 'SUSPENDED')).toBe(true);
    const set = new Set(w.vehicles.map((v) => v.plate));
    expect(
      w.vehicles.filter((v) => {
        const t = lookAlikeOf(v.plate);
        return t !== null && set.has(t);
      }).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('has one manager, two guards and one admin per company', () => {
    expect(w.users.filter((u) => u.role === 'building_manager')).toHaveLength(1);
    expect(w.users.filter((u) => u.role === 'guard')).toHaveLength(2);
    expect(
      w.users
        .filter((u) => u.role === 'company_admin')
        .map((u) => u.companyId)
        .sort(),
    ).toEqual(w.companies.map((c) => c.id).sort());
  });
});

describe('addDemoStory', () => {
  const make = (seed: number) => {
    const world = generateTestWorld(seed, { companies: 5, vehicles: 40 });
    const keepOut = world.vehicles.slice(2, 6).map((v) => v.plate);
    return { world, keepOut, story: addDemoStory(world, seed, keepOut) };
  };

  it('is the same for the same seed', () => {
    expect(JSON.stringify(make(7).story)).toBe(JSON.stringify(make(7).story));
  });

  it('holds together for many seeds: order, bay limits, plates kept out, nothing at a suspended company', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const { world, keepOut, story } = make(seed);
      const inside = new Set<string>();
      for (const e of story.events) {
        expect(e.minutesAgo).toBeGreaterThan(0);
        expect(e.minutesAgo).toBeLessThan(48 * 60);
        expect(normalisePlate(e.plate)).toMatchObject({ ok: true, plate: e.plate });
        expect(keepOut).not.toContain(e.plate);
        if (e.result === 'DENIED' || e.result === 'TURNED_AWAY') continue;
        expect(inside.has(e.plate)).toBe(e.direction === 'OUT');
        if (e.direction === 'IN') inside.add(e.plate);
        else inside.delete(e.plate);
      }
      const still = story.events.filter((e) => e.stillInside);
      expect(still.map((e) => e.plate).sort()).toEqual([...inside].sort());
      expect(still.length).toBeGreaterThanOrEqual(12);
      expect(still.length).toBeLessThanOrEqual(18);
      const count = (id: string) => still.filter((e) => e.counted && e.companyId === id).length;
      expect(world.companies.filter((c) => count(c.id) > c.bayLimit)).toHaveLength(1);
      expect(world.companies.some((c) => count(c.id) === c.bayLimit)).toBe(true);
      const suspended = world.companies.find((c) => c.status === 'SUSPENDED')!;
      expect(story.events.some((e) => e.companyId === suspended.id)).toBe(false);
    }
  });
});
