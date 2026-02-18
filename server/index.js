// server/index.js
const express = require("express");
const cors = require("cors");
const http = require("http");
const { Server } = require("socket.io");
require("dotenv").config();

const app = express();
app.use(cors({ origin: process.env.CLIENT_ORIGIN || "http://localhost:5173" }));
app.use(express.json());

app.get("/", (req, res) => res.send("RideNow API is running ✅"));
app.get("/health", (req, res) => res.json({ ok: true }));

/* ---------------- Helpers ---------------- */
function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function clamp(n, a, b) {
  return Math.max(a, Math.min(b, n));
}

/* ---------------- Fare Estimation ---------------- */
const CAR_TYPES = [
  { id: "economy", name: "Economy", etaMinAdd: 0, base: 2.5, perKm: 1.2, perMin: 0.25, speedKmh: 30 },
  { id: "comfort", name: "Comfort", etaMinAdd: 2, base: 4.0, perKm: 1.7, perMin: 0.35, speedKmh: 30 },
  { id: "xl", name: "XL", etaMinAdd: 4, base: 6.0, perKm: 2.2, perMin: 0.45, speedKmh: 28 },
];

app.post("/api/estimate", (req, res) => {
  const { pickup, dropoff, surgeMultiplier } = req.body || {};
  if (!pickup || !dropoff) return res.status(400).json({ error: "Missing pickup/dropoff" });

  const surge = clamp(Number(surgeMultiplier ?? 1), 1, 3);

  const distanceKm = haversineKm(pickup.lat, pickup.lng, dropoff.lat, dropoff.lng);
  const durationMin = (distanceKm / 24) * 60;

  const estimates = CAR_TYPES.map((c) => {
    const baseFare = c.base;
    const distanceFare = c.perKm * distanceKm;
    const timeFare = c.perMin * durationMin;
    const subTotal = baseFare + distanceFare + timeFare;
    const surgeAmount = (surge - 1) * subTotal;
    const total = (subTotal + surgeAmount);

    const etaMin = Math.max(1, Math.round(durationMin + c.etaMinAdd));

    return {
      id: c.id,
      name: c.name,
      etaMin,
      price: Math.round(total * 100) / 100,
      breakdown: {
        baseFare: Math.round(baseFare * 100) / 100,
        distanceFare: Math.round(distanceFare * 100) / 100,
        timeFare: Math.round(timeFare * 100) / 100,
        surgeMultiplier: surge,
        surgeAmount: Math.round(surgeAmount * 100) / 100,
      },
    };
  });

  res.json({
    distanceKm: Math.round(distanceKm * 100) / 100,
    durationMin: Math.max(1, Math.round(durationMin)),
    surgeMultiplier: surge,
    estimates,
  });
});

/* ---------------- OSRM Routing (Free) ---------------- */
async function osrmRoutePoints(from, to) {
  const url = `https://router.project-osrm.org/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`OSRM ${res.status}`);
  const data = await res.json();
  const coords = data?.routes?.[0]?.geometry?.coordinates;
  if (!coords || coords.length < 2) throw new Error("OSRM route missing coords");

  let pts = coords.map(([lng, lat]) => ({ lat, lng }));

  // downsample
  const MAX_POINTS = 700;
  if (pts.length > MAX_POINTS) {
    const step = Math.ceil(pts.length / MAX_POINTS);
    pts = pts.filter((_, i) => i % step === 0);
  }
  return pts;
}

function randomDriverStartNear(pickup) {
  const km = 0.8 + Math.random() * 1.2;
  const angle = Math.random() * Math.PI * 2;

  const dLat = (km / 111) * Math.cos(angle);
  const dLng = (km / (111 * Math.cos((pickup.lat * Math.PI) / 180))) * Math.sin(angle);

  return { lat: pickup.lat + dLat, lng: pickup.lng + dLng };
}

function etaMinutesFromKm(km, speedKmh) {
  const min = (km / speedKmh) * 60;
  return Math.max(1, Math.round(min));
}

function computeSegmentsKm(points) {
  const segKm = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    segKm.push(haversineKm(a.lat, a.lng, b.lat, b.lng));
  }
  return segKm;
}

function remainingKmFromIndex(segKm, idx) {
  let sum = 0;
  for (let i = idx; i < segKm.length; i++) sum += segKm[i];
  return sum;
}

/* ---------------- Socket.IO Ride Simulation ---------------- */
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CLIENT_ORIGIN || "http://localhost:5173" },
});

const sim = new Map(); // socket.id -> { interval }

io.on("connection", (socket) => {
  console.log("🔌 Socket connected:", socket.id);

  socket.on("ride:request", async (payload) => {
    const { pickup, dropoff, carType, quote, surgeMultiplier } = payload || {};
    if (!pickup || !dropoff || !carType) {
      socket.emit("ride:status", { status: "ERROR", message: "Missing pickup/dropoff/carType" });
      return;
    }

    const prev = sim.get(socket.id);
    if (prev?.interval) clearInterval(prev.interval);

    const rideId = `ride_${Date.now()}`;
    const car = CAR_TYPES.find((c) => c.id === carType) || CAR_TYPES[0];
    const surge = clamp(Number(surgeMultiplier ?? quote?.breakdown?.surgeMultiplier ?? 1), 1, 3);

    const driverStart = randomDriverStartNear(pickup);
    const driverMeta = { name: "Alex", car: "Toyota Camry", plate: "NYC-4821" };

    socket.emit("ride:status", { rideId, status: "SEARCHING", surgeMultiplier: surge });

    let routeToPickup, routeToDropoff;

    try {
      routeToPickup = await osrmRoutePoints(driverStart, pickup);
      routeToDropoff = await osrmRoutePoints(pickup, dropoff);

      socket.emit("ride:route", {
        rideId,
        kind: "PICKUP_TO_DROPOFF",
        points: routeToDropoff,
      });
    } catch (e) {
      console.log("⚠️ OSRM failed, fallback:", e.message);
      routeToPickup = [driverStart, pickup];
      routeToDropoff = [pickup, dropoff];
      socket.emit("ride:route", { rideId, kind: "PICKUP_TO_DROPOFF", points: routeToDropoff });
    }

    setTimeout(() => {
      socket.emit("ride:status", {
        rideId,
        status: "MATCHED",
        driver: driverMeta,
        surgeMultiplier: surge,
      });
    }, 700);

    const tickMs = 1000;
    const stepKm = (car.speedKmh / 3600) * (tickMs / 1000);

    let phase = "TO_PICKUP";
    let points = routeToPickup.map((p) => ({ ...p }));
    let segKm = computeSegmentsKm(points);
    let idx = 0;

    socket.emit("ride:driver_location", { rideId, lat: points[0].lat, lng: points[0].lng, phase });

    const interval = setInterval(() => {
      if (!points || points.length < 2) return;

      let remainingStep = stepKm;
      while (remainingStep > 0 && idx < segKm.length) {
        const seg = segKm[idx];
        if (seg <= remainingStep) {
          remainingStep -= seg;
          idx += 1;
        } else {
          const a = points[idx];
          const b = points[idx + 1];
          const t = remainingStep / seg;
          points[idx] = { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
          remainingStep = 0;
        }
      }

      const cur = points[Math.min(idx, points.length - 1)];
      socket.emit("ride:driver_location", { rideId, lat: cur.lat, lng: cur.lng, phase });

      const remKm = remainingKmFromIndex(segKm, idx);
      const etaMin = etaMinutesFromKm(remKm, car.speedKmh);

      if (phase === "TO_PICKUP") {
        socket.emit("ride:status", { rideId, status: "DRIVER_ARRIVING", etaMin, surgeMultiplier: surge });

        if (idx >= points.length - 1) {
          socket.emit("ride:status", { rideId, status: "IN_PROGRESS", surgeMultiplier: surge });

          phase = "TO_DROPOFF";
          points = routeToDropoff.map((p) => ({ ...p }));
          segKm = computeSegmentsKm(points);
          idx = 0;
        }
      } else if (phase === "TO_DROPOFF") {
        socket.emit("ride:status", { rideId, status: "IN_PROGRESS", etaMin, surgeMultiplier: surge });

        if (idx >= points.length - 1) {
          socket.emit("ride:status", { rideId, status: "COMPLETED", surgeMultiplier: surge });
          clearInterval(interval);
          sim.delete(socket.id);
        }
      }
    }, tickMs);

    sim.set(socket.id, { interval });
  });

  socket.on("disconnect", () => {
    const s = sim.get(socket.id);
    if (s?.interval) clearInterval(s.interval);
    sim.delete(socket.id);
    console.log("❌ Socket disconnected:", socket.id);
  });
});

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => console.log(`🚀 Server running on http://localhost:${PORT}`));
