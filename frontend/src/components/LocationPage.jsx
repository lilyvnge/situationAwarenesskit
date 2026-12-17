import { useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import { fetchEventDetail, fetchLocationAnalysis, fetchLocations } from "../api";
import { useAuth } from "../auth/AuthContext";
import BrandMark from "./BrandMark";
import EventDetailPanel from "./EventDetailPanel";
import MapPanel from "./MapPanel";

function locationKey(location) {
  return [location?.scope, location?.name, location?.admin1, location?.country]
    .map((value) => String(value || "").toLowerCase())
    .join("|");
}

function formatDate(value) {
  if (!value) return "n/a";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function formatLocation(location) {
  if (!location) return "Location";
  const parts = location.scope === "city"
    ? [location.name, location.admin1, location.country]
    : [location.name, location.country];
  return [...new Set(parts.filter(Boolean))].join(", ");
}

function useLocationTheme() {
  const [theme, setTheme] = useState(() => localStorage.getItem("intel_theme") || "dark");
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("intel_theme", theme);
  }, [theme]);
  return [theme, setTheme];
}

function Metric({ label, value, detail }) {
  return (
    <div className="location-metric">
      <span>{label}</span>
      <strong>{value ?? "n/a"}</strong>
      {detail && <small>{detail}</small>}
    </div>
  );
}

function SignalList({ title, rows, empty = "No recurring signals." }) {
  const maxCount = Math.max(1, ...(rows || []).map((row) => Number(row.count || 0)));
  return (
    <div className="location-signal-group">
      <h3>{title}</h3>
      {(rows || []).slice(0, 8).map((row) => (
        <div className="location-signal-row" key={`${title}-${row.name}`}>
          <div>
            <strong>{row.name}</strong>
            <span className="mono">{row.count}</span>
          </div>
          <span className="location-signal-track">
            <span style={{ width: `${Math.max(6, (Number(row.count) / maxCount) * 100)}%` }} />
          </span>
        </div>
      ))}
      {!rows?.length && <p className="empty-note">{empty}</p>}
    </div>
  );
}

export default function LocationPage() {
  const auth = useAuth();
  const [theme, setTheme] = useLocationTheme();
  const initialEventId = Number(new URLSearchParams(window.location.search).get("event")) || null;
  const [lookbackDays, setLookbackDays] = useState(30);
  const [locations, setLocations] = useState([]);
  const [selectedLocation, setSelectedLocation] = useState(null);
  const [analysis, setAnalysis] = useState(null);
  const [selectedEventId, setSelectedEventId] = useState(initialEventId);
  const [eventDetail, setEventDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let canceled = false;
    setLoading(true);
    setError("");
    Promise.all([
      fetchLocations({ lookbackDays, limit: 500 }),
      initialEventId ? fetchEventDetail(initialEventId).catch(() => null) : Promise.resolve(null)
    ])
      .then(([rows, initialEvent]) => {
        if (canceled) return;
        setLocations(rows);
        const current = rows.find((row) => locationKey(row) === locationKey(selectedLocation));
        const eventScope = initialEvent?.city ? "city" : "admin1";
        const eventName = initialEvent?.city || initialEvent?.state || initialEvent?.admin1;
        const fromEvent = eventName
          ? rows.find((row) => (
              row.scope === eventScope
              && String(row.name).toLowerCase() === String(eventName).toLowerCase()
              && (!initialEvent.country || String(row.country || "").toLowerCase() === String(initialEvent.country).toLowerCase())
            ))
          : null;
        setSelectedLocation(current || fromEvent || rows[0] || null);
      })
      .catch((err) => {
        if (!canceled) setError(err.message || "Failed to load location profiles.");
      })
      .finally(() => {
        if (!canceled) setLoading(false);
      });
    return () => {
      canceled = true;
    };
  }, [lookbackDays]);

  useEffect(() => {
    if (!selectedLocation) return;
    let canceled = false;
    setLoading(true);
    setError("");
    fetchLocationAnalysis({ ...selectedLocation, lookbackDays })
      .then((payload) => {
        if (canceled) return;
        setAnalysis(payload);
        const eventIds = new Set((payload.events?.features || []).map((feature) => Number(feature.properties.id)));
        if (!selectedEventId || !eventIds.has(Number(selectedEventId))) {
          setSelectedEventId(payload.events?.features?.[0]?.properties?.id || null);
        }
        const url = new URL(window.location.href);
        url.searchParams.delete("event");
        url.searchParams.set("scope", selectedLocation.scope);
        url.searchParams.set("name", selectedLocation.name);
        window.history.replaceState({}, "", url);
      })
      .catch((err) => {
        if (!canceled) {
          setAnalysis(null);
          setError(err.message || "Failed to analyze this location.");
        }
      })
      .finally(() => {
        if (!canceled) setLoading(false);
      });
    return () => {
      canceled = true;
    };
  }, [selectedLocation, lookbackDays]);

  useEffect(() => {
    if (!selectedEventId) {
      setEventDetail(null);
      return;
    }
    let canceled = false;
    fetchEventDetail(selectedEventId)
      .then((detail) => {
        if (!canceled) setEventDetail(detail);
      })
      .catch(() => {
        if (!canceled) setEventDetail(null);
      });
    return () => {
      canceled = true;
    };
  }, [selectedEventId]);

  const eventFeatures = analysis?.events?.features || [];
  const selectedKey = locationKey(selectedLocation);
  const intelligenceGaps = useMemo(() => {
    const counts = new Map();
    eventFeatures.forEach((feature) => {
      (feature.properties.intelligence_gaps || []).forEach((gap) => {
        counts.set(gap, (counts.get(gap) || 0) + 1);
      });
    });
    return [...counts.entries()].sort((left, right) => right[1] - left[1]).slice(0, 8);
  }, [eventFeatures]);

  const refreshSelectedEvent = async () => {
    if (!selectedEventId) return;
    setEventDetail(await fetchEventDetail(selectedEventId));
  };

  return (
    <div className="app-shell location-shell">
      <header className="campaign-header location-header">
        <div className="brand-lockup">
          <BrandMark />
          <div>
            <span className="login-kicker">Location Intelligence</span>
            <h1>{formatLocation(selectedLocation)}</h1>
            <p>Recurring activity, source reporting, link context, and a transparent short-range outlook.</p>
          </div>
        </div>
        <div className="control-account">
          <div className="account-copy">
            <span className={`role-pill role-${auth.user?.role || "viewer"}`}>{auth.user?.role || "viewer"}</span>
            <span className="mono">{auth.user?.username}</span>
          </div>
          <button className="theme-toggle" type="button" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
            {theme === "dark" ? "Light" : "Dark"}
          </button>
          <button className="ghost-button" type="button" onClick={() => { window.location.href = "/search"; }}>Search</button>
          <button className="ghost-button" type="button" onClick={() => { window.location.href = "/"; }}>Dashboard</button>
          <button className="ghost-button" type="button" onClick={auth.logout}>Logout</button>
        </div>
      </header>

      <section className="panel location-toolbar">
        <label>
          Location
          <select
            value={selectedKey}
            onChange={(event) => setSelectedLocation(locations.find((row) => locationKey(row) === event.target.value) || null)}
          >
            {locations.map((location) => (
              <option key={locationKey(location)} value={locationKey(location)}>
                {location.scope === "city" ? "City" : "Admin1"} · {formatLocation(location)} · {location.event_count} events
              </option>
            ))}
          </select>
        </label>
        <label>
          Analysis Window
          <select value={lookbackDays} onChange={(event) => setLookbackDays(Number(event.target.value))}>
            <option value={30}>30 days</option>
            <option value={60}>60 days</option>
            <option value={90}>90 days</option>
            <option value={180}>180 days</option>
          </select>
        </label>
        <div className="location-toolbar-status mono">
          {loading ? "Updating location model..." : `${locations.length} location profiles`}
        </div>
      </section>

      {error && <div className="error-banner">{error}</div>}

      {analysis && (
        <main className="location-grid">
          <MapPanel
            events={eventFeatures}
            selectedEventId={selectedEventId}
            onSelectEvent={setSelectedEventId}
            title={`${formatLocation(selectedLocation)} Activity`}
          />

          <section className="panel location-overview-panel">
            <header className="panel-title-row">
              <h2>Operational Indicators</h2>
              <span className={`location-risk location-risk-${analysis.outlook.risk_level}`}>{analysis.outlook.risk_level}</span>
            </header>
            <div className="location-metric-grid">
              <Metric label="Events" value={analysis.summary.event_count} detail={`${analysis.summary.report_count} reports`} />
              <Metric label="Last 7 days" value={analysis.summary.recent_7d_count} detail={`${analysis.summary.trend_percent >= 0 ? "+" : ""}${analysis.summary.trend_percent}% trend`} />
              <Metric label="Severity" value={analysis.summary.average_severity ? `${analysis.summary.average_severity}/5` : "n/a"} detail={`max ${analysis.summary.max_severity || "n/a"}`} />
              <Metric label="Campaigns" value={analysis.summary.campaign_count} detail={`${analysis.summary.confirmed_links} confirmed links`} />
            </div>
            <div className="location-outlook">
              <div className="location-outlook-heading">
                <div>
                  <span>7-day outlook</span>
                  <strong>{analysis.outlook.projected_range.join("-")} events</strong>
                </div>
                <strong className="mono">risk {analysis.outlook.risk_score}/100</strong>
              </div>
              <div className="location-risk-track"><span style={{ width: `${analysis.outlook.risk_score}%` }} /></div>
              <dl>
                <div><dt>Likely class</dt><dd>{analysis.outlook.likely_event_class}</dd></div>
                <div><dt>Pattern share</dt><dd>{Math.round(analysis.outlook.likely_event_class_share * 100)}%</dd></div>
                <div><dt>Confidence</dt><dd>{analysis.outlook.confidence}</dd></div>
              </dl>
              <p>{analysis.outlook.method} This is an analytical indicator, not a deterministic prediction.</p>
            </div>
            <SignalList title="Event Classes" rows={analysis.class_breakdown} />
          </section>

          <section className="panel location-trend-panel">
            <header className="panel-title-row">
              <h2>Activity Trend</h2>
              <span className="mono">event occurrence time</span>
            </header>
            <div className="location-trend-chart">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={analysis.daily_counts} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                  <defs>
                    <linearGradient id="locationActivity" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#2b8cff" stopOpacity={0.42} />
                      <stop offset="95%" stopColor="#1dd1a1" stopOpacity={0.04} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="rgba(120, 150, 180, 0.15)" vertical={false} />
                  <XAxis dataKey="date" tick={{ fontSize: 12, fill: "#91a8bd" }} minTickGap={24} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: "#91a8bd" }} />
                  <Tooltip contentStyle={{ background: "#0d1a29", border: "1px solid #294159", borderRadius: 8 }} />
                  <Area type="monotone" dataKey="count" stroke="#5aa7ff" strokeWidth={2} fill="url(#locationActivity)" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="panel location-signals-panel">
            <header className="panel-title-row"><h2>Recurring Signals</h2></header>
            <div className="location-signal-columns">
              <SignalList title="Actors" rows={analysis.actor_breakdown} />
              <SignalList title="Specific Weapons" rows={analysis.weapon_breakdown} />
            </div>
            <div className="location-gap-list">
              <h3>Priority Intelligence Gaps</h3>
              {intelligenceGaps.map(([gap, count]) => <span key={gap}>{gap} <strong>{count}</strong></span>)}
              {!intelligenceGaps.length && <p className="empty-note">No structured intelligence gaps recorded.</p>}
            </div>
          </section>

          <section className="panel location-events-panel">
            <header className="panel-title-row">
              <h2>Location Events</h2>
              <span className="mono">{eventFeatures.length} events</span>
            </header>
            <div className="location-event-list">
              {eventFeatures.map((feature) => {
                const event = feature.properties;
                return (
                  <button
                    key={event.id}
                    type="button"
                    className={Number(event.id) === Number(selectedEventId) ? "active" : ""}
                    onClick={() => setSelectedEventId(event.id)}
                  >
                    <span className="mono">#{event.id} · {formatDate(event.started_at || event.created_at)}</span>
                    <strong>{event.event_class} · severity {event.severity || "n/a"}</strong>
                    <small>{event.description || "No event description."}</small>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="panel location-reports-panel">
            <header className="panel-title-row">
              <h2>Intelligence Reports</h2>
              <span className="mono">{analysis.reports.length} sources</span>
            </header>
            <div className="location-report-list">
              {analysis.reports.map((report) => (
                <details key={`${report.id}-${report.event_id}`}>
                  <summary>
                    <span>
                      <strong>{report.source_handle || `Source #${report.id}`}</strong>
                      <small>Event #{report.event_id} · rating {report.source_rating || "n/a"} · tier {report.source_tier || "n/a"}</small>
                    </span>
                    <span className="mono">{formatDate(report.posted_at || report.ingested_at)}</span>
                  </summary>
                  <p>{report.text || "No report text retained."}</p>
                  <div className="location-report-actions">
                    <button type="button" onClick={() => setSelectedEventId(report.event_id)}>Open event</button>
                    {report.source_url && <a href={report.source_url} target="_blank" rel="noreferrer">Open source</a>}
                  </div>
                </details>
              ))}
            </div>
          </section>

          <section className="location-detail-section">
            <EventDetailPanel eventDetail={eventDetail} onEventUpdated={refreshSelectedEvent} />
          </section>
        </main>
      )}
    </div>
  );
}
