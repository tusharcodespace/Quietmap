// QuietMap - AWS Lambda (Node.js 20) behind a Function URL.
// Serves the HTML page at "/" and a small JSON API backed by DynamoDB.
//
// Routes
//   GET  /                 -> index.html
//   GET  /api/spots        -> campus spots with their recent average dB
//   POST /api/reading      -> { spot, db }  store one noise reading
//   GET  /api/oracle?hour= -> "Study Spot Oracle": quietest spots for an hour of day
//   POST /api/demo         -> load demo history (disable with ALLOW_DEMO=false)

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  BatchWriteCommand,
} from "@aws-sdk/lib-dynamodb";
import { readFileSync } from "node:fs";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

const TABLE = process.env.TABLE_NAME || "QuietMapReadings";
const TZ_OFFSET_MIN = Number(process.env.TZ_OFFSET_MIN ?? 330); // 330 = India (UTC+5:30)
const ALLOW_DEMO = process.env.ALLOW_DEMO !== "false";
const RECENT_MS = 15 * 60 * 1000; // a reading counts as "recent" for 15 minutes
const HISTORY_MS = 7 * 24 * 3600 * 1000; // oracle looks at the last 7 days
const TTL_SECONDS = 30 * 24 * 3600; // DynamoDB deletes readings after 30 days

// Edit this list to match your campus. x/y place the dot on the SVG map (600x380).
const SPOTS = [
  { id: "library",   name: "Central Library",  x: 150, y: 90,  base: 42, peak: 4,  peakHour: 15 },
  { id: "lab",       name: "Computer Lab",     x: 330, y: 70,  base: 50, peak: 5,  peakHour: 11 },
  { id: "hostel",    name: "Hostel Study Room", x: 510, y: 110, base: 46, peak: 4, peakHour: 20 },
  { id: "cafeteria", name: "Cafeteria",        x: 130, y: 270, base: 62, peak: 14, peakHour: 13 },
  { id: "center",    name: "Student Center",   x: 330, y: 250, base: 60, peak: 10, peakHour: 16 },
  { id: "lawn",      name: "Main Lawn",        x: 500, y: 290, base: 54, peak: 8,  peakHour: 17 },
];
const SPOT_IDS = new Set(SPOTS.map((s) => s.id));

const HTML = readFileSync(new URL("./index.html", import.meta.url), "utf8");

const json = (statusCode, body) => ({
  statusCode,
  headers: { "content-type": "application/json", "cache-control": "no-store" },
  body: JSON.stringify(body),
});

const localHour = (ts) => new Date(ts + TZ_OFFSET_MIN * 60000).getUTCHours();
const mean = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;

// Read every reading for one spot since a timestamp (paginated, capped for safety).
async function readingsSince(spot, since) {
  const items = [];
  let key;
  do {
    const res = await ddb.send(
      new QueryCommand({
        TableName: TABLE,
        KeyConditionExpression: "spot = :s AND ts >= :t",
        ExpressionAttributeValues: { ":s": spot, ":t": since },
        ExclusiveStartKey: key,
      })
    );
    items.push(...(res.Items || []));
    key = res.LastEvaluatedKey;
  } while (key && items.length < 3000);
  return items;
}

async function getSpots() {
  const since = Date.now() - RECENT_MS;
  return Promise.all(
    SPOTS.map(async (s) => {
      const items = await readingsSince(s.id, since);
      return {
        id: s.id,
        name: s.name,
        x: s.x,
        y: s.y,
        db: items.length ? Math.round(mean(items.map((i) => i.db)) * 10) / 10 : null,
        count: items.length,
      };
    })
  );
}

async function addReading(body) {
  const db = Number(body.db);
  if (!SPOT_IDS.has(body.spot)) return json(400, { error: "Unknown spot" });
  if (!Number.isFinite(db) || db < 20 || db > 130)
    return json(400, { error: "db must be a number between 20 and 130" });

  const ts = Date.now();
  await ddb.send(
    new PutCommand({
      TableName: TABLE,
      Item: {
        spot: body.spot,
        ts,
        db: Math.round(db * 10) / 10,
        expiresAt: Math.floor(ts / 1000) + TTL_SECONDS, // enable TTL on this attribute
      },
    })
  );
  return json(200, { ok: true });
}

// Study Spot Oracle: average dB per spot per hour of day over the last 7 days.
async function oracle(hourParam) {
  const hour = Math.min(23, Math.max(0, parseInt(hourParam ?? localHour(Date.now()), 10) || 0));
  const since = Date.now() - HISTORY_MS;

  const perSpot = await Promise.all(
    SPOTS.map(async (s) => {
      const items = await readingsSince(s.id, since);
      const byHour = {};
      for (const it of items) {
        const h = localHour(it.ts);
        (byHour[h] ||= []).push(it.db);
      }
      const avg = (h) => (byHour[h]?.length ? mean(byHour[h]) : null);
      let bestHour = null;
      for (const h of Object.keys(byHour)) {
        if (bestHour === null || avg(h) < avg(bestHour)) bestHour = Number(h);
      }
      return {
        id: s.id,
        name: s.name,
        avgDb: avg(hour) === null ? null : Math.round(avg(hour) * 10) / 10,
        samples: byHour[hour]?.length || 0,
        bestHour,
        bestHourDb: bestHour === null ? null : Math.round(avg(bestHour) * 10) / 10,
      };
    })
  );

  const ranking = perSpot
    .filter((p) => p.avgDb !== null)
    .sort((a, b) => a.avgDb - b.avgDb);
  const noData = perSpot.filter((p) => p.avgDb === null);
  return json(200, { hour, ranking, noData });
}

// Fake-but-plausible history so the Oracle has something to show.
async function loadDemo() {
  if (!ALLOW_DEMO) return json(403, { error: "Demo loading is disabled" });

  const now = Date.now();
  const localMidnightToday =
    Math.floor((now + TZ_OFFSET_MIN * 60000) / 86400000) * 86400000 - TZ_OFFSET_MIN * 60000;

  const items = [];
  for (const s of SPOTS) {
    for (let d = 0; d < 7; d++) {
      for (let h = 8; h <= 21; h++) {
        const ts = localMidnightToday - d * 86400000 + h * 3600000 + Math.random() * 3000000;
        if (ts > now) continue;
        const bump = s.peak * Math.exp(-((h - s.peakHour) ** 2) / 8);
        const db = Math.round((s.base + bump + (Math.random() * 6 - 3)) * 10) / 10;
        items.push({
          PutRequest: {
            Item: {
              spot: s.id,
              ts: Math.floor(ts),
              db,
              expiresAt: Math.floor(ts / 1000) + TTL_SECONDS,
            },
          },
        });
      }
    }
  }

  for (let i = 0; i < items.length; i += 25) {
    let batch = { [TABLE]: items.slice(i, i + 25) };
    for (let attempt = 0; attempt < 3 && Object.keys(batch).length; attempt++) {
      const res = await ddb.send(new BatchWriteCommand({ RequestItems: batch }));
      batch = res.UnprocessedItems && Object.keys(res.UnprocessedItems).length ? res.UnprocessedItems : {};
    }
  }
  return json(200, { ok: true, loaded: items.length });
}

export const handler = async (event) => {
  const method = event.requestContext?.http?.method || "GET";
  const path = event.rawPath || "/";

  try {
    if (method === "GET" && (path === "/" || path === "/index.html")) {
      return {
        statusCode: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: HTML,
      };
    }
    if (method === "GET" && path === "/api/spots") return json(200, await getSpots());
    if (method === "GET" && path === "/api/oracle")
      return await oracle(event.queryStringParameters?.hour);
    if (method === "POST" && path === "/api/demo") return await loadDemo();
    if (method === "POST" && path === "/api/reading") {
      const raw = event.isBase64Encoded
        ? Buffer.from(event.body || "", "base64").toString("utf8")
        : event.body || "{}";
      return await addReading(JSON.parse(raw));
    }
    return json(404, { error: "Not found" });
  } catch (err) {
    console.error(err);
    return json(500, { error: "Server error" });
  }
};
