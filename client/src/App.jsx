import { useEffect, useMemo, useRef, useState } from "react";
import { MapContainer, TileLayer, Marker, Popup, Polyline, useMapEvents, useMap } from "react-leaflet";
import { io } from "socket.io-client";
import L from "leaflet";

import markerIcon2x from "leaflet/dist/images/marker-icon-2x.png";
import markerIcon from "leaflet/dist/images/marker-icon.png";
import markerShadow from "leaflet/dist/images/marker-shadow.png";

delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
});

const UI = {
  bg: "#0b0c0f",
  panel: "rgba(16,18,24,0.92)",
  card: "rgba(255,255,255,0.06)",
  border: "rgba(255,255,255,0.10)",
  text: "rgba(255,255,255,0.92)",
  mut: "rgba(255,255,255,0.70)",
  faint: "rgba(255,255,255,0.55)",
  blue: "#2a7cff",
  green: "#00c36a",
  yellow: "#f7c948",
  red: "#ff4d4f",
};

function money(n) {
  return `$${Number(n).toFixed(2)}`;
}

function shortStatus(s) {
  if (s === "IDLE") return "Ready";
  if (s === "SEARCHING") return "Finding driver…";
  if (s === "MATCHED") return "Driver matched";
  if (s === "DRIVER_ARRIVING") return "Driver arriving";
  if (s === "IN_PROGRESS") return "On trip";
  if (s === "COMPLETED") return "Completed";
  if (s === "ERROR") return "Error";
  return s;
}

function MapClickPins({ disabled, pickup, dropoff, onPickup, onDropoff }) {
  useMapEvents({
    click(e) {
      if (disabled) return;
      const p = { lat: e.latlng.lat, lng: e.latlng.lng };
      if (!pickup) onPickup(p);
      else if (!dropoff) onDropoff(p);
    },
  });
  return null;
}

function FitBounds({ points }) {
  const map = useMap();
  useEffect(() => {
    if (!points || points.length < 2) return;
    const bounds = L.latLngBounds(points.map((p) => [p.lat, p.lng]));
    map.fitBounds(bounds, { padding: [40, 40] });
  }, [points, map]);
  return null;
}

function Pill({ children, tone = "default" }) {
  const bg =
    tone === "blue" ? "rgba(42,124,255,0.18)"
    : tone === "green" ? "rgba(0,195,106,0.18)"
    : tone === "yellow" ? "rgba(247,201,72,0.18)"
    : tone === "red" ? "rgba(255,77,79,0.18)"
    : "rgba(255,255,255,0.10)";

  const br =
    tone === "blue" ? "rgba(42,124,255,0.35)"
    : tone === "green" ? "rgba(0,195,106,0.35)"
    : tone === "yellow" ? "rgba(247,201,72,0.35)"
    : tone === "red" ? "rgba(255,77,79,0.35)"
    : "rgba(255,255,255,0.12)";

  return (
    <span style={{ padding: "6px 10px", borderRadius: 999, background: bg, border: `1px solid ${br}`, fontSize: 12, color: UI.text }}>
      {children}
    </span>
  );
}

function SectionTitle({ children }) {
  return (
    <div style={{ marginTop: 12, fontWeight: 950, color: UI.text, fontSize: 13, letterSpacing: 0.2 }}>
      {children}
    </div>
  );
}

/** Draggable bottom sheet with 3 snap points (collapsed/mid/expanded) */
function useBottomSheet() {
  const [snap, setSnap] = useState("collapsed"); // "collapsed" | "mid" | "expanded"
  
  const dragging = useRef(false);
  const startY = useRef(0);
  const startTop = useRef(0);

  // top positions in px from top of screen (smaller = higher sheet)
  const getSnapTop = () => {
    const h = window.innerHeight;
    return {
      collapsed: Math.round(h * 0.72),
      mid: Math.round(h * 0.52),
      expanded: Math.round(h * 0.20),
    };
  };

  const [topPx, setTopPx] = useState(() => getSnapTop().mid);

  useEffect(() => {
    const onResize = () => {
      const t = getSnapTop()[snap];
      setTopPx(t);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [snap]);

  const onPointerDown = (e) => {
    dragging.current = true;
    startY.current = e.clientY;
    startTop.current = topPx;
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e) => {
    if (!dragging.current) return;
    const dy = e.clientY - startY.current;
    const next = startTop.current + dy;

    const snaps = getSnapTop();
    const minTop = snaps.expanded;
    const maxTop = snaps.collapsed;

    setTopPx(Math.max(minTop, Math.min(maxTop, next)));
  };

  const onPointerUp = () => {
    dragging.current = false;
    const snaps = getSnapTop();

    // snap to closest
    const options = Object.entries(snaps); // [name, top]
    options.sort((a, b) => Math.abs(a[1] - topPx) - Math.abs(b[1] - topPx));
    const [closestName, closestTop] = options[0];

    setSnap(closestName);
    setTopPx(closestTop);
  };

  return { snap, topPx, setSnap, setTopPx, onPointerDown, onPointerMove, onPointerUp };
}

export default function App() {
  const socket = useMemo(() => io("http://localhost:5000"), []);
  const [myPos, setMyPos] = useState(null);

  // Pins
  const [pickup, setPickup] = useState(null);
  const [dropoff, setDropoff] = useState(null);

  // Route + driver
  const [roadRoute, setRoadRoute] = useState(null); // [{lat,lng}]
  const [driverPos, setDriverPos] = useState(null); // [lat,lng]
  const [driverPhase, setDriverPhase] = useState(null);

  // Estimation
  const [surge, setSurge] = useState(1.0);
  const [estimate, setEstimate] = useState(null);
  const [selectedCar, setSelectedCar] = useState(null);

  // Ride status
  const [rideStatus, setRideStatus] = useState("IDLE");
  const [rideId, setRideId] = useState(null);
  const [etaMin, setEtaMin] = useState(null);
  const [driverInfo, setDriverInfo] = useState(null);

  // Trips drawer
  const [historyOpen, setHistoryOpen] = useState(false);
  const [trips, setTrips] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem("ridenow_trips") || "[]");
    } catch {
      return [];
    }
  });

  useEffect(() => {
    localStorage.setItem("ridenow_trips", JSON.stringify(trips));
  }, [trips]);

  // Bottom sheet
  const sheet = useBottomSheet();

  // initial location
  useEffect(() => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const p = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setMyPos(p);
        if (!pickup) setPickup(p);
      },
      () => {}
      // eslint-disable-next-line react-hooks/exhaustive-deps
    );
  }, []);

  // socket listeners
  useEffect(() => {
    const onStatus = (msg) => {
      if (msg.rideId) setRideId(msg.rideId);
      if (msg.status) setRideStatus(msg.status);
      if (msg.driver) setDriverInfo(msg.driver);
      if (typeof msg.etaMin === "number") setEtaMin(msg.etaMin);

      if (msg.status === "COMPLETED") {
        const chosen = estimate?.estimates?.find((x) => x.id === selectedCar) || null;

        const receipt = {
          id: msg.rideId || rideId || `ride_${Date.now()}`,
          createdAt: new Date().toISOString(),
          pickup,
          dropoff,
          surgeMultiplier: estimate?.surgeMultiplier ?? surge,
          car: chosen?.name || selectedCar || "Unknown",
          price: chosen?.price ?? null,
          breakdown: chosen?.breakdown ?? null,
          distanceKm: estimate?.distanceKm ?? null,
          durationMin: estimate?.durationMin ?? null,
          driver: driverInfo,
        };

        setTrips((prev) => [receipt, ...prev].slice(0, 20));
      }
    };

    const onDriverLoc = (msg) => {
      if (msg.rideId && rideId && msg.rideId !== rideId) return;
      setDriverPos([msg.lat, msg.lng]);
      setDriverPhase(msg.phase);
    };

    const onRoute = (msg) => {
      if (msg.rideId && rideId && msg.rideId !== rideId) return;
      if (msg.kind === "PICKUP_TO_DROPOFF" && Array.isArray(msg.points)) setRoadRoute(msg.points);
    };

    socket.on("ride:status", onStatus);
    socket.on("ride:driver_location", onDriverLoc);
    socket.on("ride:route", onRoute);

    return () => {
      socket.off("ride:status", onStatus);
      socket.off("ride:driver_location", onDriverLoc);
      socket.off("ride:route", onRoute);
    };
  }, [socket, rideId, pickup, dropoff, estimate, selectedCar, surge, driverInfo]);

  // fetch estimate
  useEffect(() => {
    async function run() {
      if (!pickup || !dropoff) return;
      setEstimate(null);

      try {
        const res = await fetch("http://localhost:5000/api/estimate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pickup, dropoff, surgeMultiplier: surge }),
        });

        if (!res.ok) throw new Error("estimate failed");
        const data = await res.json();

        setEstimate(data);
        setSelectedCar((prev) => prev ?? data.estimates?.[0]?.id ?? null);
      } catch (e) {
        console.error(e);
        alert("Estimate failed. Make sure backend is running.");
      }
    }

    // reset ride-related ui whenever route changes
    setRideStatus("IDLE");
    setRideId(null);
    setEtaMin(null);
    setDriverInfo(null);
    setDriverPos(null);
    setDriverPhase(null);
    setRoadRoute(null);

    run();
  }, [pickup, dropoff, surge]);

  const bookingLocked = rideStatus !== "IDLE" && rideStatus !== "COMPLETED";
  const mapCenter = pickup
    ? [pickup.lat, pickup.lng]
    : myPos
    ? [myPos.lat, myPos.lng]
    : [40.7128, -74.006];

  const selectedQuote = estimate?.estimates?.find((c) => c.id === selectedCar) || null;

  function resetTrip() {
    setDropoff(null);
    setEstimate(null);
    setSelectedCar(null);
    setRideStatus("IDLE");
    setRideId(null);
    setEtaMin(null);
    setDriverInfo(null);
    setDriverPos(null);
    setDriverPhase(null);
    setRoadRoute(null);
  }

  function requestRide() {
    if (!pickup || !dropoff || !estimate || !selectedCar) return;
    socket.emit("ride:request", {
      pickup,
      dropoff,
      carType: selectedCar,
      quote: selectedQuote,
      surgeMultiplier: surge,
      meta: { requestedAt: Date.now() },
    });
    setRideStatus("SEARCHING");
    // slide sheet down a bit for “Uber feel”
    sheet.setSnap("collapsed");
    sheet.setTopPx(Math.round(window.innerHeight * 0.72));
  }

  function clearHistory() {
    setTrips([]);
  }

  return (
    <div style={{ height: "100vh", width: "100vw", background: UI.bg, fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, Arial" }}>
    fontSize: 16, 
      {/* MAP FULL SCREEN */}
      <div style={{ position: "absolute", inset: 0 }}>
        <MapContainer center={mapCenter} zoom={15} style={{ height: "100%", width: "100%" }}>
          <TileLayer attribution='© OpenStreetMap contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />

          {roadRoute && roadRoute.length > 2 && <FitBounds points={roadRoute} />}

          <MapClickPins
            disabled={bookingLocked}
            pickup={pickup}
            dropoff={dropoff}
            onPickup={(p) => {
              setPickup(p);
              setDropoff(null);
              setSelectedCar(null);
              sheet.setSnap("mid");
              sheet.setTopPx(Math.round(window.innerHeight * 0.52));
            }}
            onDropoff={(d) => setDropoff(d)}
          />

          {pickup && (
            <Marker position={[pickup.lat, pickup.lng]}>
              <Popup>Pickup 📍</Popup>
            </Marker>
          )}

          {dropoff && (
            <Marker position={[dropoff.lat, dropoff.lng]}>
              <Popup>Drop-off 🎯</Popup>
            </Marker>
          )}

          {roadRoute && roadRoute.length > 2 ? (
            <Polyline positions={roadRoute.map((p) => [p.lat, p.lng])} />
          ) : pickup && dropoff ? (
            <Polyline positions={[[pickup.lat, pickup.lng], [dropoff.lat, dropoff.lng]]} />
          ) : null}

          {driverPos && (
            <Marker position={driverPos}>
              <Popup>
                Driver 🚗<br />
                {driverPhase === "TO_PICKUP" ? "Heading to pickup" : "On the trip"}
              </Popup>
            </Marker>
          )}
        </MapContainer>

        {/* TOP OVERLAY HEADER */}
        <div
          style={{
            position: "absolute",
            top: 14,
            left: 14,
            right: 14,
            zIndex: 999,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            pointerEvents: "none",
          }}
        >
          <div
            style={{
              pointerEvents: "auto",
              display: "flex",
              alignItems: "center",
              gap: 10,
              padding: "10px 12px",
              borderRadius: 16,
              background: "rgba(10,12,16,0.78)",
              border: `1px solid ${UI.border}`,
              backdropFilter: "blur(10px)",
              boxShadow: "0 10px 30px rgba(0,0,0,0.35)",
              color: UI.text,
              maxWidth: 520,
            }}
          >
            <span style={{ fontSize: 18 }}>🚗</span>
            <div style={{ lineHeight: 1.1 }}>
              <div style={{ fontWeight: 950, fontSize: 18 }}>RideNow</div>
              <div style={{ fontSize: 12, color: UI.faint }}>
                {shortStatus(rideStatus)}{etaMin != null ? ` • ${etaMin} min` : ""}
              </div>
            </div>
            {surge > 1 ? <Pill tone="yellow">Surge {surge.toFixed(1)}x</Pill> : <Pill>Normal</Pill>}
          </div>

          <button
            onClick={() => setHistoryOpen((v) => !v)}
            style={{
              pointerEvents: "auto",
              padding: "10px 12px",
              borderRadius: 16,
              background: "rgba(10,12,16,0.78)",
              border: `1px solid ${UI.border}`,
              color: UI.text,
              cursor: "pointer",
              backdropFilter: "blur(10px)",
              boxShadow: "0 10px 30px rgba(0,0,0,0.35)",
              fontWeight: 900,
            }}
          >
            📜 Trips
          </button>
        </div>
      </div>

      {/* BOTTOM SHEET */}
      <div
        style={{
          position: "fixed",
          left: 0,
          right: 0,
          top: sheet.topPx,
          bottom: 0,
          zIndex: 1100,
          background: UI.panel,
          borderTopLeftRadius: 22,
          borderTopRightRadius: 22,
          borderTop: `1px solid ${UI.border}`,
          backdropFilter: "blur(10px)",
          boxShadow: "0 -20px 50px rgba(0,0,0,0.45)",
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {/* drag handle */}
        <div
          onPointerDown={sheet.onPointerDown}
          onPointerMove={sheet.onPointerMove}
          onPointerUp={sheet.onPointerUp}
          style={{
            padding: 10,
            display: "flex",
            justifyContent: "center",
            cursor: "grab",
            touchAction: "none",
          }}
        >
          <div style={{ width: 44, height: 5, borderRadius: 999, background: "rgba(255,255,255,0.22)" }} />
        </div>

        {/* content */}
        <div style={{ padding: 14, overflow: "auto" }}>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10 }}>
            <div>
              <div style={{ fontWeight: 950, color: UI.text, fontSize: 16 }}>Book a ride</div>
              <div style={{ fontSize: 12, color: UI.faint }}>Tap map: pickup first, drop-off second</div>
            </div>

            <button
              onClick={resetTrip}
              disabled={bookingLocked && rideStatus !== "COMPLETED"}
              style={{
                padding: "10px 12px",
                borderRadius: 14,
                background: UI.card,
                border: `1px solid ${UI.border}`,
                color: UI.text,
                cursor: bookingLocked && rideStatus !== "COMPLETED" ? "not-allowed" : "pointer",
                opacity: bookingLocked && rideStatus !== "COMPLETED" ? 0.5 : 1,
                fontWeight: 900,
              }}
            >
              Reset
            </button>
          </div>

          {/* pickup/drop chips */}
          <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
            <Pill tone="blue">Pickup: {pickup ? `${pickup.lat.toFixed(4)}, ${pickup.lng.toFixed(4)}` : "Not set"}</Pill>
            <Pill>Drop: {dropoff ? `${dropoff.lat.toFixed(4)}, ${dropoff.lng.toFixed(4)}` : "Not set"}</Pill>
            {estimate ? <Pill>Dist {estimate.distanceKm} km</Pill> : null}
            {estimate ? <Pill>Trip {estimate.durationMin} min</Pill> : null}
          </div>

          {driverInfo ? (
            <div style={{ marginTop: 10, padding: 12, borderRadius: 16, background: UI.card, border: `1px solid ${UI.border}` }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                <div>
                  <div style={{ fontWeight: 950, color: UI.text }}>Driver</div>
                  <div style={{ marginTop: 4, fontSize: 15, color: UI.mut }}>
                    <b style={{ color: UI.text }}>{driverInfo.name}</b> • {driverInfo.car} • {driverInfo.plate}
                  </div>
                </div>
                {etaMin != null ? <Pill tone="green">ETA {etaMin} min</Pill> : null}
              </div>
            </div>
          ) : null}

          {/* surge */}
          <SectionTitle>Surge pricing</SectionTitle>
          <div style={{ marginTop: 8, display: "flex", gap: 8, flexWrap: "wrap" }}>
            {[1.0, 1.3, 1.6, 2.0].map((v) => (
              <button
                key={v}
                onClick={() => setSurge(v)}
                disabled={bookingLocked}
                style={{
                  padding: "10px 12px",
                  borderRadius: 999,
                  background: surge === v ? "rgba(247,201,72,0.18)" : UI.card,
                  border: `1px solid ${surge === v ? "rgba(247,201,72,0.35)" : UI.border}`,
                  color: UI.text,
                  cursor: bookingLocked ? "not-allowed" : "pointer",
                  opacity: bookingLocked ? 0.6 : 1,
                  fontWeight: 900,
                  fontSize: 12,
                }}
              >
                {v.toFixed(1)}x
              </button>
            ))}
          </div>

          {/* rides */}
          <SectionTitle>Choose a ride</SectionTitle>

          {!estimate ? (
            <div style={{ marginTop: 10, color: UI.faint, fontSize: 13 }}>
              {pickup && dropoff ? "Calculating…" : "Set pickup + drop-off to see prices."}
            </div>
          ) : (
            <div style={{ marginTop: 10, display: "grid", gap: 10 }}>
              {estimate.estimates.map((c) => {
                const active = selectedCar === c.id;
                return (
                  <button
                    key={c.id}
                    onClick={() => setSelectedCar(c.id)}
                    disabled={bookingLocked}
                    style={{
                      textAlign: "left",
                      background: active ? "rgba(42,124,255,0.18)" : UI.card,
                      border: `1px solid ${active ? "rgba(42,124,255,0.35)" : UI.border}`,
                      color: UI.text,
                      padding: 12,
                      borderRadius: 18,
                      cursor: bookingLocked ? "not-allowed" : "pointer",
                      opacity: bookingLocked ? 0.65 : 1,
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                      <div>
                        <div style={{ fontWeight: 950, fontSize: 17 }}>{c.name}</div>
                        <div style={{ fontSize: 12, color: UI.faint }}>Trip ETA ~ {c.etaMin} min</div>
                      </div>
                      <div style={{ fontWeight: 950, fontSize: 20 }}>{money(c.price)}</div>
                    </div>

                    {active && c.breakdown ? (
                      <div style={{ marginTop: 10, fontSize: 12, color: UI.faint, lineHeight: 1.45 }}>
                        Base {money(c.breakdown.baseFare)} • Dist {money(c.breakdown.distanceFare)} • Time {money(c.breakdown.timeFare)}
                        <br />
                        Surge {c.breakdown.surgeMultiplier.toFixed(1)}x (adds {money(c.breakdown.surgeAmount)})
                      </div>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}

          {/* request */}
          <div style={{ marginTop: 14 }}>
            <button
              onClick={requestRide}
              disabled={!estimate || !selectedCar || bookingLocked}
              style={{
                width: "100%",
                padding: 14,
                borderRadius: 18,
                border: `1px solid ${UI.border}`,
                background: !estimate || !selectedCar || bookingLocked ? "rgba(255,255,255,0.10)" : UI.green,
                color: !estimate || !selectedCar || bookingLocked ? UI.faint : "white",
                fontWeight: 950, fontSize: 17,
                cursor: !estimate || !selectedCar || bookingLocked ? "not-allowed" : "pointer",
              }}
            >
              {rideStatus === "SEARCHING"
                ? "Finding a driver…"
                : rideStatus === "MATCHED" || rideStatus === "DRIVER_ARRIVING"
                ? `Driver on the way ✅${etaMin != null ? ` • ${etaMin} min` : ""}`
                : rideStatus === "IN_PROGRESS"
                ? `On trip…${etaMin != null ? ` • ${etaMin} min` : ""}`
                : rideStatus === "COMPLETED"
                ? "Trip completed ✅ (saved to Trips)"
                : selectedQuote
                ? `Request ${selectedQuote.name} • ${money(selectedQuote.price)}`
                : "Request Ride"}
            </button>

            <div style={{ marginTop: 10, color: UI.faint, fontSize: 12 }}>
              Pro tip: drag the sheet up/down like Uber.
            </div>
          </div>
        </div>
      </div>

      {/* HISTORY DRAWER */}
      <div
        style={{
          position: "fixed",
          top: 0,
          right: 0,
          height: "100vh",
          width: historyOpen ? "360px" : "0px",
          overflow: "hidden",
          transition: "width 180ms ease",
          zIndex: 1300,
          background: "rgba(16,18,24,0.96)",
          borderLeft: historyOpen ? `1px solid ${UI.border}` : "none",
          boxShadow: historyOpen ? "-10px 0 30px rgba(0,0,0,0.35)" : "none",
          backdropFilter: "blur(10px)",
        }}
      >
        <div style={{ padding: 14, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
          <div style={{ color: UI.text, fontWeight: 950 }}>Trip History</div>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              onClick={clearHistory}
              style={{
                padding: "8px 10px",
                borderRadius: 12,
                background: "rgba(255,77,79,0.15)",
                border: "1px solid rgba(255,77,79,0.30)",
                color: UI.text,
                cursor: "pointer",
                fontWeight: 900,
                fontSize: 12,
              }}
            >
              Clear
            </button>
            <button
              onClick={() => setHistoryOpen(false)}
              style={{
                padding: "8px 10px",
                borderRadius: 12,
                background: "rgba(255,255,255,0.06)",
                border: `1px solid ${UI.border}`,
                color: UI.text,
                cursor: "pointer",
                fontWeight: 900,
                fontSize: 12,
              }}
            >
              Close
            </button>
          </div>
        </div>

        <div style={{ padding: 14, display: "grid", gap: 10 }}>
          {trips.length === 0 ? (
            <div style={{ color: UI.faint, fontSize: 13 }}>No trips yet. Complete a ride to generate a receipt.</div>
          ) : (
            trips.map((t) => (
              <div key={t.id} style={{ background: "rgba(255,255,255,0.06)", border: `1px solid ${UI.border}`, borderRadius: 16, padding: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
                  <div style={{ color: UI.text, fontWeight: 950 }}>{t.car}</div>
                  <div style={{ color: UI.text, fontWeight: 950 }}>{t.price != null ? money(t.price) : "—"}</div>
                </div>

                <div style={{ marginTop: 6, fontSize: 12, color: UI.faint }}>
                  {new Date(t.createdAt).toLocaleString()}
                </div>

                <div style={{ marginTop: 10, display: "grid", gap: 6, fontSize: 12, color: UI.mut }}>
                  <div>Surge: <b style={{ color: UI.text }}>{Number(t.surgeMultiplier || 1).toFixed(1)}x</b></div>
                  {t.distanceKm != null ? <div>Distance: <b style={{ color: UI.text }}>{t.distanceKm} km</b></div> : null}
                  {t.durationMin != null ? <div>Trip ETA: <b style={{ color: UI.text }}>{t.durationMin} min</b></div> : null}
                </div>

                {t.breakdown ? (
                  <div style={{ marginTop: 10, fontSize: 12, color: UI.faint, lineHeight: 1.5 }}>
                    Base {money(t.breakdown.baseFare)} • Dist {money(t.breakdown.distanceFare)} • Time {money(t.breakdown.timeFare)}
                    <br />
                    Surge add {money(t.breakdown.surgeAmount)}
                  </div>
                ) : null}

                <div style={{ marginTop: 10, color: UI.faint, fontSize: 12 }}>
                  ID: <b style={{ color: UI.text }}>{t.id}</b>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
