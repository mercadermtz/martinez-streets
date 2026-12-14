import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const USER_AGENT = 'martinez-streets/0.1 (+https://www.openstreetmap.org/copyright)';

export function overpassQuery(relationId: number): string {
  return `[out:json][timeout:180];
rel(${relationId})->.b; .b out geom; .b map_to_area->.a;
( way["highway"](area.a); way["building"](area.a); way["leisure"~"park|garden"](area.a);
  way["landuse"~"grass|recreation_ground"](area.a); way["natural"="water"](area.a);
  way["railway"="rail"](area.a); way["natural"="coastline"](area.a);
  node["railway"="station"](area.a); node["name"]["amenity"](area.a);
  node["name"]["shop"](area.a); node["name"]["tourism"](area.a); node["name"]["leisure"](area.a); );
out body; >; out skel qt;`;
}

/** One polite POST; on HTTP 429/502/503/504 wait 30 s and retry at most twice. `query` defaults to the road/building extract. */
export async function fetchOverpass(url: string, relationId: number, outFile: string, query = overpassQuery(relationId)): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': USER_AGENT, accept: 'application/json' },
      body: new URLSearchParams({ data: query }),
    });
    if (res.ok) {
      const text = await res.text();
      JSON.parse(text); // fail loudly on a truncated or HTML body
      mkdirSync(dirname(outFile), { recursive: true });
      writeFileSync(outFile, text);
      return;
    }
    if (([429, 502, 503, 504].includes(res.status)) && attempt < 2) {
      console.error(`Overpass HTTP ${res.status}; waiting 30 s (retry ${attempt + 1}/2)`);
      await new Promise((r) => setTimeout(r, 30_000));
      continue;
    }
    throw new Error(`Overpass failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  }
}
