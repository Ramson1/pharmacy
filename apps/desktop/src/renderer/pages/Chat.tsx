import { useEffect, useMemo, useRef, useState } from 'react';
import { MessageCircle, Send, Users, Wifi } from 'lucide-react';
import { ROLE_LABELS, type Role } from '@vitarx/core';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { fmtTime } from '../lib/format';
import { Button, EmptyState, Input, PageHeader, Pill, SearchInput, useLoad, useToast } from '../components/ui';

function roleLabel(role: string): string {
  return ROLE_LABELS[role as Role] ?? (role ? role[0].toUpperCase() + role.slice(1) : 'Staff');
}

export default function Chat() {
  const { session } = useApp();
  const toast = useToast();
  const { data, reload, setData } = useLoad(() => api.rpc('chat.list'), []);
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [sending, setSending] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);
  const allMessages = data?.messages ?? [];
  const q = query.trim().toLowerCase();
  const messages = allMessages.filter((m) => !q || m.body.toLowerCase().includes(q) || m.from_name.toLowerCase().includes(q) || m.from_role.toLowerCase().includes(q));
  const peers = data?.peers ?? [];

  // Reload when a message arrives from another device, and refresh the peer list often.
  useEffect(() => {
    const off = api.onEvent((name) => { if (name === 'chat:changed') void reload(); });
    const timer = setInterval(() => { void reload(); }, 5000);
    return () => { off(); clearInterval(timer); };
  }, [reload]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  const onlineNames = useMemo(() => {
    const seen = new Set<string>();
    return peers.filter((p) => {
      const key = `${p.userName}|${p.role}|${p.deviceName}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [peers]);

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    try {
      const row = await api.rpc('chat.send', { body });
      setText('');
      // Show the message at once, before the reload comes back.
      setData((prev) => ({
        messages: [...(prev?.messages ?? []).filter((m) => m.id !== row.id), row],
        peers: prev?.peers ?? [],
      }));
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not send the message.', 'error');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="stack">
      <PageHeader
        title="Team Chat"
        subtitle="Instant messages between the dispensing, cashier, admin and other staff. Messages also sync to the cloud when the app is online."
      />

      <div className="card chat-peers">
        <div className="row" style={{ gap: 8 }}>
          <Wifi size={16} style={{ color: 'var(--accent)' }} />
          <span className="row" style={{ gap: 6, fontWeight: 700, fontSize: 13 }}><Users size={14} /> Online now</span>
        </div>
        <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
          <Pill tone="ok">{session.name} · {roleLabel(session.role)} <span className="muted">(this device)</span></Pill>
          {onlineNames.map((p) => (
            <Pill key={`${p.deviceId}`} tone="info">
              {p.userName || 'Not signed in'} · {roleLabel(p.role)}{p.deviceName ? ` · ${p.deviceName}` : ''}
            </Pill>
          ))}
          {onlineNames.length === 0 && (
            <span className="small muted">
              No other device found yet. Open the desktop app on another computer on the same Wi-Fi network and sign in.
            </span>
          )}
        </div>
      </div>

      <div className="glass chat-panel">
        <div className="row wrap" style={{ gap: 8 }}>
          <SearchInput value={query} onChange={setQuery} placeholder="Search messages or staff name…" />
          <span className="pill info">{messages.length} of {allMessages.length}</span>
        </div>
        <div className="chat-messages">
          {messages.length === 0 && (
            <EmptyState
              title={q ? 'No messages match your search' : 'No messages yet'}
              hint={q ? 'Change the search text to see more messages.' : 'Send the first message. Everyone on this Wi-Fi network sees it at once.'}
            />
          )}
          {messages.map((m) => {
            const mine = m.from_user_id === session.id;
            return (
              <div key={m.id} className={`chat-row ${mine ? 'me' : ''}`}>
                <div className={`chat-bubble ${mine ? 'me' : ''}`}>
                  {!mine && (
                    <div className="chat-meta">
                      <b>{m.from_name}</b> · {roleLabel(m.from_role)}
                    </div>
                  )}
                  <div className="chat-body">{m.body}</div>
                  <div className="chat-time">{fmtTime(m.created_at)}</div>
                </div>
              </div>
            );
          })}
          <div ref={endRef} />
        </div>

        <form
          className="chat-composer"
          onSubmit={(e) => { e.preventDefault(); void send(); }}
        >
          <Input
            placeholder="Type a message for the team…"
            value={text}
            maxLength={1000}
            onChange={(e) => setText(e.target.value)}
            aria-label="Message"
          />
          <Button type="submit" variant="primary" loading={sending} disabled={!text.trim()}>
            <Send size={15} /> Send
          </Button>
        </form>
      </div>

      <div className="card row" style={{ gap: 10 }}>
        <MessageCircle size={18} style={{ color: 'var(--accent)' }} />
        <div className="small muted">
          Chat works on this local network without internet. When the app is online, messages also sync to the cloud, so staff on other devices see them too.
          If Windows asks to allow the app through the firewall, choose <b>Allow</b> on private networks.
        </div>
      </div>
    </div>
  );
}
