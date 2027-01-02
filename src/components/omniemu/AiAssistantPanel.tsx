import { useState, useCallback, useRef, useEffect } from "react";
import { Send, Bot, User, AlertTriangle, CheckCircle2, X, Loader2 } from "lucide-react";
import {
  VmToolExecutor,
  type VmToolSchema,
  type VmToolResult,
  type VmBridge,
} from "@nova/omniemu";
import type { GatewayAIClient } from "../../core/ai/gatewayClient";

interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: number;
  toolResults?: VmToolResult[];
  requiresApproval?: {
    tool: VmToolSchema;
    args: Record<string, unknown>;
  };
}

interface AiAssistantPanelProps {
  vmBridge: VmBridge;
  gatewayClient: GatewayAIClient;
  currentMachineId?: string;
  onClose?: () => void;
}

export function AiAssistantPanel({
  vmBridge,
  gatewayClient,
  currentMachineId,
  onClose,
}: AiAssistantPanelProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      role: "assistant",
      content:
        "Hello! I'm your OMNIEMU AI assistant. I can help you inspect virtual machines, read registers and memory, analyze assembly code, and suggest debugging steps. What would you like to do?",
      timestamp: Date.now(),
    },
  ]);
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [pendingApproval, setPendingApproval] = useState<{
    tool: VmToolSchema;
    args: Record<string, unknown>;
    resolve: (approved: boolean) => void;
  } | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Create tool executor with approval callback
  const executor = useRef(
    new VmToolExecutor(vmBridge, {
      requestApproval: (tool, args) =>
        new Promise<boolean>((resolve) => {
          setPendingApproval({ tool, args, resolve });
        }),
      generateAi: async (prompt) => {
        const response = await gatewayClient.generate({
          providerId: "default",
          model: "default",
          messages: [
            {
              role: "system",
              content:
                "You are an expert RV32 assembly programmer and virtual machine debugger. Provide clear, accurate technical explanations. Always distinguish between actual emulator observations and your suggestions.",
            },
            { role: "user", content: prompt },
          ],
        });
        return response.content;
      },
    })
  ).current;

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  const handleApprove = useCallback(() => {
    if (pendingApproval) {
      pendingApproval.resolve(true);
      setPendingApproval(null);
    }
  }, [pendingApproval]);

  const handleDeny = useCallback(() => {
    if (pendingApproval) {
      pendingApproval.resolve(false);
      setPendingApproval(null);
    }
  }, [pendingApproval]);

  const handleSend = useCallback(async () => {
    if (!input.trim() || isLoading) return;

    const userMessage: ChatMessage = {
      id: `user-${Date.now()}`,
      role: "user",
      content: input,
      timestamp: Date.now(),
    };
    setMessages((prev) => [...prev, userMessage]);
    setInput("");
    setIsLoading(true);

    try {
      // Determine which tools to use based on the user's request
      const lowerInput = input.toLowerCase();
      const toolResults: VmToolResult[] = [];

      // Auto-detect tool usage based on keywords
      if (lowerInput.includes("list") || lowerInput.includes("machines")) {
        const result = await executor.execute("vm.list_machines", {});
        toolResults.push(result);
      } else if (lowerInput.includes("register")) {
        if (currentMachineId) {
          const result = await executor.execute("vm.read_registers", {
            machineId: currentMachineId,
          });
          toolResults.push(result);
        }
      } else if (lowerInput.includes("memory")) {
        if (currentMachineId) {
          const result = await executor.execute("vm.read_memory", {
            machineId: currentMachineId,
            address: 0,
            length: 64,
          });
          toolResults.push(result);
        }
      } else if (lowerInput.includes("snapshot")) {
        if (currentMachineId) {
          const result = await executor.execute("vm.list_snapshots", {
            machineId: currentMachineId,
          });
          toolResults.push(result);
        }
      } else if (lowerInput.includes("disk") || lowerInput.includes("files")) {
        if (currentMachineId) {
          const result = await executor.execute("vm.list_disk", {
            machineId: currentMachineId,
          });
          toolResults.push(result);
        }
      }

      // Generate AI response with tool results as context
      const contextParts: string[] = [];
      for (const result of toolResults) {
        if (result.success && result.data) {
          contextParts.push(
            `Tool ${result.toolId} returned: ${JSON.stringify(result.data, null, 2)}`
          );
        } else if (result.error) {
          contextParts.push(`Tool ${result.toolId} failed: ${result.error}`);
        }
      }

      const aiPrompt = toolResults.length > 0
        ? `User asked: "${input}"\n\n${contextParts.join("\n\n")}\n\nProvide a helpful response based on this actual emulator data.`
        : input;

      const aiResponse = await executor.execute("vm.analyze_assembly", {
        source: aiPrompt,
      });

      const assistantMessage: ChatMessage = {
        id: `assistant-${Date.now()}`,
        role: "assistant",
        content:
          aiResponse.success && aiResponse.data
            ? (aiResponse.data as { aiContent?: string }).aiContent ??
              "I couldn't generate a response."
            : aiResponse.error ?? "An error occurred.",
        timestamp: Date.now(),
        toolResults: toolResults.length > 0 ? toolResults : undefined,
      };

      setMessages((prev) => [...prev, assistantMessage]);
    } catch (error) {
      const errorMessage: ChatMessage = {
        id: `error-${Date.now()}`,
        role: "system",
        content: `Error: ${error instanceof Error ? error.message : String(error)}`,
        timestamp: Date.now(),
      };
      setMessages((prev) => [...prev, errorMessage]);
    } finally {
      setIsLoading(false);
    }
  }, [input, isLoading, currentMachineId, executor, gatewayClient]);

  const quickActions = [
    { label: "List Machines", action: "List all virtual machines" },
    { label: "Read Registers", action: "Read CPU registers" },
    { label: "Read Memory", action: "Read memory contents" },
    { label: "List Snapshots", action: "List machine snapshots" },
  ];

  return (
    <div className="flex flex-col h-full bg-slate-900 border-l border-slate-700">
      {/* Header */}
      <div className="flex items-center justify-between p-3 border-b border-slate-700">
        <div className="flex items-center gap-2">
          <Bot className="h-5 w-5 text-indigo-400" />
          <h3 className="font-semibold text-sm">AI Assistant</h3>
        </div>
        {onClose && (
          <button
            onClick={onClose}
            className="p-1 hover:bg-slate-800 rounded"
            aria-label="Close AI Assistant"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {messages.map((message) => (
          <div
            key={message.id}
            className={`flex gap-2 ${message.role === "user" ? "flex-row-reverse" : ""}`}
          >
            <div
              className={`flex-shrink-0 w-6 h-6 rounded-full flex items-center justify-center ${
                message.role === "user"
                  ? "bg-indigo-600"
                  : message.role === "assistant"
                    ? "bg-slate-700"
                    : "bg-amber-600"
              }`}
            >
              {message.role === "user" ? (
                <User className="h-3 w-3" />
              ) : message.role === "assistant" ? (
                <Bot className="h-3 w-3" />
              ) : (
                <AlertTriangle className="h-3 w-3" />
              )}
            </div>
            <div
              className={`flex-1 p-2 rounded-lg text-sm ${
                message.role === "user"
                  ? "bg-indigo-600 text-white"
                  : message.role === "assistant"
                    ? "bg-slate-800 text-slate-200"
                    : "bg-amber-900/30 text-amber-200"
              }`}
            >
              <p className="whitespace-pre-wrap">{message.content}</p>
              {message.toolResults && message.toolResults.length > 0 && (
                <div className="mt-2 pt-2 border-t border-slate-700">
                  {message.toolResults.map((result, idx) => (
                    <div key={idx} className="text-xs">
                      {result.success ? (
                        <span className="text-emerald-400 flex items-center gap-1">
                          <CheckCircle2 className="h-3 w-3" />
                          {result.toolId}
                        </span>
                      ) : (
                        <span className="text-red-400">✗ {result.error}</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
        {isLoading && (
          <div className="flex gap-2">
            <div className="flex-shrink-0 w-6 h-6 rounded-full bg-slate-700 flex items-center justify-center">
              <Bot className="h-3 w-3" />
            </div>
            <div className="bg-slate-800 rounded-lg p-2">
              <Loader2 className="h-4 w-4 animate-spin text-slate-400" />
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Quick Actions */}
      <div className="p-2 border-t border-slate-700">
        <div className="flex flex-wrap gap-1">
          {quickActions.map((action) => (
            <button
              key={action.label}
              onClick={() => setInput(action.action)}
              className="px-2 py-1 text-xs bg-slate-800 hover:bg-slate-700 rounded text-slate-300"
            >
              {action.label}
            </button>
          ))}
        </div>
      </div>

      {/* Input */}
      <div className="p-3 border-t border-slate-700">
        <div className="flex gap-2">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSend()}
            placeholder="Ask about your VM..."
            className="flex-1 px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-sm focus:outline-none focus:border-indigo-500"
            disabled={isLoading}
          />
          <button
            onClick={handleSend}
            disabled={isLoading || !input.trim()}
            className="px-3 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-700 disabled:cursor-not-allowed rounded-lg"
            aria-label="Send message"
          >
            <Send className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Approval Dialog */}
      {pendingApproval && (
        <div className="absolute inset-0 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-slate-800 rounded-lg p-4 max-w-sm w-full border border-slate-700">
            <div className="flex items-center gap-2 mb-3">
              <AlertTriangle className="h-5 w-5 text-amber-400" />
              <h4 className="font-semibold">Approval Required</h4>
            </div>
            <p className="text-sm text-slate-300 mb-2">
              The AI wants to perform a state-changing operation:
            </p>
            <div className="bg-slate-900 p-2 rounded mb-3">
              <p className="text-sm font-medium">{pendingApproval.tool.name}</p>
              <p className="text-xs text-slate-400 mt-1">
                {pendingApproval.tool.description}
              </p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={handleApprove}
                className="flex-1 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 rounded text-sm"
              >
                Approve
              </button>
              <button
                onClick={handleDeny}
                className="flex-1 px-3 py-2 bg-slate-700 hover:bg-slate-600 rounded text-sm"
              >
                Deny
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
