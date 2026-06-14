"use client";

import {
  ChevronDown,
  ChevronRight,
  Cloud,
  Cpu,
  Drum,
  Folder,
  Mic2,
  Music,
  Piano,
  Search,
  Waves,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";

import { Input } from "@/components/ui/input";
import { useEngineBridgeContext } from "@/lib/handshake/EngineBridgeContext";
import { cn } from "@/lib/utils";

type ArsenalNode = {
  readonly name: string;
  readonly icon?: LucideIcon;
  readonly tag?: string;
  readonly size?: string;
  readonly children?: readonly ArsenalNode[];
  readonly type?: "vsti" | "sample" | "folder";
};

const TREE: readonly ArsenalNode[] = [
  {
    name: "HEADLESS VSTi",
    icon: Cpu,
    children: [
      { name: "Diva.vst3", type: "vsti", tag: "ANALOG", size: "WASM·47MB" },
      { name: "Serum2.vst3", type: "vsti", tag: "WAVETABLE", size: "WASM·112MB" },
      { name: "Pianoteq8.vst3", type: "vsti", tag: "PHYSICAL", size: "WASM·89MB" },
      { name: "Kontakt7.vst3", type: "vsti", tag: "SAMPLER", size: "WASM·204MB" },
      { name: "Omnisphere.vst3", type: "vsti", tag: "HYBRID", size: "WASM·312MB" },
    ],
  },
  {
    name: "S3://CLOUD-SAMPLES",
    icon: Cloud,
    children: [
      {
        name: "strings/",
        type: "folder",
        children: [
          { name: "vsl-violins-pp.wav", type: "sample", tag: "ORCH", size: "48kHz·24b" },
          { name: "vsl-cello-marcato.wav", type: "sample", tag: "ORCH", size: "96kHz·24b" },
        ],
      },
      {
        name: "percussion/",
        type: "folder",
        children: [
          { name: "TR808-kit.zip", type: "sample", tag: "DRUMS", size: "44.1kHz" },
          { name: "amen-break-stems.wav", type: "sample", tag: "DRUMS", size: "48kHz·24b" },
        ],
      },
      {
        name: "piano/",
        type: "folder",
        children: [
          { name: "steinway-D-274.wav", type: "sample", tag: "PIANO", size: "96kHz·24b" },
        ],
      },
      {
        name: "vocals/",
        type: "folder",
        children: [
          { name: "choir-soprano-AAA.wav", type: "sample", tag: "VOCAL", size: "48kHz·24b" },
        ],
      },
    ],
  },
] as const;

const CATEGORY_ICONS: Record<string, LucideIcon> = {
  ORCH: Music,
  DRUMS: Drum,
  PIANO: Piano,
  VOCAL: Mic2,
  ANALOG: Waves,
  WAVETABLE: Waves,
  PHYSICAL: Piano,
  SAMPLER: Music,
  HYBRID: Cpu,
};

function TreeNode({
  node,
  depth = 0,
  selected,
  onSelect,
}: {
  readonly node: ArsenalNode;
  readonly depth?: number;
  readonly selected: string | null;
  readonly onSelect: (node: ArsenalNode) => void;
}): React.ReactElement {
  const [open, setOpen] = useState(depth < 1);
  const hasChildren = (node.children?.length ?? 0) > 0;
  const Icon = node.icon ?? CATEGORY_ICONS[node.tag ?? ""] ?? Folder;
  const isLeaf = !hasChildren;
  const isSelected = selected === node.name;

  return (
    <div>
      <div
        role={isLeaf ? "button" : undefined}
        tabIndex={isLeaf ? 0 : undefined}
        onClick={() => {
          if (node.type === "folder") {
            onSelect(node);
          }
          if (hasChildren) setOpen((v) => !v);
          else onSelect(node);
        }}
        onKeyDown={(e) => {
          if (!isLeaf) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect(node);
          }
        }}
        className={cn(
          "group flex cursor-pointer items-center gap-2 border-l border-transparent px-2 py-1.5 hover:border-sae-amber/40 hover:bg-neutral-900",
          isSelected && "border-sae-amber/60 bg-sae-amber/[0.04]"
        )}
        style={{ paddingLeft: 8 + depth * 14 }}
      >
        {hasChildren ? (
          open ? (
            <ChevronDown className="h-3 w-3 text-neutral-500" />
          ) : (
            <ChevronRight className="h-3 w-3 text-neutral-500" />
          )
        ) : (
          <span className="w-3" />
        )}
        <Icon
          className={cn(
            "h-3.5 w-3.5",
            depth === 0 ? "text-sae-amber" : "text-neutral-400"
          )}
        />
        <span
          className={cn(
            "flex-1 truncate text-[12px]",
            depth === 0
              ? "tracking-wider text-neutral-200"
              : "text-neutral-400"
          )}
          style={{
            fontFamily: depth === 0 ? "ui-monospace, monospace" : "inherit",
          }}
        >
          {node.name}
        </span>
        {node.tag !== undefined ? (
          <span className="border border-amber-400/30 px-1 text-[9px] tracking-widest text-amber-400/80">
            {node.tag}
          </span>
        ) : null}
        {node.size !== undefined ? (
          <span
            className="text-[9px] tabular-nums text-neutral-600"
            style={{ fontFamily: "ui-monospace, monospace" }}
          >
            {node.size}
          </span>
        ) : null}
      </div>
      {open && hasChildren
        ? node.children!.map((child) => (
            <TreeNode
              key={child.name}
              node={child}
              depth={depth + 1}
              selected={selected}
              onSelect={onSelect}
            />
          ))
        : null}
    </div>
  );
}

export function CloudArsenal(): React.ReactElement {
  const bridge = useEngineBridgeContext();
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<string | null>(null);

  const q = filter.trim().toLowerCase();

  const handleSelect = (node: ArsenalNode): void => {
    setSelected(node.name);
    const itemType = node.type ?? "folder";
    bridge.sendToEngine({
      type: "LOAD_INSTRUMENT",
      name: node.name,
      itemType,
    });
  };

  return (
    <aside className="flex w-72 shrink-0 flex-col border-r border-neutral-800 bg-sae-panel">
      <div className="border-b border-neutral-800 px-4 py-3">
        <div className="mb-3 flex items-center justify-between">
          <span
            className="text-[10px] tracking-[0.25em] text-neutral-500"
            style={{ fontFamily: "ui-monospace, monospace" }}
          >
            CLOUD ARSENAL
          </span>
          <div className="flex items-center gap-1.5">
            <div className="h-1.5 w-1.5 animate-pulse rounded-full bg-sae-amber" />
            <span className="text-[9px] tracking-widest text-sae-amber/80">
              SYNCED
            </span>
          </div>
        </div>
        <div className="relative">
          <Search className="absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-neutral-600" />
          <Input
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
            }}
            placeholder="filter library…"
            className="h-7 rounded-none border-neutral-800 bg-neutral-950 pl-7 text-[11px] placeholder:text-neutral-700 focus-visible:ring-1 focus-visible:ring-sae-amber/40"
          />
        </div>
      </div>

      <div className="flex-1 overflow-auto py-2">
        {TREE.map((node) => {
          if (q.length > 0 && !node.name.toLowerCase().includes(q)) {
            const hasMatch = JSON.stringify(node).toLowerCase().includes(q);
            if (!hasMatch) return null;
          }
          return (
            <TreeNode
              key={node.name}
              node={node}
              selected={selected}
              onSelect={handleSelect}
            />
          );
        })}
      </div>

      <div className="flex justify-between border-t border-neutral-800 px-4 py-2.5 text-[10px] tracking-widest text-neutral-500">
        <span>S3·us-east-1</span>
        <span className="text-sae-amber/80">14.2 GB / ∞</span>
      </div>
    </aside>
  );
}

export default CloudArsenal;
