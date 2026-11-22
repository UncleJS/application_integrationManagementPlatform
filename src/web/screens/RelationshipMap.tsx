// SPDX-License-Identifier: CC-BY-NC-SA-4.0
// Copyright (C) 2026 Jaco Steyn
// Map tab: the project's records and the links between them, drawn as a
// Mermaid flowchart from GET /projects/:id/relationship-map. Clicking a node
// highlights its direct links and neighbours (kept while you scroll);
// Ctrl/Cmd+click opens the record. Hover previews the highlight.
// Mermaid is loaded on demand.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, errorMessage, isAbortError } from "../api.ts";
import { Button, Card, CardBody, CardHeader, Empty, ErrorBox, Loading, Pill, ScreenHeader } from "../components/ui.tsx";
import { Tabs } from "../components/Tabs.tsx";

type NodeType =
  | "system" | "endpoint" | "connection" | "data_mapping" | "flow" | "system_of_record"
  | "credential_location" | "firewall_rule" | "path_intermediary" | "person"
  | "functional_req" | "non_functional_req" | "business_rule";

interface MapNode { key: string; type: NodeType; id: number; stableId: string | null; label: string; tab: string }
interface MapEdge { from: string; to: string; label: string }
interface MapData { nodes: MapNode[]; edges: MapEdge[] }

type GroupKey = "people" | "systems" | "connections" | "infra" | "mappings" | "flows";

const GROUPS: { key: GroupKey; label: string; types: NodeType[] }[] = [
  { key: "people", label: "People", types: ["person"] },
  { key: "systems", label: "Systems & endpoints", types: ["system", "endpoint", "system_of_record"] },
  { key: "connections", label: "Connections", types: ["connection"] },
  { key: "infra", label: "Infrastructure", types: ["credential_location", "firewall_rule", "path_intermediary"] },
  { key: "mappings", label: "Mappings", types: ["data_mapping"] },
  { key: "flows", label: "Flows", types: ["flow"] },
];
const REQ_TYPES: NodeType[] = ["functional_req", "non_functional_req", "business_rule"];

// Mermaid node shape per type: [open, close].
const SHAPE: Partial<Record<NodeType, [string, string]>> = {
  system: ["[[", "]]"],
  endpoint: ["([", "])"],
  system_of_record: ["[(", ")]"],
  connection: ["{{", "}}"],
  data_mapping: ["[/", "/]"],
  flow: ["[", "]"],
  credential_location: [">", "]"],
  firewall_rule: ["[\\", "\\]"],
  path_intermediary: ["(", ")"],
  person: ["((", "))"],
};

const LEGEND: [string, string][] = [
  ["System", "double-edged box"], ["Endpoint", "stadium"], ["SoR entry", "cylinder"],
  ["Connection", "hexagon"], ["Mapping", "parallelogram"], ["Flow", "box"],
  ["Credential", "flag"], ["Firewall rule", "trapezoid"], ["Path intermediary", "rounded box"], ["Person", "circle"],
];

// Mermaid text escaping: entity codes for anything that would end a quoted label.
function esc(s: string): string {
  return s.replace(/"/g, "#quot;").replace(/</g, "#lt;").replace(/>/g, "#gt;").replace(/\|/g, "#124;")
    .replace(/[\r\n]+/g, " ");
}

interface Diagram {
  text: string;
  byMermaidId: Map<string, MapNode>;
  neighbours: Map<string, Set<string>>;   // Mermaid node id -> directly linked node ids
}

function buildDiagram(data: MapData, hidden: Set<GroupKey>): Diagram {
  const visibleTypes = new Set<NodeType>(GROUPS.filter((g) => !hidden.has(g.key)).flatMap((g) => g.types));
  const nodes = data.nodes.filter((n) => visibleTypes.has(n.type));
  const idOf = new Map<string, string>();
  const byMermaidId = new Map<string, MapNode>();
  nodes.forEach((n, i) => { const id = `N${i}`; idOf.set(n.key, id); byMermaidId.set(id, n); });

  const lines = ["flowchart LR"];
  for (const g of GROUPS) {
    const members = nodes.filter((n) => g.types.includes(n.type));
    if (members.length === 0) continue;
    lines.push(`  subgraph G_${g.key}["${esc(g.label)}"]`);
    for (const n of members) {
      const [o, c] = SHAPE[n.type] ?? ["[", "]"];
      const label = n.stableId ? `${esc(n.stableId)}<br/>${esc(n.label)}` : esc(n.label);
      lines.push(`    ${idOf.get(n.key)}${o}"${label}"${c}`);
    }
    lines.push("  end");
  }
  const neighbours = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (!neighbours.has(a)) neighbours.set(a, new Set());
    neighbours.get(a)!.add(b);
  };
  for (const e of data.edges) {
    const a = idOf.get(e.from); const b = idOf.get(e.to);
    if (!a || !b) continue;
    link(a, b); link(b, a);
    lines.push(e.label ? `  ${a} -->|"${esc(e.label)}"| ${b}` : `  ${a} --> ${b}`);
  }
  return { text: lines.join("\n"), byMermaidId, neighbours };
}

function currentTheme(): "dark" | "default" {
  return document.documentElement.getAttribute("data-theme") === "light" ? "default" : "dark";
}

let renderSeq = 0;

// Mermaid 11 tags edge paths and edge labels with data-id="L_<from>_<to>_<n>".
const EDGE_ID = /L_(N\d+)_(N\d+)_\d+/;
const NODE_ID = /flowchart-(N\d+)-\d+$/;

// One-hop highlight: the node, its neighbours and the edges between them;
// the svg's relmap-hover class fades everything not marked relmap-hot.
function highlight(svg: SVGSVGElement, d: Diagram, nodeId: string | null) {
  svg.querySelectorAll(".relmap-hot").forEach((el) => el.classList.remove("relmap-hot"));
  svg.classList.toggle("relmap-hover", nodeId != null);
  if (nodeId == null) return;
  const near = new Set([nodeId, ...(d.neighbours.get(nodeId) ?? [])]);
  svg.querySelectorAll<SVGGElement>("g.node").forEach((g) => {
    const m = NODE_ID.exec(g.id);
    if (m && near.has(m[1]!)) g.classList.add("relmap-hot");
  });
  svg.querySelectorAll<SVGElement>("[data-id]").forEach((el) => {
    const m = EDGE_ID.exec(el.getAttribute("data-id") ?? "");
    if (!m || (m[1] !== nodeId && m[2] !== nodeId)) return;
    el.classList.add("relmap-hot");
    el.closest(".edgeLabel")?.classList.add("relmap-hot");
  });
}

export function RelationshipMap(): JSX.Element {
  const { projectId } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<MapData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [renderErr, setRenderErr] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Set<GroupKey>>(new Set());
  const [theme, setTheme] = useState(currentTheme);
  const [rendering, setRendering] = useState(false);
  const hostRef = useRef<HTMLDivElement | null>(null);
  // Selected record, by node key (Mermaid ids change when groups are toggled).
  const selectedKey = useRef<string | null>(null);
  // Re-applies the current selection; set by the render effect.
  const reapply = useRef<() => void>(() => {});

  useEffect(() => {
    const ac = new AbortController();
    setData(null); setErr(null);
    api.get<MapData>(`/api/v1/projects/${projectId}/relationship-map`, { signal: ac.signal })
      .then((r) => { if (!ac.signal.aborted) setData(r); })
      .catch((e) => { if (!ac.signal.aborted && !isAbortError(e)) setErr(errorMessage(e)); });
    return () => ac.abort();
  }, [projectId]);

  // Follow the header theme toggle.
  useEffect(() => {
    const mo = new MutationObserver(() => setTheme(currentTheme()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);

  const graphNodes = useMemo(() => data?.nodes.filter((n) => !REQ_TYPES.includes(n.type)) ?? [], [data]);
  const reqs = useMemo(() => data?.nodes.filter((n) => REQ_TYPES.includes(n.type)) ?? [], [data]);
  const allHidden = hidden.size === GROUPS.length;
  const diagram = useMemo(
    () => (data && graphNodes.length > 0 && !allHidden ? buildDiagram(data, hidden) : null),
    [data, graphNodes, hidden, allHidden]);

  useEffect(() => {
    const host = hostRef.current;
    if (!diagram || !host) return;
    let cancelled = false;
    setRendering(true); setRenderErr(null);
    (async () => {
      try {
        const mermaid = (await import("mermaid")).default;
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme, flowchart: { useMaxWidth: false } });
        const { svg } = await mermaid.render(`relmap-${++renderSeq}`, diagram.text);
        if (cancelled) return;
        host.innerHTML = svg;
        const svgEl = host.querySelector("svg");
        const idOfKey = new Map([...diagram.byMermaidId].map(([mid, n]) => [n.key, mid]));
        if (selectedKey.current && !idOfKey.has(selectedKey.current)) selectedKey.current = null;
        const show = (mid: string | null) => { if (svgEl) highlight(svgEl, diagram, mid); };
        const showSelected = () => show(selectedKey.current ? idOfKey.get(selectedKey.current)! : null);
        reapply.current = showSelected;
        showSelected();
        // Node <g> ids look like "<svgId>-flowchart-N12-0" or "flowchart-N12-0".
        host.querySelectorAll<SVGGElement>("g.node").forEach((g) => {
          const m = NODE_ID.exec(g.id);
          const node = m ? diagram.byMermaidId.get(m[1]!) : undefined;
          if (!node) return;
          const mid = m![1]!;
          g.setAttribute("role", "button");
          g.setAttribute("tabindex", "0");
          g.setAttribute("aria-label",
            `${node.stableId ?? ""} ${node.label} — Enter to highlight, Ctrl+Enter to open`.trim());
          const go = () => navigate(`/projects/${projectId}/${node.tab}`);
          // Plain click / Enter toggles the sticky highlight; Ctrl/Cmd opens.
          const toggleSelect = () => {
            selectedKey.current = selectedKey.current === node.key ? null : node.key;
            showSelected();
          };
          g.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (ev.ctrlKey || ev.metaKey) go(); else toggleSelect();
          });
          g.addEventListener("keydown", (ev) => {
            if (ev.key !== "Enter" && ev.key !== " ") return;
            ev.preventDefault();
            if (ev.ctrlKey || ev.metaKey) go(); else toggleSelect();
          });
          // Hover/focus only previews while nothing is selected.
          const preview = () => { if (!selectedKey.current) show(mid); };
          g.addEventListener("mouseenter", preview); g.addEventListener("focus", preview);
          g.addEventListener("mouseleave", showSelected); g.addEventListener("blur", showSelected);
        });
      } catch (e) {
        if (!cancelled) setRenderErr(errorMessage(e));
      } finally {
        if (!cancelled) setRendering(false);
      }
    })();
    return () => { cancelled = true; };
  }, [diagram, theme, navigate, projectId]);

  // With every group hidden there is nothing to draw; clear the old svg.
  useEffect(() => { if (allHidden && hostRef.current) hostRef.current.innerHTML = ""; }, [allHidden]);

  const counts = useMemo(() => {
    const c = new Map<GroupKey, number>();
    for (const g of GROUPS) c.set(g.key, graphNodes.filter((n) => g.types.includes(n.type)).length);
    return c;
  }, [graphNodes]);

  function toggle(k: GroupKey) {
    setHidden((h) => { const n = new Set(h); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  }

  return (
    <div className="w-full space-y-4">
      <ScreenHeader title="Relationship map" description="Every active record in this project and how they link." />
      {err && <ErrorBox>{err}</ErrorBox>}
      {data == null ? (err ? null : <Loading />) : (
        // keepMounted: the map svg is drawn into hostRef imperatively and must survive a tab switch.
        <Tabs ariaLabel="Map sections" keepMounted tabs={[
          { key: "map", label: "Map", content: graphNodes.length === 0 ? (
              <Empty>Nothing to map yet — add systems first.</Empty>
            ) : (
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm font-normal">
                    <span className="font-semibold">Show:</span>
                    {GROUPS.map((g) => (
                      <label key={g.key} className="inline-flex items-center gap-1">
                        <input type="checkbox" checked={!hidden.has(g.key)} onChange={() => toggle(g.key)} />
                        {g.label} ({counts.get(g.key) ?? 0})
                      </label>
                    ))}
                    <span className="inline-flex gap-1">
                      <Button variant="secondary" disabled={hidden.size === 0} onClick={() => setHidden(new Set())}>Select all</Button>
                      <Button variant="secondary" disabled={allHidden} onClick={() => setHidden(new Set(GROUPS.map((g) => g.key)))}>Deselect all</Button>
                    </span>
                    {rendering && !allHidden && <span className="text-foreground/70">drawing…</span>}
                  </div>
                  <p className="mt-1 text-xs font-normal text-foreground/70">
                    Shapes: {LEGEND.map(([what, shape]) => `${what} = ${shape}`).join(" · ")}.
                    {" "}Click a record to highlight its links (Esc or click empty space clears); Ctrl+click (⌘+click) opens it.
                  </p>
                </CardHeader>
                <CardBody>
                  {renderErr && <ErrorBox>Could not draw the map: {renderErr}</ErrorBox>}
                  {allHidden && <Empty>All groups are hidden — tick a group or Select all.</Empty>}
                  <div ref={hostRef} tabIndex={0} aria-label="Relationship map (scrollable)"
                    className="relmap max-h-[75vh] w-full overflow-auto rounded-md border border-border"
                    onClick={() => { selectedKey.current = null; reapply.current(); }}
                    onKeyDown={(e) => { if (e.key === "Escape") { selectedKey.current = null; reapply.current(); } }} />
                </CardBody>
              </Card>
            ) },
          { key: "unlinked", label: "Unlinked", badge: reqs.length, hidden: reqs.length === 0, content: (
            <Card>
              <CardHeader>Requirements and rules (not linked to other records)</CardHeader>
              <CardBody>
                <ul className="flex flex-wrap gap-2 text-sm">
                  {reqs.map((n) => (
                    <li key={n.key}>
                      <Link to={`/projects/${projectId}/${n.tab}`} title={n.label}
                        className="inline-flex items-center gap-1 rounded-md border border-accent bg-accent/10 px-2 py-1 text-foreground hover:bg-accent/25">
                        <Pill>{n.stableId}</Pill><span className="max-w-[24ch] truncate">{n.label}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </CardBody>
            </Card>
          ) },
        ]} />
      )}
    </div>
  );
}
