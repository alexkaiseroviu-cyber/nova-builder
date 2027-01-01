import { useEffect, useState } from "react";
import { Blocks, Play, X } from "lucide-react";
import type { PluginRuntime } from "../../core/plugins/runtime/pluginRuntime";
import type {
  PluginUIBlock,
  PluginUIContribution,
} from "../../core/plugins/uiExtensions";

function renderBlock(
  block: PluginUIBlock,
  index: number,
  onRunCommand: (commandId: string, args?: Record<string, unknown>) => void
) {
  switch (block.type) {
    case "heading":
      return (
        <h4 key={index} className="text-xs font-semibold text-white">
          {block.text}
        </h4>
      );
    case "text": {
      const toneClass =
        block.tone === "muted"
          ? "text-slate-400"
          : block.tone === "success"
            ? "text-emerald-300"
            : block.tone === "warning"
              ? "text-amber-300"
              : block.tone === "error"
                ? "text-rose-300"
                : "text-slate-200";
      return (
        <p key={index} className={`text-xs leading-relaxed ${toneClass}`}>
          {block.text}
        </p>
      );
    }
    case "badge": {
      const toneClass =
        block.tone === "info"
          ? "border-indigo-500/40 bg-indigo-500/15 text-indigo-200"
          : block.tone === "success"
            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-200"
            : block.tone === "warning"
              ? "border-amber-500/40 bg-amber-500/15 text-amber-200"
              : "border-slate-700 bg-slate-800 text-slate-200";
      return (
        <span
          key={index}
          className={`inline-block rounded-full border px-2 py-0.5 text-[11px] font-medium ${toneClass}`}
        >
          {block.label}
        </span>
      );
    }
    case "key-value":
      return (
        <dl key={index} className="space-y-1 text-xs">
          {block.items.map((item, idx) => (
            <div key={idx} className="flex items-center justify-between gap-2">
              <dt className="text-slate-400">{item.key}</dt>
              <dd className="font-mono text-slate-200">{item.value}</dd>
            </div>
          ))}
        </dl>
      );
    case "list":
      return (
        <ul key={index} className="list-disc space-y-1 pl-4 text-xs text-slate-200">
          {block.items.map((item, idx) => (
            <li key={idx}>{item}</li>
          ))}
        </ul>
      );
    case "code":
      return (
        <pre
          key={index}
          className="overflow-x-auto rounded-md border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] text-slate-200"
        >
          <code>{block.code}</code>
        </pre>
      );
    case "action-button":
      return (
        <button
          key={index}
          type="button"
          onClick={() => onRunCommand(block.commandId, block.args)}
          className="inline-flex items-center gap-1.5 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-xs font-medium text-indigo-200 transition hover:bg-indigo-500/25"
        >
          <Play className="h-3 w-3" />
          {block.label}
        </button>
      );
    case "divider":
      return <hr key={index} className="border-slate-800" />;
  }
}

export function PluginWorkspaceExtensions({
  runtime,
}: {
  runtime: PluginRuntime;
}) {
  const [contributions, setContributions] = useState<PluginUIContribution[]>(() =>
    runtime.uiRegistry.list()
  );
  const [openPanelKey, setOpenPanelKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    setContributions(runtime.uiRegistry.list());
    return runtime.uiRegistry.subscribe(() => {
      setContributions(runtime.uiRegistry.list());
    });
  }, [runtime]);

  const toolbarCommands = contributions.filter(
    (c) => c.point === "toolbar-command"
  );
  const panels = contributions.filter(
    (c) => c.point !== "toolbar-command" && c.point !== "context-menu-action"
  );

  if (toolbarCommands.length === 0 && panels.length === 0) {
    return null;
  }

  const activePanel =
    panels.find((p) => `${p.pluginId}:${p.id}` === openPanelKey) ?? null;

  const runCommand = async (
    pluginId: string,
    commandId: string,
    args?: Record<string, unknown>
  ) => {
    try {
      const res = await runtime.executeCommand(pluginId, commandId, args ?? {});
      setFeedback(
        res.ok
          ? `Executed ${commandId} (${res.durationMs}ms)`
          : res.error ?? "Command failed"
      );
    } catch (err: unknown) {
      setFeedback(err instanceof Error ? err.message : "Command failed");
    }
  };

  return (
    <div
      data-testid="plugin-workspace-extensions"
      className="flex flex-wrap items-center gap-1.5"
    >
      {toolbarCommands.map((cmd) => (
        <button
          key={`${cmd.pluginId}:${cmd.id}`}
          type="button"
          title={cmd.description ?? cmd.title}
          onClick={() => {
            if (cmd.commandId) {
              void runCommand(cmd.pluginId, cmd.commandId);
            }
          }}
          className="inline-flex items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-950/40 px-2 py-1 text-xs font-medium text-indigo-200 transition hover:bg-indigo-900/50"
        >
          <Blocks className="h-3 w-3" />
          {cmd.title}
        </button>
      ))}

      {panels.map((panel) => {
        const key = `${panel.pluginId}:${panel.id}`;
        const isOpen = openPanelKey === key;
        return (
          <button
            key={key}
            type="button"
            onClick={() => setOpenPanelKey(isOpen ? null : key)}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition ${
              isOpen
                ? "border-indigo-400 bg-indigo-600/30 text-white"
                : "border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"
            }`}
          >
            <Blocks className="h-3 w-3 text-indigo-400" />
            {panel.title}
          </button>
        );
      })}

      {feedback && (
        <span className="text-[11px] text-indigo-300" role="status">
          {feedback}
        </span>
      )}

      {activePanel && (
        <div
          data-testid="plugin-panel-drawer"
          className="fixed bottom-4 right-4 z-40 w-80 max-w-[90vw] rounded-xl border border-slate-700 bg-slate-900/95 p-3.5 shadow-2xl backdrop-blur"
        >
          <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-slate-800 pb-2">
            <div>
              <h3 className="text-xs font-semibold text-white">
                {activePanel.title}
              </h3>
              <p className="text-[10px] text-slate-400">
                {activePanel.pluginId} · {activePanel.point}
              </p>
            </div>
            <button
              type="button"
              aria-label="Close plugin panel"
              onClick={() => setOpenPanelKey(null)}
              className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="space-y-2.5">
            {activePanel.description && (
              <p className="text-xs text-slate-400">{activePanel.description}</p>
            )}
            {(activePanel.blocks ?? []).map((block, idx) =>
              renderBlock(block, idx, (cmdId, args) => {
                void runCommand(activePanel.pluginId, cmdId, args);
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
