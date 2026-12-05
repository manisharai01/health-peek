import React, { useState, useRef, useEffect } from 'react';
import { companionService } from '../../services';
import { COMPANION_MAX_CHARS } from '../../services/companionService';
import SupportResources from '../common/SupportResources';
import './CompanionChat.css';

const GREETING = "hey 👋 I'm here if you want to talk. how are you doing today?";
let nextId = 1;
const makeId = () => `m${nextId++}`;

export default function CompanionChat() {
  const [messages, setMessages] = useState(() => [
    { id: makeId(), role: 'assistant', content: GREETING, kind: 'greeting' },
  ]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Keep the newest message in view (scrolls the chat only, not the page)
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, loading]);

  const resizeInput = () => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  };

  const send = async (text, { retry = false } = {}) => {
    if (!text || loading) return;

    // Only real conversation turns go to the server (no greeting / error bubbles)
    const history = messages.filter((m) => !m.kind).map((m) => ({ role: m.role, content: m.content }));
    const historyForRequest = retry ? history.slice(0, -1) : history;

    setMessages((prev) => {
      const withoutErrors = prev.filter((m) => m.kind !== 'error');
      return retry ? withoutErrors : [...withoutErrors, { id: makeId(), role: 'user', content: text }];
    });
    setLoading(true);

    try {
      const { reply, crisis, resources } = await companionService.chat(text, historyForRequest);
      if (!mountedRef.current) return;
      setMessages((prev) => [...prev, { id: makeId(), role: 'assistant', content: reply, crisis, resources }]);
    } catch (err) {
      if (!mountedRef.current) return;
      setMessages((prev) => [
        ...prev,
        {
          id: makeId(),
          role: 'assistant',
          kind: 'error',
          content: err?.message || 'Sorry, something went wrong on my end.',
          retryText: text,
        },
      ]);
    } finally {
      if (mountedRef.current) {
        setLoading(false);
        if (inputRef.current) inputRef.current.focus();
      }
    }
  };

  const sendMessage = () => {
    const text = input.trim().slice(0, COMPANION_MAX_CHARS);
    if (!text || loading) return;
    setInput('');
    requestAnimationFrame(resizeInput);
    send(text);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  };

  const remaining = COMPANION_MAX_CHARS - input.length;

  return (
    <div className="companion-container">
      <div className="companion-header">
        <div className="companion-avatar" aria-hidden="true">🌿</div>
        <div className="companion-info">
          <h2>Emotional Companion</h2>
          <span className="companion-status">here for you · not a therapist</span>
        </div>
      </div>

      <div className="companion-messages" ref={listRef} aria-live="polite">
        {messages.map((msg) => (
          <div key={msg.id} className={`message-row ${msg.role}`}>
            {msg.role === 'assistant' && <div className="message-avatar" aria-hidden="true">🌿</div>}
            <div className="message-stack">
              <div className={`message-bubble ${msg.role} ${msg.kind === 'error' ? 'error' : ''}`}>
                {msg.content}
                {msg.kind === 'error' && msg.retryText && (
                  <button
                    type="button"
                    className="companion-retry-btn"
                    onClick={() => send(msg.retryText, { retry: true })}
                    disabled={loading}
                  >
                    Try again
                  </button>
                )}
              </div>
              {msg.crisis && <SupportResources resources={msg.resources} level="high" compact />}
            </div>
          </div>
        ))}

        {loading && (
          <div className="message-row assistant">
            <div className="message-avatar" aria-hidden="true">🌿</div>
            <div className="message-bubble assistant typing-indicator" aria-label="Companion is typing">
              <span></span><span></span><span></span>
            </div>
          </div>
        )}
      </div>

      <div className="companion-input-area">
        <textarea
          ref={inputRef}
          className="companion-input"
          value={input}
          onChange={(e) => {
            setInput(e.target.value.slice(0, COMPANION_MAX_CHARS));
            resizeInput();
          }}
          onKeyDown={handleKeyDown}
          placeholder="say something..."
          rows={1}
          maxLength={COMPANION_MAX_CHARS}
          disabled={loading}
          aria-label="Message to your companion"
        />
        <button
          type="button"
          className="companion-send-btn"
          onClick={sendMessage}
          disabled={!input.trim() || loading}
          aria-label="Send message"
        >
          ➤
        </button>
      </div>
      <p className="companion-hint">
        {remaining < 300 ? `${remaining} characters left · ` : 'Enter to send · Shift+Enter for a new line · '}
        Not a substitute for professional help — in an emergency call 112 (India) or 911 (US).
      </p>
    </div>
  );
}
