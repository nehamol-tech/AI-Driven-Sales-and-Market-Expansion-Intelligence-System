"use client";

import * as React from "react";
import { MessageSquarePlus, Send, ShieldCheck } from "lucide-react";
import type { BiMessageDTO } from "@ai-sales/shared";
import { AnswerCard } from "@/components/bi-assistant/answer-card";
import { BillDetailDialog } from "@/components/bi-assistant/bill-detail-dialog";
import { formatTimestamp } from "@/components/bi-assistant/format";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useBiAsk, useBiConversation, useBiConversations } from "@/hooks/use-bi-assistant";
import { usePermissions } from "@/hooks/use-permissions";
import { ApiError } from "@/lib/api-client";

const STARTERS = [
  "Total sales this financial year",
  "Compare this month with last month",
  "Top 10 customers this financial year",
  "Monthly sales trend",
  "Outstanding and overdue balances",
  "Customers with no orders in the last 90 days",
  "Sales by salesperson this month",
  "When was the data last synced?",
];

type Pending = { question: string; error?: string };

export default function BusinessAssistantPage() {
  const { isAdmin, isManager } = usePermissions();
  const allowed = isAdmin || isManager;
  const [conversationId, setConversationId] = React.useState<string | null>(null);
  const [messages, setMessages] = React.useState<BiMessageDTO[]>([]);
  const [pending, setPending] = React.useState<Pending | null>(null);
  const [input, setInput] = React.useState("");
  const [billNo, setBillNo] = React.useState<string | null>(null);
  const [loadId, setLoadId] = React.useState<string | null>(null);
  const conversations = useBiConversations(allowed);
  const loaded = useBiConversation(loadId);
  const ask = useBiAsk();
  const bottomRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (loaded.data && loaded.data.id === loadId) {
      setMessages(loaded.data.messages);
      setConversationId(loaded.data.id);
      setLoadId(null);
    }
  }, [loaded.data, loadId]);

  React.useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, pending]);

  async function send(question: string) {
    const q = question.trim();
    if (q.length < 2 || ask.isPending) return;
    setInput("");
    setPending({ question: q });
    try {
      const msg = await ask.mutateAsync({ question: q, conversationId });
      setConversationId(msg.conversationId);
      setMessages((prev) => [...prev, msg]);
      setPending(null);
    } catch (e) {
      setPending({ question: q, error: e instanceof ApiError ? e.message : "The question could not be answered. Nothing was calculated." });
    }
  }

  function newConversation() {
    setConversationId(null);
    setMessages([]);
    setPending(null);
  }

  if (!allowed) {
    return (
      <Card className="mx-auto mt-10 max-w-xl space-y-2 p-6">
        <h1 className="text-lg font-semibold">Business Assistant</h1>
        <p className="text-sm text-muted-foreground">
          The Business Assistant is available to admins and managers. Salespeople will get access limited to their own customers once the sheet&apos;s “Order Taken” names are verified against user accounts.
        </p>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-4 lg:flex-row">
      <aside className="space-y-2 lg:w-64 lg:shrink-0">
        <Button variant="outline" className="w-full justify-start gap-2" onClick={newConversation}>
          <MessageSquarePlus className="h-4 w-4" /> New conversation
        </Button>
        <div className="space-y-1">
          <p className="px-1 text-xs font-medium text-muted-foreground">Your conversations</p>
          {conversations.data?.length === 0 && <p className="px-1 text-xs text-muted-foreground">None yet.</p>}
          {conversations.data?.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setLoadId(c.id)}
              className={`w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent ${c.id === conversationId ? "bg-accent" : ""}`}
            >
              <span className="line-clamp-1">{c.title}</span>
              <span className="text-[11px] text-muted-foreground">
                {c.messageCount} question{c.messageCount === 1 ? "" : "s"} · {formatTimestamp(c.updatedAt)}
              </span>
            </button>
          ))}
        </div>
      </aside>

      <div className="min-w-0 flex-1 space-y-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Business Assistant</h1>
          <p className="mt-1 flex items-start gap-1.5 text-sm text-muted-foreground">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            Rule-based answers calculated from your sales records and the authorized FMS sheets, with the calculation, date range, source and the bills behind every figure. No AI is used and no data leaves the server. Every question is logged.
          </p>
        </div>

        {messages.length === 0 && !pending && (
          <Card className="space-y-3 p-4">
            <p className="text-sm">Ask a question about sales, customers, outstanding balances or salespeople. For example:</p>
            <div className="flex flex-wrap gap-2">
              {STARTERS.map((q) => (
                <button key={q} type="button" onClick={() => send(q)} className="rounded-full border border-border px-3 py-1 text-xs hover:bg-accent">
                  {q}
                </button>
              ))}
            </div>
          </Card>
        )}

        {loadId && loaded.isLoading && <p className="text-sm text-muted-foreground">Loading conversation…</p>}

        {messages.map((m) => (
          <div key={m.id} className="space-y-2">
            <p className="ml-auto w-fit max-w-[85%] rounded-lg bg-primary/15 px-3 py-2 text-sm">{m.question}</p>
            <AnswerCard messageId={m.id} answer={m.answer} onAsk={send} onOpenBill={setBillNo} disabled={ask.isPending} />
          </div>
        ))}

        {pending && (
          <div className="space-y-2">
            <p className="ml-auto w-fit max-w-[85%] rounded-lg bg-primary/15 px-3 py-2 text-sm">{pending.question}</p>
            <Card className="p-4 text-sm">
              {pending.error ? <span className="text-destructive">{pending.error}</span> : <span className="text-muted-foreground">Calculating from the records…</span>}
            </Card>
          </div>
        )}
        <div ref={bottomRef} />

        <form
          className="sticky bottom-0 flex gap-2 bg-background/95 py-2 backdrop-blur"
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
        >
          <Input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={messages.length ? "Ask a follow-up, e.g. “what about last month?”" : "e.g. Sales last month for a customer"}
            maxLength={500}
            aria-label="Question"
          />
          <Button type="submit" disabled={ask.isPending || input.trim().length < 2} className="gap-1.5">
            <Send className="h-4 w-4" /> Ask
          </Button>
        </form>
      </div>
      <BillDetailDialog billNo={billNo} onClose={() => setBillNo(null)} />
    </div>
  );
}
