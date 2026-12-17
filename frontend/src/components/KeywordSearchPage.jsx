import { useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import { fetchEventDetail, searchReports } from "../api";
import { useAuth } from "../auth/AuthContext";
import BrandMark from "./BrandMark";
import EventDetailPanel from "./EventDetailPanel";
import MapPanel from "./MapPanel";

const EVENT_CLASSES = [
  ["", "All classes"],
  ["military_kinetic", "Military"],
  ["political", "Political"],
  ["cyber_information", "Cyber / information"],
  ["indicator_warning", "Indicator / warning"],
  ["economic", "Economic"],
  ["socio_cultural", "Socio-cultural"],
  ["other", "Other"]
];

function initialFilters() {
  const params = new URLSearchParams(window.location.search);
  return {
    query: params.get("q") || "",
    startDate: params.get("start_date") || "",
    endDate: params.get("end_date") || "",
    country: params.get("country") || "",
    admin1: params.get("admin1") || "",
    city: params.get("city") || "",
    eventClass: params.get("event_class") || "",
    actor: params.get("actor") || ""
  };
}

function useSearchTheme() {
  const [theme, setTheme] = useState(() => localStorage.getItem("intel_theme") || "dark");
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("intel_theme", theme);
  }, [theme]);
  return [theme, setTheme];
}

function formatDate(value) {
  if (!value) return "n/a";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(date);
}

function formatLocation(report) {
  return [report.city, report.state || report.admin1, report.country].filter(Boolean).join(", ") || "Unmapped";
}

function isWebUrl(value) {
  return /^https?:\/\//i.test(String(value || ""));
}

function HighlightedExcerpt({ text }) {
  const content = String(text || "");
  const sections = content.split("[[[H]]]");
  return (
    <p className="search-report-excerpt">
      {sections.map((section, index) => {
        const [highlighted, ...remaining] = section.split("[[[/H]]]");
        if (index === 0) return <span key={`plain-${index}`}>{section}</span>;
        return (
          <span key={`highlight-${index}`}>
            <mark>{highlighted}</mark>
            {remaining.join("[[[/H]]]")}
          </span>
        );
      })}
    </p>
  );
}

function Metric({ label, value, detail }) {
  return (
    <div className="search-metric">
      <span>{label}</span>
      <strong>{value ?? 0}</strong>
      <small>{detail}</small>
    </div>
  );
}

function SignalGroup({ title, rows }) {
  const maximum = Math.max(1, ...(rows || []).map((row) => Number(row.count || 0)));
  return (
    <div className="search-signal-group">
      <h3>{title}</h3>
      {(rows || []).slice(0, 6).map((row) => (
        <div className="search-signal-row" key={`${title}-${row.name}`}>
          <div>
            <span>{row.name}</span>
            <strong className="mono">{row.count}</strong>
          </div>
          <span className="search-signal-track">
            <span style={{ width: `${Math.max(5, (Number(row.count) / maximum) * 100)}%` }} />
          </span>
        </div>
      ))}
      {!rows?.length && <p className="empty-note">No matching signals.</p>}
    </div>
  );
}

export default function KeywordSearchPage() {
  const auth = useAuth();
  const [theme, setTheme] = useSearchTheme();
  const [filters, setFilters] = useState(initialFilters);
  const [request, setRequest] = useState(() => {
    const initial = initialFilters();
    return initial.query.trim() ? { ...initial, offset: 0 } : null;
  });
  const [data, setData] = useState(null);
  const [selectedEventId, setSelectedEventId] = useState(null);
  const [eventDetail, setEventDetail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const pageSize = 50;

  useEffect(() => {
    if (!request?.query?.trim()) return undefined;
    let canceled = false;
    setLoading(true);
    setError("");
    searchReports({ ...request, limit: pageSize })
      .then((payload) => {
        if (canceled) return;
        setData(payload);
        const features = payload.events?.features || [];
        if (selectedEventId && !features.some((feature) => Number(feature.properties.id) === Number(selectedEventId))) {
          setSelectedEventId(null);
          setEventDetail(null);
        }
      })
      .catch((searchError) => {
        if (!canceled) {
          setError(searchError.message || "Keyword search failed.");
          setData(null);
        }
      })
      .finally(() => {
        if (!canceled) setLoading(false);
      });

    const url = new URL(window.location.href);
    const parameterMap = {
      q: request.query,
      start_date: request.startDate,
      end_date: request.endDate,
      country: request.country,
      admin1: request.admin1,
      city: request.city,
      event_class: request.eventClass,
      actor: request.actor
    };
    Object.entries(parameterMap).forEach(([key, value]) => {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    });
    window.history.replaceState({}, "", url);

    return () => {
      canceled = true;
    };
  }, [request]);

  useEffect(() => {
    if (!selectedEventId) {
      setEventDetail(null);
      return undefined;
    }
    let canceled = false;
    fetchEventDetail(selectedEventId)
      .then((payload) => {
        if (!canceled) setEventDetail(payload);
      })
      .catch(() => {
        if (!canceled) setEventDetail(null);
      });
    return () => {
      canceled = true;
    };
  }, [selectedEventId]);

  const eventFeatures = data?.events?.features || [];
  const mappedFeatures = useMemo(
    () => eventFeatures.filter((feature) => feature.geometry?.coordinates?.length === 2),
    [eventFeatures]
  );
  const summary = data?.summary || {};
  const signals = data?.signals || {};
  const pagination = data?.pagination || { offset: 0, limit: pageSize, total: 0 };
  const currentPage = Math.floor(Number(pagination.offset || 0) / pageSize) + 1;
  const pageCount = Math.max(1, Math.ceil(Number(pagination.total || 0) / pageSize));

  const submitSearch = (event) => {
    event.preventDefault();
    if (!filters.query.trim()) {
      setError("Enter a keyword or phrase.");
      return;
    }
    setRequest({ ...filters, query: filters.query.trim(), offset: 0 });
  };

  const movePage = (nextOffset) => {
    setRequest((current) => ({ ...current, offset: nextOffset }));
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const refreshSelectedEvent = async () => {
    if (!selectedEventId) return;
    setEventDetail(await fetchEventDetail(selectedEventId));
  };

  return (
    <div className="app-shell search-shell">
      <header className="campaign-header search-header">
        <div className="brand-lockup">
          <BrandMark />
          <div>
            <span className="eyebrow">Intelligence retrieval</span>
            <h1>Keyword Search</h1>
          </div>
        </div>
        <div className="search-header-actions">
          <button className="ghost-button" type="button" onClick={() => { window.location.href = "/"; }}>Dashboard</button>
          <button className="ghost-button" type="button" onClick={() => { window.location.href = "/location"; }}>Locations</button>
          {(auth.user?.role === "admin" || auth.user?.role === "analyst") && (
            <button className="ghost-button" type="button" onClick={() => { window.location.href = "/campaign"; }}>Campaigns</button>
          )}
          <button className="theme-toggle" type="button" onClick={() => setTheme((current) => current === "dark" ? "light" : "dark")}>
            {theme === "dark" ? "Light" : "Dark"}
          </button>
          <button className="ghost-button" type="button" onClick={auth.logout}>Logout</button>
        </div>
      </header>

      <form className="panel search-toolbar" onSubmit={submitSearch}>
        <label className="search-query-field">
          Keyword or phrase
          <input
            autoFocus
            type="search"
            placeholder="IED, drone, checkpoint..."
            value={filters.query}
            onChange={(event) => setFilters((current) => ({ ...current, query: event.target.value }))}
          />
        </label>
        <label>
          From
          <input type="date" value={filters.startDate} onChange={(event) => setFilters((current) => ({ ...current, startDate: event.target.value }))} />
        </label>
        <label>
          To
          <input type="date" value={filters.endDate} onChange={(event) => setFilters((current) => ({ ...current, endDate: event.target.value }))} />
        </label>
        <label>
          Country
          <input value={filters.country} onChange={(event) => setFilters((current) => ({ ...current, country: event.target.value }))} />
        </label>
        <label>
          Admin1
          <input value={filters.admin1} onChange={(event) => setFilters((current) => ({ ...current, admin1: event.target.value }))} />
        </label>
        <label>
          City
          <input value={filters.city} onChange={(event) => setFilters((current) => ({ ...current, city: event.target.value }))} />
        </label>
        <label>
          Event class
          <select value={filters.eventClass} onChange={(event) => setFilters((current) => ({ ...current, eventClass: event.target.value }))}>
            {EVENT_CLASSES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label>
          Actor
          <input value={filters.actor} onChange={(event) => setFilters((current) => ({ ...current, actor: event.target.value }))} />
        </label>
        <button className="primary search-submit" type="submit" disabled={loading}>
          {loading ? "Searching..." : "Search"}
        </button>
      </form>

      {error && <div className="error-banner">{error}</div>}

      {!data && !loading && !error && (
        <section className="panel search-empty-state">
          <strong>Search intelligence reports</strong>
          <span className="mono">full text · aliases · mapped events</span>
        </section>
      )}

      {data && (
        <>
          <section className="search-context-row">
            <div>
              <span className="eyebrow">Active term</span>
              <strong>{data.query.canonical_term}</strong>
            </div>
            <div className="search-alias-list">
              {(data.query.expanded_terms || []).map((term) => <span key={term}>{term}</span>)}
            </div>
          </section>

          <section className="search-metric-grid">
            <Metric label="Reports" value={summary.report_count} detail="matching sources" />
            <Metric label="Events" value={summary.event_count} detail="distinct occurrences" />
            <Metric label="Mapped" value={summary.mapped_event_count} detail="geo-tagged events" />
            <Metric label="Locations" value={summary.location_count} detail="reported areas" />
            <Metric label="Unmapped" value={summary.unmapped_report_count} detail="reports without event geometry" />
            <Metric label="Severity" value={summary.average_severity ?? "n/a"} detail={`maximum ${summary.max_severity ?? "n/a"}`} />
          </section>

          <main className="search-grid">
            <MapPanel
              events={eventFeatures}
              selectedEventId={selectedEventId}
              onSelectEvent={setSelectedEventId}
              onViewLocation={(eventId) => { window.location.href = `/location?event=${eventId}`; }}
              title={`Keyword Geography · ${data.query.canonical_term}`}
            />

            <section className="panel search-analysis-panel">
              <header className="panel-title-row">
                <h2>Analytical Picture</h2>
                <span className="mono">{formatDate(summary.earliest_at)} → {formatDate(summary.latest_at)}</span>
              </header>
              <div className="search-trend-chart">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={data.daily_counts || []} margin={{ top: 8, right: 8, left: -20, bottom: 0 }}>
                    <defs>
                      <linearGradient id="keywordReports" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#5aa7ff" stopOpacity={0.4} />
                        <stop offset="95%" stopColor="#5aa7ff" stopOpacity={0.03} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid stroke="rgba(120, 150, 180, 0.16)" vertical={false} />
                    <XAxis dataKey="date" tick={{ fontSize: 12, fill: "var(--muted)" }} minTickGap={24} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: "var(--muted)" }} />
                    <Tooltip contentStyle={{ background: "var(--panel-strong)", border: "1px solid var(--control-border)", borderRadius: 8 }} />
                    <Legend wrapperStyle={{ fontSize: 13 }} />
                    <Area type="monotone" dataKey="report_count" name="Reports" stroke="#5aa7ff" fill="url(#keywordReports)" />
                    <Area type="monotone" dataKey="event_count" name="Events" stroke="#4de0c4" fill="transparent" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
              <div className="search-signal-columns">
                <SignalGroup title="Locations" rows={signals.locations} />
                <SignalGroup title="Actors" rows={signals.actors} />
                <SignalGroup title="Event Classes" rows={signals.event_classes} />
                <SignalGroup title="Weapons" rows={signals.weapons} />
                <SignalGroup title="Campaigns" rows={signals.campaigns} />
              </div>
            </section>

            <section className="panel search-results-panel">
              <header className="panel-title-row">
                <h2>Matching Reports</h2>
                <span className="mono">{pagination.total} results · page {currentPage}/{pageCount}</span>
              </header>
              <div className="search-report-list">
                {(data.reports || []).map((report) => (
                  <article
                    key={report.source_id}
                    className={Number(report.event_id) === Number(selectedEventId) ? "selected" : ""}
                  >
                    <div className="search-report-topline">
                      <div>
                        <strong>{report.source_handle || `Source #${report.source_id}`}</strong>
                        <span className="mono">rating {report.source_rating || "n/a"} · tier {report.source_tier || "n/a"}</span>
                      </div>
                      <span className="mono">{formatDate(report.analytical_time)}</span>
                    </div>
                    <HighlightedExcerpt text={report.headline} />
                    <div className="search-report-context">
                      <span>{formatLocation(report)}</span>
                      <span>{report.event_class || "No classified event"}</span>
                      <span>{report.time_basis?.replaceAll("_", " ")}</span>
                      {report.campaign_names?.map((campaign) => <span key={campaign}>{campaign}</span>)}
                    </div>
                    <details>
                      <summary>Report text</summary>
                      <p>{report.report_text || "No report text retained."}</p>
                    </details>
                    <div className="search-report-actions">
                      {report.event_id && (
                        <button type="button" onClick={() => setSelectedEventId(report.event_id)}>
                          Open event #{report.event_id}
                        </button>
                      )}
                      {isWebUrl(report.source_url) && <a href={report.source_url} target="_blank" rel="noreferrer">Open source</a>}
                    </div>
                  </article>
                ))}
                {!data.reports?.length && <p className="empty-note">No reports match the current search and filters.</p>}
              </div>
              <div className="search-pagination">
                <button
                  className="ghost-button"
                  type="button"
                  disabled={pagination.offset <= 0}
                  onClick={() => movePage(Math.max(0, pagination.offset - pageSize))}
                >
                  Previous
                </button>
                <span className="mono">Page {currentPage} of {pageCount}</span>
                <button
                  className="ghost-button"
                  type="button"
                  disabled={pagination.offset + pageSize >= pagination.total}
                  onClick={() => movePage(pagination.offset + pageSize)}
                >
                  Next
                </button>
              </div>
            </section>

            <section className="search-detail-section">
              <EventDetailPanel eventDetail={eventDetail} onEventUpdated={refreshSelectedEvent} />
            </section>
          </main>
        </>
      )}
    </div>
  );
}
